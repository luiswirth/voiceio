# Engine

An engine is a program that turns speech into text and text into speech for VoiceIO's local tier, on the agent's machine, so that the person's voice is heard and spoken where their agent runs, rather than by a service.
VoiceIO's server starts it as its child, `--engine <command>`, and talks with it over its stdin and stdout; the page reaches it through the server.
VoiceIO's own is one short file, `https://github.com/luiswirth/voiceio/blob/main/engine/engine.py`, with Parakeet and Kokoro; anyone may write another, with any models.

An engine only converts.
It decides nothing about turns, voices or interruptions, which stay with the page,
and keeps no state beyond its models and the stretches of speech still coming in.
It runs until its stdin ends.

## Messages

A message is one line of JSON with its field `type`, followed by `bytes` bytes of payload where it has that field.
A request has `n`, a number the server gives it; an answer names the request it answers with `of`.

From the engine:
- `status`, as `{"type":"status","text":"Fetching the models: 420 of 1010 MB."}`, which the engine may send before its offer:
  what it is doing, for the person to see while they wait. The latest one holds.
- `offer`, as `{"type":"offer","transcription":"parakeet-tdt-0.6b-v2-int8","synthesis":"kokoro-v1.0","voices":["af_heart","af_bella"],"source":"<url>"}`, once its models are loaded:
  what it converts with, the voices it speaks with, the first where a request names none, and where its code is.
- `transcript`, as `{"type":"transcript","of":3,"partial":false,"text":"Can you check the relay?","words":[{"text":"Can","start":0.12,"end":0.3}]}`:
  what was said in the stretch opened by request `of`, with each word's start and end in seconds into its audio.
  Before the stretch ended, the engine may answer with `"partial":true` and the words so far, each replacing the last.
- `speech`, as `{"type":"speech","of":4,"bytes":…}`, a WAV of 16-bit mono PCM at 24 kHz:
  the sentence of request `of`, spoken.
- `failed`, as `{"type":"failed","of":4,"error":"…"}`: a request it can't answer.

To the engine:
- `transcribe`, as `{"type":"transcribe","n":3,"bytes":…}`, a WAV of 16-bit mono PCM at 16 kHz:
  speech to transcribe: one stretch, from one pause to the next, after up to 2 s of the speech before it, which the page hears it in and drops the words of.
  The page sends a stretch as it is heard: the first request opens it, each later one goes on with its audio and has `of`, naming the first,
  and the last has `end`, where the stretch ends, in seconds into its audio. A stretch heard at once is one request with `end`.
- `synthesize`, as `{"type":"synthesize","n":4,"text":"Sure, I'll look into it.","voice":"af_bella"}`:
  one sentence to speak, in one of the voices offered, if it names one.

## Through the server

The page opens a WebSocket at the server's `api/engine`, and sends and gets the same messages there, each as one binary frame: its line of JSON, then its payload.
The server numbers each page's requests anew for the engine, and gives each answer back to the page that asked, under the page's number.
A page that joins later gets the latest offer, or status, at once; if the engine stops, every page gets `{"type":"gone","text":"…"}`, and the next page to join starts it again.
