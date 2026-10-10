# Replays a trace recorded with the turn detector never ending a turn
# (`--confidence 1`), whose verdicts cover every chunk of every pause,
# against end-of-turn policies: a threshold the probability must pass,
# falling as the pause grows. Prints, per policy, the cut-offs on finished
# and unfinished turns and the median end latency of finished ones.
#   python3 research/patience.py runs/<run>/trace.jsonl [held-out fraction]

import json, sys

events = [json.loads(line) for line in open(sys.argv[1])]
origin = next(e["t"] for e in events if e["event"] == "audio.start")
steps = [e for e in events if e["event"] == "user.step"]

# Each pause: the step it falls in, whether it is the step's final one,
# and its verdicts as (silence, probability).
pauses, current = [], None
for e in events:
    if e["event"] == "vad.end":
        at = origin + e["audio"]
        step = next((s for s in steps if s["from"] - 0.3 <= at <= s["to"] + 0.5), None)
        current = {"step": step, "at": at, "verdicts": []}
        pauses.append(current)
    elif e["event"] == "turn.verdict" and current is not None:
        current["verdicts"].append((e["silence"], e["probability"], e["t"]))
    elif e["event"] == "vad.start":
        current = None
pauses = [p for p in pauses if p["step"] is not None and p["verdicts"]]
for p in pauses:
    p["final"] = p["at"] >= p["step"]["to"] - 0.3

held = float(sys.argv[2]) if len(sys.argv) > 2 else 0
ids = sorted({p["step"]["step"] for p in pauses})
# Every tenth step in each tenth's first `held` part is held out.
out = {i for n, i in enumerate(ids) if n % 10 < round(held * 10)}
sets = {"fit": set(ids) - out, "held-out": out} if held else {"all": set(ids)}


def evaluate(policy, chosen):
    finished_cut, unfinished_cut, latencies, finished, unfinished = 0, 0, [], set(), set()
    for step in [s for s in steps if s["step"] in chosen]:
        mine = [p for p in pauses if p["step"] is step]
        kind = step["kind"]
        (finished if kind == "turn" else unfinished).add(step["step"])
        ended = None
        for p in mine:
            for silence, probability, t in p["verdicts"]:
                if probability > policy(silence):
                    ended = (p, t)
                    break
            if ended:
                break
        if ended is None:
            if kind == "turn":
                latencies.append(3.0 + 0.5)  # ended by the wait
            continue
        p, t = ended
        if not p["final"]:
            if kind == "turn":
                finished_cut += 1
            else:
                unfinished_cut += 1
        elif kind == "unfinished":
            unfinished_cut += 1
        else:
            latencies.append(t - step["to"])
    latencies.sort()
    median = latencies[len(latencies) // 2] if latencies else float("nan")
    mean = sum(latencies) / len(latencies) if latencies else float("nan")
    return f"finished cut {finished_cut}/{len(finished)}, unfinished cut {unfinished_cut}/{len(unfinished)}, end latency median {median:.2f} mean {mean:.2f}"


def schedule(points):
    """A threshold falling stepwise: points are (silence from, threshold)."""
    def policy(silence):
        threshold = 2.0
        for start, value in points:
            if silence >= start:
                threshold = value
        return threshold
    return policy


policies = {"now: 0.5 at the first verdict only": None}
for wait in (0.25, 0.5, 0.6, 0.75, 1.0):
    for threshold in (0.5, 0.8, 0.9, 0.95):
        policies[f"from {wait} s of silence, above {threshold}"] = schedule([(wait, threshold)])
for early in (0.98, 0.99, 0.995):
    for late in (0.9, 0.95):
        policies[f"from 0.5 s above {early}, from 0.75 s above {late}"] = schedule([(0.5, early), (0.75, late)])
        policies[f"from 0.25 s above {early}, from 0.75 s above {late}"] = schedule([(0.25, early), (0.75, late)])


for name, chosen in sets.items():
    print(f"== {name}")
    for label, policy in policies.items():
        if policy is None:
            # The verdict at each pause's first chunk only.
            saved = [p["verdicts"] for p in pauses]
            for p in pauses:
                p["verdicts"] = p["verdicts"][:1]
            print(f"{label:42} {evaluate(schedule([(0, 0.5)]), chosen)}")
            for p, v in zip(pauses, saved):
                p["verdicts"] = v
        else:
            print(f"{label:42} {evaluate(policy, chosen)}")
