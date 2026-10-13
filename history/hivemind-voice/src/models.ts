import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "./trace.ts";
import { TurnDetector } from "./turn-detector.ts";
import { Vad } from "./vad.ts";

// Each model is fetched once, at a pinned revision, into the cache.
type Source = {
	repository: string;
	revision: string;
	files: (path: string) => boolean;
};

const sources = {
	// Smart Turn v3.2, unquantized.
	turn: {
		repository: "pipecat-ai/smart-turn-v3",
		revision: "f766f81d3cfdf7737ac64aad813d91bbfd56bf93",
		files: (file) => file === "smart-turn-v3.2-gpu.onnx",
	},
} satisfies Record<string, Source>;

// Silero VAD v6.2.1 lives on GitHub, not Hugging Face.
const silero =
	"https://github.com/snakers4/silero-vad/raw/v6.2.1/src/silero_vad/data/silero_vad.onnx";

// The local models, which tell when the user speaks and when they are
// done, fetched into `cache` on first use.
export async function loadModels(
	cache = defaultCache(),
): Promise<{ vad: Vad; detector: TurnDetector }> {
	log("loading models");
	const turnDirectory = await fetchModel(sources.turn, cache);
	const vadPath = await fetchFile(silero, sileroPath(cache));
	const models = {
		vad: await Vad.load(vadPath),
		detector: await TurnDetector.load(
			path.join(turnDirectory, "smart-turn-v3.2-gpu.onnx"),
		),
	};
	log("models loaded");
	return models;
}

// Whether the models are in `cache` already, so that loading them fetches
// nothing.
export function modelsFetched(cache = defaultCache()): boolean {
	return (
		Object.values(sources).every((source) =>
			fs.existsSync(path.join(modelDirectory(source, cache), ".complete")),
		) && fs.existsSync(sileroPath(cache))
	);
}

function sileroPath(cache: string): string {
	return path.join(cache, "silero-vad-v6.2.1", "silero_vad.onnx");
}

function modelDirectory(source: Source, cache: string): string {
	return path.join(
		cache,
		source.repository.replace("/", "--"),
		source.revision,
	);
}

function defaultCache(): string {
	return path.join(
		process.env.XDG_CACHE_HOME ?? path.join(os.homedir(), ".cache"),
		"hivemind-voice",
	);
}

// The files of a Hugging Face repository at its revision, into the cache.
// Returns their directory.
async function fetchModel(source: Source, cache: string): Promise<string> {
	const revision = source.revision;
	const directory = modelDirectory(source, cache);
	const done = path.join(directory, ".complete");
	if (fs.existsSync(done)) return directory;
	const response = await fetch(
		`https://huggingface.co/api/models/${source.repository}/tree/${revision}?recursive=true`,
	);
	if (!response.ok)
		throw new Error(`cannot list ${source.repository}: ${response.status}`);
	const entries = (await response.json()) as { type: string; path: string }[];
	const files = entries.filter(
		(entry) => entry.type === "file" && source.files(entry.path),
	);
	log(`fetching ${source.repository}, ${files.length} files`);
	for (const file of files) {
		await fetchFile(
			`https://huggingface.co/${source.repository}/resolve/${revision}/${file.path}`,
			path.join(directory, file.path),
		);
	}
	fs.writeFileSync(done, "");
	return directory;
}

async function fetchFile(url: string, destination: string): Promise<string> {
	if (fs.existsSync(destination)) return destination;
	const response = await fetch(url);
	if (!response.ok) throw new Error(`cannot fetch ${url}: ${response.status}`);
	fs.mkdirSync(path.dirname(destination), { recursive: true });
	const partial = `${destination}.partial`;
	fs.writeFileSync(partial, Buffer.from(await response.arrayBuffer()));
	fs.renameSync(partial, destination);
	return destination;
}
