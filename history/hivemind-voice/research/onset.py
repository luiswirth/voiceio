# Prints how soon the listener announces the user's speech after it starts:
# from each step's start to its first `vad.onset` or `vad.start`, as
# percentiles, and how many announcements were retracted.
#   python3 research/onset.py runs/<run> ...

import json, sys

delays, retracted = [], 0
for run in sys.argv[1:]:
    events = [json.loads(line) for line in open(run.rstrip("/") + "/trace.jsonl")]
    steps = [e for e in events if e["event"] == "user.step"]
    announced = [e["t"] for e in events if e["event"] in ("vad.onset", "vad.start")]
    retracted += sum(e["event"] == "vad.retracted" for e in events)
    for step in steps:
        first = next((t for t in announced if t >= step["from"] - 0.05), None)
        if first is not None and first < step["to"]:
            delays.append(first - step["from"])
delays.sort()
q = lambda p: delays[int(p * (len(delays) - 1))]
print(
    f"{len(delays)} steps: p10 {q(.1):.2f} s, median {q(.5):.2f} s, p90 {q(.9):.2f} s;"
    f" {retracted} retracted"
)
