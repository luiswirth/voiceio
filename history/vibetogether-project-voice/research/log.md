# Research log

One entry per change: what changed, why, and the metrics before and after.
Runs are serial; "offline" means `dotvoice rehearse --offline`, which feeds only the user's audio through turn detection.

## 2026-10-10: Baseline

Fake agent (0.8 s to its first chunk), `--wait 3`, user voice am_michael, real time.

- Question: turn end 0.67 s, first audible word 2.64 s.
- Pause of 1.5 s, 3 s: no cut-off; turn end 3.61, 3.64 s (ended by the wait); first word 5.65, 5.68 s.
- Pause of 5 s: one cut-off, as the wait allows.
- Interruption two seconds into a long reply: voice paused 0.40 s after onset, turn cancelled; heard marker one word short of what was played.
- Cough: no effect, voice activity detection never fired.
- "Mhm.": heard as "Yeah.", cut the agent.
- Echo at gain 0.3, no echo cancellation modeled: 39 phantom turns, the agent interrupting itself until the run timed out.
- Real agent (claude-agent-acp), question: first word 4.51 s, first chunk 1.9 s after the prompt.

## 2026-10-10: Smart Turn hears pauses inside a turn cut to 0.3 s

Diagnosis of the finished turn that Smart Turn scored 0.10 after a 1.5 s pause:

- The same words, with only the inserted silence varied (phrases synthesized apart):
  no pause 0.99, 0.3 s 0.91, 0.6 s 0.66, 1.0 s 0.08, 1.5 s 0.10.
  The last phrase alone scores 0.94.
- On human speech the effect is small.
  150 finished and 150 unfinished English turns from Smart Turn's test set (`research/fetch-human-clips.py`, `dotvoice judge`),
  with a silence put into the quietest moment of their middle third:
  - No pause: finished judged finished 146/150, unfinished judged finished 8/150.
  - 1.5 s pause: 146/150 and 9/150.
  - 2.5 s pause: 143/150 and 11/150.
- So most of the 0.10 came from the staging: a phrase synthesized on its own, starting fresh after the silence.
  The silence itself still pulls the verdict, more the longer it is.

Change: the turn detector hears each silence inside the turn cut to 0.3 s, found from 10 ms frame levels,
since voice activity comes in 256 ms chunks, too coarse to cut at.
The silence at the end stays whole.

- Human turns with a 2.5 s pause: finished judged finished 143 → 146/150, unfinished judged finished 11 → 7/150,
  the same as with no pause. At 1.5 s: 146 → 146, 9 → 7.
- Scenario with a 1.5 s pause, real time: verdict after the pause 0.10 → 0.90, turn end 3.61 → 0.80 s, first word 5.65 → 2.82 s.
- Pauses of 3 s and 5 s, offline: turn end 3.64 → 0.82 s; the 5 s pause still cuts off, as the wait allows.
- Staged sets (`scenarios/turn-taking`), offline, finished turns ended only by the wait:
  training voices 3 → 0 of 45; held-out voices at speed 0.9 3 → 4, at 1.15 3 → 3, of 36 each.
  Cut-offs unchanged everywhere.
  The held-out misses are sentences whose ending Smart Turn judges unfinished with or without the cap.

Found on the way:

- Kokoro's broken-off phrases are judged finished 60 to 75 % of the time, against 5 % for human unfinished turns,
  whether synthesized apart or cut from one utterance (`"together": true`).
  The staged sets overstate cut-offs, and measure the unfinished side poorly.
- Kokoro crashes the process in libBNNS on some inputs on macOS 27, deterministically
  ("The thing I'm worried about is the memory usage."); FluidAudio issue 889.

## 2026-10-10: Human turns played through the listener

Smart Turn's test set (`pipecat-ai/smart-turn-data-v3.2-test`, CC BY 4.0) supplies human English turns labeled finished or unfinished.
`research/fetch-human-clips.py` fetches 150 of each into `runs/human-clips` (never committed),
keeping only clips with silence around their speech, and writes scenarios that play them as recordings: `all.json` and a 20-clip `sample.json`.
They measure turn detection only; the end-to-end scenarios keep Kokoro as the user, as decided.
An unfinished clip counts as cut off unless only the wait ends it.

## 2026-10-10: A turn ends only after a settled pause

With the human clips, offline: the listener cut off 24 of 150 finished turns and 23 of 150 unfinished ones.
The finished ones pause inside, and Smart Turn judged them finished at the pause's first chunk.

`research/patience.py` replays a trace recorded with `--confidence 1`, where the detector judges every chunk of every pause and never ends a turn,
against policies of how long a pause must last and how confident the detector must be.
Every tenth clip in three is held out.

Change: the detector judges through each pause, and ends the turn once the pause has lasted `--settle` (0.75 s) with a probability above `--confidence` (0.95).
`--wait` (3 s) still ends any turn.

Held out, 45 clips each:

- Before: finished cut off 10, unfinished cut off 7, median end latency 0.72 s.
- Settle 0.5 s, confidence 0.95: 6, 6, 0.97 s.
- Settle 0.75 s, confidence 0.95: 4, 5, 1.26 s.

All 300 clips with the change: finished cut off 24 → 5, unfinished 23 → 12, median end latency 0.72 → 1.24 s.
The 20-clip sample in real time: finished cut off 0 of 10, unfinished 2 of 10, median end latency 1.22 s.

Kokoro scenarios, offline: question 0.67 → 1.23 s end latency; 1.5 s pause 0.80 → 2.58 s, as Kokoro's verdicts after the pause hover just under 0.95;
3 s pause 0.82 → 1.59 s. The staged sets still show the cut-offs that come from Kokoro sounding finished.

