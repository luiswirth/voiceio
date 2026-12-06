// Voice in the page: the core's ear and mouth for one agent, with the
// browser's microphone and speaker. The page reads the agent's messages from
// the log into it as they grow, and tells the agent what the ear heard and
// what the mouth did, as events. Transcription and speech synthesis run on
// the local tier, the engine on the agent's machine, by default, or on
// ElevenLabs, once the person gives their own key.
import {
	Conversation,
	type Fact,
	type Hearer,
	KeyRefused,
	type Perception,
	reflexive,
	Scribe,
	Speech,
	type State,
	type Store,
	type Synthesizer,
} from "voiceio";
import { Activity, type Progress } from "./activity.ts";
import {
	audioBlocked,
	holdAudioSession,
	Microphone,
	Output,
	watchAudio,
} from "./audio.ts";
import {
	type EngineState,
	Engines,
	LocalSynthesizer,
	LocalTranscriber,
	voiceOrder,
} from "./engine.ts";
import { holdMedia } from "./media.ts";
import {
	agent,
	type Entry,
	type Event,
	type Session,
	speakers,
	spoken,
} from "./protocol.ts";
import { reflexes } from "./reflexes.ts";
import { recording, Trace } from "./trace.ts";
import { zip } from "./zip.ts";

export type VoiceState = Omit<State, "reading"> & {
	/** The message being read aloud, by its entry. */
	reading: number | null;
	/** The languages the person speaks, most likely first, as ISO 639-1
	 * codes: none to have Scribe detect it. Kept in this browser. */
	languages: string[];
	/** Where the person's last message is: sent, or read by the agent, who
	 * works on it until it answers. */
	progress: Progress;
	error: string | null;
	/** Whether the error is ElevenLabs refusing the key, which another key
	 * fixes. */
	refused: boolean;
	/** Whether voice can speak now: the engine is there, or there is a key. */
	ready: boolean;
	/** The tier: the local one, unless the person gave an ElevenLabs key. */
	tier: "local" | "elevenlabs";
	/** The engine, as the local tier has it. */
	engine: EngineState;
	/** The engine's voice the agent speaks with: the one last chosen in this
	 * browser, if the engine has it, else the engine's first. */
	engineVoice: string | null;
	/** Whether the browser holds the page's audio until a gesture on it, as
	 * after a reload: until then the speaker is not heard, and the
	 * microphone hears nothing. Any tap or key on the page starts it. */
	blocked: boolean;
};

const LANGUAGES = "voice-languages";
const ENGINE_VOICE = "voice-engine-voice";
const SOUNDS = "voice-sounds";

/** How long before the speaker started a message may have arrived and
 * still be read, in seconds: one that came during a reload. */
const RECENT = 10;

/** What the core keeps, in this browser, for the page's link, so that a
 * reload keeps it and another session never gets it. */
function kept(): Store {
	const key = (name: string) => `voice-${name} ${location.href}`;
	return {
		get: (name) => localStorage.getItem(key(name)),
		set: (name, value) => localStorage.setItem(key(name), value),
	};
}

/** Voice as the page has it from joining the session: its speaker, on by
 * default, reads what the agents send once there is a key. It opens no microphone until the listener is turned on, or
 * a reload of a tab where it was on turns it back on, and plays nothing
 * before the first gesture on the page. */
