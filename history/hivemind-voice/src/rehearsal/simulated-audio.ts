import { listenRate, type Player, speechRate } from "../audio.ts";
import type { Trace } from "../trace.ts";
import { Random, resample } from "./signal.ts";

type Line = { start: number; samples: Float32Array; played: () => void };

// A microphone and a speaker in software, running in real time.
//
// The speaker behaves as a browser's player does: its playhead advances
// with the clock while it runs, a line starts where the previous one ends
// or else now, and pausing holds both. What it plays goes on a tape, one
// sample per instant since the start, from which the microphone takes its
// echo. The microphone delivers chunks of `chunk` samples: the staged
// user's audio, the echo and a noise floor.
//
// Times in the trace are the trace's own; the tape and the microphone both
// start at `origin`.
export class SimulatedAudio implements Player {
	// About 85 ms, as dotvoice's microphone delivered.
	static readonly chunk = 1365;

	private readonly trace: Trace;
	private readonly echo: number;
	// The noise floor as an RMS amplitude.
	private readonly noise: number;
	private readonly random: Random;
	origin: number | null = null;
	private running = true;
	private head = 0;
	private lines: Line[] = [];
	// What the speaker played, at `speechRate`, from `origin`.
	private tape: number[] = [];
	private audible = false;
	// What was audible since the last stop.
	private segment: number[] = [];
	private readonly segments: number[][] = [];
	// The user's audio, at `listenRate`, from `origin`.
	private user: number[] = [];
	// What the microphone delivered.
	private readonly input: number[] = [];
	private finished = false;

	constructor(trace: Trace, echo: number, noise: number | null, seed = 1) {
		this.trace = trace;
		this.echo = echo;
		this.noise = noise === null ? 0 : 10 ** (noise / 20);
		this.random = new Random(seed);
	}

	// Starts the clock, and delivers the microphone's chunks to `hear` in
	// real time until `finish`.
	start(hear: (samples: Float32Array) => void): void {
		const origin = this.trace.now;
		this.origin = origin;
		this.trace.record("audio.start", origin);
		void this.listen(origin, hear);
	}

	// Player

	play(samples: Float32Array, played: () => void): void {
		this.update(() => {
			const start = Math.max(
				this.head,
				this.lines.at(-1) ? lineEnd(this.lines.at(-1) as Line) : 0,
			);
			this.lines.push({ start, samples, played });
			return [];
		});
	}

	get playhead(): number {
		this.update(() => []);
		return this.head;
	}

	pause(): void {
		this.update(() => {
			this.running = false;
			return this.silence("pause");
		});
	}

	resume(): void {
		this.update(() => {
			this.running = true;
			return [];
		});
	}

	stop(): void {
		this.update(() => {
			const ended = this.silence("stop");
			const discarded = this.lines.map((line) => line.played);
			this.lines = [];
			this.head = 0;
			this.running = true;
			this.segments.push(this.segment);
			this.segment = [];
			const segment = this.segments.length - 1;
			return [
				...ended,
				() => this.trace.event("audio.stop", { segment }),
				...discarded,
			];
		});
	}

	// Staging

	// Mixes `samples`, at `listenRate`, into what the user says, from the
	// trace time `time` or, if the microphone has already passed it, from the
	// first sample it has not delivered. Returns the time it starts at.
	say(samples: Float32Array, time: number): number {
		const origin = this.origin ?? 0;
		const start = Math.max(
			this.input.length,
			Math.round((time - origin) * listenRate),
		);
		while (this.user.length < start + samples.length) this.user.push(0);
		for (let index = 0; index < samples.length; index++) {
			this.user[start + index] =
				(this.user[start + index] ?? 0) + (samples[index] ?? 0);
		}
		return origin + start / listenRate;
	}

	// Ends the microphone stream.
	finish(): void {
		this.finished = true;
	}

	// The microphone's input and the speaker's output, both at `listenRate`.
	recording(): { input: Float32Array; output: Float32Array } {
		return {
			input: Float32Array.from(this.input),
			output: resample(Float32Array.from(this.tape), speechRate, listenRate),
		};
	}

