// VoiceIO's server, on the agent's machine: serves the page, which is an
// agent's ear and mouth, and carries between it and the agent. What the ear
// hears and what the mouth did reach the agent as events, and what the agent
// says the mouth speaks, as it grows. The log of each call is the server's
// own (server/calls.ts); an agent takes part one of two ways:
//
// - Over plain HTTP, with nothing to set up (server/http-way.ts): it joins
//   with `PUT /api/agents/<id>`, hears with `GET .../hear`, which waits, and
//   speaks with `POST .../say`, as public/agents.md tells agents.
// - Through MindIO (server/mindio-way.ts), while its IO holds the file
//   `voice`: the events go into its inbox, and its outbox items for `voice`
//   are spoken.
//
// An agent's profile, the JSON it joins with or its IO's `voice`, holds the
// name the person hears and sees, `name`, and who the voices are by their
// numbers, `voices`, such as `{"1": "Luis"}`, both optional: once any voice
// is named, only a named one cuts the mouth off.
//
// The local tier's engine (server/engine.ts) is the server's child, started
// by `--engine`, `uv run` of engine/engine.py by default, or none with
// `--engine ''`.
//
//   node server/main.ts [--port 8790] [--page dist] [--state <dir>]
//                       [--engine <command>] [--mindio-agents <dir>]
//                       [--mindio <command>] [--allow-host <name>]...
//
// It listens on 127.0.0.1 alone, and answers only requests whose Host is
// localhost or a name given with --allow-host, such as the machine's on a
// private network, so that no other site's page reaches it, by rebinding a
// name of its own to this machine either.

import { lstat, readFile } from "node:fs/promises";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import {
	type Call,
	Calls,
	changes,
	type Fields,
	heard,
	type Profile,
	VOICE,
	valid,
	type Way,
} from "./calls.ts";
import { Engine } from "./engine.ts";
import { HttpWay } from "./http-way.ts";
import { MindioWay } from "./mindio-way.ts";
import { headers } from "./policy.ts";

const { values: args } = parseArgs({
	options: {
		port: { type: "string", default: "8790" },
		page: {
			type: "string",
			default: resolve(import.meta.dirname, "../dist"),
		},
		state: {
			type: "string",
			default: join(homedir(), ".local/state/voiceio"),
		},
		"mindio-agents": {
			type: "string",
			default: join(homedir(), ".agents/mindio"),
		},
		mindio: { type: "string", default: "mindio" },
		engine: {
			type: "string",
			default: `uv run --quiet --script ${resolve(import.meta.dirname, "../engine/engine.py")}`,
		},
		"allow-host": { type: "string", multiple: true, default: [] },
	},
});

const page = resolve(args.page);
const state = resolve(args.state);
const hosts = new Set([
	"localhost",
	"127.0.0.1",
	"[::1]",
	...args["allow-host"],
]);

/** How long a read of the log waits for a change before it answers anyway. */
const WAIT = 25_000;
/** How long after its last look a page counts as gone, in milliseconds. */
const GONE = 15_000;

// The agents, and the ways they take part: MindIO's first, so that an agent
// with an IO takes part through it.

const calls = new Calls(join(state, "calls"));
const http = new HttpWay(join(state, "http"));
const mindio = new MindioWay(
	resolve(args["mindio-agents"]),
	args.mindio,
	calls,
);
const ways = [mindio, http];

type Agent = { id: string; way: Way } & Profile;

function agent(id: string): Agent | null {
	for (const way of ways) {
		const p = way.joined.get(id);
		if (p) return { id, way, ...p };
	}
	return null;
}

function agents(): Agent[] {
	const ids = new Set(ways.flatMap((w) => [...w.joined.keys()]));
	return [...ids]
		.sort()
		.map(agent)
		.filter((a) => a !== null);
}

/** Answers with what `look` sees once it differs from `revision`, as
 * anything changes, or as it is after a while. */
async function until<T extends { revision: string }>(
	look: () => Promise<T>,
	revision: string | null,
	closed: AbortSignal,
): Promise<T> {
	let seen = await look();
	if (revision === null || seen.revision !== revision) return seen;
	return new Promise((done) => {
		let pending: ReturnType<typeof setTimeout> | undefined;
		const timer = setTimeout(end, WAIT);
		changes.addEventListener("change", change);
		closed.addEventListener("abort", end);
		function change() {
			if (pending !== undefined) return;
			pending = setTimeout(async () => {
				pending = undefined;
				seen = await look();
				if (seen.revision !== revision) end();
			}, 30);
		}
		function end() {
			clearTimeout(timer);
			clearTimeout(pending);
			changes.removeEventListener("change", change);
			done(seen);
		}
	});
}

