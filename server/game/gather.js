'use strict';
// Gathering jobs, step J2: Mining and Fishing in the 12 hunting zones.
// Each zone has personal spots for you (other players never empty yours). A gather is a
// short minigame (the tap bar for now; `style` lets the client swap in another game later):
// a bar fills over a few seconds and tapping on the bright mark gives a bonus item.
// Missing the mark still gives the normal haul. All results are decided here on the server.

const { ZONE_DEFS } = require('./bestiary');
const { TIER_LEVEL, tierFor } = require('./gear');
const J = require('./jobs');

const GATHER = {
  style: 'tapbar',          // which minigame the client plays (swap later)
  durationMs: 3000,         // how long the bar takes to fill
  earlyMs: 250,             // network slack allowed when the bar finishes
  markWidth: t => Math.max(0.07, 0.16 - 0.01 * t), // the bonus mark shrinks at higher tiers
  spotsPerZone: 3,          // personal spots per zone and job
  usesPerSpot: 3,           // gathers before a spot is empty
  refillMs: 120000,         // an empty spot comes back after 2 minutes
  ambush: 0.08,             // chance a zone monster jumps you after a gather
  relic: 1 / 200,           // the zone's relic, as a rare find
  gem: 0.04,                // Mining only: a gem from the seam
  apprenticeExtra: 0.10,    // job Lv 25+: +1 item on 10% of gathers
  xp: t => 10 + 5 * t,      // job XP per gather at tier t
  markXp: 1.2,              // hitting the mark gives 20% more job XP
  // Until Smithing makes better tools (step J5), any tool works at every tier.
  requireToolTier: true, // tiered pickaxes and rods come from Smiths (step J5)
};

// Which zones have water to fish in (mining works everywhere).
const WATER = new Set(['mossbarrow', 'gloamwood', 'sunkenspire', 'saltmarsh', 'wreckreef', 'sunkenoasis', 'rimepass', 'frostfang']);

const ORE = ['Fen Copper', 'Bog Iron Chunk', 'Brine Silver', 'Thornheart Iron', 'Rootstone', 'Sunbronze', 'Mirage Glass', 'Rime Silver', 'Frostfang Steel', 'Emberglass Ore'];
const GEMS = ['Fen Garnet', 'Bog Amber', 'Brine Aquamarine', 'Thorn Peridot', 'Root Jade', 'Sun Topaz', 'Mirage Opal', 'Rime Sapphire', 'Frost Diamond', 'Emberglass Opal'];
const FISH = ['Reed Minnow', 'Mire Eel', 'Salt Perch', 'Reef Snapper', 'Gloomfin', 'Sand Carp', 'Oasis Koi', 'Rime Trout', 'Frostjaw Pike', 'Ember Eel'];

const oreId = t => `ore_t${t}`, gemId = t => `gem_t${t}`, fishId = t => `fish_t${t}`;
const ITEMS = {
  pickaxe: { name: 'Copper Pickaxe', type: 'tool', tool: 'mining', tier: 0, price: 30, desc: 'Lets a Miner work ore veins.' },
  rod: { name: 'Reed Fishing Rod', type: 'tool', tool: 'fishing', tier: 0, price: 30, desc: 'Lets a Fisher cast at fishing spots.' },
};
for (let t = 0; t < 10; t++) {
  const lv = TIER_LEVEL[t];
  ITEMS[oreId(t)] = { name: ORE[t], type: 'material', tier: t, price: Math.round(4 + lv * 0.7), desc: `Tier ${t + 1} ore for smithing. Only Miners can dig it.` };
  ITEMS[gemId(t)] = { name: GEMS[t], type: 'material', tier: t, rarity: 'uncommon', price: Math.round(30 + lv * 5), desc: `Tier ${t + 1} gem. Smiths set gems to power up gear.` };
  ITEMS[fishId(t)] = { name: FISH[t], type: 'material', tier: t, price: Math.round(3 + lv * 0.6), desc: `Tier ${t + 1} fish, for brewing and companion feed.` };
}

const KIND = { mining: { verb: 'Mine', spot: 'vein', item: oreId }, fishing: { verb: 'Fish', spot: 'fishing spot', item: fishId } };

// The tier of a zone's spots, and the job level it takes.
const zoneTier = zoneId => tierFor(ZONE_DEFS[zoneId].levels[1]);
const jobLevelFor = zoneId => TIER_LEVEL[zoneTier(zoneId)];
const canGatherIn = (kind, zoneId) => !!ZONE_DEFS[zoneId] && (kind === 'mining' || (kind === 'fishing' && WATER.has(zoneId)));

// Table for the client: what each zone offers.
function zoneTable() {
  return Object.fromEntries(Object.keys(ZONE_DEFS).map(z => [z, { tier: zoneTier(z), jobLevel: jobLevelFor(z), mining: true, fishing: WATER.has(z) }]));
}

class GatherError extends Error {}

const bestTool = (ch, kind) => {
  let best = null;
  for (const [id, n] of Object.entries(ch.inventory || {})) {
    const it = ITEMS[id] || require('./smith').ITEMS[id];
    if (n > 0 && it && it.type === 'tool' && it.tool === kind && (!best || it.tier > best.tier)) best = it;
  }
  return best;
};

