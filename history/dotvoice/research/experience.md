# The experience to aim for

What a good voice conversation feels like, as thresholds a run of the rig is measured against.
Where a number comes from outside, the source is named; the rest are targets set for this research.

## Priorities

Being cut off is worse than waiting:
it costs the user a repeated thought, where waiting costs a second.
So a threshold on cut-offs outranks every threshold on latency.

## Turn ends

- No cut-off inside a turn:
  A mid-thought pause shorter than the configured wait never ends the turn.
  A pause is mid-thought when the words so far are unfinished: a trailing conjunction, an open clause.
- No turn merged into the next:
  A finished turn followed by the next one after a few seconds stays two turns.
- A finished turn ends fast:
  End of speech to turn ended, under 0.5 s when the turn sounds finished.

## Response

- First audible word after the end of a finished turn:
  Under 1.5 s typical, under 2.5 s nearly always, with the real agent.
  The voice layer's own share (turn end, transcription, first sentence synthesized) under 0.7 s, measured with the fake agent.
  For scale: between people the mean gap is about 0.2 s (Stivers et al. 2009, PNAS),
  and a cascade of recognition, model and synthesis cannot reach it.
- Silence never feels like a failure:
  Work that takes longer is announced in a few words before it starts.

## Interruptions

- The user holds the floor:
  The voice pauses under 0.3 s after the user starts speaking.
- Noise does not take the floor:
  A cough leaves the agent's turn running, and its voice resumes within 0.5 s of the cough ending.
- A backchannel does not take the floor:
  "Mhm", "yeah", "okay" while the agent speaks let it continue.
- The agent knows what was heard:
  The heard text in the interruption marker matches what was played, to within a word.
- The agent's own voice never takes the floor:
  Its echo, with voice processing on, triggers no turn.

## Speech

- Replies are short, as `voice-prompt.md` asks.
- The first sentence is short, so the first audio comes early.

## Known gap between the rig and the user

- Kokoro speaks the user's side, and Parakeet recognizes Kokoro more easily than a human,
  so recognition looks better in the rig than it is.
- Kokoro's prosody at a staged pause is not a human's mid-thought prosody,
  so Smart Turn's verdicts on staged pauses are an approximation.
- The user speaks German too, and Kokoro has no German voice, so the rig speaks English only.
