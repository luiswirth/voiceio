import fs from "node:fs";
import path from "node:path";
import { listenRate, speechRate } from "../audio.ts";
import { Engine } from "../engine.ts";
import { Listener, type Patience } from "../listener.ts";
import type { Models } from "../models.ts";
import { Trace } from "../trace.ts";
import { closingSilences } from "../turn-detector.ts";
import { ScriptedAgent } from "./agent.ts";
import { loadScenario, type Scenario } from "./scenario.ts";
import { pausing, Random, read, resample, writeWAV } from "./signal.ts";
import { SimulatedAudio } from "./simulated-audio.ts";
import { recordTake, renderTakes, Stage } from "./stage.ts";

// Who speaks the user's side, overriding the scenario.
export type Casting = { voice?: string; speed?: number; together?: boolean };

export type Settings = { patience: Patience; speed: number };

// Runs a conversation against a staged scenario, in real time, with the
// audio ends simulated and the agent scripted by the scenario, and leaves
// in a new directory under `runs` its trace (`trace.jsonl`) and a
// recording (`audio.wav`: the microphone left, the speaker right). Returns
// the run's directory.
export async function rehearse(
	file: string,
	models: Models,
	settings: Settings,
	casting: Casting,
	runs: string,
): Promise<string> {
	const { scenario, name } = load(file, casting);
	const run = directory(name, runs);
	status("rendering the user's speech");
	const takes = await renderTakes(scenario, models.tts);
	const trace = new Trace(path.join(run, "trace.jsonl"));
	trace.event("run", describe(scenario, name, settings, "scripted"));
	const audio = new SimulatedAudio(
		trace,
		scenario.microphone.echo,
		scenario.microphone.noise,
	);
	let agent: ScriptedAgent | null = null;
	const engine = new Engine(
		models,
		audio,
		(message) => agent?.receive(message),
		trace,
		settings.patience,
	);
	agent = new ScriptedAgent(scenario.agent, engine, trace);
	await engine.receive({ type: "listen", on: true });
	trace.event("listening");
	audio.start((samples) => void engine.hear(samples));
	const stage = new Stage(takes, audio, trace);
	const timedOut = await stage.perform(
		scenario.tail ?? settings.patience.wait + 2,
		scenario.timeout,
	);
	trace.event("run.end", { timedOut });
	audio.finish();

	status("transcribing what was played");
	for (const [segment, samples] of audio.playedSegments().entries()) {
		if (samples.length === 0) continue;
		const resampled = resample(samples, speechRate, listenRate);
		// Too short a clip is rejected; silence pads it.
		const padded = new Float32Array(Math.max(resampled.length, listenRate * 2));
		padded.set(resampled);
		trace.event("played", {
			segment,
			text: await models.asr.transcribe(padded),
		});
	}
	const { input, output } = audio.recording();
	writeWAV([input, output], listenRate, path.join(run, "audio.wav"));
	trace.close();
	return run;
}

// Feeds only the user's side of a scenario through turn detection, as fast
// as it runs, with the trace's clock at the position in the audio. Every
// step follows the previous one by its delay, whatever its trigger, and
// nothing answers. Leaves the trace in a new directory under `runs`, and
// returns the directory.
export async function listenOffline(
	file: string,
	models: Models,
	settings: Settings,
	casting: Casting,
	runs: string,
): Promise<string> {
	const { scenario, name } = load(file, casting);
	const run = directory(name, runs);
	const takes = await renderTakes(scenario, models.tts);
	const parts: Float32Array[] = [];
	let length = 0;
	const truth: { take: (typeof takes)[number]; start: number }[] = [];
	for (const take of takes) {
		const start = length + Math.floor(take.delay * listenRate);
		truth.push({ take, start });
		parts.push(new Float32Array(start - length), take.samples);
		length = start + take.samples.length;
	}
	parts.push(
		new Float32Array(Math.floor((settings.patience.wait + 2) * listenRate)),
	);
	const track = new Float32Array(
		parts.reduce((sum, part) => sum + part.length, 0),
	);
	let offset = 0;
	for (const part of parts) {
		track.set(part, offset);
		offset += part.length;
	}
	if (scenario.microphone.noise !== null) {
		const random = new Random(1);
		const amplitude = 10 ** (scenario.microphone.noise / 20);
		for (let index = 0; index < track.length; index++) {
			track[index] = (track[index] ?? 0) + amplitude * random.gaussian();
		}
	}

	let position = 0;
	const trace = new Trace(
		path.join(run, "trace.jsonl"),
		() => position / listenRate,
	);
	trace.event("run", describe(scenario, name, settings, "none: offline"));
	trace.event("audio.start");
	for (const { take, start } of truth)
		recordTake(take, start / listenRate, trace);
	const listener = new Listener(
		models.vad,
		models.detector,
		settings.patience,
		trace,
	);
	for (let from = 0; from < track.length; from += SimulatedAudio.chunk) {
		const to = Math.min(track.length, from + SimulatedAudio.chunk);
		position = to;
		for (const event of await listener.feed(track.subarray(from, to))) {
			if (event.kind !== "ended") continue;
			const text =
				event.turn.length === 0 ? "" : await models.asr.transcribe(event.turn);
			trace.event("transcript", { text });
		}
	}
	trace.event("run.end", { timedOut: false });
	writeWAV([track], listenRate, path.join(run, "audio.wav"));
	trace.close();
	return run;
}

// How finished the turn detector judges each audio file to sound, with a
// silence of `pause` seconds put into its quietest moment in the middle
// third, and each silence inside then cut to `gap` seconds.
export async function judge(
	files: string[],
	models: Models,
	pause = 0,
	gap = Infinity,
): Promise<number[]> {
	const probabilities: number[] = [];
	for (const file of files) {
		let samples = read(file, listenRate);
		if (pause > 0) samples = pausing(samples, pause, listenRate);
		if (Number.isFinite(gap))
			samples = closingSilences(samples, Math.floor(gap * listenRate));
		probabilities.push(await models.detector.probability(samples));
	}
	return probabilities;
}

function load(
	file: string,
	casting: Casting,
): { scenario: Scenario; name: string } {
	const scenario = loadScenario(file);
	if (casting.voice !== undefined) scenario.user.name = casting.voice;
	if (casting.speed !== undefined) scenario.user.speed = casting.speed;
	if (casting.together !== undefined) scenario.user.together = casting.together;
	let name = path.basename(file).replace(/\.[^.]*$/, "");
	if (
		casting.voice !== undefined ||
		casting.speed !== undefined ||
		casting.together !== undefined
	) {
		name += `-${scenario.user.name}-${scenario.user.speed}${scenario.user.together ? "-together" : ""}`;
	}
	return { scenario, name };
}

function directory(name: string, runs: string): string {
	const stamp = new Date()
		.toISOString()
		.replace(/\.\d+Z$/, "Z")
		.replaceAll(":", "");
	const run = path.join(runs, `${stamp}-${name}`);
	fs.mkdirSync(run, { recursive: true });
	return run;
}

function describe(
	scenario: Scenario,
	name: string,
	settings: Settings,
	agent: string,
): Record<string, unknown> {
	return {
		scenario: name,
		agent,
		settle: settings.patience.settle,
		confidence: settings.patience.confidence,
		wait: settings.patience.wait,
		speed: settings.speed,
		voice: scenario.user.name,
		userSpeed: scenario.user.speed,
		echo: scenario.microphone.echo,
		noise: scenario.microphone.noise,
	};
}

export function status(message: string): void {
	process.stderr.write(`rehearsal: ${message}\n`);
}
