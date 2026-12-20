// Quest editor for admins (Logan, 2026-12-20). Write quests that NPCs on the maps hand out:
// what the NPC says, what the player must do (defeat, collect, deliver, talk, go somewhere,
// reach a level), the rewards, who can take it, and which quest comes next. Talks to the server
// over POST /api/quests (server/game/admin.js questApi, server/game/quests.js); saves are live.
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k in el && typeof v !== 'string') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  };

  const S = { quests: [], content: null, sel: null, draft: null, dirty: false, busy: false, filter: 'all', rtab: 'preview', checks: null, suggest: null, tester: null };
  const token = () => { try { return localStorage.getItem('hm.token'); } catch { return null; } };
  async function api(body) {
    const r = await fetch('../api/quests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token(), ...body }) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(out.error || 'Could not reach the server.'); e.body = out; throw e; }
    return out;
  }
  let toastTimer = 0;
  function toast(msg, bad) {
    const t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3500);
  }

  // ---------- lookups ----------
  const C = () => S.content;
  const npc = key => C().npcs.find(n => n.key === key);
  const npcLabel = key => { const n = npc(key); return n ? `${n.name} (${n.mapName})` : key ? `${key} (missing)` : ''; };
  const itemInfo = id => C().items[id];
  const rarityColor = r => (C().rarities.find(x => x.id === r) || {}).color || '';
  const mapInfo = id => C().maps.find(m => m.id === id);
  const questById = id => S.quests.find(q => q.id === id);
  const targetName = id => {
    if (!id) return '';
    const z = C().zones.find(x => x.id === id); if (z) return `${z.name} (zone, Lv ${z.levels[0]}-${z.levels[1]})`;
    if (C().areas.includes(id)) return `${id} (map area)`;
    const m = C().monsters[id]; if (m) return `${m.name}${m.boss ? ' (boss)' : ''}${m.zones.length ? ` · ${m.zones.map(zid => (C().zones.find(z => z.id === zid) || {}).name || zid).join(', ')}` : ''}`;
    return `"${id}" is not a monster, zone or area`;
  };
  const OBJ_HELP = {
    kill: 'Counts each matching monster the player defeats (party fights count for everyone).',
    collect: 'Done while the player holds the items. They are taken at hand-in, unless you tick "let them keep it".',
    deliver: 'The player brings the items to this NPC; they are handed over when they talk.',
    talk: 'The player walks up to this NPC. What the NPC says is shown to them.',
    visit: 'The player walks to this spot on the map.',
    level: 'Done once the player reaches this level.',
  };

  function blankObjective(type) {
    const firstNpc = (C().npcs[0] || {}).key || '';
    const firstMap = (C().maps[0] || {}).id || '';
    return { kill: { type, target: '', rank: 'any', count: 5 }, collect: { type, item: '', count: 3, keep: false, dropFrom: '', dropPct: '' },
      deliver: { type, item: '', count: 1, npc: firstNpc, text: '' }, talk: { type, npc: firstNpc, text: '' },
      visit: { type, map: firstMap, x: 0, y: 0, radius: 1, label: '' }, level: { type, level: 5 } }[type];
  }
  function blank() {
    return { id: null, name: '', status: 'draft', summary: '', giver: (C().npcs[0] || {}).key || '', turnIn: '', level: { min: 1, max: 100 }, classes: [], races: [], jobs: [],
      requires: [], repeat: 'once', cooldownHours: 24, ordered: false, dialog: { offer: '', accept: '', progress: '', done: '' },
      objectives: [blankObjective('kill')], rewards: { xp: 0, gold: 0, items: [], choice: [] }, startItems: [], next: '' };
  }
  const clone = o => JSON.parse(JSON.stringify(o));
  // saved quest -> editable draft (drop chances in %)
  function toDraft(q) {
    const d = clone(q);
    for (const k of ['checks', 'suggest', 'author', 'created', 'updated']) delete d[k];
    d.objectives = d.objectives.map(o => ({ ...blankObjective(o.type), ...o, dropPct: o.dropChance ? Math.round(o.dropChance * 100000) / 1000 : '' }));
    d.cooldownHours = d.cooldownHours || 24;
    return d;
  }
  // draft -> what the server expects
  function toSave(d) {
    const out = clone(d);
    out.id = d.id || undefined;
    out.objectives = d.objectives.map(o => {
      const x = { ...o };
      if (o.type === 'collect') { x.dropChance = o.dropFrom ? Number(o.dropPct) / 100 : undefined; if (!o.dropFrom) delete x.dropFrom; }
      delete x.dropPct;
      for (const k of ['count', 'x', 'y', 'radius', 'level']) if (k in x) x[k] = Number(x[k]);
      return x;
    });
    out.level = { min: Number(d.level.min), max: Number(d.level.max) };
    out.rewards = { xp: Number(d.rewards.xp) || 0, gold: Number(d.rewards.gold) || 0, items: d.rewards.items.filter(r => r.item), choice: d.rewards.choice.filter(r => r.item) };
    out.startItems = d.startItems.filter(r => r.item);
    out.cooldownHours = Number(d.cooldownHours) || 0;
    return out;
  }

  // ---------- list ----------
  function questMatches(q, text) {
    if (!text) return true;
    const hay = [q.name, q.id, q.summary, npcLabel(q.giver), npcLabel(q.turnIn), ...q.objectives.map(o => [o.item && itemInfo(o.item) ? itemInfo(o.item).name : '', o.target ? targetName(o.target) : '', o.npc ? npcLabel(o.npc) : ''].join(' '))].join(' ').toLowerCase();
    return hay.includes(text);
  }
  // Order the list like the chains: a quest right under the quest it requires (or follows).
  function chainOrder(list) {
    const ids = new Set(list.map(q => q.id));
    const parent = q => { const p = q.requires.find(r => ids.has(r)) || list.find(o => o.next === q.id && ids.has(o.id))?.id; return p && p !== q.id ? p : null; };
    const kids = new Map(), roots = [];
    for (const q of list) { const p = parent(q); if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(q); } else roots.push(q); }
    const out = [], seen = new Set();
    const walk = (q, depth) => { if (seen.has(q.id)) return; seen.add(q.id); out.push({ q, depth }); for (const k of kids.get(q.id) || []) walk(k, depth + 1); };
    for (const r of roots) walk(r, 0);
    for (const q of list) if (!seen.has(q.id)) walk(q, 0); // loops
    return out;
  }
  function renderFilter() {
    const counts = { all: S.quests.length, live: 0, draft: 0, retired: 0 };
    for (const q of S.quests) counts[q.status]++;
    $('filter').replaceChildren(...['all', 'live', 'draft', 'retired'].map(f => h('button', { 'aria-pressed': S.filter === f, onclick: () => { S.filter = f; renderList(); renderFilter(); } }, `${f[0].toUpperCase()}${f.slice(1)} ${counts[f]}`)));
  }
  function renderList() {
    const text = $('search').value.trim().toLowerCase();
    const rows = S.quests.filter(q => (S.filter === 'all' || q.status === S.filter) && questMatches(q, text));
    const list = $('list'); list.replaceChildren();
    if (!S.quests.length) return list.append(h('p', { class: 'muted small empty' }, 'No quests yet. Press “New quest”.'));
    if (!rows.length) return list.append(h('p', { class: 'muted small empty' }, 'Nothing matches.'));
    for (const { q, depth } of text ? rows.map(q => ({ q, depth: 0 })) : chainOrder(rows)) {
      const warns = (q.checks || []).filter(c => c.level === 'warn').length;
      list.append(h('button', { class: `item${S.sel === q.id ? ' on' : ''}${q.status === 'retired' ? ' retired' : ''}${depth ? ' child' : ''}`, style: depth > 1 ? `padding-left:${12 + depth * 14}px` : null, onclick: () => pick(q.id) },
        h('span', { class: 'row1' }, h('b', null, q.name), warns ? h('span', { class: 'warncount', title: `${warns} warning${warns === 1 ? '' : 's'}` }, `⚠ ${warns}`) : null, h('span', { class: `st ${q.status}` }, q.status)),
        h('span', { class: 'sub' }, `${npc(q.giver) ? npc(q.giver).name : 'missing NPC'} · Lv ${q.level.min}${q.level.max < 100 ? `-${q.level.max}` : '+'} · ${q.objectives.length} step${q.objectives.length === 1 ? '' : 's'}${q.repeat !== 'once' ? ` · ${q.repeat}` : ''}`)));
    }
  }

  // ---------- form helpers ----------
  function field(label, input, help) { return h('div', { class: 'field' }, h('label', null, label), input, help ? h('div', { class: 'muted small' }, help) : null); }
  function changed() { S.dirty = true; renderRight(); scheduleCheck(); }
  const num = (obj, key, attrs = {}) => h('input', { type: 'number', value: obj[key], ...attrs, oninput: e => { obj[key] = e.target.value; changed(); } });
  const txt = (obj, key, attrs = {}) => h('input', { value: obj[key] || '', ...attrs, oninput: e => { obj[key] = e.target.value; changed(); } });
  const area = (obj, key, attrs = {}) => h('textarea', { ...attrs, oninput: e => { obj[key] = e.target.value; changed(); } }, obj[key] || '');
  function npcSelect(obj, key, { allowSame } = {}) {
    const byMap = new Map();
    for (const n of C().npcs) { if (!byMap.has(n.mapName)) byMap.set(n.mapName, []); byMap.get(n.mapName).push(n); }
    const sel = h('select', { onchange: e => { obj[key] = e.target.value; changed(); renderMain(); } },
      allowSame ? h('option', { value: '', selected: !obj[key] }, 'The same NPC who gives it') : null,
      obj[key] && !npc(obj[key]) ? h('option', { value: obj[key], selected: true }, `${obj[key]} (not on any map now)`) : null,
      [...byMap].map(([m, list]) => h('optgroup', { label: m }, list.map(n => h('option', { value: n.key, selected: obj[key] === n.key }, `${n.name}  (${n.x}, ${n.y})`)))));
    return sel;
  }
  // An item box: type a name or id, shows the item's name in its rarity colour underneath.
  function itemBox(obj, key, placeholder = 'Item name or id') {
    const note = h('div', { class: 'picked' });
    const show = () => {
      const it = itemInfo(obj[key]);
      note.replaceChildren(it ? h('span', { style: `color:${rarityColor(it.rarity)}` }, `${it.name}`) : obj[key] ? h('span', { class: 'err' }, 'No item with that id') : '',
        it ? h('span', { class: 'muted' }, ` · ${it.type}${it.custom ? ' · custom' : ''}${it.retired ? ' · retired' : ''}`) : '');
    };
    const inp = h('input', { list: 'dl-items', value: obj[key] || '', placeholder, onchange: e => {
      let v = e.target.value.trim();
      if (!itemInfo(v)) { const hit = Object.entries(C().items).find(([, it]) => it.name.toLowerCase() === v.toLowerCase()); if (hit) v = hit[0]; }
      obj[key] = v; e.target.value = v; show(); changed();
    } });
    show();
    return h('div', { style: 'flex:2' }, inp, note);
  }
  function targetBox(obj, key, placeholder) {
    const note = h('div', { class: 'picked muted' });
    const show = () => { note.textContent = obj[key] ? targetName(obj[key]) : 'Any monster anywhere'; };
    const inp = h('input', { list: 'dl-targets', value: obj[key] || '', placeholder, onchange: e => {
      let v = e.target.value.trim();
      const byName = Object.entries(C().monsters).find(([, m]) => m.name.toLowerCase() === v.toLowerCase()) || C().zones.find(z => z.name.toLowerCase() === v.toLowerCase());
      if (byName && !C().monsters[v] && !C().zones.some(z => z.id === v)) v = Array.isArray(byName) ? byName[0] : byName.id;
      obj[key] = v; e.target.value = v; show(); changed();
    } });
    show();
    return h('div', { style: 'flex:2' }, inp, note);
  }
  function itemRows(list, label) {
    return h('div', null,
      h('div', { class: 'rows' }, list.map((r, i) => h('div', { class: 'rowline', style: 'align-items:flex-start' },
        itemBox(r, 'item'),
        h('input', { type: 'number', min: 1, value: r.qty, title: 'How many', style: 'max-width:80px', oninput: e => { r.qty = Number(e.target.value); changed(); } }),
        h('button', { title: 'Remove', onclick: () => { list.splice(i, 1); changed(); renderMain(); } }, '✕')))),
      h('div', { class: 'btnrow' }, h('button', { disabled: list.length >= C().limits.itemLines, onclick: () => { list.push({ item: '', qty: 1 }); changed(); renderMain(); } }, `+ ${label}`)));
  }
  function checks(list, values, label) {
    return h('div', { class: 'checks' }, list.map(x => h('label', { class: 'tog' },
      h('input', { type: 'checkbox', checked: values.includes(x.id), onchange: e => { const i = values.indexOf(x.id); if (e.target.checked && i < 0) values.push(x.id); if (!e.target.checked && i >= 0) values.splice(i, 1); changed(); } }), x.name)),
      h('span', { class: 'muted small' }, `None ticked = every ${label}.`));
  }

  // ---------- main form ----------
  function renderMain() {
    const d = S.draft, main = $('main');
    const scroll = main.scrollTop;
    main.replaceChildren();
    if (!d) return main.append(h('p', { class: 'muted' }, 'Pick a quest on the left, or make a new one.'));
    const others = S.quests.filter(q => q.id !== d.id);
    main.append(...[
      h('datalist', { id: 'dl-items' }, Object.entries(C().items).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, it]) => h('option', { value: id }, `${it.name} · ${it.type}`))),
      h('datalist', { id: 'dl-targets' },
        C().zones.map(z => h('option', { value: z.id }, `Zone: ${z.name} (Lv ${z.levels[0]}-${z.levels[1]})`)),
        C().areas.map(a => h('option', { value: a }, `Map area: ${a}`)),
        Object.entries(C().monsters).sort((a, b) => a[1].name.localeCompare(b[1].name)).map(([id, m]) => h('option', { value: id }, `Monster: ${m.name}${m.boss ? ' (boss)' : ''}`))),
      h('h2', null, d.id ? `Edit: ${d.name || 'quest'}` : 'New quest'),
      d.id ? h('p', { class: 'muted small' }, `Quest id: ${d.id}. Saves go live at once. Press `, h('kbd', null, 'Ctrl'), '+', h('kbd', null, 'S'), ' to save.') : null,
      d.status === 'retired' ? h('div', { class: 'warn' }, 'Retired: nobody new can take it. Players who have it can still finish it.') : null,
      basicsCard(d), storyCard(d), objectivesCard(d), rewardsCard(d), whoCard(d, others), chainCard(d, others),
      h('div', { class: 'btnrow' },
        h('button', { class: 'primary', disabled: S.busy, onclick: () => save() }, d.id ? 'Save changes' : 'Create quest'),
        d.status === 'draft' ? h('button', { disabled: S.busy, onclick: () => save('live'), title: 'Save and offer it to every player' }, 'Save and make it live') : null,
        d.id ? h('button', { disabled: S.busy, onclick: duplicate }, 'Duplicate') : null,
        d.id && d.status !== 'retired' ? h('button', { class: 'danger', disabled: S.busy, onclick: () => setStatus('retired') }, 'Retire') : null,
        d.id && d.status === 'retired' ? h('button', { disabled: S.busy, onclick: () => setStatus('draft') }, 'Restore as draft') : null,
        S.dirty ? h('span', { class: 'muted small' }, 'Not saved yet') : null)].filter(Boolean));
    main.scrollTop = scroll;
  }

  function basicsCard(d) {
    return h('div', { class: 'card' },
      h('h3', null, 'Basics'),
      h('div', { class: 'grid' },
        field('Quest name', txt(d, 'name', { maxlength: 50, placeholder: 'e.g. Pests in the Meadow' })),
        field('Status', h('select', { onchange: e => { d.status = e.target.value; changed(); renderMain(); } },
          [['draft', 'Draft (only admins see it)'], ['live', 'Live (every player)'], ['retired', 'Retired (no longer offered)']].map(([v, l]) => h('option', { value: v, selected: d.status === v }, l)))),
        field('Given by', npcSelect(d, 'giver'), 'NPCs come from the maps. Place new ones in the map editor.'),
        field('Hand in to', npcSelect(d, 'turnIn', { allowSame: true })),
        field('Lowest level', num(d.level, 'min', { min: 1, max: 100, onchange: () => renderRight() })),
        field('Highest level', num(d.level, 'max', { min: 1, max: 100 })),
        field('How often', h('select', { onchange: e => { d.repeat = e.target.value; changed(); renderMain(); } }, C().repeats.map(r => h('option', { value: r.id, selected: d.repeat === r.id }, r.name)))),
        d.repeat === 'repeatable' ? field('Wait before repeating (hours)', num(d, 'cooldownHours', { min: 0, step: '0.5' })) : null),
      field('Journal summary', area(d, 'summary', { maxlength: 400, placeholder: 'One or two lines players read in their quest journal: what is going on and why.' })));
  }

  function storyCard(d) {
    const g = npc(d.giver), t = npc(d.turnIn || d.giver);
    return h('div', { class: 'card' },
      h('h3', null, 'What they say', h('span', { class: 'hint' }, 'Blank lines start a new paragraph.')),
      field(`${g ? g.name : 'The giver'} offers the quest`, area(d.dialog, 'offer', { maxlength: 800, rows: 4, placeholder: 'The pitch: who needs what, and why. Required.' })),
      h('div', { class: 'grid', style: 'margin-bottom:0' },
        field('When the player accepts (optional)', area(d.dialog, 'accept', { maxlength: 400, placeholder: 'e.g. “Six. Not five.”' })),
        field(`${t ? t.name : 'They'} while it is in progress`, area(d.dialog, 'progress', { maxlength: 400, placeholder: 'A reminder when the player comes back early.' }))),
      field(`${t ? t.name : 'They'} when it is handed in`, area(d.dialog, 'done', { maxlength: 800, rows: 3, placeholder: 'The thank-you, and a hint at what comes next.' })));
  }

  function objectivesCard(d) {
    const move = (i, by) => { const j = i + by; if (j < 0 || j >= d.objectives.length) return; [d.objectives[i], d.objectives[j]] = [d.objectives[j], d.objectives[i]]; changed(); renderMain(); };
    return h('div', { class: 'card' },
      h('h3', null, 'Objectives', h('span', { class: 'hint' }, `${d.objectives.length}/${C().limits.objectives}`)),
      h('label', { class: 'tog', style: 'margin-bottom:8px' }, h('input', { type: 'checkbox', checked: d.ordered, onchange: e => { d.ordered = e.target.checked; changed(); renderMain(); } }),
        'In order (each step unlocks the next). Unticked: all steps count at once.'),
      d.objectives.map((o, i) => h('div', { class: 'obj' },
        h('div', { class: 'objtop' },
          h('span', { class: 'num' }, i + 1),
          h('select', { onchange: e => { d.objectives[i] = blankObjective(e.target.value); changed(); renderMain(); } }, C().objectives.map(t => h('option', { value: t.id, selected: o.type === t.id }, t.name))),
          h('button', { title: 'Move up', disabled: i === 0, onclick: () => move(i, -1) }, '↑'),
          h('button', { title: 'Move down', disabled: i === d.objectives.length - 1, onclick: () => move(i, 1) }, '↓'),
          h('button', { title: 'Remove', disabled: d.objectives.length === 1, onclick: () => { d.objectives.splice(i, 1); changed(); renderMain(); } }, '✕')),
        objectiveFields(o, d),
        h('div', { class: 'grid', style: 'margin:8px 0 0' }, field('Journal text (optional)', txt(o, 'note', { maxlength: 80, placeholder: 'Leave blank to write it for you' }))),
        h('div', { class: 'muted small' }, OBJ_HELP[o.type]))),
      h('div', { class: 'addrow' }, h('span', { class: 'muted small', style: 'align-self:center' }, 'Add:'),
        C().objectives.map(t => h('button', { disabled: d.objectives.length >= C().limits.objectives, onclick: () => { d.objectives.push(blankObjective(t.id)); changed(); renderMain(); } }, t.name))));
  }

  function objectiveFields(o, d) {
    if (o.type === 'kill') return h('div', { class: 'rowline', style: 'align-items:flex-start' },
      targetBox(o, 'target', 'Monster, zone or map area (blank = any)'),
      h('select', { style: 'max-width:130px', onchange: e => { o.rank = e.target.value; changed(); } }, [['any', 'Any rank'], ['elite', 'Elites only'], ['boss', 'Bosses only']].map(([v, l]) => h('option', { value: v, selected: o.rank === v }, l))),
      h('input', { type: 'number', min: 1, value: o.count, title: 'How many', style: 'max-width:80px', oninput: e => { o.count = e.target.value; changed(); } }));
    if (o.type === 'collect') return h('div', null,
      h('div', { class: 'rowline', style: 'align-items:flex-start' }, itemBox(o, 'item'),
        h('input', { type: 'number', min: 1, value: o.count, title: 'How many', style: 'max-width:80px', oninput: e => { o.count = e.target.value; changed(); } })),
      h('label', { class: 'tog small' }, h('input', { type: 'checkbox', checked: !!o.keep, onchange: e => { o.keep = e.target.checked; changed(); } }), 'Let them keep the items when they hand it in'),
      h('div', { class: 'rowline', style: 'align-items:flex-start;margin-top:6px' },
        h('span', { class: 'muted small', style: 'align-self:center;white-space:nowrap' }, 'Quest-only drop from'),
        targetBox(o, 'dropFrom', 'Monster, zone or area (optional)'),
        h('input', { type: 'number', min: 0.1, max: 100, step: '0.1', value: o.dropPct, placeholder: '%', title: 'Chance per monster, in %', style: 'max-width:80px', oninput: e => { o.dropPct = e.target.value; changed(); } }),
        h('span', { class: 'unit' }, '%')),
      h('div', { class: 'muted small' }, 'A quest-only drop only falls for players on this quest who still need it.'));
    if (o.type === 'deliver') return h('div', null,
      h('div', { class: 'rowline', style: 'align-items:flex-start' }, itemBox(o, 'item'),
        h('input', { type: 'number', min: 1, value: o.count, title: 'How many', style: 'max-width:80px', oninput: e => { o.count = e.target.value; changed(); } })),
      field('Deliver to', npcSelect(o, 'npc')),
      field('What they say when they get it (optional)', area(o, 'text', { maxlength: 300 })),
      !d.startItems.some(s => s.item === o.item) && o.item ? h('div', { class: 'btnrow' }, h('button', { onclick: () => { d.startItems.push({ item: o.item, qty: Number(o.count) || 1 }); changed(); renderMain(); } }, 'Hand these out when the quest starts')) : null);
    if (o.type === 'talk') return h('div', null, field('Talk to', npcSelect(o, 'npc')), field('What they say', area(o, 'text', { maxlength: 400, placeholder: 'Shown to the player when they walk up.' })));
    if (o.type === 'visit') {
      const m = mapInfo(o.map);
      return h('div', null,
        h('div', { class: 'grid', style: 'margin-bottom:6px' },
          field('Map', h('select', { onchange: e => { o.map = e.target.value; changed(); renderMain(); } }, C().maps.map(mp => h('option', { value: mp.id, selected: o.map === mp.id }, mp.name)))),
          field('Tile x', num(o, 'x', { min: 0, max: m ? m.width - 1 : 999 })),
          field('Tile y', num(o, 'y', { min: 0, max: m ? m.height - 1 : 999 })),
          field('How close (tiles)', num(o, 'radius', { min: 0, max: 30 })),
          field('Place name for the journal', txt(o, 'label', { maxlength: 50, placeholder: 'e.g. the Old Mill' }))),
        h('div', { class: 'btnrow' },
          h('button', { onclick: () => pickSpot(o) }, 'Pick the spot on the map'),
          m && m.places.length ? h('select', { style: 'max-width:240px', onchange: e => { const pl = m.places[Number(e.target.value)]; if (!pl) return; o.x = pl.x + Math.floor(pl.w / 2); o.y = pl.y; if (!o.label) o.label = pl.name; changed(); renderMain(); } },
            h('option', { value: '' }, 'Or jump to a door or place…'), m.places.map((pl, i) => h('option', { value: i }, pl.name))) : null));
    }
    if (o.type === 'level') return h('div', { class: 'grid', style: 'margin:0' }, field('Level', num(o, 'level', { min: 2, max: 100 })));
    return null;
  }

  function rewardsCard(d) {
    const sg = S.suggest;
    const L = Math.max(1, Math.min(100, Number(d.level.min) || 1));
    const levelShare = Math.round(((Number(d.rewards.xp) || 0) / C().levelXp[L - 1]) * 100);
    return h('div', { class: 'card' },
      h('h3', null, 'Rewards'),
      h('div', { class: 'grid' },
        field('XP', h('div', null, num(d.rewards, 'xp', { min: 0 }),
          h('div', { class: 'sugg' }, `${levelShare}% of level ${L}.`, sg ? [` Suggested ${sg.xp}`, h('button', { onclick: () => { d.rewards.xp = sg.xp; changed(); renderMain(); } }, 'Use')] : null))),
        field('Gold', h('div', null, num(d.rewards, 'gold', { min: 0 }),
          h('div', { class: 'sugg' }, sg ? [`Suggested ${sg.gold}`, h('button', { onclick: () => { d.rewards.gold = sg.gold; changed(); renderMain(); } }, 'Use')] : null)))),
      sg ? h('p', { class: 'muted small' }, `Suggestions count this quest as about ${sg.units} fights at level ${L}, paid 1.5× in XP so quests feel worth it.`) : null,
      h('div', { class: 'field' }, h('label', null, 'Items they always get'), itemRows(d.rewards.items, 'Add an item')),
      h('div', { class: 'field' }, h('label', null, 'Pick one of (the player chooses; add two or more)'), itemRows(d.rewards.choice, 'Add a choice')));
  }

  function whoCard(d, others) {
    return h('div', { class: 'card' },
      h('h3', null, 'Who can take it'),
      h('div', { class: 'field' }, h('label', null, 'Quests they must finish first'),
        h('div', { class: 'rows' }, d.requires.map((r, i) => h('div', { class: 'rowline' },
          h('select', { onchange: e => { d.requires[i] = e.target.value; changed(); renderMain(); } }, others.map(q => h('option', { value: q.id, selected: q.id === r }, `${q.name} (${q.status})`))),
          h('button', { title: 'Remove', onclick: () => { d.requires.splice(i, 1); changed(); renderMain(); } }, '✕')))),
        h('div', { class: 'btnrow' }, h('button', { disabled: !others.length, onclick: () => { const free = others.find(q => !d.requires.includes(q.id)); if (free) { d.requires.push(free.id); changed(); renderMain(); } } }, '+ Require a quest'))),
      h('div', { class: 'field' }, h('label', null, 'Classes'), checks(C().classes, d.classes, 'class')),
      h('div', { class: 'field' }, h('label', null, 'Races'), checks(C().races, d.races, 'race')),
      h('div', { class: 'field' }, h('label', null, 'Jobs'), checks(C().jobs, d.jobs, 'job')),
      h('div', { class: 'field' }, h('label', null, 'Items handed out when the quest starts (a letter, a package...)'), itemRows(d.startItems, 'Add a start item')));
  }

  function chainCard(d, others) {
    return h('div', { class: 'card' },
      h('h3', null, 'Quest chain'),
      field('Next quest', h('select', { onchange: e => { d.next = e.target.value; changed(); renderMain(); } },
        h('option', { value: '' }, 'None'), others.map(q => h('option', { value: q.id, selected: d.next === q.id }, `${q.name} (${npc(q.giver) ? npc(q.giver).name : '?'})`))),
        'If the same NPC gives the next quest, it is offered right after the hand-in. Add this quest to the next one\'s requirements to lock the order.'),
      d.id ? h('div', { class: 'btnrow' }, h('button', { onclick: () => newInChain(d) }, '+ Write the next quest in this chain')) : null);
  }

  // ---------- right panel ----------
  function renderRight() {
    const tabs = [['preview', 'Preview'], ['checks', 'Checks'], ['chain', 'Chain'], ['test', 'Test']];
    const warns = (S.checks || []).filter(c => c.level === 'warn').length;
    $('rtabs').replaceChildren(...tabs.map(([id, label]) => h('button', { 'aria-pressed': S.rtab === id, onclick: () => { S.rtab = id; renderRight(); } }, label, id === 'checks' && warns ? h('span', { class: 'badge' }, warns) : null)));
    const body = $('rbody'); body.replaceChildren();
    if (!S.draft) return;
    body.append(...({ preview: previewTab, checks: checksTab, chain: chainTab, test: testTab }[S.rtab]()).filter(Boolean));
  }

  const objText = o => {
    if (o.note) return o.note;
    const who = k => (npc(k) ? npc(k).name : 'someone');
    const it = id => (itemInfo(id) ? itemInfo(id).name : '?');
    if (o.type === 'kill') { const r = o.rank === 'elite' ? 'elite ' : o.rank === 'boss' ? 'boss ' : ''; const z = C().zones.find(x => x.id === o.target); if (!o.target) return `Defeat ${o.count} ${r}monsters`; if (z) return `Defeat ${o.count} ${r}monsters in ${z.name}`; if (C().areas.includes(o.target)) return `Defeat ${o.count} ${r}monsters in ${o.target}`; return `Defeat ${o.count} ${r}${C().monsters[o.target] ? C().monsters[o.target].name : o.target}s`; }
    if (o.type === 'collect') return `Collect ${o.count} × ${it(o.item)}${o.dropFrom ? ` (from ${targetName(o.dropFrom).split(' (')[0].split(' · ')[0]})` : ''}`;
    if (o.type === 'deliver') return `Bring ${o.count} × ${it(o.item)} to ${who(o.npc)}`;
    if (o.type === 'talk') return `Talk to ${who(o.npc)}`;
    if (o.type === 'visit') return o.label ? `Go to ${o.label}` : `Go to the marked spot on ${mapInfo(o.map) ? mapInfo(o.map).name : o.map} (${o.x}, ${o.y})`;
    if (o.type === 'level') return `Reach level ${o.level}`;
    return '';
  };
  function rewardPills(r) {
    const out = [];
    if (Number(r.xp)) out.push(h('span', null, `${r.xp} XP`));
    if (Number(r.gold)) out.push(h('span', null, `${r.gold} g`));
    for (const x of r.items.filter(x => x.item)) out.push(h('span', { style: `color:${itemInfo(x.item) ? rarityColor(itemInfo(x.item).rarity) : ''}` }, `${x.qty} × ${itemInfo(x.item) ? itemInfo(x.item).name : x.item}`));
    const ch = r.choice.filter(x => x.item);
    if (ch.length) out.push(h('span', null, `one of: ${ch.map(x => (itemInfo(x.item) ? itemInfo(x.item).name : x.item)).join(' / ')}`));
    return out.length ? h('div', { class: 'rew' }, out) : h('p', { class: 'muted small' }, 'No reward.');
  }
  function previewTab() {
    const d = S.draft, g = npc(d.giver), t = npc(d.turnIn || d.giver);
    const bubble = (who, text, fallback) => h('div', { class: 'line' }, h('div', { class: 'who' }, who), h('div', { class: 'bubble' + (text ? '' : ' empty') }, text || fallback));
    const steps = d.objectives.map((o, i) => {
      const extra = (o.type === 'talk' || o.type === 'deliver') && o.text ? bubble(`${npc(o.npc) ? npc(o.npc).name : '?'} (step ${i + 1})`, o.text) : null;
      return extra;
    }).filter(Boolean);
    return [
      h('h3', null, 'In the journal'),
      h('div', { class: 'journal' },
        h('div', { class: 'nm' }, d.name || 'Unnamed quest'),
        d.summary ? h('p', { class: 'muted', style: 'margin:4px 0' }, d.summary) : null,
        h('ul', null, d.objectives.map(o => h('li', null, objText(o)))),
        h('div', { class: 'small' }, `Hand in to ${t ? t.name : '?'}${t ? ` (${t.mapName})` : ''}`),
        rewardPills(d.rewards)),
      h('h3', null, 'The conversation'),
      h('div', { class: 'convo' },
        bubble(`${g ? g.name : '?'} offers it`, d.dialog.offer, 'Write the offer (required).'),
        d.dialog.accept ? bubble('On accepting', d.dialog.accept) : null,
        ...steps,
        d.dialog.progress ? bubble(`${t ? t.name : '?'}, before it's done`, d.dialog.progress) : null,
        bubble(`${t ? t.name : '?'} on hand-in`, d.dialog.done, 'No hand-in line yet.')),
      h('p', { class: 'muted small' }, 'Players see a yellow ! over the giver when they can take it, and a green ? over whoever they need to talk to next.'),
    ];
  }
  function checksTab() {
    if (!S.checks) return [h('p', { class: 'muted small' }, 'Checking…')];
    if (S.checkError) return [h('div', { class: 'chk warn' }, `Can't save yet: ${S.checkError}`)];
    const list = S.checks.length ? S.checks.map(c => h('div', { class: `chk ${c.level}` }, c.level === 'warn' ? '⚠ ' : 'ℹ ', c.text)) : [h('div', { class: 'chk ok' }, 'No problems found.')];
    return [h('p', { class: 'muted small' }, 'Warnings don\'t stop a save. They point out things players may trip over.'), ...list];
  }
  function chainTab() {
    const d = S.draft;
    if (!d.id) return [h('p', { class: 'muted small' }, 'Save the quest to see its chain.')];
    const byId = new Map(S.quests.map(q => [q.id, q.id === d.id ? { ...q, ...toSave(d), id: d.id } : q]));
    const children = id => [...byId.values()].filter(q => q.requires.includes(id) || byId.get(id)?.next === q.id).filter((q, i, a) => a.indexOf(q) === i);
    const parents = id => { const q = byId.get(id); return [...new Set([...(q.requires || []), ...[...byId.values()].filter(o => o.next === id).map(o => o.id)])].filter(x => byId.has(x)); };
    // walk up to the roots of this quest's chain, then draw everything below them
    const roots = new Set(), seenUp = new Set();
    const up = id => { if (seenUp.has(id)) return; seenUp.add(id); const ps = parents(id); if (!ps.length) roots.add(id); ps.forEach(up); };
    up(d.id);
    const out = [], seen = new Set();
    const node = (id, depth) => {
      const q = byId.get(id); if (!q) return;
      const again = seen.has(id); seen.add(id);
      out.push(h('div', { class: `node${id === d.id ? ' me' : ''}`, style: `padding-left:${depth * 16}px`, onclick: () => pick(id) },
        depth ? '↳ ' : '', h('b', null, q.name), ' ', h('span', { class: `st ${q.status}` }, q.status), ' ', h('span', { class: 'muted' }, `${npc(q.giver) ? npc(q.giver).name : '?'} · Lv ${q.level.min}+`)));
      if (!again && depth < 12) children(id).forEach(c => node(c.id, depth + 1));
    };
    [...roots].forEach(r => node(r, 0));
    return [h('p', { class: 'muted small' }, 'Arrows follow "must finish first" and "next quest". Click one to open it.'), h('div', { class: 'tree' }, out)];
  }
  function testTab() {
    const d = S.draft, t = S.tester;
    const run = op => async () => {
      if (S.dirty) return toast('Save first, so you test what you see.', true);
      try { const out = await api({ action: 'test', id: d.id, op }); S.tester = out.tester; toast(out.message); renderRight(); }
      catch (e) { toast(e.message, true); }
    };
    const has = t && t.active.includes(d.id), done = t && t.done.includes(d.id);
    return [h('div', { class: 'testbox' },
      h('p', { class: 'small' }, 'Try the quest on the character you are playing. Open the game in another tab and sign in with this account.'),
      t ? h('p', null, `Playing: `, h('b', null, t.name), ` (level ${t.level}). `, has ? 'Has this quest.' : done ? 'Has finished it.' : 'Does not have it.') : h('p', { class: 'err small' }, 'None of your characters is in the game right now.'),
      h('div', { class: 'btnrow' },
        h('button', { disabled: !d.id || !t, onclick: run('give') }, 'Give it to me'),
        h('button', { disabled: !d.id || !t, onclick: run('finish') }, 'Mark all steps done'),
        h('button', { disabled: !d.id || !t, onclick: run('reset') }, 'Reset my progress'),
        h('button', { onclick: async () => { try { const out = await api({ action: 'list' }); S.tester = out.tester; renderRight(); } catch (e) { toast(e.message, true); } } }, 'Refresh')),
      h('p', { class: 'muted small' }, 'Drafts show up in the game for admins only, with a yellow ! over the giver, so you can play them through before going live. Every test is written to the staff log.'))];
  }

  // live checks while typing (the server runs the same checks as on save)
  let checkTimer = 0;
  function scheduleCheck() { clearTimeout(checkTimer); checkTimer = setTimeout(runCheck, 500); }
  async function runCheck() {
    if (!S.draft) return;
    try { const out = await api({ action: 'check', quest: toSave(S.draft) }); S.checks = out.checks; S.suggest = out.suggest; S.checkError = null; }
    catch (e) { S.checkError = e.message; S.checks = S.checks || []; }
    renderRight();
    const sg = document.querySelectorAll('.sugg'); if (sg.length && S.suggest) renderSuggestions();
  }
  function renderSuggestions() { // refresh just the suggestion lines so typing isn't interrupted
    const d = S.draft, L = Math.max(1, Math.min(100, Number(d.level.min) || 1)), [xpLine, goldLine] = document.querySelectorAll('.sugg');
    if (xpLine) xpLine.replaceChildren(`${Math.round(((Number(d.rewards.xp) || 0) / C().levelXp[L - 1]) * 100)}% of level ${L}. Suggested ${S.suggest.xp}`, h('button', { onclick: () => { d.rewards.xp = S.suggest.xp; changed(); renderMain(); } }, 'Use'));
    if (goldLine) goldLine.replaceChildren(`Suggested ${S.suggest.gold}`, h('button', { onclick: () => { d.rewards.gold = S.suggest.gold; changed(); renderMain(); } }, 'Use'));
  }

  // ---------- spot picker for "go to a place" ----------
  async function pickSpot(o) {
    const m = mapInfo(o.map);
    if (!m) return toast('Pick a map first.', true);
    const modal = $('modal');
    modal.replaceChildren(h('div', { class: 'box' }, h('p', null, 'Loading the map…')));
    modal.hidden = false;
    let map;
    try { map = await HMMap.load(`../maps/${m.id}.json`); } catch { modal.hidden = true; return toast('Could not load that map.', true); }
    const T = map.tilewidth, scale = Math.max(0.25, Math.min(1, 1100 / (map.width * T), 640 / (map.height * T)));
    const cv = h('canvas', { width: Math.round(map.width * T * scale), height: Math.round(map.height * T * scale) });
    const ctx = cv.getContext('2d');
    let sel = { x: Number(o.x) || 0, y: Number(o.y) || 0 }, radius = Number(o.radius) || 0;
    const info = h('span', { class: 'small' });
    const draw = () => {
      ctx.imageSmoothingEnabled = false;
      ctx.fillStyle = '#11100e'; ctx.fillRect(0, 0, cv.width, cv.height);
      for (const l of map.tileLayers) if (l.visible !== false && l.name !== 'Collision') map.drawLayer(ctx, l, 0, 0, map.width, map.height, 0, 0, scale);
      const px = v => v * T * scale;
      for (const pl of m.places) { ctx.strokeStyle = 'rgba(120,180,255,.9)'; ctx.lineWidth = 2; ctx.strokeRect(px(pl.x), px(pl.y), px(pl.w), px(pl.h)); }
      ctx.font = `${Math.max(10, 12 * scale * 2)}px Georgia`;
      for (const n of C().npcs.filter(n => n.map === m.id)) { ctx.fillStyle = '#f2c84b'; ctx.beginPath(); ctx.arc(px(n.x + .5), px(n.y + .5), Math.max(3, 5 * scale * 2), 0, Math.PI * 2); ctx.fill(); }
      ctx.fillStyle = 'rgba(143,209,139,.28)'; ctx.strokeStyle = '#8fd18b'; ctx.lineWidth = 2;
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) if (Math.abs(dx) + Math.abs(dy) <= radius) ctx.fillRect(px(sel.x + dx), px(sel.y + dy), px(1), px(1));
      ctx.strokeRect(px(sel.x), px(sel.y), px(1), px(1));
      info.textContent = `Tile ${sel.x}, ${sel.y} · within ${radius} tile${radius === 1 ? '' : 's'}${map.isSolid(sel.x, sel.y) ? ' · this tile is a wall, players can only reach it if the radius covers open ground' : ''}`;
    };
    cv.addEventListener('pointerdown', e => {
      const r = cv.getBoundingClientRect();
      sel = { x: Math.floor((e.clientX - r.left) * (cv.width / r.width) / (T * scale)), y: Math.floor((e.clientY - r.top) * (cv.height / r.height) / (T * scale)) };
      draw();
    });
    const rad = h('input', { type: 'number', min: 0, max: 30, value: radius, style: 'width:80px', oninput: e => { radius = Math.max(0, Math.min(30, Number(e.target.value) || 0)); draw(); } });
    const close = () => { modal.hidden = true; modal.replaceChildren(); };
    modal.replaceChildren(h('div', { class: 'box' },
      h('h3', null, `Pick the spot on ${m.name}`),
      h('p', { class: 'muted small', style: 'margin:0' }, 'Click a tile. Yellow dots are NPCs, blue boxes are doors and places. Green shows where the step counts.'),
      cv,
      h('div', { class: 'btnrow' }, h('label', { class: 'small' }, 'How close (tiles) '), rad, info, h('span', { class: 'grow' }),
        h('button', { onclick: close }, 'Cancel'),
        h('button', { class: 'primary', onclick: () => { o.x = sel.x; o.y = sel.y; o.radius = radius; close(); changed(); renderMain(); } }, 'Use this spot'))));
    modal.onclick = e => { if (e.target === modal) close(); };
    draw();
  }

  // ---------- actions ----------
  function confirmLeave() { return !S.dirty || window.confirm('You have changes that are not saved. Throw them away?'); }
  function open(d) { S.draft = d; S.dirty = false; S.checks = null; S.suggest = null; $('main').scrollTop = 0; render(); $('main').scrollTop = 0; runCheck(); }
  function pick(id) {
    if (S.sel === id && S.draft) return;
    if (!confirmLeave()) return;
    const q = questById(id); if (!q) return;
    S.sel = id; S.checks = q.checks; S.suggest = q.suggest;
    open(toDraft(q));
  }
  function startNew() { if (!confirmLeave()) return; S.sel = null; open(blank()); }
  function duplicate() {
    if (!confirmLeave()) return;
    const d = clone(S.draft); d.id = null; d.name = `${d.name} (copy)`.slice(0, 50); d.status = 'draft';
    S.sel = null; open(d); S.dirty = true; toast('Copied. Change what you like, then press Create quest.');
  }
  function newInChain(prev) {
    if (!confirmLeave()) return;
    const d = blank();
    d.giver = prev.turnIn || prev.giver; d.requires = [prev.id]; d.level = { min: prev.level.min, max: prev.level.max };
    S.sel = null; open(d); S.dirty = true; S.chainFrom = prev.id;
    toast(`New quest after "${prev.name}". When you create it, it becomes that quest's next step.`);
  }
  function took(out, msg) {
    S.quests = out.quests; S.sel = out.quest.id; S.checks = out.quest.checks; S.suggest = out.quest.suggest;
    S.draft = toDraft(out.quest); S.dirty = false; render(); toast(msg);
  }
  async function save(status) {
    if (status) S.draft.status = status;
    S.busy = true; renderMain();
    const isNew = !S.draft.id;
    try {
      const out = await api({ action: 'save', quest: toSave(S.draft) });
      // "Write the next quest in this chain": link the earlier quest to this one
      if (isNew && S.chainFrom && questById(S.chainFrom) && !questById(S.chainFrom).next) {
        const prev = toSave(toDraft(questById(S.chainFrom))); prev.next = out.quest.id; prev.id = S.chainFrom;
        try { const linked = await api({ action: 'save', quest: prev }); out.quests = linked.quests; } catch (e) { toast(`Saved, but could not link the chain: ${e.message}`, true); }
      }
      S.chainFrom = null;
      took(out, out.quest.status === 'live' ? `Saved "${out.quest.name}". It's live in the game now.` : `Saved "${out.quest.name}" as a ${out.quest.status}.`);
    } catch (e) { toast(e.message, true); }
    finally { S.busy = false; renderMain(); }
  }
  async function setStatus(status) {
    if (S.dirty) return toast('Save or undo your changes first.', true);
    if (status === 'retired' && !confirm(`Retire "${S.draft.name}"? Nobody new can take it; players who have it can still finish.`)) return;
    S.busy = true; renderMain();
    try { const out = await api({ action: 'status', id: S.draft.id, status }); took(out, status === 'retired' ? 'Retired.' : 'Back as a draft.'); }
    catch (e) { toast(e.message, true); }
    finally { S.busy = false; renderMain(); }
  }
  function exportAll() {
    const data = S.quests.map(({ checks, suggest, author, created, updated, ...q }) => q);
    const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })), download: `hollowmere-quests-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a); a.click(); a.remove();
  }
  async function importFile(file) {
    let list;
    try { list = JSON.parse(await file.text()); if (!Array.isArray(list)) list = [list]; } catch { return toast('That file is not a quest export.', true); }
    if (!confirm(`Import ${list.length} quest${list.length === 1 ? '' : 's'} as new drafts?`)) return;
    try { const out = await api({ action: 'import', quests: list }); S.quests = out.quests; render(); toast(`Imported ${out.imported.length} quests as drafts.`); }
    catch (e) { if (e.body && e.body.quests) { S.quests = e.body.quests; render(); } toast(e.message, true); }
  }

  function render() { renderFilter(); renderList(); renderMain(); renderRight(); }

  $('newBtn').addEventListener('click', startNew);
  $('search').addEventListener('input', renderList);
  $('exportBtn').addEventListener('click', exportAll);
  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
  window.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && S.draft) { e.preventDefault(); if (!S.busy) save(); } });
  window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

  (async () => {
    try {
      const out = await api({ action: 'list' });
      S.quests = out.quests; S.content = out.content; S.tester = out.tester;
      $('who').textContent = `Signed in as ${out.you} (${out.role})`;
      if (S.quests.length) { const q = S.quests[0]; S.sel = q.id; S.checks = q.checks; S.suggest = q.suggest; S.draft = toDraft(q); } else S.draft = blank();
      render();
      if (!C().npcs.length) toast('No NPCs on any map yet. Place some in the map editor first.', true);
    } catch (e) {
      $('main').replaceChildren(h('h2', null, 'Quest editor'), h('p', { class: 'err' }, e.message), h('p', null, h('a', { href: '../', style: 'color:var(--gold)' }, 'Go to the game and sign in')));
    }
  })();
})();
