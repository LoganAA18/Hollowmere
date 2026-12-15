// Port Varrow: the grand trading city (v2, matched to Logan's revamped picture).
//   node tools/maps/build_port_varrow.js && python3 tools/art/paint_ground.py client/maps/port_varrow_tiles.json
// (The live Port Varrow uses Logan's painted picture: tools/maps/build_port_varrow_picture.py.)
// Districts: Sovereign's Keep (walled, north), Clan Quarter (log halls, north-west),
// Guild Row (north-east), Crafters' Row (west), Crown Plaza (centre), shops +
// Auction House (east), Grand Bazaar (south-east), the Lanes (homes, south-west),
// the Quay with its stone sea wall, wooden piers and boats (south).
'use strict';
const { createMap } = require('./maplib.js');

const M = createMap({ id: 'port_varrow_tiles', name: 'Port Varrow (tile version)', width: 84, height: 64, seed: 23,
  props: { biome: 'coast', region: 'Varrow Coast' } });
const { W, H, terrain, paintTerrains, place, tryPlace, building, npc, door, encounter, spawn, bld, decor, free, mark, rnd, block, unblock } = M;

const AVE = 39;            // Sovereign's Way: columns 39-41, centred on the keep gate (x 40)

// ---------------- ground layout
terrain('Pond', [[0, 54, W, 10]]);                          // harbour, behind the sea wall
terrain('Cobble road', [
  [33, 7, 19, 6],          // keep courtyard
  [45, 11, 7, 2],          // in front of the guild hall
  [AVE, 13, 3, 41],        // Sovereign's Way, keep gate to the quay
  [0, 26, W, 3],           // the Wide Road, west gate to east gate
  [32, 19, 17, 17],        // Crown Plaza
  [2, 11, 28, 2],          // Clan Quarter street
  [56, 11, 26, 2],         // Guild Row street
  [2, 24, 30, 2],          // Crafters' Row pavement
  [53, 29, 28, 18],        // Grand Bazaar
  [54, 24, 28, 2],         // east pavement (auction house + shops)
  [0, 49, W, 5],           // the Quay (the sea wall sits on its last row)
  [28, 11, 2, 15],         // Clan Quarter down to the Wide Road
  [56, 11, 2, 15],         // Guild Row down to the Wide Road
]);
terrain('Plaza', [[34, 21, 13, 13]]);                       // inlay around the fountain
terrain('Dirt path', [[2, 35, 36, 2], [2, 42, 36, 2], [31, 29, 2, 20], [16, 29, 2, 6], [9, 13, 2, 11], [20, 13, 2, 11]]);
paintTerrains(['Pond', 'Cobble road', 'Dirt path', 'Plaza']);

// ---------------- Sovereign's Keep: curtain walls, corner towers, gatehouse
const wallRow = (x0, x1, y) => { for (let x = x0; x < x1; x += 2) place(bld, 'City wall', x, y); block(x0, y, x1 - x0, 3); };
wallRow(32, 54, 3);                                         // back wall (behind the keep)
for (let y = 6; y < 13; y++) { place(bld, 'City wall (side)', 32, y); place(bld, 'City wall (side)', 52, y); }
block(32, 6, 1, 7); block(52, 6, 1, 7);
wallRow(32, 54, 13);                                        // front wall
place(bld, 'Castle', 35, 0);                                // the keep itself, inside the walls
building('Town Hall', 46, 6, "Merchants' Guild", 'townhall'); // the guild hall in the keep yard
for (const [tx, ty] of [[30, 2], [52, 2], [30, 12], [52, 12], [35, 12], [42, 12]]) place(bld, 'Wall tower', tx, ty);
place(bld, 'Keep gatehouse', 38, 12);
block(38, 12, 1, 4); block(41, 12, 1, 4); unblock(39, 12, 2, 4);
door("Sovereign's Keep", 39, 8, 2, 1, 'castle', "Enter Sovereign's Keep");
for (const [n, x, y] of [['Crate stack', 33, 8], ['Barrel', 33, 10], ['Barrel', 34, 10], ['Torch', 37, 9], ['Torch', 42, 9]]) place(bld, n, x, y);

