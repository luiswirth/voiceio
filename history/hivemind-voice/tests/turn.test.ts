import assert from "node:assert/strict";
import { test } from "node:test";
import { loudest } from "../src/audio.ts";
import { hesitation } from "../src/engine.ts";
import { finished } from "../src/listener.ts";

test("hesitations alone are no turn, backchannels and words are", () => {
	for (const text of ["Hmm.", "Hm", "Um,", "Uh, um.", "Erm...", "Ah."])
		assert.equal(hesitation(text), true, text);
	for (const text of [
		"",
		"Mhm.",
		"Mm-hmm.",
		"Uh-huh.",
		"Yeah.",
		"Hmm, okay.",
		"Um, I think so.",
	])
		assert.equal(hesitation(text), false, text);
});

test("a turn's loudest 100 ms gives its level", () => {
	const quiet = Float32Array.from(
		{ length: 16_000 },
		(_, i) => 0.001 * Math.sin(i),
	);
	const loud = Float32Array.from(quiet, (sample, i) =>
		i > 8000 && i < 10_000 ? sample * 300 : sample,
	);
	assert.ok(loudest(quiet) < -60);
	assert.ok(loudest(loud) > -20);
	assert.equal(loudest(new Float32Array(0)), -120);
});

test("words sound finished at the end of a sentence, not on a filler", () => {
	assert.ok(finished("Is that true?"));
	assert.ok(finished('He said "go."'));
	assert.ok(!finished("I think that"));
	assert.ok(!finished("So I went there and."));
	assert.ok(!finished("Hmm."));
	assert.ok(!finished(""));
});
