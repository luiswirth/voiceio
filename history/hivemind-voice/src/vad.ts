import ort from "onnxruntime-node";
import { listenRate } from "./audio.ts";

// Voice activity detection: Silero VAD v6, judged a chunk of 256 ms at a
// time, as eight windows of 32 ms whose probabilities combine by noisy-OR,
// with hysteresis between a threshold to start speech and a lower one to
// end it. Mirrors FluidAudio's streaming VAD, which dotvoice was tuned on.
export class Vad {
	static readonly chunkSize = 4096;
	private static readonly windowSize = 512;
	private static readonly contextSize = 64;
	private readonly session: ort.InferenceSession;
	private readonly rate = new ort.Tensor(
		"int64",
		BigInt64Array.from([BigInt(listenRate)]),
		[],
	);

	private constructor(session: ort.InferenceSession) {
		this.session = session;
	}

	static async load(path: string): Promise<Vad> {
		return new Vad(
			await ort.InferenceSession.create(path, {
				intraOpNumThreads: 1,
				interOpNumThreads: 1,
			}),
		);
	}

	initialState(): VadState {
		return {
			model: new Float32Array(2 * 128),
			context: new Float32Array(Vad.contextSize),
			processed: 0,
			triggered: false,
			silenceStart: null,
		};
	}

	// Judges one chunk of `chunkSize` samples after `state`, and the event it
	// marks, if any, by `config`.
	async process(
		chunk: Float32Array,
		state: VadState,
		config: VadConfig,
	): Promise<VadResult> {
		let model = state.model;
		let context = state.context;
		let silence = 1;
		for (let from = 0; from < Vad.chunkSize; from += Vad.windowSize) {
			const input = new Float32Array(Vad.contextSize + Vad.windowSize);
			input.set(context);
			input.set(chunk.subarray(from, from + Vad.windowSize), Vad.contextSize);
			const output = await this.session.run({
				input: new ort.Tensor("float32", input, [1, input.length]),
				state: new ort.Tensor("float32", model, [2, 1, 128]),
				sr: this.rate,
			});
			silence *=
				1 - ((output.output?.data as Float32Array | undefined)?.[0] ?? 0);
			model = Float32Array.from(output.stateN?.data as Float32Array);
			context = input.slice(input.length - Vad.contextSize);
		}
		return step(1 - silence, { ...state, model, context }, config);
	}
}

export type VadState = {
	model: Float32Array;
	context: Float32Array;
	// Samples judged so far.
	processed: number;
	// Whether speech is going on.
	triggered: boolean;
	// Where the silence began that may end it.
	silenceStart: number | null;
};

export type VadConfig = {
	threshold: number;
	// The probability under which speech may end.
	negativeThreshold: number;
	// Seconds of silence that end speech.
	minSilence: number;
	// Seconds by which events are moved outward.
	padding: number;
};

export const vadConfig: VadConfig = {
	threshold: 0.85,
	negativeThreshold: 0.7,
	minSilence: 0.75,
	padding: 0.1,
};

export type VadEvent = { kind: "start" | "end"; sample: number };
export type VadResult = {
	state: VadState;
	event: VadEvent | null;
	probability: number;
};

// Takes the probability of speech in the chunk after `previous`.
export function step(
	probability: number,
	previous: VadState,
	config: VadConfig,
): VadResult {
	const state = { ...previous, processed: previous.processed + Vad.chunkSize };
	const padding = Math.floor(config.padding * listenRate);
	const minSilence = Math.floor(config.minSilence * listenRate);
	let event: VadEvent | null = null;
	if (probability >= config.threshold) {
		state.silenceStart = null;
		if (!state.triggered) {
			state.triggered = true;
			event = {
				kind: "start",
				sample: Math.max(0, state.processed - padding - Vad.chunkSize),
			};
		}
	} else if (probability < config.negativeThreshold && state.triggered) {
		state.silenceStart ??= state.processed;
		if (state.processed - state.silenceStart >= minSilence) {
			event = {
				kind: "end",
				sample: Math.max(0, state.silenceStart + padding - Vad.chunkSize),
			};
			state.triggered = false;
			state.silenceStart = null;
		}
	}
	return { state, event, probability };
}
