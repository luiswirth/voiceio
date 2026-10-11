import fs from "node:fs";

// Writes mono 16-bit audio to a FLAC file as it comes, block by block, so
// that a file cut short by a crash is still readable up to its last block.
// Each block is coded with the fixed predictor that codes it smallest, and
// Rice-coded residuals; silence takes a few bytes. Its length goes into the
// header on closing.
export class FlacWriter {
	private readonly file: number;
	private readonly rate: number;
	private readonly block = new Int16Array(blockSize);
	private filled = 0;
	private frames = 0;
	private samples = 0;

	constructor(path: string, rate: number) {
		this.rate = rate;
		this.file = fs.openSync(path, "w");
		fs.writeSync(this.file, Buffer.from("fLaC"));
		fs.writeSync(this.file, streamInfo(rate, 0));
	}

	// Samples as floats in [-1, 1].
	write(samples: Float32Array): void {
		for (const sample of samples) {
			this.block[this.filled++] = int16(sample);
			if (this.filled === blockSize) this.flush();
		}
	}

	close(): void {
		this.flush();
		fs.writeSync(this.file, streamInfo(this.rate, this.samples), 0, 38, 4);
		fs.closeSync(this.file);
	}

	private flush(): void {
		if (this.filled === 0) return;
		const frame = encodeFrame(this.block.subarray(0, this.filled), this.frames);
		fs.writeSync(this.file, frame);
		this.frames += 1;
		this.samples += this.filled;
		this.filled = 0;
	}
}

const blockSize = 4096;

// A sample as 16-bit PCM.
export function int16(sample: number): number {
	return Math.round(Math.max(-1, Math.min(1, sample)) * 32767);
}
const bitsPerSample = 16;

// The STREAMINFO block, the last metadata block. Frame sizes and the MD5
// signature are left unknown, as the format allows.
function streamInfo(rate: number, samples: number): Buffer {
	const bits = new Bits();
	bits.write(1, 1); // the last metadata block
	bits.write(0, 7); // STREAMINFO
	bits.write(34, 24);
	bits.write(blockSize, 16);
	bits.write(blockSize, 16);
	bits.write(0, 24);
	bits.write(0, 24);
	bits.write(rate, 20);
	bits.write(0, 3); // one channel
	bits.write(bitsPerSample - 1, 5);
	bits.write(Math.floor(samples / 2 ** 32), 4);
	bits.write(samples >>> 0, 32);
	for (let i = 0; i < 4; i++) bits.write(0, 32);
	return Buffer.from(bits.bytes());
}

function encodeFrame(samples: Int16Array, index: number): Uint8Array {
	const bits = new Bits();
	bits.write(0b11111111111110, 14);
	bits.write(0, 1);
	bits.write(0, 1); // fixed block size
	bits.write(0b0111, 4); // the block size follows, less one, in 16 bits
	bits.write(0, 4); // the rate is STREAMINFO's
	bits.write(0, 4); // one channel
	bits.write(0b100, 3); // 16 bits per sample
	bits.write(0, 1);
	for (const byte of utf8Number(index)) bits.write(byte, 8);
	bits.write(samples.length - 1, 16);
	bits.write(crc8(bits.bytes()), 8);
	subframe(bits, samples);
	bits.align();
	bits.write(crc16(bits.bytes()), 16);
	return bits.bytes();
}

// The smallest of a constant, a fixed-predictor and a verbatim subframe.
function subframe(bits: Bits, samples: Int16Array): void {
	if (samples.every((sample) => sample === samples[0])) {
		bits.write(0, 1);
		bits.write(0b000000, 6);
		bits.write(0, 1);
		bits.signed(samples[0] ?? 0, bitsPerSample);
		return;
	}
	let best: { order: number; coding: Coding } | null = null;
	for (let order = 0; order <= 4 && order < samples.length; order++) {
		const coding = rice(residuals(samples, order), samples.length, order);
		const cost = coding.cost + order * bitsPerSample;
		if (best === null || cost < best.coding.cost + best.order * bitsPerSample)
			best = { order, coding };
	}
	if (
		best === null ||
		best.coding.cost + best.order * bitsPerSample >=
			samples.length * bitsPerSample
	) {
		bits.write(0, 1);
		bits.write(0b000001, 6);
		bits.write(0, 1);
		for (const sample of samples) bits.signed(sample, bitsPerSample);
		return;
	}
	const { order, coding } = best;
	bits.write(0, 1);
	bits.write(0b001000 | order, 6);
	bits.write(0, 1);
	for (let i = 0; i < order; i++) bits.signed(samples[i] ?? 0, bitsPerSample);
	bits.write(0b00, 2); // Rice parameters in 4 bits
	bits.write(coding.partitionOrder, 4);
	let at = 0;
	for (const [part, k] of coding.parameters.entries()) {
		bits.write(k, 4);
		const end = at + (coding.counts[part] ?? 0);
		for (; at < end; at++) {
			const u = coding.folded[at] ?? 0;
			bits.unary(Math.floor(u / 2 ** k));
			if (k > 0) bits.write(u % 2 ** k, k);
		}
	}
}

