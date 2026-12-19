'use strict';
// Recipe scrolls, step J6. Some recipes are hidden: they appear in nobody's recipe list until
// someone on the server finds a scroll for one (then everyone sees it exists, greyed out), and
// only a player of the right job who reads the scroll can use it. Scrolls drop from elites
// and bosses and can be traded or sold like any item. All chances are drafts.

const BR = require('./brew');
const SM = require('./smith');

const SCROLL = {
  dropChance: { elite: 0.03, boss: 0.15 },
  levelReach: 10, // a monster drops scrolls for recipes up to its level + this
};

const HIDDEN = [
  ...Object.entries(BR.RECIPES).filter(([, r]) => r.hidden).map(([id, r]) => ({ id, job: 'brewing', level: r.level, makes: r.makes, name: BR.ITEMS[r.makes].name })),
  ...Object.entries(SM.RECIPES).filter(([, r]) => r.hidden).map(([id, r]) => ({ id, job: 'smithing', level: r.level, makes: r.makes, name: SM.ITEMS[r.makes].name })),
];
const scrollId = recipe => `scroll_${recipe}`;
const JOB_NOUN = { brewing: 'Brewer', smithing: 'Smith' };

const ITEMS = {};
for (const h of HIDDEN) {
  ITEMS[scrollId(h.id)] = { name: `Recipe Scroll: ${h.name}`, type: 'scroll', recipe: h.id, job: h.job, level: h.level, rarity: 'notable',
    price: 200 + 20 * h.level, desc: `A ${JOB_NOUN[h.job]} who reads it learns to make ${h.name} (${JOB_NOUN[h.job]} level ${h.level}). Hidden recipe.` };
}

// The scroll (if any) one defeated monster drops.
function roll(rank, level, rng) {
  const chance = SCROLL.dropChance[rank];
  if (!chance || rng() >= chance) return null;
  let pool = HIDDEN.filter(h => h.level <= level + SCROLL.levelReach);
  if (!pool.length) pool = [HIDDEN.reduce((a, b) => (b.level < a.level ? b : a))];
  return scrollId(pool[Math.floor(rng() * pool.length)].id);
}

class ScrollError extends Error {}

function learn(ch, id) {
  const it = ITEMS[id];
  if (!it) throw new ScrollError('That is not a recipe scroll.');
  if (!(ch.inventory[id] > 0)) throw new ScrollError('You have no such scroll.');
  if (!ch.job || ch.job.id !== it.job) throw new ScrollError(`Only a ${JOB_NOUN[it.job]} can learn this. You could sell it to one.`);
  ch.recipes = ch.recipes || [];
  if (ch.recipes.includes(it.recipe)) throw new ScrollError('You already know that recipe.');
  ch.recipes.push(it.recipe);
  return it;
}

module.exports = { SCROLL, HIDDEN, ITEMS, scrollId, roll, learn, ScrollError };
