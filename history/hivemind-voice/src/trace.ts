import fs from "node:fs";

export type Fields = Record<string, unknown>;

export type TraceEvent = { time: number; name: string; fields: Fields };

// A timestamped record of what happens in a conversation, for measuring it
// afterwards: one JSON object per line, its time in seconds on a monotonic
// clock that starts with the trace. Observers see each event as it is
// recorded.
export class Trace {
	private readonly start = performance.now();
	private readonly clock: (() => number) | null;
	private readonly files: number[];
	private readonly observers: ((event: TraceEvent) => void)[] = [];

	// A trace written to each of `paths`, or kept nowhere if none. Its time is
	// `clock`'s, if given, such as the position in audio fed faster than
	// real time.
	constructor(
		paths: string | null | string[] = null,
		clock: (() => number) | null = null,
	) {
		this.clock = clock;
		this.files = [paths ?? []].flat().map((path) => fs.openSync(path, "w"));
	}

	// Seconds since the trace started.
	get now(): number {
		return this.clock ? this.clock() : (performance.now() - this.start) / 1000;
	}

	event(name: string, fields: Fields = {}): void {
		this.record(name, this.now, fields);
	}

	// Records an event at a time of its own, such as one known in advance.
	record(name: string, time: number, fields: Fields = {}): void {
		if (this.files.length > 0) {
			const sorted = Object.fromEntries(
				Object.entries(fields)
					.filter(([, value]) => value !== undefined)
					.sort(([a], [b]) => (a < b ? -1 : 1)),
			);
			const rest = JSON.stringify(sorted);
			const line = `{"t":${time.toFixed(4)},"event":${JSON.stringify(name)}${rest === "{}" ? "}" : `,${rest.slice(1)}`}\n`;
			for (const file of this.files) fs.writeSync(file, line);
		}
		for (const observer of this.observers) observer({ time, name, fields });
	}

	observe(observer: (event: TraceEvent) => void): void {
		this.observers.push(observer);
	}

	close(): void {
		for (const file of this.files) fs.closeSync(file);
	}
}

// Status, on stderr.
export function log(message: string): void {
	process.stderr.write(`voice: ${message}\n`);
}
