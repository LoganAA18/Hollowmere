"""Town tileset v7: the town hall redrawn from references.

References (study only): real medieval town halls and guildhalls (an open
market arcade along the square, an upper great hall with tall pointed windows,
a crenellated parapet with dragon-head gargoyles, a tower rising from the roof
with a clock, an open bell stage and a gallery, a gilded guard weathervane, the
coat of arms over the entrance); LPC exterior tiles for arches, voussoirs and
stone facades. Same layout and tile ids as v6.
Run:  python3 tools/art/make_town_tiles_v7.py   -> client/tiles/town.png + town.tsj
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(__file__))
import make_town_tiles as base  # noqa: E402
import make_town_tiles_hd as hd  # noqa: E402
import make_town_tiles_v3 as v3  # noqa: E402
import make_town_tiles_v4 as v4  # noqa: E402
import make_town_tiles_v5 as v5  # noqa: E402
import make_town_tiles_v6 as v6  # noqa: E402
from make_town_tiles import Canvas, T  # noqa: E402

R = hd.R
INK = v3.INK


def stone_face(cv, x, y, w, h, sp, rnd, big=False):
    hd.bricks(cv, x, y, w, h, sp, rnd, 12 if big else 8, 5 if big else 4)


def arch(cv, x, y, w, h, sp, inside=None):
    """Round arch opening: fanned voussoirs, dark recess, lit inner edge."""
    cx, r = x + w / 2, w / 2
    spring = y + r                                          # where the curve starts
    for py in range(int(y - 3), y + h):
        for px in range(x - 3, x + w + 3):
            dx, dy = px + .5 - cx, py + .5 - spring
            d = math.hypot(dx, dy) if py < spring else abs(dx)
            if d <= r:
                c = inside[py - y][px - x] if inside and 0 <= py - y < h and 0 <= px - x < w else INK[0]
                if d > r - 2 and (dx < 0 or py < spring - r * .6):
                    c = INK[1]                                # the recess shades the inside top-left
                cv.set(px, py, c)
            elif py < spring and d <= r + 3:
                a = math.atan2(dy, dx)                        # voussoirs fan from the centre
                k = int((a + math.pi) / (math.pi / 9))
                lit = dx < 0
                c = sp[5 if lit else 4] if k % 2 else sp[4 if lit else 3]
                if d > r + 2.2:
                    c = sp[2]
                if abs((a + math.pi) % (math.pi / 9)) < .06:
                    c = sp[2]
                cv.set(px, py, c)
    cv.rect(int(cx) - 2, int(y - 4), 5, 4, sp[5]); cv.set(int(cx) + 2, int(y - 2), sp[2])   # keystone


def pointed_window(cv, x, y, w, h):
    """Tall pointed (ogival) window with a mullion, tracery and a lit sill."""
    g, st = R['glass'], R['stone']
    cx = x + w / 2
    for py in range(y - 2, y + h + 1):
        for px in range(x - 2, x + w + 2):
            dx = abs(px + .5 - cx)
            top = y + (dx / (w / 2 + 2)) ** 1.6 * 6
            if py < top:
                continue
            frame = dx > w / 2 - .5 or py < top + 2 or py >= y + h
            if frame:
                c = st[5] if px < cx else st[3]
            else:
                c = g[2] if (py - y) < h * .45 else g[1]
                if px == x or py < top + 3:
                    c = g[0]
                if (px + py) % 4 == 0 and c != g[0]:
                    c = g[3]
            cv.set(px, py, c)
    cv.vline(int(cx), y + 3, h - 3, st[4])
    cv.set(int(cx) - 1, y + 4, R['light'][1] if 'light' in R else g[6])
    cv.hline(x - 3, y + h + 1, w + 6, st[5]); cv.hline(x - 3, y + h + 2, w + 6, st[2])


def shield(cv, x, y, w=12, h=14):
    """Coat of arms: red field, gold chevron, outlined."""
    rd, gd = R['red'], R['gold']
    for py in range(h):
        half = w / 2 if py < h * .55 else w / 2 * (1 - (py - h * .55) / (h * .45))
        for px in range(w):
            dx = px + .5 - w / 2
            if abs(dx) <= half:
                c = rd[4] if dx < 0 else rd[3]
                if abs(abs(dx) - (py - 2) * .6) < 1.1 and py > 2:
                    c = gd[4] if dx < 0 else gd[3]
                if abs(dx) > half - 1 or py == 0:
                    c = gd[2]
                cv.set(x + px, y + py, c)


def gargoyle(cv, x, y, face_right=True):
    st = R['stone']
    d = 1 if face_right else -1
    for i, (dx, dy, k) in enumerate(((0, 0, 4), (d, 0, 4), (2 * d, 0, 3), (3 * d, 1, 3), (4 * d, 1, 2), (1 * d, 1, 2),
                                     (2 * d, 1, 2), (3 * d, 0, 5), (4 * d, 2, 1))):
        cv.set(x + dx, y + dy, st[k])
    cv.set(x + 3 * d, y, R['gold'][3])                       # a glint of an eye


def hall_interior(aw, ah, idx, rnd, entrance=False):
    """What you see through an arcade arch: a lit back wall, a flagstone floor,
    a trader's goods (crates, sacks, barrels or a cloth stall) and lantern light."""
    st, wd, pl, gd = R['stone'], R['wood'], R['plaster'], R['gold']
    g = [[st[2]] * aw for _ in range(ah)]
    floor = ah - 8
    for y in range(ah):
        for x in range(aw):
            if y >= floor:                                   # flagstone floor, lighter toward the front
                c = st[3] if y > floor + 3 else st[2]
                if (x + (y // 3) * 4) % 8 == 0 or y == floor:
                    c = st[1]
            else:                                            # back wall: stone blocks in the shade
                c = st[2]
                if (y % 5 == 4) or ((x + (y // 5) * 5) % 10 == 0):
                    c = st[1]
            g[y][x] = c
    for y in range(min(5, ah)):                              # the vault is darkest at the top
        for x in range(aw):
            g[y][x] = INK[1] if y < 3 else st[1]
    if entrance:
        return g
    lx = aw // 2
    for y in range(6, 18):                                   # lantern glow on the back wall
        for x in range(aw):
            d = ((x - lx) / 7) ** 2 + ((y - 9) / 6) ** 2
            if d < 1 and y < floor:
                g[y][x] = st[3] if d < .5 else st[2] if g[y][x] == st[1] else g[y][x]
    g[6][lx] = R['iron'][2]; g[7][lx] = R['iron'][2]
    g[8][lx] = R['flame'][5]; g[9][lx] = R['flame'][4]; g[8][lx - 1] = R['iron'][1]; g[8][lx + 1] = R['iron'][1]

    def box(x0, y0, w, h, ramp, lid=True):
        for y in range(h):
            for x in range(w):
                c = ramp[3]
                if y == 0 and lid: c = ramp[5]
                elif x == 0: c = ramp[4]
                elif x == w - 1 or y == h - 1: c = ramp[1]
                elif y == h // 2: c = ramp[2]
                if 0 <= y0 + y < ah and 0 <= x0 + x < aw:
                    g[y0 + y][x0 + x] = c

    def sack(x0, y0, ramp):
        for y in range(7):
            half = (2 if y == 0 else 3) if y < 2 else 4
            for x in range(-half, half):
                c = ramp[4] if x < -1 else ramp[3] if x < 2 else ramp[2]
                if y == 6: c = ramp[1]
                if 0 <= y0 + y < ah and 0 <= x0 + x < aw:
                    g[y0 + y][x0 + x] = c
        g[y0 + 1][x0] = R['wood'][1]                          # tied neck

    kind = idx % 4
    base = floor + 4
    if kind == 0:                                            # crates stacked, sack in front
        box(2, base - 9, 9, 9, wd); box(4, base - 16, 7, 7, wd); sack(16, base - 6, pl)
    elif kind == 1:                                          # cloth merchant: rolls on a table
        for x in range(2, aw - 2):
            g[base - 7][x] = wd[4]; g[base - 6][x] = wd[2]
        for x in (3, aw - 4):
            for y in range(base - 5, base + 1): g[y][x] = wd[1]
        for k, rp in enumerate((R['red'], R['blue'], R['gold'], R['green'])):
            for y in range(base - 11, base - 7):
                for x in range(3 + k * 5, 7 + k * 5):
                    if x < aw - 2:
                        g[y][x] = rp[4] if y == base - 11 else rp[3] if x < 5 + k * 5 else rp[2]
    elif kind == 2:                                          # barrels
        for bx in (4, 13):
            for y in range(base - 10, base):
                for x in range(bx - 4, bx + 4):
                    c = wd[4] if x < bx - 1 else wd[3] if x < bx + 2 else wd[2]
                    if y in (base - 8, base - 3): c = R['iron'][2]
                    if y == base - 10: c = wd[5]
                    g[y][x] = c
        sack(21, base - 6, pl)
    else:                                                    # fruit and veg baskets
        for bx, rp in ((5, R['red']), (13, R['gold']), (20, R['green'])):
            for y in range(base - 6, base):
                for x in range(bx - 3, bx + 4):
                    if 0 <= x < aw:
                        g[y][x] = wd[3] if y > base - 4 else (rp[4] if (x + y) % 2 else rp[3])
    return g


def town_hall(rnd):
    W, H = 6 * T, 6 * T
    cv = Canvas(W, H)
    st, sl, wd = R['stone'], R['roof_slate'], R['wood']
    roof_y0, roof_y1 = 62, 100
    up_y, up_y1 = 98, 138
    arc_y, found_y = 141, H - 7
    x0, x1 = 6, W - 6
    # --- tower rising from the ridge (drawn first: the front roof plane hides its base)
    tw, tx = 40, W // 2 - 20
    stone_face(cv, tx, 36, tw, roof_y0 + 6 - 36, st, rnd)
    for v in range(36, roof_y0 + 6):                         # tower quoins/edges
        cv.set(tx, v, st[5]); cv.set(tx + tw - 1, v, st[1])
    cx, cy = W // 2, 49                                      # clock
    cv.ellipse(cx, cy, 11.5, 11.5, st[2]); cv.ellipse(cx, cy, 10.5, 10.5, R['gold'][3])
    cv.ellipse(cx, cy, 9, 9, R['plaster'][5]); cv.ellipse(cx + .8, cy + .8, 8, 8, R['plaster'][4])
    for a in range(12):
        px, py = cx + math.cos(a * math.pi / 6) * 7.2, cy + math.sin(a * math.pi / 6) * 7.2
        cv.set(int(round(px)), int(round(py)), INK[1] if a % 3 else R['gold'][1])
    for i in range(6): cv.set(cx, cy - i, INK[1])
    for i in range(5): cv.set(cx + i, cy + i // 2, INK[1])
    cv.set(cx, cy, R['gold'][5])
    # open bell stage with a gallery
    bs_y = 18
    cv.rect(tx - 2, bs_y, tw + 4, 16, st[3])
    for bx in (tx + 4, tx + 22):
        arch(cv, bx, bs_y + 2, 14, 13, st)
    for bx in (tx + 8, tx + 26):                             # bells hanging in the openings
        cv.ellipse(bx + 3, bs_y + 10, 3.2, 3, R['gold'][3]); cv.set(bx + 2, bs_y + 8, R['gold'][5]); cv.set(bx + 4, bs_y + 11, R['gold'][1])
    cv.hline(tx - 4, bs_y + 16, tw + 8, st[5]); cv.hline(tx - 4, bs_y + 17, tw + 8, st[2])  # gallery ledge
    for gx in range(tx - 4, tx + tw + 4, 3):                 # gallery balusters
        cv.vline(gx, bs_y + 18, 4, st[4]); cv.set(gx + 1, bs_y + 18, st[2])
    cv.hline(tx - 4, bs_y + 22, tw + 8, st[2])
    # spire with a gilded guard weathervane
    v5.cone_roof(cv, W // 2, bs_y - 1, 26, 15, sl)
    vx = W // 2
    for py in range(0, 4): cv.set(vx, py, R['gold'][3])
    cv.set(vx + 1, 1, R['red'][4]); cv.set(vx + 2, 1, R['red'][4]); cv.set(vx + 1, 2, R['red'][3])
    # --- main roof with two dormers
    v6.tile_roof(cv, 2, roof_y0, W - 2, roof_y1, sl, rnd, sag=0)
    for dxr in (int(W * .2), int(W * .72)):
        v6.dormer(cv, dxr, roof_y0 + 10, sl)
    # --- upper storey: the great hall
    stone_face(cv, x0, up_y, x1 - x0, up_y1 - up_y, st, rnd)
    for x in range(x0, x1):                                  # eave shadow
        for d in (0, 1, 2):
            c = cv.get(x, roof_y1 + d)
            if c[3] == 255:
                cv.set(x, roof_y1 + d, v3.shade(c))
    for px in range(x0 - 2, x1 + 2):                         # crenellated parapet line under the eave
        cv.set(px, up_y + 3, st[5]); cv.set(px, up_y + 4, st[2])
    for gx, right in ((x0 - 1, False), (x1, True)):
        gargoyle(cv, gx, up_y + 2, right)
    for wxp in (x0 + 12, x0 + 36, x1 - 46, x1 - 22):
        pointed_window(cv, wxp, up_y + 10, 10, 20)
    # proclamation balcony with the coat of arms and banners
    bx0, bx1 = W // 2 - 22, W // 2 + 22
    pointed_window(cv, W // 2 - 6, up_y + 8, 12, 22)
    cv.rect(bx0, up_y1 - 8, bx1 - bx0, 3, st[4]); cv.hline(bx0, up_y1 - 8, bx1 - bx0, st[5])
    for px in range(bx0, bx1, 3):
        cv.vline(px, up_y1 - 13, 5, st[4]); cv.set(px + 1, up_y1 - 13, st[2])
    cv.hline(bx0, up_y1 - 14, bx1 - bx0, st[5])
    cv.hline(bx0, up_y1 - 5, bx1 - bx0, st[1])
    for i in range(4):                                       # corbels under the balcony
        cv.rect(bx0 + 3 + i * 11, up_y1 - 4, 3, 3, st[3]); cv.set(bx0 + 3 + i * 11, up_y1 - 4, st[5])
    for bxp in (x0 + 26, x1 - 32):
        hd.banner(cv, bxp, up_y + 8, 7, 24, R['red'], emblem='gold')
    # string course between the floors
    cv.hline(x0 - 2, up_y1, x1 - x0 + 4, st[5]); cv.hline(x0 - 2, up_y1 + 1, x1 - x0 + 4, st[4])
    cv.hline(x0 - 2, up_y1 + 2, x1 - x0 + 4, st[1])
    # --- ground floor: open market arcade
    stone_face(cv, x0, arc_y, x1 - x0, found_y - arc_y, st, rnd, big=True)
    n = 5
    aw = 24
    gap = (x1 - x0 - n * aw) / (n + 1)
    goods_rnd = random.Random(3)
    for i in range(n):
        ax = int(x0 + gap + i * (aw + gap))
        ah = found_y - (arc_y + 6)
        inside = hall_interior(aw, ah, i, goods_rnd, entrance=(i == n // 2))
        arch(cv, ax, arc_y + 6, aw, ah, st, inside)
        if i == n // 2:                                      # the entrance: doors set back in the arch
            hd.door(cv, ax + 3, found_y - 20, aw - 6, 20, double=True)
            shield(cv, ax + aw // 2 - 6, arc_y - 2 - 14 + 1)
        else:
            v6.lantern(cv, ax + aw + int(gap / 2) - 3, arc_y + 8) if i in (1, 3) else None
    # --- worn steps and foundation
    off = v4.rubble(x1 - x0 + 4, 5, random.Random(7), (6, 10), (3, 4), .75)
    for v in range(5):
        for u in range(x1 - x0 + 4):
            if cv.get(x0 - 2 + u, found_y + v)[3] == 0 or v >= 1:
                cv.set(x0 - 2 + u, found_y + v, st[max(1, min(6, 3 + off[v][u]))])
    cv.hline(x0 - 2, found_y, x1 - x0 + 4, st[5])
    v6.ivy(cv, x0 + 2, up_y + 6, found_y + 1, rnd)
    cv.outline()
    return cv


base.town_hall = v3.wrap(town_hall, colours=26)

# The clan hall's roof was the same green as the grass and vanished into it.
R['roof_clan'] = v3.gramp(352, 7, 6, .55, .20, .84, .32)      # deep wine-red shingles


def clan_hall(rnd):
    keep = R['roof_green']
    R['roof_green'] = R['roof_clan']
    try:
        return hd.clan_hall(rnd)
    finally:
        R['roof_green'] = keep


base.clan_hall = v3.wrap(clan_hall, colours=22)

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
