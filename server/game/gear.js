'use strict';
// Gear that drops from monsters: 10 tiers (one per 10 levels), 9 kinds across 3 slots,
// 6 rarities. Every (tier, kind, rarity) is its own item id, g<tier>_<kind>_<rarity>, so gear
// stacks, trades on the market and saves like any other item.

const RARITIES = [
  { id: 'common',    name: 'Common',    color: '#9aa0a6', mult: 1.00, price: 1 },
  { id: 'uncommon',  name: 'Uncommon',  color: '#3fb950', mult: 1.20, price: 2 },
  { id: 'rare',      name: 'Rare',      color: '#4a8cff', mult: 1.45, price: 4 },
  { id: 'notable',   name: 'Notable',   color: '#e3c341', mult: 1.75, price: 10 },
  { id: 'legendary', name: 'Legendary', color: '#e5484d', mult: 2.10, price: 30 },
  { id: 'mythic',    name: 'Mythic',    color: '#ff8a1f', mult: 2.50, price: 100 },
  // One of One: a single named item per boss. Only one copy can ever exist on the server;
  // once found it never drops again. Shown as a black name with a shadow tag.
  { id: 'oneofone',  name: 'One of One', color: '#0b0b0b', shadow: true, mult: 3.00, price: 400 },
];
const RARITY = Object.fromEntries(RARITIES.map((r, i) => [r.id, { ...r, index: i }]));

// Tier t needs level TIER_LEVEL[t] and is named after the region it first drops in.
const TIER_LEVEL = [1, 10, 20, 30, 40, 50, 60, 70, 80, 90];
const TIER_NAME = ['Fenward', 'Bog Iron', 'Brinesteel', 'Thornheart', 'Elderwood', 'Sunforged', 'Mirage', 'Rimesteel', 'Frostfang', 'Emberglass'];

// Base stats at level L (before rarity). Values are rounded to whole numbers, except
// chances (crit, dodge), which stay as fractions.
const lin = (a, b) => L => a + b * L;
const KINDS = {
  blade:   { slot: 'weapon', noun: 'Blade',  base: { atk: lin(3, 0.22) },                         extras: ['str', 'crit', 'hp', 'spd', 'vit'] },
  bow:     { slot: 'weapon', noun: 'Bow',    base: { atk: lin(2.5, 0.18), crit: lin(0.01, 0.0002) }, extras: ['agi', 'spd', 'luk', 'dodge', 'crit'] },
  staff:   { slot: 'weapon', noun: 'Staff',  base: { matk: lin(3, 0.22), mp: lin(4, 0.3) },          extras: ['int', 'mdef', 'mp', 'crit', 'spi'] },
  totem:   { slot: 'weapon', noun: 'Totem',  base: { matk: lin(2, 0.15), spi: lin(1, 0.06), luk: lin(1, 0.06) }, extras: ['spi', 'luk', 'hp', 'mdef', 'crit'] },
  plate:   { slot: 'armor',  noun: 'Plate',  base: { def: lin(2, 0.15), hp: lin(6, 1.2) },           extras: ['vit', 'hp', 'mdef', 'str', 'def'] },
  leather: { slot: 'armor',  noun: 'Jerkin', base: { def: lin(1.5, 0.1), dodge: lin(0.01, 0.0002) },  extras: ['agi', 'dodge', 'spd', 'crit', 'hp'] },
  robe:    { slot: 'armor',  noun: 'Robe',   base: { mdef: lin(2, 0.15), def: lin(0.5, 0.05), mp: lin(5, 0.5) }, extras: ['int', 'spi', 'mp', 'mdef', 'dodge'] },
  ring:    { slot: 'charm',  noun: 'Ring',   base: { crit: lin(0.01, 0.0002), luk: lin(1, 0.05) },    extras: ['luk', 'crit', 'str', 'int', 'agi'] },
  amulet:  { slot: 'charm',  noun: 'Amulet', base: { dodge: lin(0.01, 0.0002), hp: lin(4, 0.8) },    extras: ['vit', 'dodge', 'spi', 'hp', 'mdef'] },
};
// One extra line per rarity step (Uncommon 1 ... Mythic 5), in the kind's `extras` order.
const EXTRA = {
  str: lin(1, 0.05), agi: lin(1, 0.05), int: lin(1, 0.05), vit: lin(1, 0.05), spi: lin(1, 0.05), luk: lin(1, 0.05),
  hp: lin(3, 0.5), mp: lin(2, 0.25), def: lin(1, 0.05), mdef: lin(1, 0.05), spd: lin(1, 0.04),
  crit: () => 0.01, dodge: () => 0.01,
};
const CHANCE = new Set(['crit', 'dodge']);

