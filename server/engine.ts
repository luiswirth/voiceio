// The engine, which transcribes and speaks for the local tier, as
// public/engine.md specifies: the server starts it as its child, once a page
// first asks for it, and carries each page's messages to it over the page's
// WebSocket at `api/engine`, and its answers back. A message is a line of
// JSON, with its payload after where it has the field `bytes`, on the
// engine's stdin and stdout, and one binary frame on the WebSocket. Each
// page numbers its own requests, so the server numbers them anew for the
// engine, and gives each answer back to the page that asked, under the
// page's number.

import { type ChildProcess, spawn } from "node:child_process";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { type WebSocket, WebSocketServer } from "ws";

type Message = Record<string, unknown>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function frame(message: Message, payload?: Uint8Array): Buffer {
	const line = encoder.encode(
		`${JSON.stringify(payload ? { ...message, bytes: payload.length } : message)}\n`,
	);
	return Buffer.concat([line, ...(payload ? [payload] : [])]);
}

export class Engine {
	private readonly command: string[];
	private child: ChildProcess | null = null;
	/** The engine's latest status, and its offer, for a page that comes later. */
	private status: Message | null = null;
	private offer: Message | null = null;
	private readonly pages = new Set<WebSocket>();
	/** Who asked each request, by the engine's number for it, under what number. */
	private readonly asked = new Map<number, { page: WebSocket; n: unknown }>();
	private next = 1;
	private readonly sockets = new WebSocketServer({ noServer: true });

	/** `command` starts the engine, such as `uv run engine/engine.py`. */
	constructor(command: string[]) {
		this.command = command;
	}

	/** Takes a page's request to open its WebSocket. */
	upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
		this.sockets.handleUpgrade(req, socket, head, (page) => this.join(page));
	}

	private join(page: WebSocket): void {
		this.pages.add(page);
		this.start();
		if (this.offer) page.send(frame(this.offer));
		else if (this.status) page.send(frame(this.status));
		page.on("message", (data: Buffer) => this.request(page, data));
		page.on("close", () => {
			this.pages.delete(page);
			for (const [n, asker] of this.asked)
				if (asker.page === page) this.asked.delete(n);
		});
	}

	/** Starts the engine, unless it runs. */
	private start(): void {
		if (this.child) return;
		const [program, ...args] = this.command;
		if (!program) return;
		console.log(`voiceio: starting the engine: ${this.command.join(" ")}`);
		const child = spawn(program, args, { stdio: ["pipe", "pipe", "inherit"] });
		this.child = child;
		let buffer = Buffer.alloc(0);
		child.stdout?.on("data", (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk]);
			for (;;) {
				const at = buffer.indexOf(10);
				if (at < 0) return;
				const message = JSON.parse(
					decoder.decode(buffer.subarray(0, at)),
				) as Message;
				const bytes = typeof message.bytes === "number" ? message.bytes : 0;
				if (buffer.length < at + 1 + bytes) return;
				const payload = buffer.subarray(at + 1, at + 1 + bytes);
				buffer = buffer.subarray(at + 1 + bytes);
				const { bytes: _, ...rest } = message;
				this.answer(rest, bytes > 0 ? payload : undefined);
			}
		});
		child.stdin?.on("error", () => {});
		const gone = (why: string) => {
			if (this.child !== child) return;
			console.error(`voiceio: the engine is gone: ${why}`);
			this.child = null;
			this.offer = null;
			this.status = { type: "gone", text: `The engine stopped: ${why}.` };
			for (const page of this.pages) page.send(frame(this.status));
			for (const { page, n } of this.asked.values())
				page.send(
					frame({ type: "failed", of: n, error: "the engine stopped" }),
				);
			this.asked.clear();
		};
		child.on("error", (error) => gone(error.message));
		child.on("exit", (code, signal) =>
			gone(`it exited with ${signal ?? code}`),
		);
	}

	/** A page's request, numbered anew, to the engine. */
	private request(page: WebSocket, data: Buffer): void {
		const at = data.indexOf(10);
		let message: Message;
		try {
			message = JSON.parse(
				decoder.decode(data.subarray(0, at < 0 ? data.length : at)),
			) as Message;
		} catch {
			return;
		}
		const payload = at < 0 ? undefined : data.subarray(at + 1);
		const n = this.next++;
		// A request is asked until its answer; a later piece of a stretch is
		// answered as the stretch.
		if (message.of === undefined) this.asked.set(n, { page, n: message.n });
		// A later piece of a stretch names the stretch's first, in the
		// engine's numbers.
		let of: number | undefined;
		if (message.of !== undefined)
			for (const [mine, asker] of this.asked)
				if (asker.page === page && asker.n === message.of) of = mine;
		const { bytes: _, ...rest } = message;
		const sent = { ...rest, n, ...(of !== undefined && { of }) };
		if (!this.child?.stdin?.writable) {
			page.send(frame({ type: "failed", of: message.n, error: "no engine" }));
			return;
		}
		this.child.stdin.write(frame(sent, payload));
	}

	/** An answer of the engine's, to the page that asked. */
	private answer(message: Message, payload?: Uint8Array): void {
		if (message.type === "status") {
			this.status = message;
			for (const page of this.pages) page.send(frame(message));
			return;
		}
		if (message.type === "offer") {
			this.offer = message;
			for (const page of this.pages) page.send(frame(message));
			return;
		}
		const of = typeof message.of === "number" ? message.of : null;
		const asker = of === null ? undefined : this.asked.get(of);
		if (!asker) return;
		// A stretch stays asked until its last answer.
		if (message.partial !== true) this.asked.delete(of as number);
		asker.page.send(frame({ ...message, of: asker.n }, payload));
	}

	stop(): void {
		this.child?.kill();
	}
}
