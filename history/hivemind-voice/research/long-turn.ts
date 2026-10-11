// A long turn of thinking aloud, fed to the engine in real time: how long
// after its end the turn arrives, how far the partial transcripts lag
// behind the speech, and what the final transcript says.
//
// usage: node research/long-turn.ts [pause seconds, default 0.5]
import { concat, listenRate, type Player } from "../src/audio.ts";
import { Engine, type FromEngine } from "../src/engine.ts";
import { loadModels } from "../src/models.ts";
import { resample } from "../src/rehearsal/signal.ts";
import { Trace } from "../src/trace.ts";

const pause = Number(process.argv[2] ?? 0.5);
const sentences = [
	"I think we should go for more interesting principles, and",
	"one that I believe we already have written down is the idea that agents and humans",
	"have the same abilities, so that whatever a human can do in the client,",
	"an agent can do through its tools, and the other way around.",
	"The second thing I keep coming back to is that a hive is a place to live,",
	"which means that agents should feel at home there, and not like",
	"workers that are spawned for one task and then thrown away.",
	"And then there is the question of how voice fits into all of this,",
	"because if I want to do nearly all of my work by voice,",
	"then the whole thing has to feel like talking to a person,",
	"where I can pause, think, and keep going for as long as I want,",
	"without being cut off, and without waiting for ages at the end.",
];

const models = await loadModels();
const silence = (seconds: number) =>
	new Float32Array(Math.round(seconds * listenRate));
const parts: Float32Array[] = [silence(1)];
for (const sentence of sentences) {
	parts.push(
		resample(
			await models.tts.synthesize(sentence, "am_michael"),
			24_000,
			listenRate,
		),
		silence(pause),
	);
}
parts.push(silence(4));
const audio = concat(parts);
const speechEnd = audio.length - 4 * listenRate - pause * listenRate;

const player: Player = {
	play: (_samples, played) => played(),
	playhead: 0,
	pause: () => {},
	resume: () => {},
	stop: () => {},
};
const start = performance.now();
const now = () => (performance.now() - start) / 1000;
const sent: { at: number; message: FromEngine }[] = [];
const trace = new Trace(process.env.TRACE ?? null);
const engine = new Engine(
	models,
	player,
	(message) => sent.push({ at: now(), message }),
	trace,
);
await engine.receive({ type: "listen", on: true });

// Real time, in deliveries of 85 ms, as a browser's microphone sends them.
const chunk = 1360;
for (let i = 0; i < audio.length; i += chunk) {
	const due = i / listenRate;
	const wait = due - now();
	if (wait > 0)
		await new Promise((resolve) => setTimeout(resolve, wait * 1000));
	void engine.hear(audio.subarray(i, i + chunk), i);
}
await new Promise((resolve) => setTimeout(resolve, 3000));

const turns = sent.filter(({ message }) => message.type === "turn");
const partials = sent.filter(({ message }) => message.type === "partial");
// A partial's lag: from when it was sent back to when the words it ends
// with were spoken, approximated by the share of the words it holds.
const words = sentences.join(" ").split(/\s+/).length;
const lags = partials.map(({ at, message }) => {
	const count = "text" in message ? message.text.split(/\s+/).length : 0;
	const spoken = 1 + ((speechEnd / listenRate - 1) * count) / words;
	return at - spoken;
});
const end = speechEnd / listenRate;
console.log(
	`speech ends at ${end.toFixed(2)} s, ${words} words, pauses of ${pause} s`,
);
for (const { at, message } of turns)
	console.log(
		`turn at ${at.toFixed(2)} s, ${(at - end).toFixed(2)} s after the speech: ${"text" in message ? message.text : ""}`,
	);
const sorted = lags.toSorted((a, b) => a - b);
const quantile = (q: number) =>
	sorted[Math.floor(q * (sorted.length - 1))] ?? NaN;
console.log(
	`partials: ${partials.length}, lag median ${quantile(0.5).toFixed(2)} s, 90th ${quantile(0.9).toFixed(2)} s, max ${quantile(1).toFixed(2)} s`,
);
process.exit(0);
