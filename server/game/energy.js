'use strict';
// Energy (Logan 2026-12-19): one shared bar paid by fights and job actions. It refills slowly
// over time, online or not, so the game is paced by days instead of by how long you can sit
// and grind. Vitality sets how big the bar is; Dexterity sets how fast it refills (Logan).
//
// Numbers are a first draft, tuned with tools/balance/energy.js. At 80 fights an hour a fight
// costs 5 and a job action about 1, so an hour of hunting and an hour of mining or brewing
// cost about the same (~400). Base refill is 1 a minute (1,440 a day, about 3.6 hours of
// non-stop action); at Dexterity 150 it is 1.5 a minute (about 5.4 hours).

const ENERGY = {
  baseMax: 500,        // bar size before Vitality
  maxPerVit: 2,        // +2 bar per point of Vitality (Vitality 150: 800)
  perMinute: 1,        // base refill
  regenPerDex: 1 / 300, // +1% refill speed per 3 Dexterity (Dexterity 150: +50%)
  statCap: 150,        // points past this add nothing more to energy (kept at 150 when the stat cap went to 200, so the 4-5 h/day pacing Logan chose holds)
  freeBelow: 10,       // Novices (below level 10) don't use energy while they learn the game
  cost: {
    fight: 5,          // starting a hunt, or a wandering monster on the map
    gather: 1,         // one mining or fishing try
    brew: 1,
    forge: 1,
    refine: 1,
    breed: 10,         // settling a pair in the breeding pen
  },
  inn: { amount: 100, everyMs: 6 * 3600e3 }, // "well rested" bonus for a paid bed, once every 6 hours
  drinkCap: { amount: 300, perMs: 24 * 3600e3 }, // energy from potions, per rolling day
};

const statOf = (ch, k) => Math.max(0, Math.min(ENERGY.statCap, require('./character').baseStats(ch)[k] || 0));
const maxEnergy = ch => Math.round(ENERGY.baseMax + ENERGY.maxPerVit * statOf(ch, 'vit'));
const perMinute = ch => ENERGY.perMinute * (1 + ENERGY.regenPerDex * statOf(ch, 'dex'));
const isFree = ch => ch.level < ENERGY.freeBelow;

// Brings the bar up to date. Older saves without energy start full.
function tick(ch, now) {
  const max = maxEnergy(ch);
  if (typeof ch.energy !== 'number' || typeof ch.energyAt !== 'number') { ch.energy = max; ch.energyAt = now; return ch.energy; }
  if (ch.energy >= max) { ch.energy = Math.max(ch.energy, max); ch.energyAt = now; return ch.energy; }
  const gained = ((now - ch.energyAt) / 60000) * perMinute(ch);
  ch.energy = Math.min(max, ch.energy + gained);
  ch.energyAt = now;
  return ch.energy;
}

const costOf = (ch, action) => (isFree(ch) ? 0 : ENERGY.cost[action] || 0);
const has = (ch, action, now) => tick(ch, now) >= costOf(ch, action);

function need(ch, action, now) {
  const cost = costOf(ch, action);
  if (tick(ch, now) < cost) {
    const mins = Math.ceil((cost - ch.energy) / perMinute(ch));
    throw new EnergyError(`Not enough energy (${Math.floor(ch.energy)}/${cost}). You'll have enough in ${mins} minute${mins === 1 ? '' : 's'}.`);
  }
  return cost;
}

// Pays for an action. Throws EnergyError if the bar is too low.
function spend(ch, action, now) {
  const cost = need(ch, action, now);
  ch.energy -= cost;
  return cost;
}

// Adds energy (never past the bar). Returns how much was really added.
function gain(ch, amount, now) {
  tick(ch, now);
  const before = ch.energy;
  ch.energy = Math.min(maxEnergy(ch), ch.energy + amount);
  return Math.round(ch.energy - before);
}

// A paid night at an inn (or the clan castle) tops you up once every few hours.
function innBonus(ch, now) {
  if (ch.innBonusAt && now - ch.innBonusAt < ENERGY.inn.everyMs) return 0;
  const got = gain(ch, ENERGY.inn.amount, now);
  if (got > 0) ch.innBonusAt = now;
  return got;
}

// Energy potions: capped per rolling day so gold alone can't buy endless grinding.
function drink(ch, amount, now) {
  const log = (ch.energyDrinks || []).filter(d => now - d.at < ENERGY.drinkCap.perMs);
  const used = log.reduce((s, d) => s + d.n, 0);
  const room = ENERGY.drinkCap.amount - used;
  if (room <= 0) throw new EnergyError(`You've had all the energy potions you can stomach today (${ENERGY.drinkCap.amount} a day).`);
  tick(ch, now);
  if (ch.energy >= maxEnergy(ch)) throw new EnergyError('Your energy is already full.');
  const got = gain(ch, Math.min(amount, room), now);
  log.push({ at: now, n: got });
  ch.energyDrinks = log;
  return got;
}

// What the client shows.
function view(ch, now) {
  tick(ch, now);
  const max = maxEnergy(ch), pm = perMinute(ch);
  return {
    now: Math.floor(ch.energy), max, perHour: Math.round(pm * 60),
    fullInMin: ch.energy >= max ? 0 : Math.ceil((max - ch.energy) / pm),
    free: isFree(ch), freeBelow: ENERGY.freeBelow,
    cost: isFree(ch) ? Object.fromEntries(Object.keys(ENERGY.cost).map(k => [k, 0])) : { ...ENERGY.cost },
  };
}

class EnergyError extends Error {}

module.exports = { ENERGY, EnergyError, maxEnergy, perMinute, isFree, tick, costOf, has, need, spend, gain, innBonus, drink, view };
