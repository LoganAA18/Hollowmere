#!/usr/bin/env python3
"""Hollowmere art pipeline: art prompt -> Gemini image -> cut + clean game sprites.

  python gemini_art.py gen fen-monsters           # ask Gemini for a sheet, then cut it
  python gemini_art.py gen old-mudjaw --tries 3   # three takes to pick from
  python gemini_art.py cut fen-monsters some_sheet.png   # cut a sheet you made by hand in Gemini
  python gemini_art.py list                       # show the jobs in jobs.json

The API key is read from the GEMINI_API_KEY environment variable and is never
printed or written to disk. Needs Python 3.9+ with Pillow and numpy only.

Output (default ./art-out, or --out / HOLLOWMERE_ART_OUT):
  <out>/<job>/<take>/raw.png          what Gemini returned, untouched
  <out>/<job>/<take>/<id>.png         cleaned sprite at game size (1 art px = 1 game px)
  <out>/<job>/<take>/preview_x4.png   all sprites at 4x on a dark card, for review
"""
import argparse, base64, json, os, sys, time, urllib.request, urllib.error
from datetime import datetime
import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
API = 'https://generativelanguage.googleapis.com/v1beta'
DEFAULT_MODEL = 'gemini-nano-banana-3'
OUTLINE = (30, 20, 22)          # #1e1416, the house outline colour
MAX_COLOURS = 32                # per sprite; style guide budget is 4-6 tones x materials


# ---------------------------------------------------------------- Gemini call
def _key():
    k = os.environ.get('GEMINI_API_KEY', '').strip()
    if not k:
        sys.exit('GEMINI_API_KEY is not set. Add it as an environment variable (see README.md).')
    return k


def _post(url, body, key, timeout=300):
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method='POST',
                                 headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        msg = e.read().decode('utf-8', 'replace')[:800]
        raise RuntimeError(f'Gemini said HTTP {e.code}: {msg}') from None


