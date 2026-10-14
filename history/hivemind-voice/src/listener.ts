import { listenRate, Samples } from "./audio.ts";
import type { Models } from "./engine.ts";
import type { Trace } from "./trace.ts";
import { closingSilences } from "./turn-detector.ts";
import { Vad, type VadConfig, type VadState, vadConfig } from "./vad.ts";

// How patient turn detection is.
export type Patience = {
	// Seconds a pause lasts before the turn detector may end the turn.
	settle: number;
	// How sure the turn detector has to be that the turn is finished.
	confidence: number;
	// Seconds a pause lasts before a turn whose words so far sound finished
	// ends, whatever the turn detector says.
	textSettle: number;
	// Seconds of silence that end a turn the turn detector does not.
	wait: number;
};

export const patience: Patience = {
	settle: 0.75,
	confidence: 0.8,
	textSettle: 1.5,
	wait: 3,
};

export type ListenerEvent =
	| { kind: "started" }
	// The turn's audio, from its first speech to its last; empty for a turn of no words.
	// Where its speech ended, as `heard` counts.
	| { kind: "ended"; turn: Float32Array; end: number };

// The silence that counts as a pause.
const pause = 0.2;
// The longest stretch of a pause inside a turn that the turn detector
// hears, so that its verdict does not depend on how long the user paused.
const gap = Math.floor(0.3 * listenRate);

// Splits the microphone stream into the user's turns. Voice activity marks
// the pauses, and through each pause the turn detector judges whether the
// turn is over, as `patience` sets out.
export class Listener {
	private readonly vad: Models["vad"];
	private readonly detector: Models["detector"];
	private readonly patience: Patience;
	private readonly trace: Trace;
	private readonly config: VadConfig = { ...vadConfig, minSilence: pause };
	private state: VadState;
	// Voice activity before the last whole chunk, from which a look ahead at
	// the input since starts.
	private before: VadState;
	// Input not yet filling a whole chunk.
	private readonly pending = new Samples(Vad.chunkSize * 2);
	// Recent input, starting at the absolute sample `offset`.
	private readonly recent = new Samples();
	private offset = 0;
	// Where the turn in progress starts, if one is.
	private start: number | null = null;
	// Where its speech last ended, while the user is silent.
	private silence: number | null = null;
	// Whether the user's speech was announced by a look ahead, before the
	// whole chunk that holds it confirmed it.
	private announced = false;
	// The words heard of the turn in progress so far.
	private text = "";

	constructor(
		vad: Models["vad"],
		detector: Models["detector"],
		patience: Patience,
		trace: Trace,
	) {
		this.vad = vad;
		this.detector = detector;
		this.patience = patience;
		this.trace = trace;
		this.state = vad.initialState();
		this.before = this.state;
	}

	async feed(samples: Float32Array): Promise<ListenerEvent[]> {
		this.pending.push(samples);
		const events: ListenerEvent[] = [];
		while (this.pending.length >= Vad.chunkSize) {
			const chunk = this.pending.view(0, Vad.chunkSize).slice();
			this.pending.drop(Vad.chunkSize);
			this.recent.push(chunk);
			const result = await this.vad.process(chunk, this.state, this.config);
			this.before = this.state;
			this.state = result.state;
			const event = result.event;
			if (event?.kind === "start") {
				this.trace.event("vad.start", { audio: seconds(event.sample) });
				if (this.start === null) {
					this.start = event.sample;
					if (!this.announced) events.push({ kind: "started" });
				}
				this.announced = false;
				this.silence = null;
			} else if (event?.kind === "end") {
				this.silence = event.sample;
				this.trace.event("vad.end", { audio: seconds(event.sample) });
				const ended = await this.judge();
				if (ended) events.push(ended);
			} else {
				if (this.announced && this.start === null) {
					// The look ahead heard speech that its whole chunk did not: a turn
					// of no words.
					this.announced = false;
					this.trace.event("vad.retracted");
					events.push({
						kind: "ended",
						turn: new Float32Array(0),
						end: this.now,
					});
				}
				if (this.silence !== null) {
					if (seconds(this.now - this.silence) >= this.patience.wait) {
						events.push(this.end("wait"));
					} else {
						const ended = await this.judge();
						if (ended) events.push(ended);
					}
				}
			}
			this.trim();
		}
		const onset = await this.lookAhead();
		if (onset) events.push(onset);
		return events;
	}

