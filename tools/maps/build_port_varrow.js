// Port Varrow: the grand trading city (blockout v1).
//   node tools/maps/build_port_varrow.js && python3 tools/art/paint_ground.py client/maps/port_varrow.json
// Districts: Sovereign's Keep (north), Clan Quarter (north-west), Guild Row
// (north-east), Crown Plaza (centre), Grand Bazaar (east), Crafters' Row and
// the residential Lanes (west), the Quay and piers (south).
'use strict';
const { createMap } = require('./maplib.js');

const M = createMap({ id: 'port_varrow', name: 'Port Varrow', width: 84, height: 64, seed: 23,
  props: { biome: 'coast', region: 'Varrow Coast' } });
const { W, H, terrain, paintTerrains, place, tryPlace, building, npc, door, encounter, spawn, bld, decor, free, mark, rnd } = M;

// ---------------- ground layout
// harbour water across the south, with a cove on each side
terrain('Pond', [[0, 55, W, 9], [4, 53, 12, 3], [66, 53, 14, 3]]);
terrain('Cobble road', [
  [33, 9, 18, 3],      // keep courtyard
  [40, 9, 3, 46],      // Sovereign's Way, keep to the quay
  [0, 26, W, 3],       // the Wide Road, west gate to east gate
  [33, 20, 17, 15],    // Crown Plaza
  [2, 11, 38, 2],      // Clan Quarter street
  [43, 11, 39, 2],     // Guild Row street
  [2, 24, 31, 2],      // Crafters' Row pavement
  [53, 29, 28, 19],    // Grand Bazaar
  [54, 24, 28, 2],     // east pavement (auction house + shops)
  [0, 49, W, 5],       // the Quay
  [10, 53, 2, 8], [26, 53, 2, 8], [56, 53, 2, 8], [72, 53, 2, 8], // piers
  [30, 13, 2, 13],     // Clan Quarter to the Wide Road
  [52, 13, 2, 13],     // Guild Row to the Wide Road
]);
terrain('Plaza', [[35, 22, 13, 11]]);                     // inlay around the fountain
terrain('Dirt path', [[2, 35, 37, 2], [2, 42, 37, 2], [31, 29, 2, 20], [16, 29, 2, 6]]); // the Lanes
paintTerrains(['Pond', 'Cobble road', 'Dirt path', 'Plaza']);

// ---------------- buildings
building('Castle', 37, 1, "Sovereign's Keep", 'castle');
// Clan Quarter (north-west): three clan halls, so many clans can hold a hall in the city
building('Clan Hall', 4, 6, 'Clan Hall of the Tide', 'clanhall', { hall: 'tide' });
building('Clan Hall', 13, 6, 'Clan Hall of the Ember', 'clanhall', { hall: 'ember' });
building('Clan Hall', 22, 6, 'Clan Hall of the Oak', 'clanhall', { hall: 'oak' });
// Guild Row (north-east): guild hall, bank, stables
building('Town Hall', 45, 5, "Merchants' Guild", 'townhall');
building('Clan Hall', 56, 6, 'Varrow Bank', 'shop', { shop: 'bank', text: 'Enter Varrow Bank' });
building('Inn', 64, 7, 'The Gilded Anchor', 'inn');
building('Smithy', 72, 8, 'Wind & Hoof Stables', 'shop', { shop: 'stables', text: 'Visit the stables' });
// Auction house faces the Wide Road
building('Town Hall', 62, 18, 'Auction House', 'market', { text: 'Enter the Auction House' });
// Crafters' Row: one shop per trade, all facing the Wide Road
building('Smithy', 2, 21, 'Ironbloom Weapons', 'shop', { shop: 'weapons', text: 'Browse weapons' });
building('House (red roof)', 7, 21, 'Stoutplate Armory', 'shop', { shop: 'armor', text: 'Browse armour' });
building('House (blue roof)', 11, 21, 'The Copper Alembic', 'shop', { shop: 'alchemy', text: 'Browse potions' });
building('House (green roof)', 16, 21, 'Loom & Needle', 'shop', { shop: 'tailor', text: 'Browse cloth' });
building('Inn', 20, 20, 'The Salt Lantern', 'inn');
building('Cottage (brown roof)', 26, 21, 'Glimmer Jewels', 'shop', { shop: 'jeweler', text: 'Browse jewels' });
// The Lanes (residential, south-west)
const lane1 = ['House (red roof)', 'Cottage (brown roof)', 'House (blue roof)', 'House (green roof)', 'House (red roof)', 'Cottage (brown roof)', 'House (blue roof)'];
let x = 3;
for (const n of lane1) { const st = place(bld, n, x, 32); x += st.w + 1; if (x > 28) break; }
x = 3;
for (const n of ['Cottage (brown roof)', 'House (blue roof)', 'House (red roof)', 'House (green roof)', 'Cottage (brown roof)', 'House (red roof)']) { const st = place(bld, n, x, 39); x += st.w + 1; if (x > 28) break; }
building('House (blue roof)', 34, 39, 'Home', 'house');
// The Quay: warehouses and the harbour master
building('Inn', 44, 44, "Harbour Master", 'townhall', { text: 'Talk to the harbour master' });
for (const [n, wx] of [['Cottage (brown roof)', 2], ['Smithy', 18], ['Cottage (brown roof)', 34], ['Smithy', 76]]) place(bld, n, wx, 46);
mark(2, 46, 30, 3);

