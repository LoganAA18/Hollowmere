"""Town tileset v3: applies the Hollowmere pixel style guide (section 11 study).

Same sheet layout and tile ids as v1/v2, so every map keeps working. On top of
the v2 drawing (make_town_tiles_hd.py) this pass changes:

- palette: the guide's hue-shifted ramps (shadows lean violet, lights lean warm)
- calm fields, busy edges: flat grass/dirt/water with a few clusters, and the
  texture spent where materials meet (layered grass edges and shorelines)
- implied mortar: brick walls are a flat tone with scattered lighter/darker
  dashes, with the hard lines kept on the frame (quoins, foundation)
- roof planes are values: one base tone per plane, lit ridge + dark line,
  chipped shingles, rain streaks, a rare odd-hue shingle
- no dithering; every object is reduced to 16 colours or fewer and orphan
  pixels are merged into their neighbours (bigger clusters)
- outlines: dark ink on the shadow side, selout on the lit side, and a
  translucent violet contact/cast shadow instead of an outline at the ground

Run:  python3 tools/art/make_town_tiles_v3.py   -> client/tiles/town.png + town.tsj
Check: python3 -I <style-guide>/study/analyze.py client/tiles/town.png x0 y0 x1 y1
"""
import colorsys
import os
import random
import sys
from collections import Counter

from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
import make_town_tiles as base  # noqa: E402
import make_town_tiles_hd as hd  # noqa: E402  (patches base with the v2 drawing)
from make_town_tiles import Canvas, T  # noqa: E402

# ------------------------------------------------------------------ palette (guide section 2)
def hx(s):
    s = s.lstrip('#')
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4)) + (255,)


def gramp(h_mid, n, h_step, s_peak, v_lo, v_hi, s_ends=0.35):
    """The guide's ramp builder: hue walks warm as value rises, saturation peaks mid-ramp."""
    out = []
    for i in range(n):
        t = i / (n - 1)
        h = (h_mid + (t - 0.5) * h_step * (n - 1)) % 360
        s = s_ends + (s_peak - s_ends) * (1 - abs(t - 0.5) * 2) ** 0.7
        v = v_lo + (v_hi - v_lo) * t
        r, g, b = colorsys.hsv_to_rgb(h / 360, s, v)
        out.append((round(r * 255), round(g * 255), round(b * 255), 255))
    return out


def seven(hexes, dark=None, light=None):
    """Guide ramps have 5-6 steps; the drawing code indexes 0..6."""
    r = [hx(h) for h in hexes]
    if len(r) == 5:
        r = [hx(dark)] + r
    return r + [hx(light or '#fff6d6')]


INK = [hx('#1a0f12'), hx('#2a1a1c'), hx('#3d2a28')]
SHADOW = (46, 30, 62, 110)        # translucent violet: tints whatever is under it
base.SHADOW_ALPHAS = {0, SHADOW[3]}   # shadows don't make a tile solid

