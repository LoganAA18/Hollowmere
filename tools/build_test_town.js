// Builds the test town map (client/maps/reedhaven.json) from the starter tileset.
// This is only a starting point: open the map in the editor (/editor/) and change
// anything by hand. Re-running this script overwrites the file.
//
//   node tools/build_test_town.js
'use strict';
const fs = require('fs');
const path = require('path');
const HM = require('../client/engine/tilemap.js');

const ROOT = path.join(__dirname, '..');
const tsj = JSON.parse(fs.readFileSync(path.join(ROOT, 'client/tiles/town.tsj'), 'utf8'));
const info = HM.tilesetInfo(tsj);
const COLS = tsj.columns;
const stamp = name => {
  const s = info.stamps.find(s => s.name === name);
  if (!s) throw new Error('No stamp ' + name);
  return s;
};
const terrain = name => info.terrains.sets.find(s => s.name === name);

const W = 48, H = 38;
const json = HM.emptyMap(W, H, 32, 32);
json.tilesets = [{ firstgid: 1, source: '../tiles/town.tsj' }];
json.properties = [
  { name: 'name', type: 'string', value: 'Reedhaven' },
  { name: 'music', type: 'string', value: 'town' },
];
const L = name => json.layers.find(l => l.name === name);
const ground = L('Ground'), paths = L('Paths'), decor = L('Decor'), bld = L('Buildings');

let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

// ---------- ground: grass with a little variety
for (let i = 0; i < W * H; i++) {
  const r = rnd();
  ground.data[i] = 1 + (r < .55 ? 0 : r < .75 ? 1 : r < .9 ? 2 : 3);
}

// ---------- auto-terrain helper
function paintTerrain(layer, set, rects) {
  const mask = new Uint8Array(W * H);
  for (const [x, y, w, h] of rects)
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++)
      if (xx >= 0 && yy >= 0 && xx < W && yy < H) mask[yy * W + xx] = 1;
  // edges of the map count as "more of the same" so roads can run off the map
  const has = (x, y) => (x < 0 || y < 0 || x >= W || y >= H) ? mask[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))] === 1 : mask[y * W + x] === 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
    if (mask[y * W + x]) layer.data[y * W + x] = 1 + HM.terrainTileFor(has, x, y, set.tiles);
  return mask;
}

// ---------- occupancy (so props don't overlap buildings / roads)
const used = new Uint8Array(W * H);
const free = (x, y, w, h) => {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++)
    if (xx < 0 || yy < 0 || xx >= W || yy >= H || used[yy * W + xx]) return false;
  return true;
};
const mark = (x, y, w, h) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (xx >= 0 && yy >= 0 && xx < W && yy < H) used[yy * W + xx] = 1; };

function place(layer, name, x, y) {
  const s = stamp(name);
  for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) {
    const id = (s.y + j) * COLS + s.x + i;
    if (x + i < W && y + j < H) layer.data[(y + j) * W + x + i] = 1 + id;
  }
  mark(x, y, s.w, s.h);
  return s;
}

// ---------- roads, square, lanes, pond
const cobbleRects = [
  [17, 9, 14, 3],    // castle courtyard
  [22, 9, 3, 29],    // north-south high street (runs out the south gate)
  [17, 15, 14, 10],  // town square
  [0, 19, 48, 3],    // east-west road
  [11, 15, 4, 4],    // town hall approach
  [33, 15, 3, 4],    // clan hall approach
  [31, 22, 14, 10],  // market square
];
const dirtRects = [
  [9, 22, 3, 14],    // lane down into the houses
  [2, 27, 19, 2],    // upper lane
  [2, 34, 19, 2],    // lower lane
];
const pondRects = [[25, 32, 6, 4], [26, 31, 4, 2]];
for (const m of [paintTerrain(paths, terrain('Cobble road'), cobbleRects), paintTerrain(paths, terrain('Dirt path'), dirtRects), paintTerrain(paths, terrain('Pond'), pondRects)])
  m.forEach((v, i) => { if (v) used[i] = 1; });

// plaza inlay around the fountain (plain plaza tiles, Decor layer)
const plazaIds = [8, 9];
for (let y = 17; y <= 23; y++) for (let x = 19; x <= 27; x++) decor.data[y * W + x] = 1 + plazaIds[(x + y) % 2];

// ---------- buildings
const objects = [];
let oid = 1;
const T = 32;
function addObj(o) { o.id = oid++; o.rotation = 0; o.visible = true; o.x *= T; o.y *= T; o.width = (o.width || 0) * T; o.height = (o.height || 0) * T; objects.push(o); return o; }
function building(name, x, y, label, action) {
  const s = place(bld, name, x, y);
  const doorX = s.w % 2 ? x + (s.w - 1) / 2 : x + s.w / 2 - 1;
  const dw = s.w % 2 ? 1 : 2;
  if (label) addObj({ name: label, type: 'place', x: doorX, y: y + s.h, width: dw, height: 1,
    properties: [{ name: 'action', type: 'string', value: action }, { name: 'text', type: 'string', value: `Enter ${label}` }] });
  return s;
}
building('Castle', 18, 1, 'Castle Reedhaven', 'castle');
building('Town Hall', 10, 9, 'Town Hall', 'townhall');
building('Clan Hall', 32, 10, 'Clan Hall', 'clanhall');
building('Inn', 3, 15, 'The Lantern Inn', 'inn');
building('Smithy', 38, 16, 'Smithy', 'smithy');
building('House (red roof)', 3, 24, 'The Mudlark', 'pub');
building('House (blue roof)', 13, 24);
building('House (green roof)', 17, 24);
building('Cottage (brown roof)', 3, 31);
building('House (red roof)', 13, 31);
building('House (green roof)', 17, 31);
mark(9, 22, 3, 14);

