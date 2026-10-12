import { listenRate, loudest, type Player, Samples } from "./audio.ts";
import {
	patience as defaultPatience,
	Listener,
	type Patience,
} from "./listener.ts";
import type { Models } from "./models.ts";
import { Sentences } from "./sentences.ts";
import { Speaker } from "./speaker.ts";
import { log, Trace } from "./trace.ts";
import { Windows } from "./windows.ts";

// To the client.
export type FromEngine =
	// The user started speaking; the voice is paused.
	| { type: "speaking" }
	// The line being spoken, as it changes, and the message it is of, and
	// null once none is.
	| { type: "line"; text: string; message: string | null }
	| { type: "line"; text: null }
	// While they speak: the turn so far, each replacing the last. The `turn` that follows is final.
	| { type: "partial"; text: string }
	// Before a turn that cut a message: what of it was played.
	| { type: "heard"; message: string; text: string }
	// A turn that transcribes to words; everything not yet played is dropped.
	// A turn the engine doubts is the user's comes with why, and drops
	// nothing: too faint to be their voice, hesitations alone, or begun while
	// the echo canceller was still cold.
	| { type: "turn"; text: string; doubt?: Doubt }
	// A turn that does not; the voice resumes.
	| { type: "listening" }
	// Answers each `listen`, once it took effect: whether the engine listens.
	// Closing answers after the turn it finished.
	| { type: "mic"; on: boolean }
	// The microphone's audio from `from` to `to`, in positions as `hear`
	// gives them, is accounted for: in the turns sent, or silence. A
	// stretch of listening starts at `from`, and audio before it never
	// reached the stretch, so whatever of it the client kept is the
	// client's to `transcribe`. `to` only grows within a stretch.
	| { type: "covered"; from: number; to: number }
	// Answers `transcribe`, with the text, or why it failed.
	| { type: "transcript"; id: string; text: string }
	| { type: "transcript"; id: string; error: string };

// Why the engine doubts a turn.
export type Doubt = "faint" | "hesitation" | "echo";

// From the client.
export type ToEngine =
	// Appends text to a message, spoken sentence by sentence. The id is the client's.
	| { type: "say"; message: string; text: string }
	// Completes a message.
	| { type: "end"; message: string }
	// Drops everything not yet played.
	| { type: "stop" }
	// Drops a message, what of it plays and what is to come, and plays on
	// with what follows it.
	| { type: "drop"; message: string }
	// Ends the turn in progress now, as if the user had paused: a `turn` or `listening` follows.
	| { type: "finish" }
	// Starts or stops listening to the microphone, stopped at first.
	// Stopping finishes the turn in progress. Why, if given, goes to the
	// trace.
	| { type: "listen"; on: boolean; why?: string }
	// The client sent the user's draft, and what sent it, for the trace only.
	| { type: "sent"; how: string }
	// Transcribes audio apart from listening, as the client recovers what
	// listening missed: a `transcript` with the id answers.
	| { type: "transcribe"; id: string; samples: Float32Array };

// Audio kept before a turn starts, since speech starts before the VAD marks it.
const preroll = listenRate / 2;
// New audio between partial transcripts, and the least a turn needs for one.
const interval = (listenRate * 7) / 10;
const shortest = listenRate;
// The level, in dBFS, that the loudest 100 ms of a turn must reach to be
// the user's for sure: fainter sound may be the speaker's echo left over
// after echo cancellation, or a distant voice, whatever the recognizer
// makes of it. While the speaker plays, fainter sound starts no turn; else
// the turn is doubted. In real use, the user's turns reach about -13 dBFS,
// with the gain control a browser applies to the microphone, and -35
// within 0.25 s; echo stayed under -42.
const faintest = -35;
// How long after the microphone opens a turn begun while the speaker plays
// is doubted: the browser's echo canceller starts cold with each microphone,
// and lets the speaker's voice through until it has adapted.
const cold = listenRate;
// How much covered audio is reported at once, at least, between turns.
const reporting = listenRate;

// A stretch of listening: contiguous audio, from the position `from` up to
// `next`, of which everything before `covered` is accounted for.
type Stretch = { from: number; next: number; covered: number };

