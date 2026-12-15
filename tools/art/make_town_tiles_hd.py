"""Detailed town tileset for Hollowmere (replaces the flat placeholder art).

Same sheet layout and tile ids as make_town_tiles.py, so maps keep working;
this file only swaps in more detailed drawing: hue-shifted colour ramps, light
from the top-left, clustered textures, per-stone / per-shingle shading and 1px
dark outlines like the character sprites.

Run:  python3 tools/art/make_town_tiles_hd.py      -> client/tiles/town.png + town.tsj
"""
import colorsys
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(__file__))
import make_town_tiles as base  # noqa: E402
from make_town_tiles import Canvas, T, OUTLINE, NINE  # noqa: E402,F401

# ------------------------------------------------------------------ colour ramps
def ramp(hexs, n=7, hue_shift=0.035, sat_boost=0.10):
    """7-step ramp from dark to light. Shadows drift toward blue/purple,
    highlights toward warm yellow, like hand-made pixel palettes."""
    hexs = hexs.lstrip('#')
    r, g, b = (int(hexs[i:i + 2], 16) / 255 for i in (0, 2, 4))
    h, s, v = colorsys.rgb_to_hsv(r, g, b)
    out = []
    for i in range(n):
        t = i / (n - 1) - 0.5                      # -0.5 .. 0.5
        hh = h
        # shift hue: shadows toward 0.66 (blue), lights toward 0.14 (yellow)
        target = 0.68 if t < 0 else 0.13
        d = ((target - h + 0.5) % 1) - 0.5
        hh = (h + d * abs(t) * 2 * hue_shift * 6) % 1
        ss = max(0, min(1, s + (sat_boost if t < 0 else -sat_boost * 1.4) * abs(t) * 2))
        vv = max(0, min(1, v * (1 + t * 1.25)))
        rr, gg, bb = colorsys.hsv_to_rgb(hh, ss, vv)
        out.append((int(rr * 255), int(gg * 255), int(bb * 255), 255))
    return out


R = {
    'grass': ramp('568c3a', sat_boost=.04), 'grass2': ramp('6fa548'),
    'dirt': ramp('9a7650'), 'cobble': ramp('7f7b78', hue_shift=.02), 'plaza': ramp('b4a78c', hue_shift=.02),
    'water': ramp('3d7fae', hue_shift=.02), 'sand': ramp('d2bb84'), 'wood': ramp('8f5b33'),
    'wood_l': ramp('a8784a'), 'log': ramp('74492a'),
    'roof_red': ramp('b0472f'), 'roof_blue': ramp('41639a'), 'roof_green': ramp('557a3e'),
    'roof_slate': ramp('5a5f70', hue_shift=.02), 'roof_brown': ramp('7a4e2c'),
    'stone': ramp('b9ad96', hue_shift=.02), 'castle': ramp('858b9a', hue_shift=.02),
    'plaster': ramp('e6d8b6', sat_boost=.05), 'glass': ramp('4d7ea3'),
    'leaf': ramp('467f35'), 'pine': ramp('2d6247'), 'gold': ramp('d1a64e'), 'iron': ramp('5d5f66', hue_shift=.01),
    'red': ramp('b23a30'), 'blue': ramp('34579e'), 'yellow': ramp('dcb43c'), 'cloth_w': ramp('eee6d2', sat_boost=.03),
    'green': ramp('3f8146'), 'purple': ramp('6d3f8f'), 'moss': ramp('5e7d34'), 'flame': ramp('f0a03a'),
}
OL = OUTLINE  # dark brown outline, same as the sprites


def mix(a, b, t):
    return tuple(int(a[i] * (1 - t) + b[i] * t) for i in range(3)) + (255,)


# ------------------------------------------------------------------ noise
class Noise:
    """Tileable value noise. period in pixels; wraps so tiles repeat seamlessly."""
    def __init__(self, seed, cell, period=T):
        self.cell, self.period = cell, period
        n = max(1, period // cell)
        rnd = random.Random(seed)
        self.n = n
        self.g = [[rnd.random() for _ in range(n)] for _ in range(n)]

    def __call__(self, x, y):
        c = self.cell
        fx, fy = x / c, y / c
        x0, y0 = int(math.floor(fx)), int(math.floor(fy))
        tx, ty = fx - x0, fy - y0
        tx, ty = tx * tx * (3 - 2 * tx), ty * ty * (3 - 2 * ty)
        n = self.n
        a = self.g[y0 % n][x0 % n]; b = self.g[y0 % n][(x0 + 1) % n]
        cc = self.g[(y0 + 1) % n][x0 % n]; d = self.g[(y0 + 1) % n][(x0 + 1) % n]
        return (a * (1 - tx) + b * tx) * (1 - ty) + (cc * (1 - tx) + d * tx) * ty


def fbm(seed, period=T):
    n1, n2, n3 = Noise(seed, 16, period), Noise(seed + 1, 8, period), Noise(seed + 2, 4, period)
    return lambda x, y: n1(x, y) * .55 + n2(x, y) * .3 + n3(x, y) * .15


def bayer(x, y):
    return [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]][y % 4][x % 4] / 16


def tone(rmp, v, x, y, lo=1, hi=5):
    """Pick a ramp colour for value v (0..1) with ordered dithering between steps."""
    f = lo + v * (hi - lo)
    i = int(f)
    fr = f - i
    # clean colour clusters; dither only in a narrow band between two steps
    if fr < .38: pass
    elif fr > .62: i += 1
    else: i += 1 if (x + y) % 2 == 0 else 0
    return rmp[max(0, min(len(rmp) - 1, i))]


