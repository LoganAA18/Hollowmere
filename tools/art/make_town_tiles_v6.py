"""Town tileset v6: houses redrawn from references (reference-first workflow).

References studied for the houses (study only, nothing copied):
- Real medieval timber framing: jettied upper storey on a bressummer beam with
  joist ends showing, close-studded lower storey, wattle-and-daub plaster panels,
  curved corner braces, leaded casement windows, plank doors with strap hinges.
- Pixel art: LPC exterior tiles (timber posts, slate/tile roofs, windows, doors,
  flower boxes) and slynyrd/aseprite top-down house advice (roof has volume,
  roof shadow on the walls, short texture marks, consistent light).

Everything else is the same as v5. Same layout and tile ids.
Run:  python3 tools/art/make_town_tiles_v6.py   -> client/tiles/town.png + town.tsj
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
import make_town_tiles_v5 as v5  # noqa: E402,F401
from make_town_tiles import Canvas, T  # noqa: E402

R = hd.R
INK = v3.INK


# ------------------------------------------------------------------ parts
def tile_roof(cv, x0, y0, x1, y1, rp, rnd, sag=1):
    """Front roof plane: one base value, staggered shingles of varied width with a
    scalloped dark bottom, a lit ridge that sags a little, verge boards, a ragged eave."""
    W = x1 - x0
    for x in range(x0, x1):
        t = (x - x0) / max(1, W - 1)
        dip = int(round(sag * math.sin(t * math.pi)))
        for y in range(y0 + dip, y1):
            cv.set(x, y, rp[3])
    row = 4
    for r, ry in enumerate(range(y0 + 4, y1 - 3, row)):
        x = x0 + 2 - (r % 2) * 3
        while x < x1 - 2:
            sw = rnd.choice((4, 5, 5, 6))
            k = rnd.choices((3, 4, 2), (16, 1, 1))[0]
            for u in range(sw):
                for v in range(row):
                    px, py = x + u, ry + v
                    if not (x0 + 2 <= px < x1 - 2):
                        continue
                    if v == row - 1 and 0 < u < sw - 1:
                        c = rp[2]                                  # scalloped shingle bottom
                    elif v == row - 2 and u in (0, sw - 1):
                        c = rp[2]
                    elif v == 0 and 0 < u < sw - 2 and k >= 3 and (x + r) % 3 == 0:
                        c = rp[k + 1]                              # lit top lip
                    else:
                        c = rp[k]
                    cv.set(px, py, c)
            x += sw
    for _ in range(W // 18):                                     # moss sits near the ridge (north side)
        mx, my = rnd.randrange(x0 + 6, x1 - 8), y0 + rnd.randrange(3, 9)
        for dx, dy, k in ((0, 0, 2), (1, 0, 3), (2, 0, 2), (1, -1, 4), (0, 1, 1), (1, 1, 2), (2, 1, 1)):
            cv.set(mx + dx, my + dy, R['moss'][k])
    for x in range(x0, x1):                                      # ridge: lit cap + dark line, sagging
        t = (x - x0) / max(1, W - 1)
        dip = int(round(sag * math.sin(t * math.pi)))
        cv.set(x, y0 + dip, rp[5]); cv.set(x, y0 + dip + 1, rp[4]); cv.set(x, y0 + dip + 2, rp[1])
    for x in range(x0, x1):                                      # ragged eave lip
        cv.set(x, y1 - 2, rp[1])
        cv.set(x, y1 - 1, rp[0] if (x * 7) % 5 else rp[1])
        if (x * 13) % 7 == 0:
            cv.set(x, y1, rp[0])
    wd = R['wood']
    for y in range(y0 + 1, y1):                                  # verge boards: lit left, dark right
        cv.set(x0, y, wd[2]); cv.set(x0 + 1, y, wd[5])
        cv.set(x1 - 2, y, wd[2]); cv.set(x1 - 1, y, wd[0])


def dormer(cv, x, y, rp):
    """Small gabled dormer window sitting on the roof."""
    p, wd, g = R['plaster'], R['wood'], R['glass']
    w, h = 12, 9
    for v in range(h):                                           # face
        for u in range(w):
            cv.set(x + u, y + 6 + v, p[4] if u < w - 3 else p[3])
    for v in range(7):                                           # little gable roof, lit left slope
        half = v + 1
        for u in range(-half, half + 1):
            cv.set(x + w // 2 + u, y + v, rp[4] if u < 0 else rp[2])
    for u in range(-7, 8):
        cv.set(x + w // 2 + u, y + 7, rp[1])
    cv.rect(x + 3, y + 9, 6, 5, wd[1])
    cv.rect(x + 4, y + 10, 4, 4, g[1]); cv.set(x + 4, y + 10, g[4]); cv.set(x + 6, y + 11, g[3])
    for v in range(h + 6):                                       # shadow on the roof to its right
        c = cv.get(x + w, y + v)
        if c[3] == 255:
            cv.set(x + w, y + v, v3.shade(c))
            cv.set(x + w + 1, y + v, v3.shade(cv.get(x + w + 1, y + v)))


def stack(cv, x, y, h):
    """Stone chimney of rounded stones with a cap."""
    st = R['stone']
    off = v4.rubble(8, h, random.Random(x), (3, 5), (2, 3), .7)
    for v in range(h):
        for u in range(8):
            k = 5 if u < 2 else 2 if u > 5 else 4
            cv.set(x + u, y + v, st[max(1, min(6, k + off[v][u]))])
    cv.rect(x - 1, y - 2, 10, 2, st[4]); cv.hline(x - 1, y - 2, 10, st[5]); cv.hline(x + 1, y - 3, 6, INK[1])


def post(cv, x, y, h, wd, w=3):
    for v in range(h):
        cv.set(x, y + v, wd[4]); cv.set(x + 1, y + v, wd[3])
        if w > 2:
            cv.set(x + 2, y + v, wd[1])


def leaded_window(cv, x, y, w, h, box=False, shutters=False):
    """Recessed casement: dark frame, diamond leading, one glint, lit sill."""
    wd, g, st = R['wood'], R['glass'], R['stone']
    cv.rect(x - 1, y - 1, w + 2, h + 2, wd[1])
    for v in range(h):
        for u in range(w):
            c = g[2] if v < h // 2 else g[1]
            if (u + v) % 3 == 0 or (u - v) % 3 == 0:
                c = g[3] if v < h // 2 else g[2]                     # leading catches the light
            if u == 0 or v == 0:
                c = g[0]                                             # the frame shades the inside
            cv.set(x + u, y + v, c)
    cv.vline(x + w // 2, y, h, wd[2])
    cv.set(x + 1, y + 1, R['light'][1] if 'light' in R else g[6]); cv.set(x + 2, y + 1, g[5])
    cv.hline(x - 2, y + h + 1, w + 4, wd[5]); cv.hline(x - 2, y + h + 2, w + 4, wd[1])
    if shutters:
        for sx, d in ((x - 4, 0), (x + w + 1, 1)):
            for v in range(-1, h + 1):
                cv.set(sx, y + v, wd[3 - d]); cv.set(sx + 1, y + v, wd[4 - d]); cv.set(sx + 2, y + v, wd[2 - d])
            cv.hline(sx, y + 1, 3, wd[1]); cv.hline(sx, y + h - 2, 3, wd[1])
    if box:
        cv.rect(x - 2, y + h + 3, w + 4, 3, wd[2]); cv.hline(x - 2, y + h + 5, w + 4, wd[0])
        cv.hline(x - 2, y + h + 3, w + 4, wd[4])
        fl = R['leaf']
        for u in range(-2, w + 2):                                # leaves + flower clusters
            cv.set(x + u, y + h + 2, fl[3 + (u % 2)])
            if u % 2 == 0:
                cv.set(x + u, y + h + 1, fl[4])
        for u in range(0, w, 3):
            col = (R['red'] if (u // 3) % 2 else R['gold'])
            cv.set(x + u, y + h, col[4]); cv.set(x + u + 1, y + h, col[5]); cv.set(x + u, y + h + 1, col[3])


def plank_door(cv, x, y, w, h):
    """Arched plank door: stone surround, strap hinges, ring handle, worn step."""
    wd, st, ir = R['wood'], R['stone'], R['iron']
    for v in range(-3, h):                                       # stone surround with an arched head
        for u in range(-2, w + 2):
            arch = v < 2 and (u - w / 2 + .5) ** 2 / (w / 2 + 2) ** 2 + (v - 2) ** 2 / 25 > 1
            if arch:
                continue
            cv.set(x + u, y + v, st[5] if u < 0 or v < 0 else st[4] if u < w else st[2])
    for v in range(h):
        for u in range(w):
            if v < 2 and (u - w / 2 + .5) ** 2 / (w / 2) ** 2 + (v - 2) ** 2 / 4 > 1:
                cv.set(x + u, y + v, INK[1]); continue
            c = wd[3] if (u // 3) % 2 == 0 else wd[2]
            if u % 3 == 2:
                c = wd[1]                                            # plank seams
            if u == 0:
                c = wd[1]
            cv.set(x + u, y + v, c)
    for by in (y + 3, y + h - 4):                                # strap hinges
        cv.hline(x, by, w - 3, ir[2]); cv.set(x, by, ir[4]); cv.set(x + w - 4, by, ir[1])
    cv.set(x + w - 3, y + h // 2, R['gold'][4]); cv.set(x + w - 3, y + h // 2 + 1, R['gold'][1])
    cv.rect(x - 3, y + h, w + 6, 2, st[3]); cv.hline(x - 3, y + h, w + 6, st[5]); cv.set(x - 3, y + h + 1, st[2])


def lantern(cv, x, y):
    ir, gl = R['iron'], R['flame']
    cv.hline(x, y, 4, ir[2]); cv.vline(x + 3, y, 3, ir[2])
    cv.rect(x + 2, y + 3, 3, 4, ir[1]); cv.set(x + 3, y + 4, gl[5]); cv.set(x + 3, y + 5, gl[4])
    for dx in range(-3, 6):                                      # warm glow on the wall (translucent)
        for dy in range(-1, 8):
            if (dx - 1) ** 2 / 16 + (dy - 4) ** 2 / 16 < 1:
                c = cv.get(x + 2 + dx, y + 1 + dy)
                if c[3] == 255 and c != gl[5] and c != gl[4]:
                    cv.set(x + 2 + dx, y + 1 + dy, v3.mixc(c, R['gold'][4], .18))


def woodpile(cv, x, y):
    wd = R['wood']
    for row, n in ((0, 4), (1, 3), (2, 2)):
        for i in range(n):
            cx, cy = x + i * 4 + row * 2, y - row * 3
            for dx, dy in ((0, 0), (1, 0), (2, 0), (0, 1), (1, 1), (2, 1), (1, -1), (1, 2)):
                cv.set(cx + dx, cy + dy, wd[5] if (dx, dy) in ((0, 0), (1, -1)) else wd[4])
            cv.set(cx + 1, cy + 1, wd[2])                            # end-grain ring
            cv.set(cx + 2, cy + 2, wd[1])


def ivy(cv, x, y0, y1, rnd):
    fol = R['leaf']
    for t in range(y1 - y0):
        vx, vy = x + int(2 * math.sin(t / 4)), y1 - t
        if cv.get(vx, vy)[3]:
            cv.set(vx, vy, fol[1])
        if t % 3 == 0:
            ox = 1 if (t // 3) % 2 else -2
            for dx, dy, k in ((0, 0, 3), (1, 0, 2), (0, -1, 4), (1, 1, 1), (-1, 0, 3)):
                if cv.get(vx + ox + dx, vy + dy)[3]:
                    cv.set(vx + ox + dx, vy + dy, fol[k + 1])


# ------------------------------------------------------------------ the house
def house(tw, th, roof_kind, rnd, wall='plaster', chimney_at=None, windows=2, sign=None, door_w=10):
    W, H = tw * T, th * T
    cv = Canvas(W, H)
    rp, wd, p, st = R[roof_kind], R['wood'], R['plaster'], R['stone']
    roof_y0, roof_y1 = 7, int(H * .47)
    found_y = H - 7
    low_h = int(H * .22)
    low_y = found_y - low_h
    bress_y = low_y - 3
    up_y = roof_y1 - 3
    ux0, ux1 = 4, W - 4                                          # jettied upper storey
    lx0, lx1 = 7, W - 7                                          # lower storey, set back
    # --- lower storey
    if wall == 'stone':
        hd.bricks(cv, lx0, low_y, lx1 - lx0, low_h, st, rnd, 8, 4)
    else:
        cv.rect(lx0, low_y, lx1 - lx0, low_h, p[4])
        for sx in range(lx0, lx1 - 1, 7):                        # close studding
            post(cv, sx, low_y, low_h, wd, 2)
        post(cv, lx1 - 3, low_y, low_h, wd)
    # --- upper storey: plaster panels in a timber frame
    up_h = bress_y - up_y
    cv.rect(ux0, up_y, ux1 - ux0, up_h, p[4])
    for px_, py_ in v3.scatter(rnd, max(2, (ux1 - ux0) // 20), ux1 - ux0, up_h, 12):   # worn daub patches
        for d in range(2):
            cv.hline(ux0 + px_ + d, up_y + py_ + d, 4 - d, p[3])
    nposts = max(3, (ux1 - ux0) // 22 + 1)
    xs = [ux0 + round(i * (ux1 - ux0 - 3) / (nposts - 1)) for i in range(nposts)]
    for i, sx in enumerate(xs):
        post(cv, sx, up_y, up_h, wd)
    for i in (0, len(xs) - 2):                                   # curved braces in the end panels
        a, b = xs[i] + 3, xs[i + 1]
        n = b - a
        for j in range(n):
            t = j / max(1, n - 1)
            yy = up_y + up_h - 2 - int((up_h - 4) * math.sin(t * math.pi / 2)) if i == 0 else \
                up_y + 2 + int((up_h - 4) * (1 - math.cos(t * math.pi / 2)))
            cv.set(a + j, yy, wd[3]); cv.set(a + j, yy + 1, wd[1])
    # --- bressummer beam with joist ends, and the jetty's shadow on the lower wall
    cv.hline(ux0 - 1, bress_y, ux1 - ux0 + 2, wd[5]); cv.hline(ux0 - 1, bress_y + 1, ux1 - ux0 + 2, wd[3])
    cv.hline(ux0 - 1, bress_y + 2, ux1 - ux0 + 2, wd[1])
    for x in range(lx0, lx1):
        for d in (0, 1, 2):
            c = cv.get(x, low_y + d)
            if c[3] == 255:
                cv.set(x, low_y + d, v3.shade(c))
    for jx in range(ux0 + 2, ux1 - 2, 6):
        cv.set(jx, bress_y + 3, wd[4]); cv.set(jx + 1, bress_y + 3, wd[2])
    # --- windows
    wy = up_y + 6
    slots = [W // 4 - 5, 3 * W // 4 - 5] if windows == 2 else [W // 2 - 5] if windows == 1 else \
        [W // 6 - 5, W // 3 - 4, 2 * W // 3 - 6, 5 * W // 6 - 5]
    for i, sx in enumerate(slots):
        if any(abs(sx + 5 - px_ - 1) < 4 for px_ in xs):
            sx += 4
        leaded_window(cv, sx, wy, 9, max(7, min(10, up_h - 13)), box=i % 2 == 0, shutters=windows <= 2 and i % 2 == 1)
    # --- door, lantern, ground floor window
    dw, dh = door_w, min(15, low_h - 1)
    dx = W // 2 - dw // 2
    plank_door(cv, dx, found_y - dh, dw, dh)
    lantern(cv, dx + dw + 3, low_y + 4)
    if W >= 96 and wall != 'stone':
        leaded_window(cv, lx0 + 6, low_y + 6, 8, 6, box=False)
    # --- foundation of rounded stones, with grime
    off = v4.rubble(lx1 - lx0 + 2, 5, random.Random(W + H), (4, 7), (3, 4), .75)
    for v in range(5):
        for u in range(lx1 - lx0 + 2):
            cv.set(lx0 - 1 + u, found_y + v, st[max(1, min(6, 3 + off[v][u]))])
    cv.hline(lx0 - 1, found_y, lx1 - lx0 + 2, st[4])
    # --- roof (drawn last so the eave overhangs the wall), dormer, chimney
    tile_roof(cv, 1, roof_y0, W - 1, roof_y1, rp, rnd)
    for x in range(ux0, ux1):                                    # eave shadow band on the upper wall
        for d in (0, 1, 2):
            c = cv.get(x, roof_y1 + d)
            if c[3] == 255:
                cv.set(x, roof_y1 + d, v3.shade(c) if d < 2 else v3.mixc(c, v3.SHADOW, .2))
    if W >= 128 or (W >= 96 and windows != 1):
        dxr = int(W * (.3 if (chimney_at or 0) > .5 else .62))
        dormer(cv, dxr, roof_y0 + 6, rp)
    if chimney_at is not None:                                   # chimney rises through the roof
        cx_ = int(W * chimney_at)
        stack(cv, cx_, 3, 13)
        for v in range(4, 18):                                   # its shadow on the roof, down-right
            for u in (8, 9):
                c = cv.get(cx_ + u, v + 1)
                if c[3] == 255 and v + 1 > roof_y0 + 2:
                    cv.set(cx_ + u, v + 1, v3.shade(c))
    # --- signs and story props
    if sign:
        sx = dx - 16
        cv.hline(sx + 2, bress_y + 4, 12, R['iron'][2]); cv.vline(sx + 13, bress_y + 3, 3, R['iron'][2])
        cv.rect(sx + 2, bress_y + 6, 11, 9, wd[1]); cv.rect(sx + 3, bress_y + 7, 9, 7, wd[4])
        cv.hline(sx + 3, bress_y + 7, 9, wd[5])
        for (px_, py_) in sign:
            cv.set(sx + 5 + px_, bress_y + 8 + py_, R['gold'][4])
    k = (W * 3 + H + len(roof_kind)) % 3
    if k == 0:
        woodpile(cv, lx1 - 14, found_y + 1)
    elif k == 1:
        ivy(cv, lx0 + 1, up_y + 4, found_y + 2, rnd)
    else:
        ivy(cv, lx1 - 3, low_y - 4, found_y + 2, rnd)
    cv.outline()
    return cv


base.house = v3.wrap(house, colours=22)

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
