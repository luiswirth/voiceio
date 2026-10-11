import fs from "node:fs";
import path from "node:path";

// A staged situation: what the simulated user says and when, how the
// microphone hears it, and the scripted agent's replies.
export type Scenario = {
	user: Voice;
	microphone: Microphone;
	steps: Step[];
	// Seconds of quiet after the last step that end the run.
	tail: number | null;
	// Seconds after which the run ends regardless.
	timeout: number;
	agent: Script;
};

export type Voice = {
	// A Kokoro voice.
	name: string;
	speed: number;
	// Whether the phrases of a turn are cut from one utterance, sounding
	// broken off, or spoken apart, each sounding complete.
	together: boolean;
};

export type Microphone = {
	// How much of the speaker leaks into the microphone, as a gain.
	echo: number;
	// The level of a white noise floor, in dBFS RMS, or none.
	noise: number | null;
};

// One intended user turn, or a sound that is not a turn.
export type Step = {
	kind:
		| { kind: "turn"; parts: Part[] }
		// Speech that acknowledges without taking the turn, such as "mhm".
		| { kind: "backchannel"; text: string }
		| { kind: "cough"; seconds: number }
		// A recorded turn, labeled finished or not.
		| { kind: "recording"; path: string; finished: boolean };
	// The event the step waits for: `previous`, the end of the previous step's
	// audio, or a trace event after it, such as `voice.start`. `voice.end`
	// waits for the voice to stay silent for the delay.
	after: string;
	// Seconds from that event to the step's start.
	delay: number;
};

// A phrase, or a pause in seconds.
export type Part = string | number;

// The agent's script: seconds before its first chunk, the words per second
// it streams at, and its replies, in order, the last one repeating.
export type Script = { delay: number; rate: number; replies: string[] };

export function label(step: Step): string {
	switch (step.kind.kind) {
		case "turn":
			return "turn";
		case "backchannel":
			return "backchannel";
		case "cough":
			return "cough";
		case "recording":
			return step.kind.finished ? "turn" : "unfinished";
	}
}

type Raw = {
	user?: Partial<Voice>;
	microphone?: Partial<Microphone>;
	steps: RawStep[];
	tail?: number;
	timeout?: number;
	agent?: Partial<Script>;
};
type RawStep = {
	turn?: Part[];
	backchannel?: string;
	cough?: number;
	recording?: string;
	finished?: boolean;
	after?: string;
	delay?: number;
};

export function loadScenario(file: string): Scenario {
	const raw = JSON.parse(fs.readFileSync(file, "utf8")) as Raw;
	const directory = path.dirname(file);
	return {
		user: { name: "am_michael", speed: 1, together: false, ...raw.user },
		microphone: { echo: 0, noise: null, ...raw.microphone },
		steps: raw.steps.map((step) => {
			const after = step.after ?? "previous";
			return {
				kind: kind(step, directory),
				after,
				delay: step.delay ?? (after === "previous" ? 1 : 0),
			};
		}),
		tail: raw.tail ?? null,
		timeout: raw.timeout ?? 120,
		agent: { delay: 0.8, rate: 30, replies: ["Okay."], ...raw.agent },
	};
}

function kind(step: RawStep, directory: string): Step["kind"] {
	if (step.turn) return { kind: "turn", parts: step.turn };
	if (step.backchannel !== undefined)
		return { kind: "backchannel", text: step.backchannel };
	if (step.cough !== undefined) return { kind: "cough", seconds: step.cough };
	if (step.recording !== undefined) {
		// Relative to the scenario's file.
		return {
			kind: "recording",
			path: path.resolve(directory, step.recording),
			finished: step.finished ?? true,
		};
	}
	throw new Error("a step is a turn, a backchannel, a cough or a recording");
}