// market
const stalls = ['Market stall (red)', 'Market stall (blue)', 'Market stall (yellow)', 'Market stall (green)', 'Market stall (purple)', 'Market stall (red)'];
[[32, 23], [36, 23], [40, 23], [32, 27], [36, 27], [40, 27]].forEach(([x, y], i) => place(bld, stalls[i], x, y));
place(bld, 'Notice board', 43, 22);
addObj({ name: 'Market Board', type: 'place', x: 43, y: 24, width: 2, height: 1,
  properties: [{ name: 'action', type: 'string', value: 'market' }, { name: 'text', type: 'string', value: 'Read the Market Board' }] });
addObj({ name: 'Trader', type: 'place', x: 33, y: 25, width: 1, height: 1,
  properties: [{ name: 'action', type: 'string', value: 'shop' }, { name: 'text', type: 'string', value: 'Browse the stall' }] });

addObj({ name: 'Town Gate', type: 'place', x: 22, y: 37, width: 3, height: 1,
  properties: [{ name: 'action', type: 'string', value: 'exit' }, { name: 'text', type: 'string', value: 'Leave town' }] });

// square
place(bld, 'Fountain', 22, 19);  // centred in the 9x7 plaza (x 19-27, y 17-23)
for (const [x, y] of [[17, 15], [29, 15], [17, 23], [29, 23], [20, 11], [26, 11]]) place(decor, 'Lamp post', x, y - 1);
place(bld, 'Bench', 19, 23); place(bld, 'Bench', 26, 23);
place(bld, 'Well', 6, 29);
for (const [n, x, y] of [['Barrel', 8, 18], ['Barrel', 2, 18], ['Crate', 2, 17], ['Barrel', 42, 18], ['Crate', 43, 18],
  ['Crate', 31, 30], ['Barrel', 44, 30], ['Hay bale', 7, 26], ['Hay bale', 20, 33], ['Signpost', 25, 31], ['Torch', 31, 14], ['Torch', 37, 14]])
  if (free(x, y, 1, 1)) place(bld, n, x, y);

// meadow fence (encounter zone behind it)
for (let x = 34; x <= 46; x++) if (x !== 39 && x !== 40 && free(x, 32, 1, 1)) place(bld, 'Fence', x, 32);

// ---------- trees around the edge, bushes and flowers inside
const tryTree = (x, y, kind) => { if (free(x, y, 2, 3)) place(bld, kind, x, y); };
for (let x = 0; x < W; x += 2) { tryTree(x, 0, x % 4 ? 'Pine tree' : 'Oak tree'); }
for (let y = 3; y < H - 3; y += 3) { tryTree(0, y, 'Pine tree'); tryTree(W - 2, y, 'Oak tree'); }
for (let x = 0; x < W; x += 2) tryTree(x, H - 3, x % 4 ? 'Oak tree' : 'Pine tree');
for (const [x, y] of [[14, 3], [10, 5], [33, 4], [38, 6], [42, 9], [6, 9], [4, 4], [37, 1], [12, 0]]) tryTree(x, y, rnd() < .5 ? 'Oak tree' : 'Pine tree');
for (let i = 0; i < 40; i++) {
  const x = Math.floor(rnd() * W), y = Math.floor(rnd() * H);
  if (free(x, y, 1, 1)) { if (rnd() < .25) place(bld, rnd() < .7 ? 'Bush' : 'Rock', x, y); else { place(decor, rnd() < .5 ? 'Flowers' : 'Flowers 2', x, y); } }
}

// ---------- objects: spawn, NPCs, encounter zones
addObj({ name: 'Start', type: 'spawn', x: 23, y: 33, point: true });
const npc = (name, x, y, sprite, dialog) => addObj({ name, type: 'npc', x, y, width: 1, height: 1, properties: [
  { name: 'sprite', type: 'string', value: sprite }, { name: 'dialog', type: 'string', value: dialog }] });
npc('Captain Brann', 21, 11, 'dwarf', 'The castle gate stays shut to strangers. Prove yourself first.');
npc('Mayor Ilsa', 14, 16, 'elf', 'Welcome to Reedhaven! The Town Hall keeps the quest ledger.');
npc('Pell the Trader', 34, 25, 'human', 'Fresh goods from the river barges. Have a look!');
npc('Korga', 36, 16, 'orc', 'Want a clan? Talk to the hall steward inside.');
npc('Old Rust', 41, 20, 'automaton', 'Bring me bog iron and I will make it sing.');
npc('Wren', 8, 20, 'fae', 'The inn has warm beds and warmer gossip.');

addObj({ name: 'Reedhaven streets', type: 'encounter', x: 2, y: 3, width: 44, height: 29, properties: [
  { name: 'chance', type: 'float', value: 0 },
  { name: 'rareNpcs', type: 'string', value: 'wandering_bard:1, lost_cat:0.5' }] });
addObj({ name: 'Fenbrook Meadow', type: 'encounter', x: 34, y: 33, width: 12, height: 2, properties: [
  { name: 'chance', type: 'float', value: 15 },
  { name: 'monsters', type: 'string', value: 'sludgepup:50, reedskulk:35, mirebeetle:15' },
  { name: 'levelMin', type: 'int', value: 1 }, { name: 'levelMax', type: 'int', value: 3 },
  { name: 'rareNpcs', type: 'string', value: 'wandering_merchant:2' }] });

L('Objects').objects = objects;
json.nextobjectid = oid;

fs.mkdirSync(path.join(ROOT, 'client/maps'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'client/maps/reedhaven.json'), JSON.stringify(json));
console.log(`reedhaven.json ${W}x${H}, ${objects.length} objects`);
