// The engine as a program of its own, for a parent process that holds the
// conversation and owns the audio devices, over Node's IPC channel with
// advanced serialization, so that audio passes as typed arrays. Run it with
// `child_process.fork`. It exits when its parent disconnects.
//
// usage: serve.ts [--trace <file>]
import { parseArgs } from "node:util";
import type { Player } from "./audio.ts";
import { Engine, type FromEngine, type ToEngine } from "./engine.ts";
import { loadModels } from "./models.ts";
import { log, Trace } from "./trace.ts";

// To the parent.
export type FromServer =
	// The models are loaded; the engine listens to nothing yet.
	| { type: "ready" }
	| FromEngine
	// For the speaker.
	| { type: "player"; command: ToPlayer };

// From the parent.
export type ToServer =
	| ToEngine
	// The microphone's samples at `listenRate`, and the position of the
	// first, as `Engine.hear` takes it.
	| { type: "hear"; samples: Float32Array; at?: number }
	// The speaker's report: how many samples it played since the stop it
	// counts as `stops`.
	| { type: "played"; stops: number; samples: number };

// What the speaker is told, which `RemotePlayer` explains.
export type ToPlayer =
	| { type: "play"; samples: Float32Array }
	| { type: "pause" }
	| { type: "resume" }
	| { type: "stop"; stops: number };

// A speaker elsewhere, which is sent what to play and reports how far it
// got. It plays each line behind the one before, and nothing while paused.
// Its playhead counts the samples it played since the last stop; each stop
// is numbered, and a report counts from the one it names, so that a report
// sent before a stop arrived is told from one after.
export class RemotePlayer implements Player {
	private readonly send: (command: ToPlayer) => void;
	private stops = 0;
	private played = 0;
	// Where the last line queued ends.
	private end = 0;
	// The lines queued and not yet played, by where each ends.
	private lines: { end: number; played: () => void }[] = [];

	constructor(send: (command: ToPlayer) => void) {
		this.send = send;
	}

	play(samples: Float32Array, played: () => void): void {
		this.end += samples.length;
		this.lines.push({ end: this.end, played });
		this.send({ type: "play", samples });
	}

	// With nothing queued, it stands where the last line ended, which is
	// where the next one starts.
	get playhead(): number {
		return this.played;
	}

	pause(): void {
		this.send({ type: "pause" });
	}

	resume(): void {
		this.send({ type: "resume" });
	}

	stop(): void {
		this.stops += 1;
		this.played = 0;
		this.end = 0;
		const lines = this.lines;
		this.lines = [];
		this.send({ type: "stop", stops: this.stops });
		for (const line of lines) line.played();
	}

	// The speaker's report.
	report(stops: number, samples: number): void {
		if (stops !== this.stops) return;
		this.played = Math.max(this.played, Math.min(samples, this.end));
		while (this.lines[0] !== undefined && this.lines[0].end <= this.played)
			this.lines.shift()?.played();
	}
}

if (import.meta.main) await serve();

async function serve(): Promise<void> {
	const { values } = parseArgs({ options: { trace: { type: "string" } } });
	if (process.send === undefined)
		throw new Error("serve.ts runs under a parent, through fork");
	const send = (message: FromServer) => process.send?.(message);
	process.on("disconnect", () => process.exit(0));
	const models = await loadModels();
	const trace = new Trace(values.trace ?? null);
	const player = new RemotePlayer((command) =>
		send({ type: "player", command }),
	);
	const engine = new Engine(models, player, send, trace);
	process.on("message", (message: ToServer) => {
		switch (message.type) {
			case "hear":
				void engine.hear(message.samples, message.at);
				return;
			case "played":
				player.report(message.stops, message.samples);
				return;
			default:
				void engine.receive(message);
		}
	});
	log("ready");
	send({ type: "ready" });
}
