// Map preview: walk around a map made in the editor. Not the full game yet:
// it shows how a town looks and feels, where doors are, who stands where,
// and how often monsters or rare visitors turn up on each tile.
(async () => {
  'use strict';
  const qs = new URLSearchParams(location.search);
  const canvas = document.getElementById('view');
  const ctx = canvas.getContext('2d');
  const $ = id => document.getElementById(id);

  // ---------- load the map ----------
  let map;
  try {
    if (qs.get('local')) {
      const json = JSON.parse(localStorage.getItem('hm.editor.playtest') || 'null');
      if (!json) throw new Error('Nothing to play-test yet. Open the editor and press Play.');
      map = await HMMap.prepare(json, new URL('../editor/', location.href).href);
      $('editLink').textContent = 'Back to editor';
    } else {
      map = await HMMap.load(qs.get('map') || '../maps/reedhaven.json');
    }
  } catch (e) {
    document.body.textContent = 'Could not load the map: ' + e.message;
    return;
  }
  const mapName = HMMap.props(map.json).name || 'Map preview';
  const T = map.tilewidth;

  // ---------- sprites ----------
  const sprites = {};
  function sprite(name) {
    if (!sprites[name]) {
      const img = new Image();
      img.src = `../sprites/map/${name}.png`;
      sprites[name] = img;
    }
    return sprites[name];
  }
  const heroRace = qs.get('race') || 'human';
  const spawn = map.spawn();
  const hero = { x: spawn.x, y: spawn.y, px: spawn.x, py: spawn.y, from: null, t: 1, flip: false, path: [], sprite: heroRace, name: 'You' };
  const npcs = map.npcs().map(n => ({ ...n, x: n.tx, y: n.ty, px: n.tx, py: n.ty, flip: n.facing === 'left' }));

  // ---------- view ----------
  let scale = 2, W = 0, H = 0, overview = !!qs.get('overview');
  function resize() {
    const dpr = window.devicePixelRatio || 1;
    W = canvas.width = Math.round(innerWidth * dpr);
    H = canvas.height = Math.round(innerHeight * dpr);
    // about 14 tiles across the short side, in whole-pixel steps so pixels stay square
    scale = Math.max(1, Math.round(Math.min(W, H) / (14 * T)));
    if (overview) scale = Math.min(W / (map.width * T), H / (map.height * T));
    ctx.imageSmoothingEnabled = false;
  }
  addEventListener('resize', resize); resize();
  $('mapBtn').onclick = () => { overview = !overview; $('mapBtn').textContent = overview ? 'Close map' : 'Map'; resize(); };

  function camera() {
    const vw = W / scale, vh = H / scale;
    let cx = (hero.px + .5) * T - vw / 2, cy = (hero.py + .5) * T - vh / 2;
    const mw = map.width * T, mh = map.height * T;
    cx = mw <= vw ? (mw - vw) / 2 : Math.max(0, Math.min(mw - vw, cx));
    cy = mh <= vh ? (mh - vh) / 2 : Math.max(0, Math.min(mh - vh, cy));
    return { x: Math.round(cx * scale), y: Math.round(cy * scale) };
  }

  function drawActor(a, cam, now) {
    const img = sprite(a.sprite);
    const bx = (a.px + .5) * T * scale - cam.x, by = (a.py + 1) * T * scale - cam.y;
    ctx.fillStyle = 'rgba(0,0,0,.28)';
    ctx.beginPath(); ctx.ellipse(bx, by - 3 * scale, 11 * scale, 4 * scale, 0, 0, Math.PI * 2); ctx.fill();
    if (!img.complete || !img.naturalWidth) return;
    const moving = a.t < 1;
    const bob = moving ? Math.round(Math.sin(a.t * Math.PI) * 2) : Math.round(Math.sin(now / 600 + a.px) * .6);
    const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
    ctx.save();
    ctx.translate(Math.round(bx), Math.round(by - 1 * scale - bob * scale));
    if (a.flip) ctx.scale(-1, 1);
    ctx.drawImage(img, Math.round(-w / 2), -h, w, h);
    ctx.restore();
  }
  function label(a, cam) {
    const k = window.devicePixelRatio || 1;
    const bx = (a.px + .5) * T * scale - cam.x, by = (a.py + 1) * T * scale - cam.y - (overview ? 40 : 68) * scale;
    ctx.font = `${12 * k}px Georgia, serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const w = ctx.measureText(a.name).width + 10 * k;
    ctx.fillStyle = 'rgba(27,26,23,.85)';
    ctx.fillRect(bx - w / 2, by - 9 * k, w, 18 * k);
    ctx.fillStyle = '#e2c47e';
    ctx.fillText(a.name, bx, by);
    ctx.textBaseline = 'alphabetic';
  }

  function draw(now) {
    const cam = camera();
    ctx.fillStyle = '#11100e'; ctx.fillRect(0, 0, W, H);
    const x0 = Math.floor(cam.x / scale / T) - 1, y0 = Math.floor(cam.y / scale / T) - 1;
    const x1 = x0 + Math.ceil(W / scale / T) + 2, y1 = y0 + Math.ceil(H / scale / T) + 4;
    const over = [];
    for (const l of map.tileLayers) {
      if (l.visible === false || l.name === 'Collision') continue;
      if (HMMap.TileMap.isOverhead(l)) { over.push(l); continue; }
      map.drawLayer(ctx, l, x0, y0, x1, y1, -cam.x, -cam.y, scale);
    }
    const actors = [...npcs, hero].sort((a, b) => a.py - b.py);
    for (const a of actors) drawActor(a, cam, now);
    for (const l of over) map.drawLayer(ctx, l, x0, y0, x1, y1, -cam.x, -cam.y, scale);
    for (const n of npcs) if (overview || Math.abs(n.x - hero.x) + Math.abs(n.y - hero.y) <= 3) label(n, cam);
    // tap target marker
    if (hero.path.length) {
      const g = hero.path[hero.path.length - 1];
      ctx.strokeStyle = 'rgba(226,196,126,.9)'; ctx.lineWidth = scale;
      ctx.strokeRect(g.x * T * scale - cam.x + 2 * scale, g.y * T * scale - cam.y + 2 * scale, (T - 4) * scale, (T - 4) * scale);
    }
  }

  // ---------- movement ----------
  const STEP_MS = 170;
  const held = new Set();
  let pendingTalk = null;
  const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };

  function tryStep(dx, dy) {
    const nx = hero.x + dx, ny = hero.y + dy;
    if (dx) hero.flip = dx < 0;
    if (map.isSolid(nx, ny)) {
      const n = npcs.find(n => n.x === nx && n.y === ny);
      if (n) talk(n);
      return false;
    }
    hero.from = { x: hero.x, y: hero.y }; hero.x = nx; hero.y = ny; hero.t = 0;
    return true;
  }

  function arrived() {
    const place = map.placeAt(hero.x, hero.y);
    if (place) {
      $('promptText').textContent = place.text || place.name;
      $('promptBtn').onclick = () => log(`(${place.name} would open here: action "${place.action || 'none'}")`);
      $('prompt').hidden = false;
    } else $('prompt').hidden = true;
    const ev = map.rollStep(hero.x, hero.y);
    if (ev && ev.kind === 'monster') { log(`A wild ${nice(ev.monster)} (Lv ${ev.level}) appears in ${ev.zone}!`, 'fight'); hero.path = []; }
    if (ev && ev.kind === 'npc') { log(`A rare visitor appears: ${nice(ev.npc)}!`); }
    const z = map.encounterAt(hero.x, hero.y);
    $('where').textContent = z && z.chance ? `${mapName} · ${z.name} · ${z.chance}% per step` : z ? `${mapName} · ${z.name}` : mapName;
    if (pendingTalk && Math.abs(pendingTalk.x - hero.x) + Math.abs(pendingTalk.y - hero.y) === 1) {
      hero.flip = pendingTalk.x < hero.x; talk(pendingTalk); pendingTalk = null;
    }
  }
  const nice = id => id.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());

  function talk(n) {
    $('dlgName').textContent = n.name;
    $('dlgText').textContent = n.dialog || '…';
    $('dialog').hidden = false;
    hero.path = []; held.clear();
  }
  $('dlgClose').onclick = () => { $('dialog').hidden = true; };

  function log(text, cls) {
    const d = document.createElement('div'); d.textContent = text; if (cls) d.className = cls;
    $('log').prepend(d); setTimeout(() => d.remove(), 4000);
    while ($('log').children.length > 4) $('log').lastChild.remove();
  }

  let last = performance.now();
  function frame(now) {
    const dt = now - last; last = now;
    if (hero.t < 1) {
      hero.t = Math.min(1, hero.t + dt / STEP_MS);
      hero.px = hero.from.x + (hero.x - hero.from.x) * hero.t;
      hero.py = hero.from.y + (hero.y - hero.from.y) * hero.t;
      if (hero.t >= 1) arrived();
    }
    if (hero.t >= 1 && $('dialog').hidden) {
      if (held.size) {
        hero.path = [];
        const d = DIRS[[...held].pop()];
        tryStep(d[0], d[1]);
      } else if (hero.path.length) {
        const n = hero.path.shift();
        if (!tryStep(n.x - hero.x, n.y - hero.y)) hero.path = [];
      }
    }
    draw(now);
    requestAnimationFrame(frame);
  }

  // ---------- input ----------
  const KEYS = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
  addEventListener('keydown', e => {
    if (KEYS[e.code]) { held.delete(KEYS[e.code]); held.add(KEYS[e.code]); e.preventDefault(); }
    if ((e.code === 'Enter' || e.code === 'Space')) {
      if (!$('dialog').hidden) $('dialog').hidden = true;
      else if (!$('prompt').hidden) $('promptBtn').click();
    }
  });
  addEventListener('keyup', e => { if (KEYS[e.code]) held.delete(KEYS[e.code]); });
  for (const b of document.querySelectorAll('#pad button')) {
    const d = b.dataset.d;
    b.addEventListener('pointerdown', e => { e.preventDefault(); held.add(d); b.setPointerCapture(e.pointerId); });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => held.delete(d));
  }
  canvas.addEventListener('pointerdown', e => {
    const dpr = window.devicePixelRatio || 1, cam = camera();
    const tx = Math.floor((e.clientX * dpr + cam.x) / scale / T), ty = Math.floor((e.clientY * dpr + cam.y) / scale / T);
    const n = npcs.find(n => n.x === tx && (n.y === ty || n.y === ty + 1));
    if (n) {
      // walk next to the NPC, then talk
      const spots = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => ({ x: n.x + dx, y: n.y + dy }))
        .filter(s => !map.isSolid(s.x, s.y) || (s.x === hero.x && s.y === hero.y));
      let best = null;
      for (const s of spots) {
        const p = (s.x === hero.x && s.y === hero.y) ? [] : map.findPath(hero.x, hero.y, s.x, s.y);
        if (p && (!best || p.length < best.length)) best = p;
      }
      if (best) { hero.path = best; pendingTalk = n; if (!best.length) { pendingTalk = null; talk(n); } }
      return;
    }
    const p = map.findPath(hero.x, hero.y, tx, ty);
    if (p) { hero.path = p; pendingTalk = null; }
  });

  arrived();
  requestAnimationFrame(frame);
  window.__hm = { map, hero, npcs };   // handy for testing in the console
})();