	// What was audible between consecutive stops, the last one included, at
	// `speechRate`.
	playedSegments(): Float32Array[] {
		return [...this.segments, this.segment].map((segment) =>
			Float32Array.from(segment),
		);
	}

	// Internals

	private async listen(
		origin: number,
		hear: (samples: Float32Array) => void,
	): Promise<void> {
		let delivered = 0;
		while (!this.finished) {
			const due = origin + (delivered + SimulatedAudio.chunk) / listenRate;
			const wait = due - this.trace.now;
			if (wait > 0)
				await new Promise((resolve) => setTimeout(resolve, wait * 1000));
			if (this.finished) return;
			let samples: Float32Array = new Float32Array(0);
			this.update(() => {
				samples = this.capture(delivered, SimulatedAudio.chunk);
				for (const sample of samples) this.input.push(sample);
				return [];
			});
			hear(samples);
			delivered += SimulatedAudio.chunk;
		}
	}

	// The microphone's signal over `count` samples from `from`.
	private capture(from: number, count: number): Float32Array {
		const samples = new Float32Array(count);
		for (let index = 0; index < count; index++) {
			const position = from + index;
			let sample = this.user[position] ?? 0;
			if (this.echo > 0) {
				// The tape at `speechRate`, read at a fractional position.
				const exact = (position * speechRate) / listenRate;
				const lower = Math.floor(exact);
				const fraction = exact - lower;
				if (lower + 1 < this.tape.length) {
					sample +=
						this.echo *
						((this.tape[lower] ?? 0) * (1 - fraction) +
							(this.tape[lower + 1] ?? 0) * fraction);
				}
			}
			if (this.noise > 0) sample += this.noise * this.random.gaussian();
			samples[index] = sample;
		}
		return samples;
	}

	// Brings the speaker up to now, applies `change`, and then runs the
	// callbacks and trace records both produced.
	private update(change: () => (() => void)[]): void {
		const now = this.trace.now;
		const work: (() => void)[] = [];
		if (this.origin !== null)
			work.push(...this.render(Math.round((now - this.origin) * speechRate)));
		work.push(...change());
		for (const item of work) item();
	}

	// Plays the speaker up to the tape position `to`.
	private render(to: number): (() => void)[] {
		const count = to - this.tape.length;
		const origin = this.origin;
		if (count <= 0 || origin === null) return [];
		const work: (() => void)[] = [];
		if (!this.running) {
			for (let index = 0; index < count; index++) this.tape.push(0);
			return work;
		}
		const from = this.head;
		const output = new Float32Array(count);
		// Walk the audible and silent stretches in order, noting each change.
		let cursor = from;
		const tapeLength = this.tape.length;
		const mark = (audible: boolean, position: number) => {
			if (audible === this.audible) return;
			this.audible = audible;
			const time = origin + (tapeLength + position - from) / speechRate;
			const name = audible ? "voice.start" : "voice.end";
			work.push(() =>
				this.trace.record(name, time, audible ? {} : { cause: "drained" }),
			);
		};
		for (const line of this.lines) {
			if (lineEnd(line) <= from || line.start >= from + count) continue;
			const start = Math.max(line.start, from);
			const end = Math.min(lineEnd(line), from + count);
			if (start > cursor) mark(false, cursor);
			mark(true, start);
			for (let position = start; position < end; position++) {
				const sample = line.samples[position - line.start] ?? 0;
				output[position - from] = sample;
				this.segment.push(sample);
			}
			cursor = end;
		}
		if (cursor < from + count) mark(false, cursor);
		while (this.lines[0] && lineEnd(this.lines[0]) <= from + count) {
			const line = this.lines.shift() as Line;
			work.push(line.played);
		}
		this.head += count;
		for (const sample of output) this.tape.push(sample);
		return work;
	}

	// Marks the voice silent from now on, if it was audible.
	private silence(cause: string): (() => void)[] {
		if (!this.audible || this.origin === null) return [];
		this.audible = false;
		const time = this.origin + this.tape.length / speechRate;
		return [() => this.trace.record("voice.end", time, { cause })];
	}
}

function lineEnd(line: Line): number {
	return line.start + line.samples.length;
}
