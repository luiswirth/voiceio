"""Splits the response latency of real use into its parts, from a recording's
trace (`--record`): for each turn sent, from where its speech ended to the
first audio of the reply.

- end: from the speech's end (the last 10 ms frame within 20 dB of the
  turn's loudest, before the silence the listener marked) to the turn ended;
- commit: to its transcript;
- agent: to the reply's first text;
- speech: to the reply's first audio handed to the speaker.

usage: python3 research/latency.py <recording directory>...
"""

import json
import math
import os
import statistics
import subprocess
import sys

RATE = 16000
FRAME = RATE // 100


def decode(path):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", path, "-f", "s16le", "-ac", "1", "-ar", str(RATE), "-"],
        check=True,
        capture_output=True,
    ).stdout
    count = len(raw) // 2
    import array

    pcm = array.array("h")
    pcm.frombytes(raw[: 2 * count])
    return pcm


def levels(pcm, start, end):
    out = []
    for i in range(start, end, FRAME):
        chunk = pcm[i : i + FRAME]
        if not chunk:
            break
        out.append(10 * math.log10(sum(x * x for x in chunk) / len(chunk) / 32768**2 + 1e-12))
    return out


def speech_end(pcm, start, silence):
    """Seconds where the speech before `silence` ended, by frame level."""
    a = max(0, int(start * RATE))
    b = min(len(pcm), int((silence + 0.3) * RATE))
    lv = levels(pcm, a, b)
    if not lv:
        return silence
    peak = max(lv)
    last = max((i for i, x in enumerate(lv) if x > peak - 20), default=0)
    return (a + (last + 1) * FRAME) / RATE


rows = []
for directory in sys.argv[1:]:
    trace = [json.loads(line) for line in open(os.path.join(directory, "trace.jsonl"))]
    mics = [e for e in trace if e["event"] == "record.mic"]
    audio = {}
    for i, e in enumerate(trace):
        if e["event"] != "turn.end":
            continue
        mic = max((m for m in mics if m["t"] <= e["t"]), key=lambda m: m["t"], default=None)
        if mic is None:
            continue
        rest = trace[i + 1 :]
        transcript = next((f for f in rest[:60] if f["event"] == "transcript"), None)
        sent = next(
            (f for f in rest[:60] if f["event"] == "engine.sent" and f.get("type") in ("turn", "listening")),
            None,
        )
        if transcript is None or sent is None or sent.get("type") != "turn" or sent.get("doubt"):
            continue
        say = next((f for f in rest if f["event"] == "engine.received" and f["request"]["type"] == "say"), None)
        speaker = next((f for f in rest if f["event"] == "record.speaker"), None)
        if mic["file"] not in audio:
            audio[mic["file"]] = decode(os.path.join(directory, mic["file"]))
        # Live positions count from the stretch's start, as the file does.
        ended = mic["t"] + speech_end(audio[mic["file"]], e["start"], e["end"])
        row = {
            "reason": e["reason"],
            "end": e["t"] - ended,
            "commit": transcript["t"] - e["t"],
        }
        if say is not None:
            row["agent"] = say["t"] - transcript["t"]
            if speaker is not None and speaker["t"] >= say["t"]:
                row["speech"] = speaker["t"] - say["t"]
        rows.append(row)


def summary(name, values):
    values = sorted(values)
    if not values:
        return
    q = lambda f: values[min(len(values) - 1, int(f * len(values)))]
    print(f"{name:8} n {len(values):3}  median {statistics.median(values):5.2f}  p10 {q(0.1):5.2f}  p90 {q(0.9):5.2f}")


for reason in ("complete", "wait"):
    summary(f"end/{reason}"[:8] if reason == "wait" else "end", [r["end"] for r in rows if r["reason"] == reason])
for part in ("commit", "agent", "speech"):
    summary(part, [r[part] for r in rows if part in r])
