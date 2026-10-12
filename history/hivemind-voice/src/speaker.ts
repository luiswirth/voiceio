import { type Player, speechRate } from "./audio.ts";
import { log, type Trace } from "./trace.ts";

// What speaks a line: it hands the line's samples, at `speechRate`, to
// `piece` as they come, in one piece or several, and returns once all came.
export interface Speech {
	stream(text: string, piece: (samples: Float32Array) => void): Promise<void>;
}

type Line = {
	text: string;
	// The samples handed to the player so far, and how many of their pieces
	// are not played yet.
	frames: number;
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
	// Told the text of the line at the head of the queue, the one being
	// played, whenever it changes, and null once none is.
	private readonly playing: (text: string | null) => void;

	constructor(
		player: Player,
		tts: Speech,
		trace: Trace,
		playing: (text: string | null) => void = () => {},
	) {
		this.player = player;
		this.tts = tts;
		this.trace = trace;
		this.playing = playing;
	}

	say(text: string, isReply = true): void {
		if (isReply) this.unheard += 1;
		const previous = this.synthesis;
		const generation = this.generation;
		this.synthesis = (async () => {
			await previous;
			if (generation !== this.generation) return;
			const began = this.trace.now;
			let line: Line | null = null;
			try {
				await this.tts.stream(text, (samples) => {
					if (generation !== this.generation || samples.length === 0) return;
					line ??= this.begin(text, isReply, began);
					this.enqueue(line, samples, generation);
				});
			} catch (error) {
				log(`speech synthesis failed: ${error}`);
			}
			if (generation !== this.generation) return;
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
	private begin(text: string, isReply: boolean, began: number): Line {
		const last = this.queue.at(-1);
		const start = last ? last.start + last.frames : this.player.playhead;
		const line: Line = {
			text,
			frames: 0,
			unplayed: 0,
			complete: false,
			start,
			isReply,
		};
		this.queue.push(line);
		if (this.queue.length === 1) this.playing(text);
		this.trace.event("line.queued", {
			text,
			start,
			took: this.trace.now - began,
		});
		return line;
	}

	private enqueue(line: Line, samples: Float32Array, generation: number): void {
		line.frames += samples.length;
		line.unplayed += 1;
		this.player.play(samples, () => {
			if (generation !== this.generation) return;
			line.unplayed -= 1;
			if (line.complete && line.unplayed === 0) this.finished(line);
		});
	}

	// A line all played back.
	private finished(line: Line): void {
		this.queue.shift();
		this.playing(this.queue[0]?.text ?? null);
		if (line.isReply) {
			this.heard.push(line.text);
			this.unheard -= 1;
		}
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
		this.player.pause();
	}

	resume(): void {
		this.trace.event("speaker.resume");
		this.player.resume();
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