export class Voice {
	private readonly session: Session;
	private readonly name: string;
	private key: string | null;
	private readonly core: Conversation;
	private output: Output | null = null;
	private microphone: Microphone | null = null;
	/** Whether listening waits, as while there is no one to talk with: the
	 * microphone stays closed, and whether the person wants it on is kept
	 * for when the wait ends. It waits from the start, so that listening
	 * kept from before a reload opens only once there is someone to hear. */
	private standing = true;
	/** Whether the person wants to listen, while listening waits. */
	private wanted = false;
	/** Whether the core has the key to speak with, for the speaker on now. */
	private armed = false;
	/** The last entry before the speaker came on. */
	private started = 0;
	/** The events not yet told, oldest first, kept for the tab so that a
	 * reload keeps them: each goes until the server took it, one after
	 * another, since the log's order is the order things happened. */
	private readonly unsentKey = `voice-unsent ${location.href}`;
	private readonly unsent: Event[] = JSON.parse(
		sessionStorage.getItem(this.unsentKey) ?? "[]",
	);
	private delivering = false;
	private closed = false;
	/** The entries given to the core to read, which it is given again as
	 * they grow. */
	private readonly given = new Set<number>();
	/** The problem last told, so that one that repeats is told once. */
	private told: string | null = null;
	private readonly watchers = new Set<() => void>();
	private readonly trace = new Trace();
	/** Where the tab keeps the modes, so that a reload keeps them. */
	private readonly modesKey = `voice-modes ${location.href}`;
	/** Where the tab keeps the last message it is done with, so that a reload
	 * reads none of them again. */
	private readonly readKey = `voice-read ${location.href}`;
	private readonly unsubscribe: () => void;
	private readonly activity: Activity;
	private readonly engines: Engines;
	/** What is the page's own, beside the core's state. */
	private own: Omit<VoiceState, keyof State>;
	state: VoiceState;
	private readonly unwatchAudio = watchAudio(() => {
		const blocked = audioBlocked();
		if (blocked === this.own.blocked) return;
		this.trace.event("audio", { blocked });
		this.set({ blocked });
	});

	/** `name` is the person's in the session, `key` their ElevenLabs key,
	 * which `setKey` gives later. */
	constructor(session: Session, name: string, key: string | null) {
		this.session = session;
		this.name = name;
		this.key = key;
		this.own = {
			languages: JSON.parse(
				localStorage.getItem(LANGUAGES) ?? "[]",
			) as string[],
			progress: null,
			error: null,
			refused: false,
			ready: false,
			tier: key === null ? "local" : "elevenlabs",
			engine: { present: false, voices: [], status: null },
			engineVoice: null,
			blocked: audioBlocked(),
		};
		this.engines = new Engines((engine) => {
			const chosen = localStorage.getItem(ENGINE_VOICE);
			this.set({
				engine,
				engineVoice:
					chosen !== null && engine.voices.includes(chosen)
						? chosen
						: (engine.voices[0] ?? null),
			});
			this.arm();
		});
		// Both are on from the start, unless the tab had them otherwise
		// before a reload: listening waits for someone to talk with, and its
		// audio, as the speaker's, starts at the first gesture on the page.
		const modes: { listener?: boolean; speaker?: boolean } = JSON.parse(
			sessionStorage.getItem(this.modesKey) ?? "{}",
		);
		this.wanted = modes.listener ?? true;
		const speaker = modes.speaker ?? true;
		this.core = new Conversation({
			listen: (heard) => this.listen(heard),
			input: {
				open: async (cut) => {
					this.sound();
					this.microphone = await Microphone.open(
						(pcm, rate) => this.core.hear(pcm, rate),
						() => cut(new Error("The microphone was cut off.")),
					);
				},
				close: () => {
					this.microphone?.close();
					this.microphone = null;
				},
			},
			speaker,
			sounds: localStorage.getItem(SOUNDS) !== "off",
		});
		this.state = this.merged();
		if (speaker) this.sound();
		this.core.on("state", () => this.set({}));
		this.core.on("trace", (event, data) => this.trace.event(event, data));
		this.core.on("audio", (pcm) => this.trace.hear(pcm));
		this.core.on("error", (error) => {
			this.set(
				error === null
					? { error: null, refused: false }
					: { error: error.message, refused: error instanceof KeyRefused },
			);
			if (error !== null && error.message !== this.told)
				this.tell({ event: "problem", text: error.message });
			this.told = error?.message ?? null;
		});
		this.core.on("modes", () => this.modes());
		this.core.on("heard", (heard) => {
			const n = Number(heard.id);
			this.done(n);
			this.given.delete(n);
			const entry = this.session.log[n - 1];
			if (entry === undefined) return;
			this.tell({
				event: "said",
				message: entry.id,
				heard: heard.text,
				whole: heard.whole,
				why: heard.why,
				unheard: heard.unheard,
				by: heard.by,
			});
		});
		this.core.on("speech", ({ text, voices, backchannel }) =>
			this.tell({ event: "speech", text, voices, backchannel }),
		);
		if (speaker) this.started = session.log.at(-1)?.n ?? 0;
		this.arm();
		this.unsubscribe = session.subscribe({
			entry: (entry, fresh) => {
				if (!fresh) {
					if (this.given.has(entry.n) && this.wantedEntry(entry))
						this.read(entry);
				} else if (
					entry.n > this.started &&
					this.armed &&
					this.wantedEntry(entry)
				)
					this.read(entry);
			},
		});
		const notice = (fact: Fact) => () => this.core.notice(fact);
		this.activity = new Activity(session, name, {
			read: notice("read"),
			message: notice("message"),
			other: notice("other"),
			joined: notice("joined"),
			left: notice("left"),
			progress: (progress) => {
				this.trace.event("progress", { progress });
				this.set({ progress });
				if (progress === "sent") this.core.notice("sent");
			},
		});
		this.modes();
		void this.deliver();
	}

