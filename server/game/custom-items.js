'use strict';
// Items made by admins in the item editor (/items/, Logan 2026-12-20).
//
// Built-in items live in the code (data.js, gear.js...). Admins can add their own weapons,
// armor, charms, potions and materials on the live server without touching code. Each one is
// saved in the custom_items table and slotted into ITEMS when the server starts, so it works
// everywhere a normal item does: inventories, equipping, the trading post, trades, /give.
//
// An admin can also put an item in NPC shops and make monsters drop it:
//   drops: [{ from: <zone id or monster id>, chance: 0..1 }]
//   A zone means every monster in it. Elites drop it 4x as often and bosses 12x (capped at
//   100%), the same as gear that zones drop.
//
// Items are never deleted, because players may already hold copies. "Retire" takes an item
// out of shops and drop tables; copies players hold keep working. Ids start with "c_" and
// never change, even when the name does.

const D = require('./data');
const B = require('./bestiary');
const Gear = require('./gear');

const TYPES = {
  weapon:     { name: 'Weapon', slot: true },
  armor:      { name: 'Armor', slot: true },
  charm:      { name: 'Charm (ring, amulet)', slot: true },
  consumable: { name: 'Potion / usable', slot: false },
  material:   { name: 'Material', slot: false },
};
// Gear kind per slot (drop bias, shop and inventory grouping). Optional.
const KINDS_BY_TYPE = { weapon: ['blade', 'bow', 'staff', 'totem'], armor: ['plate', 'leather', 'robe'], charm: ['ring', 'amulet'] };

// What a stat line may be, and how big. crit and dodge are fractions (0.05 = 5%).
const STAT_LIMITS = {
  atk: 5000, matk: 5000, def: 5000, mdef: 5000, hp: 50000, mp: 20000, spd: 1000,
  str: 1000, agi: 1000, int: 1000, vit: 1000, dex: 1000, spi: 1000, luk: 1000,
  crit: 0.5, dodge: 0.5,
};
const CHANCE = new Set(['crit', 'dodge']);
const RANK_MULT = { normal: 1, elite: 4, boss: 12 };
const RARITY_IDS = Gear.RARITIES.filter(r => r.id !== 'oneofone').map(r => r.id);
const MAX_ITEMS = 2000;
const MAX_DROPS = 20;

class ItemError extends Error {}
const fail = msg => { throw new ItemError(msg); };

const num = (v, min, max, label, { whole = false } = {}) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) fail(`${label} must be ${whole ? 'a whole number' : 'a number'} from ${min} to ${max}.`);
  return n;
};
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// Checks and cleans what the editor sent. Returns the saved form of the item (no id).
function normalize(input) {
  const s = input || {};
  const name = text(s.name, 40);
  if (name.length < 2) fail('Give the item a name (2 to 40 characters).');
  const type = String(s.type || '');
  if (!TYPES[type]) fail('Pick what kind of item it is.');
  const rarity = RARITY_IDS.includes(s.rarity) ? s.rarity : fail('Pick a rarity.');
  const out = { name, type, rarity, level: num(s.level ?? 1, 1, 100, 'Level', { whole: true }), price: num(s.price ?? 0, 0, 10_000_000, 'Price', { whole: true }), flavor: text(s.flavor, 200) };
  if (TYPES[type].slot) {
    if (s.kind) { if (!KINDS_BY_TYPE[type].includes(s.kind)) fail(`A ${type} can't be a ${s.kind}.`); out.kind = s.kind; }
    const stats = {};
    for (const [k, v] of Object.entries(s.stats || {})) {
      if (!(k in STAT_LIMITS)) fail(`Unknown stat "${k}".`);
      if (v === '' || v == null || Number(v) === 0) continue;
      const n = num(v, 0, STAT_LIMITS[k], CHANCE.has(k) ? `${Gear.LABEL[k]} (as a fraction)` : Gear.LABEL[k]);
      stats[k] = CHANCE.has(k) ? Math.round(n * 1000) / 1000 : Math.round(n);
    }
    if (!Object.keys(stats).length) fail('Gear needs at least one stat.');
    out.stats = stats;
  } else if (type === 'consumable') {
    const heal = num(s.heal || 0, 0, 100000, 'HP healed', { whole: true });
    const mana = num(s.mana || 0, 0, 100000, 'MP restored', { whole: true });
    if (!heal && !mana) fail('A potion needs to heal HP or restore MP (or both).');
    if (heal) out.heal = heal;
    if (mana) out.mana = mana;
  }
  const shops = [...new Set(Array.isArray(s.shops) ? s.shops : [])];
  for (const id of shops) if (!D.SHOPS[id]) fail(`No shop called "${id}".`);
  out.shops = shops;
  const drops = Array.isArray(s.drops) ? s.drops : [];
  if (drops.length > MAX_DROPS) fail(`Up to ${MAX_DROPS} drop sources per item.`);
  out.drops = drops.map(d => {
    const from = String(d && d.from || '');
    if (!B.ZONE_DEFS[from] && !B.MONSTER_DEFS[from]) fail(`No zone or monster called "${from}".`);
    return { from, chance: num(d.chance, 0.0001, 1, 'Drop chance (as a fraction)') };
  });
  return out;
}

