'use strict';
// Gathering jobs, step J2: Mining and Fishing in the 12 hunting zones.
// Each zone has personal spots for you (other players never empty yours). A gather is a
// short minigame (Logan picked these on 2026-12-19):
//   Mining  'strike': three cracks glow on the rock one after another; click each before it
//           fades. All three = bonus ore. A rare gold crack is how you find a gem.
//   Fishing 'reel':   wait for the bite, hook it (Space or click), then hold to raise the
//           green zone and let go to drop it, keeping the fish inside. A good catch = bonus fish.
//   Quick mode 'tapbar' (either job): the old bar with a bright mark, for bulk work; its bonus
//           is smaller than a well-played full game.
// A miss always still gives the normal haul. All results are decided here on the server: the
// client only reports clicks and key presses, and the server replays them.

const { ZONE_DEFS } = require('./bestiary');
const { TIER_LEVEL, tierFor } = require('./gear');
const J = require('./jobs');

const GATHER = {
  style: 'tapbar',          // quick mode (and the fallback)
  styles: { mining: 'strike', fishing: 'reel' }, // the full game for each job
  durationMs: 3000,         // how long the quick-mode bar takes to fill
  earlyMs: 250,             // network slack allowed when the bar finishes
  markWidth: t => Math.max(0.07, 0.16 - 0.01 * t), // the bonus mark shrinks at higher tiers
  spotsPerZone: 3,          // personal spots per zone and job
  usesPerSpot: 3,           // gathers before a spot is empty
  refillMs: 120000,         // an empty spot comes back after 2 minutes
  ambush: 0.08,             // chance a zone monster jumps you after a gather
  relic: 1 / 200,           // the zone's relic, as a rare find
  gem: 0.03,                // Mining quick mode only: a gem from the seam
  // Sweet spot strike (Mining)
  strike: {
    count: 3,                                     // cracks per vein
    firstMs: 600, gapMs: 1500,                    // when each crack glows
    lifeMs: t => Math.max(550, 1000 - 45 * t),    // how long a crack glows (shorter at higher tiers)
    radius: t => Math.max(0.055, 0.1 - 0.005 * t), // crack size, as a share of the rock's width
    goldCrack: 0.06,                              // chance one crack is gold: hit it for a gem
    slackMs: 150, slackR: 1.2,                    // network and aim slack
    bonus: [0, 0, 1, 2],                          // extra ore for 0..3 cracks hit
  },
  // Tension reel (Fishing)
  reel: {
    biteMs: [1000, 3000],                         // the float dips somewhere in here
    hookMs: 1200,                                 // time to hook after the bite
    reelMs: 4500,                                 // how long the fight lasts once hooked
    zone: t => Math.max(0.17, 0.32 - 0.01 * t),   // height of the green zone (smaller at higher tiers)
    lift: 5, fall: 4,                             // zone speed change per second while held / let go
    stepMs: 20,                                   // replay step (client and server use the same)
    good: 0.55, great: 0.8,                       // share of time the fish stayed in the zone (tuned in sims: a
                                                  // steady player gets +1 fish at most tiers, +2 takes real skill)
    maxPresses: 120,
  },
  fullXp: 0.3,              // a perfect full game gives up to 30% more job XP (quick mode: 20% on the mark)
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
function start(ch, zoneId, now, rng = Math.random, { quick = false } = {}) {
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
  const base = { zone: zoneId, kind, tier, spot, startedAt: now };
  const style = quick ? GATHER.style : GATHER.styles[kind];
  if (style === 'strike') return { ...base, ...strikeGame(tier, rng) };
  if (style === 'reel') return { ...base, ...reelGame(tier, rng) };
  const w = GATHER.markWidth(tier);
  const a = 0.35 + rng() * (0.9 - 0.35 - w);
  return { ...base, style: GATHER.style, durationMs: GATHER.durationMs, mark: [round3(a), round3(a + w)] };
}

// ---- Sweet spot strike ----
function strikeGame(tier, rng) {
  const S = GATHER.strike, life = S.lifeMs(tier), r = round3(S.radius(tier));
  const gold = rng() < S.goldCrack ? Math.floor(rng() * S.count) : -1;
  const cracks = Array.from({ length: S.count }, (_, i) => ({
    x: round3(0.15 + rng() * 0.7), y: round3(0.2 + rng() * 0.6), r,
    at: S.firstMs + i * S.gapMs, life, gold: i === gold,
  }));
  const last = cracks[cracks.length - 1];
  return { style: 'strike', cracks, durationMs: last.at + last.life + 300 };
}
// clicks: [{ i, x, y, t }] (t = ms since start). One click counts per crack.
function strikeHits(session, clicks, now) {
  const S = GATHER.strike, elapsed = now - session.startedAt;
  const hit = new Set();
  for (const c of Array.isArray(clicks) ? clicks.slice(0, 20) : []) {
    if (!c || ![c.i, c.x, c.y, c.t].every(v => typeof v === 'number' && Number.isFinite(v))) continue;
    const k = session.cracks[c.i];
    if (!k || hit.has(c.i)) continue;
    if (c.t < k.at - S.slackMs || c.t > k.at + k.life + S.slackMs || c.t > elapsed + 100) continue;
    if (Math.hypot(c.x - k.x, c.y - k.y) > k.r * S.slackR) continue;
    hit.add(c.i);
  }
  const n = hit.size;
  const gold = session.cracks.some((k, i) => k.gold && hit.has(i));
  return { n, of: session.cracks.length, extra: GATHER.strike.bonus[n] || 0, xpMult: 1 + GATHER.fullXp * n / session.cracks.length, gem: gold };
}

// ---- Tension reel ----
function reelGame(tier, rng) {
  const R = GATHER.reel;
  const biteAt = Math.round(R.biteMs[0] + rng() * (R.biteMs[1] - R.biteMs[0]));
  // the fish swims on two waves; faster and wilder at higher tiers
  const fish = { a1: 0.26, w1: round3(1.0 + 0.05 * tier + rng() * 0.3), p1: round3(rng() * 6.28),
    a2: 0.13, w2: round3(2.2 + 0.1 * tier + rng() * 0.6), p2: round3(rng() * 6.28) };
  return { style: 'reel', biteAt, hookMs: R.hookMs, reelMs: R.reelMs, zoneH: round3(R.zone(tier)), fish, lift: R.lift, fall: R.fall, stepMs: R.stepMs,
    durationMs: biteAt + R.hookMs }; // until it is hooked; a hooked fish runs reelMs past the hook
}
// Where the fish is (0 bottom .. 1 top), `s` seconds into the fight. Same formula in the client.
function fishAt(f, s) {
  return Math.max(0.04, Math.min(0.96, 0.5 + f.a1 * Math.sin(f.w1 * s + f.p1) + f.a2 * Math.sin(f.w2 * s + f.p2)));
}
// Replays the fight from the hold times and returns the share of it the fish spent in the zone.
// presses: [[downMs, upMs], ...] since the start, upMs may be null (held to the end).
function reelScore(g, hook, presses) {
  const end = hook + g.reelMs;
  const held = (Array.isArray(presses) ? presses.slice(0, GATHER.reel.maxPresses) : [])
    .filter(p => Array.isArray(p) && typeof p[0] === 'number' && Number.isFinite(p[0]))
    .map(([a, b]) => [Math.max(hook, a), typeof b === 'number' && Number.isFinite(b) ? Math.min(end, b) : end]);
  let pos = 0.5 - g.zoneH / 2, v = 0, inside = 0, steps = 0;
  const dt = g.stepMs / 1000;
  for (let t = hook; t < end; t += g.stepMs) {
    const down = held.some(([a, b]) => t >= a && t < b);
    v += (down ? g.lift : -g.fall) * dt;
    pos += v * dt;
    if (pos < 0) { pos = 0; v = 0; }
    if (pos > 1 - g.zoneH) { pos = 1 - g.zoneH; v = 0; }
    const f = fishAt(g.fish, (t - hook) / 1000);
    if (f >= pos && f <= pos + g.zoneH) inside += 1;
    steps += 1;
  }
  return steps ? inside / steps : 0;
}
// hook: ms since start when the player struck (null = never). Returns the result and when it ends.
function reelResult(g, hook, presses, now) {
  const R = GATHER.reel, elapsed = now - g.startedAt;
  const hooked = typeof hook === 'number' && Number.isFinite(hook) && hook >= g.biteAt && hook <= g.biteAt + g.hookMs && hook <= elapsed + 100;
  if (!hooked) return { hooked: false, endMs: g.biteAt + g.hookMs, score: 0, extra: 0, xpMult: 1 };
  const score = reelScore(g, hook, presses);
  const extra = score >= R.great ? 2 : score >= R.good ? 1 : 0;
  return { hooked: true, endMs: hook + g.reelMs, score: round3(score), extra, xpMult: 1 + GATHER.fullXp * score };
}

// How long a session runs before it can be finished, given what the client says happened.
function endMs(g, msg = {}) {
  if (g.style === 'reel') {
    const h = msg.hook;
    return typeof h === 'number' && h >= g.biteAt && h <= g.biteAt + g.hookMs ? h + g.reelMs : g.biteAt + g.hookMs;
  }
  return g.durationMs;
}

// Scores a finished session of any style. Returns the bonus for roll() plus what to tell the player.
function score(g, msg, now) {
  if (g.style === 'strike') { const r = strikeHits(g, msg.clicks, now); return { bonus: r, report: { hits: r.n, of: r.of, gold: r.gem, hit: r.n === r.of } }; }
  if (g.style === 'reel') { const r = reelResult(g, msg.hook, msg.presses, now); return { bonus: r, report: { hooked: r.hooked, score: r.score, hit: r.extra > 0 } }; }
  const hit = hitMark(g, msg.tap, now);
  return { bonus: hit, report: { hit, quick: true } };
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
// `bonus`: true/false for quick mode (the mark), or a full game's { extra, xpMult, gem }.
function roll(ch, session, bonus, rng = Math.random) {
  const full = bonus && typeof bonus === 'object';
  const hit = !full && !!bonus;
  const { kind, tier, zone } = session;
  const items = {};
  const add = (id, n = 1) => { items[id] = (items[id] || 0) + n; };
  const finds = [];
  const jl = ch.job.level;
  const base = kind === 'mining' ? 1 + (rng() < 0.5 ? 1 : 0) : 1;
  add(KIND[kind].item(tier), base);
  if (hit) add(KIND[kind].item(tier), 1);
  if (full && bonus.extra) add(KIND[kind].item(tier), bonus.extra);
  if (jl >= 25 && rng() < GATHER.apprenticeExtra) add(KIND[kind].item(tier), 1);
  // gems: the gold crack in the full game, a small random chance in quick mode
  if (kind === 'mining' && (full ? bonus.gem : rng() < GATHER.gem)) { add(gemId(tier)); finds.push(`a ${GEMS[tier]}`); }
  const relicChance = GATHER.relic * (jl >= 75 ? 2 : 1);
  const relic = ZONE_DEFS[zone].relic;
  if (relic && rng() < relicChance) { add(relic); finds.push('a rare relic'); }
  const xp = Math.round(GATHER.xp(tier) * (full ? bonus.xpMult : hit ? GATHER.markXp : 1));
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
  bestTool, spotsFor, start, hitMark, roll, useSpot, strikeGame, reelGame, strikeHits, reelScore, reelResult, fishAt, endMs, score };