// The voice's side of the floor, for a client that holds the conversation
// itself: the user's turns go out, the messages to speak come in. The
// client owns the microphone, whose samples it hands to `hear`, and the
// speaker, given as `player`. The client keeps the microphone's audio
// until it is `covered`, so that none is lost when the engine is.
export class Engine {
	private readonly models: Models;
	private readonly speaker: Speaker;
	private readonly send: (message: FromEngine) => void;
	private readonly trace: Trace;
	private readonly patience: Patience;
	// The messages being spoken, each cut into sentences as it streams.
	private messages = new Map<string, Sentences>();
	// Messages the user cut in on, whose further text is not spoken.
	private readonly cut = new Set<string>();
	// The message whose text was handed to the speaker last.
	private current: string | null = null;
	// What the microphone heard just before the turn in progress, or of it.
	private readonly audio = new Samples();
	private speaking = false;
	// Where the microphone's audio begins since listening started, once heard,
	// and whether the turn in progress began within `cold` of it, while the
	// speaker played.
	private opened: number | null = null;
	private early = false;
	// Whether the turn in progress was told to the client, the voice paused
	// for it: at once, unless the speaker plays, then once it is loud enough.
	private announced = false;
	// How much of the turn's audio the last partial transcript covered.
	private transcribed = 0;
	private partial: Promise<void> | null = null;
	private windows: Windows = this.newWindows();
	// Bumped as each turn ends, so that a late partial is dropped.
	private turns = 0;
	private listening = false;
	// Bumped each time a turn is ended early and each time listening stops,
	// so that the listener starts afresh and its events of before are dropped.
	private epoch = 0;
	// The microphone's input and the client's requests, each handled in order.
	private microphone: Promise<void> = Promise.resolve();
	private requests: Promise<void> = Promise.resolve();
	private listener: Listener;
	private heardEpoch = 0;
	// Where the listener's first sample is.
	private base = 0;
	private stretch: Stretch | null = null;
	// Turns ended early whose transcripts are not sent yet, during which
	// nothing more is covered.
	private finishing = 0;

	constructor(
		models: Models,
		player: Player,
		send: (message: FromEngine) => void,
		trace = new Trace(),
		patience = defaultPatience,
	) {
		this.models = models;
		this.speaker = new Speaker(player, models.speech, trace, (line) =>
			this.send(
				line ? { type: "line", ...line } : { type: "line", text: null },
			),
		);
		this.send = (message) => {
			trace.event("engine.sent", message);
			send(message);
		};
		this.trace = trace;
		this.patience = patience;
		this.listener = this.newListener();
	}

	// Takes the client's request, in order with the ones before it.
	receive(request: ToEngine): Promise<void> {
		this.requests = this.requests
			.then(() => this.handle(request))
			.catch((error) => log(`request failed: ${error}`));
		return this.requests;
	}

	// Takes the microphone's samples at `listenRate`, in order. `at` is the
	// position of the first, counted by the client; it skips ahead over
	// audio that did not arrive, which starts a new stretch. Without it, the
	// samples follow the ones before.
	hear(samples: Float32Array, at?: number): Promise<void> {
		this.microphone = this.microphone
			.then(() => this.listen(samples, at))
			.catch((error) => log(`listening failed: ${error}`));
		return this.microphone;
	}

	private newWindows(): Windows {
		return new Windows((samples) => this.models.asr.words(samples));
	}

	private newListener(): Listener {
		return new Listener(
			this.models.vad,
			this.models.detector,
			this.patience,
			this.trace,
		);
	}

	private async listen(samples: Float32Array, at?: number): Promise<void> {
		// Not listening, the microphone's input is dropped; listening again
		// starts from a fresh listener, with no turn left open.
		const accepted = this.accept(samples, at);
		if (accepted === null) return;
		const { epoch, position } = accepted;
		this.opened ??= position;
		// A turn ended early starts a fresh listener too.
		if (epoch !== this.heardEpoch) {
			this.heardEpoch = epoch;
			this.listener = this.newListener();
			this.base = position;
		}
		for (const event of await this.listener.feed(samples)) {
			if (event.kind === "started") await this.userStarted(epoch, position);
			else if (!(await this.userEnded(event, epoch))) return;
		}
		if (epoch === this.epoch) {
			this.heardLoud(samples.length);
			// Windows hold speech: a pause, which may end the turn, waits.
			const paused = this.listener.paused;
			if (this.speaking)
				this.windows.grow(
					this.audio,
					paused === null
						? this.audio.length
						: this.audio.length - (this.listener.heard - paused),
				);
		}
		if (epoch === this.epoch && !this.speaking)
			this.cover(this.base + this.listener.kept, false);
	}

