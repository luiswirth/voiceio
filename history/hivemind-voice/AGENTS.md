# Hivemind voice

The speech processor behind Hivemind's voice, and the research on it.
Hivemind's design, section "Voice" (`project/design.md`), holds the decisions it serves.

## Architecture

- A pure speech processor:
  Audio in, transcripts and turn ends out; text in, audio out.
  It touches no audio device: the client owns the microphone and the speaker.
- It knows nothing of Hivemind:
  Hivemind uses it as a library, so that it can be researched in isolation, without a hive.
- Its models run locally, on the CPU.

## Research

- `research/` holds the experience the work aims for, and the log of what was tried.
- `scenarios/` holds the staged conversations it is measured on.
  Each run leaves its output in `runs/`, which stays out of git.
- Real use is recorded only where the user opts in, with the web program's `--record`:
  While the mic is on, the microphone's whole stream, silence included, and what the speaker played,
  as FLAC with the engine's trace, in the hive's state directory.
  Recordings never leave that machine: they stay out of git, the synced folders and the backups.
  Nothing deletes them.
