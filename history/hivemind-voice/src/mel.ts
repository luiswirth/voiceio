// Whisper's log-mel spectrogram, as `transformers`' `WhisperFeatureExtractor`
// computes it with `do_normalize`: the waveform scaled to zero mean and unit
// variance, a centered short-time Fourier transform with a periodic Hann
// window and reflected padding, the power spectrum through Slaney-style mel
// filters, log10, clamped to 8 below its peak, and scaled by (x + 4) / 4.
// The last frame is dropped, so `samples` of n make n / hop frames.

const fftSize = 400;
const hop = 160;
const bins = fftSize / 2 + 1;
export const melBins = 80;

export function logMel(samples: Float32Array, rate = 16_000): Float32Array {
	const n = samples.length;
	let mean = 0;
	for (const sample of samples) mean += sample;
	mean /= n;
	let variance = 0;
	for (const sample of samples) variance += (sample - mean) ** 2;
	variance /= n;
	const scale = 1 / Math.sqrt(variance + 1e-7);

	// Reflected padding of half a window on each side.
	const pad = fftSize / 2;
	const padded = new Float64Array(n + 2 * pad);
	for (let index = 0; index < padded.length; index++) {
		let source = index - pad;
		if (source < 0) source = -source;
		if (source >= n) source = 2 * (n - 1) - source;
		padded[index] = ((samples[source] ?? 0) - mean) * scale;
	}

	const frames = Math.floor(n / hop); // one more, the last, is dropped
	const filters = melFilters(rate);
	const support = new Int32Array(2 * melBins);
	for (let filter = 0; filter < melBins; filter++) {
		let from = 0;
		while (from < bins && filters[filter * bins + from] === 0) from++;
		let to = bins;
		while (to > from && filters[filter * bins + to - 1] === 0) to--;
		support[2 * filter] = from;
		support[2 * filter + 1] = to;
	}
	const window = hann();
	const real = new Float64Array(fftSize);
	const imaginary = new Float64Array(fftSize);
	const power = new Float64Array(bins);
	const mel = new Float64Array(melBins * frames);
	let peak = -Infinity;
	for (let frame = 0; frame < frames; frame++) {
		for (let index = 0; index < fftSize; index++) {
			real[index] = (padded[frame * hop + index] ?? 0) * (window[index] ?? 0);
			imaginary[index] = 0;
		}
		fft(real, imaginary);
		for (let bin = 0; bin < bins; bin++) {
			power[bin] = (real[bin] ?? 0) ** 2 + (imaginary[bin] ?? 0) ** 2;
		}
		for (let filter = 0; filter < melBins; filter++) {
			let sum = 0;
			const row = filter * bins;
			// Each filter is zero outside its triangle.
			const [from, to] = [
				support[2 * filter] ?? 0,
				support[2 * filter + 1] ?? 0,
			];
			for (let bin = from; bin < to; bin++)
				sum += (filters[row + bin] ?? 0) * (power[bin] ?? 0);
			const value = Math.log10(Math.max(sum, 1e-10));
			mel[filter * frames + frame] = value;
			if (value > peak) peak = value;
		}
	}
	const features = new Float32Array(mel.length);
	for (let index = 0; index < mel.length; index++) {
		features[index] = (Math.max(mel[index] ?? 0, peak - 8) + 4) / 4;
	}
	return features;
}

let cachedWindow: Float64Array | null = null;
function hann(): Float64Array {
	if (!cachedWindow) {
		cachedWindow = new Float64Array(fftSize);
		for (let index = 0; index < fftSize; index++) {
			cachedWindow[index] =
				0.5 - 0.5 * Math.cos((2 * Math.PI * index) / fftSize);
		}
	}
	return cachedWindow;
}

// Slaney's mel scale: linear below 1 kHz, logarithmic above.
const logStep = Math.log(6.4) / 27;
function hertzToMel(hertz: number): number {
	return hertz < 1000
		? (3 * hertz) / 200
		: 15 + Math.log(hertz / 1000) / logStep;
}
function melToHertz(mel: number): number {
	return mel < 15 ? (200 * mel) / 3 : 1000 * Math.exp(logStep * (mel - 15));
}

