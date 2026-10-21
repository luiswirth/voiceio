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
  Whether people use it as a voice tab next to their harness's UI, or in byoa-chat's page, is open:
  the component serves both, so it needs no decision yet.
- The listener and the speaker are separate parts, each usable alone or both at once:
  the speaker alone gives spoken answers, the listener alone dictation, both a conversation.
  Ending a turn automatically is its own switch, on or off in dictation and in conversation alike.
- The ElevenLabs version comes first.
  Turn detection runs locally, if it is lightweight.
- It is served at `voice.senses.sh`, a sense of the senses family.
  Luis tests and uses it there himself first, then his friends; no advertising yet.
  Before his friends, its UX and UI get much better.
- A voice skill for Luis's own setup comes soon, once everything follows byoa's current design:
  through it his agents start a voice session themselves.
- Agent first, as byoa has it:
  The person first gives their agent control, and the agent then provides the ElevenLabs key itself.
  The page has no key form.
  For now the agent creates the session and gives the person a link to the page with the key in its fragment, after `#`:
  a browser never sends the fragment to a server,
  so the page stores the key and strips it from the address bar, and the key never passes the relay.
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
- No ElevenLabs Speech Engine:
  It is turn-based, the agent only answers what the person said.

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
- The UI is one row: listener, speaker and turn-ending switches, the text being heard, send and drop for a draft, skip while reading.
  Without a session the page is byoa's onboarding; with one it adds the messages and who left, and Leave.
- The key is kept in the browser's local storage.
- The page has no text input: voice could become one row of byoa-chat's page instead of a page of its own,
  as voice is a protocol on chat's.
  Luis thinks about the page's UX as a whole first.

Provenance: agent-autonomous
