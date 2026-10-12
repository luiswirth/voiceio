import assert from "node:assert/strict";
import { test } from "node:test";
import { Sentences } from "../src/sentences.ts";

test("addressing markup is not read, the name is", () => {
	const sentences = new Sentences();
	assert.deepEqual(
		[
			...sentences.add("@queen the fix is in, @cc:voice-autoresearch knows. "),
			...sentences.add("Ask \\@ada, or mail luis@example.com."),
			...sentences.flush(),
		],
		[
			"queen the fix is in,",
			"voice-autoresearch knows.",
			"Ask ada, or mail luis@example.com.",
		],
	);
});
