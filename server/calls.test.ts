import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Call } from "./calls.ts";
import { HttpWay } from "./http-way.ts";

test("reopening a call keeps an event heard during a streamed message in order", async (t) => {
	const dir = await mkdtemp(join(tmpdir(), "voiceio-"));
	t.after(() => rm(dir, { recursive: true, force: true }));
	const http = new HttpWay(dir);
	const call = await Call.open(dir, "example");
	const message = call.message("example");
	await call.event("state changed", { type: "state" }, http);
	await message.end();

	const reopened = await Call.open(dir, "example");
	assert.deepEqual(reopened.entries, call.entries);
	assert.equal((await http.hear(reopened)).length, 1);
	assert.deepEqual(await http.hear(reopened), []);
});
