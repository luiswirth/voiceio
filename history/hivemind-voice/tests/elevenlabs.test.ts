import assert from "node:assert/strict";
import { test } from "node:test";
import { ElevenLabs } from "../src/elevenlabs.ts";

test("a line ElevenLabs cannot speak, the fallback speaks", async () => {
	const spoken: string[] = [];
	const fallback = {
		stream: async (text: string, piece: (samples: Float32Array) => void) => {
			spoken.push(text);
			piece(new Float32Array(text.length));
		},
	};
	// Nothing listens on port 9, so connecting fails, with no key spent.
	const speech = new ElevenLabs(
		"no key",
		fallback,
		undefined,
		"ws://127.0.0.1:9",
	);
	const pieces: number[] = [];
	await Promise.all([
		speech.stream("One.", (samples) => pieces.push(samples.length)),
		speech.stream("Two, in order.", (samples) => pieces.push(samples.length)),
	]);
	assert.deepEqual(spoken, ["One.", "Two, in order."]);
	assert.deepEqual(pieces, [4, 14]);
});
