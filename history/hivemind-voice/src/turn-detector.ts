import ort from "onnxruntime-node";
import { listenRate } from "./audio.ts";
import { logMel, melBins } from "./mel.ts";

// The model sees the last 8 s.
const window = 8 * listenRate;

// Judges from the audio alone whether the user has finished their turn:
// Smart Turn v3.2, which takes Whisper's log-mel spectrogram of the last
// 8 s, zeros in front of a shorter turn.
export class TurnDetector {
	private readonly session: ort.InferenceSession;

	private constructor(session: ort.InferenceSession) {
		this.session = session;
	}

	static async load(path: string): Promise<TurnDetector> {
		return new TurnDetector(
			await ort.InferenceSession.create(path, {
				intraOpNumThreads: 2,
				interOpNumThreads: 1,
			}),
		);
	}

	// How likely `turn`, the user's audio since the turn started, sounds finished.
	async probability(turn: Float32Array): Promise<number> {
		const samples = new Float32Array(window);
		const tail = turn.subarray(Math.max(0, turn.length - window));
		samples.set(tail, window - tail.length);
		const features = logMel(samples, listenRate);
		const input = new ort.Tensor("float32", features, [
			1,
			melBins,
			features.length / melBins,
		]);
		const output = await this.session.run({ input_features: input });
		return (output.logits?.data as Float32Array | undefined)?.[0] ?? 0;
	}
}

// `samples` with each silence inside cut to `gap` samples around its
// middle; a silence at the end stays whole. Silence is a 10 ms frame far
// quieter than the loudest one.
export function closingSilences(
	samples: Float32Array,
	gap: number,
): Float32Array {
	const frame = listenRate / 100;
	const levels: number[] = [];
	for (let from = 0; from < samples.length; from += frame) {
		const slice = samples.subarray(
			from,
			Math.min(samples.length, from + frame),
		);
		let sum = 0;
		for (const sample of slice) sum += sample * sample;
		levels.push(Math.sqrt(sum / slice.length));
	}
	const floor = Math.max(
		0.002,
		levels.reduce((peak, level) => Math.max(peak, level), 0) * 0.02,
	);
	const kept = Math.floor(gap / frame);
	const parts: Float32Array[] = [];
	let index = 0;
	while (index < levels.length) {
		let end = index;
		while (end < levels.length && (levels[end] ?? 0) < floor) end++;
		if (end - index > kept && end < levels.length) {
			parts.push(
				samples.subarray(index * frame, (index + Math.floor(kept / 2)) * frame),
			);
			parts.push(
				samples.subarray(
					(end - (kept - Math.floor(kept / 2))) * frame,
					end * frame,
				),
			);
			index = end;
		} else {
			const next = Math.max(end, index + 1);
			parts.push(
				samples.subarray(index * frame, Math.min(samples.length, next * frame)),
			);
			index = next;
		}
	}
	const result = new Float32Array(
		parts.reduce((sum, part) => sum + part.length, 0),
	);
	let offset = 0;
	for (const part of parts) {
		result.set(part, offset);
		offset += part.length;
	}
	return result;
}
