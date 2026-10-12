import { listenRate, type Player, Samples } from "./audio.ts";
import {
	patience as defaultPatience,
	Listener,
	type Patience,
} from "./listener.ts";
import type { Models } from "./models.ts";
import { Sentences } from "./sentences.ts";
import { Speaker } from "./speaker.ts";
import { log, Trace } from "./trace.ts";

// To the client.
export type FromEngine =
	// The user started speaking; the voice is paused.
	| { type: "speaking" }
	// The line being spoken, as it changes, and null once none is.
	| { type: "line"; text: string | null }
	// While they speak: the turn so far, each replacing the last. The `turn` that follows is final.
	| { type: "partial"; text: string }
	// Before a turn that cut a message: what of it was played.
	| { type: "heard"; message: string; text: string }
	// A turn that transcribes to words; everything not yet played is dropped.
	// A turn the engine doubts is the user's comes with why, and drops
	// nothing: too faint to be their voice, or hesitations alone.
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
export type Doubt = "faint" | "hesitation";

// From the client.
export type ToEngine =
	// Appends text to a message, spoken sentence by sentence. The id is the client's.
	| { type: "say"; message: string; text: string }
	// Completes a message.
	| { type: "end"; message: string }
	// Drops everything not yet played.
	| { type: "stop" }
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
// The least audio a piece of a turn holds before a pause ends it.
const piece = 4 * listenRate;
// The level, in dBFS, that the loudest 100 ms of a turn must reach to be
// the user's for sure: fainter sound may be the speaker's echo left over
// after echo cancellation, or a distant voice, whatever the recognizer
// makes of it. While the speaker plays, fainter sound starts no turn; else
// the turn is doubted. In real use, the user's turns reach about -13 dBFS,
// with the gain control a browser applies to the microphone, and -35
// within 0.25 s; echo stayed under -42.
const faintest = -35;
// How much covered audio is reported at once, at least, between turns.
const reporting = listenRate;

// A stretch of listening: contiguous audio, from the position `from` up to
// `next`, of which everything before `covered` is accounted for.
type Stretch = { from: number; next: number; covered: number };

// A turn in progress, transcribed piece by piece at its pauses, so that
// neither its partial transcripts nor its end wait on all of it: the text of
// the pieces so far, and where they end, in the turn's audio as the listener
// has it and in the engine's `audio`.
type Pieces = { text: Promise<string>; turn: number; audio: number };

// The most audio a partial transcript transcribes after the text settled
// before it.
const longest = 8 * listenRate;
// The span before the longest piece's end in which it is cut.
const quietest = listenRate;
// The frame in which the quietest moment is looked for.
const frame = listenRate / 50;

// How much of the turn before a piece its transcription hears as context.
const context = 2 * listenRate;

