// Mining "sweet spot strike" and Fishing "tension reel" (Logan picked them, 2026-12-19).
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const C = require('../server/game/character');
const Gather = require('../server/game/gather');

function setup(job, rng = () => 0.9) { // 0.9: no random extras, gem, relic or ambush
  const store = DB.open(':memory:');
  const clock = { t: 1_000_000 };
  const world = new World(store, { rng, now: () => clock.t });
  const id = Number(store.q.insertUser.run('u' + job, 's', 'h', Date.now()).lastInsertRowid);
  const inbox = [];
  world.connect(id, m => inbox.push(m));
  const send = m => world.handle(id, m);
  send({ t: 'char.create', name: 'Gx' + job.slice(0, 4), race: 'human' });
  const p = world.online.get(id);
  p.ch.level = 10;
  C.chooseJob(p.ch, job);
  p.ch.inventory.pickaxe = 1; p.ch.inventory.rod = 1;
  const last = t => [...inbox].reverse().find(m => m.t === t);
  return { world, p, clock, send, last };
}

test('mining: the full game is the strike, with 3 cracks one after another', () => {
  const m = setup('mining');
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  const g = m.last('gather').game;
  assert.equal(g.style, 'strike');
  assert.equal(g.cracks.length, 3);
  assert.ok(g.cracks[1].at > g.cracks[0].at + g.cracks[0].life, 'cracks do not overlap');
  assert.equal(g.startedAt, undefined, 'no server-only fields');
  m.send({ t: 'gather.finish', clicks: [] });
  assert.match(m.last('error').message, /Not done yet/);
});

test('mining: hitting all 3 cracks gives 2 bonus ore and more XP; misses still give the haul', () => {
  const m = setup('mining');
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  let g = m.last('gather').game;
  m.clock.t += g.durationMs;
  m.send({ t: 'gather.finish', clicks: [] });
  let d = m.last('gather.done');
  assert.equal(d.hits, 0);
  assert.equal(m.p.ch.inventory.ore_t0, 1);
  const xp0 = m.p.ch.job.xp;
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  g = m.last('gather').game;
  m.clock.t += g.durationMs;
  m.send({ t: 'gather.finish', clicks: g.cracks.map((k, i) => ({ i, x: k.x, y: k.y, t: k.at + 100 })) });
  d = m.last('gather.done');
  assert.equal(d.hits, 3);
  assert.equal(d.hit, true);
  assert.equal(m.p.ch.inventory.ore_t0, 1 + 1 + 2);
  assert.equal(m.p.ch.job.xp - xp0, Math.round(Gather.GATHER.xp(0) * 1.3));
});

test('mining: clicks off the crack, before it glows, after it fades, or twice do not count', () => {
  const g = { startedAt: 0, cracks: [
    { x: 0.5, y: 0.5, r: 0.1, at: 600, life: 1000, gold: false },
    { x: 0.2, y: 0.3, r: 0.1, at: 2100, life: 1000, gold: true },
    { x: 0.8, y: 0.7, r: 0.1, at: 3600, life: 1000, gold: false }] };
  const n = clicks => Gather.strikeHits(g, clicks, 5000).n;
  assert.equal(n([{ i: 0, x: 0.5, y: 0.5, t: 700 }]), 1);
  assert.equal(n([{ i: 0, x: 0.9, y: 0.9, t: 700 }]), 0, 'off target');
  assert.equal(n([{ i: 0, x: 0.5, y: 0.5, t: 100 }]), 0, 'too early');
  assert.equal(n([{ i: 0, x: 0.5, y: 0.5, t: 1900 }]), 0, 'faded');
  assert.equal(n([{ i: 0, x: 0.5, y: 0.5, t: 700 }, { i: 0, x: 0.5, y: 0.5, t: 800 }]), 1, 'once per crack');
  assert.equal(n('junk'), 0);
  assert.equal(Gather.strikeHits(g, [{ i: 0, x: 0.5, y: 0.5, t: 700 }], 300).n, 0, "can't click the future");
  assert.equal(Gather.strikeHits(g, [{ i: 1, x: 0.2, y: 0.3, t: 2200 }], 5000).gem, true, 'gold crack = gem');
});