// Grand Bazaar: 24 stalls in rows, aisles between
const colours = ['red', 'blue', 'yellow', 'green', 'purple'];
let k = 0;
for (const sy of [30, 34, 38, 42]) for (const sx of [55, 59, 63, 67, 71, 75]) {
  place(bld, `Market stall (${colours[(k++ + sy) % 5]})`, sx, sy);
}
place(bld, 'Notice board', 78, 30);
door('Bazaar Board', 78, 32, 2, 1, 'market', 'Read the Bazaar Board');
for (const [sx, sy, nm] of [[56, 32, 'Fruit stall'], [64, 36, 'Spice stall'], [72, 40, 'Curio stall'], [60, 44, 'Fish stall']])
  door(nm, sx, sy, 1, 1, 'shop', `Browse the ${nm.toLowerCase()}`, { shop: 'bazaar' });

// ---------------- the plaza and the avenue
place(bld, 'Fountain', 40, 26);
for (const [lx, ly] of [[35, 21], [47, 21], [35, 32], [47, 32]]) place(decor, 'Lamp post', lx, ly - 1);
for (let ly = 13; ly < 48; ly += 4) { if (ly > 18 && ly < 35) continue; for (const lx of [39, 43]) if (free(lx, ly - 1, 1, 2)) place(decor, 'Lamp post', lx, ly - 1); }
place(bld, 'Bench', 37, 30); place(bld, 'Bench', 44, 30); place(bld, 'Bench', 37, 23); place(bld, 'Bench', 44, 23);
// gates (map edges) and the ferry
door('West Gate', 0, 26, 1, 3, 'exit', 'Take the west road', { target: 'reedhaven' });
door('East Gate', W - 1, 26, 1, 3, 'exit', 'Take the east road', { target: 'emberdune' });
door('Ferry', 72, 60, 2, 1, 'exit', 'Board the ferry', { target: 'frosthold' });
// cargo on the quay and piers
for (const [n, cx, cy] of [['Crate', 12, 50], ['Barrel', 13, 50], ['Crate', 24, 50], ['Barrel', 28, 52], ['Crate', 54, 50], ['Barrel', 55, 50],
  ['Crate', 58, 52], ['Barrel', 70, 50], ['Crate', 74, 52], ['Barrel', 11, 59], ['Crate', 27, 58], ['Barrel', 57, 59], ['Hay bale', 74, 12],
  ['Barrel', 69, 12], ['Crate', 3, 25], ['Barrel', 6, 25], ['Signpost', 2, 28], ['Signpost', 81, 25], ['Well', 18, 36], ['Torch', 36, 12], ['Torch', 47, 12]])
  if (free(cx, cy)) place(bld, n, cx, cy);

