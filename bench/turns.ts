// How turn detection does on real people's turns: each clip of
// bench/clips.py, labeled finished or unfinished, is heard by the core's turn
// detection, voice activity and the turn detector on their models, followed
// by silence, and it tells whether and when the turn ended. A finished turn
// should end soon after its speech; an unfinished one should be waited out,
// since being cut off is worse than waiting. Words are not heard, so turns
// end on the turn detector or the wait alone.
//
//   just turns [clips directory]
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as ort from "onnxruntime-web/wasm";
import { type Model, SILERO, SMART_TURN } from "voiceio";
import { loadModels } from "../voice/src/models.ts";
import { PATIENCE, type Reason, Turns } from "../voice/src/turns.ts";

const RATE = 16_000;
const dir = process.argv[2] ?? join(import.meta.dirname, ".cache", "clips");
const labels = JSON.parse(
	await readFile(join(dir, "labels.json"), "utf8").catch(() => {
		throw new Error(`no clips in ${dir}: run \`uv run bench/clips.py\``);
	}),
) as Record<string, "finished" | "unfinished">;

/** A model's bytes, fetched once into the bench's cache. */
async function model({ url, integrity }: Model): Promise<Uint8Array> {
	const cache = join(import.meta.dirname, ".cache", "models");
	const file = join(cache, integrity.replace(/[^\w]/g, ""));
	const kept = await readFile(file).catch(() => null);
	if (kept) return new Uint8Array(kept);
	const bytes = new Uint8Array(
		await (await fetch(url, { integrity })).arrayBuffer(),
	);
	await mkdir(cache, { recursive: true });
	await writeFile(file, bytes);
	return bytes;
}

ort.env.wasm.numThreads = 1;
const models = await loadModels(await model(SILERO), await model(SMART_TURN));

/** The silence heard after each clip, past the longest wait. */
const AFTER = PATIENCE.wait + 1;

type Result = {
	clip: string;
	label: "finished" | "unfinished";
	/** When the turn ended, in seconds after its speech last stopped, and why. */
	ended: { after: number; reason: Reason } | null;
};

const results: Result[] = [];
for (const clip of (await readdir(dir)).filter((f) => f.endsWith(".wav"))) {
	const label = labels[clip];
	if (!label) continue;
	const pcm = new Int16Array(
		(await readFile(join(dir, clip))).buffer.slice(44),
	);
	const audio = new Float32Array(pcm.length + AFTER * RATE);
	audio.set(Float32Array.from(pcm, (s) => s / 32768));
	const turns = new Turns(models);
	let silence: number | null = null;
	let ended: Result["ended"] = null;
	const step = RATE / 10;
	for (let i = 0; i < audio.length && !ended; i += step) {
		for (const event of await turns.feed(audio.subarray(i, i + step))) {
			if (event.type === "silence") silence = event.at;
			if (event.type === "speech") silence = null;
			if (event.type === "ended" && silence !== null)
				ended = {
					after: (i + step) / RATE - silence,
					reason: event.reason,
				};
		}
	}
	results.push({ clip, label, ended });
}

const share = (part: number, all: number) =>
	all ? `${((100 * part) / all).toFixed(0)}%` : "-";
const median = (xs: number[]) =>
	xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? Number.NaN;
const finished = results.filter((r) => r.label === "finished");
const unfinished = results.filter((r) => r.label === "unfinished");
const soon = finished.filter((r) => r.ended?.reason === "complete");
const cut = unfinished.filter((r) => r.ended?.reason === "complete");
console.log(
	`finished turns: ${finished.length}, ended by the turn detector ${share(soon.length, finished.length)}, ` +
		`median ${median(soon.map((r) => r.ended?.after ?? 0)).toFixed(2)} s after speech; the rest at the wait, ${PATIENCE.wait} s`,
);
console.log(
	`unfinished turns: ${unfinished.length}, cut off ${share(cut.length, unfinished.length)} (the turn detector heard them finished)`,
);
await writeFile(
	join(import.meta.dirname, ".cache", "turns.json"),
	JSON.stringify(results, null, 1),
);
