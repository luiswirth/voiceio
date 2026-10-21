# Fetches human English turns from Smart Turn's test set, labeled finished
# or unfinished, into runs/human-clips, for `research/clips.ts`.
#   nix shell nixpkgs#uv -c uv run --with pyarrow --with numpy --with soundfile \
#     python research/fetch-human-clips.py [per label]

import collections, os, sys
import io
import subprocess
import numpy as np, pyarrow.parquet as pq, soundfile as sf

url = "https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3.2-test/resolve/main/data/train-0000{}-of-00010.parquet"
out = "runs/human-clips"
shards = "runs/smart-turn-test"
os.makedirs(out, exist_ok=True)
want = int(sys.argv[1]) if len(sys.argv) > 1 else 150
counts = collections.Counter()


def shard_file(shard):
    """The shard, downloaded once."""
    path = os.path.join(shards, f"train-0000{shard}-of-00010.parquet")
    if not os.path.exists(path):
        os.makedirs(shards, exist_ok=True)
        subprocess.run(["curl", "-sfL", "-o", path + ".part", url.format(shard)], check=True)
        os.rename(path + ".part", path)
    return path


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
    f = pq.ParquetFile(shard_file(shard))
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

