import assert from "node:assert/strict";
import { test } from "node:test";
import { RemotePlayer, type ToPlayer } from "../src/serve.ts";
import { Speaker } from "../src/speaker.ts";
import { Trace } from "../src/trace.ts";

// Speaks each line in two pieces of 100 samples, the second once `more`
// is called.
function twoPieces() {
	const waiting: (() => void)[] = [];
	return {
		more: () => waiting.shift()?.(),
		stream: async (_text: string, piece: (samples: Float32Array) => void) => {
			piece(new Float32Array(100));
			await new Promise<void>((resolve) => waiting.push(resolve));
			piece(new Float32Array(100));
		},
	};
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a line plays as its pieces come, and is heard once all played", async () => {
	const played: ToPlayer[] = [];
	const player = new RemotePlayer((command) => played.push(command));
	const speech = twoPieces();
	const speaker = new Speaker(player, speech, new Trace());
	speaker.say("one two three four");
	await tick();
	assert.equal(played.length, 1);
	// All its samples so far played, the line is not over yet.
	player.report(0, 100);
	speech.more();
	await tick();
	assert.equal(played.length, 2);
	player.report(0, 200);
	speaker.say("five six seven eight");
	await tick();
	// Half of what came of the second line, which is the fraction told.
	player.report(0, 250);
	assert.deepEqual(speaker.stop(), {
		heard: "one two three four five six …",
		cut: true,
	});
});

test("a dropped message stops at once, and the lines behind it play on", async () => {
	const played: string[] = [];
	const player = new RemotePlayer((command) =>
		played.push(
			command.type === "play" ? `play ${command.samples.length}` : command.type,
		),
	);
	const speech = twoPieces();
	const lines: (string | null)[] = [];
	const speaker = new Speaker(player, speech, new Trace(), (line) =>
		lines.push(line && `${line.message}: ${line.text}`),
	);
	speaker.say("one", { message: "1" });
	speaker.say("three", { message: "2" });
	speaker.say("two", { message: "1" }); // behind the other message
	await tick();
	speech.more();
	await tick();
	assert.deepEqual(played, ["play 100", "play 100", "play 100"]);
	speaker.drop("1");
	// What came of the other message is handed to the player again.
	assert.deepEqual(played.slice(3), ["stop", "play 100"]);
	speech.more();
	await tick();
	await tick();
	assert.deepEqual(played.slice(5), ["play 100"]); // nothing of "two"
	player.report(1, 200);
	assert.deepEqual(lines, ["1: one", "2: three", null]);
	assert.deepEqual(speaker.stop(), { heard: "three", cut: false });
});
