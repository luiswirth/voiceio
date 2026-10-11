import assert from "node:assert/strict";
import { test } from "node:test";
import { hesitation } from "../src/engine.ts";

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