// Personal spots: ch.spots[`${zone}:${kind}`] = [{ left, refillAt }]. Empty spots refill
// after refillMs (half that from job Lv 50).
function spotsFor(ch, zoneId, kind, now) {
  if (!ch.spots || typeof ch.spots !== 'object') ch.spots = {};
  const key = `${zoneId}:${kind}`;
  let list = ch.spots[key];
  if (!Array.isArray(list) || list.length !== GATHER.spotsPerZone) list = ch.spots[key] = Array.from({ length: GATHER.spotsPerZone }, () => ({ left: GATHER.usesPerSpot, refillAt: 0 }));
  for (const s of list) if (s.left <= 0 && s.refillAt && now >= s.refillAt) { s.left = GATHER.usesPerSpot; s.refillAt = 0; }
  return list;
}
const refillMs = ch => (ch.job && ch.job.level >= 50 ? GATHER.refillMs / 2 : GATHER.refillMs);

// Checks everything and returns the minigame for one gather.
function start(ch, zoneId, now, rng = Math.random) {
  const kind = ch.job && KIND[ch.job.id] ? ch.job.id : null;
  if (!kind) throw new GatherError('Only Miners can mine and only Fishers can fish. Pick a job on your Hero page.');
  if (!ZONE_DEFS[zoneId]) throw new GatherError('Unknown place.');
  if (!canGatherIn(kind, zoneId)) throw new GatherError('There is no water to fish here.');
  if (ch.level < ZONE_DEFS[zoneId].levels[0]) throw new GatherError(`You need level ${ZONE_DEFS[zoneId].levels[0]} to go there.`);
  if (ch.hp <= 0) throw new GatherError('You are too hurt to work. Rest in town first.');
  const tier = zoneTier(zoneId);
  if (ch.job.level < TIER_LEVEL[tier]) throw new GatherError(`These ${KIND[kind].spot}s need ${J.JOBS[kind].name} level ${TIER_LEVEL[tier]}.`);
  const tool = bestTool(ch, kind);
  if (!tool) throw new GatherError(`You need a ${kind === 'mining' ? 'pickaxe' : 'fishing rod'}. The trader sells one.`);
  if (GATHER.requireToolTier && tool.tier < tier) throw new GatherError(`Your ${tool.name} is too weak for these ${KIND[kind].spot}s. A Smith can forge a better one.`);
  const spots = spotsFor(ch, zoneId, kind, now);
  const spot = spots.findIndex(s => s.left > 0);
  if (spot < 0) throw new GatherError(`Every ${KIND[kind].spot} here is empty for now. They come back in ${Math.ceil((Math.min(...spots.map(s => s.refillAt)) - now) / 1000)} seconds.`);
  const w = GATHER.markWidth(tier);
  const a = 0.35 + rng() * (0.9 - 0.35 - w);
  return { zone: zoneId, kind, tier, spot, startedAt: now, style: GATHER.style, durationMs: GATHER.durationMs, mark: [round3(a), round3(a + w)] };
}
const round3 = x => Math.round(x * 1000) / 1000;

// Did the tap land on the mark? `tap` is where the fill was (0..1) when the player tapped.
// A tap can't claim a spot the bar hadn't reached yet when the server got the finish.
function hitMark(session, tap, now) {
  if (typeof tap !== 'number' || !Number.isFinite(tap)) return false;
  const elapsed = (now - session.startedAt) / session.durationMs;
  return tap >= session.mark[0] && tap <= session.mark[1] && tap <= elapsed + 0.05;
}

// Rolls one gather's haul. Returns { items: {id: qty}, xp, finds: [text] }.
function roll(ch, session, hit, rng = Math.random) {
  const { kind, tier, zone } = session;
  const items = {};
  const add = (id, n = 1) => { items[id] = (items[id] || 0) + n; };
  const finds = [];
  const jl = ch.job.level;
  const base = kind === 'mining' ? 1 + (rng() < 0.5 ? 1 : 0) : 1;
  add(KIND[kind].item(tier), base);
  if (hit) add(KIND[kind].item(tier), 1);
  if (jl >= 25 && rng() < GATHER.apprenticeExtra) add(KIND[kind].item(tier), 1);
  if (kind === 'mining' && rng() < GATHER.gem) { add(gemId(tier)); finds.push(`a ${GEMS[tier]}`); }
  const relicChance = GATHER.relic * (jl >= 75 ? 2 : 1);
  const relic = ZONE_DEFS[zone].relic;
  if (relic && rng() < relicChance) { add(relic); finds.push('a rare relic'); }
  const xp = Math.round(GATHER.xp(tier) * (hit ? GATHER.markXp : 1));
  return { items, xp, finds };
}

// Uses up one gather from the spot.
function useSpot(ch, session, now) {
  const s = spotsFor(ch, session.zone, session.kind, now)[session.spot];
  if (!s || s.left <= 0) return;
  s.left -= 1;
  if (s.left <= 0) s.refillAt = now + refillMs(ch);
}

module.exports = { GATHER, WATER, ITEMS, KIND, GatherError, oreId, gemId, fishId, zoneTier, jobLevelFor, canGatherIn, zoneTable,
  bestTool, spotsFor, start, hitMark, roll, useSpot };
