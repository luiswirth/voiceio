import assert from "node:assert/strict";
import { test } from "node:test";
import { listenRate, Samples } from "../src/audio.ts";
import { Windows, type Word } from "../src/windows.ts";

// A turn of a word every 0.5 s, "w0", "w1", …, whose samples are their own
// position, counted from 1, so that the fake recognizer knows where in the
// turn it listens. It hears the words that start in what it is given, and
// mishears those at its edges, as a real one hears words cut in two.
const spacing = listenRate / 2;
const count = 80;
const turn = Float32Array.from({ length: count * spacing }, (_, i) => i + 1);

async function recognize(samples: Float32Array): Promise<Word[]> {
	const first = samples.findIndex((sample) => sample !== 0);
	const offset = (samples[first] ?? 1) - 1 - first;
	const words: Word[] = [];
	for (let k = 0; k < count; k++) {
		const start = k * spacing - offset;
		if (start < 0 || start >= samples.length) continue;
		const edge = start < spacing || samples.length - start <= spacing;
		words.push({ start, text: ` ${edge ? "x" : `w${k}`}` });
	}
	return words;
}

test("a turn's windows join where they agree, and only its rest is heard at its end", async () => {
	const windows = new Windows(recognize);
	const audio = new Samples();
	const chunk = listenRate / 10;
	for (let at = 0; at < turn.length; at += chunk) {
		audio.push(turn.subarray(at, at + chunk));
		windows.grow(audio);
	}
	assert.ok(windows.started);
	const rest = audio.view(windows.next).slice();
	assert.ok(rest.length < turn.length / 3, "the rest is short");
	const words = (await windows.text(rest)).split(" ");
	// Only the turn's own first and last words are at an edge.
	assert.deepEqual(words, [
		"x",
		...Array.from({ length: count - 2 }, (_, k) => `w${k + 1}`),
		"x",
	]);
});
