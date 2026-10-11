import fs from "node:fs";

type Event = { time: number; name: string; fields: Record<string, unknown> };

// What one step of the scenario came to.
export type Row = {
	scenario: string;
	step: string;
	kind: string;
	text: string;
	// Turns that ended while the user was still inside this intended turn.
	cutoffs: number;
	// Whether one detected turn covered this and an earlier intended turn.
	merged: boolean;
	// From the end of the user's speech to the turn ending.
	endLatency: number | null;
	// What ended the turn: the turn detector, or the wait.
	endReason: string | null;
	// The turn detector's probabilities at each pause, in order.
	verdicts: number[];
	// From the end of the user's speech to the agent's first audible sample.
	responseLatency: number | null;
	// From the user's onset to the agent's voice going silent, when the agent
	// was speaking at the onset.
	pauseLatency: number | null;
	// Whether the agent's turn was cancelled or its speech cut.
	interrupted: boolean | null;
	// What a sound that is not a turn did to the agent's voice.
	effect: string | null;
	// The marker's heard text against what was actually played.
	heard: string | null;
};

type Step = {
	index: number;
	kind: string;
	text: string;
	from: number;
	to: number;
};
type Turn = { time: number; from: number; to: number; reason: string };

const number = (value: unknown): number | null =>
	typeof value === "number" ? value : null;
const string = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

// Reads a rehearsal's trace back: a readable timeline, and per-step metrics
// that set what the voice did against what the simulated user meant.
export class Analysis {
	readonly scenario: string;
	private readonly events: Event[];
	private readonly origin: number;

	constructor(file: string) {
		const events: Event[] = [];
		for (const line of fs.readFileSync(file, "utf8").split("\n")) {
			if (line.trim() === "") continue;
			const { t, event, ...fields } = JSON.parse(line) as Record<
				string,
				unknown
			>;
			if (typeof t !== "number" || typeof event !== "string") continue;
			events.push({ time: t, name: event, fields });
		}
		// Ground truth is recorded ahead of time; a stable sort keeps the rest in order.
		this.events = events
			.map((event, index) => ({ event, index }))
			.sort((a, b) => a.event.time - b.event.time || a.index - b.index)
			.map(({ event }) => event);
		this.scenario =
			string(events.find((event) => event.name === "run")?.fields.scenario) ??
			file;
		this.origin =
			events.find((event) => event.name === "audio.start")?.time ?? 0;
	}

	timeline(): string {
		return this.events
			.map((event) => {
				const time = (event.time - this.origin).toFixed(3).padStart(8);
				const fields = Object.entries(event.fields)
					.sort(([a], [b]) => (a < b ? -1 : 1))
					.map(([key, value]) => `${key}=${this.show(value, key)}`);
				return [time, event.name.padEnd(18), ...fields].join(" ");
			})
			.join("\n");
	}

	private show(value: unknown, key: string): string {
		if (typeof value === "string") {
			const line = value.replaceAll("\n", " ");
			return `"${line.length > 90 ? `${line.slice(0, 87)}…` : line}"`;
		}
		if (typeof value === "number") {
			if ((key === "from" || key === "to") && value > this.origin)
				return (value - this.origin).toFixed(3);
			return Number.isInteger(value) ? String(value) : value.toFixed(3);
		}
		return JSON.stringify(value);
	}

