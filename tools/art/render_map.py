"""Render a map JSON to a PNG with a given tile sheet (for comparing art).
python3 tools/art/render_map.py client/maps/reedhaven.json client/tiles/town.png out.png"""
import json, os, sys
from PIL import Image

def render(map_file, sheet_file, out, sprites_dir=None):
    m = json.load(open(map_file))
    sheet = Image.open(sheet_file).convert('RGBA')
    T = m['tilewidth']; cols = sheet.width // T
    img = Image.new('RGBA', (m['width'] * T, m['height'] * T), (17, 16, 14, 255))
    for l in m['layers']:
        if l['type'] != 'tilelayer' or l.get('visible') is False or l['name'] == 'Collision':
            continue
        for i, g in enumerate(l['data']):
            g &= 0x1FFFFFFF
            if not g: continue
            tid = g - 1
            tile = sheet.crop(((tid % cols) * T, (tid // cols) * T, (tid % cols + 1) * T, (tid // cols + 1) * T))
            img.alpha_composite(tile, ((i % l['width']) * T, (i // l['width']) * T))
    if sprites_dir:
        objs = [o for l in m['layers'] if l['type'] == 'objectgroup' for o in l['objects'] if o.get('type') == 'npc']
        for o in sorted(objs, key=lambda o: o['y']):
            sp = next((p['value'] for p in o.get('properties', []) if p['name'] == 'sprite'), 'human')
            s = Image.open(os.path.join(sprites_dir, sp + '.png')).convert('RGBA')
            x = int(o['x'] + T / 2 - s.width / 2); y = int(o['y'] + T - s.height - 1)
            img.alpha_composite(s, (x, y))
    img.save(out)
    return img

if __name__ == '__main__':
    render(*sys.argv[1:4], sys.argv[4] if len(sys.argv) > 4 else None)