stone = seven(['#2f2a38', '#4a4554', '#686470', '#8a877f', '#aba78f', '#d2ccb1'], light='#ece6cc')
G = {
    'grass': seven(['#223d23', '#305d2b', '#457c32', '#659c3f', '#8fbc56', '#bfdb79']),
    'foliage': seven(['#14291d', '#21462b', '#2e6432', '#41823b', '#609f4b', '#86bd5e'], light='#b4d97a'),
    'earth': seven(['#382a24', '#593f30', '#79563a', '#9a724a', '#bb9666', '#dbbf8f'], light='#efdcb0'),
    'wood': seven(['#2e1f1c', '#4d3127', '#6b4530', '#8a5f3d', '#a88155', '#c7a877'], light='#e0c896'),
    'stone': stone,
    'plaster': seven(['#857e77', '#a19585', '#beaf94', '#dbcfb5', '#f7f2df'], dark='#5f5560', light='#fffbea'),
    'roof_red': seven(['#381f23', '#5c2629', '#802f2b', '#a34737', '#c77053', '#eba681']),
    'roof_blue': seven(['#212333', '#2f3756', '#3a5078', '#4a719b', '#679dbe', '#92cde0'], light='#c4ecef'),
    'water': seven(['#272b38', '#32425d', '#385e83', '#4886a8', '#6db8cd', '#aaecf2']),
    'gold': seven(['#66533d', '#8c6d3a', '#b28d36', '#d9bd5a', '#fff199'], dark='#3d2f2a'),
}
R = hd.R
R.update({
    'grass': G['grass'], 'grass2': G['grass'], 'moss': G['grass'],
    'dirt': G['earth'], 'sand': gramp(40, 7, 4, .38, .30, .93, .20),
    'cobble': stone, 'stone': stone,
    'castle': [hx(h) for h in ('#262331', '#3a3647', '#545164', '#6f6d7a', '#8d8c92', '#aeab9f', '#cfcab2')],
    'plaza': gramp(36, 7, 5, .26, .30, .94, .12),
    'water': G['water'], 'glass': gramp(212, 7, -8, .55, .18, .88, .30),
    'wood': G['wood'], 'wood_l': G['wood'][1:] + [hx('#ead8ad')], 'log': [INK[1]] + G['wood'][:6],
    'roof_red': G['roof_red'], 'roof_blue': G['roof_blue'],
    'roof_green': gramp(112, 7, -9, .52, .20, .84, .34),
    'roof_slate': [hx(h) for h in ('#1f1b28', '#2c2838', '#3b374b', '#4d495f', '#646177', '#837f8a', '#a6a296')],
    'roof_brown': [INK[1]] + G['wood'][:6],
    'plaster': G['plaster'], 'cloth_w': G['plaster'],
    'leaf': G['foliage'], 'pine': gramp(150, 7, -14, .52, .14, .66, .42),
    'gold': G['gold'], 'yellow': G['gold'], 'flame': gramp(36, 7, 6, .80, .45, 1.0, .45),
    'iron': [hx(h) for h in ('#1a1620', '#2a2632', '#3c3846', '#55515e', '#716e78', '#97948f', '#c4c0ae')],
    'red': gramp(2, 7, 6, .72, .22, .92, .45), 'blue': gramp(222, 7, -8, .62, .20, .86, .38),
    'green': gramp(118, 7, -9, .55, .18, .78, .38), 'purple': gramp(278, 7, -8, .52, .20, .82, .34),
})
for k in ('red', 'blue', 'cloth_y', 'cloth_g', 'cloth_p', 'cloth_w', 'gold'):     # v1 5-step names
    src = {'cloth_y': 'yellow', 'cloth_g': 'green', 'cloth_p': 'purple'}.get(k, k)
    base.PAL[k] = R[src][1:6]


def tone(rmp, v, x, y, lo=1, hi=5):
    """v (0..1) -> ramp colour. No dithering (guide: dither only for glow/fog)."""
    i = int(round(lo + max(0, min(1, v)) * (hi - lo)))
    return rmp[max(0, min(len(rmp) - 1, i))]


hd.tone = tone


def mixc(c, d, a):
    return tuple(int(c[i] * (1 - a) + d[i] * a) for i in range(3)) + (255,)


def shade(c):
    """Translucent violet shadow over an opaque colour."""
    return mixc(c, SHADOW, SHADOW[3] / 255)


# ------------------------------------------------------------------ ground (guide 5 + 11)
TUFTS = [  # (dx, dy, ramp index); blades fan up and right, dark root under each tuft
    [(1, 0, 5), (3, 0, 5), (1, 1, 4), (2, 1, 5), (3, 1, 4), (4, 1, 4), (0, 2, 4), (1, 2, 4), (2, 2, 4), (3, 2, 4),
     (0, 3, 2), (1, 3, 2), (2, 3, 2), (3, 3, 2), (4, 2, 2)],
    [(1, 0, 5), (0, 1, 4), (1, 1, 4), (2, 1, 4), (0, 2, 2), (1, 2, 2), (2, 2, 2)],
    [(2, 0, 5), (0, 1, 5), (1, 1, 4), (2, 1, 4), (0, 2, 4), (1, 2, 4), (2, 2, 4), (3, 2, 4), (0, 3, 2), (1, 3, 2),
     (2, 3, 2), (3, 3, 2)],
]
_grass_n = [0]


def put(cv, x, y, c, w=T, h=T):
    cv.px[x % w, y % h] = c


def scatter(rnd, n, w, h, gap, tries=400, keep=None):
    pts = []
    for _ in range(tries):
        if len(pts) >= n:
            break
        x, y = rnd.randrange(w), rnd.randrange(h)
        if keep and not keep(x, y):
            continue
        ok = all(min(abs(x - a), w - abs(x - a)) ** 2 + min(abs(y - b), h - abs(y - b)) ** 2 >= gap * gap for a, b in pts)
        if ok:
            pts.append((x, y))
    return pts


