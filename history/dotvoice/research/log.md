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
