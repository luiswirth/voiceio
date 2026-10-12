import assert from "node:assert/strict";
import { test } from "node:test";
import { concat, listenRate, type Player } from "../src/audio.ts";
import { Engine, type FromEngine } from "../src/engine.ts";
import { loadModels, modelsFetched } from "../src/models.ts";
import { resample } from "../src/rehearsal/signal.ts";

// The real models, fetched once by `loadModels`; without them, these tests
// are skipped rather than fetching them.
const skip = modelsFetched() ? false : "the models are not fetched";
const models = skip ? null : await loadModels();

// A speaker that plays nothing.
const player: Player = {
	play: (_samples, played) => played(),
	playhead: 0,
	pause: () => {},
	resume: () => {},
	stop: () => {},
};

const silence = (seconds: number) =>
	new Float32Array(Math.round(seconds * listenRate));

async function speech(text: string): Promise<Float32Array> {
	if (models === null) throw new Error("no models");
	return resample(await models.tts.synthesize(text), 24_000, listenRate);
}

// An engine listening, and what it sent.
async function listening(): Promise<{ engine: Engine; sent: FromEngine[] }> {
	if (models === null) throw new Error("no models");
	const sent: FromEngine[] = [];
	const engine = new Engine(models, player, (message) => sent.push(message));
	await engine.receive({ type: "listen", on: true });
	return { engine, sent };
}

// Feeds `samples` as the microphone delivers them, from the position `at`.
async function hear(
	engine: Engine,
	samples: Float32Array,
	at: number,
): Promise<number> {
	const chunk = 1360;
	for (let i = 0; i < samples.length; i += chunk)
		await engine.hear(samples.subarray(i, i + chunk), at + i);
	return at + samples.length;
}

const covered = (sent: FromEngine[]) =>
	sent.filter((message) => message.type === "covered");

test("listening covers a turn only once it is told", { skip }, async () => {
	const { engine, sent } = await listening();
	const said = await speech("Please turn the lights on in the kitchen.");
	const end = await hear(engine, concat([silence(2), said, silence(4)]), 1000);
	const turn = sent.findIndex((message) => message.type === "turn");
	assert.ok(turn >= 0, "a turn is told");
	const before = covered(sent.slice(0, turn));
	const after = covered(sent.slice(turn));
	assert.deepEqual(before[0], { type: "covered", from: 1000, to: 1000 });
	const speechStart = 1000 + 2 * listenRate;
	for (const report of before) assert.ok(report.to <= speechStart);
	const last = after.at(-1);
	assert.ok(last !== undefined && last.to >= speechStart + said.length);
	assert.ok(last.to <= end);
});

test("a gap in the audio drops the turn in progress, for the client to recover", {
	skip,
}, async () => {
	const { engine, sent } = await listening();
	const said = await speech("Please turn the lights on in the kitchen.");
	const half = said.subarray(0, said.length >> 1);
	const at = await hear(engine, concat([silence(1), half]), 0);
	const resumed = at + 3 * listenRate;
	await hear(engine, silence(4), resumed);
	assert.equal(
		sent.some((message) => message.type === "turn"),
		false,
	);
	const reports = covered(sent);
	assert.ok(reports.some((report) => report.from === resumed));
	for (const report of reports.filter((report) => report.from === 0))
		assert.ok(report.to <= listenRate);
});

test("turning the mic off tells the turn in progress and covers it", {
	skip,
}, async () => {
	const { engine, sent } = await listening();
	const said = await speech("Please turn the lights on in the kitchen");
	const end = await hear(engine, concat([silence(1), said]), 0);
	await engine.receive({ type: "listen", on: false });
	const turn = sent.findIndex((message) => message.type === "turn");
	assert.ok(turn >= 0);
	assert.deepEqual(covered(sent.slice(turn)).at(-1), {
		type: "covered",
		from: 0,
		to: end,
	});
});

test("a faint turn is told as doubted", { skip }, async () => {
	const { engine, sent } = await listening();
	// About -50 dBFS, where synthesized speech reaches about -17.
	const said = (await speech("Okay.")).map((sample) => sample * 0.02);
	await hear(engine, concat([silence(1), said, silence(4)]), 0);
	const turn = sent.find((message) => message.type === "turn");
	assert.ok(turn !== undefined, "a turn is told");
	assert.equal(turn.doubt, "faint");
});

test("while the speaker plays, a faint turn is none, and a loud one is told", {
	skip,
}, async () => {
	if (models === null) throw new Error("no models");
	const sent: FromEngine[] = [];
	// A speaker that never finishes a line.
	let started = () => {};
	const playing: Player = { ...player, play: () => started() };
	const engine = new Engine(models, playing, (message) => sent.push(message));
	await engine.receive({ type: "listen", on: true });
	const play = new Promise<void>((resolve) => {
		started = resolve;
	});
	await engine.receive({ type: "say", message: "1", text: "Go on." });
	await engine.receive({ type: "end", message: "1" });
	await play;
	const said = await speech("Okay.");
	const faint = said.map((sample) => sample * 0.02);
	const at = await hear(engine, concat([silence(1), faint, silence(4)]), 0);
	assert.equal(
		sent.some(({ type }) => type === "speaking" || type === "turn"),
		false,
	);
	await hear(engine, concat([said, silence(4)]), at);
	assert.ok(sent.some(({ type }) => type === "speaking"));
	assert.deepEqual(
		sent.find(({ type }) => type === "turn"),
		{ type: "turn", text: "Okay." },
	);
});

test("while the speaker plays, a turn begun as the microphone opens is doubted", {
	skip,
}, async () => {
	if (models === null) throw new Error("no models");
	const sent: FromEngine[] = [];
	// A speaker that never finishes a line.
	let started = () => {};
	const playing: Player = { ...player, play: () => started() };
	const engine = new Engine(models, playing, (message) => sent.push(message));
	const play = new Promise<void>((resolve) => {
		started = resolve;
	});
	await engine.receive({ type: "say", message: "1", text: "Go on." });
	await engine.receive({ type: "end", message: "1" });
	await play;
	await engine.receive({ type: "listen", on: true });
	await hear(engine, concat([await speech("Okay."), silence(4)]), 0);
	assert.deepEqual(
		sent.find(({ type }) => type === "turn"),
		{ type: "turn", text: "Okay.", doubt: "echo" },
	);
});

test("transcribe answers apart from listening", { skip }, async () => {
	const { engine, sent } = await listening();
	await engine.receive({
		type: "transcribe",
		id: "1",
		samples: await speech("Good morning."),
	});
	for (let i = 0; i < 100 && !sent.some((m) => m.type === "transcript"); i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	const answer = sent.find((message) => message.type === "transcript");
	assert.ok(answer !== undefined && "text" in answer);
	assert.match(answer.text, /good morning/i);
});
