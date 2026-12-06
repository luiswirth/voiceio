// The engine, engine/engine.py, as the bench uses it on its own: started
// over its stdin and stdout, as the server starts it, to speak a scenario's
// parts in a voice other than the agent's.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";

type Message = Record<string, unknown>;

export class Engine {
	private readonly child: ChildProcess;
	private buffer = Buffer.alloc(0);
	private next = 1;
	private readonly waiting = new Map<
		number,
		(answer: [Message, Buffer]) => void
	>();
	readonly offered: Promise<void>;

	constructor() {
		this.child = spawn(
			"uv",
			[
				"run",
				"--quiet",
				"--script",
				join(import.meta.dirname, "../engine/engine.py"),
			],
			{ stdio: ["pipe", "pipe", "inherit"] },
		);
		let offered: () => void = () => {};
		this.offered = new Promise((resolve) => {
			offered = resolve;
		});
		this.child.stdout?.on("data", (chunk: Buffer) => {
			this.buffer = Buffer.concat([this.buffer, chunk]);
			for (;;) {
				const at = this.buffer.indexOf(10);
				if (at < 0) return;
				const message = JSON.parse(String(this.buffer.subarray(0, at)));
				const bytes = Number(message.bytes ?? 0);
				if (this.buffer.length < at + 1 + bytes) return;
				const payload = this.buffer.subarray(at + 1, at + 1 + bytes);
				this.buffer = this.buffer.subarray(at + 1 + bytes);
				if (message.type === "offer") offered();
				const resolve = this.waiting.get(message.of);
				this.waiting.delete(message.of);
				resolve?.([message, payload]);
			}
		});
	}

	/** `text` spoken in `voice`, as 16-bit mono PCM at 24 kHz. */
	async say(text: string, voice: string): Promise<Int16Array> {
		await this.offered;
		const n = this.next++;
		const answer = new Promise<[Message, Buffer]>((resolve) =>
			this.waiting.set(n, resolve),
		);
		this.child.stdin?.write(
			`${JSON.stringify({ type: "synthesize", n, text, voice })}\n`,
		);
		const [message, wav] = await answer;
		if (message.type !== "speech")
			throw new Error(`the engine: ${String(message.error)}`);
		const pcm = wav.subarray(44);
		return new Int16Array(
			pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length),
		);
	}

	close(): void {
		this.child.stdin?.end();
	}
}
