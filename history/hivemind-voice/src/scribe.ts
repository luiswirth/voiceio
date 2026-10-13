import { listenRate } from "./audio.ts";
import type { Transcriber, Transcription } from "./engine.ts";
import { int16 } from "./flac.ts";
import { log } from "./trace.ts";

// Scribe v2 Realtime, committed by hand, on PCM at `listenRate`, with the
// words' times, by which a turn's words are told from what came before it.
const server =
	"wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v2_realtime&audio_format=pcm_16000&commit_strategy=manual&include_timestamps=true";
// The most audio one message may hold, as the server limits its chunks.
const chunk = listenRate;
// The least audio a commit needs since the last one: the server refuses a
// commit with less, and closes the session.
const least = 0.4 * listenRate;
// How long a commit may go unanswered before it fails.
const patience = 5_000;
// How long after a session failed the next one may start, so that an
// outage costs no connection on every chunk.
const cooldown = 5_000;

// Hears speech with ElevenLabs' Scribe v2 Realtime.
export class Scribe implements Transcriber {
	private readonly key: string;
	private readonly endpoint: string;

	// `endpoint` is where the server is, ElevenLabs' own unless given.
	constructor(key: string, endpoint = server) {
		this.key = key;
		this.endpoint = endpoint;
	}

	listen(partial: (text: string) => void): Transcription {
		return new Stream(this.key, this.endpoint, partial);
	}

	async transcribe(samples: Float32Array): Promise<string> {
		const stream = new Stream(this.key, this.endpoint, () => {});
		stream.hear(samples);
		try {
			return await stream.commit(0);
		} finally {
			stream.close();
		}
	}
}

// A word, with its punctuation, in samples into the stream.
type Word = { text: string; start: number; end: number };

// A stream of audio, heard over one session at a time: a session that
// fails is replaced by the next, which starts where the stream stands.
class Stream implements Transcription {
	private readonly key: string;
	private readonly endpoint: string;
	private readonly partial: (text: string) => void;
	private session: Session | null = null;
	private failedAt = -Infinity;
	private closing = false;
	heard = 0;

	constructor(key: string, endpoint: string, partial: (text: string) => void) {
		this.key = key;
		this.endpoint = endpoint;
		this.partial = partial;
	}

	hear(samples: Float32Array): void {
		if (this.closing) return;
		if (
			(this.session === null || this.session.failed) &&
			Date.now() - this.failedAt >= cooldown
		)
			this.session = new Session(
				this.key,
				this.endpoint,
				this.heard,
				this.partial,
				() => {
					this.failedAt = Date.now();
				},
			);
		this.session?.hear(samples);
		this.heard += samples.length;
	}

	commit(from: number): Promise<string> {
		const session = this.session;
		if (session === null || session.failed)
			return Promise.reject(new Error("no session"));
		return session.commit(from);
	}

	close(): void {
		this.closing = true;
		this.session?.close();
	}
}

// One session of the realtime WebSocket. The server hears the audio as it
// comes, sends partial transcripts of what it heard since the last commit,
// and settles them when committed. It also commits on its own, after about
// 36 s of audio, so a commit's words are those settled since the last one.
class Session {
	private readonly socket: WebSocket;
	private readonly partial: (text: string) => void;
	private readonly failing: () => void;
	// Where in the stream the session's audio starts, and where it stands.
	private readonly base: number;
	private sent = 0;
	// Where the last commit was, in the session's audio.
	private committed = 0;
	// Messages sent before the session started, which wait for it.
	private waiting: string[] | null = [];
	// The words settled and not yet told.
	private words: Word[] = [];
	// The commits waiting for their words, oldest first.
	private commits: {
		from: number;
		// Whether it went to the server, rather than being answered with
		// the commit before it.
		sent: boolean;
		done: (text: string) => void;
		failed: (error: Error) => void;
		timer: NodeJS.Timeout;
	}[] = [];
	// The last segment settled: partial transcripts of it may still come
	// after it, which are no news.
	private settled: string | null = null;
	private closing = false;
	failed = false;

	constructor(
		key: string,
		endpoint: string,
		base: number,
		partial: (text: string) => void,
		failing: () => void,
	) {
		this.base = base;
		this.partial = partial;
		this.failing = failing;
		// Node's WebSocket takes headers, so the key stays out of the URL.
		this.socket = new WebSocket(endpoint, {
			headers: { "xi-api-key": key },
		} as unknown as string[]);
		this.socket.onmessage = (event) => this.received(String(event.data));
		this.socket.onerror = () => this.fail(new Error("cannot connect"));
		this.socket.onclose = (event) =>
			this.fail(new Error(`connection closed, ${event.code} ${event.reason}`));
	}