def grass(rnd, w=T, h=T, n=None):
    g = R['grass']
    cv = Canvas(w, h)
    cv.rect(0, 0, w, h, g[2])                      # ground stays mid-value and calm (guide 2)
    if n is None:
        n = (3, 5, 8, 4)[_grass_n[0] % 4]        # plain, normal, lush, normal
        _grass_n[0] += 1
    for x, y in scatter(rnd, n, w, h, 9):
        for dx, dy, k in rnd.choice(TUFTS):
            put(cv, x + dx, y + dy, g[k - 1], w, h)
    for x, y in scatter(rnd, 2, w, h, 12):          # a couple of soft directional shade dashes
        for i in range(rnd.choice((4, 5, 6))):
            if cv.px[(x + i) % w, y % h] == g[2]:
                put(cv, x + i, y, g[1], w, h)
    return cv


def dirt(rnd, kind='dirt', w=T, h=T):
    d, s = R[kind], R['stone']
    cv = Canvas(w, h)
    cv.rect(0, 0, w, h, d[3])
    for x, y in scatter(rnd, 3, w, h, 10):          # lighter worn patches (clusters, not speckle)
        for dy in range(2):
            for dx in range(rnd.choice((3, 4, 5)) - dy):
                put(cv, x + dx + dy, y + dy, d[4], w, h)
    for _ in range(2):                              # a rut along the path, with a lit lip under it
        x, y, ln = rnd.randrange(w), rnd.randrange(h), rnd.randrange(5, 10)
        for i in range(ln):
            put(cv, x + i, y, d[2], w, h)
            if 0 < i < ln - 1:
                put(cv, x + i, y + 1, d[4], w, h)
    for x, y in scatter(rnd, 3 if kind == 'dirt' else 1, w, h, 9):   # pebbles: lit top-left, dark bottom-right
        put(cv, x, y, s[5], w, h); put(cv, x + 1, y, s[4], w, h)
        put(cv, x, y + 1, s[4], w, h); put(cv, x + 1, y + 1, s[3], w, h)
        put(cv, x + 2, y + 1, d[1], w, h); put(cv, x + 1, y + 2, d[1], w, h); put(cv, x, y + 2, d[2], w, h)
    return cv


