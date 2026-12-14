"""Paint a map's ground as one organic picture, then cut it back into tiles.

The style guide (section 12) says: draw paths and shorelines as curves first,
then cut them into tiles. This tool does that for any map built with the town
tileset:

1. It reads which cells are grass, dirt, cobble, plaza or water from the map's
   Ground and Paths layers (the "layout" layers).
2. It paints the whole ground at pixel level: each material's area is blurred,
   gently warped and given a noisy edge, so corners become curves, widths wobble
   and nothing lines up with the tile grid. Edges get layered bands (grass blades
   overhanging, a violet under-shadow, bank + foam + shallows on water).
3. It cuts the picture into 32 px tiles (duplicates merged) as a second tileset,
   client/tiles/<map>_ground.png/.tsj, and puts them on a "Painted ground" layer.
   The layout layers are kept but hidden, so artists can still change the layout
   in the editor and run this again. Water cells are written to the Collision
   layer so they still block walking.

Run:  python3 tools/art/paint_ground.py client/maps/reedhaven.json
"""
import json
import math
import os
import random
import sys

import numpy as np
from PIL import Image, ImageFilter

sys.path.insert(0, os.path.dirname(__file__))
import make_town_tiles_v4 as v4  # noqa: E402,F401  (palette + rounded textures)
import make_town_tiles_v3 as v3  # noqa: E402

R = v3.R
ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
CLASSES = ['grass', 'dirt', 'cobble', 'plaza', 'water']
PAINTED = 'Painted ground'
GID_MASK = 0x1FFFFFFF


def load_tsj(map_file, ref):
    p = os.path.normpath(os.path.join(os.path.dirname(map_file), ref['source']))
    return p, json.load(open(p))