// ---------------- city gates on the Wide Road
// the gate arch spans the road; only the tower tops above the road block
place(bld, 'City gate', 0, 24); block(0, 24, 1, 2); block(4, 24, 1, 2);
place(bld, 'City gate', W - 5, 24); block(W - 5, 24, 1, 2); block(W - 1, 24, 1, 2);
door('West Gate', 0, 26, 1, 3, 'exit', 'Take the west road', { target: 'reedhaven' });
door('East Gate', W - 1, 26, 1, 3, 'exit', 'Take the east road', { target: 'emberdune' });

// ---------------- Clan Quarter: log halls, training yard, woodpiles
building('Log cabin', 3, 6, 'Clan Hall of the Tide', 'clanhall', { hall: 'tide' });
building('Thatched longhall', 12, 6, 'Clan Hall of the Ember', 'clanhall', { hall: 'ember' });
building('Log cabin', 22, 6, 'Clan Hall of the Oak', 'clanhall', { hall: 'oak' });
for (const [n, x, y] of [['Training dummy', 14, 2], ['Training dummy', 16, 2], ['Weapon rack', 18, 3], ['Woodpile', 25, 3],
  ['Woodpile', 27, 9], ['Barrel', 2, 10], ['Crate', 8, 10], ['Sacks', 21, 10]]) tryPlace(bld, n, x, y);
// yards between the clan street and Crafters' Row: a smallholding with fences and crops
place(bld, 'Cottage (brown roof)', 4, 14); place(bld, 'Cottage (brown roof)', 23, 14);
for (const [x, y] of [[12, 15], [14, 15], [16, 15], [12, 18], [14, 18]]) place(decor, 'Crop rows', x, y);
for (let x = 11; x <= 18; x++) tryPlace(bld, 'Fence', x, 14);
place(bld, 'Cart', 24, 19); tryPlace(bld, 'Hay bale', 7, 18); tryPlace(bld, 'Well', 25, 17);

// ---------------- Guild Row: bank, inn, stables behind fences
building('Clan Hall', 58, 6, 'Varrow Bank', 'shop', { shop: 'bank', text: 'Enter Varrow Bank' });
building('Inn', 64, 7, 'The Gilded Anchor', 'inn');
building('Smithy', 72, 8, 'Wind & Hoof Stables', 'shop', { shop: 'stables', text: 'Visit the stables' });
for (let x = 56; x <= 78; x++) if (x < 59 || x > 61) tryPlace(bld, 'Fence', x, 5);
tryPlace(bld, 'Hay bale', 77, 9); tryPlace(bld, 'Hay bale', 77, 10); tryPlace(bld, 'Cart', 69, 9);
// the yard between Guild Row and the shops
place(bld, 'House (blue roof)', 64, 14); place(bld, 'Cart', 69, 16);
for (let x = 60; x <= 72; x++) if (x !== 66) tryPlace(bld, 'Fence', x, 19);
tryPlace(bld, 'Crate stack', 70, 13); tryPlace(bld, 'Sacks', 62, 16);

// ---------------- Crafters' Row (west of the plaza)
building('Smithy', 2, 21, 'Ironbloom Weapons', 'shop', { shop: 'weapons', text: 'Browse weapons' });
building('House (red roof)', 7, 21, 'Stoutplate Armory', 'shop', { shop: 'armor', text: 'Browse armour' });
building('House (blue roof)', 11, 21, 'The Copper Alembic', 'shop', { shop: 'alchemy', text: 'Browse potions' });
building('House (green roof)', 16, 21, 'Loom & Needle', 'shop', { shop: 'tailor', text: 'Browse cloth' });
building('Inn', 20, 20, 'The Salt Lantern', 'inn');
building('Cottage (brown roof)', 26, 21, 'Glimmer Jewels', 'shop', { shop: 'jeweler', text: 'Browse jewels' });

// ---------------- shops + Auction House (east of the plaza)
building('House (green roof)', 55, 21, 'Fletcher Quill', 'shop', { shop: 'bows', text: 'Browse bows' });
building('Cottage (brown roof)', 59, 21, 'Tanner Hobb', 'shop', { shop: 'leather', text: 'Browse leather' });
building('Town Hall', 62, 18, 'Auction House', 'market', { text: 'Enter the Auction House' });
building('House (blue roof)', 69, 21, 'Tome & Taper', 'shop', { shop: 'magic', text: 'Browse spellbooks' });
building('House (red roof)', 73, 21, 'Pet Emporium', 'shop', { shop: 'pets', text: 'Browse companions' });

