# Fetches human English turns from Smart Turn's test set, labeled finished
# or unfinished, into runs/human-clips, for `dotvoice judge`.
#   nix shell nixpkgs#uv -c uv run --with pyarrow --with fsspec --with aiohttp \
#     --with requests --with numpy --with soundfile \
#     python research/fetch-human-clips.py [per label]

import collections, os, sys
import io
import fsspec, numpy as np, pyarrow.parquet as pq, soundfile as sf

url = "https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3.2-test/resolve/main/data/train-0000{}-of-00010.parquet"
out = "runs/human-clips"
os.makedirs(out, exist_ok=True)
want = int(sys.argv[1]) if len(sys.argv) > 1 else 150
counts = collections.Counter()


def clean(data):
    """Whether the clip has silence around its speech, so that where the
    speech starts and ends can be read off its level."""
    samples, rate = sf.read(io.BytesIO(data))
    if samples.ndim > 1:
        samples = samples[:, 0]
    frame = rate // 100
    levels = np.sqrt([np.mean(samples[i:i + frame] ** 2) for i in range(0, len(samples) - frame, frame)])
    return len(levels) > 0 and np.percentile(levels, 10) < 0.01 * levels.max()
for shard in range(10):
    f = pq.ParquetFile(fsspec.open(url.format(shard), "rb", block_size=1 << 20).open())
    meta = f.read(columns=["id", "language", "synthetic", "endpoint_bool", "midfiller", "endfiller", "dataset"])
    print("shard", shard, "languages", collections.Counter(meta.column("language").to_pylist()).most_common(4),
          "synthetic", collections.Counter(meta.column("synthetic").to_pylist()), flush=True)
    rows = meta.to_pylist()
    for group in range(f.num_row_groups):
        start = sum(f.metadata.row_group(g).num_rows for g in range(group))
        n = f.metadata.row_group(group).num_rows
        picks = [i for i in range(start, start + n)
                 if rows[i]["language"] == "eng" and not rows[i]["synthetic"]
                 and counts[rows[i]["endpoint_bool"]] < want]
        if not picks:
            continue
        audio = f.read_row_group(group, columns=["audio"]).column("audio").to_pylist()
        for i in picks:
            label = rows[i]["endpoint_bool"]
            if counts[label] >= want or not clean(audio[i - start]["bytes"]):
                continue
            counts[label] += 1
            name = f"{'complete' if label else 'incomplete'}-{rows[i]['id']}"
            ext = os.path.splitext(audio[i - start].get("path") or "x.wav")[1] or ".wav"
            with open(os.path.join(out, name + ext), "wb") as w:
                w.write(audio[i - start]["bytes"])
        print(counts, flush=True)
        if all(counts[b] >= want for b in (True, False)):
            break
    if all(counts[b] >= want for b in (True, False)):
        break

# Scenarios that play the clips as the user's turns, all of them, and a
# sample of ten per label for real time.
import json
clips = sorted(c for c in os.listdir(out) if not c.endswith(".json"))
def scenario(names):
    steps = [{"recording": n, "finished": n.startswith("complete"), "delay": 5} for n in names]
    return '{\n  "timeout": 3600,\n  "steps": [\n' + ",\n".join("    " + json.dumps(s) for s in steps) + "\n  ]\n}\n"
open(os.path.join(out, "all.json"), "w").write(scenario(clips))
sample = [c for c in clips if c.startswith("complete")][:10] + [c for c in clips if c.startswith("incomplete")][:10]
open(os.path.join(out, "sample.json"), "w").write(scenario(sorted(sample, key=lambda c: c.split("-", 1)[1])))
