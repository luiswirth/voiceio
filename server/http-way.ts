// Plain HTTP, the way any agent takes part with nothing to set up: it joins
// with its profile, hears the events from the server, each once, and posts
// what it says, streamed. public/agents.md tells agents how.

import { mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
	type Call,
	changed,
	type Entry,
	json,
	type Profile,
	profile,
	valid,
	type Way,
} from "./calls.ts";

/** The agents over HTTP, each `<dir>/<id>.json` with its profile, and
 * `<dir>/<id>.heard` with the last entry it heard. */
export class HttpWay implements Way {
	readonly name = "http";
	private readonly dir: string;
	readonly joined = new Map<string, Profile>();
	private readonly heardUpTo = new Map<string, number>();

	constructor(dir: string) {
		this.dir = dir;
	}

	async init(): Promise<void> {
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		for (const file of await readdir(this.dir)) {
			const id = file.endsWith(".json") ? file.slice(0, -5) : null;
			if (!id || !valid(id)) continue;
			this.joined.set(id, profile(id, await json.read(join(this.dir, file))));
			this.heardUpTo.set(
				id,
				(await json.read<number>(join(this.dir, `${id}.heard`))) ?? 0,
			);
		}
	}

	async join(id: string, given: unknown): Promise<void> {
		await json.write(join(this.dir, `${id}.json`), given);
		this.joined.set(id, profile(id, given));
		changed();
	}

	async leave(id: string): Promise<void> {
		await rm(join(this.dir, `${id}.json`), { force: true });
		this.joined.delete(id);
		changed();
	}

	async deliver(): Promise<void> {
		// The entry is in the call's log, where `hear` finds it.
	}

	async taken(id: string, entry: Entry): Promise<boolean> {
		return entry.n <= (this.heardUpTo.get(id) ?? 0);
	}

	/** The events the agent has not heard yet, each once. */
	async hear(call: Call): Promise<object[]> {
		const from = this.heardUpTo.get(call.id) ?? 0;
		const events = call.entries.filter(
			(e) => e.n > from && e.kind !== "message",
		);
		const last = call.entries.at(-1)?.n ?? from;
		if (last !== from) {
			this.heardUpTo.set(call.id, last);
			await json.write(join(this.dir, `${call.id}.heard`), last);
			changed();
		}
		return events.map((e) => ({
			id: e.id,
			time: e.time,
			...e.fields,
			text: e.text,
		}));
	}
}
