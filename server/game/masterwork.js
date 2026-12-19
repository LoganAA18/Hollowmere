'use strict';
// Masterwork forging, step J8 (Logan approved the numbers on 12-19). The only way a Smith makes
// Legendary, Mythic or One of One gear, and meant to be very hard:
//   Legendary   Smith 75   40 Legendary Fragments, a Legendary scroll for that gear kind,
//                          1 boss trophy, 2 relics, 2,000 gold      1 try a week     50%
//   Mythic      Smith 100  100 Mythic Fragments, a Mythic scroll for that kind,
//                          3 trophies of one boss, 5 relics, 10,000  1 try a week    20%
//   One of One  Smith 100  25 shards of its boss, that item's One of One scroll,
//                          its boss trophy, 25,000 gold             1 try a month    5%,
//                          and only while nobody on the server owns it.
// Every try also needs a Flawless or Radiant gem (any kind), which gives gem refining a top goal.
// The boss trophy picks the tier: gear comes out at the tier of that boss's zone.
// A failed try uses up everything but the scroll, and the forge says how close it came.
// Fragments: Legendary ones drop from elites and bosses and come from salvaging Notable gear
// at the forge; Mythic ones come only from bosses and from salvaging Legendary or Mythic gear.
// Boss shards drop only from their own boss.
// A broken One of One (gem setting) is restored by a Smith 100: 15,000 gold, 10 of its boss's
// shards and its trophy. It always works and comes back at +0 with no cracks.
// Gold: the economy pass (J9) raised the first drafts (2,000 / 10,000 / 25,000, restore 15,000)
// to about 1 / 3 / 8 hours of top-level fighting income (restore 5 hours).

const G = require('./gear');
const B = require('./bestiary');
const SM = require('./smith');

const DAY = 24 * 3600e3;
const MW = {
  ranks: {
    legendary: { name: 'Legendary', level: 75, frag: 'fragment', frags: 40, trophies: 1, relics: 2, gold: 25000, chance: 0.5, every: 7 * DAY, xp: 2000 },
    mythic: { name: 'Mythic', level: 100, frag: 'fragment_m', frags: 100, trophies: 3, relics: 5, gold: 100000, chance: 0.2, every: 7 * DAY, xp: 6000 },
    oneofone: { name: 'One of One', level: 100, shards: 25, trophies: 1, relics: 0, gold: 250000, chance: 0.05, every: 30 * DAY, xp: 15000 },
  },
  gemGrade: 3, // Flawless or better
  // scroll drops per boss kill (Legendary and Mythic scrolls name a random gear kind)
  drops: { legendary: 0.05, mythic: 0.01, oneofone: 0.002 },
  restore: { level: 100, gold: 150000, shards: 10, trophies: 1, xp: 3000 },
  salvage: { notable: ['fragment', 3], legendary: ['fragment_m', 4], mythic: ['fragment_m', 12] },
};

// One of One item -> the boss whose shards, trophy and scroll it needs
const OO_BOSS = { tuskbreaker: 'mudjaw', antlerlight: 'hollowstag', vigil: 'bogwarden', brineheart: 'brinemother', lastvolley: 'barnacle',
  thorncradle: 'thornmother', elderbark: 'elderroot', wormcoil: 'wormqueen', drownedsun: 'sunkensovereign', rimefang: 'rimefang',
  heraldmantle: 'frozenherald', cinderhide: 'emberking' };
const BOSS_OO = Object.fromEntries(Object.entries(OO_BOSS).map(([k, b]) => [b, k]));
const BOSS_LEVEL = {};
for (const z of Object.values(B.ZONE_DEFS)) BOSS_LEVEL[z.boss] = z.levels[1];
const bossTier = boss => G.tierFor(BOSS_LEVEL[boss]);
const trophyId = boss => `${boss}_trophy`;
const shardId = boss => `${boss}_shard`;
const KIND_NAMES = Object.fromEntries(Object.entries(G.KINDS).map(([k, v]) => [k, v.noun]));
const scrollId = (rank, key) => (rank === 'oneofone' ? `scroll_oo_${key}` : `scroll_mw${rank[0]}_${key}`);

