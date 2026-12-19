'use strict';
const { cutFee } = require('./fees');
// Smithing, step J5. Only Smiths forge. Three parts:
//  1. Forging: every gear kind at every tier, plus tiered pickaxes and rods. Forged gear rolls
//     a rarity up to Notable (Legendary and up only through Masterwork forging, step J8) and
//     carries "Made by <name>".
//  2. Gem refining (Smith Lv 25+): Rough -> Cut -> Polished -> Flawless -> Radiant. Each step is
//     a tap on a green zone that gets smaller; a miss cracks the gem into shards. Stop anytime.
//     5 shards of a tier fuse back into a Rough gem.
//  3. Gem setting (Smith Lv 50+): +1 to +10. Each step adds 6% to the gear's stats and the gem's
//     own stat. A failed try loses the gem and cracks the gear; the 3rd crack shatters it into
//     forge fragments. A One of One never disappears: it breaks into a broken relic instead
//     (restoring it comes with Masterwork forging, step J8).
//
// Gear that has a maker, gems or cracks gets its own item id: <base>~<maker>~<gems>~<cracks>.
// gems is a list of two-letter codes, gem tier digit + grade letter (e.g. "0c3x" = a Cut tier 1
// gem and a Radiant tier 4 gem). cracks is a digit, or "B" for a broken One of One. These ids
// trade, sell and save like any other item; ITEMS resolves them through dynamicItem().
// All numbers are drafts (Logan approved the odds, grades and stat sheet on 12-19).

const G = require('./gear');
const { TIER_LEVEL } = G;

const SMITH = {
  style: 'tapbar',
  durationMs: 2500,
  earlyMs: 250,
  markWidth: tier => Math.max(0.07, 0.15 - tier * 0.007),
  stations: ['reedhaven', 'port_varrow'], // a forge in every town
  xp: tier => 20 + 2 * TIER_LEVEL[tier],
  // Forged rarity: Common, Uncommon, Rare, Notable (never higher). Each 10 Smithing levels above
  // the recipe's level moves 6 points from Common to the others. Hitting the mark rolls twice
  // and keeps the better one.
  rarityWeights: [62, 27, 9, 2],
  levelShift: 6,
  refineLevel: 25,
  setLevel: 50,
  refineXp: grade => 10 + 12 * grade,
  setXp: step => 15 + 5 * step,
  // gold sinks (step J6, drafts): station fee for tiers 6-10, gem setting fee per try
  stationFeeFromTier: 5,          // tier index 5 = tier 6
  // Economy pass (J9): a flat 5 gold per recipe level (250 at tier 6 ... 450 at tier 10),
  // about a minute of fighting income. The first draft (2% of NPC price) came to 5 gold.
  stationFeePerLevel: 5,
  // about 5 hours of top-level income to take tier 10 gear from +0 to +10 (one try per step)
  setFee: (plus, tier) => Math.round(125 * plus * plus * (1 + 0.2 * tier)), // keep in step with content().setFee
  // forged rarity table from the jobs doc (Common, Uncommon, Rare, Notable)
  rarityTable: { base: [55, 33, 10, 2], skilled: [40, 38, 17, 5], catalyst: [25, 40, 25, 10], grandmaster: [0, 55, 33, 12] },
  catalystLevel: 75,
};
const RELICS = ['bogpearl', 'tidepearl', 'heartseed', 'oasisgem', 'winterheart', 'emberheart'];