# ------------------------------------------------------------------ voronoi stones
def voronoi_stones(w, h, cell, rnd, wrap=True):
    pts = []
    for gy in range(0, h, cell):
        for gx in range(0, w, cell):
            pts.append((gx + rnd.uniform(.15, .85) * cell, gy + rnd.uniform(.15, .85) * cell, rnd.random()))
    out = [[None] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            best = [(1e9, None), (1e9, None)]
            for i, (px, py, _) in enumerate(pts):
                dx = abs(x + .5 - px); dy = abs(y + .5 - py)
                if wrap:
                    dx = min(dx, w - dx); dy = min(dy, h - dy)
                d = math.hypot(dx * 1.0, dy * 1.15)
                if d < best[0][0]:
                    best = [(d, i), best[0]]
                elif d < best[1][0]:
                    best[1] = (d, i)
            i = best[0][1]
            px, py, k = pts[i]
            dx = x + .5 - px; dy = y + .5 - py
            if wrap:
                dx = (dx + w / 2) % w - w / 2; dy = (dy + h / 2) % h - h / 2
            out[y][x] = (i, best[1][0] - best[0][0], dx, dy, k)
    return out


# ------------------------------------------------------------------ terrain
def texture(kind, rnd, w=T, h=T):
    cv = Canvas(w, h)
    seed = rnd.randrange(1 << 30)
    if kind == 'grass':
        g = R['grass']
        nz = fbm(seed, w)
        for y in range(h):
            for x in range(w):
                cv.set(x, y, tone(g, nz(x, y), x, y, 2.3, 3.9))
        # tufts: little V shapes with lit tips
        for _ in range(w * h // 70):
            x, y = rnd.randrange(w), rnd.randrange(h)
            cv.set(x % w, (y + 2) % h, g[1])
            cv.set(x % w, (y + 1) % h, g[3]); cv.set(x % w, y % h, g[5])
            if rnd.random() < .6:
                cv.set((x - 1) % w, (y + 1) % h, g[4]); cv.set((x - 1) % w, (y + 2) % h, g[2])
            if rnd.random() < .4:
                cv.set((x + 1) % w, (y + 1) % h, g[4])
        for _ in range(w * h // 300):          # clover / tiny specks
            x, y = rnd.randrange(w), rnd.randrange(h)
            cv.set(x, y, g[6] if rnd.random() < .5 else R['yellow'][5])
    elif kind in ('dirt', 'sand'):
        d = R[kind]
        nz = fbm(seed, w)
        for y in range(h):
            for x in range(w):
                cv.set(x, y, tone(d, nz(x, y), x, y, 2.3, 4))
        for _ in range(w * h // 300):          # pebbles with light and shadow
            x, y = rnd.randrange(w - 3), rnd.randrange(h - 3)
            s = R['cobble']
            cv.set(x, y, s[5]); cv.set(x + 1, y, s[4]); cv.set(x, y + 1, s[4]); cv.set(x + 1, y + 1, s[3])
            cv.set(x + 2, y + 1, d[1]); cv.set(x + 1, y + 2, d[1]); cv.set(x + 2, y + 2, d[0])
        for _ in range(3):                    # faint cracks / ruts
            x, y = rnd.randrange(w), rnd.randrange(h)
            for i in range(rnd.randrange(3, 7)):
                cv.set((x + i) % w, (y + (i // 3)) % h, d[1])
    elif kind == 'cobble':
        c = R['cobble']
        st = voronoi_stones(w, h, 8, rnd)
        tones = {}
        for y in range(h):
            for x in range(w):
                i, edge, dx, dy, k = st[y][x]
                if edge < 1.1:
                    cv.set(x, y, c[0] if edge < .55 else c[1])
                    continue
                base = .35 + k * .3
                light = (-dx - dy) * .045            # top-left lit, rounded
                rim = .25 if edge < 2.1 else 0
                v = base + light - rim * (1 if dx + dy > 0 else -.6)
                cv.set(x, y, tone(c, max(0, min(1, v)), x, y, 1.8, 4.8))
        for _ in range(6):                     # moss in the cracks
            x, y = rnd.randrange(w), rnd.randrange(h)
            if st[y][x][1] < 1.1:
                cv.set(x, y, R['moss'][3])
    elif kind == 'plaza':
        p = R['plaza']
        nz = fbm(seed, w)
        for sy in range(0, h, 16):
            for sx in range(0, w, 16):
                k = rnd.random()
                for yy in range(16):
                    for xx in range(16):
                        x, y = sx + xx, sy + yy
                        if xx == 0 or yy == 0:
                            cv.set(x, y, p[1]); continue
                        v = .45 + k * .2 + (nz(x, y) - .5) * .35
                        if xx == 1 or yy == 1: v += .25
                        if xx == 15 or yy == 15: v -= .28
                        cv.set(x, y, tone(p, max(0, min(1, v)), x, y, 1.6, 5.6))
                if rnd.random() < .5:            # a hairline crack
                    x, y = sx + rnd.randrange(3, 12), sy + rnd.randrange(3, 12)
                    for i in range(rnd.randrange(3, 6)):
                        cv.set(x + i, y + (i * 2) // 3, p[2])
    elif kind == 'water':
        wa = R['water']
        nz = fbm(seed, w)
        for y in range(h):
            for x in range(w):
                cv.set(x, y, tone(wa, nz(x, y) * .9, x, y, 1.6, 3.6))
        for _ in range(5):                       # ripple arcs
            x, y = rnd.randrange(w), rnd.randrange(2, h - 2)
            ln = rnd.choice([4, 5, 6, 7])
            for i in range(ln):
                yy = y - (1 if 0 < i < ln - 1 else 0)
                cv.set((x + i) % w, yy, wa[4])
            cv.set((x + 1) % w, y + 1, wa[2])
        for _ in range(3):
            cv.set(rnd.randrange(w), rnd.randrange(h), wa[6])
    elif kind == 'wood':
        wd = R['wood']
        for y in range(h):
            for x in range(w):
                plank = y // 8
                v = .5 + math.sin((x + plank * 11) * .6 + plank) * .08
                yy = y % 8
                if yy == 0: v = .78
                if yy == 7: v = .12
                cv.set(x, y, tone(wd, v, x, y, 1, 5))
        for p_ in range(h // 8):
            j = rnd.randrange(w)
            cv.vline(j, p_ * 8, 7, wd[1])
            cv.set((j + 3) % w, p_ * 8 + 3, wd[0]); cv.set((j - 3) % w, p_ * 8 + 4, wd[0])  # nails
    return cv


def blend_tile(inner, outer, sides, notch, rnd, d=6, rim=True, water=False):
    """Inner texture surrounded by grass, with an organic edge, a dark rim and
    grass blades overhanging the edge."""
    a = texture(inner, rnd)
    b = texture(outer, rnd)
    jn = Noise(7, 8)
    j1 = lambda t: int(jn(t, 3) * 3.2)
    j2 = lambda t: int(jn(t, 19) * 3.2)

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

    mask = [[is_outer(x, y) for x in range(T)] for y in range(T)]
    cv = Canvas(T, T)
    ri, g = R[inner], R['grass']
    near = lambda x, y, r: any(0 <= x + dx < T and 0 <= y + dy < T and mask[y + dy][x + dx]
                               for dx in range(-r, r + 1) for dy in range(-r, r + 1) if abs(dx) + abs(dy) == r)
    for y in range(T):
        for x in range(T):
            if mask[y][x]:
                c = b.px[x, y]
                # grass edge: a darker line where it meets the path
                if any(0 <= x + dx < T and 0 <= y + dy < T and not mask[y + dy][x + dx] for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
                    c = g[1] if water else g[2]
                cv.set(x, y, c)
            else:
                c = a.px[x, y]
                if near(x, y, 1):
                    c = R['dirt'][1] if water else mix(ri[1], ri[2], .5)   # wet bank / shadow rim
                elif water and near(x, y, 2):
                    c = R['water'][1]
                elif water and near(x, y, 3):
                    c = R['water'][4] if (x + y) % 3 else R['water'][3]   # foam line
                elif near(x, y, 2) and inner != 'water':
                    c = mix(c, ri[1], .45)                                   # soft shadow under grass lip
                cv.set(x, y, c)
    # grass blades poking over the edge
    for _ in range(9):
        x, y = rnd.randrange(1, T - 1), rnd.randrange(1, T - 1)
        if mask[y][x] and not all(mask[y + dy][x + dx] for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
            for dx, dy in ((0, 1), (1, 0), (0, -1), (-1, 0)):
                nx, ny = x + dx, y + dy
                if 0 <= nx < T and 0 <= ny < T and not mask[ny][nx]:
                    cv.set(nx, ny, g[4]); break
    return cv


# ------------------------------------------------------------------ building parts
def roof(cv, x, y, w, h, rp, rnd, ridge=True):
    """Shingled roof plane. Rows of rounded shingles, each lit on its top-left,
    darker toward the eave, light falling from the left."""
    row = 5
    for yy in range(h):
        for xx in range(w):
            cv.set(x + xx, y + yy, rp[2])
    rows = list(range(y + 3, y + h - 2, row))
    for r, ry in enumerate(rows):
        off = 0 if r % 2 == 0 else 3
        depth = (ry - y) / max(1, h)
        for sx in range(x - 6 + off, x + w, 6):
            k = rnd.random()
            for yy in range(row):
                for xx in range(6):
                    px, py = sx + xx, ry + yy
                    if px < x or px >= x + w or py >= y + h - 2:
                        continue
                    across = (px - x) / max(1, w)
                    v = .62 - depth * .3 - across * .18 + (k - .5) * .14
                    if yy == 0: v += .2
                    if xx == 0: v -= .22
                    if yy == row - 1: v -= .32
                    if yy >= row - 2 and xx in (0, 5): v -= .35     # rounded shingle bottoms
                    if yy == 1 and 1 <= xx <= 3: v += .12
                    cv.set(px, py, tone(rp, max(0, min(1, v)), px, py, .6, 5.6))
            if rnd.random() < .05:   # a moss speck or chipped shingle
                cv.set(sx + 2, ry + 2, R['moss'][4] if rnd.random() < .5 else rp[1])
    if ridge:
        cv.hline(x, y, w, rp[6]); cv.hline(x, y + 1, w, rp[5]); cv.hline(x, y + 2, w, rp[2])
        for xx in range(x, x + w, 4):
            cv.set(xx, y + 1, rp[3])
    # eave: a thick dark lip and its shadow
    cv.hline(x, y + h - 2, w, rp[1]); cv.hline(x, y + h - 1, w, rp[0])
    # gable trims on the sides
    for yy in range(y, y + h):
        cv.set(x, yy, rp[1]); cv.set(x + 1, yy, rp[4] if yy % 2 else rp[3])
        cv.set(x + w - 1, yy, rp[0]); cv.set(x + w - 2, yy, rp[1])


def plaster(cv, x, y, w, h, rnd, beams=True):
    p, wd = R['plaster'], R['wood']
    nz = fbm(rnd.randrange(1 << 30), 64)
    for yy in range(h):
        for xx in range(w):
            v = .52 + (nz(xx, yy) - .5) * .4 - (xx / w) * .12
            cv.set(x + xx, y + yy, tone(p, v, xx, yy, 2, 5.4))
    if beams:
        def beam_v(bx):
            for yy in range(h):
                cv.set(bx, y + yy, wd[1]); cv.set(bx + 1, y + yy, wd[3] if yy % 5 else wd[2]); cv.set(bx + 2, y + yy, wd[2]); cv.set(bx + 3, y + yy, wd[0])
        def beam_h(by):
            for xx in range(w):
                cv.set(x + xx, by, wd[4] if xx % 7 else wd[3]); cv.set(x + xx, by + 1, wd[2]); cv.set(x + xx, by + 2, wd[0])
        beam_h(y)
        beam_v(x); beam_v(x + w - 4)
        mid = h // 2 + y
        beam_h(mid - 1)
        # diagonal braces in the upper panels
        for bx0, dirn in ((x + 4, 1), (x + w - 5, -1)):
            for i in range(min(8, mid - y - 3)):
                cv.set(bx0 + i * dirn, y + 3 + i, wd[2]); cv.set(bx0 + (i + 1) * dirn, y + 3 + i, wd[1])


def bricks(cv, x, y, w, h, sp, rnd, bw=8, bh=4, gradient=True):
    cv.rect(x, y, w, h, sp[1])
    for r, yy in enumerate(range(y, y + h, bh)):
        off = 0 if r % 2 == 0 else bw // 2
        for xx in range(x - off, x + w, bw):
            k = rnd.random()
            for py in range(yy, min(yy + bh - 1, y + h)):
                for px in range(max(x, xx), min(xx + bw - 1, x + w)):
                    v = .5 + (k - .5) * .28
                    if gradient: v -= ((px - x) / max(1, w)) * .15
                    if py == yy: v += .22
                    if px == xx + bw - 2: v -= .18
                    cv.set(px, py, tone(sp, max(0, min(1, v)), px, py, 1.6, 5.6))
            if rnd.random() < .07:
                cv.set(max(x, xx) + 2, yy + 1, sp[1])


def cylinder(cv, x, y, w, h, sp, rnd, bh=5):
    """Round tower wall: bricks shaded light-left to dark-right."""
    for r, yy in enumerate(range(y, y + h, bh)):
        off = 0 if r % 2 == 0 else 4
        for px in range(x, x + w):
            t = (px - x) / max(1, w - 1)
            curve = math.sin(t * math.pi)
            v = .78 - t * .62 + curve * .1
            for py in range(yy, min(yy + bh, y + h)):
                vv = v
                if py == yy + bh - 1 or (px - x + off) % 9 == 0: vv -= .28
                elif py == yy: vv += .1
                cv.set(px, py, tone(sp, max(0, min(1, vv)), px, py, 1.2, 5.8))


def win(cv, x, y, w=8, h=10, shutters=True, box=False, arch=False):
    g, wd, st = R['glass'], R['wood'], R['stone']
    cv.rect(x - 2, y - 2, w + 4, h + 4, st[2])                # stone surround
    cv.hline(x - 2, y - 2, w + 4, st[5]); cv.vline(x - 2, y - 2, h + 4, st[4]); cv.vline(x + w + 1, y - 2, h + 4, st[1])
    cv.rect(x - 1, y - 1, w + 2, h + 2, wd[1])
    for yy in range(h):
        for xx in range(w):
            v = .3 + (yy / h) * .25 + (.35 if xx + yy < 4 or (xx - yy) in (2, 3) else 0)
            cv.set(x + xx, y + yy, tone(g, min(1, v), xx, yy, 1, 5))
    cv.rect(x, y, w, 2, R['red'][2] if box else g[1])            # curtain or shade
    cv.vline(x + w // 2, y, h, wd[3]); cv.hline(x, y + h // 2, w, wd[3])
    cv.set(x + 1, y + 2, g[6])
    cv.hline(x - 2, y + h + 1, w + 4, st[5]); cv.hline(x - 2, y + h + 2, w + 4, st[1])   # sill
    if arch:
        for xx in range(w):
            if xx in (0, w - 1):
                cv.set(x + xx, y, st[2])
    if shutters:
        for sx, side in ((x - 5, 0), (x + w + 2, 1)):
            cv.rect(sx, y - 1, 3, h + 2, wd[2 + side])
            cv.vline(sx + (2 if side == 0 else 0), y - 1, h + 2, wd[1])
            cv.hline(sx, y + 1, 3, wd[1]); cv.hline(sx, y + h - 2, 3, wd[1])
    if box:
        cv.rect(x - 1, y + h + 3, w + 2, 3, wd[2]); cv.hline(x - 1, y + h + 5, w + 2, wd[0])
        for i in range(w + 2):
            cv.set(x - 1 + i, y + h + 2, R['leaf'][3 + (i % 2)])
            if i % 3 == 1:
                cv.set(x - 1 + i, y + h + 1, (R['red'] if i % 2 else R['yellow'])[4])


def door(cv, x, y, w=10, h=16, double=False, wood='wood'):
    wd, st, ir = R[wood], R['stone'], R['iron']
    # stone frame with an arch and keystone
    cv.rect(x - 2, y - 2, w + 4, h + 2, st[2])
    for xx in range(w + 4):
        cv.set(x - 2 + xx, y - 2, st[5] if xx % 3 else st[3])
    cv.rect(x + w // 2 - 1, y - 3, 3, 3, st[4]); cv.set(x + w // 2 + 1, y - 1, st[1])
    for yy in range(h):
        for xx in range(w):
            if yy == 0 and xx in (0, w - 1):
                cv.set(x + xx, y + yy, st[1]); continue
            plank = (xx * 4) // w if not double else (xx * 6) // w
            v = .48 + (plank % 2) * .1 - (xx / w) * .12 + (.04 if yy % 6 == 0 else 0)
            if (xx * (6 if double else 4)) % w == 0: v = .15
            cv.set(x + xx, y + yy, tone(wd, v, xx, yy, 1, 5))
    for by in (y + 3, y + h - 5):                       # iron bands with studs
        cv.hline(x, by, w, ir[2]); cv.hline(x, by + 1, w, ir[1])
        for sx in range(x + 1, x + w - 1, 3):
            cv.set(sx, by, ir[5])
    if double:
        cv.vline(x + w // 2, y, h, wd[0])
        cv.set(x + w // 2 - 2, y + h // 2, R['gold'][5]); cv.set(x + w // 2 + 1, y + h // 2, R['gold'][5])
    else:
        cv.set(x + w - 3, y + h // 2, R['gold'][5]); cv.set(x + w - 3, y + h // 2 + 1, R['gold'][2])
    cv.rect(x - 3, y + h, w + 6, 2, st[3]); cv.hline(x - 3, y + h, w + 6, st[5]); cv.hline(x - 3, y + h + 1, w + 6, st[1])


def foundation(cv, x, y, w, h=4):
    st = R['stone']
    rnd = random.Random(x * 31 + y)
    cv.rect(x, y, w, h, st[1])
    xx = x
    while xx < x + w:
        sw = rnd.choice([4, 5, 6, 7])
        k = rnd.random()
        for py in range(y, y + h - 1):
            for px in range(xx, min(xx + sw - 1, x + w)):
                v = .45 + k * .2 + (.2 if py == y else 0) - (.15 if px == xx + sw - 2 else 0)
                cv.set(px, py, tone(st, v, px, py, 1, 5))
        xx += sw


def chimney(cv, x, y, h=14):
    st = R['stone']
    bricks(cv, x, y, 9, h, st, random.Random(x), 5, 3)
    cv.rect(x - 1, y - 2, 11, 3, st[4]); cv.hline(x - 1, y - 2, 11, st[6]); cv.hline(x - 1, y, 11, st[1])
    cv.rect(x + 2, y - 3, 5, 1, OL)


def banner(cv, x, y, w, h, cp, emblem='gold'):
    wd = R['wood']
    cv.hline(x - 2, y - 1, w + 4, wd[1]); cv.set(x - 2, y - 1, wd[4]); cv.set(x + w + 1, y - 1, wd[4])
    for yy in range(h):
        for xx in range(w):
            if yy > h - 4 and abs(xx - (w - 1) / 2) < (yy - (h - 4)) + .5:
                continue
            fold = math.sin(xx / max(1, w - 1) * math.pi * 2) * .14
            v = .55 + fold - (xx / w) * .2
            if xx == 0: v = .25
            if xx == w - 1: v = .12
            cv.set(x + xx, y + yy, tone(cp, v, xx, yy, 1, 5))
    e = R[emblem]
    cx = x + w // 2
    cv.set(cx, y + 3, e[5]); cv.set(cx - 1, y + 4, e[4]); cv.set(cx, y + 4, e[6]); cv.set(cx + 1, y + 4, e[3]); cv.set(cx, y + 5, e[2])
    cv.hline(x, y + 1, w, e[3])


def cast_shadow(cv, x, y, w, h):
    """Soft ground shadow on the right/bottom of a building (inside its own tiles)."""
    for yy in range(y, y + h):
        for xx in range(x, x + w):
            if cv.get(xx, yy)[3] == 0:
                cv.px[xx, yy] = (24, 30, 18, 70)


# ------------------------------------------------------------------ buildings
def house(tw, th, roof_kind, rnd, wall='plaster', chimney_at=None, windows=2, sign=None, door_w=10):
    W, H = tw * T, th * T
    cv = Canvas(W, H)
    roof_h = int(H * .52)
    wx, ww = 5, W - 10
    wall_y = roof_h - 2
    wall_h = H - 3 - wall_y - 4
    if wall == 'plaster':
        plaster(cv, wx, wall_y, ww, wall_h, rnd)
    else:
        bricks(cv, wx, wall_y, ww, wall_h, R['stone'], rnd, 8, 4)
    foundation(cv, wx - 1, H - 7, ww + 2, 5)
    if chimney_at is not None:
        chimney(cv, int(W * chimney_at), 2, 14)
    roof(cv, 1, 7, W - 2, roof_h - 7, R[roof_kind], rnd)
    # shadow under the eave
    for i, f in enumerate((.55, .7, .85)):
        for xx in range(wx, wx + ww):
            c = cv.get(xx, wall_y + 2 + i)
            if c[3]:
                cv.set(xx, wall_y + 2 + i, (int(c[0] * f * .92), int(c[1] * f * .9), int(c[2] * f), 255))
    dx = W // 2 - door_w // 2
    door(cv, dx, H - 7 - 16, door_w, 16)
    slots = [W // 4 - 4, 3 * W // 4 - 4] if windows == 2 else [W // 2 - 4] if windows == 1 else \
        [W // 6 - 4, W // 3 - 2, 2 * W // 3 - 6, 5 * W // 6 - 4]
    for i, sx in enumerate(slots):
        if abs(sx + 4 - W // 2) < 15:
            continue
        win(cv, sx, wall_y + 8, 8, 9, shutters=windows <= 2, box=i % 2 == 0)
    if sign:
        sx = dx + door_w + 5
        cv.hline(sx - 1, wall_y + 6, 12, R['iron'][1]); cv.vline(sx, wall_y + 6, 2, R['iron'][1]); cv.vline(sx + 9, wall_y + 6, 2, R['iron'][1])
        cv.rect(sx, wall_y + 8, 10, 8, R['wood'][1]); cv.rect(sx + 1, wall_y + 9, 8, 6, R['wood'][4])
        for (px, py) in sign:
            cv.set(sx + 2 + px, wall_y + 9 + py, R['gold'][5])
    cv.outline()
    return cv


def town_hall(rnd):
    W, H = 6 * T, 6 * T
    cv = Canvas(W, H)
    st, sl = R['stone'], R['roof_slate']
    roof_y, roof_h = 50, 52
    wall_y = roof_y + roof_h - 2
    bricks(cv, 6, wall_y, W - 12, H - 7 - wall_y, st, rnd, 12, 5)
    foundation(cv, 5, H - 8, W - 10, 6)
    roof(cv, 2, roof_y, W - 4, roof_h, sl, rnd)
    for i, f in enumerate((.55, .7, .85)):
        for xx in range(6, W - 6):
            c = cv.get(xx, wall_y + 2 + i)
            if c[3]: cv.set(xx, wall_y + 2 + i, (int(c[0] * f), int(c[1] * f), int(c[2] * f * 1.05), 255))
    # clock tower
    tx, tw = W // 2 - 22, 44
    bricks(cv, tx, 22, tw, roof_y + 10 - 22, st, rnd, 8, 4)
    cv.vline(tx, 22, roof_y - 12, st[1]); cv.vline(tx + tw - 1, 22, roof_y - 12, st[0])
    cv.hline(tx - 2, 52, tw + 4, st[5]); cv.hline(tx - 2, 53, tw + 4, st[1])
    cx, cy = W // 2, 37
    cv.ellipse(cx, cy, 11, 11, st[1]); cv.ellipse(cx, cy, 10, 10, R['gold'][3]); cv.ellipse(cx, cy, 9, 9, R['cloth_w'][4])
    cv.ellipse(cx - 1, cy - 1, 7, 7, R['cloth_w'][5])
    for a in range(12):
        px, py = int(round(cx + math.cos(a * math.pi / 6) * 7.5)), int(round(cy + math.sin(a * math.pi / 6) * 7.5))
        cv.set(px, py, R['iron'][1])
    for i in range(6): cv.set(cx, cy - i, OL)
    for i in range(5): cv.set(cx + i, cy, OL)
    cv.set(cx, cy, R['gold'][5])
    for i in range(22):                       # pointed slate spire
        y = 21 - i
        half = int((tw / 2 + 5) * (1 - i / 22))
        for xx in range(W // 2 - half, W // 2 + half):
            t = (xx - (W // 2 - half)) / max(1, 2 * half)
            v = .7 - t * .55 + (.12 if (xx + y * 2) % 6 == 0 else 0) - (.15 if y % 4 == 0 else 0)
            cv.set(xx, y, tone(sl, max(0, min(1, v)), xx, y, .8, 5.6))
    cv.hline(tx - 5, 21, tw + 10, sl[5]); cv.hline(tx - 5, 22, tw + 10, sl[1])
    cv.vline(W // 2, 0, 5, R['gold'][4]); cv.set(W // 2, 0, R['gold'][6])
    # portico: pediment and four columns
    py = wall_y + 6
    cols = [W // 2 - 31, W // 2 - 19, W // 2 + 14, W // 2 + 26]
    for i in range(11):
        half = 38 - i * 3
        for xx in range(W // 2 - half, W // 2 + half):
            v = .7 - ((xx - (W // 2 - half)) / (2 * half)) * .25
            cv.set(xx, py + 7 - i, tone(st, v, xx, i, 2, 6))
    cv.hline(W // 2 - 38, py + 7, 76, st[1]); cv.hline(W // 2 - 38, py + 8, 76, st[6])
    cv.rect(W // 2 - 2, py, 4, 4, R['gold'][4]); cv.set(W // 2 - 1, py, R['gold'][6])
    for c0 in cols:
        ch = H - 8 - (py + 9)
        for xx in range(6):
            t = xx / 5
            v = .85 - t * .65
            for yy in range(ch):
                vv = v - (.12 if xx in (2, 4) else 0)
                cv.set(c0 + xx, py + 9 + yy, tone(st, vv, xx, yy, 1.5, 6))
        cv.rect(c0 - 1, py + 9, 8, 2, st[5]); cv.hline(c0 - 1, py + 10, 8, st[2])
        cv.rect(c0 - 1, H - 10, 8, 2, st[4]); cv.hline(c0 - 1, H - 9, 8, st[1])
    door(cv, W // 2 - 9, H - 8 - 22, 18, 22, double=True)
    for wx in (16, 34, W - 24, W - 42):
        win(cv, wx, wall_y + 15, 8, 14, shutters=False)
    banner(cv, W // 2 - 46, wall_y + 10, 8, 26, R['red'])
    banner(cv, W // 2 + 38, wall_y + 10, 8, 26, R['red'])
    cv.outline()
    return cv


def clan_hall(rnd):
    W, H = 5 * T, 5 * T
    cv = Canvas(W, H)
    lg, rf = R['log'], R['roof_green']
    roof_y, roof_h = 12, 76
    wall_y = roof_y + roof_h - 4
    # log wall: each log is a little cylinder, lit on top
    for yy in range(wall_y, H - 7, 5):
        for xx in range(6, W - 6):
            for i, v in enumerate((.78, .6, .48, .32, .1)):
                if yy + i < H - 7:
                    vv = v - ((xx - 6) / (W - 12)) * .12 + (.06 if (xx * 7 + yy) % 13 == 0 else 0)
                    cv.set(xx, yy + i, tone(lg, vv, xx, yy + i, 1, 6))
        for side in (6, W - 11):                      # log ends with rings
            if yy + 4 < H - 7:
                cv.ellipse(side + 2.5, yy + 2.5, 2.6, 2.4, R['wood_l'][4])
                cv.set(side + 2, yy + 2, R['wood_l'][2]); cv.set(side + 3, yy + 3, R['wood_l'][1])
    foundation(cv, 5, H - 8, W - 10, 6)
    roof(cv, 2, roof_y, W - 4, roof_h, rf, rnd)

    # carved crossed beams on the gable (dragon heads)
    for i in range(16):
        for sgn in (-1, 1):
            px = W // 2 + sgn * (4 + i)
            cv.set(px, roof_y - 3 + i // 2, lg[5]); cv.set(px, roof_y - 2 + i // 2, lg[2])
    for sgn in (-1, 1):
        hx = W // 2 + sgn * 20
        cv.rect(hx - 2, roof_y + 3, 4, 3, lg[4]); cv.set(hx + sgn, roof_y + 4, R['red'][5])
    cv.rect(W // 2 - 5, roof_y - 5, 10, 5, lg[3]); cv.hline(W // 2 - 5, roof_y - 5, 10, lg[6])
    for i, f in enumerate((.5, .65, .8, .9)):
        for xx in range(6, W - 6):
            c = cv.get(xx, wall_y + 2 + i)
            if c[3]: cv.set(xx, wall_y + 2 + i, (int(c[0] * f), int(c[1] * f), int(c[2] * f * 1.05), 255))
    door(cv, W // 2 - 10, H - 8 - 24, 20, 24, double=True)
    for sx, colr in ((20, 'red'), (44, 'blue'), (W - 32, 'yellow'), (W - 56, 'green')):
        c = R[colr]
        cx, cy = sx + 6, wall_y + 17
        cv.ellipse(cx, cy, 7.5, 7.5, OL); cv.ellipse(cx, cy, 6.5, 6.5, R['iron'][3])
        cv.ellipse(cx, cy, 5.5, 5.5, c[3]); cv.ellipse(cx - 1, cy - 1, 3.5, 3.5, c[4])
        cv.ellipse(cx, cy, 2, 2, R['gold'][4]); cv.set(cx - 1, cy - 1, R['gold'][6])
        cv.set(cx - 4, cy - 3, c[6])
    for tx in (W // 2 - 19, W // 2 + 17):             # torches with a glow
        cv.vline(tx, H - 30, 9, R['wood'][1]); cv.vline(tx + 1, H - 30, 9, R['wood'][3])
        cv.rect(tx - 1, H - 31, 4, 2, R['iron'][2])
        f = R['flame']
        cv.rect(tx - 1, H - 35, 4, 4, f[3]); cv.rect(tx, H - 37, 2, 3, f[5]); cv.set(tx, H - 38, f[6]); cv.set(tx + 1, H - 34, f[6])
        for yy in range(H - 42, H - 26):
            for xx in range(tx - 6, tx + 8):
                c = cv.get(xx, yy)
                if c[3] and math.hypot(xx - tx, yy - (H - 34)) < 7:
                    cv.set(xx, yy, mix(c, f[5], .22))
    banner(cv, 12, wall_y + 2, 8, 24, R['green'])
    banner(cv, W - 20, wall_y + 2, 8, 24, R['green'])
    cv.outline()
    return cv


def crenels(cv, x, y, w, cp, m=5):
    for xx in range(x, x + w, m * 2):
        mw = min(m, x + w - xx)
        for yy in range(5):
            for px in range(xx, xx + mw):
                v = .7 - (px - xx) / max(1, mw) * .35 + (.2 if yy == 0 else 0)
                cv.set(px, y + yy, tone(cp, v, px, yy, 1, 6))
    for px in range(x, x + w):
        cv.set(px, y + 5, cp[5]); cv.set(px, y + 6, cp[3]); cv.set(px, y + 7, cp[1])


def cone_roof(cv, cx, base_y, half_w, height, rp):
    for i in range(height):
        y = base_y - i
        half = half_w * (1 - i / height)
        for xx in range(int(cx - half), int(cx + half) + 1):
            t = (xx - (cx - half)) / max(1, 2 * half)
            v = .82 - t * .7 + (math.sin(t * math.pi) * .1)
            if i % 4 == 0: v -= .14
            cv.set(xx, y, tone(rp, max(0, min(1, v)), xx, y, .6, 5.8))
    for xx in range(int(cx - half_w), int(cx + half_w) + 1):
        cv.set(xx, base_y + 1, rp[1])


def castle(rnd):
    W, H = 10 * T, 8 * T
    cv = Canvas(W, H)
    cp, rb = R['castle'], R['roof_blue']
    kx, kw = 70, W - 140
    bricks(cv, kx, 40, kw, 120, cp, rnd, 12, 6)
    crenels(cv, kx, 32, kw, cp)
    for wx in range(kx + 18, kx + kw - 10, 30):
        cv.rect(wx - 1, 62, 8, 16, cp[5]); cv.rect(wx, 64, 6, 13, OL); cv.ellipse(wx + 3, 64, 3, 2.5, OL)
        cv.rect(wx + 1, 66, 4, 10, R['glass'][1]); cv.set(wx + 1, 66, R['flame'][5])
    # central keep tower
    cylinder(cv, W // 2 - 20, 20, 40, 42, cp, rnd)
    cone_roof(cv, W // 2, 19, 24, 20, rb)
    cv.vline(W // 2, 0, 4, R['wood'][1])
    for i in range(7): cv.hline(W // 2 + 1, i // 2, 7 - i // 2, R['red'][4 if i < 2 else 3])
    cv.rect(W // 2 - 3, 32, 6, 11, OL); cv.rect(W // 2 - 2, 34, 4, 8, R['flame'][4]); cv.set(W // 2 - 2, 34, R['flame'][6])
    # front curtain wall
    fy = 118
    bricks(cv, 40, fy, W - 80, H - 4 - fy, cp, rnd, 12, 6)
    crenels(cv, 40, fy - 8, W - 80, cp)
    for i, f in enumerate((.6, .75, .88)):
        for xx in range(40, W - 40):
            c = cv.get(xx, fy + i)
            if c[3]: cv.set(xx, fy + i, (int(c[0] * f), int(c[1] * f), int(c[2] * f), 255))
    # ivy patches
    for _ in range(3):
        ix, iy = rnd.randrange(60, W - 60), rnd.randrange(fy + 20, H - 30)
        if abs(ix - W // 2) < 40: continue
        for _ in range(60):
            px, py = ix + int(rnd.gauss(0, 5)), iy + int(abs(rnd.gauss(0, 9)))
            if cv.get(px, py)[3]: cv.set(px, py, R['leaf'][rnd.choice([2, 3, 4, 5])])
    # gate: arched stone frame with voussoirs, raised portcullis, open doors
    gx, gw, gh = W // 2 - 22, 44, 62
    gy = H - 4 - gh
    cv.rect(gx - 6, gy - 6, gw + 12, gh + 6, cp[4])
    cv.ellipse(W // 2, gy + 4, gw // 2 + 6, 16, cp[4])
    for a in range(0, 180, 15):
        r_ = gw // 2 + 4
        px = int(W // 2 + math.cos(math.radians(180 + a)) * r_); py = int(gy + 4 + math.sin(math.radians(180 + a)) * 13)
        cv.set(px, py, cp[1])
    cv.rect(gx, gy + 6, gw, gh - 6, (20, 18, 22, 255)); cv.ellipse(W // 2, gy + 6, gw // 2, 12, (20, 18, 22, 255))
    for yy in range(gy + 10, H - 4):                    # warm light inside the gate
        for xx in range(gx + 4, gx + gw - 4):
            if (xx + yy) % 2 == 0 and yy > H - 30: cv.set(xx, yy, (60, 44, 30, 255))
    for xx in range(gx + 3, gx + gw - 2, 6):
        for yy in range(gy - 4, gy + 14):
            cv.set(xx, yy, R['iron'][3]); cv.set(xx + 1, yy, R['iron'][1])
    for yy in range(gy, gy + 14, 6):
        cv.hline(gx + 1, yy, gw - 2, R['iron'][2])
    for xx in range(gx + 2, gx + gw - 2, 3): cv.set(xx, gy + 15, R['iron'][4])   # spikes
    for yy in range(H - 18, H - 4):                     # drawbridge planks
        for xx in range(gx, gx + gw):
            v = .55 - ((yy - (H - 18)) / 14) * .25 + ((xx - gx) % 6 == 0) * -.25
            cv.set(xx, yy, tone(R['wood'], v, xx, yy, 1, 5))
    for side in (gx - 1, gx + gw):
        for yy in range(gy + 10, H - 18): cv.set(side, yy, R['iron'][2])
    # front towers (round, cylinder-shaded)
    for tx in (6, W - 6 - 56):
        cylinder(cv, tx, 60, 56, H - 4 - 60, cp, rnd)
        crenels(cv, tx - 2, 52, 60, cp, 6)
        cone_roof(cv, tx + 28, 51, 32, 32, rb)
        cv.vline(tx + 28, 8, 12, R['wood'][1])
        for i in range(9): cv.hline(tx + 29, 8 + i // 2, 10 - i, R['red'][4 if i < 3 else 3])
        for wy in (100, 150, 200):
            cv.rect(tx + 25, wy, 6, 13, OL); cv.ellipse(tx + 28, wy, 3, 2.5, OL); cv.rect(tx + 26, wy + 1, 4, 11, R['glass'][1])
            cv.set(tx + 26, wy + 2, R['glass'][4])
    banner(cv, W // 2 - 52, fy + 14, 11, 34, R['blue'])
    banner(cv, W // 2 + 41, fy + 14, 11, 34, R['blue'])
    cv.outline()
    return cv


def market_stall(rnd, cloth):
    W, H = 3 * T, 2 * T
    cv = Canvas(W, H)
    wd = R['wood']
    cmap = {'red': 'red', 'blue': 'blue', 'cloth_y': 'yellow', 'cloth_g': 'green', 'cloth_p': 'purple'}
    cp, cw = R[cmap.get(cloth, cloth)], R['cloth_w']
    for px in (6, W - 9):
        for yy in range(14, H - 2):
            cv.set(px, yy, wd[4]); cv.set(px + 1, yy, wd[3]); cv.set(px + 2, yy, wd[1])
    # counter: front planks, lit top edge
    for yy in range(36, 61):
        for xx in range(4, W - 4):
            v = .55 - (xx / W) * .2 + (-.3 if (yy - 36) % 6 == 5 else 0)
            cv.set(xx, yy, tone(wd, v, xx, yy, 1, 5))
    cv.rect(2, 33, W - 4, 4, wd[4]); cv.hline(2, 33, W - 4, wd[6]); cv.hline(2, 36, W - 4, wd[1])
    for xx in range(8, W - 8, 14): cv.set(xx, 40, wd[1]); cv.set(xx, 52, wd[1])
    # goods
    goods = ['red', 'yellow', 'green', 'purple', 'gold', 'blue']
    x = 7
    while x < W - 14:
        g = R[rnd.choice(goods)]
        kind = rnd.random()
        if kind < .45:     # fruit pile
            for (ox, oy) in ((0, 0), (3, 0), (6, 0), (1, -3), (4, -3), (2.5, -6)):
                px, py = int(x + ox), int(30 + oy)
                cv.rect(px, py, 3, 3, g[3]); cv.set(px, py, g[5]); cv.set(px + 2, py + 2, g[1])
            x += 11
        elif kind < .75:   # basket
            cv.rect(x, 27, 10, 6, wd[3]); cv.hline(x, 27, 10, wd[5])
            for i in range(0, 10, 2): cv.vline(x + i, 28, 5, wd[2])
            for i in range(4): cv.set(x + 2 + i * 2, 26, g[4]); cv.set(x + 2 + i * 2, 25, g[5])
            x += 12
        else:              # jars
            for j in range(2):
                cv.rect(x + j * 5, 26, 4, 7, g[3]); cv.set(x + j * 5, 26, g[5]); cv.rect(x + j * 5, 25, 4, 1, wd[2])
            x += 11
    # awning: stripes, a slope from light to shade, scalloped edge
    for yy in range(4, 20):
        inset = max(0, (19 - yy) // 4)
        for xx in range(1 + inset, W - 1 - inset):
            stripe = ((xx - 1) // 8) % 2 == 0
            c = cp if stripe else cw
            v = .75 - (yy - 4) / 16 * .35 + (.1 if (xx - 1) % 8 == 1 else 0) - (.12 if (xx - 1) % 8 == 7 else 0)
            cv.set(xx, yy, tone(c, v, xx, yy, 1.5, 5.6))
    for xx in range(1, W - 1):
        k = (xx - 1) % 8
        if k in (0, 7):
            continue
        stripe = ((xx - 1) // 8) % 2 == 0
        c = cp if stripe else cw
        cv.set(xx, 20, c[2])
        if 2 <= k <= 5: cv.set(xx, 21, c[1])
    cv.hline(3, 4, W - 6, cw[6])
    cv.outline()
    return cv


# ------------------------------------------------------------------ trees & props
def blob(cv, cx, cy, r, rp, rnd, light=(-1, -1)):
    """A leafy clump: round, lit on the top-left, dithered into shade."""
    for y in range(int(cy - r) - 1, int(cy + r) + 2):
        for x in range(int(cx - r) - 1, int(cx + r) + 2):
            dx, dy = (x + .5 - cx) / r, (y + .5 - cy) / r
            d = dx * dx + dy * dy
            edge = 1 + (math.sin(math.atan2(dy, dx) * 7 + cx) * .08)
            if d <= edge:
                v = .55 - (dx * light[0] + dy * light[1]) * -.32 - d * .18
                cv.set(x, y, tone(rp, max(0, min(1, v)), x, y, .8, 5.6))


def tree(rnd, pine=False):
    W, H = 2 * T, 3 * T
    cv = Canvas(W, H)
    # ground shadow
    for y in range(H - 8, H - 1):
        for x in range(6, W - 6):
            if ((x - W / 2) / 22) ** 2 + ((y - (H - 4)) / 3.5) ** 2 <= 1:
                cv.px[x, y] = (20, 32, 14, 90)
    bk = R['log']
    for y in range(H - 32, H - 4):
        for x in range(W // 2 - 4, W // 2 + 4):
            t = (x - (W // 2 - 4)) / 7
            v = .8 - t * .7 + (-.25 if (x * 3 + y) % 7 == 0 else 0)
            cv.set(x, y, tone(bk, v, x, y, 1, 5.5))
    for sx, sy in ((-6, 0), (5, 0), (-3, -1), (3, -1)):                   # roots
        cv.set(W // 2 + sx, H - 5 + sy, bk[2]); cv.set(W // 2 + sx + (1 if sx < 0 else -1), H - 5 + sy, bk[3])
    if pine:
        p = R['pine']
        for (cy, rw, tall) in ((20, 11, 18), (36, 16, 20), (54, 22, 22)):
            for i in range(tall):
                half = int(rw * (i + 2) / tall)
                yy = cy - tall + i + 6
                saw = (i % 4)
                for xx in range(W // 2 - half - (1 if saw == 3 else 0), W // 2 + half + (1 if saw == 3 else 0)):
                    t = (xx - (W // 2 - half)) / max(1, 2 * half)
                    v = .72 - t * .6 - (.25 if i >= tall - 2 else 0) + (.12 if (xx + i) % 5 == 0 and t < .5 else 0)
                    cv.set(xx, yy, tone(p, max(0, min(1, v)), xx, yy, .6, 5.4))
        for _ in range(18):
            x, y = rnd.randrange(16, 48), rnd.randrange(6, 60)
            if cv.get(x, y)[3] and cv.get(x, y)[0] < 120: cv.set(x, y, p[5])
    else:
        lp = R['leaf']
        clumps = [(32, 54, 19), (17, 46, 13), (47, 46, 13), (22, 30, 14), (42, 30, 14), (32, 20, 14), (32, 38, 17)]
        for cx, cy, r in clumps:                        # dark base pass
            blob(cv, cx + 1, cy + 2, r, [lp[0]] * 2 + lp[:5], rnd)
        for cx, cy, r in sorted(clumps, key=lambda c: -c[1]):
            blob(cv, cx, cy, r - 1, lp, rnd)
        for _ in range(40):                             # leaf sparkle
            x, y = rnd.randrange(10, 54), rnd.randrange(8, 66)
            c = cv.get(x, y)
            if c[3] and c[1] > 110: cv.set(x, y, lp[6])
        for _ in range(5):                              # a few apples
            x, y = rnd.randrange(14, 50), rnd.randrange(24, 60)
            if cv.get(x, y)[3]: cv.set(x, y, R['red'][4]); cv.set(x + 1, y + 1, R['red'][2])
    cv.outline()
    return cv


def prop(kind, rnd):
    wd, st, ir = R['wood'], R['stone'], R['iron']
    if kind == 'bush':
        cv = Canvas(T, T); lp = R['leaf']
        for cx, cy, r in ((16, 21, 11), (10, 19, 7), (22, 18, 7), (15, 15, 7)):
            blob(cv, cx, cy, r, lp, rnd)
        for p_ in ((9, 20), (20, 15), (23, 23), (14, 24)):
            cv.set(*p_, R['red'][4]); cv.set(p_[0] + 1, p_[1] + 1, R['red'][2])
    elif kind == 'rock':
        cv = Canvas(T, T); c = R['cobble']
        for y in range(10, 30):
            for x in range(4, 29):
                dx, dy = (x - 16) / 12, (y - 21) / 8.5
                if dx * dx + dy * dy <= 1:
                    facet = .7 if (x - 16) * .6 - (y - 21) > 2 else .45 if x < 16 else .3
                    v = facet - dy * .15
                    cv.set(x, y, tone(c, v, x, y, 1, 6))
        for x in range(8, 16): cv.set(x, 14 + (16 - x) // 4, R['moss'][4])
    elif kind == 'flowers':
        cv = Canvas(T, T)
        for _ in range(8):
            x, y = rnd.randrange(4, 27), rnd.randrange(6, 26)
            col = R[rnd.choice(['red', 'yellow', 'cloth_w', 'purple', 'blue'])]
            cv.set(x, y + 2, R['leaf'][3]); cv.set(x, y + 3, R['leaf'][2]); cv.set(x - 1, y + 3, R['leaf'][4])
            for dx, dy, k in ((0, -1, 5), (-1, 0, 4), (1, 0, 3), (0, 1, 2)):
                cv.set(x + dx, y + dy, col[k])
            cv.set(x, y, R['yellow'][6] if col is not R['yellow'] else R['red'][3])
        return cv
    elif kind == 'fence_h':
        cv = Canvas(T, T)
        for y in (12, 20):
            for x in range(T):
                cv.set(x, y, wd[5]); cv.set(x, y + 1, wd[3]); cv.set(x, y + 2, wd[1])
        for px in (3, 19):
            for y in range(8, 29):
                cv.set(px, y, wd[5]); cv.set(px + 1, y, wd[3]); cv.set(px + 2, y, wd[3]); cv.set(px + 3, y, wd[1])
            cv.hline(px, 7, 4, wd[6]); cv.set(px + 1, 6, wd[4]); cv.set(px + 2, 6, wd[4])
            cv.set(px + 1, 13, ir[4]); cv.set(px + 1, 21, ir[4])
    elif kind == 'fence_v':
        cv = Canvas(T, T)
        for y in range(T):
            cv.set(14, y, wd[5]); cv.set(15, y, wd[3]); cv.set(16, y, wd[3]); cv.set(17, y, wd[1])
        for y in (4, 20):
            cv.rect(13, y, 6, 2, wd[2]); cv.hline(13, y, 6, wd[5])
    elif kind == 'fence_post':
        cv = Canvas(T, T)
        for y in range(6, 28):
            for i, k in enumerate((5, 4, 3, 3, 2, 1)): cv.set(13 + i, y, wd[k])
        cv.hline(13, 5, 6, wd[6])
    elif kind == 'barrel':
        cv = Canvas(T, T)
        for y in range(8, 28):
            bulge = 1 if 12 < y < 24 else 0
            for x in range(8 - bulge, 24 + bulge):
                t = (x - 8 + bulge) / (16 + 2 * bulge)
                v = .82 - t * .7 + (-.2 if (x - 8) % 4 == 3 else 0)
                cv.set(x, y, tone(wd, v, x, y, 1, 6))
        for y in (10, 25, 17):
            for x in range(7, 25):
                t = (x - 7) / 17
                cv.set(x, y, ir[4] if t < .3 else ir[2] if t < .75 else ir[1])
        cv.ellipse(16, 8, 8, 3, wd[4]); cv.ellipse(16, 8, 6, 2, wd[2]); cv.ellipse(15, 8, 3, 1, wd[1])
    elif kind == 'crate':
        cv = Canvas(T, T)
        for y in range(9, 28):
            for x in range(6, 26):
                v = .6 - (x - 6) / 20 * .25 + (-.25 if (y - 9) % 6 == 5 else 0)
                cv.set(x, y, tone(wd, v, x, y, 1, 5))
        cv.rect(6, 6, 20, 4, wd[5]); cv.hline(6, 6, 20, wd[6]); cv.hline(6, 9, 20, wd[2])
        for i in range(16): cv.set(8 + i, 11 + i, wd[5]); cv.set(9 + i, 11 + i, wd[2])
        for x, y in ((6, 9), (23, 9), (6, 25), (23, 25)): cv.rect(x, y, 3, 3, ir[2]); cv.set(x, y, ir[5])
    elif kind == 'sign':
        cv = Canvas(T, T)
        for y in range(14, 29): cv.set(15, y, wd[4]); cv.set(16, y, wd[2]); cv.set(17, y, wd[1])
        for y in range(6, 18):
            for x in range(4, 28):
                v = .65 - (x - 4) / 24 * .3 + (.2 if y == 6 else 0) + (-.3 if y == 17 else 0)
                cv.set(x, y, tone(wd, v, x, y, 1, 6))
        cv.hline(8, 10, 15, wd[0]); cv.hline(8, 13, 11, wd[0]); cv.set(22, 13, wd[0]); cv.set(23, 12, wd[0]); cv.set(23, 14, wd[0])
    elif kind == 'lamp':
        cv = Canvas(T, 2 * T); c = R['iron']; f = R['flame']
        for y in range(18, 60): cv.set(15, y, c[4]); cv.set(16, y, c[2]); cv.set(17, y, c[1])
        cv.rect(12, 57, 9, 4, c[2]); cv.hline(12, 57, 9, c[5])
        cv.rect(10, 6, 13, 13, c[0])
        for y in range(7, 17):
            for x in range(11, 22):
                d = math.hypot(x - 15.5, y - 12)
                cv.set(x, y, f[6] if d < 2.5 else f[5] if d < 4.5 else f[4])
        cv.vline(16, 7, 10, c[1]); cv.hline(11, 12, 11, c[1])
        cv.rect(8, 3, 17, 3, c[3]); cv.hline(8, 3, 17, c[5]); cv.rect(13, 1, 7, 2, c[2]); cv.set(16, 0, c[4])
        cv.rect(11, 19, 11, 2, c[2])
    elif kind == 'well':
        cv = Canvas(2 * T, 2 * T); wa = R['water']
        stones = voronoi_stones(48, 14, 7, rnd, wrap=False)
        for y in range(14):
            for x in range(48):
                _, e, dx, dy, k = stones[y][x]
                v = .5 + k * .2 - dy * .04 - x / 48 * .2
                cv.set(8 + x, 36 + y, st[1] if e < 1 else tone(st, v, x, y, 1, 6))
        cv.ellipse(32, 36, 24, 9, st[4]); cv.ellipse(32, 36, 22, 7.5, st[2]); cv.ellipse(32, 36, 18, 6, wa[1])
        cv.ellipse(30, 35, 9, 2.5, wa[3]); cv.set(25, 35, wa[6])
        for px in (11, 50):
            for y in range(8, 38): cv.set(px, y, wd[4]); cv.set(px + 1, y, wd[2]); cv.set(px + 2, y, wd[1])
        for i in range(12):                          # little shingled roof
            y = 2 + i
            for x in range(6 + i // 2, 58 - i // 2):
                v = .7 - i / 12 * .4 - (x - 6) / 52 * .2 + (-.22 if (x + (i // 3) * 3) % 6 == 0 else 0)
                cv.set(x, y, tone(R['roof_red'], v, x, y, 1, 6))
        cv.hline(10, 17, 44, wd[3]); cv.hline(10, 18, 44, wd[1])
        for y in range(18, 26): cv.set(31, y, R['cloth_w'][2])
        cv.rect(27, 25, 9, 6, wd[3]); cv.hline(27, 25, 9, wd[5]); cv.hline(27, 28, 9, ir[2])
    elif kind == 'fountain':
        cv = Canvas(3 * T, 3 * T); p = R['plaza']; wa = R['water']
        cv.ellipse(48, 57, 45, 31, p[1])
        for y in range(26, 90):
            for x in range(3, 93):
                dx, dy = (x - 48) / 44, (y - 56) / 30
                d = dx * dx + dy * dy
                if d <= 1:
                    if d > .78:
                        v = .7 - dx * .25 - dy * .3
                        cv.set(x, y, tone(p, v, x, y, 1, 6))
                    elif d > .7:
                        cv.set(x, y, p[1])
                    else:
                        v = .4 + math.sin(math.hypot(x - 48, (y - 57) * 1.5) * .7) * .12
                        cv.set(x, y, tone(wa, v, x, y, 1.5, 4.5))
        for y in range(26, 58):
            for x in range(42, 54):
                v = .85 - (x - 42) / 11 * .7
                cv.set(x, y, tone(p, v, x, y, 1, 6))
        cv.ellipse(48, 28, 15, 6, p[2]); cv.ellipse(48, 27, 14, 5, p[5]); cv.ellipse(48, 28, 11, 3, wa[3])
        for i in range(16):
            cv.set(48, 22 - i // 2, wa[6]); cv.set(47 - i // 3, 15 + i, wa[5]); cv.set(49 + i // 3, 15 + i, wa[4])
        for _ in range(14):
            a = rnd.random() * 6.28
            cv.set(int(48 + math.cos(a) * rnd.uniform(8, 30)), int(57 + math.sin(a) * rnd.uniform(5, 18)), wa[6])
        cv.rect(46, 10, 4, 6, wa[6])
    elif kind == 'bench':
        cv = Canvas(2 * T, T)
        for y, k in ((10, 5), (11, 4), (12, 3), (13, 1)): cv.hline(4, y, 56, wd[k])
        for y, k in ((17, 6), (18, 4), (19, 4), (20, 3), (21, 2), (22, 1)): cv.hline(4, y, 56, wd[k])
        for px in (8, 52):
            for y in range(14, 30): cv.set(px, y, ir[4]); cv.set(px + 1, y, ir[2]); cv.set(px + 2, y, ir[1])
    elif kind == 'board':
        cv = Canvas(2 * T, 2 * T)
        for px in (10, 50):
            for y in range(12, 62): cv.set(px, y, wd[4]); cv.set(px + 1, y, wd[2]); cv.set(px + 2, y, wd[2]); cv.set(px + 3, y, wd[1])
        for y in range(6, 42):
            for x in range(6, 58):
                v = .45 - (x - 6) / 52 * .2 + (.28 if y == 6 or x == 6 else 0) + (-.3 if y == 41 or x == 57 else 0)
                cv.set(x, y, tone(R['wood_l'], v, x, y, 1, 6))
        for y in range(2, 7):
            for x in range(3 - (6 - y), 61 + (6 - y)):
                cv.set(x, y, tone(R['roof_red'], .7 - (6 - y) * .08, x, y, 1, 6))
        cv.hline(3, 6, 58, R['roof_red'][0])
        for (x, y, c) in ((11, 11, 'cloth_w'), (25, 13, 'yellow'), (40, 10, 'cloth_w'), (15, 26, 'yellow'), (33, 25, 'cloth_w'), (46, 27, 'cloth_w')):
            cc = R[c]
            cv.rect(x, y, 11, 11, cc[5]); cv.hline(x, y + 10, 11, cc[3]); cv.vline(x + 10, y, 11, cc[3])
            cv.hline(x + 2, y + 3, 7, R['wood'][1]); cv.hline(x + 2, y + 6, 5, R['wood'][1])
            cv.set(x + 5, y, R['red'][4])
    elif kind == 'hay':
        cv = Canvas(T, T); p = R['yellow']
        for y in range(10, 30):
            for x in range(3, 30):
                dx, dy = (x - 16) / 13, (y - 20) / 9.5
                if dx * dx + dy * dy <= 1:
                    v = .65 - dx * .25 - dy * .3 + (.15 if (x * 3 + y * 7) % 5 == 0 else 0) - (.2 if (x + y * 2) % 7 == 0 else 0)
                    cv.set(x, y, tone(p, v, x, y, 1, 6))
        for x in range(4, 29): cv.set(x, 20, R['wood'][2] if x % 2 else R['wood'][3])
    elif kind == 'torch':
        cv = Canvas(T, T); f = R['flame']
        for y in range(12, 30): cv.set(15, y, wd[4]); cv.set(16, y, wd[2]); cv.set(17, y, wd[1])
        cv.rect(13, 10, 7, 3, ir[2]); cv.hline(13, 10, 7, ir[4])
        for y in range(1, 11):
            for x in range(11, 22):
                d = math.hypot((x - 16) / 4.2, (y - 7) / 5.2)
                if d <= 1:
                    cv.set(x, y, f[6] if d < .4 else f[5] if d < .7 else f[3])
    else:
        raise ValueError(kind)
    cv.outline()
    return cv


# ------------------------------------------------------------------ swap in and build
for name in ('texture', 'blend_tile', 'house', 'town_hall', 'clan_hall', 'castle', 'market_stall', 'tree', 'prop'):
    setattr(base, name, globals()[name])

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