	private async handle(request: ToEngine): Promise<void> {
		this.trace.event("engine.received", {
			request:
				request.type === "transcribe"
					? { ...request, samples: request.samples.length }
					: request,
		});
		switch (request.type) {
			case "say": {
				if (this.cut.has(request.message)) return;
				this.current = request.message;
				let sentences = this.messages.get(request.message);
				if (!sentences) {
					sentences = new Sentences();
					this.messages.set(request.message, sentences);
				}
				for (const sentence of sentences.add(request.text))
					this.speaker.say(sentence, { message: request.message });
				return;
			}
			case "end": {
				if (this.cut.delete(request.message)) return;
				this.current = request.message;
				const rest = this.messages.get(request.message) ?? new Sentences();
				this.messages.delete(request.message);
				for (const sentence of rest.flush())
					this.speaker.say(sentence, { message: request.message });
				return;
			}
			case "listen": {
				this.trace.event("listen", { on: request.on, why: request.why });
				if (request.on !== this.listening) {
					this.listening = request.on;
					this.opened = null;
					if (!request.on) {
						await this.finish();
						// Listening again starts a new stretch, with no turn left open.
						if (this.speaking) this.restart(null);
						else {
							if (this.stretch !== null) this.cover(this.stretch.next, true);
							this.stretch = null;
							this.epoch += 1;
							this.audio.clear();
						}
					}
				}
				this.send({ type: "mic", on: this.listening });
				return;
			}
			case "finish":
				await this.finish();
				return;
			case "sent":
				return;
			case "stop":
				this.speaker.stop();
				this.dropMessages();
				return;
			case "drop":
				this.speaker.drop(request.message);
				if (this.messages.delete(request.message))
					this.cut.add(request.message);
				return;
			case "transcribe":
				// Apart from the requests, which a long transcription would hold up.
				void this.transcribe(request.id, request.samples);
				return;
		}
	}

	private async transcribe(id: string, samples: Float32Array): Promise<void> {
		try {
			const text = await this.models.asr.transcribe(samples);
			this.send({ type: "transcript", id, text });
		} catch (error) {
			this.send({ type: "transcript", id, error: String(error) });
		}
	}

	// Takes the microphone's input, ahead of the listener's events for it.
	// Returns null while not listening, or else which stretch of listening it
	// belongs to, and where it starts.
	private accept(
		samples: Float32Array,
		at: number | undefined,
	): { epoch: number; position: number } | null {
		if (!this.listening) return null;
		const position = at ?? this.stretch?.next ?? 0;
		if (this.stretch === null || position !== this.stretch.next)
			this.restart(position);
		const stretch = this.stretch as Stretch | null;
		if (stretch !== null) stretch.next = position + samples.length;
		this.audio.push(samples);
		this.schedulePartial();
		return { epoch: this.epoch, position };
	}

	// Starts a new stretch at `position`, or none, dropping the turn in
	// progress, whose audio the client still keeps.
	private restart(position: number | null): void {
		if (this.speaking) {
			this.speaking = false;
			this.turns += 1;
			if (this.announced) this.speaker.resume();
			this.send({ type: "listening" });
		}
		this.epoch += 1;
		this.audio.clear();
		this.stretch =
			position === null
				? null
				: { from: position, next: position, covered: position };
		if (position !== null)
			this.send({ type: "covered", from: position, to: position });
	}

	// Reports that the stretch is accounted for up to `to`: at once, or once
	// enough is.
	private cover(to: number, now: boolean): void {
		const stretch = this.stretch;
		if (stretch === null || this.finishing > 0) return;
		const covered = Math.min(to, stretch.next);
		if (covered <= stretch.covered) return;
		if (!now && covered - stretch.covered < reporting) return;
		stretch.covered = covered;
		this.send({ type: "covered", from: stretch.from, to: covered });
	}

	private schedulePartial(): void {
		if (!this.speaking) {
			this.audio.keep(Math.min(this.audio.length, preroll));
			return;
		}
		if (
			this.partial ||
			this.audio.length < shortest ||
			this.audio.length - this.transcribed < interval
		)
			return;
		this.transcribed = this.audio.length;
		const turn = this.turns;
		this.partial = this.transcribePartially(
			this.windows.partial(this.audio),
			turn,
		).finally(() => {
			this.partial = null;
		});
	}

	private async transcribePartially(
		partial: Promise<string>,
		turn: number,
	): Promise<void> {
		let text: string;
		try {
			text = await partial;
		} catch {
			return;
		}
		if (text === "" || turn !== this.turns || !this.announced) return;
		this.send({ type: "partial", text });
	}

	private async userStarted(epoch: number, position: number): Promise<void> {
		if (epoch !== this.epoch) return;
		this.speaking = true;
		this.early =
			this.speaker.busy && position - (this.opened ?? position) < cold;
		this.announced = false;
		this.transcribed = 0;
		this.windows = this.newWindows();
		if (!this.speaker.busy) this.announce();
	}

