#!/usr/bin/env python3
"""Генератор иконок «Коллаген» (PNG 32/128/256/512) через Pillow.

Запуск: python3 scripts/gen_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src-tauri" / "icons"
OUT.mkdir(parents=True, exist_ok=True)

S = 1024  # мастер-размер


def rounded_mask(size: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    d = ImageDraw.Draw(mask)
    d.rounded_rectangle((0, 0, size - 1, size - 1), radius=radius, fill=255)
    return mask


def vertical_gradient(size: int, top: tuple, bottom: tuple) -> Image.Image:
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        t = y / (size - 1)
        c = tuple(int(round(top[i] + (bottom[i] - top[i]) * t)) for i in range(3))
        for x in range(size):
            px[x, y] = c
    return img


def build_master() -> Image.Image:
    radius = int(S * 0.225)
    bg = vertical_gradient(S, (32, 32, 37), (15, 15, 18)).convert("RGBA")
    base = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    base.paste(bg, (0, 0), rounded_mask(S, radius))

    # Мягкое тёплое свечение в верхней левой части.
    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((-S * 0.15, -S * 0.25, S * 0.75, S * 0.65), fill=(242, 170, 120, 46))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.09))
    base.alpha_composite(Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), rounded_mask(S, radius)))

    cells = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    cd = ImageDraw.Draw(cells)

    # Лёгкие тени под ячейками, чтобы они «лежали» на графите.
    shadow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)

    def cell(box, rad, color, shadow_alpha=120):
        x0, y0, x1, y1 = box
        sd.rounded_rectangle((x0, y0 + S * 0.018, x1, y1 + S * 0.018), radius=rad, fill=(0, 0, 0, shadow_alpha))
        cd.rounded_rectangle(box, radius=rad, fill=color)

    # Композиция из четырёх «коллагеновых» ячеек.
    # 1. Крупная кремовая ячейка сверху слева (скруглённый квадрат).
    cell((150, 150, 560, 560), 112, (243, 235, 218, 255))
    # 2. Коралловая вертикальная ячейка справа сверху (капсула).
    cell((604, 150, 874, 500), 110, (240, 134, 104, 255))
    # 3. Лаймовая широкая ячейка снизу слева (капсула).
    cell((150, 604, 500, 874), 108, (201, 226, 102, 255))
    # 4. Тёплая песочная ячейка снизу справа.
    cell((544, 544, 874, 874), 132, (247, 196, 160, 255))

    # Внутренние блики: маленькие полупрозрачные «пузырьки» в ячейках.
    sheen = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    shd = ImageDraw.Draw(sheen)
    shd.ellipse((196, 190, 420, 380), fill=(255, 255, 255, 46))
    shd.ellipse((640, 190, 760, 300), fill=(255, 255, 255, 40))
    shd.ellipse((196, 646, 330, 750), fill=(255, 255, 255, 44))
    shd.ellipse((600, 604, 740, 700), fill=(255, 255, 255, 44))

    # Маска, чтобы блики не выходили за пределы ячеек (грубо — по тем же боксам).
    sheen_mask = Image.new("L", (S, S), 0)
    smd = ImageDraw.Draw(sheen_mask)
    smd.rounded_rectangle((150, 150, 560, 560), radius=112, fill=150)
    smd.rounded_rectangle((604, 150, 874, 500), radius=110, fill=120)
    smd.rounded_rectangle((150, 604, 500, 874), radius=108, fill=140)
    smd.rounded_rectangle((544, 544, 874, 874), radius=132, fill=140)
    from PIL import ImageChops

    sheen.putalpha(ImageChops.multiply(sheen.getchannel("A"), sheen_mask))

    shadow = shadow.filter(ImageFilter.GaussianBlur(S * 0.024))
    base.alpha_composite(shadow)
    base.alpha_composite(cells)
    base.alpha_composite(sheen)

    # Тонкая светлая обводка по контуру иконки.
    border = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    bd = ImageDraw.Draw(border)
    bd.rounded_rectangle((3, 3, S - 4, S - 4), radius=radius, outline=(255, 255, 255, 26), width=6)
    base.alpha_composite(border)
    return base


def main() -> None:
    master = build_master()
    sizes = {
        "32x32.png": 32,
        "128x128.png": 128,
        "128x128@2x.png": 256,
        "icon.png": 512,
    }
    for name, size in sizes.items():
        img = master.resize((size, size), Image.LANCZOS)
        out = OUT / name
        img.save(out, format="PNG", optimize=True)
        print(f"{out.relative_to(ROOT)}: {size}x{size}, {out.stat().st_size} bytes")
    master.save(OUT / "icon-1024.png", format="PNG", optimize=True)


if __name__ == "__main__":
    main()
