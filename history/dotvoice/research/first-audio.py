# Prints, per run, the steps from the prompt to the first audible word:
# the agent's first chunk, the first line's synthesis, and its length.
#   python3 research/first-audio.py runs/<run> ...

import json, sys

for run in sys.argv[1:]:
    events = [json.loads(line) for line in open(run.rstrip("/") + "/trace.jsonl")]
    first = lambda name: next((e for e in events if e["event"] == name), None)
    prompt, chunk, voice = first("prompt.sent"), first("agent.first_chunk"), first("voice.start")
    line = first("line.synthesized")
    if not (prompt and chunk and voice and line):
        print(run, "incomplete")
        continue
    print(
        f"{run.rstrip('/').split('/')[-1]}: prompt to chunk {chunk['t'] - prompt['t']:.2f} s,"
        f" chunk to voice {voice['t'] - chunk['t']:.2f} s, synthesis {line['took']:.2f} s,"
        f" first line {line['seconds']:.2f} s of audio"
    )
