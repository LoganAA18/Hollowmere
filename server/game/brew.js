'use strict';
const { cutFee } = require('./fees');
// Brewing, step J3. Only Brewers brew, at a cauldron in a town (Reedhaven or Port Varrow).
// Recipes unlock by Brewing level and use fish from Fishers plus monster materials.
// Each brew is one short minigame (the same swappable tap bar as gathering): hitting the
// bright mark makes one extra potion. Brewed items never roll rarity.
// Buff elixirs last a number of fights, one elixir at a time.

const BREW = {
  style: 'tapbar',
  durationMs: 2500,
  earlyMs: 250,
  markWidth: level => Math.max(0.07, 0.16 - level * 0.0009),
  stations: ['reedhaven', 'port_varrow'], // town maps with a cauldron
  xp: level => 12 + 3 * level,            // job XP per brew, by recipe level
  stationFeeFrom: 50,                     // recipes of this level and up pay a cauldron fee (step J6)
  stationFeePerLevel: 5,                  // economy pass (J9): 5 gold per recipe level, per brew
};
const stationFee = r => (r.level >= BREW.stationFeeFrom ? Math.round(BREW.stationFeePerLevel * r.level) : 0);

// New brewed items. Marsh Tonic, Glow Draught, Bait Lure, Beast Treat and the Unwinding
// Draught already exist in data.js; brewers can make them too.
const ITEMS = {
  brinetonic:   { name: 'Brine Tonic', type: 'consumable', heal: 80, price: 30, desc: 'Restores 80 HP.' },
  tidedraught:  { name: 'Tide Draught', type: 'consumable', mana: 40, price: 40, desc: 'Restores 40 MP.' },
  grandtonic:   { name: 'Grand Tonic', type: 'consumable', heal: 250, price: 90, desc: 'Restores 250 HP.' },
  deepdraught:  { name: 'Deep Draught', type: 'consumable', mana: 100, price: 110, desc: 'Restores 100 MP.' },
  embertonic:   { name: 'Ember Tonic', type: 'consumable', heal: 600, price: 220, desc: 'Restores 600 HP.' },
  // Energy potions (energy.js): Brewer-only, and you can drink at most 300 energy's worth a day.
  vigordraught: { name: 'Vigor Draught', type: 'consumable', energy: 100, price: 60, desc: 'Restores 100 energy. Up to 300 energy a day from potions.' },
  vigorbrew:    { name: 'Hearty Vigor Brew', type: 'consumable', energy: 250, price: 200, desc: 'Restores 250 energy. Up to 300 energy a day from potions.' },
  // Tame morsels: Brewer-only (never sold by NPCs). Toss one at a monster in a fight for a
  // small tame bonus. Only the best morsel counts per monster; they stack with lures and skills.
  morsel_wild:   { name: 'Wild Morsel', type: 'consumable', morsel: 0.03, price: 30, desc: 'Toss it at a monster in a fight: a small boost to your tame chance (+3%). Only your best morsel counts.' },
  morsel_savory: { name: 'Savory Morsel', type: 'consumable', morsel: 0.05, price: 90, desc: 'Toss it at a monster in a fight: a boost to your tame chance (+5%). Only your best morsel counts.' },
  morsel_prime:  { name: 'Prime Morsel', type: 'consumable', morsel: 0.08, price: 250, desc: 'Toss it at a monster in a fight: a good boost to your tame chance (+8%). Only your best morsel counts.' },
  feast:        { name: 'Companion Feast', type: 'consumable', treat: 15, petXp: 150, price: 120, desc: 'Feed it to a companion outside a fight: a big bond boost and some companion XP.' },
  elixir_might: { name: 'Elixir of Might', type: 'consumable', elixir: { atk: 0.10, matk: 0.10 }, fights: 10, price: 150, desc: '+10% Attack and Spell power for 10 fights.' },
  elixir_guard: { name: 'Elixir of the Bulwark', type: 'consumable', elixir: { def: 0.10, mdef: 0.10 }, fights: 10, price: 150, desc: '+10% Defense and Ward for 10 fights.' },
  elixir_swift: { name: 'Elixir of Swiftness', type: 'consumable', elixir: { spd: 0.10 }, fights: 10, price: 170, desc: '+10% Speed for 10 fights.' },
  elixir_fortune: { name: 'Elixir of Fortune', type: 'consumable', elixir: { dropMult: 0.20 }, fights: 10, price: 400, desc: '+20% to item drop chances for 10 fights.' },
  // hidden recipes (step J6): learned only from recipe scrolls
  elixir_insight: { name: 'Elixir of Insight', type: 'consumable', elixir: { xpMult: 0.15 }, fights: 10, price: 500, desc: '+15% XP from fights for 10 fights.' },
  elixir_hoard: { name: "Elixir of the Hoard", type: 'consumable', elixir: { goldMult: 0.25 }, fights: 10, price: 650, desc: '+25% gold from fights for 10 fights.' },
  elixir_titan: { name: "Titan's Elixir", type: 'consumable', elixir: { atk: 0.20, matk: 0.20 }, fights: 10, price: 900, desc: '+20% Attack and Spell power for 10 fights.' },
};

