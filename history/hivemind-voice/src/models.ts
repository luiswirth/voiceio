import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { listenRate } from "./audio.ts";
import type { Speech } from "./speaker.ts";
import { log } from "./trace.ts";
import { TurnDetector } from "./turn-detector.ts";
import { Vad } from "./vad.ts";

// sherpa-onnx's Node addon is CommonJS without types.
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");

// Each model is fetched once, at a pinned revision, into the cache.
type Source = {
	repository: string;
	revision: string;
	files: (path: string) => boolean;
};

const sources = {
	// Parakeet TDT 0.6B v3, in sherpa-onnx's int8 export.
	asr: {
		repository: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
		revision: "2bda32ec70b097a55adaa07d9a7173915b43cc78",
		files: (file) => file.endsWith(".onnx") || file === "tokens.txt",
	},
	// Kokoro-82M v1.0, in sherpa-onnx's export.
	tts: {
		repository: "csukuangfj/kokoro-multi-lang-v1_0",
		revision: "f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b",
		files: (file) =>
			["model.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt"].includes(
				file,
			) || file.startsWith("espeak-ng-data/"),
	},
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

// The Kokoro voices, by name, as sherpa-onnx numbers them for v1.0.
const voices = [
	"af_alloy",
	"af_aoede",
	"af_bella",
	"af_heart",
	"af_jessica",
	"af_kore",
	"af_nicole",
	"af_nova",
	"af_river",
	"af_sarah",
	"af_sky",
	"am_adam",
	"am_echo",
	"am_eric",
	"am_fenrir",
	"am_liam",
	"am_michael",
	"am_onyx",
	"am_puck",
	"am_santa",
	"bf_alice",
	"bf_emma",
	"bf_isabella",
	"bf_lily",
	"bm_daniel",
	"bm_fable",
	"bm_george",
	"bm_lewis",
];
export const defaultVoice = "af_heart";

// Transcribes a turn, one at a time.
export class Recognizer {
	private readonly recognizer: SherpaRecognizer;
	private queue: Promise<unknown> = Promise.resolve();

	constructor(recognizer: SherpaRecognizer) {
		this.recognizer = recognizer;
	}

	// The first `context` samples are heard only as what came before: the
	// words that start in them are left out, so that a turn transcribed in
	// pieces reads as one, its words cased and punctuated as within a
	// sentence.
	transcribe(samples: Float32Array, context = 0): Promise<string> {
		const text = this.queue.then(() => this.decode(samples, context));
		this.queue = text.catch(() => {});
		return text;
	}

	private async decode(
		samples: Float32Array,
		context: number,
	): Promise<string> {
		const stream = this.recognizer.createStream();
		stream.acceptWaveform({ sampleRate: listenRate, samples });
		const result = await this.recognizer.decodeAsync(stream);
		if (context === 0) return result.text.trim();
		// Tokens that start a word begin with a space.
		const after = context / listenRate;
		const first = result.tokens.findIndex(
			(token, i) =>
				(result.timestamps[i] ?? 0) >= after && token.startsWith(" "),
		);
		return first < 0 ? "" : result.tokens.slice(first).join("").trim();
	}
}

// Speaks a line, at the synthesizer's own rate, `speechRate`.
export class Synthesizer {
	private readonly tts: SherpaTts;
	private readonly speed: number;

	constructor(tts: SherpaTts, speed: number) {
		this.tts = tts;
		this.speed = speed;
	}

	async synthesize(
		text: string,
		voice = defaultVoice,
		speed = this.speed,
	): Promise<Float32Array> {
		const sid = voices.indexOf(voice);
		if (sid < 0) throw new Error(`unknown voice ${voice}`);
		const audio = await this.tts.generateAsync({ text, sid, speed });
		return audio.samples;
	}

	// In one piece.
	async stream(
		text: string,
		piece: (samples: Float32Array) => void,
	): Promise<void> {
		piece(await this.synthesize(text));
	}
}

export type Models = {
	vad: Vad;
	detector: TurnDetector;
	asr: Recognizer;
	tts: Synthesizer;
	// What the voice speaks with: `tts`, unless replaced.
	speech: Speech;
};

// The models that the voice hears and speaks with, fetched into `cache` on
// first use.
export async function loadModels(
	speed = 1,
	cache = defaultCache(),
): Promise<Models> {
	log("loading models");
	const [asrDirectory, ttsDirectory, turnDirectory] = await Promise.all([
		fetchModel(sources.asr, cache),
		fetchModel(sources.tts, cache),
		fetchModel(sources.turn, cache),
	]);
	const vadPath = await fetchFile(silero, sileroPath(cache));
	const threads = Math.max(1, Math.min(8, os.availableParallelism() / 2));
	const recognizer: SherpaRecognizer =
		await sherpa.OfflineRecognizer.createAsync({
			featConfig: { sampleRate: listenRate, featureDim: 80 },
			modelConfig: {
				transducer: {
					encoder: path.join(asrDirectory, "encoder.int8.onnx"),
					decoder: path.join(asrDirectory, "decoder.int8.onnx"),
					joiner: path.join(asrDirectory, "joiner.int8.onnx"),
				},
				tokens: path.join(asrDirectory, "tokens.txt"),
				modelType: "nemo_transducer",
				numThreads: threads,
			},
		});
	const tts: SherpaTts = await sherpa.OfflineTts.createAsync({
		model: {
			kokoro: {
				model: path.join(ttsDirectory, "model.onnx"),
				voices: path.join(ttsDirectory, "voices.bin"),
				tokens: path.join(ttsDirectory, "tokens.txt"),
				dataDir: path.join(ttsDirectory, "espeak-ng-data"),
				lexicon: path.join(ttsDirectory, "lexicon-us-en.txt"),
			},
			numThreads: threads,
		},
	});
	const synthesizer = new Synthesizer(tts, speed);
	const models: Models = {
		vad: await Vad.load(vadPath),
		detector: await TurnDetector.load(
			path.join(turnDirectory, "smart-turn-v3.2-gpu.onnx"),
		),
		asr: new Recognizer(recognizer),
		tts: synthesizer,
		speech: synthesizer,
	};
	// The first synthesis is slow, so it happens here rather than before the
	// first spoken word.
	await models.tts.synthesize("Ready.");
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

// The parts of sherpa-onnx's API used here.
type SherpaRecognizer = {
	createStream(): {
		acceptWaveform(input: { sampleRate: number; samples: Float32Array }): void;
	};
	decodeAsync(
		stream: unknown,
	): Promise<{ text: string; tokens: string[]; timestamps: number[] }>;
};
type SherpaTts = {
	generateAsync(input: { text: string; sid: number; speed: number }): Promise<{
		samples: Float32Array;
		sampleRate: number;
	}>;
};
