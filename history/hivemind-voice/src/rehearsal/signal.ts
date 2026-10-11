import fs from "node:fs";
import { createRequire } from "node:module";

const sherpa = createRequire(import.meta.url)("sherpa-onnx-node");

// Resamples mono audio from one rate to another, with a windowed-sinc filter.
export function resample(
	samples: Float32Array,
	from: number,
	to: number,
): Float32Array {
	if (from === to || samples.length === 0) return samples;
	const resampler = new sherpa.LinearResampler(from, to);
	return resampler.flush(samples) as Float32Array;
}

// Reads a WAV file as mono samples at `rate`, from its first channel.
export function read(path: string, rate: number): Float32Array {
	const wave = sherpa.readWave(path) as {
		samples: Float32Array;
		sampleRate: number;
	};
	return resample(wave.samples, wave.sampleRate, rate);
}

// `samples` with `seconds` of silence put in at the quietest 10 ms in the
// middle third, as a pause between words.
export function pausing(
	samples: Float32Array,
	seconds: number,
	rate: number,
): Float32Array {
	const frame = rate / 100;
	const first = Math.floor(samples.length / 3 / frame);
	const last = Math.floor((2 * samples.length) / 3 / frame);
	if (last <= first) return samples;
	let quietest = first;
	for (let index = first; index < last; index++) {
		if (
			energy(samples, index * frame, frame) <
			energy(samples, quietest * frame, frame)
		)
			quietest = index;
	}
	const at = quietest * frame + frame / 2;
	const result = new Float32Array(samples.length + Math.floor(seconds * rate));
	result.set(samples.subarray(0, at));
	result.set(samples.subarray(at), at + Math.floor(seconds * rate));
	return result;
}

function energy(samples: Float32Array, from: number, count: number): number {
	let sum = 0;
	for (
		let index = from;
		index < Math.min(samples.length, from + count);
		index++
	) {
		sum += (samples[index] ?? 0) ** 2;
	}
	return sum;
}

// Cuts the silence off both ends, keeping a short margin. Silence is a 10 ms
// frame far quieter than the loudest one, so that a recording's noise floor
// counts as silence too.
export function trim(samples: Float32Array, rate: number): Float32Array {
	const frame = rate / 100;
	const levels: number[] = [];
	for (let from = 0; from < samples.length; from += frame) {
		levels.push(Math.sqrt(energy(samples, from, frame) / frame));
	}
	const floor = Math.max(
		0.003,
		levels.reduce((peak, level) => Math.max(peak, level), 0) * 0.05,
	);
	const first = levels.findIndex((level) => level > floor);
	const last = levels.findLastIndex((level) => level > floor);
	if (first < 0) return new Float32Array(0);
	const margin = rate / 50;
	return samples.slice(
		Math.max(0, first * frame - margin),
		Math.min(samples.length, (last + 1) * frame + margin),
	);
}

// A cough: a burst of filtered noise with a sharp onset and a decay.
export function cough(
	seconds: number,
	rate: number,
	random: Random,
): Float32Array {
	const samples = new Float32Array(Math.floor(seconds * rate));
	let low = 0;
	for (let index = 0; index < samples.length; index++) {
		const time = index / rate;
		const envelope =
			Math.min(1, time / 0.015) * Math.exp(-time / (seconds / 3));
		low += 0.35 * (random.gaussian() - low);
		samples[index] = 0.5 * envelope * low;
	}
	return samples;
}

// Writes 16-bit PCM, one array per channel, all of the same rate.
export function writeWAV(
	channels: Float32Array[],
	rate: number,
	path: string,
): void {
	const frames = Math.max(0, ...channels.map((channel) => channel.length));
	const bytes = frames * channels.length * 2;
	const data = Buffer.alloc(44 + bytes);
	data.write("RIFF", 0);
	data.writeUInt32LE(36 + bytes, 4);
	data.write("WAVEfmt ", 8);
	data.writeUInt32LE(16, 16);
	data.writeUInt16LE(1, 20);
	data.writeUInt16LE(channels.length, 22);
	data.writeUInt32LE(rate, 24);
	data.writeUInt32LE(rate * channels.length * 2, 28);
	data.writeUInt16LE(channels.length * 2, 32);
	data.writeUInt16LE(16, 34);
	data.write("data", 36);
	data.writeUInt32LE(bytes, 40);
	let offset = 44;
	for (let frame = 0; frame < frames; frame++) {
		for (const channel of channels) {
			const sample = channel[frame] ?? 0;
			data.writeInt16LE(
				Math.trunc(Math.max(-1, Math.min(1, sample)) * 32767),
				offset,
			);
			offset += 2;
		}
	}
	fs.writeFileSync(path, data);
}

// A seeded generator, so that a scenario stages the same audio every run.
export class Random {
	private state: bigint;

	constructor(seed: number) {
		this.state = BigInt(seed);
	}

	// SplitMix64.
	next(): bigint {
		const mask = (1n << 64n) - 1n;
		this.state = (this.state + 0x9e3779b97f4a7c15n) & mask;
		let z = this.state;
		z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & mask;
		z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & mask;
		return z ^ (z >> 31n);
	}

	uniform(): number {
		return Number(this.next() >> 40n) / (1 << 24);
	}

	// A standard normal sample, by Box–Muller.
	gaussian(): number {
		const u = Math.max(this.uniform(), 1e-7);
		return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.uniform());
	}
}