// The log of a call, as the page reads it.

async function log(id: string) {
	const a = agent(id);
	const call = await calls.get(id);
	// The last thing heard the agent took in.
	let read = 0;
	if (a)
		for (const e of call.entries.toReversed())
			if (e.kind === "heard" && (await a.way.taken(id, e))) {
				read = e.n;
				break;
			}
	const name = a?.name ?? id;
	const entries = call.entries.map(({ fields: _, ...e }) =>
		e.kind === "message" ? { ...e, from: name } : e,
	);
	const growth = entries.reduce(
		(sum, e) => sum + (e.whole ? 1 : 0) + e.text.length,
		0,
	);
	return {
		revision: `${entries.length}.${read}.${growth}.${a ? JSON.stringify([a.name, a.voices]) : ""}`,
		agent: a && { id: a.id, name: a.name, voices: a.voices },
		person: VOICE,
		entries,
		participants: a ? { [a.name]: { read } } : {},
	};
}

// The events.

/** How many words of a message a note quotes. */
const QUOTE = 12;

/** The first or last words of a text, marked where cut. */
function quote(text: string, end: "start" | "end"): string {
	const words = text.trim().split(/\s+/).filter(Boolean);
	if (words.length <= QUOTE) return `"${words.join(" ")}"`;
	return end === "start"
		? `"${words.slice(0, QUOTE).join(" ")}…"`
		: `"…${words.slice(-QUOTE).join(" ")}"`;
}

const on = (value: boolean) => (value ? "on" : "off");
const voiceField = (voice: unknown) =>
	`voice=${Number.isInteger(voice) ? voice : "unknown"}`;

/** An event of the page's as the item it delivers: its text and fields,
 * or null for one that isn't valid. */
function event(
	body: Record<string, unknown>,
	message: (id: string) => string,
): [string, string[]] | null {
	switch (body.event) {
		case "speech": {
			const { text, voices, backchannel } = body;
			if (typeof text !== "string" || !heard(text) || !Array.isArray(voices))
				return null;
			const each = voices.length > 0 ? voices : [null];
			return [
				text,
				[
					"event=speech",
					...[...new Set(each.map(voiceField))],
					`backchannel=${backchannel === true ? "yes" : "no"}`,
				],
			];
		}
		case "said": {
			const { whole, why, heard, unheard, by } = body;
			if (typeof body.message !== "string" || typeof heard !== "string")
				return null;
			const text = message(body.message);
			if (whole === true)
				return [
					`Said to the end: ${quote(text, "start")}`,
					["event=said", "whole=yes"],
				];
			if (why !== "cut" && why !== "skipped") return null;
			const rest = typeof unheard === "string" ? unheard : "";
			const who =
				why === "cut"
					? `Cut off by ${voiceField(by).replace("=", " ")}`
					: "Skipped by the person";
			const where = heard
				? `after ${quote(heard, "end")}`
				: `before a word of ${quote(rest || text, "start")}`;
			return [
				`${who} ${where}.${heard && rest ? ` Not said: ${quote(rest, "start")}` : ""}`,
				[
					"event=said",
					"whole=no",
					`why=${why}`,
					...(why === "cut" ? [voiceField(by)] : []),
				],
			];
		}
		case "state": {
			const { ear, mouth } = body;
			if (typeof ear !== "boolean" || typeof mouth !== "boolean") return null;
			return [
				`Ear ${on(ear)}, mouth ${on(mouth)}.`,
				["event=state", `ear=${on(ear)}`, `mouth=${on(mouth)}`],
			];
		}
		case "problem": {
			const { text } = body;
			if (typeof text !== "string" || !text.trim()) return null;
			return [`Problem: ${text.trim()}`, ["event=problem"]];
		}
		default:
			return null;
	}
}

/** Fields as `name=value`, as an object, a value repeated as a list. */
function fields(list: string[]): Fields {
	const all: Fields = {};
	for (const field of list) {
		const at = field.indexOf("=");
		const [key, value] = [field.slice(0, at), field.slice(at + 1)];
		const known = all[key];
		all[key] =
			known === undefined
				? value
				: [...(Array.isArray(known) ? known : [known]), value];
	}
	return all;
}

/** Records an event of the page's in the call, and carries it to the agent. */
async function record(
	a: Agent,
	call: Call,
	body: Record<string, unknown>,
): Promise<boolean> {
	const item = event(body, (id) => call.get(id)?.text ?? "");
	if (item === null) return false;
	await call.event(item[0], fields(item[1]), a.way);
	return true;
}