// The ITEMS entry the game uses, built from the saved form.
function toItem(id, saved, retired) {
  const R = Gear.RARITY[saved.rarity];
  const it = { name: saved.name, type: saved.type, level: saved.level, rarity: saved.rarity, price: saved.price, custom: true };
  if (retired) it.retired = true;
  if (saved.kind) { it.kind = saved.kind; it.tier = Gear.tierFor(saved.level); }
  const bits = [];
  if (saved.stats) { it.stats = { ...saved.stats }; bits.push(Gear.describe(it.stats)); }
  else it.stats = {}; // equipping code reads .stats on gear only, but keep the shape safe
  if (saved.heal) { it.heal = saved.heal; bits.push(`Restores ${saved.heal} HP`); }
  if (saved.mana) { it.mana = saved.mana; bits.push(`Restores ${saved.mana} MP`); }
  const head = TYPES[saved.type].slot ? `${R.name} · Lv ${saved.level} · ` : '';
  it.desc = `${head}${bits.join(', ')}${bits.length ? '.' : ''}${saved.flavor ? ` ${saved.flavor}` : ''}`.trim() || saved.name;
  return it;
}

const slug = name => String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'item';

// Holds the custom items of one database and keeps ITEMS, SHOPS and drop tables in step.
class CustomItems {
  constructor(store) {
    this.store = store;
    this.rows = new Map(); // id -> { id, data, retired, author, created, updated }
  }
  get q() { return this.store.q; }

  load() {
    uninstallAll();
    this.rows.clear();
    if (!this.q.customItems) return this;
    for (const r of this.q.customItems.all()) {
      try { this.rows.set(r.id, { ...r, data: JSON.parse(r.data), retired: !!r.retired }); } catch { /* skip a broken row */ }
    }
    for (const r of this.rows.values()) install(r.id, r.data, r.retired);
    return this;
  }

  list() {
    return [...this.rows.values()].sort((a, b) => b.updated - a.updated).map(r => ({ id: r.id, ...r.data, retired: r.retired, author: r.author, created: r.created, updated: r.updated }));
  }
  get(id) { return this.rows.get(id) || null; }

  // Create (no id) or update an item. Returns the saved entry.
  save(input, author, now = Date.now()) {
    const data = normalize(input);
    let id = input && input.id ? String(input.id) : null;
    if (id) {
      const row = this.rows.get(id);
      if (!row) fail('That item no longer exists. Reload the editor.');
      row.data = data; row.updated = now;
      this.q.updateCustomItem.run(JSON.stringify(data), now, id);
      install(id, data, row.retired);
    } else {
      if (this.rows.size >= MAX_ITEMS) fail(`The server already has ${MAX_ITEMS} custom items.`);
      const base = 'c_' + slug(data.name);
      id = base;
      for (let n = 2; D.ITEMS[id] || this.rows.has(id); n++) id = `${base}_${n}`;
      this.q.insertCustomItem.run(id, JSON.stringify(data), author, now, now);
      this.rows.set(id, { id, data, retired: false, author, created: now, updated: now });
      install(id, data, false);
    }
    return this.list().find(e => e.id === id);
  }

