"""Remove painted-on labels from a map picture.
Each label box is cut into narrow slices; every slice is replaced by the nearby
patch (same size, not overlapping any label) whose surrounding ring best
matches the ring around the slice, so grass continues as grass, cobble as
cobble and a fence line keeps going. Seams are feathered by 3 px."""
import numpy as np

RING = 6


def _ring_mask(h, w):
    m = np.ones((h + 2 * RING, w + 2 * RING), bool)
    m[RING:-RING, RING:-RING] = False
    return m


def inpaint(img, boxes, search=260, step=3, slice_w=40, busy=40.0):
    """busy: penalty for detailed source patches (labels sit on plain ground,
    so a calm patch of grass or cobble is a better guess than half a house)."""
    a = img.astype(np.float32)
    H, W, _ = a.shape
    g = np.zeros((H, W), np.float32)
    g[:, 1:] += np.abs(np.diff(a, axis=1)).sum(-1)
    g[1:, :] += np.abs(np.diff(a, axis=0)).sum(-1)
    ii = np.pad(g.cumsum(0).cumsum(1), ((1, 0), (1, 0)))

    def energy(y0, x0, h, w):
        return (ii[y0 + h, x0 + w] - ii[y0, x0 + w] - ii[y0 + h, x0] + ii[y0, x0]) / (h * w)
    hole = np.zeros((H, W), bool)
    for x0, y0, x1, y1 in boxes:
        hole[y0:y1, x0:x1] = True
    bad = hole.copy()
    for x0, y0, x1, y1 in boxes:
        for sx in range(x0, x1, slice_w):
            sw = min(slice_w, x1 - sx)
            h = y1 - y0
            ty, tx = y0 - RING, sx - RING
            th, tw = h + 2 * RING, sw + 2 * RING
            # clip ring to the image
            cy0, cx0 = max(0, ty), max(0, tx)
            cy1, cx1 = min(H, ty + th), min(W, tx + tw)
            rm = _ring_mask(h, sw)[cy0 - ty:cy1 - ty, cx0 - tx:cx1 - tx] & ~hole[cy0:cy1, cx0:cx1]
            tgt = a[cy0:cy1, cx0:cx1]
            best, bo = np.inf, None
            for dy in range(-search, search + 1, step):
                for dx in range(-search, search + 1, step):
                    if abs(dy) < h + RING and abs(dx) < sw + RING:
                        continue
                    sy0, sx0 = cy0 + dy, cx0 + dx
                    if sy0 < 0 or sx0 < 0 or sy0 + (cy1 - cy0) > H or sx0 + (cx1 - cx0) > W:
                        continue
                    if bad[sy0:sy0 + (cy1 - cy0), sx0:sx0 + (cx1 - cx0)].any():
                        continue
                    src = a[sy0:sy0 + (cy1 - cy0), sx0:sx0 + (cx1 - cx0)]
                    d = ((src - tgt) ** 2).sum(-1)[rm].mean()
                    d += (abs(dx) + abs(dy)) * .02          # prefer nearby
                    d += busy * energy(y0 + dy, sx + dx, h, sw)
                    if d < best:
                        best, bo = d, (dy, dx)
            dy, dx = bo
            patch = a[y0 + dy:y1 + dy, sx + dx:sx + sw + dx].copy()
            # feather 3 px into the known neighbours
            yy, xx = np.mgrid[0:h, 0:sw]
            edge = np.minimum.reduce([yy, xx, h - 1 - yy, sw - 1 - xx]).astype(np.float32)
            wgt = np.clip((edge + 1) / 5, 0, 1)[..., None]
            known_here = ~hole[y0:y1, sx:sx + sw]
            cur = a[y0:y1, sx:sx + sw]
            blend = patch * wgt + cur * (1 - wgt)
            a[y0:y1, sx:sx + sw] = np.where(known_here[..., None], blend, patch)
            hole[y0:y1, sx:sx + sw] = False
    return a.clip(0, 255).astype(np.uint8)
