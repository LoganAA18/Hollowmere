// A walkable view of a map: draws it, moves the hero tile by tile, shows other
// players and NPCs, and handles keyboard, on-screen arrows and tap-to-walk.
// Used by the game's Town tab and by the map preview (/play/).
//
//   const mv = new HMMapView(canvas, { onStep, onArrive, onTalk });
//   mv.setMap(map); mv.setHero({ x, y, sprite, name });
(function (root) {
  'use strict';
  const DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  const KEYS = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };

  class MapView {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.opts = Object.assign({ tilesAcross: 14, spriteBase: 'sprites/map/', stepMs: 170 }, opts);
      this.map = null;
      this.hero = null;
      this.players = new Map();    // name -> actor
      this.npcs = [];
      this.marks = {};             // quest marks over NPCs: { npc key: '!' | '?' }
      this.held = new Set();
      this.paused = false;         // e.g. while a dialog is open
      this.overview = false;
      this.pendingTalk = null;
      this.sprites = {};
      this.scale = 2; this.W = 0; this.H = 0;
      this._frame = this._frame.bind(this);
      this._last = performance.now();
      this._running = false;

      canvas.style.touchAction = 'none';
      canvas.addEventListener('pointerdown', e => this._tap(e));
      // hover: outline the tile under the mouse, and a hand cursor over people you can talk to
      canvas.addEventListener('pointermove', e => {
        if (!this.map || e.pointerType === 'touch') return;
        const t = this._tileAt(e); this.hover = t;
        canvas.style.cursor = this.npcs.some(n => n.x === t.x && (n.y === t.y || n.y === t.y + 1)) || (this.map.placeAt && this.map.placeAt(t.x, t.y)) ? 'pointer' : '';
      });
      canvas.addEventListener('pointerleave', () => { this.hover = null; canvas.style.cursor = ''; });
      // mouse wheel zooms in whole steps (pixel art stays crisp)
      this.zoom = Number((typeof localStorage !== 'undefined' && localStorage.getItem('hm.zoom')) || 0) || null;
      canvas.addEventListener('wheel', e => {
        if (!this.map || this.overview) return;
        e.preventDefault();
        const z = Math.max(1, Math.min(4, this.scale + (e.deltaY < 0 ? 1 : -1)));
        if (z === this.scale) return;
        this.zoom = z; try { localStorage.setItem('hm.zoom', String(z)); } catch {}
        this.resize();
      }, { passive: false });
      this._onKeyDown = e => {
        if (!this.canvas.isConnected || this.paused || e.target.closest && e.target.closest('input, textarea, select')) return;
        if (KEYS[e.code]) { this.held.delete(KEYS[e.code]); this.held.add(KEYS[e.code]); e.preventDefault(); }
        if ((e.code === 'Enter' || e.code === 'Space') && this.opts.onAction) { this.opts.onAction(); e.preventDefault(); }
      };
      this._onKeyUp = e => { if (KEYS[e.code]) this.held.delete(KEYS[e.code]); };
      addEventListener('keydown', this._onKeyDown);
      addEventListener('keyup', this._onKeyUp);
      addEventListener('blur', () => this.held.clear());
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(canvas);
    }

    // ---------- setup ----------
    setMap(map) {
      this.map = map;
      this.npcs = map.npcs().map(n => ({ ...n, key: MapView.npcKey(n), x: n.tx, y: n.ty, px: n.tx, py: n.ty, flip: n.facing === 'left' }));
      this.players.clear();
      this.resize();
    }
    setHero({ x, y, sprite, name }) {
      this.hero = { x, y, px: x, py: y, from: null, t: 1, flip: false, path: [], sprite: sprite || 'human', name: name || 'You' };
    }
    // Server says where we really are (after a refused step, or after a defeat).
    correct(x, y) {
      const h = this.hero; if (!h) return;
      h.x = x; h.y = y; h.px = x; h.py = y; h.t = 1; h.path = []; this.held.clear();
    }
    setPlayers(list) { this.players.clear(); for (const p of list) this.upsertPlayer(p); }
    upsertPlayer(p) {
      const a = this.players.get(p.name);
      if (a) { if (p.x !== a.x) a.flip = p.x < a.x; Object.assign(a, p); return; }
      this.players.set(p.name, { ...p, px: p.x, py: p.y, flip: false });
    }
    removePlayer(name) { this.players.delete(name); }
    press(dir) { this.held.add(dir); }
    release(dir) { this.held.delete(dir); }
    // The NPC's quest key on its map (matches server/game/quests.js npcKey without the map).
    static npcKey(n) { return String(n.npcId || n.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30) || 'npc'; }
    setMarks(marks) { this.marks = marks || {}; }
    setOverview(on) { this.overview = on; this.resize(); }

    start() { if (!this._running) { this._running = true; this._last = performance.now(); requestAnimationFrame(this._frame); } }

    sprite(name) {
      if (!this.sprites[name]) { const i = new Image(); i.src = this.opts.spriteBase + name + '.png'; this.sprites[name] = i; }
      return this.sprites[name];
    }

    resize() {
      const r = this.canvas.getBoundingClientRect();
      if (!r.width || !r.height || !this.map) return;
      const dpr = window.devicePixelRatio || 1;
      this.W = this.canvas.width = Math.round(r.width * dpr);
      this.H = this.canvas.height = Math.round(r.height * dpr);
      const T = this.map.tilewidth;
      // whole-pixel scale steps keep pixel art crisp
      this.scale = this.zoom || Math.max(1, Math.round(Math.min(this.W, this.H) / (this.opts.tilesAcross * T)));
      if (this.overview) this.scale = Math.min(this.W / (this.map.width * T), this.H / (this.map.height * T));
      // the whole-map view shrinks the art: smooth it there, or nearest-pixel sampling leaves dark seams
      this.ctx.imageSmoothingEnabled = !!this.overview && this.scale < 1;
    }

    // ---------- camera & drawing ----------
    camera() {
      const T = this.map.tilewidth, s = this.scale, h = this.hero || { px: this.map.width / 2, py: this.map.height / 2 };
      const vw = this.W / s, vh = this.H / s;
      let cx = (h.px + .5) * T - vw / 2, cy = (h.py + .5) * T - vh / 2;
      const mw = this.map.width * T, mh = this.map.height * T;
      cx = mw <= vw ? (mw - vw) / 2 : Math.max(0, Math.min(mw - vw, cx));
      cy = mh <= vh ? (mh - vh) / 2 : Math.max(0, Math.min(mh - vh, cy));
      return { x: Math.round(cx * s), y: Math.round(cy * s) };
    }

    _drawActor(a, cam, now) {
      const ctx = this.ctx, T = this.map.tilewidth, s = this.scale;
      const img = this.sprite(a.sprite || 'human');
      const bx = (a.px + .5) * T * s - cam.x, by = (a.py + 1) * T * s - cam.y;
      ctx.fillStyle = 'rgba(0,0,0,.28)';
      ctx.beginPath(); ctx.ellipse(bx, by - 3 * s, 11 * s, 4 * s, 0, 0, Math.PI * 2); ctx.fill();
      if (!img.complete || !img.naturalWidth) return;
      const moving = a.t !== undefined ? a.t < 1 : (Math.abs(a.px - a.x) + Math.abs(a.py - a.y) > .01);
      const bob = moving ? Math.round(Math.abs(Math.sin(now / 90)) * 2) : 0;
      const w = img.naturalWidth * s, hh = img.naturalHeight * s;
      ctx.save();
      ctx.translate(Math.round(bx), Math.round(by - s - bob * s));
      if (a.flip) ctx.scale(-1, 1);
      ctx.drawImage(img, Math.round(-w / 2), -hh, w, hh);
      ctx.restore();
    }
    _label(a, cam, color) {
      const ctx = this.ctx, T = this.map.tilewidth, s = this.scale, k = window.devicePixelRatio || 1;
      const bx = (a.px + .5) * T * s - cam.x, by = (a.py + 1) * T * s - cam.y - (this.overview ? 40 : 68) * s;
      const text = a.clan ? `${a.name} [${a.clan}]` : a.name;
      ctx.font = `500 ${13 * k}px "Alegreya Sans", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + 10 * k;
      ctx.fillStyle = 'rgba(27,26,23,.85)'; ctx.fillRect(bx - w / 2, by - 9 * k, w, 18 * k);
      ctx.fillStyle = color; ctx.fillText(text, bx, by);
      ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    }

    _tag(tx, ty, text, cam) {
      const ctx = this.ctx, T = this.map.tilewidth, s = this.scale, k = window.devicePixelRatio || 1;
      const bx = (tx + .5) * T * s - cam.x, by = ty * T * s - cam.y - 12 * k;
      ctx.font = `700 ${13 * k}px "Alegreya Sans", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(text).width + 14 * k;
      ctx.fillStyle = 'rgba(27,20,12,.92)'; ctx.fillRect(bx - w / 2, by - 10 * k, w, 20 * k);
      ctx.strokeStyle = '#c99a45'; ctx.lineWidth = k; ctx.strokeRect(bx - w / 2 + .5, by - 10 * k + .5, w - 1, 20 * k - 1);
      ctx.fillStyle = '#f3d58c'; ctx.fillText(text, bx, by + k);
      ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    }

    // A bobbing "!" (quest to take) or "?" (something to hand in) over an NPC's head.
    _mark(a, cam, m, now, labelled) {
      const ctx = this.ctx, T = this.map.tilewidth, s = this.scale, k = window.devicePixelRatio || 1;
      const bob = Math.sin(now / 260) * 2 * k;
      const bx = (a.px + .5) * T * s - cam.x, by = (a.py + 1) * T * s - cam.y - (this.overview ? 40 : 68) * s - (labelled ? 22 * k : 0) + bob;
      const r = 10 * k;
      ctx.fillStyle = 'rgba(27,26,23,.9)'; ctx.beginPath(); ctx.arc(bx, by, r, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 2 * k; ctx.strokeStyle = m === '?' ? '#8fd18b' : '#f2c84b'; ctx.stroke();
      ctx.font = `bold ${15 * k}px "Alegreya Sans", Georgia, serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = m === '?' ? '#8fd18b' : '#f2c84b'; ctx.fillText(m, bx, by + k);
      ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    }

    draw(now) {
      const ctx = this.ctx, map = this.map, T = map.tilewidth, s = this.scale;
      const cam = this.camera();
      ctx.fillStyle = '#11100e'; ctx.fillRect(0, 0, this.W, this.H);
      const x0 = Math.floor(cam.x / s / T) - 1, y0 = Math.floor(cam.y / s / T) - 1;
      const x1 = x0 + Math.ceil(this.W / s / T) + 2, y1 = y0 + Math.ceil(this.H / s / T) + 4;
      const over = [];
      for (const l of map.tileLayers) {
        if (l.visible === false || l.name === 'Collision') continue;
        if (HMMap.TileMap.isOverhead(l)) { over.push(l); continue; }
        map.drawLayer(ctx, l, x0, y0, x1, y1, -cam.x, -cam.y, s);
      }
      const actors = [...this.npcs, ...this.players.values()];
      if (this.hero) actors.push(this.hero);
      actors.sort((a, b) => a.py - b.py);
      for (const a of actors) this._drawActor(a, cam, now);
      for (const l of over) map.drawLayer(ctx, l, x0, y0, x1, y1, -cam.x, -cam.y, s);
      const h = this.hero;
      const near = a => this.overview || !h || Math.abs(a.x - h.x) + Math.abs(a.y - h.y) <= 3;
      const hv = this.hover && !this.overview ? this.hover : null;
      const pointed = n => hv && n.x === hv.x && (n.y === hv.y || n.y === hv.y + 1);
      for (const n of this.npcs) if (near(n) || pointed(n)) this._label(n, cam, '#e2c47e');
      for (const n of this.npcs) if (this.marks[n.key]) this._mark(n, cam, this.marks[n.key], now, near(n) || pointed(n));
      // pointing at a door or place shows its name over the spot
      const place = hv && this.map.placeAt ? this.map.placeAt(hv.x, hv.y) : null;
      if (place) this._tag(hv.x, hv.y, place.name, cam);
      for (const p of this.players.values()) this._label(p, cam, '#a9c9e8');
      if (this.hover && !this.overview && !(h && h.path.length) && !this.paused) {
        ctx.strokeStyle = 'rgba(255,240,200,.28)'; ctx.lineWidth = Math.max(1, s);
        ctx.strokeRect(this.hover.x * T * s - cam.x + s, this.hover.y * T * s - cam.y + s, (T - 2) * s, (T - 2) * s);
      }
      if (this.nope && now < this.nope.until) {
        const x = this.nope.x * T * s - cam.x, y = this.nope.y * T * s - cam.y, m = 8 * s;
        ctx.globalAlpha = Math.min(1, (this.nope.until - now) / 200);
        ctx.strokeStyle = '#e0604a'; ctx.lineWidth = 2 * s; ctx.beginPath();
        ctx.moveTo(x + m, y + m); ctx.lineTo(x + T * s - m, y + T * s - m); ctx.moveTo(x + T * s - m, y + m); ctx.lineTo(x + m, y + T * s - m); ctx.stroke();
        ctx.globalAlpha = 1;
      }
      if (h && h.path.length) {
        ctx.fillStyle = 'rgba(226,196,126,.55)';
        for (const st of h.path.slice(0, -1)) { ctx.beginPath(); ctx.arc((st.x + .5) * T * s - cam.x, (st.y + .5) * T * s - cam.y, 2 * s, 0, Math.PI * 2); ctx.fill(); }
        const g = h.path[h.path.length - 1];
        ctx.strokeStyle = 'rgba(226,196,126,.9)'; ctx.lineWidth = Math.max(1, s);
        ctx.strokeRect(g.x * T * s - cam.x + 2 * s, g.y * T * s - cam.y + 2 * s, (T - 4) * s, (T - 4) * s);
      }
    }

    // ---------- movement ----------
    blocked(x, y) {
      return this.map.isSolid(x, y);
    }
    _tryStep(dx, dy) {
      const h = this.hero, nx = h.x + dx, ny = h.y + dy;
      if (dx) h.flip = dx < 0;
      if (this.blocked(nx, ny)) {
        const n = this.npcs.find(n => n.x === nx && n.y === ny);
        if (n) this._talk(n);
        return false;
      }
      h.from = { x: h.x, y: h.y }; h.x = nx; h.y = ny; h.t = 0;
      if (this.opts.onStep) this.opts.onStep(nx, ny);
      return true;
    }
    _talk(n) {
      this.hero.path = []; this.held.clear(); this.pendingTalk = null;
      if (this.opts.onTalk) this.opts.onTalk(n);
    }
    _arrived() {
      const h = this.hero;
      if (this.opts.onArrive) this.opts.onArrive(h.x, h.y);
      const n = this.pendingTalk;
      if (n && Math.abs(n.x - h.x) + Math.abs(n.y - h.y) === 1) { h.flip = n.x < h.x; this._talk(n); }
    }

    _frame(now) {
      if (!this.canvas.isConnected) { this._running = false; return; }
      const dt = Math.min(100, now - this._last); this._last = now;
      const h = this.hero;
      if (h && this.map) {
        if (h.t < 1) {
          h.t = Math.min(1, h.t + dt / this.opts.stepMs);
          h.px = h.from.x + (h.x - h.from.x) * h.t;
          h.py = h.from.y + (h.y - h.from.y) * h.t;
          if (h.t >= 1) this._arrived();
        }
        if (h.t >= 1 && !this.paused) {
          if (this.held.size) {
            h.path = []; this.pendingTalk = null;
            const d = DIRS[[...this.held].pop()];
            this._tryStep(d[0], d[1]);
          } else if (h.path.length) {
            const n = h.path.shift();
            if (!this._tryStep(n.x - h.x, n.y - h.y)) h.path = [];
          }
        }
      }
      // other players glide toward their latest tile
      for (const p of this.players.values()) {
        const k = Math.min(1, dt / this.opts.stepMs);
        if (Math.abs(p.x - p.px) + Math.abs(p.y - p.py) > 3) { p.px = p.x; p.py = p.y; }
        p.px += Math.sign(p.x - p.px) * Math.min(Math.abs(p.x - p.px), k);
        p.py += Math.sign(p.y - p.py) * Math.min(Math.abs(p.y - p.py), k);
      }
      if (this.map) this.draw(now);
      requestAnimationFrame(this._frame);
    }

    // walk next to an NPC by the shortest path, then talk to them
    walkToNpc(n) {
      const h = this.hero; if (!h || !n) return false;
      if (this.overview) this.setOverview(false);
      let best = null;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const sx = n.x + dx, sy = n.y + dy;
        if (sx === h.x && sy === h.y) { best = []; break; }
        if (this.blocked(sx, sy)) continue;
        const p = this.map.findPath(h.x, h.y, sx, sy);
        if (p && (!best || p.length < best.length)) best = p;
      }
      if (!best) return false;
      if (!best.length) this._talk(n); else { h.path = best; this.pendingTalk = n; }
      return true;
    }
    // walk onto a place's door (any open tile of it) by the shortest path; arriving opens it as usual
    walkToPlace(o) {
      const h = this.hero; if (!h || !o || !this.map) return false;
      if (this.overview) this.setOverview(false);
      const r = this.map.objectTiles(o);
      if (h.x >= r.x && h.y >= r.y && h.x < r.x + r.w && h.y < r.y + r.h) { if (this.opts.onAction) this.opts.onAction(); return true; }
      let best = null;
      for (let y = r.y; y < r.y + r.h; y++) for (let x = r.x; x < r.x + r.w; x++) {
        if (this.blocked(x, y)) continue;
        const p = this.map.findPath(h.x, h.y, x, y);
        if (p && (!best || p.length < best.length)) best = p;
      }
      if (!best) return false;
      h.path = best; this.pendingTalk = null;
      return true;
    }
    // people on this map with a quest mark over them: [{ npc, mark }]
    markedNpcs() { return this.npcs.filter(n => this.marks[n.key]).map(n => ({ npc: n, mark: this.marks[n.key] })); }
    _tap(e) {
      if (!this.map || !this.hero || this.paused) return;
      const { x: tx, y: ty } = this._tileAt(e);
      const h = this.hero;
      if (this.overview) this.setOverview(false);
      // tapping an NPC (or the tile above their feet) walks next to them, then talks
      const n = this.npcs.find(n => n.x === tx && (n.y === ty || n.y === ty + 1));
      if (n) { this.walkToNpc(n); return; }
      if (tx === h.x && ty === h.y && this.opts.onAction) { this.opts.onAction(); return; }
      const p = this.map.findPath(h.x, h.y, tx, ty);
      if (p) { h.path = p; this.pendingTalk = null; }
      else this.nope = { x: tx, y: ty, until: performance.now() + 700 };   // can't get there: a brief red mark
    }
    _tileAt(e) {
      const dpr = window.devicePixelRatio || 1, cam = this.camera(), T = this.map.tilewidth, r = this.canvas.getBoundingClientRect();
      return { x: Math.floor(((e.clientX - r.left) * dpr + cam.x) / this.scale / T), y: Math.floor(((e.clientY - r.top) * dpr + cam.y) / this.scale / T) };
    }
  }

  root.HMMapView = MapView;
})(typeof self !== 'undefined' ? self : this);