test('mining: the gold crack gives a gem; quick mode still works as the tap bar', () => {
  const m = setup('mining', () => 0.01); // 0.01: the gold crack shows up (and an ambush)
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  const g = m.last('gather').game;
  const gold = g.cracks.findIndex(k => k.gold);
  assert.ok(gold >= 0);
  m.clock.t += g.durationMs;
  m.send({ t: 'gather.finish', clicks: [{ i: gold, x: g.cracks[gold].x, y: g.cracks[gold].y, t: g.cracks[gold].at + 50 }] });
  assert.equal(m.last('gather.done').gold, true);
  assert.equal(m.p.ch.inventory.gem_t0, 1);
  const q = setup('mining');
  q.send({ t: 'gather.start', zone: 'mossbarrow', quick: true });
  assert.equal(q.last('gather').game.style, 'tapbar');
});

// A player who keeps the zone on the fish: hold while the zone's middle is below the fish.
function goodPresses(g, hook) {
  const presses = [];
  let pos = 0.5 - g.zoneH / 2, v = 0, down = null;
  const dt = g.stepMs / 1000;
  for (let t = hook; t < hook + g.reelMs; t += g.stepMs) {
    const f = Gather.fishAt(g.fish, (t - hook) / 1000);
    // aim a little ahead: hold when the zone is low or falling too fast
    const want = pos + g.zoneH / 2 + v * 0.25 < f;
    if (want && down == null) down = t;
    if (!want && down != null) { presses.push([down, t]); down = null; }
    v += (want ? g.lift : -g.fall) * dt; pos += v * dt;
    if (pos < 0) { pos = 0; v = 0; }
    if (pos > 1 - g.zoneH) { pos = 1 - g.zoneH; v = 0; }
  }
  if (down != null) presses.push([down, null]);
  return presses;
}

test('fishing: hook after the bite, keep the fish in the zone for bonus fish', () => {
  const f = setup('fishing');
  f.send({ t: 'gather.start', zone: 'mossbarrow' });
  let g = f.last('gather').game;
  assert.equal(g.style, 'reel');
  // never hooked: the normal catch once the hook window is over
  f.clock.t += g.biteAt + g.hookMs;
  f.send({ t: 'gather.finish' });
  let d = f.last('gather.done');
  assert.equal(d.hooked, false);
  assert.equal(f.p.ch.inventory.fish_t0, 1);
  // hooked and played well
  f.send({ t: 'gather.start', zone: 'mossbarrow' });
  g = f.last('gather').game;
  const hook = g.biteAt + 200;
  f.clock.t += hook + 1000;
  f.send({ t: 'gather.finish', hook, presses: [] });
  assert.match(f.last('error').message, /Not done yet/, 'a hooked fish fights for the whole reel time');
  f.clock.t += g.reelMs;
  f.send({ t: 'gather.finish', hook, presses: goodPresses(g, hook) });
  d = f.last('gather.done');
  assert.equal(d.hooked, true);
  assert.ok(d.score >= 0.8, `a steady hand keeps the fish in (score ${d.score})`);
  assert.equal(f.p.ch.inventory.fish_t0, 1 + 1 + 2);
});

test('fishing: hooking before the bite or too late does not count; doing nothing scores low', () => {
  const g = { startedAt: 0, biteAt: 2000, hookMs: 1200, reelMs: 4500, zoneH: 0.3, lift: 5, fall: 4, stepMs: 20,
    fish: { a1: 0.26, w1: 1.5, p1: 1, a2: 0.13, w2: 3, p2: 2 } };
  assert.equal(Gather.reelResult(g, 1500, [], 99999).hooked, false, 'before the bite');
  assert.equal(Gather.reelResult(g, 3300, [], 99999).hooked, false, 'too late');
  assert.equal(Gather.reelResult(g, 2100, [], 1000).hooked, false, "can't hook in the future");
  const idle = Gather.reelResult(g, 2100, [], 99999);
  assert.equal(idle.hooked, true);
  assert.ok(idle.score < 0.55, `the zone sinks if you never hold (score ${idle.score})`);
  assert.equal(idle.extra, 0);
  const good = Gather.reelResult(g, 2100, goodPresses(g, 2100), 99999);
  assert.ok(good.score > idle.score + 0.3);
  assert.equal(Math.round(Gather.reelScore(g, 2100, 'junk') * 1000) / 1000, idle.score);
});

test('quick mode gives a smaller bonus than a well-played full game', () => {
  const S = Gather.GATHER;
  assert.ok(S.strike.bonus[3] > 1, 'a perfect strike beats the mark (+1 ore)');
  assert.ok(1 + S.fullXp > S.markXp, 'and gives more XP');
});