// ---------- gems ----------
const GEM_NAMES = ['Fen Garnet', 'Bog Amber', 'Brine Aquamarine', 'Thorn Peridot', 'Root Jade', 'Sun Topaz', 'Mirage Opal', 'Rime Sapphire', 'Frost Diamond', 'Emberglass Opal'];
const GEM_STAT = ['str', 'int', 'agi', 'vit', 'spi', 'crit', 'dodge', 'mdef', 'def', 'luk'];
const GRADES = [
  { id: 'r', name: 'Rough',    mult: 1.00 },
  { id: 'c', name: 'Cut',      mult: 1.25, zone: 0.20 },
  { id: 'p', name: 'Polished', mult: 1.50, zone: 0.12 },
  { id: 'f', name: 'Flawless', mult: 2.00, zone: 0.07 },
  { id: 'x', name: 'Radiant',  mult: 2.50, zone: 0.04, setBonus: 0.05 },
];
const gemItemId = (t, g) => (g === 0 ? `gem_t${t}` : `gem_t${t}_${GRADES[g].id}`);
const shardId = t => `gemshard_t${t}`;
const SHARDS_TO_FUSE = 5;
const parseGem = id => {
  const m = /^gem_t(\d)(?:_([cpfx]))?$/.exec(id || '');
  return m ? { t: Number(m[1]), g: m[2] ? GRADES.findIndex(x => x.id === m[2]) : 0 } : null;
};
// What one set gem adds, by the GEAR's tier (Logan's stat sheet): core stats +1 / +3 / +6 at
// tier 1 / 5 / 10; chances +0.2% to +1.1%. Then x the gem's grade.
function gemBonus(gemTier, grade, gearTier) {
  const stat = GEM_STAT[gemTier], mult = GRADES[grade].mult;
  if (stat === 'crit' || stat === 'dodge') return { [stat]: Math.round((0.002 + 0.001 * gearTier) * mult * 1000) / 1000 };
  return { [stat]: Math.max(1, Math.round((1 + 5 * gearTier / 9) * mult)) };
}
const LABEL = { str: 'STR', int: 'INT', agi: 'AGI', vit: 'VIT', dex: 'DEX', spi: 'SPI', luk: 'LUK', crit: 'Critical', dodge: 'Dodge', mdef: 'Ward', def: 'Defense' };
const bonusText = b => Object.entries(b).map(([k, v]) => (k === 'crit' || k === 'dodge' ? `+${Math.round(v * 1000) / 10}% ${LABEL[k]}` : `+${v} ${LABEL[k]}`)).join(', ');

const SET_ODDS = [0.95, 0.90, 0.80, 0.70, 0.60, 0.50, 0.40, 0.30, 0.20, 0.10]; // to reach +1 ... +10
const STEP_BOOST = 0.06;
const MAX_CRACKS = 3;
const SHATTER_FRAGMENTS = { common: 1, uncommon: 2, rare: 3, notable: 5, legendary: 8, mythic: 12 };

const LENS_BONUS = 0.10;
const ITEMS = {
  // hidden recipes (step J6): learned only from recipe scrolls that elites and bosses drop
  smithpolish: { name: "Smith's Polish", type: 'material', price: 600, desc: 'A Smith uses it at the forge to mend one crack in a piece of gear.' },
  gemlens: { name: 'Gem Lens', type: 'material', price: 900, desc: 'A Smith can use one when setting a gem: +10 points to the chance.' },
  fragment: { name: 'Legendary Fragment', type: 'material', rarity: 'legendary', price: 40, desc: 'From elites, bosses, shattered gear and salvaged Notable gear. Legendary Masterwork forging needs 40.' },
};
for (let t = 0; t < 10; t++) {
  for (let g = 1; g < GRADES.length; g++) {
    const b = gemBonus(t, g, 9);
    ITEMS[gemItemId(t, g)] = { name: `${GRADES[g].name} ${GEM_NAMES[t]}`, type: 'material', tier: t, gem: true, grade: g, rarity: ['uncommon', 'rare', 'notable', 'legendary', 'mythic'][g],
      price: Math.round((30 + TIER_LEVEL[t] * 5) * [1, 2, 4, 9, 20][g]), desc: `${GRADES[g].name} gem: adds ${LABEL[GEM_STAT[t]]} when set (x${GRADES[g].mult}; up to ${bonusText(b)} on tier 10 gear).${GRADES[g].setBonus ? ' +5 points to the setting chance.' : ''}` };
  }
  ITEMS[shardId(t)] = { name: `${GEM_NAMES[t]} Shard`, type: 'material', tier: t, price: Math.round((30 + TIER_LEVEL[t] * 5) / 4), desc: `${SHARDS_TO_FUSE} shards fuse into a Rough ${GEM_NAMES[t]} at a forge.` };
}

