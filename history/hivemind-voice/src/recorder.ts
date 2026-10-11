import fs from "node:fs";
import path from "node:path";
import { listenRate, speechRate } from "./audio.ts";
import { FlacWriter } from "./flac.ts";
import type { Trace } from "./trace.ts";

// Records real use into a directory, for research: the microphone's whole
// stream while it is heard, a file for each stretch of contiguous audio,
// and every line the speaker is given, one after another in one file. The
// trace says when each stretch starts and where each line is.
export class Recorder {
	private readonly directory: string;
	private readonly trace: Trace;
	private mic: { writer: FlacWriter; next: number | null } | null = null;
	private stretches = 0;
	private speaker: FlacWriter | null = null;
	private spoken = 0;

	constructor(directory: string, trace: Trace) {
		fs.mkdirSync(directory, { recursive: true });
		this.directory = directory;
		this.trace = trace;
	}

	// The microphone's samples, from the position `at` if the client counts
	// them; a position that does not follow the last starts a new stretch.
	heard(samples: Float32Array, at?: number): void {
		if (this.mic !== null && at !== undefined && at !== this.mic.next)
			this.stopped();
		if (this.mic === null) {
			const file = this.nextFile();
			this.trace.event("record.mic", { file, at });
			this.mic = {
				writer: new FlacWriter(path.join(this.directory, file), listenRate),
				next: null,
			};
		}
		this.mic.writer.write(samples);
		this.mic.next = at === undefined ? null : at + samples.length;
	}

	// Microphone audio that listening missed, which the client has
	// transcribed apart, as a stretch of its own.
	recovered(samples: Float32Array): void {
		this.stopped();
		const file = this.nextFile();
		this.trace.event("record.mic", { file, recovered: true });
		const writer = new FlacWriter(path.join(this.directory, file), listenRate);
		writer.write(samples);
		writer.close();
	}

	// The microphone is no longer heard.
	stopped(): void {
		this.mic?.writer.close();
		this.mic = null;
	}

	// A line for the speaker.
	played(samples: Float32Array): void {
		this.speaker ??= new FlacWriter(
			path.join(this.directory, "speaker.flac"),
			speechRate,
		);
		this.trace.event("record.speaker", {
			offset: this.spoken,
			samples: samples.length,
		});
		this.speaker.write(samples);
		this.spoken += samples.length;
	}

	private nextFile(): string {
		return `mic-${String(++this.stretches).padStart(4, "0")}.flac`;
	}

	close(): void {
		this.stopped();
		this.speaker?.close();
		this.speaker = null;
	}
}
