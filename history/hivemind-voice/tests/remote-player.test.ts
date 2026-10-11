import assert from "node:assert/strict";
import { test } from "node:test";
import { RemotePlayer, type ToPlayer } from "../src/serve.ts";

test("a remote player plays as its reports say, and drops stale ones", () => {
	const sent: ToPlayer[] = [];
	const player = new RemotePlayer((command) => sent.push(command));
	const played: string[] = [];
	player.play(new Float32Array(100), () => played.push("a"));
	player.play(new Float32Array(50), () => played.push("b"));
	assert.equal(player.playhead, 0);
	player.report(0, 120);
	assert.deepEqual(played, ["a"]);
	assert.equal(player.playhead, 120);
	// It never runs ahead of what it was given.
	player.report(0, 400);
	assert.deepEqual(played, ["a", "b"]);
	assert.equal(player.playhead, 150);
	// The next line starts where the last ended.
	player.play(new Float32Array(10), () => played.push("c"));
	player.stop();
	assert.deepEqual(played, ["a", "b", "c"]);
	assert.equal(player.playhead, 0);
	// A report from before the stop is dropped.
	player.play(new Float32Array(10), () => played.push("d"));
	player.report(0, 160);
	assert.equal(player.playhead, 0);
	player.report(1, 10);
	assert.deepEqual(played, ["a", "b", "c", "d"]);
	assert.deepEqual(
		sent.map(({ type }) => type),
		["play", "play", "play", "stop", "play"],
	);
	assert.deepEqual(sent[3], { type: "stop", stops: 1 });
});
