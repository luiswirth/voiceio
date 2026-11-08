# vibe-together-voice

Hivemind's voice mode, made harness-agnostic as its own client.

## Decided

- Two-way conversation:
  The agent sends its reply to the page,
  and the page sends what the person says back to the agent.
  So the page must be able to wake the agent.
- A protocol on chat's, which is on the agentwire transport:
  It adds entries of its own types, and needs no change below it.
  - The person's modes, which listener and speaker are on:
    The agent knows them, and writes for being heard while the speaker is on.
  - What was heard of an interrupted message:
    "Seen" is per entry, and a message cut off was heard only in part.
- Spoken and typed are one message from the person, Luis's approval.
- The person's voice stops the agent's speaking, never its work, Luis's approval:
  Speaking pauses the voice, and sending drops every message not yet heard to its end, each reported with what was heard of it.
  Stopping the agent is a deliberate act of its own.
- vibe-together-voice is a component: the listener and the speaker, with voice's protocol.
  A chat page includes it, Hivemind can too.
  People use it next to their harness's UI, not as a chat.
- Voice has a core of its own, Luis's decision (2026-11-02): "the core of voice (conversational voice mode and it's two special cases: dictation and readaloud) need to be proper core componnents."
  "polylogue cannot be built into the voice core. the voice core is standalone without any transport or UI/UX. just plain conversational voice mode and its special cases."
  The page with Vibe Together, and messagent, use it.
  Its edge is audio in and out and text in and out, Luis's agreement: the cues, turn-end detection, ending turns automatically and the listener and speaker modes are inside it; "only the transport and UI is on top."
  Its interface is an API, Luis's agreement (2026-11-02): "API makes sense, yes."
  It is the package `voice-core`, in `core/` of vibe-together-voice.
  It stays in TypeScript for now, Luis's decision (2026-11-02): "let's consider rewriting the core in rust for the future. let's stay with TS for now".
  The API is a conversation: the person's audio pushed in, the audio to play pulled out by the host, the agents' messages in, the person's turns, what was heard and the state out, with the tier plugged in; Luis's okay (2026-11-03): "sure i think that seems about right."
- The listener and the speaker are separate parts, each usable alone or both at once:
  the speaker alone gives spoken answers, the listener alone dictation, both a conversation.
  Ending a turn automatically is its own setting in the core, which the page shows as hands-free or tap to talk (2026-11-05).
  The speaker is on by default, Luis's decision.
  The listener is on by default too, once talking starts, Luis's decision (2026-10-31): Safari's prompt for the microphone that this shows is fine.
