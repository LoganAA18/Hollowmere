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
    market: [], clans: [],
    tab: 'town', socialTab: 'chat', chatChannel: 'global', chatDraft: '',
    createPick: { race: null, cls: null, name: '' },
    sheet: null,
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
      case 'clans': S.clans = m.clans; render(); break;
      case 'map.state': onMapState(m); break;
      case 'map.moved': if (MV && S.map.obj) MV.upsertPlayer(m.player); break;
      case 'map.left': if (MV) MV.removePlayer(m.name); break;
      case 'map.pos': if (MV) MV.correct(m.x, m.y); updatePlaceBar(); break;
      case 'map.event': S.sheet = { visitor: m }; render(); break;
      case 'map.use': openPlace(m); break;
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
  const item = id => (S.content && S.content.items[id]) || { name: id, type: '?', price: 0 };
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
    const focusedChat = document.activeElement && document.activeElement.id === 'chatbox';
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
    const fmtBonus = b => Object.entries(b).map(([k, v]) => `${v > 0 ? '+' : ''}${v} ${k.toUpperCase()}`).join(', ');
    const name = h('input', { value: pick.name, maxlength: 16, placeholder: 'Your name', autocapitalize: 'words',
      oninput: e => { pick.name = e.target.value; } });
    const ready = pick.race && pick.cls;
    return h('div', { class: 'screen', style: 'padding-bottom:32px' },
      h('h1', { style: 'margin-top:20px' }, 'Who are you?'),
      h('p', { class: 'muted' }, 'Pick a people and a path. Your path evolves at level 10.'),
      h('div', { class: 'section-title' }, 'People'),
      c.races.map(r => h('div', { class: 'card pick', role: 'button', tabindex: 0, 'aria-pressed': pick.race === r.id,
        onclick: () => { pick.race = r.id; render(); } },
        h('h3', null, r.name), h('p', { class: 'muted small' }, r.blurb), h('span', { class: 'pill' }, fmtBonus(r.bonus)))),
      h('div', { class: 'section-title' }, 'Path'),
      c.classes.map(k => h('div', { class: 'card pick', role: 'button', tabindex: 0, 'aria-pressed': pick.cls === k.id,
        onclick: () => { pick.cls = k.id; render(); } },
        h('h3', null, k.name, h('span', { class: 'muted small' }, `  → ${k.evolves.name} at Lv ${k.evolves.level}`)),
        h('p', { class: 'muted small' }, k.blurb),
        h('span', { class: 'pill' }, `Skill: ${k.skill}`))),
      h('div', { class: 'section-title' }, 'Name'), name,
      h('button', { class: 'btn primary block', style: 'margin-top:16px', disabled: !ready,
        onclick: () => send({ t: 'char.create', name: pick.name, race: pick.race, cls: pick.cls }) }, ready ? 'Begin' : 'Pick a people and a path'),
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
      onArrive: () => updatePlaceBar(),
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
  // The server confirmed we are standing at a door: open what it leads to.
  function openPlace(m) {
    switch (m.action) {
      case 'inn': S.sheet = 'inn'; break;
      case 'shop': S.sheet = 'shop'; break;
      case 'market': S.tab = 'social'; S.socialTab = 'market'; send({ t: 'market.browse' }); break;
      case 'clanhall': S.tab = 'social'; S.socialTab = 'clan'; send({ t: 'clan.list' }); break;
      case 'exit': S.tab = 'explore'; break;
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
        place('The Lantern Inn', 'Rest and recover.', h('button', { class: 'btn sm', onclick: () => { S.sheet = 'inn'; render(); } }, 'Rest')),
        place("Odd Marten's Stall", 'Supplies, simple gear, and he buys anything.',
          h('button', { class: 'btn sm', onclick: () => { S.sheet = 'shop'; render(); } }, 'Trade')),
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
          h('div', { class: 'meta' }, h('b', null, z.name), h('span', { class: 'muted small' }, locked ? `Requires level ${z.minLevel}` : z.blurb)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: locked || S.me.hp <= 0, onclick: () => send({ t: 'fight.start', zone: z.id }) }, 'Hunt')));
      })),
      S.me.hp <= 0 ? h('p', { class: 'muted', style: 'margin-top:12px' }, "You're knocked out. Rest at the inn first.") : null);
  }

  function battleView() {
    const b = S.battle, m = S.me;
    const skill = S.content.classes[m.cls].skill;
    const pet = m.pets.find(p => p.uid === m.activePet);
    const consumables = Object.entries(m.inventory).filter(([id]) => item(id).type === 'consumable');
    return h('div', null,
      h('div', { class: 'card foe' },
        h('div', { class: 'portrait' + (b.monster.boss ? ' boss' : '') }, b.monster.name[0]),
        h('h2', null, b.monster.name), h('p', { class: 'muted small' }, `Level ${b.monster.level} · ${b.place || zoneName(b.zone)}`),
        bar('hp', b.monster.hp, b.monster.maxHp, 'HP'),
        pet ? h('p', { class: 'small muted', style: 'margin-top:10px' }, `Fighting beside you: ${pet.nickname}`) : null),
      h('div', { class: 'log', id: 'blog' }, b.log.map(line => h('p', null, line))),
      b.over
        ? h('div', { class: 'btnrow dock' },
            h('button', { class: 'btn', onclick: () => { send({ t: 'fight.leave' }); S.tab = 'town'; } }, b.place ? 'Keep walking' : 'Back to town'),
            b.zone ? h('button', { class: 'btn primary', disabled: m.hp <= 0, onclick: () => { send({ t: 'fight.leave' }); send({ t: 'fight.start', zone: b.zone }); } }, 'Hunt again') : null)
        : h('div', { class: 'actions-grid dock' },
            h('button', { class: 'btn primary', onclick: () => act({ type: 'attack' }) }, 'Attack'),
            h('button', { class: 'btn', disabled: m.mp < skill.mp, onclick: () => act({ type: 'skill' }) }, `${skill.name} (${skill.mp} MP)`),
            h('button', { class: 'btn', disabled: !consumables.length, onclick: () => { S.sheet = 'battleItems'; render(); } }, 'Item'),
            h('button', { class: 'btn', onclick: () => act({ type: 'tame' }) }, 'Tame'),
            h('button', { class: 'btn', style: 'grid-column: span 2', onclick: () => act({ type: 'flee' }) }, 'Flee')));
  }
  function act(action) { send({ t: 'fight.act', action }); }

  // ---------- hero ----------
  function heroView() {
    const m = S.me, s = m.stats;
    const stat = (k, label) => h('div', { class: 'stat' }, h('b', null, s[k]), h('span', null, label));
    const eq = slot => {
      const id = m.equipment[slot];
      return h('div', { class: 'item' }, h('div', { class: 'meta' }, h('span', { class: 'muted small' }, slot === 'weapon' ? 'Weapon' : 'Armor'),
        h('b', null, id ? item(id).name : 'Nothing'), id ? h('span', { class: 'muted small' }, item(id).desc) : null),
        id ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.unequip', slot }) }, 'Remove') : null);
    };
    return h('div', null,
      h('h2', null, m.name), h('p', { class: 'muted' }, `Level ${m.level} ${m.title} · ${m.wins} victories`),
      bar('xp', m.xp, m.xpNext, 'XP to next level'),
      h('div', { class: 'section-title' }, 'Stats'),
      h('div', { class: 'stats' }, stat('str', 'Strength'), stat('int', 'Wits'), stat('agi', 'Agility'), stat('def', 'Defense'), stat('hp', 'Max HP'), stat('mp', 'Max MP')),
      h('div', { class: 'section-title' }, 'Equipped'),
      h('div', { class: 'list' }, eq('weapon'), eq('armor')),
      h('div', { class: 'section-title' }, `Companions (${m.pets.length}/6)`),
      m.pets.length ? h('div', { class: 'list' }, m.pets.map(p => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, `${S.content.monsters[p.id].name}${m.activePet === p.uid ? ' · with you' : ''}`)),
        h('div', { class: 'actions' },
          m.activePet === p.uid ? null : h('button', { class: 'btn sm', onclick: () => send({ t: 'pet.active', uid: p.uid }) }, 'Bring'),
          h('button', { class: 'btn sm', onclick: () => { S.sheet = { pet: p.uid }; render(); } }, 'More')))))
        : h('p', { class: 'muted small' }, 'Weaken a creature in a fight, then choose Tame. Lower HP means a better chance.'),
      h('button', { class: 'btn block', style: 'margin-top:24px', onclick: logout }, 'Sign out'));
  }

  // ---------- bag ----------
  function bagView() {
    const m = S.me;
    const entries = Object.entries(m.inventory).sort((a, b) => item(a[0]).type.localeCompare(item(b[0]).type));
    return h('div', null,
      h('h2', null, 'Bag'), h('p', { class: 'muted' }, `${entries.length} of 40 slots used`),
      entries.length ? h('div', { class: 'list' }, entries.map(([id, n]) => {
        const it = item(id);
        const canUse = it.type === 'consumable' && !it.tame;
        const canEquip = it.type === 'weapon' || it.type === 'armor';
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${it.name}${n > 1 ? ` ×${n}` : ''}`), h('span', { class: 'muted small' }, it.desc)),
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
  function appendChat(msg) {
    const box = document.getElementById('msgs'); if (!box) return;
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
      h('div', { class: 'meta' }, h('b', null, p.name, p.clan ? h('span', { class: 'muted small' }, ` [${p.clan}]`) : null),
        h('span', { class: 'muted small' }, `Lv ${p.level} ${p.race} ${p.title}`)))));
  }

  function marketView() {
    const mine = S.market.filter(l => l.seller.toLowerCase() === S.me.name.toLowerCase());
    const others = S.market.filter(l => l.seller.toLowerCase() !== S.me.name.toLowerCase());
    const row = (l, own) => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, `${item(l.item).name}${l.qty > 1 ? ` ×${l.qty}` : ''}`),
        h('span', { class: 'muted small' }, own ? 'Your listing' : `from ${l.seller}`)),
      h('div', { class: 'actions' },
        own ? h('button', { class: 'btn sm', onclick: () => send({ t: 'market.cancel', id: l.id }) }, 'Take back')
            : h('button', { class: 'btn sm primary', disabled: S.me.gold < l.price, onclick: () => send({ t: 'market.buy', id: l.id }) }, `${l.price} g`)));
    return h('div', null,
      h('p', { class: 'muted small' }, 'To sell to other players, open your Bag and choose Sell.'),
      mine.length ? [h('div', { class: 'section-title' }, 'Your listings'), h('div', { class: 'list' }, mine.map(l => row(l, true)))] : null,
      h('div', { class: 'section-title' }, 'For sale'),
      others.length ? h('div', { class: 'list' }, others.map(l => row(l, false))) : h('p', { class: 'muted' }, 'Nothing for sale right now.'));
  }

  function clanView() {
    if (S.clan) {
      return h('div', null,
        h('div', { class: 'card' }, h('h2', null, `${S.clan.name} [${S.clan.tag}]`), h('p', { class: 'muted small' }, `Led by ${S.clan.leader}`),
          h('p', null, S.clan.members.join(', ')),
          h('button', { class: 'btn danger', onclick: () => send({ t: 'clan.leave' }) }, 'Leave clan')));
    }
    const nameIn = h('input', { maxlength: 24, placeholder: 'Clan name' });
    const tagIn = h('input', { maxlength: 4, placeholder: 'Tag (2 to 4 letters)', autocapitalize: 'characters' });
    return h('div', null,
      h('div', { class: 'section-title' }, 'Clans'),
      S.clans.length ? h('div', { class: 'list' }, S.clans.map(c => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${c.name} [${c.tag}]`), h('span', { class: 'muted small' }, `${c.members} member${c.members === 1 ? '' : 's'} · led by ${c.leader}`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => send({ t: 'clan.join', id: c.id }) }, 'Join')))))
        : h('p', { class: 'muted' }, 'No clans yet. Be the first.'),
      h('div', { class: 'section-title' }, 'Found a clan'),
      h('div', { class: 'card' }, nameIn, h('div', { style: 'height:8px' }), tagIn,
        h('button', { class: 'btn primary block', style: 'margin-top:10px', onclick: () => send({ t: 'clan.create', name: nameIn.value, tag: tagIn.value }) },
          `Found for ${S.content.clanCost} gold`)));
  }

  // ---------- bottom sheets ----------
  function sheetEl() {
    const close = () => { S.sheet = null; render(); };
    let body;
    if (S.sheet === 'shop') body = shopSheet();
    else if (S.sheet === 'battleItems') body = battleItemsSheet(close);
    else if (S.sheet.listItem) body = sellSheet(S.sheet.listItem, close);
    else if (S.sheet === 'inn') body = innSheet(close);
    else if (S.sheet.pet) body = petSheet(S.sheet.pet, close);
    else if (S.sheet.npc) body = h('div', null, h('h2', null, S.sheet.npc.name), h('p', null, S.sheet.npc.dialog || '…'));
    else if (S.sheet.visitor) body = visitorSheet(S.sheet.visitor);
    else if (S.sheet.info) body = h('div', null, h('h2', null, S.sheet.info), h('p', { class: 'muted' }, 'The doors are shut for now. This place opens in a later update.'));
    return h('div', { class: 'sheet-bg', onclick: e => { if (e.target === e.currentTarget) close(); } },
      h('div', { class: 'sheet', role: 'dialog' }, body, h('button', { class: 'btn block', style: 'margin-top:12px', onclick: close }, 'Close')));
  }

  function innSheet() {
    const m = S.me, cost = 2 * m.level;
    return h('div', null, h('h2', null, 'The Lantern Inn'),
      h('p', { class: 'muted' }, m.hp <= 0 ? 'The innkeeper patches you up for free.' : `A warm bed restores all HP and MP for ${cost} gold.`),
      h('button', { class: 'btn primary block', onclick: () => send({ t: 'town.rest' }) }, 'Rest'));
  }
  function visitorSheet(v) {
    const gift = v.gift ? `You received ${v.gift[1]} × ${item(v.gift[0]).name}.` : null;
    return h('div', null, h('p', { class: 'muted small' }, 'A rare visitor!'), h('h2', null, v.name), h('p', null, v.text), gift ? h('p', { class: 'gold' }, gift) : null);
  }

  function shopSheet() {
    return h('div', null, h('h2', null, "Odd Marten's Stall"), h('p', { class: 'muted small' }, `You have ${S.me.gold} gold.`),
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
      h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', onclick: () => { act({ type: 'item', item: id }); close(); } }, 'Use'))))));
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
    const p = S.me.pets.find(x => x.uid === uid);
    if (!p) { setTimeout(close); return h('div'); }
    const nick = h('input', { value: p.nickname, maxlength: 16 });
    return h('div', null, h('h2', null, p.nickname), h('p', { class: 'muted small' }, S.content.monsters[p.id].name),
      h('label', null, 'Rename'), nick,
      h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => send({ t: 'pet.rename', uid, nickname: nick.value }) }, 'Save name'),
      S.me.activePet === uid ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => send({ t: 'pet.active', uid: null }) }, 'Leave at camp') : null,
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
