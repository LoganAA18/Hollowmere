const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const C = require('../server/game/character');
const E = require('../server/game/energy');

function setup() {
  let clock = Date.UTC(2027, 0, 4);
  const store = DB.open(':memory:');
  const world = new World(store, { rng: () => 0.99, now: () => clock });
  const mk = (username, name) => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', clock).lastInsertRowid);
    const inbox = [];
    world.connect(id, m => inbox.push(m));
    const pl = { id, inbox, last: t => [...inbox].reverse().find(m => m.t === t), do: m => world.handle(id, m),
      get p() { return world.online.get(id); }, err: () => pl.last('error') && pl.last('error').message };
    pl.do({ t: 'char.create', name, race: 'human' });
    return pl;
  };
  return { world, mk, tick: ms => { clock += ms; }, now: () => clock };
}

test('energy: Vitality grows the bar, Dexterity speeds the refill', () => {
  const ch = C.createCharacter('Ashe', 'human');
  const base = E.maxEnergy(ch), rate = E.perMinute(ch);
  ch.alloc.vit = 100;
  assert.equal(E.maxEnergy(ch), base + 200);
  assert.equal(E.perMinute(ch), rate);
  ch.alloc.dex = 100;
  assert.ok(E.perMinute(ch) > rate * 1.3);
  ch.alloc.vit = 400; // past the cap counts for nothing more
  assert.equal(E.maxEnergy(ch), E.ENERGY.baseMax + E.ENERGY.maxPerVit * E.ENERGY.statCap);
});

test('energy: refills over time and never past the bar', () => {
  const ch = C.createCharacter('Ashe', 'human');
  ch.level = 20;
  E.tick(ch, 0);
  const max = E.maxEnergy(ch);
  assert.equal(ch.energy, max);
  ch.energy = 0;
  E.tick(ch, 60 * 60e3); // an hour later
  assert.ok(Math.abs(ch.energy - 60 * E.perMinute(ch)) < 1e-6);
  E.tick(ch, 100 * 3600e3);
  assert.equal(ch.energy, max);
});

test('energy: novices fight for free, then a hunt costs 5', () => {
  const { mk } = setup();
  const a = mk('alice', 'Alia');
  const full = a.last('state').me.energy;
  assert.equal(full.free, true);
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  assert.equal(a.last('state').me.energy.now, full.now);
  a.p.battle = null;
  a.p.ch.level = 12;
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  assert.equal(a.last('state').me.energy.now, full.now - 5);
});

test('energy: an empty bar stops hunts until it refills', () => {
  const { mk, tick } = setup();
  const a = mk('alice', 'Alia');
  a.p.ch.level = 12;
  a.p.ch.energy = 2;
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  assert.match(a.err(), /Not enough energy \(2\/5\)/);
  assert.equal(a.p.battle, null);
  tick(3 * 60e3 / E.perMinute(a.p.ch) + 1000); // about 3 more energy
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  assert.ok(a.p.battle);
});

test('energy: a paid bed gives a well-rested bonus once every 6 hours', () => {
  const { mk, tick, now } = setup();
  const a = mk('alice', 'Alia');
  a.p.ch.level = 12; a.p.ch.gold = 1000;
  a.p.ch.energy = 0;
  a.p.ch.hp = 1;
  a.do({ t: 'town.rest' });
  assert.match(a.last('toast').message, /\+100 energy/);
  assert.equal(a.last('state').me.energy.now, 100);
  a.p.ch.hp = 1;
  a.do({ t: 'town.rest' });
  assert.equal(a.last('toast').message, 'You wake refreshed.');
  tick(6 * 3600e3);
  a.p.ch.energy = 0; a.p.ch.energyAt = now();
  a.do({ t: 'town.rest' }); // full HP, but the bonus is ready: you may still rest
  assert.match(a.last('toast').message, /\+100 energy/);
});

test('energy: potions are capped at 300 a day', () => {
  const { mk, tick, now } = setup();
  const a = mk('alice', 'Alia');
  a.p.ch.level = 30;
  a.p.ch.energy = 0;
  C.addItem(a.p.ch, 'vigorbrew', 3);
  a.do({ t: 'inv.use', item: 'vigorbrew' });
  assert.equal(a.last('state').me.energy.now, 250);
  a.do({ t: 'inv.use', item: 'vigorbrew' });
  assert.equal(a.last('state').me.energy.now, 300); // only 50 more fit under the daily cap
  a.do({ t: 'inv.use', item: 'vigorbrew' });
  assert.match(a.err(), /300 a day/);
  assert.equal(a.p.ch.inventory.vigorbrew, 1);
  tick(24 * 3600e3);
  a.p.ch.energy = 0; a.p.ch.energyAt = now();
  a.do({ t: 'inv.use', item: 'vigorbrew' });
  assert.equal(a.last('state').me.energy.now, 250);
});

test('energy: old saves start with a full bar', () => {
  const ch = C.createCharacter('Ashe', 'human');
  delete ch.energy; delete ch.energyAt;
  const v = E.view(C.load(JSON.stringify(ch)), 5);
  assert.equal(v.now, v.max);
});
