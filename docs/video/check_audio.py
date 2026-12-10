"""Transcribe each voice-over clip and compare it with its script line.

    python docs/video/check_audio.py [scene-id ...]

A check for the TTS output (extra words, cut-offs), using a Gemini text model
with the key in GEMINI_API_KEY. Prints the transcript of each clip and the
words that differ from narration.json.
"""

import base64
import difflib
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
MODEL = "gemini-3.5-flash"


def transcribe(path: Path) -> str:
    body = {
        "contents": [{"parts": [
            {"inlineData": {"mimeType": "audio/wav", "data": base64.b64encode(path.read_bytes()).decode()}},
            {"text": "Transcribe this audio exactly, word for word. Output only the transcript."},
        ]}],
    }
    request = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json", "x-goog-api-key": os.environ["GEMINI_API_KEY"]},
    )
    with urllib.request.urlopen(request, timeout=180) as response:
        answer = json.load(response)
    return "".join(p.get("text", "") for p in answer["candidates"][0]["content"]["parts"]).strip()


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower().replace("-", " "))


def main() -> None:
    only = set(sys.argv[1:])
    for scene in json.loads((HERE / "narration.json").read_text(encoding="utf-8")):
        path = HERE / "out" / "audio" / f"{scene['id']}.wav"
        if (only and scene["id"] not in only) or not path.exists():
            continue
        heard = transcribe(path)
        diff = [d for d in difflib.ndiff(words(scene["text"]), words(heard)) if d[0] in "+-"]
        print(f"{scene['id']}: {'OK' if not diff else 'DIFF ' + ' '.join(diff)}")
        if diff:
            print(f"  heard: {heard}")


if __name__ == "__main__":
    main()
