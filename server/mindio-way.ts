// MindIO (https://github.com/luiswirth/mindio), one way to take part: an
// agent with an IO takes part while the IO holds the file `voice`, its
// profile. The events go into its inbox through `mindio deliver`, with their
// fields, so that its own waking rules decide what wakes it, and what it
// writes to its outbox for `voice` is carried to the mouth as it grows,
// through `mindio follow`.

import { spawn } from "node:child_process";
import { type FSWatcher, watch } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import {
	type Calls,
	changed,
	type Entry,
	type Profile,
	profile,
	VOICE,
	valid,
	type Way,
} from "./calls.ts";

/** An item's file name: `<time>.<from or to>.<ext>`. */
const ITEM = /^(\d{8}T\d{6}\.\d{6}Z)\.([^.]+)\.(.+)$/;

/** Runs `mindio` with `args`, `input` on its stdin, to its output. */
function run(command: string, args: string[], input = ""): Promise<string> {
	return new Promise((done, failed) => {
		const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
		let out = "";
		let error = "";
		child.stdout.on("data", (d: Buffer) => {
			out += d;
		});
		child.stderr.on("data", (d: Buffer) => {
			error += d;
		});
		child.on("error", failed);
		child.on("exit", (code) =>
			code === 0
				? done(out)
				: failed(new Error(error.trim() || `mindio exited ${code}`)),
		);
		child.stdin.end(input);
	});
}

const items = async (dir: string, name: string) =>
	(await readdir(dir).catch(() => [] as string[]))
		.filter((file) => file.match(ITEM)?.[2] === name)
		.sort();

export class MindioWay implements Way {
	readonly name = "mindio";
	/** The agents' IO, each `<dir>/<id>`. */
	private readonly dir: string;
	private readonly command: string;
	private readonly calls: Calls;
	readonly joined = new Map<string, Profile>();
	/** The inbox item each event became, by entry id. */
	private readonly items = new Map<string, string>();
	private readonly watchers = new Map<string, FSWatcher>();

	constructor(dir: string, command: string, calls: Calls) {
		this.dir = dir;
		this.command = command;
		this.calls = calls;
	}

	/** Looks for the agents in voice mode now, and again every second. */
	async init(): Promise<void> {
		await this.scan();
		setInterval(() => void this.scan(), 1000).unref();
	}

	private async scan(): Promise<void> {
		const found = new Map<string, Profile>();
		for (const id of await readdir(this.dir).catch(() => [] as string[])) {
			if (!valid(id)) continue;
			const file = await readFile(join(this.dir, id, VOICE), "utf8").catch(
				() => null,
			);
			if (file !== null) found.set(id, profile(id, file));
		}
		const before = JSON.stringify([...this.joined]);
		this.joined.clear();
		for (const [id, p] of found) this.joined.set(id, p);
		for (const id of found.keys()) if (!this.watchers.has(id)) this.listen(id);
		for (const [id, watcher] of this.watchers)
			if (!found.has(id)) {
				watcher.close();
				this.watchers.delete(id);
			}
		if (JSON.stringify([...this.joined]) !== before) changed();
	}

	/** Carries what the agent writes for `voice` as soon as it appears. */
	private listen(id: string): void {
		const box = join(this.dir, id, "outbox", "new");
		void this.carry(id);
		try {
			const watcher = watch(box, () => void this.carry(id));
			watcher.on("error", () => {});
			this.watchers.set(id, watcher);
		} catch {
			// No outbox yet: the next scan tries again.
		}
	}

	/** Takes the agent's new items for `voice` into `cur/`, which of several
	 * takers only one does for each, and follows each there as it grows. */
	private async carry(id: string): Promise<void> {
		const outbox = join(this.dir, id, "outbox");
		const fresh = await items(join(outbox, "new"), VOICE);
		if (fresh.length === 0) return;
		await mkdir(join(outbox, "cur"), { recursive: true, mode: 0o700 });
		for (const file of fresh) {
			const from = join(outbox, "new", file);
			// Only a regular file is an item.
			if (!(await lstat(from).catch(() => null))?.isFile()) continue;
			const path = join(outbox, "cur", file);
			if (
				!(await rename(from, path).then(
					() => true,
					() => false,
				))
			)
				continue;
			const ext = file.match(ITEM)?.[3] ?? "";
			const call = await this.calls.get(id);
			const name = this.joined.get(id)?.name ?? id;
			if (["txt", "md", "markdown"].includes(ext))
				this.follow(path, call.message(name));
			// A file is no speech.
			else await call.message(name, file).end();
		}
	}

	private follow(
		path: string,
		message: { grow(text: string): void; end(): Promise<void> },
	): void {
		const child = spawn(this.command, ["follow", path], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		const decoder = new TextDecoder();
		let got = "";
		child.stdout.on("data", (chunk: Buffer) => {
			const text = decoder.decode(chunk, { stream: true });
			got += text;
			message.grow(text);
		});
		let error = "";
		child.stderr.on("data", (d: Buffer) => {
			error += d;
		});
		const end = async (code: number | null) => {
			if (code !== 0) {
				// A `mindio` that can't follow: the item is read as it is.
				console.error(`voiceio: can't follow ${path}: ${error.trim()}`);
				const all = await readFile(path, "utf8").catch(() => got);
				message.grow(all.slice(got.length));
			} else message.grow(decoder.decode());
			await message.end();
		};
		child.on("error", () => void end(null));
		child.on("exit", (code) => void end(code));
	}

	async deliver(id: string, entry: Entry): Promise<void> {
		const io = join(this.dir, id);
		const fields = Object.entries(entry.fields ?? {}).flatMap(([k, v]) =>
			(Array.isArray(v) ? v : [v]).flatMap((value) => [
				"--field",
				`${k}=${value}`,
			]),
		);
		const inbox = join(io, "inbox", "new");
		const before = new Set(await items(inbox, VOICE));
		await run(
			this.command,
			["--mindio", io, "deliver", "--from", VOICE, "--type", "txt", ...fields],
			entry.text,
		);
		// The item it became: deliveries go one at a time, so the one new.
		const item = (await items(inbox, VOICE)).find((f) => !before.has(f));
		if (item) this.items.set(entry.id, item);
	}

	async taken(id: string, entry: Entry): Promise<boolean> {
		const item = this.items.get(entry.id);
		if (!item) return true;
		const cur = join(this.dir, id, "inbox", "cur", item);
		return (await lstat(cur).catch(() => null)) !== null;
	}
}
