"""A terminal-style frame of a live demo run, for the video.

    python docs/video/terminal.py <log> <name> "<command line>" "<subtitle>"

Reads the run's output (off-chain/.demo-logs/<run>.log, written by the demo
scripts), keeps its step lines and draws them at 1920x1080, transaction
hashes shortened. Writes docs/video/out/frames/<name>.png.
"""

import re
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
W, H = 1920, 1080
BG, PANEL, TEXT, MUTED, ACCENT, OK = "#0d1117", "#151b23", "#e6edf3", "#8b98a7", "#4f8cff", "#3fb68b"
FONT = "C:/Windows/Fonts/consola.ttf"
BOLD = "C:/Windows/Fonts/consolab.ttf"


def font(path: str, size: int):
    try:
        return ImageFont.truetype(path, size)
    except OSError:
        return ImageFont.truetype("DejaVuSansMono.ttf", size)


def steps(log: Path) -> list[tuple[str, str]]:
    rows = []
    for line in log.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^(.*?)\s+([0-9a-f]{64})$", line)
        if m and not line.startswith(" "):
            rows.append((m.group(1).strip(), m.group(2)))
        elif line.startswith(("waiting", "Grant ")):
            rows.append((line.strip(), ""))
    return rows


def main() -> None:
    log, name, command, subtitle = Path(sys.argv[1]), sys.argv[2], sys.argv[3], sys.argv[4]
    img = Image.new("RGB", (W, H), BG)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((80, 70, W - 80, H - 70), radius=18, fill=PANEL, outline="#2a3441", width=2)
    for i, c in enumerate(("#f06a6a", "#e3b341", OK)):
        d.ellipse((112 + i * 30, 98, 130 + i * 30, 116), fill=c)
    d.text((220, 94), subtitle, font=font(FONT, 24), fill=MUTED)
    y = 160
    d.text((120, y), "$ ", font=font(BOLD, 30), fill=OK)
    d.text((160, y), command, font=font(BOLD, 30), fill=TEXT)
    y += 62
    body = font(FONT, 27)
    rows = [r for r in steps(log) if not r[0].startswith("fund demo wallet")]
    for label, tx in rows:
        if label.startswith("Grant "):
            gid = re.search(r"Grant ([0-9a-f]+)", label)
            text = label.replace(gid.group(1), gid.group(1)[:10] + "…") if gid else label
            y += 12
            d.text((120, y), text, font=font(BOLD, 27), fill=OK)
            y += 40
            continue
        colour = MUTED if label.startswith("waiting") else TEXT
        d.text((120, y), label, font=body, fill=colour)
        if tx:
            d.text((1340, y), f"{tx[:10]}…{tx[-6:]}", font=body, fill=ACCENT)
        y += 40
    out = HERE / "out" / "frames" / f"{name}.png"
    img.save(out)
    print(out.name, len(rows), "lines")


if __name__ == "__main__":
    main()