// The residuals of the fixed predictor of an order, from the order-th
// sample on.
function residuals(samples: Int16Array, order: number): Float64Array {
	const out = new Float64Array(samples.length - order);
	for (let i = order; i < samples.length; i++) {
		const s = (j: number) => samples[i - j] ?? 0;
		out[i - order] =
			order === 0
				? s(0)
				: order === 1
					? s(0) - s(1)
					: order === 2
						? s(0) - 2 * s(1) + s(2)
						: order === 3
							? s(0) - 3 * s(1) + 3 * s(2) - s(3)
							: s(0) - 4 * s(1) + 6 * s(2) - 4 * s(3) + s(4);
	}
	return out;
}

type Coding = {
	cost: number;
	partitionOrder: number;
	parameters: number[];
	counts: number[];
	folded: Float64Array;
};

// The cheapest Rice coding of residuals over partitions of the block.
function rice(residual: Float64Array, length: number, order: number): Coding {
	const folded = residual.map((r) => (r >= 0 ? 2 * r : -2 * r - 1));
	let best: Coding | null = null;
	for (let p = 0; p <= 8; p++) {
		const parts = 2 ** p;
		if (length % parts !== 0 || length / parts <= order) break;
		const size = length / parts;
		const parameters: number[] = [];
		const counts: number[] = [];
		let cost = 6;
		let at = 0;
		for (let part = 0; part < parts; part++) {
			const count = part === 0 ? size - order : size;
			// The best parameter is near the log of the mean.
			let sum = 0;
			for (let i = at; i < at + count; i++) sum += folded[i] ?? 0;
			const near = Math.floor(Math.log2(Math.max(1, sum / count)));
			let fewest = Number.POSITIVE_INFINITY;
			let parameter = 0;
			for (let k = Math.max(0, near - 1); k <= Math.min(14, near + 1); k++) {
				let partCost = 4 + count * (k + 1);
				for (let i = at; i < at + count; i++)
					partCost += Math.floor((folded[i] ?? 0) / 2 ** k);
				if (partCost < fewest) {
					fewest = partCost;
					parameter = k;
				}
			}
			parameters.push(parameter);
			counts.push(count);
			cost += fewest;
			at += count;
		}
		if (best === null || cost < best.cost)
			best = { cost, partitionOrder: p, parameters, counts, folded };
	}
	return (
		best ?? {
			cost: Number.POSITIVE_INFINITY,
			partitionOrder: 0,
			parameters: [],
			counts: [],
			folded,
		}
	);
}

// A frame number, coded as UTF-8 codes a character: a lead byte that
// counts the continuation bytes, each with six bits.
function utf8Number(n: number): number[] {
	if (n < 0x80) return [n];
	let continuations = 1;
	while (n >= 2 ** (6 * continuations + 6 - continuations)) continuations++;
	const bytes: number[] = [];
	for (let i = 0; i < continuations; i++) {
		bytes.unshift(0x80 | (n % 64));
		n = Math.floor(n / 64);
	}
	const lead = (0xff << (7 - continuations)) & 0xff;
	return [lead | n, ...bytes];
}

function crc8(bytes: Uint8Array): number {
	let crc = 0;
	for (const byte of bytes) {
		crc ^= byte;
		for (let i = 0; i < 8; i++)
			crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
	}
	return crc;
}

function crc16(bytes: Uint8Array): number {
	let crc = 0;
	for (const byte of bytes) {
		crc ^= byte << 8;
		for (let i = 0; i < 8; i++)
			crc = crc & 0x8000 ? ((crc << 1) ^ 0x8005) & 0xffff : (crc << 1) & 0xffff;
	}
	return crc;
}

// Bits written most significant first.
class Bits {
	private buffer = new Uint8Array(1 << 14);
	private length = 0; // in bits

	write(value: number, count: number): void {
		for (let i = count - 1; i >= 0; i--)
			this.bit(Math.floor(value / 2 ** i) % 2);
	}

	signed(value: number, count: number): void {
		this.write(value < 0 ? value + 2 ** count : value, count);
	}

	unary(zeros: number): void {
		for (let i = 0; i < zeros; i++) this.bit(0);
		this.bit(1);
	}

	align(): void {
		while (this.length % 8 !== 0) this.bit(0);
	}

	bytes(): Uint8Array {
		return this.buffer.slice(0, Math.ceil(this.length / 8));
	}

	private bit(bit: number): void {
		const byte = this.length >> 3;
		if (byte >= this.buffer.length) {
			const grown = new Uint8Array(this.buffer.length * 2);
			grown.set(this.buffer);
			this.buffer = grown;
		}
		if (bit)
			this.buffer[byte] =
				(this.buffer[byte] ?? 0) | (0x80 >> (this.length & 7));
		this.length += 1;
	}
}