	/** The core's state with the page's own. */
	private merged(): VoiceState {
		const core = this.core.state;
		return {
			...core,
			...this.own,
			reading: core.reading === null ? null : Number(core.reading),
		};
	}

	/** Starts the page's output, which the core plays through, and which the
	 * cues need: as the speaker or the microphone first comes on, since it
	 * starts the page's audio. */
	private sound(): void {
		if (this.output !== null) return;
		let failure: string | null = null;
		const output = new Output({
			play: (out, rate, played) => this.core.play(out, rate, played),
			dropped: (samples) => this.core.unplay(samples),
			short: (short) => this.trace.event("short", { samples: short }),
			// Once for each failure, which may repeat with every block.
			failed: (error) => {
				if (error.message === failure) return;
				failure = error.message;
				console.error(error);
				this.trace.event("playback.failed", { error: error.message });
			},
		});
		this.output = output;
		this.core.on("flush", () => output.flush());
	}

	/** Whether an entry is one the speaker reads: an agent's message. */
	private wantedEntry(entry: Entry): entry is Entry & { text: string } {
		return entry.from !== this.name && agent(entry.from) && spoken(entry);
	}

	/** Has the core read an entry, with its agent's own voice, by its place
	 * among the `speakers`. */
	private read(entry: Entry & { text: string }): void {
		const agents = speakers(this.session.log).filter((a) => a !== this.name);
		const n = agents.indexOf(entry.from);
		this.given.add(entry.n);
		this.core.speak({
			id: String(entry.n),
			text: entry.text,
			voice: n < 0 ? agents.length : n,
			whole: entry.whole,
		});
	}

	/** Done with every message up to `n`: read to its end, or dropped. */
	private done(n: number): void {
		if (n > Number(sessionStorage.getItem(this.readKey) ?? 0))
			sessionStorage.setItem(this.readKey, String(n));
	}

	/** Who the voices are, by their numbers, as the agent named them: once
	 * any is, only a named one cuts the speaker off. */
	setNames(names: Record<string, string>): void {
		if (JSON.stringify(names) === JSON.stringify(this.core.state.names)) return;
		void this.core.set({ names });
	}

	/** Turns the cues on or off. */
	setSounds(sounds: boolean): void {
		localStorage.setItem(SOUNDS, sounds ? "on" : "off");
		void this.core.set({ sounds });
	}

	/** For React's `useSyncExternalStore`. */
	watch = (watcher: () => void): (() => void) => {
		this.watchers.add(watcher);
		return () => this.watchers.delete(watcher);
	};

	/** How loud the speaker sounds now, from 0 to 1: read it as often as
	 * needed, since it changes too fast for `state`. */
	speakerLevel(): number {
		return this.core.speakerLevel();
	}

	/** Call it from a click, since it starts the page's audio. While
	 * listening waits, it only keeps whether the person wants it. */
	async setListener(on: boolean): Promise<void> {
		if (this.standing) {
			this.wanted = on;
			this.keepModes();
			return;
		}
		await this.core.set({ listener: on });
		// Listening came to wait while the microphone opened.
		if (on && this.standing) await this.core.set({ listener: false });
	}