// Who has the page open, as an agent's ear and mouth: the state each page
// told, and what the agent was told last, so that a page that goes without
// saying so is told as both off.

type Senses = { ear: boolean; mouth: boolean };
type Presence = Senses & { told: Senses; looking: number; seen: number };
const pages = new Map<string, Presence>();

function presence(id: string): Presence {
	let p = pages.get(id);
	if (!p) {
		p = {
			ear: false,
			mouth: false,
			told: { ear: false, mouth: false },
			looking: 0,
			seen: Date.now(),
		};
		pages.set(id, p);
	}
	return p;
}

/** Tells the agent its ear and mouth as they are now, if that changed. */
async function tell(id: string): Promise<void> {
	const p = presence(id);
	const here = p.looking > 0 || Date.now() - p.seen < GONE;
	const now = { ear: here && p.ear, mouth: here && p.mouth };
	if (now.ear === p.told.ear && now.mouth === p.told.mouth) return;
	const a = agent(id);
	if (a === null) return;
	p.told = now;
	await record(a, await calls.get(id), { event: "state", ...now }).catch(
		(error) => console.error(error),
	);
}

setInterval(() => {
	for (const id of pages.keys()) void tell(id);
}, GONE / 3).unref();

// HTTP.

const TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".json": "application/json",
	".wasm": "application/wasm",
	".onnx": "application/octet-stream",
	".md": "text/markdown; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".ico": "image/x-icon",
	".woff2": "font/woff2",
	".webmanifest": "application/manifest+json",
};

function json(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, {
		"Content-Type": "application/json",
		"Cache-Control": "no-store",
	});
	res.end(JSON.stringify(body));
}

async function text(req: IncomingMessage): Promise<string> {
	let text = "";
	for await (const chunk of req) {
		text += chunk;
		if (text.length > 64_000) throw new Error("too long");
	}
	return text;
}

async function file(res: ServerResponse, pathname: string): Promise<void> {
	let path = resolve(page, `.${decodeURIComponent(pathname)}`);
	if (path !== page && !path.startsWith(page + sep)) return json(res, 404, {});
	if ((await lstat(path).catch(() => null))?.isDirectory())
		path = join(path, "index.html");
	const content = await readFile(path).catch(() => null);
	if (content === null) {
		console.error(`voiceio: no ${pathname}`);
		return json(res, 404, { error: "not found" });
	}
	res.writeHead(200, {
		...headers,
		"Content-Type": TYPES[extname(path)] ?? "application/octet-stream",
		"Cache-Control": "no-cache",
	});
	res.end(content);
}

