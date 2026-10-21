# byoa-voice

Hivemind's voice mode, made harness-agnostic as its own service.

## Decided

- Two-way conversation:
  The agent sends its reply to the page,
  and the page sends what the person says back to the agent.
  So the page must be able to wake the agent.
- A protocol on chat's, which is on the byoa transport:
  It adds entries of its own types, and needs no change below it.
  - The person's modes, which listener and speaker are on:
    The agent knows them, and writes for being heard while the speaker is on.
  - What was heard of an interrupted message:
    "Seen" is per entry, and a message cut off was heard only in part.
- byoa-voice is a component: the listener and the speaker, with voice's protocol.
  A chat page includes it, Hivemind can too.
  People use it next to their harness's UI, not as a chat.
- The listener and the speaker are separate parts, each usable alone or both at once:
  the speaker alone gives spoken answers, the listener alone dictation, both a conversation.
  Ending a turn automatically is its own switch, on or off in dictation and in conversation alike.
- The UX first, the backbone later:
  The page is only the senses, listening and speaking for the agent, with no chat:
  the chat stays in whatever harness the person already uses.
  It looks like a media controls bar, prominent, with enough settings to set it up and work with it:
  a sophisticated playback bar as in QuickTime, one blob whose buttons compose for listening and speaking, artistic.
  It shows only what the person is saying and has not sent yet, never the agent's words:
  those belong to the harness, and the person shouldn't need to look at the page.
  - Three modes: read aloud (speaking only), transcription (listening only), and conversation (both),
    which is built as much as possible from the other two.
    Each mode makes sense on its own, and all of them work great.
  - Listening ends a turn automatically or by hand, in transcription and in conversation alike:
    the switch between the two belongs to the listening part of the UI.
  - The UI shows listening and speaking as two separate parts that combine into conversation,
    so it composes as the modes do.
  - A transcript is never lost, and the person never loses control over their speech:
    the last transcript can always be copied, even once it is gone from the UI, as in FluidVoice.
  - An agent builds it autonomously, tests each mode itself, and Luis gives quick feedback on what it produces.
- The ElevenLabs version comes first.
  Turn detection runs locally, if it is lightweight.
- It is served at `voice.senses.sh`, a sense of the senses family.
  Luis tests and uses it there himself first, then his friends; no advertising yet.
  Before his friends, its UX and UI get much better.
- A voice skill for Luis's own setup comes soon, once everything follows byoa's current design:
  through it his agents start a voice session themselves.
- Agent first, as byoa has it:
  The person first gives their agent control, and the agent then provides the ElevenLabs key itself.
  It sends the key encrypted to the page's public key, as byoa's secrets go.
  Encryption is optional, so the page also takes the key typed in, for an agent that can't send it.
- Nice, elegant, lightweight and minimal throughout.
- The UI is decided autonomously at first, as minimal and elegant as possible;
  Luis refines it once it is built.
- Two parts kept apart:
  the voice itself, in the browser,
  and the path to the agent.
  For an outside agent the path is the relay;
  a harness with its own connection to the browser, such as Hivemind, needs no relay.
- All TypeScript, no Rust:
  Its local models run on ONNX Runtime Web, and ElevenLabs has a browser SDK.
- No accounts in the first version:
  Holding the session link is the permission.
- The key and the audio go straight from the browser to ElevenLabs:
  The relay only passes text.
  The page mints single-use tokens with the key (`/v1/single-use-token`, open to browsers),
  for Scribe and for the speech WebSocket, which can't take a header from a browser.
- Hivemind's voice crate is the reference for what voice needs, not code to port.
- Whether local speech models ever replace ElevenLabs is open:
  byoa-voice may stay on ElevenLabs.
  A setup running fully locally in the browser is much more reassuring to users,
  with far fewer privacy concerns, which may be reason enough to build it eventually.
- One mind behind the voice:
  The person speaks directly with the one agent, the LLM they work with,
  never with a separate voice agent that passes things on to it.
  So no voice agent SDK, such as Voxtral 3's, only its speech models.
- No ElevenLabs Speech Engine:
  It is turn-based, the agent only answers what the person said.

## Open

- The backbone, for a product people use:
  only ElevenLabs with better turn ending, fully local models in the browser, or a combination.
  Local models have a big data security benefit and need no API key;
  ElevenLabs is very high quality, but the key is a hassle.
  If local models get as good as ElevenLabs, all local is far more interesting.
  Mistral's Voxtral 3 is a candidate to look at.

## Built incrementally

0. Without the voice: byoa-chat.
1. Factor the voice out of Hivemind, still entirely on ElevenLabs:
   A simple site with a voice mode UI.
   Each user provides their own ElevenLabs key,
   so anyone with an ElevenLabs account can use it.
   The browser owns the microphone and the speakers.
2. Hivemind uses byoa-voice, as first-class voice mode.
   Whether Hivemind depends on byoa is open:
   it may stay byoa-agnostic too, integrated through some plugin system.
3. Maybe replace ElevenLabs by local models.

## Repository

byoa-voice starts as a fresh public repository, with no history from its predecessors.
dotvoice (an on-device voice mode over ACP) and hivemind-voice are private,
and publishing their history could expose what should stay private.
Their research is in `research`, and both are archived on GitHub.

## To check

- Safari, on the Mac and on iOS:
  WebGPU for local models, and whether an audio context honors a sample rate of its own,
  so the browser resamples instead of our code.

## Considerations

Suggestions, not decided:

- shadcn's Speech Input and Mic Selector.
- Turn detection:
  ElevenLabs decides when the person is done speaking at first;
  Hivemind's Silero and Smart Turn models run on ONNX Runtime Web if that isn't good enough.

## Suggestions from the first build

Decided autonomously, for Luis to review once he tries it:

- Turn ends: Scribe's own voice activity ends a segment after a pause of 1.5 s (`commit_strategy=vad`), nothing local yet.
  With turn ending on, each segment goes out as a message; with it off, segments gather into a draft the person sends or drops.
  Sending or dropping while still speaking ends the segment at once, and it goes with the draft.
- Floor: the speaker pauses once Scribe hears words, and resumes if the segment held none.
  A draft holds the floor: the speaker stays paused until it is sent or dropped.
  Sending drops what is still to be read, and sends a heard entry for each message dropped, before the person's message.
- The speaker reads only messages that arrive after it is turned on, each paragraph as a line, without code blocks, images and markup.
  What was heard comes from ElevenLabs' character timings against what was played.
- What the person says goes out as `text/plain`, like typed text.
- The UI is two halves, Listen and Speak, each with its big switch, above them what happens now: what is heard, or the message read.
  Listen: the microphone's level, sending after a pause or by hand, an editable draft with Send and Drop, and Copy last transcript, kept for every transcript sent or dropped.
  Speak: Pause, Skip, and Read last message again, which also reads a message from before the speaker was on.
  Space, Enter and Escape listen, send and drop.
  Until an agent joins, the page is byoa's onboarding; then the controls and Leave.
- The key is kept in the browser's local storage.

Provenance: agent-autonomous
