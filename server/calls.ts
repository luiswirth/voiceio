// The calls: for each agent with an ear and a mouth, the log of what the ear
// heard, what happened to the ear and the mouth, and what the agent said for
// the mouth to speak. The log is the server's own, kept in its state
// directory, whichever way the agent takes part: over HTTP, where the agent
// hears the events from here, or through an adapter such as MindIO's, which
// carries them to the agent and what it says back.

import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The name the ear's events come from, and the mouth's messages go to. */
export const VOICE = "voice";

/** An event's fields, a field given more than once as a list. */
export type Fields = Record<string, string | string[]>;

/** What an entry is: something heard, a note of the ear's or the mouth's, or
 * the agent's message to speak. */
export type Kind = "heard" | "note" | "message";

export type Entry = {
	n: number;
	id: string;
	from: string;
	kind: Kind;
	type: string;
	time: string;
	text: string;
	/** Whether the text is all there is: a message may still grow. */
	whole: boolean;
	/** An event's fields, as the agent gets them. */
	fields?: Fields;
	/** The file a message is, which is not spoken. */
	filename?: string;
};

/** Who the agent is to the person: its name, and who the voices are, by
 * their numbers, as `{"1": "Luis"}`. */
export type Profile = { name: string; voices: Record<string, string> };

/** How an agent takes part: what carries its events to it, and tells
 * whether it took one in. */
export type Way = {
	readonly name: string;
	/** The agents taking part this way now, with their profiles. */
	readonly joined: Map<string, Profile>;
	deliver(id: string, entry: Entry): Promise<void>;
	taken(id: string, entry: Entry): Promise<boolean>;
};

/** An agent's id, as a path names it. */
export const valid = (id: string) =>
	/^[^/\\]+$/.test(id) && id !== "." && id !== ".." && id.length <= 200;

/** A profile from what an agent gave, as JSON or parsed, with `id` as its
 * name where it gave none. */
export function profile(id: string, given: unknown): Profile {
	let value: { name?: unknown; voices?: unknown } = {};
	try {
		value =
			typeof given === "string"
				? given.trim()
					? JSON.parse(given)
					: {}
				: (given ?? {});
	} catch {}
	if (typeof value !== "object" || value === null) value = {};
	const named = typeof value.name === "string" ? value.name.trim() : "";
	// The agent's name is never the one what is heard comes from.
	const name = named && named !== VOICE ? named : id;
	const voices: Record<string, string> = {};
	if (typeof value.voices === "object" && value.voices !== null)
		for (const [n, who] of Object.entries(value.voices))
			if (/^\d+$/.test(n) && typeof who === "string" && who.trim())
				voices[n] = who.trim();
	return { name, voices };
}

let last = 0;
/** A time for a new entry, to the millisecond, and never the same twice. */
function now(): number {
	last = Math.max(Date.now(), last + 1);
	return last;
}

/** Everything that changed, for whoever waits on a change. */
export const changes = new EventTarget();
export const changed = () => changes.dispatchEvent(new Event("change"));

/** One agent's call: its log, kept in `<state>/<id>.jsonl` once each entry is
 * whole. */
export class Call {
	readonly id: string;
	entries: Entry[] = [];
	private readonly file: string;
	/** Deliveries go one at a time, in order. */
	private queue: Promise<void> = Promise.resolve();

	private constructor(id: string, file: string) {
		this.id = id;
		this.file = file;
	}

	static async open(state: string, id: string): Promise<Call> {
		const call = new Call(id, join(state, `${id}.jsonl`));
		const lines = await readFile(call.file, "utf8").catch(() => "");
		for (const line of lines.split("\n"))
			if (line.trim())
				try {
					call.entries.push(JSON.parse(line) as Entry);
				} catch {}
		// A streamed message gets its number when it starts, but is written
		// when it ends, after any events that arrived while it grew.
		call.entries.sort((a, b) => a.n - b.n);
		return call;
	}

	private keep(entry: Entry): Promise<void> {
		return appendFile(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
	}

	private add(entry: Omit<Entry, "n" | "id" | "time">): Entry {
		const t = now();
		const full: Entry = {
			...entry,
			n: this.entries.length + 1,
			id: `${t}.${entry.kind === "message" ? "said" : "heard"}`,
			time: new Date(t).toISOString(),
		};
		this.entries.push(full);
		changed();
		return full;
	}

	/** An event of the ear's or the mouth's, carried to the agent the way it
	 * takes part. */
	event(text: string, fields: Fields, way: Way): Promise<void> {
		const entry = this.add({
			from: VOICE,
			kind: heard(text) ? "heard" : "note",
			type: "text/plain",
			text,
			whole: true,
			fields,
		});
		const delivered = this.queue.then(async () => {
			await this.keep(entry);
			await way.deliver(this.id, entry);
		});
		this.queue = delivered.catch(() => {});
		return delivered;
	}

	/** A message of the agent's, to speak, which grows as `grow` gives it
	 * more, until `end`. */
	message(
		from: string,
		filename?: string,
	): {
		entry: Entry;
		grow(text: string): void;
		end(): Promise<void>;
	} {
		const entry = this.add({
			from,
			kind: "message",
			type: "text/plain",
			text: "",
			whole: false,
			...(filename !== undefined && { filename }),
		});
		return {
			entry,
			grow: (text) => {
				if (entry.whole || !text) return;
				entry.text += text;
				changed();
			},
			end: async () => {
				if (entry.whole) return;
				entry.whole = true;
				changed();
				await this.keep(entry);
			},
		};
	}

	/** The entry `id`. */
	get(id: string): Entry | undefined {
		return this.entries.findLast((e) => e.id === id);
	}
}

/** What the ear heard always starts with a voice's tag, which no note does. */
export const heard = (text: string) => text.startsWith("[voice ");

/** The calls, by agent, opened as first needed. */
export class Calls {
	private readonly state: string;
	private readonly open = new Map<string, Promise<Call>>();

	constructor(state: string) {
		this.state = state;
	}

	async init(): Promise<void> {
		await mkdir(this.state, { recursive: true, mode: 0o700 });
	}

	get(id: string): Promise<Call> {
		let call = this.open.get(id);
		if (!call) {
			call = Call.open(this.state, id);
			this.open.set(id, call);
		}
		return call;
	}
}

/** A small JSON file of the server's own, such as an agent's profile. */
export const json = {
	read: async <T>(path: string): Promise<T | null> =>
		JSON.parse(await readFile(path, "utf8").catch(() => "null")) as T | null,
	write: (path: string, value: unknown) =>
		writeFile(path, JSON.stringify(value), { mode: 0o600 }),
};
