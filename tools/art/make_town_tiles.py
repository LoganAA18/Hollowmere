"""Generate the starter town tileset for Hollowmere.

Writes:
  client/tiles/town.png   the tile sheet (32x32 tiles, 16 columns)
  client/tiles/town.tsj   Tiled-compatible tileset file (solid flags + stamps)

These are placeholder tiles so the map engine and editor have something to
work with. Real art can replace town.png later: keep the same grid, or make a
new sheet and load it in the editor.

Run:  python3 tools/art/make_town_tiles.py
"""
import json
import math
import os
import random

from PIL import Image

T = 32          # tile size in pixels
COLS = 16       # sheet width in tiles
ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
OUT_DIR = os.path.join(ROOT, 'client', 'tiles')

OUTLINE = (42, 30, 22, 255)
SHADOW_ALPHAS = {0}   # alpha values that don't count toward a tile being solid (v3 adds its shadow)


def hexc(s, a=255):
    s = s.lstrip('#')
    return (int(s[0:2], 16), int(s[2:4], 16), int(s[4:6], 16), a)


def shade(c, f):
    """f > 1 lightens, f < 1 darkens."""
    if f >= 1:
        return tuple(min(255, int(v + (255 - v) * (f - 1))) for v in c[:3]) + (c[3],)
    return tuple(int(v * f) for v in c[:3]) + (c[3],)


PAL = {
    'grass': [hexc('335522'), hexc('45702e'), hexc('5d8a3c'), hexc('74a24a'), hexc('8fbb5c')],
    'dirt': [hexc('5e4529'), hexc('7a5c38'), hexc('9b7a4e'), hexc('b39363'), hexc('c7aa78')],
    'cobble': [hexc('3f3c37'), hexc('6b6861'), hexc('8d8a82'), hexc('a8a59c'), hexc('c4c1b8')],
    'water': [hexc('1f4566'), hexc('2d5f82'), hexc('3f7fa8'), hexc('63a3c8'), hexc('cfe7ef')],
    'sand': [hexc('8f7a4f'), hexc('b09a68'), hexc('cdb781'), hexc('dfcb97'), hexc('eee0b5')],
    'wood': [hexc('3e2814'), hexc('64401f'), hexc('8a5a34'), hexc('a8744a'), hexc('c4925f')],
    'plaza': [hexc('5d5547'), hexc('8a8170'), hexc('a99f8b'), hexc('c2b8a2'), hexc('d8cfba')],
    'roof_red': [hexc('4e1d16'), hexc('7a2f22'), hexc('a8442f'), hexc('c9603f'), hexc('e08a5f')],
    'roof_blue': [hexc('1d2b45'), hexc('2c4468'), hexc('3f5f8f'), hexc('5a7fb0'), hexc('86a6cc')],
    'roof_green': [hexc('1f2f18'), hexc('34502a'), hexc('4f6f3a'), hexc('6a8c4c'), hexc('8fae6a')],
    'roof_slate': [hexc('22242c'), hexc('3a3d4a'), hexc('545867'), hexc('6f7486'), hexc('9196a6')],
    'roof_brown': [hexc('2e1c10'), hexc('4d3019'), hexc('6e4626'), hexc('8c5d36'), hexc('ad7c4e')],
    'stone': [hexc('4f483c'), hexc('8f846f'), hexc('b8ad98'), hexc('d2c8b2'), hexc('e6dece')],
    'castle': [hexc('3a3d45'), hexc('5f6370'), hexc('7d8290'), hexc('9ba0ad'), hexc('bfc3cc')],
    'plaster': [hexc('8f7f60'), hexc('bfb08e'), hexc('e2d6b8'), hexc('f0e6cc'), hexc('faf4e4')],
    'log': [hexc('2b1a0c'), hexc('4a2f17'), hexc('6b4424'), hexc('8a5c34'), hexc('a77a4c')],
    'glass': [hexc('1c2a3a'), hexc('2f4a63'), hexc('4c7394'), hexc('86b2cf'), hexc('d6ecf5')],
    'leaf': [hexc('1d3a1a'), hexc('2c5426'), hexc('3f7332'), hexc('5b9443'), hexc('84b85a')],
    'pine': [hexc('132a20'), hexc('1d4030'), hexc('2b5a41'), hexc('3f7556'), hexc('5f9774')],
    'gold': [hexc('6e4f15'), hexc('9c7424'), hexc('c9a45c'), hexc('e2c47e'), hexc('f6e3a8')],
    'red': [hexc('4a1414'), hexc('7a1f1f'), hexc('a8322c'), hexc('c94f42'), hexc('e07a68')],
    'blue': [hexc('16243f'), hexc('22386a'), hexc('2f5096'), hexc('4a6fb8'), hexc('7d9ad3')],
    'cloth_y': [hexc('6e5a14'), hexc('a3871f'), hexc('d6b33a'), hexc('ead166'), hexc('f6e8a0')],
    'cloth_w': [hexc('8a8170'), hexc('c2b8a2'), hexc('e8e0cc'), hexc('f5efe0'), hexc('ffffff')],
    'cloth_g': [hexc('1f3a20'), hexc('2c5a30'), hexc('3f7a42'), hexc('5c9a5a'), hexc('86bf80')],
    'cloth_p': [hexc('2e1840'), hexc('47285f'), hexc('643a85'), hexc('8357a8'), hexc('a985c9')],
}


class Canvas:
    def __init__(self, w, h):
        self.w, self.h = w, h
        self.im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        self.px = self.im.load()

    def set(self, x, y, c):
        if 0 <= x < self.w and 0 <= y < self.h and c is not None:
            if len(c) == 4 and c[3] < 255 and self.px[x, y][3] > 0:
                a = c[3] / 255
                b = self.px[x, y]
                c = tuple(int(b[i] * (1 - a) + c[i] * a) for i in range(3)) + (255,)
            self.px[x, y] = c

    def get(self, x, y):
        if 0 <= x < self.w and 0 <= y < self.h:
            return self.px[x, y]
        return (0, 0, 0, 0)

    def rect(self, x, y, w, h, c):
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                self.set(xx, yy, c)

    def hline(self, x, y, w, c):
        self.rect(x, y, w, 1, c)

    def vline(self, x, y, h, c):
        self.rect(x, y, 1, h, c)

    def ellipse(self, cx, cy, rx, ry, c):
        for yy in range(int(cy - ry) - 1, int(cy + ry) + 2):
            for xx in range(int(cx - rx) - 1, int(cx + rx) + 2):
                if ((xx + .5 - cx) / rx) ** 2 + ((yy + .5 - cy) / ry) ** 2 <= 1:
                    self.set(xx, yy, c)

    def outline(self, color=OUTLINE):
        """1px outline on every empty pixel that touches a filled one."""
        add = []
        for y in range(self.h):
            for x in range(self.w):
                if self.px[x, y][3] == 0:
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        if self.get(x + dx, y + dy)[3] > 0 and self.get(x + dx, y + dy) != color:
                            add.append((x, y))
                            break
        for x, y in add:
            self.px[x, y] = color

    def paste(self, other, x, y):
        for yy in range(other.h):
            for xx in range(other.w):
                c = other.px[xx, yy]
                if c[3] > 0:
                    self.set(x + xx, y + yy, c)


