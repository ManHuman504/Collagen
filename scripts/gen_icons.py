#!/usr/bin/env python3
"""Regenerates app icons from the master 1024px logo (src-tauri/icons/icon-1024.png).

Source artwork: user-provided «Group 36(1).png» (squared, rounded corners, transparent outside).
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MASTER = ROOT / "src-tauri" / "icons" / "icon-1024.png"

TARGETS = [
    (ROOT / "src-tauri/icons/icon.png", 512),
    (ROOT / "src-tauri/icons/128x128@2x.png", 256),
    (ROOT / "src-tauri/icons/128x128.png", 128),
    (ROOT / "src-tauri/icons/32x32.png", 32),
    (ROOT / "src/assets/logo.png", 256),
    (ROOT / "public/favicon.png", 64),
    (ROOT / "analytics/public/logo.png", 256),
]


def main() -> None:
    src = Image.open(MASTER).convert("RGBA")
    for path, size in TARGETS:
        path.parent.mkdir(parents=True, exist_ok=True)
        src.resize((size, size), Image.LANCZOS).save(path, optimize=True)
        print(f"{path.relative_to(ROOT)} — {size}px")


if __name__ == "__main__":
    main()
