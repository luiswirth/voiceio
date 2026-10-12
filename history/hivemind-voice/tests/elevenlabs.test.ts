import assert from "node:assert/strict";
import { test } from "node:test";
import { ElevenLabs } from "../src/elevenlabs.ts";

test("a line ElevenLabs cannot speak, the fallback speaks", async () => {
	const spoken: string[] = [];
	const fallback = {
		synthesize: async (text: string) => {
			spoken.push(text);
			return new Float32Array(text.length);
		},
	};
	// Nothing listens on port 9, so connecting fails, with no key spent.
	const speech = new ElevenLabs(
		"no key",
		fallback,
		undefined,
		"ws://127.0.0.1:9",
	);
	const lines = await Promise.all([
		speech.synthesize("One."),
		speech.synthesize("Two, in order."),
	]);
	assert.deepEqual(spoken, ["One.", "Two, in order."]);
	assert.deepEqual(
		lines.map((line) => line.length),
		[4, 14],
	);
});
