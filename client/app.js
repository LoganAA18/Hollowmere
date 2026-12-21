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
    quests: 'M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11M9 8h6',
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
    chars: null, charsMax: 3, creating: false, charId: load('hm.char'), // character select (up to 3 per account)
    spend: {}, // stat points picked on the Hero page but not confirmed yet
    sheet: null, target: null,
    map: { id: null, obj: null, loading: null, pending: null, place: null },
    quests: null, questMarks: null, questPick: {}, // quest journal, "!"/"?" over NPCs, chosen "pick one" rewards
    staff: null, staffLog: [], staffDraft: '', staffForm: { name: '', reason: '', monster: '', level: '', item: '', qty: '1', map: '' }, // staff tools (admin.js)
  };
  function load(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function store(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} if (k === 'hm.token') tokenCookie(v); }
  // The staff pages (map editor, item editor) check the sign-in token from a cookie (server.js).
  function tokenCookie(v) { try { document.cookie = v ? `hm_token=${encodeURIComponent(v)}; path=/; SameSite=Strict` : 'hm_token=; path=/; max-age=0; SameSite=Strict'; } catch {} }
  tokenCookie(S.token);

  // ---------- networking ----------
  // account API (server/accounts/accounts.js). Errors keep the server's extra fields (verify, username...).
  async function api(route, body) {
    let r;
    try { r = await fetch(`api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); }
    catch { throw new Error('Could not reach the server.'); }
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(out.error || 'Could not reach the server.'), { data: out });
    return out;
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
    if (m.defs) Object.assign(S.defs || (S.defs = {}), m.defs);
    if (m.def && m.item) (S.defs || (S.defs = {}))[m.item] = m.def;
    switch (m.t) {
      case 'auth.failed': S.token = null; store('hm.token', null); S.ws = null; render(); break;
      case 'kicked': S.token = null; store('hm.token', null); toast(m.reason, true); render(); break;
      case 'state': {
        const wasBattle = S.battle, wasMe = S.me;
        if (m.me) S.creating = false;
        S.me = m.me; S.clan = m.clan; S.battle = m.battle; S.party = m.party || null; S.creation = m.content || S.creation;
        S.staff = m.staff || null; if (!S.staff && S.socialTab === 'staff') S.socialTab = 'chat';
        S.quests = m.quests || null; S.bounties = m.bounties || null; S.questMarks = m.questMarks || null; if (MV) MV.setMarks(S.questMarks);
        if (m.battle && !wasBattle) S.tab = 'explore';
        render();
        battleFx(wasBattle, wasMe);
        if (wasMe && S.me && wasMe.name === S.me.name) {
          if (S.me.level > wasMe.level) setTimeout(() => {
            sfx().play('levelup');
            // a short gold banner over everything; clicks pass through it
            const pts = S.me.points - (wasMe.points || 0);
            const el = h('div', { class: 'lvlup', 'aria-live': 'polite' }, h('small', null, 'Level up'), h('b', null, `Level ${S.me.level}`), pts > 0 ? h('span', null, `+${pts} stat points to spend`) : null);
            document.body.append(el); setTimeout(() => el.remove(), 2800);
          }, 900);
          else if (S.me.gold > wasMe.gold && !S.battle) sfx().play('coin');
        }
        if (!wasMe && S.me) window.scrollTo(0, 0);
        break;
      }
      case 'content': S.content = m.content; render(); break;
      case 'char.playing': S.charId = String(m.id); store('hm.char', S.charId); break;
      case 'chars': {
        S.chars = m.chars; S.charsMax = m.max || 3; S.creation = m.content || S.creation;
        Object.assign(S, { me: null, battle: null, clan: null, party: null, sheet: null, pub: null });
        if (m.switched) { S.charId = null; store('hm.char', null); S.tab = 'town'; }
        // reconnecting: go straight back to the character you were playing
        const again = S.charId && m.chars.find(c => String(c.id) === String(S.charId));
        if (again) send({ t: 'char.play', id: again.id });
        render();
        break;
      }
      case 'online': S.online = m.players; if (S.tab === 'social' || !document.activeElement || !document.activeElement.closest('input, textarea, select')) render(); break;
      case 'chat.history': S.chat[m.channel === 'global' ? 'global' : 'clan'] = m.messages; render(); break;
      case 'chat': {
        const key = m.channel === 'global' ? 'global' : 'clan';
        S.chat[key].push(m.message);
        if (S.chat[key].length > 200) S.chat[key].shift();
        if (S.tab === 'social' && S.socialTab === 'chat' && S.chatChannel === key) appendChat(m.message);
        else { if (S.chatChannel === key) appendChat(m.message, 'sidemsgs'); S.unread = true; renderTabs(); }
        break;
      }
      case 'market': S.market = m.listings; S.myBids = m.myBids || []; S.box = m.box || []; S.supply = m.supply || []; render(); break;
      case 'trades': S.trades = m.trades; render(); break;
      case 'orders': S.orders = m.orders; render(); break;
      case 'tradePeek': S.peek = m; render(); break;
      case 'clans': S.clans = m.clans; S.clanCharters = m.charters || []; render(); break;
      case 'staff.out': {
        const lines = m.lines.length ? m.lines : [{ text: 'Done.' }];
        S.staffLog.push({ cmd: m.cmd, lines }); if (S.staffLog.length > 60) S.staffLog.shift();
        if (S.tab === 'social' && S.socialTab === 'staff') render();
        else { const e = lines.find(l => l.error); toast(e ? e.error : lines[0].text, !!e); }
        break;
      }
      case 'staff.warning': S.sheet = { warning: m }; render(); break;
      case 'map.state': onMapState(m); break;
      case 'map.moved': if (MV && S.map.obj) MV.upsertPlayer(m.player); break;
      case 'map.left': if (MV) MV.removePlayer(m.name); break;
      case 'map.pos': if (MV) MV.correct(m.x, m.y); updatePlaceBar(); break;
      case 'map.event': S.sheet = { visitor: m }; render(); break;
      case 'npc.dialog': {
        // keep the sheet you opened by walking up; fill in what they have for you
        if (S.sheet && S.sheet.npc && S.sheet.npc.qkey === m.npc.key) S.sheet.dialog = m;
        else S.sheet = { npc: { name: m.npc.name, dialog: m.npc.dialog, qkey: m.npc.key }, dialog: m };
        render(); break;
      }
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
      case 'gather': S.gather = newGame(m.game); S.sheet = 'gather'; render(); runGather(); break;
      case 'gather.done': onGatherDone(m); break;
      case 'brew': S.gather = newGame({ ...m.game, brew: true }); S.sheet = 'gather'; render(); runGather(); break;
      case 'brew.done': if (S.gather) S.gather.result = m; for (const line of m.log || []) toast(line); render(); break;
      case 'forge': S.gather = newGame({ ...m.game, smith: 'forge' }); S.sheet = 'gather'; render(); runGather(); break;
      case 'refine': S.gather = newGame({ ...m.game, smith: 'refine' }); S.sheet = 'gather'; render(); runGather(); break;
      case 'forge.done': case 'refine.done': if (S.gather) S.gather.result = m; for (const line of m.log || []) toast(line); render(); break;
      case 'masterwork.done': toast(m.message, !m.ok); for (const line of m.log || []) toast(line); render(); break;
      case 'gem.done': S.gemResult = m; toast(m.message, !m.ok); for (const line of m.log || []) toast(line); if (m.ok) S.setPick = { ...(S.setPick || {}), item: m.item }; else if (m.item) S.setPick = { ...(S.setPick || {}), item: m.item }; else S.setPick = {}; render(); break;
      case 'party.invite': S.sheet = { partyInvite: m.from }; render(); break;
      case 'toast': toast(m.message); break;
      case 'error': toast(m.message, true); break;
    }
  }

  let toastTimer;
  function toast(text, bad) {
    const t = document.getElementById('toast');
    t.textContent = text; t.className = 'show' + (bad ? ' bad' : '') + ((S.battle && !S.battle.over && S.tab === 'explore') || document.querySelector('.namebar') ? ' at-top' : '');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, 2600);
  }

  // ---------- helpers ----------
  // Level 1 race sprite, drawn at a whole-number scale so the pixels stay crisp.
  const raceSprite = (race, cls = '') => h('img', { class: 'sprite ' + cls, src: `sprites/races/${race}.png`, alt: '', draggable: 'false' });
  const raceName = id => ((S.content && S.content.races || S.creation && S.creation.races || []).find(r => r.id === id) || {}).name || '';
  const item = id => (S.content && S.content.items[id]) || (S.defs && S.defs[id]) || { name: id, type: '?', price: 0 };
  const capw = w => (w ? w[0].toUpperCase() + w.slice(1) : '');
  // Same odds the server uses (breeder.js qualityOdds), shown from Breeder level 25.
  function babyOdds(qa, qb) {
    const T = S.content.tame, order = T.qualities.map(q => q.id), L = S.me.job.level;
    const ia = order.indexOf(qa), ib = order.indexOf(qb), hi = Math.max(ia, ib), lo = Math.min(ia, ib);
    const out = {}, add = (q, p) => { if (p > 0) out[q] = (out[q] || 0) + p; };
    if (order[hi] === 'legendary' && order[lo] === 'legendary') { const m = L >= 75 ? 0.04 : T.breed.mythicFromLegendary; add('mythic', m); add('legendary', 1 - m); }
    else { const up = T.breed.up + 0.10 * (L - 1) / 99, same = Math.min(T.breed.same, 1 - up); add(order[Math.min(hi + 1, order.indexOf('legendary'))], up); add(order[hi], same); add(order[lo], 1 - up - same); }
    return Object.entries(out).map(([q, p]) => `${capw(q)} ${Math.round(p * 100)}%`).join(' · ');
  }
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
    // any other text box you were typing in: find it again after the redraw by id or placeholder
    const fe = document.activeElement, typing = fe && /^(INPUT|TEXTAREA)$/.test(fe.tagName) && !/^(checkbox|radio|button|submit)$/.test(fe.type) ? fe : null;
    const typingKey = typing && (typing.id ? '#' + typing.id : typing.placeholder ? `${typing.tagName.toLowerCase()}[placeholder="${CSS.escape(typing.placeholder)}"]` : null);
    const typingSel = typing && typing.selectionStart != null ? [typing.selectionStart, typing.selectionEnd] : null;
    // read scroll spots before the old page is removed, so a re-render never jumps you back to the top
    const keepScroll = (document.querySelector('.desk-main') || {}).scrollTop || 0;
    const sideBox = document.getElementById('sidemsgs'), sideAtBottom = !sideBox || sideBox.scrollHeight - sideBox.scrollTop - sideBox.clientHeight < 40;
    const charBox = document.querySelector('.charpanel'), charScroll = charBox ? charBox.scrollTop : 0;
    const sheetBox = document.querySelector('.sheet'), sheetScroll = sheetBox ? sheetBox.scrollTop : 0, sheetWas = S.sheet;
    app.replaceChildren();
    if (!S.token) return app.append(authScreen());
    if (!S.connected && !S.me) return app.append(h('div', { class: 'hero-title' }, h('h1', null, 'Hollowmere'), h('p', { class: 'muted' }, 'Connecting...')));
    if (!S.connected) app.append(h('div', { class: 'conn' }, 'Reconnecting...'));
    if (!S.me) {
      if (S.chars && S.charId && S.chars.some(c => String(c.id) === String(S.charId))) return app.append(h('div', { class: 'hero-title' }, h('h1', null, 'Hollowmere'), h('p', { class: 'muted' }, 'Loading...')));
      if (S.chars && S.chars.length && !S.creating) return app.append(charsScreen());
      if (S.creation) app.append(createScreen());
      return;
    }
    if (!S.content) return;
    const screen = h('main', { class: 'screen desk-main' + (S.tab === 'town' ? ' is-town' : '') });
    const views = { town: townView, explore: exploreView, hero: heroView, quests: questsView, bag: bagView, social: socialView };
    screen.append(views[S.tab]());
    app.append(h('div', { class: 'desk' }, deskHeader(), h('div', { class: 'deskbody' }, charPanel(), screen, sidePanel())));
    if (S.sheet) app.append(sheetEl());
    screen.scrollTop = keepScroll;
    const sh = document.querySelector('.sheet'); if (sh && sheetScroll && S.sheet === sheetWas) sh.scrollTop = sheetScroll;
    const cp = document.querySelector('.charpanel'); if (cp) cp.scrollTop = charScroll;
    const sb = document.getElementById('sidemsgs'); if (sb && sideAtBottom) sb.scrollTop = sb.scrollHeight;
    if (focusedId === 'sidechatbox') { const box = document.getElementById('sidechatbox'); if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); } }
    if (S.tab === 'social' && S.socialTab === 'chat') {
      const msgs = document.getElementById('msgs'); if (msgs) msgs.scrollTop = msgs.scrollHeight;
      if (focusedChat) { const box = document.getElementById('chatbox'); box && box.focus(); }
    }
    if (S.sheet === 'pub') {
      const msgs = document.getElementById('pubmsgs'); if (msgs) msgs.scrollTop = msgs.scrollHeight;
      if (focusedId === 'pubbox') { const box = document.getElementById('pubbox'); box && box.focus(); }
    }
    if (S.tab === 'explore' && S.battle) { const log = document.getElementById('blog'); if (log) log.scrollTop = log.scrollHeight; }
    if (typingKey && !['#chatbox', '#sidechatbox', '#pubbox'].includes(typingKey) && document.activeElement === document.body) {
      const again = document.querySelector(typingKey);
      if (again && !again.disabled) { again.focus({ preventScroll: true }); if (typingSel && again.setSelectionRange) try { again.setSelectionRange(...typingSel); } catch (e) { /* not a text type */ } }
    }
    const tst = document.getElementById('toast'); if (tst) tst.classList.toggle('at-top', !!(S.battle && !S.battle.over && S.tab === 'explore'));
  }

  function renderTabs() {
    const old = document.querySelector('.deskmenu'); if (old) old.replaceWith(deskMenu());
    const oldT = document.querySelector('.tabs'); if (oldT) oldT.replaceWith(tabsEl());
  }

  function topBar() {
    const m = S.me;
    return h('header', { class: 'top' },
      h('div', { class: 'row' },
        h('span', { class: 'name' }, m.name, S.clan ? h('span', { class: 'muted small' }, ` [${S.clan.tag}]`) : null),
        h('span', { class: 'small muted' }, `Lv ${m.level} ${m.title} · `, h('span', { class: 'gold' }, `${m.gold} g`))),
      h('div', { class: 'bars' },
        bar('hp', m.hp, m.stats.hp, 'HP'), bar('mp', m.mp, m.stats.mp, 'MP'), energyBar(m.energy)));
  }

  // Energy: one bar for fights and job actions, refilling over time (Vitality makes it bigger, Dexterity refills it faster).
  function energyBar(e) {
    if (!e) return null;
    const label = e.free ? `Energy (free until level ${e.freeBelow})` : e.fullInMin ? `Energy · +${e.perHour}/h, full in ${e.fullInMin >= 60 ? `${Math.floor(e.fullInMin / 60)}h ${e.fullInMin % 60}m` : `${e.fullInMin}m`}` : 'Energy';
    return bar('energy', e.now, e.max, label);
  }

  function tabsEl() {
    const tab = (id, label) => h('button', { 'aria-current': S.tab === id ? 'page' : null,
      onclick: () => { S.tab = id; if (id === 'social') S.unread = false; S.sheet = null; render(); window.scrollTo(0, 0); } },
      svg(ICONS[id]), label, id === 'social' && S.unread ? h('span', { class: 'dot' }) : null);
    return h('nav', { class: 'tabs' }, h('div', { class: 'inner' },
      tab('town', 'Town'), tab('explore', S.battle && !S.battle.over ? 'Fight!' : 'Explore'), tab('hero', 'Hero'), tab('quests', 'Quests'), tab('bag', 'Bag'), tab('social', 'Social')));
  }

  // ---------- PC layout: top menu, character panel, main view, side panel ----------
  // Built for a desktop window (mouse and keyboard). Letter keys switch pages: see DESK_MENU.
  // sound effects (engine/sfx.js); a stub keeps the game working if the file is missing
  const sfx = () => window.HMSfx || { play() {}, on: false };
  const DESK_ICONS = {
    town: 'M3 11 12 4l9 7M5 10v10h14V10M10 20v-5h4v5',
    explore: 'M4 20 15 9M14 4l6 6-3 1-4-4zM20 20 9 9M10 4 4 10l3 1 4-4z',
    hero: 'M12 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM5 21c.8-4.5 3.6-7 7-7s6.2 2.5 7 7',
    quests: 'M6 3h10l3 3v15H6zM9 9h7M9 13h7M9 17h4',
    bag: 'M6 9h12l-1.2 11H7.2zM9 9V7a3 3 0 0 1 6 0v2',
    social: 'M4 5h16v11H10l-5 4v-4H4z',
    market: 'M4 9h16l-1-4H5zM5 9v11h14V9M9 20v-6h6v6',
    clan: 'M5 3h14v9c0 5-7 9-7 9s-7-4-7-9zM12 7v9M8.5 10.5h7',
    party: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM16 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20c.6-3.4 3-5 6-5s5.4 1.6 6 5M14.5 15.2c.5-.1 1-.2 1.5-.2 3 0 5.4 1.6 6 5',
    trade: 'M4 8h13l-3-3M20 16H7l3 3',
    sound: 'M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12',
    mute: 'M4 9h4l5-4v14l-5-4H4zM16 9l6 6M22 9l-6 6',
    players: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
    stats: 'M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z',
    skills: 'M13 2 5 14h6l-1 8 8-12h-6z',
    gear: 'M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6z',
    heart: 'M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 9c0 6-8 11-8 11z',
    potion: 'M10 3h4v4l3 3v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9l3-3z',
    bolt: 'M13 2 5 14h6l-1 8 8-12h-6z',
    star: 'M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z',
    pin: 'M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12zM12 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    paw: 'M7 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM12 7.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM7.5 18c0-3 2-5.5 4.5-5.5s4.5 2.5 4.5 5.5c0 1.5-1.5 2-4.5 2s-4.5-.5-4.5-2z',
    down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6', out: 'M14 4h6v16h-6M10 8l-4 4 4 4M6 12h10',
  };
  const ico = (name, cls = '') => { const s = svg(DESK_ICONS[name] || ''); if (cls) s.setAttribute('class', cls); s.setAttribute('aria-hidden', 'true'); return s; };
  const DESK_MENU = [['town', 'Town', 'T'], ['explore', 'Explore', 'X'], ['hero', 'Hero', 'H'], ['quests', 'Quests', 'Q'], ['bag', 'Bag', 'B'], ['social', 'Social', 'O']];
  S.fold = Object.assign({ pet: true, quest: true, online: true }, JSON.parse(load('hm.fold') || '{}'));

  function goTab(id, social) {
    S.tab = id; S.sheet = null;
    if (social === 'trades') social = 'market'; // player-to-player trades live on the Trading post page
    if (social) { S.socialTab = social; if (social === 'market') send({ t: 'market.browse' }); if (social === 'clan') send({ t: 'clan.list' }); }
    if (id === 'social' && S.socialTab === 'chat') S.unread = false;
    render();
    const c = document.querySelector('.desk-main'); if (c) { c.scrollTop = 0; c.classList.add('tabin'); }
  }

  function deskMenu() {
    const fight = S.battle && !S.battle.over;
    return h('nav', { class: 'deskmenu', 'aria-label': 'Main menu' }, DESK_MENU.map(([id, label, key]) =>
      h('button', { class: 'dm' + (S.tab === id ? ' on' : '') + (id === 'explore' && fight ? ' fight' : ''), 'aria-current': S.tab === id ? 'page' : null,
        title: `${label} (${key})`, onclick: () => goTab(id) },
        ico(id), id === 'explore' && fight ? 'Fight!' : label, h('kbd', null, key),
        id === 'social' && S.unread ? h('i', { class: 'dm-dot', 'aria-label': 'new messages' }) : null)));
  }
  function deskHeader() {
    return h('header', { class: 'deskhead' },
      h('div', { class: 'desklogo' },
        h('img', { src: 'icon.svg', alt: '', width: 28, height: 28 }),
        h('span', null, 'Hollowmere')),
      deskMenu(),
      h('div', { class: 'deskright' },
        h('span', { class: 'online-pill' }, h('i'), `${S.online.length} online`),
        h('button', { class: 'roundbtn', title: sfx().on ? 'Sound on (M to mute)' : 'Sound off (M to turn on)', 'aria-label': 'Sound', 'aria-pressed': String(sfx().on), onclick: () => { sfx().on = !sfx().on; render(); } }, ico(sfx().on ? 'sound' : 'mute')),
        h('button', { class: 'roundbtn', title: 'Switch character', 'aria-label': 'Switch character', onclick: switchChar }, ico('players')),
        h('button', { class: 'roundbtn', title: 'Sign out', 'aria-label': 'Sign out', onclick: logout }, ico('out'))));
  }

  function meter(kind, icon, cur, max, title) {
    const pct = max > 0 ? Math.max(0, Math.min(100, cur >= max ? 100 : Math.floor((cur / max) * 100))) : 0;
    return h('div', { class: `meter ${kind}`, title },
      h('span', { class: 'mi' }, ico(icon)),
      h('div', { class: 'mt', role: 'meter', 'aria-label': title, 'aria-valuemin': 0, 'aria-valuemax': max, 'aria-valuenow': cur },
        h('i', { style: `width:${pct}%` }), h('span', null, `${cur} / ${max}`), h('em', null, `${pct}%`)));
  }
  function fold(key, title, count, body) {
    const open = !!S.fold[key];
    return h('div', { class: 'fold' + (open ? ' open' : ''), id: `fold-${key}` },
      h('button', { class: 'fh', 'aria-expanded': open, onclick: () => { S.fold[key] = !open; store('hm.fold', JSON.stringify(S.fold)); render(); } },
        title, count != null ? h('span', { class: 'fcount' }, String(count)) : null, ico(open ? 'up' : 'down')),
      open ? h('div', { class: 'fb' }, body) : null);
  }
  function onlineList() {
    if (!S.online.length) return h('p', { class: 'muted small' }, 'Nobody else is online right now.');
    return h('div', { class: 'whos' }, S.online.slice(0, 30).map(p => h('button', { class: 'who', title: `Lv ${p.level} ${p.race} ${p.title}`,
      onclick: () => goTab('social', 'players') },
      p.raceId ? h('img', { class: 'px', src: `sprites/races/${p.raceId}.png`, alt: '' }) : h('span', { class: 'who-ph' }),
      h('span', { class: 'who-t' }, h('b', null, p.name, p.clan ? h('span', { class: 'muted' }, ` [${p.clan}]`) : null), h('span', null, h('i', { class: 'dot g' }), `Lv ${p.level} ${p.race}`)))));
  }
  function petFold() {
    const m = S.me, pet = (m.pets || []).find(p => p.uid === m.activePet);
    const body = pet
      ? h('div', { class: 'petrow' }, h('span', { class: 'slot' }, ico('paw')),
          h('div', null, h('b', null, pet.nickname), h('span', { class: 'muted small' }, `Lv ${pet.level} ${S.content.monsters[pet.id] ? S.content.monsters[pet.id].name : pet.id} · ${pet.hp}/${pet.maxHp} HP`)))
      : h('div', { class: 'petrow' }, h('span', { class: 'slot dashed' }, ico('paw')),
          h('p', { class: 'muted small' }, (m.pets || []).length ? 'No companion with you. Pick one on the Hero page.' : 'No companion yet. Weaken a monster in a fight, then tame it.'));
    return fold('pet', 'Companion', null, body);
  }
  function questFold() {
    const J = S.quests || { active: [] }, q = J.active.find(x => x.ready) || J.active[0];
    const body = q
      ? h('button', { class: 'qmini', onclick: () => goTab('quests') }, h('b', null, q.name),
          h('span', { class: 'muted small' }, q.ready ? `Ready: hand in to ${q.turnIn}` : (q.summary || `Hand in to ${q.turnIn}`)),
          J.active.length > 1 ? h('span', { class: 'muted small' }, `+${J.active.length - 1} more in your journal`) : null)
      : h('p', { class: 'muted small' }, 'No quests yet. Look for people on the map with a yellow ! over their head.');
    return fold('quest', 'Active quest', J.active.length || null, body);
  }

  function charPanel() {
    const m = S.me, e = m.energy;
    const quick = (icon, label, fn, badge) => h('button', { class: 'qk', title: label, onclick: fn }, ico(icon), h('span', null, label), badge ? h('i', { class: 'qk-badge' }, badge) : null);
    const left = m.points ? m.points - pendingTotal() : 0;
    return h('aside', { class: 'charpanel', 'aria-label': 'Your character' },
      h('div', { class: 'idcard' },
        h('div', { class: 'medal' }, h('img', { class: 'px', src: `sprites/races/${m.race}.png`, alt: '' }), h('span', { class: 'lvl' }, `Lv ${m.level}`)),
        h('div', { class: 'charname' }, m.name, S.clan ? h('span', { class: 'clantag' }, `[${S.clan.tag}]`) : null),
        h('div', { class: 'classbox' },
          h('div', { class: 'classname' }, `${raceName(m.race)} ${m.title}`),
          h('div', { class: 'pts' },
            h('button', { title: left ? `${left} stat points to spend` : 'Your stats', onclick: () => { goTab('hero'); const el = document.getElementById('statsec'); if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); } }, 'Stats', left ? h('i', null, String(left)) : null),
            h('button', { onclick: () => { S.sheet = 'skills'; render(); } }, 'Skills'),
            h('button', { onclick: () => goTab('bag') }, 'Gear')))),
      h('div', { class: 'meters' },
        meter('hp', 'heart', m.hp, m.stats.hp, 'Health'),
        meter('mp', 'potion', m.mp, m.stats.mp, 'Mana'),
        e ? meter('en', 'bolt', e.now, e.max, e.free ? `Energy (free until level ${e.freeBelow})` : e.fullInMin ? `Energy: +${e.perHour} an hour, full in ${e.fullInMin >= 60 ? `${Math.floor(e.fullInMin / 60)}h ${e.fullInMin % 60}m` : `${e.fullInMin}m`}` : 'Energy') : null,
        meter('xp', 'star', m.xp, m.xpNext, 'Experience to the next level')),
      h('div', { class: 'purse' },
        h('div', { class: 'prow' }, h('span', { class: 'coin', 'aria-hidden': 'true' }), h('b', null, String(m.gold)), h('span', null, 'Gold')),
        m.bank ? h('div', { class: 'prow sub' }, h('span', null, `${m.bank} g in the bank`)) : null),
      whereBtn(),
      h('div', { class: 'quick', 'aria-label': 'Shortcuts' },
        quick('bag', 'Bag', () => goTab('bag')),
        quick('quests', 'Quests', () => goTab('quests'), S.quests && S.quests.active.some(q => q.ready) ? '!' : null),
        quick('market', 'Market', () => goTab('social', 'market')),
        quick('trade', 'Trades', () => goTab('social', 'trades'), S.trades && S.trades.length ? String(S.trades.length) : null),
        quick('clan', 'Clan', () => goTab('social', 'clan')),
        quick('party', 'Party', () => goTab('social', 'party'), S.party ? String(S.party.members.length) : null),
        quick('players', 'Players', () => goTab('social', 'players')),
        quick('social', 'Chat', () => goTab('social', 'chat'), S.unread ? '•' : null)),
      h('button', { class: 'clanbar', onclick: () => goTab('social', 'clan') }, ico('clan'),
        h('span', null, S.clan ? S.clan.name : 'No clan yet'), h('em', null, S.clan ? 'Open' : 'Find one')),
      petFold(), questFold(),
      fold('online', 'Online', S.online.length, onlineList()));
  }

  // Right side: what you can do where you stand (in town), then a small chat.
  function sidePanel() {
    const out = [];
    if (S.tab === 'town') out.push(herePanel());
    if (S.tab === 'explore' && S.battle) out.push(battleLogPanel());
    if (!(S.tab === 'social' && S.socialTab === 'chat')) out.push(sideChat());
    return out.length ? h('aside', { class: 'sidepanel' }, out) : null;
  }
  function battleLogPanel() {
    const b = S.battle;
    return h('section', { class: 'panel blogpanel' }, h('h2', { class: 'ph' }, 'Battle log', h('span', { class: 'muted small' }, `Round ${b.round}`)),
      h('div', { class: 'blog', id: 'blog' }, b.log.map(line => h('p', { class: logClass(line) }, line))));
  }
  function refreshHere() {
    const old = document.getElementById('herepanel'); if (old) old.replaceWith(herePanel());
    const w = document.getElementById('wherebtn'); if (w) w.replaceWith(whereBtn());
  }
  function whereBtn() {
    const where = S.map.obj ? (HMMap.props(S.map.obj.json).name || S.content.town.name) : S.content.town.name;
    return h('button', { class: 'where', id: 'wherebtn', onclick: () => goTab('town') }, ico('pin'),
      h('span', null, h('b', null, where), h('span', null, S.battle && !S.battle.over ? 'In a fight' : S.map.place ? S.map.place.name : 'Out and about')));
  }
  // someone on this map has a quest mark: offer to walk you there ('?' hand-ins first, then the nearest '!')
  function questGuide() {
    if (!MV || !MV.markedNpcs || !MV.hero || (S.battle && !S.battle.over)) return null;
    const list = MV.markedNpcs(); if (!list.length) return null;
    const dist = n => Math.abs(n.x - MV.hero.x) + Math.abs(n.y - MV.hero.y);
    list.sort((a, b) => (a.mark === '?' ? 0 : 1) - (b.mark === '?' ? 0 : 1) || dist(a.npc) - dist(b.npc));
    const { npc, mark } = list[0];
    return h('button', { class: 'go quest-go', onclick: () => MV.walkToNpc(npc) }, ico('quests'),
      h('span', null, h('b', null, `Talk to ${npc.name}`), h('span', null, mark === '?' ? 'Waiting for you (green ?)' : 'Has work for you (yellow !)')));
  }
  function herePanel() {
      const pl = S.map.place;
      const go = (icon, title, sub, fn, main) => h('button', { class: 'go' + (main ? ' main' : ''), onclick: fn }, ico(icon), h('span', null, h('b', null, title), h('span', null, sub)));
      return h('section', { class: 'panel', id: 'herepanel' }, h('h2', { class: 'ph' }, "What's here"),
        pl ? h('p', { class: 'placeblurb' }, `You're at ${pl.name}.`) : h('p', { class: 'placeblurb' }, 'Walk with W A S D or the arrow keys, or click where you want to go. Walk onto a door to go in. Scroll the mouse wheel to zoom.'),
        h('div', { class: 'acts' },
          pl ? go('pin', pl.text || `Enter ${pl.name}`, 'Press Enter', () => send({ t: 'map.use' }), true) : null,
          questGuide(),
          S.battle && !S.battle.over ? go('explore', 'Back to the fight', 'Your fight is waiting', () => goTab('explore'), true)
            : go('explore', 'Hunt beyond the gate', 'Pick a place to fight', () => goTab('explore'), !pl),
          ...(onHomeMap() ? [
            go('town', 'The Lantern Inn', 'Rest and recover', () => { S.innName = null; S.sheet = 'inn'; render(); }),
            go('market', "Odd Marten's Stall", 'Supplies, and he buys anything', () => { S.shopName = null; S.shopId = 'trader'; S.sheet = 'shop'; render(); }),
            go('gear', 'Bank', `${S.me.bank || 0} g kept safe`, () => { S.bankName = null; S.sheet = 'bank'; render(); }),
          ] : nearbyPlaces().map(({ o, icon, sub }) => go(icon, o.name, sub, () => { if (MV && !MV.walkToPlace(o)) toast("Can't find a way there from here.", true); }))),
          go('trade', 'Market Board', 'Buy from and sell to players', () => goTab('social', 'market'))));
  }
  // Reedhaven keeps its quick links (they open straight away). In other towns the panel lists
  // that town's own inn, bank and nearest shops, and a click walks you to the door.
  function onHomeMap() { return !S.map.obj || S.map.id === 'reedhaven'; }
  function nearbyPlaces() {
    if (!S.map.obj || !MV || !MV.map || !MV.hero) return [];
    const pr = o => Object.fromEntries((o.properties || []).map(p => [p.name, p.value]));
    const hx = MV.hero.x, hy = MV.hero.y, T = MV.map.tilewidth;
    const dist = o => Math.abs(o.x / T - hx) + Math.abs(o.y / T - hy);
    const here = S.map.place && S.map.place.name;
    const all = MV.map.objects('place').filter(o => o.name !== here).map(o => ({ o, p: pr(o) }));
    const pick = (test, n) => all.filter(test).sort((a, b) => dist(a.o) - dist(b.o)).slice(0, n);
    const out = [];
    for (const { o } of pick(x => x.p.action === 'inn', 1)) out.push({ o, icon: 'town', sub: 'Rest and recover · walk there' });
    for (const { o } of pick(x => x.p.action === 'shop' && x.p.shop === 'bank', 1)) out.push({ o, icon: 'gear', sub: `${S.me.bank || 0} g kept safe · walk there` });
    for (const { o } of pick(x => x.p.action === 'shop' && x.p.shop !== 'bank', 2)) out.push({ o, icon: 'market', sub: 'Shop · walk there' });
    return out;
  }
  function sideChat() {
    const key = S.chatChannel;
    const input = h('input', { id: 'sidechatbox', maxlength: 200, placeholder: 'Press Enter to chat', value: S.chatDraft, oninput: e => { S.chatDraft = e.target.value; } });
    return h('section', { class: 'panel sidechat' },
      h('div', { class: 'ph' }, h('span', null, key === 'clan' ? `Clan chat` : 'World chat'),
        S.clan ? h('button', { class: 'linkish', onclick: () => { S.chatChannel = key === 'clan' ? 'global' : 'clan'; render(); } }, key === 'clan' ? 'World' : 'Clan') : null),
      h('div', { class: 'msgs', id: 'sidemsgs' }, S.chat[key].length ? S.chat[key].slice(-60).map(chatLine) : h('p', { class: 'muted small' }, 'No messages yet.')),
      // Enter sends and hands the keys back to the game (Enter again to keep talking)
      h('form', { onsubmit: ev => { ev.preventDefault(); const text = S.chatDraft.trim(); if (!text) { input.blur(); return; } send({ t: 'chat.send', channel: key, text }); S.chatDraft = ''; input.value = ''; input.blur(); } },
        input, h('button', { class: 'btn primary sm', type: 'submit' }, 'Send')));
  }

  // Letter keys switch pages; Enter jumps into the chat box. Never while typing.
  addEventListener('keydown', e => {
    if (!S.me || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    // Escape closes the open window (even from inside its text boxes), or leaves the chat box.
    if (e.code === 'Escape') {
      if (S.sheet && S.sheet.confirm) { e.preventDefault(); S.sheet = S.sheet.confirm.back || null; render(); return; }
      if (S.sheet && !S.gather) { e.preventDefault(); closeSheet(); return; }
      if (document.activeElement && document.activeElement.closest('input, textarea')) { document.activeElement.blur(); return; }
    }
    const t = e.target; if (t && t.closest && t.closest('input, textarea, select, [contenteditable]')) return;
    if (S.gather) return;
    const hit = DESK_MENU.find(([, , k]) => e.code === `Key${k}`);
    if (hit) { e.preventDefault(); goTab(hit[0]); return; }
    if (e.code === 'KeyM') { e.preventDefault(); sfx().on = !sfx().on; toast(sfx().on ? 'Sound on.' : 'Sound off.'); render(); return; }
    if (e.code === 'Enter' && !(S.tab === 'town' && S.map.place) && !S.sheet && !(S.tab === 'explore' && S.battle)) { const box = document.getElementById('sidechatbox') || document.getElementById('chatbox'); if (box) { e.preventDefault(); box.focus(); } }
  });

  // ---------- auth: sign in, sign up with email, confirm code, forgot password ----------
  // S.authMode: login | register | verify | forgot | reset. S.authInfo carries the username/email between steps.
  function signedIn(token) { S.token = token; store('hm.token', token); S.authMode = 'login'; S.authInfo = {}; S.account = null; connect(); }
  function authScreen() {
    const mode = S.authMode || 'login', info = S.authInfo || (S.authInfo = {});
    const go = (m, extra = {}) => { S.authMode = m; Object.assign(info, extra); render(); };
    const err = h('div', { class: 'err' }, info.error || '');
    const note = info.note ? h('p', { class: 'muted small' }, info.note) : null;
    info.error = null; info.note = null;
    const field = (label, attrs) => ({ label: h('label', null, label), el: h('input', attrs) });
    const submit = h('button', { class: 'btn primary block', type: 'submit', style: 'margin-top:16px' });
    const linkBtn = (text, onclick) => h('button', { type: 'button', class: 'linkish', onclick }, text);
    const run = async (fn) => {
      err.textContent = ''; submit.disabled = true;
      try { await fn(); }
      catch (x) {
        const d = x.data || {};
        if (d.verify) return go('verify', { username: d.username, email: d.email, devCode: d.devCode, error: d.devCode ? null : x.message });
        err.textContent = x.message; submit.disabled = false;
      }
    };
    let fields = [], onsubmit, extra = [];
    const seg = h('div', { class: 'seg' },
      h('button', { type: 'button', 'aria-pressed': mode === 'login', onclick: () => go('login') }, 'Sign in'),
      h('button', { type: 'button', 'aria-pressed': mode === 'register', onclick: () => go('register') }, 'New account'));

    if (mode === 'login' || mode === 'register') {
      const u = field(mode === 'login' ? 'Username or email' : 'Username', { autocomplete: mode === 'login' ? 'username' : 'username', autocapitalize: 'none', maxlength: mode === 'login' ? 254 : 20, placeholder: mode === 'login' ? 'Username or email' : 'Username', value: info.username || '' });
      const e = field('Email', { type: 'email', autocomplete: 'email', autocapitalize: 'none', maxlength: 254, placeholder: 'you@example.com' });
      const p = field('Password', { type: 'password', autocomplete: mode === 'login' ? 'current-password' : 'new-password', maxlength: 200, placeholder: mode === 'login' ? 'Password' : 'At least 8 characters' });
      fields = mode === 'login' ? [seg, u, p] : [seg, u, e, p];
      submit.textContent = mode === 'login' ? 'Sign in' : 'Create account';
      if (mode === 'register') extra.push(h('p', { class: 'muted small' }, "We'll email you a code to confirm the address. It's how you get back in if you forget your password."));
      else extra.push(h('p', { style: 'text-align:center;margin-top:12px' }, linkBtn('Forgot password or username?', () => go('forgot'))));
      onsubmit = () => run(async () => {
        if (mode === 'login') return signedIn((await api('login', { username: u.el.value.trim(), password: p.el.value })).token);
        const r = await api('register', { username: u.el.value.trim(), email: e.el.value.trim(), password: p.el.value });
        go('verify', { username: r.username, email: r.email, devCode: r.devCode });
      });
    } else if (mode === 'verify') {
      const c = field('Code', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '6-digit code', value: info.devCode || '' });
      fields = [h('h2', null, 'Confirm your email'),
        h('p', { class: 'muted' }, `We sent a 6-digit code to ${info.email || 'your email'}. Enter it to finish making ${info.username || 'your account'}.`),
        info.devCode ? h('p', { class: 'muted small' }, 'This server has no email set up yet, so the code is filled in for you.') : null, c];
      submit.textContent = 'Confirm';
      extra.push(h('p', { style: 'text-align:center;margin-top:12px' },
        linkBtn('Send a new code', () => run(async () => { const r = await api('resend', { username: info.username }); go('verify', { devCode: r.devCode || info.devCode, note: r.wait ? 'A code was just sent. Wait a minute before asking again.' : 'A new code is on its way.' }); })),
        ' · ', linkBtn('Back to sign in', () => go('login', { devCode: null }))));
      onsubmit = () => run(async () => signedIn((await api('verify', { username: info.username, code: c.el.value.trim() })).token));
    } else if (mode === 'forgot') {
      const e = field('Email or username', { autocomplete: 'email', autocapitalize: 'none', maxlength: 254, placeholder: 'you@example.com', value: info.login || '' });
      fields = [h('h2', null, 'Get back into your account'),
        h('p', { class: 'muted' }, "Enter your account's email or username. We'll email a code to reset your password, and remind you of your username."), e];
      submit.textContent = 'Email me a code';
      extra.push(h('p', { style: 'text-align:center;margin-top:12px' }, linkBtn('Back to sign in', () => go('login'))));
      onsubmit = () => run(async () => { const r = await api('forgot', { email: e.el.value.trim() }); go('reset', { login: e.el.value.trim(), note: r.message }); });
    } else if (mode === 'reset') {
      const c = field('Code from the email', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '6-digit code' });
      const p = field('New password', { type: 'password', autocomplete: 'new-password', maxlength: 200, placeholder: 'At least 8 characters' });
      fields = [h('h2', null, 'Choose a new password'), c, p];
      submit.textContent = 'Save password and sign in';
      extra.push(h('p', { style: 'text-align:center;margin-top:12px' },
        linkBtn('Send another code', () => run(async () => { const r = await api('forgot', { email: info.login }); go('reset', { note: r.message }); })),
        ' · ', linkBtn('Back to sign in', () => go('login'))));
      onsubmit = () => run(async () => signedIn((await api('reset', { email: info.login, code: c.el.value.trim(), password: p.el.value })).token));
    }
    // password boxes warn when Caps Lock is on
    const capsHint = el => { const tip = h('p', { class: 'capsnote', hidden: true }, 'Caps Lock is on.');
      const check = e => { if (e.getModifierState) tip.hidden = !e.getModifierState('CapsLock'); };
      el.addEventListener('keydown', check); el.addEventListener('keyup', check); el.addEventListener('blur', () => { tip.hidden = true; });
      return tip; };
    const flat = fields.filter(Boolean).flatMap(f => (f && f.el ? (f.el.type === 'password' ? [f.label, f.el, capsHint(f.el)] : [f.label, f.el]) : [f]));
    const form = h('form', { onsubmit: e => { e.preventDefault(); onsubmit(); } }, note, ...flat, submit, err, ...extra);
    return h('div', { class: 'screen gate narrow' },
      h('div', { class: 'hero-title' }, h('img', { src: 'icon.svg', alt: '', width: 56, height: 56 }), h('h1', null, 'Hollowmere'), h('p', { class: 'sub' }, 'A lamp-lit town. A drowned frontier. Other wanderers.')),
      h('div', { class: 'card' }, form));
  }

  // ---------- account email (character select): add or change the recovery email ----------
  function loadAccount() {
    if (S.account || S.accountLoading || !S.token) return;
    S.accountLoading = true;
    api('account', { token: S.token }).then(a => { S.account = a; }).catch(() => {}).finally(() => { S.accountLoading = false; render(); });
  }
  function accountCard() {
    loadAccount();
    const a = S.account;
    if (!a) return null;
    const ui = S.emailUi || (S.emailUi = { open: false, step: 'enter' });
    const err = h('div', { class: 'err' });
    const head = a.email
      ? h('p', { class: 'muted small' }, `Recovery email: ${a.email}${a.verified ? '' : ' (not confirmed)'} `, h('button', { type: 'button', class: 'linkish', onclick: () => { ui.open = !ui.open; ui.step = 'enter'; render(); } }, ui.open ? 'Cancel' : 'Change'))
      : h('div', null, h('b', null, 'Add an email to protect your account'),
          h('p', { class: 'muted small' }, 'Without one, a forgotten password means a lost account.'),
          ui.open ? null : h('button', { class: 'btn sm', onclick: () => { ui.open = true; ui.step = 'enter'; render(); } }, 'Add email'));
    if (!ui.open) return h('div', { class: 'card', style: 'margin-top:16px' }, head);
    let form;
    if (ui.step === 'enter') {
      const e = h('input', { type: 'email', autocomplete: 'email', maxlength: 254, placeholder: 'you@example.com' });
      const p = h('input', { type: 'password', autocomplete: 'current-password', maxlength: 200, placeholder: 'Your password' });
      form = h('form', { onsubmit: async ev => {
        ev.preventDefault();
        try { const r = await api('setemail', { token: S.token, password: p.value, email: e.value.trim() }); ui.step = 'code'; ui.to = r.email; render(); }
        catch (x) { err.textContent = x.message; }
      } }, h('label', null, 'Email'), e, h('label', null, 'Password'), p, h('button', { class: 'btn primary block', style: 'margin-top:12px' }, 'Send code'), err);
    } else {
      const c = h('input', { inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, placeholder: '6-digit code' });
      form = h('form', { onsubmit: async ev => {
        ev.preventDefault();
        try { await api('confirmemail', { token: S.token, code: c.value.trim() }); S.account = null; ui.open = false; toast('Email saved.'); render(); }
        catch (x) { err.textContent = x.message; }
      } }, h('p', { class: 'muted small' }, `We sent a code to ${ui.to}.`), c, h('button', { class: 'btn primary block', style: 'margin-top:12px' }, 'Confirm'), err);
    }
    return h('div', { class: 'card', style: 'margin-top:16px' }, head, form);
  }

  // ---------- character select: up to 3 characters per account ----------
  function playChar(id) { S.charId = String(id); store('hm.char', S.charId); send({ t: 'char.play', id }); render(); }
  function charsScreen() {
    const room = S.chars.length < S.charsMax;
    // one character: put the Play button in focus so Enter starts the game
    if (S.chars.length) requestAnimationFrame(() => { const b = document.querySelector('.charcard .btn'); if (b && document.activeElement === document.body) b.focus(); });
    return h('div', { class: 'screen gate narrow' },
      h('div', { class: 'hero-title small-brand' }, h('img', { src: 'icon.svg', alt: '', width: 44, height: 44 }), h('h1', null, 'Hollowmere')),
      h('h2', null, 'Your characters'),
      h('p', { class: 'muted' }, `An account holds up to ${S.charsMax} characters. Each keeps its own gold, items, companions and bank: nothing moves between them.`),
      h('div', { class: 'list' }, S.chars.map(c => h('div', { class: 'item charcard', onclick: e => { if (!e.target.closest('button')) playChar(c.id); } },
        c.raceId ? h('div', { class: 'cportrait' }, raceSprite(c.raceId)) : null,
        h('div', { class: 'meta', style: 'flex:1' }, h('b', { class: 'cname' }, c.name), h('span', { class: 'muted small' }, `Lv ${c.level} ${c.race} ${c.title}${c.job ? ` · ${c.job}` : ''}`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => playChar(c.id) }, 'Play', h('kbd', null, 'Enter')))))),
      room ? h('button', { class: 'btn block', style: 'margin-top:16px', onclick: () => { S.creating = true; S.createPick = { race: null, name: '' }; render(); } }, `New character (${S.chars.length}/${S.charsMax})`)
        : h('p', { class: 'muted small', style: 'margin-top:16px' }, `All ${S.charsMax} slots are used.`),
      accountCard(),
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: logout }, 'Sign out'));
  }
  function switchChar() { S.charId = null; store('hm.char', null); send({ t: 'char.switch' }); }

  // ---------- character creation ----------
  function createScreen() {
    const c = S.creation, pick = S.createPick;
    const fmtBonus = b => Object.entries(b).map(([k, v]) => `${v > 0 ? '+' : ''}${v} ${(c.statNames && c.statNames[k]) || k.toUpperCase()}`).join(', ');
    const begin = () => { if (!pick.race) return; S.charId = null; send({ t: 'char.create', name: pick.name, race: pick.race }); };
    const name = h('input', { id: 'newname', value: pick.name, maxlength: 16, placeholder: 'Your name (3 to 16 letters, numbers or _)', autocapitalize: 'words',
      oninput: e => { pick.name = e.target.value; }, onkeydown: e => { if (e.key === 'Enter') begin(); } });
    const ready = pick.race;
    return h('div', { class: 'screen gate wide' },
      h('h1', { style: 'margin-top:20px' }, 'Who are you?'),
      h('p', { class: 'muted' }, `Pick your people. Everyone starts as a Novice and chooses a class at level ${c.classLevel || 10}.`),
      h('div', { class: 'section-title' }, 'People'),
      h('div', { class: 'race-grid' }, c.races.map(r => h('div', { class: 'card pick race', role: 'button', tabindex: 0, 'aria-pressed': pick.race === r.id,
        onclick: () => { pick.race = r.id; render(); const n = document.getElementById('newname'); if (n && !n.value) n.focus(); },
        onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick.race = r.id; render(); } } },
        h('div', { class: 'race-art' }, raceSprite(r.id)),
        h('div', { class: 'race-info' }, h('h3', null, r.name), h('p', { class: 'muted small' }, r.blurb), h('span', { class: 'pill' }, fmtBonus(r.bonus)), h('p', { class: 'small' }, h('b', null, r.signature), ` · ${r.passive} ${r.twist}`))))),
      h('div', { class: 'namebar' },
        h('div', null, h('div', { class: 'section-title' }, ready ? `Name your ${raceName(pick.race) || c.races.find(r => r.id === pick.race).name}` : 'Name'), name),
        h('button', { class: 'btn primary', disabled: !ready, onclick: begin }, ready ? 'Begin' : 'Pick your people first')),
      S.chars && S.chars.length ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { S.creating = false; render(); } }, 'Back to your characters') : null,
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
    const veil = h('div', { class: 'fightveil', id: 'fightveil', hidden: true },
      h('div', null, h('b', null, "You're in a fight"), h('span', null, 'Finish it before you walk on.'),
        h('button', { class: 'btn primary', onclick: () => goTab('explore') }, 'Back to the fight', h('kbd', null, 'X'))));
    mapEl = h('div', { class: 'townmap' }, canvas, h('div', { class: 'maphud' }, h('span', { class: 'chip', id: 'mapwhere' }, ''), mapBtn), placeBar, pad, veil);
    MV = new HMMapView(canvas, {
      spriteBase: 'sprites/map/',
      onStep: (x, y) => send({ t: 'map.step', x, y }),
      onArrive: () => { updatePlaceBar(); autoEnter(); },
      onTalk: n => {
        const qkey = `${S.map.id}/${n.key}`;
        S.sheet = { npc: { ...n, qkey }, dialog: null }; render();
        send({ t: 'npc.talk', key: qkey });
      },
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
    if (p.questMarks) S.questMarks = p.questMarks;
    MV.setMarks(S.questMarks);
    updatePlaceBar();
    S.map.entered = S.map.place; // arriving on a door doesn't walk you straight back in
    endTravel();
    if (S.tab === 'town') render();
  }
  function updatePlaceBar() {
    const bar = document.getElementById('placebar');
    if (!MV || !MV.hero || !S.map.obj) return;
    const pl = S.map.obj.placeAt(MV.hero.x, MV.hero.y);
    const changed = (S.map.place && S.map.place.obj) !== (pl && pl.obj);
    S.map.place = pl;
    if (changed) refreshHere();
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
    setTimeout(() => { S.map.traveling = null; if (MV) MV.paused = !!S.sheet || !!(S.battle && !S.battle.over); hideCurtain(); }, Math.max(0, 900 - (performance.now() - t.at)));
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
      case 'bank': S.bankName = m.name; S.sheet = 'bank'; break;
      case 'pub': S.sheet = 'pub'; break;
      case 'shop': S.shopName = m.name; S.shopId = m.shop || 'trader'; S.sheet = 'shop'; break;
      case 'market': S.tab = 'social'; S.socialTab = 'market'; send({ t: 'market.browse' }); break;
      case 'clanhall': S.tab = 'social'; S.socialTab = 'clan'; send({ t: 'clan.list' }); break;
      case 'exit': S.tab = 'explore'; break;
      case 'smithy': S.shopName = m.name; S.shopId = 'smithy'; S.sheet = 'shop'; break;
      default: S.sheet = { info: m.name };
    }
    render();
  }

  function townView() {
    const mv = mapView();
    // The places that used to be listed under the map are in the side panel ("What's here").
    const view = h('div', { class: 'townwrap' }, mapEl);
    const fighting = !!(S.battle && !S.battle.over);
    mv.paused = !!S.sheet || fighting;
    if (fighting) { mv.held.clear(); if (mv.hero) mv.hero.path = []; }
    const veil = mapEl.querySelector('#fightveil'); if (veil) veil.hidden = !fighting;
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
      S.me.hp <= 0 ? h('p', { class: 'busy' }, "You're too hurt to fight. Rest at the inn first.")
        : noEnergy('fight') ? h('p', { class: 'busy' }, `You're out of energy for hunting. It comes back ${S.me.energy.perHour} an hour` + (S.me.energy.fullInMin ? ` (full in ${S.me.energy.fullInMin >= 60 ? `${Math.floor(S.me.energy.fullInMin / 60)}h ${S.me.energy.fullInMin % 60}m` : `${S.me.energy.fullInMin}m`}).` : '.')) : null,
      h('p', { class: 'muted' }, 'Pick a place to hunt. Each search finds one creature.' + (S.me.energy && S.me.energy.cost.fight ? ` A hunt costs ${S.me.energy.cost.fight} energy; mining, fishing and crafting cost ${S.me.energy.cost.gather} per try.` : '')),
      (() => { // the best place for your level, so you don't have to scroll for it
        const lv = S.me.level, z = S.content.zones.find(z => lv >= z.minLevel && z.levels && lv >= z.levels[0] && lv <= z.levels[1]);
        if (!z) return null;
        return h('div', { class: 'bestzone' }, h('span', null, 'Best for your level: ', h('b', null, z.name), h('span', { class: 'muted' }, ` · Lv ${z.levels[0]}-${z.levels[1]}`)),
          h('button', { class: 'btn sm primary', disabled: S.me.hp <= 0, onclick: () => send({ t: 'fight.start', zone: z.id }) }, 'Hunt there'));
      })(),
      h('div', { class: 'zones' }, S.content.zones.map(z => {
        const locked = S.me.level < z.minLevel, lv = S.me.level;
        const fit = !locked && z.levels && lv >= z.levels[0] && lv <= z.levels[1];
        const easy = !locked && z.levels && lv > z.levels[1] + 3;
        return h('div', { class: `zone biome-${z.biome || 'fen'}` + (locked ? ' locked' : '') + (fit ? ' fit' : '') + (easy ? ' easy' : '') },
          h('div', { class: 'zband', 'aria-hidden': 'true' }),
          h('div', { class: 'meta' },
            h('div', { class: 'zhead' }, h('b', null, z.name), fit ? h('span', { class: 'zbadge' }, 'Your level') : easy ? h('span', { class: 'zbadge dim' }, 'Easy now') : null),
            h('span', { class: 'zlv' }, locked ? `Opens at level ${z.minLevel} · ${z.minLevel - lv} to go` : z.levels ? `Lv ${z.levels[0]}-${z.levels[1]} · ${capw(z.biome || '')}` : capw(z.biome || '')),
            locked ? null : h('span', { class: 'muted small' }, z.blurb), gatherInfo(z, locked)),
          h('div', { class: 'actions' }, gatherButton(z, locked), h('button', { class: 'btn sm primary', disabled: locked || S.me.hp <= 0, title: S.me.energy && S.me.energy.cost.fight ? `Costs ${S.me.energy.cost.fight} energy` : null, onclick: () => send({ t: 'fight.start', zone: z.id }) }, locked ? 'Locked' : 'Hunt')));
      })),
      null);
  }

  // ---------- gathering (Mining, Fishing) ----------
  const GATHER_KIND = { mining: { verb: 'Mine', spot: 'Veins', doing: 'Mining' }, fishing: { verb: 'Fish', spot: 'Fishing spots', doing: 'Fishing' } };
  function gatherHere(z) {
    const j = S.me.job, T = S.content.jobs && S.content.jobs.gather;
    if (!j || !GATHER_KIND[j.id] || !T || !T[z.id] || !T[z.id][j.id]) return null;
    return { kind: j.id, ...T[z.id] };
  }
  function spotsReady(zoneId, kind) {
    const R = S.content.jobs.gatherRules, list = (S.me.spots || {})[`${zoneId}:${kind}`];
    if (!list) return { ready: R.spotsPerZone, total: R.spotsPerZone };
    return { ready: list.filter(s => s.left > 0 || (s.refillAt && Date.now() >= s.refillAt)).length, total: R.spotsPerZone };
  }
  const hasTool = kind => Object.entries(S.me.inventory || {}).some(([id, n]) => { const it = item(id); return n > 0 && it.type === 'tool' && it.tool === kind; });
  const noEnergy = kind => { const e = S.me.energy; return !!(e && !e.free && e.cost && e.cost[kind] && e.now < e.cost[kind]); };
  function gatherInfo(z, locked) {
    const g = gatherHere(z);
    if (!g || locked) return null;
    const low = S.me.job.level < g.jobLevel, sp = spotsReady(z.id, g.kind);
    if (!hasTool(g.kind)) return h('span', { class: 'muted small gather-info' }, `Buy a ${g.kind === 'mining' ? 'pickaxe' : 'fishing rod'} from the trader to start.`);
    return h('span', { class: 'muted small gather-info' }, low ? `${GATHER_KIND[g.kind].spot} need ${S.me.job.name} level ${g.jobLevel}` : `${GATHER_KIND[g.kind].spot} ready: ${sp.ready}/${sp.total}`);
  }
  function gatherButton(z, locked) {
    const g = gatherHere(z);
    if (!g || locked) return null;
    const off = S.me.hp <= 0 || S.me.job.level < g.jobLevel || !hasTool(g.kind);
    return h('span', { class: 'btnrow', style: 'display:inline-flex;gap:6px' },
      h('button', { class: 'btn sm', disabled: off, onclick: () => send({ t: 'gather.start', zone: z.id }) }, GATHER_KIND[g.kind].verb),
      h('button', { class: 'btn sm', disabled: off, title: 'Quick mode: the simple tap bar, with a smaller bonus', onclick: () => send({ t: 'gather.start', zone: z.id, quick: true }) }, 'Quick'));
  }
  // Minigames, by style. Each draws its own view, animates in tick(g, ms) and says what to send when done.
  //   tapbar: quick mode (and smithing/brewing). strike: Mining. reel: Fishing.
  // The server replays what we report (clicks, hook time, hold times) and decides the result.
  const gNow = g => performance.now() - g.startedAt;
  const GATHER_GAMES = {
    tapbar: {
      view: g => h('div', { class: 'tapbar', role: 'button', 'aria-label': 'Click or press Space when the bar crosses the bright mark', onpointerdown: e => { e.preventDefault(); gatherTap(); } },
        h('div', { class: 'tapbar-track' },
          h('i', { class: 'tapbar-mark', style: `left:${g.game.mark[0] * 100}%;width:${(g.game.mark[1] - g.game.mark[0]) * 100}%` }),
          h('i', { class: 'tapbar-fill', id: 'tapbar-fill' }),
          g.tap != null ? h('i', { class: 'tapbar-tap', style: `left:${g.tap * 100}%` }) : null),
        h('p', { class: 'muted small', style: 'margin-top:8px;text-align:center' }, g.tap == null ? 'Click here or press Space when the bar crosses the bright mark.' : 'Tapped!')),
      key: () => gatherTap(),
      tick: (g, ms) => { const el = document.getElementById('tapbar-fill'); if (el) el.style.width = `${Math.min(1, ms / g.game.durationMs) * 100}%`; return ms >= g.game.durationMs; },
      finish: g => ({ tap: g.tap }),
    },
    // Sweet spot strike: click each crack while it glows.
    strike: {
      view: g => h('div', null,
        h('div', { class: 'rock', id: 'rock', onpointerdown: e => { e.preventDefault(); strikeClick(g, e); } },
          g.game.cracks.map((k, i) => h('i', { class: 'crack' + (k.gold ? ' gold' : ''), id: `crack${i}`,
            style: `left:${k.x * 100}%;top:${k.y * 100}%;width:${k.r * 200}%;height:${k.r * 200}%` }))),
        h('p', { class: 'muted small', id: 'strike-note', style: 'margin-top:8px;text-align:center' }, 'Click each crack while it glows. Hit all three for bonus ore. A gold crack hides a gem.')),
      tick: (g, ms) => {
        g.game.cracks.forEach((k, i) => {
          const el = document.getElementById(`crack${i}`); if (!el) return;
          const on = ms >= k.at && ms <= k.at + k.life;
          el.classList.toggle('on', on && !g.hits.has(i));
          el.classList.toggle('done', g.hits.has(i));
        });
        return ms >= g.game.durationMs;
      },
      finish: g => ({ clicks: g.clicks }),
    },
    // Tension reel: hook on the bite, then hold to lift the green zone and keep the fish in it.
    reel: {
      view: g => h('div', { class: 'reel', onpointerdown: e => { e.preventDefault(); reelDown(g); }, onpointerup: () => reelUp(g), onpointerleave: () => reelUp(g) },
        h('div', { class: 'reel-water' }, h('i', { class: 'float', id: 'float' })),
        h('div', { class: 'reel-bar' }, h('i', { class: 'reel-zone', id: 'reel-zone', style: `height:${g.game.zoneH * 100}%` }), h('i', { class: 'reel-fish', id: 'reel-fish' })),
        h('div', { class: 'reel-meter' }, h('i', { id: 'reel-meter' })),
        h('p', { class: 'muted small', id: 'reel-note', style: 'margin-top:8px;text-align:center' }, 'Wait for the float to dip, then click or press Space to hook.')),
      key: (g, down) => (down ? reelDown(g) : reelUp(g)),
      tick: (g, ms) => {
        const G = g.game, note = document.getElementById('reel-note'), fl = document.getElementById('float');
        if (g.hook == null) {
          const bite = ms >= G.biteAt;
          if (fl) fl.classList.toggle('bite', bite);
          if (note && bite && !note.classList.contains('alert')) { note.textContent = 'Bite! Hook it now: click or press Space.'; note.classList.add('alert'); sfx().play('bite'); }
          return ms >= G.biteAt + G.hookMs; // missed the hook: the normal catch
        }
        // replay the same physics as the server, one step at a time
        const end = g.hook + G.reelMs, upTo = Math.min(ms, end), dt = G.stepMs / 1000;
        while (g.simT + G.stepMs <= upTo) {
          // held at step t exactly as the server will replay it from the press times
          const t = g.simT, down = (g.held != null && t >= g.held) || g.presses.some(([a, b]) => t >= a && t < b);
          g.v += (down ? G.lift : -G.fall) * dt; g.pos += g.v * dt;
          if (g.pos < 0) { g.pos = 0; g.v = 0; }
          if (g.pos > 1 - G.zoneH) { g.pos = 1 - G.zoneH; g.v = 0; }
          const f = fishAt(G.fish, (t - g.hook) / 1000);
          if (f >= g.pos && f <= g.pos + G.zoneH) g.inside += 1;
          g.steps += 1; g.fish = f; g.simT += G.stepMs;
        }
        const z = document.getElementById('reel-zone'), fi = document.getElementById('reel-fish'), m = document.getElementById('reel-meter');
        if (z) z.style.bottom = `${g.pos * 100}%`;
        if (fi) { fi.style.bottom = `${g.fish * 100}%`; fi.classList.toggle('in', g.fish >= g.pos && g.fish <= g.pos + G.zoneH); }
        if (m) m.style.width = `${(g.steps ? g.inside / g.steps : 0) * 100}%`;
        if (note) { note.textContent = 'Hold the mouse button or Space to lift the green zone. Let go to drop it. Keep the fish inside.'; note.classList.remove('alert'); }
        if (fl && !fl.classList.contains('hooked')) fl.classList.add('hooked');
        return ms >= end;
      },
      finish: g => { if (g.held != null) g.presses.push([g.held, null]); return { hook: g.hook, presses: g.presses }; },
    },
  };
  const fishAt = (f, s) => Math.max(0.04, Math.min(0.96, 0.5 + f.a1 * Math.sin(f.w1 * s + f.p1) + f.a2 * Math.sin(f.w2 * s + f.p2)));
  function strikeClick(g, e) {
    if (g.sent) return;
    const r = document.getElementById('rock').getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height, t = Math.round(gNow(g));
    // the crack glowing now (or the next one), so one click is spent per crack
    const i = g.game.cracks.findIndex(k => t >= k.at - 150 && t <= k.at + k.life + 150);
    if (i < 0 || g.tried.has(i)) return;
    g.tried.add(i);
    g.clicks.push({ i, x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000, t });
    const k = g.game.cracks[i];
    if (Math.hypot(x - k.x, y - k.y) <= k.r * 1.2) { g.hits.add(i); sfx().play('clink'); }
    const note = document.getElementById('strike-note');
    if (note) note.textContent = `${g.hits.size} of ${g.game.cracks.length} cracks struck${g.hits.has(i) && k.gold ? ', and a glint of gem!' : '.'}`;
  }
  function reelDown(g) {
    if (g.sent) return;
    const t = Math.round(gNow(g));
    if (g.hook == null) {
      if (t >= g.game.biteAt && t <= g.game.biteAt + g.game.hookMs) { g.hook = t; g.simT = t; }
      return; // clicking before the bite does nothing
    }
    if (g.held == null) g.held = t;
  }
  function reelUp(g) {
    if (g.held == null) return;
    g.presses.push([g.held, Math.round(gNow(g))]); g.held = null;
  }
  function newGame(game) {
    return { game, startedAt: performance.now(), tap: null, sent: false, result: null,
      clicks: [], hits: new Set(), tried: new Set(), // strike
      hook: null, held: null, presses: [], pos: 0.5 - (game.zoneH || 0) / 2, v: 0, simT: 0, inside: 0, steps: 0, fish: 0.5 }; // reel
  }
  const gameOf = g => GATHER_GAMES[g.game.style] || GATHER_GAMES.tapbar;
  function gatherTap() {
    const g = S.gather;
    if (!g || g.tap != null || g.sent) return;
    g.tap = Math.round(Math.min(1, gNow(g) / g.game.durationMs) * 1000) / 1000;
    render();
  }
  // Space plays the minigame on PC (and doesn't scroll the page)
  function gatherKey(e, down) {
    const g = S.gather;
    if (down && e.key === 'Enter' && !e.repeat && g && g.result && !g.game.brew && !g.game.smith && S.sheet === 'gather' && !e.target.closest('input,textarea,select')) {
      e.preventDefault(); send({ t: 'gather.start', zone: g.game.zone }); return;
    }
    if (e.code !== 'Space' || !g || g.sent || g.result || S.sheet !== 'gather') return;
    e.preventDefault();
    if (e.repeat) return;
    const game = gameOf(g);
    if (game.key) game.key(g, down);
  }
  addEventListener('keydown', e => gatherKey(e, true));
  addEventListener('keyup', e => { const g = S.gather; if (e.code === 'Space' && g && gameOf(g) === GATHER_GAMES.reel) gatherKey(e, false); });
  function runGather() {
    const g = S.gather;
    if (!g || g.sent || S.sheet !== 'gather') return;
    const game = gameOf(g);
    if (game.tick(g, gNow(g))) {
      g.sent = true;
      send({ t: g.game.smith ? `${g.game.smith}.finish` : g.game.brew ? 'brew.finish' : 'gather.finish', ...game.finish(g) });
      return;
    }
    requestAnimationFrame(runGather);
  }
  function onGatherDone(m) {
    if (!S.gather) S.gather = { game: { zone: m.zone, kind: m.kind } };
    S.gather.result = m;
    if (m.ambush) { S.sheet = null; S.gather = null; S.tab = 'explore'; toast(`Ambushed by ${m.ambush}!`, true); }
    for (const line of m.log || []) toast(line);
    render();
  }
  function gatherSheet(close) {
    const g = S.gather;
    if (!g) return h('p', null, '…');
    if (g.game.brew) return brewSheet(g, close);
    if (g.game.smith) return smithGameSheet(g, close);
    const zone = S.content.zones.find(z => z.id === g.game.zone), K = GATHER_KIND[g.game.kind];
    const r = g.result;
    if (!r) return h('div', null, h('h3', null, `${K.doing} in ${zone.name}`), (GATHER_GAMES[g.game.style] || GATHER_GAMES.tapbar).view(g));
    return h('div', null,
      h('h3', null, `${K.doing} in ${zone.name}`),
      h('p', null, gatherVerdict(r), r.got.length ? `You got ${r.got.join(', ')}.` : 'Nothing this time.'),
      r.lost.length ? h('p', { class: 'muted small' }, `Your bag is full, so you left behind ${r.lost.join(', ')}.`) : null,
      r.finds.length ? h('p', { class: 'gold' }, `Rare find: ${r.finds.join(' and ')}!`) : null,
      h('p', { class: 'muted small' }, `+${r.xp} ${S.me.job ? S.me.job.name : ''} XP`),
      S.me.job ? bar('xp', S.me.job.xp, S.me.job.xpNext, `${S.me.job.name} level ${S.me.job.level}`) : null,
      h('p', { class: 'muted small', style: 'margin-top:8px' }, (sp => `${K.spot} ready here: ${sp.ready}/${sp.total}`)(spotsReady(g.game.zone, g.game.kind))),
      h('div', { class: 'btnrow', style: 'margin-top:12px' },
        h('button', { class: 'btn', title: 'Quick mode: the simple tap bar, with a smaller bonus', onclick: () => send({ t: 'gather.start', zone: g.game.zone, quick: true }) }, 'Quick'),
        h('button', { class: 'btn primary', onclick: () => send({ t: 'gather.start', zone: g.game.zone }) }, `${K.verb} again`, h('kbd', null, 'Enter'))));
  }
  function gatherVerdict(r) {
    const b = t => h('b', { class: 'gold' }, t + ' ');
    if (r.style === 'strike') return r.hits === r.of ? b('All three cracks struck!') : h('span', null, `${r.hits} of ${r.of} cracks struck. `);
    if (r.style === 'reel') return !r.hooked ? h('span', null, 'It nibbled and got away from the hook, but you still landed one. ') : b(`Kept it in the zone ${Math.round(r.score * 100)}% of the time${r.score >= 0.8 ? ': a great catch!' : r.hit ? ': a good catch.' : '.'}`);
    return r.hit ? b('Right on the mark!') : null;
  }

  // ---------- brewing ----------
  const recipeById = id => S.content.jobs.recipes.find(r => r.id === id);
  const haveAll = r => Object.entries(r.needs).every(([id, n]) => (S.me.inventory[id] || 0) >= n);
  // Hidden recipes: unseen until someone on the server finds a scroll; usable once you read one.
  const knowsRecipe = r => !r.hidden || (S.me.recipes || []).includes(r.id);
  const seesRecipe = r => !r.hidden || knowsRecipe(r) || (S.content.discovered || []).includes(r.id);
  const recipeNote = r => (!knowsRecipe(r) ? 'Hidden recipe: read its recipe scroll to learn it' : null);
  const feeNote = r => (r.fee ? ` · fee ${r.fee} g` : '');
  const atCauldron = () => !!(S.me.pos && S.content.jobs.stations.includes(S.me.pos.map));
  function cauldronSheet() {
    const m = S.me, list = S.content.jobs.recipes;
    return h('div', null,
      h('h3', null, 'Cauldron'),
      atCauldron() ? h('p', { class: 'muted small' }, 'Pick a recipe. Tap the bright mark while it brews for one extra.') : h('p', { class: 'muted small' }, 'You need to be in a town to use a cauldron.'),
      h('div', { class: 'list' }, list.filter(seesRecipe).map(r => {
        const locked = m.job.level < r.level || !knowsRecipe(r), ok = !locked && haveAll(r) && m.gold >= (r.fee || 0);
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${item(r.makes).name} ×${r.yield}`),
            h('span', { class: 'muted small', style: 'display:block' }, recipeNote(r) || (m.job.level < r.level ? `Needs Brewing level ${r.level}` : Object.entries(r.needs).map(([id, n]) => `${item(id).name} ${m.inventory[id] || 0}/${n}`).join(' · ') + feeNote(r))),
            h('span', { class: 'muted small', style: 'display:block' }, item(r.makes).desc)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (ok ? ' primary' : ''), disabled: !ok || !atCauldron(), onclick: () => send({ t: 'brew.start', recipe: r.id }) }, 'Brew')));
      })), ordersList('brewing'));
  }
  function brewSheet(g, close) {
    const r = recipeById(g.game.recipe), res = g.result;
    if (!res) return h('div', null, h('h3', null, `Brewing ${item(r.makes).name}`), (GATHER_GAMES[g.game.style] || GATHER_GAMES.tapbar).view(g));
    return h('div', null,
      h('h3', null, `Brewing ${item(r.makes).name}`),
      h('p', null, res.hit ? h('b', { class: 'gold' }, 'Right on the mark! ') : null, res.kept ? `You made ${res.qty} × ${item(res.item).name}.` : 'Your bag is full, so the brew was lost.'),
      h('p', { class: 'muted small' }, `+${res.xp} Brewing XP`),
      bar('xp', S.me.job.xp, S.me.job.xpNext, `Brewing level ${S.me.job.level}`),
      h('div', { class: 'btnrow', style: 'margin-top:12px' },
        h('button', { class: 'btn', onclick: () => { S.gather = null; S.sheet = 'cauldron'; render(); } }, 'Back to recipes'),
        h('button', { class: 'btn primary', disabled: !haveAll(r), onclick: () => send({ t: 'brew.start', recipe: r.id }) }, 'Brew again')));
  }
  // ---------- smithing: forge, gem refining, gem setting ----------
  const atForge = () => !!(S.me.pos && S.content.smith.stations.includes(S.me.pos.map));
  const KIND_NAMES = { blade: 'Blades', bow: 'Bows', staff: 'Staves', totem: 'Totems', plate: 'Plate', leather: 'Jerkins', robe: 'Robes', ring: 'Rings', amulet: 'Amulets' };
  const gemInfo = id => { const mm = /^gem_t(\d)(?:_([cpfx]))?$/.exec(id); return mm ? { t: Number(mm[1]), g: mm[2] ? 'rcpfx'.indexOf(mm[2]) : 0 } : null; };
  function forgeSheet() {
    const m = S.me, SM = S.content.smith, tab = S.forgeTab || 'forge';
    const tabs = h('div', { class: 'btnrow', style: 'margin-bottom:10px' }, [['forge', 'Forge'], ['refine', 'Refine'], ['set', 'Set gems'], ['masterwork', 'Masterwork']].map(([id, label]) =>
      h('button', { class: 'btn sm' + (tab === id ? ' primary' : ''), onclick: () => { S.forgeTab = id; render(); } }, label)));
    const where = atForge() ? null : h('p', { class: 'muted small' }, 'You need to be in a town to use a forge.');
    let body;
    if (tab === 'forge') {
      const tier = S.forgeTier ?? Math.max(0, SM.recipes.filter(r => r.level <= m.job.level).reduce((a, r) => Math.max(a, r.tier), 0));
      const tiers = h('div', { class: 'btnrow', style: 'flex-wrap:wrap;gap:6px;margin-bottom:8px' }, Array.from({ length: 10 }, (_, t) =>
        h('button', { class: 'btn sm' + (t === tier ? ' primary' : ''), onclick: () => { S.forgeTier = t; render(); } }, `T${t + 1}`)));
      body = [h('p', { class: 'muted small' }, 'Tap the bright mark while it forges: hitting it rolls the rarity twice and keeps the better one. Forged gear goes up to Notable and says who made it.'), tiers,
        m.job.level >= SM.catalystLevel ? h('div', { class: 'field', style: 'margin-bottom:8px' }, h('select', { onchange: e => { S.catalyst = e.target.value || null; } },
          h('option', { value: '' }, 'No catalyst'),
          SM.relics.filter(id => m.inventory[id] > 0).map(id => h('option', { value: id, selected: S.catalyst === id }, `Catalyst: ${item(id).name} (×${m.inventory[id]})`)))) : null,
        h('div', { class: 'list' }, SM.recipes.filter(r => r.tier === tier && seesRecipe(r)).map(r => {
          const locked = m.job.level < r.level || !knowsRecipe(r), ok = !locked && haveAll(r) && m.gold >= (r.fee || 0);
          const name = r.kind ? `${item(r.makes).name} (${KIND_NAMES[r.kind]})` : item(r.makes).name;
          return h('div', { class: 'item' },
            h('div', { class: 'meta' }, h('b', null, name),
              h('span', { class: 'muted small', style: 'display:block' }, recipeNote(r) || (m.job.level < r.level ? `Needs Smithing level ${r.level}` : Object.entries(r.needs).map(([id, n]) => `${item(id).name} ${m.inventory[id] || 0}/${n}`).join(' · ') + feeNote(r)))),
            h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (ok ? ' primary' : ''), disabled: !ok || !atForge(), onclick: () => send({ t: 'forge.start', recipe: r.id, catalyst: r.kind && S.catalyst && m.inventory[S.catalyst] > 0 ? S.catalyst : null }) }, 'Forge')));
        }))];
    } else if (tab === 'refine') {
      const gems = Object.entries(m.inventory).filter(([id]) => gemInfo(id) && gemInfo(id).g < 4);
      const shards = Object.entries(m.inventory).filter(([id]) => /^gemshard_t\d$/.test(id));
      const locked = m.job.level < SM.refineLevel;
      body = [h('p', { class: 'muted small' }, `Rough, Cut, Polished, Flawless, Radiant. Each step, tap inside the green zone; it gets smaller every grade (${SM.grades.slice(1).map(g => Math.round(g.zone * 100) + '%').join(', ')}). A miss cracks the gem into 2 or 3 shards. You can stop whenever you like.`),
        locked ? h('p', { class: 'small' }, `Refining opens at Smithing level ${SM.refineLevel}.`) : null,
        gems.length ? h('div', { class: 'list' }, gems.map(([id, n]) => { const gi = gemInfo(id); return h('div', { class: 'item' },
          h('div', { class: 'meta' }, itemName(id, n > 1 ? ` ×${n}` : ''), h('span', { class: 'muted small', style: 'display:block' }, `Next: ${SM.grades[gi.g + 1].name} · green zone ${Math.round(SM.grades[gi.g + 1].zone * 100)}%`)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: locked || !atForge(), onclick: () => send({ t: 'refine.start', gem: id }) }, 'Refine'))); })) : h('p', { class: 'muted small' }, 'No gems to refine. Miners find them in ore veins.'),
        shards.length ? [h('div', { class: 'section-title' }, 'Shards'), h('div', { class: 'list' }, shards.map(([id, n]) => h('div', { class: 'item' },
          h('div', { class: 'meta' }, itemName(id, ` ×${n}`)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm', disabled: locked || n < SM.shardsToFuse || !atForge(), onclick: () => send({ t: 'gem.fuse', tier: Number(id.slice(-1)) }) }, `Fuse ${SM.shardsToFuse}`)))))] : null];
    } else if (tab === 'masterwork') {
      body = masterworkTab(m);
    } else {
      const pick = S.setPick || (S.setPick = {});
      const gear = Object.entries(m.inventory).filter(([id]) => ['weapon', 'armor', 'charm'].includes(item(id).type) && item(id).stats);
      const gems = Object.entries(m.inventory).filter(([id]) => gemInfo(id));
      const locked = m.job.level < SM.setLevel;
      const g = pick.item && m.inventory[pick.item] ? item(pick.item) : null;
      const plus = g ? (g.plus || 0) : 0, gi = pick.gem && m.inventory[pick.gem] ? gemInfo(pick.gem) : null;
      const useLens = !!S.useLens && m.inventory.gemlens > 0;
      const chance = g && gi && plus < 10 ? Math.min(1, SM.setOdds[plus] + (gi.g === 4 ? 0.05 : 0) + (useLens ? SM.lensBonus : 0)) : null;
      const fee = g && plus < 10 ? Math.round(SM.setFee.base * (plus + 1) ** 2 * (1 + SM.setFee.perTier * (g.tier || 0))) : null;
      body = [h('p', { class: 'muted small' }, `Each gem adds 6% to the gear's stats plus the gem's own stat, up to +10. A failed try loses the gem and cracks the gear; the ${SM.maxCracks}rd crack shatters it into Legendary Fragments. Chance: ${SM.setOdds.map(o => Math.round(o * 100) + '%').join(', ')}. Radiant gems add 5 points.`),
        locked ? h('p', { class: 'small' }, `Setting gems opens at Smithing level ${SM.setLevel}.`) : null,
        h('div', { class: 'section-title' }, '1. Gear (from your bag)'),
        gear.length ? h('div', { class: 'list' }, gear.map(([id]) => h('div', { class: 'item' + (pick.item === id ? ' selected' : '') },
          h('div', { class: 'meta' }, itemName(id), h('span', { class: 'muted small', style: 'display:block' }, item(id).desc)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (pick.item === id ? ' primary' : ''), onclick: () => { pick.item = id; render(); } }, pick.item === id ? 'Picked' : 'Pick'))))) : h('p', { class: 'muted small' }, 'No gear in your bag.'),
        h('div', { class: 'section-title' }, '2. Gem'),
        gems.length ? h('div', { class: 'list' }, gems.map(([id, n]) => h('div', { class: 'item' + (pick.gem === id ? ' selected' : '') },
          h('div', { class: 'meta' }, itemName(id, n > 1 ? ` ×${n}` : '')),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (pick.gem === id ? ' primary' : ''), onclick: () => { pick.gem = id; render(); } }, pick.gem === id ? 'Picked' : 'Pick'))))) : h('p', { class: 'muted small' }, 'No gems in your bag.'),
        h('button', { class: 'btn primary block', style: 'margin-top:12px', disabled: locked || !atForge() || chance == null, onclick: () => send({ t: 'gem.set', item: pick.item, gem: pick.gem, lens: useLens }) },
          chance == null ? (g && plus >= 10 ? 'Already +10' : 'Pick gear and a gem') : `Set gem: +${plus} to +${plus + 1} (${Math.round(chance * 100)}% · ${fee} gold)`),
        m.inventory.gemlens > 0 ? h('label', { class: 'small', style: 'display:flex;gap:8px;align-items:center;margin-top:8px' },
          h('input', { type: 'checkbox', style: 'width:auto;min-height:0', checked: useLens, onchange: e => { S.useLens = e.target.checked; render(); } }), `Use a Gem Lens (+${Math.round(SM.lensBonus * 100)} points, ${m.inventory.gemlens} left)`) : null,
        g && g.cracks ? h('p', { class: 'small', style: 'color:#e5484d;margin-top:6px' }, `This gear has ${g.cracks} of ${SM.maxCracks} cracks.`) : null,
        g && g.cracks && m.inventory.smithpolish > 0 ? h('button', { class: 'btn block', style: 'margin-top:6px', disabled: !atForge(), onclick: () => send({ t: 'gem.mend', item: pick.item }) }, "Mend a crack (uses a Smith's Polish)") : null];
    }
    return h('div', null, h('h3', null, 'Forge'), where, tabs, body, ordersList('smithing'));
  }
  // Masterwork (step J8): scrolls in your bag, salvaging, restoring broken One of Ones.
  function masterworkTab(m) {
    const MWc = S.content.masterwork, inv = m.inventory, fmt = n => n.toLocaleString('en-US');
    const bossName = id => (MWc.bosses.find(b => b.id === id) || {}).name || id;
    const goodGem = Object.keys(inv).find(id => { const g = gemInfo(id); return g && g.g >= MWc.gemGrade && inv[id] > 0; });
    const relicCount = S.content.smith.relics.reduce((a, id) => a + (inv[id] || 0), 0);
    const scrolls = Object.keys(inv).filter(id => item(id).type === 'mwscroll' && inv[id] > 0);
    const DAY = 86400e3, now = Date.now();
    const req = (ok, text) => h('span', { class: 'small', style: `display:block;color:${ok ? '#7bc47f' : '#c9a0a0'}` }, (ok ? '✓ ' : '✗ ') + text);
    const card = id => {
      const sc = item(id), R = MWc.ranks[sc.mw], oo = sc.mw === 'oneofone';
      const trophies = MWc.bosses.filter(b => (inv[b.trophy] || 0) >= R.trophies);
      const pickBoss = oo ? sc.boss : ((S.mwBoss && S.mwBoss[id]) || (trophies[0] || {}).id);
      const bossRow = MWc.bosses.find(b => b.id === pickBoss);
      const last = (m.masterwork || {})[sc.mw], wait = last != null ? last + R.every - now : 0;
      const checks = [
        req(m.job.level >= R.level, `Smithing level ${R.level}`),
        oo ? req((inv[MWc.bosses.find(b => b.id === sc.boss).shard] || 0) >= R.shards, `${R.shards} ${bossName(sc.boss)} shards (${inv[MWc.bosses.find(b => b.id === sc.boss).shard] || 0})`)
           : req((inv[R.frag] || 0) >= R.frags, `${R.frags} ${item(R.frag).name}s (${inv[R.frag] || 0})`),
        req(!!bossRow && (inv[bossRow.trophy] || 0) >= R.trophies, `${R.trophies} × ${bossRow ? item(bossRow.trophy).name : 'boss trophy'}${oo ? '' : ' (sets the tier)'}`),
        R.relics ? req(relicCount >= R.relics, `${R.relics} relics, any kind (${relicCount})`) : null,
        req(!!goodGem, 'A Flawless or Radiant gem'),
        req(m.gold >= R.gold, `${fmt(R.gold)} gold`),
        req(wait <= 0, wait > 0 ? `Next ${R.name} try in ${Math.ceil(wait / DAY)} days` : `1 try every ${R.every / DAY} days`),
      ];
      const ready = checks.every(c => !c || c.textContent.startsWith('✓'));
      return h('div', { class: 'card', style: 'padding:12px;margin-bottom:10px' },
        itemName(id), h('p', { class: 'muted small', style: 'margin:4px 0' }, oo ? 'Only while nobody on the server owns it.' : `Makes a ${R.name} ${item(id).name.split(' ').pop()} made by you.`),
        !oo && trophies.length > 1 ? h('select', { style: 'margin:6px 0', onchange: e => { S.mwBoss = { ...(S.mwBoss || {}), [id]: e.target.value }; render(); } },
          trophies.map(b => h('option', { value: b.id, selected: b.id === pickBoss }, `${item(b.trophy).name} (tier ${b.tier + 1})`))) : null,
        checks,
        h('p', { class: 'muted small', style: 'margin:6px 0 0' }, 'A failed try uses up everything except the scroll.'),
        h('button', { class: 'btn primary block', style: 'margin-top:8px', disabled: !ready || !atForge(), onclick: () => send({ t: 'masterwork.forge', scroll: id, boss: pickBoss }) }, `Try the ${R.name} Masterwork`));
    };
    const salvageable = Object.keys(inv).filter(id => MWc.salvage[item(id).rarity] && item(id).stats && !item(id).unique && !Object.values(m.equipment).includes(id));
    const broken = Object.keys(inv).filter(id => item(id).broken);
    const RS = MWc.restore;
    return [h('p', { class: 'muted small' }, 'The only way to forge Legendary, Mythic and One of One gear. Masterwork scrolls drop from bosses; you keep a scroll until a try succeeds.'),
      h('div', { class: 'section-title' }, 'Your Masterwork scrolls'),
      scrolls.length ? scrolls.map(card) : h('p', { class: 'muted small' }, 'You have no Masterwork scrolls. Bosses drop them, rarely. Other players may sell them at the trading post.'),
      h('div', { class: 'section-title' }, 'Salvage gear into fragments'),
      h('p', { class: 'muted small' }, `Notable gear gives ${MWc.salvage.notable[1]} Legendary Fragments; Legendary gives ${MWc.salvage.legendary[1]} and Mythic ${MWc.salvage.mythic[1]} Mythic Fragments. The gear is gone for good.`),
      salvageable.length ? h('div', { class: 'list' }, salvageable.map(id => h('div', { class: 'item' }, h('div', { class: 'meta' }, itemName(id)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm', disabled: !atForge(), onclick: () => send({ t: 'forge.salvage', item: id }) }, 'Salvage'))))) : h('p', { class: 'muted small' }, 'No Notable or better gear in your bag.'),
      broken.length ? [h('div', { class: 'section-title' }, 'Restore a broken One of One'),
        h('p', { class: 'muted small' }, `Smithing level ${RS.level}: ${fmt(RS.gold)} gold, ${RS.shards} of its boss's shards and its trophy. Always works; it comes back at +0.`),
        h('div', { class: 'list' }, broken.map(id => h('div', { class: 'item' }, h('div', { class: 'meta' }, itemName(id)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: !atForge() || m.job.level < RS.level, onclick: () => send({ t: 'masterwork.restore', item: id }) }, 'Restore')))))] : null];
  }
  function smithGameSheet(g, close) {
    const res = g.result, forge = g.game.smith === 'forge';
    const SM = S.content.smith;
    const title = forge ? `Forging ${item((SM.recipes.find(r => r.id === g.game.recipe) || {}).makes).name}` : `Refining ${item(g.game.gem).name}`;
    if (!res) return h('div', null, h('h3', null, title),
      forge ? null : h('p', { class: 'small' }, `Aim for ${SM.grades[g.game.grade].name}: the green zone is ${Math.round(SM.grades[g.game.grade].zone * 100)}% of the bar.`),
      (GATHER_GAMES[g.game.style] || GATHER_GAMES.tapbar).view(g));
    const back = h('button', { class: 'btn', onclick: () => { S.gather = null; S.sheet = 'forge'; render(); } }, 'Back to the forge');
    if (forge) return h('div', null, h('h3', null, title),
      h('p', null, res.hit ? h('b', { class: 'gold' }, 'Right on the mark! ') : null, res.kept ? ['You made ', itemName(res.item), '.'] : 'Your bag is full, so the piece was lost.'),
      res.kept ? h('p', { class: 'muted small' }, item(res.item).desc) : null,
      h('p', { class: 'muted small' }, `+${res.xp} Smithing XP`), bar('xp', S.me.job.xp, S.me.job.xpNext, `Smithing level ${S.me.job.level}`),
      h('div', { class: 'btnrow', style: 'margin-top:12px' }, back,
        h('button', { class: 'btn primary', disabled: !haveAll(SM.recipes.find(r => r.id === g.game.recipe)), onclick: () => send({ t: 'forge.start', recipe: g.game.recipe }) }, 'Forge again')));
    const next = res.hit && gemInfo(res.item) && gemInfo(res.item).g < 4;
    return h('div', null, h('h3', null, title),
      res.hit ? h('p', null, h('b', { class: 'gold' }, 'Clean cut! '), 'It is now ', itemName(res.item), '.') : h('p', null, `The gem cracks into ${res.shards} shards.`),
      h('p', { class: 'muted small' }, `+${res.xp} Smithing XP`),
      h('div', { class: 'btnrow', style: 'margin-top:12px' }, back,
        next ? h('button', { class: 'btn primary', onclick: () => send({ t: 'refine.start', gem: res.item }) }, `Keep going: ${SM.grades[gemInfo(res.item).g + 1].name}`) : null));
  }
  function elixirLine() {
    const e = S.me.elixir;
    if (!e) return null;
    return h('p', { class: 'small', style: 'margin-top:8px' }, h('b', { class: 'gold' }, item(e.id).name), e.fights > 0 ? ` · ${e.fights} fights left` : ' · wears off at your next fight');
  }

  // ---------- battle screen (Lantern & Wood v2 layout) ----------
  // A painted scene (hero left, creatures right, nameplates, turn order), a result card when it ends,
  // and an action bar with keys: Space/A attack, 1-0 skills, I item, E tame, G guard, F flee, Tab next target.
  const SKILL_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
  const BIOME_OF = id => ((S.content && S.content.zones.find(z => z.id === id)) || {}).biome || 'fen';
  const battleItems = () => Object.entries(S.me.inventory).filter(([id]) => item(id).type === 'consumable' && !item(id).treat && !item(id).elixir);
  const RESULT_TEXT = {
    victory: ['Victory!', 'The way is clear.'], tamed: ['Tamed!', 'A new companion joins you.'], escaped: ['It got away', 'The creature slipped off into the wild.'],
    fled: ['You got away', 'You live to fight another day.'], defeat: ['Defeated', 'You were carried back to rest.'],
  };
  // why a skill can't be pressed right now (short label), or ''
  function skillWait(sk) {
    const b = S.battle, round = b.round || 1, readyAt = b.readyAt || {};
    if (sk.once && (b.used || []).includes(sk.id)) return 'Used';
    if (round < (sk.fromRound || 1)) return `R${sk.fromRound}`;
    if (round < (readyAt[sk.id] || 0)) return `${readyAt[sk.id] - round}`;
    if (S.me.mp < sk.mp) return 'MP';
    return '';
  }
  function useSkill(sk) {
    const b = S.battle; if (!b || !b.yourTurn || skillWait(sk)) return;
    const mate = b.group && S.ally && b.party.find(a => a.name === S.ally);
    const onMate = !!mate && sk.target === 'self' && !!(sk.heal || sk.cleanse || sk.ally) && (!mate.down || !!sk.revive);
    act({ type: 'skill', skill: sk.id, target: S.target, ally: onMate ? mate.name : undefined });
  }
  function cycleTarget(dir = 1) {
    const live = (S.battle && S.battle.foes.filter(f => f.hp > 0)) || [];
    if (live.length < 2) return;
    const i = live.findIndex(f => f.key === S.target);
    S.target = live[(i + dir + live.length) % live.length].key; render();
  }
  function battleRewards(b) {
    const out = [];
    for (const line of b.log) {
      let m;
      if ((m = /^Victory! \+(\d+) XP, \+(\d+) gold/.exec(line))) { out.push(['xp', `+${m[1]} XP`], ['gold', `+${m[2]} gold`]); }
      else if ((m = /^Found: (.*)\.$/.exec(line))) m[1].split(', ').forEach(t => out.push(['loot', t]));
      else if ((m = /short (\d+) gold and (\d+) XP/.exec(line))) { if (+m[1]) out.push(['lost', `-${m[1]} gold`]); if (+m[2]) out.push(['lost', `-${m[2]} XP`]); }
      else if ((m = /^The (.+?) bows its head\. It joins \w+! \((\w+), Lv (\d+)\)/.exec(line))) { out.push(['loot', `${m[1]} · Lv ${m[3]} ${m[2]}`]); if (/stable/.test(line)) out.push(['xp', 'Sent to your stable']); }
      else if (/^You reached level/.test(line)) out.push(['level', line.replace(/^You reached /, '').replace(/[.!].*$/, '!').replace(/^l/, 'L')]);
    }
    return out;
  }
  function logClass(line) {
    if (/^(Victory|You reached level|Your path deepens)/.test(line)) return 'good';
    if (/^Found:|joins you|tamed/i.test(line)) return 'loot';
    if (/^Critical/.test(line)) return 'crit';
    if (/hits you|You take|you for \d|fallen|You fall|knocked out/.test(line)) return 'hurt';
    if (/recover|mends|heal/i.test(line)) return 'heal';
    if (/^You /.test(line)) return 'mine';
    return '';
  }
  function battleView() {
    const b = S.battle, m = S.me;
    const live = b.foes.filter(f => f.hp > 0);
    if (!live.find(f => f.key === S.target)) S.target = live[0] && live[0].key;
    const pills = fx => fx.map(e => h('span', { class: 'pill fx' + (e.bad ? ' bad' : ' good'), title: S.content.effects[e.id].desc }, `${e.name} ${e.turns}`));
    const plateBar = (kind, cur, max) => h('div', { class: `pbar ${kind}` }, h('i', { style: `width:${max > 0 ? Math.max(0, Math.min(100, cur / max * 100)) : 0}%` }), h('span', null, `${Math.max(0, cur)} / ${max}`));
    const foeEl = f => h('div', { class: 'bfoe' + (f.hp <= 0 ? ' down' : '') + (f.key === S.target && !b.over ? ' targeted' : '') + (f.boss || f.rank === 'boss' ? ' boss' : f.rank === 'elite' ? ' elite' : ''),
      'data-unit': `foe:${f.key}`, role: f.hp > 0 && !b.over ? 'button' : null, tabindex: f.hp > 0 && !b.over ? 0 : null, 'aria-pressed': f.key === S.target, 'aria-label': `${f.name}, level ${f.level}, ${f.hp} of ${f.maxHp} HP`,
      onclick: f.hp > 0 && !b.over ? () => { S.target = f.key; render(); } : null },
      h('div', { class: 'plate' },
        h('div', { class: 'pl-head' }, h('b', null, f.name), h('span', null, `Lv ${f.level}`),
          f.rank && f.rank !== 'normal' ? h('span', { class: 'rank ' + f.rank }, f.rank === 'boss' ? 'Boss' : 'Elite') : null),
        plateBar('hp', f.hp, f.maxHp),
        f.effects.length ? h('div', { class: 'fxrow' }, pills(f.effects)) : null),
      h('div', { class: 'body' }, h('span', null, f.name[0]), f.key === S.target && !b.over && live.length > 1 ? h('i', { class: 'aim', 'aria-hidden': 'true' }) : null));
    // group fights: one small card per player; tap a teammate to aim heals, revives and items at them
    if (b.group && S.ally && !b.party.some(a => a.name === S.ally && !a.left)) S.ally = null;
    const allyCard = a => h('div', { class: 'card ally-mini' + (a.down ? ' fallen' : '') + (a.left ? ' down' : '') + (a.turn ? ' targeted' : '') + (S.ally === a.name ? ' chosen' : ''),
      'data-unit': a.you ? 'me' : `ally:${a.name}`, role: a.left ? null : 'button', tabindex: a.left ? null : 0, 'aria-pressed': S.ally === a.name,
      onclick: a.left ? null : () => { S.ally = a.you || S.ally === a.name ? null : a.name; render(); } },
      h('div', { class: 'row' }, h('b', null, a.you ? `${a.name} (you)` : a.name), h('span', { class: 'muted small' }, a.left ? 'Left' : a.down ? 'Down' : `Lv ${a.level}`)),
      plateBar('hp', a.hp, a.maxHp),
      a.pet ? h('span', { class: 'muted small' }, a.pet.down ? `${a.pet.name}: knocked out` : `${a.pet.name} ${a.pet.hp}/${a.pet.maxHp}`) : null,
      a.effects.length && !a.you ? h('div', { class: 'fxrow' }, pills(a.effects)) : null);
    const order = (b.next || []).slice(0, 5);
    const banner = b.over ? null
      : b.aiPlays ? h('div', { class: 'bbanner wait' }, 'The party AI plays your turns')
      : b.yourTurn ? h('div', { class: 'bbanner' }, h('b', null, 'Your turn'), h('span', null, S.ally ? `Heals and items go to ${S.ally}` : live.length > 1 ? 'Pick a target, then an action' : 'Choose an action'))
      : h('div', { class: 'bbanner wait' }, h('i', { class: 'spin', 'aria-hidden': 'true' }), b.turnOf ? `${b.turnOf}'s turn` : 'The creatures move...');
    const res = b.over && (RESULT_TEXT[b.result] || RESULT_TEXT.escaped);
    // the result card animates in once, not again on every later redraw
    const resKey = b.over ? `${b.zone}/${b.round}/${b.result}/${b.log.length}` : null, resFresh = resKey && S.resultSeen !== resKey; if (resKey) S.resultSeen = resKey;
    const rewards = b.over ? battleRewards(b) : [];
    const scene = h('div', { class: `bscene biome-${BIOME_OF(b.zone)}` + (b.over ? ' over res-' + b.result + (resFresh ? ' enter' : '') : '') },
      h('div', { class: 'bsky', 'aria-hidden': 'true' }), h('div', { class: 'bhills', 'aria-hidden': 'true' }), h('div', { class: 'bground', 'aria-hidden': 'true' }),
      h('div', { class: 'border' }, h('span', { class: 'bround' }, `Round ${b.round}`),
        order.length && !b.over ? [h('span', { class: 'olabel' }, 'Next'), order.map((n, i) => [i ? h('span', { class: 'ochev', 'aria-hidden': 'true' }, '›') : null,
          h('span', { class: 'ochip' + (n === 'You' ? ' you' : b.group && b.party.some(a => a.name === n) ? ' ally' : '') }, n)])] : null),
      h('div', { class: 'bfoes n' + Math.min(b.foes.length, 4) }, b.foes.map(foeEl)),
      h('div', { class: 'bme' + (b.result === 'defeat' ? ' fallen' : '') },
      h('div', { class: 'bhero', 'data-unit': 'me' },
        b.pet ? h('div', { class: 'bpet' + (b.pet.down ? ' down' : ''), 'data-unit': 'pet', title: b.pet.down ? `${b.pet.name}: knocked out` : `${b.pet.name} ${b.pet.hp}/${b.pet.maxHp} HP` }, ico('paw')) : null,
        raceSprite(m.race, 'bsprite')),
      h('div', { class: 'plate me' },
        h('div', { class: 'pl-head' }, h('b', null, m.name), h('span', null, `Lv ${m.level} ${m.title}`)),
        plateBar('hp', b.result === 'defeat' ? 0 : m.hp, m.stats.hp), plateBar('mp', b.result === 'defeat' ? 0 : m.mp, m.stats.mp), // after a defeat the server has already healed you at the inn
        h('div', { class: 'fxrow' },
          m.cls === 'warden' ? h('span', { class: 'pill' }, `Resolve ${b.me.resolve}/5`) : null,
          m.cls === 'duelist' ? h('span', { class: 'pill' }, `Combo ${b.me.combo}/5`) : null,
          m.race === 'automaton' ? h('span', { class: 'pill' }, `Charge ${b.me.charge}/3`) : null,
          b.pet ? h('span', { class: 'pill' + (b.pet.down ? ' fx bad' : '') }, b.pet.down ? `${b.pet.name}: knocked out` : `${b.pet.name} ${b.pet.hp}/${b.pet.maxHp}`) : null,
          b.spirit ? h('span', { class: 'pill fx good' }, 'Spirit beast') : null,
          pills(b.me.effects)))),
      banner,
      res ? h('div', { class: 'bresult ' + b.result },
        h('h2', null, res[0]), h('p', null, res[1]),
        rewards.length ? h('div', { class: 'rewards' }, rewards.map(([k, t]) => h('span', { class: 'rw ' + k }, t))) : null,
        h('div', { class: 'btnrow' },
          h('button', { class: 'btn' + (b.result === 'defeat' ? ' primary' : ''), onclick: () => { send({ t: 'fight.leave' }); S.tab = 'town'; } }, b.place ? 'Keep walking' : 'Back to town', h('kbd', null, 'Esc')),
          b.place || b.result === 'defeat' ? null : h('button', { class: 'btn primary', disabled: m.hp <= 0, onclick: huntAgain }, 'Hunt again', h('kbd', null, 'Enter'))),
        b.result === 'defeat' ? h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Gold in the bank is never lost. Keep what you don\'t need there.') : null,
        m.hp > 0 && m.hp < m.stats.hp * 0.35 && !b.place ? h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Your health is low. A Marsh Tonic or a bed at the inn would help.') : null) : null);
    const can = b.yourTurn && !b.over;
    const items = battleItems();
    const tile = (label, key, icon, fn, opts = {}) => h('button', { class: 'atile' + (opts.cls ? ' ' + opts.cls : ''), disabled: !can || opts.off, title: opts.title || `${label} (${key})`, onclick: fn },
      ico(icon), h('span', null, label), h('kbd', null, key), opts.badge != null ? h('em', null, String(opts.badge)) : null);
    const skillTile = (sk, i) => {
      const w = skillWait(sk);
      return h('button', { class: 'stile' + (w ? ' wait' : '') + (sk.name.length > 13 ? ' long' : ''), disabled: !can || !!w, onclick: () => useSkill(sk),
        title: `${sk.name}: ${sk.desc} (${sk.mp} MP${sk.once ? ', once per fight' : sk.cd ? `, cooldown ${sk.cd}` : ''}${sk.fromRound ? `, from round ${sk.fromRound}` : ''})` },
        h('b', null, sk.name), h('span', null, `${sk.mp} MP`), i < SKILL_KEYS.length ? h('kbd', null, SKILL_KEYS[i]) : null,
        w ? h('i', { class: 'cd' }, w === 'MP' ? 'No MP' : w === 'Used' ? 'Used' : w.startsWith('R') ? `Round ${w.slice(1)}` : `${w} turn${w === '1' ? '' : 's'}`) : null);
    };
    const bar = b.over ? null : h('div', { class: 'abar' },
      h('button', { class: 'attack', disabled: !can, title: 'Attack (Space or A)', onclick: () => act({ type: 'attack', target: S.target }) }, ico('explore'), h('span', null, 'Attack'), h('kbd', null, 'Space')),
      h('div', { class: 'atiles' },
        tile('Item', 'I', 'potion', () => { S.sheet = 'battleItems'; render(); }, { off: !items.length, badge: items.reduce((a, [, n]) => a + n, 0) || null }),
        tile('Tame', 'E', 'paw', () => act({ type: 'tame', target: S.target }), { title: 'Tame (E): weaken it first for a better chance' }),
        tile('Guard', 'G', 'gear', () => act({ type: 'guard' }), { title: 'Guard (G): take much less damage for 2 turns' }),
        b.pet && b.pet.together && !b.pet.down ? tile('Together', 'C', 'heart', () => act({ type: 'together', target: S.target }), { cls: 'gold', title: 'Together (C): bond 10 combo with your companion, once per fight' }) : null,
        tile('Flee', 'F', 'out', () => act({ type: 'flee' }), { cls: 'flee' })),
      h('div', { class: 'stiles' }, m.skills.length ? m.skills.map(skillTile) : h('p', { class: 'muted small' }, 'No skills yet.')));
    return h('div', { class: 'battle' },
      scene,
      b.group ? h('div', { class: 'party-strip' }, b.party.map(allyCard)) : null,
      bar);
  }
  function huntAgain() { const b = S.battle; if (!b || b.place || S.me.hp <= 0 || b.result === 'defeat') return; send({ t: 'fight.leave' }); send({ t: 'fight.start', zone: b.zone }); }
  // The fight's keys. Only on the battle screen, never while typing or with a window open.
  addEventListener('keydown', e => {
    const b = S.battle;
    if (!b || S.tab !== 'explore' || S.sheet || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target; if (t && t.closest && t.closest('input, textarea, select')) return;
    if (b.over) {
      if (e.code === 'Enter' && !e.repeat && b.result !== 'defeat') { e.preventDefault(); huntAgain(); }
      else if (e.code === 'Escape' || (e.code === 'Enter' && b.result === 'defeat')) { e.preventDefault(); send({ t: 'fight.leave' }); S.tab = 'town'; }
      return;
    }
    if (e.code === 'Tab') { e.preventDefault(); cycleTarget(e.shiftKey ? -1 : 1); return; }
    if (e.repeat || !b.yourTurn) return;
    const k = e.key.toLowerCase(), si = SKILL_KEYS.indexOf(e.key);
    if (si >= 0) { const sk = S.me.skills[si]; if (sk) { e.preventDefault(); useSkill(sk); } return; }
    if (e.code === 'Space' || k === 'a') { e.preventDefault(); act({ type: 'attack', target: S.target }); }
    else if (k === 'i' && battleItems().length) { e.preventDefault(); S.sheet = 'battleItems'; render(); }
    else if (k === 'e') { e.preventDefault(); act({ type: 'tame', target: S.target }); }
    else if (k === 'g') { e.preventDefault(); act({ type: 'guard' }); }
    else if (k === 'f') { e.preventDefault(); act({ type: 'flee' }); }
    else if (k === 'c' && b.pet && b.pet.together && !b.pet.down) { e.preventDefault(); act({ type: 'together', target: S.target }); }
  });
  // Floating numbers: compare HP before and after each update and float the change over whoever it hit.
  function battleFx(prev, prevMe) {
    const b = S.battle;
    if (!b || !prev || prev.zone !== b.zone || b.round < prev.round || !S.me || S.tab !== 'explore') return;
    const pops = [];
    for (const f of b.foes) { const o = prev.foes.find(x => x.key === f.key); if (o && o.hp !== f.hp) pops.push([`foe:${f.key}`, f.hp - o.hp]); }
    if (prevMe && prevMe.hp !== S.me.hp) pops.push(['me', S.me.hp - prevMe.hp]);
    if (b.pet && prev.pet && b.pet.hp !== prev.pet.hp) pops.push(['pet', b.pet.hp - prev.pet.hp]);
    if (b.group && prev.party) for (const a of b.party) { const o = prev.party.find(x => x.name === a.name); if (o && !a.you && o.hp !== a.hp) pops.push([`ally:${a.name}`, a.hp - o.hp]); }
    const crit = b.log.slice(-6).some(l => /^Critical/.test(l));
    // HP bars: the DOM was rebuilt, so slide each changed bar from its old width and leave a fading trail for damage
    const slide = (unit, was, now, max) => {
      const el = document.querySelector(`[data-unit="${CSS.escape(unit)}"]`); if (!el || !max) return;
      const bar = unit === 'me' ? document.querySelector('.plate.me .pbar.hp') : el.querySelector('.pbar.hp'); if (!bar) return;
      const fill = bar.querySelector('i'), pct = v => `${Math.max(0, Math.min(100, v / max * 100))}%`;
      if (now < was) { const trail = h('b', { class: 'trail', style: `width:${pct(was)}` }); bar.insertBefore(trail, fill); requestAnimationFrame(() => requestAnimationFrame(() => { trail.style.width = pct(now); })); setTimeout(() => trail.remove(), 1200); }
      fill.style.transition = 'none'; fill.style.width = pct(was); void fill.offsetWidth; fill.style.transition = ''; fill.style.width = pct(now);
    };
    for (const f of b.foes) { const o = prev.foes.find(x => x.key === f.key); if (o && o.hp !== f.hp) slide(`foe:${f.key}`, o.hp, f.hp, f.maxHp); }
    if (prevMe && prevMe.hp !== S.me.hp) slide('me', prevMe.hp, S.me.hp, S.me.stats.hp);
    // your own swing: a quick lunge toward the foes
    const lastPrev = prev.log[prev.log.length - 1], at = b.log.lastIndexOf(lastPrev), fresh = at >= 0 ? b.log.slice(at + 1) : b.log.slice(-4);
    // sounds for what just happened, loudest first
    const said = re => fresh.some(l => re.test(l));
    if (said(/^Critical! You/)) sfx().play('crit');
    else if (said(/^You use /)) sfx().play('skill');
    else if (said(/^You hit/)) sfx().play('hit');
    if (prevMe && S.me.hp < prevMe.hp) setTimeout(() => sfx().play('hurt'), 260);
    else if (prevMe && S.me.hp > prevMe.hp) sfx().play('heal');
    if (said(/dodges|misses|You dodge/)) setTimeout(() => sfx().play('miss'), 120);
    if (b.result && !prev.result) setTimeout(() => sfx().play(b.result === 'victory' || b.result === 'tamed' ? 'victory' : b.result === 'defeat' ? 'defeat' : 'miss'), 450);
    if (fresh.some(l => /^(Critical! You|You hit|You use)/.test(l))) { const sp = document.querySelector('.bme .bsprite'); if (sp) { sp.classList.remove('lunge'); void sp.offsetWidth; sp.classList.add('lunge'); } }
    pops.forEach(([unit, d], i) => setTimeout(() => {
      const el = document.querySelector(`[data-unit="${CSS.escape(unit)}"]`); if (!el) return;
      const r = (el.querySelector('.body, .bsprite') || el).getBoundingClientRect();
      const pop = h('div', { class: 'pop' + (d > 0 ? ' heal' : unit === 'me' || unit.startsWith('ally') ? ' ouch' : crit && unit.startsWith('foe') ? ' crit' : '') }, d > 0 ? `+${d}` : String(d));
      pop.style.left = `${r.left + r.width / 2 + (Math.random() * 24 - 12)}px`; pop.style.top = `${r.top + Math.min(r.height * 0.35, 60)}px`;
      document.body.append(pop); setTimeout(() => pop.remove(), 1100);
      if (d < 0) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }
    }, unit.startsWith('foe') ? 0 : 280 + i * 40));
  }
  // Outside a fight this is a read-only list of what you know and what's coming.
  function skillBook() {
    const m = S.me;
    return h('div', null, h('h2', null, 'Skills'),
      h('p', { class: 'muted small' }, `${m.raceKit.passive} ${m.raceKit.twist}`),
      h('div', { class: 'list' }, m.skills.map((sk, i) => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${sk.name} · ${sk.mp} MP`), h('span', { class: 'muted small' }, `${sk.desc} (${sk.once ? 'once per fight' : sk.cd ? `cooldown ${sk.cd}` : 'no cooldown'}${sk.fromRound ? `, from round ${sk.fromRound}` : ''})`)),
        i < SKILL_KEYS.length ? h('kbd', { title: 'Key in a fight' }, SKILL_KEYS[i]) : null))),
      m.upcomingSkills.length ? h('p', { class: 'muted small', style: 'margin-top:10px' }, 'Coming up: ' + [...m.upcomingSkills].sort((a, b) => a.level - b.level).map(u => `${u.name} (Lv ${u.level})`).join(', ')) : null);
  }
  function skillsSheet(close) {
    const m = S.me;
    if (!S.battle || S.battle.over) return skillBook();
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
    const mate = b.group && S.ally && b.party.find(a => a.name === S.ally);
    const onMate = sk => !!mate && sk.target === 'self' && !!(sk.heal || sk.cleanse || sk.ally) && (!mate.down || !!sk.revive);
    return h('div', null, h('h2', null, 'Skills'), h('div', { class: 'list' }, m.skills.map(sk => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, `${sk.name} · ${sk.mp} MP`),
        h('span', { class: 'muted small' }, `${sk.desc} (${cdText(sk)}${sk.fromRound ? `, from round ${sk.fromRound}` : ''})`)),
      h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: !!wait(sk),
        onclick: () => { act({ type: 'skill', skill: sk.id, target: S.target, ally: onMate(sk) ? mate.name : undefined }); close(); } },
        wait(sk) || (onMate(sk) ? (mate.down ? `Revive ${mate.name}` : `On ${mate.name}`) : 'Use')))))));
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
        id ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.unequip', slot }) }, 'Remove')
          : Object.keys(m.inventory).some(i => item(i).type === slot) ? h('button', { class: 'btn sm', onclick: () => { S.bagFilter = 'gear'; goTab('bag'); } }, 'Pick from Bag') : null);
    };
    return h('div', { class: 'herocols' }, h('div', null,
      h('div', { class: 'hero-card' }, raceSprite(m.race, 'hero'),
        h('div', null, h('h2', null, m.name),
          h('p', { class: 'muted' }, `Level ${m.level} ${raceName(m.race)} ${m.title}`), h('p', { class: 'muted small' }, `${m.wins} victories`))),
      bar('xp', m.xp, m.xpNext, 'XP to next level'),
      growthCards(),
      jobSection(),
      S.me.job ? null : elixirLine(),
      h('div', { class: 'section-title', id: 'statsec' }, m.points ? `Stats (${m.points - pendingTotal()} points to spend)` : 'Stats'),
      statAllocator(),
      h('div', { class: 'section-title' }, 'In a fight'),
      h('div', { class: 'stats' }, stat('hp', 'Max HP'), stat('mp', 'Max MP'), stat('atk', 'Attack'), stat('matk', 'Spell power'),
        stat('def', s.armor != null ? `Defense (${s.armor} armor)` : 'Defense'), stat('mdef', s.ward != null ? `Ward (${s.ward} class)` : 'Magic defense'), stat('spd', 'Speed'),
        h('div', { class: 'stat' }, h('b', null, pct(s.dodge)), h('span', null, 'Dodge')),
        h('div', { class: 'stat' }, h('b', null, pct(s.crit)), h('span', null, 'Critical')))),
      h('div', null,
      h('div', { class: 'section-title', style: 'margin-top:0' }, 'Skills'),
      h('p', { class: 'muted small' }, `${m.raceKit.passive} ${m.raceKit.twist}`),
      m.pathPassive ? h('p', { class: 'muted small' }, h('b', null, `${m.pathPassive.name}: `), m.pathPassive.text) : null,
      h('div', { class: 'list' }, m.skills.map((sk, i) => h('div', { class: 'item' }, h('div', { class: 'meta' }, h('b', null, `${sk.name} · ${sk.mp} MP`), h('span', { class: 'muted small' }, `${sk.desc} (${sk.once ? 'once per fight' : sk.cd ? `cooldown ${sk.cd}` : 'no cooldown'}${sk.fromRound ? `, from round ${sk.fromRound}` : ''})`)),
        i < SKILL_KEYS.length ? h('kbd', { title: 'Key in a fight' }, SKILL_KEYS[i]) : null))),
      m.upcomingSkills.length ? h('p', { class: 'muted small', style: 'margin-top:6px' }, 'Coming up: ' + [...m.upcomingSkills].sort((a, b) => a.level - b.level).map(u => `${u.name} (Lv ${u.level})`).join(', ')) : null,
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
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { S.sheet = 'breed'; send({ t: 'order.list' }); render(); } }, m.breeder ? 'Breeding pen' : 'Hire a Breeder'),
      (m.eggs || []).length ? [h('div', { class: 'section-title' }, 'Eggs'), h('div', { class: 'list' }, m.eggs.map(e => {
        const left = e.hatchAt - Date.now();
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, `${S.content.monsters[e.id].name} egg`), h('span', { class: 'muted small' }, left > 0 ? `Hatches in ${Math.ceil(left / 60000)} min` : 'Ready to hatch!')),
          h('div', { class: 'actions' }, m.breeder ? h('button', { class: 'btn sm primary', disabled: left > 0, onclick: () => send({ t: 'stable.hatch', eid: e.eid }) }, 'Hatch') : h('span', { class: 'muted small' }, 'Needs a Breeder')));
      }))] : null,
      h('div', { class: 'btnrow', style: 'margin-top:24px' },
        h('button', { class: 'btn', onclick: switchChar }, 'Switch character'),
        h('button', { class: 'btn', onclick: logout }, 'Sign out'))));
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
          h('span', { class: 'muted small' }, `${STAT_HELP[k]} · ${own} of ${R.cap} max${m.stats[k] + add > R.softCap ? ' · past soft cap' : ''}`)),
        m.points ? h('div', { class: 'actions' },
          h('button', { class: 'btn sm', disabled: !add, 'aria-label': `Remove a point from ${R.names[k]}`, onclick: () => { S.spend[k] = add - 1; if (!S.spend[k]) delete S.spend[k]; render(); } }, '−'),
          h('button', { class: 'btn sm', disabled: left <= 0 || atCap, 'aria-label': `Add a point to ${R.names[k]}`, title: 'Shift-click adds 5', onclick: e => { S.spend[k] = add + Math.min(e.shiftKey ? 5 : 1, left, R.cap - own); render(); } }, '+'),
          left >= 2 ? h('button', { class: 'btn sm', disabled: atCap, 'aria-label': `Add 5 points to ${R.names[k]}`, onclick: () => { S.spend[k] = add + Math.min(5, left, R.cap - own); render(); } }, '+5') : null) : null);
    });
    const spent = R.keys.some(k => m.alloc[k]);
    const hasDraught = (m.inventory[S.content.rules.resetItem] || 0) > 0;
    return h('div', null,
      h('div', { class: 'list alloc' }, rows),
      pendingTotal() ? h('div', { class: 'btnrow', style: 'margin-top:8px' },
        h('button', { class: 'btn', onclick: () => { S.spend = {}; render(); } }, 'Undo'),
        h('button', { class: 'btn primary', onclick: () => { send({ t: 'stats.spend', alloc: S.spend }); S.spend = {}; } }, `Confirm ${pendingTotal()} points`)) : null,
      spent ? h('p', { class: 'muted small', style: 'margin-top:8px' },
        m.freeReset ? 'You have one free stat reset. ' : hasDraught ? '' : `Reset all points with an ${item(S.content.rules.resetItem).name} from the trader. `,
        (m.freeReset || hasDraught) ? h('button', { class: 'btn sm', onclick: () => send({ t: 'stats.reset' }) }, m.freeReset ? 'Use free reset' : 'Drink to reset') : null) : null);
  }
  // ---------- job (one per character, for good) ----------
  function jobSection() {
    const m = S.me, J = S.content.jobs;
    if (!J) return null;
    const bonusFor = id => Object.entries(J.raceBonus).filter(([, j]) => j === id).map(([r]) => r).includes(m.race);
    if (m.job) {
      const j = m.job, next = j.nextTitle;
      return h('div', null,
        h('div', { class: 'section-title' }, 'Job'),
        h('div', { class: 'card' },
          h('h3', null, j.title),
          h('p', { class: 'muted small' }, `${j.name} level ${j.level} of ${J.max}${j.raceBonus ? ` · +${J.raceBonusPct}% job XP from your race` : ''}`),
          j.xpNext ? bar('xp', j.xp, j.xpNext, `${j.name} XP to next level`) : h('p', { class: 'small gold' }, 'Mastered.'),
          next ? h('p', { class: 'muted small' }, `Next title: ${next[1]} at level ${next[0]}.`) : null,
          j.needsTraining ? h('div', { class: 'item', style: 'margin:8px 0' },
            h('div', { class: 'meta' }, h('b', { class: 'gold' }, 'Your XP bar is full'), h('span', { class: 'muted small', style: 'display:block' }, `Visit your ${j.name} trainer in town to keep leveling past ${j.level}.`)),
            h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', disabled: m.gold < j.trainFee, onclick: () => send({ t: 'job.train' }) }, `Train (${j.trainFee} g)`))) : null,
          h('p', { class: 'muted small' }, J.list.find(x => x.id === j.id).makes),
          j.id === 'brewing' ? h('button', { class: 'btn sm primary', onclick: () => { S.sheet = 'cauldron'; send({ t: 'order.list' }); render(); } }, 'Open the cauldron') : null,
          j.id === 'smithing' ? h('button', { class: 'btn sm primary', onclick: () => { S.sheet = 'forge'; send({ t: 'order.list' }); render(); } }, 'Open the forge') : null,
          j.id === 'breeder' && m.breeder ? [
            h('p', { class: 'small' }, `${m.breeder.pens} ${m.breeder.pens === 1 ? 'pen' : 'pens'} · eggs hatch in ${m.breeder.hatchHours} hours · ${m.breeder.species} ${m.breeder.species === 1 ? 'species' : 'species'} hatched`),
            h('div', { class: 'list', style: 'margin:6px 0' }, m.breeder.perks.map(pk => h('p', { class: 'small' + (pk.have ? ' gold' : ' muted') }, `${pk.have ? '✓' : `Lv ${pk.level}`} · ${pk.name}`))),
            h('button', { class: 'btn sm primary', onclick: () => { S.sheet = 'breed'; send({ t: 'order.list' }); render(); } }, 'Open the breeding pen')] : null),
        elixirLine());
    }
    if (m.level < J.level) return h('div', null,
      h('div', { class: 'section-title' }, 'Job'),
      h('p', { class: 'muted small' }, `At level ${J.level} you pick one job for this character: ${J.list.map(x => x.name).join(', ')}.`));
    return h('div', null,
      h('div', { class: 'section-title' }, 'Choose your job'),
      h('p', { class: 'muted small' }, 'Pick carefully: a character keeps its job for good. To try another job, make another character.'),
      h('div', { class: 'growgrid' }, J.list.map(x => h('div', { class: 'card' },
        h('h3', null, x.name, x.exclusive ? h('span', { class: 'muted small' }, '  · only ' + x.noun + 's') : null),
        h('p', { class: 'muted small' }, x.blurb),
        h('p', { class: 'small' }, `Makes: ${x.makes}${bonusFor(x.id) ? ` · Your race gets +${J.raceBonusPct}% XP here.` : ''}`),
        h('button', { class: 'btn sm primary', onclick: () => { S.sheet = { job: x.id }; render(); } }, `Become ${/^[AEIOU]/.test(x.noun) ? 'an' : 'a'} ${x.noun}`)))));
  }
  function jobSheet(id, close) {
    const x = S.content.jobs.list.find(j => j.id === id);
    const a = /^[AEIOU]/.test(x.noun) ? 'an' : 'a';
    return h('div', null,
      h('h3', null, `Become ${a} ${x.noun}?`),
      h('p', null, `${S.me.name} will be ${a} ${x.noun} for good. This can't be changed later.`),
      h('p', { class: 'muted small' }, x.blurb),
      h('div', { class: 'btnrow', style: 'margin-top:12px' },
        h('button', { class: 'btn', onclick: close }, 'Not yet'),
        h('button', { class: 'btn primary', onclick: () => { send({ t: 'job.choose', job: id }); close(); } }, `Yes, become ${a} ${x.noun}`)));
  }

  const STAT_HELP = { str: 'weapon damage', agi: 'speed, dodge, crits', int: 'spell power, mana', vit: 'health, energy cap', dex: 'defense, energy refill', spi: 'mana, magic defense, healing', luk: 'drops, taming, crits' };
  const focusText = f => Object.entries(f).sort((a, b) => b[1] - a[1]).map(([k]) => S.content.rules.stats.names[k]).join(', ');
  const growthFacts = rows => h('dl', { class: 'gfacts' }, rows.map(([k, v]) => [h('dt', null, k), h('dd', null, v)]));
  const skillChips = list => list.map(x => h('span', { class: 'gchip' }, x.name, h('small', null, ` Lv ${x.level}`)));
  function growthCards() {
    const m = S.me;
    if (m.canChooseClass) return h('div', null,
      h('div', { class: 'section-title' }, 'Choose your class'),
      h('p', { class: 'muted small' }, 'This is for good. Each class gives bonus stats now and at every promotion.'),
      h('div', { class: 'growgrid' }, S.content.classes.map(k => h('div', { class: 'card' },
        h('h3', null, k.name), h('p', { class: 'muted small' }, k.blurb),
        growthFacts([['Bonus stats', focusText(k.focus)], ['Skills', skillChips(m.classPreview[k.id])]]),
        h('button', { class: 'btn sm primary', onclick: () => askConfirm(`Become a ${k.name}? You can't change class later.`, `Become a ${k.name}`, () => send({ t: 'class.choose', cls: k.id })) }, `Become a ${k.name}`)))));
    if (m.canChoosePath) {
      const k = S.content.classes.find(c => c.id === m.cls);
      return h('div', null,
        h('div', { class: 'section-title' }, 'Choose your path'),
        h('p', { class: 'muted small' }, 'Your path decides your looks and titles at 25, 50, 75 and 100. You also get one free stat reset.'),
        h('div', { class: 'growgrid' }, k.paths.map(pt => h('div', { class: 'card' },
          h('h3', null, pt.name), h('p', { class: 'muted small' }, pt.blurb),
          growthFacts([['Titles', h('span', { class: 'forms' }, (pt.raceForms[m.race] || pt.forms).map((f, i) => [i ? h('span', { class: 'arrow' }, '→') : null, h('span', { class: 'gchip' }, f)]))],
            ['Bonus stats', focusText(pt.focus)], ['Skills', skillChips(m.pathPreview[pt.id])]]),
          h('button', { class: 'btn sm primary', onclick: () => askConfirm(`Walk the ${pt.name} path? You can't change path later.`, `Walk the ${pt.name} path`, () => send({ t: 'path.choose', path: pt.id })) }, `Walk the ${pt.name} path`)))));
    }
    return null;
  }

  // ---------- bag ----------
  // which bag filter an item falls under
  const bagKind = it => EQUIP_SLOTS.includes(it.type) ? 'gear' : (it.type === 'consumable' || it.type === 'scroll') ? 'use' : 'mats';
  const STAT_WORD = { atk: 'Attack', def: 'Defense', hp: 'HP', mp: 'MP', str: 'STR', dex: 'DEX', agi: 'AGI', int: 'INT', vit: 'VIT', spi: 'Spirit', luk: 'Luck', crit: 'Critical', dodge: 'Dodge' };
  // one headline stat per slot, to say plainly whether a piece beats what you wear
  function upgradeNote(id) {
    const it = item(id); if (!EQUIP_SLOTS.includes(it.type) || !it.stats) return null;
    const wornId = S.me.equipment[it.type], w = wornId ? item(wornId).stats || {} : {};
    const main = it.type === 'weapon' ? 'atk' : it.type === 'armor' ? 'def' : null;
    const key = main && (it.stats[main] || w[main]) ? main : Object.keys(it.stats).sort((a, b) => it.stats[b] - it.stats[a])[0];
    const diff = (it.stats[key] || 0) - (w[key] || 0);
    if (!diff) return null;
    return { up: diff > 0, text: `${diff > 0 ? '▲ +' : '▼ '}${diff} ${STAT_WORD[key] || key}${wornId ? ' vs worn' : ''}` };
  }
  function bagView() {
    const m = S.me;
    const all = Object.entries(m.inventory).sort((a, b) => item(a[0]).type.localeCompare(item(b[0]).type) || (item(b[0]).level || 0) - (item(a[0]).level || 0));
    const counts = { all: all.length, gear: 0, use: 0, mats: 0 };
    all.forEach(([id]) => counts[bagKind(item(id))]++);
    const filter = counts[S.bagFilter] ? S.bagFilter : 'all';
    const entries = filter === 'all' ? all : all.filter(([id]) => bagKind(item(id)) === filter);
    const chip = (id, label) => h('button', { 'aria-pressed': filter === id, disabled: !counts[id], onclick: () => { S.bagFilter = id; render(); } }, `${label} ${counts[id]}`);
    const worn = slot => { const id = m.equipment[slot], r = id && rarityOf(id);
      return h('div', { class: 'worn' + (id ? '' : ' empty'), style: r ? `border-color:${r.color}` : null }, h('span', { class: 'muted small' }, { weapon: 'Weapon', armor: 'Armor', charm: 'Charm' }[slot]),
        id ? itemName(id) : h('b', { class: 'muted' }, 'Nothing'), id ? h('span', { class: 'muted small' }, item(id).desc) : h('span', { class: 'muted small' }, 'Equip one from your bag below.'),
        id ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.unequip', slot }) }, 'Remove') : null); };
    const full = all.length >= 40;
    return h('div', null,
      h('h2', null, 'Gear'), h('div', { class: 'wornrow' }, EQUIP_SLOTS.map(worn)),
      h('div', { class: 'baghead' }, h('h2', null, 'Bag'), h('span', { class: 'muted' + (full ? ' warn' : '') }, full ? '40 of 40 slots used. Your bag is full.' : `${all.length} of 40 slots used`)),
      all.length ? h('div', { class: 'seg bagseg' }, chip('all', 'All'), chip('gear', 'Gear'), chip('use', 'Usable'), chip('mats', 'Materials')) : null,
      entries.length ? h('div', { class: 'list' }, entries.map(([id, n]) => {
        const it = item(id), r = rarityOf(id);
        const canUse = (it.type === 'consumable' && !it.tame && !it.morsel && !it.treat) || it.type === 'scroll';
        const canEquip = EQUIP_SLOTS.includes(it.type);
        const tooLow = canEquip && it.level && m.level < it.level;
        const up = canEquip && !tooLow ? upgradeNote(id) : null;
        return h('div', { class: 'item bagitem', style: r ? `--rar:${r.color}` : null },
          h('div', { class: 'meta' }, h('div', null, itemName(id, n > 1 ? ` ×${n}` : ''),
            up ? h('span', { class: 'upnote ' + (up.up ? 'up' : 'down') }, up.text) : null,
            tooLow ? h('span', { class: 'upnote down' }, `Needs Lv ${it.level}`) : null),
            h('span', { class: 'muted small' }, it.desc)),
          h('div', { class: 'actions' },
            canUse ? h('button', { class: 'btn sm', onclick: () => send({ t: 'inv.use', item: id }) }, it.elixir ? 'Drink' : it.type === 'scroll' ? 'Read' : 'Use') : null,
            canEquip ? h('button', { class: 'btn sm' + (up && up.up ? ' primary' : ''), disabled: tooLow, title: tooLow ? `You need level ${it.level}` : null, onclick: () => send({ t: 'inv.equip', item: id }) }, 'Equip') : null,
            h('button', { class: 'btn sm', onclick: () => { S.sheet = { listItem: id }; render(); } }, 'Sell')));
      })) : h('p', { class: 'muted' }, 'Your bag is empty. Monsters drop gear and materials, and the shops sell supplies.'));
  }

  // ---------- social: chat, players, market, clan ----------
  function socialView() {
    const sub = (id, label, onOpen) => h('button', { 'aria-pressed': S.socialTab === id, onclick: () => { S.socialTab = id; onOpen && onOpen(); render(); } }, label);
    const body = ({ chat: chatView, players: playersView, party: partyView, market: marketView, clan: clanView, staff: staffView }[S.socialTab] || chatView)();
    return h('div', null,
      h('div', { class: 'seg' }, sub('chat', 'Chat'), sub('players', `Online (${S.online.length})`), sub('party', S.party ? `Party (${S.party.members.length})` : 'Party'),
        sub('market', 'Trading post', () => send({ t: 'market.browse' })), sub('clan', 'Clan', () => send({ t: 'clan.list' })),
        S.staff ? sub('staff', 'Staff') : null),
      body);
  }

  const chatTime = ts => { if (!ts) return null; const d = new Date(ts);
    return h('time', { class: 'ct', datetime: d.toISOString(), title: d.toLocaleString() }, d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString([], { month: 'short', day: 'numeric' })); };
  function chatLine(msg) {
    if (msg.name === '*') return h('p', { class: 'sys' }, chatTime(msg.ts), msg.text);
    const me = S.me && S.me.name, mine = me && msg.name.toLowerCase() === me.toLowerCase();
    const named = me && !mine && new RegExp(`\\b${me.replace(/[^\w]/g, '')}\\b`, 'i').test(msg.text);
    return h('p', { class: (mine ? 'mine' : '') + (named ? ' mention' : '') }, chatTime(msg.ts), msg.badge ? h('span', { class: 'badge', title: 'Hollowmere staff' }, msg.badge) : null, h('b', null, msg.name), ' ', msg.text);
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
      h('div', { class: 'meta' }, h('b', null, p.name, p.clan ? h('span', { class: 'muted small' }, ` [${p.clan}]`) : null, p.name.toLowerCase() === S.me.name.toLowerCase() ? h('span', { class: 'muted small' }, ' (you)') : null),
        h('span', { class: 'muted small' }, `Lv ${p.level} ${p.race} ${p.title}`)),
      p.name.toLowerCase() === S.me.name.toLowerCase() ? null : h('div', { class: 'actions' },
        canInvite(p.name) ? h('button', { class: 'btn sm', onclick: () => send({ t: 'party.invite', name: p.name }) }, 'Invite') : null,
        h('button', { class: 'btn sm', onclick: () => { S.peek = null; send({ t: 'trade.peek', name: p.name }); S.sheet = { trade: p.name }; render(); } }, 'Trade')))),
      S.online.length <= 1 ? h('p', { class: 'muted small', style: 'margin-top:4px' }, "You're the only one here right now. Other players show up as soon as they log in, with buttons to invite them to your party or trade.") : null);
  }

  // ---------- staff tools (moderators, admins, owner) ----------
  // Every button here sends the same command staff can type in chat, e.g. "/ban Bram 1d spam".
  function staffView() {
    const F = S.staffForm, st = S.staff;
    const cmd = text => { send({ t: 'staff.cmd', text }); };
    const field = (key, attrs) => h('input', { value: F[key], oninput: e => { F[key] = e.target.value; }, ...attrs });
    const need = (...keys) => keys.every(k => String(F[k]).trim());
    const run = (text, ...keys) => () => { if (!need(...keys)) return toast('Fill in the boxes first.', true); cmd(text()); };
    const btn = (label, fn, extra) => h('button', { class: 'btn sm' + (extra ? ' ' + extra : ''), type: 'button', onclick: fn }, label);
    const who = () => F.name.trim(), why = () => F.reason.trim();
    const admin = st.role === 'admin' || st.role === 'owner';
    const box = h('input', { id: 'staffbox', maxlength: 300, placeholder: 'Type a command, e.g. /help', value: S.staffDraft, oninput: e => { S.staffDraft = e.target.value; } });
    const out = h('div', { class: 'msgs staff-out', id: 'staffout' }, S.staffLog.length ? S.staffLog.map(e => h('div', null,
      h('p', { class: 'muted small' }, '/' + e.cmd), e.lines.map(l => h('p', { class: l.error ? 'err' : null }, l.error || l.text)))) : h('p', { class: 'muted' }, 'Results show here. Type /help for every command.'));
    setTimeout(() => { const o = document.getElementById('staffout'); if (o) o.scrollTop = o.scrollHeight; });
    const monsters = Object.entries(S.content.monsters || {}).sort((a, b) => a[1].level - b[1].level);
    const items = Object.entries(S.content.items || {}).filter(([, it]) => !it.unique);
    return h('div', null,
      h('p', { class: 'muted small' }, `You are ${st.role === 'mod' ? 'a' : st.role === 'admin' ? 'an' : 'the'} ${st.name}. Everything you do here is written to the staff log.`),
      h('div', { class: 'card staff-card' },
        h('h3', null, 'Console'), out,
        h('form', { class: 'row', style: 'gap:6px;margin-top:6px', onsubmit: e => { e.preventDefault(); const t = S.staffDraft.trim(); if (!t) return; cmd(t.startsWith('/') ? t : '/' + t); S.staffDraft = ''; box.value = ''; } },
          box, h('button', { class: 'btn primary', type: 'submit' }, 'Run'))),
      h('div', { class: 'card staff-card' },
        h('h3', null, 'Moderation'),
        h('div', { class: 'field' }, h('label', null, 'Player'), field('name', { placeholder: 'Character name', list: 'staff-online' })),
        h('datalist', { id: 'staff-online' }, S.online.map(o => h('option', { value: o.name }))),
        h('div', { class: 'field' }, h('label', null, 'Reason (the player sees it)'), field('reason', { placeholder: 'e.g. spamming chat', maxlength: 200 })),
        h('div', { class: 'btnrow' },
          btn('Look up', run(() => `/who ${who()}`, 'name')),
          btn('Warn', run(() => `/warn ${who()} ${why()}`, 'name', 'reason')),
          btn('Mute 30m', run(() => `/mute ${who()} 30m ${why()}`, 'name')),
          btn('Unmute', run(() => `/unmute ${who()}`, 'name')),
          btn('Kick', run(() => `/kick ${who()} ${why()}`, 'name')),
          btn('Ban 1 day', run(() => `/ban ${who()} 1d ${why()}`, 'name', 'reason'), 'danger'),
          btn('Ban 7 days', run(() => `/ban ${who()} 7d ${why()}`, 'name', 'reason'), 'danger'),
          admin ? btn('Ban for good', run(() => `/ban ${who()} perm ${why()}`, 'name', 'reason'), 'danger') : null,
          btn('Unban', run(() => `/unban ${who()}`, 'name')),
          btn('Clear their chat', run(() => `/clearchat ${who()}`, 'name')),
          btn('Staff log', () => cmd(who() ? `/log ${who()}` : '/log')),
          btn('Go to them', run(() => `/goto ${who()}`, 'name')),
          btn('Bring them here', run(() => `/summon ${who()}`, 'name'))),
        h('div', { class: 'field' }, h('label', null, 'Teleport'), h('div', { class: 'row', style: 'gap:6px' },
          h('select', { onchange: e => { F.map = e.target.value; } }, h('option', { value: '' }, 'Pick a map'), (st.maps || []).map(id => h('option', { value: id, selected: F.map === id }, id.replace(/_/g, ' ')))),
          btn('Go', run(() => `/tp ${F.map}`, 'map')))),
        admin ? h('div', { class: 'btnrow', style: 'margin-top:6px' },
          btn('End their fight', run(() => `/endfight ${who()}`, 'name')),
          btn('Make mod', run(() => `/setrole ${who()} mod`, 'name')),
          st.role === 'owner' ? btn('Make admin', run(() => `/setrole ${who()} admin`, 'name')) : null,
          btn('Make player', run(() => `/setrole ${who()} player`, 'name'))) : null),
      st.editors ? h('div', { class: 'card staff-card' },
        h('h3', null, 'Editors'),
        h('p', { class: 'muted small' }, 'Admins only. They open in a new window.'),
        h('div', { class: 'btnrow' },
          h('a', { class: 'btn sm', href: 'items/', target: '_blank', rel: 'noopener' }, 'Item editor'),
          h('a', { class: 'btn sm', href: 'quests/', target: '_blank', rel: 'noopener' }, 'Quest editor'),
          h('a', { class: 'btn sm', href: 'editor/', target: '_blank', rel: 'noopener' }, 'Map editor'))) : null,
      st.devKit ? h('div', { class: 'card staff-card' },
        h('h3', null, 'Dev kit'),
        h('p', { class: 'muted small' }, 'Leave Player empty to use these on yourself.'),
        h('div', { class: 'field' }, h('label', null, 'Monster'), h('select', { onchange: e => { F.monster = e.target.value; } },
          h('option', { value: '' }, 'Pick a monster'), monsters.map(([id, m]) => h('option', { value: id, selected: F.monster === id }, `${m.name} (Lv ${m.level})`)))),
        h('div', { class: 'row', style: 'gap:6px' }, field('level', { placeholder: 'Level (optional)', inputmode: 'numeric', style: 'max-width:140px' }),
          btn('Fight it', run(() => `/spawn ${F.monster} ${F.level}`.trim(), 'monster')),
          btn('Give as companion', run(() => `/pet ${who() || 'me'} ${F.monster} ${F.level || 1}`, 'monster'))),
        h('div', { class: 'field' }, h('label', null, 'Item'), field('item', { placeholder: 'Start typing an item', list: 'staff-items' })),
        h('datalist', { id: 'staff-items' }, items.map(([id, it]) => h('option', { value: id }, it.name))),
        h('div', { class: 'row', style: 'gap:6px' }, field('qty', { placeholder: 'Amount', inputmode: 'numeric', style: 'max-width:140px' }),
          btn('Give item', run(() => `/give ${who() || 'me'} ${F.item.trim()} ${F.qty || 1}`, 'item')),
          btn('Give that much gold', run(() => `/gold ${who() || 'me'} ${F.qty}`, 'qty')),
          btn('Give that much XP', run(() => `/xp ${who() || 'me'} ${F.qty}`, 'qty')),
          btn('Set level', run(() => `/level ${who() || 'me'} ${F.qty}`, 'qty')),
          btn('Stat points', run(() => `/points ${who() || 'me'} ${F.qty}`, 'qty'))),
        h('div', { class: 'btnrow', style: 'margin-top:6px' }, btn('Full heal + energy', () => cmd(`/heal ${who() || 'me'}`))),
        admin ? h('div', { class: 'btnrow', style: 'margin-top:6px' }, btn('Announce (uses Reason box)', run(() => `/say ${why()}`, 'reason'))) : null) : null);
  }

  // ---------- party ----------
  const canInvite = name => (!S.party || (S.party.leader === S.me.name && S.party.members.length < S.party.max)) && !(S.party && S.party.members.some(x => x.name === name));
  function partyView() {
    const P = S.party;
    if (!P) return h('div', null,
      h('p', { class: 'muted' }, 'Team up with one other player. When either of you starts a fight, a partner on the same map who is free jumps in. The one who started plays their own turns; the party AI fights for the partner, so nobody waits.'),
      S.online.length > 1 ? [h('h3', null, 'Who\'s online'), playersView()]
        : h('p', { class: 'muted small' }, 'No one else is online right now. Players you can invite show up here.'));
    const lead = P.leader === S.me.name;
    return h('div', null,
      h('p', { class: 'muted small' }, `Party of ${P.members.length}/${P.max}. Members on your map join your fights; the rest are marked away.`),
      h('div', { class: 'list' }, P.members.map(x => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, x.name, x.name === P.leader ? h('span', { class: 'muted small' }, ' (leader)') : null),
          h('span', { class: 'muted small' }, `Lv ${x.level} · ${x.hp}/${x.maxHp} HP · ${x.fighting ? 'Fighting' : x.near ? 'Nearby' : 'Away'}`)),
        lead && !x.you ? h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => send({ t: 'party.kick', name: x.name }) }, 'Remove')) : null))),
      h('button', { class: 'btn block', style: 'margin-top:12px', onclick: () => send({ t: 'party.leave' }) }, 'Leave party'));
  }
  function partyInviteSheet(from, close) {
    return h('div', null, h('h2', null, 'Party invite'), h('p', null, `${from} wants you to join their party.`),
      h('div', { class: 'btnrow' },
        h('button', { class: 'btn', onclick: () => { send({ t: 'party.decline', from }); close(); } }, 'No thanks'),
        h('button', { class: 'btn primary', onclick: () => { send({ t: 'party.accept', from }); close(); } }, 'Join')));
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
    if (!S.trades.length) return [h('div', { class: 'section-title' }, 'Trade offers'), h('p', { class: 'muted small' }, 'No trade offers. To trade with someone, find them in the Online list and press Trade.')];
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
    const br = S.me.breeder;
    if (!br) return hireSheet(pets, pick, chosen, toggle);
    const odds = br.seeOdds && chosen.length === 2 && chosen[0].id === chosen[1].id ? babyOdds(chosen[0].quality, chosen[1].quality) : null;
    return h('div', null, h('h2', null, 'Breeding pen'),
      h('p', { class: 'muted small' }, `Pick two of the same kind, both level 25+ and bond 5+. Costs gold and a Beast Treat; the egg hatches in ${br.hatchHours} hours. You have ${br.pens} ${br.pens === 1 ? 'pen' : 'pens'} (${(S.me.eggs || []).length} in use). Each companion rests 3 days after and can breed 5 times.`),
      odds ? h('p', { class: 'small gold' }, 'Baby odds: ' + odds) : null,
      h('div', { class: 'list' }, pets.map(p => h('div', { class: 'item' + (pick.includes(p.uid) ? ' selected' : '') },
        h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, petLine(p) + ` · bred ${p.breeds || 0}/5`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (pick.includes(p.uid) ? ' primary' : ''), onclick: () => toggle(p.uid) }, pick.includes(p.uid) ? 'Picked' : 'Pick'))))),
      h('button', { class: 'btn primary block', style: 'margin-top:12px', disabled: chosen.length !== 2, onclick: () => { send({ t: 'stable.breed', a: pick[0], b: pick[1] }); S.breedPick = []; close(); } },
        fee ? `Breed (${fee} gold + 1 Beast Treat)` : 'Pick two companions'),
      ordersList());
  }
  // Orders you posted, orders sent to you, and (for Breeders) open orders anyone can take.
  const JOB_ORDERS = { breeder: 'Breeding and hatching orders', smithing: 'Smithing orders', brewing: 'Brewing orders' };
  function ordersList(job = 'breeder') {
    const me = S.me.name.toLowerCase(), mineJob = S.me.job && S.me.job.id === job;
    const list = (S.orders || []).filter(o => (o.job || 'breeder') === job);
    const noun = { breeder: 'Breeder', smithing: 'Smith', brewing: 'Brewer' }[job];
    return [h('div', { class: 'section-title' }, JOB_ORDERS[job]),
      list.length ? h('div', { class: 'list' }, list.map(o => {
        const mine = o.owner.toLowerCase() === me, forMe = o.worker.toLowerCase() === me;
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, h('b', null, o.info), h('span', { class: 'muted small' }, `${o.fee} gold · from ${mine ? 'you' : o.owner} · ${o.worker ? `for ${forMe ? 'you' : o.worker}` : `any ${noun}`}`)),
          h('div', { class: 'actions' },
            mineJob && !mine ? h('button', { class: 'btn sm primary', onclick: () => send({ t: 'order.accept', id: o.id }) }, 'Take') : null,
            mine || forMe ? h('button', { class: 'btn sm', onclick: () => send({ t: 'order.cancel', id: o.id }) }, mine ? 'Cancel' : 'Decline') : null));
      })) : h('p', { class: 'muted small' }, mineJob ? 'No orders right now.' : 'You have no orders posted.')];
  }
  // Not a Breeder: hire one. Post a breeding order for two companions, or a hatching order for an egg.
  function hireSheet(pets, pick, chosen, toggle) {
    const fee = h('input', { type: 'number', min: 1, placeholder: 'Fee in gold', value: S.hireFee || '', oninput: e => { S.hireFee = e.target.value; } });
    const who = h('input', { maxlength: 16, placeholder: 'Breeder name (blank = any Breeder)', autocapitalize: 'words', value: S.hireWho || '', oninput: e => { S.hireWho = e.target.value; } });
    const post = body => { send({ ...body, fee: Number(S.hireFee), worker: S.hireWho || '' }); S.breedPick = []; };
    return h('div', null, h('h2', null, 'Hire a Breeder'),
      h('p', { class: 'muted small' }, 'Only Breeders can breed companions and hatch eggs. Post an order with a fee: the gold is held until a Breeder takes it. Your companions stay with you; the baby comes to you when the Breeder hatches it.'),
      h('div', { class: 'field' }, fee), h('div', { class: 'field', style: 'margin-top:6px' }, who),
      h('div', { class: 'section-title' }, 'Breeding order'),
      h('p', { class: 'muted small' }, 'Pick two of the same kind, both level 25+ and bond 5+. The Breeder pays the pen.'),
      h('div', { class: 'list' }, pets.map(p => h('div', { class: 'item' + (pick.includes(p.uid) ? ' selected' : '') },
        h('div', { class: 'meta' }, h('b', null, p.nickname), h('span', { class: 'muted small' }, petLine(p) + ` · bred ${p.breeds || 0}/5` + (p.order ? ' · promised' : ''))),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm' + (pick.includes(p.uid) ? ' primary' : ''), onclick: () => toggle(p.uid) }, pick.includes(p.uid) ? 'Picked' : 'Pick'))))),
      h('button', { class: 'btn primary block', style: 'margin-top:12px', disabled: chosen.length !== 2, onclick: () => post({ t: 'order.post', kind: 'breed', a: pick[0], b: pick[1] }) }, chosen.length === 2 ? 'Post breeding order' : 'Pick two companions'),
      (S.me.eggs || []).length ? [h('div', { class: 'section-title' }, 'Hatching order'), h('div', { class: 'list' }, S.me.eggs.map(e => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${S.content.monsters[e.id].name} egg`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', onclick: () => post({ t: 'order.post', kind: 'hatch', eid: e.eid }) }, 'Post hatching order')))))] : null,
      ordersList());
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

  // ---------- trading post (jobs step J7) ----------
  const timeLeft = ms => ms == null ? 'no end' : ms >= 86400e3 ? `${Math.floor(ms / 86400e3)}d ${Math.floor(ms % 86400e3 / 3600e3)}h left` : ms >= 3600e3 ? `${Math.floor(ms / 3600e3)}h ${Math.floor(ms % 3600e3 / 60e3)}m left` : `${Math.max(1, Math.floor(ms / 60e3))}m left`;
  const listingName = l => l.pet ? h('b', null, (pp => `${pp.nickname} (${petLine(pp)})`)(JSON.parse(l.pet))) : itemName(l.item, l.qty > 1 ? ` ×${l.qty}` : '');
  const taxOf = g => Math.round(g * S.content.tradingPost.tax);
  function marketView() {
    const me = S.me.name.toLowerCase();
    const mine = S.market.filter(l => l.seller.toLowerCase() === me);
    const others = S.market.filter(l => l.seller.toLowerCase() !== me);
    const box = S.box || [], bids = S.myBids || [];
    const row = l => h('div', { class: 'item' },
      h('div', { class: 'meta' }, listingName(l), !l.pet && rarityOf(l.item) ? h('span', { class: 'muted small' }, item(l.item).desc) : null,
        h('span', { class: 'muted small', style: 'display:block' }, `from ${l.seller} · ${timeLeft(l.left)}` + (l.bidCount ? ` · top bid ${l.topBid} g (${l.bidCount})` : ' · no bids')),
        l.myBid ? h('span', { class: 'small gold', style: 'display:block' }, `Your bid: ${l.myBid} g`) : null),
      h('div', { class: 'actions' },
        h('button', { class: 'btn sm primary', disabled: S.me.gold + (l.myBid || 0) < l.price, onclick: () => send({ t: 'market.buy', id: l.id }) }, `Buy ${l.price} g`),
        h('button', { class: 'btn sm', onclick: () => { S.sheet = { bid: l.id }; render(); } }, l.myBid ? 'Raise' : 'Bid')));
    const myRow = l => h('div', { class: 'card', style: 'padding:10px;margin-bottom:8px' },
      h('div', { class: 'row', style: 'justify-content:space-between' }, h('div', null, listingName(l), h('div', { class: 'muted small' }, `Asking ${l.price} g · ${timeLeft(l.left)}`)),
        h('button', { class: 'btn sm', onclick: () => send({ t: 'market.cancel', id: l.id }) }, 'Take down')),
      (l.bids || []).length ? h('div', { class: 'list', style: 'margin-top:6px' }, l.bids.map(b => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, `${b.amount} g from ${b.bidder}`), h('span', { class: 'muted small' }, `You get ${b.amount - taxOf(b.amount)} after tax`)),
        h('div', { class: 'actions' },
          h('button', { class: 'btn sm primary', onclick: () => send({ t: 'market.bidAccept', id: b.id }) }, 'Accept'),
          h('button', { class: 'btn sm', onclick: () => send({ t: 'market.bidDeny', id: b.id }) }, 'No')))))
        : h('p', { class: 'muted small', style: 'margin:6px 0 0' }, 'No bids yet.'));
    return h('div', null,
      h('p', { class: 'muted small' }, `Buy now, or bid lower and let the seller decide. A bid holds your gold until they answer. To sell, open your Bag and choose Sell (companions: open one on your Hero page). Listings cost a fee for their time, and ${Math.round(S.content.tradingPost.tax * 100)}% of every sale is taxed.`),
      h('button', { class: 'btn block', style: 'margin-bottom:10px', onclick: () => { S.sheet = 'hire'; send({ t: 'order.list' }); render(); } }, 'Hire a Smith or Brewer'),
      tradesView(),
      box.length ? [h('div', { class: 'section-title' }, `Your trading post box (${box.length})`),
        h('div', { class: 'list' }, box.map(b => h('div', { class: 'item' },
          h('div', { class: 'meta' }, b.pet ? h('b', null, b.pet) : itemName(b.item, b.qty > 1 ? ` ×${b.qty}` : ''), h('span', { class: 'muted small' }, b.note)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', onclick: () => send({ t: 'box.claim', id: b.id }) }, 'Take'))))),
        box.length > 1 ? h('button', { class: 'btn sm', style: 'margin-top:6px', onclick: () => send({ t: 'box.claim', id: 'all' }) }, 'Take all') : null] : null,
      mine.length ? [h('div', { class: 'section-title' }, 'Your listings'), mine.map(myRow)] : null,
      bids.length ? [h('div', { class: 'section-title' }, 'Your bids'), h('div', { class: 'list' }, bids.map(b => h('div', { class: 'item' },
        h('div', { class: 'meta' }, listingName(b), h('span', { class: 'muted small' }, `You bid ${b.amount} g · asking ${b.price} g · from ${b.seller}`)),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => send({ t: 'market.bidCancel', id: b.id }) }, 'Take back')))))] : null,
      h('div', { class: 'section-title' }, 'For sale'),
      others.length ? h('div', { class: 'list' }, others.map(row)) : h('p', { class: 'muted small' }, 'Nothing for sale right now. Be the first: open your Bag and press Sell.'),
      supplyView());
  }
  // Standing orders to buy ore, gems or fish at a set price each (gold held up front).
  function supplyView() {
    const list = S.supply || [];
    return [h('div', { class: 'section-title' }, 'Supply orders'),
      h('p', { class: 'muted small' }, 'Standing orders to buy ore, gems or fish at a set price each. Fill part or all of one with what you have; you are paid right away (5% tax) and the items go to the buyer\'s box.'),
      list.length ? h('div', { class: 'list' }, list.map(o => {
        const have = S.me.inventory[o.item] || 0, n = Math.min(have, o.left);
        return h('div', { class: 'item' },
          h('div', { class: 'meta' }, itemName(o.item, ` · ${o.left} wanted`), h('span', { class: 'muted small' }, `${o.price} g each · from ${o.mine ? 'you' : o.owner}` + (!o.mine && have ? ` · you have ${have}` : ''))),
          h('div', { class: 'actions' }, o.mine ? h('button', { class: 'btn sm', onclick: () => send({ t: 'supply.cancel', id: o.id }) }, 'Close')
            : h('button', { class: 'btn sm primary', disabled: !n, onclick: () => send({ t: 'supply.fill', id: o.id, qty: n }) }, n ? `Sell ${n}` : 'Sell')));
      })) : h('p', { class: 'muted small' }, 'No supply orders right now.'),
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { S.sheet = 'supply'; render(); } }, 'Post a supply order')];
  }
  function supplySheet(close) {
    const items = Object.keys(S.content.items).filter(id => /^(ore|gem|fish)_t\d$/.test(id));
    const pick = h('select', null, items.map(id => h('option', { value: id }, item(id).name)));
    const qty = h('input', { type: 'number', min: 1, value: 50, inputmode: 'numeric' });
    const price = h('input', { type: 'number', min: 1, value: 10, inputmode: 'numeric' });
    const note = h('p', { class: 'muted small' });
    const upd = () => { note.textContent = `Holds ${(Number(qty.value) || 0) * (Number(price.value) || 0)} gold until it fills or you close it. You have ${S.me.gold}.`; };
    qty.addEventListener('input', upd); price.addEventListener('input', upd); upd();
    return h('div', null, h('h2', null, 'Post a supply order'),
      h('label', null, 'What you want'), pick, h('label', null, 'How many'), qty, h('label', null, 'Gold each'), price, note,
      h('button', { class: 'btn primary block', style: 'margin-top:12px', onclick: () => { send({ t: 'supply.post', item: pick.value, qty: Number(qty.value), price: Number(price.value) }); close(); } }, 'Post'));
  }
  function bidSheet(id, close) {
    const l = (S.market || []).find(x => x.id === id);
    if (!l) { setTimeout(close); return h('div'); }
    const amt = h('input', { type: 'number', min: 1, max: l.price - 1, inputmode: 'numeric', value: Math.max(l.myBid + 1, Math.min(l.price - 1, Math.max(l.topBid + 1, Math.round(l.price * 0.8)))) });
    return h('div', null, h('h2', null, 'Place a bid'), h('p', null, listingName(l)),
      h('p', { class: 'muted small' }, `Asking ${l.price} g from ${l.seller} · ${l.bidCount ? `top bid ${l.topBid} g` : 'no bids yet'} · ${timeLeft(l.left)}`),
      h('p', { class: 'muted small' }, 'Your gold is held until the seller accepts or says no, someone buys it outright, or the listing runs out. You get it back if you don\'t win. You can take a bid back any time.'),
      h('label', null, 'Your bid in gold'), amt,
      h('button', { class: 'btn primary block', style: 'margin-top:12px', onclick: () => { send({ t: 'market.bid', id, amount: Number(amt.value) }); close(); } }, l.myBid ? 'Raise my bid' : 'Bid'));
  }
  // Pick how long a listing runs; shows the fee as the price changes.
  function durationPicker(priceInput) {
    const TP = S.content.tradingPost;
    if (!TP.durations[S.listDur]) S.listDur = '1d';
    const fee = () => { const x = TP.durations[S.listDur]; return Math.max(x.min, Math.round((Number(priceInput.value) || 0) * x.rate)); };
    const note = h('p', { class: 'muted small', style: 'margin-top:8px' });
    const upd = () => { const p = Number(priceInput.value) || 0; note.textContent = `Listing fee ${fee()} g (not refunded). If it sells for ${p} g you get ${p - taxOf(p)} g after the ${Math.round(TP.tax * 100)}% tax.` + (p && fee() >= p - taxOf(p) ? ' The fee is more than you would make: selling to the trader is better here.' : ''); };
    priceInput.addEventListener('input', upd); upd();
    // no re-render here, so a typed price stays put
    const row = h('div', { class: 'btnrow', style: 'flex-wrap:wrap;gap:6px' }, Object.entries(TP.durations).map(([id, x]) =>
      h('button', { class: 'btn sm' + (id === S.listDur ? ' primary' : ''), 'data-dur': id, onclick: () => { S.listDur = id; row.querySelectorAll('button').forEach(el => el.classList.toggle('primary', el.dataset.dur === id)); upd(); } }, `${x.label} · ${Math.round(x.rate * 100)}%`)));
    return [h('label', null, 'How long'), row, note];
  }
  // Hire a crafter: the customer hands over the materials (or gear and gem) and a fee.
  function hireCrafterSheet() {
    const m = S.me, job = S.hireJob || 'smithing';
    const fee = h('input', { type: 'number', min: 1, placeholder: 'Fee in gold', value: S.hireFee || '', oninput: e => { S.hireFee = e.target.value; } });
    const who = h('input', { maxlength: 16, placeholder: `${job === 'smithing' ? 'Smith' : 'Brewer'} name (blank = anyone)`, autocapitalize: 'words', value: S.hireWho || '', oninput: e => { S.hireWho = e.target.value; } });
    const post = body => send({ ...body, fee: Number(S.hireFee), worker: S.hireWho || '' });
    const tabs = h('div', { class: 'btnrow', style: 'margin-bottom:10px' }, [['smithing', 'Smith'], ['brewing', 'Brewer']].map(([id, label]) =>
      h('button', { class: 'btn sm' + (job === id ? ' primary' : ''), onclick: () => { S.hireJob = id; render(); } }, label)));
    const visible = r => !r.hidden || (S.content.discovered || []).includes(r.id);
    const recipes = (job === 'smithing' ? S.content.smith.recipes : S.content.jobs.recipes).filter(visible);
    const ready = recipes.filter(haveAll);
    const recipeName = r => job === 'smithing' && r.kind ? `${item(r.makes).name.replace(/^Common /, '')}` : `${item(r.makes).name}${r.yield ? ` ×${r.yield}` : ''}`;
    const gear = Object.keys(m.inventory).filter(id => ['weapon', 'armor', 'charm'].includes(item(id).type) && item(id).stats && (item(id).plus || 0) < 10);
    const gems = Object.keys(m.inventory).filter(id => /^gem_t\d/.test(id));
    const st = S.hireSet || (S.hireSet = {});
    return h('div', null, h('h2', null, 'Hire a crafter'), tabs,
      h('p', { class: 'muted small' }, `Post an order with a fee. The materials and gold are held until a ${job === 'smithing' ? 'Smith' : 'Brewer'} takes it; what they make goes to your trading post box. They need the level for the recipe and pay any station fee. Cancel any time to get everything back.`),
      h('div', { class: 'field' }, fee), h('div', { class: 'field', style: 'margin-top:6px' }, who),
      h('div', { class: 'section-title' }, job === 'smithing' ? 'Forge from your materials' : 'Brew from your ingredients'),
      ready.length ? h('div', { class: 'list' }, ready.map(r => h('div', { class: 'item' },
        h('div', { class: 'meta' }, h('b', null, recipeName(r)), h('span', { class: 'muted small' }, `Needs ${job === 'smithing' ? 'Smithing' : 'Brewing'} level ${r.level} · ` + Object.entries(r.needs).map(([id, n]) => `${item(id).name} ×${n}`).join(' · '))),
        h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', onclick: () => post({ t: 'order.post', kind: 'craft', recipe: r.id }) }, 'Post')))))
        : h('p', { class: 'muted small' }, 'You don\'t have the materials for any recipe yet. Miners sell ore at the trading post.'),
      job === 'smithing' ? [h('div', { class: 'section-title' }, 'Set a gem'),
        h('p', { class: 'muted small' }, 'A Smith (level 50+) sets one gem. It can fail and crack the gear; three cracks shatter it.'),
        gear.length && gems.length ? h('div', null,
          h('select', { onchange: e => { st.item = e.target.value; } }, [h('option', { value: '' }, 'Pick gear'), ...gear.map(id => h('option', { value: id, selected: st.item === id }, item(id).name))]),
          h('select', { style: 'margin-top:6px', onchange: e => { st.gem = e.target.value; } }, [h('option', { value: '' }, 'Pick a gem'), ...gems.map(id => h('option', { value: id, selected: st.gem === id }, `${item(id).name} (${m.inventory[id]})`))]),
          h('button', { class: 'btn primary block', style: 'margin-top:8px', onclick: () => st.item && st.gem && post({ t: 'order.post', kind: 'gemset', item: st.item, gem: st.gem }) }, 'Post gem order'))
          : h('p', { class: 'muted small' }, 'You need gear and a gem in your bag.')] : null,
      job === 'smithing' && Object.keys(m.inventory).some(id => item(id).broken) ? [h('div', { class: 'section-title' }, 'Restore a broken One of One'),
        h('p', { class: 'muted small' }, `Only a Smith at level 100 can do it. The order holds the relic, ${S.content.masterwork.restore.shards} of its boss's shards, its trophy and ${S.content.masterwork.restore.gold.toLocaleString('en-US')} gold for the restoring, plus your fee.`),
        h('div', { class: 'list' }, Object.keys(m.inventory).filter(id => item(id).broken).map(id => h('div', { class: 'item' }, h('div', { class: 'meta' }, itemName(id)),
          h('div', { class: 'actions' }, h('button', { class: 'btn sm primary', onclick: () => post({ t: 'order.post', kind: 'restore', item: id }) }, 'Post')))))] : null,
      ordersList(job));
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
        askConfirm(`Leave ${K.name}? You'll lose your Merit and must wait ${S.content.clan.cooldownDays} days to join another clan.`, 'Leave the clan', () => send({ t: 'clan.leave' }));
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
      leader ? h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => { askConfirm(`Hand leadership of ${K.name} to ${name}?`, 'Hand it over', () => send({ t: 'clan.lead', name })); } }, 'Hand over leadership') : null,
      h('button', { class: 'btn danger block', style: 'margin-top:8px', onclick: () => { askConfirm(`Remove ${name} from the clan?`, 'Remove them', () => send({ t: 'clan.kick', name })); } }, 'Remove from clan'));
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
        h('div', { class: 'actions' }, h('button', { class: 'btn sm', onclick: () => { askConfirm(`Give ${item(id).name} to the clan armory? It will belong to the clan.`, 'Give it', () => send({ t: 'clan.armory.give', item: id })); } }, 'Give')))))] : null);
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
  // An in-game "are you sure?" window (instead of the browser's grey confirm box).
  function askConfirm(text, yes, fn) { const back = S.sheet; S.sheet = { confirm: { text, yes, fn, back } }; render(); }
  function confirmSheet(c) {
    const no = () => { S.sheet = c.back || null; render(); };
    return h('div', null, h('h2', null, 'Are you sure?'), h('p', null, c.text),
      h('div', { class: 'btnrow', style: 'margin-top:14px' }, h('button', { class: 'btn', onclick: no }, 'Cancel'),
        h('button', { class: 'btn primary', onclick: () => { S.sheet = c.back || null; c.fn(); render(); } }, c.yes)));
  }
  function closeSheet() { if (S.sheet === 'pub') { send({ t: 'pub.leave' }); S.pub = null; } if (S.sheet === 'gather' && S.gather && S.gather.result) S.gather = null; S.sheet = null; render(); }
  function sheetEl() {
    const close = closeSheet;
    let body;
    const busy = S.battle && !S.battle.over && ['shop', 'bank'].includes(S.sheet) ? h('p', { class: 'busy' }, "You're in a fight. Finish it before you buy, sell or bank.") : null;
    if (S.sheet === 'shop') body = shopSheet();
    else if (S.sheet === 'battleItems') body = battleItemsSheet(close);
    else if (S.sheet === 'skills') body = skillsSheet(close);
    else if (S.sheet.listItem) body = sellSheet(S.sheet.listItem, close);
    else if (S.sheet.bid) body = bidSheet(S.sheet.bid, close);
    else if (S.sheet === 'hire') body = hireCrafterSheet();
    else if (S.sheet === 'supply') body = supplySheet(close);
    else if (S.sheet === 'inn') body = innSheet(close);
    else if (S.sheet === 'bank') body = bankSheet();
    else if (S.sheet === 'pub') body = pubSheet();
    else if (S.sheet.pet) body = petSheet(S.sheet.pet, close);
    else if (S.sheet.clanMember) body = clanMemberSheet(S.sheet.clanMember, close);
    else if (S.sheet === 'breed') body = breedSheet(close);
    else if (S.sheet === 'forge') body = forgeSheet();
    else if (S.sheet.job) body = jobSheet(S.sheet.job, close);
    else if (S.sheet === 'gather') body = gatherSheet(close);
    else if (S.sheet === 'cauldron') body = cauldronSheet();
    else if (S.sheet.trade) body = tradeSheet(S.sheet.trade, close);
    else if (S.sheet.npc) body = npcSheet(S.sheet);
    else if (S.sheet.visitor) body = visitorSheet(S.sheet.visitor);
    else if (S.sheet.warning) body = h('div', null, h('p', { class: 'muted small' }, `A message from ${S.sheet.warning.from} of the Hollowmere staff`), h('h2', null, 'Warning'), h('p', null, S.sheet.warning.text));
    else if (S.sheet.partyInvite) body = partyInviteSheet(S.sheet.partyInvite, close);
    else if (S.sheet.confirm) return h('div', { class: 'sheet-bg', onclick: e => { if (e.target === e.currentTarget) { S.sheet = S.sheet.confirm.back || null; render(); } } },
      h('div', { class: 'sheet small', role: 'alertdialog' }, confirmSheet(S.sheet.confirm)));
    else if (S.sheet.info) body = h('div', null, h('h2', null, S.sheet.info), h('p', { class: 'muted' }, 'The doors are shut for now. This place opens in a later update.'));
    return h('div', { class: 'sheet-bg', onclick: e => { if (e.target === e.currentTarget) close(); } },
      h('div', { class: 'sheet', role: 'dialog' }, h('button', { class: 'sheet-x', type: 'button', title: 'Close (Esc)', 'aria-label': 'Close', onclick: close }, '×'), busy, body, h('button', { class: 'btn block', style: 'margin-top:12px', onclick: close }, S.sheet === 'pub' ? 'Leave the pub' : 'Close')));
  }

  // Bank: gold here is safe when you fall; a defeat takes 20% of the gold you carry.
  function bankSheet() {
    const m = S.me, loss = Math.round(100 * ((S.content.rules && S.content.rules.defeat && S.content.rules.defeat.goldLoss) || 0.2));
    const amt = h('input', { type: 'number', min: 1, placeholder: 'Amount' });
    const val = () => Number(amt.value) || 0;
    return h('div', null, h('h2', null, S.bankName || 'The Bank'),
      h('p', { class: 'muted' }, `Gold in the bank is never lost. If you fall in a fight you lose ${loss}% of the gold you carry, so bank what you don't need on you.`),
      h('div', { class: 'row', style: 'display:flex;gap:16px;justify-content:flex-start' }, h('span', null, 'Carried: ', h('span', { class: 'gold' }, `${m.gold} g`)), h('span', null, 'In the bank: ', h('span', { class: 'gold' }, `${m.bank || 0} g`))),
      h('label', null, 'Amount'), amt,
      h('div', { class: 'btnrow', style: 'margin-top:8px' },
        h('button', { class: 'btn sm primary', onclick: () => send({ t: 'bank.deposit', gold: val() }) }, 'Deposit'),
        h('button', { class: 'btn sm', onclick: () => send({ t: 'bank.withdraw', gold: val() }) }, 'Withdraw'),
        h('button', { class: 'btn sm', onclick: () => send({ t: 'bank.deposit', gold: 'all' }) }, 'Deposit all'),
        h('button', { class: 'btn sm', onclick: () => send({ t: 'bank.withdraw', gold: 'all' }) }, 'Withdraw all')));
  }

  function innSheet() {
    const m = S.me, cost = 2 * m.level;
    const full = m.hp >= m.stats.hp && m.mp >= m.stats.mp, free = m.hp <= 0, fighting = !!(S.battle && !S.battle.over);
    return h('div', null, h('h2', null, S.innName || 'The Lantern Inn'),
      h('p', { class: 'muted' }, free ? 'The innkeeper patches you up for free.' : `A warm bed restores all HP and MP for ${cost} gold.`),
      h('div', { class: 'innbars' }, bar('hp', m.hp, m.stats.hp, 'HP'), bar('mp', m.mp, m.stats.mp, 'MP')),
      !full && !free && !fighting && m.hp >= m.stats.hp * 0.95 && m.mp >= m.stats.mp * 0.95
        ? h('p', { class: 'small', style: 'color:#e8b84a;margin:8px 0 0' }, `You're nearly rested: only ${m.stats.hp - m.hp} HP and ${m.stats.mp - m.mp} MP missing. That's full price for a small top-up.`) : null,
      h('button', { class: 'btn primary block', style: 'margin-top:12px', disabled: fighting || (full && !free) || (!free && m.gold < cost), onclick: () => send({ t: 'town.rest' }) },
        fighting ? 'Finish your fight first' : full && !free ? "You're already rested" : !free && m.gold < cost ? `You need ${cost} gold` : free ? 'Rest (free)' : `Rest for ${cost} gold`));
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
  // ---------- quests (server/game/quests.js) ----------
  // Dialog lines keep the line breaks the quest writer typed.
  const said = t => String(t || '').split(/\n+/).filter(Boolean).map(line => h('p', { class: 'say' }, line));
  const repeatTag = q => q.repeat === 'daily' ? h('span', { class: 'pill' }, 'Daily') : q.repeat === 'repeatable' ? h('span', { class: 'pill' }, 'Repeatable') : null;
  function rewardLine(r, pickable) {
    const bits = [];
    if (r.xp) bits.push(h('span', { class: 'pill q-rew' }, `${r.xp} XP`));
    if (r.gold) bits.push(h('span', { class: 'pill q-rew gold' }, `${r.gold} g`));
    for (const it of r.items) bits.push(h('span', { class: 'pill q-rew' }, `${it.qty} × `, itemName(it.item)));
    const out = [bits.length ? h('div', { class: 'q-rewards' }, h('span', { class: 'muted small' }, 'Reward: '), bits) : null];
    if (r.choice.length) {
      out.push(h('div', { class: 'q-rewards' }, h('span', { class: 'muted small' }, pickable ? 'Pick one: ' : 'And one of: '),
        r.choice.map((it, i) => pickable
          ? h('button', { class: 'pill q-rew q-pick', 'aria-pressed': S.questPick[pickable] === i, onclick: () => { S.questPick[pickable] = i; render(); } }, `${it.qty} × `, itemName(it.item))
          : h('span', { class: 'pill q-rew' }, `${it.qty} × `, itemName(it.item)))));
    }
    return out;
  }
  function objectiveList(q) {
    return h('ul', { class: 'q-objs' }, q.objectives.map(o => {
      const counted = o.need > 1 && o.have != null ? ` (${Math.min(o.have, o.need)}/${o.need})` : '';
      return h('li', { class: o.done ? 'done' : o.locked ? 'locked' : '' }, h('span', { class: 'tick' }, o.done ? '✓' : o.locked ? '·' : '○'), `${o.text}${counted}`);
    }));
  }
  function npcSheet(sh) {
    const n = sh.npc, d = sh.dialog;
    const parts = [h('h2', null, n.name)];
    if (d && d.lines.length) for (const l of d.lines) parts.push(h('div', { class: 'q-said' }, l.text ? said(l.text) : null, l.step ? h('p', { class: 'muted small' }, `${l.quest}: ${l.step}`) : null));
    else if (!d || (!d.ready.length && !d.offers.length && !d.working.length)) parts.push(...said(n.dialog || '…'));
    if (!d) return h('div', null, parts);
    for (const q of d.ready) {
      const needPick = q.rewards.choice.length && S.questPick[q.id] == null;
      parts.push(h('div', { class: 'card q-card ready' },
        h('div', { class: 'q-head' }, h('b', null, q.name), h('span', { class: 'pill q-ok' }, 'Ready'), repeatTag(q)),
        said(q.say), rewardLine(q.rewards, q.id),
        h('button', { class: 'btn primary block', disabled: needPick, onclick: () => send({ t: 'quest.finish', id: q.id, choice: S.questPick[q.id] }) }, needPick ? 'Pick a reward first' : 'Hand in')));
    }
    for (const q of d.offers) {
      parts.push(h('div', { class: 'card q-card offer' },
        h('div', { class: 'q-head' }, h('b', null, q.name), h('span', { class: 'pill q-new' }, 'New quest'), repeatTag(q), q.draft ? h('span', { class: 'pill' }, 'Draft (staff only)') : null),
        said(q.say),
        h('p', { class: 'section-title', style: 'margin:10px 0 4px' }, q.ordered ? 'Steps (in order)' : 'To do'), objectiveList(q),
        q.startItems.length ? h('p', { class: 'muted small' }, `You'll be given ${q.startItems.map(r => `${r.qty} × ${r.name}`).join(', ')}.`) : null,
        q.turnInKey !== n.qkey ? h('p', { class: 'muted small' }, `Hand it in to ${q.turnIn}${q.turnInMap ? ` (${q.turnInMap})` : ''}.`) : null,
        rewardLine(q.rewards, null),
        h('button', { class: 'btn primary block', onclick: () => send({ t: 'quest.accept', id: q.id }) }, 'Accept')));
    }
    for (const q of d.working) {
      parts.push(h('div', { class: 'card q-card' },
        h('div', { class: 'q-head' }, h('b', null, q.name), h('span', { class: 'pill' }, 'In progress')),
        said(q.say), objectiveList(q)));
    }
    if (d.later.length) parts.push(h('div', { class: 'muted small', style: 'margin-top:8px' }, d.later.map(l => h('div', null, `${l.name}: ${l.why}`))));
    return h('div', null, parts);
  }
  // who to see next for a quest, if they stand on this map: the hand-in when ready, else the first open talk/deliver step
  function questNextNpc(q) {
    let key = q.ready ? q.turnInKey : null;
    if (!key) { const o = q.objectives.find(o => o.npc && !o.done && !o.locked && (o.type === 'talk' || o.type === 'deliver')); key = o && o.npc; }
    if (!key || !MV || !MV.npcs || !S.map.id || !key.startsWith(S.map.id + '/')) return null;
    const slug = key.slice(S.map.id.length + 1);
    return MV.npcs.find(n => n.key === slug) || null;
  }
  function showMeBtn(q) {
    const n = questNextNpc(q); if (!n || (S.battle && !S.battle.over)) return null;
    return h('button', { class: 'btn sm primary', title: `Walk to ${n.name}`, onclick: () => { goTab('town'); requestAnimationFrame(() => MV.walkToNpc(n)); } }, `Take me to ${n.name}`);
  }
  function questsView() {
    const J = S.quests || { active: [], done: 0, max: 20 };
    const out = [h('h2', { class: 'section-title' }, `Quest journal (${J.active.length}/${J.max})`)];
    if (!J.active.length) out.push(h('div', { class: 'card' }, h('p', null, 'No quests right now.'),
      h('p', { class: 'muted small' }, 'Look for people on the map with a yellow ! over their head. Walk up to them (or click them) to see what they need. A green ? means someone is waiting for you.')));
    for (const q of J.active) {
      out.push(h('div', { class: 'card q-card' + (q.ready ? ' ready' : '') },
        h('div', { class: 'q-head' }, h('b', null, q.name), q.ready ? h('span', { class: 'pill q-ok' }, 'Ready to hand in') : null, repeatTag(q), q.draft ? h('span', { class: 'pill' }, 'Draft') : null),
        q.summary ? h('p', { class: 'muted' }, q.summary) : null,
        objectiveList(q),
        h('p', { class: 'small' }, q.ready ? `Go back to ${q.turnIn}${q.turnInMap ? ` in ${q.turnInMap}` : ''}.` : `Hand in to ${q.turnIn}${q.turnInMap ? ` (${q.turnInMap})` : ''}.`),
        rewardLine(q.rewards, null),
        h('div', { class: 'qactions' }, showMeBtn(q), h('button', { class: 'btn sm', onclick: () => { askConfirm(`Drop "${q.name}"? Progress is lost, but you can take it again.`, 'Drop quest', () => send({ t: 'quest.abandon', id: q.id })); } }, 'Drop quest'))));
    }
    if (J.active.length) out.push(h('p', { class: 'muted small' }, 'More work: look for a yellow ! over people in town. A green ? means someone is waiting for you.'));
    if (J.done) out.push(h('p', { class: 'muted small' }, `Quests finished: ${J.done}.`));
    out.push(...bountyBoard());
    return h('div', null, out);
  }
  // Bounties: a few random jobs a day for a little gold, XP and sometimes an item. Taking one is optional.
  function bountyBoard() {
    const B = S.bounties; if (!B || !B.list.length) return [];
    const left = Math.max(0, B.resetsAt - Date.now()), hrs = Math.floor(left / 3_600_000), mins = Math.floor(left / 60_000) % 60;
    const fighting = S.battle && !S.battle.over;
    return [
      h('h2', { class: 'section-title', style: 'margin-top:18px' }, 'Bounties'),
      h('p', { class: 'muted small' }, `Optional jobs for a little extra. Take any you like; only kills after you take one count. New bounties in ${hrs ? `${hrs} h ` : ''}${mins} min.`),
      h('div', { class: 'bounties' }, B.list.map(b => {
        const done = b.taken && b.have >= b.count;
        const r = b.reward;
        return h('div', { class: 'card bounty' + (b.claimed ? ' claimed' : done ? ' ready' : b.taken ? ' taken' : '') },
          h('div', { class: 'q-head' }, h('b', null, b.text), b.claimed ? h('span', { class: 'pill' }, 'Done') : done ? h('span', { class: 'pill q-ok' }, 'Ready') : null),
          b.taken && !b.claimed ? h('div', { class: 'bprog' }, h('i', { style: `width:${Math.floor(100 * Math.min(b.have, b.count) / b.count)}%` }), h('span', null, `${Math.min(b.have, b.count)} / ${b.count}`)) : null,
          h('div', { class: 'q-rewards' }, h('span', { class: 'muted small' }, 'Reward:'),
            h('span', { class: 'pill q-rew' }, `${r.gold} g`), h('span', { class: 'pill q-rew' }, `${r.xp} XP`),
            r.item ? h('span', { class: 'pill q-rew' }, `${r.item.qty} × ${r.itemName}`) : null),
          b.claimed ? null : h('div', { class: 'qactions' },
            !b.taken ? h('button', { class: 'btn sm primary', onclick: () => send({ t: 'bounty.take', id: b.id }) }, 'Take bounty')
              : done ? h('button', { class: 'btn sm primary', disabled: fighting, title: fighting ? 'Finish your fight first' : '', onclick: () => send({ t: 'bounty.claim', id: b.id }) }, 'Claim reward')
              : h('button', { class: 'btn sm', onclick: () => send({ t: 'bounty.drop', id: b.id }) }, 'Drop')));
      })),
    ];
  }

  function visitorSheet(v) {
    const gift = v.gift ? `You received ${v.gift[1]} × ${item(v.gift[0]).name}.` : null;
    return h('div', null, h('p', { class: 'muted small' }, 'A rare visitor!'), h('h2', null, v.name), h('p', null, v.text), gift ? h('p', { class: 'gold' }, gift) : null);
  }

  function shopSheet() {
    const shops = S.content.shops || { trader: { name: "Odd Marten's Stall", items: S.content.shop } };
    const id = shops[S.shopId] ? S.shopId : 'trader', sh = shops[id];
    const shopName = S.shopName || sh.name;
    return h('div', null, h('h2', null, shopName), sh.blurb ? h('p', { class: 'muted small' }, sh.blurb) : null, h('p', { class: 'muted small' }, `You have ${S.me.gold} gold. Every shop buys anything from your Bag at ${Math.round(S.content.sellRate * 100)}%.`),
      h('div', { class: 'list' }, sh.items.map(iid => {
        const it = item(iid);
        const have = S.me.inventory[iid] || 0, stack = it.type === 'consumable';
        const up = upgradeNote(iid), low = it.level && S.me.level < it.level;
        const ownTool = it.type === 'tool' && have > 0; // one tool is all you need
        return h('div', { class: 'item' }, h('div', { class: 'meta' }, h('div', null, itemName(iid),
            up && !low ? h('span', { class: 'upnote ' + (up.up ? 'up' : 'down') }, up.text) : null, low ? h('span', { class: 'upnote down' }, `Needs Lv ${it.level}`) : null, ownTool ? h('span', { class: 'upnote up' }, 'You have one') : null),
          h('span', { class: 'muted small', style: 'display:block' }, it.desc, have ? ` · you have ${have}` : '')),
          h('div', { class: 'actions' },
            stack ? h('button', { class: 'btn sm', disabled: S.me.gold < it.price * 5, title: `Buy 5 for ${it.price * 5} gold`, onclick: () => send({ t: 'shop.buy', item: iid, qty: 5, shop: id }) }, '×5') : null,
            h('button', { class: 'btn sm price' + (ownTool ? '' : ' primary'), disabled: S.me.gold < it.price, title: S.me.gold < it.price ? `You need ${it.price - S.me.gold} more gold` : `Buy for ${it.price} gold`, onclick: () => send({ t: 'shop.buy', item: iid, qty: 1, shop: id }) }, `${it.price} g`)));
      })));
  }

  addEventListener('keydown', e => {
    if (S.sheet !== 'battleItems' || e.ctrlKey || e.metaKey || e.altKey || !/^Digit[1-9]$/.test(e.code)) return;
    const btn = document.querySelectorAll('.sheet .list .item .actions button')[Number(e.code.slice(5)) - 1];
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  });
  function battleItemsSheet(close) {
    const list = battleItems();
    return h('div', null, h('h2', null, 'Use an item'), list.length ? null : h('p', { class: 'muted' }, 'Nothing usable in your bag. Marsh Tonics from the trader heal you in a fight.'), h('div', { class: 'list' }, list.map(([id, n]) => h('div', { class: 'item' },
      h('div', { class: 'meta' }, h('b', null, `${item(id).name} ×${n}`), h('span', { class: 'muted small' }, item(id).desc),
        item(id).heal && S.me.hp >= S.me.stats.hp * 0.9 ? h('span', { class: 'small', style: 'display:block;color:#e8b84a' }, 'You are nearly at full health.') : null),
      h('div', { class: 'actions' }, list.indexOf(list.find(x => x[0] === id)) < 9 ? h('kbd', { title: 'Press this key to use it' }, String(list.findIndex(x => x[0] === id) + 1)) : null, (() => {
        const b = S.battle, mate = b && b.group && S.ally && b.party.find(a => a.name === S.ally);
        const it = item(id), toMate = !!mate && ((it.revive && mate.down) || (it.heal && !mate.down));
        if (it.revive && !toMate) return h('button', { class: 'btn sm', disabled: true }, 'Pick a fallen friend');
        return h('button', { class: 'btn sm primary', onclick: () => { act({ type: 'item', item: id, target: S.target, ally: toMate ? mate.name : undefined }); close(); } },
          toMate ? (it.revive ? `Revive ${mate.name}` : `Give ${mate.name}`) : 'Use');
      })())))));
  }

  function sellSheet(id, close) {
    const it = item(id), have = S.me.inventory[id] || 0;
    if (!have) { setTimeout(close); return h('div'); }
    const npc = Math.max(1, Math.floor(it.price * S.content.sellRate));
    const r = rarityOf(id);
    const n = () => Math.max(1, Math.min(have, Math.floor(Number(qty.value) || 1)));
    const sellBtn = h('button', { class: 'btn block', style: 'margin-top:12px', onclick: () => send({ t: 'shop.sell', item: id, qty: n() }) });
    let priceTyped = false; // until you type a price, the asking price follows the amount
    const label = () => { if (!priceTyped && price) { price.value = it.price * n(); price.dispatchEvent(new Event('input')); } sellBtn.textContent = n() > 1 ? `Sell ${n()} to the trader for ${npc * n()} g (${npc} g each)` : `Sell to the trader for ${npc} g`; };
    const qty = h('input', { type: 'number', min: 1, max: have, value: 1, inputmode: 'numeric', oninput: label });
    const price = h('input', { type: 'number', min: 1, value: it.price * 1, inputmode: 'numeric', onkeydown: () => { priceTyped = true; } });
    label();
    return h('div', null, h('h2', r && !r.shadow ? { style: `color:${r.color}` } : null, it.name), h('p', { class: 'muted small' }, it.desc ? `${it.desc.replace(/\.$/, '')} · you have ${have}.` : `You have ${have}.`),
      h('label', null, 'How many'), h('div', { class: 'row', style: 'display:flex;gap:6px;align-items:center' }, qty,
        have > 1 ? h('button', { class: 'btn sm', type: 'button', style: 'flex:none;white-space:nowrap', onclick: () => { qty.value = have; label(); } }, `All ${have}`) : null),
      sellBtn,
      h('div', { class: 'section-title' }, 'Or list at the trading post'),
      h('label', null, 'Asking price in gold (for all of them)'), price, durationPicker(price),
      h('button', { class: 'btn primary block', style: 'margin-top:12px', onclick: () => { send({ t: 'market.list', item: id, qty: Number(qty.value), price: Number(price.value), duration: S.listDur || '1d' }); close(); } }, 'List at the trading post'));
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
      S.me.inventory.feast > 0 ? h('button', { class: 'btn sm', style: 'margin-left:6px', onclick: () => send({ t: 'pet.feed', uid, item: 'feast' }) }, `Feed a Companion Feast (${S.me.inventory.feast})`) : null,
      h('p', { class: 'muted small' }, 'Bond 3: second move · Bond 5: +5% stats · Bond 7: third move · Bond 10: Together combo in fights'),
      h('div', { class: 'stats' }, ['str', 'agi', 'int', 'vit', 'dex', 'spi', 'luk'].map(k => h('div', { class: 'stat' }, h('b', null, String(ps[k] ?? '-')), h('span', null, k.toUpperCase())))),
      h('p', { class: 'muted small' }, `Attack ${ps.atk} · Spell ${ps.matk} · Defense ${ps.def} · Speed ${ps.spd}`),
      h('p', { class: 'muted small' }, 'Moves: ' + ((p.moves || []).map(mv => mv.name).join(', ') || 'none yet')),
      h('label', null, 'Stance'),
      h('div', { class: 'btnrow' }, [['attack', 'Attack'], ['follow', 'Follow'], ['protect', 'Protect']].map(([id, name]) =>
        h('button', { class: 'btn sm' + ((p.stance || 'follow') === id ? ' primary' : ''), onclick: () => send({ t: 'pet.stance', uid, stance: id }) }, name))),
      h('p', { class: 'muted small' }, ({ attack: 'Goes for the weakest foe to finish it off.', follow: 'Hits whatever you hit.', protect: 'Stays by you, takes more hits, and shields you.' })[p.stance || 'follow']),
      h('label', null, 'Sell at the trading post'),
      (() => { const price = h('input', { type: 'number', min: 1, value: 500 });
        return h('div', null, price, durationPicker(price), h('button', { class: 'btn sm', style: 'margin-top:6px', onclick: () => { send({ t: 'market.listPet', uid, price: Number(price.value), duration: S.listDur || '1d' }); close(); } }, 'List for gold'),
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
    Object.assign(S, { me: null, battle: null, content: null, creation: null, sheet: null, tab: 'town', chars: null, charId: null, creating: false, account: null, emailUi: null, authMode: 'login', authInfo: {} });
    store('hm.char', null);
    if (S.ws) { const ws = S.ws; S.ws = null; ws.close(); }
    fetch('api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) }).catch(() => {});
    render();
  }

  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  connect();
  render();
})();
