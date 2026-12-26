"""Writes down what is said in a recording. Started by src/media/open-media.ts.

Usage: transcribe.py <model> <file.wav>

Writes one line of JSON: {"speech": [{"seconds": 0.0, "text": "Hello."}, ...]}
"""

import json
import os
import sys

# Libraries may print something. Only our answer may go to standard output.
answer_out = os.fdopen(os.dup(1), "w", encoding="utf-8")
os.dup2(2, 1)
model_name, file = sys.argv[1:]

from mlx_audio.stt.utils import load_model  # noqa: E402

result = load_model(model_name).generate(file)
parts = [
    {"seconds": part["start"], "text": part["text"].strip()}
    for part in result.segments or []
    # In silence, these models tend to invent words.
    if part.get("no_speech_prob", 0) < 0.6 and part["text"].strip()
]
answer_out.write(json.dumps({"speech": parts}) + "\n")
answer_out.flush()
os._exit(0)  # skip the slow cleanup