- The UX first, the backbone later:
  The page is only the senses, listening and speaking for the agent, with no chat:
  the chat stays in whatever harness the person already uses.
  It first looked like a media controls bar, as in QuickTime, and showed the last few turns of each side (2026-10-31);
  the phone call below replaces both (2026-11-05).
  The whole conversation belongs to the harness, and the person shouldn't need to look at the page.
  - Three modes: read aloud (speaking only), dictation (listening only), and conversation (both),
    which is built as much as possible from the other two.
    Each mode makes sense on its own, and all of them work great.
  - Listening ends a turn automatically or by hand, in transcription and in conversation alike.
    The microphone first meant only listening or not, never recording a message (2026-10-31); tap to talk, below, replaces that (2026-11-05).
  - The UI no longer shows listening and speaking as two mirrored halves of a bar, Luis's decision (2026-11-05):
    "let's froget about the mirrored bar. the UI needs to be intuitive, not reflect the symmetry in the implementation."
    The modes stay as they are in the core.
  - The page is framed as a phone call, such as iOS's, Luis's idea (2026-11-05).
    Hang-up leaves, Luis's decision: "i think hang-up should be leave the call. it's pretty obvious and maps nicely onto the voice mode."
  - No pause, skip or replay of the agent's speech, Luis's decision (2026-11-05): "i've never used this so far and i think it's just confusing. ... in a call you can also not replay something etc."
  - The page reuses what a phone call's UI already has, wherever it is meaningful, useful and empowering in voice, Luis's decision (2026-11-05): "leverage the users's familiarity with phone calls and make it feel really familiar and put whatever call UI exists to use for our voice mode."
  - The buttons only control the call itself, Luis's decision (2026-11-05): "I want UI for controlling the phone call itself, nothing else."
    No typing to the agent from the page ("That's absurd"), and no copying a prompt to add another agent.
    The first version, with only mute, speaker, more and hang-up, is "almost too minimalistic": people are used to a few more buttons on a call.
  - Two ways to talk, replacing the auto-send switch, at Luis's idea (2026-11-05): hands-free, where a turn is sent as the person pauses, and tap to talk, where the person deliberately starts listening, and ends it with send, or rarely discards it.
    In his words: "it needs to be deliberate. I want to say, okay, now I want to dictate. And it listens, listens, listens. And then at some point you're done", "I'm fine with anything as long as it's intuitive", and the framing as hands-free "makes sense".
  - The page is designed from what a person wants to do while in a voice call, Luis's view (2026-11-05): "Just make sure that a person is meeting something familiar and it's immediately sensible ... and it's empowering. ... don't add buttons for stuff that's useless to them or goes against the very core nature" of voice; "writing text is not part of a voicemail and having a chat transcript maybe is not either."
  - For now, manual mode is one simple push-to-talk button, Luis's decision (2026-11-05): "we should just put a simple push-to-talk button for now. no delete. no show transcript. just push-to-talk for manual mode. super simple."
    And the page shows no text of the person's words, "get rid of the text show", which replaces the caption below.
  - The person's own words show as a live caption; the agent's words don't show, for now (2026-11-05).
  - Auto-send is open: the UI agent tries something, and Luis refines it later (2026-11-05).
  - The UI goes from super simple to more complex, step by step, Luis's suggestion (2026-11-05).
  - The person never loses control over their speech.
    The page no longer keeps the last transcript to copy, Luis's decision (2026-11-05): "drop "last transcript copy" functionality. it's useless."
  - An agent builds it autonomously, tests each mode itself, and Luis gives quick feedback on what it produces.
  - Settings set once, such as the tier, the voice, the languages, the trace and the sounds, go into a proper settings menu, Luis's decision (2026-10-31).
- The ElevenLabs version comes first.
  Turn detection runs locally, if it is lightweight.
- It is served at `voice.agentics.lwirth.com`.
  Luis tests and uses it there himself first, then his friends; no advertising yet.
  Before his friends, its UX and UI get much better.
  It is ready for Ben and Tristan, Luis's judgment (2026-10-31): "i think we are ready to have ben and tristan use it!!"
- A voice skill for Luis's own setup comes soon, once everything follows Vibe Together's current design:
  through it his agents start a voice session themselves.
- Agent first, as Vibe Together has it:
  The person first gives their agent control, and the agent then provides the ElevenLabs key itself.
  It sends the key encrypted to the page's public key, as Vibe Together's secrets go.
  Encryption is optional, so the page also takes the key typed in, for an agent that can't send it.
- The devices voice targets are iPhones and Macs, with the speaker or AirPods, Luis's decision: his own setup, and the most common one.
- Nice, elegant, lightweight and minimal throughout.
- The UI is decided autonomously at first, as minimal and elegant as possible;
  Luis refines it once it is built.
- Two parts kept apart:
  the voice itself, in the browser,
  and the path to the agent.
  The path is the relay, for every harness: "everything should work the same", Luis (2026-10-31).
- The page is all TypeScript, no Rust:
  Its models run on ONNX Runtime Web, and ElevenLabs has a browser SDK.
- No accounts in the first version:
  Holding the session link is the permission.
  So the page tells the person plainly that the link is like a password, to share only with people they trust; proper identity comes with Vibe Together's, Luis's agreement (2026-10-31).
- The key and the audio go straight from the browser to ElevenLabs:
  On that tier the relay only passes text.
  The page mints single-use tokens with the key (`/v1/single-use-token`, open to browsers),
  for Scribe and for the speech WebSocket, which can't take a header from a browser.
