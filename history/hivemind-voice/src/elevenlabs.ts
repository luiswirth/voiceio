import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Speech } from "./speaker.ts";
import { log } from "./trace.ts";

// The ElevenLabs API key: `ELEVENLABS_API_KEY`, or else
// `~/.config/elevenlabs/api-key`, if either is there.
export function elevenLabsKey(): string | null {
	const fromEnvironment = process.env.ELEVENLABS_API_KEY;
	if (fromEnvironment) return fromEnvironment;
	const file = path.join(os.homedir(), ".config", "elevenlabs", "api-key");
	return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null;
}

// Jessica, a premade voice: "Playful, Bright, Warm", conversational.
export const defaultElevenLabsVoice = "cgSgspJ2msm6clMCkdW9";

// Eleven v4 Turbo is served only over the dialogue WebSocket. Its PCM comes
// at `speechRate`, as 16-bit little-endian samples.
const server =
	"wss://api.elevenlabs.io/v1/text-to-dialogue/stream-input?model_id=eleven_v4_turbo&output_format=pcm_24000";
// The server closes a connection that hears nothing for 20 s.
const keepAlive = 15_000;
// How long a connection is kept open after the last line, so that a reply
// pays no connection, about 0.5 s, before its first word.
const linger = 30 * 60_000;
// How long a line may go without a message from the server before it fails.
const silence = 5_000;
// How long after a failure lines go to the fallback, so that an outage or
// spent characters cost no time on every line.
const cooldown = 60_000;

type Line = {
	chunks: Buffer[];
	done: (samples: Float32Array) => void;
	failed: (error: Error) => void;
	timer: NodeJS.Timeout;
};

// One session of the dialogue WebSocket, which speaks one line at a time.
class Connection {
	readonly opened: Promise<void>;
	closed = false;
	lastUsed = Date.now();
	private readonly socket: WebSocket;
	private readonly voice: string;
	private line: Line | null = null;
	private readonly heartbeat: NodeJS.Timeout;

	constructor(key: string, voice: string, endpoint: string) {
		this.voice = voice;
		this.socket = new WebSocket(endpoint);
		this.opened = new Promise((resolve, reject) => {
			this.socket.onopen = () => {
				// The key goes in the first message, never in the URL.
				this.socket.send(JSON.stringify({ voices: [voice], xi_api_key: key }));
				resolve();
			};
			this.socket.onerror = () => reject(new Error("cannot connect"));
		});
		this.opened.catch(() => {});
		this.socket.onmessage = (event) => this.received(String(event.data));
		this.socket.onclose = (event) => {
			this.closed = true;
			clearInterval(this.heartbeat);
			this.fail(new Error(`connection closed, ${event.code} ${event.reason}`));
		};
		this.heartbeat = setInterval(() => {
			if (Date.now() - this.lastUsed > linger) this.close();
			else if (this.socket.readyState === WebSocket.OPEN)
				this.socket.send(JSON.stringify({ keep_alive: true }));
		}, keepAlive);
		this.heartbeat.unref();
	}

	async speak(text: string): Promise<Float32Array> {
		await this.opened;
		this.lastUsed = Date.now();
		return new Promise((done, failed) => {
			this.line = { chunks: [], done, failed, timer: this.timer() };
			this.socket.send(
				JSON.stringify({
					inputs: [{ text, voice_id: this.voice }],
					flush: true,
				}),
			);
		});
	}

	close(): void {
		this.closed = true;
		this.socket.close();
	}

	private timer(): NodeJS.Timeout {
		return setTimeout(() => {
			// Audio still to come would belong to no line.
			this.close();
			this.fail(new Error("no answer"));
		}, silence);
	}

	private received(data: string): void {
		const line = this.line;
		const message = JSON.parse(data) as {
			audio?: string;
			is_final_audio_for_turn?: boolean;
			error?: string;
			message?: string;
		};
		if (message.error !== undefined) {
			this.fail(new Error(`${message.error}: ${message.message}`));
			return;
		}
		if (line === null) return;
		clearTimeout(line.timer);
		line.timer = this.timer();
		if (message.audio) line.chunks.push(Buffer.from(message.audio, "base64"));
		if (message.is_final_audio_for_turn) {
			clearTimeout(line.timer);
			this.line = null;
			line.done(pcm(Buffer.concat(line.chunks)));
		}
	}

	private fail(error: Error): void {
		const line = this.line;
		if (line === null) return;
		clearTimeout(line.timer);
		this.line = null;
		line.failed(error);
	}
}

// Speaks lines with ElevenLabs' Eleven v4 Turbo, one after the other over
// one connection, kept open between them. A line it cannot speak, such as
// once the plan's characters are spent, `fallback` speaks.
export class ElevenLabs implements Speech {
	private readonly key: string;
	private readonly voice: string;
	private readonly fallback: Speech;
	private readonly endpoint: string;
	private connection: Connection | null = null;
	// The last line in the chain, which each new one waits for.
	private last: Promise<unknown> = Promise.resolve();
	private failedAt = -Infinity;

	// `endpoint` is where the server is, ElevenLabs' own unless given.
	constructor(
		key: string,
		fallback: Speech,
		voice = defaultElevenLabsVoice,
		endpoint = server,
	) {
		this.endpoint = endpoint;
		this.key = key;
		this.fallback = fallback;
		this.voice = voice;
		// Connecting now spares the first line the wait.
		this.connect();
	}

	synthesize(text: string): Promise<Float32Array> {
		const samples = this.last.then(() => this.speak(text));
		this.last = samples.catch(() => {});
		return samples;
	}

	private async speak(text: string): Promise<Float32Array> {
		if (Date.now() - this.failedAt < cooldown)
			return this.fallback.synthesize(text);
		try {
			return await this.connect().speak(text);
		} catch (error) {
			this.failedAt = Date.now();
			log(
				`ElevenLabs failed, ${(error as Error).message}; speaking with the fallback`,
			);
			return this.fallback.synthesize(text);
		}
	}

	private connect(): Connection {
		if (this.connection === null || this.connection.closed)
			this.connection = new Connection(this.key, this.voice, this.endpoint);
		return this.connection;
	}
}

// Samples from 16-bit little-endian PCM.
function pcm(bytes: Buffer): Float32Array {
	const samples = new Float32Array(Math.floor(bytes.length / 2));
	for (let i = 0; i < samples.length; i++)
		samples[i] = bytes.readInt16LE(2 * i) / 32768;
	return samples;
}
