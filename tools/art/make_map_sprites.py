"""Shrink the race sprites to map size (about 2 tiles tall) for walking around towns.
Run: python3 tools/art/make_map_sprites.py"""
import glob, os
from PIL import Image
ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
SRC = os.path.join(ROOT, 'client', 'sprites', 'races')
OUT = os.path.join(ROOT, 'client', 'sprites', 'map')
os.makedirs(OUT, exist_ok=True)
for f in sorted(glob.glob(os.path.join(SRC, '*.png'))):
    im = Image.open(f).convert('RGBA')
    im = im.crop(im.getbbox())
    s = 0.5
    sm = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.BOX)
    px = sm.load()
    for y in range(sm.height):
        for x in range(sm.width):
            r, g, b, a = px[x, y]
            px[x, y] = (r, g, b, 255) if a >= 110 else (0, 0, 0, 0)
    out = Image.new('RGBA', (sm.width + 2, sm.height + 2), (0, 0, 0, 0))
    out.paste(sm, (1, 1))
    o = out.load()
    add = []
    for y in range(out.height):
        for x in range(out.width):
            if o[x, y][3] == 0 and any(0 <= x + dx < out.width and 0 <= y + dy < out.height and o[x + dx, y + dy][3]
                                      for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                add.append((x, y))
    for x, y in add:
        o[x, y] = (42, 30, 22, 255)
    out.save(os.path.join(OUT, os.path.basename(f)))
    print(os.path.basename(f), out.size)