- Hivemind's voice crate is the reference for what voice needs, not code to port.
- Agents improve voice on their own, with as little of Luis's involvement as possible, as in auto research:
  Luis wants the voice mode really great and robust.
  So agents get as much introspection as they need, use the voice mode fully themselves to judge how it performs,
  and improve it objectively, by measurements and specs, and by reasoning about the best setup.
  Whatever an agent learns while talking with Luis in voice mode, it acts on or records right away.
  Agents fix voice's shortcomings autonomously, Luis's decision: "it must be principled and thoughtful. no hacks and no regressions".
- Two tiers for speech, Luis's decision (2026-10-30, luiswirth/vibe-together-voice#23), replacing "fully local in the browser":
  in his words, "Two tiers, local models on the machine where the agent has access to, be transparent to the agent and have him set up the voice models from canonical sources that he can trust. And then as well, ElevenLabs."
  Models in the browser are dropped, since they are "a pain"; the page stays the interface.
  For the local tier, the agent transcribes and speaks with models on its own machine, through the engine.
- What runs in the browser and what on the agent's machine, Luis's agreement (2026-10-31):
  a part runs in the browser only where it has to react to the person faster than a round trip to the agent's machine allows;
  everything else runs on the agent's machine.
  The browser keeps the microphone, the speaker, the UI, and the reflexes: whether someone speaks, whether they sound finished, and which voice it is, since that decides who may cut in.
  The agent's machine, or ElevenLabs, turns speech into text and text into speech:
  that is the only part the two tiers differ in, Luis's decision.
- As few parts and models as possible, at the highest quality, Luis's decision:
  a principled split into really distinct jobs, if any.
- Diarization stays, Luis's decision: it serves meetings too.
- The jobs, each named for what it does, never for its method, and each done one way only, Luis's decision:
  speech detection, turn-end detection and diarization in the browser,
  transcription and speech synthesis in the tier.
  A voice fingerprint is diarization's means, the vector of a stretch of speech.
- The stretch is listening's one unit, Luis's approval:
  speech detection cuts the person's speech at its pauses,
  and each stretch gets a voice fingerprint and a transcript, in both tiers.
- Echo is handled by diarization, Luis's approval:
  it knows the voice the speaker plays as the agent's, which never cuts in.
  Nothing matches echo by its text.
- Perception is kept apart from policy, Luis's decision:
  the core collects the raw information and processes it, such as stretches, voices, transcripts and how finished a pause sounds;
  what is done with it, such as when to send and how the person's interruptions are handled, is the UX, a separate responsibility.
- The local tier is defined by a short public spec, Luis's agreement (2026-10-31):
  audio comes in and text goes out, text comes in and audio goes out.
  Its extension, `engine`, is specified in voice's `public/engine.md`.
  Any agent can fill it with code and models of its own.
- The engine is no participant of the session, Luis's decision (2026-11-06), replacing "the engine is a participant of its own in the session":
  a session holds only people and agents; an engine is a library a client runs inside itself,
  and where it runs on another machine than the client, the two connect over a separate agentwire session that no one else is in.
  In his words, "let's embrace agentwire." WebRTC only if the relay's latency proves audible.
  So the page and the engine talk over a pipe of their own, and the agent in the session only sets it up:
  it creates the pipe, sends its link to the page, and starts the engine with it, as voice's lead agent decided (2026-11-06).
- Both tiers reach the page as a secret from the agent, encrypted to the page's public key: the ElevenLabs key as `elevenlabs`, the pipe's link as `engine`, as voice's lead agent decided (2026-11-06).
  Voice's engine is one implementation, packaged so that the agent can check it rather than trust it:
  one short file it reads in full before running, fetched from the public repository at a pinned commit,
  pinned dependencies, models from their publishers checked against their hashes,
  and it reaches only the pipe it is given and those sources, with no credentials, no files beyond its model cache and no commands.
- Everything voice says to agents is fully transparent and honest, Luis's decision:
  it says what is wanted and why, forces nothing, names declining as a normal choice, and claims no more than reading the code proves.
  Its prompts are concise, and tested on real agents without context.
  As much as possible is tested with agents, for how the experience feels to them, Luis's wish (2026-10-31).
