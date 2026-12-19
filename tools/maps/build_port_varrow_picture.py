"""Port Varrow from Logan's painted city picture (the picture IS the map).

  python3 tools/maps/build_port_varrow_picture.py [picture.png]

1. The picture (labels already removed, see tools/maps/inpaint.py) is scaled to
   the map size (84 x 64 cells of 32 px) and saved as a tileset whose tiles are
   simply the picture cut into a grid: client/tiles/port_varrow_picture.png/.tsj.
2. A "Picture" layer shows it; the other art layers stay empty, so props can
   still be stamped on top in the editor.
3. Collision is guessed from the picture (open grass, cobble, dirt and plaza
   are walkable; water, buildings, trees, walls and stalls block), then fixed
   by hand with the WALK / BLOCK rectangles below.
4. Doors, shops, gates, NPCs, the spawn point and spawn zones go on top.
"""
import json
import os
import sys

import numpy as np
from PIL import Image

ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
MAP_ID = 'port_varrow'
W, H, T = 84, 64, 32
SRC = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), 'art', 'port_varrow_clean.png')

# hand fixes, in cells: (x, y, w, h)
WALK = [
    (10, 53, 2, 9), (72, 53, 2, 9),             # wooden piers
    (26, 53, 2, 8), (56, 53, 2, 8),             # stone piers
    (40, 13, 2, 4),                             # keep gatehouse passage
    (3, 28, 3, 2), (78, 28, 3, 2),              # through the city gate arches
    (38, 7, 8, 6),                              # keep courtyard
]
BLOCK = [
    (0, 0, W, 2),                               # tree line along the top
]


def classify(img):
    """0 = walk, 1 = blocked, 2 = water, per 32 px cell."""
    a = np.asarray(img.convert('RGB').resize((W * 16, H * 16), Image.BOX)).astype(float) / 255
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    mx, mn = a.max(-1), a.min(-1)
    v, s = mx, (mx - mn) / (mx + 1e-6)
    water = (b > r + .15) & (b > g + .02) & (s > .35)
    grass = (g > r + .08) & (g > b + .08) & (v > .42)
    cobble = (s < .24) & (v > .36) & (v < .86)
    dirt = (r > g) & (g > b) & (s > .18) & (s < .5) & (v > .5)
    walk = grass | cobble | dirt
    cls = np.zeros((H, W), int)
    for y in range(H):
        for x in range(W):
            sl = (slice(y * 16, y * 16 + 16), slice(x * 16, x * 16 + 16))
            if water[sl].mean() > .5:
                cls[y, x] = 2
            elif walk[sl].mean() < .66 or (v[sl] < .28).mean() > .16:
                cls[y, x] = 1
    return cls


def P(k, v):
    t = 'int' if isinstance(v, int) and not isinstance(v, bool) else 'float' if isinstance(v, float) else 'string'
    return {'name': k, 'type': t, 'value': v}


objects = []


def obj(name, typ, x, y, w=1, h=1, **props):
    o = {'id': len(objects) + 1, 'name': name, 'type': typ, 'x': x * T, 'y': y * T, 'width': w * T, 'height': h * T,
         'rotation': 0, 'visible': True}
    if props:
        o['properties'] = [P(k, v) for k, v in props.items()]
    objects.append(o)
    return o


def door(name, x, y, action, text=None, w=1, h=1, **extra):
    return obj(name, 'place', x, y, w, h, action=action, text=text or f'Enter {name}', **extra)


def npc(name, x, y, sprite, dialog):
    return obj(name, 'npc', x, y, sprite=sprite, dialog=dialog)


