'use strict';
// Breeder job, step J4. Only Breeders can breed companions and hatch eggs.
// The breeding rules from taming (Lv 25+, bond 5+, same species, 3-day rest, 5 per life)
// stay the same. Breeder level changes the odds, not the rules: more pens, shorter eggs,
// a better baby quality roll, and perks at 25/50/75/100. All numbers are drafts.

const BREEDER = {
  pens: level => 1 + Math.floor(level / 25),          // eggs at once: 1, 2 at 25 ... 5 at 100
  hatchMult: level => 1 - 0.5 * (level - 1) / 99,     // 8 hours at Lv 1, 4 hours at Lv 100
  upBonus: level => 0.10 * (level - 1) / 99,          // +0 to +10% on the "one step better" roll
  perks: {
    odds: 25,        // see the baby quality odds before you breed
    twins: 50,       // 10% of breeds lay 2 eggs (if a pen is free)
    twinChance: 0.10,
    mythic: 75,      // two Legendary parents: 4% Mythic instead of 2%
    mythicChance: 0.04,
    strongBond: 100, // babies hatch at bond 5 instead of 3
    strongBondStart: 5,
  },
  // Breeder XP. Laying an egg and hatching both pay, more for rarer parents and for a
  // species you have never hatched before. Caring for companions also pays: feeding them,
// winning fights with one out, and each level they gain.
  xp: {
    breed: q => 30 + 15 * q,      // q = better parent's quality index (Common 0 ... Mythic 5)
    hatch: q => 40 + 20 * q,      // q = baby's quality index
    firstSpecies: 2,              // x2 hatch XP for a species you have not hatched before
    feed: { beasttreat: 15, feast: 50 },
    // caring for companions (Logan, 12-19): every fight won with a companion out pays Breeder XP
    fightWin: petLevel => 5 + Math.floor(petLevel / 3),
    toughMult: 3,                 // elite and boss fights
    petLevelUp: newLevel => 5 * newLevel, // when a Breeder's companion gains a level

  },
};

class BreedError extends Error {}

const isBreeder = ch => !!(ch.job && ch.job.id === 'breeder');
const level = ch => (isBreeder(ch) ? ch.job.level : 0);
const has = (ch, perk) => level(ch) >= BREEDER.perks[perk];

function mustBeBreeder(ch, what) {
  if (!isBreeder(ch)) throw new BreedError(`Only Breeders can ${what}. Hire a Breeder, or make a Breeder character.`);
}

// Odds of the baby's quality, as the roll in character.js uses them, for a Breeder at their level.
function qualityOdds(ch, T, qa, qb) {
  const order = T.qualities.map(q => q.id);
  const ia = order.indexOf(qa), ib = order.indexOf(qb);
  const hi = Math.max(ia, ib), lo = Math.min(ia, ib);
  const out = {};
  const add = (q, p) => { if (p > 0) out[q] = (out[q] || 0) + p; };
  if (order[hi] === 'legendary' && order[lo] === 'legendary') {
    const m = has(ch, 'mythic') ? BREEDER.perks.mythicChance : T.breed.mythicFromLegendary;
    add('mythic', m); add('legendary', 1 - m);
    return out;
  }
  const up = T.breed.up + BREEDER.upBonus(level(ch) || 1);
  const same = Math.min(T.breed.same, 1 - up);
  add(order[Math.min(hi + 1, order.indexOf('legendary'))], up);
  add(order[hi], same);
  add(order[lo], 1 - up - same);
  return out;
}

function pickFromOdds(odds, rng) {
  let r = rng();
  const entries = Object.entries(odds);
  for (const [q, p] of entries) { if (r < p) return q; r -= p; }
  return entries[entries.length - 1][0];
}

function breedXp(T, a, b) {
  const order = T.qualities.map(q => q.id);
  return BREEDER.xp.breed(Math.max(order.indexOf(a.quality), order.indexOf(b.quality), 0));
}

function hatchXp(ch, T, egg) {
  const order = T.qualities.map(q => q.id);
  const base = BREEDER.xp.hatch(Math.max(0, order.indexOf(egg.quality)));
  const seen = (ch.bredSpecies || []).includes(egg.id);
  return seen ? base : base * BREEDER.xp.firstSpecies;
}

function view(ch, T) {
  if (!isBreeder(ch)) return null;
  const L = ch.job.level;
  return {
    pens: BREEDER.pens(L),
    hatchHours: Math.round(T.breed.hatchMs * BREEDER.hatchMult(L) / 3600e3 * 10) / 10,
    seeOdds: has(ch, 'odds'),
    perks: Object.entries({ odds: 'See the baby quality odds', twins: '10% chance of twin eggs', mythic: 'Two Legendaries: 4% Mythic', strongBond: 'Babies hatch at bond 5' })
      .map(([k, name]) => ({ name, level: BREEDER.perks[k], have: L >= BREEDER.perks[k] })),
    species: (ch.bredSpecies || []).length,
  };
}

module.exports = { BREEDER, BreedError, isBreeder, level, has, mustBeBreeder, qualityOdds, pickFromOdds, breedXp, hatchXp, view };