	rows(): Row[] {
		const events = this.events;
		const steps: Step[] = events
			.filter((event) => event.name === "user.step")
			.map((event) => ({
				index: number(event.fields.step) ?? 0,
				kind: string(event.fields.kind) ?? "",
				text: string(event.fields.text) ?? "",
				from: number(event.fields.from) ?? event.time,
				to: number(event.fields.to) ?? event.time,
			}));
		// Turn spans are in microphone time, which starts at the origin.
		const turns: Turn[] = events
			.filter((event) => event.name === "turn.end")
			.map((event) => ({
				time: event.time,
				from: this.origin + (number(event.fields.start) ?? 0),
				to: this.origin + (number(event.fields.end) ?? 0),
				reason: string(event.fields.reason) ?? "",
			}));
		const slack = 0.3;
		const overlaps = (turn: Turn, step: Step) =>
			turn.from < step.to + slack && turn.to > step.from - slack;
		const transcriptAfter = (time: number) =>
			string(
				events.find(
					(event) => event.name === "transcript" && event.time >= time,
				)?.fields.text,
			);

		const rows: Row[] = [];
		for (const [position, step] of steps.entries()) {
			const next = steps[position + 1]?.from ?? Infinity;
			const row: Row = {
				scenario: this.scenario,
				step: String(step.index),
				kind: step.kind,
				text: step.text,
				cutoffs: 0,
				merged: false,
				endLatency: null,
				endReason: null,
				verdicts: [],
				responseLatency: null,
				pauseLatency: null,
				interrupted: null,
				effect: null,
				heard: null,
			};
			const speaking = this.audible(step.from);
			if (speaking) {
				// Only a pause or a stop soon after the onset is the user's doing.
				const silenced = events.find(
					(event) =>
						event.name === "voice.end" &&
						event.fields.cause !== "drained" &&
						event.time > step.from &&
						event.time < Math.min(next, step.to + 2),
				);
				row.pauseLatency = silenced ? silenced.time - step.from : null;
			}
			const window = events.filter(
				(event) => event.time > step.from && event.time < next,
			);
			const cut = window.some(
				(event) =>
					event.name === "cancel.sent" ||
					(event.name === "prompt.sent" &&
						string(event.fields.text)?.startsWith("[interrupted") === true),
			);
			if (step.kind === "turn" || step.kind === "unfinished") {
				row.cutoffs = turns.filter(
					(turn) => turn.time > step.from && turn.time < step.to,
				).length;
				row.merged = turns.some(
					(turn) =>
						overlaps(turn, step) &&
						steps
							.slice(0, position)
							.some(
								(earlier) => earlier.kind === "turn" && overlaps(turn, earlier),
							),
				);
				const end = turns.find(
					(turn) => turn.time >= step.to && turn.from < step.to + slack,
				);
				if (end) {
					row.endLatency = end.time - step.to;
					row.endReason = end.reason;
					// An unfinished turn should end only by the wait.
					if (step.kind === "unfinished" && end.reason !== "wait")
						row.cutoffs += 1;
					const voice = this.first("voice.start", end.time);
					row.responseLatency = voice ? voice.time - step.to : null;
				}
				row.verdicts = window
					.filter((event) => event.name === "turn.verdict")
					.flatMap((event) => number(event.fields.probability) ?? []);
				if (speaking) row.interrupted = cut;
				row.heard = this.heard(window);
			} else {
				const resumed =
					(this.first("voice.start", step.from)?.time ?? Infinity) < next;
				row.effect = cut
					? "cut the agent"
					: !speaking
						? "agent silent"
						: row.pauseLatency !== null
							? resumed
								? "paused, resumed"
								: "paused, not resumed"
							: "none";
				const heardAs = turns
					.filter((turn) => overlaps(turn, step))
					.flatMap((turn) => transcriptAfter(turn.time) ?? []);
				if (heardAs.length > 0)
					row.effect += ` (heard as "${heardAs.join(" | ")}")`;
			}
			rows.push(row);
		}

		// Turns that match no intended step, such as the agent's own echo.
		const phantoms = turns
			.filter((turn) => !steps.some((step) => overlaps(turn, step)))
			.map((turn) => transcriptAfter(turn.time) ?? "");
		if (phantoms.length > 0) {
			rows.push({
				...emptyRow(
					this.scenario,
					`phantom ×${phantoms.length}`,
					phantoms.find((text) => text !== "") ?? "",
				),
				effect: `${phantoms.filter((text) => text !== "").length} prompted the agent`,
			});
		}
		if (
			events.some(
				(event) => event.name === "run.end" && event.fields.timedOut === true,
			)
		) {
			rows.push({ ...emptyRow(this.scenario, "run", ""), effect: "timed out" });
		}
		return rows;
	}