  setRetired(id, retired, now = Date.now()) {
    const row = this.rows.get(String(id));
    if (!row) fail('No custom item with that id.');
    row.retired = !!retired; row.updated = now;
    this.q.retireCustomItem.run(row.retired ? 1 : 0, now, row.id);
    install(row.id, row.data, row.retired);
    return this.list().find(e => e.id === row.id);
  }
}

// ---- keeping the game tables in step (module level: data.js tables are shared) ----
const installed = new Map(); // id -> { shops: [...], drops: [...] } currently live
const dropIndex = new Map(); // zone or monster id -> [[itemId, chance], ...]

function uninstall(id) {
  const was = installed.get(id);
  if (!was) return;
  for (const s of was.shops) { const list = D.SHOPS[s] && D.SHOPS[s].items; const i = list ? list.indexOf(id) : -1; if (i >= 0) list.splice(i, 1); }
  for (const d of was.drops) { const list = dropIndex.get(d.from) || []; const i = list.findIndex(([x]) => x === id); if (i >= 0) list.splice(i, 1); }
  installed.delete(id);
}
function uninstallAll() {
  for (const id of [...installed.keys()]) { uninstall(id); delete D.ITEMS[id]; }
}
function install(id, data, retired) {
  uninstall(id);
  D.ITEMS[id] = toItem(id, data, retired);
  const live = { shops: retired ? [] : data.shops, drops: retired ? [] : data.drops };
  for (const s of live.shops) if (D.SHOPS[s] && !D.SHOPS[s].items.includes(id)) D.SHOPS[s].items.push(id);
  for (const d of live.drops) { if (!dropIndex.has(d.from)) dropIndex.set(d.from, []); dropIndex.get(d.from).push([id, d.chance]); }
  installed.set(id, live);
}

// Extra drops for one foe (bestiary calls this for every monster it builds).
function dropsFor(monsterId, zoneId, rank) {
  const out = [];
  const mult = RANK_MULT[rank] || 1;
  for (const key of [zoneId, monsterId]) for (const [id, c] of dropIndex.get(key) || []) out.push([id, Math.min(1, c * mult)]);
  return out;
}
B.setExtraDrops(dropsFor);

// What the editor needs to fill its menus.
function editorContent() {
  const items = {};
  for (const [id, it] of Object.entries(D.ITEMS)) {
    if (id.includes('~')) continue;
    items[id] = { name: it.name, type: it.type, kind: it.kind, level: it.level || 1, rarity: it.rarity || 'common', price: it.price, stats: it.stats, heal: it.heal, mana: it.mana, desc: it.desc, custom: !!it.custom, unique: !!it.unique };
  }
  return {
    types: Object.entries(TYPES).map(([id, t]) => ({ id, name: t.name, slot: t.slot })),
    kinds: KINDS_BY_TYPE,
    kindNames: Object.fromEntries(Object.entries(Gear.KINDS).map(([id, k]) => [id, k.noun])),
    rarities: Gear.RARITIES.filter(r => r.id !== 'oneofone').map(({ id, name, color }) => ({ id, name, color })),
    stats: Object.entries(STAT_LIMITS).map(([id, max]) => ({ id, max, chance: CHANCE.has(id), label: Gear.LABEL[id] })),
    tierLevels: Gear.TIER_LEVEL,
    shops: Object.entries(D.SHOPS).map(([id, s]) => ({ id, name: s.name })),
    zones: Object.entries(B.ZONE_DEFS).map(([id, z]) => ({ id, name: z.name, levels: z.levels, monsters: z.monsters.map(([m]) => m), boss: z.boss })),
    monsters: Object.fromEntries(Object.entries(B.MONSTER_DEFS).map(([id, m]) => [id, { name: m.name, boss: !!m.boss }])),
    rankMult: RANK_MULT,
    items,
  };
}

module.exports = { CustomItems, ItemError, normalize, toItem, editorContent, dropsFor, STAT_LIMITS, TYPES, KINDS_BY_TYPE, RANK_MULT };
