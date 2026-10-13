# Hivemind voice

The speech processor behind Hivemind's voice, and the research on it.
Hivemind's design, section "Voice" (`project/design.md`), holds the decisions it serves.

## Architecture

- A pure speech processor:
  Audio in, transcripts and turn ends out; text in, audio out.
  It touches no audio device: the client owns the microphone and the speaker.
- It knows nothing of Hivemind:
  Hivemind uses it as a library, so that it can be researched in isolation, without a hive.
- It hears and speaks with ElevenLabs, and no local model does the same, so that it stays lean:
  Scribe v2 Realtime hears, Eleven v4 Turbo speaks, and there is no fallback.
  Only voice activity and turn detection run locally, on the CPU,
  since they decide when a transcript is committed and when the user cuts in.
- While listening, it streams the whole microphone to Scribe, silence included,
  so that words, which cutting in waits for, come soon after the user starts.
- Tests spend nothing: they fake the models, and reach no ElevenLabs server.

## Research

- `research/` holds the experience the work aims for, the log of what was tried, and the replay of recordings, which spends Scribe credits.
- Real use is recorded only where the user opts in, with the web program's `--record`:
  While the mic is on, the microphone's whole stream, silence included, and what the speaker played,
  as FLAC with the engine's trace, in the hive's state directory.
  Recordings never leave that machine: they stay out of git, the synced folders and the backups.
  Nothing deletes them.
