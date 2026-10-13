// Every pause the user made in a recording of real use (`--record`), with
// the turn detector's verdict at each chunk through it, for weighing turn
// end policies offline without spending anything. The listener runs as
// live, except that the turn detector never ends a turn: only `wait` does,
// so that each verdict sees the context it had live up to the pause.
// Writes one JSON line per pause: the stretch's file, where the speech before
// it started and ended, the loudest 100 ms of that speech, the verdicts as
// [silence, probability], and where speech resumed, if it did within the
// stretch.
//
// With `--settle` and `--confidence`, the turn detector ends turns as live
// with that patience, and each pause tells the silence at which it ended
// the turn, if it did.
//
// usage: node research/pauses.ts [--settle <seconds> --confidence <probability>] <recording directory> <output file>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listenRate, loudest } from "../src/audio.ts";
import { Listener, patience } from "../src/listener.ts";
import { loadModels } from "../src/models.ts";
import { Trace } from "../src/trace.ts";

const args = process.argv.slice(2);
const option = (name: string, absent: number): number => {
	const at = args.indexOf(name);
	return at < 0 ? absent : Number(args.splice(at, 2)[1]);
};
const settle = option("--settle", patience.settle);
const confidence = option("--confidence", 2);
const [directory, output] = args;
if (directory === undefined || output === undefined) {
	console.error("usage: pauses.ts <recording directory> <output file>");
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

type Pause = {
	file: string;
	speech: number;
	silence: number;
	level: number;
	verdicts: [number, number][];
	resumed: number | null;
	ended?: number;
};

const models = await loadModels();
const out = fs.openSync(output, "w");
const files = fs
	.readdirSync(directory)
	.filter((file) => /^mic-\d+\.flac$/.test(file))
	.sort();
for (const file of files) {
	const samples = decode(path.join(directory, file));
	if (samples.length < listenRate) continue;
	const trace = new Trace();
	const listener = new Listener(
		models.vad,
		models.detector,
		{ ...patience, settle, confidence },
		trace,
	);
	let speech = 0;
	let pause: Pause | null = null;
	const flush = () => {
		if (pause) fs.writeSync(out, `${JSON.stringify(pause)}\n`);
		pause = null;
	};
	trace.observe(({ name, fields }) => {
		if (name === "vad.start") {
			const at = Number(fields.audio);
			if (pause) pause.resumed = at;
			flush();
			speech = at;
		} else if (name === "vad.end") {
			const at = Number(fields.audio);
			pause = {
				file,
				speech,
				silence: at,
				level: loudest(
					samples.subarray(
						Math.round(speech * listenRate),
						Math.round(at * listenRate),
					),
				),
				verdicts: [],
				resumed: null,
			};
		} else if (name === "turn.end" && pause && fields.reason === "complete") {
			pause.ended = pause.verdicts.at(-1)?.[0] ?? 0;
		} else if (name === "turn.verdict" && pause) {
			pause.verdicts.push([
				Number(Number(fields.silence).toFixed(3)),
				Number(Number(fields.probability).toFixed(4)),
			]);
		}
	});
	const chunk = 1360;
	for (let i = 0; i < samples.length; i += chunk)
		await listener.feed(samples.subarray(i, i + chunk));
	flush();
}
fs.closeSync(out);
process.exit(0);
