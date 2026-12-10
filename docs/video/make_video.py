"""Assembles the demo video from narration.json, its voice-over and frames.

    python docs/video/tts.py             # out/audio/<id>.wav (Gemini TTS)
    node docs/video/capture.mjs          # out/frames/{dashboard,history,fund,grants}.png
    python docs/video/terminal.py ...    # out/frames/dao-run.png (see README in this folder)
    python docs/video/make_video.py      # out/grantmilestones-demo.mp4

Each scene shows its frame with a slow push-in for as long as its narration
lasts (plus a short pause), fading in and out. Slides come from docs/pitch.pdf.
Needs ffmpeg and pypdfium2.
"""

import json
import subprocess
import wave
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "out"
FRAMES = OUT / "frames"
FPS = 30
LEAD, TAIL, FADE = 0.4, 0.6, 0.35

# Where each scene's push-in heads (centre x, y in the 1920x1080 frame) and how far.
FOCUS = {
    "shot:history": (960, 650, 1.30),
    "shot:dashboard": (960, 500, 1.06),
    "log:dao": (960, 540, 1.06),
}


def frame_for(visual: str) -> Path:
    kind, name = visual.split(":")
    if kind == "slide":
        return FRAMES / f"slide-{name}.png"
    if kind == "log":
        return FRAMES / f"{name}-run.png"
    return FRAMES / f"{name}.png"


def render_slides() -> None:
    import pypdfium2

    pdf = pypdfium2.PdfDocument(str(HERE.parent / "pitch.pdf"))
    for i in range(len(pdf)):
        pdf[i].render(scale=2).to_pil().convert("RGB").save(FRAMES / f"slide-{i + 1}.png")


def seconds(wav: Path) -> float:
    with wave.open(str(wav)) as w:
        return w.getnframes() / w.getframerate()


def scene(i: int, s: dict) -> Path:
    audio = OUT / "audio" / f"{s['id']}.wav"
    image = frame_for(s["visual"])
    length = LEAD + seconds(audio) + TAIL
    frames = round(length * FPS)
    cx, cy, zmax = FOCUS.get(s["visual"], (960, 540, 1.05))
    # Upscaled first so the slow zoom does not shimmer; the crop window moves
    # from the full frame to (cx, cy) as it zooms.
    zoom = f"1+({zmax}-1)*on/{frames}"
    p = f"(zoom-1)/{zmax - 1:.4f}"  # 0 → 1 over the scene
    vf = (
        f"scale=3840:2160,zoompan=z='{zoom}'"
        f":x='(iw/2-iw/zoom/2)*(1-{p})+({cx * 2}-iw/zoom/2)*{p}'"
        f":y='(ih/2-ih/zoom/2)*(1-{p})+({cy * 2}-ih/zoom/2)*{p}'"
        f":d={frames}:s=1920x1080:fps={FPS},"
        f"fade=t=in:st=0:d={FADE},fade=t=out:st={length - FADE:.3f}:d={FADE},format=yuv420p"
    )
    af = f"adelay={int(LEAD * 1000)},apad,atrim=0:{length:.3f},aresample=48000"
    target = OUT / "scenes" / f"{i:02d}.mp4"
    target.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-y", "-loglevel", "error",
            "-loop", "1", "-framerate", str(FPS), "-i", str(image),
            "-i", str(audio),
            "-vf", vf, "-af", af, "-t", f"{length:.3f}",
            "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-r", str(FPS),
            "-c:a", "aac", "-b:a", "192k", "-ac", "2",
            str(target),
        ],
        check=True,
    )
    print(f"{s['id']:14} {length:5.1f}s  {image.name}")
    return target


def main() -> None:
    FRAMES.mkdir(parents=True, exist_ok=True)
    render_slides()
    scenes = json.loads((HERE / "narration.json").read_text(encoding="utf-8"))
    parts = [scene(i, s) for i, s in enumerate(scenes)]
    listing = OUT / "scenes" / "list.txt"
    listing.write_text("".join(f"file '{p.as_posix()}'\n" for p in parts), encoding="utf-8")
    final = OUT / "grantmilestones-demo.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing),
         # Video as encoded; the voice brought to -14 LUFS, as video sites expect.
         "-c:v", "copy", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000",
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", str(final)],
        check=True,
    )
    print(f"wrote {final}")


if __name__ == "__main__":
    main()