	/** Has listening wait, or ends the wait: waiting closes the microphone,
	 * the words in progress still going out, and the end of the wait
	 * opens it again if the person wants it on. */
	async standby(on: boolean): Promise<void> {
		if (on === this.standing) return;
		this.standing = on;
		this.trace.event("standby", { on });
		if (on) {
			this.wanted = this.state.listener || this.state.switching === "listener";
			if (this.state.listener) await this.core.set({ listener: false });
		} else if (this.wanted) {
			this.wanted = false;
			await this.setListener(true);
		}
	}

	/** Sets the languages the person speaks. Listening hears them from its
	 * next start, at once while nothing is being heard. */
	async setLanguages(languages: string[]): Promise<void> {
		this.trace.event("languages", { languages });
		this.core.notice("press");
		localStorage.setItem(LANGUAGES, JSON.stringify(languages));
		this.set({ languages });
		await this.reopen();
	}

	/** Gives the ElevenLabs key, or takes it away, with the entry that
	 * brought it, if one did: what the others sent after it is read once
	 * ElevenLabs can speak. */
	async setKey(key: string | null, after?: number): Promise<void> {
		if (key === this.key) return;
		this.key = key;
		this.set({
			error: null,
			refused: false,
			tier: key === null ? "local" : "elevenlabs",
		});
		this.rearm(after ?? this.session.log.at(-1)?.n ?? 0);
		await this.reopen();
	}

	/** Has the core speak with the key anew. */
	private rearm(after?: number): void {
		if (this.armed) void this.core.set({ synthesize: null });
		this.armed = false;
		this.arm(after);
	}

	/** Has the core, while the speaker is on, speak once the tier can, and
	 * read what the agents sent after entry `after` from then on. */
	private arm(after = 0): void {
		const ready = this.key !== null || this.own.engine.present;
		if (ready !== this.own.ready) this.set({ ready });
		if (ready === this.armed) return;
		this.armed = ready;
		void this.core.set({
			synthesize: ready ? () => this.synthesizer() : null,
		});
		if (ready && this.core.state.speaker) this.backlog(after);
	}

	/**
	 * Reads at once the messages after entry `after`, from which on voice
	 * could speak, except those this tab already read, heard or dropped; of
	 * those from before the speaker came on, only the ones that arrived just
	 * before, as during a reload. None from further back: the person may have
	 * heard or read them.
	 */
	private backlog(after: number): void {
		const since = Number(sessionStorage.getItem(this.readKey) ?? 0);
		const recent = Date.now() - RECENT * 1000;
		for (const entry of this.session.log)
			if (
				entry.n > Math.max(after, since) &&
				(entry.n > this.started || Date.parse(entry.time) > recent) &&
				this.wantedEntry(entry)
			)
				this.read(entry);
	}

	/** Opens listening again, for what it hears with to change. */
	private async reopen(): Promise<void> {
		await this.core.set({ listen: (heard) => this.listen(heard) });
	}

	/** Call it from a click, since it starts the page's audio. */
	async setSpeaker(on: boolean): Promise<void> {
		if (on === this.state.speaker || this.state.switching) return;
		if (on) {
			this.sound();
			this.started = this.session.log.at(-1)?.n ?? 0;
		}
		await this.core.set({ speaker: on });
		if (on && this.armed) this.backlog(0);
	}

	/** Sends the words that didn't count, as the person's. */
	sendMissed(): void {
		this.core.sendMissed();
	}

	/** Tells the agent what happened, in order, and again until told. */
	private tell(event: Event): void {
		this.unsent.push(event);
		this.keepUnsent();
		void this.deliver();
	}

	private keepUnsent(): void {
		sessionStorage.setItem(this.unsentKey, JSON.stringify(this.unsent));
	}

	/** Delivers the turns not yet delivered, in order, each again and again
	 * until the server took it into the agent's inbox, while the page lasts. */
	private async deliver(): Promise<void> {
		if (this.delivering) return;
		this.delivering = true;
		let failures = 0;
		while (!this.closed && this.unsent.length > 0) {
			try {
				const event = this.unsent[0];
				if (event !== undefined) await this.session.send(event);
				this.unsent.shift();
				this.keepUnsent();
				if (failures > 0) {
					this.trace.event("delivered", { after: failures });
					this.set({ error: null, refused: false });
				}
				failures = 0;
			} catch (error) {
				failures += 1;
				const message = (error as Error).message;
				this.trace.event("undelivered", { error: message, failures });
				if (failures === 1) this.core.notice("problem");
				this.set({
					error: `Not delivered yet, trying again: ${message}`,
					refused: false,
				});
				await new Promise((r) =>
					setTimeout(r, Math.min(30_000, 1000 * 2 ** (failures - 1))),
				);
			}
		}
		this.delivering = false;
	}

