// What the speech synthesizer produces.
export const speechRate = 24_000;
// What voice activity detection, turn detection and speech recognition consume.
export const listenRate = 16_000;

// The speaker, wherever it is: a browser, or a simulated one.
export interface Player {
	// Queues mono samples at `speechRate` behind what is already queued.
	// `played` runs once they have been heard, or once `stop` discards them.
	play(samples: Float32Array, played: () => void): void;
	// The speaker's position in speech samples. It advances as the speaker
	// plays, and may advance with nothing queued too, but stands still while
	// it is paused. A line queued behind nothing starts at the playhead.
	readonly playhead: number;
	pause(): void;
	resume(): void;
	// Discards everything queued, resets the playhead, and runs again if
	// paused.
	stop(): void;
}

// A growing run of samples, of which the front can be dropped.
export class Samples {
	private data: Float32Array;
	length = 0;

	constructor(capacity = 1 << 16) {
		this.data = new Float32Array(capacity);
	}

	push(samples: Float32Array): void {
		if (this.length + samples.length > this.data.length) {
			let capacity = this.data.length;
			while (capacity < this.length + samples.length) capacity *= 2;
			const data = new Float32Array(capacity);
			data.set(this.view());
			this.data = data;
		}
		this.data.set(samples, this.length);
		this.length += samples.length;
	}

	// Drops the first `count` samples.
	drop(count: number): void {
		const kept = Math.max(0, this.length - count);
		this.data.copyWithin(0, this.length - kept, this.length);
		this.length = kept;
	}

	// Keeps only the last `count` samples.
	keep(count: number): void {
		this.drop(this.length - count);
	}

	clear(): void {
		this.length = 0;
	}

	// The samples from `from` to `to`, without copying.
	view(from = 0, to = this.length): Float32Array {
		return this.data.subarray(from, to);
	}
}

export function concat(parts: Float32Array[]): Float32Array {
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

// The level of the loudest 100 ms of audio, in dBFS, in steps of 50 ms.
export function loudest(samples: Float32Array): number {
	const window = listenRate / 10;
	let most = 0;
	for (let from = 0; from < samples.length; from += window / 2) {
		const to = Math.min(samples.length, from + window);
		let sum = 0;
		for (let i = from; i < to; i++) sum += (samples[i] ?? 0) ** 2;
		most = Math.max(most, sum / window);
	}
	return 10 * Math.log10(most || 1e-12);
}
