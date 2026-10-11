import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { int16 } from "../src/flac.ts";
import { Recorder } from "../src/recorder.ts";
import { Trace, type TraceEvent } from "../src/trace.ts";

const ffmpeg = (() => {
	try {
		execFileSync("ffmpeg", ["-version"]);
		return true;
	} catch {
		return false;
	}
})();

// What ffmpeg decodes a FLAC file to, as 16-bit samples.
function decode(file: string): Int16Array {
	const raw = execFileSync(
		"ffmpeg",
		["-v", "error", "-i", file, "-f", "s16le", "-"],
		{
			maxBuffer: 1 << 26,
		},
	);
	return new Int16Array(raw.buffer, raw.byteOffset, raw.byteLength / 2);
}

test("a recording keeps every stretch of the microphone and every line, losslessly", async () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), "recorder-"));
	const trace = new Trace();
	const events: TraceEvent[] = [];
	trace.observe((event) => events.push(event));
	const recorder = new Recorder(directory, trace);
	// Speech-like noise, silence, and a stretch longer than many blocks.
	const noise = Float32Array.from(
		{ length: 50_000 },
		(_, i) => Math.sin(i / 7) * 0.3 + (Math.random() - 0.5) * 0.1,
	);
	const silence = new Float32Array(40_000);
	recorder.heard(noise.subarray(0, 30_000), 100);
	recorder.heard(noise.subarray(30_000), 30_100);
	recorder.heard(silence, 90_000); // a gap: a new stretch
	recorder.recovered(noise.subarray(0, 1000));
	recorder.played(noise.subarray(0, 5000));
	recorder.played(silence.subarray(0, 300));
	recorder.close();
	assert.deepEqual(
		events.map(({ name, fields }) => [name, fields]),
		[
			["record.mic", { file: "mic-0001.flac", at: 100 }],
			["record.mic", { file: "mic-0002.flac", at: 90_000 }],
			["record.mic", { file: "mic-0003.flac", recovered: true }],
			["record.speaker", { offset: 0, samples: 5000 }],
			["record.speaker", { offset: 5000, samples: 300 }],
		],
	);
	assert.deepEqual(fs.readdirSync(directory).sort(), [
		"mic-0001.flac",
		"mic-0002.flac",
		"mic-0003.flac",
		"speaker.flac",
	]);
	if (!ffmpeg) return;
	const pcm = (samples: Float32Array) => Int16Array.from(samples, int16);
	assert.deepEqual(decode(path.join(directory, "mic-0001.flac")), pcm(noise));
	assert.deepEqual(decode(path.join(directory, "mic-0002.flac")), pcm(silence));
	assert.deepEqual(
		decode(path.join(directory, "speaker.flac")),
		pcm(
			Float32Array.of(...noise.subarray(0, 5000), ...silence.subarray(0, 300)),
		),
	);
});
