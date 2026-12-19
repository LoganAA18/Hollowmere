// Hollowmere client. Plain JS, no build step. All game rules run on the server;
// this file only draws screens and sends the player's choices.
(() => {
  'use strict';

  // ---------- tiny DOM helper (always uses textContent, never innerHTML for data) ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style') el.setAttribute('style', v);
      else el.setAttribute(k, v === true ? (k.startsWith('aria-') ? 'true' : '') : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const svg = d => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); p.setAttribute('d', d); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); s.append(p); return s; };
  const ICONS = {
    town: 'M3 21h18M5 21V10l7-6 7 6v11M9 21v-6h6v6',
    explore: 'M12 3l2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
    hero: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c1-4 4-6 8-6s7 2 8 6',
    bag: 'M5 8h14l-1 13H6zM9 8V6a3 3 0 0 1 6 0v2',
    social: 'M4 5h16v11H9l-5 4z',
  };

  // ---------- state ----------
  const S = {
    token: load('hm.token'),
    ws: null, connected: false, retry: 0,
    me: null, clan: null, battle: null, creation: null, content: null,
    online: [], chat: { global: [], clan: [] }, unread: false,
    market: [], clans: [], trades: [], peek: null,
    tab: 'town', socialTab: 'chat', chatChannel: 'global', chatDraft: '',
    pub: null, pubDraft: '', // the pub you are sitting in: { id, name, people, messages }
    createPick: { race: null, name: '' },
    spend: {}, // stat points picked on the Hero page but not confirmed yet
    sheet: null, target: null,
    map: { id: null, obj: null, loading: null, pending: null, place: null },
  };
  function load(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }

  // ---------- networking ----------
  async function auth(route, username, password) {
    const r = await fetch(`api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || 'Could not reach the server.');
    return body.token;
  }

  function connect() {
    if (!S.token) return render();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = new URL(`ws?token=${encodeURIComponent(S.token)}`, location.href);
    url.protocol = proto;
    const ws = new WebSocket(url);
    S.ws = ws;
    ws.onopen = () => { S.connected = true; S.retry = 0; send({ t: 'hello' }); render(); };
    ws.onmessage = e => onMessage(JSON.parse(e.data));
    ws.onclose = () => {
      if (S.ws !== ws) return;
      S.connected = false; S.ws = null;
      if (!S.token) return render();
      const wait = Math.min(10000, 500 * 2 ** S.retry++);
      setTimeout(connect, wait);
      render();
    };
  }

  function send(msg) {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(msg));
    else toast('Not connected yet.', true);
  }

  function onMessage(m) {
    switch (m.t) {
      case 'auth.failed': S.token = null; store('hm.token', null); S.ws = null; render(); break;
      case 'kicked': S.token = null; store('hm.token', null); toast(m.reason, true); render(); break;
      case 'state': {
        const wasBattle = S.battle, wasMe = S.me;
        S.me = m.me; S.clan = m.clan; S.battle = m.battle; S.creation = m.content || S.creation;
        if (m.battle && !wasBattle) S.tab = 'explore';
        render();
        if (!wasMe && S.me) window.scrollTo(0, 0);
        break;
      }
      case 'content': S.content = m.content; render(); break;
      case 'online': S.online = m.players; if (S.tab === 'social') render(); break;
      case 'chat.history': S.chat[m.channel === 'global' ? 'global' : 'clan'] = m.messages; render(); break;
      case 'chat': {
        const key = m.channel === 'global' ? 'global' : 'clan';
        S.chat[key].push(m.message);
        if (S.chat[key].length > 200) S.chat[key].shift();
        if (S.tab === 'social' && S.socialTab === 'chat' && S.chatChannel === key) appendChat(m.message);
        else { S.unread = true; renderTabs(); }
        break;
      }
      case 'market': S.market = m.listings; render(); break;
      case 'trades': S.trades = m.trades; render(); break;
      case 'tradePeek': S.peek = m; render(); break;
      case 'clans': S.clans = m.clans; S.clanCharters = m.charters || []; render(); break;
      case 'map.state': onMapState(m); break;
      case 'map.moved': if (MV && S.map.obj) MV.upsertPlayer(m.player); break;
      case 'map.left': if (MV) MV.removePlayer(m.name); break;
      case 'map.pos': if (MV) MV.correct(m.x, m.y); updatePlaceBar(); break;
      case 'map.event': S.sheet = { visitor: m }; render(); break;
      case 'map.use': enterPlace(m); break;
      case 'pub.state': S.pub = { id: m.pub.id, name: m.pub.name, people: m.people, messages: m.messages }; if (S.sheet === 'pub') render(); break;
      case 'pub.people':
        if (!S.pub) break;
        S.pub.people = m.people;
        if (m.notice) S.pub.messages.push({ name: '*', text: m.notice });
        if (S.sheet === 'pub') render();
        break;
      case 'pub.chat':
        if (!S.pub) break;
        S.pub.messages.push(m.message);
        if (S.pub.messages.length > 200) S.pub.messages.shift();
        if (S.sheet === 'pub') appendChat(m.message, 'pubmsgs');
        break;
      case 'pub.left': S.pub = null; if (S.sheet === 'pub') { S.sheet = null; render(); } break;
      case 'map.travel': startTravel(m); break;
      case 'toast': toast(m.message); break;
      case 'error': toast(m.message, true); break;
    }
  }

  let toastTimer;
  function toast(text, bad) {
    const t = document.getElementById('toast');
    t.textContent = text; t.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, 2600);
  }

  // ---------- helpers ----------
  // Level 1 race sprite, drawn at a whole-number scale so the pixels stay crisp.
  const raceSprite = (race, cls = '') => h('img', { class: 'sprite ' + cls, src: `sprites/races/${race}.png`, alt: '', draggable: 'false' });
  const raceName = id => ((S.content && S.content.races || S.creation && S.creation.races || []).find(r => r.id === id) || {}).name || '';
  const item = id => (S.content && S.content.items[id]) || { name: id, type: '?', price: 0 };
  const capw = w => (w ? w[0].toUpperCase() + w.slice(1) : '');
  const petLine = p => `Lv ${p.level} ${capw(p.quality)} ${(S.content && S.content.monsters[p.id] ? S.content.monsters[p.id].name : p.id)}` + (p.bond ? ` · bond ${p.bond}` : '');
  const allMyPets = () => [...(S.me.pets || []), ...(S.me.stable || [])];
  // an item's name, colored by its rarity (Common grey ... Mythic orange)
  const rarityOf = id => { const r = item(id).rarity; return r && S.content.rarities && S.content.rarities.find(x => x.id === r); };
  const itemName = (id, suffix = '') => {
    const r = rarityOf(id);
    if (r && r.shadow) // One of One: black name with a shadow tag
      return h('span', null, h('b', { style: 'color:#0b0b0b;text-shadow:0 0 2px #fff,0 0 6px rgba(255,255,255,.55)' }, item(id).name + suffix), ' ',
        h('span', { class: 'pill', style: 'background:#000;color:#fff;box-shadow:0 0 8px 2px rgba(0,0,0,.85);font-size:.7em' }, 'One of One'));
    return h('b', r ? { style: `color:${r.color}` } : null, item(id).name + suffix);
  };
  const EQUIP_SLOTS = ['weapon', 'armor', 'charm'];
  const zoneName = id => (S.content && S.content.zones.find(z => z.id === id) || {}).name || id;
  function bar(kind, cur, max, label) {
    const pct = max > 0 ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    return h('div', null,
      h('div', { class: 'barlabel' }, h('span', null, label), h('span', null, `${cur} / ${max}`)),
      h('div', { class: `bar ${kind}` }, h('i', { style: `width:${pct}%` })));
  }

  // ---------- render ----------
  const app = document.getElementById('app');
  function render() {
    const focusedId = document.activeElement && document.activeElement.id;
    const focusedChat = focusedId === 'chatbox';
    app.replaceChildren();
    if (!S.token) return app.append(authScreen());
    if (!S.connected && !S.me) return app.append(h('div', { class: 'hero-title' }, h('h1', null, 'Hollowmere'), h('p', { class: 'muted' }, 'Connecting...')));
    if (!S.connected) app.append(h('div', { class: 'conn' }, 'Reconnecting...'));
    if (!S.me) { if (S.creation) app.append(createScreen()); return; }
    if (!S.content) return;
    app.append(topBar());
    const screen = h('main', { class: 'screen' });
    const views = { town: townView, explore: exploreView, hero: heroView, bag: bagView, social: socialView };
    screen.append(views[S.tab]());
    app.append(screen, tabsEl());
    if (S.sheet) app.append(sheetEl());
    if (S.tab === 'social' && S.socialTab === 'chat') {
      const msgs = document.getElementById('msgs'); if (msgs) msgs.scrollTop = msgs.scrollHeight;
      if (focusedChat) { const box = document.getElementById('chatbox'); box && box.focus(); }
    }
    if (S.sheet === 'pub') {
      const msgs = document.getElementById('pubmsgs'); if (msgs) msgs.scrollTop = msgs.scrollHeight;
      if (focusedId === 'pubbox') { const box = document.getElementById('pubbox'); box && box.focus(); }
    }
    if (S.tab === 'explore' && S.battle) { const log = document.getElementById('blog'); if (log) log.scrollTop = log.scrollHeight; }
  }

  function renderTabs() { const old = document.querySelector('.tabs'); if (old) old.replaceWith(tabsEl()); }

  function topBar() {
    const m = S.me;
    return h('header', { class: 'top' },
      h('div', { class: 'row' },
        h('span', { class: 'name' }, m.name, S.clan ? h('span', { class: 'muted small' }, ` [${S.clan.tag}]`) : null),
        h('span', { class: 'small muted' }, `Lv ${m.level} ${m.title} · `, h('span', { class: 'gold' }, `${m.gold} g`))),
      h('div', { class: 'bars' },
        bar('hp', m.hp, m.stats.hp, 'HP'), bar('mp', m.mp, m.stats.mp, 'MP')));
  }

  function tabsEl() {
    const tab = (id, label) => h('button', { 'aria-current': S.tab === id ? 'page' : null,
      onclick: () => { S.tab = id; if (id === 'social') S.unread = false; S.sheet = null; render(); window.scrollTo(0, 0); } },
      svg(ICONS[id]), label, id === 'social' && S.unread ? h('span', { class: 'dot' }) : null);
    return h('nav', { class: 'tabs' }, h('div', { class: 'inner' },
      tab('town', 'Town'), tab('explore', S.battle && !S.battle.over ? 'Fight!' : 'Explore'), tab('hero', 'Hero'), tab('bag', 'Bag'), tab('social', 'Social')));
  }

  // ---------- auth ----------
  function authScreen() {
    let mode = 'login';
    const err = h('div', { class: 'err' });
    const u = h('input', { autocomplete: 'username', autocapitalize: 'none', maxlength: 20, placeholder: 'Username' });
    const p = h('input', { type: 'password', autocomplete: 'current-password', maxlength: 200, placeholder: 'Password' });
    const submit = h('button', { class: 'btn primary block', type: 'submit', style: 'margin-top:16px' }, 'Sign in');
    const seg = h('div', { class: 'seg' });
    const setMode = m => {
      mode = m; submit.textContent = m === 'login' ? 'Sign in' : 'Create account';
      p.setAttribute('autocomplete', m === 'login' ? 'current-password' : 'new-password');
      seg.replaceChildren(
        h('button', { type: 'button', 'aria-pressed': m === 'login', onclick: () => setMode('login') }, 'Sign in'),
        h('button', { type: 'button', 'aria-pressed': m === 'register', onclick: () => setMode('register') }, 'New account'));
      err.textContent = '';
    };
    setMode('login');
    const form = h('form', { onsubmit: async e => {
      e.preventDefault(); err.textContent = ''; submit.disabled = true;
      try { S.token = await auth(mode, u.value.trim(), p.value); store('hm.token', S.token); connect(); }
      catch (x) { err.textContent = x.message; submit.disabled = false; }
    } }, seg, h('label', null, 'Username'), u, h('label', null, 'Password'), p, submit, err);
    return h('div', { class: 'screen' },
      h('div', { class: 'hero-title' }, h('h1', null, 'Hollowmere'), h('p', { class: 'sub' }, 'A lamp-lit town. A drowned frontier. Other wanderers.')),
      h('div', { class: 'card' }, form));
  }

  // ---------- character creation ----------
  function createScreen() {
    const c = S.creation, pick = S.createPick;
    const fmtBonus = b => Object.entries(b).map(([k, v]) => `${v > 0 ? '+' : ''}${v} ${(c.statNames && c.statNames[k]) || k.toUpperCase()}`).join(', ');
    const name = h('input', { value: pick.name, maxlength: 16, placeholder: 'Your name', autocapitalize: 'words',
      oninput: e => { pick.name = e.target.value; } });
    const ready = pick.race;
    return h('div', { class: 'screen', style: 'padding-bottom:32px' },
      h('h1', { style: 'margin-top:20px' }, 'Who are you?'),
      h('p', { class: 'muted' }, `Pick your people. Everyone starts as a Novice and chooses a class at level ${c.classLevel || 10}.`),
      h('div', { class: 'section-title' }, 'People'),
      h('div', { class: 'race-grid' }, c.races.map(r => h('div', { class: 'card pick race', role: 'button', tabindex: 0, 'aria-pressed': pick.race === r.id,
        onclick: () => { pick.race = r.id; render(); } },
        h('div', { class: 'race-art' }, raceSprite(r.id)),
        h('div', { class: 'race-info' }, h('h3', null, r.name), h('p', { class: 'muted small' }, r.blurb), h('span', { class: 'pill' }, fmtBonus(r.bonus)), h('p', { class: 'small' }, h('b', null, r.signature), ` · ${r.passive} ${r.twist}`))))),
      h('div', { class: 'section-title' }, 'Name'), name,
      h('button', { class: 'btn primary block', style: 'margin-top:16px', disabled: !ready,
        onclick: () => send({ t: 'char.create', name: pick.name, race: pick.race }) }, ready ? 'Begin' : 'Pick a people'),
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: logout }, 'Sign out'));
  }

  // ---------- town (walkable map) ----------
  // One map view lives for the whole session; the Town tab re-attaches its canvas.
  let MV = null, mapEl = null;
  function mapView() {
    if (MV) return MV;
    const canvas = h('canvas', { class: 'mapcanvas', 'aria-label': 'Town map. Use arrow keys or tap to walk.' });
    const placeBar = h('div', { class: 'placebar', id: 'placebar', hidden: true });
    const pad = h('div', { class: 'pad', 'aria-hidden': 'true' }, ['up', 'left', 'right', 'down'].map(d => {
      const b = h('button', { 'data-d': d }, { up: '▲', down: '▼', left: '◀', right: '▶' }[d]);
      b.addEventListener('pointerdown', e => { e.preventDefault(); MV.press(d); b.setPointerCapture(e.pointerId); });
      for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(ev, () => MV.release(d));
      return b;
    }));
    const mapBtn = h('button', { class: 'chip', onclick: () => { MV.setOverview(!MV.overview); mapBtn.textContent = MV.overview ? 'Close map' : 'Map'; } }, 'Map');
    mapEl = h('div', { class: 'townmap' }, canvas, h('div', { class: 'maphud' }, h('span', { class: 'chip', id: 'mapwhere' }, ''), mapBtn), placeBar, pad);
    MV = new HMMapView(canvas, {
      spriteBase: 'sprites/map/',
      onStep: (x, y) => send({ t: 'map.step', x, y }),
      onArrive: () => { updatePlaceBar(); autoEnter(); },
      onTalk: n => { S.sheet = { npc: n }; render(); },
      onAction: () => { if (S.map.place) send({ t: 'map.use' }); },
    });
    window.__hmGame = { mv: MV };   // handy for testing in the console
    return MV;
  }
  async function onMapState(m) {
    mapView();
    S.map.pending = m;
    if (S.map.id !== m.map || !S.map.obj) {
      if (S.map.loading === m.map) return;
      S.map.loading = m.map;
      try {
        const obj = await HMMap.load(`maps/${m.map}.json`);
        S.map.obj = obj; S.map.id = m.map; MV.setMap(obj);
      } catch (e) { toast('Could not load the town map.', true); return; }
      finally { S.map.loading = null; }
    }
    const p = S.map.pending;
    MV.setHero({ x: p.x, y: p.y, sprite: p.sprite, name: S.me ? S.me.name : 'You' });
    MV.setPlayers(p.players || []);
    updatePlaceBar();
    S.map.entered = S.map.place; // arriving on a door doesn't walk you straight back in
    endTravel();
    if (S.tab === 'town') render();
  }
  function updatePlaceBar() {
    const bar = document.getElementById('placebar');
    if (!MV || !MV.hero || !S.map.obj) return;
    const pl = S.map.obj.placeAt(MV.hero.x, MV.hero.y);
    S.map.place = pl;
    const where = document.getElementById('mapwhere');
    if (where) where.textContent = HMMap.props(S.map.obj.json).name || (S.content && S.content.town.name) || '';
    if (!bar) return;
    bar.replaceChildren();
    if (pl) {
      bar.append(h('button', { class: 'btn primary', onclick: () => send({ t: 'map.use' }) }, pl.text || `Enter ${pl.name}`));
      bar.hidden = false;
    } else bar.hidden = true;
  }
  // ---- walking into places ----
  // Stepping onto a door (and stopping there, or walking in with the keys) enters it.
  // Exits that lead to another map travel there; the server answers with map.travel.
  function autoEnter() {
    const pl = S.map.place, h = MV && MV.hero;
    if (!pl) { S.map.entered = null; return; }
    if (S.map.entered === pl.obj || !h || (h.path.length && !MV.held.size) || S.sheet || S.map.traveling) return;
    S.map.entered = pl.obj;
    h.path = []; MV.held.clear();
    send({ t: 'map.use' });
  }
  // A black curtain with the name of where you're going, over the map.
  function curtain() {
    let c = document.getElementById('curtain');
    if (!c) { c = h('div', { id: 'curtain', class: 'curtain' }, h('div', { class: 'curtain-name' }), h('div', { class: 'curtain-sub' })); document.body.append(c); }
    return c;
  }
  function showCurtain(name, sub) {
    const c = curtain();
    c.querySelector('.curtain-name').textContent = name || '';
    c.querySelector('.curtain-sub').textContent = sub || '';
    c.classList.add('on');
  }
  const hideCurtain = () => { const c = document.getElementById('curtain'); if (c) c.classList.remove('on'); };
  function startTravel(m) {
    S.map.traveling = { at: performance.now() };
    if (MV) MV.paused = true;
    showCurtain(m.name, m.via ? `via ${m.via}` : '');
  }
  function endTravel() {
    const t = S.map.traveling;
    if (!t) return;
    // keep the name card up long enough to read, then lift the curtain
    setTimeout(() => { S.map.traveling = null; if (MV) MV.paused = !!S.sheet; hideCurtain(); }, Math.max(0, 900 - (performance.now() - t.at)));
  }
  // Doors: a short fade with the building's name, then what's inside opens.
  function enterPlace(m) {
    if (m.action === 'exit') return openPlace(m);
    showCurtain(m.name, '');
    if (MV) MV.paused = true;
    setTimeout(() => { openPlace(m); setTimeout(hideCurtain, 120); }, 420);
  }

  // The server confirmed we are standing at a door: open what it leads to.
  function openPlace(m) {
    switch (m.action) {
      case 'inn': S.innName = m.name; S.sheet = 'inn'; break;
      case 'pub': S.sheet = 'pub'; break;
      case 'shop': S.shopName = m.name; S.sheet = 'shop'; break;
      case 'market': S.tab = 'social'; S.socialTab = 'market'; send({ t: 'market.browse' }); break;
      case 'clanhall': S.tab = 'social'; S.socialTab = 'clan'; send({ t: 'clan.list' }); break;
      case 'exit': S.tab = 'explore'; break;
      case 'smithy': S.shopName = m.name; S.sheet = 'shop'; break;
      default: S.sheet = { info: m.name };
    }
    render();
  }

  function townView() {
    const t = S.content.town;
    const mv = mapView();
    const view = h('div', null,
      mapEl,
      h('div', { class: 'section-title' }, 'Quick menu'),
      h('div', { class: 'list' },
        place('The Lantern Inn', 'Rest and recover.', h('button', { class: 'btn sm', onclick: () => { S.innName = null; S.sheet = 'inn'; render(); } }, 'Rest')),
        place("Odd Marten's Stall", 'Supplies, simple gear, and he buys anything.',
          h('button', { class: 'btn sm', onclick: () => { S.shopName = null; S.sheet = 'shop'; render(); } }, 'Trade')),
        place('Market Board', 'Buy from and sell to other players.',
          h('button', { class: 'btn sm', onclick: () => { S.tab = 'social'; S.socialTab = 'market'; send({ t: 'market.browse' }); render(); } }, 'Open')),
        place('Clan Hall', S.clan ? `You belong to ${S.clan.name}.` : 'Found or join a clan.',
          h('button', { class: 'btn sm', onclick: () => { S.tab = 'social'; S.socialTab = 'clan'; send({ t: 'clan.list' }); render(); } }, 'Visit')),
        place('Town Gate', 'Head out into the fen.',
          h('button', { class: 'btn sm primary', onclick: () => { S.tab = 'explore'; render(); } }, 'Leave'))),
      h('p', { class: 'muted small', style: 'margin-top:10px' }, `${t.name}: ${S.online.length} online.`));
    mv.paused = !!S.sheet;
    requestAnimationFrame(() => { mv.resize(); mv.start(); updatePlaceBar(); });
    return view;
  }
  function place(name, desc, action) {
    return h('div', { class: 'item' }, h('div', { class: 'meta' }, h('b', null, name), h('span', { class: 'muted small' }, desc)), h('div', { class: 'actions' }, action));
  }

  // ---------- explore & battle ----------
  function exploreView() {
    if (S.battle) return battleView();
    return h('div', null,
      h('h2', null, 'Beyond the gate'),
      h('p', { class: 'muted' }, 'Pick a place to hunt. Each search finds one creature.'),
      h('div', { class: 'list' }, S.content.zones.map(z => {
        const locked = S.me.level < z.minLevel;
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, z.name), h('span', { class: 'muted small' }, locked ? `Requires level ${z.minLevel}` : `${z.levels ? `Lv ${z.levels[0]}-${z.levels[1]} · ` : ''}${z.blurb}`)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: locked || S.me.hp <= 0, onclick: () => send({ t: 'fight.start', zone: z.id }) }, 'Hunt')));
      })),
      S.me.hp <= 0 ? h('p', { class: 'muted', style: 'margin-top:12px' }, "You're knocked out. Rest at the inn first.") : null);
  }

  function battleView() {
    const b = S.battle, m = S.me;
    const live = b.foes.filter(f => f.hp > 0);
    if (!live.find(f => f.key === S.target)) S.target = live[0] && live[0].key;
    const consumables = Object.entries(m.inventory).filter(([id]) => item(id).type === 'consumable' && !item(id).treat);
    const pills = fx => fx.map(e => h('span', { class: 'pill fx' + (e.bad ? ' bad' : ' good'), title: S.content.effects[e.id].desc }, `${e.name} ${e.turns}`));
    const foeCard = f => h('div', { class: 'card foe-mini' + (f.hp <= 0 ? ' down' : '') + (f.key === S.target && !b.over ? ' targeted' : ''),
      role: f.hp > 0 ? 'button' : null, tabindex: f.hp > 0 ? 0 : null, 'aria-pressed': f.key === S.target,
      onclick: f.hp > 0 ? () => { S.target = f.key; render(); } : null },
      h('div', { class: 'portrait' + (f.boss ? ' boss' : '') }, f.name[0]),
      h('div', { class: 'foe-info' },
        h('div', { class: 'row' }, h('b', null, f.name), f.rank && f.rank !== 'normal' ? h('span', { class: 'pill' + (f.rank === 'boss' ? ' fx bad' : '') }, f.rank === 'boss' ? 'Boss' : 'Elite') : null, h('span', { class: 'muted small' }, `Lv ${f.level}`)),
        bar('hp', f.hp, f.maxHp, f.hp > 0 ? 'HP' : 'Defeated'),
        f.effects.length ? h('div', { class: 'fxrow' }, pills(f.effects)) : null));
    return h('div', null,
      live.length > 1 && !b.over ? h('p', { class: 'muted small' }, 'Tap a creature to target it.') : null,
      h('div', { class: 'foes' }, b.foes.map(foeCard)),
      h('div', { class: 'turnbar small' },
        h('span', { class: 'muted' }, `Round ${b.round} · `),
        b.over ? h('span', null, 'Fight over') : b.yourTurn ? h('b', { class: 'gold' }, 'Your turn') : h('span', null, '...'),
        b.next && b.next.length && !b.over ? h('span', { class: 'muted' }, `  ·  Next: ${b.next.slice(0, 4).join(', ')}`) : null),
      h('div', { class: 'fxrow' },
        m.cls === 'warden' ? h('span', { class: 'pill' }, `Resolve ${b.me.resolve}/5`) : null,
        m.cls === 'duelist' ? h('span', { class: 'pill' }, `Combo ${b.me.combo}/5`) : null,
        m.race === 'automaton' ? h('span', { class: 'pill' }, `Charge ${b.me.charge}/3`) : null,
        b.pet ? h('span', { class: 'pill' + (b.pet.down ? ' fx bad' : '') }, b.pet.down ? `${b.pet.name}: knocked out` : `${b.pet.name} ${b.pet.hp}/${b.pet.maxHp} HP`) : null,
        b.spirit ? h('span', { class: 'pill fx good' }, 'Spirit beast') : null,
        pills(b.me.effects)),
      h('div', { class: 'log', id: 'blog' }, b.log.map(line => h('p', null, line))),
      b.over
        ? h('div', { class: 'btnrow dock' },
            h('button', { class: 'btn', onclick: () => { send({ t: 'fight.leave' }); S.tab = 'town'; } }, b.place ? 'Keep walking' : 'Back to town'),
            b.place ? null : h('button', { class: 'btn primary', disabled: m.hp <= 0 || b.result === 'defeat', onclick: () => { send({ t: 'fight.leave' }); send({ t: 'fight.start', zone: b.zone }); } }, 'Hunt again'))
        : h('div', { class: 'actions-grid dock' },
            h('button', { class: 'btn primary', disabled: !b.yourTurn, onclick: () => act({ type: 'attack', target: S.target }) }, 'Attack'),
            h('button', { class: 'btn', disabled: !b.yourTurn, onclick: () => { S.sheet = 'skills'; render(); } }, `Skills (${m.skills.length})`),
            h('button', { class: 'btn', disabled: !b.yourTurn || !consumables.length, onclick: () => { S.sheet = 'battleItems'; render(); } }, 'Item'),
            h('button', { class: 'btn', disabled: !b.yourTurn, onclick: () => act({ type: 'tame', target: S.target }) }, 'Tame'),
            h('button', { class: 'btn', disabled: !b.yourTurn, title: 'Brace: take much less damage for 2 turns (good against a big wind-up)', onclick: () => act({ type: 'guard' }) }, 'Guard'),
            b.pet && b.pet.together && !b.pet.down ? h('button', { class: 'btn primary', disabled: !b.yourTurn, title: 'Bond 10 combo with your companion, once per fight', onclick: () => act({ type: 'together', target: S.target }) }, 'Together') : null,
            h('button', { class: 'btn', disabled: !b.yourTurn, onclick: () => act({ type: 'flee' }) }, 'Flee')));
  }
  function skillsSheet(close) {
    const m = S.me;
    const b = S.battle, round = b.round || 1, readyAt = b.readyAt || {};
    // why a skill can't be pressed right now (short label for the button), or ''
    const wait = sk => {
      if (sk.once && b.used.includes(sk.id)) return 'Used';
      if (round < (sk.fromRound || 1)) return `Round ${sk.fromRound}`;
      if (round < (readyAt[sk.id] || 0)) return `${readyAt[sk.id] - round} turn${readyAt[sk.id] - round > 1 ? 's' : ''}`;
      if (m.mp < sk.mp) return 'No MP';
      return '';
    };
    const cdText = sk => sk.once ? 'once per fight' : sk.cd ? `cooldown ${sk.cd}` : 'no cooldown';
    return h('div', null, h('h2', null, 'Skills'), h('div', { class: 'list' }, m.skills.map(sk => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, `${sk.name} · ${sk.mp} MP`),
        h('span', { class: 'muted small' }, `${sk.desc} (${cdText(sk)}${sk.fromRound ? `, from round ${sk.fromRound}` : ''})`)),
      h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: !!wait(sk),
        onclick: () => { act({ type: 'skill', skill: sk.id, target: S.target }); close(); } }, wait(sk) || 'Use'))))));
  }
  function act(action) { send({ t: 'fight.act', action }); }

  // ---------- hero ----------
  function heroView() {
    const m = S.me, s = m.stats;
    const stat = (k, label) => h('div', { class: 'stat' }, h('b', null, s[k]), h('span', null, label));
    const pct = v => `${Math.round(v * 100)}%`;
    const eq = slot => {
      const id = m.equipment[slot];
      return h('div', { class: 'item' }, h('div', { class: 'meta' }, h('span', { class: 'muted small' }, { weapon: 'Weapon', armor: 'Armor', charm: 'Charm' }[slot]),
        id ? itemName(id) : h('b', null, 'Nothing'), id ? h('span', { class: 'muted small' }, item(id).desc) : null),
        id ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.unequip', slot }) }, 'Remove') : null);
    };
    return h('div', null,
      h('div', { class: 'hero-card' }, raceSprite(m.race, 'hero'),
        h('div', null, h('h2', null, m.name),
          h('p', { class: 'muted' }, `Level ${m.level} ${raceName(m.race)} ${m.title}`), h('p', { class: 'muted small' }, `${m.wins} victories`))),
      bar('xp', m.xp, m.xpNext, 'XP to next level'),
      growthCards(),
      h('div', { class: 'section-title' }, m.points ? `Stats (${m.points - pendingTotal()} points to spend)` : 'Stats'),
      statAllocator(),
      h('div', { class: 'section-title' }, 'Skills'),
      h('p', { class: 'muted small' }, `${m.raceKit.passive} ${m.raceKit.twist}`),
      m.pathPassive ? h('p', { class: 'muted small' }, h('b', null, `${m.pathPassive.name}: `), m.pathPassive.text) : null,
      h('div', { class: 'list' }, m.skills.map(sk => h('div', { class: 'item' }, h('div', { class: 'meta' }, h('b', null, `${sk.name} · ${sk.mp} MP`), h('span', { class: 'muted small' }, `${sk.desc} (${sk.once ? 'once per fight' : sk.cd ? `cooldown ${sk.cd}` : 'no cooldown'}${sk.fromRound ? `, from round ${sk.fromRound}` : ''})`))))),
      m.upcomingSkills.length ? h('p', { class: 'muted small', style: 'margin-top:6px' }, 'Coming up: ' + m.upcomingSkills.map(u => `${u.name} (Lv ${u.level})`).join(', ')) : null,
      h('div', { class: 'section-title' }, 'In a fight'),
      h('div', { class: 'stats' }, stat('hp', 'Max HP'), stat('mp', 'Max MP'), stat('atk', 'Attack'), stat('matk', 'Spell power'),
        stat('def', s.armor != null ? `Defense (${s.armor} armor)` : 'Defense'), stat('mdef', s.ward != null ? `Ward (${s.ward} class)` : 'Magic defense'), stat('spd', 'Speed'),
        h('div', { class: 'stat' }, h('b', null, pct(s.dodge)), h('span', null, 'Dodge')),
        h('div', { class: 'stat' }, h('b', null, pct(s.crit)), h('span', null, 'Critical'))),
      h('div', { class: 'section-title' }, 'Equipped'),
      h('div', { class: 'list' }, eq('weapon'), eq('armor'), eq('charm')),
      h('div', { class: 'section-title' }, 'Companion with you'),
      m.pets.length ? h('div', { class: 'list' }, m.pets.map(p => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, `Lv ${p.level} ${p.quality ? p.quality[0].toUpperCase() + p.quality.slice(1) + ' ' : ''}${S.content.monsters[p.id].name} · ${p.hp}/${p.maxHp} HP${m.activePet === p.uid ? ' · with you' : ''}`)),
        h('div', { class: 'actions' },
          m.activePet === p.uid ? null : h('button', { class: 'btn sm', onclick: () => send({ t: 'pet.active', uid: p.uid }) }, 'Bring'),
          h('button', { class: 'btn sm', onclick: () => { S.sheet = { pet: p.uid }; render(); } }, 'More')))))
        : h('p', { class: 'muted small' }, 'Weaken a creature in a fight, then choose Tame. Lower HP means a better chance.'),
      h('div', { class: 'section-title' }, `Stable (${(m.stable || []).length}/${m.stableSlots || 2})`),
      (m.stable || []).length ? h('div', { class: 'list' }, m.stable.map(p => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, `Lv ${p.level} ${p.quality ? p.quality[0].toUpperCase() + p.quality.slice(1) + ' ' : ''}${S.content.monsters[p.id].name}`)),
        h('div', { class: 'actions' },
          h('button', { class: 'btn sm', onclick: () => send({ t: 'stable.take', uid: p.uid }) }, m.pets.length >= (m.maxPets || 1) ? 'Swap in' : 'Take'),
          h('button', { class: 'btn sm', onclick: () => { S.sheet = { pet: p.uid }; render(); } }, 'More')))))
        : h('p', { class: 'muted small' }, 'Companions you store here wait safely in town.'),
      m.nextStableCost != null
        ? h('button', { class: 'btn block', style: 'margin-top:8px', disabled: m.gold < m.nextStableCost, onclick: () => send({ t: 'stable.buy' }) }, `Buy a stable space (${m.nextStableCost} gold)`)
        : h('p', { class: 'muted small' }, 'Your stable is as big as it gets.'),
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { S.sheet = 'breed'; render(); } }, 'Breeding pen'),
      (m.eggs || []).length ? [h('div', { class: 'section-title' }, 'Eggs'), h('div', { class: 'list' }, m.eggs.map(e => {
        const left = e.hatchAt - Date.now();
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${S.content.monsters[e.id].name} egg`), h('span', { class: 'muted small' }, left > 0 ? `Hatches in ${Math.ceil(left / 60000)} min` : 'Ready to hatch!')),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: left > 0, onclick: () => send({ t: 'stable.hatch', eid: e.eid }) }, 'Hatch')));
      }))] : null,
      h('button', { class: 'btn block', style: 'margin-top:24px', onclick: logout }, 'Sign out'));
  }

  // ---------- growth: stat points, class, path ----------
  const pendingTotal = () => Object.values(S.spend).reduce((a, b) => a + b, 0);
  function statAllocator() {
    const m = S.me, R = S.content.rules.stats;
    const left = m.points - pendingTotal();
    const rows = R.keys.map(k => {
      const add = S.spend[k] || 0;
      const own = R.start + (m.alloc[k] || 0) + add;
      const atCap = own >= R.cap;
      return h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${R.names[k]}  ${m.stats[k] + add}`, add ? h('span', { class: 'gold' }, `  (+${add})`) : null),
          h('span', { class: 'muted small' }, `${STAT_HELP[k]} · your points ${own}/${R.cap}${m.stats[k] + add > R.softCap ? ' · past soft cap' : ''}`)),
        m.points ? h('div', { class: 'actions' },
          h('button', { class: 'btn sm', disabled: !add, 'aria-label': `Remove a point from ${R.names[k]}`, onclick: () => { S.spend[k] = add - 1; if (!S.spend[k]) delete S.spend[k]; render(); } }, '−'),
          h('button', { class: 'btn sm', disabled: left <= 0 || atCap, 'aria-label': `Add a point to ${R.names[k]}`, onclick: () => { S.spend[k] = add + 1; render(); } }, '+')) : null);
    });
    const spent = R.keys.some(k => m.alloc[k]);
    const hasDraught = (m.inventory[S.content.rules.resetItem] || 0) > 0;
    return h('div', null,
      h('div', { class: 'list' }, rows),
      pendingTotal() ? h('div', { class: 'btnrow', style: 'margin-top:8px' },
        h('button', { class: 'btn', onclick: () => { S.spend = {}; render(); } }, 'Undo'),
        h('button', { class: 'btn primary', onclick: () => { send({ t: 'stats.spend', alloc: S.spend }); S.spend = {}; } }, `Confirm ${pendingTotal()} points`)) : null,
      spent ? h('p', { class: 'muted small', style: 'margin-top:8px' },
        m.freeReset ? 'You have one free stat reset. ' : hasDraught ? '' : `Reset all points with an ${item(S.content.rules.resetItem).name} from the trader. `,
        (m.freeReset || hasDraught) ? h('button', { class: 'btn sm', onclick: () => send({ t: 'stats.reset' }) }, m.freeReset ? 'Use free reset' : 'Drink to reset') : null) : null);
  }
  const STAT_HELP = { str: 'weapon damage', agi: 'speed, dodge, crits', int: 'spell power, mana', vit: 'health, defense', spi: 'healing, magic defense, mana', luk: 'drops, taming, crits' };
  const focusText = f => Object.entries(f).sort((a, b) => b[1] - a[1]).map(([k]) => S.content.rules.stats.names[k]).join(', ');
  function growthCards() {
    const m = S.me;
    if (m.canChooseClass) return h('div', null,
      h('div', { class: 'section-title' }, 'Choose your class'),
      h('p', { class: 'muted small' }, 'This is for good. Each class gives bonus stats now and at every promotion.'),
      S.content.classes.map(k => h('div', { class: 'card' },
        h('h3', null, k.name), h('p', { class: 'muted small' }, k.blurb),
        h('p', { class: 'small' }, `Bonus stats go to: ${focusText(k.focus)} · Your skills: ${m.classPreview[k.id].map(x => `${x.name} (Lv ${x.level})`).join(', ')}`),
        h('button', { class: 'btn sm primary', onclick: () => send({ t: 'class.choose', cls: k.id }) }, `Become a ${k.name}`))));
    if (m.canChoosePath) {
      const k = S.content.classes.find(c => c.id === m.cls);
      return h('div', null,
        h('div', { class: 'section-title' }, 'Choose your path'),
        h('p', { class: 'muted small' }, 'Your path decides your looks and titles at 25, 50, 75 and 100. You also get one free stat reset.'),
        k.paths.map(pt => h('div', { class: 'card' },
          h('h3', null, pt.name), h('p', { class: 'muted small' }, pt.blurb),
          h('p', { class: 'small' }, `${(pt.raceForms[m.race] || pt.forms).join(' → ')} · Bonus stats: ${focusText(pt.focus)} · Skills: ${m.pathPreview[pt.id].map(x => `${x.name} (Lv ${x.level})`).join(', ')}`),
          h('button', { class: 'btn sm primary', onclick: () => send({ t: 'path.choose', path: pt.id }) }, `Walk the ${pt.name} path`))));
    }
    return null;
  }

  // ---------- bag ----------
  function bagView() {
    const m = S.me;
    const entries = Object.entries(m.inventory).sort((a, b) => item(a[0]).type.localeCompare(item(b[0]).type) || (item(b[0]).level || 0) - (item(a[0]).level || 0));
    return h('div', null,
      h('h2', null, 'Bag'), h('p', { class: 'muted' }, `${entries.length} of 40 slots used`),
      entries.length ? h('div', { class: 'list' }, entries.map(([id, n]) => {
        const it = item(id);
        const canUse = it.type === 'consumable' && !it.tame;
        const canEquip = EQUIP_SLOTS.includes(it.type);
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, itemName(id, n > 1 ? ` ×${n}` : ''), h('span', { class: 'muted small' }, it.desc)),
          h('div', { class: 'actions' },
            canUse ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.use', item: id }) }, 'Use') : null,
            canEquip ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.equip', item: id }) }, 'Equip') : null,
            h('button', { class: 'btn sm', onclick: () => { S.sheet = { listItem: id }; render(); } }, 'Sell')));
      })) : h('p', { class: 'muted' }, 'Empty.'));
  }

  // ---------- social: chat, players, market, clan ----------
  function socialView() {
    const sub = (id, label, onOpen) => h('button', { 'aria-pressed': S.socialTab === id, onclick: () => { S.socialTab = id; onOpen && onOpen(); render(); } }, label);
    const body = { chat: chatView, players: playersView, market: marketView, clan: clanView }[S.socialTab]();
    return h('div', null,
      h('div', { class: 'seg' }, sub('chat', 'Chat'), sub('players', `Online ${S.online.length}`),
        sub('market', 'Market', () => send({ t: 'market.browse' })), sub('clan', 'Clan', () => send({ t: 'clan.list' }))),
      body);
  }

  function chatLine(msg) {
    if (msg.name === '*') return h('p', { class: 'sys' }, msg.text);
    return h('p', null, h('b', null, msg.name), ' ', msg.text);
  }
  function appendChat(msg, boxId = 'msgs') {
    const box = document.getElementById(boxId); if (!box) return;
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    box.append(chatLine(msg));
    if (atBottom) box.scrollTop = box.scrollHeight;
  }
  function chatView() {
    const key = S.chatChannel;
    const input = h('input', { id: 'chatbox', maxlength: 200, placeholder: key === 'clan' ? 'Message your clan' : 'Say something to everyone',
      value: S.chatDraft, oninput: e => { S.chatDraft = e.target.value; }, enterkeyhint: 'send' });
    return h('div', { class: 'chat' },
      S.clan ? h('div', { class: 'seg', style: 'margin-bottom:8px' },
        h('button', { 'aria-pressed': key === 'global', onclick: () => { S.chatChannel = 'global'; render(); } }, 'Everyone'),
        h('button', { 'aria-pressed': key === 'clan', onclick: () => { S.chatChannel = 'clan'; render(); } }, `Clan [${S.clan.tag}]`)) : null,
      h('div', { class: 'msgs', id: 'msgs' }, S.chat[key].length ? S.chat[key].map(chatLine) : h('p', { class: 'muted' }, 'No messages yet.')),
      h('form', { onsubmit: e => { e.preventDefault(); const text = S.chatDraft.trim(); if (!text) return;
        send({ t: 'chat.send', channel: key, text }); S.chatDraft = ''; input.value = ''; } },
        input, h('button', { class: 'btn primary', type: 'submit' }, 'Send')));
  }

  function playersView() {
    return h('div', { class: 'list' }, S.online.map(p => h('div', { class: 'item' },
      p.raceId ? h('div', { class: 'thumb' }, raceSprite(p.raceId)) : null,
      h('div', { class: 'meta' }, h('b', null, p.name, p.clan ? h('span', { class: 'muted small' }, ` [${p.clan}]`) : null),
        h('span', { class: 'muted small' }, `Lv ${p.level} ${p.race} ${p.title}`)),
      p.name.toLowerCase() === S.me.name.toLowerCase() ? null : h('div', { class: 'actions' },
        h('button', { class: 'btn sm', onclick: () => { S.peek = null; send({ t: 'trade.peek', name: p.name }); S.sheet = { trade: p.name }; render(); } }, 'Trade')))));
  }

  function sideText(side) {
    const parts = [];
    for (const pt of side.petInfo || []) parts.push(pt);
    if (side.pets && side.pets.length && !(side.petInfo || []).length) parts.push(`${side.pets.length} companion(s)`);
    for (const [id, q] of Object.entries(side.items || {})) parts.push(`${q} × ${item(id).name}`);
    if (side.gold) parts.push(`${side.gold} gold`);
    return parts.join(', ') || 'nothing';
  }
  function tradesView() {
    if (!S.tradesAsked) { S.tradesAsked = true; send({ t: 'trade.list' }); }
    const me = S.me.name.toLowerCase();
    if (!S.trades.length) return null;
    return [h('div', { class: 'section-title' }, 'Trade offers'), h('div', { class: 'list' }, S.trades.map(t => {
      const incoming = t.recipient.toLowerCase() === me;
      return h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, incoming ? `From ${t.sender}` : `To ${t.recipient}`),
          h('span', { class: 'muted small' }, `${incoming ? 'They give' : 'You give'}: ${sideText(t.give)}`),
          h('span', { class: 'muted small' }, `${incoming ? 'They want' : 'You want'}: ${sideText(t.want)}`)),
        h('div', { class: 'actions' },
          incoming ? h('button', { class: 'btn sm primary', onclick: () => send({ t: 'trade.accept', id: t.id }) }, 'Accept') : null,
          h('button', { class: 'btn sm', onclick: () => send({ t: 'trade.decline', id: t.id }) }, incoming ? 'Decline' : 'Cancel')));
    }))];
  }

  function breedSheet(close) {
    const pets = allMyPets();
    const pick = S.breedPick || (S.breedPick = []);
    const chosen = pick.map(uid => pets.find(p => p.uid === uid)).filter(Boolean);
    const toggle = uid => { const i = pick.indexOf(uid); if (i >= 0) pick.splice(i, 1); else { if (pick.length >= 2) pick.shift(); pick.push(uid); } render(); };
    const fee = chosen.length === 2 ? 20 * (chosen[0].level + chosen[1].level) : null;
    return h('div', null, h('h2', null, 'Breeding pen'),
      h('p', { class: 'muted small' }, 'Pick two of the same kind, both level 25+ and bond 5+. Costs gold and a Beast Treat; the egg hatches in 8 hours. Each companion rests 3 days after and can breed 5 times.'),
      h('div', { class: 'list' }, pets.map(p => h('div', { class: 'item' + (pick.includes(p.uid) ? ' selected' : '') },
        h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, petLine(p) + ` · bred ${p.breeds || 0}/5`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (pick.includes(p.uid) ? ' primary' : ''), onclick: () => toggle(p.uid) }, pick.includes(p.uid) ? 'Picked' : 'Pick'))))),
      h('button', { class: 'btn primary block', style: 'margin-top:12px', disabled: chosen.length !== 2, onclick: () => { send({ t: 'stable.breed', a: pick[0], b: pick[1] }); S.breedPick = []; close(); } },
        fee ? `Breed (${fee} gold + 1 Beast Treat)` : 'Pick two companions'));
  }

  function tradeSheet(name, close) {
    const st = S.tradeDraft && S.tradeDraft.name === name ? S.tradeDraft : (S.tradeDraft = { name, give: [], want: [] });
    const mark = (list, uid) => { const i = list.indexOf(uid); if (i >= 0) list.splice(i, 1); else list.push(uid); render(); };
    const inv = Object.keys(S.me.inventory);
    const giveGold = h('input', { type: 'number', min: 0, value: st.giveGold || 0, oninput: e => { st.giveGold = Number(e.target.value); } });
    const wantGold = h('input', { type: 'number', min: 0, value: st.wantGold || 0, oninput: e => { st.wantGold = Number(e.target.value); } });
    const giveItem = h('select', { onchange: e => { st.giveItem = e.target.value; } }, [h('option', { value: '' }, 'No item'), ...inv.map(id => h('option', { value: id, selected: st.giveItem === id }, `${item(id).name} (you have ${S.me.inventory[id]})`))]);
    const giveQty = h('input', { type: 'number', min: 1, value: st.giveQty || 1, oninput: e => { st.giveQty = Number(e.target.value); } });
    const allItems = Object.keys((S.content && S.content.items) || {});
    const wantItem = h('select', { onchange: e => { st.wantItem = e.target.value; } }, [h('option', { value: '' }, 'No item'), ...allItems.map(id => h('option', { value: id, selected: st.wantItem === id }, item(id).name))]);
    const wantQty = h('input', { type: 'number', min: 1, value: st.wantQty || 1, oninput: e => { st.wantQty = Number(e.target.value); } });
    const theirs = S.peek && S.peek.name === name ? S.peek.pets : null;
    const petRow = (p, list) => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, petLine(p))),
      h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (list.includes(p.uid) ? ' primary' : ''), onclick: () => mark(list, p.uid) }, list.includes(p.uid) ? 'In' : 'Add')));
    const sendOffer = () => {
      const give = { pets: st.give, items: st.giveItem ? { [st.giveItem]: st.giveQty || 1 } : {}, gold: st.giveGold || 0 };
      const want = { pets: st.want, items: st.wantItem ? { [st.wantItem]: st.wantQty || 1 } : {}, gold: st.wantGold || 0 };
      send({ t: 'trade.offer', to: name, give, want }); S.tradeDraft = null; close();
    };
    return h('div', null, h('h2', null, `Trade with ${name}`),
      h('div', { class: 'section-title' }, 'You give'),
      allMyPets().length ? h('div', { class: 'list' }, allMyPets().map(p => petRow(p, st.give))) : h('p', { class: 'muted small' }, 'No companions to offer.'),
      h('label', null, 'Item'), giveItem, giveQty, h('label', null, 'Gold'), giveGold,
      h('div', { class: 'section-title' }, 'You want'),
      theirs == null ? h('p', { class: 'muted small' }, 'Looking at their companions…')
        : theirs.length ? h('div', { class: 'list' }, theirs.map(p => petRow(p, st.want))) : h('p', { class: 'muted small' }, 'They have no companions.'),
      h('label', null, 'Item'), wantItem, wantQty, h('label', null, 'Gold'), wantGold,
      h('p', { class: 'muted small' }, 'Companions that change hands start over at bond 1.'),
      h('button', { class: 'btn primary block', style: 'margin-top:12px', onclick: sendOffer }, 'Send offer'));
  }

  function marketView() {
    const mine = S.market.filter(l => l.seller.toLowerCase() === S.me.name.toLowerCase());
    const others = S.market.filter(l => l.seller.toLowerCase() !== S.me.name.toLowerCase());
    const row = (l, own) => h('div', { class: 'item' },
      h('div', { class: 'meta' }, l.pet ? h('b', null, (pp => `${pp.nickname} (${petLine(pp)})`)(JSON.parse(l.pet))) : itemName(l.item, l.qty > 1 ? ` ×${l.qty}` : ''), !l.pet && rarityOf(l.item) ? h('span', { class: 'muted small' }, item(l.item).desc) : null,
        h('span', { class: 'muted small' }, own ? 'Your listing' : `from ${l.seller}`)),
      h('div', { class: 'actions' },
        own ? h('button', { class: 'btn sm', onclick: () => send({ t: 'market.cancel', id: l.id }) }, 'Take back')
            : h('button', { class: 'btn sm primary', disabled: S.me.gold < l.price, onclick: () => send({ t: 'market.buy', id: l.id }) }, `${l.price} g`)));
    return h('div', null,
      h('p', { class: 'muted small' }, 'To sell to other players, open your Bag and choose Sell. To sell a companion, open it on your Hero page.'),
      tradesView(),
      mine.length ? [h('div', { class: 'section-title' }, 'Your listings'), h('div', { class: 'list' }, mine.map(l => row(l, true)))] : null,
      h('div', { class: 'section-title' }, 'For sale'),
      others.length ? h('div', { class: 'list' }, others.map(l => row(l, false))) : h('p', { class: 'muted' }, 'Nothing for sale right now.'));
  }

  // ---------- clans ----------
  const RANK = { recruit: 'Recruit', member: 'Member', officer: 'Officer', general: 'General', treasurer: 'Treasurer', leader: 'Leader' };
  const RANK_LVL = { recruit: 0, member: 1, officer: 2, general: 2, treasurer: 2, leader: 3 };
  const rankAtLeast = (r, min) => (RANK_LVL[r] || 0) >= (RANK_LVL[min] || 0);
  const pct = n => `${Math.round(n * 100)}%`;
  const matList = mats => Object.entries(mats || {}).map(([id, n]) => `${n} ${item(id).name}`).join(', ');
  const when = ts => { const d = Math.max(0, ts - Date.now()); const hrs = Math.round(d / 3600000); return hrs >= 48 ? `${Math.round(hrs / 24)} days` : `${hrs} hours`; };

  function clanView() {
    return S.clan ? clanHome() : clanBrowse();
  }

  function clanBrowse() {
    const R = S.content.clan;
    const myCharter = (S.clanCharters || []).find(c => c.mine);
    const cool = S.me.clanCooldownUntil && S.me.clanCooldownUntil > Date.now();
    const nameIn = h('input', { maxlength: 24, placeholder: 'Clan name' });
    const tagIn = h('input', { maxlength: 4, placeholder: 'Tag (2 to 4 letters)', autocapitalize: 'characters' });
    return h('div', null,
      h('p', { class: 'muted small' }, 'A character can belong to one clan. Clan bonuses switch on after ', `${R.trialDays} days`, ' as a member.'),
      cool ? h('p', { class: 'small', style: 'color:var(--danger)' }, `You left a clan recently. You can join another in ${when(S.me.clanCooldownUntil)}.`) : null,
      h('div', { class: 'section-title' }, 'Clan rankings'),
      S.clans.length ? h('div', { class: 'list' }, S.clans.map((c, i) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${i + 1}. ${c.name} [${c.tag}]`),
          h('span', { class: 'muted small' }, `Lv ${c.level} · ${c.tierName} · ${c.members} member${c.members === 1 ? '' : 's'} · led by ${c.leader}`)),
        h('div', { class: 'actions' }, c.open || c.invited
          ? h('button', { class: 'btn sm' + (c.invited ? ' primary' : ''), onclick: () => send({ t: 'clan.join', id: c.id }) }, c.invited ? 'Accept invite' : 'Join')
          : h('span', { class: 'pill' }, 'Invite only')))))
        : h('p', { class: 'muted' }, 'No clans yet.'),
      (S.clanCharters || []).length ? [h('div', { class: 'section-title' }, 'Charters looking for signatures'),
        h('div', { class: 'list' }, S.clanCharters.map(c => h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${c.name} [${c.tag}]`),
            h('span', { class: 'muted small' }, `by ${c.founder} · signed ${c.signers.length}/${R.signersNeeded}${c.signers.length ? `: ${c.signers.join(', ')}` : ''}`)),
          h('div', { class: 'actions' }, c.mine
            ? h('button', { class: 'btn sm danger', onclick: () => send({ t: 'clan.charter.cancel' }) }, 'Tear up')
            : h('button', { class: 'btn sm', disabled: c.signers.includes(S.me.name), onclick: () => send({ t: 'clan.sign', id: c.id }) }, c.signers.includes(S.me.name) ? 'Signed' : 'Sign')))))] : null,
      h('div', { class: 'section-title' }, 'Found a clan'),
      myCharter ? h('p', { class: 'muted' }, `Your charter for ${myCharter.name} needs ${R.signersNeeded - myCharter.signers.length} more signature${R.signersNeeded - myCharter.signers.length === 1 ? '' : 's'}.`)
      : S.me.level < R.foundLevel ? h('div', { class: 'card' }, h('p', null, `Founding a clan needs level ${R.foundLevel}, ${R.foundFee} gold and ${R.signersNeeded} players to sign your charter.`),
          h('p', { class: 'muted small' }, `You're level ${S.me.level}. Until then, join a clan or sign someone's charter.`))
      : h('div', { class: 'card' }, h('p', { class: 'muted small' }, `Costs ${R.foundFee} gold. Then ${R.signersNeeded} players must sign. Your fee comes back if you tear the charter up.`),
          nameIn, h('div', { style: 'height:8px' }), tagIn,
          h('button', { class: 'btn primary block', style: 'margin-top:10px', disabled: S.me.gold < R.foundFee,
            onclick: () => send({ t: 'clan.charter', name: nameIn.value, tag: tagIn.value }) }, `Draw up a charter (${R.foundFee} g)`)));
  }

  function clanHome() {
    const K = S.clan;
    S.clanTab = S.clanTab || 'hall';
    const sub = (id, label) => h('button', { 'aria-pressed': S.clanTab === id, onclick: () => { S.clanTab = id; render(); } }, label);
    const body = { hall: clanHall, members: clanMembers, castle: clanCastle, vault: clanVault, shop: clanShop }[S.clanTab]();
    return h('div', null,
      h('div', { class: 'card' },
        h('h2', null, `${K.name} [${K.tag}]`),
        h('p', { class: 'muted small' }, `Level ${K.level} clan · ${K.tierName} · ${K.memberCount}/${K.memberCap} members · You: ${RANK[K.me.rank]} · ${K.me.merit} Merit`),
        K.xpNext ? bar('xp', K.xp, K.xpNext, 'Clan XP') : h('p', { class: 'small gold' }, 'Max clan level'),
        K.motd ? h('p', { style: 'margin-top:10px' }, '“', K.motd, '”') : null),
      h('div', { class: 'seg' }, sub('hall', 'Hall'), sub('members', 'Members'), sub('castle', 'Castle'), sub('vault', 'Storage'), sub('shop', 'Shop')),
      body);
  }

  function clanHall() {
    const K = S.clan, b = K.me.bonuses;
    const trial = K.me.trialEnds > Date.now();
    const motdIn = h('input', { maxlength: 160, placeholder: 'Message of the day', value: K.motd || '' });
    return h('div', null,
      h('div', { class: 'card' },
        h('p', { style: 'margin:0 0 8px' }, K.atCastle ? 'Your clan castle is your rest spot. If you fall, you wake here.' : 'Rest in the castle for free. It becomes the place you wake if you fall.'),
        h('button', { class: 'btn primary block', onclick: () => send({ t: 'clan.rest' }) }, 'Rest at the castle (free)')),
      h('div', { class: 'section-title' }, 'Your clan bonuses'),
      h('div', { class: 'card' },
        trial ? h('p', null, `Your bonuses switch on in ${when(K.me.trialEnds)}, once your trial as a Recruit ends.`)
        : K.paused ? h('p', { style: 'color:var(--danger)' }, `Bonuses are paused: the castle upkeep of ${K.upkeep} gold wasn't paid. Donate gold to restart them.`)
        : h('div', { class: 'stats' },
            h('div', { class: 'stat' }, h('b', null, `+${pct(b.xp)}`), h('span', null, 'XP')),
            h('div', { class: 'stat' }, h('b', null, `+${pct(b.gold)}`), h('span', null, 'Gold')),
            h('div', { class: 'stat' }, h('b', null, `+${pct(b.tame)}`), h('span', null, 'Taming')),
            h('div', { class: 'stat' }, h('b', null, pct(b.infirmary)), h('span', null, 'Loss refund')),
            h('div', { class: 'stat' }, h('b', null, `-${pct(b.workshop)}`), h('span', null, 'Job fees')),
            h('div', { class: 'stat' }, h('b', null, `+${b.listings}`), h('span', null, 'Market listings'))),
        h('p', { class: 'muted small', style: 'margin-top:8px' }, 'Build castle wings to raise these.')),
      h('div', { class: 'section-title' }, 'Weekly clan goal'),
      h('div', { class: 'card' },
        h('p', null, K.goal.done ? 'Done this week! Everyone who helped earned 25 Merit.' : `Win ${K.goal.target} fights together this week. Everyone who helps earns 25 Merit.`),
        bar('xp', Math.min(K.goal.progress, K.goal.target), K.goal.target, 'Fights won')),
      rankAtLeast(K.me.rank, 'officer') ? h('div', { class: 'card' }, h('label', { style: 'margin-top:0' }, 'Message of the day'), motdIn,
        h('button', { class: 'btn sm', style: 'margin-top:8px', onclick: () => send({ t: 'clan.settings', motd: motdIn.value }) }, 'Save')) : null,
      h('div', { class: 'section-title' }, 'Clan log'),
      K.log.length ? h('div', { class: 'log', style: 'max-height:220px' }, K.log.map(l => h('p', null, l.text))) : h('p', { class: 'muted' }, 'Nothing yet.'),
      h('button', { class: 'btn danger block', style: 'margin-top:12px', onclick: () => {
        if (confirm(`Leave ${K.name}? You'll lose your Merit and must wait ${S.content.clan.cooldownDays} days to join another clan.`)) send({ t: 'clan.leave' });
      } }, 'Leave clan'));
  }

  function clanMembers() {
    const K = S.clan, mine = K.me.rank;
    const inviteIn = h('input', { maxlength: 24, placeholder: 'Player name' });
    const canManage = m => m.name !== S.me.name && (mine === 'leader' || (mine === 'officer' && !rankAtLeast(m.rank, 'officer')));
    return h('div', null,
      rankAtLeast(mine, 'officer') ? h('div', { class: 'card' },
        h('form', { style: 'display:flex;gap:8px', onsubmit: e => { e.preventDefault(); send({ t: 'clan.invite', name: inviteIn.value }); inviteIn.value = ''; } },
          inviteIn, h('button', { class: 'btn primary', type: 'submit' }, 'Invite')),
        mine === 'leader' ? h('div', { class: 'seg', style: 'margin:10px 0 0' },
          h('button', { 'aria-pressed': K.open, onclick: () => send({ t: 'clan.settings', open: true }) }, 'Anyone can join'),
          h('button', { 'aria-pressed': !K.open, onclick: () => send({ t: 'clan.settings', open: false }) }, 'Invite only')) : null) : null,
      h('div', { class: 'section-title' }, `Members ${K.memberCount}/${K.memberCap}`),
      h('div', { class: 'list' }, K.roster.map(m => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, m.online ? '● ' : '', m.name),
          h('span', { class: 'muted small' }, `${RANK[m.rank]} · ${m.merit} Merit · ${m.winsWeek} wins this week`)),
        canManage(m) ? h('div', { class: 'actions' },
          h('button', { class: 'btn sm', onclick: () => { S.sheet = { clanMember: m.name }; render(); } }, 'Manage')) : null))),
      h('div', { class: 'section-title' }, 'Top donors this week'),
      donorBoard('donatedWeek'),
      h('div', { class: 'section-title' }, 'Top donors of all time'),
      donorBoard('donated'));
  }

  function donorBoard(key) {
    const top = [...S.clan.roster].filter(m => m[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, 5);
    return top.length ? h('div', { class: 'list' }, top.map((m, i) => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, `${i + 1}. ${m.name}`)), h('span', { class: 'gold' }, `${m[key]} g value`))))
      : h('p', { class: 'muted' }, 'No donations yet.');
  }

  function clanMemberSheet(name, close) {
    const K = S.clan, m = K.roster.find(x => x.name === name);
    if (!m) { setTimeout(close); return h('div'); }
    const leader = K.me.rank === 'leader';
    const setRank = r => { send({ t: 'clan.rank', name, rank: r }); close(); };
    return h('div', null, h('h2', null, name), h('p', { class: 'muted small' }, RANK[m.rank]),
      m.rank === 'recruit' ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => setRank('member') }, 'Promote to Member') : null,
      leader && m.rank !== 'officer' ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => setRank('officer') }, 'Make Officer') : null,
      leader && m.rank !== 'general' ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => setRank('general') }, 'Make General (leads sieges)') : null,
      leader && m.rank !== 'treasurer' ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => setRank('treasurer') }, 'Make Treasurer (spends the treasury)') : null,
      leader && rankAtLeast(m.rank, 'officer') ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => setRank('member') }, 'Demote to Member') : null,
      rankAtLeast(K.me.rank, 'officer') && (K.loans || []).some(l => l.name === name) ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { send({ t: 'clan.armory.recall', name }); close(); } }, 'Recall their armory gear') : null,
      leader ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { if (confirm(`Hand leadership of ${K.name} to ${name}?`)) { send({ t: 'clan.lead', name }); close(); } } }, 'Hand over leadership') : null,
      h('button', { class: 'btn danger block', style: 'margin-top:8px', onclick: () => { if (confirm(`Remove ${name} from the clan?`)) { send({ t: 'clan.kick', name }); close(); } } }, 'Remove from clan'));
  }

  function clanCastle() {
    const K = S.clan, R = S.content.clan;
    const officer = K.me.rank === 'leader' || K.me.rank === 'treasurer';
    const goldIn = h('input', { type: 'number', min: 1, placeholder: 'Gold', inputmode: 'numeric' });
    const mats = Object.entries(S.me.inventory).filter(([id]) => item(id).type === 'material');
    const built = Object.keys(K.wings).length;
    return h('div', null,
      h('div', { class: 'card' },
        h('h3', null, `${K.tierName} (tier ${K.tier} of ${R.tiers.length})`),
        h('p', { class: 'muted small' }, `${built}/${K.wingSlots} wings built · wings can reach level ${K.wingMax} · upkeep ${K.upkeep} gold a week`),
        h('p', null, h('span', { class: 'gold' }, `${K.treasury.gold} gold`), ' in the treasury', matList(K.treasury.mats) ? `, plus ${matList(K.treasury.mats)}` : ''),
        K.nextTier ? h('div', null,
          h('p', { class: 'small' }, `Next: ${K.nextTier.name}. Needs clan level ${K.nextTier.clanLevel}, ${K.nextTier.gold} gold${matList(K.nextTier.mats) ? `, ${matList(K.nextTier.mats)}` : ''}.`),
          officer ? h('button', { class: 'btn primary block', onclick: () => send({ t: 'clan.build', target: 'tier' }) }, `Upgrade to ${K.nextTier.name}`) : null)
        : h('p', { class: 'gold' }, 'Your castle is a Citadel, the highest tier.')),
      h('div', { class: 'section-title' }, 'Donate'),
      h('div', { class: 'card' },
        h('p', { class: 'muted small' }, 'Every 10 gold of value you give earns you 1 Merit and grows the clan.'),
        h('form', { style: 'display:flex;gap:8px', onsubmit: e => { e.preventDefault(); send({ t: 'clan.donate', gold: Number(goldIn.value) }); goldIn.value = ''; } },
          goldIn, h('button', { class: 'btn primary', type: 'submit', style: 'white-space:nowrap' }, 'Give gold')),
        mats.length ? h('div', { class: 'list', style: 'margin-top:10px' }, mats.map(([id, n]) => h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.donate', item: id, qty: n }) }, 'Give all')))))
        : h('p', { class: 'muted small', style: 'margin-top:8px' }, 'Materials you find (reeds, hides, ore...) can be donated too.')),
      h('div', { class: 'section-title' }, 'Wings'),
      h('div', { class: 'list' }, Object.entries(R.wings).map(([id, w]) => {
        const lvl = K.wings[id] || 0, cost = K.wingCosts[id];
        const locked = !lvl && built >= K.wingSlots;
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${w.name}${lvl ? ` · Lv ${lvl}` : ''}`),
            h('span', { class: 'muted small' }, w.desc),
            cost ? h('span', { class: 'muted small', style: 'display:block' }, locked ? 'No free slot: upgrade the castle' : `${lvl ? 'Next level' : 'Build'}: ${cost.gold} gold, ${cost.mat} ${item(w.mat).name}`)
              : h('span', { class: 'muted small', style: 'display:block' }, 'At the castle\'s limit')),
          officer && cost && !locked ? h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.build', target: id }) }, lvl ? 'Raise' : 'Build')) : null);
      })),
      officer ? null : h('p', { class: 'muted small', style: 'margin-top:10px' }, 'The Leader and the Treasurer spend the treasury on upgrades.'));
  }

  function clanVault() {
    const K = S.clan, R = S.content.clan;
    const stored = Object.entries(K.vault || {});
    const mine = Object.entries(S.me.inventory).filter(([id]) => !item(id).clanBound);
    const canTake = K.me.rank !== 'recruit';
    return h('div', null,
      h('p', { class: 'muted small' }, `${stored.length}/${K.vaultCap} stacks used. Anyone can store items. `,
        canTake ? (K.vaultDaily == null ? 'Officers and the leader can take as much as they need.' : `Members can take ${R.vaultDaily} items a day (${K.vaultDaily} left today).`)
          : 'Recruits can take items once they become Members.', ' Everything is written in the clan log.'),
      h('div', { class: 'section-title' }, 'In the vault'),
      stored.length ? h('div', { class: 'list' }, stored.map(([id, n]) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`), h('span', { class: 'muted small' }, item(id).desc || '')),
        canTake ? h('div', { class: 'actions' },
          h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.vault.take', item: id, qty: 1 }) }, 'Take 1'),
          n > 1 ? h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.vault.take', item: id, qty: K.vaultDaily == null ? n : Math.min(n, K.vaultDaily) }) }, 'Take all') : null) : null)))
        : h('p', { class: 'muted' }, 'The vault is empty.'),
      h('div', { class: 'section-title' }, 'From your bag'),
      mine.length ? h('div', { class: 'list' }, mine.map(([id, n]) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`)),
        h('div', { class: 'actions' },
          h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.vault.put', item: id, qty: 1 }) }, 'Store 1'),
          n > 1 ? h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.vault.put', item: id, qty: n }) }, 'Store all') : null))))
        : h('p', { class: 'muted' }, 'Your bag is empty.'),
      clanArmory());
  }

  function clanArmory() {
    const K = S.clan;
    const official = rankAtLeast(K.me.rank, 'officer');
    const armory = Object.entries(K.armory || {});
    const myLoans = Object.entries(K.myLoans || {});
    const gear = Object.entries(S.me.inventory).filter(([id]) => ['weapon', 'armor', 'charm'].includes(item(id).type) && !item(id).clanBound && !item(id).unique && !(K.myLoans || {})[id]);
    const lendTo = h('select', null, K.roster.map(m => h('option', { value: m.name }, m.name)));
    return h('div', null,
      h('div', { class: 'section-title' }, 'Armory'),
      h('p', { class: 'muted small' }, `Give gear to the clan and borrow it back when you need it (up to ${K.loanMax} pieces at once). Borrowed gear can be worn but not sold or traded, and it returns to the armory if you leave. Officers can recall it at any time.`),
      official && armory.length ? h('div', { style: 'margin-bottom:8px' }, h('label', { style: 'margin-top:0' }, 'Lend to'), lendTo) : null,
      armory.length ? h('div', { class: 'list' }, armory.map(([id, n]) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`), h('span', { class: 'muted small' }, item(id).desc || '')),
        h('div', { class: 'actions' },
          K.me.rank !== 'recruit' ? h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.armory.borrow', item: id }) }, 'Borrow') : null,
          official ? h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.armory.lend', item: id, name: lendTo.value }) }, 'Lend') : null))))
        : h('p', { class: 'muted' }, 'The armory is empty.'),
      myLoans.length ? [h('div', { class: 'section-title' }, 'On loan to you'), h('div', { class: 'list' }, myLoans.map(([id, n]) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.armory.return', item: id }) }, 'Return')))))] : null,
      official && (K.loans || []).length ? [h('div', { class: 'section-title' }, 'Gear out on loan'), h('div', { class: 'list' }, K.loans.map(l => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, l.name), h('span', { class: 'muted small' }, Object.entries(l.items).map(([id, n]) => `${item(id).name}${n > 1 ? ` ×${n}` : ''}`).join(', '))),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm danger', onclick: () => send({ t: 'clan.armory.recall', name: l.name }) }, 'Recall all')))))] : null,
      gear.length ? [h('div', { class: 'section-title' }, 'Give from your bag'), h('div', { class: 'list' }, gear.map(([id, n]) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${item(id).name}${n > 1 ? ` ×${n}` : ''}`), h('span', { class: 'muted small' }, item(id).desc || '')),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => { if (confirm(`Give ${item(id).name} to the clan armory? It will belong to the clan.`)) send({ t: 'clan.armory.give', item: id }); } }, 'Give')))))] : null);
  }

  function clanShop() {
    const K = S.clan, store = K.wings.store || 0;
    return h('div', null,
      h('p', { class: 'muted small' }, `You have ${K.me.merit} Merit. Earn it by winning fights, donating and finishing weekly goals. Clan items can't be sold to other players.`),
      h('div', { class: 'list' }, S.content.clan.shop.map(s => {
        const it = item(s.id), locked = store < s.store;
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, it.name), h('span', { class: 'muted small' }, locked ? `Needs Merit Store level ${s.store}` : it.desc)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: locked || K.me.merit < s.merit, onclick: () => send({ t: 'clan.shop.buy', item: s.id }) }, `${s.merit} Merit`)));
      })));
  }

  // ---------- bottom sheets ----------
  function sheetEl() {
    const close = () => { if (S.sheet === 'pub') { send({ t: 'pub.leave' }); S.pub = null; } S.sheet = null; render(); };
    let body;
    if (S.sheet === 'shop') body = shopSheet();
    else if (S.sheet === 'battleItems') body = battleItemsSheet(close);
    else if (S.sheet === 'skills') body = skillsSheet(close);
    else if (S.sheet.listItem) body = sellSheet(S.sheet.listItem, close);
    else if (S.sheet === 'inn') body = innSheet(close);
    else if (S.sheet === 'pub') body = pubSheet();
    else if (S.sheet.pet) body = petSheet(S.sheet.pet, close);
    else if (S.sheet.clanMember) body = clanMemberSheet(S.sheet.clanMember, close);
    else if (S.sheet === 'breed') body = breedSheet(close);
    else if (S.sheet.trade) body = tradeSheet(S.sheet.trade, close);
    else if (S.sheet.npc) body = h('div', null, h('h2', null, S.sheet.npc.name), h('p', null, S.sheet.npc.dialog || '…'));
    else if (S.sheet.visitor) body = visitorSheet(S.sheet.visitor);
    else if (S.sheet.info) body = h('div', null, h('h2', null, S.sheet.info), h('p', { class: 'muted' }, 'The doors are shut for now. This place opens in a later update.'));
    return h('div', { class: 'sheet-bg', onclick: e => { if (e.target === e.currentTarget) close(); } },
      h('div', { class: 'sheet', role: 'dialog' }, body, h('button', { class: 'btn block', style: 'margin-top:12px', onclick: close }, S.sheet === 'pub' ? 'Leave the pub' : 'Close')));
  }

  function innSheet() {
    const m = S.me, cost = 2 * m.level;
    return h('div', null, h('h2', null, S.innName || 'The Lantern Inn'),
      h('p', { class: 'muted' }, m.hp <= 0 ? 'The innkeeper patches you up for free.' : `A warm bed restores all HP and MP for ${cost} gold.`),
      h('button', { class: 'btn primary block', onclick: () => send({ t: 'town.rest' }) }, 'Rest'));
  }
  // A pub: everyone inside can talk to each other, whatever clan they're in.
  // Only people in this building hear it.
  function pubSheet() {
    const m = S.me, pub = S.pub;
    if (!pub) return h('div', null, h('h2', null, 'Finding a seat...'));
    const input = h('input', { id: 'pubbox', maxlength: 200, placeholder: 'Say something to the room', value: S.pubDraft,
      oninput: e => { S.pubDraft = e.target.value; }, enterkeyhint: 'send' });
    const others = pub.people.length - 1;
    return h('div', { class: 'pub' },
      h('h2', null, pub.name),
      h('p', { class: 'muted small' }, others > 0 ? `${others} other ${others === 1 ? 'person is' : 'people are'} here. Everyone in the room hears you.` : "It's quiet. Anyone who walks in will hear you."),
      h('div', { class: 'pub-people' }, pub.people.map(p => h('span', { class: 'chip' + (p.name === m.name ? ' me' : '') },
        `${p.name}`, p.clan ? h('span', { class: 'muted' }, ` [${p.clan}]`) : null, h('span', { class: 'muted small' }, ` Lv ${p.level}`)))),
      h('div', { class: 'chat pub-chat' },
        h('div', { class: 'msgs', id: 'pubmsgs' }, pub.messages.length ? pub.messages.map(chatLine) : h('p', { class: 'muted' }, 'No one has said anything yet.')),
        h('form', { onsubmit: e => { e.preventDefault(); const text = S.pubDraft.trim(); if (!text) return;
          send({ t: 'chat.send', channel: 'pub', text }); S.pubDraft = ''; input.value = ''; } },
          input, h('button', { class: 'btn primary', type: 'submit' }, 'Say'))));
  }
  function visitorSheet(v) {
    const gift = v.gift ? `You received ${v.gift[1]} × ${item(v.gift[0]).name}.` : null;
    return h('div', null, h('p', { class: 'muted small' }, 'A rare visitor!'), h('h2', null, v.name), h('p', null, v.text), gift ? h('p', { class: 'gold' }, gift) : null);
  }

  function shopSheet() {
    const shopName = S.shopName || "Odd Marten's Stall";
    return h('div', null, h('h2', null, shopName), h('p', { class: 'muted small' }, `You have ${S.me.gold} gold.`),
      h('div', { class: 'list' }, S.content.shop.map(id => {
        const it = item(id);
        return h('div', { class: 'item' }, h('div', { class: 'meta' }, h('b', null, it.name), h('span', { class: 'muted small' }, it.desc)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: S.me.gold < it.price, onclick: () => send({ t: 'shop.buy', item: id, qty: 1 }) }, `${it.price} g`)));
      })));
  }

  function battleItemsSheet(close) {
    const list = Object.entries(S.me.inventory).filter(([id]) => item(id).type === 'consumable');
    return h('div', null, h('h2', null, 'Use an item'), h('div', { class: 'list' }, list.map(([id, n]) => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`), h('span', { class: 'muted small' }, item(id).desc)),
      h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', onclick: () => { act({ type: 'item', item: id, target: S.target }); close(); } }, 'Use'))))));
  }

  function sellSheet(id, close) {
    const it = item(id), have = S.me.inventory[id] || 0;
    if (!have) { setTimeout(close); return h('div'); }
    const npc = Math.max(1, Math.floor(it.price * S.content.sellRate));
    const qty = h('input', { type: 'number', min: 1, max: have, value: 1, inputmode: 'numeric' });
    const price = h('input', { type: 'number', min: 1, value: it.price * 1, inputmode: 'numeric' });
    return h('div', null, h('h2', null, it.name), h('p', { class: 'muted small' }, `You have ${have}.`),
      h('label', null, 'How many'), qty,
      h('button', { class: 'btn block', style: 'margin-top:12px', onclick: () => send({ t: 'shop.sell', item: id, qty: Number(qty.value) }) }, `Sell to the trader (${npc} g each)`),
      h('div', { class: 'section-title' }, 'Or list for other players'),
      h('label', null, 'Total price in gold'), price,
      h('button', { class: 'btn primary block', style: 'margin-top:12px', onclick: () => { send({ t: 'market.list', item: id, qty: Number(qty.value), price: Number(price.value) }); close(); } }, 'List on the market'));
  }

  function petSheet(uid, close) {
    const p = S.me.pets.find(x => x.uid === uid) || (S.me.stable || []).find(x => x.uid === uid);
    const stabled = !S.me.pets.some(x => x.uid === uid);
    if (!p) { setTimeout(close); return h('div'); }
    const nick = h('input', { value: p.nickname, maxlength: 16 });
    const ps = p.stats || {};
    const cap = w => w ? w[0].toUpperCase() + w.slice(1) : '';
    return h('div', null, h('h2', null, p.nickname),
      h('p', { class: 'muted small' }, `Lv ${p.level} ${cap(p.quality)} ${S.content.monsters[p.id].name} · ${cap(ps.role)}`),
      h('p', { class: 'small' }, `HP ${p.hp}/${p.maxHp}` + (p.xpNext ? ` · XP ${p.xp}/${p.xpNext}` : ` · Max level (${p.maxLevel})`)),
      h('p', { class: 'small' }, `Bond ${p.bond || 1}/10` + (p.bondNext ? ` · ${p.bondPts || 0}/${p.bondNext} to next` : ' · as strong as it gets')),
      p.bondNext ? h('button', { class: 'btn sm', disabled: !(S.me.inventory.beasttreat > 0), onclick: () => send({ t: 'pet.feed', uid }) }, `Feed a Beast Treat (${S.me.inventory.beasttreat || 0})`) : null,
      h('p', { class: 'muted small' }, 'Bond 3: second move · Bond 5: +5% stats · Bond 7: third move · Bond 10: Together combo in fights'),
      h('div', { class: 'stats' }, ['str', 'agi', 'int', 'vit', 'spi', 'luk'].map(k => h('div', { class: 'stat' }, h('b', null, String(ps[k] ?? '-')), h('span', null, k.toUpperCase())))),
      h('p', { class: 'muted small' }, `Attack ${ps.atk} · Spell ${ps.matk} · Defense ${ps.def} · Speed ${ps.spd}`),
      h('p', { class: 'muted small' }, 'Moves: ' + ((p.moves || []).map(mv => mv.name).join(', ') || 'none yet')),
      h('label', null, 'Stance'),
      h('div', { class: 'btnrow' }, [['attack', 'Attack'], ['follow', 'Follow'], ['protect', 'Protect']].map(([id, name]) =>
        h('button', { class: 'btn sm' + ((p.stance || 'follow') === id ? ' primary' : ''), onclick: () => send({ t: 'pet.stance', uid, stance: id }) }, name))),
      h('p', { class: 'muted small' }, ({ attack: 'Goes for the weakest foe to finish it off.', follow: 'Hits whatever you hit.', protect: 'Stays by you, takes more hits, and shields you.' })[p.stance || 'follow']),
      h('label', null, 'Sell on the market'),
      (() => { const price = h('input', { type: 'number', min: 1, value: 500 });
        return h('div', null, price, h('button', { class: 'btn sm', style: 'margin-top:6px', onclick: () => { send({ t: 'market.listPet', uid, price: Number(price.value) }); close(); } }, 'List for gold'),
          h('p', { class: 'muted small' }, 'The buyer starts over at bond 1.')); })(),
      h('label', null, 'Rename'), nick,
      h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => send({ t: 'pet.rename', uid, nickname: nick.value }) }, 'Save name'),
      S.me.activePet === uid ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => send({ t: 'pet.active', uid: null }) }, 'Leave at camp') : null,
      stabled
        ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { send({ t: 'stable.take', uid }); close(); } }, 'Take from the stable')
        : h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { send({ t: 'stable.store', uid }); close(); } }, 'Store in the stable'),
      h('button', { class: 'btn danger block', style: 'margin-top:8px', onclick: () => { send({ t: 'pet.release', uid }); close(); } }, 'Release into the wild'));
  }

  async function logout() {
    const token = S.token;
    S.token = null; store('hm.token', null);
    Object.assign(S, { me: null, battle: null, content: null, creation: null, sheet: null, tab: 'town' });
    if (S.ws) { const ws = S.ws; S.ws = null; ws.close(); }
    fetch('api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }).catch(() => {});
    render();
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  connect();
  render();
})();
