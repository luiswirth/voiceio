// The bench's side of a call: VoiceIO's server from this checkout, with a
// scratch state directory and no MindIO, or one already running, and a
// scripted agent in voice mode there over plain HTTP, as any agent takes part.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../src/voice/protocol.ts";

export type Server = {
	/** Where the page is served. */
	url: string;
	close(): Promise<void>;
};

/** The server from this checkout over a scratch state, serving dist/, or
 * the one at `url`. */
export async function server(url?: string): Promise<Server> {
	if (url) return { url, close: async () => {} };
	const root = await mkdtemp(join(tmpdir(), "voiceio-bench-"));
	const child: ChildProcess = spawn(
		process.execPath,
		[
			join(import.meta.dirname, "../server/main.ts"),
			"--port",
			"0",
			"--state",
			join(root, "state"),
			"--mindio-agents",
			join(root, "mindio"),
		],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	const served = await new Promise<string>((done, failed) => {
		child.stdout?.on("data", (d: Buffer) => {
			const found = String(d).match(/http:\/\/localhost:\d+\//)?.[0];
			if (found) done(found);
		});
		child.on("exit", (code) => failed(new Error(`the server exited ${code}`)));
	});
	return {
		url: served,
		close: async () => {
			child.kill();
			await rm(root, { recursive: true, force: true });
		},
	};
}

/** The scripted agent, `voiceio-bench`, in voice mode while it lives:
 * it hears each event of its ear and mouth at once, and answers each speech
 * but a backchannel with `answer`, where there is one, streamed a word at a
 * time `stream` seconds apart where that is given, as a model writes. */
export async function agent(
	at: Server,
	answer: string,
	stream?: number,
): Promise<{ id: string; close(): Promise<void> }> {
	const id = "voiceio-bench";
	const base = new URL(`api/agents/${id}`, at.url);
	const joined = await fetch(base, {
		method: "PUT",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ name: "bench" }),
	});
	if (!joined.ok) throw new Error(`joining: ${await joined.text()}`);
	const stop = new AbortController();
	const listening = (async () => {
		while (!stop.signal.aborted) {
			const res = await fetch(`${base}/hear`, { signal: stop.signal }).catch(
				() => null,
			);
			if (!res?.ok) continue;
			const { events } = (await res.json()) as {
				events: { event: string; backchannel?: string }[];
			};
			for (const e of events)
				if (answer && e.event === "speech" && e.backchannel !== "yes")
					void say(`${base}/say`, answer, stream);
		}
	})();
	return {
		id,
		close: async () => {
			stop.abort();
			await listening;
			await fetch(base, { method: "DELETE" });
		},
	};
}

/** Says `text` to the mouth, whole, or a word at a time `stream` seconds
 * apart, as one streamed request. */
async function say(url: string, text: string, stream?: number): Promise<void> {
	const words = text.match(/\S+\s*/g) ?? [];
	const body =
		stream === undefined
			? text
			: new ReadableStream<Uint8Array>({
					async start(controller) {
						for (const word of words) {
							controller.enqueue(new TextEncoder().encode(word));
							await new Promise((r) => setTimeout(r, stream * 1000));
						}
						controller.close();
					},
				});
	await fetch(url, {
		method: "POST",
		headers: { "Content-Type": "text/plain" },
		body,
		duplex: "half",
	} as RequestInit);
}

/** The call's log, as the page has it, and the person's name in it. */
export async function log(
	at: Server,
	id: string,
): Promise<{ person: string; entries: Entry[] }> {
	const res = await fetch(new URL(`api/agents/${id}/log`, at.url));
	if (!res.ok) throw new Error(`the log: ${res.status}`);
	return (await res.json()) as { person: string; entries: Entry[] };
}
