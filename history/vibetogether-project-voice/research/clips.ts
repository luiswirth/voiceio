// Plays human turns labeled finished or unfinished (`fetch-human-clips.py`)
// through the listener, each alone, with silence before and `wait` and more
// after, and tells how each ended: a finished one should end soon, an
// unfinished one only by `wait`, since the speaker would go on.
// Prints one JSON line per clip: its name, whether it is finished, why its
// turn ended, and how long after its speech it ended.
//
// usage: node research/clips.ts <settle> <confidence> <clips directory>
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listenRate } from "../src/audio.ts";
import { Listener, patience } from "../src/listener.ts";
import { loadModels } from "../src/models.ts";
import { Trace } from "../src/trace.ts";

const [settle, confidence, directory] = process.argv.slice(2);
if (directory === undefined) {
	console.error("usage: clips.ts <settle> <confidence> <clips directory>");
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

const models = await loadModels();
const clips = fs
	.readdirSync(directory)
	.filter((file) => /^(complete|incomplete)-/.test(file))
	.sort();
for (const clip of clips) {
	const speech = decode(path.join(directory, clip));
	const before = listenRate;
	const samples = new Float32Array(before + speech.length + 5 * listenRate);
	samples.set(speech, before);
	const trace = new Trace();
	let ended: { reason: string; at: number } | null = null;
	let position = 0;
	trace.observe(({ name, fields }) => {
		if (name === "turn.end" && ended === null)
			ended = { reason: String(fields.reason), at: position / listenRate };
	});
	const listener = new Listener(
		models.vad,
		models.detector,
		{ ...patience, settle: Number(settle), confidence: Number(confidence) },
		trace,
	);
	const chunk = 1360;
	for (let i = 0; i < samples.length && ended === null; i += chunk) {
		position = i + chunk;
		await listener.feed(samples.subarray(i, i + chunk));
	}
	const end = (before + speech.length) / listenRate;
	const result = ended as { reason: string; at: number } | null;
	console.log(
		JSON.stringify({
			clip,
			finished: clip.startsWith("complete"),
			reason: result?.reason ?? null,
			after: result === null ? null : Number((result.at - end).toFixed(3)),
		}),
	);
}
process.exit(0);
