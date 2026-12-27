#!/usr/bin/env python3
"""Regenerates app icons and header logo rasters from the master 1024px logo.

Master: src-tauri/icons/icon-1024.png (from the user-provided «Group 36(1).png»,
already squared and rounded with transparent corners).
"""
from pathlib import Path
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
MASTER = ROOT / "src-tauri" / "icons" / "icon-1024.png"

# (relative path, size, sharpen)
TARGETS = [
    ("src-tauri/icons/icon.png", 512, False),
    ("src-tauri/icons/128x128@2x.png", 256, False),
    ("src-tauri/icons/128x128.png", 128, False),
    ("src-tauri/icons/32x32.png", 32, False),
    ("src/assets/logo.png", 256, False),
    ("src/assets/logo-256.png", 256, False),
    ("src/assets/logo-128.png", 128, False),
    ("src/assets/logo-64.png", 64, True),
    ("src/assets/logo-32.png", 32, True),
    ("public/favicon.png", 64, False),
    ("analytics/public/logo.png", 256, False),
]


def main() -> None:
    src = Image.open(MASTER).convert("RGBA")
    for rel, size, sharpen in TARGETS:
        path = ROOT / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        out = src.resize((size, size), Image.LANCZOS)
        if sharpen:
            out = out.filter(ImageFilter.UnsharpMask(radius=0.8, percent=70, threshold=2))
        out.save(path, optimize=True)
        print(f"{rel} — {size}px")


if __name__ == "__main__":
    main()
