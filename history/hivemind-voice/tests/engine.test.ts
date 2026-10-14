import assert from "node:assert/strict";
import { test } from "node:test";
import { concat, listenRate, type Player } from "../src/audio.ts";
import {
	Engine,
	type FromEngine,
	type Models,
	type Transcription,
} from "../src/engine.ts";
import { step } from "../src/vad.ts";

// The engine's models, faked: any sound is speech, the turn detector
// judges every pause finished with `probability`, and the transcriber hears
// `words` in any sound. Speech is noise, at about -13 dBFS, as the user's
// turns reach in real use.
function models(words: string, probability = 1): Models {
	return {
		vad: {
			initialState: () => ({
				model: new Float32Array(0),
				context: new Float32Array(0),
				processed: 0,
				triggered: false,
				silenceStart: null,
			}),
			process: async (chunk, state, config) =>
				step(chunk.some((sample) => sample !== 0) ? 1 : 0, state, config),
		},
		detector: { probability: async () => probability },
		transcriber: {
			listen: (partial) => new Heard(words, partial),
			transcribe: async (samples) =>
				samples.some((sample) => sample !== 0) ? words : "",
		},
		speech: {
			stream: async (_text, piece) => piece(new Float32Array(24_000)),
		},
	};
}

// A stretch as the fake transcriber hears it: it tells its words once it
// heard 0.5 s of sound since the last commit, and settles them for a commit
// with sound after where it starts.
class Heard implements Transcription {
	heard = 0;
	private sound: number[] = [];
	private readonly words: string;
	private readonly partial: (text: string) => void;

	constructor(words: string, partial: (text: string) => void) {
		this.words = words;
		this.partial = partial;
	}

	hear(samples: Float32Array): void {
		samples.forEach((sample, i) => {
			if (sample !== 0) this.sound.push(this.heard + i);
		});
		this.heard += samples.length;
		if (this.words !== "" && this.sound.length >= listenRate / 2)
			this.partial(this.words);
	}

	async commit(from: number): Promise<string> {
		const heard = this.sound.some((at) => at >= from);
		this.sound = [];
		return heard ? this.words : "";
	}

	close(): void {}
}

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

// Noise standing in for speech, `gain` times as loud as the user.
const speech = (seconds: number, gain = 1) =>
	Float32Array.from(
		{ length: Math.round(seconds * listenRate) },
		(_, i) => gain * 0.3 * Math.sin(i * 1.3) * Math.sin(i * 0.07),
	);

// An engine listening, and what it sent.
async function listening(
	words: string,
	probability = 1,
): Promise<{ engine: Engine; sent: FromEngine[] }> {
	const sent: FromEngine[] = [];
	const engine = new Engine(models(words, probability), player, (message) =>
		sent.push(message),
	);
	await engine.receive({ type: "listen", on: true });
	return { engine, sent };
}

