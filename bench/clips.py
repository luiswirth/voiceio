# /// script
# requires-python = ">=3.12"
# dependencies = ["pyarrow==22.0.0", "fsspec==2025.10.0", "aiohttp==3.13.2", "requests==2.32.5"]
# ///
"""Fetches real people's turns from Pipecat's Smart Turn test set,
https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3.2-test (CC BY 4.0),
labeled finished or unfinished, as 16 kHz mono WAVs into bench/.cache/clips,
for `just turns`. English and not synthetic only, and only clips with silence
around their speech.

    uv run bench/clips.py [per label, 150 by default]
"""

import collections, io, json, os, subprocess, sys
import fsspec, pyarrow.parquet as pq

URL = "https://huggingface.co/datasets/pipecat-ai/smart-turn-data-v3.2-test/resolve/main/data/train-{:05}-of-00010.parquet"
OUT = os.path.join(os.path.dirname(__file__), ".cache", "clips")
want = int(sys.argv[1]) if len(sys.argv) > 1 else 150
os.makedirs(OUT, exist_ok=True)
counts, labels = collections.Counter(), {}


def wav(data):
    """The clip as 16-bit mono PCM at 16 kHz, in a WAV, by ffmpeg."""
    return subprocess.run(["ffmpeg", "-loglevel", "error", "-i", "pipe:", "-ac", "1", "-ar", "16000",
                           "-f", "wav", "pipe:"], input=data, capture_output=True, check=True).stdout


def quiet_edges(pcm):
    """Whether the clip starts and ends quieter than its loudest 10 ms by far,
    so that where its speech ends is in it."""
    import array
    s = array.array("h", pcm[44:])
    frames = [s[i:i + 160] for i in range(0, len(s) - 160, 160)]
    level = [max(abs(x) for x in f) for f in frames]
    return len(level) > 20 and max(level[-5:]) < 0.1 * max(level)


done = lambda: all(counts[b] >= want for b in (True, False))
for shard in range(10):
    f = pq.ParquetFile(fsspec.open(URL.format(shard), "rb", block_size=1 << 20).open())
    rows = f.read(columns=["id", "language", "synthetic", "endpoint_bool"]).to_pylist()
    start = 0
    for group in range(f.num_row_groups):
        n = f.metadata.row_group(group).num_rows
        picks = [i for i in range(start, start + n) if rows[i]["language"] == "eng"
                 and not rows[i]["synthetic"] and counts[rows[i]["endpoint_bool"]] < want]
        if picks:
            audio = f.read_row_group(group, columns=["audio"]).column("audio").to_pylist()
            for i in picks:
                label = rows[i]["endpoint_bool"]
                if counts[label] >= want:
                    continue
                pcm = wav(audio[i - start]["bytes"])
                if not quiet_edges(pcm):
                    continue
                counts[label] += 1
                name = f"{rows[i]['id']}.wav"
                with open(os.path.join(OUT, name), "wb") as out:
                    out.write(pcm)
                labels[name] = "finished" if label else "unfinished"
            print(dict(counts), flush=True)
        start += n
        if done():
            break
    if done():
        break

with open(os.path.join(OUT, "labels.json"), "w") as out:
    json.dump(labels, out, indent=1)