// ---------------- Crown Plaza
place(bld, 'Fountain', AVE, 26);
for (const [x, y] of [[34, 21], [46, 21], [34, 32], [46, 32]]) place(bld, 'Potted tree', x, y - 1);
for (const [x, y] of [[36, 20], [44, 20], [36, 33], [44, 33]]) place(decor, 'Lamp post', x, y - 1);
place(bld, 'Bench', 36, 23); place(bld, 'Bench', 43, 23); place(bld, 'Bench', 36, 30); place(bld, 'Bench', 43, 30);
for (let y = 37; y < 48; y += 4) for (const x of [AVE - 1, AVE + 3]) if (free(x, y - 1, 1, 2)) place(decor, 'Lamp post', x, y - 1);
for (let y = 15; y < 19; y += 3) for (const x of [AVE - 1, AVE + 3]) if (free(x, y - 1, 1, 2)) place(decor, 'Lamp post', x, y - 1);
for (const [x, y] of [[34, 16], [36, 16], [44, 16], [46, 16]]) tryPlace(bld, 'Bush', x, y);

// ---------------- the Lanes (homes, south-west) with gardens
let x = 3;
for (const n of ['House (red roof)', 'Cottage (brown roof)', 'House (blue roof)', 'House (green roof)', 'House (red roof)', 'Cottage (brown roof)', 'House (blue roof)']) {
  const st = place(bld, n, x, 32); x += st.w + 1; if (x > 28) break;
}
x = 3;
for (const n of ['Cottage (brown roof)', 'House (blue roof)', 'House (red roof)', 'House (green roof)', 'Cottage (brown roof)', 'House (red roof)']) {
  const st = place(bld, n, x, 39); x += st.w + 1; if (x > 28) break;
}
building('House (blue roof)', 34, 39, 'Home', 'house');
for (let x2 = 2; x2 < 31; x2++) if (x2 !== 16 && x2 !== 17) tryPlace(bld, 'Fence', x2, 30);
for (let x2 = 2; x2 < 31; x2++) if (x2 % 9) tryPlace(bld, 'Fence', x2, 38);
for (const [cx, cy] of [[6, 45], [10, 45], [14, 45]]) place(decor, 'Crop rows', cx, cy);
place(bld, 'Well', 26, 45); tryPlace(bld, 'Cart', 34, 45);
for (let x2 = 2; x2 < 18; x2++) tryPlace(bld, 'Fence', x2, 47);
building('House (red roof)', 44, 36, null); building('Cottage (brown roof)', 44, 40, null);
building('Inn', 43, 44, 'Harbour Master', 'townhall', { text: 'Talk to the harbour master' });

// ---------------- Grand Bazaar: 24 stalls in rows
const colours = ['red', 'blue', 'yellow', 'green', 'purple'];
let k = 0;
for (const sy of [30, 34, 38, 42]) for (const sx of [55, 59, 63, 67, 71, 75]) place(bld, `Market stall (${colours[(k++ + sy) % 5]})`, sx, sy);
place(bld, 'Notice board', 78, 30);
door('Bazaar Board', 78, 32, 2, 1, 'market', 'Read the Bazaar Board');
for (const [sx, sy, nm] of [[56, 32, 'Fruit stall'], [64, 36, 'Spice stall'], [72, 40, 'Curio stall'], [60, 44, 'Fish stall']])
  door(nm, sx, sy, 1, 1, 'shop', `Browse the ${nm.toLowerCase()}`, { shop: 'bazaar' });
for (const [n, sx, sy] of [['Sacks', 53, 46], ['Crate stack', 50, 45], ['Barrel', 53, 45], ['Cart', 78, 44], ['Sacks', 80, 42]]) if (free(sx, sy) || sx >= 53) place(bld, n, sx, sy);

