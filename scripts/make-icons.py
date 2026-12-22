#!/usr/bin/env python3
"""Regenerate docs/icons/ (needs Pillow): /usr/bin/python3 scripts/make-icons.py"""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "docs" / "icons"
S = 2048  # draw large, downsample for smooth edges


def draw(scale):
    im = Image.new("RGB", (S, S), "#111114")
    d = ImageDraw.Draw(im)
    c = S / 2

    def bar(x0, x1, h, color, r):
        d.rounded_rectangle([c + x0 * scale * S, c - h * scale * S / 2,
                             c + x1 * scale * S, c + h * scale * S / 2],
                            radius=r * scale * S, fill=color)

    bar(-.44, .44, .045, "#d9d9de", .02)
    for s in (-1, 1):
        for a, b, h, col in ((.13, .215, .62, "#e5352b"), (.23, .30, .48, "#f7c325"),
                             (.315, .37, .33, "#2fb457")):
            x0, x1 = sorted((a * s, b * s))
            bar(x0, x1, h, col, .024)
    return im


OUT.mkdir(exist_ok=True)
for name, size, scale in (("apple-touch-icon", 180, .92), ("icon-192", 192, .92),
                          ("icon-512", 512, .92), ("icon-maskable-512", 512, .74)):
    draw(scale).resize((size, size), Image.LANCZOS).save(OUT / f"{name}.png", optimize=True)