async function api(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
): Promise<void> {
	const closed = new AbortController();
	res.on("close", () => closed.abort());
	const revision = url.searchParams.get("revision");
	if (url.pathname === "/api/agents" && req.method === "GET") {
		const seen = await until(
			async () => {
				const all = agents().map(({ id, name }) => ({ id, name }));
				return { revision: JSON.stringify(all), agents: all };
			},
			revision,
			closed.signal,
		);
		return json(res, 200, seen);
	}
	const [, encoded, what] =
		url.pathname.match(
			/^\/api\/agents\/([^/]+)(?:\/(log|events|hear|say))?$/,
		) ?? [];
	const id = encoded ? decodeURIComponent(encoded) : "";
	if (!valid(id)) return json(res, 404, { error: "not found" });
	if (what === undefined) return await join_(req, res, id);
	const a = agent(id);
	if (what === "hear" || what === "say") {
		if (a === null || a.way !== http)
			return json(res, 409, {
				error: `${id} has not joined over HTTP: PUT /api/agents/${encoded} first.`,
			});
		const call = await calls.get(id);
		if (what === "say" && req.method === "POST") {
			if (!req.headers["content-type"]?.startsWith("text/plain"))
				return json(res, 415, { error: "send text/plain" });
			const message = call.message(a.name);
			const decoder = new TextDecoder();
			let length = 0;
			try {
				for await (const chunk of req) {
					const part = decoder.decode(chunk as Buffer, { stream: true });
					length += part.length;
					if (length > 64_000) break;
					message.grow(part);
				}
				message.grow(decoder.decode());
			} finally {
				await message.end();
			}
			return json(res, 201, { id: message.entry.id });
		}
		if (what === "hear" && req.method === "GET") {
			// It waits until there is something, unless `wait=0`.
			const wait = url.searchParams.get("wait") !== "0";
			while (!closed.signal.aborted) {
				const events = await http.hear(call);
				if (events.length > 0 || !wait) return json(res, 200, { events });
				const length = String(call.entries.length);
				await until(
					async () => ({ revision: String(call.entries.length) }),
					length,
					closed.signal,
				);
			}
			return;
		}
		return json(res, 405, { error: "not allowed" });
	}
	if (what === "log" && req.method === "GET") {
		const call = await calls.get(id);
		if (a === null && call.entries.length === 0)
			return json(res, 404, { error: `There is no agent ${id}.` });
		// Entries after `after` are sent, and every one from the first that
		// may still grow.
		const after = Number(url.searchParams.get("after") ?? 0);
		const p = presence(id);
		p.looking += 1;
		void tell(id);
		try {
			const seen = await until(() => log(id), revision, closed.signal);
			return json(res, 200, {
				...seen,
				entries: seen.entries.filter((e) => e.n > after),
			});
		} finally {
			p.looking -= 1;
			p.seen = Date.now();
		}
	}
	if (what === "events" && req.method === "POST") {
		// A page of another origin sends no JSON without asking first, which
		// is never answered.
		if (!req.headers["content-type"]?.startsWith("application/json"))
			return json(res, 415, { error: "send JSON" });
		if (a === null)
			return json(res, 409, { error: `${id} is not in voice mode.` });
		const body = JSON.parse(await text(req)) as Record<string, unknown>;
		if (body.event === "state") {
			const p = presence(id);
			p.ear = body.ear === true;
			p.mouth = body.mouth === true;
			p.seen = Date.now();
			await tell(id);
			return json(res, 201, {});
		}
		if (!(await record(a, await calls.get(id), body)))
			return json(res, 400, { error: "not an event" });
		return json(res, 201, {});
	}
	return json(res, 405, { error: "not allowed" });
}

/** An agent over HTTP joins with PUT, its profile as JSON, and leaves with
 * DELETE. */
async function join_(
	req: IncomingMessage,
	res: ServerResponse,
	id: string,
): Promise<void> {
	if (mindio.joined.has(id))
		return json(res, 409, {
			error: `${id} is an agent of MindIO here: take part through its IO.`,
		});
	if (req.method === "PUT") {
		if (!req.headers["content-type"]?.startsWith("application/json"))
			return json(res, 415, { error: "send JSON" });
		const body = JSON.parse((await text(req)).trim() || "{}") as unknown;
		if (typeof body !== "object" || body === null || Array.isArray(body))
			return json(res, 400, { error: "send a JSON object" });
		await http.join(id, body);
		return json(res, 200, { page: `/#agent=${encodeURIComponent(id)}` });
	}
	if (req.method === "DELETE") {
		await http.leave(id);
		return json(res, 200, {});
	}
	return json(res, 405, { error: "not allowed" });
}

/** Why a request is refused: its Host is none of the server's, or it comes
 * from a page of another origin. */
function refused(req: IncomingMessage): [number, string] | null {
	const host = req.headers.host ?? "";
	if (!hosts.has(host.replace(/:\d+$/, ""))) return [421, "unknown host"];
	const origin = req.headers.origin;
	if (origin !== undefined && URL.parse(origin)?.host !== host)
		return [403, "another origin"];
	return null;
}

const engine = new Engine(args.engine.split(/\s+/).filter(Boolean));

const server = createServer(async (req, res) => {
	try {
		const refusal = refused(req);
		if (refusal) return json(res, refusal[0], { error: refusal[1] });
		const url = new URL(req.url ?? "/", "http://localhost");
		if (url.pathname.startsWith("/api/")) return await api(req, res, url);
		if (req.method !== "GET" && req.method !== "HEAD")
			return json(res, 405, { error: "not allowed" });
		return await file(res, url.pathname);
	} catch (error) {
		console.error(error);
		if (!res.headersSent) json(res, 400, { error: (error as Error).message });
		else res.end();
	}
});

server.on("upgrade", (req, socket, head) => {
	const path = new URL(req.url ?? "/", "http://localhost").pathname;
	if (refused(req) || path !== "/api/engine") return socket.destroy();
	engine.upgrade(req, socket, head);
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
	process.on(signal, () => {
		engine.stop();
		process.exit(0);
	});

await calls.init();
await http.init();
await mindio.init();

server.listen(Number(args.port), "127.0.0.1", () => {
	const address = server.address();
	const port =
		typeof address === "object" && address ? address.port : args.port;
	console.log(`voiceio: http://localhost:${port}/`);
});