// ---------- tools ----------
const ORE_NAMES = ['Copper', 'Bog Iron', 'Brine Silver', 'Thornheart', 'Rootstone', 'Sunbronze', 'Mirage Glass', 'Rime Silver', 'Frostfang', 'Emberglass'];
for (let t = 1; t < 10; t++) {
  ITEMS[`pickaxe_t${t}`] = { name: `${ORE_NAMES[t]} Pickaxe`, type: 'tool', tool: 'mining', tier: t, price: Math.round(30 + TIER_LEVEL[t] * 6), desc: `Works tier ${t + 1} veins and below.` };
  ITEMS[`rod_t${t}`] = { name: `${ORE_NAMES[t]} Fishing Rod`, type: 'tool', tool: 'fishing', tier: t, price: Math.round(30 + TIER_LEVEL[t] * 6), desc: `Works tier ${t + 1} fishing spots and below.` };
}

// ---------- recipes ----------
// One monster material per tier (from that tier's zones) next to the tier's ore.
const TIER_MAT = ['hide', 'brinescale', 'coralshard', 'thornbranch', 'sporedust', 'scarabshell', 'dunesilk', 'frostpelt', 'rimecrystal', 'obsidian'];
const KIND_NEEDS = {
  blade: { ore: 4, mat: 1 }, plate: { ore: 5, mat: 1 },
  bow: { ore: 1, mat: 3 }, staff: { ore: 1, mat: 3 }, totem: { ore: 1, mat: 3 }, leather: { ore: 1, mat: 3 }, robe: { ore: 1, mat: 3 },
  ring: { ore: 2, mat: 1, gem: 1 }, amulet: { ore: 2, mat: 1, gem: 1 },
};
const RECIPES = {};
for (let t = 0; t < 10; t++) {
  for (const [kind, n] of Object.entries(KIND_NEEDS)) {
    const needs = { [`ore_t${t}`]: n.ore, [TIER_MAT[t]]: n.mat };
    if (n.gem) needs[`gem_t${t}`] = n.gem;
    RECIPES[`${kind}_t${t}`] = { level: TIER_LEVEL[t], tier: t, kind, needs };
  }
  if (t > 0) for (const tool of ['pickaxe', 'rod']) RECIPES[`${tool}_t${t}`] = { level: TIER_LEVEL[t], tier: t, tool, makes: `${tool}_t${t}`, needs: { [`ore_t${t}`]: 3, [TIER_MAT[t]]: 1 } };
}

// Hidden recipes: they show up in nobody's list until a scroll for them has been found.
RECIPES.polish = { level: 40, tier: 4, makes: 'smithpolish', hidden: true, needs: { ore_t4: 2, ambersap: 2, gemshard_t4: 1 } };
RECIPES.gemlens = { level: 60, tier: 6, makes: 'gemlens', hidden: true, needs: { ore_t6: 2, sunglass: 2, gem_t6: 1 } };

class SmithError extends Error {}

const isSmith = ch => !!(ch.job && ch.job.id === 'smithing');
const atForge = ch => !!(ch.pos && SMITH.stations.includes(ch.pos.map));
const r3 = x => Math.round(x * 1000) / 1000;

function mustSmith(ch, level = 1, what = 'do that') {
  if (!isSmith(ch)) throw new SmithError('Only Smiths can use a forge. Pick a job on your Hero page.');
  if (!atForge(ch)) throw new SmithError('You need a forge. There is one in every town.');
  if (ch.job.level < level) throw new SmithError(`You need Smithing level ${level} to ${what}.`);
}
function haveAll(ch, needs) {
  for (const [id, n] of Object.entries(needs)) if ((ch.inventory[id] || 0) < n) throw new SmithError('You are missing materials.');
}
function game(width, rng, now, extra) {
  const a = 0.35 + rng() * (0.92 - 0.35 - width);
  return { ...extra, startedAt: now, style: SMITH.style, durationMs: SMITH.durationMs, mark: [r3(a), r3(a + width)] };
}