def cell_classes(m, map_file):
    town = next(t for t in m['tilesets'] if t['source'].endswith('town.tsj'))
    _, tsj = load_tsj(map_file, town)
    terr = {}
    for t in tsj.get('tiles', []):
        for p in t.get('properties', []):
            if p['name'] == 'terrain':
                terr[t['id']] = p['value']
    W, H = m['width'], m['height']
    cls = np.zeros((H, W), np.int8)
    for name in ('Ground', 'Paths'):
        layer = next((l for l in m['layers'] if l['name'] == name), None)
        if not layer:
            continue
        for i, g in enumerate(layer['data']):
            g &= GID_MASK
            if not g or g < town['firstgid']:
                continue
            k = terr.get(g - town['firstgid'])
            if k in CLASSES and k != 'grass':
                cls[i // W, i % W] = CLASSES.index(k)
            elif k == 'grass' and name == 'Ground':
                cls[i // W, i % W] = 0
    return cls


def deck_cells(m, map_file):
    """Cells whose visible tile has the property deck=true (a pier over water)."""
    out = set()
    for ref in m['tilesets']:
        if 'source' not in ref:
            continue
        _, tsj = load_tsj(map_file, ref)
        ids = {t['id'] for t in tsj.get('tiles', []) for p in t.get('properties', []) if p['name'] == 'deck'}
        if not ids:
            continue
        for l in m['layers']:
            if l.get('type') != 'tilelayer' or l['name'] == 'Collision':
                continue
            for i, g in enumerate(l['data']):
                g &= GID_MASK
                if g >= ref['firstgid'] and g - ref['firstgid'] in ids:
                    out.add(i)
    return out


def smooth_noise(w, h, cell, seed, amp=1.0):
    rnd = np.random.default_rng(seed)
    gw, gh = w // cell + 3, h // cell + 3
    g = Image.fromarray(((rnd.random((gh, gw)) * 255)).astype(np.uint8), 'L')
    g = g.resize((gw * cell, gh * cell), Image.BICUBIC).crop((cell, cell, cell + w, cell + h))
    return (np.asarray(g, np.float32) / 255 - .5) * 2 * amp


def big_texture(kind, rnd, size=128):
    if kind == 'grass':
        return v3.grass(rnd, size, size, n=size * size // 230)
    return v3.texture(kind, rnd, size, size)


def paint(cls, T=32, seed=5):
    H, W = cls.shape
    PW, PH = W * T, H * T
    # --- organic class map: blurred, warped, noisy-edged fields
    yy, xx = np.mgrid[0:PH, 0:PW].astype(np.float32)
    nx1, ny1 = smooth_noise(PW, PH, 96, seed, 1), smooth_noise(PW, PH, 96, seed + 2, 1)
    nx2, ny2 = smooth_noise(PW, PH, 40, seed + 1, 1), smooth_noise(PW, PH, 40, seed + 3, 1)
    edge_n = smooth_noise(PW, PH, 6, seed + 4, .09)
    # per material: (big meander px, small wobble px, blur radius, grow)
    SHAPE = {0: (10, 3, 9, 1.0), 1: (22, 5, 11, 1.02), 2: (13, 4, 13, 1.02), 3: (4, 1, 7, 1.0), 4: (10, 4, 18, 1.15)}
    fields = []
    for k in range(len(CLASSES)):
        big, small, blur, grow = SHAPE[k]
        sx = np.clip(((xx + nx1 * big + nx2 * small) / T).astype(int), 0, W - 1)
        sy = np.clip(((yy + ny1 * big + ny2 * small) / T).astype(int), 0, H - 1)
        ind = (cls[sy, sx] == k).astype(np.uint8) * 255
        f = np.asarray(Image.fromarray(ind, 'L').filter(ImageFilter.GaussianBlur(blur)), np.float32) / 255
        fields.append(f * grow + edge_n * (k != 0))
    pix = np.argmax(np.stack(fields), 0)

    # --- distance (in px, up to 6) from each pixel to a different class
    def dist_to(mask_other):
        d = np.full(pix.shape, 99, np.int16)
        cur = mask_other.copy()
        d[cur] = 0
        for i in range(1, 7):
            grown = cur.copy()
            grown[1:, :] |= cur[:-1, :]; grown[:-1, :] |= cur[1:, :]
            grown[:, 1:] |= cur[:, :-1]; grown[:, :-1] |= cur[:, 1:]
            d[(grown & ~cur)] = i
            cur = grown
        return d
    grass = pix == 0
    d_grass = dist_to(grass)
    d_land = dist_to(pix != 4)
    above = np.zeros_like(grass)
    for k in (1, 2):
        above[k:, :] |= grass[:-k, :]
        above[:, k:] |= grass[:, :-k]

    # --- materials
    rnd = random.Random(seed)
    tex = {k: np.asarray(big_texture(k, rnd).im.convert('RGBA')) for k in CLASSES}
    out = np.zeros((PH, PW, 4), np.uint8)
    for k, name in enumerate(CLASSES):
        t = tex[name]
        m = pix == k
        out[m] = t[yy[m].astype(int) % t.shape[0], xx[m].astype(int) % t.shape[1]]
    img = Image.fromarray(out, 'RGBA').copy()
    px = img.load()
    g, e, wa = R['grass'], R['dirt'], R['water']
    path_other = dist_to((pix != 0) & (pix != 4) & (pix != 2))     # for kerbs next to cobble
    for y in range(PH):
        for x in range(PW):
            k = pix[y, x]
            if k == 0:
                continue
            dd = d_grass[y, x]
            if k == 4:
                dd = d_land[y, x]
                c = {1: e[1], 2: e[3] if above[y, x] else e[1], 3: wa[5], 4: wa[4], 5: wa[3]}.get(dd)
                if c is not None:
                    if dd == 3 and (x * 7 + y * 3) % 11 == 0:
                        c = wa[4]
                    px[x, y] = c
            else:
                if dd == 1 or (dd == 2 and above[y, x]):
                    px[x, y] = v3.shade(px[x, y])
                elif k == 2 and path_other[y, x] == 1:
                    px[x, y] = R['cobble'][1]                         # a kerb where cobble meets paving/dirt
    # --- grass blades overhanging every edge, in clusters
    edge = np.argwhere(grass & (d_grass == 0) & (
        np.pad(~grass, 1)[2:, 1:-1] | np.pad(~grass, 1)[:-2, 1:-1] | np.pad(~grass, 1)[1:-1, 2:] | np.pad(~grass, 1)[1:-1, :-2]))
    rnd.shuffle(edge := [tuple(p) for p in edge])
    for y, x in edge[:len(edge) // 3]:
        for dx, dy in ((0, 1), (1, 0), (0, -1), (-1, 0)):
            u, v = x + dx, y + dy
            if 0 <= u < PW and 0 <= v < PH and not grass[v, u]:
                ln = rnd.choice((1, 2, 2, 3))
                for i in range(1, ln + 1):
                    u, v = x + dx * i, y + dy * i
                    if 0 <= u < PW and 0 <= v < PH:
                        px[u, v] = g[4] if i == ln else g[3]
                px[x, y] = g[3]
                if rnd.random() < .5 and 0 <= x - dy < PW and 0 <= y + dx < PH:
                    px[x - dy, y + dx] = g[4]                              # a second blade beside it
                break
    # --- pebbles at the verge and a few dandelions (story / scale)
    for _ in range(PW * PH // 9000):
        x, y = rnd.randrange(2, PW - 3), rnd.randrange(2, PH - 3)
        if pix[y, x] == 1 and 3 <= d_grass[y, x] <= 6:
            s = R['stone']
            px[x, y] = s[5]; px[x + 1, y] = s[4]; px[x, y + 1] = s[3]; px[x + 1, y + 1] = s[2]; px[x + 1, y + 2] = e[1]
        elif pix[y, x] == 0 and d_grass[y, x] == 99 and rnd.random() < .12:
            for ddx, ddy in ((0, -1), (-1, 0), (1, 0), (0, 1)):
                px[x + ddx, y + ddy] = R['gold'][4]
            px[x, y] = R['gold'][2]
    return img, pix


def cut(img, T, W, H):
    tiles, index, data = [], {}, []
    for ty in range(H):
        for tx in range(W):
            t = img.crop((tx * T, ty * T, tx * T + T, ty * T + T))
            key = t.tobytes()
            if key not in index:
                index[key] = len(tiles)
                tiles.append(t)
            data.append(index[key])
    cols = 32
    rows = (len(tiles) + cols - 1) // cols
    sheet = Image.new('RGBA', (cols * T, rows * T))
    for i, t in enumerate(tiles):
        sheet.paste(t, ((i % cols) * T, (i // cols) * T))
    return sheet, data, len(tiles), cols


def main(map_file):
    m = json.load(open(map_file))
    T = m['tilewidth']
    W, H = m['width'], m['height']
    cls = cell_classes(m, map_file)
    img, pix = paint(cls, T)
    sheet, data, count, cols = cut(img, T, W, H)
    mid = os.path.splitext(os.path.basename(map_file))[0]
    tiles_dir = os.path.join(ROOT, 'client', 'tiles')
    png, tsj_name = f'{mid}_ground.png', f'{mid}_ground.tsj'
    sheet.save(os.path.join(tiles_dir, png))
    json.dump({'type': 'tileset', 'version': '1.10', 'tiledversion': '1.10.2', 'name': f'{mid} ground (painted)',
               'image': png, 'imagewidth': sheet.width, 'imageheight': sheet.height, 'tilewidth': T, 'tileheight': T,
               'columns': cols, 'tilecount': cols * (sheet.height // T), 'margin': 0, 'spacing': 0,
               'properties': [{'name': 'painted', 'type': 'bool', 'value': True}]},
              open(os.path.join(tiles_dir, tsj_name), 'w'), indent=1)
    # --- tileset reference (after every other tileset)
    src = f'../tiles/{tsj_name}'
    m['tilesets'] = [t for t in m['tilesets'] if t.get('source') != src]
    first = 1
    for t in m['tilesets']:
        _, ts = load_tsj(map_file, t)
        first = max(first, t['firstgid'] + ts['tilecount'])
    m['tilesets'].append({'firstgid': first, 'source': src})
    # --- layers: painted ground at the bottom, layout layers hidden
    m['layers'] = [l for l in m['layers'] if l['name'] != PAINTED]
    for l in m['layers']:
        if l['name'] in ('Ground', 'Paths'):
            l['visible'] = False
            l.setdefault('properties', [])
            if not any(p['name'] == 'layout' for p in l['properties']):
                l['properties'].append({'name': 'layout', 'type': 'bool', 'value': True})
    painted = {'id': m.get('nextlayerid', 20), 'name': PAINTED, 'type': 'tilelayer', 'width': W, 'height': H,
               'x': 0, 'y': 0, 'opacity': 1, 'visible': True, 'data': [first + i for i in data],
               'properties': [{'name': 'painted', 'type': 'bool', 'value': True}]}
    m['nextlayerid'] = painted['id'] + 1
    m['layers'].insert(0, painted)
    # --- water still blocks: write it into the Collision layer
    col = next(l for l in m['layers'] if l['name'] == 'Collision')
    deck = deck_cells(m, map_file)                                       # piers and bridges over water
    water = (pix == 4).reshape(H, T, W, T).mean(axis=(1, 3)) > .5    # cells that are mostly water in the art
    was = set(int(i) for i in np.flatnonzero(cls.reshape(-1) == 4))
    for i in range(W * H):
        if i in deck:
            if i in was and col['data'][i] == 1:
                col['data'][i] = 0
        elif water[i // W, i % W]:
            col['data'][i] = col['data'][i] or 1
        elif i in was and col['data'][i] == 1:
            col['data'][i] = 0                                           # shoreline moved: now walkable
    json.dump(m, open(map_file, 'w'), separators=(',', ':'))
    print(f'{map_file}: painted ground, {count} unique tiles -> client/tiles/{png}')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'client', 'maps', 'reedhaven.json'))