	// Tells the turn in progress, once the latest audio is loud enough.
	private heardLoud(samples: number): void {
		if (!this.speaking || this.announced) return;
		const from = Math.max(0, this.audio.length - samples - listenRate / 10);
		if (loudest(this.audio.view(from)) >= faintest) this.announce();
	}

	private announce(): void {
		this.announced = true;
		this.speaker.pause();
		this.send({ type: "speaking" });
	}

	// Whether the turn was told, so that listening goes on.
	private async userEnded(
		ended: { turn: Float32Array; end: number },
		epoch: number,
	): Promise<boolean> {
		if (epoch !== this.epoch) return true;
		const windows = this.windows;
		// Up to where its speech ended, which the trailing silence follows.
		const end = this.audio.length - (this.listener.heard - ended.end);
		const rest =
			ended.turn.length === 0
				? null
				: {
						windows,
						samples: this.audio
							.view(windows.next, Math.max(windows.next, end))
							.slice(),
						level: windows.started ? 0 : loudest(ended.turn),
					};
		if (await this.turnEnded(rest)) return true;
		// Its audio goes back to the client, as audio that reached no stretch.
		this.restart(this.stretch?.next ?? null);
		return false;
	}

	// Ends the turn in progress before the listener does, with what was heard
	// of it so far.
	private async finish(): Promise<void> {
		if (!this.speaking) return;
		this.epoch += 1;
		const to = this.stretch?.next ?? 0;
		this.finishing += 1;
		let told: boolean;
		try {
			const windows = this.windows;
			told = await this.turnEnded({
				windows,
				samples: this.audio.view(windows.next).slice(),
				level: windows.started ? 0 : loudest(this.audio.view()),
			});
		} finally {
			this.finishing -= 1;
		}
		if (told) this.cover(to, true);
		else this.restart(this.stretch?.next ?? null);
	}

	// Transcribes the rest of the turn after its windows, and tells it, or,
	// given null, takes back a pause. Returns whether it did: not when
	// transcription failed.
	private async turnEnded(
		rest: {
			windows: Windows;
			samples: Float32Array;
			// The loudest of a turn shorter than a window, which is doubted
			// if faint, and 0 for one longer.
			level: number;
		} | null,
	): Promise<boolean> {
		this.speaking = false;
		this.turns += 1;
		this.audio.clear();
		this.windows = this.newWindows();
		// The recognizer takes one transcription at a time.
		await this.partial;
		// A turn too faint to be told, heard while the speaker played.
		if (!this.announced) {
			this.trace.event("turn.faint", {
				level: rest === null ? null : loudest(rest.samples),
			});
			this.send({ type: "listening" });
			return true;
		}
		// A pause taken back, when the listener heard speech too early.
		if (rest === null) {
			this.speaker.resume();
			this.send({ type: "listening" });
			return true;
		}
		const level = rest.level;
		let doubt: Doubt | undefined = level < faintest ? "faint" : undefined;
		const began = this.trace.now;
		let text: string;
		try {
			text = await rest.windows.text(rest.samples);
		} catch (error) {
			log(`transcription failed: ${error}`);
			this.trace.event("transcript.failed", { error: String(error) });
			this.speaker.resume();
			this.send({ type: "listening" });
			return false;
		}
		this.trace.event("transcript", { text, took: this.trace.now - began });
		if (text === "") {
			this.speaker.resume();
			this.send({ type: "listening" });
			return true;
		}
		if (hesitation(text)) doubt ??= "hesitation";
		if (this.early) doubt ??= "echo";
		if (doubt !== undefined) {
			this.trace.event("turn.doubted", { doubt, level });
			this.speaker.resume();
			this.send({ type: "turn", text, doubt });
			return true;
		}
		const { heard, cut } = this.speaker.stop();
		if (this.current !== null && (cut || this.messages.has(this.current))) {
			this.send({ type: "heard", message: this.current, text: heard });
		}
		this.dropMessages();
		this.send({ type: "turn", text });
		return true;
	}

	// Cuts every message being spoken, so that none of its further text is.
	private dropMessages(): void {
		for (const message of this.messages.keys()) this.cut.add(message);
		this.messages = new Map();
	}
}

// Whether the words are hesitations only, such as "Hmm." or "Uh, um":
// sounds made while thinking, which say nothing. A backchannel such as
// "Mhm" or "Uh-huh" does say something, and is none.
export function hesitation(text: string): boolean {
	const words = text.toLowerCase().match(/[\p{L}\x27-]+/gu) ?? [];
	return (
		words.length > 0 &&
		words.every((word) => /^(h+m+|u+h*m*|e+r+m*|a+h+)$/.test(word))
	);
}
