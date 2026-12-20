// Hollowmere map engine.
//
// Maps are stored in the Tiled JSON format (https://doc.mapeditor.org/en/stable/reference/json-map-format/),
// so they can be made in our own editor (/editor/) or in the free Tiled editor.
// See docs/MAPS.md for the full description of layers, objects and properties.
//
// This file works in the browser (window.HMMap) and in Node (require), so the
// server can use the same rules for collision and encounters later.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HMMap = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FLIP_H = 0x80000000, FLIP_V = 0x40000000, FLIP_D = 0x20000000, FLIP_HEX = 0x10000000;
  const GID_MASK = ~(FLIP_H | FLIP_V | FLIP_D | FLIP_HEX) >>> 0;

  // ---------- properties ----------
  // Tiled stores properties as [{name, type, value}]. We also accept a plain object.
  function props(thing) {
    const out = {};
    const p = thing && thing.properties;
    if (Array.isArray(p)) for (const e of p) out[e.name] = e.value;
    else if (p && typeof p === 'object') Object.assign(out, p);
    return out;
  }
  function setProp(thing, name, value, type) {
    if (!Array.isArray(thing.properties)) thing.properties = [];
    const t = type || (typeof value === 'boolean' ? 'bool' : typeof value === 'number' ? (Number.isInteger(value) ? 'int' : 'float') : 'string');
    const e = thing.properties.find(p => p.name === name);
    if (value === undefined || value === null || value === '') {
      if (e) thing.properties.splice(thing.properties.indexOf(e), 1);
      return;
    }
    if (e) { e.value = value; e.type = t; } else thing.properties.push({ name, type: t, value });
  }

  // "gnarlboar:60, mirewisp:30" -> [{id:'gnarlboar', weight:60}, ...]
  function parseTable(str) {
    if (!str) return [];
    return String(str).split(/[,\n;]+/).map(s => s.trim()).filter(Boolean).map(s => {
      const m = s.match(/^([^:]+?)\s*(?::\s*([\d.]+))?$/);
      return m ? { id: m[1].trim(), weight: m[2] === undefined ? 1 : Number(m[2]) } : null;
    }).filter(e => e && e.id && e.weight > 0);
  }
  function formatTable(list) { return list.map(e => `${e.id}:${e.weight}`).join(', '); }

  // ---------- tileset helpers ----------
  function tilesetInfo(ts) {
    const p = props(ts);
    const solid = new Set(), tileProps = new Map();
    for (const t of ts.tiles || []) {
      const tp = props(t);
      tileProps.set(t.id, tp);
      if (tp.solid) solid.add(t.id);
    }
    let stamps = [], terrains = null;
    try { stamps = p.stamps ? JSON.parse(p.stamps) : []; } catch { stamps = []; }
    try { terrains = p.terrains ? JSON.parse(p.terrains) : null; } catch { terrains = null; }
    const columns = ts.columns || Math.max(1, Math.floor(((ts.imagewidth || 0) - 2 * (ts.margin || 0) + (ts.spacing || 0)) / (ts.tilewidth + (ts.spacing || 0))));
    return { solid, tileProps, stamps, terrains, columns };
  }

  // ---------- the map object ----------
  class TileMap {
    constructor(json) {
      this.json = json;
      this.width = json.width; this.height = json.height;
      this.tilewidth = json.tilewidth; this.tileheight = json.tileheight;
      this.properties = props(json);
      this.tilesets = (json.tilesets || []).slice().sort((a, b) => a.firstgid - b.firstgid);
      for (const ts of this.tilesets) ts._info = tilesetInfo(ts);
      this.refresh();
    }

    // Re-read layers (call after the layer list changes).
    refresh() {
      this.tileLayers = []; this.objectLayers = [];
      const walk = (layers, parentVisible) => {
        for (const l of layers || []) {
          const vis = parentVisible && l.visible !== false;
          if (l.type === 'group') walk(l.layers, vis);
          else if (l.type === 'tilelayer') this.tileLayers.push(l);
          else if (l.type === 'objectgroup') this.objectLayers.push(l);
        }
      };
      walk(this.json.layers, true);
    }

    layer(name) { return this.tileLayers.find(l => l.name === name) || this.objectLayers.find(l => l.name === name) || null; }

    // gid -> { ts, id, flipH, flipV } or null
    resolve(raw) {
      if (!raw) return null;
      const gid = (raw >>> 0) & GID_MASK;
      if (!gid) return null;
      let ts = null;
      for (const t of this.tilesets) { if (t.firstgid <= gid) ts = t; else break; }
      if (!ts) return null;
      return { ts, id: gid - ts.firstgid, flipH: !!(raw & FLIP_H), flipV: !!(raw & FLIP_V) };
    }

    gidAt(layer, x, y) {
      if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
      return layer.data[y * layer.width + x] || 0;
    }

    tileProps(raw) {
      const r = this.resolve(raw);
      return r ? (r.ts._info.tileProps.get(r.id) || {}) : {};
    }

    // ---------- collision ----------
    // A tile blocks movement when:
    //  - any visible tile layer has a tile there with the property solid=true, or
    //  - a layer named "Collision" (or with property collision=true) has any tile there.
    // A tile with property solid=false on a layer marked "passable" never blocks.
    isSolid(x, y) {
      if (x < 0 || y < 0 || x >= this.width || y >= this.height) return true;
      for (const l of this.tileLayers) {
        const lp = props(l);
        const raw = this.gidAt(l, x, y);
        if (!raw) continue;
        if (l.name === 'Collision' || lp.collision) return true;
        if (l.visible === false) continue;
        if (lp.passable) continue;
        const r = this.resolve(raw);
        if (r && r.ts._info.solid.has(r.id)) return true;
      }
      for (const n of this.npcs()) if (n.tx === x && n.ty === y) return true;
      return false;
    }

    // ---------- objects ----------
    objects(type) {
      const out = [];
      for (const l of this.objectLayers) for (const o of l.objects || []) {
        const t = (o.type || o.class || '').toLowerCase();
        if (!type || t === type) out.push(o);
      }
      return out;
    }
    // Which tiles an object covers. Point objects cover the tile they sit in.
    objectTiles(o) {
      const tw = this.tilewidth, th = this.tileheight;
      if (o.point || (!o.width && !o.height)) {
        const x = Math.floor(o.x / tw), y = Math.floor(o.y / th);
        return { x, y, w: 1, h: 1 };
      }
      const x = Math.floor(o.x / tw), y = Math.floor(o.y / th);
      const x2 = Math.ceil((o.x + o.width) / tw), y2 = Math.ceil((o.y + o.height) / th);
      return { x, y, w: Math.max(1, x2 - x), h: Math.max(1, y2 - y) };
    }
    objectsAt(x, y, type) {
      return this.objects(type).filter(o => {
        const r = this.objectTiles(o);
        return x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
      });
    }
    spawn() {
      const s = this.objects('spawn')[0];
      if (!s) return { x: Math.floor(this.width / 2), y: Math.floor(this.height / 2) };
      const r = this.objectTiles(s);
      return { x: r.x, y: r.y };
    }
    npcs() {
      return this.objects('npc').map(o => {
        const r = this.objectTiles(o), p = props(o);
        return { obj: o, tx: r.x, ty: r.y, name: o.name || p.name || 'Someone', sprite: p.sprite || 'human',
          dialog: p.dialog || '', npcId: p.npcId || '', facing: p.facing || 'right' };
      });
    }
    placeAt(x, y) {
      const o = this.objectsAt(x, y, 'place')[0];
      if (!o) return null;
      const p = props(o);
      return { obj: o, name: o.name || p.label || 'Somewhere', action: p.action || '', text: p.text || '' };
    }

    // ---------- encounters ----------
    // An "encounter" object (a rectangle of tiles) sets what can happen when a
    // player steps onto one of its tiles. Properties:
    //   chance    % chance per step that a monster appears (0-100)
    //   monsters  weighted list "gnarlboar:60, mirewisp:40"
    //   levelMin, levelMax   monster level range
    //   rareNpcs  "wandering_merchant:2, lost_child:0.5"  (% chance each, per step)
    // If several zones overlap, the one listed last (drawn on top) wins.
    encounterAt(x, y) {
      const zones = this.objectsAt(x, y, 'encounter');
      if (!zones.length) return null;
      const o = zones[zones.length - 1], p = props(o);
      return {
        obj: o, name: o.name || 'Encounter zone',
        chance: Math.max(0, Math.min(100, Number(p.chance) || 0)),
        monsters: parseTable(p.monsters),
        levelMin: Number(p.levelMin) || 1,
        levelMax: Math.max(Number(p.levelMin) || 1, Number(p.levelMax) || Number(p.levelMin) || 1),
        rareNpcs: parseTable(p.rareNpcs),
      };
    }

    // Roll what happens after a player lands on (x, y). rng() returns 0..1.
    rollStep(x, y, rng = Math.random) {
      const z = this.encounterAt(x, y);
      if (!z) return null;
      for (const n of z.rareNpcs) {
        if (rng() * 100 < n.weight) return { kind: 'npc', npc: n.id, zone: z.name };
      }
      if (z.monsters.length && rng() * 100 < z.chance) {
        const total = z.monsters.reduce((s, m) => s + m.weight, 0);
        let r = rng() * total, pick = z.monsters[z.monsters.length - 1];
        for (const m of z.monsters) { if ((r -= m.weight) < 0) { pick = m; break; } }
        const level = z.levelMin + Math.floor(rng() * (z.levelMax - z.levelMin + 1));
        return { kind: 'monster', monster: pick.id, level, zone: z.name };
      }
      return null;
    }

    // ---------- path finding (for tap-to-walk) ----------
    findPath(sx, sy, tx, ty, maxNodes = 4000) {
      if (sx === tx && sy === ty) return [];
      const key = (x, y) => y * this.width + x;
      const prev = new Map([[key(sx, sy), -1]]);
      const q = [[sx, sy]];
      let found = false, n = 0;
      while (q.length && n++ < maxNodes) {
        const [x, y] = q.shift();
        if (x === tx && y === ty) { found = true; break; }
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx, ny = y + dy, k = key(nx, ny);
          if (prev.has(k) || this.isSolid(nx, ny)) continue;
          prev.set(k, key(x, y)); q.push([nx, ny]);
        }
      }
      if (!found) return null;
      const path = [];
      let k = key(tx, ty);
      while (k !== key(sx, sy)) { path.unshift({ x: k % this.width, y: Math.floor(k / this.width) }); k = prev.get(k); }
      return path;
    }

    // ---------- drawing (browser only) ----------
    // Draw one tile layer for tiles x0..x1, y0..y1 (inclusive) at the given offset/scale.
    drawLayer(ctx, layer, x0, y0, x1, y1, ox = 0, oy = 0, scale = 1) {
      const tw = this.tilewidth, th = this.tileheight;
      x0 = Math.max(0, x0); y0 = Math.max(0, y0);
      x1 = Math.min(this.width - 1, x1); y1 = Math.min(this.height - 1, y1);
      const alpha = layer.opacity == null ? 1 : layer.opacity;
      if (alpha !== 1) ctx.globalAlpha = alpha;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const raw = layer.data[y * layer.width + x];
          if (!raw) continue;
          this.drawTile(ctx, raw, ox + x * tw * scale, oy + (y + 1) * th * scale, scale);
        }
      }
      if (alpha !== 1) ctx.globalAlpha = 1;
    }

    // Draw tile `raw` with its bottom-left corner at (dx, dyBottom). Positions are
    // rounded so neighbouring tiles never leave hairline gaps at odd zoom levels.
    drawTile(ctx, raw, dx, dyBottom, scale = 1) {
      const r = this.resolve(raw);
      if (!r || !r.ts._img) return;
      const ts = r.ts, info = ts._info;
      const m = ts.margin || 0, sp = ts.spacing || 0;
      const sx = m + (r.id % info.columns) * (ts.tilewidth + sp);
      const sy = m + Math.floor(r.id / info.columns) * (ts.tileheight + sp);
      // the tiny nudge keeps float error from rounding a shared edge two ways (a 1px seam at fractional zoom)
      const R = v => Math.round(v + 1e-6);
      const x0 = R(dx), x1 = R(dx + ts.tilewidth * scale);
      const y1 = R(dyBottom), y0 = R(dyBottom - ts.tileheight * scale);
      const w = x1 - x0, h = y1 - y0;
      if (r.flipH || r.flipV) {
        ctx.save();
        ctx.translate(x0 + (r.flipH ? w : 0), y0 + (r.flipV ? h : 0));
        ctx.scale(r.flipH ? -1 : 1, r.flipV ? -1 : 1);
        ctx.drawImage(ts._img, sx, sy, ts.tilewidth, ts.tileheight, 0, 0, w, h);
        ctx.restore();
      } else {
        ctx.drawImage(ts._img, sx, sy, ts.tilewidth, ts.tileheight, x0, y0, w, h);
      }
    }

    // Is this layer drawn above the characters? (name "Overhead"/"Above", or property overhead=true)
    static isOverhead(layer) {
      return /^(overhead|above|roof)/i.test(layer.name || '') || !!props(layer).overhead;
    }

    // Plain JSON for saving (drops our private _ fields).
    toJSON() {
      return JSON.parse(JSON.stringify(this.json, (k, v) => (k.startsWith('_') ? undefined : v)));
    }
  }

  // ---------- auto-terrain (paths, roads, ponds) ----------
  // A terrain set lists 13 tile ids: tl t tr l c r bl b br (outer edges) and
  // itl itr ibl ibr (inner corners). Given which cells have the terrain, pick
  // the right tile for each so edges blend into the grass.
  function terrainTileFor(has, x, y, tiles) {
    const N = has(x, y - 1), S = has(x, y + 1), W = has(x - 1, y), E = has(x + 1, y);
    if (!N && !W) return tiles.tl;
    if (!N && !E) return tiles.tr;
    if (!S && !W) return tiles.bl;
    if (!S && !E) return tiles.br;
    if (!N) return tiles.t;
    if (!S) return tiles.b;
    if (!W) return tiles.l;
    if (!E) return tiles.r;
    if (!has(x - 1, y - 1)) return tiles.itl;
    if (!has(x + 1, y - 1)) return tiles.itr;
    if (!has(x - 1, y + 1)) return tiles.ibl;
    if (!has(x + 1, y + 1)) return tiles.ibr;
    return tiles.c;
  }
  function terrainTileIds(set) { return new Set(Object.values(set.tiles)); }

  // ---------- loading (browser) ----------
  function loadImage(src) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img);
      img.onerror = () => rej(new Error('Could not load image ' + src));
      img.src = src;
    });
  }
  function resolveUrl(base, rel) {
    if (/^(data:|blob:|https?:)/.test(rel)) return rel;
    return new URL(rel, new URL(base, location.href)).href;
  }

  // Fetch external tilesets ("source") and every tileset image.
  async function prepare(json, baseUrl) {
    for (let i = 0; i < (json.tilesets || []).length; i++) {
      const ref = json.tilesets[i];
      if (ref.source && !ref.image) {
        const url = resolveUrl(baseUrl, ref.source);
        const ts = await (await fetch(url)).json();
        json.tilesets[i] = Object.assign({}, ts, { firstgid: ref.firstgid, source: ref.source, imageurl: resolveUrl(url, ts.image) });
      }
    }
    const map = new TileMap(json);
    await Promise.all(map.tilesets.map(async ts => {
      const src = ts.imagedata || ts.imageurl || resolveUrl(ts._base || baseUrl, ts.image);
      ts._img = await loadImage(src);
    }));
    return map;
  }
  async function load(url) {
    const json = await (await fetch(url)).json();
    return prepare(json, url);
  }

  function emptyMap(w, h, tw = 32, th = 32) {
    const layer = (id, name) => ({ id, name, type: 'tilelayer', width: w, height: h, x: 0, y: 0, opacity: 1, visible: true, data: new Array(w * h).fill(0) });
    return {
      type: 'map', version: '1.10', tiledversion: '1.10.2', orientation: 'orthogonal', renderorder: 'right-down',
      width: w, height: h, tilewidth: tw, tileheight: th, infinite: false,
      nextlayerid: 8, nextobjectid: 1,
      layers: [
        layer(1, 'Ground'), layer(2, 'Paths'), layer(3, 'Decor'), layer(4, 'Buildings'), layer(5, 'Overhead'),
        { id: 6, name: 'Collision', type: 'tilelayer', width: w, height: h, x: 0, y: 0, opacity: 0.5, visible: false, data: new Array(w * h).fill(0) },
        { id: 7, name: 'Objects', type: 'objectgroup', draworder: 'topdown', opacity: 1, visible: true, x: 0, y: 0, objects: [] },
      ],
      tilesets: [], properties: [],
    };
  }

  return { TileMap, load, prepare, emptyMap, props, setProp, parseTable, formatTable,
    terrainTileFor, terrainTileIds, tilesetInfo, FLIP_H, FLIP_V, GID_MASK };
});