// ---------------- the Quay: sea wall, piers, boats, crane, cargo
const piers = [10, 26, 56, 72];
for (let x2 = 0; x2 < W; x2++) {
  if (piers.some(p => x2 === p || x2 === p + 1)) continue;
  place(bld, x2 % 6 === 3 ? 'Quay wall (ring)' : 'Quay wall', x2, 53);
}
for (const p of piers) {
  const len = p === 26 || p === 56 ? 6 : 7;
  for (let y = 53; y < 53 + len; y++) place(bld, 'Pier', p, y);
  place(bld, 'Pier end', p, 53 + len);
}
place(bld, 'Rowboat', 13, 56); place(bld, 'Rowboat', 69, 57); place(bld, 'Rowboat', 59, 58); place(bld, 'Rowboat', 75, 56);
place(bld, 'Sailing boat', 28, 55);
place(bld, 'Dock crane', 6, 50); place(bld, 'Dock crane', 50, 50);
for (const [n, cx, cy] of [['Barrel', 2, 52], ['Barrel', 3, 52], ['Crate stack', 16, 51], ['Barrel', 19, 52], ['Barrel', 20, 52], ['Bollard', 23, 52],
  ['Bollard', 30, 52], ['Crate stack', 33, 51], ['Bench', 36, 52], ['Bollard', 45, 52], ['Barrel', 47, 52], ['Barrel', 60, 52], ['Sacks', 62, 52],
  ['Crate stack', 64, 51], ['Bollard', 68, 52], ['Barrel', 76, 52], ['Barrel', 77, 52], ['Crate', 80, 52], ['Barrel', 81, 52]]) place(bld, n, cx, cy);
for (const lx of [9, 22, 34, 47, 61, 74]) place(decor, 'Lamp post', lx, 50);
door('Ferry', 72, 60, 2, 1, 'exit', 'Board the ferry', { target: 'frosthold' });

// ---------------- greenery: a tree line on the edges, then fill leftover patches
const tree = (tx, ty) => tryPlace(bld, rnd() < .5 ? 'Oak tree' : 'Pine tree', tx, ty);
for (let tx = 0; tx < W; tx += 2) tree(tx, 0);
for (let ty = 2; ty < 47; ty += 3) { tree(0, ty); tree(W - 2, ty); }
for (let ty = 0; ty < 48; ty++) for (let tx = 0; tx < W; tx++) if (rnd() < .2) tree(tx, ty);
for (let fy = 0; fy < 49; fy++) for (let fx = 0; fx < W; fx++) {
  if (!free(fx, fy)) continue;
  const r = rnd();
  if (r < .05) place(bld, r < .035 ? 'Bush' : 'Rock', fx, fy);
  else if (r < .16) place(decor, r < .11 ? 'Flowers' : 'Flowers 2', fx, fy);
}

// ---------------- people
spawn('Start', AVE + 1, 34);
npc('Harbour-Warden Osk', 41, 51, 'dwarf', 'Ships from every coast tie up here. Mind your purse on the Quay.');
npc('Guildmistress Vey', 50, 12, 'elf', 'Any trader may sell in the Bazaar. Only members sell in the Auction House.');
npc('Crier Tobb', 37, 28, 'human', 'Hear ye! Auction at dusk, fresh catch at dawn, and the Keep is closed to all!');
npc('Sergeant Hask', 39, 10, 'orc', 'The Sovereign sees no one today. Or tomorrow.');
npc('Brassjaw', 4, 26, 'automaton', 'Steel for sale. I do not haggle. I do not sleep.');
npc('Ama of the Stalls', 66, 32, 'fae', 'Spices from the dunes! Furs from the north! Fair prices, mostly!');
npc('Smoke-Eye Rell', 58, 46, 'dragonoid', 'Looking for rare goods? You did not hear it from me.');
npc('The Pale Clerk', 64, 26, 'revenant', 'Bids close at the bell. The dead are very punctual.');
npc('Steward Marrin', 15, 12, 'human', 'Clans that want a city hall must earn merit. Ask inside.');
npc('Dockhand Pim', 11, 56, 'human', 'Ferry to the north leaves from the far pier. Bring a coat.');

// ---------------- spawn zones (no monsters in the city; rare visitors only)
encounter('Varrow streets', 2, 2, W - 4, 47, { chance: 0, rareNpcs: 'wandering_bard:1, wandering_merchant:1.5, lost_cat:0.5' });
encounter('The Quay at night', 0, 49, W, 12, { chance: 0, rareNpcs: 'masked_stranger:1, wandering_merchant:2' });

M.save();
