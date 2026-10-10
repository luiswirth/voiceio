# Fetches human English turns from Smart Turn's test set, labeled finished
# or unfinished, into runs/human-clips, for `dotvoice judge`.
#   nix shell nixpkgs#uv -c uv run --with pyarrow --with fsspec --with aiohttp \
#     --with requests python research/fetch-human-clips.py [per label]

import collections, os, sys
import fsspec, pyarrow.parquet as pq

url = "https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3.2-test/resolve/main/data/train-0000{}-of-00010.parquet"
out = "runs/human-clips"
os.makedirs(out, exist_ok=True)
want = int(sys.argv[1]) if len(sys.argv) > 1 else 150
counts = collections.Counter()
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
            if counts[label] >= want:
                continue
            counts[label] += 1
            name = f"{'complete' if label else 'incomplete'}-{rows[i]['id']}"
            ext = os.path.splitext(audio[i - start].get("path") or "x.wav")[1] or ".wav"
            with open(os.path.join(out, name + ext), "wb") as w:
                w.write(audio[i - start]["bytes"])
        print(counts, flush=True)
        if all(counts[b] >= want for b in (True, False)):
            sys.exit(0)