// id: { level, makes, yield, needs: { item: qty } }
const RECIPES = {
  tonic:          { level: 1,  makes: 'tonic',          yield: 2, needs: { fish_t0: 1, reed: 1 } },
  ether:          { level: 1,  makes: 'ether',          yield: 2, needs: { fish_t0: 1, shard: 1 } },
  lure:           { level: 5,  makes: 'lure',           yield: 1, needs: { fish_t0: 2, hide: 1 } },
  beasttreat:     { level: 5,  makes: 'beasttreat',     yield: 2, needs: { fish_t0: 2, fang: 1 } },
  morsel_wild:    { level: 8,  makes: 'morsel_wild',    yield: 2, needs: { fish_t1: 1, hide: 1 } },
  brinetonic:     { level: 10, makes: 'brinetonic',     yield: 2, needs: { fish_t1: 1, brinescale: 1 } },
  tidedraught:    { level: 10, makes: 'tidedraught',    yield: 2, needs: { fish_t1: 1, coralshard: 1 } },
  vigordraught:   { level: 15, makes: 'vigordraught',   yield: 1, needs: { fish_t1: 2, reed: 1 } },
  feast:          { level: 15, makes: 'feast',          yield: 1, needs: { fish_t1: 3, driftwood: 1 } },
  elixir_might:   { level: 20, makes: 'elixir_might',   yield: 1, needs: { fish_t2: 1, thornbranch: 1, ambersap: 1 } },
  elixir_guard:   { level: 25, makes: 'elixir_guard',   yield: 1, needs: { fish_t2: 1, coralshard: 1, ambersap: 1 } },
  elixir_swift:   { level: 30, makes: 'elixir_swift',   yield: 1, needs: { fish_t3: 1, sporedust: 1, ambersap: 1 } },
  morsel_savory:  { level: 35, makes: 'morsel_savory',  yield: 2, needs: { fish_t3: 1, sporedust: 1 } },
  vigorbrew:      { level: 45, makes: 'vigorbrew',      yield: 1, needs: { fish_t4: 2, ambersap: 1 } },
  grandtonic:     { level: 40, makes: 'grandtonic',     yield: 2, needs: { fish_t4: 1, scarabshell: 1, sunglass: 1 } },
  deepdraught:    { level: 40, makes: 'deepdraught',    yield: 2, needs: { fish_t4: 1, dunesilk: 1, sunglass: 1 } },
  elixir_fortune: { level: 50, makes: 'elixir_fortune', yield: 1, needs: { fish_t5: 1, dunesilk: 1, gem_t1: 1 } },
  unwinding:      { level: 60, makes: 'unwinding',      yield: 1, needs: { fish_t6: 1, rimecrystal: 1, wildessence: 3 } },
  morsel_prime:   { level: 65, makes: 'morsel_prime',   yield: 2, needs: { fish_t6: 1, wildessence: 1 } },
  embertonic:     { level: 70, makes: 'embertonic',     yield: 2, needs: { fish_t7: 1, frostpelt: 1, cinderoil: 1 } },
  elixir_insight: { level: 45, makes: 'elixir_insight', yield: 1, hidden: true, needs: { fish_t4: 1, sporedust: 2, wildessence: 1 } },
  elixir_hoard:   { level: 55, makes: 'elixir_hoard',   yield: 1, hidden: true, needs: { fish_t5: 1, scarabshell: 1, gem_t5: 1 } },
  elixir_titan:   { level: 80, makes: 'elixir_titan',   yield: 1, needs: { fish_t8: 1, magmacore: 1, obsidian: 1 } },
};