- The engine runs on any machine the agent can act on, not only where the agent itself runs, Luis's insight (2026-10-31):
  a harness such as anima can start it on any of its environments, such as a Mac with its GPU.
  In his words, one of the first really nice examples of how the parts of Ag² compose.
- What an agent has to read and understand to trust voice is as little as possible, an invariant, Luis's decision:
  so that it sets everything up quickly.
- Setting up takes seconds, Luis's aim (2026-10-31):
  the person copies the prompt from the page to their agent, and moments later they are talking.
  In his words, "if the users need to wait on their agent, they become impatient and it's untransparent what the agent does."
  So how fast the engine installs matters a lot, Luis's decision, and how fast its models run hardly does,
  since the agent's own turn is by far the slowest part of a reply.
- The page has three states, Luis's decision (2026-10-31): onboarding, on every visit, where the person chooses between local and ElevenLabs and copies the prompt; waiting for the agent; and talking.
  Joining and leaving are symmetric: an agent joining moves waiting to talking, and its leaving moves talking back to waiting, never to a state of its own.
  A reload is no new visit: it keeps the session's state, so talking stays talking, Luis's decision (2026-10-31).
  Another device is another participant, with no feature to move a session there; it only takes the session's tier, Luis's agreement (2026-10-31).
  Copying the prompt only copies it, never moves to another page, Luis's decision (2026-10-31): "clicking a "copy prompt" button to jump to a new page is unintuitive".
  So onboarding turns into waiting in place as the agent comes: the tier choice folds away, and the prompt stays.
- Voice needs an agent in a harness with access to a machine, Luis's decision (2026-10-31): a plain chat, such as Claude's, can't hear the person between its turns, and agents.md says so.
- Voice can become permanent for a person, Luis's decision (2026-10-31):
  agents.md suggests that the agent consider offering it, never instructs it, and only the agent suggests it, not the page.
  A permanent setup is a small skill of the person's agent that points at agents.md and holds only what is personal.
- The agent narrates each step of the setup, Luis's suggestion:
  a high-level log in very short steps, which voice suggests to it rather than orders.
  Before the engine runs, the log is text on the page.
- The page's UI is complementary to the voice, a building block of its own in the spirit of Agnostic Agentics, Luis's view (2026-10-31):
  so there is always a sensible use for it, such as a canvas for slides, as in a presentation.
- The engine's transcription starts with Parakeet v2 int8, in k2-fsa's conversion for sherpa-onnx, Luis's decision (2026-10-31).
- The engine's speech synthesis is Kokoro, through sherpa-onnx, Luis's decision (2026-10-31):
  in his blind test no local model clearly won, and Kokoro shares its runtime with the transcription and is close to canonical.
  Which synthesis he actually likes best is checked again once voice is built.
  After the check, Kokoro stays, Luis's decision (2026-10-31): "let's stay with kokoro for now. it's decent :)", and its voices are selectable on the page.
- The voice fingerprint is ReDimNet2 b3, trained on VoxBlink2, VoxCeleb2 and CN-Celeb, replacing CAM++, Luis's approval (2026-10-31), as long as it is still fast enough:
  about half the errors on stretches of 1–2 s, at about 2.5 times the time.
- The engine fetches its models from Hugging Face, which is canonical, Luis's decision (2026-10-31):
  its files come unpacked, so the first start isn't held up by unpacking a release archive.
- The engine's requirements are as generic and canonical as possible, so the setup is simple and works almost anywhere, Luis's decision (2026-10-31):
  in his words, "let's not do any clusterfuck, just nice and simple".
  So it needs Python, not a particular tool such as uv.
- Turn-taking is as instantaneous as possible, voice's case of the instantaneous exchange in Vibe Together's design, Luis's view (2026-10-31):
  nothing either side says is missed, and both can cut each other off at any point.
  It is hard, since models write to the end before they send, and can't be properly interrupted while streaming.
- One mind behind the voice:
  The person speaks directly with the one agent, the LLM they work with,
  never with a separate voice agent that passes things on to it.
  So no voice agent SDK, such as Voxtral 3's, only its speech models.
