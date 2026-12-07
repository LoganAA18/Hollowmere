"""Town tileset v5: round-3 study (guide section 12) on top of v4.

- Round towers are real cylinders: stones laid out by angle (narrower toward
  the sides), courses are ellipse arcs that dip toward the viewer, hard
  light/shadow split, notched and bumpy silhouette, ivy on the shadow side.
- Cone roofs follow the eave ellipse: curved shingle rows, splits converging
  on the apex, a 4 px overhang and a curved shadow band on the wall.
- Fallen rubble and grass tufts at the castle's feet.
(The curved roads and pond are painted per map by tools/art/paint_ground.py.)

Run:  python3 tools/art/make_town_tiles_v5.py   -> client/tiles/town.png + town.tsj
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

R = hd.R
INK = v3.INK
ECC = .3                     # ring half-height / radius: how much we look down on round things


def cylinder(cv, x, y, w, h, sp, rnd, bh=5):
    """Cylinder tower. y = front-centre top of the wall, y + h = front-centre base."""
    Rad = w / 2
    cx = x + Rad
    e = Rad * ECC
    top, base_r = y - e, y + h - e                # ring heights (front-centre = ring + e)
    courses, yy = [], top
    while yy < base_r + 2:
        ch = rnd.choice((5, 6, 6, 7)) + (1 if yy > base_r - 24 else 0)   # bigger stones near the base
        courses.append((yy, ch)); yy += ch
    stones = []
    for _ in courses:
        a, cuts = -math.pi / 2 - rnd.uniform(0, .3), []
        while a < math.pi / 2 + .3:
            cuts.append(a); a += rnd.uniform(.28, .5)
        stones.append((cuts, [rnd.choice((-1, 0, 0, 0, 1)) for _ in cuts]))
    bump = [rnd.choice((0, 0, 1)) for _ in courses]

    def course_of(ring):
        return max((i for i, (cy, _) in enumerate(courses) if cy <= ring), default=0)
    for px in range(int(x) - 1, int(x + w) + 2):
        for py in range(int(top) - 1, int(y + h) + 2):
            s0 = max(-1, min(1, (px + .5 - cx) / Rad))
            ring0 = py - e * math.cos(math.asin(s0))
            if ring0 < top or ring0 > base_r:
                continue
            ci = course_of(ring0)
            Rr = Rad + bump[ci]
            if abs(px + .5 - cx) > Rr:
                continue
            s = (px + .5 - cx) / Rr
            th = math.asin(max(-1, min(1, s)))
            c = math.cos(th)
            ring = py - e * c
            if ring < top or ring > base_r:
                continue
            ci = course_of(ring)
            cy, ch = courses[ci]
            v = ring - cy
            if abs(px + .5 - cx) >= Rr - 1 and (v < 1.2 or v > ch - 1.2):
                continue                                           # notched, worn silhouette
            cuts, tone = stones[ci]
            k = max((i for i, a in enumerate(cuts) if a <= th), default=0)
            a0 = cuts[k]
            a1 = cuts[k + 1] if k + 1 < len(cuts) else a0 + .4
            du0, du1 = (th - a0) * Rr * c, (a1 - th) * Rr * c
            lit = -s * .9 + .15
            bi = 5 if lit > .45 else 4 if lit > -.15 else 2        # hard terminator down the curve
            gap = v < 1 or du0 < .8
            corner = (v < 2 and du0 < 2) or (v > ch - 2 and du1 < 1.5)
            if gap or corner:
                col = INK[1] if bi <= 2 else sp[1]
            else:
                i = bi + tone[k]
                if v < 2 and bi >= 3:
                    i += 1
                if v > ch - 2:
                    i -= 1
                col = sp[max(1, min(6, i))]
            cv.set(px, py, col)
    if h > 40:                                                     # ivy up the shadow side
        vx0 = cx + Rad * .5
        leaf = ((0, 0, 3), (1, 0, 2), (2, 0, 2), (0, -1, 4), (1, -1, 3), (1, 1, 1), (2, 1, 1), (0, 1, 2), (-1, 0, 3))
        fol = R['leaf']
        n = int(min(h * .45, 60))
        for t in range(n):
            vx, vy = int(vx0 + 3 * math.sin(t / 5)), int(y + h - 2 - t)
            if cv.get(vx, vy)[3]:
                cv.set(vx, vy, fol[1])
            if t % 4 == 0:
                ox = 2 if (t // 4) % 2 else -3
                for dx, dy, kk in leaf:
                    if cv.get(vx + ox + dx, vy + dy)[3]:
                        cv.set(vx + ox + dx, vy + dy, fol[kk + 1])


def cone_roof(cv, cx, base_y, half_w, height, rp):
    """Cone that follows the eave ellipse; curved rows, splits toward the apex."""
    eR = half_w
    e = eR * ECC
    apex = base_y - height
    for px in range(int(cx - eR), int(cx + eR) + 1):
        s = (px + .5 - cx) / eR
        if abs(s) > 1:
            continue
        edge_y = base_y + (e + 1) * math.cos(math.asin(s))
        for py in range(int(apex), int(edge_y) + 1):
            t = (edge_y - py) / max(1, edge_y - apex)
            halfw = eR * (1 - t)
            if abs(px + .5 - cx) > halfw + .5:
                continue
            ss = max(-1, min(1, (px + .5 - cx) / max(halfw, .5)))
            th2 = math.asin(ss)
            rows = (1 - t) * height / 3.2
            row, rowpos = int(rows), rows % 1
            off = .25 if row % 2 else 0
            lit = -ss * .9 + .1
            bi = 5 if lit > .55 else 4 if lit > .05 else 3 if lit > -.5 else 2
            i = bi
            if rowpos > .74:
                i -= 1                                              # dark bottom of each shingle row
            elif rowpos < .2 and bi >= 4:
                i += 1
            if (th2 / .5 + off) % 1 < .12 and rowpos < .72 and t < .85:
                i -= 1                                              # shingle splits
            if py >= edge_y - .5:
                i = 1                                               # eave lip
            cv.set(px, py, rp[max(1, min(6, i))])
    for px in range(int(cx - eR) + 3, int(cx + eR) - 2):            # curved shadow band on the wall
        s = (px + .5 - cx) / eR
        ey = base_y + (e + 1) * math.cos(math.asin(max(-1, min(1, s))))
        for d in (1, 2, 3):
            c = cv.get(px, int(ey) + d)
            if c[3] == 255:
                cv.set(px, int(ey) + d, v3.shade(c) if d < 3 else v3.mixc(c, v3.SHADOW, .25))
    for py in range(int(apex) - 6, int(apex) + 1):                  # finial
        cv.set(int(cx), py, R['gold'][3] if py > apex - 3 else R['gold'][4])


def crenels(cv, x, y, w, cp, m=5):
    if m == 6:
        return                                                     # round towers: the cone eave caps them
    v4.crenels(cv, x, y, w, cp, m)


hd.cylinder, hd.cone_roof, hd.crenels = cylinder, cone_roof, crenels
_hd_castle = hd.castle


def castle(rnd):
    cv = _hd_castle(rnd)
    W, H = cv.w, cv.h
    st, g = R['castle'], R['grass']
    r2 = random.Random(5)
    for bx in (34, W - 34, W // 2 - 40, W // 2 + 40):              # grouped fallen rubble at the feet
        for j in range(r2.choice((2, 3))):
            x, y = bx + r2.randint(-9, 9), H - 3 - r2.randint(0, 2)
            for dx in range(-2, 3):
                for dy in range(-1, 2):
                    if abs(dx) + abs(dy) < 3:
                        cv.set(x + dx, y + dy, st[4] if dy < 0 and dx < 1 else st[3] if dy < 1 else st[2])
    for k in range(40):                                            # grass tufts overlapping the base
        x = r2.randrange(4, W - 4)
        y = H - 4 - r2.choice((0, 1, 2))
        if not cv.get(x, y)[3]:
            continue
        for dx, dy, i in ((0, 0, 1), (1, 0, 1), (0, -1, 3), (1, -1, 2), (0, -2, 4), (2, -2, 3)):
            cv.set(x + dx, y + dy, g[i])
    return cv


base.castle = v3.wrap(castle, colours=22)

if __name__ == '__main__':
    base.build('town.png', 'town.tsj')