const LABEL = { atk: 'Attack', matk: 'Spell power', def: 'Defense', mdef: 'Ward', hp: 'HP', mp: 'MP', spd: 'Speed',
  crit: 'Critical', dodge: 'Dodge', str: 'STR', agi: 'AGI', int: 'INT', vit: 'VIT', spi: 'SPI', luk: 'LUK' };

function gearStats(tier, kind, rarity) {
  const L = TIER_LEVEL[tier], k = KINDS[kind], r = RARITY[rarity];
  const out = {};
  const add = (key, v) => { out[key] = (out[key] || 0) + v; };
  for (const [key, f] of Object.entries(k.base)) add(key, f(L) * r.mult);
  const steps = Math.min(5, r.index), extraMult = r.index > 5 ? 1.5 : 1;
  for (let i = 0; i < steps; i++) add(k.extras[i], EXTRA[k.extras[i]](L) * extraMult);
  for (const key of Object.keys(out)) out[key] = CHANCE.has(key) ? Math.round(out[key] * 1000) / 1000 : Math.max(1, Math.round(out[key]));
  return out;
}

function describe(stats) {
  return Object.entries(stats).map(([k, v]) => CHANCE.has(k) ? `+${Math.round(v * 1000) / 10}% ${LABEL[k]}` : `+${v} ${LABEL[k]}`).join(', ');
}

const gearId = (tier, kind, rarity) => `g${tier}_${kind}_${rarity}`;

const ITEMS = {};
for (let t = 0; t < TIER_LEVEL.length; t++) {
  for (const [kind, k] of Object.entries(KINDS)) {
    for (const r of RARITIES) {
      if (r.id === 'oneofone') continue;
      const stats = gearStats(t, kind, r.id);
      ITEMS[gearId(t, kind, r.id)] = {
        name: `${TIER_NAME[t]} ${k.noun}`, type: k.slot, kind, tier: t, level: TIER_LEVEL[t], rarity: r.id,
        stats, price: Math.round((10 + 4 * TIER_LEVEL[t]) * r.price),
        desc: `${r.name} · Lv ${TIER_LEVEL[t]} · ${describe(stats)}`,
      };
    }
  }
}

// How likely each rarity is, by who dropped it. Luck (dropMult) raises Rare and up.
const RARITY_WEIGHTS = {
  // Legendary and Mythic are meant to be very rare (Logan, 12-15): Mythic only from bosses,
  // about 1 boss kill in 1,000. One of One is rolled on its own (ONE_OF_ONE_CHANCE).
  normal: [70, 22, 6.5, 1.48, 0.02, 0],
  elite:  [42, 33, 17, 7.2, 0.8, 0],
  boss:   [0, 34, 38, 24.9, 3.03, 0.07],
};
const GEAR_CHANCE = { normal: 0.06, elite: 0.4, boss: 1 };
// Kinds each class leans toward (40% of drops pick from these so you find usable gear).
const CLASS_KINDS = {
  warden: ['blade', 'plate', 'amulet'], duelist: ['blade', 'leather', 'ring'],
  arcanist: ['staff', 'robe', 'ring'], stalker: ['bow', 'leather', 'totem'],
};

