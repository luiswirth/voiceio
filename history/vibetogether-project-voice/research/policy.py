"""Weighs turn end policies on the pauses of real use (`research/pauses.ts`).

Each pause of the user's own speech (loudest 100 ms at -35 dBFS or more) is
labeled from the recording's trace:
- end: a reply started before the user spoke again, or none came and the user
  stayed silent;
- hold: the user spoke again within `wait`, before any reply, so ending the
  turn there would have cut them off;
- late: the user spoke again after `wait`, before any reply; every policy ends
  the turn there by `wait`, so it is left out.

A policy ends a turn at the first verdict whose silence reaches `settle` and
whose probability exceeds `confidence(silence)`, else at `wait`.

usage: python3 research/policy.py <pauses directory> <recordings directory>
"""

import json
import os
import statistics
import sys

pauses_dir, recordings = sys.argv[1:3]
WAIT = 3.0
FAINTEST = -35


def label_all():
    out = []
    for name in sorted(os.listdir(pauses_dir)):
        if not name.endswith(".jsonl"):
            continue
        session = name[: -len(".jsonl")]
        trace = [
            json.loads(line)
            for line in open(os.path.join(recordings, session, "trace.jsonl"))
        ]
        mic = {e["file"]: e["t"] for e in trace if e["event"] == "record.mic"}
        replies = [
            e["t"]
            for e in trace
            if e["event"] == "line.queued" and e.get("start") == 0
        ]
        for line in open(os.path.join(pauses_dir, name)):
            p = json.loads(line)
            if p["level"] < FAINTEST or p["file"] not in mic:
                continue
            at = mic[p["file"]]
            begin = at + p["silence"]
            resumed = None if p["resumed"] is None else at + p["resumed"]
            answered = any(
                begin < t and (resumed is None or t < resumed) for t in replies
            )
            gap = None if p["resumed"] is None else p["resumed"] - p["silence"]
            if answered or gap is None:
                label = "end"
            elif gap < WAIT:
                label = "hold"
            else:
                label = "late"
            p.update(session=session, label=label, gap=gap)
            out.append(p)
    return out


def ends_at(p, settle, confidence):
    for silence, probability in p["verdicts"]:
        if p["gap"] is not None and silence >= p["gap"]:
            return None
        if silence >= settle and probability > confidence(silence):
            return silence
    return None


def evaluate(pauses, settle, confidence):
    cut, latency = 0, []
    for p in pauses:
        at = ends_at(p, settle, confidence)
        if p["label"] == "hold" and at is not None:
            cut += 1
        if p["label"] == "end":
            latency.append(WAIT if at is None else at)
    waited = sum(1 for x in latency if x >= WAIT)
    return cut, statistics.median(latency), statistics.mean(latency), waited


if __name__ == "__main__":
    pauses = label_all()
    counts = {k: sum(1 for p in pauses if p["label"] == k) for k in ("end", "hold", "late")}
    print("pauses", counts)
    print("settle conf: cut-offs/holds, end latency median, mean, ended by wait/ends")
    for settle in (0.4, 0.5, 0.75):
        for conf in (0.95, 0.9, 0.85, 0.8, 0.7, 0.5):
            cut, med, mean, waited = evaluate(pauses, settle, lambda s, c=conf: c)
            print(
                f"{settle:4} {conf:4}: {cut}/{counts['hold']}, {med:.2f} s, {mean:.2f} s, {waited}/{counts['end']}"
            )
