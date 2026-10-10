# dotvoice

A voice mode for any agent that speaks the Agent Client Protocol (ACP).
It is a thin layer: it hears the user, hands each turn to the agent, and speaks the reply.

## Architecture

- The voice layer drives the agent:
  The agent runs as a subprocess, given as the command after `--`,
  and dotvoice is its ACP client over stdin and stdout.
- One model holds the conversation:
  What the agent writes is what the user hears.
  There is no separate conversational model in front of it.
- Speech runs on the device:
  FluidAudio supplies voice activity detection (Silero), speech recognition (Parakeet)
  and speech synthesis (Kokoro), with models running in Core ML.
  Smart Turn, also in Core ML, decides when the user's turn is over.
- A turn ends when it sounds finished:
  At each pause, the turn detector judges the turn's audio so far.
  A turn it judges unfinished stays open through pauses, until a longer silence ends it.
- The user holds the floor:
  Speech pauses the agent's voice.
  A turn that transcribes to words interrupts the agent's turn,
  and the next prompt carries what the user heard of it.
  A turn that does not (a cough, a noise) lets the agent's voice continue.
- Replies are spoken sentence by sentence as they stream.

## Invariants

- Separation of concerns:
  Everything about the agent belongs to the agent and its harness:
  permissions, model, effort, tools.
  A permission request that still reaches dotvoice is declined.
  The exception is thinking, which dotvoice turns off:
  it delays the first spoken word.
- How to speak is the prompt's job:
  `voice-prompt.md` is appended to the agent's system prompt.
  The code does not rewrite what the agent says,
  beyond dropping markup that would be read aloud.
- Stdout carries only the conversation, stderr the status.

## Rehearsal

- The voice layer is measured on staged conversations, in real time:
  `dotvoice rehearse` plays a scenario from `scenarios/` through simulated audio ends,
  against a scripted fake agent unless an agent command is given.
  Each run leaves its trace and recording in `runs/`, which stays out of git;
  `dotvoice analyze` turns traces into a timeline and metrics.
- `research/` holds the experience the work aims for, and the log of what was tried.