// ---------- dynamic gear ids ----------
const SEP = '~';
function parse(id) {
  const [base, maker = '', gemStr = '', crack = ''] = String(id).split(SEP);
  const gems = [];
  for (let i = 0; i + 1 < gemStr.length; i += 2) gems.push({ t: Number(gemStr[i]), g: GRADES.findIndex(x => x.id === gemStr[i + 1]) });
  return { base, maker, gems, cracks: crack === 'B' ? MAX_CRACKS : Number(crack) || 0, broken: crack === 'B' };
}
function compose({ base, maker = '', gems = [], cracks = 0, broken = false }) {
  if (!maker && !gems.length && !cracks && !broken) return base;
  return [base, maker, gems.map(x => `${x.t}${GRADES[x.g].id}`).join(''), broken ? 'B' : String(cracks || '')].join(SEP).replace(/~+$/, '');
}
const isGear = it => !!(it && ['weapon', 'armor', 'charm'].includes(it.type) && it.stats);

// Builds the item a dynamic id stands for, from the base item table. Cached.
const cache = new Map();
function dynamicItem(table, id) {
  if (cache.has(id)) return cache.get(id);
  const p = parse(id), base = table[p.base];
  let out;
  if (isGear(base) && /^([A-Za-z][A-Za-z0-9_]{2,15})?$/.test(p.maker) && p.gems.every(x => x.t >= 0 && x.t <= 9 && x.g >= 0) && p.gems.length <= 10 && p.cracks <= MAX_CRACKS && compose(p) === id) {
    const steps = p.gems.length;
    const stats = {};
    for (const [k, v] of Object.entries(base.stats)) stats[k] = (k === 'crit' || k === 'dodge') ? r3(v * (1 + STEP_BOOST * steps)) : Math.round(v * (1 + STEP_BOOST * steps));
    for (const gm of p.gems) for (const [k, v] of Object.entries(gemBonus(gm.t, gm.g, base.tier))) stats[k] = (k === 'crit' || k === 'dodge') ? r3((stats[k] || 0) + v) : (stats[k] || 0) + v;
    const name = `${base.name}${steps ? ` +${steps}` : ''}${p.broken ? ' (broken)' : ''}`;
    const bits = [p.maker ? `Made by ${p.maker}` : null, steps ? `${steps} ${steps === 1 ? 'gem' : 'gems'}: ${p.gems.map(x => GRADES[x.g].name + ' ' + GEM_NAMES[x.t]).join(', ')}` : null, p.cracks && !p.broken ? `${p.cracks} ${p.cracks === 1 ? 'crack' : 'cracks'}` : null].filter(Boolean);
    out = { ...base, name, stats: p.broken ? {} : stats, baseId: p.base, maker: p.maker || null, plus: steps, cracks: p.cracks, broken: p.broken,
      type: p.broken ? 'relic' : base.type, price: Math.round(base.price * (1 + 0.5 * steps)),
      desc: p.broken ? `A broken One of One. A Grandmaster Smith (level 100) can restore it at the forge. ${base.desc}` : `${base.desc.split(' · ').slice(0, 2).join(' · ')} · ${G.describe(stats)}${bits.length ? ' · ' + bits.join(' · ') : ''}` };
  }
  if (out) cache.set(id, out); // junk ids from clients aren't kept
  return out;
}

