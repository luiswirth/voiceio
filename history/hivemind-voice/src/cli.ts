// The voice's research rig: `rehearse` a staged scenario, `analyze` the
// traces of runs, `judge` how finished recorded turns sound.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { patience } from "./listener.ts";
import { loadModels } from "./models.ts";
import { Analysis, type Row, summary, table } from "./rehearsal/analysis.ts";
import {
	type Casting,
	judge,
	listenOffline,
	rehearse,
} from "./rehearsal/rehearse.ts";

const [command, ...rest] = process.argv.slice(2);

const conversation = {
	settle: { type: "string", default: String(patience.settle) },
	confidence: { type: "string", default: String(patience.confidence) },
	wait: { type: "string", default: String(patience.wait) },
	speed: { type: "string", default: "1" },
} as const;

switch (command) {
	case "rehearse": {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			options: {
				...conversation,
				runs: { type: "string", default: "runs" },
				voice: { type: "string" },
				"user-speed": { type: "string" },
				together: { type: "string" },
				offline: { type: "boolean", default: false },
			},
		});
		const scenario = positionals[0];
		if (!scenario) usage();
		const settings = {
			patience: {
				settle: Number(values.settle),
				confidence: Number(values.confidence),
				wait: Number(values.wait),
			},
			speed: Number(values.speed),
		};
		const casting: Casting = {};
		if (values.voice !== undefined) casting.voice = values.voice;
		if (values["user-speed"] !== undefined)
			casting.speed = Number(values["user-speed"]);
		if (values.together !== undefined)
			casting.together = values.together === "true";
		const models = await loadModels(settings.speed);
		const run = values.offline
			? await listenOffline(scenario, models, settings, casting, values.runs)
			: await rehearse(scenario, models, settings, casting, values.runs);
		const analysis = new Analysis(path.join(run, "trace.jsonl"));
		const report = `${analysis.timeline()}\n\n${table(analysis.rows())}\n`;
		fs.writeFileSync(path.join(run, "report.txt"), report);
		process.stderr.write(`${report}\nrun: ${run}\n`);
		process.exit(0);
		break;
	}
	case "analyze": {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			options: { timeline: { type: "boolean", default: false } },
		});
		const rows: Row[] = [];
		for (const file of positionals) {
			const trace = fs.statSync(file).isDirectory()
				? path.join(file, "trace.jsonl")
				: file;
			const analysis = new Analysis(trace);
			if (values.timeline) console.log(`${analysis.timeline()}\n`);
			rows.push(...analysis.rows());
		}
		console.log(table(rows));
		console.log(`\n${summary(rows)}`);
		break;
	}
	case "judge": {
		const { values, positionals } = parseArgs({
			args: rest,
			allowPositionals: true,
			options: {
				pause: { type: "string", default: "0" },
				gap: { type: "string" },
			},
		});
		const models = await loadModels();
		const gap = values.gap === undefined ? Infinity : Number(values.gap);
		const probabilities = await judge(
			positionals,
			models,
			Number(values.pause),
			gap,
		);
		for (const [index, probability] of probabilities.entries()) {
			console.log(probability.toFixed(3), positionals[index]);
		}
		process.exit(0);
		break;
	}
	default:
		usage();
}

function usage(): never {
	process.stderr.write(
		"usage: voice rehearse [--offline] [--settle s] [--confidence p] [--wait s] [--speed x] [--runs dir]\n" +
			"                      [--voice name] [--user-speed x] [--together true|false] <scenario>\n" +
			"       voice analyze [--timeline] <trace or run directory>...\n" +
			"       voice judge [--pause s] [--gap s] <audio file>...\n",
	);
	process.exit(2);
}