const ITEMS = {
  fragment_m: { name: 'Mythic Fragment', type: 'material', rarity: 'mythic', price: 400, desc: 'From bosses, or salvaged from Legendary gear. Mythic Masterwork forging needs 100.' },
};
for (const kind of Object.keys(G.KINDS)) {
  ITEMS[scrollId('legendary', kind)] = { name: `Masterwork Scroll: Legendary ${KIND_NAMES[kind]}`, type: 'mwscroll', mw: 'legendary', kind, rarity: 'legendary', price: 3000,
    desc: `A Smith (level 75+) can try to forge a Legendary ${KIND_NAMES[kind]} with it at the forge. It is kept if the try fails.` };
  ITEMS[scrollId('mythic', kind)] = { name: `Masterwork Scroll: Mythic ${KIND_NAMES[kind]}`, type: 'mwscroll', mw: 'mythic', kind, rarity: 'mythic', price: 15000,
    desc: `A Grandmaster Smith (level 100) can try to forge a Mythic ${KIND_NAMES[kind]} with it. It is kept if the try fails.` };
}
for (const [key, boss] of Object.entries(OO_BOSS)) {
  const name = G.ONE_OF_ONE_DEFS[key][2];
  ITEMS[scrollId('oneofone', key)] = { name: `One of One Scroll: ${name}`, type: 'mwscroll', mw: 'oneofone', oo: key, boss, rarity: 'oneofone', price: 50000,
    desc: `A Grandmaster Smith can try to forge ${name}, while nobody owns it. Needs ${MW.ranks.oneofone.shards} ${B.MONSTER_DEFS[boss].name} shards.` };
}

class MasterworkError extends Error {}
const mustGrandSmith = (ch, level, what) => {
  if (!SM.isSmith(ch)) throw new MasterworkError('Only Smiths can do that.');
  if (!SM.atForge(ch)) throw new MasterworkError('You need a forge. There is one in every town.');
  if (ch.job.level < level) throw new MasterworkError(`${what} needs Smithing level ${level}.`);
};
const have = (ch, id, n = 1) => (ch.inventory[id] || 0) >= n;
const isGoodGem = id => { const g = SM.parseGem(id); return !!(g && g.g >= MW.gemGrade); };

// Relics a try would use: the ones you have most of first.
function pickRelics(ch, n) {
  const out = {};
  const pool = SM.RELICS.map(id => [id, ch.inventory[id] || 0]).sort((a, b) => b[1] - a[1]);
  let left = n;
  for (const [id, have] of pool) { const take = Math.min(have, left); if (take) out[id] = take; left -= take; }
  return left > 0 ? null : out;
}
// Cheapest qualifying gem (lowest tier, then lowest grade) unless one is named.
function pickGem(ch, gem) {
  if (gem) return isGoodGem(gem) && have(ch, gem) ? gem : null;
  const all = Object.keys(ch.inventory).filter(id => ch.inventory[id] > 0 && isGoodGem(id));
  all.sort((a, b) => SM.parseGem(a).t - SM.parseGem(b).t || SM.parseGem(a).g - SM.parseGem(b).g);
  return all[0] || null;
}

const nextTry = (ch, rank) => { const last = (ch.masterwork || {})[rank]; return last == null ? -Infinity : last + MW.ranks[rank].every; };

// Works out everything one try needs. scroll: a mwscroll id. boss: whose trophy sets the tier
// (Legendary/Mythic; a One of One scroll names its boss). Throws if anything is missing.
function plan(ch, scroll, boss, now, gem, isFree = () => true) {
  const sc = ITEMS[scroll];
  if (!sc) throw new MasterworkError('That is not a Masterwork scroll.');
  const R = MW.ranks[sc.mw];
  mustGrandSmith(ch, R.level, `${R.name} Masterwork`);
  if (!have(ch, scroll)) throw new MasterworkError('You need the scroll in your bag.');
  if (now < nextTry(ch, sc.mw)) {
    const d = Math.ceil((nextTry(ch, sc.mw) - now) / DAY);
    throw new MasterworkError(`Your next ${R.name} try is in ${d} ${d === 1 ? 'day' : 'days'}.`);
  }
  const needs = { [scroll]: 1 };
  let makes;
  if (sc.mw === 'oneofone') {
    boss = sc.boss;
    makes = `oo_${sc.oo}`;
    if (!isFree(makes)) throw new MasterworkError('Someone on the server already owns that One of One. Only one copy can ever exist.');
    needs[shardId(boss)] = R.shards;
  } else {
    if (!BOSS_LEVEL[boss]) throw new MasterworkError('Pick a boss trophy: it sets the tier.');
    needs[R.frag] = R.frags;
    makes = G.gearId(bossTier(boss), sc.kind, sc.mw);
  }
  needs[trophyId(boss)] = (needs[trophyId(boss)] || 0) + R.trophies;
  const relics = R.relics ? pickRelics(ch, R.relics) : {};
  if (!relics) throw new MasterworkError(`You need ${R.relics} relics (any kind).`);
  Object.assign(needs, relics);
  const g = pickGem(ch, gem);
  if (!g) throw new MasterworkError('You need a Flawless or Radiant gem (refine one first).');
  needs[g] = (needs[g] || 0) + 1;
  for (const [id, n] of Object.entries(needs)) if (!have(ch, id, n)) throw new MasterworkError('You are missing materials for this Masterwork.');
  if (ch.gold < R.gold) throw new MasterworkError(`A ${R.name} Masterwork costs ${R.gold.toLocaleString('en-US')} gold.`);
  return { rank: sc.mw, scroll, boss, needs, gold: R.gold, chance: R.chance, makes, tier: bossTier(boss) };
}