// Joins the text of a piece to the text before it. A piece transcribed
// with its context starts lowercase where the sentence goes on, and then
// the full stop that ended the piece before, which had no context after
// it, goes.
function join(before: string, after: string): string {
	if (before === "" || after === "") return before + after;
	const goesOn = /^\p{Ll}/u.test(after);
	return `${goesOn ? before.replace(/\.$/, "") : before} ${after}`;
}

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
	// Whether the turn in progress was told to the client, the voice paused
	// for it: at once, unless the speaker plays, then once it is loud enough.
	private announced = false;
	// How much of the turn's audio the last partial transcript covered.
	private transcribed = 0;
	private partial: Promise<void> | null = null;
	private pieces: Pieces = noPieces();
	// The pieces whose text is known, which the partial transcripts start
	// from, so that they need not wait for a piece's transcription.
	private settled = { text: "", audio: 0 };
	// The furthest the turn was cut, into pieces or for the partials.
	private cutTo = 0;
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
		this.speaker = new Speaker(player, models.speech, trace, (text) =>
			this.send({ type: "line", text }),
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
		// A turn ended early starts a fresh listener too.
		if (epoch !== this.heardEpoch) {
			this.heardEpoch = epoch;
			this.listener = this.newListener();
			this.base = position;
		}
		for (const event of await this.listener.feed(samples)) {
			if (event.kind === "started") await this.userStarted(epoch);
			else if (event.kind === "paused") this.paused(event, epoch);
			else if (!(await this.userEnded(event.turn, epoch))) return;
		}
		if (epoch === this.epoch) {
			this.heardLoud(samples.length);
			this.cutLong();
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
					this.speaker.say(sentence);
				return;
			}
			case "end": {
				if (this.cut.delete(request.message)) return;
				this.current = request.message;
				const rest = this.messages.get(request.message) ?? new Sentences();
				this.messages.delete(request.message);
				for (const sentence of rest.flush()) this.speaker.say(sentence);
				return;
			}
			case "listen": {
				this.trace.event("listen", { on: request.on, why: request.why });
				if (request.on !== this.listening) {
					this.listening = request.on;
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
		// After a piece, with its context, as the next piece is transcribed.
		const { text: before, audio } = this.settled;
		const from = Math.max(0, audio - context);
		const samples = this.audio.view(from).slice();
		const heard = audio === 0 ? 0 : audio - from;
		const turn = this.turns;
		this.partial = this.transcribePartially(
			samples,
			heard,
			before,
			turn,
		).finally(() => {
			this.partial = null;
		});
	}

	private async transcribePartially(
		samples: Float32Array,
		heard: number,
		before: string,
		turn: number,
	): Promise<void> {
		let said: string;
		try {
			said = await this.models.asr.transcribe(samples, heard);
		} catch {
			return;
		}
		// Speech after the settled text that comes out as no words is the
		// recognizer missing it, which a window a little longer does not:
		// the partial before stays.
		if (said === "" || turn !== this.turns || !this.announced) return;
		const text = join(before, said);
		this.send({ type: "partial", text });
	}

	private async userStarted(epoch: number): Promise<void> {
		if (epoch !== this.epoch) return;
		this.speaking = true;
		this.announced = false;
		this.transcribed = 0;
		this.pieces = noPieces();
		this.settled = { text: "", audio: 0 };
		this.cutTo = 0;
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

	// A pause inside the turn ends a piece of it, once the piece is long
	// enough.
	private paused(pause: { into: number; at: number }, epoch: number): void {
		if (epoch !== this.epoch || !this.speaking) return;
		const cut = this.audio.length - (this.listener.heard - pause.at);
		if (cut - this.pieces.audio < piece || pause.into <= this.pieces.turn)
			return;
		this.cutPiece(cut, pause.into);
	}

	// Speech grown to the longest since the last cut is cut at its quietest
	// frame near its end, for the partial transcripts only: their text
	// settles there, so that they need not transcribe the whole piece. The
	// turn's own pieces end only at pauses, where cutting loses no words.
	private cutLong(): void {
		if (!this.speaking) return;
		const end = this.audio.length;
		if (end - this.cutTo < longest) return;
		let cut = end - quietest;
		let least = Number.POSITIVE_INFINITY;
		for (let at = end - quietest; at + frame <= end; at += frame) {
			let sum = 0;
			for (const sample of this.audio.view(at, at + frame)) sum += sample ** 2;
			if (sum < least) {
				least = sum;
				cut = at + frame / 2;
			}
		}
		this.cutTo = cut;
		const { text: before, audio } = this.settled;
		const from = Math.max(0, audio - context);
		const heard = audio === 0 ? 0 : audio - from;
		this.settle(
			this.models.asr
				.transcribe(this.audio.view(from, cut).slice(), heard)
				.then((said) => join(before, said)),
			cut,
		);
	}

	// The text of the turn up to `cut`, once known, is where the partial
	// transcripts start.
	private settle(text: Promise<string>, cut: number): void {
		const turn = this.turns;
		void text.then(
			(settled) => {
				if (turn === this.turns && cut > this.settled.audio)
					this.settled = { text: settled, audio: cut };
			},
			() => {},
		);
	}

	// Ends a piece at `cut` in the engine's audio, `into` the listener's
	// turn, and transcribes it at once.
	private cutPiece(cut: number, into: number): void {
		const from = Math.max(0, this.pieces.audio - context);
		const samples = this.audio.view(from, cut).slice();
		const before = this.pieces.text;
		const began = this.trace.now;
		const heard = this.pieces.audio === 0 ? 0 : this.pieces.audio - from;
		const text = this.models.asr
			.transcribe(samples, heard)
			.then(async (said) => {
				this.trace.event("transcript.piece", {
					text: said,
					took: this.trace.now - began,
				});
				return join(await before, said);
			});
		// A turn dropped before its end leaves its pieces unread.
		text.catch(() => {});
		this.pieces = { text, turn: into, audio: cut };
		this.cutTo = Math.max(this.cutTo, cut);
		this.settle(text, cut);
	}

	// Whether the turn was told, so that listening goes on.
	private async userEnded(
		samples: Float32Array,
		epoch: number,
	): Promise<boolean> {
		if (epoch !== this.epoch) return true;
		const { text, turn } = this.pieces;
		const rest =
			samples.length === 0
				? null
				: {
						before: text,
						samples: samples.subarray(Math.max(0, turn - context)),
						context: turn === 0 ? 0 : turn - Math.max(0, turn - context),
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
			const { text, audio } = this.pieces;
			told = await this.turnEnded({
				before: text,
				samples: this.audio.view(Math.max(0, audio - context)).slice(),
				context: audio === 0 ? 0 : audio - Math.max(0, audio - context),
			});
		} finally {
			this.finishing -= 1;
		}
		if (told) this.cover(to, true);
		else this.restart(this.stretch?.next ?? null);
	}

	// Transcribes the rest of the turn after its pieces, and tells it, or,
	// given null, takes back a pause. Returns whether it did: not when
	// transcription failed.
	private async turnEnded(
		rest: {
			before: Promise<string>;
			samples: Float32Array;
			context: number;
		} | null,
	): Promise<boolean> {
		this.speaking = false;
		this.turns += 1;
		this.audio.clear();
		this.pieces = noPieces();
		this.settled = { text: "", audio: 0 };
		this.cutTo = 0;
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
		// A short turn, with no pieces, is doubted if faint.
		const level = rest.context === 0 ? loudest(rest.samples) : 0;
		let doubt: Doubt | undefined = level < faintest ? "faint" : undefined;
		const began = this.trace.now;
		let text: string;
		try {
			const last =
				rest.samples.length === 0
					? ""
					: await this.models.asr.transcribe(rest.samples, rest.context);
			text = join(await rest.before, last);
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

function noPieces(): Pieces {
	return { text: Promise.resolve(""), turn: 0, audio: 0 };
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

// The level of the loudest 100 ms of audio, in dBFS, in steps of 50 ms.
export function loudest(samples: Float32Array): number {
	const window = listenRate / 10;
	let most = 0;
	for (let from = 0; from < samples.length; from += window / 2) {
		const to = Math.min(samples.length, from + window);
		let sum = 0;
		for (let i = from; i < to; i++) sum += (samples[i] ?? 0) ** 2;
		most = Math.max(most, sum / window);
	}
	return 10 * Math.log10(most || 1e-12);
}
