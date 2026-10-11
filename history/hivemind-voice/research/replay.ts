// Replays a recording of real use (`--record`) through the engine as it is
// now, as fast as it runs: each stretch of the microphone, and the turns it
// makes of it, timed by the position in the audio. Writes a trace beside
// nothing, and prints each turn: when it starts and ends, why it ended, and
// its text.
//
// usage: node research/replay.ts <recording directory> [trace file]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listenRate, type Player } from "../src/audio.ts";
import { Engine } from "../src/engine.ts";
import { loadModels } from "../src/models.ts";
import { Trace } from "../src/trace.ts";

const [directory, traceFile] = process.argv.slice(2);
if (directory === undefined) {
	console.error("usage: replay.ts <recording directory> [trace file]");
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

const player: Player = {
	play: (_samples, played) => played(),
	playhead: 0,
	pause: () => {},
	resume: () => {},
	stop: () => {},
};
const models = await loadModels();
const files = fs
	.readdirSync(directory)
	.filter((file) => /^mic-\d+\.flac$/.test(file))
	.sort();
let position = 0;
const trace = new Trace(traceFile ?? null, () => position / listenRate);
const turns: { file: string; end: number; text: string }[] = [];
let file = "";
trace.observe(({ name, fields }) => {
	if (name === "turn.end")
		console.log(
			`${file} ${Number(fields.start).toFixed(1)}–${Number(fields.end).toFixed(1)} s, ${fields.reason}`,
		);
	if (name === "transcript" || name === "transcript.failed")
		console.log(`  ${JSON.stringify(fields.text ?? fields.error)}`);
	if (name === "engine.sent" && fields.type === "turn")
		turns.push({ file, end: position / listenRate, text: String(fields.text) });
});
const engine = new Engine(models, player, () => {}, trace);
for (file of files) {
	const samples = decode(path.join(directory, file));
	await engine.receive({ type: "listen", on: true });
	// A stretch starts afresh, as the client starts it.
	position = 0;
	const chunk = 1360;
	for (let i = 0; i < samples.length; i += chunk) {
		position = i;
		await engine.hear(samples.subarray(i, i + chunk), i);
	}
	position = samples.length;
	// Turning the mic off tells the turn in progress.
	await engine.receive({ type: "listen", on: false });
}
console.log(`${turns.length} turns`);
process.exit(0);
