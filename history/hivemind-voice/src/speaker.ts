import { type Player, speechRate } from "./audio.ts";
import { log, type Trace } from "./trace.ts";

// What speaks a line: it hands the line's samples, at `speechRate`, to
// `piece` as they come, in one piece or several, and returns once all came.
export interface Speech {
	stream(text: string, piece: (samples: Float32Array) => void): Promise<void>;
}

type Line = {
	text: string;
	// The message it is a line of, if any.
	message: string | null;
	// The samples handed to the player so far, their pieces, and how many of
	// those are not played yet.
	frames: number;
	pieces: Float32Array[];
	unplayed: number;
	// Whether all its pieces were handed to the player.
	complete: boolean;
	start: number;
	// Whether it belongs to the reply, as opposed to a cue of the voice.
	isReply: boolean;
};

// Speaks lines in order and keeps track of how much of them was heard.
export class Speaker {
	private readonly player: Player;
	private readonly tts: Speech;
	private readonly trace: Trace;
	// Lines handed to the player and not yet played back, in order.
	private queue: Line[] = [];
	// Reply lines played back since the last `stop`.
	private heard: string[] = [];
	// Reply lines handed to `say` and not yet played back.
	private unheard = 0;
	// The last synthesis in the chain, which each new one waits for.
	private synthesis: Promise<void> | null = null;
	// Bumped by `stop`, so that work started before it is dropped.
	private generation = 0;
	// Bumped by `stop` and `drop`, so that the player's reports on what it
	// was handed before are dropped.
	private playback = 0;
	// Messages dropped since the last `stop`, whose lines are not spoken.
	private dropped = new Set<string>();
	private paused = false;
	// Told the line at the head of the queue, the one being played, whenever
	// it changes, and null once none is.
	private readonly playing: (
		line: { text: string; message: string | null } | null,
	) => void;

	constructor(
		player: Player,
		tts: Speech,
		trace: Trace,
		playing: (
			line: { text: string; message: string | null } | null,
		) => void = () => {},
	) {
		this.player = player;
		this.tts = tts;
		this.trace = trace;
		this.playing = playing;
	}

	// Speaks a line, as one of `message` if given, which `drop` drops.
	say(
		text: string,
		{
			message = null,
			isReply = true,
		}: {
			message?: string | null;
			isReply?: boolean;
		} = {},
	): void {
		if (isReply) this.unheard += 1;
		const previous = this.synthesis;
		const generation = this.generation;
		const dropped = () =>
			generation !== this.generation ||
			(message !== null && this.dropped.has(message));
		this.synthesis = (async () => {
			await previous;
			if (generation !== this.generation) return;
			if (dropped()) {
				if (isReply) this.unheard -= 1;
				return;
			}
			const began = this.trace.now;
			let line: Line | null = null;
			try {
				await this.tts.stream(text, (samples) => {
					if (dropped() || samples.length === 0) return;
					line ??= this.begin(text, message, isReply, began);
					line.pieces.push(samples);
					this.enqueue(line, samples);
				});
			} catch (error) {
				log(`speech synthesis failed: ${error}`);
			}
			if (generation !== this.generation) return;
			// A line dropped once it began was counted off by `drop`.
			if (dropped() && line !== null) return;
			const done = line as Line | null;
			this.trace.event("line.synthesized", {
				text,
				reply: isReply,
				seconds: (done?.frames ?? 0) / speechRate,
				took: this.trace.now - began,
			});
			if (done === null) {
				if (isReply) this.unheard -= 1;
				return;
			}
			done.complete = true;
			if (done.unplayed === 0) this.finished(done);
		})();
	}

	// Queues a line as its first piece comes. Queued behind another line, it
	// starts where that one ends.
	private begin(
		text: string,
		message: string | null,
		isReply: boolean,
		began: number,
	): Line {
		const last = this.queue.at(-1);
		const start = last ? last.start + last.frames : this.player.playhead;
		const line: Line = {
			text,
			message,
			frames: 0,
			pieces: [],
			unplayed: 0,
			complete: false,
			start,
			isReply,
		};
		this.queue.push(line);
		if (this.queue.length === 1) this.playing({ text, message });
		this.trace.event("line.queued", {
			text,
			start,
			took: this.trace.now - began,
		});
		return line;
	}

	// Hands a line's piece to the player.
	private enqueue(line: Line, samples: Float32Array): void {
		const playback = this.playback;
		line.frames += samples.length;
		line.unplayed += 1;
		this.player.play(samples, () => {
			if (playback !== this.playback) return;
			line.unplayed -= 1;
			if (line.complete && line.unplayed === 0) this.finished(line);
		});
	}

	// A line all played back.
	private finished(line: Line): void {
		this.queue.shift();
		this.playing(this.head());
		if (line.isReply) {
			this.heard.push(line.text);
			this.unheard -= 1;
		}
	}

	private head(): { text: string; message: string | null } | null {
		const line = this.queue[0];
		return line ? { text: line.text, message: line.message } : null;
	}

	// Whether something handed to the player is not played yet.
	get busy(): boolean {
		return this.queue.length > 0;
	}

	// Returns once everything handed to the speaker has been played.
	async drain(): Promise<void> {
		await this.synthesis;
		while (this.queue.length > 0)
			await new Promise((resolve) => setTimeout(resolve, 100));
	}

	pause(): void {
		this.trace.event("speaker.pause");
		this.paused = true;
		this.player.pause();
	}

	resume(): void {
		this.trace.event("speaker.resume");
		this.paused = false;
		this.player.resume();
	}

	// Drops a message's lines, being played, queued or still to come, and
	// plays on with the lines behind them.
	drop(message: string): void {
		this.dropped.add(message);
		const kept = this.queue.filter((line) => line.message !== message);
		this.trace.event("speaker.drop", {
			message,
			lines: this.queue.length - kept.length,
		});
		if (kept.length === this.queue.length) return;
		for (const line of this.queue)
			if (line.message === message && line.isReply) this.unheard -= 1;
		const head = this.queue[0];
		this.playback += 1;
		this.queue = [];
		this.player.stop();
		if (this.paused) this.player.pause();
		for (const line of kept) {
			const last = this.queue.at(-1);
			line.start = last ? last.start + last.frames : this.player.playhead;
			line.frames = 0;
			line.unplayed = 0;
			this.queue.push(line);
			for (const samples of line.pieces) this.enqueue(line, samples);
		}
		if (this.queue[0] !== head) this.playing(this.head());
	}

	// Silences the speaker and drops everything not yet heard. Returns what
	// was heard of the reply, cut at the playhead, and whether anything of it
	// went unheard.
	stop(): { heard: string; cut: boolean } {
		const cut = this.unheard > 0;
		const parts = [...this.heard];
		const line = this.queue[0];
		if (line?.isReply) {
			// Of a line still coming, it is the fraction of what came, too much.
			const fraction = (this.player.playhead - line.start) / line.frames;
			const words = line.text.split(" ").filter((word) => word !== "");
			const count = Math.floor(fraction * words.length);
			if (count > 0) parts.push(`${words.slice(0, count).join(" ")} …`);
		}
		this.generation += 1;
		this.playback += 1;
		this.dropped.clear();
		this.synthesis = null;
		if (this.queue.length > 0) this.playing(null);
		this.queue = [];
		this.heard = [];
		this.unheard = 0;
		this.player.stop();
		const heard = parts.join(" ");
		this.trace.event("speaker.stop", { heard, cut });
		return { heard, cut };
	}
}
