// Small helpers for map build scripts (tools/maps/build_*.js).
// A build script blocks out a map from the town tileset: grass, then roads,
// squares and water as terrain rects, then building stamps, props, NPCs, doors
// and spawn zones. After it runs, tools/art/paint_ground.py paints the ground
// as one organic picture. Open the result in the editor (/editor/) to hand-edit.
'use strict';
const fs = require('fs');
const path = require('path');
const HM = require('../../client/engine/tilemap.js');

const ROOT = path.join(__dirname, '..', '..');
const T = 32;

function createMap({ id, name, width: W, height: H, music = 'town', seed = 11, props = {} }) {
  const tsj = JSON.parse(fs.readFileSync(path.join(ROOT, 'client/tiles/town.tsj'), 'utf8'));
  const info = HM.tilesetInfo(tsj);
  const COLS = tsj.columns;
  const json = HM.emptyMap(W, H, T, T);
  json.tilesets = [{ firstgid: 1, source: '../tiles/town.tsj' }];
  json.properties = [{ name: 'name', type: 'string', value: name }, { name: 'music', type: 'string', value: music }];
  for (const [k, v] of Object.entries(props))
    json.properties.push({ name: k, type: typeof v === 'number' ? (Number.isInteger(v) ? 'int' : 'float') : 'string', value: v });
  const L = n => json.layers.find(l => l.name === n);
  const ground = L('Ground'), paths = L('Paths'), decor = L('Decor'), bld = L('Buildings');
  let s = seed >>> 0;   // mulberry32: small, fast, well mixed
  const rnd = () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  for (let i = 0; i < W * H; i++) { const r = rnd(); ground.data[i] = 1 + (r < .55 ? 0 : r < .75 ? 1 : r < .9 ? 2 : 3); }

  const used = new Uint8Array(W * H);
  const inb = (x, y) => x >= 0 && y >= 0 && x < W && y < H;
  const free = (x, y, w = 1, h = 1) => {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (!inb(xx, yy) || used[yy * W + xx]) return false;
    return true;
  };
  const mark = (x, y, w = 1, h = 1) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (inb(xx, yy)) used[yy * W + xx] = 1; };
  const stamp = n => { const st = info.stamps.find(q => q.name === n); if (!st) throw new Error('No stamp ' + n); return st; };

  // terrain masks are collected, then painted once so overlapping rects merge
  const masks = new Map();
  function terrain(setName, rects) {
    if (!masks.has(setName)) masks.set(setName, new Uint8Array(W * H));
    const m = masks.get(setName);
    for (const [x, y, w, h] of rects) for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (inb(xx, yy)) m[yy * W + xx] = 1;
  }
  // paint order: later sets win (so piers over water, plaza over cobble)
  function paintTerrains(order) {
    for (const setName of order) {
      const m = masks.get(setName); if (!m) continue;
      const set = info.terrains.sets.find(q => q.name === setName);
      const has = (x, y) => m[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))] === 1;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++)
        if (m[y * W + x]) { paths.data[y * W + x] = 1 + HM.terrainTileFor(has, x, y, set.tiles); used[y * W + x] = 1; }
    }
  }
  function place(layer, n, x, y) {
    const st = stamp(n);
    for (let j = 0; j < st.h; j++) for (let i = 0; i < st.w; i++)
      if (inb(x + i, y + j)) layer.data[(y + j) * W + x + i] = 1 + (st.y + j) * COLS + st.x + i;
    mark(x, y, st.w, st.h);
    return st;
  }
  const objects = [];
  let oid = 1;
  const P = (k, v) => ({ name: k, type: typeof v === 'number' ? (Number.isInteger(v) ? 'int' : 'float') : 'string', value: v });
  function obj(o) {
    o.id = oid++; o.rotation = 0; o.visible = true; o.x *= T; o.y *= T; o.width = (o.width || 0) * T; o.height = (o.height || 0) * T;
    if (o.props) { o.properties = Object.entries(o.props).map(([k, v]) => P(k, v)); delete o.props; }
    objects.push(o); return o;
  }
  // a building stamp with a door ("place") under its middle; extra = more door properties (shop id, target...)
  function building(n, x, y, label, action, extra = {}) {
    const st = place(bld, n, x, y);
    const doorX = st.w % 2 ? x + (st.w - 1) / 2 : x + st.w / 2 - 1;
    if (label) obj({ name: label, type: 'place', x: doorX, y: y + st.h, width: st.w % 2 ? 1 : 2, height: 1,
      props: { action, text: extra.text || `Enter ${label}`, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== 'text')) } });
    return st;
  }
  const npc = (n, x, y, sprite, dialog) => obj({ name: n, type: 'npc', x, y, width: 1, height: 1, props: { sprite, dialog } });
  const door = (n, x, y, w, h, action, text, extra = {}) => obj({ name: n, type: 'place', x, y, width: w, height: h, props: { action, text, ...extra } });
  const encounter = (n, x, y, w, h, props) => obj({ name: n, type: 'encounter', x, y, width: w, height: h, props });
  const spawn = (n, x, y) => obj({ name: n, type: 'spawn', x, y, point: true });
  const tryPlace = (layer, n, x, y) => { const st = stamp(n); if (free(x, y, st.w, st.h)) { place(layer, n, x, y); return true; } return false; };

  // walls drawn with non-solid tiles (city walls, gates) say where they block here
  const collision = L('Collision');
  const block = (x, y, w = 1, h = 1) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (inb(xx, yy)) collision.data[yy * W + xx] = 1; };
  const unblock = (x, y, w = 1, h = 1) => { for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) if (inb(xx, yy)) collision.data[yy * W + xx] = 0; };
  const stampSize = n => { const st = stamp(n); return { w: st.w, h: st.h }; };

  function save() {
    L('Objects').objects = objects;
    json.nextobjectid = oid;
    fs.writeFileSync(path.join(ROOT, `client/maps/${id}.json`), JSON.stringify(json));
    console.log(`${id}.json ${W}x${H}, ${objects.length} objects`);
  }
  return { W, H, json, L, ground, paths, decor, bld, rnd, free, mark, terrain, paintTerrains, place, tryPlace, building, npc, door, encounter, spawn, obj, save, block, unblock, stampSize, inb };
}

module.exports = { createMap, ROOT, T };