	hear(samples: Float32Array): void {
		for (let from = 0; from < samples.length; from += chunk)
			this.send(
				JSON.stringify({
					message_type: "input_audio_chunk",
					audio_base_64: pcm(samples.subarray(from, from + chunk)),
					commit: false,
					sample_rate: listenRate,
				}),
			);
		this.sent += samples.length;
	}

	// The words heard from `from`, in the stream, up to now, once settled.
	commit(from: number): Promise<string> {
		return new Promise((done, failed) => {
			const timer = setTimeout(
				() => this.fail(new Error("no transcript")),
				patience,
			);
			// Too little since the last commit, the server committed on its
			// own just before, and its words came, or come with the commit
			// before this one.
			const sent = this.sent - this.committed >= least;
			this.commits.push({ from, sent, done, failed, timer });
			if (!sent) {
				if (this.commits.length === 1) this.tell();
				return;
			}
			this.committed = this.sent;
			this.send(
				JSON.stringify({
					message_type: "input_audio_chunk",
					audio_base_64: "",
					commit: true,
					sample_rate: listenRate,
				}),
			);
		});
	}

	// Closes once the commits waiting are answered.
	close(): void {
		this.closing = true;
		if (this.commits.length === 0) this.end();
	}

	private send(message: string): void {
		if (this.failed) return;
		if (this.waiting !== null) this.waiting.push(message);
		else this.socket.send(message);
	}

	private received(data: string): void {
		const message = JSON.parse(data) as {
			message_type: string;
			text?: string;
			error?: string;
			words?:
				| { text: string; start: number; end: number; type?: string }[]
				| null;
		};
		switch (message.message_type) {
			case "session_started": {
				const waiting = this.waiting ?? [];
				this.waiting = null;
				for (const sent of waiting) this.socket.send(sent);
				return;
			}
			case "partial_transcript": {
				const text = message.text ?? "";
				if (this.settled !== null && bare(this.settled).startsWith(bare(text)))
					return;
				this.settled = null;
				if (text !== "") this.partial(text);
				return;
			}
			case "committed_transcript":
				this.settled = message.text ?? "";
				return;
			case "committed_transcript_with_timestamps":
				for (const word of message.words ?? []) {
					if (word.type !== "word") continue;
					this.words.push({
						text: word.text,
						start: this.base + Math.round(word.start * listenRate),
						end: this.base + Math.round(word.end * listenRate),
					});
				}
				this.settled ??= message.text ?? "";
				this.tell();
				return;
			default:
				if (message.error !== undefined)
					this.fail(new Error(`${message.message_type}: ${message.error}`));
		}
	}

	// Answers the oldest commit, and those after it that the server never
	// got, with the words settled from where each starts.
	private tell(): void {
		let commit = this.commits.shift();
		while (commit !== undefined) {
			clearTimeout(commit.timer);
			const from = commit.from;
			commit.done(
				this.words
					.filter((word) => word.end > from)
					.map((word) => word.text)
					.join(" ")
					.trim(),
			);
			this.words = [];
			commit =
				this.commits[0]?.sent === false ? this.commits.shift() : undefined;
		}
		if (this.closing && this.commits.length === 0) this.end();
	}

	private fail(error: Error): void {
		if (this.failed) return;
		if (!this.closing) log(`Scribe failed, ${error.message}`);
		this.failed = true;
		if (!this.closing) this.failing();
		for (const commit of this.commits) {
			clearTimeout(commit.timer);
			commit.failed(error);
		}
		this.commits = [];
		this.end();
	}

	private end(): void {
		this.failed = true;
		this.socket.onclose = null;
		this.socket.onerror = null;
		this.socket.close();
	}
}

// Text as compared for news: letters and digits, lower case.
const bare = (text: string) =>
	text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

// Samples as base64 of 16-bit little-endian PCM.
function pcm(samples: Float32Array): string {
	const bytes = Buffer.alloc(2 * samples.length);
	for (let i = 0; i < samples.length; i++)
		bytes.writeInt16LE(int16(samples[i] ?? 0), 2 * i);
	return bytes.toString("base64");
}
