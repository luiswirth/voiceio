// The engine as a program of its own, for a parent process that holds the
// conversation and owns the audio devices, over Node's IPC channel with
// advanced serialization, so that audio passes as typed arrays. Run it with
// `child_process.fork`. It exits when its parent disconnects.
//
// With `--record`, it records real use into a directory of its own under
// the one given, named by when it started, with a copy of its trace.
//
// usage: serve.ts [--trace <file>] [--record <directory>]
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { Player } from "./audio.ts";
import { ElevenLabs, elevenLabsKey } from "./elevenlabs.ts";
import { Engine, type FromEngine, type ToEngine } from "./engine.ts";
import { loadModels } from "./models.ts";
import { Recorder } from "./recorder.ts";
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
	const { values } = parseArgs({
		options: { trace: { type: "string" }, record: { type: "string" } },
	});
	if (process.send === undefined)
		throw new Error("serve.ts runs under a parent, through fork");
	const send = (message: FromServer) => process.send?.(message);
	const recording =
		values.record === undefined
			? null
			: path.join(values.record, new Date().toISOString().replace(/:/g, "-"));
	// It speaks with ElevenLabs where there is a key for it, and else with
	// the local synthesizer, which also speaks what ElevenLabs cannot.
	const loaded = await loadModels();
	const key = elevenLabsKey();
	const voice = process.env.ELEVENLABS_VOICE;
	const models =
		key === null
			? loaded
			: { ...loaded, speech: new ElevenLabs(key, loaded.tts, voice) };
	log(key === null ? "speaking with Kokoro" : "speaking with ElevenLabs");
	if (recording !== null) fs.mkdirSync(recording, { recursive: true });
	const trace = new Trace([
		...(values.trace === undefined ? [] : [values.trace]),
		...(recording === null ? [] : [path.join(recording, "trace.jsonl")]),
	]);
	const recorder = recording === null ? null : new Recorder(recording, trace);
	const exit = () => {
		recorder?.close();
		process.exit(0);
	};
	process.on("disconnect", exit);
	process.on("SIGTERM", exit);
	const player = new RemotePlayer((command) => {
		if (command.type === "play") recorder?.played(command.samples);
		send({ type: "player", command });
	});
	const engine = new Engine(models, player, send, trace);
	process.on("message", (message: ToServer) => {
		switch (message.type) {
			case "hear":
				recorder?.heard(message.samples, message.at);
				void engine.hear(message.samples, message.at);
				return;
			case "played":
				player.report(message.stops, message.samples);
				return;
			default:
				if (message.type === "listen" && !message.on) recorder?.stopped();
				if (message.type === "transcribe") recorder?.recovered(message.samples);
				void engine.receive(message);
		}
	});
	log("ready");
	send({ type: "ready" });
}