The cost is half a second on every turn, against the 0.5 s target in `experience.md`; cut-offs rank first there.

## 2026-10-11: First audio sooner: a warm synthesizer, and a first clause

`research/first-audio.py` splits the time from the prompt to the first audible word.

- Warm-up: the first synthesis after loading took 0.75 to 1 s, later ones 0.2 to 0.5 s.
  One throwaway synthesis right after loading (`Models.load`, shared by `converse` and the engine) brings the first line to 0.19 s for a short one.
- First clause: the first piece of a reply may now end at a comma or a dash once it has four words, instead of only at the end of a sentence.
  Later pieces still end at sentences.
  - Fake agent, 30 words per second, a 26-word first sentence (`scenarios/09-long-first-sentence.json`), three runs each:
    first chunk to first audible word 1.28 to 1.34 → 0.57 to 0.61 s; synthesis of the first piece 0.45 → 0.26 s.
  - Real agent (claude-agent-acp), three runs each: 0.52 to 0.69 → 0.42 to 0.61 s.
    It sends text in bursts, so the first clause often arrives with its sentence.
- What now dominates with the real agent: the prompt to its first chunk, 2.2 to 8.4 s over six runs.
  That belongs to the agent, not the voice layer.

## 2026-10-11: Announce the user's speech between voice activity chunks

What bounded barge-in: Silero in FluidAudio judges whole chunks of 4096 samples (256 ms), so speech starting in a chunk is heard only once the chunk is complete, and sometimes a chunk later.
On the 300 human clips, offline, from the start of a clip to the listener announcing speech: median 0.24 s, 90th percentile 0.40 s.
The speech-start threshold (0.85) was left as it is.

Change: with each microphone delivery (about 85 ms), the listener judges the last 256 ms of input from the voice activity state before the last whole chunk, without keeping the result.
Speech it hears there pauses the voice at once (`vad.onset` in the trace).
If the whole chunk then hears no speech, the announcement is retracted (`vad.retracted`) as a turn of no words, which resumes the voice.

- Human clips, offline: median 0.24 → 0.11 s, 90th percentile 0.40 → 0.24 s; 6 retractions in 300 clips. Turn-taking unchanged.
- Interruption scenario, real time: voice paused 0.40 → 0.12 s after the user's onset.
- Cough: still no effect. "Mhm.": pauses after 0.15 s, and still cuts the agent (item 4).

## 2026-10-11: Open at the end of this round

From the list voice set (backchannel onward), and what turned up on the way:

- Backchannel: a short backchannel while the agent speaks still takes the floor, since any transcript interrupts.
  Kokoro's "Mhm." transcribes as "Yeah." or "Mm-hmm.".
- Heard-text rounding: a one-word line cut partway yields an empty heard text, since the word count rounds down.
  The heard-fidelity metric itself looks unreliable: in the last interruption run it compared the marker against a transcript of the played segment that does not match it ("…the first time"); check `played` against `line.queued` before trusting it.
- Echo: with gain 0.3 and no echo cancellation modeled, the agent interrupts itself until the run times out.
  A realistic low gain is still to be added beside this worst case, and a turn whose transcript matches what the speaker is playing could be suppressed.
  With the look-ahead, echo may now pause the voice sooner too.
- End latency: a finished turn now ends after about 1.24 s (median, human clips), against the 0.5 s target, for the sake of cut-offs.
  Settle and confidence are flags; a turn detector that sees the transcript too might recover the latency.
- Kokoro as the user cannot sound unfinished, so staged turn-taking sets overstate cut-offs; the human clips are the measure there.
- Kokoro crashes the process in libBNNS on some inputs on macOS 27 (FluidAudio issue 889), which could hit dotvoice's own speech.
- The real agent takes 2.2 to 8.4 s from the prompt to its first chunk, which now dominates the response latency.
- `swift test` with the Command Line Tools here needs `-Xswiftc -plugin-path -Xswiftc /Library/Developer/CommandLineTools/usr/lib/swift/host/plugins/testing`.

## 2026-10-11: Long turns transcribed in pieces, as they are spoken

Real use showed a 2-minute turn reaching the box 8 s after its end, and its partial transcripts up to 7 s behind:
each partial, and the end, transcribed the whole turn again.

`research/long-turn.ts` feeds a 51 s monologue of 12 phrases with 0.5 s pauses, in real time.