	/** What the page kept of its trace and of the audio it heard, as a
	 * recording such as `just record` keeps, for the person to download and
	 * hand on themselves: `audio.wav` and `session.json` in a folder, zipped.
	 * The ElevenLabs key stays out. */
	async download(): Promise<{ name: string; blob: Blob }> {
		this.trace.event("download");
		const { events, audio } = this.trace.snapshot();
		const heard = audio.length > 0 ? recording(audio) : null;
		const messages = this.session.log.filter(spoken);
		const session = {
			audioStart: heard && new Date(heard.start).toISOString(),
			messages,
			trace: events,
		};
		const name = `voice-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}`;
		const blob = await zip({
			...(heard && { [`${name}/audio.wav`]: heard.wav }),
			[`${name}/session.json`]: new Blob([JSON.stringify(session, null, 1)], {
				type: "application/json",
			}),
		});
		return { name: `${name}.zip`, blob };
	}

	/** The ElevenLabs key, which a missing one refuses. */
	private elevenlabs(): string {
		if (this.key === null) throw new KeyRefused("ElevenLabs needs your key.");
		return this.key;
	}

	/** ElevenLabs hears on its own turns and speakers, gated by speech
	 * detection, with the fingerprint for the speaker's echo. */
	private listen(heard: Perception): Promise<Hearer> {
		if (this.key === null)
			return reflexive(
				async (transcript) => new LocalTranscriber(this.engines, transcript),
				reflexes,
				kept(),
			)(heard);
		return Scribe.open(this.elevenlabs(), heard, this.own.languages, {
			speech: reflexes.speech(),
			fingerprints: reflexes.fingerprints(),
			store: kept(),
		});
	}

	private synthesizer(): Synthesizer {
		if (this.key === null)
			return new LocalSynthesizer(this.engines, () =>
				voiceOrder(this.own.engineVoice, this.own.engine.voices),
			);
		return new Speech(this.elevenlabs());
	}

	/** Has the agent speak with the engine's voice `voice`, kept in this
	 * browser. */
	setEngineVoice(voice: string): void {
		localStorage.setItem(ENGINE_VOICE, voice);
		this.set({ engineVoice: voice });
	}

	/** Stops, as when the person hangs up or the page closes. */
	close(): void {
		this.closed = true;
		void this.session
			.send({ event: "state", ear: false, mouth: false })
			.catch(() => {});
		this.unsubscribe();
		this.unwatchAudio();
		this.activity.close();
		this.engines.close();
		this.core.close();
		this.output?.close();
		holdAudioSession(false);
	}

	/** Play and pause from the system's media controls, as a headphone tap
	 * on a call: mutes or unmutes. */
	mediaToggle = (): void => {
		void this.setListener(!(this.state.listener || this.wanted));
	};

	/** Holds the system's audio and media controls while voice is in use. */
	private modes(): void {
		const { listener, speaker } = this.core.state;
		holdAudioSession(listener || speaker);
		holdMedia(listener || speaker, { toggle: this.mediaToggle });
		this.keepModes();
		this.trace.event("modes", { listener, speaker });
		this.tell({ event: "state", ear: listener, mouth: speaker });
	}

	/** Keeps the modes for the tab, listening as the person wants it, so
	 * that a reload keeps them. */
	private keepModes(): void {
		const { listener, speaker } = this.core.state;
		sessionStorage.setItem(
			this.modesKey,
			JSON.stringify({ listener: listener || this.wanted, speaker }),
		);
	}

	private set(change: Partial<VoiceState>): void {
		this.own = { ...this.own, ...change };
		// Before the core is made, only the page's own state is set.
		if (this.core === undefined) return;
		this.state = this.merged();
		for (const watcher of this.watchers) watcher();
	}
}