	// The words heard of the turn in progress so far, as they come.
	transcribed(text: string): void {
		if (this.start !== null) this.text = text;
	}

	// Where the earliest audio it may still put into a turn starts: what came
	// before is in the turns it ended, or silence.
	get kept(): number {
		return this.offset;
	}

	// The absolute position just past the last sample fed.
	get heard(): number {
		return this.now + this.pending.length;
	}

	private get now(): number {
		return this.offset + this.recent.length;
	}

	// Voice activity comes in whole chunks of 256 ms, so speech that starts
	// in one is heard only once it is complete. Between chunks, the last
	// chunk's worth of input is judged from the state before the last whole
	// chunk, without keeping the result, to announce the user's speech up to
	// a chunk sooner.
	private async lookAhead(): Promise<ListenerEvent | null> {
		if (
			this.start !== null ||
			this.announced ||
			this.state.triggered ||
			this.pending.length === 0
		) {
			return null;
		}
		const missing = Vad.chunkSize - this.pending.length;
		if (this.recent.length < missing) return null;
		const window = new Float32Array(Vad.chunkSize);
		window.set(this.recent.view(this.recent.length - missing));
		window.set(this.pending.view(), missing);
		const result = await this.vad.process(window, this.before, this.config);
		if (result.event?.kind !== "start") return null;
		this.announced = true;
		this.trace.event("vad.onset", { probability: result.probability });
		return { kind: "started" };
	}

	// Judges the turn so far, during a pause, and ends it if it sounds
	// finished and the pause has settled.
	private async judge(): Promise<ListenerEvent | null> {
		if (this.silence === null) return null;
		const now = this.now;
		const probability = await this.detector.probability(
			closingSilences(this.audio(now), gap),
		);
		const paused = seconds(now - this.silence);
		this.trace.event("turn.verdict", { probability, silence: paused });
		if (
			paused >= this.patience.settle &&
			probability > this.patience.confidence
		)
			return this.end("complete");
		if (paused >= this.patience.textSettle && finished(this.text))
			return this.end("text");
		return null;
	}

	// The turn's audio up to the absolute sample `to`.
	private audio(to: number): Float32Array {
		const from = Math.min(
			this.recent.length,
			Math.max(0, (this.start ?? this.offset) - this.offset),
		);
		return this.recent
			.view(
				from,
				Math.min(this.recent.length, Math.max(from, to - this.offset)),
			)
			.slice();
	}

	private end(reason: string): ListenerEvent {
		const to = this.silence ?? this.now;
		this.trace.event("turn.end", {
			reason,
			start: seconds(this.start ?? this.offset),
			end: seconds(to),
		});
		const turn = this.audio(to);
		this.start = null;
		this.silence = null;
		this.text = "";
		return { kind: "ended", turn, end: to };
	}

	// Keeps the turn in progress, or else one second for the padding before
	// the next one.
	private trim(): void {
		const keepFrom = this.start ?? this.now - listenRate;
		const drop = keepFrom - this.offset;
		if (drop <= 0) return;
		this.recent.drop(drop);
		this.offset += drop;
	}
}

// Whether the words sound finished: they end a sentence, and not on a
// filler or a conjunction, after which the speaker goes on. The turn
// detector hears only the voice, and the transcriber punctuates by the
// words.
export function finished(text: string): boolean {
	const words = text.trim();
	if (!/[.?!]["'\u201d\u2019)]*$/u.test(words)) return false;
	const last = words.toLowerCase().match(/[\p{L}'-]+(?=[^\p{L}]*$)/u)?.[0];
	return last !== undefined && !trailing.has(last);
}

// Words a sentence the speaker goes on after may end on.
const trailing = new Set([
	"um",
	"uh",
	"hmm",
	"and",
	"but",
	"so",
	"or",
	"because",
	"like",
]);

// The time of a sample, or a span of samples, in seconds.
function seconds(samples: number): number {
	return samples / listenRate;
}