class BrewError extends Error {}

const atStation = ch => !!(ch.pos && BREW.stations.includes(ch.pos.map));

// Checks everything and returns the minigame for one brew.
function start(ch, recipeId, now, rng = Math.random) {
  if (!ch.job || ch.job.id !== 'brewing') throw new BrewError('Only Brewers can brew. Pick a job on your Hero page.');
  const r = RECIPES[recipeId];
  if (!r) throw new BrewError('Unknown recipe.');
  if (!atStation(ch)) throw new BrewError('You need a cauldron. There is one in every town.');
  if (ch.job.level < r.level) throw new BrewError(`That recipe needs Brewing level ${r.level}.`);
  if (r.hidden && !(ch.recipes || []).includes(recipeId)) throw new BrewError("You haven't learned that recipe.");
  const fee = cutFee(ch, stationFee(r)); // clan Workshop discount
  if (ch.gold < fee) throw new BrewError(`The cauldron fee for this recipe is ${fee} gold.`);
  for (const [id, n] of Object.entries(r.needs)) if ((ch.inventory[id] || 0) < n) throw new BrewError('You are missing ingredients.');
  const w = BREW.markWidth(r.level);
  const a = 0.35 + rng() * (0.9 - 0.35 - w);
  const r3 = x => Math.round(x * 1000) / 1000;
  return { recipe: recipeId, startedAt: now, style: BREW.style, durationMs: BREW.durationMs, mark: [r3(a), r3(a + w)] };
}

// Uses the ingredients and returns what was made: { item, qty, xp }.
function finish(ch, session, hit, removeItem) {
  const r = RECIPES[session.recipe];
  for (const [id, n] of Object.entries(r.needs)) if ((ch.inventory[id] || 0) < n) throw new BrewError('You are missing ingredients.');
  const fee = cutFee(ch, stationFee(r));
  if (ch.gold < fee) throw new BrewError(`The cauldron fee for this recipe is ${fee} gold.`);
  for (const [id, n] of Object.entries(r.needs)) removeItem(ch, id, n);
  ch.gold -= fee;
  return { item: r.makes, qty: r.yield + (hit ? 1 : 0), xp: BREW.xp(r.level), fee };
}

// One elixir at a time. Returns the text to show.
function drinkElixir(ch, id, it) {
  const old = ch.elixir;
  ch.elixir = { id, fights: it.fights };
  return old && old.id !== id ? `You drink the ${it.name}. It washes away your last elixir.` : `You drink the ${it.name}. It lasts ${it.fights} fights.`;
}
// Called when a fight starts: uses up one fight of the elixir.
function tickElixir(ch) {
  if (!ch.elixir) return;
  if (ch.elixir.fights <= 0) { ch.elixir = null; return; }
  ch.elixir.fights -= 1;
}
const elixirMods = (ch, items) => (ch.elixir && ch.elixir.fights >= 0 && items[ch.elixir.id] && items[ch.elixir.id].elixir) || null;

function recipeList() {
  return Object.entries(RECIPES).map(([id, r]) => ({ id, ...r, hidden: !!r.hidden, fee: stationFee(r) }));
}

module.exports = { BREW, ITEMS, RECIPES, BrewError, atStation, start, finish, drinkElixir, tickElixir, elixirMods, recipeList };