let cachedFilters: Float64Array | null = null;
// Triangular filters, row by row, area-normalized as Slaney's are.
function melFilters(rate: number): Float64Array {
	if (cachedFilters) return cachedFilters;
	const top = hertzToMel(8000);
	const edges = Array.from({ length: melBins + 2 }, (_, index) =>
		melToHertz((top * index) / (melBins + 1)),
	);
	const filters = new Float64Array(melBins * bins);
	for (let filter = 0; filter < melBins; filter++) {
		const [low, center, high] = [
			edges[filter] ?? 0,
			edges[filter + 1] ?? 0,
			edges[filter + 2] ?? 0,
		];
		const norm = 2 / (high - low);
		for (let bin = 0; bin < bins; bin++) {
			const hertz = (bin * rate) / 2 / (bins - 1);
			const down = (hertz - low) / (center - low);
			const up = (high - hertz) / (high - center);
			filters[filter * bins + bin] = Math.max(0, Math.min(down, up)) * norm;
		}
	}
	cachedFilters = filters;
	return filters;
}

// An in-place complex FFT of any length whose prime factors are small:
// Stockham's autosort, one pass per prime factor, so that the result comes
// out in order without a bit reversal (Govindaraju et al. 2008, "High
// performance discrete Fourier transforms on graphics processors").
type Plan = {
	n: number;
	factors: number[];
	// e^(-2πi j / n), by j.
	cos: Float64Array;
	sin: Float64Array;
	work: { real: Float64Array; imaginary: Float64Array };
};

let plan: Plan | null = null;

function fft(real: Float64Array, imaginary: Float64Array): void {
	const n = real.length;
	if (plan?.n !== n) plan = makePlan(n);
	const { factors, cos, sin, work } = plan;
	let [fromReal, fromImaginary] = [real, imaginary];
	let [toReal, toImaginary] = [work.real, work.imaginary];
	const vReal = new Float64Array(8);
	const vImaginary = new Float64Array(8);
	let span = 1; // the length of the transforms done so far
	for (const radix of factors) {
		const stride = n / radix;
		const rootStep = n / radix; // e^(-2πi / radix) is j = n / radix
		for (let j = 0; j < stride; j++) {
			const k = j % span;
			// Twiddles: e^(-2πi r k / (span · radix)), j = r k n / (span · radix).
			const twiddleStep = (k * n) / (span * radix);
			for (let r = 0; r < radix; r++) {
				const a = fromReal[j + r * stride] ?? 0;
				const b = fromImaginary[j + r * stride] ?? 0;
				const t = (r * twiddleStep) % n;
				const c = cos[t] ?? 0;
				const s = sin[t] ?? 0;
				vReal[r] = a * c - b * s;
				vImaginary[r] = a * s + b * c;
			}
			const base = (j - k) * radix + k;
			for (let q = 0; q < radix; q++) {
				let sumReal = 0;
				let sumImaginary = 0;
				for (let r = 0; r < radix; r++) {
					const t = ((q * r) % radix) * rootStep;
					const c = cos[t] ?? 0;
					const s = sin[t] ?? 0;
					sumReal += (vReal[r] ?? 0) * c - (vImaginary[r] ?? 0) * s;
					sumImaginary += (vReal[r] ?? 0) * s + (vImaginary[r] ?? 0) * c;
				}
				toReal[base + q * span] = sumReal;
				toImaginary[base + q * span] = sumImaginary;
			}
		}
		[fromReal, toReal] = [toReal, fromReal];
		[fromImaginary, toImaginary] = [toImaginary, fromImaginary];
		span *= radix;
	}
	if (fromReal !== real) {
		real.set(fromReal);
		imaginary.set(fromImaginary);
	}
}

function makePlan(n: number): Plan {
	const factors: number[] = [];
	for (let rest = n, radix = 2; rest > 1; ) {
		if (rest % radix === 0) {
			factors.push(radix);
			rest /= radix;
		} else radix++;
	}
	if (factors.some((radix) => radix > 8))
		throw new Error(`no FFT plan for length ${n}`);
	const cos = new Float64Array(n);
	const sin = new Float64Array(n);
	for (let j = 0; j < n; j++) {
		cos[j] = Math.cos((-2 * Math.PI * j) / n);
		sin[j] = Math.sin((-2 * Math.PI * j) / n);
	}
	return {
		n,
		factors,
		cos,
		sin,
		work: { real: new Float64Array(n), imaginary: new Float64Array(n) },
	};
}
