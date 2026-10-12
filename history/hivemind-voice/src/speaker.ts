import { type Player, speechRate } from "./audio.ts";
import { log, type Trace } from "./trace.ts";

// What speaks a line: its samples, at `speechRate`.
export interface Speech {
	synthesize(text: string): Promise<Float32Array>;
}

type Line = {
	text: string;
	frames: number;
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

	constructor(player: Player, tts: Speech, trace: Trace) {
		this.player = player;
		this.tts = tts;
		this.trace = trace;
	}

	say(text: string, isReply = true): void {
		if (isReply) this.unheard += 1;
		const previous = this.synthesis;
		const generation = this.generation;
		this.synthesis = (async () => {
			await previous;
			if (generation !== this.generation) return;
			try {
				const began = this.trace.now;
				const samples = await this.tts.synthesize(text);
				this.trace.event("line.synthesized", {
					text,
					reply: isReply,
					seconds: samples.length / speechRate,
					took: this.trace.now - began,
				});
				this.enqueue(text, samples, isReply, generation);
			} catch (error) {
				log(`speech synthesis failed: ${error}`);
				if (isReply && generation === this.generation) this.unheard -= 1;
			}
		})();
	}

	private enqueue(
		text: string,
		samples: Float32Array,
		isReply: boolean,
		generation: number,
	): void {
		if (generation !== this.generation || samples.length === 0) return;
		// Queued behind another line, it starts where that one ends.
		const last = this.queue.at(-1);
		const start = last ? last.start + last.frames : this.player.playhead;
		this.queue.push({ text, frames: samples.length, start, isReply });
		this.trace.event("line.queued", { text, start });
		this.player.play(samples, () => this.played(generation));
	}

	private played(generation: number): void {
		if (generation !== this.generation) return;
		const line = this.queue.shift();
		if (line?.isReply) {
			this.heard.push(line.text);
			this.unheard -= 1;
		}
	}

	// Whether something handed to the player is not played yet.
	get playing(): boolean {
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
			const fraction = (this.player.playhead - line.start) / line.frames;
			const words = line.text.split(" ").filter((word) => word !== "");
			const count = Math.floor(fraction * words.length);
			if (count > 0) parts.push(`${words.slice(0, count).join(" ")} …`);
		}
		this.generation += 1;
		this.synthesis = null;
		this.queue = [];
		this.heard = [];
		this.unheard = 0;
		this.player.stop();
		const heard = parts.join(" ");
		this.trace.event("speaker.stop", { heard, cut });
		return { heard, cut };
	}
}
