import assert from "node:assert/strict";
import { test } from "node:test";
import { ElevenLabs } from "../src/elevenlabs.ts";
import { Scribe } from "../src/scribe.ts";

// Nothing listens on port 9, so connecting fails, with no key spent.
const nowhere = "ws://127.0.0.1:9";

test("a line ElevenLabs cannot speak fails, and holds up none after it", async () => {
	const speech = new ElevenLabs("no key", undefined, nowhere);
	const spoken = await Promise.allSettled([
		speech.stream("One.", () => {}),
		speech.stream("Two.", () => {}),
	]);
	assert.deepEqual(
		spoken.map((line) => line.status),
		["rejected", "rejected"],
	);
});

test("audio Scribe cannot hear fails to transcribe", async () => {
	const scribe = new Scribe("no key", nowhere);
	await assert.rejects(scribe.transcribe(new Float32Array(16_000)));
});
