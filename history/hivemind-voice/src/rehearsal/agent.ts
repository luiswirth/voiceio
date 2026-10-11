import type { Engine, FromEngine } from "../engine.ts";
import type { Trace } from "../trace.ts";
import type { Script } from "./scenario.ts";

// The client and the agent of a rehearsal: it hands each of the user's
// turns to an agent that replies from a script, and the reply to the
// engine to speak, as it streams. A turn that cuts in on a reply cancels
// it, and the next prompt carries what the user heard of it.
export class ScriptedAgent {
	private readonly script: Script;
	private readonly engine: Engine;
	private readonly trace: Trace;
	private prompts = 0;
	// The reply in progress, which a new prompt cancels.
	private reply: { cancelled: boolean; done: Promise<void> } | null = null;
	// What the user heard of the message they cut in on.
	private heard: string | null = null;

	constructor(script: Script, engine: Engine, trace: Trace) {
		this.script = script;
		this.engine = engine;
		this.trace = trace;
	}

	// The client's side of the engine's messages.
	receive(message: FromEngine): void {
		if (message.type === "heard") this.heard = message.text;
		if (message.type === "turn") {
			const heard = this.heard;
			this.heard = null;
			const interrupted = heard !== null || this.reply !== null;
			void this.prompt(
				interrupted
					? `[interrupted; the user heard: "${heard ?? ""}"]\n${message.text}`
					: message.text,
			);
		}
	}

	private async prompt(text: string): Promise<void> {
		const previous = this.reply;
		const reply = { cancelled: false, done: Promise.resolve() };
		this.reply = reply;
		if (previous) {
			this.trace.event("cancel.sent");
			previous.cancelled = true;
			await previous.done;
		}
		if (reply.cancelled) return;
		this.prompts += 1;
		const turn = this.prompts;
		const message = `reply-${turn}`;
		const script =
			this.script.replies[Math.min(turn - 1, this.script.replies.length - 1)] ??
			"";
		this.trace.event("prompt.sent", { turn, text });
		reply.done = (async () => {
			await sleep(this.script.delay);
			let reason = "end_turn";
			const words = script.split(" ");
			for (const [index, word] of words.entries()) {
				if (reply.cancelled) {
					reason = "cancelled";
					break;
				}
				if (index === 0) this.trace.event("agent.first_chunk", { turn });
				await this.engine.receive({
					type: "say",
					message,
					text: index === 0 ? word : ` ${word}`,
				});
				await sleep(1 / this.script.rate);
			}
			await this.engine.receive({ type: "end", message });
			this.trace.event("prompt.done", { turn, stopReason: reason });
			if (this.reply === reply) this.reply = null;
		})();
		await reply.done;
	}
}

function sleep(seconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, seconds * 1000));
}