// ---------- 1. forging ----------
function startForge(ch, recipeId, now, rng = Math.random, catalyst = null) {
  const r = RECIPES[recipeId];
  if (!r) throw new SmithError('Unknown recipe.');
  mustSmith(ch, r.level, 'forge that');
  if (r.hidden && !(ch.recipes || []).includes(recipeId)) throw new SmithError("You haven't learned that recipe.");
  haveAll(ch, r.needs);
  if (catalyst) {
    if (r.tool || !r.kind) throw new SmithError('Catalysts only help with gear.');
    if (ch.job.level < SMITH.catalystLevel) throw new SmithError(`Relic catalysts need Smithing level ${SMITH.catalystLevel}.`);
    if (!RELICS.includes(catalyst) || !(ch.inventory[catalyst] > 0)) throw new SmithError('You need a relic to use as a catalyst.');
  }
  const fee = cutFee(ch, stationFee(r)); // clan Workshop discount
  if (ch.gold < fee) throw new SmithError(`The forge fee for this tier is ${fee} gold.`);
  return game(SMITH.markWidth(r.tier), rng, now, { recipe: recipeId, catalyst: catalyst || null, fee });
}
// Smith Lv 100 never makes Common. An Expert (75+) can add a relic as a catalyst. A Smith 9+
// levels above the recipe, or Apprentice (25+), rolls on the skilled table.
function rarityWeights(ch, r, catalyst) {
  const T = SMITH.rarityTable, L = ch.job.level;
  if (L >= 100) return T.grandmaster;
  if (catalyst) return T.catalyst;
  if (L - r.level >= 9 || L >= 25) return T.skilled;
  return T.base;
}
function rollRarity(ch, r, rng, catalyst) {
  const w = rarityWeights(ch, r, catalyst);
  let x = rng() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < w.length; i++) { x -= w[i]; if (x < 0) return i; }
  return w.findIndex(v => v > 0);
}
function stationFee(r) {
  if (r.tier < SMITH.stationFeeFromTier) return 0;
  return Math.round(SMITH.stationFeePerLevel * r.level);
}
function finishForge(ch, session, hit, removeItem, rng = Math.random) {
  const r = RECIPES[session.recipe];
  haveAll(ch, r.needs);
  const cat = session.catalyst && (ch.inventory[session.catalyst] || 0) > 0 ? session.catalyst : null;
  const fee = cutFee(ch, stationFee(r)); // clan Workshop discount
  if (ch.gold < fee) throw new SmithError(`The forge fee for this tier is ${fee} gold.`);
  for (const [id, n] of Object.entries(r.needs)) removeItem(ch, id, n);
  if (cat) removeItem(ch, cat, 1);
  ch.gold -= fee;
  let item;
  if (r.makes) item = r.makes;
  else {
    let ri = rollRarity(ch, r, rng, cat);
    if (hit) ri = Math.max(ri, rollRarity(ch, r, rng, cat));
    item = compose({ base: G.gearId(r.tier, r.kind, G.RARITIES[ri].id), maker: ch.name });
  }
  return { item, xp: SMITH.xp(r.tier), fee, catalyst: cat };
}

// ---------- 2. gem refining ----------
function startRefine(ch, gemId, now, rng = Math.random) {
  mustSmith(ch, SMITH.refineLevel, 'refine gems');
  const gm = parseGem(gemId);
  if (!gm) throw new SmithError('That is not a gem.');
  if (gm.g >= GRADES.length - 1) throw new SmithError('That gem is already Radiant.');
  if (!(ch.inventory[gemId] > 0)) throw new SmithError('You have no such gem.');
  return game(GRADES[gm.g + 1].zone, rng, now, { gem: gemId, refine: true, grade: gm.g + 1 });
}
function finishRefine(ch, session, hit, addItem, removeItem, rng = Math.random) {
  const gm = parseGem(session.gem);
  if (!(ch.inventory[session.gem] > 0)) throw new SmithError('You have no such gem.');
  removeItem(ch, session.gem, 1);
  if (hit) {
    const next = gemItemId(gm.t, gm.g + 1);
    addItem(ch, next, 1);
    return { hit: true, item: next, xp: SMITH.refineXp(gm.g + 1) };
  }
  const shards = 2 + (rng() < 0.5 ? 1 : 0);
  addItem(ch, shardId(gm.t), shards);
  return { hit: false, shards, item: shardId(gm.t), xp: Math.round(SMITH.refineXp(gm.g + 1) / 3) };
}
function fuseShards(ch, tier, addItem, removeItem) {
  mustSmith(ch, SMITH.refineLevel, 'fuse shards');
  const id = shardId(Number(tier));
  if (!ITEMS[id]) throw new SmithError('Unknown shard.');
  if ((ch.inventory[id] || 0) < SHARDS_TO_FUSE) throw new SmithError(`You need ${SHARDS_TO_FUSE} shards.`);
  removeItem(ch, id, SHARDS_TO_FUSE);
  addItem(ch, gemItemId(Number(tier), 0), 1);
  return gemItemId(Number(tier), 0);
}