// An engine whose speaker plays a line it never finishes, and what it sent.
async function playing(
	words: string,
): Promise<{ engine: Engine; sent: FromEngine[] }> {
	const sent: FromEngine[] = [];
	let started = () => {};
	const play = new Promise<void>((resolve) => {
		started = resolve;
	});
	const engine = new Engine(
		models(words),
		{ ...player, play: () => started() },
		(message) => sent.push(message),
	);
	await engine.receive({ type: "say", message: "1", text: "Go on." });
	await engine.receive({ type: "end", message: "1" });
	await play;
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

const turn = (sent: FromEngine[]) => sent.find(({ type }) => type === "turn");

test("listening covers a turn only once it is told", async () => {
	const { engine, sent } = await listening("Lights on.");
	const said = speech(2);
	const end = await hear(engine, concat([silence(2), said, silence(4)]), 1000);
	const told = sent.findIndex((message) => message.type === "turn");
	assert.ok(told >= 0, "a turn is told");
	const before = covered(sent.slice(0, told));
	const after = covered(sent.slice(told));
	assert.deepEqual(before[0], { type: "covered", from: 1000, to: 1000 });
	const speechStart = 1000 + 2 * listenRate;
	for (const report of before) assert.ok(report.to <= speechStart);
	const last = after.at(-1);
	assert.ok(last !== undefined && last.to >= speechStart + said.length);
	assert.ok(last.to <= end);
});

test("a gap in the audio drops the turn in progress, for the client to recover", async () => {
	const { engine, sent } = await listening("Lights on.");
	const at = await hear(engine, concat([silence(1), speech(1)]), 0);
	const resumed = at + 3 * listenRate;
	await hear(engine, silence(4), resumed);
	assert.equal(turn(sent), undefined);
	const reports = covered(sent);
	assert.ok(reports.some((report) => report.from === resumed));
	for (const report of reports.filter((report) => report.from === 0))
		assert.ok(report.to <= listenRate);
});

test("turning the mic off tells the turn in progress and covers it", async () => {
	const { engine, sent } = await listening("Lights on");
	const end = await hear(engine, concat([silence(1), speech(2)]), 0);
	await engine.receive({ type: "listen", on: false });
	const told = sent.findIndex((message) => message.type === "turn");
	assert.ok(told >= 0);
	assert.deepEqual(covered(sent.slice(told)).at(-1), {
		type: "covered",
		from: 0,
		to: end,
	});
});

test("a faint turn is told as doubted", async () => {
	const { engine, sent } = await listening("Okay.");
	await hear(engine, concat([silence(1), speech(1, 0.01), silence(4)]), 0);
	assert.deepEqual(turn(sent), { type: "turn", text: "Okay.", doubt: "faint" });
});

test("while the speaker plays, a faint turn is none, and a loud one is told", async () => {
	const { engine, sent } = await playing("Okay.");
	await engine.receive({ type: "listen", on: true });
	const at = await hear(
		engine,
		concat([silence(1), speech(1, 0.01), silence(4)]),
		0,
	);
	assert.equal(
		sent.some(({ type }) => type === "speaking" || type === "turn"),
		false,
	);
	await hear(engine, concat([speech(1), silence(4)]), at);
	assert.ok(sent.some(({ type }) => type === "speaking"));
	assert.deepEqual(turn(sent), { type: "turn", text: "Okay." });
});

test("while the speaker plays, a sound without words cuts in on nothing", async () => {
	const { engine, sent } = await playing("");
	await engine.receive({ type: "listen", on: true });
	await hear(engine, concat([silence(2), speech(1), silence(4)]), 0);
	assert.equal(
		sent.some(({ type }) => type === "speaking" || type === "turn"),
		false,
	);
});

test("while the speaker plays, a turn too short for a partial cuts in once it is transcribed", async () => {
	const { engine, sent } = await playing("Stop.");
	await engine.receive({ type: "listen", on: true });
	await hear(engine, concat([silence(2), speech(0.3), silence(4)]), 0);
	const speaking = sent.findIndex(({ type }) => type === "speaking");
	const told = sent.findIndex(({ type }) => type === "turn");
	assert.ok(speaking >= 0 && told > speaking);
	assert.deepEqual(sent[told], { type: "turn", text: "Stop." });
});

test("while the speaker plays, a turn begun as the microphone opens is doubted", async () => {
	const { engine, sent } = await playing("Okay.");
	await engine.receive({ type: "listen", on: true });
	await hear(engine, concat([speech(1), silence(4)]), 0);
	assert.deepEqual(turn(sent), { type: "turn", text: "Okay.", doubt: "echo" });
});

test("transcribe answers apart from listening", async () => {
	const { engine, sent } = await listening("Good morning.");
	await engine.receive({ type: "transcribe", id: "1", samples: speech(1) });
	for (let i = 0; i < 100 && !sent.some((m) => m.type === "transcript"); i++)
		await new Promise((resolve) => setTimeout(resolve, 10));
	assert.deepEqual(
		sent.find(({ type }) => type === "transcript"),
		{ type: "transcript", id: "1", text: "Good morning." },
	);
});

test("a pause ends a turn whose words sound finished, though its voice does not", async () => {
	for (const [words, ends] of [
		["Is that true?", true],
		["I think that", false],
		["I think so, um.", false],
	] as const) {
		const { engine, sent } = await listening(words, 0);
		await hear(engine, concat([silence(1), speech(2), silence(2.2)]), 0);
		assert.equal(turn(sent) !== undefined, ends, words);
	}
});
