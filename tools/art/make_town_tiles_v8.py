"""Town tileset v8: new pieces for the grand trading city (Port Varrow).

Reference: Logan's revamped city picture (2026-12-14), cropped onto the
reference board in /mnt/project-files/hollowmere-art/references/port-varrow/.

New stamps (added after every older stamp, so older tile ids don't move):
- City walls: front wall (tileable), side wall (tileable), round wall tower,
  keep gatehouse, city gate (towers + portcullis arch).
- Harbour: stone quay wall (tileable, plus a mooring-ring variant), wooden
  pier (tileable) and pier end, rowboat, sailing boat, dock crane, bollard,
  crate stack.
- Clan quarter and yards: log cabin, thatched longhall, cart, crop rows,
  potted tree, sacks, training dummy, weapon rack, woodpile.

Gates and piers are drawn as non-solid tiles: the map's Collision layer says
where the walls are, so the road can pass under an arch and people can walk
out along a pier.

Run:  python3 tools/art/make_town_tiles_v8.py   -> client/tiles/town.png + town.tsj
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
import make_town_tiles_v7 as v7  # noqa: E402,F401  (town hall, clan roof)

R, T, INK, OL = hd.R, base.T, v3.INK, base.OUTLINE
Canvas = base.Canvas
tone = hd.tone
DARK = (20, 18, 24, 255)


def tidy(cv, colours=18):
    """Finishing for tileable pieces: colour budget and orphan cleanup only
    (no outline or cast shadow at the left/right edges, so copies join)."""
    v3.reduce_colours(cv, colours)
    v3.clean_orphans(cv)
    return cv


def walkway(cv, x, y, w, h, sp, rnd):
    """Top of a wall seen from above: worn flagstones, lit."""
    for yy in range(y, y + h):
        for xx in range(x, x + w):
            k = 4 if (xx // 7 + (yy // 5) % 2) % 2 else 5
            if (yy - y) % 5 == 4 or (xx + ((yy // 5) % 2) * 3) % 7 == 0:
                k = 3
            cv.set(xx, yy, sp[k])


# ------------------------------------------------------------------ city walls
def wall_front(rnd, tw=2):
    """Wall seen from the front: walkway, battlements, rubble face, plinth. Tileable."""
    W, H = tw * T, 3 * T
    cv = Canvas(W, H)
    sp = R['castle']
    walkway(cv, 0, 0, W, 12, sp, rnd)
    cv.hline(0, 0, W, OL)
    # battlements on the front edge (period 8 tiles evenly in 32 px)
    for xx in range(0, W):
        merlon = (xx % 8) < 5
        top = 12 if merlon else 18
        for yy in range(top, 22):
            u = xx % 8
            k = 5 if yy == top else 4 if u < 2 else 3 if u < 4 else 2
            if not merlon:
                k = 2
            cv.set(xx, yy, sp[k])
        if merlon:
            cv.set(xx, top - 1, OL)
            if xx % 8 == 4:
                for yy in range(top, 22):
                    cv.set(xx + 1, yy, OL)
        else:
            cv.set(xx, 17, OL)
    for xx in range(W):
        if xx % 8 == 0:
            for yy in range(12, 18):
                cv.set(xx - 1 if xx else W - 1, yy, OL)
    cv.hline(0, 22, W, sp[1])
    # rubble face
    off = v4.rubble(W, H - 32, random.Random(rnd.random()), (7, 14), (5, 7), .6)
    for yy in range(23, H - 9):
        for xx in range(W):
            k = 3 + off[yy - 23][xx]
            if yy < 27:                                     # shadow under the parapet lip
                k -= 1
            cv.set(xx, yy, sp[max(1, min(5, k))])
    # arrow slit on each tile
    for sx in range(T // 2 - 1, W, T):
        cv.rect(sx - 1, 38, 4, 14, sp[5]); cv.rect(sx, 40, 2, 11, DARK); cv.set(sx, 40, sp[2])
    # plinth: a slightly proud course with a lit top
    for yy in range(H - 9, H - 2):
        for xx in range(W):
            cv.set(xx, yy, sp[4] if yy == H - 9 else sp[3] if (xx // 9 + yy // 4) % 2 else sp[2])
    cv.hline(0, H - 2, W, OL)
    for xx in range(W):                                      # moss creeping up the base
        if rnd.random() < .3:
            for d in range(rnd.choice((1, 2, 3))):
                cv.set(xx, H - 3 - d, R['moss'][rnd.choice((2, 3, 4))])
    return tidy(cv, 16)


def wall_side(rnd):
    """Wall running north-south, seen from above: walkway between two parapets. Tileable."""
    cv = Canvas(T, T)
    sp = R['castle']
    walkway(cv, 8, 0, 16, T, sp, rnd)
    for yy in range(T):
        for x0, lit in ((0, True), (24, False)):
            merlon = (yy % 8) < 5
            for xx in range(x0, x0 + 8):
                u = xx - x0
                if not merlon and (u > 4 if lit else u < 3):
                    k = 2
                else:
                    k = (5 if u < 3 else 4) if lit else (3 if u < 4 else 2)
                cv.set(xx, yy, sp[k])
            if merlon and yy % 8 == 4:
                cv.hline(x0, yy + 1, 8, OL)
        cv.set(0, yy, OL); cv.set(T - 1, yy, OL)
        cv.set(8, yy, sp[2]); cv.set(23, yy, sp[1])
    return tidy(cv, 12)


def wall_tower(rnd):
    """Round wall tower with a battlemented top seen from above, 3x4."""
    W, H = 3 * T, 4 * T
    cv = Canvas(W, H)
    sp = R['castle']
    cx = W // 2
    hd.cylinder(cv, 8, 34, W - 16, H - 36, sp, rnd)
    # top: a lit disc (the roof platform) ringed by merlons
    ry = 13
    for yy in range(34 - ry * 2, 34 + 4):
        for xx in range(4, W - 4):
            d = ((xx - cx) / (W / 2 - 4)) ** 2 + ((yy - 26) / ry) ** 2
            if d <= 1:
                ring = d > .55
                a = math.atan2(yy - 26, xx - cx)
                merlon = ring and (int((a + math.pi) / (math.pi / 6)) % 2 == 0)
                if ring:
                    k = (5 if xx < cx - 6 else 4 if xx < cx + 8 else 2) if merlon else 2
                    if not merlon and yy > 26:
                        k = 3
                else:
                    k = 4 if xx < cx + 4 else 3
                    if (yy - 26) % 6 == 0 or (xx + ((yy - 26) // 6) * 5) % 11 == 0:
                        k -= 1                               # flagstone joints
                cv.set(xx, yy, sp[k])
    for yy in range(36, 40):                                 # shadow of the overhang
        for xx in range(8, W - 8):
            c = cv.get(xx, yy)
            if c[3]:
                cv.set(xx, yy, v3.shade(c))
    for wy in (58, 92):                                      # arrow slits
        cv.rect(cx - 2, wy, 5, 15, sp[5]); cv.rect(cx - 1, wy + 2, 3, 12, DARK); cv.set(cx - 1, wy + 2, sp[2])
    cv.outline()
    return cv


def gatehouse(rnd, tw=4, th=4, roof=True, torches=True):
    """Square gate towers either side of a portcullis arch. The arch opening
    reaches the bottom edge so a road can run through it."""
    W, H = tw * T, th * T
    cv = Canvas(W, H)
    sp, ir, wd = R['castle'], R['iron'], R['wood']
    face_y = 30
    hd.bricks(cv, 0, face_y, W, H - face_y, sp, rnd, 10, 6)
    # two square towers, standing a little proud with their own battlements
    tw_ = 26
    for tx in (0, W - tw_):
        hd.bricks(cv, tx, 10, tw_, H - 10, sp, rnd, 10, 6)
        for yy in range(10, H):
            cv.set(tx + tw_ - 1 if tx == 0 else tx, yy, sp[1] if tx == 0 else sp[5])
        walkway(cv, tx + 2, 2, tw_ - 4, 8, sp, rnd)
        for xx in range(tx, tx + tw_):
            if (xx - tx) % 8 < 5:
                cv.rect(xx, 0, 1, 10, sp[5 if (xx - tx) % 8 < 2 else 4])
                cv.set(xx, 0, OL)
        cv.hline(tx, 10, tw_, sp[1])
        cv.rect(tx + tw_ // 2 - 2, 30, 4, 12, DARK)               # slit windows
        cv.rect(tx + tw_ // 2 - 2, 60, 4, 12, DARK)
    # centre parapet
    for xx in range(tw_, W - tw_):
        if (xx - tw_) % 8 < 5:
            cv.rect(xx, 20, 1, 10, sp[4])
            cv.set(xx, 20, OL)
    walkway(cv, tw_, 16, W - 2 * tw_, 4, sp, rnd)
    cv.hline(tw_, face_y, W - 2 * tw_, sp[1])
    if roof:                                                       # little blue roof over the arch
        rb = R['roof_blue']
        for yy in range(face_y - 10, face_y + 2):
            half = (W - 2 * tw_) / 2 * (yy - face_y + 12) / 12
            for xx in range(int(W / 2 - half), int(W / 2 + half) + 1):
                cv.set(xx, yy, tone(rb, .75 - (xx - W / 2 + half) / max(1, 2 * half) * .5, xx, yy, 1, 5))
        cv.hline(tw_, face_y + 2, W - 2 * tw_, rb[1])
    # arch: voussoirs, dark passage, raised portcullis
    aw = W - 2 * tw_ - 12
    ax = W // 2 - aw // 2
    top = face_y + 22
    for yy in range(top - 6, H):
        for xx in range(ax - 5, ax + aw + 5):
            dx = (xx - W / 2 + .5) / (aw / 2 + 5)
            if yy < top + aw / 2 and dx * dx + ((yy - top - aw / 2) / (aw / 2 + 5)) ** 2 > 1:
                continue
            cv.set(xx, yy, sp[5] if xx < W / 2 else sp[4])
    for a in range(0, 181, 18):
        r_ = aw / 2 + 3
        px = int(W / 2 + math.cos(math.radians(180 + a)) * r_)
        py = int(top + aw / 2 + math.sin(math.radians(180 + a)) * r_)
        cv.set(px, py, sp[2])
    for yy in range(top, H):
        for xx in range(ax, ax + aw):
            dx = (xx - W / 2 + .5) / (aw / 2)
            if yy < top + aw / 2 and dx * dx + ((yy - top - aw / 2) / (aw / 2)) ** 2 > 1:
                continue
            k = DARK if yy < H - 22 else R['dirt'][3 if (xx + yy) % 5 else 2] if yy > H - 14 else (52, 40, 30, 255)
            cv.set(xx, yy, k)
    for xx in range(ax + 2, ax + aw - 1, 5):                       # portcullis teeth
        for yy in range(top + 2, top + 18):
            dx = (xx - W / 2 + .5) / (aw / 2)
            if dx * dx + ((yy - top - aw / 2) / (aw / 2)) ** 2 <= 1 or yy >= top + aw / 2:
                cv.set(xx, yy, ir[3]); cv.set(xx + 1, yy, ir[1])
        cv.set(xx, top + 18, ir[5])
    for yy in (top + 6, top + 12):
        for xx in range(ax + 1, ax + aw - 1):
            dx = (xx - W / 2 + .5) / (aw / 2)
            if dx * dx + ((yy - top - aw / 2) / (aw / 2)) ** 2 <= 1 or yy >= top + aw / 2:
                cv.set(xx, yy, ir[2])
    if torches:
        for tx in (ax - 12, ax + aw + 8):
            cv.rect(tx, top + 10, 3, 8, wd[2]); cv.set(tx + 1, top + 18, wd[1])
            for i, c in enumerate((R['flame'][6], R['flame'][5], R['flame'][4], R['flame'][3])):
                cv.set(tx + 1, top + 9 - i, c)
                if i < 2:
                    cv.set(tx, top + 9 - i, R['flame'][4]); cv.set(tx + 2, top + 9 - i, R['flame'][3])
    hd.banner(cv, 7, 50, 11, 26, R['blue'])
    hd.banner(cv, W - 18, 50, 11, 26, R['blue'])
    cv.outline()
    return cv


# ------------------------------------------------------------------ harbour
def quay_wall(rnd, ring=False):
    """Stone quay edge: coping on the cobble side, dressed blocks, wet foot. 1x2, tileable."""
    cv = Canvas(T, 2 * T)
    sp, wa = R['stone'], R['water']
    for yy in range(0, 9):                                   # coping stones
        for xx in range(T):
            k = 5 if yy < 2 else 4 if yy < 7 else 2
            if xx % 16 == 0:
                k = 2
            cv.set(xx, yy, sp[k])
    for yy in range(9, 2 * T - 6):                           # face: big dressed blocks
        row = (yy - 9) // 9
        for xx in range(T):
            seam = (yy - 9) % 9 == 8 or (xx + (row % 2) * 8) % 16 == 0
            k = 2 if seam else (3 if (xx + row) % 16 < 9 else 3)
            if yy > 2 * T - 18:
                k = max(1, k - 1)                            # darker, wet
            cv.set(xx, yy, sp[k])
    for xx in range(T):                                      # weed and slime at the waterline
        for d in range(rnd.choice((2, 3, 4))):
            cv.set(xx, 2 * T - 7 - d, R['moss'][rnd.choice((1, 2, 3))])
    for yy in range(2 * T - 6, 2 * T):                       # lap of the water against the wall
        for xx in range(T):
            cv.set(xx, yy, wa[5] if yy == 2 * T - 6 and (xx // 3) % 2 else wa[3] if yy < 2 * T - 3 else wa[2])
    if ring:
        ir = R['iron']
        cx, cy = T // 2, 22
        for a in range(0, 360, 20):
            cv.set(int(cx + math.cos(math.radians(a)) * 5), int(cy + 3 + math.sin(math.radians(a)) * 5), ir[2 if a < 180 else 4])
        cv.rect(cx - 2, cy - 4, 4, 4, ir[3]); cv.set(cx - 2, cy - 4, ir[5])
    return tidy(cv, 14)


def pier(rnd, end=False):
    """Wooden pier, 2 wide: planks across, posts down each side. Tileable north-south."""
    W, H = 2 * T, T
    cv = Canvas(W, H)
    wd = R['wood']
    for yy in range(H):
        plank = yy // 8
        for xx in range(4, W - 4):
            k = 4 if plank % 2 else 3
            if yy % 8 == 7:
                k = 1
            elif yy % 8 == 0:
                k = 5 if xx < W - 12 else 4
            if (xx + plank * 7) % 23 == 0:
                k = 2                                        # plank butt joint
            cv.set(xx, yy, wd[k])
        if yy % 8 == 3:
            for nx in (8, W - 9):
                cv.set(nx, yy, R['iron'][2])                 # nail heads
    for px in (0, W - 6):                                    # side posts every half tile
        for py in range(2, H, 16):
            for yy in range(py, py + 9):
                for xx in range(px, px + 6):
                    cv.set(xx, yy, wd[5 if xx - px < 2 else 3 if xx - px < 4 else 1])
            cv.hline(px, py, 6, wd[5]); cv.hline(px, py + 9, 6, OL)
    if end:
        for yy in range(H - 8, H):
            for xx in range(0, W):
                cv.px[xx, yy] = (0, 0, 0, 0)
        cv.hline(4, H - 9, W - 8, OL)
        for px in (0, W - 6):
            for yy in range(H - 14, H - 1):
                for xx in range(px, px + 6):
                    cv.set(xx, yy, wd[5 if xx - px < 2 else 3 if xx - px < 4 else 1])
            cv.hline(px, H - 1, 6, R['water'][5])
    for xx in range(W):
        if cv.get(xx, 0)[3] == 0 and cv.get(xx, 1)[3]:
            pass
    return tidy(cv, 12)


def rowboat(rnd):
    """Small rowing boat, bow up, oars shipped. 1x2."""
    cv = Canvas(T, 2 * T)
    wd = R['wood']
    cx = T / 2
    for yy in range(4, 2 * T - 4):
        t = (yy - 4) / (2 * T - 8)
        half = 11 * math.sin(min(1, t * 1.6 + .05) * math.pi / 2) * (1 - max(0, t - .8) * 1.5)
        for xx in range(int(cx - half), int(cx + half) + 1):
            edge = abs(xx - cx + .5) > half - 2.5
            k = (5 if xx < cx else 3) if edge else 2 if (yy // 5) % 2 else 1
            cv.set(xx, yy, wd[k])
    for by in (22, 36, 48):                                  # thwarts
        for xx in range(int(cx - 8), int(cx + 9)):
            if cv.get(xx, by)[3]:
                cv.set(xx, by, wd[4]); cv.set(xx, by + 1, wd[2])
    for side in (-1, 1):                                     # oars
        for i in range(16):
            x = int(cx + side * (4 + i * .9)); y = 30 + i // 2
            cv.set(x, y, wd[5])
        cv.rect(int(cx + side * 18) - 1, 37, 3, 4, wd[4])
    cv.outline()
    return v3.finish(cv, colours=10, ground=False, shadow=None)


def sailboat(rnd):
    """Single-mast trading boat at the quay, sail furled half up. 4x4."""
    W, H = 4 * T, 4 * T
    cv = Canvas(W, H)
    wd, cw = R['wood'], R['cloth_w']
    hy = 86
    for yy in range(hy, H - 6):                              # hull
        t = (yy - hy) / (H - 6 - hy)
        x0 = 6 + t * 16 + (1 - t) ** 3 * 0
        x1 = W - 4 - t * 10
        for xx in range(int(x0), int(x1)):
            plank = (yy - hy) // 4
            k = 3 if plank % 2 else 2
            if yy == hy or yy == hy + 1:
                k = 5
            if xx > x1 - 18:
                k = max(1, k - 1)
            cv.set(xx, yy, wd[k])
    for xx in range(8, W - 6):                               # deck rail
        cv.set(xx, hy - 1, wd[4]); cv.set(xx, hy - 2, OL if xx % 9 else wd[3])
    mx = W // 2 - 4
    for yy in range(6, hy):                                  # mast
        cv.set(mx, yy, wd[4]); cv.set(mx + 1, yy, wd[3]); cv.set(mx + 2, yy, wd[1])
    for yy in range(14, 64):                                 # sail: curved belly, seams, shadow side
        t = (yy - 14) / 50
        x1 = mx + 4 + int(34 * math.sin(t * math.pi * .9 + .1))
        for xx in range(mx + 3, x1):
            u = (xx - mx - 3) / max(1, x1 - mx - 3)
            v = .8 - u * .45 + (.1 if (yy - 14) % 10 == 0 else 0)
            cv.set(xx, yy, tone(cw, v, xx, yy, 1, 6))
    cv.hline(mx - 2, 14, 44, wd[2])                          # yard
    for yy in range(14, hy, 3):                              # stay rope to the bow
        cv.set(mx - (yy - 14) // 2, yy, wd[1])
    for i, xx in enumerate(range(24, 70, 14)):              # cargo on deck
        cv.rect(xx, hy - 9, 9, 8, wd[4 if i % 2 else 3]); cv.hline(xx, hy - 9, 9, wd[5]); cv.vline(xx + 8, hy - 9, 8, wd[1])
    for xx in range(0, W):                                   # waterline ripple
        for yy in (H - 6, H - 5):
            if (xx // 4 + yy) % 3 == 0:
                cv.set(xx, yy, R['water'][5])
    cv.outline()
    return v3.finish(cv, colours=16, ground=False, shadow=None)


def crane(rnd):
    """Wooden dock crane: post, jib, rope and hook. 2x3."""
    W, H = 2 * T, 3 * T
    cv = Canvas(W, H)
    wd, ir = R['wood'], R['iron']
    px = 14
    cv.rect(px - 6, H - 12, 18, 8, wd[2]); cv.hline(px - 6, H - 12, 18, wd[4])
    for yy in range(10, H - 12):
        cv.set(px, yy, wd[5]); cv.set(px + 1, yy, wd[4]); cv.set(px + 2, yy, wd[3]); cv.set(px + 3, yy, wd[1])
    for i in range(46):                                      # jib reaching out over the water
        x, y = px + 2 + i, 12 + i // 6
        cv.set(x, y, wd[4]); cv.set(x, y + 1, wd[2])
    for i in range(30):                                      # brace
        cv.set(px + 3 + i // 2 + i // 3, 40 - i, wd[3])
    for yy in range(20, 52):                                 # rope
        cv.set(px + 44, yy, wd[1])
    cv.rect(px + 42, 52, 5, 2, ir[3]); cv.set(px + 46, 54, ir[3]); cv.set(px + 46, 55, ir[4]); cv.set(px + 45, 56, ir[2])
    cv.rect(px - 4, H - 26, 10, 10, wd[3])                   # winch drum
    for yy in range(H - 26, H - 16, 2):
        cv.hline(px - 4, yy, 10, wd[2])
    cv.outline()
    return v3.finish(cv, colours=12)


def bollard(rnd):
    cv = Canvas(T, T)
    ir = R['iron']
    for yy in range(14, 28):
        for xx in range(11, 21):
            cv.set(xx, yy, ir[4 if xx < 14 else 3 if xx < 18 else 1])
    for xx in range(9, 23):
        cv.set(xx, 12, ir[5]); cv.set(xx, 13, ir[3])
    cv.outline()
    return v3.finish(cv, colours=8)


def crate_stack(rnd):
    """Crates and a barrel stacked for loading. 2x2."""
    W, H = 2 * T, 2 * T
    cv = Canvas(W, H)
    wd = R['wood']

    def crate(x, y, s):
        cv.rect(x, y, s, s, wd[3]); cv.hline(x, y, s, wd[5]); cv.vline(x, y, s, wd[4])
        cv.vline(x + s - 1, y, s, wd[1]); cv.hline(x, y + s - 1, s, wd[1])
        for i in range(s):
            cv.set(x + i, y + i, wd[2]); cv.set(x + i, y + s - 1 - i, wd[2])
        cv.rect(x - 1, y - 1, s + 2, 1, OL)
    crate(4, 30, 22); crate(28, 34, 18); crate(10, 10, 18)
    for yy in range(28, 58):                                 # barrel
        for xx in range(48, 62):
            t = (xx - 48) / 13
            cv.set(xx, yy, wd[4 if t < .3 else 3 if t < .65 else 1])
        if yy in (31, 54):
            cv.hline(48, yy, 14, R['iron'][2])
    cv.outline()
    return v3.finish(cv, colours=12)


# ------------------------------------------------------------------ clan quarter and yards
def log_wall(cv, x, y, w, h, rnd):
    lg = R['log']
    for yy in range(y, y + h):
        r = (yy - y) % 6
        for xx in range(x, x + w):
            k = 5 if r == 0 else 4 if r == 1 else 3 if r < 4 else 2 if r == 4 else 0
            if r == 5:
                k = 1
            cv.set(xx, yy, lg[k])
        if r == 2:
            for xx in range(x, x + w):
                if rnd.random() < .05:
                    cv.set(xx, yy, lg[2])
    for yy in range(y, y + h - 1, 6):                        # notched log ends at the corners
        for ex in (x - 3, x + w):
            for v in range(5):
                for u in range(3):
                    cv.set(ex + u, yy + v, lg[4 if v < 2 else 2])
            cv.set(ex + 1, yy + 2, lg[1])


def thatch_roof(cv, x0, y0, x1, y1, rnd):
    """Thatch: bundled courses that bulge at their lower edge, straw strokes
    running down the slope, a bound ridge, a thick soft eave."""
    th = R['sand']
    H = y1 - y0
    course = 9
    for xx in range(x0, x1):
        u = (xx - x0) / max(1, x1 - x0 - 1)
        for yy in range(y0, y1):
            c = (yy - y0) % course
            bulge = 1 if (xx // 7) % 2 else 0
            v = .78 - (yy - y0) / H * .22 - u * .18
            if c >= course - 2 - bulge:
                v -= .32                                 # shadow under each course
            elif c < 2:
                v += .1
            if (xx * 5 + (yy // 2) * 3) % 7 == 0:
                v -= .14                                 # straw strokes
            cv.set(xx, yy, tone(th, max(0, min(1, v)), xx, yy, 1, 6))
    for yy in range(y0, y0 + 5):                         # ridge bundle
        for xx in range(x0 + 2, x1 - 2):
            cv.set(xx, yy, th[5] if yy < y0 + 2 else th[3] if yy < y0 + 4 else th[1])
    for xx in range(x0 + 8, x1 - 8, 12):
        cv.vline(xx, y0, 5, R['wood'][1])
    for xx in range(x0, x1):                             # soft, ragged eave
        for d in range(rnd.choice((2, 3, 3, 4))):
            cv.set(xx, y1 + d, th[3 - min(2, d)])
    for yy in range(y0, y1 + 3):                         # rounded verges
        for xx in (x0, x0 + 1, x1 - 2, x1 - 1):
            if cv.get(xx, yy)[3]:
                cv.set(xx, yy, th[2] if xx < x0 + 2 else th[1])


def log_cabin(rnd, thatched=False):
    """Clan hall in the clan quarter: log walls, deep roof, chimney, banners. 5x4."""
    W, H = 5 * T, 4 * T
    cv = Canvas(W, H)
    wy0, wy1 = 66, H - 8
    log_wall(cv, 12, wy0, W - 24, wy1 - wy0, rnd)
    if thatched:
        thatch_roof(cv, 4, 14, W - 4, wy0 + 2, rnd)
        for i, (dx, dy) in enumerate(((0, 0), (1, 1), (2, 2), (3, 3))):     # crossed ridge poles
            cv.set(W // 2 - 4 + dx, 8 + dy, R['wood'][2]); cv.set(W // 2 + 4 - dx, 8 + dy, R['wood'][2])
    else:
        v6.tile_roof(cv, 3, 12, W - 3, wy0 + 3, R['roof_brown'], rnd, sag=1)
        v6.stack(cv, W - 46, 2, 14)
        for i in range(6):                                   # smoke
            cv.set(W - 42 + (i % 2), 0 + i // 2, (200, 200, 205, 160))
    for yy in range(wy0 + 3, wy0 + 6):                       # eave shadow
        for xx in range(12, W - 12):
            c = cv.get(xx, yy)
            if c[3]:
                cv.set(xx, yy, v3.shade(c))
    dw, dh = 14, 24                                          # door with a little porch roof
    dx = W // 2 - dw // 2
    v6.plank_door(cv, dx, wy1 - dh, dw, dh)
    for wx in (30, W - 44):
        v6.leaded_window(cv, wx, wy0 + 14, 12, 10, shutters=True)
    hd.banner(cv, 2, wy0 + 6, 9, 22, R['red'])
    hd.banner(cv, W - 11, wy0 + 6, 9, 22, R['red'])
    v6.woodpile(cv, W - 26, wy1 - 4)
    cv.outline()
    return cv


def cart(rnd):
    """Hand cart with a spoked wheel, loaded with sacks. 2x1."""
    W, H = 2 * T, T
    cv = Canvas(W, H)
    wd = R['wood']
    cv.rect(10, 12, 40, 9, wd[3]); cv.hline(10, 12, 40, wd[5]); cv.hline(10, 20, 40, wd[1])
    for xx in range(10, 50, 8):
        cv.vline(xx, 12, 9, wd[2])
    for i in range(14):
        cv.set(50 + i, 15 + i // 5, wd[4])                   # shafts
    for sx in (14, 26, 36):                                  # sacks
        for yy in range(4, 12):
            for xx in range(sx, sx + 10):
                if (xx - sx - 4.5) ** 2 / 25 + (yy - 8) ** 2 / 16 <= 1:
                    cv.set(xx, yy, R['cloth_w'][4 if xx < sx + 4 else 3 if xx < sx + 7 else 2])
    cx, cy = 22, 23
    for a in range(0, 360, 8):
        cv.set(int(cx + math.cos(math.radians(a)) * 7), int(cy + math.sin(math.radians(a)) * 7), wd[1])
    for a in range(0, 180, 45):
        for r_ in range(7):
            cv.set(int(cx + math.cos(math.radians(a)) * r_), int(cy + math.sin(math.radians(a)) * r_), wd[3])
            cv.set(int(cx - math.cos(math.radians(a)) * r_), int(cy - math.sin(math.radians(a)) * r_), wd[3])
    cv.outline()
    return v3.finish(cv, colours=12)


def crops(rnd):
    """Vegetable bed: tilled rows with leafy plants. 2x2, walk-on decor."""
    W, H = 2 * T, 2 * T
    cv = Canvas(W, H)
    d, lf = R['dirt'], R['leaf']
    for yy in range(2, H - 2):
        for xx in range(2, W - 2):
            r = (yy - 2) % 10
            cv.set(xx, yy, d[2] if r in (0, 1, 8, 9) else d[3] if r < 5 else d[4])
    for row in range(6):
        for col in range(6):
            x, y = 6 + col * 10 + (row % 2) * 2, 6 + row * 10
            for dx, dy, k in ((0, 0, 4), (1, 0, 5), (-1, 1, 3), (0, 1, 4), (1, 1, 3), (2, 1, 2), (0, 2, 2), (1, -1, 5)):
                cv.set(x + dx, y + dy, lf[k])
    for xx in range(0, W):                                   # low wattle edge
        for yy in (0, 1, H - 2, H - 1):
            cv.set(xx, yy, R['wood'][3 if (xx // 3) % 2 else 2])
    for yy in range(H):
        for xx in (0, 1, W - 2, W - 1):
            cv.set(xx, yy, R['wood'][3 if (yy // 3) % 2 else 2])
    return tidy(cv, 12)


def potted_tree(rnd):
    """Clipped tree in a stone planter, for the plaza. 1x2."""
    cv = Canvas(T, 2 * T)
    sp, lf = R['stone'], R['leaf']
    cv.rect(8, 46, 16, 14, sp[3]); cv.hline(7, 45, 18, sp[5]); cv.hline(7, 46, 18, sp[4]); cv.vline(23, 46, 14, sp[1])
    cv.vline(15, 30, 16, R['wood'][2]); cv.vline(16, 30, 16, R['wood'][1])
    for yy in range(6, 34):
        for xx in range(3, 29):
            dd = ((xx - 16) / 13) ** 2 + ((yy - 19) / 13) ** 2
            if dd <= 1:
                v = .85 - (xx - 3) / 26 * .4 - (yy - 6) / 28 * .3 + (.12 if (xx * 3 + yy * 5) % 13 == 0 else 0)
                cv.set(xx, yy, tone(lf, max(0, min(1, v)), xx, yy, 1, 6))
    cv.outline()
    return v3.finish(cv, colours=12)


def sacks(rnd):
    cv = Canvas(T, T)
    cw = R['cloth_w']
    for sx, sy in ((4, 14), (15, 12), (9, 6)):
        for yy in range(sy, sy + 13):
            for xx in range(sx, sx + 13):
                if (xx - sx - 6) ** 2 / 40 + (yy - sy - 7) ** 2 / 36 <= 1:
                    cv.set(xx, yy, cw[5 if xx < sx + 5 and yy < sy + 6 else 4 if xx < sx + 8 else 2])
        cv.hline(sx + 4, sy + 1, 5, R['wood'][2])
    cv.outline()
    return v3.finish(cv, colours=8)


def dummy(rnd):
    """Straw training dummy on a post."""
    cv = Canvas(T, 2 * T)
    th, wd = R['sand'], R['wood']
    cv.vline(15, 20, 42, wd[3]); cv.vline(16, 20, 42, wd[1])
    cv.hline(5, 26, 22, wd[3]); cv.hline(5, 27, 22, wd[1])
    for yy in range(24, 46):
        for xx in range(9, 23):
            if (xx - 15.5) ** 2 / 45 + (yy - 35) ** 2 / 130 <= 1:
                cv.set(xx, yy, tone(th, .7 - (xx - 9) / 14 * .4, xx, yy, 1, 6))
    for yy in range(10, 23):
        for xx in range(10, 22):
            if (xx - 15.5) ** 2 + (yy - 16) ** 2 <= 30:
                cv.set(xx, yy, tone(th, .75 - (xx - 10) / 12 * .4, xx, yy, 1, 6))
    cv.hline(10, 33, 12, R['red'][3])
    cv.outline()
    return v3.finish(cv, colours=10)


def weapon_rack(rnd):
    cv = Canvas(T, T)
    wd, ir = R['wood'], R['iron']
    cv.rect(3, 22, 26, 3, wd[3]); cv.hline(3, 22, 26, wd[5])
    cv.vline(4, 6, 22, wd[2]); cv.vline(27, 6, 22, wd[2]); cv.hline(4, 9, 24, wd[3])
    for i, x in enumerate((8, 13, 18, 23)):
        cv.vline(x, 2 + (i % 2) * 2, 20, ir[4] if i % 2 else wd[4]); cv.vline(x + 1, 2 + (i % 2) * 2, 20, ir[2] if i % 2 else wd[2])
        cv.hline(x - 1, 14, 4, wd[1])
    cv.outline()
    return v3.finish(cv, colours=10)


def big_woodpile(rnd):
    cv = Canvas(2 * T, T)
    v6.woodpile(cv, 6, 22)
    v6.woodpile(cv, 24, 22)
    v6.woodpile(cv, 15, 14)
    cv.outline()
    return v3.finish(cv, colours=10)


NEW = [
    ('City wall', lambda r: wall_front(r), False),
    ('City wall (side)', wall_side, False),
    ('Wall tower', v3.wrap(wall_tower, colours=18), 'auto'),
    ('Keep gatehouse', lambda r: v3.wrap(gatehouse, colours=22)(r, 4, 4, True, False), False),
    ('City gate', lambda r: v3.wrap(gatehouse, colours=22)(r, 5, 4, False, True), False),
    ('Quay wall', lambda r: quay_wall(r), True),
    ('Quay wall (ring)', lambda r: quay_wall(r, ring=True), True),
    ('Pier', lambda r: pier(r), False),
    ('Pier end', lambda r: pier(r, end=True), False),
    ('Rowboat', rowboat, True),
    ('Sailing boat', sailboat, True),
    ('Dock crane', crane, 'auto'),
    ('Bollard', bollard, True),
    ('Crate stack', crate_stack, True),
    ('Log cabin', v3.wrap(lambda r: log_cabin(r), colours=22), 'auto'),
    ('Thatched longhall', v3.wrap(lambda r: log_cabin(r, thatched=True), colours=22), 'auto'),
    ('Cart', cart, True),
    ('Crop rows', crops, False),
    ('Potted tree', potted_tree, 'auto'),
    ('Sacks', sacks, True),
    ('Training dummy', dummy, 'auto'),
    ('Weapon rack', weapon_rack, True),
    ('Woodpile', big_woodpile, True),
]
DECK = {'Pier', 'Pier end'}        # walkable over water (paint_ground keeps them out of Collision)

_add = base.Sheet.add


def add(self, name, cv, solid='auto', stamp=True, newline=False, terrain=None):
    res = _add(self, name, cv, solid=solid, stamp=stamp, newline=newline, terrain=terrain)
    if name == 'Torch':                                       # the last old stamp: append the new ones
        rnd = random.Random(808)
        for nm, fn, sol in NEW:
            c, r = _add(self, nm, fn(rnd), solid=sol, newline=nm == 'City wall')
            if nm in DECK:
                cv2 = self.items[-1][5]
                for y in range(cv2.h // T):
                    for x in range(cv2.w // T):
                        self.props.setdefault((r + y) * base.COLS + c + x, {})['deck'] = 'true'
    return res


base.Sheet.add = add

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