# ---------------------------------------------------------------- terrain
def texture(kind, rnd, w=T, h=T):
    """A tileable texture as a Canvas."""
    p = PAL[kind]
    cv = Canvas(w, h)
    if kind == 'grass':
        cv.rect(0, 0, w, h, p[2])
        for _ in range(w * h // 9):
            cv.set(rnd.randrange(w), rnd.randrange(h), rnd.choice([p[1], p[3]]))
        for _ in range(w * h // 70):          # little blades
            x, y = rnd.randrange(w), rnd.randrange(h)
            cv.set(x, y, p[3]); cv.set(x, (y + 1) % h, p[1])
            if rnd.random() < .5:
                cv.set((x + 1) % w, y, p[4])
    elif kind == 'dirt' or kind == 'sand':
        cv.rect(0, 0, w, h, p[2])
        for _ in range(w * h // 7):
            cv.set(rnd.randrange(w), rnd.randrange(h), rnd.choice([p[1], p[3], p[2]]))
        for _ in range(w * h // 180):          # pebbles
            x, y = rnd.randrange(w - 2), rnd.randrange(h - 2)
            cv.set(x, y, p[4]); cv.set(x + 1, y, p[3]); cv.set(x, y + 1, p[1]); cv.set(x + 1, y + 1, p[0])
    elif kind == 'cobble':
        cv.rect(0, 0, w, h, p[0])
        row_h = 8
        for r in range(h // row_h):
            off = rnd.randrange(3, 9) if r % 2 else 0
            widths, tot = [], 0
            while tot < w:
                ww = rnd.choice([7, 8, 9, 10])
                if w - tot - ww < 6:
                    ww = w - tot
                widths.append(ww); tot += ww
            x = off
            for ww in widths:
                y0 = r * row_h
                base = rnd.choice([p[2], p[2], p[3], shade(p[2], .92)])
                for yy in range(1, row_h - 1):
                    for xx in range(1, ww - 1):
                        cc = base
                        if yy == 1 or xx == 1:
                            cc = shade(base, 1.18)
                        if yy == row_h - 2 or xx == ww - 2:
                            cc = p[1]
                        if (yy in (1, row_h - 2)) and (xx in (1, ww - 2)):
                            continue      # round the corners
                        if rnd.random() < .08:
                            cc = shade(cc, .9)
                        cv.set((x + xx) % w, y0 + yy, cc)
                x += ww
    elif kind == 'plaza':
        cv.rect(0, 0, w, h, p[1])
        for sy in range(0, h, 16):
            for sx in range(0, w, 16):
                base = rnd.choice([p[2], p[3], shade(p[2], 1.05)])
                for yy in range(1, 16):
                    for xx in range(1, 16):
                        cc = base
                        if yy == 1 or xx == 1: cc = p[4]
                        if yy == 15 or xx == 15: cc = p[1]
                        if rnd.random() < .07: cc = shade(cc, .93)
                        cv.set(sx + xx, sy + yy, cc)
    elif kind == 'water':
        cv.rect(0, 0, w, h, p[2])
        for _ in range(w * h // 14):
            cv.set(rnd.randrange(w), rnd.randrange(h), rnd.choice([p[1], shade(p[2], 1.06)]))
        for _ in range(4):                      # wave glints
            x, y = rnd.randrange(w), rnd.randrange(2, h - 2)
            for i in range(rnd.choice([4, 5, 6])):
                cv.set((x + i) % w, y, p[3])
            cv.set((x + 1) % w, y - 1, p[4])
    elif kind == 'wood':
        cv.rect(0, 0, w, h, p[2])
        for y in range(0, h, 8):
            cv.hline(0, y + 7, w, p[1])
            cv.hline(0, y, w, p[3])
            for _ in range(5):
                cv.set(rnd.randrange(w), y + rnd.randrange(2, 6), p[1])
            j = rnd.randrange(w)
            cv.vline(j, y, 7, p[1])
    return cv


def jag(seed):
    a, b, c = (seed * 7) % 5 + 1, (seed * 3) % 4 + 2, seed % 3
    return lambda t: int(1.2 + math.sin(2 * math.pi * a * t / T + c) * .8 + math.sin(2 * math.pi * b * t / T) * .7)


def blend_tile(inner, outer, sides, notch, rnd, d=6, rim=True, water=False):
    """inner texture surrounded on `sides` (set of 't','b','l','r') by outer.
    notch = corner ('tl','tr','bl','br') for inner-corner tiles."""
    a = texture(inner, rnd)
    b = texture(outer, rnd)
    j1, j2 = jag(3), jag(5)

    def is_outer(x, y):
        if 't' in sides and y < d + j1(x): return True
        if 'b' in sides and y > T - 1 - d - j2(x): return True
        if 'l' in sides and x < d + j2(y): return True
        if 'r' in sides and x > T - 1 - d - j1(y): return True
        if notch == 'tl' and x < d + j2(y) and y < d + j1(x): return True
        if notch == 'tr' and x > T - 1 - d - j1(y) and y < d + j1(x): return True
        if notch == 'bl' and x < d + j2(y) and y > T - 1 - d - j2(x): return True
        if notch == 'br' and x > T - 1 - d - j1(y) and y > T - 1 - d - j2(x): return True
        return False

    cv = Canvas(T, T)
    mask = [[is_outer(x, y) for x in range(T)] for y in range(T)]
    pi = PAL[inner]
    for y in range(T):
        for x in range(T):
            if mask[y][x]:
                cv.set(x, y, b.px[x, y])
            else:
                c = a.px[x, y]
                edge = any(0 <= x + dx < T and 0 <= y + dy < T and mask[y + dy][x + dx]
                           for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))
                if rim and edge:
                    c = PAL['grass'][0] if water else pi[1]
                elif water:
                    # light foam ring one pixel inside the bank
                    near = any(0 <= x + dx < T and 0 <= y + dy < T and mask[y + dy][x + dx]
                               for dx, dy in ((2, 0), (-2, 0), (0, 2), (0, -2)))
                    if near:
                        c = pi[3]
                cv.set(x, y, c)
    return cv


NINE = [('tl', {'t', 'l'}), ('t', {'t'}), ('tr', {'t', 'r'}),
        ('l', {'l'}), ('c', set()), ('r', {'r'}),
        ('bl', {'b', 'l'}), ('b', {'b'}), ('br', {'b', 'r'})]


# ---------------------------------------------------------------- building helpers
def shingle_roof(cv, x, y, w, h, pal, rnd, ridge=True):
    """Front-facing shingled roof plane with ridge cap and eave shadow."""
    for yy in range(h):
        t = yy / max(1, h - 1)
        base = pal[3] if t < .25 else pal[2] if t < .75 else shade(pal[2], .9)
        for xx in range(w):
            cv.set(x + xx, y + yy, base)
    row = 5
    for r, yy in enumerate(range(y + 3, y + h - 2, row)):
        cv.hline(x, yy + row - 1, w, pal[1])
        off = 0 if r % 2 == 0 else 3
        for xx in range(x + off, x + w, 6):
            cv.vline(xx, yy, row - 1, pal[1])
            cv.set(xx + 1, yy, shade(pal[3], 1.08))
    if ridge:
        cv.hline(x, y, w, pal[4]); cv.hline(x, y + 1, w, pal[3]); cv.hline(x, y + 2, w, pal[1])
    cv.hline(x, y + h - 2, w, pal[1]); cv.hline(x, y + h - 1, w, pal[0])
    cv.vline(x, y, h, pal[1]); cv.vline(x + w - 1, y, h, pal[1])
    for _ in range(w * h // 40):
        cv.set(x + rnd.randrange(w), y + 3 + rnd.randrange(max(1, h - 6)), pal[1])


def brick_wall(cv, x, y, w, h, pal, rnd, bw=8, bh=4):
    cv.rect(x, y, w, h, pal[1])
    for r, yy in enumerate(range(y, y + h, bh)):
        off = 0 if r % 2 == 0 else bw // 2
        for xx in range(x - off, x + w, bw):
            base = rnd.choice([pal[2], pal[2], pal[3], shade(pal[2], .95)])
            for py in range(yy, min(yy + bh - 1, y + h)):
                for px in range(max(x, xx), min(xx + bw - 1, x + w)):
                    c = base
                    if py == yy: c = shade(base, 1.12)
                    cv.set(px, py, c)


def plaster_wall(cv, x, y, w, h, pal, rnd, timber=PAL['wood']):
    cv.rect(x, y, w, h, pal[2])
    for _ in range(w * h // 25):
        cv.set(x + rnd.randrange(w), y + rnd.randrange(h), pal[3] if rnd.random() < .5 else pal[1])
    cv.vline(x, y, h, timber[1]); cv.vline(x + 1, y, h, timber[2])
    cv.vline(x + w - 2, y, h, timber[2]); cv.vline(x + w - 1, y, h, timber[1])
    cv.hline(x, y, w, timber[1]); cv.hline(x, y + 1, w, timber[2])


def log_wall(cv, x, y, w, h, pal, rnd):
    for r, yy in enumerate(range(y, y + h, 5)):
        for xx in range(x, x + w):
            cv.set(xx, yy, pal[3]); cv.set(xx, yy + 1, pal[2]); cv.set(xx, yy + 2, pal[2])
            cv.set(xx, yy + 3, pal[1]); cv.set(xx, yy + 4, pal[0])
        for _ in range(w // 6):
            cv.set(x + rnd.randrange(w), yy + 2, pal[1])
        # log ends at both sides
        for side in (x, x + w - 4):
            cv.rect(side, yy, 4, 4, pal[3]); cv.set(side + 1, yy + 1, pal[1]); cv.set(side + 2, yy + 2, pal[1])


def eave_shadow(cv, x, y, w, depth=3):
    for i in range(depth):
        for xx in range(x, x + w):
            c = cv.get(xx, y + i)
            if c[3]:
                cv.set(xx, y + i, shade(c, .62 + i * .1))


def window(cv, x, y, w=8, h=10, shutters=True, box=False):
    g = PAL['glass']; wd = PAL['wood']
    cv.rect(x - 1, y - 1, w + 2, h + 2, wd[1])
    cv.rect(x, y, w, h, g[2])
    cv.rect(x, y, w, 2, g[1])
    cv.vline(x + w // 2, y, h, wd[2]); cv.hline(x, y + h // 2, w, wd[2])
    cv.set(x + 1, y + 2, g[4]); cv.set(x + 1, y + 3, g[3]); cv.set(x + w // 2 + 1, y + h // 2 + 1, g[3])
    cv.hline(x - 1, y + h + 1, w + 2, PAL['stone'][3])
    if shutters:
        for sx in (x - 4, x + w + 1):
            cv.rect(sx, y - 1, 3, h + 2, wd[2]); cv.vline(sx + 1, y, h, wd[1])
    if box:
        cv.rect(x - 1, y + h + 2, w + 2, 3, wd[1])
        for i in range(0, w + 2, 2):
            cv.set(x - 1 + i, y + h + 1, (PAL['red'] if i % 4 else PAL['cloth_y'])[3])
            cv.set(x + i, y + h + 1, PAL['leaf'][3])


def door(cv, x, y, w=10, h=16, double=False, pal=PAL['wood']):
    cv.rect(x - 1, y - 1, w + 2, h + 1, PAL['stone'][1])
    cv.rect(x, y, w, h, pal[2])
    # arch top
    cv.set(x, y, PAL['stone'][1]); cv.set(x + w - 1, y, PAL['stone'][1])
    for xx in range(x + 1, x + w - 1, 3):
        cv.vline(xx + 1, y + 1, h - 1, pal[1])
    cv.hline(x, y + 4, w, pal[1]); cv.hline(x, y + h - 5, w, pal[1])
    if double:
        cv.vline(x + w // 2, y, h, pal[0])
        cv.set(x + w // 2 - 2, y + h // 2, PAL['gold'][3]); cv.set(x + w // 2 + 1, y + h // 2, PAL['gold'][3])
    else:
        cv.set(x + w - 3, y + h // 2, PAL['gold'][3])
    cv.rect(x - 2, y + h, w + 4, 2, PAL['stone'][2])   # step
    cv.hline(x - 2, y + h, w + 4, PAL['stone'][3])


def foundation(cv, x, y, w, h=4):
    p = PAL['stone']
    cv.rect(x, y, w, h, p[1])
    for xx in range(x, x + w, 6):
        cv.rect(xx + 1, y + 1, 4, h - 2, p[2]); cv.set(xx + 1, y + 1, p[3])


def chimney(cv, x, y, h=12):
    p = PAL['stone']
    cv.rect(x, y, 8, h, p[2]); cv.rect(x, y, 8, 2, p[3]); cv.vline(x + 7, y, h, p[1])
    for yy in range(y + 3, y + h, 3):
        cv.hline(x, yy, 8, p[1])
    cv.rect(x - 1, y - 2, 10, 2, p[1])


def banner(cv, x, y, w, h, pal, emblem=PAL['gold']):
    cv.hline(x - 1, y - 1, w + 2, PAL['wood'][1])
    for yy in range(h):
        for xx in range(w):
            if yy > h - 4 and abs(xx - w // 2) < (yy - (h - 4)) + 1:
                continue      # swallow-tail
            c = pal[2] if xx not in (0, w - 1) else pal[1]
            if xx == 1: c = pal[3]
            cv.set(x + xx, y + yy, c)
    cv.rect(x + w // 2 - 1, y + 3, 3, 3, emblem[3]); cv.set(x + w // 2, y + 4, emblem[1])


# ---------------------------------------------------------------- buildings
def house(tw, th, roof, rnd, wall='plaster', chimney_at=None, windows=2, sign=None, door_w=10):
    W, H = tw * T, th * T
    cv = Canvas(W, H)
    roof_h = int(H * .52)
    wx, ww = 4, W - 8
    wall_y = roof_h - 2
    wall_h = H - 2 - wall_y - 4
    if wall == 'plaster':
        plaster_wall(cv, wx, wall_y, ww, wall_h, PAL['plaster'], rnd)
    elif wall == 'stone':
        brick_wall(cv, wx, wall_y, ww, wall_h, PAL['stone'], rnd)
    foundation(cv, wx, H - 6, ww, 4)
    if chimney_at is not None:
        chimney(cv, int(W * chimney_at), 1, 14)
    shingle_roof(cv, 1, 6, W - 2, roof_h - 6, PAL[roof], rnd)
    eave_shadow(cv, wx, wall_y + 2, ww, 3)
    dx = W // 2 - door_w // 2
    door(cv, dx, H - 6 - 16, door_w, 16)
    slots = [W // 4 - 4, 3 * W // 4 - 4] if windows == 2 else [W // 2 - 4] if windows == 1 else \
        [W // 6 - 4, W // 3 - 2, 2 * W // 3 - 6, 5 * W // 6 - 4]
    for i, sx in enumerate(slots):
        if abs(sx + 4 - W // 2) < 14:
            continue
        window(cv, sx, wall_y + 8, 8, 9, shutters=windows <= 2, box=i % 2 == 0)
    if sign:
        sx = dx + door_w + 4
        cv.hline(sx, wall_y + 6, 10, PAL['wood'][0])
        cv.rect(sx + 1, wall_y + 7, 9, 7, PAL['wood'][3]); cv.rect(sx + 2, wall_y + 8, 7, 5, PAL['wood'][2])
        for (px, py) in sign:
            cv.set(sx + 2 + px, wall_y + 8 + py, PAL['gold'][3])
    cv.outline()
    return cv


def town_hall(rnd):
    W, H = 6 * T, 6 * T
    cv = Canvas(W, H)
    st, sl = PAL['stone'], PAL['roof_slate']
    # main body
    roof_y, roof_h = 50, 52
    wall_y = roof_y + roof_h - 2
    brick_wall(cv, 6, wall_y, W - 12, H - 6 - wall_y, st, rnd, 10, 5)
    foundation(cv, 6, H - 7, W - 12, 5)
    shingle_roof(cv, 2, roof_y, W - 4, roof_h, sl, rnd)
    eave_shadow(cv, 6, wall_y + 2, W - 12, 4)
    # clock tower
    tx, tw = W // 2 - 22, 44
    brick_wall(cv, tx, 22, tw, roof_y + 10 - 22, st, rnd, 8, 4)
    cv.vline(tx, 22, roof_y - 12, st[1]); cv.vline(tx + tw - 1, 22, roof_y - 12, st[1])
    cv.ellipse(W // 2, 38, 10, 10, st[1]); cv.ellipse(W // 2, 38, 9, 9, PAL['cloth_w'][3])
    cv.ellipse(W // 2, 38, 7, 7, PAL['cloth_w'][4])
    cv.vline(W // 2, 32, 7, OUTLINE); cv.hline(W // 2, 38, 5, OUTLINE)
    for a in range(12):
        cv.set(int(W // 2 + math.cos(a * math.pi / 6) * 8), int(38 + math.sin(a * math.pi / 6) * 8), st[1])
    # tower roof (pointed)
    for i in range(22):
        y = 21 - i
        half = int((tw / 2 + 4) * (1 - i / 22))
        for xx in range(W // 2 - half, W // 2 + half):
            c = sl[2] if xx < W // 2 else sl[1]
            if (xx + y) % 5 == 0: c = sl[1] if xx < W // 2 else sl[0]
            cv.set(xx, y, c)
    cv.hline(tx - 4, 21, tw + 8, sl[3])
    cv.vline(W // 2, 0, 4, PAL['gold'][2])
    # pediment over door with columns
    py = wall_y + 6
    cols = [W // 2 - 30, W // 2 - 18, W // 2 + 14, W // 2 + 26]
    for cx in cols:
        cv.rect(cx, py + 8, 5, H - 7 - py - 8, st[3]); cv.vline(cx, py + 8, H - 7 - py - 8, st[4])
        cv.vline(cx + 4, py + 8, H - 7 - py - 8, st[1])
        cv.rect(cx - 1, py + 7, 7, 2, st[4]); cv.rect(cx - 1, H - 9, 7, 2, st[2])
    for i in range(10):
        half = 36 - i * 3
        cv.hline(W // 2 - half, py + 7 - i, half * 2, st[3] if i else st[1])
    cv.hline(W // 2 - 36, py + 7, 72, st[1])
    cv.rect(W // 2 - 2, py, 4, 4, PAL['gold'][3])
    door(cv, W // 2 - 9, H - 7 - 22, 18, 22, double=True)
    # windows + banners
    for wx in (16, 34, W - 24, W - 42):
        window(cv, wx, wall_y + 14, 8, 14, shutters=False)
    banner(cv, W // 2 - 44, wall_y + 10, 8, 24, PAL['red'])
    banner(cv, W // 2 + 36, wall_y + 10, 8, 24, PAL['red'])
    cv.outline()
    return cv


def clan_hall(rnd):
    W, H = 5 * T, 5 * T
    cv = Canvas(W, H)
    lg, rf = PAL['log'], PAL['roof_green']
    roof_y, roof_h = 12, 76
    wall_y = roof_y + roof_h - 4
    log_wall(cv, 6, wall_y, W - 12, H - 6 - wall_y, lg, rnd)
    foundation(cv, 6, H - 7, W - 12, 5)
    # steep roof with turf/green shingles
    shingle_roof(cv, 2, roof_y, W - 4, roof_h, rf, rnd)
    # crossed gable beams (dragon-head style) at the top
    for i in range(14):
        cv.set(W // 2 - 4 - i, roof_y - 2 + i // 2, lg[3]); cv.set(W // 2 - 4 - i, roof_y - 1 + i // 2, lg[1])
        cv.set(W // 2 + 3 + i, roof_y - 2 + i // 2, lg[3]); cv.set(W // 2 + 3 + i, roof_y - 1 + i // 2, lg[1])
    cv.rect(W // 2 - 5, roof_y - 4, 10, 4, lg[2])
    for xx in range(2, W - 2, 12):
        cv.vline(xx, roof_y + 3, roof_h - 5, lg[1])
    eave_shadow(cv, 6, wall_y + 2, W - 12, 4)
    door(cv, W // 2 - 10, H - 7 - 24, 20, 24, double=True, pal=PAL['wood'])
    # shields on the wall
    for sx, colr in ((22, PAL['red']), (46, PAL['blue']), (W - 34, PAL['cloth_y']), (W - 58, PAL['cloth_g'])):
        cv.ellipse(sx + 6, wall_y + 16, 7, 7, OUTLINE)
        cv.ellipse(sx + 6, wall_y + 16, 6, 6, colr[2])
        cv.ellipse(sx + 6, wall_y + 16, 2, 2, PAL['gold'][3])
        cv.set(sx + 3, wall_y + 13, colr[4])
    # torches beside door
    for tx in (W // 2 - 18, W // 2 + 16):
        cv.vline(tx, H - 30, 8, PAL['wood'][1])
        cv.rect(tx - 1, H - 34, 3, 4, PAL['cloth_y'][3]); cv.set(tx, H - 35, PAL['red'][3])
    banner(cv, 12, wall_y + 2, 7, 22, PAL['cloth_g'])
    banner(cv, W - 19, wall_y + 2, 7, 22, PAL['cloth_g'])
    cv.outline()
    return cv


def crenellate(cv, x, y, w, pal, merlon=5):
    for xx in range(x, x + w, merlon * 2):
        cv.rect(xx, y, min(merlon, x + w - xx), 5, pal[3])
        cv.hline(xx, y, min(merlon, x + w - xx), pal[4])
    cv.rect(x, y + 5, w, 3, pal[2])
    cv.hline(x, y + 7, w, pal[1])


def castle(rnd):
    W, H = 10 * T, 8 * T
    cv = Canvas(W, H)
    cp, rb = PAL['castle'], PAL['roof_blue']
    # keep (back)
    kx, kw = 70, W - 140
    brick_wall(cv, kx, 40, kw, 120, cp, rnd, 10, 5)
    crenellate(cv, kx, 32, kw, cp)
    for wx in range(kx + 18, kx + kw - 10, 30):
        cv.rect(wx, 64, 6, 12, OUTLINE); cv.rect(wx + 1, 65, 4, 10, PAL['glass'][1])
        cv.ellipse(wx + 3, 64, 3, 2, OUTLINE)
    # keep's central tall tower
    brick_wall(cv, W // 2 - 20, 20, 40, 40, cp, rnd, 8, 4)
    for i in range(20):
        half = int(24 * (1 - i / 20))
        for xx in range(W // 2 - half, W // 2 + half):
            cv.set(xx, 19 - i, rb[2] if xx < W // 2 else rb[1])
    cv.vline(W // 2, 0, 4, PAL['wood'][1])
    cv.rect(W // 2 + 1, 0, 6, 3, PAL['red'][2])
    cv.rect(W // 2 - 3, 32, 6, 10, OUTLINE); cv.rect(W // 2 - 2, 33, 4, 8, PAL['cloth_y'][2])
    # curtain wall (front)
    fy = 118
    brick_wall(cv, 40, fy, W - 80, H - 4 - fy, cp, rnd, 10, 5)
    crenellate(cv, 40, fy - 8, W - 80, cp)
    eave_shadow(cv, 40, fy, W - 80, 2)
    # gate
    gx, gw, gh = W // 2 - 22, 44, 62
    gy = H - 4 - gh
    cv.rect(gx - 4, gy - 4, gw + 8, gh + 4, cp[3])
    cv.ellipse(W // 2, gy + 4, gw // 2 + 4, 14, cp[3])
    cv.rect(gx, gy + 6, gw, gh - 6, OUTLINE)
    cv.ellipse(W // 2, gy + 6, gw // 2, 12, OUTLINE)
    for xx in range(gx + 3, gx + gw - 2, 6):     # portcullis
        cv.vline(xx, gy - 4, gh + 2, cp[1])
    for yy in range(gy, gy + gh - 2, 7):
        cv.hline(gx + 1, yy, gw - 2, cp[1])
    for yy in range(H - 18, H - 4):
        cv.hline(gx, yy, gw, PAL['wood'][1 if yy % 3 else 2])      # lowered drawbridge edge
    # front towers
    for tx in (6, W - 6 - 56):
        brick_wall(cv, tx, 60, 56, H - 4 - 60, cp, rnd, 8, 4)
        cv.vline(tx, 60, H - 64, cp[1]); cv.vline(tx + 55, 60, H - 64, cp[1])
        cv.vline(tx + 1, 60, H - 64, cp[3])
        crenellate(cv, tx - 2, 52, 60, cp, 6)
        for i in range(30):                   # conical roof
            half = int(32 * (1 - i / 30))
            for xx in range(tx + 28 - half, tx + 28 + half):
                c = rb[3] if xx < tx + 20 else rb[2] if xx < tx + 34 else rb[1]
                if (i % 5 == 0): c = shade(c, .85)
                cv.set(xx, 51 - i, c)
        cv.vline(tx + 28, 10, 12, PAL['wood'][1])
        cv.rect(tx + 29, 10, 9, 5, PAL['red'][2]); cv.hline(tx + 29, 10, 9, PAL['red'][3])
        for wy in (100, 150, 200):
            cv.rect(tx + 25, wy, 6, 12, OUTLINE); cv.rect(tx + 26, wy + 1, 4, 10, PAL['glass'][1])
    banner(cv, W // 2 - 50, fy + 14, 10, 30, PAL['blue'])
    banner(cv, W // 2 + 40, fy + 14, 10, 30, PAL['blue'])
    cv.outline()
    return cv


def market_stall(rnd, cloth):
    W, H = 3 * T, 2 * T
    cv = Canvas(W, H)
    wd = PAL['wood']
    # poles
    for px in (6, W - 9):
        cv.rect(px, 14, 3, H - 16, wd[2]); cv.vline(px, 14, H - 16, wd[3])
    # counter
    cv.rect(4, 36, W - 8, 24, wd[2])
    for yy in range(38, 60, 5):
        cv.hline(4, yy, W - 8, wd[1])
    cv.rect(2, 34, W - 4, 4, wd[3]); cv.hline(2, 37, W - 4, wd[1])
    # goods on counter
    goods = [PAL['red'], PAL['cloth_y'], PAL['leaf'], PAL['cloth_p'], PAL['gold']]
    x = 8
    while x < W - 14:
        g = rnd.choice(goods)
        if rnd.random() < .5:  # fruit pile
            for i, (ox, oy) in enumerate(((0, 0), (3, 0), (6, 0), (1, -3), (4, -3), (3, -6))):
                cv.rect(x + ox, 30 + oy, 3, 3, g[2]); cv.set(x + ox, 30 + oy, g[4])
            x += 11
        else:  # crate / jars
            cv.rect(x, 26, 8, 8, wd[3]); cv.rect(x + 1, 27, 6, 6, g[2]); cv.set(x + 2, 28, g[4])
            x += 10
    # striped awning
    p = PAL[cloth]
    w2 = PAL['cloth_w']
    for yy in range(4, 20):
        inset = max(0, (19 - yy) // 4)
        for xx in range(1 + inset, W - 1 - inset):
            stripe = ((xx - 1) // 8) % 2 == 0
            c = (p if stripe else w2)[3 if yy < 8 else 2]
            cv.set(xx, yy, c)
    for xx in range(1, W - 1):   # scalloped edge
        k = (xx - 1) % 8
        if k in (0, 7):
            continue
        stripe = ((xx - 1) // 8) % 2 == 0
        cv.set(xx, 20, (p if stripe else w2)[1])
        if 2 <= k <= 5:
            cv.set(xx, 21, (p if stripe else w2)[1])
    cv.hline(1, 4, W - 2, w2[4])
    cv.outline()
    return cv


# ---------------------------------------------------------------- props
def tree(rnd, pine=False):
    W, H = 2 * T, 3 * T
    cv = Canvas(W, H)
    wd = PAL['wood']
    cv.rect(W // 2 - 4, H - 30, 8, 26, wd[2]); cv.vline(W // 2 - 4, H - 30, 26, wd[3]); cv.vline(W // 2 + 3, H - 30, 26, wd[1])
    cv.rect(W // 2 - 7, H - 6, 14, 3, wd[1])
    cv.ellipse(W // 2, H - 4, 14, 3, (0, 0, 0, 70))
    if pine:
        p = PAL['pine']
        for tier, (cy, rw) in enumerate(((22, 12), (40, 18), (58, 24))):
            for i in range(22):
                half = int(rw * i / 22) + 2
                yy = cy - 18 + i
                for xx in range(W // 2 - half, W // 2 + half):
                    c = p[3] if xx < W // 2 - half // 3 else p[2] if xx < W // 2 + half // 3 else p[1]
                    if i > 18: c = shade(c, .8)
                    if rnd.random() < .06: c = p[4]
                    cv.set(xx, yy, c)
    else:
        p = PAL['leaf']
        blobs = [(32, 50, 26, 20), (20, 36, 15, 14), (44, 36, 15, 14), (32, 24, 17, 15), (32, 44, 22, 16)]
        for cx, cy, rx, ry in blobs:
            cv.ellipse(cx, cy, rx, ry, p[1])
        for cx, cy, rx, ry in blobs:
            cv.ellipse(cx - 2, cy - 3, rx - 4, ry - 4, p[2])
        for cx, cy, rx, ry in blobs:
            cv.ellipse(cx - 5, cy - 6, rx * .45, ry * .45, p[3])
        for _ in range(70):
            x, y = rnd.randrange(8, 56), rnd.randrange(8, 66)
            if cv.get(x, y)[3]:
                cv.set(x, y, rnd.choice([p[4], p[1], p[3]]))
    cv.outline()
    return cv


def prop(kind, rnd):
    if kind == 'bush':
        cv = Canvas(T, T); p = PAL['leaf']
        cv.ellipse(16, 20, 13, 10, p[1]); cv.ellipse(14, 18, 10, 7, p[2]); cv.ellipse(12, 16, 5, 4, p[3])
        for _ in range(14):
            x, y = rnd.randrange(5, 28), rnd.randrange(12, 29)
            if cv.get(x, y)[3]: cv.set(x, y, p[4] if rnd.random() < .5 else p[1])
        cv.set(9, 20, PAL['red'][3]); cv.set(20, 16, PAL['red'][3]); cv.set(23, 23, PAL['red'][3])
    elif kind == 'rock':
        cv = Canvas(T, T); p = PAL['cobble']
        cv.ellipse(16, 21, 12, 8, p[1]); cv.ellipse(14, 19, 9, 6, p[2]); cv.ellipse(12, 17, 4, 3, p[3])
        cv.set(18, 22, p[0]); cv.set(19, 22, p[0])
    elif kind == 'flowers':
        cv = Canvas(T, T)
        for _ in range(7):
            x, y = rnd.randrange(4, 27), rnd.randrange(6, 27)
            col = rnd.choice([PAL['red'], PAL['cloth_y'], PAL['cloth_w'], PAL['cloth_p']])
            cv.set(x, y + 2, PAL['leaf'][2]); cv.set(x, y + 3, PAL['leaf'][1])
            for dx, dy in ((0, -1), (-1, 0), (1, 0), (0, 1)):
                cv.set(x + dx, y + dy, col[3])
            cv.set(x, y, PAL['cloth_y'][4] if col is not PAL['cloth_y'] else PAL['red'][2])
        return cv          # no outline: sits flat in the grass
    elif kind == 'fence_h':
        cv = Canvas(T, T); w = PAL['wood']
        for px in (2, 18):
            cv.rect(px, 8, 4, 20, w[2]); cv.vline(px, 8, 20, w[3]); cv.rect(px, 7, 4, 1, w[4])
        for y in (12, 20):
            cv.rect(0, y, T, 3, w[3]); cv.hline(0, y + 2, T, w[1])
    elif kind == 'fence_v':
        cv = Canvas(T, T); w = PAL['wood']
        cv.rect(14, 0, 4, T, w[2]); cv.vline(14, 0, T, w[3]); cv.vline(17, 0, T, w[1])
        for y in (4, 20):
            cv.rect(13, y, 6, 2, w[1])
    elif kind == 'fence_post':
        cv = Canvas(T, T); w = PAL['wood']
        cv.rect(13, 6, 6, 22, w[2]); cv.vline(13, 6, 22, w[3]); cv.rect(13, 5, 6, 2, w[4])
    elif kind == 'barrel':
        cv = Canvas(T, T); w = PAL['wood']
        cv.rect(8, 8, 16, 20, w[2]); cv.rect(8, 8, 4, 20, w[3]); cv.rect(20, 8, 4, 20, w[1])
        for y in (11, 23): cv.hline(8, y, 16, PAL['cobble'][1])
        cv.ellipse(16, 8, 8, 3, w[3]); cv.ellipse(16, 8, 6, 2, w[1])
    elif kind == 'crate':
        cv = Canvas(T, T); w = PAL['wood']
        cv.rect(6, 8, 20, 20, w[3]); cv.rect(8, 10, 16, 16, w[2])
        for i in range(16): cv.set(8 + i, 10 + i, w[3]); cv.set(9 + i, 10 + i, w[1])
        cv.hline(6, 8, 20, w[4])
    elif kind == 'sign':
        cv = Canvas(T, T); w = PAL['wood']
        cv.rect(15, 14, 3, 14, w[1])
        cv.rect(5, 6, 22, 11, w[3]); cv.rect(6, 7, 20, 9, w[2])
        cv.hline(8, 10, 14, w[0]); cv.hline(8, 13, 10, w[0])
    elif kind == 'lamp':
        cv = Canvas(T, 2 * T); c = PAL['castle']
        cv.rect(15, 18, 3, 42, c[1]); cv.vline(15, 18, 42, c[2])
        cv.rect(12, 58, 9, 4, c[1])
        cv.rect(10, 6, 13, 13, c[0]); cv.rect(11, 7, 11, 10, PAL['cloth_y'][3])
        cv.rect(13, 9, 3, 5, PAL['cloth_y'][4])
        cv.rect(9, 4, 15, 3, c[1]); cv.rect(13, 2, 7, 2, c[1])
    elif kind == 'well':
        cv = Canvas(2 * T, 2 * T); s = PAL['stone']; w = PAL['wood']
        cv.ellipse(32, 44, 22, 12, s[1]); cv.rect(10, 34, 44, 12, s[2])
        for xx in range(10, 54, 7): cv.vline(xx, 34, 12, s[1])
        cv.ellipse(32, 34, 22, 9, s[3]); cv.ellipse(32, 34, 17, 6, PAL['water'][1])
        cv.ellipse(30, 33, 8, 2, PAL['water'][2])
        for px in (12, 49): cv.rect(px, 6, 3, 30, w[2])
        for i in range(30):
            half = 24 - abs(i - 15) * 0 - i // 3
            cv.hline(32 - 26 + i // 3, 2 + i // 3, 52 - (i // 3) * 2, PAL['roof_red'][2 if i % 4 else 1])
        cv.hline(12, 16, 40, w[1]); cv.rect(30, 16, 3, 10, PAL['cloth_w'][1]); cv.rect(28, 24, 7, 5, w[2])
    elif kind == 'fountain':
        cv = Canvas(3 * T, 3 * T); s = PAL['plaza']; wa = PAL['water']
        cv.ellipse(48, 56, 44, 30, s[1]); cv.ellipse(48, 54, 43, 28, s[3]); cv.ellipse(48, 55, 37, 23, s[1])
        cv.ellipse(48, 56, 36, 22, wa[2])
        for _ in range(40):
            a = rnd.random() * 6.28; r = rnd.random()
            cv.set(int(48 + math.cos(a) * 34 * r), int(56 + math.sin(a) * 20 * r), wa[3])
        cv.rect(43, 26, 10, 32, s[2]); cv.vline(43, 26, 32, s[4]); cv.vline(52, 26, 32, s[1])
        cv.ellipse(48, 28, 14, 6, s[1]); cv.ellipse(48, 27, 13, 5, s[3]); cv.ellipse(48, 28, 10, 3, wa[2])
        for i in range(14):
            cv.set(48, 22 - i // 2, wa[4]); cv.set(47 - i // 3, 16 + i, wa[3]); cv.set(49 + i // 3, 16 + i, wa[3])
        cv.rect(46, 10, 4, 6, wa[4])
    elif kind == 'bench':
        cv = Canvas(2 * T, T); w = PAL['wood']
        cv.rect(4, 10, 56, 4, w[3]); cv.rect(4, 14, 56, 2, w[1])
        cv.rect(4, 18, 56, 5, w[2]); cv.hline(4, 18, 56, w[4])
        for px in (8, 52): cv.rect(px, 23, 4, 7, w[1])
    elif kind == 'board':
        cv = Canvas(2 * T, 2 * T); w = PAL['wood']
        for px in (10, 50): cv.rect(px, 12, 4, 50, w[1]); cv.vline(px, 12, 50, w[2])
        cv.rect(6, 6, 52, 36, w[3]); cv.rect(8, 8, 48, 32, w[2])
        cv.rect(4, 3, 56, 4, PAL['roof_red'][2]); cv.hline(4, 6, 56, PAL['roof_red'][1])
        for (x, y, c) in ((12, 12, 'cloth_w'), (26, 14, 'cloth_y'), (40, 11, 'cloth_w'), (16, 26, 'cloth_y'), (34, 26, 'cloth_w')):
            cv.rect(x, y, 11, 10, PAL[c][3]); cv.hline(x + 2, y + 3, 7, PAL['wood'][1]); cv.hline(x + 2, y + 6, 5, PAL['wood'][1])
            cv.set(x + 5, y, PAL['red'][3])
    elif kind == 'hay':
        cv = Canvas(T, T); p = PAL['cloth_y']
        cv.ellipse(16, 20, 13, 9, p[1]); cv.ellipse(15, 18, 11, 7, p[2])
        for _ in range(30):
            x, y = rnd.randrange(4, 28), rnd.randrange(11, 28)
            if cv.get(x, y)[3]: cv.set(x, y, rnd.choice([p[3], p[1], p[4]]))
    elif kind == 'torch':
        cv = Canvas(T, T); w = PAL['wood']
        cv.rect(15, 12, 3, 18, w[1]); cv.rect(13, 10, 7, 3, w[0])
        cv.ellipse(16, 7, 4, 5, PAL['red'][3]); cv.ellipse(16, 8, 2, 3, PAL['cloth_y'][4])
    else:
        raise ValueError(kind)
    cv.outline()
    return cv


# ---------------------------------------------------------------- packing
class Sheet:
    def __init__(self):
        self.rows = []          # occupancy grid
        self.items = []
        self.solid = set()
        self.props = {}         # tile id -> dict of extra properties

    def _free(self, c, r, w, h):
        for y in range(r, r + h):
            while len(self.rows) <= y:
                self.rows.append([False] * COLS)
            for x in range(c, c + w):
                if x >= COLS or self.rows[y][x]:
                    return False
        return True

    def add(self, name, cv, solid='auto', stamp=True, newline=False, terrain=None):
        w, h = cv.w // T, cv.h // T
        r = 0
        if newline:
            r = len(self.rows)
        while True:
            for c in range(COLS - w + 1):
                if self._free(c, r, w, h):
                    for y in range(r, r + h):
                        for x in range(c, c + w):
                            self.rows[y][x] = True
                    self.items.append((name, c, r, w, h, cv, stamp))
                    for y in range(h):
                        for x in range(w):
                            tid = (r + y) * COLS + c + x
                            if solid is True:
                                self.solid.add(tid)
                            elif solid == 'auto':
                                n = sum(1 for yy in range(T) for xx in range(T)
                                        if cv.px[x * T + xx, y * T + yy][3] not in SHADOW_ALPHAS)
                                if n > T * T * .25:
                                    self.solid.add(tid)
                            if terrain:
                                self.props.setdefault(tid, {})['terrain'] = terrain
                    return c, r
            r += 1


def build(png_name='town.png', tsj_name='town.tsj'):
    rnd = random.Random(7)
    sh = Sheet()
    terrains = []

    # --- ground textures (row 0)
    for kind, n in (('grass', 4), ('dirt', 2), ('cobble', 2), ('plaza', 2), ('sand', 1), ('wood', 1)):
        for i in range(n):
            sh.add(f'{kind} {i + 1}', texture(kind, rnd), solid=False, stamp=False, terrain=kind)
    g = texture('grass', rnd)
    fl = prop('flowers', rnd)
    g.paste(fl, 0, 0)
    sh.add('grass flowers', g, solid=False, stamp=False, terrain='grass')
    grass_ids = [0, 1, 2, 3]
    sh.add('water 1', texture('water', rnd), solid=True, stamp=False, terrain='water')
    sh.add('water 2', texture('water', rnd), solid=True, stamp=False, terrain='water')

    # --- blended edges: each set is a 3x3 block plus 4 inner corners
    for inner, label in (('dirt', 'Dirt path'), ('cobble', 'Cobble road'), ('water', 'Pond'), ('plaza', 'Plaza')):
        water = inner == 'water'
        block = Canvas(3 * T, 3 * T)
        for i, (_, sides) in enumerate(NINE):
            t = blend_tile(inner, 'grass', sides, None, rnd, water=water)
            block.paste(t, (i % 3) * T, (i // 3) * T)
        c9, r9 = sh.add(f'{label} (edges)', block, solid=water, stamp=False, terrain=inner)
        corners = Canvas(2 * T, 2 * T)
        order = ('br', 'bl', 'tr', 'tl')
        for i, n in enumerate(order):
            t = blend_tile(inner, 'grass', set(), n, rnd, water=water)
            corners.paste(t, (i % 2) * T, (i // 2) * T)
        c4, r4 = sh.add(f'{label} (inner corners)', corners, solid=water, stamp=False, terrain=inner)
        tiles = {k: (r9 + i // 3) * COLS + c9 + i % 3 for i, (k, _) in enumerate(NINE)}
        for i, n in enumerate(order):
            tiles['i' + n] = (r4 + i // 2) * COLS + c4 + i % 2
        terrains.append({'name': label, 'tiles': tiles})

    # --- buildings
    sh.add('Town Hall', town_hall(rnd), newline=True)
    sh.add('Castle', castle(rnd))
    sh.add('Clan Hall', clan_hall(rnd))
    sh.add('House (red roof)', house(3, 3, 'roof_red', rnd, chimney_at=.68, windows=2))
    sh.add('House (blue roof)', house(4, 3, 'roof_blue', rnd, chimney_at=.2, windows=2))
    sh.add('House (green roof)', house(3, 3, 'roof_green', rnd, windows=1, chimney_at=.15))
    sh.add('Cottage (brown roof)', house(3, 3, 'roof_brown', rnd, wall='stone', windows=2))
    inn_sign = [(1, 1), (2, 1), (3, 1), (2, 2), (2, 3), (1, 3), (3, 3)]
    sh.add('Inn', house(5, 4, 'roof_red', rnd, chimney_at=.75, windows=4, sign=inn_sign, door_w=12))
    sh.add('Smithy', house(4, 3, 'roof_slate', rnd, wall='stone', chimney_at=.7, windows=1,
                            sign=[(1, 1), (2, 1), (3, 1), (4, 1), (2, 2), (3, 2), (3, 3)]))
    for cloth, nm in (('red', 'red'), ('blue', 'blue'), ('cloth_y', 'yellow'), ('cloth_g', 'green'), ('cloth_p', 'purple')):
        sh.add(f'Market stall ({nm})', market_stall(rnd, cloth))

    # --- props
    sh.add('Oak tree', tree(rnd))
    sh.add('Pine tree', tree(rnd, pine=True))
    sh.add('Fountain', prop('fountain', rnd))
    sh.add('Well', prop('well', rnd))
    sh.add('Notice board', prop('board', rnd))
    sh.add('Bench', prop('bench', rnd))
    sh.add('Lamp post', prop('lamp', rnd))
    for k, nm, solid in (('bush', 'Bush', True), ('rock', 'Rock', True), ('flowers', 'Flowers', False),
                         ('flowers', 'Flowers 2', False), ('fence_h', 'Fence', True), ('fence_v', 'Fence (side)', True),
                         ('fence_post', 'Fence post', True), ('barrel', 'Barrel', True), ('crate', 'Crate', True),
                         ('sign', 'Signpost', True), ('hay', 'Hay bale', True), ('torch', 'Torch', True)):
        sh.add(nm, prop(k, rnd), solid=solid)

    rows = len(sh.rows)
    img = Image.new('RGBA', (COLS * T, rows * T), (0, 0, 0, 0))
    stamps = []
    for name, c, r, w, h, cv, stamp in sh.items:
        img.paste(cv.im, (c * T, r * T), cv.im)
        if stamp:
            stamps.append({'name': name, 'x': c, 'y': r, 'w': w, 'h': h})
    os.makedirs(OUT_DIR, exist_ok=True)
    img.save(os.path.join(OUT_DIR, png_name))
    if not tsj_name:
        print(f'{png_name} written')
        return

    tiles = []
    for tid in sorted(set(sh.solid) | set(sh.props)):
        props = []
        if tid in sh.solid:
            props.append({'name': 'solid', 'type': 'bool', 'value': True})
        for k, v in sh.props.get(tid, {}).items():
            props.append({'name': k, 'type': 'string', 'value': v})
        tiles.append({'id': tid, 'properties': props})
    tsj = {
        'type': 'tileset', 'version': '1.10', 'tiledversion': '1.10.2',
        'name': 'town', 'image': png_name,
        'imagewidth': COLS * T, 'imageheight': rows * T,
        'tilewidth': T, 'tileheight': T, 'columns': COLS, 'tilecount': COLS * rows,
        'margin': 0, 'spacing': 0,
        'properties': [
            {'name': 'stamps', 'type': 'string', 'value': json.dumps(stamps)},
            {'name': 'terrains', 'type': 'string', 'value': json.dumps({'base': grass_ids, 'sets': terrains})},
        ],
        'tiles': tiles,
    }
    with open(os.path.join(OUT_DIR, tsj_name), 'w') as f:
        json.dump(tsj, f, indent=1)
    print(f'town.png {COLS * T}x{rows * T}, {len(stamps)} stamps, {len(sh.solid)} solid tiles')


if __name__ == '__main__':
    import sys
    # placeholder art only (the detailed set is make_town_tiles_hd.py)
    build(*(sys.argv[1:3] or ['town_v1.png', '']))