// ---------- One of One ----------
// One named item per boss, at that boss's zone tier. ONE_OF_ONE_CHANCE per boss kill
// (Luck doesn't help), and only while nobody has found it yet.
const ONE_OF_ONE_CHANCE = 0.0002; // about 1 boss kill in 5,000
const ONE_OF_ONE_DEFS = {
  mudjaw:          ['blade',   'Tuskbreaker',                  'Carved from the last tusk of Old Mudjaw.'],
  hollowstag:      ['staff',   'Antlerlight',                  'It still glows with marsh-light.'],
  bogwarden:       ['plate',   "The Sentinel's Vigil",         'The drowned watch passes to you.'],
  brinemother:     ['amulet',  "Brinemother's Heart",          'A pearl that beats like a heart.'],
  barnacle:        ['bow',     "The Captain's Last Volley",    'Strung with rope from a sunken mast.'],
  thornmother:     ['totem',   "Thornmother's Cradle",         'Every thorn in the wood bends toward it.'],
  elderroot:       ['plate',   'Elderbark Aegis',              'Bark older than any kingdom.'],
  wormqueen:       ['ring',    'Coil of the Wormqueen',        'It tightens when danger is near.'],
  sunkensovereign: ['staff',   'Scepter of the Drowned Sun',   'Light from a city under the sand.'],
  rimefang:        ['blade',   'Rimefang',                     'Named for the beast it was cut from.'],
  frozenherald:    ['robe',    'Mantle of the Frozen Herald',  'Its hem never thaws.'],
  emberking:       ['leather', "Cinderhide of the Ember King", 'Still warm.'],
};

const tierFor = level => { let t = 0; for (let i = 0; i < TIER_LEVEL.length; i++) if (level >= TIER_LEVEL[i]) t = i; return t; };

function rollRarity(rank, dropMult, rng) {
  const w = RARITY_WEIGHTS[rank].map((v, i) => (i >= 2 ? v * dropMult : v));
  let x = rng() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < w.length; i++) { x -= w[i]; if (x < 0) return RARITIES[i].id; }
  return RARITIES[0].id;
}

// The gear (if any) one defeated monster drops. Returns an item id or null.
function roll(level, rank, cls, dropMult, rng) {
  if (rng() >= Math.min(1, GEAR_CHANCE[rank] * (rank === 'boss' ? 1 : dropMult))) return null;
  const pool = cls && CLASS_KINDS[cls] && rng() < 0.4 ? CLASS_KINDS[cls] : Object.keys(KINDS);
  const kind = pool[Math.floor(rng() * pool.length)];
  return gearId(tierFor(level), kind, rollRarity(rank, dropMult, rng));
}

function oneOfOneItems(zoneTopByBoss) {
  const out = {};
  for (const [boss, [kind, name, flavor]] of Object.entries(ONE_OF_ONE_DEFS)) {
    const t = tierFor(zoneTopByBoss[boss] || 1), stats = gearStats(t, kind, 'oneofone');
    out[`oo_${boss}`] = { name, type: KINDS[kind].slot, kind, tier: t, level: TIER_LEVEL[t], rarity: 'oneofone', unique: true, boss,
      stats, price: Math.round((10 + 4 * TIER_LEVEL[t]) * 400), desc: `One of One · Lv ${TIER_LEVEL[t]} · ${describe(stats)}. ${flavor}` };
  }
  return out;
}

// Who holds each One of One. The server swaps in a database-backed registry (world.js);
// this in-memory one is for tests and tools. claim() returns true only for the first finder.
const memoryRegistry = () => { const m = new Map(); return { isClaimed: id => m.has(id), claim: (id, owner) => (m.has(id) ? false : (m.set(id, owner), true)) }; };
let registry = memoryRegistry();
const setRegistry = r => { registry = r; };

// The One of One a boss kill finds, or null.
function rollOneOfOne(boss, rng) {
  const id = `oo_${boss}`;
  if (!ONE_OF_ONE_DEFS[boss] || rng() >= ONE_OF_ONE_CHANCE || registry.isClaimed(id)) return null;
  return id;
}
const claimOneOfOne = (id, owner) => registry.claim(id, owner);

module.exports = { ONE_OF_ONE_CHANCE, ONE_OF_ONE_DEFS, oneOfOneItems, setRegistry, memoryRegistry, rollOneOfOne, claimOneOfOne, RARITIES, RARITY, TIER_LEVEL, TIER_NAME, KINDS, ITEMS, RARITY_WEIGHTS, GEAR_CHANCE, CLASS_KINDS, gearId, gearStats, tierFor, roll, describe };
