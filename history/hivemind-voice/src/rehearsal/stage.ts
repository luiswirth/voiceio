import { listenRate, speechRate } from "../audio.ts";
import type { Synthesizer } from "../models.ts";
import { log, type Trace, type TraceEvent } from "../trace.ts";
import { label, type Scenario } from "./scenario.ts";
import { cough, Random, read, resample, trim } from "./signal.ts";
import type { SimulatedAudio } from "./simulated-audio.ts";

// A step rendered to audio at `listenRate`.
export type Take = {
	index: number;
	kind: string;
	text: string;
	after: string;
	delay: number;
	samples: Float32Array;
	// Each phrase, with its first and last sample in `samples`.
	phrases: { text: string; from: number; to: number }[];
};

// Renders every step ahead of the run, so that synthesis takes no time
// during it.
export async function renderTakes(
	scenario: Scenario,
	tts: Synthesizer,
): Promise<Take[]> {
	const random = new Random(7);
	const speak = async (text: string) =>
		resample(
			trim(
				await tts.synthesize(text, scenario.user.name, scenario.user.speed),
				speechRate,
			),
			speechRate,
			listenRate,
		);
	if (scenario.user.together) {
		// Cutting phrases from one utterance needs the phonemes' durations,
		// which this synthesizer does not give.
		log("cannot cut phrases from one utterance, speaking them apart");
	}
	const takes: Take[] = [];
	for (const [index, step] of scenario.steps.entries()) {
		const parts: Float32Array[] = [];
		const phrases: Take["phrases"] = [];
		let length = 0;
		const add = (samples: Float32Array, text: string | null) => {
			if (text !== null)
				phrases.push({ text, from: length, to: length + samples.length });
			parts.push(samples);
			length += samples.length;
		};
		switch (step.kind.kind) {
			case "turn":
				for (const part of step.kind.parts) {
					if (typeof part === "string") add(await speak(part), part);
					else add(new Float32Array(Math.floor(part * listenRate)), null);
				}
				break;
			case "backchannel":
				add(await speak(step.kind.text), step.kind.text);
				break;
			case "recording": {
				const name =
					step.kind.path
						.split("/")
						.at(-1)
						?.replace(/\.[^.]*$/, "") ?? "";
				add(trim(read(step.kind.path, listenRate), listenRate), name);
				break;
			}
			case "cough":
				add(cough(step.kind.seconds, listenRate, random), "(cough)");
				break;
		}
		const samples = new Float32Array(length);
		let offset = 0;
		for (const part of parts) {
			samples.set(part, offset);
			offset += part.length;
		}
		takes.push({
			index,
			kind: label(step),
			text: phrases.map((phrase) => phrase.text).join(" … "),
			after: step.after,
			delay: step.delay,
			samples,
			phrases,
		});
	}
	return takes;
}

// The simulated user: plays each take into the microphone once its trigger
// has happened, and records what it played as ground truth.
export class Stage {
	private readonly takes: Take[];
	private readonly audio: SimulatedAudio;
	private readonly trace: Trace;
	private readonly events: TraceEvent[] = [];
	cancelled = false;

	constructor(takes: Take[], audio: SimulatedAudio, trace: Trace) {
		this.takes = takes;
		this.audio = audio;
		this.trace = trace;
		trace.observe((event) => this.events.push(event));
	}

	// Plays the steps in order, then waits until the conversation has been
	// quiet for `tail`, or until `timeout` has passed since the audio started.
	// Returns whether the run ended by timing out.
	async perform(tail: number, timeout: number): Promise<boolean> {
		const origin = this.audio.origin ?? this.trace.now;
		let last = origin;
		let next = 0;
		while (!this.cancelled) {
			await new Promise((resolve) => setTimeout(resolve, 10));
			const now = this.trace.now;
			if (now - origin > timeout) return true;
			const take = this.takes[next];
			if (take) {
				const due = dueTime(take, last, this.events);
				if (due === null || due > now) continue;
				last = this.play(take, due);
				next += 1;
			} else if (now > last && quiet(this.events, last, tail, now)) {
				return false;
			}
		}
		return false;
	}

	private play(take: Take, time: number): number {
		const start = this.audio.say(take.samples, time);
		recordTake(take, start, this.trace);
		return start + take.samples.length / listenRate;
	}
}

// Records what the user means by a take that starts at `start`.
export function recordTake(take: Take, start: number, trace: Trace): void {
	trace.record("user.step", start, {
		step: take.index,
		kind: take.kind,
		text: take.text,
		from: start,
		to: start + (take.phrases.at(-1)?.to ?? 0) / listenRate,
	});
	for (const phrase of take.phrases) {
		trace.record("user.phrase", start + phrase.from / listenRate, {
			step: take.index,
			text: phrase.text,
			from: start + phrase.from / listenRate,
			to: start + phrase.to / listenRate,
		});
	}
}

// When a step is due, if its trigger has happened.
function dueTime(
	take: Take,
	last: number,
	events: TraceEvent[],
): number | null {
	if (take.after === "previous") return last + take.delay;
	const candidates = events.filter(
		(event) => event.name === take.after && event.time >= last,
	);
	if (take.after !== "voice.end")
		return candidates[0] ? candidates[0].time + take.delay : null;
	// The voice has to stay silent for the delay.
	for (const candidate of candidates) {
		const due = candidate.time + take.delay;
		const resumed = events.some(
			(event) =>
				event.name === "voice.start" &&
				event.time > candidate.time &&
				event.time <= due,
		);
		if (!resumed) return due;
	}
	return null;
}

// Whether the conversation has settled: no prompt in flight, the voice
// silent, and nothing recorded for `tail` seconds.
function quiet(
	events: TraceEvent[],
	since: number,
	tail: number,
	now: number,
): boolean {
	const sent = events.filter((event) => event.name === "prompt.sent").length;
	const done = events.filter((event) => event.name === "prompt.done").length;
	const voice = events.findLast(
		(event) => event.name === "voice.start" || event.name === "voice.end",
	);
	const latest = events
		.filter((event) => !event.name.startsWith("user."))
		.reduce((latest, event) => Math.max(latest, event.time), since);
	return (
		sent === done &&
		voice?.name !== "voice.start" &&
		now - Math.max(latest, since) >= tail
	);
}
