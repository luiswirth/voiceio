import { listenRate, loudest, type Samples } from "./audio.ts";

// A word heard, and where it starts, in samples.
export type Word = { start: number; text: string };

// The words of `samples`, each starting where it does in them.
type Recognize = (samples: Float32Array) => Promise<Word[]>;

// How long a window is, and how much of the one before each window hears
// again. A window holds enough speech for the recognizer's context to make
// up for its seams, and the rest of a turn, which its end waits for, is
// never longer than a window.
export const windowLength = 12 * listenRate;
export const overlap = 5 * listenRate;

// The longest stretch of loud audio a window may leave without a word in it:
// longer, the recognizer skipped speech there, as Parakeet does at times in
// a window it hears whole elsewhere.
const skip = 1.5 * listenRate;
// Loud enough to be speech the recognizer should have heard.
const loud = -35;
// Silence put before a window heard again for speech it skipped, which
// changes what the recognizer skips.
const pads = [listenRate / 2, listenRate];

// A turn transcribed as it grows, in overlapping windows, so that neither
// its partial transcripts nor its end wait on all of it, whether or not the
// user pauses. At each seam, the two windows are joined where they agree:
// at two words alike, at about the same time, in the middle of the overlap,
// which the recognizer heard with context on both sides.
export class Windows {
	private readonly recognize: Recognize;
	// The words of the windows so far, and where the last one ends.
	private words: Word[] = [];
	private end = 0;
	// Where the next window starts, in the turn's audio.
	next = 0;
	private windows: Promise<void> = Promise.resolve();
	// The words the last partial text heard after the windows: from where,
	// and how much audio.
	private heard: { from: number; length: number; words: Word[] } | null = null;

	constructor(recognize: Recognize) {
		this.recognize = recognize;
	}

	// Whether a window was cut off the turn yet.
	get started(): boolean {
		return this.next > 0;
	}

	// Transcribes each window `audio`, the turn's, holds whole by now, up
	// to `speech`, where the user's speech last ended, in the background.
	grow(audio: Samples, speech = audio.length): void {
		while (Math.min(audio.length, speech) - this.next >= windowLength) {
			const from = this.next;
			const samples = audio.view(from, from + windowLength).slice();
			this.next = from + windowLength - overlap;
			this.windows = this.windows.then(async () => {
				const words = await this.hear(samples, from, true);
				this.words = this.end === 0 ? words : this.seam(words, from);
				this.end = from + samples.length;
			});
		}
	}

	// The text of the turn, once its windows are heard, and `rest`, the
	// audio from where the next window starts to the end of the turn's
	// speech. A partial text that heard all of it already, as when the turn
	// ended in silence, holds its words.
	async text(rest: Float32Array): Promise<string> {
		await this.windows;
		const from = this.next;
		const heard = this.heard;
		const words =
			heard !== null && heard.from === from && heard.length >= rest.length
				? heard.words
				: await this.hear(rest, from, false);
		return this.join(words, from);
	}

	// The text of the turn so far, `audio`, without waiting for a window
	// still being heard: what follows the windows heard is heard at once.
	async partial(audio: Samples): Promise<string> {
		const from = this.end === 0 ? 0 : this.end - overlap;
		const rest = audio.view(from).slice();
		const words = await this.hear(rest, from, false);
		this.heard = { from, length: rest.length, words };
		return this.join(words, from);
	}

	// The words of the windows and `words`, heard from `from`, as text.
	private join(words: Word[], from: number): string {
		const all = this.end === 0 ? words : this.seam(words, from);
		return all
			.map((word) => word.text)
			.join("")
			.trim();
	}

	// The words of a window, heard again where the recognizer skipped speech
	// if `again`: only for windows heard in the background, since a pause
	// with noise in it looks the same, and hearing it again would hold up
	// the turn's end.
	private async hear(
		samples: Float32Array,
		from: number,
		again: boolean,
	): Promise<Word[]> {
		if (samples.length === 0) return [];
		let words = await this.recognize(samples);
		let skipped = again ? skippedIn(samples, words) : 0;
		for (const pad of pads) {
			if (skipped === 0) break;
			const padded = new Float32Array(pad + samples.length);
			padded.set(samples, pad);
			const again = (await this.recognize(padded)).map((word) => ({
				...word,
				start: word.start - pad,
			}));
			const left = skippedIn(samples, again);
			if (left < skipped) [words, skipped] = [again, left];
		}
		return words.map((word) => ({ ...word, start: from + word.start }));
	}

	// The words so far joined to those of a window starting at `from`.
	private seam(words: Word[], from: number): Word[] {
		const kept = this.words;
		const end = this.end;
		const middle = (from + end) / 2;
		// Away from the edges, where a window hears words cut in two.
		const earliest = from + listenRate;
		const latest = end - listenRate / 2;
		let best: [number, number] | null = null;
		let distance = Number.POSITIVE_INFINITY;
		for (let i = 0; i + 1 < kept.length; i++) {
			const before = kept[i] as Word;
			if (before.start < earliest || before.start > latest) continue;
			for (let j = 0; j + 1 < words.length; j++) {
				const after = words[j] as Word;
				if (
					Math.abs(after.start - before.start) <= 0.4 * listenRate &&
					alike(after, before) &&
					alike(words[j + 1] as Word, kept[i + 1] as Word) &&
					Math.abs(before.start - middle) < distance
				) {
					distance = Math.abs(before.start - middle);
					best = [i, j];
				}
			}
		}
		if (best !== null)
			return [...kept.slice(0, best[0]), ...words.slice(best[1])];
		// Where they never agree, the cut keeps the most words of both, away
		// from any word, so that speech one of them skipped comes from the
		// other.
		const starts = [...kept, ...words]
			.map((word) => word.start)
			.filter((start) => start >= from && start <= end)
			.sort((a, b) => a - b);
		let cut = middle;
		let most = -1;
		for (let k = 0; k + 1 < starts.length; k++) {
			const [a, b] = [starts[k] as number, starts[k + 1] as number];
			if (b - a < 0.3 * listenRate) continue;
			const at = (a + b) / 2;
			const count =
				kept.filter((word) => word.start < at).length +
				words.filter((word) => word.start >= at).length;
			if (
				count > most ||
				(count === most && Math.abs(at - middle) < Math.abs(cut - middle))
			) {
				most = count;
				cut = at;
			}
		}
		return [
			...kept.filter((word) => word.start < cut),
			...words.filter((word) => word.start >= cut),
		];
	}
}

const bare = (word: Word) =>
	word.text.toLowerCase().replace(/[^\p{L}\p{N}']/gu, "");
const alike = (a: Word, b: Word) => bare(a) !== "" && bare(a) === bare(b);

// How much loud audio of `samples` the words leave in gaps longer than `skip`.
function skippedIn(samples: Float32Array, words: Word[]): number {
	const starts = [0, ...words.map((word) => word.start), samples.length];
	let skipped = 0;
	for (let k = 0; k + 1 < starts.length; k++) {
		const [a, b] = [starts[k] as number, starts[k + 1] as number];
		if (b - a < skip) continue;
		// Past the word that starts the gap, and short of the next.
		const from = Math.max(0, a + 0.6 * listenRate);
		const to = Math.min(samples.length, b - 0.3 * listenRate);
		if (to > from && loudest(samples.subarray(from, to)) > loud)
			skipped += b - a;
	}
	return skipped;
}