// One try. Returns { ok, item, oneOfOne, rank, near, xp }. On success the scroll is used up;
// on a fail it is kept. For a One of One the caller awards the item (server-unique).
function attempt(ch, scroll, boss, now, removeItem, rng = Math.random, gem = null, isFree) {
  const p = plan(ch, scroll, boss, now, gem, isFree);
  const R = MW.ranks[p.rank];
  ch.masterwork = { ...(ch.masterwork || {}), [p.rank]: now };
  ch.gold -= p.gold;
  for (const [id, n] of Object.entries(p.needs)) if (id !== scroll) removeItem(ch, id, n);
  const x = rng();
  if (x < p.chance) {
    removeItem(ch, scroll, 1);
    const item = p.rank === 'oneofone' ? p.makes : SM.compose({ base: p.makes, maker: ch.name });
    return { ok: true, item, oneOfOne: p.rank === 'oneofone', rank: p.rank, xp: R.xp };
  }
  // how close it came, without showing odds
  const miss = (x - p.chance) / (1 - p.chance);
  const near = miss < 0.15 ? 'close' : miss < 0.55 ? 'middling' : 'far';
  return { ok: false, rank: p.rank, near, makes: p.makes, xp: Math.round(R.xp / 4) };
}

// Restore a broken One of One (always works). Returns the restored item id.
function restore(ch, itemId, table, addItem, removeItem) {
  const R = MW.restore;
  mustGrandSmith(ch, R.level, 'Restoring a One of One');
  const it = table[itemId];
  if (!it || !it.broken) throw new MasterworkError('Only a broken One of One can be restored.');
  if (!have(ch, itemId)) throw new MasterworkError('Put the broken relic in your bag first.');
  const base = SM.parse(itemId).base;
  const boss = OO_BOSS[base.replace(/^oo_/, '')];
  const needs = { [shardId(boss)]: R.shards, [trophyId(boss)]: R.trophies };
  for (const [id, n] of Object.entries(needs)) if (!have(ch, id, n)) throw new MasterworkError(`Restoring needs ${R.shards} ${B.MONSTER_DEFS[boss].name} shards and its trophy.`);
  if (ch.gold < R.gold) throw new MasterworkError(`Restoring costs ${R.gold.toLocaleString('en-US')} gold.`);
  ch.gold -= R.gold;
  for (const [id, n] of Object.entries(needs)) removeItem(ch, id, n);
  removeItem(ch, itemId, 1);
  addItem(ch, base, 1);
  return { item: base, xp: R.xp };
}

// Break Notable or better gear down into fragments at the forge (any Smith).
function salvage(ch, itemId, table, addItem, removeItem) {
  if (!SM.isSmith(ch)) throw new MasterworkError('Only Smiths can salvage gear.');
  if (!SM.atForge(ch)) throw new MasterworkError('You need a forge. There is one in every town.');
  const it = table[itemId];
  if (!it || !it.stats || it.broken) throw new MasterworkError('Only gear can be salvaged.');
  if (it.unique) throw new MasterworkError('A One of One can never be salvaged.');
  const out = MW.salvage[it.rarity];
  if (!out) throw new MasterworkError('Only Notable, Legendary and Mythic gear gives fragments.');
  if (!have(ch, itemId)) throw new MasterworkError('Put the gear in your bag first.');
  removeItem(ch, itemId, 1);
  addItem(ch, out[0], out[1]);
  return { item: out[0], qty: out[1] };
}

// Masterwork scrolls one defeated boss may drop.
function rollScrolls(bossId, rng) {
  const out = [];
  const kinds = Object.keys(G.KINDS);
  if (rng() < MW.drops.legendary) out.push(scrollId('legendary', kinds[Math.floor(rng() * kinds.length)]));
  if (rng() < MW.drops.mythic) out.push(scrollId('mythic', kinds[Math.floor(rng() * kinds.length)]));
  if (BOSS_OO[bossId] && rng() < MW.drops.oneofone) out.push(scrollId('oneofone', BOSS_OO[bossId]));
  return out;
}

function content() {
  return {
    ranks: MW.ranks, gemGrade: MW.gemGrade, restore: MW.restore, salvage: MW.salvage,
    bosses: Object.keys(BOSS_LEVEL).map(id => ({ id, name: B.MONSTER_DEFS[id].name, tier: bossTier(id), trophy: trophyId(id), shard: shardId(id) })),
    ooBoss: OO_BOSS,
  };
}

module.exports = { MW, OO_BOSS, ITEMS, MasterworkError, plan, attempt, restore, salvage, rollScrolls, scrollId, shardId, trophyId, bossTier, nextTry, content };