def _find_images(obj, out):
    """Collect every base64 image in a response, whatever its exact shape."""
    if isinstance(obj, dict):
        data = obj.get('data')
        mime = obj.get('mime_type') or obj.get('mimeType') or ''
        if isinstance(data, str) and mime.startswith('image/') and len(data) > 1000:
            out.append(base64.b64decode(data))
        for v in obj.values():
            _find_images(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _find_images(v, out)
    return out


def generate(prompt, model, aspect, size, transparent):
    key = _key()
    if model.startswith('gemini-nano-banana'):
        fmt = {'type': 'image', 'mime_type': 'image/png', 'aspect_ratio': aspect, 'image_size': size}
        if transparent:
            fmt['background'] = 'transparent'
        res = _post(f'{API}/interactions', {'model': model, 'input': prompt, 'response_format': fmt}, key)
    else:  # older models (gemini-3.1-flash-image, gemini-3-pro-image, ...) use generateContent
        res = _post(f'{API}/models/{model}:generateContent', {
            'contents': [{'parts': [{'text': prompt}]}],
            'generationConfig': {'responseModalities': ['IMAGE'],
                                 'imageConfig': {'aspectRatio': aspect, 'imageSize': size}}}, key)
    imgs = _find_images(res, [])
    if not imgs:
        raise RuntimeError('Gemini returned no image: ' + json.dumps(res)[:600])
    return imgs[0]


# ---------------------------------------------------------------- cleanup
def key_background(img):
    """RGBA with the sheet background made transparent (magenta, or whatever flat colour fills the corners)."""
    a = np.array(img.convert('RGBA')).astype(np.int16)
    rgb, alpha = a[..., :3], a[..., 3]
    if (alpha < 128).mean() > 0.2:          # already transparent (Nano Banana 3 alpha output)
        return a.astype(np.uint8)
    h, w = alpha.shape
    corners = np.concatenate([rgb[:8, :8].reshape(-1, 3), rgb[:8, -8:].reshape(-1, 3),
                              rgb[-8:, :8].reshape(-1, 3), rgb[-8:, -8:].reshape(-1, 3)])
    bg = np.median(corners, 0)
    dist = np.abs(rgb - bg).sum(-1)
    bgmask = dist < 90
    if bg[0] > 180 and bg[2] > 180 and bg[1] < 90:   # magenta: never in sprites, so key it everywhere
        r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
        bgmask |= (r > 150) & (b > 150) & (g < 0.55 * np.minimum(r, b))
    else:  # white/grey sheet: only background reachable from the edge, so eye whites and shine survive
        bgmask = _from_border(bgmask)
    a[bgmask, 3] = 0
    return a.astype(np.uint8)


def _from_border(mask):
    """Part of mask connected to the image border (flood fill from a 1px frame)."""
    m = np.pad(mask, 1, constant_values=True).astype(np.uint8) * 255
    im = Image.fromarray(m).copy()  # copy: Pillow 13 arrays are read-only views
    ImageDraw.floodfill(im, (0, 0), 128)
    return (np.array(im) == 128)[1:-1, 1:-1]


def _runs(mask1d, min_gap):
    """[(start, end)] spans of True separated by at least min_gap False."""
    spans, start, gap = [], None, 0
    for i, v in enumerate(mask1d):
        if v:
            if start is None:
                start = i
            gap, end = 0, i
        elif start is not None:
            gap += 1
            if gap >= min_gap:
                spans.append((start, end + 1)); start = None
    if start is not None:
        spans.append((start, end + 1))
    return spans


def cut_pieces(rgba, min_gap=12):
    """Split a sheet into separate objects by empty rows/columns (recursive XY cut)."""
    solid = rgba[..., 3] > 127
    out = []

    def rec(y0, y1, x0, x1, depth):
        sub = solid[y0:y1, x0:x1]
        rows = _runs(sub.any(1), min_gap)
        cols = _runs(sub.any(0), min_gap)
        if not rows or not cols:
            return
        if len(rows) == 1 and len(cols) == 1 or depth > 6:
            (ry0, ry1), (cx0, cx1) = rows[0], cols[0]
            out.append((y0 + ry0, y0 + ry1, x0 + cx0, x0 + cx1))
            return
        if len(rows) > 1:
            for a, b in rows:
                rec(y0 + a, y0 + b, x0, x1, depth + 1)
        else:
            for a, b in cols:
                rec(y0, y1, x0 + a, x0 + b, depth + 1)

    rec(0, solid.shape[0], 0, solid.shape[1], 0)
    # drop specks and stray text: keep pieces with real area
    big = [p for p in out if (p[1] - p[0]) * (p[3] - p[2]) > 0.08 * max((q[1] - q[0]) * (q[3] - q[2]) for q in out)]
    big.sort(key=lambda p: (round(p[0] / 200), p[2]))   # reading order: rows, then left to right
    return big


def to_game_size(piece, height):
    """Scale a big AI-drawn piece down to `height` px on a true 1:1 pixel grid."""
    h, w = piece.shape[:2]
    nw = max(1, round(w * height / h))
    im = Image.fromarray(piece)
    # premultiply so transparent pixels don't bleed colour into edges
    a = piece[..., 3:4].astype(np.float32) / 255
    pm = (piece[..., :3] * a).astype(np.uint8)
    small_rgb = np.array(Image.fromarray(pm).resize((nw, height), Image.BOX)).astype(np.float32)
    small_a = np.array(im.getchannel('A').resize((nw, height), Image.BOX)).astype(np.float32)
    rgb = np.clip(small_rgb / np.maximum(small_a[..., None] / 255, 1e-3), 0, 255).astype(np.uint8)
    alpha = np.where(small_a >= 128, 255, 0).astype(np.uint8)
    return np.dstack([rgb, alpha])


def reduce_colours(arr, n=MAX_COLOURS):
    solid = arr[..., 3] > 0
    if not solid.any():
        return arr
    px = Image.fromarray(arr[..., :3][solid].reshape(1, -1, 3))
    q = px.quantize(colors=n, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert('RGB')
    out = arr.copy()
    out[..., :3][solid] = np.array(q).reshape(-1, 3)
    return out


def _neighbours(a):
    """Stack of the 8 neighbours of every pixel (edge-padded)."""
    p = np.pad(a, [(1, 1), (1, 1)] + [(0, 0)] * (a.ndim - 2), mode='edge')
    h, w = a.shape[:2]
    return np.stack([p[1 + dy:1 + dy + h, 1 + dx:1 + dx + w]
                     for dy in (-1, 0, 1) for dx in (-1, 0, 1) if dy or dx])


def clean(arr):
    """House cleanup rules (style guide + style-audit/tools/fix.py)."""
    arr = arr.copy()
    solid = arr[..., 3] > 0
    # 1. drop tiny floating bits (fewer than 3 solid neighbours)
    n_solid = _neighbours(solid.astype(np.uint8)).sum(0)
    arr[solid & (n_solid < 2), 3] = 0
    solid = arr[..., 3] > 0
    # 2. orphan pixels: a colour with no same-colour neighbour takes its most common neighbour colour
    code = (arr[..., 0].astype(np.int32) << 16) | (arr[..., 1].astype(np.int32) << 8) | arr[..., 2]
    code = np.where(solid, code, -1)
    nb = _neighbours(code)
    lonely = solid & ~(nb == code).any(0)
    for y, x in zip(*np.nonzero(lonely)):
        vals = nb[:, y, x]; vals = vals[vals >= 0]
        if len(vals):
            u, c = np.unique(vals, return_counts=True)
            v = int(u[c.argmax()])
            if c.max() >= 3:
                arr[y, x, :3] = ((v >> 16) & 255, (v >> 8) & 255, v & 255)
    # 3. one 1px outline in the house colour around the silhouette, no pure black
    solid = arr[..., 3] > 0
    p = np.pad(~solid, 1, constant_values=True)
    edge = solid & (p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:])
    arr[edge, :3] = OUTLINE
    black = solid & (arr[..., :3].max(-1) < 24)
    arr[black, :3] = OUTLINE
    return arr


def trim(arr):
    ys, xs = np.nonzero(arr[..., 3])
    return arr[ys.min():ys.max() + 1, xs.min():xs.max() + 1] if len(ys) else arr


# ---------------------------------------------------------------- outputs
def preview(sprites, path, scale=4):
    pad, label_h = 16, 18
    tiles = [Image.fromarray(s).resize((s.shape[1] * scale, s.shape[0] * scale), Image.NEAREST) for _, s in sprites]
    W = sum(t.width for t in tiles) + pad * (len(tiles) + 1)
    H = max(t.height for t in tiles) + pad * 2 + label_h
    card = Image.new('RGBA', (W, H), (38, 32, 44, 255))
    d = ImageDraw.Draw(card)
    x = pad
    for (name, s), t in zip(sprites, tiles):
        card.alpha_composite(t, (x, H - pad - label_h - t.height))
        d.text((x, H - label_h - 4), f'{name}  {s.shape[1]}x{s.shape[0]}', fill=(230, 220, 200, 255))
        x += t.width + pad
    card.save(path)


def process(job_id, job, raw_png, take_dir):
    sheet = key_background(Image.open(raw_png))
    pieces = cut_pieces(sheet)
    items = job['items']
    if len(pieces) < len(items):
        print(f'  warning: found {len(pieces)} objects but the job lists {len(items)}; check raw.png')
    # biggest pieces are the sprites; keep reading order
    pieces = sorted(sorted(pieces, key=lambda p: -(p[1] - p[0]) * (p[3] - p[2]))[:len(items)],
                    key=lambda p: (round(p[0] / 200), p[2]))
    done = []
    for it, (y0, y1, x0, x1) in zip(items, pieces):
        piece = trim(sheet[y0:y1, x0:x1])
        spr = trim(clean(reduce_colours(to_game_size(piece, it['height']))))
        Image.fromarray(spr).save(os.path.join(take_dir, it['id'] + '.png'))
        done.append((it['name'], spr))
        ncol = len(np.unique(spr[..., :3][spr[..., 3] > 0].reshape(-1, 3), axis=0))
        print(f'  {it["id"]}.png  {spr.shape[1]}x{spr.shape[0]}  {ncol} colours')
    if done:
        preview(done, os.path.join(take_dir, 'preview_x4.png'))
    return done


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('cmd', choices=['gen', 'cut', 'list'])
    ap.add_argument('job', nargs='?')
    ap.add_argument('sheet', nargs='?', help='for cut: an existing sheet image')
    ap.add_argument('--jobs', default=os.path.join(HERE, 'jobs.json'))
    ap.add_argument('--out', default=os.environ.get('HOLLOWMERE_ART_OUT', os.path.join(HERE, 'art-out')))
    ap.add_argument('--model', default=os.environ.get('GEMINI_IMAGE_MODEL', DEFAULT_MODEL))
    ap.add_argument('--size', default='2K', help='1K, 2K or 4K (2K is about 5 cents on Nano Banana 3)')
    ap.add_argument('--tries', type=int, default=1, help='how many takes to make')
    ap.add_argument('--magenta', action='store_true', help='ask for a magenta sheet instead of real transparency')
    ap.add_argument('--extra', default='', help='extra words added to the prompt for this run')
    a = ap.parse_args()
    cfg = json.load(open(a.jobs))
    if a.cmd == 'list':
        for k, j in cfg['jobs'].items():
            print(f'{k:20s} {j["group"]:4s} ' + ', '.join(i['name'] for i in j['items']))
        return
    if a.job not in cfg['jobs']:
        sys.exit(f'unknown job {a.job!r}; try: python gemini_art.py list')
    job = cfg['jobs'][a.job]
    stamp = datetime.now().strftime('%Y%m%d-%H%M%S')
    if a.cmd == 'cut':
        d = os.path.join(a.out, a.job, stamp + '-manual'); os.makedirs(d, exist_ok=True)
        Image.open(a.sheet).save(os.path.join(d, 'raw.png'))
        process(a.job, job, os.path.join(d, 'raw.png'), d)
        print('saved to', d); return
    style = cfg['style']
    transparent = not a.magenta and a.model.startswith('gemini-nano-banana-3')
    if transparent:
        style = style.replace('on a flat solid magenta (#FF00FF) background', 'on a fully transparent background')
    prompt = style + '\n\n' + job['prompt'] + (' ' + a.extra if a.extra else '')
    for t in range(1, a.tries + 1):
        d = os.path.join(a.out, a.job, f'{stamp}-take{t}'); os.makedirs(d, exist_ok=True)
        print(f'take {t}: asking {a.model} ...'); t0 = time.time()
        png = generate(prompt, a.model, job.get('aspect', '3:2'), a.size, transparent)
        open(os.path.join(d, 'raw.png'), 'wb').write(png)
        json.dump({'model': a.model, 'size': a.size, 'prompt': prompt, 'transparent': transparent},
                  open(os.path.join(d, 'request.json'), 'w'), indent=1)
        print(f'  got image in {time.time() - t0:.0f}s')
        process(a.job, job, os.path.join(d, 'raw.png'), d)
        print('  saved to', d)


if __name__ == '__main__':
    main()
