'use strict';
// Bounties (Logan, 2026-12-20: "random bounties to offer a little gold if they choose and small
// xp or items for rewards"). Each character sees a few random bounties a day on their Quests
// page. Taking one is optional; progress only counts after you take it. Rewards are small on
// purpose: a little gold, a little XP and sometimes a useful item. The board rerolls each day
// (server time) and the picks are fixed for that day, so logging out doesn't reroll them.

const D = require('./data');
const B = require('./bestiary');
const C = require('./character');

const RULES = {
  perDay: 3,
  killCount: [6, 10],        // how many kills a bounty asks for
  gatherCount: [5, 8],       // how many catches or mining hauls
  goldShare: 0.5,            // gold reward = this × the gold those kills would drop on average
  xpShare: 0.4,              // XP reward = this × the XP those kills would give
  itemChance: 0.4,           // chance a bounty also gives an item
  items: [['tonic', 2], ['ether', 2], ['beasttreat', 1]],
};

const dayOf = now => new Date(now).toISOString().slice(0, 10);

// A small seeded random generator so a character's board is the same all day.
function seeded(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
const pickW = (rng, list) => { const tot = list.reduce((a, [, w]) => a + w, 0); let r = rng() * tot; for (const [v, w] of list) { r -= w; if (r <= 0) return v; } return list[list.length - 1][0]; };
const between = (rng, [a, b]) => a + Math.floor(rng() * (b - a + 1));

// Zones that suit a level: open to you, and not far below it.
function zonesFor(level) {
  const all = Object.entries(D.ZONES).filter(([, z]) => z.levels[0] <= level);
  const fit = all.filter(([, z]) => z.levels[1] >= level - 4);
  return (fit.length ? fit : all.slice(-1)).map(([id]) => id);
}

function reward(level, count, rng) {
  const [g0, g1] = B.GOLD_AT(level);
  const r = {
    gold: Math.max(5, Math.round((g0 + g1) / 2 * count * RULES.goldShare)),
    xp: Math.max(5, Math.round(B.XP_AT(level) * count * RULES.xpShare)),
  };
  if (rng() < RULES.itemChance) { const [item, qty] = RULES.items[Math.floor(rng() * RULES.items.length)]; if (D.ITEMS[item]) r.item = { item, qty }; }
  return r;
}

function makeBoard(ch, now) {
  const day = dayOf(now), rng = seeded(`${ch.name}|${day}`);
  const zones = zonesFor(ch.level), offers = [];
  const gatherKind = ch.job === 'mining' || ch.job === 'fishing' ? ch.job : null;
  for (let i = 0; i < RULES.perDay; i++) {
    const id = `${day}-${i}`;
    const zone = zones[Math.floor(rng() * zones.length)], z = D.ZONES[zone];
    let b;
    if (i === RULES.perDay - 1 && gatherKind) {
      const count = between(rng, RULES.gatherCount);
      b = { id, kind: 'gather', job: gatherKind, count, zone: null, text: gatherKind === 'mining' ? `Mine ${count} times` : `Land ${count} catches` };
    } else if (rng() < 0.6) {
      const mon = pickW(rng, z.monsters);
      const count = between(rng, RULES.killCount);
      b = { id, kind: 'kill', monster: mon, zone, count, text: `Defeat ${count} ${D.MONSTERS[mon].name}${count > 1 ? 's' : ''} in ${z.name}` };
    } else {
      const count = between(rng, RULES.killCount) + 2;
      b = { id, kind: 'zone', zone, count, text: `Defeat ${count} monsters in ${z.name}` };
    }
    b.reward = reward(Math.min(ch.level, z.levels[1]), b.count, rng);
    offers.push(b);
  }
  return { day, offers, taken: {}, claimed: [] };
}

// The character's board for today, rebuilt when the day changes (unclaimed bounties expire).
function board(ch, now) {
  if (!ch.bounties || ch.bounties.day !== dayOf(now)) ch.bounties = makeBoard(ch, now);
  return ch.bounties;
}

function find(ch, id, now) {
  const bd = board(ch, now), b = bd.offers.find(o => o.id === id);
  if (!b) throw new C.GameError('That bounty is gone. The board changes each day.');
  return { bd, b };
}

function take(ch, id, now) {
  const { bd, b } = find(ch, String(id), now);
  if (bd.claimed.includes(b.id)) throw new C.GameError('You already finished that bounty today.');
  if (bd.taken[b.id] != null) throw new C.GameError('You already have that bounty.');
  bd.taken[b.id] = 0;
  return `Bounty taken: ${b.text}.`;
}

function drop(ch, id, now) {
  const { bd, b } = find(ch, String(id), now);
  delete bd.taken[b.id];
}

function claim(ch, id, now) {
  const { bd, b } = find(ch, String(id), now);
  if (bd.taken[b.id] == null) throw new C.GameError('Take the bounty first.');
  if (bd.taken[b.id] < b.count) throw new C.GameError('Not done yet.');
  const r = b.reward, lines = [];
  if (r.item && !C.addItem(ch, r.item.item, r.item.qty)) throw new C.GameError('Your bag is full. Make room for the reward first.');
  delete bd.taken[b.id]; bd.claimed.push(b.id);
  ch.gold += r.gold;
  lines.push(`Bounty done: +${r.gold} gold, +${r.xp} XP${r.item ? `, ${r.item.qty} × ${D.ITEMS[r.item.item].name}` : ''}.`);
  lines.push(...C.gainXp(ch, r.xp));
  return lines;
}

// After a won fight: count the foes that match taken bounties. Returns news lines.
function victory(ch, defeated, now) {
  const bd = board(ch, now), news = [];
  for (const b of bd.offers) {
    if (bd.taken[b.id] == null || bd.taken[b.id] >= b.count || b.kind === 'gather') continue;
    const n = (defeated || []).filter(f => f.zone === b.zone && (b.kind === 'zone' || f.id === b.monster)).length;
    if (!n) continue;
    bd.taken[b.id] = Math.min(b.count, bd.taken[b.id] + n);
    if (bd.taken[b.id] === b.count) news.push(`Bounty ready to claim: ${b.text}.`);
  }
  return news;
}

// After a gathering try that brought something home.
function gathered(ch, kind, now) {
  const bd = board(ch, now), news = [];
  for (const b of bd.offers) {
    if (b.kind !== 'gather' || b.job !== kind || bd.taken[b.id] == null || bd.taken[b.id] >= b.count) continue;
    bd.taken[b.id] += 1;
    if (bd.taken[b.id] === b.count) news.push(`Bounty ready to claim: ${b.text}.`);
  }
  return news;
}

// What the client shows.
function view(ch, now) {
  const bd = board(ch, now);
  const next = new Date(dayOf(now) + 'T00:00:00Z').getTime() + 86_400_000;
  return {
    resetsAt: next,
    list: bd.offers.map(b => ({
      id: b.id, text: b.text, count: b.count, kind: b.kind,
      reward: { ...b.reward, itemName: b.reward.item ? D.ITEMS[b.reward.item.item].name : null },
      taken: bd.taken[b.id] != null, have: bd.taken[b.id] || 0, claimed: bd.claimed.includes(b.id),
    })),
  };
}

module.exports = { RULES, board, take, drop, claim, victory, gathered, view, dayOf };
