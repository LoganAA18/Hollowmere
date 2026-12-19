// Hollowmere map editor. Plain JS, no build step.
// Maps are saved in the Tiled JSON format; see docs/MAPS.md.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const view = $('view'), vctx = view.getContext('2d');
  const pal = $('palette'), pctx = pal.getContext('2d');
  const AUTOSAVE = 'hm.editor.autosave';

  // ---------- small DOM helper ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  }

  // ---------- state ----------
  const E = {
    map: null,                // HMMap.TileMap
    layer: 0,                 // index into map.json.layers
    tool: 'brush',
    ts: 0,                    // selected tileset index
    brush: null,              // { w, h, gids: [] }
    palSel: null,             // { c, r, w, h } in the palette
    terrain: null,            // { tsIndex, set }
    zoom: 1, camX: 0, camY: 0,
    hover: null,              // tile under the cursor
    selected: null,           // selected object
    undo: [], redo: [],
    catalog: { monsters: [], rareNpcs: [], sprites: [], actions: [] },
    dirty: true,
  };
  const sprites = {};
  function sprite(name) {
    if (!sprites[name]) { const i = new Image(); i.onload = redraw; i.src = `../sprites/map/${name}.png`; sprites[name] = i; }
    return sprites[name];
  }

  // ---------- helpers ----------
  const J = () => E.map.json;
  const curLayer = () => J().layers[E.layer];
  const isTiles = l => l && l.type === 'tilelayer';
  const T = () => E.map.tilewidth;
  const P = HMMap.props;
  function status(msg) { $('status').textContent = msg; }
  function redraw() { E.dirty = true; }
  function toast(msg) { status(msg); }

  function objLayer() {
    const l = curLayer();
    if (l && l.type === 'objectgroup') return l;
    let o = J().layers.find(x => x.type === 'objectgroup');
    if (!o) {
      o = { id: J().nextlayerid++, name: 'Objects', type: 'objectgroup', draworder: 'topdown', opacity: 1, visible: true, x: 0, y: 0, objects: [] };
      J().layers.push(o); E.map.refresh(); renderLayers();
    }
    return o;
  }

  // Each tileset gets a list of which tiles are blank, so stamps skip empty cells.
  function scanTileset(ts) {
    const info = ts._info, img = ts._img;
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
    const data = x.getImageData(0, 0, c.width, c.height).data;
    const blank = new Set();
    const count = ts.tilecount || info.columns * Math.floor(c.height / ts.tileheight);
    for (let id = 0; id < count; id++) {
      const sx = (ts.margin || 0) + (id % info.columns) * (ts.tilewidth + (ts.spacing || 0));
      const sy = (ts.margin || 0) + Math.floor(id / info.columns) * (ts.tileheight + (ts.spacing || 0));
      let any = false;
      for (let yy = 0; yy < ts.tileheight && !any; yy += 2) for (let xx = 0; xx < ts.tilewidth; xx += 2) {
        if (data[((sy + yy) * c.width + sx + xx) * 4 + 3] > 10) { any = true; break; }
      }
      if (!any) blank.add(id);
    }
    ts._blank = blank;
    ts.tilecount = count;
  }

  // ---------- undo ----------
  function snapshot() {
    const j = J();
    return JSON.stringify({ width: j.width, height: j.height, layers: j.layers, properties: j.properties,
      nextobjectid: j.nextobjectid, nextlayerid: j.nextlayerid,
      ts: j.tilesets.map(t => ({ properties: t.properties, tiles: t.tiles })) });
  }
  function restore(s) {
    const d = JSON.parse(s), j = J();
    Object.assign(j, { width: d.width, height: d.height, layers: d.layers, properties: d.properties, nextobjectid: d.nextobjectid, nextlayerid: d.nextlayerid });
    d.ts.forEach((t, i) => { if (j.tilesets[i]) { j.tilesets[i].properties = t.properties; j.tilesets[i].tiles = t.tiles; j.tilesets[i]._info = HMMap.tilesetInfo(j.tilesets[i]); } });
    E.map.width = j.width; E.map.height = j.height; E.map.refresh();
    E.layer = Math.min(E.layer, j.layers.length - 1); E.selected = null;
    renderAll();
  }
  function checkpoint() { E.undo.push(snapshot()); if (E.undo.length > 150) E.undo.shift(); E.redo = []; }
  function undo() { if (!E.undo.length) return; E.redo.push(snapshot()); restore(E.undo.pop()); changed(); }
  function redo() { if (!E.redo.length) return; E.undo.push(snapshot()); restore(E.redo.pop()); changed(); }

  // ---------- saving ----------
  // Browser copy keeps everything needed to reopen the map (resolved tileset + image location).
  function storageJSON() { return E.map.toJSON(); }
  // File copy: tilesets loaded from a .tsj stay as a reference, like Tiled does.
  function exportJSON() {
    const j = E.map.toJSON();
    j.tilesets = j.tilesets.map(t => {
      if (t.source) return { firstgid: t.firstgid, source: t.source };
      const c = { ...t }; delete c.imageurl; return c;
    });
    return j;
  }
  let saveTimer = 0;
  function changed() {
    redraw();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(AUTOSAVE, JSON.stringify(storageJSON())); }
      catch { status('Could not save in this browser (too big). Use File → Download map.'); }
    }, 400);
  }
  function download(name, text, type = 'application/json') {
    const blob = text instanceof Blob ? text : new Blob([text], { type });
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const fileName = () => (P(J()).name || 'map').toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'map';

  // ---------- open ----------
  async function openJSON(json, base) {
    const m = await HMMap.prepare(json, base);
    E.map = m;
    for (const ts of m.tilesets) scanTileset(ts);
    E.layer = Math.max(0, m.json.layers.findIndex(l => l.name === 'Buildings'));
    if (E.layer < 0 || !m.json.layers[E.layer]) E.layer = 0;
    E.ts = 0; E.selected = null; E.undo = []; E.redo = []; E.brush = null; E.palSel = null;
    fit();
    renderAll();
    changed();
  }
  async function openUrl(url) {
    const json = await (await fetch(url)).json();
    await openJSON(json, new URL(url, location.href).href);
  }
  function fit() {
    const r = view.getBoundingClientRect();
    const mw = E.map.width * T(), mh = E.map.height * T();
    E.zoom = Math.max(.25, Math.min(2, Math.min(r.width / mw, r.height / mh) * .95));
    E.camX = (mw * E.zoom - r.width) / 2; E.camY = (mh * E.zoom - r.height) / 2;
    $('zoomLabel').textContent = Math.round(E.zoom * 100) + '%';
  }

  // ---------- drawing the map ----------
  function resizeCanvas() {
    const r = view.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    view.width = Math.round(r.width * dpr); view.height = Math.round(r.height * dpr);
    redraw();
  }
  const ZONE_COLORS = ['#c0574b', '#c9a45c', '#6f8a74', '#4f7aa3', '#8357a8'];

  function draw() {
    if (!E.map) return;
    const dpr = devicePixelRatio || 1, z = E.zoom * dpr, t = T();
    const W = view.width, Hh = view.height;
    const ox = -E.camX * dpr, oy = -E.camY * dpr;
    vctx.imageSmoothingEnabled = false;
    vctx.fillStyle = '#11100e'; vctx.fillRect(0, 0, W, Hh);
    vctx.fillStyle = '#1e1c19'; vctx.fillRect(ox, oy, E.map.width * t * z, E.map.height * t * z);
    const x0 = Math.floor(-ox / z / t) - 1, y0 = Math.floor(-oy / z / t) - 1;
    const x1 = x0 + Math.ceil(W / z / t) + 2, y1 = y0 + Math.ceil(Hh / z / t) + 6;
    const showSolid = $('optSolid').checked;
    J().layers.forEach((l, i) => {
      if (l.visible === false && !(l.name === 'Collision' && showSolid)) return;
      if (l.type === 'tilelayer') {
        if (l.name === 'Collision' || P(l).collision) {
          vctx.fillStyle = 'rgba(220,60,50,.45)';
          for (let y = Math.max(0, y0); y <= Math.min(E.map.height - 1, y1); y++)
            for (let x = Math.max(0, x0); x <= Math.min(E.map.width - 1, x1); x++)
              if (l.data[y * l.width + x]) vctx.fillRect(ox + x * t * z, oy + y * t * z, t * z, t * z);
          return;
        }
        E.map.drawLayer(vctx, l, x0, y0, x1, y1, ox, oy, z);
      } else if (l.type === 'objectgroup') drawObjects(l, ox, oy, z, i === E.layer);
    });
    if (showSolid) {
      vctx.fillStyle = 'rgba(220,60,50,.35)';
      for (let y = Math.max(0, y0); y <= Math.min(E.map.height - 1, y1); y++)
        for (let x = Math.max(0, x0); x <= Math.min(E.map.width - 1, x1); x++)
          if (E.map.isSolid(x, y)) vctx.fillRect(ox + x * t * z + 1, oy + y * t * z + 1, t * z - 2, t * z - 2);
    }
    if ($('optGrid').checked && z * t >= 8) {
      vctx.strokeStyle = 'rgba(255,255,255,.08)'; vctx.lineWidth = 1;
      vctx.beginPath();
      for (let x = Math.max(0, x0); x <= Math.min(E.map.width, x1); x++) { const px = Math.round(ox + x * t * z) + .5; vctx.moveTo(px, oy); vctx.lineTo(px, oy + E.map.height * t * z); }
      for (let y = Math.max(0, y0); y <= Math.min(E.map.height, y1); y++) { const py = Math.round(oy + y * t * z) + .5; vctx.moveTo(ox, py); vctx.lineTo(ox + E.map.width * t * z, py); }
      vctx.stroke();
    }
    vctx.strokeStyle = 'rgba(201,164,92,.6)'; vctx.strokeRect(ox, oy, E.map.width * t * z, E.map.height * t * z);
    drawGhost(ox, oy, z);
  }

  function drawObjects(layer, ox, oy, z, active) {
    const t = T();
    const showZones = $('optZones').checked;
    for (const o of layer.objects || []) {
      const type = (o.type || o.class || '').toLowerCase();
      const r = E.map.objectTiles(o);
      const x = ox + r.x * t * z, y = oy + r.y * t * z, w = r.w * t * z, hh = r.h * t * z;
      const sel = o === E.selected;
      if (type === 'encounter') {
        if (!showZones && !sel) continue;
        const col = ZONE_COLORS[o.id % ZONE_COLORS.length];
        const chance = Number(P(o).chance) || 0;
        vctx.fillStyle = col + (chance ? '40' : '1c'); vctx.fillRect(x, y, w, hh);
        vctx.setLineDash([6, 4]); vctx.strokeStyle = col; vctx.lineWidth = sel ? 3 : 1.5; vctx.strokeRect(x + 1, y + 1, w - 2, hh - 2); vctx.setLineDash([]);
        tag(`⚔ ${o.name || 'Zone'} · ${chance}%`, x + 4, y + 4, col);
      } else if (type === 'place') {
        vctx.fillStyle = 'rgba(201,164,92,.25)'; vctx.fillRect(x, y, w, hh);
        vctx.strokeStyle = '#e2c47e'; vctx.lineWidth = sel ? 3 : 1.5; vctx.strokeRect(x + 1, y + 1, w - 2, hh - 2);
        tag(`⌂ ${o.name || 'Door'}`, x + 2, y + hh + 2, '#c9a45c');
      } else if (type === 'npc') {
        const img = sprite(P(o).sprite || 'human');
        if (img.complete && img.naturalWidth) {
          const sw = img.naturalWidth * z, sh = img.naturalHeight * z;
          vctx.save();
          vctx.translate(Math.round(x + w / 2), Math.round(y + hh));
          if (P(o).facing === 'left') vctx.scale(-1, 1);
          vctx.drawImage(img, -sw / 2, -sh, sw, sh);
          vctx.restore();
        }
        if (sel) { vctx.strokeStyle = '#e2c47e'; vctx.lineWidth = 3; vctx.strokeRect(x, y, w, hh); }
        tag(`☺ ${o.name || 'NPC'}`, x, y + hh + 2, '#4f7aa3');
      } else if (type === 'spawn') {
        vctx.fillStyle = '#6f8a74'; vctx.beginPath(); vctx.arc(x + t * z / 2, y + t * z / 2, t * z / 3, 0, 7); vctx.fill();
        vctx.fillStyle = '#fff'; vctx.font = `${Math.max(10, 14 * z)}px system-ui`; vctx.textAlign = 'center'; vctx.textBaseline = 'middle';
        vctx.fillText('⚑', x + t * z / 2, y + t * z / 2); vctx.textAlign = 'left'; vctx.textBaseline = 'alphabetic';
        if (sel) { vctx.strokeStyle = '#e2c47e'; vctx.lineWidth = 3; vctx.strokeRect(x, y, t * z, t * z); }
      } else {
        vctx.strokeStyle = active ? '#ece4d4' : '#a89f8d'; vctx.lineWidth = sel ? 3 : 1; vctx.strokeRect(x, y, w, hh);
        tag(o.name || type || 'object', x + 2, y + 2, '#433f37');
      }
    }
  }
  function tag(text, x, y, col) {
    const dpr = devicePixelRatio || 1;
    vctx.font = `${12 * dpr}px system-ui`; vctx.textBaseline = 'top';
    const w = vctx.measureText(text).width + 8 * dpr;
    vctx.fillStyle = 'rgba(17,16,14,.85)'; vctx.fillRect(x, y, w, 17 * dpr);
    vctx.fillStyle = col; vctx.fillRect(x, y, 3 * dpr, 17 * dpr);
    vctx.fillStyle = '#ece4d4'; vctx.fillText(text, x + 5 * dpr, y + 2 * dpr);
    vctx.textBaseline = 'alphabetic';
  }

  function drawGhost(ox, oy, z) {
    const hv = E.hover, t = T();
    if (!hv) return;
    if (E.drag && E.drag.rect) {
      const r = normRect(E.drag.start, hv);
      vctx.fillStyle = 'rgba(201,164,92,.25)'; vctx.fillRect(ox + r.x * t * z, oy + r.y * t * z, r.w * t * z, r.h * t * z);
      vctx.strokeStyle = '#e2c47e'; vctx.lineWidth = 2; vctx.strokeRect(ox + r.x * t * z, oy + r.y * t * z, r.w * t * z, r.h * t * z);
      return;
    }
    if (E.tool === 'brush' && E.brush && isTiles(curLayer())) {
      vctx.globalAlpha = .6;
      for (let j = 0; j < E.brush.h; j++) for (let i = 0; i < E.brush.w; i++) {
        const g = E.brush.gids[j * E.brush.w + i];
        if (g) E.map.drawTile(vctx, g, ox + (hv.x + i) * t * z, oy + (hv.y + j + 1) * t * z, z);
      }
      vctx.globalAlpha = 1;
      vctx.strokeStyle = '#e2c47e'; vctx.lineWidth = 1; vctx.strokeRect(ox + hv.x * t * z, oy + hv.y * t * z, E.brush.w * t * z, E.brush.h * t * z);
    } else {
      const n = E.tool === 'terrain' ? 2 : 1;
      vctx.strokeStyle = E.tool === 'erase' ? '#c0574b' : '#e2c47e'; vctx.lineWidth = 2;
      vctx.strokeRect(ox + hv.x * t * z, oy + hv.y * t * z, n * t * z, n * t * z);
    }
  }

  function loop() { if (E.dirty) { E.dirty = false; draw(); } requestAnimationFrame(loop); }

  // ---------- palette ----------
  const PZ = 1;  // palette zoom
  function curTs() { return E.map && E.map.tilesets[E.ts]; }
  function drawPalette() {
    const ts = curTs();
    if (!ts) { pal.width = 240; pal.height = 40; pctx.clearRect(0, 0, 240, 40); return; }
    const img = ts._img, info = ts._info;
    pal.width = img.naturalWidth * PZ; pal.height = img.naturalHeight * PZ;
    pal.style.width = (img.naturalWidth * PZ / 2 * (pal.width > 260 * 2 ? 1 : 2)) + 'px';
    pctx.imageSmoothingEnabled = false;
    pctx.clearRect(0, 0, pal.width, pal.height);
    pctx.drawImage(img, 0, 0, pal.width, pal.height);
    const tw = ts.tilewidth * PZ, th = ts.tileheight * PZ;
    pctx.strokeStyle = 'rgba(255,255,255,.07)';
    for (let x = 0; x <= info.columns; x++) { pctx.beginPath(); pctx.moveTo(x * tw + .5, 0); pctx.lineTo(x * tw + .5, pal.height); pctx.stroke(); }
    for (let y = 0; y <= pal.height / th; y++) { pctx.beginPath(); pctx.moveTo(0, y * th + .5); pctx.lineTo(pal.width, y * th + .5); pctx.stroke(); }
    if ($('optSolidEdit').checked) {
      pctx.fillStyle = 'rgba(220,60,50,.45)';
      for (const id of info.solid) pctx.fillRect((id % info.columns) * tw, Math.floor(id / info.columns) * th, tw, th);
    }
    if (E.palSel) {
      const s = E.palSel;
      pctx.strokeStyle = '#ffe9a8'; pctx.lineWidth = 3;
      pctx.strokeRect(s.c * tw + 1.5, s.r * th + 1.5, s.w * tw - 3, s.h * th - 3);
    }
  }
  function palCell(e) {
    const ts = curTs(), r = pal.getBoundingClientRect();
    const x = (e.clientX - r.left) * pal.width / r.width, y = (e.clientY - r.top) * pal.height / r.height;
    return { c: Math.max(0, Math.min(ts._info.columns - 1, Math.floor(x / (ts.tilewidth * PZ)))), r: Math.max(0, Math.floor(y / (ts.tileheight * PZ))) };
  }
  let palDrag = null;
  pal.addEventListener('pointerdown', e => {
    const ts = curTs(); if (!ts) return;
    const c = palCell(e);
    if ($('optSolidEdit').checked) {
      checkpoint();
      const id = c.r * ts._info.columns + c.c;
      toggleSolid(ts, id);
      drawPalette(); changed(); return;
    }
    palDrag = c; pal.setPointerCapture(e.pointerId);
    setPalSel(c, c);
  });
  pal.addEventListener('pointermove', e => { if (palDrag) setPalSel(palDrag, palCell(e)); });
  pal.addEventListener('pointerup', () => { palDrag = null; });
  function setPalSel(a, b) {
    E.palSel = { c: Math.min(a.c, b.c), r: Math.min(a.r, b.r), w: Math.abs(a.c - b.c) + 1, h: Math.abs(a.r - b.r) + 1 };
    brushFromSheet(E.ts, E.palSel);
    drawPalette();
  }
  function brushFromSheet(tsIndex, s, name) {
    const ts = E.map.tilesets[tsIndex], gids = [];
    for (let j = 0; j < s.h; j++) for (let i = 0; i < s.w; i++) {
      const id = (s.r + j) * ts._info.columns + s.c + i;
      gids.push(ts._blank && ts._blank.has(id) ? 0 : ts.firstgid + id);
    }
    E.brush = { w: s.w, h: s.h, gids };
    $('brushInfo').textContent = `${name ? name + ' · ' : ''}${s.w}×${s.h} tiles selected. Paint it on the map.`;
    if (!['brush', 'fill'].includes(E.tool)) setTool('brush');
    redraw();
  }
  function toggleSolid(ts, id) {
    ts.tiles = ts.tiles || [];
    let t = ts.tiles.find(t => t.id === id);
    if (!t) { t = { id, properties: [] }; ts.tiles.push(t); }
    const now = !P(t).solid;
    HMMap.setProp(t, 'solid', now ? true : undefined);
    if (!t.properties.length) ts.tiles.splice(ts.tiles.indexOf(t), 1);
    ts._info = HMMap.tilesetInfo(ts);
  }

  function renderTilesets() {
    const sel = $('tilesetSel'); sel.textContent = '';
    E.map.tilesets.forEach((ts, i) => sel.append(h('option', { value: i }, ts.name || `Tileset ${i + 1}`)));
    sel.value = E.ts;
    drawPalette(); renderStamps(); renderTerrains();
  }
  $('tilesetSel').onchange = e => { E.ts = Number(e.target.value); E.palSel = null; renderTilesets(); };

  function renderStamps() {
    const box = $('stamps'); box.textContent = '';
    E.map.tilesets.forEach((ts, i) => {
      for (const s of ts._info.stamps) {
        box.append(h('button', { title: `${s.w}×${s.h}`, onclick: () => {
          E.ts = i; $('tilesetSel').value = i; E.palSel = { c: s.x, r: s.y, w: s.w, h: s.h };
          brushFromSheet(i, E.palSel, s.name); drawPalette();
          const b = ts._info.columns ? null : null; void b;
          if (s.w > 2 && !/build/i.test(curLayer().name)) {
            const bi = J().layers.findIndex(l => /build/i.test(l.name));
            if (bi >= 0) selectLayer(bi);
          }
        } }, s.name));
      }
    });
    if (!box.children.length) box.append(h('span', { class: 'small muted' }, 'No stamps yet. Select tiles above and press “Save selection”.'));
  }
  function renderTerrains() {
    const box = $('terrains'); box.textContent = '';
    E.map.tilesets.forEach((ts, i) => {
      const tr = ts._info.terrains;
      for (const set of (tr && tr.sets) || []) {
        box.append(h('button', { class: E.terrain && E.terrain.set === set ? 'on' : '', onclick: () => {
          E.terrain = { tsIndex: i, set }; setTool('terrain'); renderTerrains();
          const pi = J().layers.findIndex(l => l.name === 'Paths');
          if (pi >= 0) selectLayer(pi);
        } }, set.name));
      }
    });
    if (!box.children.length) box.append(h('span', { class: 'small muted' }, 'This tileset has no terrain sets.'));
  }

  // ---------- layers ----------
  function renderLayers() {
    const box = $('layers'); box.textContent = '';
    const layers = J().layers;
    for (let i = layers.length - 1; i >= 0; i--) {   // top layer first, like most editors
      const l = layers[i];
      box.append(h('div', { class: 'layer' + (i === E.layer ? ' active' : ''), onclick: () => selectLayer(i) },
        h('button', { class: 'eye', title: 'Show / hide', onclick: e => { e.stopPropagation(); l.visible = l.visible === false; renderLayers(); changed(); } }, l.visible === false ? '◌' : '●'),
        h('span', null, l.name),
        h('span', { class: 'kind' }, l.type === 'objectgroup' ? 'objects' : HMMap.TileMap.isOverhead(l) ? 'above player' : l.name === 'Collision' ? 'walls' : 'tiles')));
    }
  }
  function selectLayer(i) {
    E.layer = i; renderLayers();
    const l = curLayer();
    if (l.type === 'objectgroup' && ['brush', 'erase', 'fill', 'terrain', 'pick'].includes(E.tool)) setTool('select');
    status(`Layer: ${l.name}`);
  }

  // ---------- properties panel ----------
  function field(label, input) { return h('label', { class: 'field' }, h('span', null, label), input); }
  function input(value, onchange, attrs = {}) {
    const el = h('input', { value: value ?? '', ...attrs });
    el.addEventListener('change', () => { checkpoint(); onchange(attrs.type === 'number' ? (el.value === '' ? '' : Number(el.value)) : el.value); changed(); });
    return el;
  }
  function datalist(id, items) { return h('datalist', { id }, items.map(v => h('option', { value: v }))); }

  function weightTable(o, prop, unit, options, listId) {
    const rows = HMMap.parseTable(P(o)[prop]);
    const box = h('div', { class: 'table' });
    const save = () => { HMMap.setProp(o, prop, HMMap.formatTable(rows.filter(r => r.id))); changed(); };
    const draw = () => {
      box.textContent = '';
      rows.forEach((r, i) => box.append(h('div', { class: 'tr' },
        h('input', { value: r.id, list: listId, placeholder: 'id', onchange: e => { checkpoint(); r.id = e.target.value.trim(); save(); } }),
        h('input', { type: 'number', step: 'any', min: 0, value: r.weight, title: unit, onchange: e => { checkpoint(); r.weight = Number(e.target.value) || 0; save(); } }),
        h('button', { title: 'Remove', onclick: () => { checkpoint(); rows.splice(i, 1); save(); draw(); } }, '✕'))));
      box.append(h('button', { onclick: () => { rows.push({ id: '', weight: unit === '%' ? 1 : 10 }); draw(); } }, '＋ Add'));
      box.append(datalist(listId, options));
    };
    draw();
    return box;
  }

  function renderProps() {
    const box = $('props'); box.textContent = '';
    const o = E.selected;
    if (!o) {
      $('propsTitle').textContent = 'Map';
      const j = J();
      box.append(
        field('Map name', input(P(j).name, v => HMMap.setProp(j, 'name', v))),
        h('div', { class: 'row' },
          field('Width (tiles)', h('input', { id: 'mw', type: 'number', min: 4, max: 512, value: j.width })),
          field('Height (tiles)', h('input', { id: 'mh', type: 'number', min: 4, max: 512, value: j.height }))),
        h('button', { onclick: () => resizeMap(Number($('mw').value), Number($('mh').value)) }, 'Resize map'),
        h('p', { class: 'small muted' }, `Tile size ${j.tilewidth}×${j.tileheight}px. Select an object (Select tool) to edit it here.`));
      return;
    }
    const type = (o.type || '').toLowerCase();
    $('propsTitle').textContent = { encounter: 'Spawn zone', npc: 'NPC', place: 'Door / place', spawn: 'Player start' }[type] || 'Object';
    const setName = v => { o.name = v; };
    box.append(field('Name', input(o.name, setName)));
    if (type === 'encounter') {
      const p = P(o);
      box.append(
        field('Monster chance per step (%)', input(p.chance ?? 0, v => HMMap.setProp(o, 'chance', Number(v) || 0, 'float'), { type: 'number', min: 0, max: 100, step: 'any' })),
        field('Monsters (id + weight: bigger = more common)', weightTable(o, 'monsters', 'weight', E.catalog.monsters, 'dl-mon')),
        h('div', { class: 'row' },
          field('Level from', input(p.levelMin ?? 1, v => HMMap.setProp(o, 'levelMin', Number(v) || 1, 'int'), { type: 'number', min: 1 })),
          field('Level to', input(p.levelMax ?? 1, v => HMMap.setProp(o, 'levelMax', Number(v) || 1, 'int'), { type: 'number', min: 1 }))),
        field('Rare NPCs (id + % chance per step)', weightTable(o, 'rareNpcs', '%', E.catalog.rareNpcs, 'dl-npc')),
        h('p', { class: 'small muted' }, 'Rolled each time a player lands on a tile in this zone. Overlapping zones: the newest one wins. A zone with 0% and no rare NPCs is a safe area.'));
    } else if (type === 'npc') {
      const p = P(o);
      box.append(
        field('Look', h('select', { onchange: e => { checkpoint(); HMMap.setProp(o, 'sprite', e.target.value); changed(); } },
          E.catalog.sprites.map(s => h('option', { value: s, selected: (p.sprite || 'human') === s }, s)))),
        field('Faces', h('select', { onchange: e => { checkpoint(); HMMap.setProp(o, 'facing', e.target.value === 'right' ? undefined : e.target.value); changed(); } },
          ['right', 'left'].map(s => h('option', { value: s, selected: (p.facing || 'right') === s }, s)))),
        field('What they say', (() => { const t = h('textarea', null, p.dialog || ''); t.onchange = () => { checkpoint(); HMMap.setProp(o, 'dialog', t.value); changed(); }; return t; })()),
        field('NPC id (for quests / shops, optional)', input(p.npcId, v => HMMap.setProp(o, 'npcId', v))));
    } else if (type === 'place') {
      const p = P(o);
      box.append(
        field('What happens', input(p.action, v => HMMap.setProp(o, 'action', v), { list: 'dl-act' })), datalist('dl-act', E.catalog.actions),
        field('Button text', input(p.text, v => HMMap.setProp(o, 'text', v), { placeholder: 'Enter the Town Hall' })),
        field('Goes to map (for exits, optional)', input(p.target, v => HMMap.setProp(o, 'target', v), { placeholder: 'fen.json' })));
    }
    // any other custom properties, for tech folks
    const known = new Set(['chance', 'monsters', 'levelMin', 'levelMax', 'rareNpcs', 'sprite', 'facing', 'dialog', 'npcId', 'action', 'text', 'target']);
    const extra = (o.properties || []).filter(p => !known.has(p.name));
    const ex = h('div', { class: 'table' });
    for (const p of extra) ex.append(h('div', { class: 'tr' }, h('input', { value: p.name, disabled: true }), input(p.value, v => { p.value = v; }), h('button', { onclick: () => { checkpoint(); HMMap.setProp(o, p.name, undefined); renderProps(); changed(); } }, '✕')));
    ex.append(h('button', { onclick: async () => { const k = await ask('Custom property name'); if (k) { checkpoint(); HMMap.setProp(o, k, '—'); renderProps(); changed(); } } }, '＋ Custom property'));
    box.append(field('Custom properties', ex),
      h('div', { class: 'row' }, h('button', { class: 'danger', onclick: deleteSelected }, 'Delete')));
  }

  function resizeMap(w, hh) {
    if (!(w >= 1 && hh >= 1 && w <= 512 && hh <= 512)) return;
    checkpoint();
    const j = J();
    for (const l of j.layers) if (l.type === 'tilelayer') {
      const d = new Array(w * hh).fill(0);
      for (let y = 0; y < Math.min(hh, l.height); y++) for (let x = 0; x < Math.min(w, l.width); x++) d[y * w + x] = l.data[y * l.width + x];
      l.data = d; l.width = w; l.height = hh;
    }
    j.width = w; j.height = hh; E.map.width = w; E.map.height = hh;
    changed(); renderProps();
  }

  // ---------- editing on the map ----------
  function tileAt(e) {
    const r = view.getBoundingClientRect(), t = T();
    return { x: Math.floor((e.clientX - r.left + E.camX) / E.zoom / t), y: Math.floor((e.clientY - r.top + E.camY) / E.zoom / t) };
  }
  const inMap = (x, y) => x >= 0 && y >= 0 && x < E.map.width && y < E.map.height;
  function setGid(l, x, y, g) { if (inMap(x, y)) l.data[y * l.width + x] = g; }
  function normRect(a, b) { return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 }; }

  function paintAt(p) {
    const l = curLayer(); if (!isTiles(l) || !E.brush) return;
    for (let j = 0; j < E.brush.h; j++) for (let i = 0; i < E.brush.w; i++) {
      const g = E.brush.gids[j * E.brush.w + i];
      if (g || E.brush.w * E.brush.h === 1) setGid(l, p.x + i, p.y + j, g);
    }
  }
  function eraseAt(p) {
    const l = curLayer();
    if (isTiles(l)) {
      if (E.terrain && E.tool === 'terrain') return terrainAt(p, false);
      setGid(l, p.x, p.y, 0);
    }
  }
  function fillAt(p) {
    const l = curLayer(); if (!isTiles(l) || !E.brush || !inMap(p.x, p.y)) return;
    const target = l.data[p.y * l.width + p.x];
    const seen = new Uint8Array(l.width * l.height), q = [[p.x, p.y]];
    let n = 0;
    while (q.length && n++ < 100000) {
      const [x, y] = q.pop();
      if (!inMap(x, y) || seen[y * l.width + x] || l.data[y * l.width + x] !== target) continue;
      seen[y * l.width + x] = 1;
      const bx = ((x - p.x) % E.brush.w + E.brush.w) % E.brush.w, by = ((y - p.y) % E.brush.h + E.brush.h) % E.brush.h;
      l.data[y * l.width + x] = E.brush.gids[by * E.brush.w + bx];
      q.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
  }
  function terrainAt(p, add) {
    const l = curLayer(); if (!isTiles(l) || !E.terrain) return;
    const ts = E.map.tilesets[E.terrain.tsIndex], set = E.terrain.set, ids = HMMap.terrainTileIds(set);
    const has = (x, y) => {
      x = Math.max(0, Math.min(E.map.width - 1, x)); y = Math.max(0, Math.min(E.map.height - 1, y));
      const g = l.data[y * l.width + x], r = E.map.resolve(g);
      return !!r && r.ts === ts && ids.has(r.id);
    };
    for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) setGid(l, p.x + i, p.y + j, add ? ts.firstgid + set.tiles.c : 0);
    for (let y = p.y - 2; y <= p.y + 3; y++) for (let x = p.x - 2; x <= p.x + 3; x++)
      if (inMap(x, y) && has(x, y)) setGid(l, x, y, ts.firstgid + HMMap.terrainTileFor(has, x, y, set.tiles));
  }
  function pickAt(p) {
    for (let i = J().layers.length - 1; i >= 0; i--) {
      const l = J().layers[i];
      if (!isTiles(l) || l.visible === false) continue;
      const g = l.data[p.y * l.width + p.x];
      if (g) { E.brush = { w: 1, h: 1, gids: [g] }; selectLayer(i); setTool('brush'); $('brushInfo').textContent = 'Picked 1 tile.'; return; }
    }
  }
  function objectAt(p) {
    for (let i = J().layers.length - 1; i >= 0; i--) {
      const l = J().layers[i];
      if (l.type !== 'objectgroup' || l.visible === false) continue;
      const objs = (l.objects || []).slice().reverse();
      // small things (NPCs, start, doors) win over big zones
      objs.sort((a, b) => (a.width * a.height || 0) - (b.width * b.height || 0));
      for (const o of objs) {
        const r = E.map.objectTiles(o);
        if (!$('optZones').checked && (o.type || '').toLowerCase() === 'encounter') continue;
        if (p.x >= r.x && p.y >= r.y && p.x < r.x + r.w && p.y < r.y + r.h) return { o, l };
      }
    }
    return null;
  }
  function newObject(type, r, props, name) {
    const t = T(), l = objLayer();
    const o = { id: J().nextobjectid++, name, type, x: r.x * t, y: r.y * t, width: r.w * t, height: r.h * t, rotation: 0, visible: true, properties: props };
    if (type === 'spawn') { o.point = true; o.width = 0; o.height = 0; }
    l.objects.push(o); E.map.refresh();
    E.selected = o; renderProps(); changed();
    return o;
  }
  function deleteSelected() {
    const o = E.selected; if (!o) return;
    checkpoint();
    for (const l of J().layers) if (l.type === 'objectgroup') { const i = l.objects.indexOf(o); if (i >= 0) l.objects.splice(i, 1); }
    E.selected = null; renderProps(); changed();
  }

  // pointer handling: one finger/mouse = tool, two fingers / space / middle button = pan & zoom
  const pointers = new Map();
  let spaceDown = false, pinch = null;
  view.addEventListener('contextmenu', e => e.preventDefault());
  view.addEventListener('pointerdown', e => {
    view.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      E.drag = null;
      const [a, b] = [...pointers.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, zoom: E.zoom };
      return;
    }
    const p = tileAt(e);
    if (E.tool === 'pan' || spaceDown || e.button === 1) { E.drag = { pan: true, x: e.clientX, y: e.clientY }; return; }
    const tool = e.button === 2 ? (E.tool === 'terrain' ? 'terrainErase' : 'erase') : E.tool;
    if (['brush', 'erase', 'fill', 'terrain', 'terrainErase'].includes(tool)) {
      if (!isTiles(curLayer())) { status('Pick a tile layer on the right first.'); return; }
      if (tool === 'terrain' && !E.terrain) { status('Pick a terrain on the left first.'); return; }
      if (tool === 'brush' && !E.brush) { status('Pick tiles or a building on the left first.'); return; }
      checkpoint();
      E.drag = { tool, last: null };
      applyTool(tool, p);
    } else if (tool === 'pick') pickAt(p);
    else if (tool === 'select') {
      const hit = objectAt(p);
      E.selected = hit ? hit.o : null; renderProps(); redraw();
      if (hit) { checkpoint(); E.drag = { move: hit.o, start: p, ox: hit.o.x, oy: hit.o.y, moved: false }; }
    } else if (tool === 'zone' || tool === 'place') {
      E.drag = { rect: true, start: p, tool };
    } else if (tool === 'npc') {
      if (!inMap(p.x, p.y)) return;
      checkpoint();
      newObject('npc', { x: p.x, y: p.y, w: 1, h: 1 }, [{ name: 'sprite', type: 'string', value: 'human' }, { name: 'dialog', type: 'string', value: 'Hello there!' }], 'New NPC');
    } else if (tool === 'spawn') {
      if (!inMap(p.x, p.y)) return;
      checkpoint();
      const s = E.map.objects('spawn')[0];
      if (s) { s.x = p.x * T(); s.y = p.y * T(); E.selected = s; renderProps(); changed(); }
      else newObject('spawn', { x: p.x, y: p.y, w: 1, h: 1 }, [], 'Start');
    }
  });
  function applyTool(tool, p) {
    const d = E.drag;
    if (d && d.last && d.last.x === p.x && d.last.y === p.y) return;
    if (d) d.last = p;
    if (tool === 'brush') paintAt(p);
    else if (tool === 'erase') eraseAt(p);
    else if (tool === 'fill') fillAt(p);
    else if (tool === 'terrain') terrainAt(p, true);
    else if (tool === 'terrainErase') terrainAt(p, false);
    changed();
  }
  view.addEventListener('pointermove', e => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      zoomAt(pinch.zoom * d / pinch.d, cx, cy);
      E.camX -= cx - pinch.cx; E.camY -= cy - pinch.cy; pinch.cx = cx; pinch.cy = cy;
      redraw(); return;
    }
    const p = tileAt(e);
    if (!E.hover || E.hover.x !== p.x || E.hover.y !== p.y) {
      E.hover = p; redraw();
      if (E.map && inMap(p.x, p.y)) {
        const z = E.map.encounterAt(p.x, p.y);
        status(`Tile ${p.x}, ${p.y}${E.map.isSolid(p.x, p.y) ? ' · wall' : ''}${z ? ` · ${z.name} (${z.chance}%)` : ''} · layer: ${curLayer().name}`);
      }
    }
    const d = E.drag; if (!d) return;
    if (d.pan) { E.camX -= e.clientX - d.x; E.camY -= e.clientY - d.y; d.x = e.clientX; d.y = e.clientY; redraw(); }
    else if (d.tool && ['brush', 'erase', 'terrain', 'terrainErase'].includes(d.tool)) applyTool(d.tool, p);
    else if (d.move) {
      const t = T();
      d.move.x = d.ox + (p.x - d.start.x) * t; d.move.y = d.oy + (p.y - d.start.y) * t; d.moved = true; redraw();
    }
  });
  function endPointer(e) {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    const d = E.drag; E.drag = null;
    if (!d) return;
    if (d.move) { if (d.moved) changed(); else E.undo.pop(); }
    if (d.rect && E.hover) {
      const r = normRect(d.start, E.hover);
      if (r.x < 0 || r.y < 0) return;
      checkpoint();
      if (d.tool === 'zone') newObject('encounter', r, [
        { name: 'chance', type: 'float', value: 10 }, { name: 'monsters', type: 'string', value: E.catalog.monsters.slice(0, 2).map((m, i) => `${m}:${i ? 40 : 60}`).join(', ') },
        { name: 'levelMin', type: 'int', value: 1 }, { name: 'levelMax', type: 'int', value: 3 }], 'New spawn zone');
      else newObject('place', r, [{ name: 'action', type: 'string', value: 'house' }, { name: 'text', type: 'string', value: 'Enter' }], 'New door');
    }
  }
  view.addEventListener('pointerup', endPointer);
  view.addEventListener('pointercancel', endPointer);
  view.addEventListener('pointerleave', () => { E.hover = null; redraw(); });
  view.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || Math.abs(e.deltaY) >= 50 && !e.deltaX) zoomAt(E.zoom * Math.pow(1.0015, -e.deltaY * (e.ctrlKey ? 4 : 1)), e.clientX, e.clientY);
    else { E.camX += e.deltaX; E.camY += e.deltaY; }
    redraw();
  }, { passive: false });
  function zoomAt(z, cx, cy) {
    z = Math.max(.15, Math.min(6, z));
    const r = view.getBoundingClientRect(), mx = cx - r.left, my = cy - r.top;
    const wx = (mx + E.camX) / E.zoom, wy = (my + E.camY) / E.zoom;
    E.zoom = z; E.camX = wx * z - mx; E.camY = wy * z - my;
    $('zoomLabel').textContent = Math.round(z * 100) + '%';
    redraw();
  }

  // ---------- tools / commands ----------
  function setTool(t) {
    E.tool = t;
    for (const b of document.querySelectorAll('[data-tool]')) b.setAttribute('aria-pressed', b.dataset.tool === t);
    if (['brush', 'erase', 'fill', 'terrain'].includes(t) && !isTiles(curLayer())) {
      const want = t === 'terrain' ? 'Paths' : 'Buildings';
      let i = J().layers.findIndex(l => l.name === want);
      if (i < 0) i = J().layers.findIndex(isTiles);
      if (i >= 0) selectLayer(i);
    }
    if (['zone', 'npc', 'place', 'spawn', 'select'].includes(t) && E.map && curLayer().type !== 'objectgroup') {
      const i = J().layers.findIndex(l => l.type === 'objectgroup');
      if (i >= 0) selectLayer(i);
    }
    redraw();
  }
  for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);

  // simple dialog helpers (no browser alert/prompt)
  function ask(title, value = '') {
    return form(title, [{ key: 'v', label: title, value }]).then(r => r && r.v.trim());
  }
  function form(title, fields, ok = 'OK') {
    const dlg = $('dlg'), f = $('dlgForm');
    f.textContent = '';
    f.append(h('h3', null, title));
    const inputs = {};
    for (const fl of fields) {
      const el = fl.type === 'file' ? h('input', { type: 'file', accept: fl.accept }) : h('input', { type: fl.type || 'text', value: fl.value ?? '', min: fl.min, max: fl.max });
      inputs[fl.key] = el;
      f.append(field(fl.label, el));
      if (fl.help) f.append(h('p', { class: 'small muted' }, fl.help));
    }
    f.append(h('menu', null, h('button', { value: 'cancel', formnovalidate: true }, 'Cancel'), h('button', { value: 'ok', class: 'primary' }, ok)));
    return new Promise(res => {
      dlg.onclose = () => {
        if (dlg.returnValue !== 'ok') return res(null);
        const out = {};
        for (const [k, el] of Object.entries(inputs)) out[k] = el.type === 'file' ? el.files[0] : el.value;
        res(out);
      };
      dlg.returnValue = '';
      dlg.showModal();
    });
  }

  const CMDS = {
    undo, redo,
    zoomIn: () => { const r = view.getBoundingClientRect(); zoomAt(E.zoom * 1.25, r.left + r.width / 2, r.top + r.height / 2); },
    zoomOut: () => { const r = view.getBoundingClientRect(); zoomAt(E.zoom / 1.25, r.left + r.width / 2, r.top + r.height / 2); },
    async new() {
      const r = await form('New map', [
        { key: 'name', label: 'Name', value: 'New town' },
        { key: 'w', label: 'Width (tiles)', type: 'number', value: 40, min: 4, max: 512 },
        { key: 'h', label: 'Height (tiles)', type: 'number', value: 30, min: 4, max: 512 },
      ], 'Create');
      if (!r) return;
      const j = HMMap.emptyMap(Number(r.w) || 40, Number(r.h) || 30, 32, 32);
      j.properties = [{ name: 'name', type: 'string', value: r.name || 'New map' }];
      j.tilesets = [{ firstgid: 1, source: '../tiles/town.tsj' }];
      const g = j.layers.find(l => l.name === 'Ground');
      g.data = g.data.map((_, i) => 1 + ((i * 7919) % 11 < 7 ? 0 : (i * 31) % 4));
      await openJSON(j, new URL('../maps/', location.href).href);
    },
    openTown: () => openUrl('../maps/reedhaven.json'),
    openFile: () => $('fileMap').click(),
    exportMap: () => download(fileName() + '.json', JSON.stringify(exportJSON(), null, 1)),
    exportTileset() {
      const ts = curTs(); if (!ts) return;
      const c = HMMap.TileMap.prototype.toJSON.call({ json: ts });
      delete c.firstgid; delete c.source; delete c.imageurl;
      c.type = 'tileset';
      download((ts.name || 'tileset') + '.tsj', JSON.stringify(c, null, 1));
    },
    exportPng() {
      const t = T(), c = document.createElement('canvas');
      c.width = E.map.width * t; c.height = E.map.height * t;
      const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
      for (const l of E.map.tileLayers) if (l.visible !== false && l.name !== 'Collision') E.map.drawLayer(x, l, 0, 0, E.map.width, E.map.height, 0, 0, 1);
      c.toBlob(b => download(fileName() + '.png', b));
    },
    play() {
      try { localStorage.setItem('hm.editor.playtest', JSON.stringify(storageJSON())); }
      catch { status('Map too big to play-test from the browser. Download it instead.'); return; }
      window.open('../play/?local=1', '_blank');
    },
    uploadTileset: () => $('fileImg').click(),
    async saveStamp() {
      if (!E.palSel || E.palSel.w * E.palSel.h < 1) { status('Select a block of tiles first.'); return; }
      const name = await ask('Name for this building / stamp');
      if (!name) return;
      checkpoint();
      const ts = curTs();
      const stamps = ts._info.stamps.concat([{ name, x: E.palSel.c, y: E.palSel.r, w: E.palSel.w, h: E.palSel.h }]);
      HMMap.setProp(ts, 'stamps', JSON.stringify(stamps), 'string');
      ts._info = HMMap.tilesetInfo(ts);
      renderStamps(); changed();
    },
    addLayer: () => addLayer('tilelayer'),
    addObjLayer: () => addLayer('objectgroup'),
    layerUp: () => moveLayer(1),
    layerDown: () => moveLayer(-1),
    async renameLayer() { const n = await ask('Layer name', curLayer().name); if (n) { checkpoint(); curLayer().name = n; renderLayers(); changed(); } },
    deleteLayer() {
      if (J().layers.length <= 1) return;
      checkpoint(); J().layers.splice(E.layer, 1); E.layer = Math.max(0, E.layer - 1); E.map.refresh(); renderLayers(); changed();
    },
  };
  async function addLayer(type) {
    const n = await ask('Layer name', type === 'objectgroup' ? 'Objects 2' : 'New layer'); if (!n) return;
    checkpoint();
    const j = J();
    const l = type === 'tilelayer'
      ? { id: j.nextlayerid++, name: n, type, width: j.width, height: j.height, x: 0, y: 0, opacity: 1, visible: true, data: new Array(j.width * j.height).fill(0) }
      : { id: j.nextlayerid++, name: n, type, draworder: 'topdown', opacity: 1, visible: true, x: 0, y: 0, objects: [] };
    j.layers.splice(E.layer + 1, 0, l); E.layer++; E.map.refresh(); renderLayers(); changed();
  }
  function moveLayer(dir) {
    const i = E.layer, k = i + dir, L = J().layers;
    if (k < 0 || k >= L.length) return;
    checkpoint(); [L[i], L[k]] = [L[k], L[i]]; E.layer = k; E.map.refresh(); renderLayers(); changed();
  }
  for (const b of document.querySelectorAll('[data-cmd]')) b.addEventListener('click', () => {
    const m = b.closest('details'); if (m) m.open = false;
    Promise.resolve(CMDS[b.dataset.cmd]()).catch(err => status('Error: ' + err.message));
  });

  $('fileMap').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const json = JSON.parse(await f.text());
      if (json.type !== 'map' && !json.layers) throw new Error('This is not a map file.');
      await openJSON(json, new URL('../maps/', location.href).href);
      status(`Opened ${f.name}. Tileset images are looked up next to the game's maps folder.`);
    } catch (err) { status('Could not open: ' + err.message); }
  };
  $('fileImg').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    const r = await form('Add a tile sheet', [
      { key: 'name', label: 'Name', value: f.name.replace(/\.[^.]+$/, '') },
      { key: 'tw', label: 'Tile width (px)', type: 'number', value: T() },
      { key: 'th', label: 'Tile height (px)', type: 'number', value: E.map.tileheight, help: 'Your sheet should be a grid of same-size tiles. Big pictures (a whole building) work too: pick the whole block of tiles and save it as a stamp.' },
    ], 'Add');
    if (!r) return;
    const dataUrl = await new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(f); });
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = dataUrl; });
    const tw = Number(r.tw) || T(), th = Number(r.th) || T();
    const columns = Math.floor(img.naturalWidth / tw), rows = Math.floor(img.naturalHeight / th);
    const j = J();
    const next = j.tilesets.reduce((m, t) => Math.max(m, t.firstgid + (t.tilecount || 0)), 1);
    checkpoint();
    const ts = { firstgid: next, name: r.name || 'tiles', image: f.name, imagedata: dataUrl, imagewidth: img.naturalWidth, imageheight: img.naturalHeight,
      tilewidth: tw, tileheight: th, columns, tilecount: columns * rows, margin: 0, spacing: 0, tiles: [], properties: [] };
    ts._img = img; ts._info = HMMap.tilesetInfo(ts);
    j.tilesets.push(ts); E.map.tilesets = j.tilesets.slice().sort((a, b) => a.firstgid - b.firstgid);
    scanTileset(ts);
    E.ts = E.map.tilesets.indexOf(ts); E.palSel = null;
    renderTilesets(); changed();
    status(`Added “${ts.name}” (${columns}×${rows} tiles). Keep ${f.name} next to the map file when you download it.`);
  };

  addEventListener('keydown', e => {
    if (e.target.closest('input, textarea, select')) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
    if (e.code === 'Space') { spaceDown = true; e.preventDefault(); return; }
    if (k === 'delete' || k === 'backspace') { deleteSelected(); return; }
    const map = { b: 'brush', e: 'erase', f: 'fill', t: 'terrain', i: 'pick', v: 'select', z: 'zone', n: 'npc', d: 'place', s: 'spawn', h: 'pan' };
    if (map[k] && !e.ctrlKey && !e.metaKey) setTool(map[k]);
  });
  addEventListener('keyup', e => { if (e.code === 'Space') spaceDown = false; });
  for (const id of ['optGrid', 'optSolid', 'optZones']) $(id).onchange = redraw;
  $('optSolidEdit').onchange = drawPalette;

  function renderAll() { renderTilesets(); renderLayers(); renderProps(); setTool(E.tool); redraw(); }

  // ---------- start ----------
  addEventListener('resize', resizeCanvas);
  (async () => {
    resizeCanvas();
    try { E.catalog = Object.assign(E.catalog, await (await fetch('../maps/catalog.json')).json()); } catch { /* optional */ }
    const saved = localStorage.getItem(AUTOSAVE);
    const qs = new URLSearchParams(location.search);
    try {
      if (qs.get('map')) await openUrl(qs.get('map'));
      else if (saved) { await openJSON(JSON.parse(saved), new URL('../maps/', location.href).href); status('Reopened your last map from this browser.'); }
      else await openUrl('../maps/reedhaven.json');
    } catch (err) {
      status('Could not reopen the saved map (' + err.message + '). Opening the test town.');
      await openUrl('../maps/reedhaven.json');
    }
    setTool('brush');
    requestAnimationFrame(loop);
    window.__editor = E;
  })();
})();
