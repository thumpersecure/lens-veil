#!/usr/bin/env python3
"""Build the social preview image: a title card that is hard to read bare and clears
through blue-light (yellow / amber) glasses.

Blue-blocking lenses pass red and green and cut blue. So the title lives in red+green
and the clutter lives in blue. Blue carries only about 7% of perceived brightness, so
the card is kept dark: on a dark olive base, the brightness swing of the blue clutter is
as large as the title's own step, and bare the title sits inside that noise.

Two things keep the title from being traced bare:
  - the blue clutter is hard on/off at two scales at once (coarse XOR fine), so there
    are sharp edges everywhere at the size of the title's strokes;
  - decoy glyphs raise red+green by part of the title's step, so "slightly lighter
    here" is everywhere. Through the glasses they remain as faint ghosts and the title,
    being the brightest and largest thing, reads on top.

Usage: python3 tools/make_og.py [out.png]
"""
import sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf'
GLYPHS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789#$%&@<>/\\[]{}*+=?!;:~^|-_'
BASE, INK = 0.030, 0.066          # red+green level, linear light: background and title
DECOY = 0.55                       # decoy glyph step, as a share of the title's step
DECOY_COUNT = 200
WR, WG, WB = 0.2126, 0.7152, 0.0722


def to_lin(v):
    v = np.asarray(v, dtype=float) / 255.0
    return np.where(v <= 0.04045, v / 12.92, ((v + 0.055) / 1.055) ** 2.4)


def to_srgb(l):
    l = np.clip(l, 0, 1)
    return np.round(np.where(l <= 0.0031308, l * 12.92, 1.055 * l ** (1 / 2.4) - 0.055) * 255).astype(np.uint8)


def title_mask():
    im = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(im)
    # The big line is the easiest to spot bare, so it gets a smaller step than the small ones.
    for text, size, y, level in (('LENS VEIL', 178, 200, 0.8), ('hide an image behind', 58, 388, 1.0), ('a colour filter', 58, 468, 1.0)):
        f = ImageFont.truetype(BOLD, size)
        d.text((W / 2, y), text, font=f, fill=int(255 * level), anchor='mm')
    return np.asarray(im, dtype=float) / 255.0


def glyph_layer(rng, sizes, ground=0):
    """A black/white layer of random glyphs and dots, as a 0..1 array."""
    im = Image.new('L', (W, H), ground)
    d = ImageDraw.Draw(im)
    for size, count in sizes:
        f = ImageFont.truetype(BOLD, size)
        for _ in range(count):
            level = 255 if rng.random() < 0.5 else 0
            x, y = rng.uniform(-20, W + 20), rng.uniform(-20, H + 20)
            if rng.random() < 0.2:
                r = size * rng.uniform(0.08, 0.22)
                d.ellipse((x - r, y - r, x + r, y + r), fill=level)
            else:
                d.text((x, y), GLYPHS[rng.integers(len(GLYPHS))], font=f, fill=level, anchor='mm')
    return np.asarray(im, dtype=float) / 255.0


def blue_clutter(rng):
    coarse = glyph_layer(rng, ((230, 120), (150, 300)))
    fine = glyph_layer(rng, ((64, 1500), (40, 3200), (24, 5200)))
    return coarse + fine - 2 * coarse * fine            # XOR: structure at both scales


def decoys(rng):
    im = Image.new('L', (W, H), 0)
    d = ImageDraw.Draw(im)
    for _ in range(DECOY_COUNT):
        f = ImageFont.truetype(BOLD, int(rng.choice((44, 58, 76, 110))))
        d.text((rng.uniform(0, W), rng.uniform(0, H)), GLYPHS[rng.integers(len(GLYPHS))], font=f, fill=255, anchor='mm')
    return np.asarray(im, dtype=float) / 255.0


def build(seed=7):
    rng = np.random.default_rng(seed)
    ink = title_mask()
    blue = blue_clutter(rng)
    step = np.maximum(ink, DECOY * decoys(rng))          # the title always wins over a decoy
    rg = BASE + step * (INK - BASE)
    return np.dstack([to_srgb(rg), to_srgb(rg), to_srgb(blue)])


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else 'og-bluelight.png'
    Image.fromarray(build()).save(out, optimize=True)
    print('wrote', out)