def cobble(rnd, w=T, h=T):
    c, gap = R['cobble'], R['cobble'][1]
    cv = Canvas(w, h)
    rh = 8                                           # 4 rows of 8 px: divides the tile, no seam
    for r in range(h // rh):
        widths, total = [], 0
        while total < w:
            sw = rnd.choice((7, 8, 8, 9, 10))
            if w - total - sw < 6 and w - total != sw:
                sw = w - total
            widths.append(sw); total += sw
        x0 = (r % 2) * 4
        for sw in widths:
            k = rnd.choices((3, 2, 4), (8, 1, 2))[0]
            for yy in range(rh):
                for xx in range(sw):
                    px, py = x0 + xx, r * rh + yy
                    corner = (xx in (0, sw - 2)) and (yy in (0, rh - 2))
                    if yy == rh - 1 or xx == sw - 1 or corner:
                        col = gap
                    elif yy == 0 and xx < sw - 3:
                        col = c[min(6, k + 1)]
                    elif yy == rh - 2 or (xx == sw - 2 and yy > 1):
                        col = c[k - 1]
                    else:
                        col = c[k]
                    put(cv, px, py, col, w, h)
            if k >= 3 and rnd.random() < .5:
                put(cv, x0 + 1, r * rh + 1, c[6], w, h); put(cv, x0 + 2, r * rh + 1, c[5], w, h)
            x0 += sw
    for _ in range(2):                               # moss lives only in the gaps, in short runs
        y = rnd.randrange(h // rh) * rh + rh - 1
        x = rnd.randrange(w)
        for i in range(rnd.randrange(3, 6)):
            if cv.px[(x + i) % w, y] == gap:
                put(cv, x + i, y, R['grass'][2], w, h)
    return cv


def plaza(rnd, w=T, h=T):
    p = R['plaza']
    cv = Canvas(w, h)
    for r in range(h // 16):
        for s in range(w // 16 + 1):
            sx = s * 16 - (r % 2) * 8
            split = rnd.random() < .3
            parts = [(0, 8), (8, 8)] if split else [(0, 16)]
            for oy, sh in parts:
                k = 4
                for yy in range(sh):
                    for xx in range(16):
                        px, py = sx + xx, r * 16 + oy + yy
                        if yy == sh - 1 or xx == 15:
                            col = p[2]                                      # thin joint
                        elif (xx, yy) in ((0, 0), (14, sh - 2)):
                            col = p[3]                                      # worn corners
                        elif yy == 0:
                            col = p[min(6, k + 1)]                          # lit top edge
                        elif yy == sh - 2 and xx > 2:
                            col = p[k - 1]                                  # shadowed bottom edge
                        else:
                            col = p[k]
                        put(cv, px, py, col, w, h)
                if rnd.random() < .35:                                      # a crack with a lit lip
                    cx, cy = sx + rnd.randrange(3, 9), r * 16 + oy + rnd.randrange(2, max(3, sh - 4))
                    for i in range(rnd.randrange(3, 5)):
                        put(cv, cx + i, cy + i // 2, p[2], w, h)
                        put(cv, cx + i, cy + i // 2 - 1, p[min(6, k + 1)], w, h)
    return cv


def water(rnd, w=T, h=T):
    wa = R['water']
    cv = Canvas(w, h)
    cv.rect(0, 0, w, h, wa[2])                       # deep water is almost flat
    for x, y in scatter(rnd, 4, w, h, 9):            # short horizontal ripples, dark line under each
        ln = rnd.choice((4, 5, 6, 7))
        for i in range(ln):
            put(cv, x + i, y, wa[3], w, h)
            if 0 < i < ln - 1:
                put(cv, x + i + 1, y + 1, wa[1], w, h)
        if rnd.random() < .4:
            put(cv, x + ln // 2, y, wa[5], w, h)
    return cv


_hd_texture = hd.texture


def texture(kind, rnd, w=T, h=T):
    if kind == 'grass':
        return grass(rnd, w, h)
    if kind in ('dirt', 'sand'):
        return dirt(rnd, kind, w, h)
    if kind == 'cobble':
        return cobble(rnd, w, h)
    if kind == 'plaza':
        return plaza(rnd, w, h)
    if kind == 'water':
        return water(rnd, w, h)
    return _hd_texture(kind, rnd, w, h)


def blend_tile(inner, outer, sides, notch, rnd, d=6, rim=True, water=False):
    """Layered edge (guide 11): blades overhang -> violet under-shadow -> inner.
    Shoreline: overhang -> dark wet bank -> lit bank -> foam -> shallows -> deep."""
    a = texture(inner, rnd)
    b = grass(rnd, n=2)
    jn = hd.Noise(7, 8)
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
    dist = [[0 if mask[y][x] else 99 for x in range(T)] for y in range(T)]
    for _ in range(6):                               # small chamfer distance from the grass
        for y in range(T):
            for x in range(T):
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    u, v = x + dx, y + dy
                    if 0 <= u < T and 0 <= v < T and dist[v][u] + 1 < dist[y][x]:
                        dist[y][x] = dist[v][u] + 1
    above = lambda x, y, k: any(0 <= y - i and mask[y - i][x] for i in range(1, k + 1)) or \
        any(0 <= x - i and mask[y][x - i] for i in range(1, k + 1))
    g, e, wa = R['grass'], R['dirt'], R['water']
    cv = Canvas(T, T)
    for y in range(T):
        for x in range(T):
            dd = dist[y][x]
            if dd == 0:
                c = b.px[x, y]
            elif water:
                c = {1: e[1], 2: e[3] if above(x, y, 2) else e[1], 3: wa[5], 4: wa[4], 5: wa[3]}.get(dd, a.px[x, y])
                if dd == 3 and (x * 7 + y * 3) % 11 == 0:
                    c = wa[4]
            else:
                c = a.px[x, y]
                if dd == 1 or (dd == 2 and above(x, y, 2)):
                    c = shade(c)                     # grass casts a tiny violet shadow (light top-left)
            cv.px[x, y] = c
    # blades: 1-3 px strokes from the grass lip, leaning out; extra tufts near the edge
    edge = [(x, y) for y in range(T) for x in range(T) if mask[y][x] and any(
        0 <= x + dx < T and 0 <= y + dy < T and not mask[y + dy][x + dx] for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))]
    rnd.shuffle(edge)
    for x, y in edge[:max(4, len(edge) // 4)]:
        for dx, dy in ((0, 1), (1, 0), (0, -1), (-1, 0)):
            if 0 <= x + dx < T and 0 <= y + dy < T and not mask[y + dy][x + dx]:
                ln = rnd.choice((1, 2, 2, 3))
                for i in range(1, ln + 1):
                    u, v = x + dx * i, y + dy * i
                    if 0 <= u < T and 0 <= v < T:
                        cv.px[u, v] = g[4] if i == ln else g[3]
                cv.px[x, y] = g[3]
                break
    near = lambda x, y: mask[y][x] and any(0 <= x + dx < T and 0 <= y + dy < T and not mask[y + dy][x + dx]
                                            for dx in range(-4, 5) for dy in range(-4, 5))
    for x, y in scatter(rnd, 2, T, T, 8, keep=near):
        for dx, dy, k in TUFTS[1]:
            u, v = x + dx, y + dy
            if 0 <= u < T and 0 <= v < T and mask[v][u]:
                cv.px[u, v] = g[k - 1]
    return cv


# ------------------------------------------------------------------ walls and roofs
def bricks(cv, x, y, w, h, sp, rnd, bw=8, bh=4, gradient=True):
    """Implied mortar: flat face + scattered lighter/darker block dashes.
    Hard lines live on the frame (quoins) instead of on every brick."""
    cv.rect(x, y, w, h, sp[3])
    for r, yy in enumerate(range(y, y + h, bh)):
        off = 0 if r % 2 == 0 else bw // 2
        for xx in range(x - off, x + w, bw):
            k = rnd.random()
            x0, x1 = max(x, xx + 1), min(xx + bw - 2, x + w)
            if k < .22:                                        # a lighter block, lit top edge
                cv.rect(x0, yy + 1, x1 - x0, max(1, bh - 2), sp[4])
                cv.hline(x0, yy, x1 - x0, sp[5] if bh > 3 else sp[4])
            elif k < .40:                                      # a darker block with its seam
                cv.rect(x0, yy, x1 - x0, max(1, bh - 1), sp[2])
            elif k < .55:                                      # just the bed joint, implied
                cv.hline(x0, min(yy + bh - 1, y + h - 1), x1 - x0, sp[2])
    if w >= 24 and h >= 10:                                    # quoins: long/short corner stones
        for side in (0, 1):
            for r, yy in enumerate(range(y, y + h - 1, bh)):
                qw = (7 if r % 2 == 0 else 4) if bw <= 8 else (10 if r % 2 == 0 else 6)
                qx = x if side == 0 else x + w - qw
                cv.rect(qx, yy, qw, bh - 1, sp[5] if side == 0 else sp[4])
                cv.hline(qx, yy + bh - 1, qw, sp[2])
                cv.vline(qx + qw - 1 if side == 0 else qx, yy, bh - 1, sp[3] if side == 0 else sp[2])
                cv.hline(qx, yy, qw - 1, sp[6] if side == 0 else sp[5])


def cylinder(cv, x, y, w, h, sp, rnd, bh=5):
    """Round tower: value bands with a hard terminator, implied courses."""
    for px in range(x, x + w):
        t = (px - x) / max(1, w - 1)
        k = 5 if t < .18 else 4 if t < .42 else 3 if t < .68 else 2 if t < .88 else 1
        for py in range(y, y + h):
            cv.set(px, py, sp[k])
    for r, yy in enumerate(range(y, y + h, bh)):
        off = (r % 2) * 5
        for xx in range(x + off, x + w, 10):
            if rnd.random() < .55:
                for i in range(rnd.choice((4, 5, 6))):
                    px = xx + i
                    if x <= px < x + w and yy + bh - 1 < y + h:
                        c = cv.get(px, yy + bh - 1)
                        k = next((j for j in range(7) if sp[j] == c), 3)
                        cv.set(px, yy + bh - 1, sp[max(0, k - 1)])


def roof(cv, x, y, w, h, rp, rnd, ridge=True):
    """Roof plane = one value (lit by the top-left light). Implied shingle rows,
    a few chipped/darker shingles, rain streaks, one odd-hue shingle."""
    cv.rect(x, y, w, h, rp[3])
    row = 5
    rows = list(range(y + 3, y + h - 2, row))
    for r, ry in enumerate(rows):
        off = 0 if r % 2 == 0 else 3
        for sx in range(x - 6 + off, x + w, 6):
            k = rnd.random()
            x0, x1 = max(x + 2, sx), min(sx + 6, x + w - 2)
            if x1 <= x0:
                continue
            by = ry + row - 1
            if by < y + h - 2:
                cv.hline(x0, by, x1 - x0 - 1, rp[2])          # shingle bottom (rounded: skip last px)
            if k < .18:
                cv.hline(x0, ry, x1 - x0 - 2, rp[4])           # a lit shingle top
            elif k < .22 and r % 3 == 1:
                cv.rect(x0, ry, x1 - x0 - 1, row - 1, rp[2])   # a darker, older shingle
    for _ in range(max(1, w // 30)):                           # rain streaks
        sx, sy = rnd.randrange(x + 4, x + w - 4), rnd.randrange(y + 6, y + max(7, h - 6))
        for i in range(rnd.choice((2, 3))):
            if cv.get(sx, sy + i) == rp[3]:
                cv.set(sx, sy + i, rp[2])
    if rows and w > 24:                                        # the one odd shingle
        ry = rnd.choice(rows); sx = rnd.randrange(x + 6, x + w - 10)
        cv.rect(sx, ry, 4, row - 2, R['moss'][3])
    if ridge:
        cv.hline(x, y, w, rp[5]); cv.hline(x, y + 1, w, rp[4]); cv.hline(x, y + 2, w, rp[1])
    cv.hline(x, y + h - 2, w, rp[1]); cv.hline(x, y + h - 1, w, rp[0])
    for yy in range(y, y + h):                                 # gable trims: lit left, dark right
        cv.set(x, yy, rp[2]); cv.set(x + 1, yy, rp[5])
        cv.set(x + w - 1, yy, rp[0]); cv.set(x + w - 2, yy, rp[1])


_hd_plaster = hd.plaster


def plaster(cv, x, y, w, h, rnd, beams=True):
    p = R['plaster']
    cv.rect(x, y, w, h, p[4])                                  # flat wall face
    for px, py in scatter(rnd, max(2, w * h // 500), w, h, 14):   # faint patches as clusters
        for dy in range(2):
            cv.hline(x + px + dy, y + py + dy, rnd.choice((4, 5, 6)) - dy, p[3])
    for _ in range(1):                                         # a crack with a lit lip
        cx, cy = x + rnd.randrange(6, max(7, w - 8)), y + rnd.randrange(4, max(5, h - 8))
        for i in range(4):
            cv.set(cx + i // 2, cy + i, p[2]); cv.set(cx + i // 2 - 1, cy + i, p[5])
    for yy in range(max(0, h - 4), h):                         # grime where rain splashes
        for xx in range(w):
            if yy >= h - 2 or (xx * 5 + yy) % 7 < 3:
                cv.set(x + xx, y + yy, p[3])
    if beams:
        wd = R['wood']

        def beam_v(bx):
            cv.vline(bx, y, h, wd[4]); cv.vline(bx + 1, y, h, wd[3]); cv.vline(bx + 2, y, h, wd[3]); cv.vline(bx + 3, y, h, wd[1])

        def beam_h(by):
            cv.hline(x, by, w, wd[4]); cv.hline(x, by + 1, w, wd[3]); cv.hline(x, by + 2, w, wd[1])
        beam_h(y)
        beam_v(x); beam_v(x + w - 4)
        beam_h(y + h // 2 - 1)


def cast_shadow(cv, x, y, w, h):
    for yy in range(y, y + h):
        for xx in range(x, x + w):
            if cv.get(xx, yy)[3] == 0:
                cv.px[xx, yy] = SHADOW


for name in ('bricks', 'cylinder', 'roof', 'plaster', 'cast_shadow'):
    setattr(hd, name, globals()[name])


# ------------------------------------------------------------------ object finishing pass
OL = base.OUTLINE


def reduce_colours(cv, n=16):
    """Snap an object to its n most important colours (nearest by value+hue)."""
    px = cv.px
    cnt = Counter(px[x, y] for y in range(cv.h) for x in range(cv.w) if px[x, y][3] == 255)
    if len(cnt) <= n:
        return
    keep = [c for c, _ in cnt.most_common(n)]
    if OL in cnt and OL not in keep:
        keep[-1] = OL

    def near(c):
        return min(keep, key=lambda k: (k[0] - c[0]) ** 2 * .3 + (k[1] - c[1]) ** 2 * .59 + (k[2] - c[2]) ** 2 * .11)
    def hs(c):
        h, sat, _ = colorsys.rgb_to_hsv(c[0] / 255, c[1] / 255, c[2] / 255)
        return h * 360, sat
    for c, k in cnt.most_common():                         # accents (flags, cloth) keep their hue
        h, sat = hs(c)
        if c not in keep and sat > .45 and k >= 3:
            h2, s2 = hs(near(c))
            if s2 < .3 or min(abs(h - h2), 360 - abs(h - h2)) > 35:
                keep.append(c)
    memo = {}
    for y in range(cv.h):
        for x in range(cv.w):
            c = px[x, y]
            if c[3] == 255 and c not in keep:
                px[x, y] = memo.setdefault(c, near(c))


def clean_orphans(cv, passes=2, protect=()):
    """Merge single pixels into their most common neighbour (clusters, not noise).
    Bright speculars (glints, glow) are kept on purpose."""
    px = cv.px
    for _ in range(passes):
        for y in range(cv.h):
            for x in range(cv.w):
                c = px[x, y]
                if c[3] != 255 or c == OL or c in protect or sum(c[:3]) > 640:
                    continue
                nb = [cv.get(x + dx, y + dy) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))]
                if any(n == c for n in nb):
                    continue
                solid = [n for n in nb if n[3] == 255 and n != OL]
                if len(solid) >= 3:
                    px[x, y] = Counter(solid).most_common(1)[0][0]


def finish(cv, colours=16, ground=True, shadow=(3, 2)):
    """Selout on the lit side, ink on the shadow side, violet ground contact,
    colour budget, orphan cleanup, and a translucent cast shadow down-right."""
    px = cv.px
    W, H = cv.w, cv.h
    solid = lambda x, y: 0 <= x < W and 0 <= y < H and px[x, y][3] == 255 and px[x, y] != OL
    for y in range(H):
        for x in range(W):
            if px[x, y] != OL:
                continue
            if ground and y >= H - 3 and not solid(x, y + 1):
                px[x, y] = (0, 0, 0, 0)                       # no outline where it meets the ground
                continue
            if solid(x + 1, y) or solid(x, y + 1):           # outline on the lit (top/left) side
                n = px[x + 1, y] if solid(x + 1, y) else px[x, y + 1]
                px[x, y] = mixc(n, INK[1], .62)               # selout: the object's own dark tone
            else:
                px[x, y] = INK[1]
    reduce_colours(cv, colours)
    clean_orphans(cv)
    if shadow:
        sx, sy = shadow
        sil = [(x, y) for y in range(H) for x in range(W) if px[x, y][3] == 255]
        occ = set(sil)
        for x, y in sil:
            u, v = x + sx, y + sy
            if 0 <= u < W and 0 <= v < H and (u, v) not in occ and px[u, v][3] == 0:
                px[u, v] = SHADOW
        if ground:                                            # contact shadow under the base
            for x in range(W):
                for y in range(H - 1, max(0, H - 6), -1):
                    if px[x, y][3] == 255:
                        for i in (1, 2):
                            if y + i < H and px[x, y + i][3] == 0:
                                px[x, y + i] = SHADOW
                        break
    return cv


def wrap(fn, **kw):
    def inner(*a, **k):
        return finish(fn(*a, **k), **kw)
    return inner


base.texture = texture
base.blend_tile = blend_tile
hd.texture = texture
base.house = wrap(hd.house, colours=20)
base.town_hall = wrap(hd.town_hall, colours=22)
base.clan_hall = wrap(hd.clan_hall, colours=22)
base.castle = wrap(hd.castle, colours=20)
base.market_stall = wrap(hd.market_stall, colours=18)
base.tree = wrap(hd.tree, colours=12)
_prop = wrap(hd.prop, colours=12)


def prop(kind, rnd):
    if kind == 'flowers':                                     # flowers sit inside grass tiles too
        return finish(hd.prop(kind, rnd), colours=10, shadow=None, ground=False)
    return _prop(kind, rnd)


base.prop = prop

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