- No ElevenLabs Speech Engine:
  It is turn-based, the agent only answers what the person said.

- One very good implementation that covers everything, Luis's decision:
  not several kinds of voice mode, or backends, maintained side by side.
  The two speech tiers fit this, Luis's judgment (2026-10-30):
  they exist "because of quality differences and what is available to each user... a tradeoff between quality and cost."
  The person chooses between ElevenLabs and local on the page, and the UI and logic properly support the choice, Luis's decision:
  "if the local models are good enough maybe elevenlabs gets dropped."
  Local is chosen by default on a first visit, Luis's decision (2026-10-31): "local selected by default is good."
- Improving voice needs data from its use, which users share by opting in, off by default, Luis's decision.
  First, a switch on the page sends its trace into the session itself, as a voice entry, for the person's own agent to read and fix voice from, with Luis's approval:
  a general thing, which for now mostly Luis uses, with his agents fixing voice.
  The person's audio is shared the same way, by opting in, and Luis opts in, Luis's decision.
  Sharing the trace is a debugging option, marked as one, Luis's decision (2026-10-31).
  Others share theirs with Luis as a file the page downloads and they send him, never through a public feature, Luis's decision (2026-10-31):
  a public way in that his agents read would invite prompt injection, so he decides what reaches them.

- Full speaker diarization, Luis's decision:
  everything the listener hears is tagged by voice, with a number or some identifier that stays persistent.
  Voice doesn't need to know what or who a voice is: the agent figures out the rest from the context.
- The transcript is annotated text, Luis's decision:
  other models tag it with what is lost in the raw transcript, such as sounds like a cough, and which voice said what,
  so the agent gets a more complete picture, though it is still just text.
  Annotations go inline, in square brackets, Luis's approval:
  a message starts with its voice, as `[voice 1]`, and a new tag goes where the voice changes inside it;
  other annotations use the same brackets, as `[cough]`.
  A voice keeps its number for the whole session, reloads included.
- The agent names the voices, Luis's decision:
  it maps a voice to a name with an entry of voice's protocol,
  the person's name in the harness where they are a user of it, a name of its own otherwise.
  Being named promotes a voice: every named voice can interrupt.
  Once any voice is named, an unnamed one can't; before that, every voice can, so one person alone loses nothing, as the agent proposed.
  It works for any number of people, a meeting too: no voice is special, not even the first, which may be noise.
  The page shows who is speaking right now, by name, Luis's decision.
- Voice is each person's ears and mouth toward the agents, never a channel between people, Luis's agreement (2026-10-31, "for now"):
  each page sends its person's words to the session and reads out only the agents, never other people.
- The UI has one split, who, Luis's agreement (2026-10-31): listening is always the person and speaking always an agent, so the person is orange, on the left, words and microphone, and the agents blue, on the right, each in its own shade.
  So any number of people and agents works, with nothing forbidden.
- Each agent speaks with a voice of its own, Luis's decision (2026-10-31): "seperate voices per agents is a must, i think. everything else is confusing."
  The transcript's tags stay numbers, what the page heard, and the name lives only in the mapping, at Luis's leaving it to the agent.
- The languages the listener expects are a setting on the page, automatic by default, Luis's approval:
  never guessed from the browser's languages, since a language missing there would stop being recognized.

- Voice is economical, Luis's decision:
  nothing is paid for while the person is silent, without losing much function or quality, and done robustly.

## Open

- Which local models, and when they are as good as ElevenLabs:
  measured on the agent's machine, a CPU without a GPU included.
  Mistral's Voxtral 3 is a candidate to look at.
  English is what counts, Luis's decision: "tbh don't worry about german so much. english suffices." Models are picked by their English alone: "if german comes for free, that's great, but do not use something just because it supports german."

## Repository

vibe-together-voice starts as a fresh public repository, with no history from its predecessors.
dotvoice (an on-device voice mode over ACP) and hivemind-voice are private,
and publishing their history could expose what should stay private.
Their research is in `research`, and both are archived on GitHub.
