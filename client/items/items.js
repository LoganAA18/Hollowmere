// Item editor for admins (Logan, 2026-12-20). Make weapons, armor, charms, potions and
// materials, put them in NPC shops and choose which monsters drop them. Talks to the server
// over POST /api/items (server/game/admin.js itemApi, custom-items.js); saves go live at once.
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

  const S = { items: [], content: null, sel: null, draft: null, dirty: false, busy: false, you: '' };
  const token = () => { try { return localStorage.getItem('hm.token'); } catch { return null; } };

  async function api(body) {
    const r = await fetch('../api/items', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: token(), ...body }) });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || 'Could not reach the server.');
    return out;
  }
  let toastTimer = 0;
  function toast(msg, bad) {
    const t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 3000);
  }

  // ---------- helpers ----------
  const C = () => S.content;
  const rarity = id => C().rarities.find(r => r.id === id) || C().rarities[0];
  const statInfo = id => C().stats.find(s => s.id === id);
  const typeInfo = id => C().types.find(t => t.id === id);
  const tierFor = level => { let t = 0; C().tierLevels.forEach((L, i) => { if (level >= L) t = i; }); return t; };
  const fmtStat = (k, v) => (statInfo(k).chance ? `+${Math.round(v * 1000) / 10}% ${statInfo(k).label}` : `+${v} ${statInfo(k).label}`);
  const sourceName = id => { const z = C().zones.find(x => x.id === id); if (z) return `${z.name} (zone, Lv ${z.levels[0]}-${z.levels[1]})`; const m = C().monsters[id]; return m ? `${m.name}${m.boss ? ' (boss)' : ''}` : id; };

  function blank() {
    return { id: null, name: '', type: 'weapon', kind: 'blade', level: 1, rarity: 'common', price: 30, flavor: '', stats: [{ k: 'atk', v: 3 }], heal: 0, mana: 0, shops: [], drops: [] };
  }
  // saved item (server form) -> editable draft (stats as rows, chances in %)
  function toDraft(it) {
    return {
      id: it.id || null, name: it.name, type: it.type, kind: it.kind || '', level: it.level || 1, rarity: it.rarity || 'common',
      price: it.price || 0, flavor: it.flavor || '', retired: !!it.retired,
      stats: Object.entries(it.stats || {}).map(([k, v]) => ({ k, v: statInfo(k) && statInfo(k).chance ? Math.round(v * 1000) / 10 : v })),
      heal: it.heal || 0, mana: it.mana || 0, shops: [...(it.shops || [])],
      drops: (it.drops || []).map(d => ({ from: d.from, pct: Math.round(d.chance * 100000) / 1000 })),
    };
  }
  // draft -> what the server expects
  function toSave(d) {
    const slot = typeInfo(d.type).slot;
    const stats = {};
    if (slot) for (const r of d.stats) if (r.k && r.v !== '' && Number(r.v)) stats[r.k] = statInfo(r.k).chance ? Number(r.v) / 100 : Number(r.v);
    return {
      id: d.id || undefined, name: d.name, type: d.type, kind: slot ? d.kind || undefined : undefined, level: Number(d.level), rarity: d.rarity,
      price: Number(d.price), flavor: d.flavor, stats: slot ? stats : undefined,
      heal: d.type === 'consumable' ? Number(d.heal) || 0 : undefined, mana: d.type === 'consumable' ? Number(d.mana) || 0 : undefined,
      shops: d.shops, drops: d.drops.filter(x => x.from).map(x => ({ from: x.from, chance: Number(x.pct) / 100 })),
    };
  }
  // The standard drop gear for this slot, level and rarity (what monsters already drop).
  function standardGear(d) {
    const kind = d.kind || (C().kinds[d.type] || [])[0];
    if (!kind) return null;
    const id = `g${tierFor(Number(d.level) || 1)}_${kind}_${d.rarity}`;
    return C().items[id] ? { id, ...C().items[id] } : null;
  }

  // ---------- render ----------
  function render() { renderList(); renderMain(); renderPreview(); }

  function renderList() {
    const q = $('search').value.trim().toLowerCase(), showRetired = $('showRetired').checked;
    const rows = S.items.filter(it => (showRetired || !it.retired) && (!q || it.name.toLowerCase().includes(q) || it.id.includes(q)));
    const list = $('list'); list.replaceChildren();
    if (!S.items.length) return list.append(h('p', { class: 'muted small empty' }, 'No custom items yet. Press “New item” or copy one of the game’s items.'));
    if (!rows.length) return list.append(h('p', { class: 'muted small empty' }, 'Nothing matches.'));
    for (const it of rows) {
      list.append(h('button', { class: `item${S.sel === it.id ? ' on' : ''}${it.retired ? ' retired' : ''}`, onclick: () => pick(it.id) },
        h('span', { style: `color:${rarity(it.rarity).color};font-weight:600` }, it.name),
        h('span', { class: 'sub' }, `${rarity(it.rarity).name} ${typeInfo(it.type).name.toLowerCase()} · Lv ${it.level}${it.retired ? ' · retired' : ''}`)));
    }
  }

  function field(label, input, help) { return h('div', { class: 'field' }, h('label', null, label), input, help ? h('div', { class: 'muted small' }, help) : null); }
  function changed() { S.dirty = true; renderPreview(); }

  function renderMain() {
    const d = S.draft, main = $('main');
    main.replaceChildren();
    if (!d) return main.append(h('p', { class: 'muted' }, 'Pick an item on the left, or make a new one.'));
    const slot = typeInfo(d.type).slot;
    const set = (key, num) => e => { d[key] = num ? e.target.value : e.target.value; changed(); };
    const opt = (value, label, on) => h('option', { value, selected: on }, label);

    // copy from an existing item
    const allItems = Object.entries(C().items).filter(([, it]) => !it.unique).sort((a, b) => a[1].name.localeCompare(b[1].name));
    const copyBox = h('input', { list: 'all-items', placeholder: 'Type an item name or id', style: 'flex:2;max-width:none' });
    const copy = () => {
      const v = copyBox.value.trim();
      const hit = C().items[v] ? [v, C().items[v]] : allItems.find(([, it]) => it.name.toLowerCase() === v.toLowerCase());
      if (!hit) return toast('No item with that name. Pick one from the list.', true);
      const [, it] = hit;
      if (!typeInfo(it.type)) return toast(`That's a ${it.type}; the editor makes weapons, armor, charms, potions and materials.`, true);
      const keepId = d.id;
      Object.assign(d, toDraft({ ...it, shops: [], drops: [], flavor: '' }), { id: keepId, name: keepId ? d.name : `${it.name} (copy)`, retired: d.retired });
      changed(); renderMain();
    };

    main.append(...[
      h('h2', null, d.id ? `Edit: ${d.name || 'item'}` : 'New item'),
      d.id ? h('div', { class: 'warn' }, `Changes apply to every copy players already own. Item id: ${d.id}`) : null,
      d.retired ? h('div', { class: 'warn' }, 'This item is retired: it is out of shops and drops. Restore it to bring it back.') : null,
      h('div', { class: 'card' },
        h('h3', null, 'Start from an existing item (optional)'),
        h('div', { class: 'rowline' }, copyBox, h('button', { onclick: copy }, 'Copy its stats')),
        h('datalist', { id: 'all-items' }, allItems.map(([id, it]) => h('option', { value: id }, `${it.name} · ${it.rarity || ''} ${it.type} Lv ${it.level || 1}`)))),
      h('div', { class: 'card' },
        h('h3', null, 'Basics'),
        h('div', { class: 'grid' },
          field('Name', h('input', { value: d.name, maxlength: 40, placeholder: 'e.g. Marshwarden Pike', oninput: e => { d.name = e.target.value; changed(); } })),
          field('What is it?', h('select', { onchange: e => {
            d.type = e.target.value;
            const kinds = C().kinds[d.type] || [];
            if (!kinds.includes(d.kind)) d.kind = kinds[0] || '';
            changed(); renderMain();
          } }, C().types.map(t => opt(t.id, t.name, d.type === t.id)))),
          slot ? field('Gear type', h('select', { onchange: set('kind') }, (C().kinds[d.type] || []).map(k => opt(k, C().kindNames[k], d.kind === k))), 'Classes find their own types more often in drops.') : null,
          field('Rarity (name colour)', h('select', { onchange: e => { d.rarity = e.target.value; changed(); renderMain(); }, style: `color:${rarity(d.rarity).color}` },
            C().rarities.map(r => h('option', { value: r.id, selected: d.rarity === r.id, style: `color:${r.color}` }, r.name)))),
          field(slot ? 'Level needed to equip' : 'Item level', h('input', { type: 'number', min: 1, max: 100, value: d.level, oninput: set('level', true), onchange: () => renderMain() })),
          field('Price (gold)', h('input', { type: 'number', min: 0, value: d.price, oninput: set('price', true) }), 'Shops sell it for this; they buy it back for 30%.')),
        field('Flavor text (optional)', h('textarea', { maxlength: 200, placeholder: 'A line players read under the stats.', oninput: e => { d.flavor = e.target.value; changed(); } }, d.flavor))),
      slot ? statsCard(d) : null,
      d.type === 'consumable' ? h('div', { class: 'card' },
        h('h3', null, 'What it does'),
        h('div', { class: 'grid' },
          field('HP healed', h('input', { type: 'number', min: 0, value: d.heal, oninput: set('heal', true) })),
          field('MP restored', h('input', { type: 'number', min: 0, value: d.mana, oninput: set('mana', true) }))),
        h('p', { class: 'muted small' }, 'Players drink it from their bag or the fight screen, and can share it with a party member.')) : null,
      shopsCard(d),
      dropsCard(d),
      h('div', { class: 'btnrow' },
        h('button', { class: 'primary', disabled: S.busy, onclick: save }, d.id ? 'Save changes' : 'Create item'),
        d.id ? h('button', { class: d.retired ? '' : 'danger', disabled: S.busy, onclick: retire }, d.retired ? 'Restore (back in shops and drops)' : 'Retire') : null,
        S.dirty ? h('span', { class: 'muted small' }, 'Not saved yet') : null)].filter(Boolean));
  }

  function statsCard(d) {
    const used = new Set(d.stats.map(r => r.k));
    const rows = h('div', { class: 'rows' }, d.stats.map((r, i) => {
      const info = statInfo(r.k);
      return h('div', { class: 'rowline' },
        h('select', { onchange: e => { r.k = e.target.value; changed(); renderMain(); } }, C().stats.map(s => h('option', { value: s.id, selected: r.k === s.id, disabled: s.id !== r.k && used.has(s.id) }, s.label))),
        h('input', { type: 'number', min: 0, step: info && info.chance ? '0.1' : '1', value: r.v, oninput: e => { r.v = e.target.value; changed(); } }),
        h('span', { class: 'unit' }, info && info.chance ? '%' : ''),
        h('button', { title: 'Remove', onclick: () => { d.stats.splice(i, 1); changed(); renderMain(); } }, '✕'));
    }));
    const std = standardGear(d);
    return h('div', { class: 'card' },
      h('h3', null, 'Stats'),
      rows,
      h('div', { class: 'btnrow' },
        h('button', { disabled: used.size >= C().stats.length, onclick: () => { const free = C().stats.find(s => !used.has(s.id)); d.stats.push({ k: free.id, v: '' }); changed(); renderMain(); } }, '+ Add a stat'),
        std ? h('button', { onclick: () => { const g = standardGear(d); if (!g) return; d.stats = toDraft(g).stats; d.price = g.price; changed(); renderMain(); }, title: 'Copies the stats and price of the normal drop of this level and rarity' }, 'Fill with normal stats and price for this level and rarity') : null),
      h('p', { class: 'muted small' }, 'Critical and Dodge are percentages. The panel on the right compares your item with the normal drop of the same level and rarity.'));
  }

  function shopsCard(d) {
    return h('div', { class: 'card' },
      h('h3', null, 'Sold in NPC shops'),
      h('div', { class: 'checks' }, C().shops.map(s => h('label', { class: 'tog' },
        h('input', { type: 'checkbox', checked: d.shops.includes(s.id), onchange: e => { d.shops = e.target.checked ? [...d.shops, s.id] : d.shops.filter(x => x !== s.id); changed(); } }), s.name))),
      h('p', { class: 'muted small' }, 'Leave all unticked to keep it out of shops (drops, events or /give only).'));
  }

  function dropsCard(d) {
    const m = C().rankMult;
    const sources = h('datalist', { id: 'drop-sources' },
      C().zones.map(z => h('option', { value: z.id }, `Zone: ${z.name} (Lv ${z.levels[0]}-${z.levels[1]})`)),
      Object.entries(C().monsters).map(([id, mo]) => h('option', { value: id }, `Monster: ${mo.name}${mo.boss ? ' (boss)' : ''}`)));
    return h('div', { class: 'card' },
      h('h3', null, 'Dropped by monsters'),
      sources,
      h('div', { class: 'rows' }, d.drops.map((r, i) => h('div', { class: 'rowline' },
        h('input', { list: 'drop-sources', value: r.from, placeholder: 'Zone or monster', style: 'flex:2;max-width:none', onchange: e => { r.from = e.target.value.trim(); changed(); renderMain(); } }),
        h('input', { type: 'number', min: 0.01, max: 100, step: '0.01', value: r.pct, title: 'Chance per normal monster, in %', oninput: e => { r.pct = e.target.value; changed(); } }),
        h('span', { class: 'unit' }, '%'),
        h('button', { title: 'Remove', onclick: () => { d.drops.splice(i, 1); changed(); renderMain(); } }, '✕')))),
      d.drops.filter(r => r.from).map(r => h('div', { class: 'muted small' }, `${sourceName(r.from)}: ${r.pct || 0}% from normal monsters, ${Math.min(100, (r.pct || 0) * m.elite)}% from elites, ${Math.min(100, (r.pct || 0) * m.boss)}% from bosses.`)),
      h('div', { class: 'btnrow' }, h('button', { onclick: () => { d.drops.push({ from: '', pct: 1 }); changed(); renderMain(); } }, '+ Add a drop')),
      h('p', { class: 'muted small' }, `A zone means every monster in that zone. Elites drop it ${m.elite}× as often and bosses ${m.boss}× (up to 100%). The player's Luck raises it a little, like other drops. For scale: normal gear drops about 6% of the time from a normal monster.`));
  }

  function previewDesc(d) {
    const slot = typeInfo(d.type).slot, bits = [];
    if (slot) { const s = toSave(d).stats; if (Object.keys(s).length) bits.push(Object.entries(s).map(([k, v]) => fmtStat(k, v)).join(', ')); }
    if (d.type === 'consumable') { if (Number(d.heal)) bits.push(`Restores ${d.heal} HP`); if (Number(d.mana)) bits.push(`Restores ${d.mana} MP`); }
    const head = slot ? `${rarity(d.rarity).name} · Lv ${d.level} · ` : '';
    return `${head}${bits.join(', ')}${bits.length ? '.' : ''}${d.flavor ? ` ${d.flavor.trim()}` : ''}`;
  }

  function renderPreview() {
    const d = S.draft, pv = $('preview'), cmp = $('compareBox');
    pv.replaceChildren(); cmp.replaceChildren();
    if (!d) return;
    const r = rarity(d.rarity);
    pv.append(h('div', { class: 'pv' },
      h('div', { class: 'nm', style: `color:${r.color}` }, d.name || 'Unnamed item'),
      h('div', { class: 'muted small' }, `${r.name} ${typeInfo(d.type).name.toLowerCase()}${d.kind && typeInfo(d.type).slot ? ` (${C().kindNames[d.kind]})` : ''}`),
      h('p', null, previewDesc(d)),
      h('p', { class: 'muted small' }, `Shop price ${Number(d.price) || 0}g · sells for ${Math.max(1, Math.floor((Number(d.price) || 0) * 0.3))}g`)));
    const std = typeInfo(d.type).slot ? standardGear(d) : null;
    if (!std) return;
    const mine = toSave(d).stats, keys = [...new Set([...Object.keys(std.stats), ...Object.keys(mine)])];
    const show = (k, v) => (v == null ? '·' : statInfo(k).chance ? `${Math.round(v * 1000) / 10}%` : v);
    cmp.append(h('h3', null, 'Compared with normal drops'),
      h('p', { class: 'muted small' }, `${std.name}, ${r.name}, Lv ${std.level}, ${std.price}g`),
      h('table', { class: 'cmp small' }, h('tr', null, h('th', null, 'Stat'), h('th', null, 'Yours'), h('th', null, 'Normal')),
        keys.map(k => h('tr', null, h('td', null, statInfo(k).label),
          h('td', { class: (mine[k] || 0) > (std.stats[k] || 0) ? 'up' : (mine[k] || 0) < (std.stats[k] || 0) ? 'down' : '' }, show(k, mine[k])),
          h('td', null, show(k, std.stats[k]))))));
  }

  // ---------- actions ----------
  function confirmLeave() { return !S.dirty || window.confirm('You have changes that are not saved. Throw them away?'); }
  function pick(id) {
    if (!confirmLeave()) return;
    const it = S.items.find(x => x.id === id);
    S.sel = id; S.draft = toDraft(it); S.dirty = false; render();
  }
  function startNew() {
    if (!confirmLeave()) return;
    S.sel = null; S.draft = blank(); S.dirty = false; render();
  }
  function took(out, msg) {
    S.items = out.items; S.content = out.content; S.sel = out.item.id; S.draft = toDraft(out.item); S.dirty = false; render(); toast(msg);
  }
  async function save() {
    S.busy = true; renderMain();
    try { const out = await api({ action: 'save', item: toSave(S.draft) }); took(out, `Saved ${out.item.name}. It's live in the game now.`); }
    catch (e) { toast(e.message, true); }
    finally { S.busy = false; renderMain(); }
  }
  async function retire() {
    const d = S.draft, action = d.retired ? 'restore' : 'retire';
    if (S.dirty) return toast('Save or undo your changes first.', true);
    S.busy = true; renderMain();
    try { const out = await api({ action, id: d.id }); took(out, action === 'retire' ? `${out.item.name} is retired.` : `${out.item.name} is back in shops and drops.`); }
    catch (e) { toast(e.message, true); }
    finally { S.busy = false; renderMain(); }
  }

  $('newBtn').addEventListener('click', startNew);
  $('search').addEventListener('input', renderList);
  $('showRetired').addEventListener('change', renderList);
  window.addEventListener('beforeunload', e => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });

  (async () => {
    try {
      const out = await api({ action: 'list' });
      S.items = out.items; S.content = out.content; S.you = out.you;
      $('who').textContent = `Signed in as ${out.you} (${out.role})`;
      if (S.items.length) { S.sel = S.items[0].id; S.draft = toDraft(S.items[0]); } else S.draft = blank();
      render();
    } catch (e) {
      $('main').replaceChildren(h('h2', null, 'Item editor'), h('p', { class: 'err' }, e.message), h('p', null, h('a', { href: '../', style: 'color:var(--gold)' }, 'Go to the game and sign in')));
    }
  })();
})();