def build_objects():
    # keep and guild hall
    door("Sovereign's Keep", 41, 8, 'castle', w=2)
    door("Merchants' Guild", 47, 10, 'townhall', w=2)
    # clan quarter
    door('Clan Hall of the Tide', 6, 10, 'clanhall', hall='tide')
    door('Clan Hall of the Ember', 15, 10, 'clanhall', hall='ember')
    door('Clan Hall of the Oak', 23, 10, 'clanhall', hall='oak')
    # guild row
    door('Varrow Bank', 58, 10, 'shop', 'Enter Varrow Bank', shop='bank')
    door('The Gilded Anchor', 66, 10, 'inn')
    door('Wind & Hoof Stables', 74, 10, 'shop', 'Visit the stables', shop='stables')
    # crafters' row
    for name, x, act, extra in [('Ironbloom Weapons', 4, 'shop', {'shop': 'weapons'}), ('Stoutplate Armory', 8, 'shop', {'shop': 'armor'}),
                                ('The Copper Alembic', 13, 'shop', {'shop': 'alchemy'}), ('Loom & Needle', 18, 'shop', {'shop': 'tailor'}),
                                ('The Salt Lantern', 22, 'pub', {}), ('Glimmer Jewels', 27, 'shop', {'shop': 'jeweler'})]:
        door(name, x, 24, act, f'Browse {name}' if act == 'shop' else None, **extra)
    # shops + auction house
    for name, x, act, extra in [('Fletcher Quill', 56, 'shop', {'shop': 'bows'}), ('Tanner Hobb', 60, 'shop', {'shop': 'leather'}),
                                ('Auction House', 65, 'market', {}), ('Tome & Taper', 71, 'shop', {'shop': 'magic'}),
                                ('Pet Emporium', 75, 'shop', {'shop': 'pets'})]:
        door(name, x, 24, act, f'Browse {name}' if act == 'shop' else None, **extra)
    # bazaar: one counter per row, plus the board
    for i, (x, y) in enumerate([(57, 32), (63, 36), (70, 40), (60, 44)]):
        door(['Fruit stall', 'Spice stall', 'Curio stall', 'Fish stall'][i], x, y, 'shop', 'Browse the stall', shop='bazaar')
    door('Bazaar Board', 79, 31, 'market', 'Read the Bazaar Board')
    # homes and the harbour
    door('Home', 36, 41, 'house')
    door('Harbour Master', 47, 48, 'townhall', 'Talk to the harbour master')
    # ways out
    door('West Gate', 3, 28, 'exit', 'Take the west road', w=3, target='reedhaven')
    door('East Gate', 78, 28, 'exit', 'Take the east road', w=3, target='emberdune')
    door('Ferry', 72, 60, 'exit', 'Board the ferry', w=2, target='frosthold')
    # people
    obj('Start', 'spawn', 41, 33)
    npc('Harbour-Warden Osk', 41, 51, 'dwarf', 'Ships from every coast tie up here. Mind your purse on the Quay.')
    npc('Guildmistress Vey', 50, 11, 'elf', 'Any trader may sell in the Bazaar. Only members sell in the Auction House.')
    npc('Crier Tobb', 37, 28, 'human', 'Hear ye! Auction at dusk, fresh catch at dawn, and the Keep is closed to all!')
    npc('Sergeant Hask', 39, 10, 'orc', 'The Sovereign sees no one today. Or tomorrow.')
    npc('Brassjaw', 8, 27, 'automaton', 'Steel for sale. I do not haggle. I do not sleep.')
    npc('Ama of the Stalls', 66, 33, 'fae', 'Spices from the dunes! Furs from the north! Fair prices, mostly!')
    npc('Smoke-Eye Rell', 58, 47, 'dragonoid', 'Looking for rare goods? You did not hear it from me.')
    npc('The Pale Clerk', 63, 26, 'revenant', 'Bids close at the bell. The dead are very punctual.')
    npc('Steward Marrin', 15, 12, 'human', 'Clans that want a city hall must earn merit. Ask inside.')
    # spawn zones: no monsters in the city, rare visitors only
    obj('Varrow streets', 'encounter', 2, 2, W - 4, 47, chance=0.0, rareNpcs='wandering_bard:1, wandering_merchant:1.5, lost_cat:0.5')
    obj('The Quay at night', 'encounter', 0, 49, W, 12, chance=0.0, rareNpcs='masked_stranger:1, wandering_merchant:2')


def main():
    pic = Image.open(SRC).convert('RGB')
    big = pic.resize((W * T, H * T), Image.LANCZOS)
    tiles_dir = os.path.join(ROOT, 'client', 'tiles')
    png, tsj = f'{MAP_ID}_picture.png', f'{MAP_ID}_picture.tsj'
    big.save(os.path.join(tiles_dir, png))
    json.dump({'type': 'tileset', 'version': '1.10', 'tiledversion': '1.10.2', 'name': f'{MAP_ID} picture',
               'image': png, 'imagewidth': W * T, 'imageheight': H * T, 'tilewidth': T, 'tileheight': T,
               'columns': W, 'tilecount': W * H, 'margin': 0, 'spacing': 0,
               'properties': [P('picture', 'true')]}, open(os.path.join(tiles_dir, tsj), 'w'), indent=1)

    cls = classify(pic)
    for x, y, w, h in WALK:
        cls[y:y + h, x:x + w] = 0
    for x, y, w, h in BLOCK:
        cls[y:y + h, x:x + w] = 1
    build_objects()
    for o in objects:                                           # doors and people stand on open ground
        if o['type'] in ('place', 'npc', 'spawn'):
            x, y = o['x'] // T, o['y'] // T
            for yy in range(y, y + max(1, o['height'] // T)):
                for xx in range(x, x + max(1, o['width'] // T)):
                    cls[yy, xx] = 0

    town_count = json.load(open(os.path.join(tiles_dir, 'town.tsj')))['tilecount']
    first = 1 + town_count
    layer = lambda i, name, data, **k: dict({'id': i, 'name': name, 'type': 'tilelayer', 'width': W, 'height': H, 'x': 0, 'y': 0,
                                             'opacity': 1, 'visible': True, 'data': data}, **k)
    empty = [0] * (W * H)
    m = {
        'type': 'map', 'version': '1.10', 'tiledversion': '1.10.2', 'orientation': 'orthogonal', 'renderorder': 'right-down',
        'width': W, 'height': H, 'tilewidth': T, 'tileheight': T, 'infinite': False,
        'nextlayerid': 9, 'nextobjectid': len(objects) + 1,
        'layers': [
            layer(8, 'Picture', [first + i for i in range(W * H)], properties=[P('picture', 'true')]),
            layer(3, 'Decor', list(empty)), layer(4, 'Buildings', list(empty)), layer(5, 'Overhead', list(empty)),
            layer(6, 'Collision', [1 if c else 0 for c in cls.reshape(-1)], opacity=.5, visible=False),
            {'id': 7, 'name': 'Objects', 'type': 'objectgroup', 'draworder': 'topdown', 'opacity': 1, 'visible': True,
             'x': 0, 'y': 0, 'objects': objects},
        ],
        'tilesets': [{'firstgid': 1, 'source': '../tiles/town.tsj'}, {'firstgid': first, 'source': f'../tiles/{tsj}'}],
        'properties': [P('name', 'Port Varrow'), P('music', 'town'), P('biome', 'coast'), P('region', 'Varrow Coast'),
                       P('art', 'picture')],
    }
    out = os.path.join(ROOT, 'client', 'maps', f'{MAP_ID}.json')
    json.dump(m, open(out, 'w'), separators=(',', ':'))
    print(f'{out}: picture map, {int((cls == 0).sum())} walkable cells, {len(objects)} objects')


if __name__ == '__main__':
    main()
