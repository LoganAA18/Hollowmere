"""Town tileset v4: rounder, more organic shapes on top of v3.

Logan's note on v3: "still cartoon style... want it more rounded, not straight
points that make it feel like a puzzle. The castle looks like a Lego block."

Changes over v3 (same layout and tile ids):
- rubble stonework: walls are rounded stones of mixed sizes (lit top-left arc,
  dark bottom-right crescent), many left implied, instead of rectangular dashes
- round towers: stone courses bow around the curve, the base curves too
- worn battlements: merlons with rounded tops and uneven heights
- bell-shaped cone roofs with curved shingle rows and a curved eave
- scalloped (fish-scale) shingle rows on house roofs
- every object's silhouette gets softened corners before it is re-outlined
- path and pond edges: rounded outer corners, rounded inner corners and a
  slower, larger wobble so the tile grid stops showing

Run:  python3 tools/art/make_town_tiles_v4.py   -> client/tiles/town.png + town.tsj
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(__file__))
import make_town_tiles as base  # noqa: E402
import make_town_tiles_hd as hd  # noqa: E402
import make_town_tiles_v3 as v3  # noqa: E402  (palette, ground, finishing pass)
from make_town_tiles import Canvas, T  # noqa: E402

R = hd.R
OL = base.OUTLINE


# ------------------------------------------------------------------ rubble stone pattern
def rubble(w, h, rnd, sw=(6, 13), sh=(4, 7), show=.62):
    """Per-pixel tone offsets for a wall of rounded stones (0 = wall base tone)."""
    off = [[0] * w for _ in range(h)]
    y = 0
    while y < h:
        rh = rnd.randint(*sh)
        x = -rnd.randint(0, sw[1] // 2)
        while x < w:
            cw = rnd.randint(*sw)
            r = rnd.random()
            if r < show:
                face = 0 if r < show * .6 else (1 if r < show * .85 else -1)
                W, H = cw - 1, rh - 1                         # 1 px implied joint right/below
                rad = 2 if min(W, H) >= 5 else 1
                inside = lambda u, v: 0 <= u < W and 0 <= v < H and min(u, W - 1 - u) + min(v, H - 1 - v) >= rad
                for v in range(H):
                    for u in range(W):
                        if not inside(u, v):
                            continue
                        px, py = x + u, y + v
                        if not (0 <= px < w and 0 <= py < h):
                            continue
                        o = face
                        if not inside(u + 1, v) or not inside(u, v + 1):
                            o = face - 1                                    # dark bottom-right crescent
                        elif (not inside(u - 1, v) or not inside(u, v - 1)) and u < W * .7 and v < H * .7:
                            o = face + 1                                    # lit top-left arc
                        off[py][px] = o
                if face == 0 and rnd.random() < .5:                       # some joints only implied
                    for u in range(W):
                        if 0 <= x + u < w and 0 <= y + H - 1 < h and off[y + H - 1][x + u] == -1 and u > W // 2:
                            off[y + H - 1][x + u] = 0
            x += cw
        y += rh
    return off


def bricks(cv, x, y, w, h, sp, rnd, bw=8, bh=4, gradient=True):
    """Rubble wall: rounded stones on a flat base, quoins kept as a soft frame."""
    big = bw >= 10
    off = rubble(w, h, rnd, (8, 16) if big else (5, 11), (5, 8) if big else (3, 6), .55 if w > 20 else .4)
    for yy in range(h):
        for xx in range(w):
            cv.set(x + xx, y + yy, sp[max(1, min(6, 3 + off[yy][xx]))])
    if w >= 24 and h >= 10:                                    # rounded quoins down both corners
        for side in (0, 1):
            yy = y
            r = 0
            while yy < y + h - 2:
                qh = bh + rnd.choice((0, 1))
                qw = (7 if r % 2 == 0 else 5) if not big else (10 if r % 2 == 0 else 7)
                qx = x if side == 0 else x + w - qw
                face = 5 if side == 0 else 4
                for v in range(min(qh - 1, y + h - yy)):
                    for u in range(qw):
                        corner = (u in (0, qw - 1)) and (v in (0, qh - 2))
                        inner_corner = (u == (qw - 1 if side == 0 else 0)) and v in (0, qh - 2)
                        if corner and inner_corner:
                            continue
                        k = face
                        if v == qh - 2 or (side == 0 and u == qw - 1) or (side == 1 and u == 0 and v > 0):
                            k = face - 2
                        elif v == 0:
                            k = min(6, face + 1)
                        cv.set(qx + u, yy + v, sp[k])
                yy += qh
                r += 1


def cylinder(cv, x, y, w, h, sp, rnd, bh=5):
    """Round tower: light bands with a hard terminator; rubble courses bowed
    around the curve; the base curves down at the front."""
    off = rubble(w, h + 6, rnd, (6, 12), (4, 6), .6)
    for px in range(x, x + w):
        t = (px - x) / max(1, w - 1)
        k = 5 if t < .16 else 4 if t < .40 else 3 if t < .66 else 2 if t < .87 else 1
        bow = math.sin(t * math.pi)
        lift = int(round(3 * (1 - bow)))                      # base curves: sides end higher
        for py in range(y, y + h - lift):
            sy = py - y - int(round(bow * 3))                 # courses bow downward in the middle
            o = off[max(0, min(h + 5, sy + 3))][px - x]
            o = max(-1, min(1, o)) if k <= 2 else o           # keep the shadow side calm
            cv.set(px, py, sp[max(0, min(6, k + o))])
    if h > 30:                                                 # a flared plinth: towers sit wide on the ground
        ph = 9
        for px in range(x - 2, x + w + 2):
            t = (px - x + 2) / max(1, w + 3)
            k = 5 if t < .16 else 4 if t < .40 else 3 if t < .66 else 2 if t < .87 else 1
            lift = int(round(3 * (1 - math.sin(t * math.pi))))
            top = y + h - ph - int(round(math.sin(t * math.pi) * 2))
            for py in range(top, y + h - lift):
                kk = k + (1 if py == top else 0) - (1 if py == top + 1 else 0)
                cv.set(px, py, sp[max(1, min(6, kk))])


def crenels(cv, x, y, w, cp, m=5):
    """Worn battlements: rounded merlon tops, a little uneven."""
    rnd = random.Random(x * 13 + y)
    step = m * 2 + 1
    for xx in range(x + 1, x + w - 2, step):
        mw = min(m + 2, x + w - xx)
        drop = rnd.choice((0, 0, 1))
        for yy in range(drop, 5):
            for px in range(xx, xx + mw):
                u = px - xx
                if yy == drop and (u == 0 or u == mw - 1):
                    continue                                   # rounded top corners
                k = 5 if u == 0 else 2 if u == mw - 1 else 4
                if yy == drop or (yy == drop + 1 and u in (0, mw - 1)):
                    k = min(6, k + 1)
                cv.set(px, y + yy, cp[k])
        if rnd.random() < .25 and mw >= 4:                     # a chipped corner
            cv.px[min(cv.w - 1, xx + mw - 2), y + drop + 1] = cp[3]
    for px in range(x, x + w):
        cv.set(px, y + 5, cp[4]); cv.set(px, y + 6, cp[3]); cv.set(px, y + 7, cp[2])


def cone_roof(cv, cx, base_y, half_w, height, rp):
    """Bell-shaped cone: concave sides, flared eave, curved shingle courses."""
    for i in range(height + 2):
        y = base_y - i
        f = max(0, 1 - i / height)
        half = half_w * f ** 1.4 + (1.5 if i <= 1 else 0)
        for xx in range(int(round(cx - half)), int(round(cx + half)) + 1):
            t = (xx - (cx - half)) / max(1, 2 * half)
            k = 5 if t < .2 else 4 if t < .45 else 3 if t < .72 else 2
            row = i + math.sin(t * math.pi) * 2.2 * f
            if int(row) % 4 == 0 and 0 < i:
                k -= 1                                         # curved shingle course
            cv.set(xx, y, rp[max(1, k)])
    for xx in range(int(cx - half_w) - 1, int(cx + half_w) + 2):
        t = (xx - (cx - half_w)) / max(1, 2 * half_w)
        sag = int(round(math.sin(max(0, min(1, t)) * math.pi) * 2))
        cv.set(xx, base_y + 1 + sag, rp[1])                    # eave curves round the tower
        cv.set(xx, base_y + 2 + sag, R['castle'][1])           # its shadow on the stone


def roof(cv, x, y, w, h, rp, rnd, ridge=True):
    """Roof plane as one value with soft fish-scale shingle rows."""
    cv.rect(x, y, w, h, rp[3])
    row = 5
    rows = list(range(y + 3, y + h - 2, row))
    for r, ry in enumerate(rows):
        off = 0 if r % 2 == 0 else 3
        for sx in range(x - 6 + off, x + w, 6):
            by = ry + row - 1
            if by >= y + h - 2:
                continue
            for u in range(6):                                 # U-shaped shingle bottom
                px = sx + u
                if not (x + 2 <= px < x + w - 2):
                    continue
                if u in (1, 2, 3, 4):
                    cv.set(px, by, rp[2])
                if u == 0:
                    cv.set(px, by - 1, rp[2])
                if u in (2, 3) and rnd.random() < .5:
                    cv.set(px, ry, rp[4])                      # soft lit crown on some shingles
            if rnd.random() < .05:
                for u in (1, 2, 3, 4):
                    for v in range(1, row - 1):
                        if x + 2 <= sx + u < x + w - 2:
                            cv.set(sx + u, ry + v, rp[2])
    for _ in range(max(1, w // 30)):
        sx, sy = rnd.randrange(x + 4, x + w - 4), rnd.randrange(y + 6, y + max(7, h - 6))
        for i in range(rnd.choice((2, 3))):
            if cv.get(sx, sy + i) == rp[3]:
                cv.set(sx, sy + i, rp[2])
    if rows and w > 24:
        ry = rnd.choice(rows); sx = rnd.randrange(x + 6, x + w - 10)
        for u in range(1, 5):
            for v in range(0, row - 2):
                cv.set(sx + u, ry + v, R['moss'][3])
    if ridge:
        cv.hline(x + 2, y, w - 4, rp[5]); cv.hline(x + 1, y + 1, w - 2, rp[4]); cv.hline(x, y + 2, w, rp[1])
    cv.hline(x, y + h - 2, w, rp[1]); cv.hline(x + 1, y + h - 1, w - 2, rp[0])
    for yy in range(y + 2, y + h - 1):
        cv.set(x, yy, rp[2]); cv.set(x + 1, yy, rp[5])
        cv.set(x + w - 1, yy, rp[0]); cv.set(x + w - 2, yy, rp[1])


for name in ('bricks', 'cylinder', 'crenels', 'cone_roof', 'roof'):
    setattr(hd, name, globals()[name])


# ------------------------------------------------------------------ softer silhouettes
_v3_finish = v3.finish


def soften(cv, passes=2):
    """Strip the outer outline, round off convex corners, outline again."""
    px = cv.px
    W, H = cv.w, cv.h
    clear = lambda x, y: not (0 <= x < W and 0 <= y < H) or px[x, y][3] == 0
    ring = [(x, y) for y in range(H) for x in range(W) if px[x, y] == OL and any(
        clear(x + dx, y + dy) for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)))]
    for x, y in ring:
        px[x, y] = (0, 0, 0, 0)
    for _ in range(passes):
        cut = []
        for y in range(H):
            for x in range(W):
                if px[x, y][3] != 255:
                    continue
                u, d, l, r = clear(x, y - 1), clear(x, y + 1), clear(x - 1, y), clear(x + 1, y)
                if u + d + l + r == 2 and not (u and d) and not (l and r):
                    if y >= H - 3 and d:
                        continue                               # keep the base flat on the ground
                    cut.append((x, y))
        for x, y in cut:
            px[x, y] = (0, 0, 0, 0)
    cv.outline(OL)
    return cv


def finish(cv, colours=16, ground=True, shadow=(3, 2)):
    if shadow:                                                 # not for scattered bits like flowers
        soften(cv, 2 if cv.w >= 64 else 1)
    return _v3_finish(cv, colours=colours, ground=ground, shadow=shadow)


v3.finish = finish


# ------------------------------------------------------------------ rounder ground
def cobble(rnd, w=T, h=T):
    """Rounded cobbles: corners cut by 2, lit crown, dark crescent."""
    c, gap = R['cobble'], R['cobble'][1]
    cv = Canvas(w, h)
    cv.rect(0, 0, w, h, gap)
    rh = 8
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
            U, V = sw - 2, rh - 2
            for yy in range(rh - 1):
                for xx in range(sw - 1):
                    if min(xx, U - xx) + min(yy, V - yy) < 2:
                        continue
                    col = c[k]
                    edge_br = min(U - xx, V - yy) == 0 or min(xx, U - xx) + min(yy, V - yy) == 2 and (xx > U / 2 or yy > V / 2)
                    edge_tl = (yy == 0 or xx == 0 or min(xx, U - xx) + min(yy, V - yy) == 2) and xx < U * .7 and yy < V * .6
                    if edge_br:
                        col = c[k - 1]
                    elif edge_tl:
                        col = c[min(6, k + 1)]
                    v3.put(cv, x0 + xx, r * rh + yy, col, w, h)
            x0 += sw
    for _ in range(2):
        y = rnd.randrange(h // rh) * rh + rh - 1
        x = rnd.randrange(w)
        for i in range(rnd.randrange(3, 6)):
            if cv.px[(x + i) % w, y] == gap:
                v3.put(cv, x + i, y, R['grass'][2], w, h)
    return cv


v3.cobble = cobble

_v3_blend_src = v3.blend_tile


def blend_tile(inner, outer, sides, notch, rnd, d=6, rim=True, water=False):
    """v3 layered edge, with a rounder outline: slower, larger wobble, rounded
    outer corners and rounded inner corners."""
    Noise16 = hd.Noise(11, 16)
    j1 = lambda t: int(Noise16(t, 5) * 6.5)
    j2 = lambda t: int(Noise16(t, 23) * 6.5)
    rr = 12

    def is_outer(x, y):
        t_, b_, l_, r_ = 't' in sides, 'b' in sides, 'l' in sides, 'r' in sides
        top, bot = d + j1(x), T - 1 - d - j2(x)
        lef, rig = d + j2(y), T - 1 - d - j1(y)
        if t_ and y < top: return True
        if b_ and y > bot: return True
        if l_ and x < lef: return True
        if r_ and x > rig: return True
        for a, b, left, top_ in ((t_, l_, True, True), (t_, r_, False, True), (b_, l_, True, False), (b_, r_, False, False)):
            if a and b:
                cx = d + rr if left else T - 1 - d - rr
                cy = d + rr if top_ else T - 1 - d - rr
                inx = x < cx if left else x > cx
                iny = y < cy if top_ else y > cy
                if inx and iny and math.hypot(x - cx, y - cy) > rr:
                    return True                                # rounded outer corner
        if notch:
            nx = x if 'l' in notch else T - 1 - x
            ny = y if 't' in notch else T - 1 - y
            jx = j2(y) if 'l' in notch else j1(y)
            jy = j1(x) if 't' in notch else j2(x)
            if nx < d + jx and ny < d + jy:
                c = d - 6
                if nx > c and ny > c and math.hypot(nx - c, ny - c) > 6.5:
                    return False                               # rounded tip of the grass corner
                return True
        return False

    return _blend_with(is_outer, inner, rnd, water)


def _blend_with(is_outer, inner, rnd, water):
    """Same banding as v3.blend_tile, driven by a custom edge shape."""
    a = v3.texture(inner, rnd)
    b = v3.grass(rnd, n=2)
    mask = [[is_outer(x, y) for x in range(T)] for y in range(T)]
    dist = [[0 if mask[y][x] else 99 for x in range(T)] for y in range(T)]
    for _ in range(6):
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
                    c = v3.shade(c)
            cv.px[x, y] = c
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
    return cv


base.blend_tile = blend_tile

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
