"""Voice-over for the demo video: one WAV per scene of narration.json.

    python docs/video/tts.py [scene-id ...]

Uses Gemini TTS (model gemini-3.8-flash-tts) with the key in GEMINI_API_KEY.
Writes docs/video/out/audio/<id>.wav (24 kHz mono). Existing clips are kept
unless their ids are given.
"""

import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "out" / "audio"
MODEL = "gemini-3.8-flash-tts"
VOICE = os.environ.get("TTS_VOICE", "Charon")
# A spoken-style instruction before the text gets read aloud by this model, so
# the text goes alone unless TTS_DIRECTION is set.
DIRECTION = os.environ.get("TTS_DIRECTION", "")


def speak(text: str) -> bytes:
    body = {
        "contents": [{"parts": [{"text": f"{DIRECTION}\n\n{text}" if DIRECTION else text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": VOICE}}},
        },
    }
    request = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent",
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json", "x-goog-api-key": os.environ["GEMINI_API_KEY"]},
    )
    for attempt in range(5):
        try:
            with urllib.request.urlopen(request, timeout=180) as response:
                answer = json.load(response)
            part = answer["candidates"][0]["content"]["parts"][0]["inlineData"]
            return base64.b64decode(part["data"])
        except (urllib.error.URLError, KeyError, IndexError) as err:
            if attempt == 4:
                raise
            print(f"  retry after {err}")
            time.sleep(5 * (attempt + 1))
    raise RuntimeError("unreachable")


def main() -> None:
    scenes = json.loads((HERE / "narration.json").read_text(encoding="utf-8"))
    only = set(sys.argv[1:])
    OUT.mkdir(parents=True, exist_ok=True)
    for scene in scenes:
        path = OUT / f"{scene['id']}.wav"
        if (only and scene["id"] not in only) or (not only and path.exists()):
            continue
        pcm = speak(scene["text"])
        with wave.open(str(path), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(24000)
            w.writeframes(pcm)
        print(f"{scene['id']}: {len(pcm) / 48000:.1f}s")


if __name__ == "__main__":
    main()