// ---------- 3. gem setting ----------
function setChance(steps, grade) { return Math.min(1, SET_ODDS[steps] + (GRADES[grade].setBonus || 0)); }
function setGem(ch, itemId, gemId, table, addItem, removeItem, rng = Math.random, opts = {}) {
  mustSmith(ch, SMITH.setLevel, 'set gems');
  const it = table[itemId];
  if (!isGear(it) || it.broken) throw new SmithError('Gems go into gear.');
  if (!(ch.inventory[itemId] > 0)) throw new SmithError('Put the gear in your bag first.');
  const gm = parseGem(gemId);
  if (!gm || !(ch.inventory[gemId] > 0)) throw new SmithError('You have no such gem.');
  const p = parse(itemId);
  if (p.gems.length >= SET_ODDS.length) throw new SmithError('That gear is at +10 already.');
  const fee = SMITH.setFee(p.gems.length + 1, it.tier || 0);
  if (ch.gold < fee) throw new SmithError(`Setting a gem at +${p.gems.length + 1} costs ${fee} gold.`);
  const lens = opts.lens && (ch.inventory.gemlens || 0) > 0;
  const chance = Math.min(1, setChance(p.gems.length, gm.g) + (lens ? LENS_BONUS : 0));
  ch.gold -= fee;
  if (lens) removeItem(ch, 'gemlens', 1);
  removeItem(ch, gemId, 1);
  removeItem(ch, itemId, 1);
  if (rng() < chance) {
    p.gems.push({ t: gm.t, g: gm.g });
    const next = compose(p);
    addItem(ch, next, 1);
    return { ok: true, item: next, plus: p.gems.length, chance, fee, lens, xp: SMITH.setXp(p.gems.length) };
  }
  p.cracks += 1;
  const xp = Math.round(SMITH.setXp(p.gems.length + 1) / 2);
  const paid = { fee, lens };
  if (p.cracks < MAX_CRACKS) { const next = compose(p); addItem(ch, next, 1); return { ok: false, item: next, cracks: p.cracks, chance, xp, ...paid }; }
  if (it.unique) { const next = compose({ ...p, cracks: 0, broken: true }); addItem(ch, next, 1); return { ok: false, broken: true, item: next, chance, xp, ...paid }; }
  const n = SHATTER_FRAGMENTS[it.rarity] || 1;
  addItem(ch, 'fragment', n);
  return { ok: false, shattered: true, fragments: n, chance, xp, ...paid };
}

// Smith's Polish: mend one crack (Smith Lv 40+, a hidden recipe makes the polish).
function mendCrack(ch, itemId, table, addItem, removeItem) {
  mustSmith(ch, 40, 'mend cracks');
  const it = table[itemId];
  if (!isGear(it) || it.broken) throw new SmithError('Only cracked gear can be mended.');
  if (!(ch.inventory[itemId] > 0)) throw new SmithError('Put the gear in your bag first.');
  const p = parse(itemId);
  if (!p.cracks) throw new SmithError('That gear has no cracks.');
  if (!(ch.inventory.smithpolish > 0)) throw new SmithError("You need a Smith's Polish.");
  removeItem(ch, 'smithpolish', 1);
  removeItem(ch, itemId, 1);
  p.cracks -= 1;
  const next = compose(p);
  addItem(ch, next, 1);
  return next;
}

function content() {
  return {
    recipes: Object.entries(RECIPES).map(([id, r]) => ({ id, level: r.level, tier: r.tier, kind: r.kind || null, makes: r.makes || G.gearId(r.tier, r.kind, 'common'), needs: r.needs, hidden: !!r.hidden, fee: stationFee(r) })),
    relics: RELICS, catalystLevel: SMITH.catalystLevel, lensBonus: LENS_BONUS, setFee: { base: 125, perTier: 0.2 },
    stations: SMITH.stations, refineLevel: SMITH.refineLevel, setLevel: SMITH.setLevel,
    grades: GRADES.map(g => ({ name: g.name, zone: g.zone || null })), setOdds: SET_ODDS, maxCracks: MAX_CRACKS, shardsToFuse: SHARDS_TO_FUSE,
  };
}

module.exports = { SMITH, GRADES, GEM_STAT, GEM_NAMES, SET_ODDS, MAX_CRACKS, ITEMS, RECIPES, SmithError, isSmith, atForge, parse, compose, parseGem, gemItemId, shardId, gemBonus, setChance, dynamicItem,
  startForge, finishForge, startRefine, finishRefine, fuseShards, setGem, mendCrack, stationFee, RELICS, content };
