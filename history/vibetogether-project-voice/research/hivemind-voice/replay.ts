// Replays a recording of real use (`--record`) through the engine as it is
// now, as fast as it runs: each stretch of the microphone, and the turns it
// makes of it, timed by the position in the audio. Writes a trace beside
// nothing, and prints each turn: when it starts and ends, why it ended, and
// its text. With `--playing`, the speaker plays throughout, as if the
// user always spoke over the voice. With `--realtime`, it is fed as fast as
// it was recorded, and each turn tells how long after its end it came.
//
// usage: node research/replay.ts [--playing] [--realtime] <recording directory> [trace file]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listenRate, type Player, speechRate } from "../src/audio.ts";
import { elevenLabsKey } from "../src/elevenlabs.ts";
import { Engine } from "../src/engine.ts";
import { loadModels } from "../src/models.ts";
import { Scribe } from "../src/scribe.ts";
import { Trace } from "../src/trace.ts";

const args = process.argv.slice(2);
const playing = args.includes("--playing");
const realtime = args.includes("--realtime");
const [directory, traceFile] = args.filter((arg) => !arg.startsWith("--"));
if (directory === undefined) {
	console.error(
		"usage: replay.ts [--playing] [--realtime] <recording directory> [trace file]",
	);
	process.exit(2);
}

function decode(file: string): Float32Array {
	const raw = execFileSync(
		"ffmpeg",
		[
			"-v",
			"error",
			"-i",
			file,
			"-f",
			"s16le",
			"-ac",
			"1",
			"-ar",
			String(listenRate),
			"-",
		],
		{ maxBuffer: 1 << 30 },
	);
	const pcm = new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
	return Float32Array.from(pcm, (sample) => sample / 32768);
}

// Playing throughout, it never finishes a line.
const player: Player = {
	play: (_samples, played) => {
		if (!playing) played();
	},
	playhead: 0,
	pause: () => {},
	resume: () => {},
	stop: () => {},
};
// Scribe hears the recording, and spends credits: about 140 a minute of audio.
const key = elevenLabsKey();
if (key === null) throw new Error("no ElevenLabs key");
const models = {
	...(await loadModels()),
	transcriber: new Scribe(key),
	// A second of silence for each line, which `player` plays or not.
	speech: {
		stream: async (_text: string, piece: (samples: Float32Array) => void) =>
			piece(new Float32Array(speechRate)),
	},
};
const files = fs
	.readdirSync(directory)
	.filter((file) => /^mic-\d+\.flac$/.test(file))
	.sort();
let position = 0;
const trace = new Trace(traceFile ?? null, () => position / listenRate);
const turns: { file: string; end: number; text: string }[] = [];
let file = "";
// When the last turn ended, by the clock.
let ended = 0;
trace.observe(({ name, fields }) => {
	if (name === "turn.end") {
		ended = performance.now();
		console.log(
			`${file} ${Number(fields.start).toFixed(1)}–${Number(fields.end).toFixed(1)} s, ${fields.reason}`,
		);
	}
	if (name === "transcript" || name === "transcript.failed") {
		const after = realtime
			? `after ${((performance.now() - ended) / 1000).toFixed(2)} s: `
			: "";
		console.log(`  ${after}${JSON.stringify(fields.text ?? fields.error)}`);
	}
	if (name === "engine.sent" && fields.type === "turn")
		turns.push({ file, end: position / listenRate, text: String(fields.text) });
});
// A message to speak, again after each turn drops it.
let messages = 0;
const speak = () => {
	messages += 1;
	const message = String(messages);
	void engine.receive({ type: "say", message, text: "Go on." });
	void engine.receive({ type: "end", message });
};
const engine: Engine = new Engine(
	models,
	player,
	(message) => {
		if (playing && message.type === "turn" && message.doubt === undefined)
			speak();
	},
	trace,
);
if (playing) {
	speak();
	await engine.receive({ type: "end", message: "1" });
}
for (file of files) {
	const samples = decode(path.join(directory, file));
	await engine.receive({ type: "listen", on: true });
	// A stretch starts afresh, as the client starts it.
	position = 0;
	const chunk = 1360;
	const began = performance.now();
	for (let i = 0; i < samples.length; i += chunk) {
		position = i;
		const wait = i / listenRate - (performance.now() - began) / 1000;
		if (realtime && wait > 0)
			await new Promise((resolve) => setTimeout(resolve, wait * 1000));
		const heard = engine.hear(samples.subarray(i, i + chunk), i);
		if (!realtime) await heard;
	}
	position = samples.length;
	// Turning the mic off tells the turn in progress.
	await engine.receive({ type: "listen", on: false });
}
console.log(`${turns.length} turns`);
process.exit(0);