	private first(name: string, after: number): Event | undefined {
		return this.events.find(
			(event) => event.name === name && event.time > after,
		);
	}

	private audible(time: number): boolean {
		return (
			this.events.findLast(
				(event) =>
					(event.name === "voice.start" || event.name === "voice.end") &&
					event.time <= time,
			)?.name === "voice.start"
		);
	}

	// The marker of the prompt in `window` against what the stop before it had
	// actually played, in words.
	private heard(window: Event[]): string | null {
		const prompt = window.find((event) => event.name === "prompt.sent");
		const text = string(prompt?.fields.text);
		const prefix = '[interrupted; the user heard: "';
		if (!prompt || !text?.startsWith(prefix)) return null;
		const close = text.indexOf('"]\n');
		if (close < 0) return null;
		const marker = text.slice(prefix.length, close);
		const stop = this.events.findLast(
			(event) => event.name === "audio.stop" && event.time <= prompt.time,
		);
		const segment = number(stop?.fields.segment);
		if (segment === null) return null;
		const played =
			string(
				this.events.find(
					(event) =>
						event.name === "played" && event.fields.segment === segment,
				)?.fields.text,
			) ?? "";
		const claimed = words(marker);
		const actual = words(played);
		const tail = (list: string[]) => list.slice(-3).join(" ");
		const difference = claimed.length - actual.length;
		return `${difference >= 0 ? "+" : ""}${difference} words (claimed …${tail(claimed)}, played …${tail(actual)})`;
	}
}

function emptyRow(scenario: string, kind: string, text: string): Row {
	return {
		scenario,
		step: "–",
		kind,
		text,
		cutoffs: 0,
		merged: false,
		endLatency: null,
		endReason: null,
		verdicts: [],
		responseLatency: null,
		pauseLatency: null,
		interrupted: null,
		effect: null,
		heard: null,
	};
}

function words(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^\p{L}\p{N}']+/u)
		.filter((word) => word !== "");
}

const seconds = (value: number | null) =>
	value === null ? "" : value.toFixed(2);

export function table(rows: Row[]): string {
	const lines = [
		"| scenario | step | kind | verdicts | cut-offs | merged | end | response | pause | interrupted | effect | heard |",
		"|---|---|---|---|---|---|---|---|---|---|---|---|",
	];
	for (const row of rows) {
		const cells = [
			row.scenario,
			row.step,
			row.kind,
			row.verdicts.map((verdict) => verdict.toFixed(2)).join(" "),
			row.kind === "turn" || row.kind === "unfinished"
				? String(row.cutoffs)
				: "",
			row.merged ? "yes" : "",
			seconds(row.endLatency) + (row.endReason === "wait" ? " (wait)" : ""),
			seconds(row.responseLatency),
			seconds(row.pauseLatency),
			row.interrupted === null ? "" : row.interrupted ? "yes" : "no",
			row.effect ?? "",
			row.heard ?? "",
		];
		lines.push(`| ${cells.join(" | ")} |`);
	}
	return lines.join("\n");
}

// Turn-taking over all intended turns: how many were cut off or merged, how
// many ended only by the wait, and the median end latency.
export function summary(rows: Row[]): string {
	const turns = rows.filter((row) => row.kind === "turn");
	const unfinished = rows.filter((row) => row.kind === "unfinished");
	const latencies = turns
		.flatMap((row) => row.endLatency ?? [])
		.sort((a, b) => a - b);
	const median =
		latencies.length === 0
			? Number.NaN
			: (latencies[Math.floor(latencies.length / 2)] ?? Number.NaN);
	return (
		`turns ${turns.length}, cut off ${turns.filter((row) => row.cutoffs > 0).length},` +
		` merged ${turns.filter((row) => row.merged).length}, ended by the wait ${turns.filter((row) => row.endReason === "wait").length},` +
		` median end latency ${median.toFixed(2)} s` +
		(unfinished.length === 0
			? ""
			: `; unfinished ${unfinished.length}, cut off ${unfinished.filter((row) => row.cutoffs > 0).length}`)
	);
}