Change: a pause inside the turn that does not end it closes a piece of at least 4 s, which is transcribed at once.
Partials and the end transcribe only what follows the last piece.
Each piece hears the 2 s before it as context, and the words starting there are dropped (by Parakeet's token timestamps),
so a piece that goes on a sentence starts lowercase, and the full stop that ended the piece before is dropped.

- Turn arrives after the end of speech: 7.30 → 3.28 s.
- Partial lag behind speech: median 1.12 → 0.38 s, 90th percentile 1.81 → 1.38 s.
- Transcript: the same words. Two pieces still start with a capital after a comma ("client, An agent"), where the context ends in a pause.

Without the context, the turn arrived after 3.43 s, with stray capitals and full stops at four of the joins.

## 2026-10-11: A faint sound is no turn

In real use, "Okay." went to the agent as the user's message while the agent spoke, and the user had said nothing.
In the recording, its loudest 100 ms reach -54 dBFS, against -12 to -13 dBFS for every turn the user spoke, a real "Sounds good." included.
Voice activity fired on it, and Parakeet heard a word in it, with a mean token log-probability of -0.47 against -0.04 to -0.16 for the real turns.
Most likely the speaker's echo left over after the browser's echo cancellation.

Change: a turn without pieces whose loudest 100 ms stay under -40 dBFS is no turn (`turn.faint` in the trace).
Replaying the recording (`research/replay.ts`): the phantom is gone, the four real turns are unchanged.

Also: a turn of hesitations alone ("Hmm.", "Uh, um") is no turn, after a "Hmm." said while thinking went to the agent.

## 2026-10-11: A doubted turn is a draft

Dropping a turn loses the user's words whenever the engine is wrong about it: a quiet "Okay." said away from the microphone, or a "Hmm." meant as an answer.
Sending it speaks in the user's name when the engine is right.

Change: the engine drops neither.
A faint turn, or one of hesitations alone, comes with its doubt (`doubt: "faint" | "hesitation"` on `turn`, `turn.doubted` in the trace), and the voice carries on.
The client puts it in the box unsent, for the user to send, edit or clear.

## 2026-10-11: Faint sound starts no turn while the voice plays

In real use, "I", "Wait." and "I don't know" were heard while the agent spoke, and the user had said none of it.
Their loudest 100 ms reached -49, -42 and -57 dBFS: echo left over after the browser's echo cancellation.
Six more onsets of the same kind were taken back, each pausing the voice for a moment.
Doubted as faint, they went into the box unsent, and the user's next turn went out with them.

Every turn the user spoke in the three recordings reaches -12 to -13 dBFS, and -35 dBFS within 0.25 s of its start.

Change: while the speaker plays, a turn is told, and the voice paused, only once its audio reaches -35 dBFS; one that never does is no turn (`turn.faint` in the trace).
The threshold of doubt moves from -40 to -35 dBFS with it.
`research/replay.ts --playing` replays a recording as if the speaker played throughout:
- 2026-10-11T21-57: 8 → 5 turns, the three phantoms gone, every spoken turn the same; 4 onsets taken back no longer pause the voice.
- 2026-10-11T21-09: 5 → 4 turns, the phantom "Okay." gone.

Pausing the voice for the user now waits for the first 100 ms at -35 dBFS, at most 0.25 s later in these recordings.

## 2026-10-12: Partial transcripts no longer slow down with the turn

In real use, the live text of a long turn updated ever more slowly toward its end, then stood still until the turn arrived.
Each partial transcribed everything since the turn's last piece, and pieces end only at pauses of 0.2 s or more.
A turn spoken without such pauses is one growing piece: 22 s in the recording of 2026-10-11T21-57, the last partials 2.3 s apart.

Change: speech after the last cut is cut every 8 s at its quietest 20 ms, for the partials only.
That stretch is transcribed once, with 2 s of context, and the partials start from its text, with the same context.
A partial whose new stretch comes out as no words is not sent: Parakeet returns nothing for about 6% of such windows, and a slightly longer one does not.
The turn's own pieces still end only at pauses, since cutting turns there lost or doubled a word at three of six cuts.

`research/long-turn.ts 0.1` (157 words, pauses of 0.1 s, so one piece):
- Partial lag behind speech: median 1.10 → -0.09 s, 90th percentile 1.57 → 1.10 s, max 1.97 → 4.13 s, the max where partials came out as no words.
- Transcript: unchanged.

## 2026-10-12: A turn is transcribed in overlapping windows

In real use, a long turn arrived seconds after it ended: 2.0 to 3.9 s for turns of 45 s, 5.3 and 7.0 s for turns of 69 s.
The turn was cut into pieces only at pauses of 0.2 s or more, and the user often speaks for 20 s without one, so the last piece left to transcribe at the end was long.
Cutting the turn at its quietest moment instead lost or doubled a word at three of six cuts.

Change: the turn is transcribed in windows of 12 s, each hearing the last 5 s of the one before, in the background as the user speaks.
Two windows are joined where they agree: at two consecutive words alike, at about the same time, nearest the middle of the overlap.
Where they never agree, the cut keeps the most words of both.
Parakeet at times skips seconds of speech in a window it hears whole elsewhere; a window with loud audio and no word for 1.5 s is heard again with 0.5 s or 1 s of silence before it, which changes what it skips.
A window starts only on speech, so a pause that may end the turn starts none, and the partial transcript heard during it is the turn's end.
Only the rest after the last window is transcribed at the end, never more than 12 s.

Replaying the recordings in real time (`research/replay.ts --realtime`), the turn arrives after its end:
- Turns of 39 to 70 s: 0.0 to 0.6 s, against 2.0 to 7.0 s live before.
- Turns of 11 to 24 s: 0.0 to 0.3 s.

The text, replayed against the engine before, differs in 45 of 1250 words (3.6%).
The differences go both ways and are the recognizer's: "maxwell gp" for "maxw", "agentic" for "and genetic", "myself" for "my setup", a faint phantom that is no longer heard.
Offline, joining windows of 12 s with 5 s of overlap differs from transcribing each turn whole in 0 to 10% of the words; windows of 8 s with 1.5 s of overlap, cut between words, in up to 27%.

`research/long-turn.ts`: the turn arrives 0.48 s after its end with pauses of 0.1 s (0.86 s before), 0.27 s with pauses of 0.5 s (0.11 s before); partial lag median 0.46 s.

## 2026-10-12: Speech as a second rendering

The voice speaks speech as rendered to words, beside the screen's rendering, from the same tokenizers (impl `src/web/spoken.ts`, `markup.ts`); the decisions are in Hivemind's design, section Voice.
Math is read by Speech Rule Engine 4.1.4, ClearSpeak, from Typst's MathML, with the readings `math-speech.ts` adjusts, tuned on about 90 expressions of the hive's fields.
MathSpeak was compared and reads structure ("StartFrac", "Sup"), not for listening.
Readings still off: `H^(p+1)` as "H of p plus 1", `binom(n, k)` as a column matrix, `A^2` as "A 2" (a superscript on a capital is read as an index), `overline(z)` as "z" (Typst's HTML export drops the bar).

## 2026-10-12: Open at the end of this round

- Steady volume on iOS: the page holds play-and-record while voice is in use (impl baba2fe); the user has not tested it on the phone yet.
- Slow final transcription after long turns, reported again after the overlapping windows: not looked into.
- ElevenLabs pacing tags: a proposal from the user's side, not looked into.
- Alt text and the spoken rendering were not heard in real audio, and the skip button and the alt markup on the screen not seen in a browser.
- The echo doubt (a turn begun within 1 s of the mic opening, while the speaker plays) is untested on a device.
- Hotword biasing with the conversation's terms: sherpa-onnx hotwords need modified_beam_search; not looked into.
- A page reload loses audio not yet covered.

## 2026-10-14: Scribe v2 Realtime hears, and nothing runs locally but the turn

The user decided: speech-to-text moves to ElevenLabs' Scribe v2 Realtime, and Parakeet and Kokoro go, with no fallback, so that the voice stays lean.
Silero VAD and Smart Turn stay: they decide when a transcript is committed and when the user cuts in.
The staged scenarios went with Kokoro, which spoke the user's side; git history keeps them.

- Cost: Scribe spent 39 credits on 16.5 s of audio, about 140 a minute; the Starter plan holds 40k a month, shared with speech output.
- The user chose to stream the whole microphone while the mic is on, over streaming only turns:
  a session's first partial comes about 1.7 s after speech starts while the server buffers its first 2 s, against about 0.7 s on a session already streaming.
- A commit settles in 0.2 to 0.3 s, also after a 16 s turn. A commit with less than 0.3 s of audio since the last is refused, and closes the session.
- Partial transcripts of a segment can arrive after its commit.
- Scribe detects the language: at a turn's onset, "So" came out as "Алло!" and "Э-э-э...".
- Barge-in waits for words, so that a noise cuts in on nothing: replayed with the speaker playing, the voice paused 0.7 s after the user started.
- A turn the listener takes back (its onset heard too early) is not committed, and the next turn starts where it did: committing it lost the turn's first word.

## 2026-10-14: Turn end on real use

The pauses of the user's real use, all 20 recordings with audio (`research/pauses.ts`, offline, no credits),
labeled from their traces (`research/policy.py`):
a pause is a turn's end when a reply started before the user spoke again, and held when the user spoke again within `--wait` and before any reply.
Of the user's own speech: 120 ends, 81 holds, 23 pauses longer than the wait that every policy ends alike.

Smart Turn misjudges many of the user's finished turns as unfinished, questions as much as statements:
"Thoughts on that?" 0.02, "Sounds awesome. Thank you for your help and goodbye." 0.01.
So 23 of 120 ends waited the full 3 s.
Hearing the closing silence cut to 0.2 s, as Pipecat gives it, makes this worse: 66 of 117 waited.

Change: `--confidence` 0.95 → 0.8.
The listener run as live on every recording, per policy (settle, confidence: holds cut off, mean end latency from the VAD's end of speech, ends that waited 3 s):

- 0.75, 0.95 (before): 5, 1.46 s, 23 of 120.
- 0.75, 0.8: 5, 1.28 s, 16.
- 0.75, 0.5: 5, 1.16 s, 11.
- 0.5, 0.8: 11, 0.99 s, 13.

Lowering the settle cuts off the user between sentences: he often goes on after 0.6 to 0.8 s, where Smart Turn hears a finished sentence.
The confidence costs no cut-off on his speech, but only 10 of his holds outlast the settle.
On Smart Turn's human test clips (`research/clips.ts`, 150 each), unfinished clips cut off 16 → 22 at 0.8, 24 at 0.5; finished clips that waited 6 → 1, 0.
0.8 is the middle of the two.

Of the 5 holds cut off, at every policy above but the last:
2 in 2026-10-12T19-51, which sounds like talk not meant for the agent, partly German;
one after a finished question ("Wanna write up the voice skill?"), one after a finished sentence,
and one mid-sentence, at a comma, where Smart Turn said 0.98 ("with some reasonable,").

## 2026-10-14: A turn ends on its words too

Scribe's partial transcripts are punctuated, and the user's finished turns that Smart Turn hears as unfinished mostly read finished.

Change: a pause of `textSettle` (1.5 s) ends a turn whose partial transcript so far ends a sentence, with `.`, `?` or `!`, and not on a filler or a conjunction (`turn.end` with reason `text`).
Weighed on the partials in the traces, Parakeet's before 2026-10-13T22-50, on top of settle 0.75 and confidence 0.8:

- Ends that waited 3 s: 16 → 1 of 120.
- Mean end latency: 1.28 → 1.06 s.
- Holds cut off: 5 → 6, the new one "Hallo." in 2026-10-12T19-51.
- After 1 s instead: 8 cut off, 0.97 s. After 2 s: 5, 1.14 s. Questions alone: 16 → 12 waited.

Scribe's partials often lag the speech by more than 0.7 s, so the text settle cannot be much shorter.

## 2026-10-14: Where the response time goes

`research/latency.py` on tonight's Scribe recordings, medians (10th to 90th percentile):

- Last speech to turn end: 1.39 s (1.23 to 1.75), and 3.56 s for the 9 of 44 turns ended by the wait.
- Turn end to transcript (Scribe's commit): 0.21 s (0.18 to 0.28).
- Transcript to the agent's first text: 5.62 s (2.62 to 11.67).
- First text to its audio handed to the speaker: 0.10 s (0.09 to 0.30).

The agent's share is four fifths.
The voice layer's own, about 1.7 s, is mostly the settle and the chunks: Smart Turn judges each 256 ms, so a settle of 0.75 s ends a turn 0.92 s after the VAD's end of speech, itself up to 0.35 s after the last word.

## 2026-10-14: Open at the end of this round

- Cutting in waits for Scribe's first words: tonight its first worded partial came 1.20 s after speech started (0.66 to 1.65), against 0.3 s in `experience.md`.
  Tonight the user never spoke over the voice, and three onsets while it played (echo or noise) paused nothing.
- Judging the pause between chunks, as the onset is, would end turns about 0.13 s sooner on average.
- Committing to Scribe when the pause starts, rather than when the turn ends, would save the 0.21 s of the commit, if segments cut mid-turn transcribe as well.

## 2026-10-25: Turn detection in the browser

On the page, Scribe's own voice activity ended turns after 1.5 s of silence, and one spoken thought arrived as five messages.
One turn was cut in the middle of a word: Scribe commits on its own after about 36 s of uncommitted audio, wherever the person is (ElevenLabs' docs on commit strategies).

Change: Silero VAD v6.2.1 and Smart Turn v3.2 run in a worker on ONNX Runtime Web, with the patience above (settle 0.75 s, confidence 0.8, text settle 1.5 s, wait 3 s).
Silero judges its own 32 ms windows, with its iterator's thresholds (0.5 to start, 0.35 to end), rather than chunks of 256 ms.
Smart Turn judges a pause only once it reaches the settle, then every 0.25 s.
Scribe commits by hand: at a turn's end, and at a pause once 20 s are uncommitted, and between turns once 20 s are, so that its own commit never lands in speech.
Smart Turn is the 8-bit model (8.7 MB) rather than the full one (32 MB), for the iPhone's memory.

Smart Turn's human test clips, 150 each, no transcript (each alone with 4 s of silence after, through the page's own code in Node on the same wasm, by a script not kept):
- 8-bit: unfinished cut off 9, finished that waited 17; a verdict takes 164 ms.
- Full: 8 and 25; 283 ms.
- Hivemind's crate at 0.8, for comparison: 22 and 1.

The log-mel matches `transformers`' WhisperFeatureExtractor to 4e-6, and takes 29 ms for 8 s.
Headless WebKit loads the models from GitHub and Hugging Face, checked by hash, and ends a finished clip with a verdict of 0.86.
Not yet measured: the page on Luis's speech, and how long a verdict takes on the iPhone.
Cutting in still waits for Scribe's first words, as decided on 2026-10-14.

## 2026-10-25: The transcript is ready when the turn ends

On the bench (`just bench`, TTS through Chromium's fake microphone), a turn the turn detector ended reached the agent 1.44 s after its speech:
about 0.2 s until Silero marks the pause, the 0.75 s settle, the verdict, and then 0.16 to 0.25 s for Scribe's commit.

Committing at every pause start, as suggested on 2026-10-14, saved the 0.2 s but hurt the transcript:
each mid-sentence cut gets its own punctuation ("Send the draft to Benedict. And Stefan. Once it compiles."), and those false sentence ends feed the text rule.
Worse, the commit went out when the verdict reached the page, by which time Scribe had the person's next words, so it cut a word ("to-") and lost the rest of the turn.

Change (byoa-voice 4351fc2):
- Turn detection tells the listener 0.4 s before a pause ends the turn, by whichever rule (`turn.ending` in the trace), and the listener commits then.
- Scribe hears each chunk only after turn detection has, so a commit lands where turn detection decided.
- Smart Turn judges each pause once, 0.4 s before the settle.
  It hears the turn up to where the pause starts, so judging again every 0.25 s gave the same verdict (seen in the trace).
  On a slow device the verdict's own time is now off the critical path as long as it stays under 0.4 s.
- A trailing ellipsis no longer reads as a finished sentence for the text rule.

Bench, scenarios `turns` and the new `pauses` (mid-sentence pauses of 0.4 to 0.8 s, and a finished sentence the person goes on after):
- Ended by the turn detector: 1.44 s → 1.0 s after the speech.
- Ended by the words: 1.9 s → 1.75 s.
- No cut-offs, no merges, words intact.
- A pause the turn detector hears as finished but the person goes on after (the TTS reads each part as a full sentence) can still leave a period mid-sentence ("the meeting. To Thursday afternoon.").

Still open: the 0.5 s target needs a shorter settle, which cut Luis off on 2026-10-14.
The bench now replays shared recordings (`just recording`, then `just bench <file.wav>`), so the next step is Luis's real speech.

## 2026-10-25: Luis's first live session on the page's turn detection

Luis's session tonight, with the trace and audio shared (71 turn ends, some of them speech from a video playing in the room):
- By the turn detector: 50, a median 0.60 s after Silero's end of speech, which now includes the transcript.
- By the words: 17, median 1.40 s. Smart Turn scored many of his plain finished sentences low ("Voice mode is feeling good." 0.10, "That's completely fine." 0.20).
- By the wait: 4. Three of them ended in words that trail off: "Um...", a word cut off ("raw trans-"), "would one of you-". He went on 2 s after the first, so it was a cut-off. The second was a cut-off in the middle of a thought.
- The bench replays the session's audio (`just recording`, `just bench <file.wav>`) with the same reasons and times as live.

Change (byoa-voice d0f23fa): a pause after words that trail off, ending on a filler, a conjunction, a comma or a word cut off, ends the turn only after `textWait` (6 s), unless Smart Turn hears it finished.
An ellipsis counts as neither finished nor trailing: Scribe puts one on any partial it is unsure of, finished sentences included ("once it compiles...").
On the same bench audio, a 4.5 s pause after "um..." is cut off on main and kept as one turn with the change; the other turns end as before.

Seen, not changed: the bench's TTS reads each part as a full sentence, so Smart Turn's verdicts on it change from one synthesis to the next (0.92 and 0.56 on the same words). Compare runs only on the same cached audio.
Still open: whether the text settle (1.5 s) can come down for Luis. That needs a policy sweep on his shared sessions, as on 2026-10-14, once there are more of them.

## 2026-10-25: Scribe hears only the turns

Luis asked that voice cost nothing while he is silent ("Voice is economical" in the design).
ElevenLabs bills Scribe for audio sent, not for time connected: "Both batch and realtime transcription are metered on every second of audio you send, including pauses and silent stretches" (the speech-to-text docs, on billing).
So the socket can stay open across silence, and only the audio sent has to shrink.

Measured against Scribe v2 Realtime, from Node:
- Scribe closes the socket (1000) about 15 s after the last audio chunk. The `keepalive_interval_ms` parameter does not prevent this.
- A 10 ms chunk of zeros every 5 s keeps it open. That bills 0.2% of the silence.
- Word times count all the audio sent, zeros included, so after a gap they no longer match the microphone's time.
- `/v1/user/subscription`'s `character_count` does not count Scribe.

Change (byoa-voice 1601c18):
- Scribe hears from 0.5 s before Silero's speech start until the turn ends, pauses included. Between turns it gets the 10 ms of zeros every 5 s.
- Scribe maps its word times back to the microphone's, so the speaker tags still line up.
- The commit that dropped the sound between turns is gone, since that sound no longer reaches Scribe.

Why the whole turn and not only Silero's speech: a first version sent only the speech and the pre-roll, and on the replay of Luis's session a turn end moved.
Scribe gives a word's text only once it has heard some audio after it.
"Awesome." got no partial during its pause, the text rule could not end the turn, and it ended 1.3 s later, at the wait.

Bench, replaying 7 minutes of Luis's session from tonight (600 to 1020 s of the recording, his speech and a video playing in the room):
- Scribe was sent 188 s of the 420 s.
- Turn ends: 9 of 11 match main's within 0.07 s. Two differ by 1.1 to 1.3 s, where Silero hears a sound of 0.2 to 0.5 s just as the settle runs out. A second run of main flips the same two, so it is run-to-run jitter: Silero hears the same audio with or without the gate.
- No first word lost. Texts differ in fillers and punctuation, as much as between the two runs of main. The one exception is a turn Smart Turn split at "Wait.", whose rest lost its "um"s.

Bench `pauses`, on the same cached TTS: four turns end as on main. "Send the draft to Benedict and Stefan, once it compiles" ends 0.8 s later, at the wait (3 of 3 runs, also with a 1.5 s pre-roll): on main a partial then revises "Once it compiles..." to "once it compiles.", and the text rule ends the turn; with the gate an empty partial comes instead.
It waits longer, and nothing is cut off.

Also fixed: a voice numbered while an earlier one had no number yet came out as "[voice NaN]" (fa0f884).

Still open: Silero may hear the agent's echo as speech, and Scribe is then sent that audio and bills it.
The `committed` trace event now carries `sent`, the seconds Scribe was sent so far, for measuring this on Luis's sessions.

## 2026-10-26: Survey of local models for the browser

A desk survey by three agents, for fully local voice; nothing run yet. Every number is the maker's or from Chrome, unverified on Safari.

Hearing (speech to text, German and English):
- Moonshine v2 Small Streaming: 123M, ~165 MB int8, one model per language, MIT. German WER 7.5% (its own test), English 7.84% (Open ASR average). Truly live. Official npm `@moonshine-ai/moonshine-wasm`, on the CPU, needs cross-origin isolation for threads.
- Parakeet TDT 0.6B v3: one model for 25 European languages, detects the language. German 5.04%, English 4.85% (FLEURS). 1.24 GB fp16 on WebGPU (int8 652 MB on wasm only). CC-BY-4.0. `parakeet.js` on ONNX Runtime Web.
- Voxtral Mini 4B Realtime: 2.64 GB q4f16, Mac only. Cohere Transcribe and Qwen3-ASR 0.6B: weaker fits.

Shared encoder (USAD2-Small is CC-BY-NC-SA-4.0):
- WavLM Base+: 95M, MIT, keeps the speaker, in transformers.js, trained on English only.
- Auden-Voice (Apache-2.0, trained for speaker and emotion) and Dasheng: no ONNX export found.
- Whether a speech-to-text encoder (Moonshine's) also carries speaker and emotion is unmeasured.

Speaking (text to speech, German and English):
- Phonon 40m (Gradium, 2026-10-20): 74.6 MB q8, German voices, first audio in milliseconds, streams audio. CC BY-NC 4.0 (gated); only the English 31m is Apache 2.0. npm `phonon-tts`, Rust to wasm, on the CPU; its WebGPU path has an open bug.
- Pocket TTS German (Kyutai): ~100M, CC BY 4.0, same runtime as Phonon, ~6x real time on an M4 CPU.
- Supertonic 3: archived. Chatterbox, Qwen3-TTS: too heavy for the iPhone. Piper: robotic, GPL.
- No small model takes text as it streams in: sentence by sentence. No comparison against ElevenLabs exists.

Runtime:
- Small always-on models stay on wasm: for tiny models wasm beats WebGPU.
- ONNX Runtime Web's WebGPU builds crash on Safari 26 (WebKit bug 304810, huge wasm functions); its JSPI build needs Safari 27, untested there. transformers.js always loads the affected build.
- Recommendation: ONNX Runtime directly, the large models on WebGPU through JSPI, with own WebGPU kernels only for one model it runs badly.
- iOS limits: the tab is killed at about 1.5–2 GB; Safari's GPU process was seen killed near 300 MB on an iPhone 13.

Measured in real Safari 27.0.1 on the Mac (WebDriver, voice.senses.sh): WebGPU with shader-f16, maxBufferSize 2 GB, JSPI present, not cross-origin isolated.

## 2026-10-26: First measurements of the candidates in Safari

`just bench-models` in voice: Safari Technology Preview 27.0 on the Mac, driven through WebDriver, the page served from the server over the tailnet, cross-origin isolated. Each model through its makers' browser package, first load into an emptied browser, then from cache. Hearing on 8 German clips (Multilingual LibriSpeech) and 8 English (LibriSpeech test-clean), read speech.

- Moonshine Small Streaming, English (`@moonshine-ai/moonshine-wasm` 0.1.5): 165 MB, loads in 9 s, 0.2 s cached; WER 5.3%, 15x real time.
- Moonshine Small Streaming, German: no browser build. The package's catalog has small and medium streaming in English only; `moonshine-ai/moonshine-streaming-small-de` (MIT) is only safetensors for transformers. Made into the package's files with Moonshine's own export and quantization scripts, it runs: 144 MB, loads in 11 s, 0.2 s cached, 19x real time, but WER 21.9%. Unquantized in the browser it is no better (23.6%). The same checkpoint in Transformers, decoding each clip whole, gets 12.4%. So the loss is not the quantization, but likely how the package transcribes, not looked into yet: it returns a clip as separate lines, and adds words at their ends, such as "Ende von Abschnitt 1".
- Parakeet TDT 0.6B v3 (`parakeet.js` 1.4.4, ONNX Runtime Web 1.24.1): fails in every form. fp32 on WebGPU (2.4 GB) crashes the tab; fp16 on WebGPU (1.2 GB) fails with `bad_alloc`; int8 on wasm (650 MB) with "Load failed" once downloaded. The package passes the whole model through wasm memory.
- Phonon 31m, English (`phonon-tts` 0.4.0): 65 MB, loads in 5 s, 0.3 s cached. First audio 10–13 ms on the CPU (3 threads), 35–50 ms on WebGPU; about 15x real time on both.
- Phonon 40m German (gated, fetched with Luis's token and served by the bench): 75 MB, loads in 4.4 s, 0.2 s cached. First audio 11–22 ms on the CPU, about 50 ms on WebGPU; 13–14x real time.
- Pocket TTS German (`kyutai/pocket-tts-without-voice-cloning`, not gated, CC BY 4.0), through `phonon-tts`: Kyutai publishes no `config.json`, so the bench writes one, Pocket TTS English's from `phonon-tts`'s tests, which matches its `german.yaml`. It also drops two tensors only voice cloning uses, which `phonon-tts` sizes wrongly for this model. Kyutai's weights are bf16 only: 225 MB, loads in 11–13 s, first audio 25–53 ms, 7–8x real time on the CPU. Made into q8 with `phonon-tts`'s `quantize`: 135 MB, loads in 8 s, first audio 20–39 ms and 8–12x real time on the CPU, about 40 ms and 11–14x on WebGPU. A transcription of its audio reads back the sentences.
- The bench's earlier runs never emptied the browser: a first load after the first candidate of a run read the cache. Only Phonon's WebGPU loads came after another candidate, and none of their load times are quoted above. Measured again: Phonon 31m on WebGPU loads in 4–6 s, 40m German in 3.6 s, first audio unchanged.

## 2026-10-26: Moonshine loses accuracy to its voice detection, and ElevenLabs on the same clips

Moonshine's `transcribe()` cuts a clip into lines at the pauses its voice detection finds, and transcribes each line alone. That is what cost German its accuracy, and English too, not the export or the runtime: Moonshine's native library (Python `moonshine-voice` 0.1.5) with the same files gives the same 21.3%. Without the voice detection (`vad_threshold` 0, `vad_max_segment_duration` 30), a clip is one line; it then needs about a second of silence after it, or its last word is lost. Feeding the audio in 0.1 s chunks through a stream gives the same numbers as one call, so streaming costs nothing. Candidates `moonshine-small-{en,de}-whole`.

WER on the bench's clips (8 German from MLS, 8 English from LibriSpeech):

| | German | English |
|---|---|---|
| Moonshine Small, cut into lines (Safari) | 21.9% | 5.3% |
| Moonshine Small, whole (Safari) | 15.7% | 1.6% |
| Moonshine Small German, whole, unquantized (native) | 14.0% | |
| Moonshine Small German, float checkpoint in Transformers | 12.4% | |
| ElevenLabs Scribe v2 (batch API) | 10.1% | 1.6% |

Whole, it runs at 16–17x real time in Safari for German, 13–14x for English. English matches Scribe; German stays behind it.

FluidVoice's models: its default is Parakeet TDT v3, which fails in Safari (above); its Nemotron 3.5 ASR streaming (NVIDIA, 600M, German included, OpenMDW license) is the same size, so it likely fails the same way. FluidVoice is native.

## 2026-10-26: English on the iPhone

`just bench-models iphone` on Luis's iPhone over its cable (iOS 18.7, Safari 27.0.1): cross-origin isolated, WebGPU with shader-f16, max buffer 1 GB. Each candidate alone in the tab; hearing and speaking loaded together is not measured yet.

- Moonshine Small English, whole: 165 MB, first load 27 s, 0.6 s cached; WER 1.6%, as on the Mac; 6x real time.
- Phonon 31m English on the CPU (3 threads): 65 MB, loads in 6.4 s, 0.6 s cached; first audio 27–49 ms, about 6x real time.
- Phonon 31m English on WebGPU: loads in 8.6 s, 0.8 s cached; first audio 32–69 ms, 12–13x real time.

No tab was killed.

Hearing and speaking loaded together (`moonshine-small-en-whole+phonon-31m-en-…`, a page holding both, as voice does): 231 MB stored, first load 16–20 s, each as fast as alone, on the Mac and the iPhone. On the iPhone, with Phonon on WebGPU, the page crashes while loading when it is opened again right after the first page with both models, three times out of three; after 15 s on a blank page it loads in 1.2 s and runs. With Phonon on the CPU it reloads at once without a crash (1.2 s). So the memory of the page before is likely not freed yet, and a person reloading voice could hit this.

## 2026-10-27: local voice in the page

Built into voice (byoa-voice e49f478, live at voice.senses.sh): Moonshine Small Streaming English hears, whole and without its voice detection, with a second of silence after each segment; Phonon 31m English speaks, on the CPU, because of the reload crash with WebGPU.

- moonshine-wasm 0.1.5 is a threaded build: without cross-origin isolation it fails to load at all (`SharedArrayBuffer transfer requires self.crossOriginIsolated`), not on one thread. So the page now sends COOP and COEP. Everything it loads from another origin is fetched with CORS (ElevenLabs, the relay, the models), so nothing else changed. ONNX Runtime's turn and speaker models stay on one thread, as set in their workers.
- Its browser build refuses `compute_word_timestamps`, so there are no word times: each line counts as one word, timed by the line.
- Phonon gives no alignment, so each sentence is spoken on its own, and its characters are spread evenly over its audio once it is done.
- `just bench turns`, the five-turn scenario through Chromium's fake microphone: local (`ENGINE=local`) and ElevenLabs both send all five turns once, word for word, ending 1.0–1.7 s after the speech, the same for both. Moonshine wrote "Ok" where Scribe wrote "Okay". Phonon read each of the agent's answers. Moonshine's first load in the bench took about 10 s, before the microphone opens.
- Not measured yet: local voice in Safari on the Mac and the iPhone in the page itself, and whether Moonshine hears worse while Phonon speaks on the CPU at once.

## 2026-10-27: the iPhone test, memory and short sounds

Luis tried local voice on his iPhone in Safari (byoa-voice#20, #21, #22, traces and audio in `~/Desktop/voice-iphone-test` on lwirth-server).

- Memory: Moonshine and ONNX Runtime each create their shared memory with a 4 GiB maximum, Phonon with 2 GiB, and Safari reserves a shared memory's whole maximum up front (WebKit bug 255103, open since iOS 16.4); the iPhone ran out after a few. What each needs, measured in Chromium with `just bench`: Moonshine grows to about 830 MiB on a 30 s segment, its longest, and 607 MiB on short turns; the speaker model's ONNX Runtime to 93 MiB, turn detection's to 49 MiB. ONNX Runtime's 4 GiB is fixed in its build (`MAXIMUM_MEMORY` in `cmake/onnxruntime_webassembly.cmake`) and its glue ignores Emscripten's `wasmMemory`; Moonshine's glue takes it, through `moduleOptions.factory`. byoa-voice 89a9f2f gives Moonshine 1 GiB that way and ONNX Runtime 256 MiB through a patch of its glue, replacing the stopgap that capped every shared memory. Not yet tried on the iPhone.
- Replaying the iPhone's audio of the test (`just bench <wav>`) gives the same made-up sentences, so they come from the audio, not the device.
- Every made-up sentence came from a sound of 0.3–0.7 s while the agent was speaking, at -44 to -35 dBFS: leftovers of the agent's own voice that echo cancellation let through, so byoa-voice#22 is mostly byoa-voice#21. Their transcripts run at 28–70 characters per second of detected speech, Luis's real turns at 12–15. Moonshine's own guard against such loops, `max_tokens_per_second` (6.5), counts the whole audio it hears, which voice pads with a second of silence.
- The bench's turn ends vary with the server's load: 1.0–1.8 s after the speech on a quiet server, about 3 s for the same build while other work ran.

## 2026-10-27: the made-up sentences are echo the loudness check let through

- Every made-up sentence of the iPhone test is the agent's own words, misheard: "I'm not good at anything" for "I'll tell you if anything looks off", "That's not where he will run" for "that word for word", "I'm a bird" for "I got your words". Found by synthesizing the agent's replies with Phonon again and aligning them with the iPhone's audio.
- Within their own speech, all five were at -35.5 to -45 dBFS, under the -35 floor that holds while the speaker plays; Luis's speech on the iPhone peaked at -15 to -16. Two still counted, from two faults of the check: it took the loudest 0.1 s since the last segment, so earlier echo up to -33.6 made "I'm a bird" loud enough, and it read the floor as the segment ended, after the speaker had stopped, so "I'm not good at anything" met no floor. byoa-voice 3aa97e3 judges a segment by its own speech, each 0.1 s against the floor in force as it was heard.
- Comparing what the microphone hears with what the page played does not tell echo from Luis on sounds this short: on log-mel and on spectra, the correlation of the echo with the agent's audio (0.28–0.71 at its own place) is no higher than that of Luis's speech with audio it is not the echo of (95th percentile 0.57–0.67).
- Replaying the iPhone's audio with `just bench` keeps its words but not its levels: Chromium's microphone processing, automatic gain included, makes the echo up to 9 dB louder, so the bench can't check the floor on it.