// ---------------- more shops along the Wide Road (east of the plaza)
building('House (green roof)', 55, 21, 'Fletcher Quill', 'shop', { shop: 'bows', text: 'Browse bows' });
building('Cottage (brown roof)', 59, 21, 'Tanner Hobb', 'shop', { shop: 'leather', text: 'Browse leather' });
building('House (blue roof)', 69, 21, 'Tome & Taper', 'shop', { shop: 'magic', text: 'Browse spellbooks' });
building('House (red roof)', 74, 21, 'Pet Emporium', 'shop', { shop: 'pets', text: 'Browse companions' });
building('Cottage (brown roof)', 78, 21);
building('House (red roof)', 47, 36, null);
building('Cottage (brown roof)', 47, 40, null);
// formal gardens either side of Sovereign's Way
for (const gx of [33, 35, 37, 44, 46, 48]) for (const gy of [14, 17]) tryPlace(bld, 'Bush', gx, gy);
for (const gx of [34, 36, 45, 47]) for (const gy of [15, 16]) tryPlace(decor, (gx + gy) % 2 ? 'Flowers' : 'Flowers 2', gx, gy);
place(bld, 'Well', 36, 18 - 0); place(bld, 'Well', 46, 18 - 0);

// ---------------- greenery: tree line on the edges, then fill every leftover patch
const tree = (tx, ty) => tryPlace(bld, rnd() < .5 ? 'Oak tree' : 'Pine tree', tx, ty);
for (let tx = 0; tx < W; tx += 2) tree(tx, 0);
for (let ty = 2; ty < 47; ty += 3) { tree(0, ty); tree(W - 2, ty); }
for (let ty = 0; ty < 48; ty++) for (let tx = 0; tx < W; tx++) if (rnd() < .22) tree(tx, ty);
for (let fy = 0; fy < 49; fy++) for (let fx = 0; fx < W; fx++) {
  if (!free(fx, fy)) continue;
  const r = rnd();
  if (r < .05) place(bld, r < .035 ? 'Bush' : 'Rock', fx, fy);
  else if (r < .16) place(decor, r < .11 ? 'Flowers' : 'Flowers 2', fx, fy);
}

// ---------------- people
spawn('Start', 41, 33);
npc('Harbour-Warden Osk', 42, 50, 'dwarf', 'Ships from every coast tie up here. Mind your purse on the Quay.');
npc('Guildmistress Vey', 47, 12, 'elf', 'Any trader may sell in the Bazaar. Only members sell in the Auction House.');
npc('Crier Tobb', 38, 28, 'human', 'Hear ye! Auction at dusk, fresh catch at dawn, and the Keep is closed to all!');
npc('Sergeant Hask', 41, 10, 'orc', "The Sovereign sees no one today. Or tomorrow.");
npc('Brassjaw', 4, 26, 'automaton', 'Steel for sale. I do not haggle. I do not sleep.');
npc('Ama of the Stalls', 66, 32, 'fae', 'Spices from the dunes! Furs from the north! Fair prices, mostly!');
npc('Smoke-Eye Rell', 58, 46, 'dragonoid', 'Looking for rare goods? You did not hear it from me.');
npc('The Pale Clerk', 64, 26, 'revenant', 'Bids close at the bell. The dead are very punctual.');
npc('Steward Marrin', 15, 13, 'human', 'Clans that want a city hall must earn merit. Ask inside.');

// ---------------- spawn zones (no monsters in the city; rare visitors only)
encounter('Varrow streets', 2, 2, W - 4, 47, { chance: 0, rareNpcs: 'wandering_bard:1, wandering_merchant:1.5, lost_cat:0.5' });
encounter('The Quay at night', 0, 49, W, 12, { chance: 0, rareNpcs: 'masked_stranger:1, wandering_merchant:2' });

M.save();
