# The experience to aim for

What a good voice conversation feels like: Luis's thoughts on its UX, and thresholds to measure it against.
Where a number comes from outside, the source is named; the rest are targets set by the research of voice's predecessors, in `research`.

## Luis's thoughts

- An optimally running voice mode is low-key priority number one for any Hivemind redesign on Vibe Together.
- Voice works as a presentation: the agent speaks, and shows slides in its harness's UI.
  Attention is on what is said, and the slide is to skim while listening:
  headings and keywords only, never full sentences, which Luis can't read while listening.
  Adopted for Luis's own workflow, and maybe for voice in general.
- The switch for ending turns automatically must read as a setting:
  an enter-key icon reads as the button that sends.
- Waiting too short for the turn to end is bad: it stops recording too soon.
- The UI is sophisticated and dynamic, changing in a cool way without getting too crazy:
  maximalist visually, minimal in implementation complexity.
  The pill and the auto and manual buttons can be better,
  and one line running through it, the left side the person's voice and the right the agent's, looks odd.
  It has every capability one needs.
- The page is mostly open in the background, showing the speech the person is saying:
  anything that makes it a chat again is redundant, since the harness is still the chat.
- Voice has sound design, as part of its UX with the UI:
  the agent doesn't stay quiet, but what it does is heard as small notification sounds that go with the events,
  and so is whatever else voice does that sensibly makes a sound, such as pressing buttons, or a participant joining or leaving.
  The person is never overwhelmed by sounds, but is informed of what is happening,
  so that voice always seems responsive, even while nothing is said:
  agents take a while to respond, and being kept in the loop is reassuring.
  An agent designs it autonomously.
- The person is as aware of their situation as an agent is kept of its own:
  whatever is important to them reaches them naturally through the UX, never overwhelming, always empowering.
  Who is present, and joining and leaving, are clean and apparent, such as being left alone once the agent leaves.
- The modes are as consistent as possible: text, Send, Delete and listening look and work the same in each, principled rather than random around the bar.
- A button does only what it says: clicking "copy prompt" to jump to a new page is unintuitive, Luis (2026-10-31).
- The person's words show while they speak, as soon as possible, Luis (2026-10-31): "really my words should arrive and be visible to me as soon as possible".
  For now the page shows no text of the person's words, Luis's decision (2026-11-05), in voice's design.
- With auto-send on, the person still sees what was understood, greyed out, so they can check it: that builds trust (Tristan's feedback, Luis's agreement, 2026-10-31).
  For now the page shows no text of the person's words, Luis's decision (2026-11-05), in voice's design.
- Barge-in must not be too sensitive:
  as the person starts talking, the agent's voice first gets quieter, and stops only once they have spoken long enough.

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

- Replies are short.
- The first sentence is short, so the first audio comes early.
