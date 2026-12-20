const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const C = require('../server/game/character');
const Combat = require('../server/game/combat');
const { createServer } = require('../server/server');
const WebSocket = require('ws');

function seq(...vals) { let i = 0; return () => vals[i++ % vals.length]; }

function setup() {
  const store = DB.open(':memory:');
  const world = new World(store, { rng: () => 0.5 });
  const mk = (username) => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', Date.now()).lastInsertRowid);
    const inbox = [];
    world.connect(id, m => inbox.push(m));
    return { id, inbox, last: t => [...inbox].reverse().find(m => m.t === t), do: m => world.handle(id, m) };
  };
  return { store, world, mk };
}

test('character creation validates and gives starting kit', () => {
  const ch = C.createCharacter('Ashe', 'human');
  assert.equal(ch.level, 1);
  assert.equal(ch.cls, null);
  assert.equal(C.title(ch), 'Novice');
  assert.equal(ch.inventory.tonic, 3);
  assert.equal(ch.hp, C.stats(ch).hp);
  assert.throws(() => C.createCharacter('x', 'human'), C.GameError);
  assert.throws(() => C.createCharacter('Okay', 'gnome'), C.GameError);
});

function levelTo(ch, level) {
  let total = 0; for (let l = ch.level; l < level; l++) total += C.xpForLevel(l);
  return C.gainXp(ch, total);
}

test('every race starts with the same number of bonus points', () => {
  const { RACES } = require('../server/game/data');
  for (const [id, r] of Object.entries(RACES)) {
    assert.equal(Object.values(r.bonus).reduce((a, b) => a + b, 0), 7, id);
  }
});

test('leveling gives 5 stat points per level; points respect the cap', () => {
  const ch = C.createCharacter('Bram', 'orc');
  const log = levelTo(ch, 5);
  assert.equal(ch.level, 5);
  assert.equal(ch.points, 20);
  assert.ok(log.some(l => l.includes('+5 stat points')));
  C.spendPoints(ch, { str: 15, vit: 5 });
  assert.equal(ch.points, 0);
  assert.equal(C.baseStats(ch).str, 5 + 15 + 4);
  assert.throws(() => C.spendPoints(ch, { str: 1 }), /only have 0/);
  ch.points = 500;
  assert.throws(() => C.spendPoints(ch, { str: 200 }), /can only reach 200/);
  C.spendPoints(ch, { str: 180 }); // 5 start + 195 own = 200, allowed (cap raised from 150, Logan Dec 19)
  assert.equal(ch.alloc.str, 195);
});

test('soft cap: points past 100 count for half', () => {
  assert.equal(C.effective(80), 80);
  assert.equal(C.effective(100), 100);
  assert.equal(C.effective(150), 125);
});

test('dodge and crit never pass their limits', () => {
  const ch = C.createCharacter('Swift', 'elf');
  ch.alloc.agi = 145; ch.alloc.luk = 145; ch.level = 100;
  const s = C.stats(ch);
  assert.ok(s.dodge <= 0.40 && s.crit <= 0.50);
});

test('class at Lv10, path at Lv25, evolutions at 50/75/100 with promotion bonuses', () => {
  const ch = C.createCharacter('Ward', 'human');
  levelTo(ch, 9);
  assert.throws(() => C.chooseClass(ch, 'warden'), /level 10/);
  const log10 = levelTo(ch, 10);
  assert.ok(log10.some(l => l.includes('choose a class')));
  const before = C.baseStats(ch);
  C.chooseClass(ch, 'warden');
  assert.equal(C.title(ch), 'Warden Trainee');
  const after = C.baseStats(ch);
  const gained = C.STAT_KEYS.reduce((a, k) => a + after[k] - before[k], 0);
  assert.equal(gained, 5);
  assert.throws(() => C.choosePath(ch, 'guardian'), /level 25/);
  levelTo(ch, 25);
  C.choosePath(ch, 'guardian');
  assert.equal(C.title(ch), 'Bulwark');
  assert.equal(ch.freeReset, true);
  levelTo(ch, 50); assert.equal(C.title(ch), 'Bastion');
  levelTo(ch, 75); assert.equal(C.title(ch), 'Aegis');
  const log = levelTo(ch, 100);
  assert.equal(C.title(ch), 'Last Wall');
  assert.ok(log.some(l => l.includes('Last Wall')));
  const promo = C.promotionBonus(ch);
  assert.equal(C.STAT_KEYS.reduce((a, k) => a + promo[k], 0), 75);
  assert.equal(ch.points, 495);
});

test('race names for path forms (Dwarf Guardian = Stoneguard)', () => {
  const ch = C.createCharacter('Grum', 'dwarf');
  levelTo(ch, 25); C.chooseClass(ch, 'warden'); C.choosePath(ch, 'guardian');
  assert.equal(C.title(ch), 'Stoneguard');
});

test('stat reset: free once after path choice, then needs a draught', () => {
  const ch = C.createCharacter('Rhea', 'fae');
  levelTo(ch, 25); C.chooseClass(ch, 'arcanist'); C.choosePath(ch, 'mender');
  C.spendPoints(ch, { int: 50, spi: 70 });
  assert.equal(C.resetPoints(ch), 'free');
  assert.equal(ch.points, 120);
  C.spendPoints(ch, { spi: 10 });
  assert.throws(() => C.resetPoints(ch), /enough/);
  C.addItem(ch, 'unwinding');
  assert.equal(C.resetPoints(ch), 'item');
  assert.equal(ch.inventory.unwinding, undefined);
});

test('old v0.1 saves load with their class and unspent points', () => {
  const old = { name: 'Oldie', race: 'grimhide', cls: 'duelist', level: 12, xp: 5, gold: 40, hp: 99, mp: 9,
    inventory: {}, equipment: { weapon: null, armor: null }, pets: [], activePet: null, zone: null, wins: 3 };
  const ch = C.load(JSON.stringify(old));
  assert.equal(ch.race, 'orc');
  assert.equal(ch.points, 55);
  assert.equal(C.title(ch), 'Duelist Trainee');
  assert.ok(ch.hp <= C.stats(ch).hp);
});

test('losing a fight costs gold and XP and wakes you at your rest spot', () => {
  const ch = C.createCharacter('Unlucky', 'human');
  ch.gold = 100; ch.xp = 10;
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0);
  ch.hp = 1;
  Combat.act(ch, b, { type: 'attack' }, () => 0.99); // no crit, no dodge; the monster hits back
  assert.equal(b.result, 'defeat');
  assert.equal(ch.gold, 80); // 20% of carried gold (Logan, 2026-12-19)
  assert.equal(ch.xp, 10 - Math.floor(C.xpForLevel(1) * 0.05));
  assert.equal(ch.level, 1);
  assert.equal(ch.hp, C.stats(ch).hp);
  assert.ok(b.log.some(l => l.includes('Wick & Willow')));
});

test('world: stat points, class choice and path choice over the network API', () => {
  const { mk, world } = setup();
  const a = mk('alice');
  a.do({ t: 'char.create', name: 'Alia', race: 'elf' });
  const p = world.online.get(a.id);
  levelTo(p.ch, 10);
  a.do({ t: 'stats.spend', alloc: { agi: 10 } });
  assert.equal(a.last('state').me.alloc.agi, 10);
  assert.equal(a.last('state').me.canChooseClass, true);
  a.do({ t: 'class.choose', cls: 'duelist' });
  assert.equal(a.last('state').me.title, 'Duelist Trainee');
  levelTo(p.ch, 25);
  a.do({ t: 'path.choose', path: 'bladedancer' });
  assert.equal(a.last('state').me.title, 'Leafdancer');
  a.do({ t: 'stats.reset' });
  assert.equal(a.last('state').me.alloc.agi, 0);
});

test('combat: attacking until victory gives xp, gold and loot', () => {
  const ch = C.createCharacter('Cor', 'orc');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  assert.equal(b.foes.length, 1);
  assert.equal(b.foes[0].id, 'sludgepup');
  let guard = 0;
  while (!b.over && guard++ < 50) Combat.act(ch, b, { type: 'attack' }, () => 0.3);
  assert.equal(b.result, 'victory');
  assert.ok(ch.xp > 0 && ch.gold > 25);
  assert.ok(ch.inventory.reed >= 1);
});

test('combat: taming a weakened creature adds a companion', () => {
  const ch = C.createCharacter('Dax', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  b.foes[0].hp = 1;
  Combat.act(ch, b, { type: 'tame' }, () => 0.1);
  assert.equal(b.result, 'tamed');
  assert.equal(ch.pets.length, 1);
  assert.equal(ch.activePet, ch.pets[0].uid);
});

test('combat v2: groups of monsters get letters and all must fall', () => {
  const ch = C.createCharacter('Grp', 'orc');
  ch.alloc.str = 40; C.rest(ch);
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup', 'reedskulk'] });
  assert.deepEqual(b.foes.map(f => f.name), ['Sludgepup A', 'Sludgepup B', 'Reedskulk']);
  let n = 0;
  while (!b.over && n++ < 60) Combat.act(ch, b, { type: 'attack', target: C.stats && b.foes.find(f => f.hp > 0).key }, () => 0.5);
  assert.equal(b.result, 'victory');
  assert.equal(b.defeated.length, 3);
});

test('combat v2: faster foes act before you; turn order is by speed', () => {
  const ch = C.createCharacter('Slow', 'automaton');
  ch.level = 8; C.rest(ch);
  const b = Combat.startBattle(ch, 'sunkenspire', () => 0.5, { foes: ['wispling'] }); // Lv 8 wispling: agi 7 vs your speed ~6.6
  assert.ok(b.log.some(l => l.includes('Wispling hits you') || l.includes('dodge')), b.log.join('\n'));
  assert.ok(b.turn);
  const fast = C.createCharacter('Fast', 'elf');
  fast.alloc.agi = 30; fast.level = 4; C.rest(fast);
  const b2 = Combat.startBattle(fast, 'gloamwood', () => 0.5, { foes: ['wispling'] });
  assert.equal(b2.log.length, 1); // you go first, nothing has happened yet
});

test('combat v2: it must be your turn, and you must know the skill', () => {
  const ch = C.createCharacter('Nov', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  assert.throws(() => Combat.act(ch, b, { type: 'skill', skill: 'rend' }), /know that skill/);
  Combat.act(ch, b, { type: 'skill', skill: 'steady' }, () => 0.5);
  assert.ok(b.log.some(l => l.includes('Steady Strike')));
  b.turn = null;
  assert.throws(() => Combat.act(ch, b, { type: 'attack' }), /not your turn/);
});

test('combat v2: skills unlock by level and path', () => {
  const ch = C.createCharacter('Skl', 'human');
  assert.deepEqual(C.skills(ch), ['steady']);
  C.gainXp(ch, C.xpForLevel(1) + C.xpForLevel(2));
  assert.deepEqual(C.skills(ch), ['steady', 'rally']);
  let total = 0; for (let l = 3; l < 25; l++) total += C.xpForLevel(l);
  const log = C.gainXp(ch, total);
  assert.ok(log.some(l => l.includes('New skill: Patch Up')));
  C.chooseClass(ch, 'duelist');
  assert.deepEqual(C.skills(ch), ['steady', 'patchup', 'rally', 'flurry', 'rend', 'quickstep', 'execution']);
  C.choosePath(ch, 'bloodreaver');
  assert.ok(C.skills(ch).includes('drain'));
});

test('combat v2: bleed and poison hurt each turn; stun skips a turn', () => {
  const ch = C.createCharacter('Efx', 'human');
  ch.level = 25; ch.cls = 'duelist'; ch.alloc.str = 30; C.rest(ch);
  const b = Combat.startBattle(ch, 'sunkenspire', () => 0.5, { foes: ['bogwarden'] });
  if (!b.turn) throw new Error('expected player turn');
  Combat.act(ch, b, { type: 'skill', skill: 'rend' }, () => 0.5);
  assert.ok(b.log.some(l => l.includes('is bleeding')));
  assert.ok(b.log.some(l => l.includes('bleeds for')));
  // stun: shield bash always lands with rng 0.1 (< 0.6)
  const w = C.createCharacter('Stn', 'dwarf');
  w.level = 14; w.cls = 'warden'; w.alloc.vit = 30; C.rest(w);
  const b2 = Combat.startBattle(w, 'mossbarrow', () => 0, { foes: ['mirebeetle'] });
  Combat.act(w, b2, { type: 'skill', skill: 'dwarf_shieldbash' }, () => 0.1); // Dwarf Stonebash
  assert.ok(b2.log.some(l => l.includes('is stunned and can\'t move')), b2.log.join('\n'));
  assert.ok(!b2.log.some(l => l.includes('Mire Beetle hits you')));
});

test('combat v2: area skills hit every foe; heals and drain restore HP', () => {
  const ch = C.createCharacter('Aoe', 'human');
  ch.level = 25; ch.cls = 'arcanist'; ch.path = 'lightbinder'; ch.alloc.int = 60; C.rest(ch);
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup', 'reedskulk', 'mirebeetle'] });
  const before = b.foes.map(f => f.hp);
  Combat.act(ch, b, { type: 'skill', skill: 'starfall' }, () => 0.5);
  b.foes.forEach((f, i) => assert.ok(f.hp < before[i] || f.down, f.name));
  const m = C.createCharacter('Heal', 'human');
  m.level = 18; m.cls = 'arcanist'; C.rest(m); m.hp = 5;
  const b2 = Combat.startBattle(m, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  Combat.act(m, b2, { type: 'skill', skill: 'mend' }, () => 0.5);
  assert.ok(m.hp > 5);
});

test('combat v2: you cannot flee from a boss', () => {
  const ch = C.createCharacter('Run', 'elf');
  ch.level = 9; ch.alloc.agi = 40; C.rest(ch);
  const b = Combat.startBattle(ch, 'sunkenspire', () => 0.5, { foes: ['bogwarden'] });
  Combat.act(ch, b, { type: 'flee' }, () => 0);
  assert.ok(!b.over);
  assert.ok(b.log.some(l => l.includes('no escaping')));
});

test('combat v2: taming one of a group keeps the fight going', () => {
  const ch = C.createCharacter('Tamer', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup', 'reedskulk'] });
  b.foes[0].hp = 1;
  Combat.act(ch, b, { type: 'tame', target: 'f0' }, () => 0.01);
  assert.equal(ch.pets.length, 1);
  assert.equal(b.foes.length, 1);
  assert.equal(b.over, false);
  const v = Combat.view(ch, b);
  assert.equal(v.foes.length, 1);
  assert.ok(Array.isArray(v.next));
});

test('zones are level gated', () => {
  const ch = C.createCharacter('Eli', 'human');
  assert.throws(() => Combat.startBattle(ch, 'sunkenspire'), /level 8/);
});

test('world: create character, chat, shop, equip', () => {
  const { mk } = setup();
  const a = mk('alice');
  a.do({ t: 'char.create', name: 'Alia', race: 'fae', cls: 'arcanist' });
  assert.equal(a.last('state').me.name, 'Alia');
  a.do({ t: 'shop.buy', item: 'wispwand', qty: 1 });
  assert.equal(a.last('error').message, 'Not enough gold.');
  a.do({ t: 'shop.buy', item: 'tonic', qty: 1 });
  assert.equal(a.last('state').me.inventory.tonic, 4);
  a.do({ t: 'chat.send', channel: 'global', text: 'hello <b>all</b>' });
  assert.equal(a.last('chat').message.text, 'hello <b>all</b>'); // client renders as text
});

test('world: cannot shop during a fight', () => {
  const { mk } = setup();
  const a = mk('alice');
  a.do({ t: 'char.create', name: 'Alia', race: 'human', cls: 'warden' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  a.do({ t: 'shop.buy', item: 'tonic' });
  assert.match(a.last('error').message, /fight/);
});

test('world: player market moves items and gold between players', () => {
  const { mk, world } = setup();
  const a = mk('alice'), b = mk('bob');
  a.do({ t: 'char.create', name: 'Alia', race: 'human', cls: 'warden' });
  b.do({ t: 'char.create', name: 'Bren', race: 'dwarf', cls: 'stalker' });
  a.do({ t: 'market.list', item: 'tonic', qty: 2, price: 20 });
  const listing = a.last('market').listings[0];
  assert.equal(listing.seller, 'Alia');
  assert.equal(a.last('state').me.inventory.tonic, 1);
  b.do({ t: 'market.buy', id: listing.id });
  assert.equal(b.last('state').me.inventory.tonic, 5);
  assert.equal(b.last('state').me.gold, 5);
  // 25 start - 10 listing fee (1 day) + 20 - 1 tax (5%)
  assert.equal(a.last('state').me.gold, 34);
  assert.ok(a.inbox.some(m => m.t === 'toast' && m.message.includes('Bren bought')));
  // offline seller still gets paid
  a.do({ t: 'market.list', item: 'tonic', qty: 1, price: 3 });
  const l2 = a.last('market').listings[0];
  world.disconnect(a.id, world.online.get(a.id).send);
  b.do({ t: 'market.buy', id: l2.id });
  const row = world.store.q.charByName.get('Alia');
  assert.equal(JSON.parse(row.data).gold, 27); // 34 - 10 fee + 3 (tax rounds to 0)
});

function clanSetup() {
  let clock = Date.UTC(2027, 0, 4);
  const store = DB.open(':memory:');
  const world = new World(store, { rng: () => 0.5, now: () => clock });
  const players = {};
  const mk = (username, name) => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', clock).lastInsertRowid);
    const inbox = [];
    world.connect(id, m => inbox.push(m));
    const pl = { id, inbox, last: t => [...inbox].reverse().find(m => m.t === t), do: m => world.handle(id, m),
      get p() { return world.online.get(id); }, err: () => pl.last('error') && pl.last('error').message };
    pl.do({ t: 'char.create', name, race: 'human', cls: 'warden' });
    players[name] = pl;
    return pl;
  };
  const found = () => {
    const a = mk('alice', 'Alia'), b = mk('bob', 'Bren'), c = mk('cara', 'Cass'), d = mk('dan', 'Dorn');
    a.p.ch.level = 50; a.p.ch.gold = 1500;
    a.do({ t: 'clan.charter', name: 'Reed Wardens', tag: 'rw' });
    const charter = a.last('clans').charters[0];
    for (const x of [b, c, d]) x.do({ t: 'clan.sign', id: charter.id });
    return { a, b, c, d, clan: a.last('state').clan };
  };
  return { store, world, mk, found, tick: ms => { clock += ms; }, now: () => clock };
}

test('clans: founding needs level 50, a fee and 3 signers', () => {
  const { mk, world } = clanSetup();
  const a = mk('alice', 'Alia'), b = mk('bob', 'Bren'), c = mk('cara', 'Cass'), d = mk('dan', 'Dorn');
  a.p.ch.gold = 5000;
  a.do({ t: 'clan.charter', name: 'Reed Wardens', tag: 'rw' });
  assert.match(a.err(), /level 50/);
  a.p.ch.level = 50;
  a.do({ t: 'clan.charter', name: 'Reed Wardens', tag: 'rw' });
  assert.equal(a.last('state').me.gold, 4000);
  const charter = a.last('clans').charters[0];
  assert.equal(charter.tag, 'RW');
  a.do({ t: 'clan.sign', id: charter.id });
  assert.match(a.err(), /own charter/);
  b.do({ t: 'clan.sign', id: charter.id });
  c.do({ t: 'clan.sign', id: charter.id });
  assert.equal(a.last('state').clan, null);
  d.do({ t: 'clan.sign', id: charter.id });
  const clan = a.last('state').clan;
  assert.equal(clan.name, 'Reed Wardens');
  assert.equal(clan.leader, 'Alia');
  assert.equal(clan.memberCount, 4);
  assert.equal(clan.me.rank, 'leader');
  assert.equal(d.last('state').clan.me.rank, 'member');
  assert.ok(d.last('state').clan.me.bonuses !== undefined);
  assert.equal(world.store.q.listClans.all().length, 1);
});

test('clans: one clan per character, rejoin cooldown, invites and private chat', () => {
  const { mk, found, tick, world } = clanSetup();
  const { a, b, clan } = found();
  const e = mk('erin', 'Edda');
  a.do({ t: 'clan.settings', open: false });
  e.do({ t: 'clan.join', id: clan.id });
  assert.match(e.err(), /invite only/);
  b.do({ t: 'clan.invite', name: 'Edda' });
  assert.match(b.err(), /Officer/);
  a.do({ t: 'clan.invite', name: 'Edda' });
  e.do({ t: 'clan.join', id: clan.id });
  assert.equal(e.last('state').clan.me.rank, 'recruit');
  assert.equal(e.last('state').clan.me.bonuses.active, false);
  e.do({ t: 'clan.join', id: clan.id });
  assert.match(e.err(), /one clan/);
  e.p.lastChat = 0;
  e.do({ t: 'chat.send', channel: 'clan', text: 'secret plan' });
  assert.ok(b.inbox.some(m => m.t === 'chat' && m.message.text === 'secret plan'));
  e.do({ t: 'clan.leave' });
  a.do({ t: 'clan.settings', open: true });
  e.do({ t: 'clan.join', id: clan.id });
  assert.match(e.err(), /14 days/);
  tick(13 * 24 * 3600 * 1000);
  e.do({ t: 'clan.join', id: clan.id });
  assert.match(e.err(), /24 hours/);
  tick(24 * 3600 * 1000 + 1);
  e.do({ t: 'clan.join', id: clan.id });
  assert.equal(e.last('state').clan.name, 'Reed Wardens');
  tick(3 * 24 * 3600 * 1000);
  world.sendState(e.p);
  assert.equal(e.last('state').clan.me.rank, 'member');
});

test('clans: ranks, kicking and leadership', () => {
  const { found } = clanSetup();
  const { a, b, c, d } = found();
  a.do({ t: 'clan.rank', name: 'Bren', rank: 'officer' });
  assert.equal(b.last('state').clan.me.rank, 'officer');
  b.do({ t: 'clan.kick', name: 'Alia' });
  assert.match(b.err(), /below you/);
  b.do({ t: 'clan.kick', name: 'Cass' });
  assert.equal(c.last('state').clan, null);
  assert.ok(c.last('state').me);
  b.do({ t: 'clan.rank', name: 'Dorn', rank: 'officer' });
  assert.match(b.err(), /leader/);
  a.do({ t: 'clan.lead', name: 'Dorn' });
  assert.equal(d.last('state').clan.leader, 'Dorn');
  assert.equal(a.last('state').clan.me.rank, 'officer');
  d.do({ t: 'clan.leave' });
  const leader = a.last('state').clan.leader;
  assert.ok(['Alia', 'Bren'].includes(leader));
});

test('clans: an inactive leader hands over after 14 days', () => {
  const { found, tick, world } = clanSetup();
  const { a, b } = found();
  a.do({ t: 'clan.rank', name: 'Bren', rank: 'officer' });
  world.disconnect(a.id, a.p.send);
  tick(15 * 24 * 3600 * 1000);
  b.do({ t: 'hello' });
  b.do({ t: 'clan.settings', motd: 'Hunt at dusk' });
  const clan = b.last('state').clan;
  assert.equal(clan.leader, 'Bren');
  assert.equal(clan.motd, 'Hunt at dusk');
});

test('clans: donations fund the castle, earn Merit, and wings give bonuses', () => {
  const { found, world } = clanSetup();
  const { a, b, clan } = found();
  b.p.ch.gold = 10000;
  b.do({ t: 'clan.donate', gold: 6000 });
  let st = b.last('state').clan;
  assert.equal(st.treasury.gold, 6000);
  assert.equal(st.me.merit, 600);
  b.p.ch.inventory.reed = 50; b.p.ch.inventory.hide = 70;
  b.do({ t: 'clan.donate', item: 'reed', qty: 50 });
  b.do({ t: 'clan.donate', item: 'hide', qty: 70 });
  b.do({ t: 'clan.donate', item: 'tonic', qty: 1 });
  assert.match(b.err(), /materials/);
  b.do({ t: 'clan.build', target: 'tier' });
  assert.match(b.err(), /Officer/);
  a.do({ t: 'clan.build', target: 'tier' });
  st = a.last('state').clan;
  assert.ok(st.level >= 2, 'donations raise clan level');
  assert.equal(st.tierName, 'Hall');
  assert.equal(st.treasury.gold, 4000);
  a.do({ t: 'clan.build', target: 'training' });
  st = a.last('state').clan;
  assert.equal(st.wings.training, 1);
  assert.equal(st.treasury.gold, 3500);
  a.do({ t: 'clan.build', target: 'training' });
  st = a.last('state').clan;
  assert.equal(st.wings.training, 2);
  a.do({ t: 'clan.build', target: 'training' });
  assert.match(a.err(), /Upgrade the castle/);
  assert.equal(a.last('state').clan.me.bonuses.xp, 0.02); // Training Yard Lv 2: small (perks scale small to mild)
  // shop: Merit buys clan items, which can't go on the market
  b.do({ t: 'clan.shop.buy', item: 'clantonic' });
  assert.equal(b.last('state').me.inventory.clantonic, 1);
  b.do({ t: 'clan.shop.buy', item: 'clanmail' });
  assert.match(b.err(), /Merit Store level 3/);
  b.do({ t: 'market.list', item: 'clantonic', qty: 1, price: 5 });
  assert.match(b.err(), /Clan items/);
  // wins feed clan XP, Merit and the weekly goal, and the training yard adds XP
  const p = a.p;
  p.ch.hp = 9999;
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  let guard = 0;
  while (!p.battle.over && guard++ < 60) a.do({ t: 'fight.act', action: { type: 'attack' } });
  assert.equal(p.battle.result, 'victory');
  assert.ok(p.battle.log.some(l => l.startsWith('Clan bonus')));
  assert.equal(a.last('state').clan.goal.progress, 1);
  assert.ok(clan.id);
});

test('clans: weekly upkeep pauses bonuses until it is paid', () => {
  const { found, tick, world } = clanSetup();
  const { a, b } = found();
  b.p.ch.gold = 100000;
  b.p.ch.inventory.reed = 40; b.p.ch.inventory.hide = 30;
  b.do({ t: 'clan.donate', gold: 3000 });
  b.do({ t: 'clan.donate', item: 'reed', qty: 40 });
  b.do({ t: 'clan.donate', item: 'hide', qty: 30 });
  a.do({ t: 'clan.build', target: 'tier' });
  a.do({ t: 'clan.build', target: 'training' });
  let st = a.last('state').clan;
  assert.equal(st.upkeep, 125);
  assert.equal(st.treasury.gold, 500);
  a.do({ t: 'clan.build', target: 'treasury' });
  assert.match(a.err(), /Wisp Shard/);
  tick(7 * 24 * 3600 * 1000);
  world.sendState(a.p);
  st = a.last('state').clan;
  assert.equal(st.paused, false);
  assert.equal(st.treasury.gold, 375);
  for (let i = 0; i < 4; i++) { tick(7 * 24 * 3600 * 1000); world.sendState(a.p); }
  st = a.last('state').clan;
  assert.equal(st.paused, true);
  assert.equal(st.me.bonuses.active, false);
  b.do({ t: 'clan.donate', gold: 200 });
  st = a.last('state').clan;
  assert.equal(st.paused, false);
});

test('network: two players sign up, see each other, and chat', async () => {
  const app = createServer({ dbFile: ':memory:', mailer: { live: false, send: async () => {} } });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (route, body) => (await fetch(`${base}/api/${route}`, { method: 'POST', body: JSON.stringify(body) })).json();
  const reg = async (u) => {
    const r = await post('register', { username: u, email: `${u}@example.com`, password: 'password123' });
    return (await post('verify', { username: u, code: r.devCode })).token;
  };
  const join = token => new Promise(resolve => {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${token}`);
    const inbox = [];
    const waiters = [];
    ws.on('message', d => { const m = JSON.parse(d); inbox.push(m); waiters.splice(0).forEach(w => w()); });
    const until = pred => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), 2000);
      const check = () => { const m = inbox.find(pred); if (m) { clearTimeout(t); res(m); } else waiters.push(check); };
      check();
    });
    ws.on('open', () => resolve({ ws, inbox, until, send: m => ws.send(JSON.stringify(m)) }));
  });
  try {
    const bad = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ username: 'nobody', password: 'password123' }) });
    assert.equal(bad.status, 401);
    const p1 = await join(await reg('player_one'));
    const p2 = await join(await reg('player_two'));
    p1.send({ t: 'char.create', name: 'Rook', race: 'orc', cls: 'warden' });
    p2.send({ t: 'char.create', name: 'Wren', race: 'fae', cls: 'arcanist' });
    await p1.until(m => m.t === 'online' && m.players.length === 2);
    p2.send({ t: 'chat.send', channel: 'global', text: 'anyone want to hunt?' });
    const got = await p1.until(m => m.t === 'chat' && m.message.name === 'Wren');
    assert.equal(got.message.text, 'anyone want to hunt?');
    p1.send({ t: 'fight.start', zone: 'mossbarrow' });
    const st = await p1.until(m => m.t === 'state' && m.battle);
    assert.ok(st.battle.foes[0].name);
    const page = await fetch(base + '/');
    assert.match(await page.text(), /Hollowmere/);
    const trav = await fetch(base + '/..%2f..%2fpackage.json');
    assert.notEqual(trav.status, 200);
    p1.ws.close(); p2.ws.close();
  } finally {
    app.close();
  }
});

test('all eight races exist and each has a sprite', () => {
  const fs = require('node:fs'), path = require('node:path');
  const { RACES } = require('../server/game/data');
  assert.deepEqual(Object.keys(RACES), ['human', 'elf', 'dwarf', 'orc', 'dragonoid', 'fae', 'revenant', 'automaton']);
  for (const id of Object.keys(RACES)) {
    assert.ok(fs.existsSync(path.join(__dirname, '..', 'client', 'sprites', 'races', `${id}.png`)), `${id} sprite`);
    const ch = C.createCharacter('Tess', id);
    for (const v of Object.values(C.stats(ch))) assert.ok(v > 0);
  }
});

test('saves with old v0.1 race ids still load', () => {
  const as = race => JSON.stringify({ ...C.createCharacter('Tess', 'human'), race });
  assert.equal(C.load(as('grimhide')).race, 'orc');
  assert.equal(C.load(as('cindrel')).race, 'dragonoid');
  assert.equal(C.load(as('fae')).race, 'fae');
});

// ---------- skills v3: race kits and class mechanics ----------
const D = require('../server/game/data');
const { refEncounter } = require('../server/game/reference');
function practice(ch, kind = 'standard', rng = () => 0.5) {
  const units = refEncounter(ch.level, kind).map((m, i) => Combat.foeUnit(m, 'f' + i));
  return Combat.startBattle(ch, 'practice', rng, { units });
}
function hero(race, cls, pathId, level) {
  const ch = C.createCharacter('Kit' + race.slice(0, 3), race);
  ch.level = level; ch.cls = cls; ch.path = pathId || null; ch.alloc.vit = 40; ch.alloc.str = 40; ch.alloc.int = 40;
  C.rest(ch); return ch;
}

test('every race has a signature skill, passive and twist; every class and path has a 4-skill kit', () => {
  for (const [race, k] of Object.entries(D.RACE_KITS)) {
    assert.ok(D.SKILLS[k.signature], race);
    assert.ok(k.passiveText && k.twistText, race);
    for (const [cls, c] of Object.entries(D.CLASSES)) {
      assert.equal(D.classKit(race, cls).length, 4);
      for (const p of Object.keys(c.paths)) assert.equal(D.pathKit(race, p).length, 4);
    }
  }
  for (const [id, sk] of Object.entries(D.SKILLS)) assert.ok(sk.name && sk.desc && sk.mp > 0 && sk.target, id);
});

test('Warden Resolve builds when hit and Retaliate spends it', () => {
  const ch = hero('human', 'warden', null, 22);
  const b = practice(ch);
  b.allies[0].resolve = 4;
  Combat.act(ch, b, { type: 'skill', skill: 'retaliate' }, () => 0.5);
  assert.ok(b.log.some(l => l.includes('4 Resolve')));
  assert.ok(b.allies[0].resolve <= 1); // spent, then maybe one hit taken
});

test('Duelist Combo builds per hit and Execution spends it', () => {
  const ch = hero('human', 'duelist', null, 22);
  const b = practice(ch);
  Combat.act(ch, b, { type: 'skill', skill: 'flurry' }, () => 0.5);
  assert.equal(b.allies[0].combo, 3);
  Combat.act(ch, b, { type: 'skill', skill: 'execution' }, () => 0.5);
  assert.ok(b.log.some(l => l.includes('Combo x3')));
});

test('race twists: Revenant Undying saves you once; Automaton is immune to poison', () => {
  const r = hero('revenant', 'warden', null, 10);
  const b = practice(r);
  b.foes[0].hp = 99999; b.foes[0].maxHp = 99999;
  r.hp = 1;
  Combat.act(r, b, { type: 'attack' }, () => 0.99); // the foe hits back hard
  assert.ok(b.log.some(l => l.includes('Undying')), b.log.join('\n'));
  assert.equal(b.undyingUsed, true);
  const a = hero('automaton', 'warden', null, 10);
  const b2 = practice(a);
  const msgs = [];
  b2.foes[0].st.inflicts = { id: 'poison', turns: 3, chance: 1 };
  Combat.act(a, b2, { type: 'attack' }, () => 0.5);
  assert.ok(!b2.allies[0].effects.some(e => e.id === 'poison'));
  assert.ok(b2.log.some(l => l.includes('plating')));
});

test('Lightbinder Chain Lightning jumps between foes; Beastcaller spirit joins the fight', () => {
  const ch = hero('elf', 'arcanist', 'lightbinder', 50);
  const b = practice(ch, 'group');
  const before = b.foes.map(f => f.hp);
  Combat.act(ch, b, { type: 'skill', skill: 'aurorachain' }, () => 0.5); // Elf version of Chain Lightning
  assert.equal(b.foes.filter((f, i) => f.hp < before[i]).length, 3);
  const s = hero('fae', 'stalker', 'beastcaller', 100);
  const b2 = practice(s);
  Combat.act(s, b2, { type: 'skill', skill: 'fae_spiritwild' }, () => 0.5); // Fae Great Moth
  assert.ok(b2.allies.some(u => u.kind === 'spirit'));
});

test('once-per-fight skills can only be used once', () => {
  const ch = hero('dwarf', 'warden', 'guardian', 100);
  const b = practice(ch);
  Combat.act(ch, b, { type: 'skill', skill: 'dwarf_laststand' }, () => 0.5);
  if (!b.over && b.turn) assert.throws(() => Combat.act(ch, b, { type: 'skill', skill: 'dwarf_laststand' }, () => 0.5), /once per fight/);
});

test('balance simulator runs and every Lv 50 focused setup beats a standard practice foe', () => {
  const S = require('../tools/balance/sim');
  for (const cls of Object.keys(D.CLASSES)) for (const p of Object.keys(D.CLASSES[cls].paths)) {
    assert.ok(S.fight('human', cls, p, 50, 'standard', 7).won, p);
  }
});

test('armor penetration lowers the defense a hit has to beat', () => {
  const C = require('../server/game/character');
  const D = require('../server/game/data');
  const rng = () => 0.5; // no spread
  assert.strictEqual(C.armorHit(100, 60, rng), 40);            // power - defense
  assert.strictEqual(C.armorHit(50, 60, rng), 5);              // graze: 10% of power
  assert.strictEqual(C.armorHit(100, 60, rng, 0.5), 70);       // half the defense ignored
  assert.strictEqual(C.armorHit(100, 60, rng, 0.5, 0.5), 40);  // toughness cancels pen
  assert.strictEqual(C.armorHit(100, 100, rng, 2), Math.round(100 - 100 * (1 - D.ARMOR.maxPen))); // pen is capped
  assert.strictEqual(C.skillPen({ hits: 3 }), 0.2);
  assert.strictEqual(C.skillPen({ hits: 9 }), D.ARMOR.multiHitMax);
  assert.strictEqual(C.skillPen({ pierce: 0.25, hits: 5 }), 0.25);
});

test('skills have cooldowns and big hitters unlock on round 3', () => {
  const D = require('../server/game/data');
  const ch = require('../tools/balance/sim').makeChar('human', 'stalker', 'deadeye', 100);
  const b = practice(ch, 'challenge');
  // round 1: Heartseeker is a big hitter
  assert.throws(() => Combat.act(ch, b, { type: 'skill', skill: 'heartseeker' }, () => 0.5), /from round 3/);
  Combat.act(ch, b, { type: 'skill', skill: 'pinshot' }, () => 0.5);        // cd 1
  assert.ok(!b.over && b.turn);
  assert.throws(() => Combat.act(ch, b, { type: 'skill', skill: 'pinshot' }, () => 0.5), /ready in 1 turn/);
  Combat.act(ch, b, { type: 'attack' }, () => 0.5);
  assert.ok(!b.over && b.turn, 'the challenge foe should still be standing on round 3');
  assert.equal(b.round, 3);
  Combat.act(ch, b, { type: 'skill', skill: 'heartseeker' }, () => 0.5);    // now allowed
  assert.equal(b.readyAt.heartseeker, 3 + D.SKILLS.heartseeker.cd + 1);
  // every skill has a cooldown number
  for (const sk of Object.values(D.SKILLS)) assert.equal(typeof sk.cd, 'number', sk.name);
});

test('Bloodreaver passive: hits can start bleeds and bleeds heal you', () => {
  const ch = require('../tools/balance/sim').makeChar('human', 'duelist', 'bloodreaver', 50);
  const b = practice(ch, 'challenge', () => 0.2);  // low rolls: the 25% bleed chance hits
  ch.hp = 100;
  Combat.act(ch, b, { type: 'attack' }, () => 0.2);
  assert.ok(b.log.some(l => /is bleeding/.test(l)), 'a plain hit should start a bleed');
  assert.ok(b.log.some(l => /Crimson Thirst: you recover/.test(l)) || b.over, 'the bleed tick should heal');
  assert.ok(C.selfView(ch).pathPassive.name === 'Crimson Thirst');
});

test('every race has its own full kit, built from the same slots', () => {
  const D = require('../server/game/data');
  for (const race of Object.keys(D.RACES)) for (const [cls, c] of Object.entries(D.CLASSES)) {
    const k = D.classKit(race, cls);
    assert.equal(k.length, 4);
    if (race !== 'human') assert.ok(k.every(([id]) => id !== D.classKit('human', cls).find(([, l]) => l)[0] || race === 'human'), `${race} ${cls}`);
    for (const p of Object.keys(c.paths)) {
      const pk = D.pathKit(race, p);
      assert.equal(pk.length, 4);
      for (const [id] of pk) assert.ok(D.SKILLS[id] && D.SKILLS[id].name && D.SKILLS[id].desc, id);
    }
  }
  assert.equal(D.SKILLS.dragonoid_rend.effect.id, 'burn');
  assert.ok(D.SKILLS.dragonoid_sanguinefeast.consumeBurn);
  assert.equal(D.SKILLS.dragonoid_heartseeker.fromRound, 3);
});

// ---------- step 3: bestiary, zones, loot ----------
const B = require('../server/game/bestiary');

test('every zone points at real monsters, a real boss, and real loot items', () => {
  for (const [id, z] of Object.entries(B.ZONE_DEFS)) {
    for (const [m] of z.monsters) assert.ok(D.MONSTERS[m], `${id}: monster ${m}`);
    assert.ok(D.MONSTERS[z.boss] && D.MONSTERS[z.boss].boss, `${id}: boss ${z.boss}`);
    for (const [it] of B.dropsFor(z, 'boss')) assert.ok(D.ITEMS[it], `${id}: item ${it}`);
  }
});

test('zone encounters stay inside the zone level range and at most 2 above the player', () => {
  let s = 1; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 200; i++) {
    for (const f of B.encounter('gloamwood', 5, rng, { boss: false })) {
      assert.ok(f.level >= 4 && f.level <= 7, `level ${f.level}`);
    }
  }
  const [boss] = B.encounter('gloamwood', 5, rng, { boss: true });
  assert.equal(boss.rank, 'boss'); assert.equal(boss.level, B.ZONE_DEFS.gloamwood.levels[1]);
});

test('elites are tougher than normal monsters and bosses always drop their trophy', () => {
  const n = B.monsterAt('gnarlboar', 10, 'normal'), e = B.monsterAt('gnarlboar', 10, 'elite');
  assert.ok(e.hp > n.hp * 2 && e.str > n.str);
  const drops = B.dropsFor(B.ZONE_DEFS.mossbarrow, 'boss');
  assert.ok(drops.some(([id, c]) => id === 'mudjaw_trophy' && c >= 1));
});

test('a boss wind-up lands next turn, and guarding cuts the blow', () => {
  const hitWith = guard => {
    const ch = hero('human', 'warden', null, 20);
    const units = [Combat.foeUnit(B.monsterAt('mudjaw', 20, 'boss'), 'f0')];
    const b = Combat.startBattle(ch, 'practice', () => 0.5, { units });
    b.foes[0].effects.push({ id: 'windup', turns: 2, power: 2.2, move: 'Crushing Blow' });
    const before = ch.hp;
    Combat.act(ch, b, guard ? { type: 'guard' } : { type: 'attack', target: 'f0' }, () => 0.5);
    assert.ok(b.log.some(l => /Crushing Blow/.test(l)));
    return before - ch.hp;
  };
  const open = hitWith(false), braced = hitWith(true);
  assert.ok(braced < open, `guarded ${braced} vs open ${open}`);
});

// ---------- step 5: gear and rarities ----------
const Gear = require('../server/game/gear');

test('gear: 6 rarities from Common to Mythic, and rarer means stronger', () => {
  assert.deepEqual(Gear.RARITIES.map(r => r.name), ['Common', 'Uncommon', 'Rare', 'Notable', 'Legendary', 'Mythic', 'One of One']);
  const atk = r => D.ITEMS[Gear.gearId(4, 'blade', r)].stats.atk;
  for (let i = 1; i < 6; i++) assert.ok(atk(Gear.RARITIES[i].id) > atk(Gear.RARITIES[i - 1].id));
  assert.equal(Object.keys(D.ITEMS[Gear.gearId(4, 'blade', 'mythic')].stats).length, 6); // base + 5 extra lines
});

test('gear: level requirement, charm slot, and stats reach the fight numbers', () => {
  const ch = hero('human', 'duelist', null, 12);
  const before = C.stats(ch);
  C.addItem(ch, 'g2_blade_rare'); // Lv 20
  assert.throws(() => C.equip(ch, 'g2_blade_rare'), /level 20/);
  C.addItem(ch, 'g1_blade_rare'); C.equip(ch, 'g1_blade_rare');
  C.addItem(ch, 'g1_amulet_notable'); C.equip(ch, 'g1_amulet_notable');
  const after = C.stats(ch);
  assert.ok(after.atk > before.atk && after.hp > before.hp && after.dodge > before.dodge);
  assert.equal(ch.equipment.charm, 'g1_amulet_notable');
  const old = C.load({ ...JSON.parse(JSON.stringify(ch)), equipment: { weapon: null, armor: null } });
  assert.equal(old.equipment.charm, null);
});

test('gear: bosses always drop gear, never Common; only bosses drop Mythic', () => {
  let s = 7; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 300; i++) {
    const id = Gear.roll(35, 'boss', 'warden', 1, rng);
    assert.ok(id && D.ITEMS[id] && D.ITEMS[id].rarity !== 'common' && D.ITEMS[id].level === 30);
    const n = Gear.roll(35, 'normal', 'warden', 1, rng);
    if (n) assert.notEqual(D.ITEMS[n].rarity, 'mythic');
    const e = Gear.roll(35, 'elite', 'warden', 2, rng);
    if (e) assert.notEqual(D.ITEMS[e].rarity, 'mythic'); // Mythic only from bosses
  }
});

test('One of One: named items, stronger than Mythic, never from monsters, only one copy ever', () => {
  const oo = D.ITEMS.oo_rimefang, my = D.ITEMS[Gear.gearId(oo.tier, oo.kind, 'mythic')];
  assert.equal(oo.rarity, 'oneofone'); assert.ok(oo.stats.atk > my.stats.atk);
  let s = 11; const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 2000; i++) { const id = Gear.roll(80, 'boss', 'duelist', 2, rng); assert.ok(!D.ITEMS[id].unique); }
  Gear.setRegistry(Gear.memoryRegistry());
  const w = new World(DB.open(':memory:'));
  const a = C.createCharacter('Firsty', 'human'), b = C.createCharacter('Second', 'elf');
  assert.equal(w.awardOneOfOne(a, 'oo_rimefang', 'forged'), true);
  assert.equal(a.inventory.oo_rimefang, 1);
  assert.equal(w.awardOneOfOne(b, 'oo_rimefang', 'forged'), false);
  assert.equal(b.inventory.oo_rimefang, undefined);
});

// ---------- walking on maps ----------
function walker(name, rng = () => 0.99) {
  const store = DB.open(':memory:');
  let t = 1000;
  const world = new World(store, { rng, now: () => (t += 1000) });
  const mk = (username) => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', Date.now()).lastInsertRowid);
    const inbox = [];
    world.connect(id, m => inbox.push(m));
    const c = { id, inbox, last: tt => [...inbox].reverse().find(m => m.t === tt), do: m => world.handle(id, m) };
    c.do({ t: 'char.create', name: username, race: 'human' });
    return c;
  };
  return { world, mk: () => mk(name), mk2: n => mk(n) };
}

test('players start on the town map and walk tile by tile; walls and jumps are refused', () => {
  const { world, mk } = walker('Ashe');
  const a = mk();
  const st = a.last('map.state');
  assert.equal(st.map, 'reedhaven');
  const map = world.maps.get('reedhaven');
  assert.equal(map.isSolid(st.x, st.y), false);
  a.do({ t: 'map.step', x: st.x, y: st.y - 1 });
  assert.equal(world.online.get(a.id).ch.pos.y, st.y - 1);
  a.do({ t: 'map.step', x: st.x, y: st.y + 5 });          // too far
  assert.deepEqual(a.last('map.pos'), { t: 'map.pos', x: st.x, y: st.y - 1 });
  // walk into the town hall wall from its door tile
  const hall = map.objects('place').find(o => o.name === 'Town Hall');
  const r = map.objectTiles(hall);
  world.online.get(a.id).ch.pos = { map: 'reedhaven', x: r.x, y: r.y };
  a.do({ t: 'map.step', x: r.x, y: r.y - 1 });
  assert.equal(world.online.get(a.id).ch.pos.y, r.y);
  a.do({ t: 'map.use' });
  assert.deepEqual(a.last('map.use'), { t: 'map.use', action: 'townhall', name: 'Town Hall', target: null, shop: null, hall: null });
});

test('other players on the map see you arrive, move and leave', () => {
  const { world, mk, mk2 } = walker('Ashe');
  const a = mk();
  const b = mk2('Bryn');
  assert.ok(b.last('map.state').players.some(p => p.name === 'Ashe'));
  assert.equal(a.last('map.moved').player.name, 'Bryn');
  const { x, y } = world.online.get(b.id).ch.pos;
  b.do({ t: 'map.step', x, y: y - 1 });
  assert.equal(a.last('map.moved').player.y, y - 1);
  world.disconnect(b.id, world.online.get(b.id).send);
  assert.equal(a.last('map.left').name, 'Bryn');
});

test('stepping in a spawn zone can start a real fight at the zone level', () => {
  // rolls: rare npc miss (0.5), monster hit (0.01), pick first (0), level max (0.99)
  const rolls = [0.5, 0.01, 0, 0.99];
  let i = 0;
  const { world, mk } = walker('Ashe', () => (i < rolls.length ? rolls[i++] : 0.5));
  const a = mk();
  const p = world.online.get(a.id);
  p.ch.pos = { map: 'reedhaven', x: 40, y: 34 };
  i = 0;
  a.do({ t: 'map.step', x: 40, y: 33 });
  const st = a.last('state');
  assert.ok(st.battle, 'a fight started');
  assert.equal(st.battle.foes[0].name, 'Sludgepup');
  assert.equal(st.battle.foes[0].level, 3);
  assert.equal(st.battle.place, 'Fenbrook Meadow');
  a.do({ t: 'map.step', x: 40, y: 34 });
  assert.equal(a.last('error').message, "You're in a fight!");
});

test('a rare visitor can turn up and leave a gift', () => {
  const { world, mk } = walker('Ashe', () => 0);
  const a = mk();
  const p = world.online.get(a.id);
  p.ch.pos = { map: 'reedhaven', x: 40, y: 34 };
  const before = p.ch.inventory.tonic || 0;
  a.do({ t: 'map.step', x: 40, y: 33 });
  const ev = a.last('map.event');
  assert.equal(ev.id, 'wandering_merchant');
  assert.equal(p.ch.inventory.tonic, before + 1);
});

test('a new account without a character can say hello', () => {
  const store = DB.open(':memory:');
  const world = new World(store);
  const id = Number(store.q.insertUser.run('newbie', 's', 'h', Date.now()).lastInsertRowid);
  const inbox = [];
  world.connect(id, m => inbox.push(m));
  world.handle(id, { t: 'hello' });
  assert.ok(!inbox.some(m => m.t === 'error'), JSON.stringify(inbox.filter(m => m.t === 'error')));
});

test('walking onto a town exit travels to the next map and arrives by the gate back', () => {
  const { world, mk } = walker('Rover');
  const a = mk();
  const p = world.online.get(a.id);
  const gate = world.maps.get('reedhaven').objects('place').find(o => o.name === 'Town Gate');
  const r = world.maps.get('reedhaven').objectTiles(gate);
  p.ch.pos = { map: 'reedhaven', x: r.x + 1, y: r.y };
  a.do({ t: 'map.use' });
  const tr = a.last('map.travel');
  assert.equal(tr.to, 'port_varrow'); assert.equal(tr.name, 'Port Varrow');
  const st = a.last('map.state');
  assert.equal(st.map, 'port_varrow');
  const pv = world.maps.get('port_varrow');
  assert.ok(!pv.isSolid(st.x, st.y) && !pv.placeAt(st.x, st.y), 'arrives on an open tile');
  const west = pv.objectTiles(pv.objects('place').find(o => o.name === 'West Gate'));
  assert.ok(Math.abs(st.x - west.x) + Math.abs(st.y - west.y) < 6, 'arrives next to the west gate');
  // and back again
  p.ch.pos = { map: 'port_varrow', x: west.x, y: west.y };
  a.do({ t: 'map.use' });
  assert.equal(a.last('map.state').map, 'reedhaven');
  // a road that isn't built yet
  const east = pv.objectTiles(pv.objects('place').find(o => o.name === 'East Gate'));
  p.ch.pos = { map: 'port_varrow', x: east.x, y: east.y };
  a.do({ t: 'map.use' });
  assert.match(a.last('error').message, /isn't open yet/);
});

test('taming step 1: odds follow the rules (low HP boost, elite, level gap, disabled, cap)', () => {
  const ch = C.createCharacter('Rules', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  const t = b.foes[0];
  const full = Combat.tameChance(ch, b, t);
  t.hp = Math.floor(t.maxHp * 0.2);
  const low = Combat.tameChance(ch, b, t);
  assert.ok(low > full * 3, 'low HP raises odds a lot');
  t.effects.push({ id: 'stun', turns: 1 });
  assert.ok(Math.abs(Combat.tameChance(ch, b, t) - low - 0.10) < 1e-9, 'stunned gives +10%');
  t.effects = [];
  t.level = ch.level + 3;
  assert.ok(Math.abs(low - Combat.tameChance(ch, b, t) - 0.12) < 1e-9, '-4% per level above you');
  t.level = ch.level;
  t.rank = 'elite';
  assert.ok(Combat.tameChance(ch, b, t) < low, 'elites are harder');
  t.rank = 'normal';
  b.tameBonus[t.key] = 5;
  assert.equal(Combat.tameChance(ch, b, t), 0.90, 'capped at 90%');
});

test('taming step 1: a miss can make the monster run away, and the fight ends as escaped', () => {
  const ch = C.createCharacter('Miss', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  // rolls: quality (0 = common), tame (0.99 = miss), flee (0.01 < 5% = runs)
  const rolls = [0, 0.99, 0.01];
  Combat.act(ch, b, { type: 'tame', target: 'f0' }, () => rolls.length ? rolls.shift() : 0.5);
  assert.equal(ch.pets.length, 0);
  assert.equal(b.foes.length, 0);
  assert.equal(b.result, 'escaped');
  assert.ok(b.log.some(l => l.includes('bolts into the wild')));
});

test('taming step 1: a miss that does not flee gives a hint, never a number', () => {
  const ch = C.createCharacter('Hint', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  const rolls = [0, 0.99, 0.99];
  Combat.act(ch, b, { type: 'tame', target: 'f0' }, () => rolls.length ? rolls.shift() : 0.5);
  const line = b.log.find(l => l.includes('resists your call'));
  assert.ok(line && /snarls|warily|breathing hard|unsure/.test(line));
  assert.ok(!/%/.test(line));
});

test('taming step 1: quality is rolled hidden, kept on the companion, never Mythic from the wild', () => {
  const ch = C.createCharacter('Qual', 'human');
  const seen = new Set();
  for (let i = 0; i < 2000; i++) seen.add(Combat.rollQuality(ch, Math.random));
  assert.ok(seen.has('common') && seen.has('rare'));
  assert.ok(!seen.has('mythic'));
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  b.foes[0].hp = 1;
  Combat.act(ch, b, { type: 'tame' }, () => 0.1);
  assert.equal(ch.pets[0].quality, 'common');
  const elite = { quality: 'legendary', rank: 'elite' };
  assert.ok(Math.abs(Combat.fleeChance(elite) - 0.45) < 1e-9);
});

test('companions step 2: stat total follows the formula and the role spread', () => {
  const ch = C.createCharacter('Form', 'human');
  ch.level = 41;
  const pet = { uid: 'w', id: 'briarwolf', nickname: 'Wolf', quality: 'rare', level: 41, xp: 0, hp: 1 };
  ch.pets.push(pet);
  const s = C.petStats(ch, pet);
  // 30 + 3.6 x 40 = 174, plus 10% of your Spirit + Luck, plus the start value of the 7th stat (Dexterity) = 180
  assert.equal(s.total, 180);
  assert.equal(s.role, 'skirmisher');
  assert.ok(s.agi > s.str && s.str > s.vit && s.dex > 0);
  assert.ok(s.hp > 50 && s.atk > 20);
});

test('companions step 2: level cap is your level, then 100 / 125 / 200 by quality', () => {
  const ch = C.createCharacter('Caps', 'human');
  ch.level = 20;
  const mk = q => ({ uid: q, id: 'sludgepup', nickname: 'x', quality: q, level: 1, xp: 0, hp: 1 });
  assert.equal(C.petMaxLevel(ch, mk('mythic')), 20);
  ch.level = 100;
  assert.equal(C.petMaxLevel(ch, mk('common')), 100);
  assert.equal(C.petMaxLevel(ch, mk('notable')), 100);
  assert.equal(C.petMaxLevel(ch, mk('legendary')), 125);
  assert.equal(C.petMaxLevel(ch, mk('mythic')), 200);
  assert.ok(C.petXpForLevel(100) === C.xpForLevel(100) * 3);
  const p = mk('common'); ch.level = 3;
  C.petGainXp(ch, p, 1e9);
  assert.equal(p.level, 3, 'never above you');
});

test('companions step 2: a tamed monster joins at its level (capped at yours) with full HP', () => {
  const ch = C.createCharacter('Join', 'human');
  ch.level = 5;
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  b.foes[0].level = 9; // stronger than you: joins at your level
  b.foes[0].hp = 1;
  Combat.act(ch, b, { type: 'tame', target: 'f0' }, () => 0.01);
  const pet = ch.pets[0];
  assert.equal(pet.level, 5);
  assert.equal(pet.hp, C.petStats(ch, pet).hp);
});

test('companions step 2: companions get knocked out, earn half XP, and are back at half HP after', () => {
  const ch = C.createCharacter('Kayo', 'human');
  ch.level = 5; C.rest(ch);
  const pet = C.makePet(ch, 'sludgepup', 3, 'common', 'p1');
  ch.pets.push(pet); ch.activePet = 'p1';
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  const u = b.allies.find(x => x.kind === 'pet');
  assert.ok(u && u.maxHp === pet.hp);
  u.hp = 0;
  b.foes[0].hp = 1;
  let guard = 0;
  while (!b.over && guard++ < 20) Combat.act(ch, b, { type: 'attack' }, () => 0.5);
  assert.equal(b.result, 'victory');
  assert.ok(b.log.some(l => l.includes('is knocked out')));
  assert.equal(pet.hp, Math.round(C.petStats(ch, pet).hp * 0.5));
  assert.ok(pet.xp > 0 || pet.level > 3, 'earned XP');
  C.rest(ch);
  assert.equal(pet.hp, C.petStats(ch, pet).hp, 'resting heals companions');
});

test('companions step 2: old saves get levels, quality and HP', () => {
  const ch = C.createCharacter('Old', 'human');
  ch.level = 12;
  ch.pets = [{ uid: 'o', id: 'sludgepup', nickname: 'Goo' }];
  const loaded = C.load(JSON.parse(JSON.stringify(ch)));
  const p = loaded.pets[0];
  assert.equal(p.quality, 'common');
  assert.ok(p.level >= 1 && p.level <= 12);
  assert.equal(p.hp, C.petStats(loaded, p).hp);
});

test('companions step 3: companions use their first wild move and never hit a monster you are taming', () => {
  const ch = C.createCharacter('Mover', 'human');
  ch.level = 10; C.rest(ch);
  const pet = C.makePet(ch, 'reedskulk', 10, 'common', 'p1'); // move: Rending Bite
  ch.pets.push(pet); ch.activePet = 'p1';
  assert.deepEqual(C.petMoves(pet), ['rend']);
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.99, { foes: ['mirebeetle'] });
  const foe = b.foes[0];
  foe.quality = 'common'; // you've tried to tame it
  const hp = foe.hp;
  const u = b.allies.find(x => x.kind === 'pet');
  for (let i = 0; i < 5; i++) { b.round = i + 1; Combat.__petTurn(ch, b, u, () => 0.1); }
  assert.equal(foe.hp, hp, 'held back');
  assert.ok(b.log.some(l => l.includes('holding back')));
  delete foe.quality;
  Combat.__petTurn(ch, b, u, () => 0.1);
  assert.ok(b.log.some(l => l.includes('Rending Bite')));
  assert.ok(foe.hp < hp);
});

test('companions step 3: stances pick targets; protect puts shields on you', () => {
  const ch = C.createCharacter('Stance', 'human');
  ch.level = 10; C.rest(ch);
  const pet = C.makePet(ch, 'mirebeetle', 10, 'common', 'p1'); // tank, move: Shell Up
  ch.pets.push(pet); ch.activePet = 'p1';
  pet.stance = 'protect';
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.99, { foes: ['sludgepup', 'reedskulk'] });
  const u = b.allies.find(x => x.kind === 'pet');
  b.allies[0].effects = [];
  Combat.__petTurn(ch, b, u, () => 0.1);
  assert.ok(b.allies[0].effects.some(e => e.id === 'guard'), 'shell on you');
  // attack stance goes for the weakest foe
  pet.stance = 'attack'; u.cds = {};
  b.foes[1].hp = 2; const before0 = b.foes[0].hp;
  Combat.__petTurn(ch, b, u, () => 0.99);
  assert.equal(b.foes[0].hp, before0);
});

test('stable step 4: starts with 2 spaces, extra spaces cost more and more gold', () => {
  const ch = C.createCharacter('Stab', 'human');
  assert.equal(ch.stableSlots, 2);
  assert.equal(C.nextStableCost(ch), 250);
  ch.gold = 250 + 1000;
  C.buyStableSlot(ch); assert.equal(ch.stableSlots, 3);
  assert.equal(C.nextStableCost(ch), 1000);
  C.buyStableSlot(ch); assert.equal(ch.gold, 0);
  assert.throws(() => C.buyStableSlot(ch), /2250 gold/);
  ch.stableSlots = 30;
  assert.equal(C.nextStableCost(ch), null);
});

test('stable step 4: you carry one companion; take swaps; tames overflow into the stable', () => {
  const ch = C.createCharacter('Barn', 'human');
  ch.level = 10;
  ch.pets.push(C.makePet(ch, 'sludgepup', 5, 'common', 'a')); ch.activePet = 'a';
  ch.stable.push(C.makePet(ch, 'reedskulk', 5, 'common', 'b'));
  C.unstablePet(ch, 'b');
  assert.deepEqual(ch.pets.map(p => p.uid), ['b']);
  assert.deepEqual(ch.stable.map(p => p.uid), ['a']);
  assert.equal(ch.activePet, 'b');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  b.foes[0].hp = 1;
  Combat.act(ch, b, { type: 'tame', target: 'f0' }, () => 0.01);
  assert.equal(ch.pets.length, 1);
  assert.equal(ch.stable.length, 2, 'went to the stable');
  const b2 = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  b2.foes[0].hp = 1;
  assert.throws(() => Combat.act(ch, b2, { type: 'tame', target: 'f0' }, () => 0.01), /stable are full/);
});

test('bond step 5: wins and treats raise bond; bond 3 teaches the second move, bond 5 boosts stats', () => {
  const ch = C.createCharacter('Bondy', 'human');
  ch.level = 10;
  const pet = C.makePet(ch, 'sludgepup', 10, 'common', 'p1'); // moves: call, poisonspit
  ch.pets.push(pet); ch.activePet = 'p1';
  assert.equal(pet.bond, 1);
  assert.deepEqual(C.petMoves(pet), ['call']);
  const before = C.petStats(ch, pet).total;
  ch.inventory.beasttreat = 10;
  C.feedPet(ch, 'p1'); C.feedPet(ch, 'p1'); // 10 points: bond 2
  assert.equal(pet.bond, 2);
  C.addBond(ch, pet, 20); // bond 3
  assert.equal(pet.bond, 3);
  assert.deepEqual(C.petMoves(pet), ['call', 'poisonspit']);
  C.addBond(ch, pet, 30 + 40); // bond 5
  assert.equal(pet.bond, 5);
  assert.ok(C.petStats(ch, pet).total > before);
  // a win together gives a bond point
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  b.foes[0].hp = 1;
  let guard = 0;
  while (!b.over && guard++ < 20) Combat.act(ch, b, { type: 'attack' }, () => 0.5);
  assert.equal(pet.bondPts, 1);
  assert.throws(() => Combat.act(ch, Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['sludgepup'] }), { type: 'item', item: 'beasttreat' }, () => 0.5), /outside a fight/);
});

test('bond step 5: Together needs bond 10 and works once per fight', () => {
  const ch = C.createCharacter('Duo', 'human');
  ch.level = 10; C.rest(ch);
  const pet = C.makePet(ch, 'reedskulk', 10, 'common', 'p1');
  ch.pets.push(pet); ch.activePet = 'p1';
  let b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['mirebeetle'] });
  if (!b.over && b.turn) assert.throws(() => Combat.act(ch, b, { type: 'together' }, () => 0.5), /bond 10/);
  C.addBond(ch, pet, 10000);
  assert.equal(pet.bond, 10);
  b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['mirebeetle'] });
  const hp = b.foes[0].hp;
  Combat.act(ch, b, { type: 'together' }, () => 0.5);
  assert.ok(b.log.some(l => l.includes('move as one')));
  assert.ok(b.foes.length === 0 || b.foes[0].hp < hp || b.over);
  if (!b.over) assert.throws(() => Combat.act(ch, b, { type: 'together' }, () => 0.5), /Once per fight/);
});

test('breeding: two of a kind make an egg that hatches into a Lv 1, bond 3 baby', () => {
  const ch = C.createCharacter('Breeder', 'human');
  ch.level = 30; ch.gold = 5000; ch.inventory.beasttreat = 2;
  const a = C.makePet(ch, 'sludgepup', 30, 'rare', 'a'), b = C.makePet(ch, 'sludgepup', 25, 'common', 'b');
  a.bond = 5; b.bond = 5;
  ch.pets.push(a); ch.activePet = 'a'; ch.stable.push(b);
  const now = 1_000_000;
  assert.throws(() => C.breedPets(ch, 'a', 'b', now), /Only Breeders/);
  ch.job = { id: 'breeder', level: 1, xp: 0 };
  assert.throws(() => C.breedPets(ch, 'a', 'a', now), /two different/);
  const { egg, fee } = C.breedPets(ch, 'a', 'b', now, () => 0.1); // 0.1 < 20%: one step up from Rare
  assert.equal(fee, 20 * 55);
  assert.equal(egg.quality, 'notable');
  assert.equal(ch.gold, 5000 - 1100);
  assert.equal(ch.inventory.beasttreat, 1);
  assert.throws(() => C.breedPets(ch, 'a', 'b', now + 1000), /resting/);
  assert.throws(() => C.hatchEgg(ch, egg.eid, now + 1000), /still warm/);
  ch.stableSlots = 3;
  const { pet, where } = C.hatchEgg(ch, egg.eid, now + 8 * 3600e3);
  assert.equal(where, 'stable');
  assert.equal(pet.level, 1); assert.equal(pet.bond, 3); assert.equal(pet.quality, 'notable');
});

test('breeding: quality odds; Mythic only from two Legendaries (2%)', () => {
  assert.equal(C.rollBabyQuality('rare', 'common', () => 0.5), 'rare');
  assert.equal(C.rollBabyQuality('rare', 'common', () => 0.9), 'common');
  assert.equal(C.rollBabyQuality('notable', 'legendary', () => 0.1), 'legendary', 'never Mythic from one Legendary');
  assert.equal(C.rollBabyQuality('legendary', 'legendary', () => 0.01), 'mythic');
  assert.equal(C.rollBabyQuality('legendary', 'legendary', () => 0.1), 'legendary');
});

test('trading: sell a companion on the market; the buyer starts at bond 1', () => {
  const { mk, world } = setup();
  const a = mk('alice'), b = mk('bob');
  a.do({ t: 'char.create', name: 'Alia', race: 'human' });
  b.do({ t: 'char.create', name: 'Bren', race: 'dwarf' });
  const alia = world.online.get(a.id).ch, bren = world.online.get(b.id).ch;
  const pet = C.makePet(alia, 'sludgepup', 1, 'rare', 'p1'); pet.bond = 6;
  alia.stable.push(pet);
  bren.gold = 1000;
  a.do({ t: 'market.listPet', uid: 'p1', price: 300 });
  assert.equal(alia.stable.length, 0);
  const l = a.last('market').listings.find(x => x.item === 'companion');
  assert.ok(l && l.pet);
  b.do({ t: 'market.buy', id: l.id });
  const got = [...bren.pets, ...bren.stable];
  assert.equal(got.length, 1);
  assert.equal(got[0].quality, 'rare');
  assert.equal(got[0].bond, 1);
  assert.equal(bren.gold, 700);
  assert.equal(alia.gold, 25 - 10 + 300 - 15); // listing fee and 5% tax
});

test('trading: direct offer swaps companions, items and gold when accepted', () => {
  const { mk, world } = setup();
  const a = mk('alice'), b = mk('bob');
  a.do({ t: 'char.create', name: 'Alia', race: 'human' });
  b.do({ t: 'char.create', name: 'Bren', race: 'dwarf' });
  const alia = world.online.get(a.id).ch, bren = world.online.get(b.id).ch;
  alia.pets.push(C.makePet(alia, 'sludgepup', 1, 'common', 'ap')); alia.activePet = 'ap';
  bren.pets.push(C.makePet(bren, 'reedskulk', 1, 'rare', 'bp')); bren.activePet = 'bp';
  a.do({ t: 'trade.peek', name: 'Bren' });
  assert.equal(a.last('tradePeek').pets[0].uid, 'bp');
  a.do({ t: 'trade.offer', to: 'Bren', give: { pets: ['ap'], items: { tonic: 2 }, gold: 10 }, want: { pets: ['bp'] } });
  b.do({ t: 'trade.list' });
  const offer = b.last('trades').trades[0];
  assert.ok(offer.give.petInfo[0].includes('Sludgepup'));
  b.do({ t: 'trade.accept', id: offer.id });
  assert.equal(alia.pets[0].id, 'reedskulk');
  assert.equal(bren.pets[0].id, 'sludgepup');
  assert.equal(alia.pets[0].bond, 1);
  assert.equal(bren.inventory.tonic, 5);
  assert.equal(bren.gold, 35); assert.equal(alia.gold, 15);
  b.do({ t: 'trade.list' });
  assert.equal(b.last('trades').trades.length, 0);
});

test('clans: castle rest point, shared vault with a daily limit, and the Workshop wing', () => {
  const { found, mk, tick, world } = clanSetup();
  const { a, b, c } = found();
  // rest at the castle: free, and you wake there
  c.p.ch.hp = 1;
  c.do({ t: 'clan.rest' });
  assert.equal(c.p.ch.restSpot, 'clan_castle');
  assert.equal(c.p.ch.hp, C.stats(c.p.ch).hp);
  assert.ok(c.last('state').clan.atCastle);
  // vault: anyone deposits, members take up to 10 a day, officers have no limit
  b.p.ch.inventory.reed = 30;
  b.do({ t: 'clan.vault.put', item: 'reed', qty: 30 });
  assert.equal(a.last('state').clan.vault.reed, 30);
  c.do({ t: 'clan.vault.take', item: 'reed', qty: 8 });
  assert.equal(c.p.ch.inventory.reed, 8);
  c.do({ t: 'clan.vault.take', item: 'reed', qty: 5 });
  assert.match(c.err(), /10 items a day from the vault \(2 left/);
  a.do({ t: 'clan.vault.take', item: 'reed', qty: 15 });
  assert.equal(a.last('state').clan.vault.reed, 7);
  tick(24 * 3600 * 1000);
  c.do({ t: 'clan.vault.take', item: 'reed', qty: 5 });
  assert.equal(c.p.ch.inventory.reed, 13);
  // recruits can store but not take
  const e = mk('erin', 'Edda');
  e.do({ t: 'clan.join', id: a.p.clanId });
  e.do({ t: 'clan.vault.take', item: 'reed', qty: 1 });
  assert.match(e.err(), /Member/);
  // leaving drops the castle rest spot
  c.do({ t: 'clan.leave' });
  assert.equal(c.p.ch.restSpot, 'reedhaven_inn');
  // Workshop wing: 10% off job fees and +1 market listing per level
  b.p.ch.gold = 5000; b.p.ch.inventory.hide = 20;
  b.do({ t: 'clan.donate', gold: 1000 });
  b.do({ t: 'clan.donate', item: 'hide', qty: 20 });
  a.do({ t: 'clan.build', target: 'workshop' });
  const bon = a.last('state').clan.me.bonuses;
  assert.equal(bon.workshop, 0.03); // Workshop Lv 1: 3% off, up to 10% at Lv 5
  assert.equal(bon.listings, 1);
  assert.ok(world);
});

test('clans: General and Treasurer ranks; only Leader and Treasurer spend the treasury', () => {
  const { found } = clanSetup();
  const { a, b, c, d } = found();
  a.do({ t: 'clan.rank', name: 'Bren', rank: 'treasurer' });
  a.do({ t: 'clan.rank', name: 'Cass', rank: 'general' });
  a.do({ t: 'clan.rank', name: 'Dorn', rank: 'officer' });
  assert.equal(b.last('state').clan.me.rank, 'treasurer');
  d.p.ch.gold = 5000; d.p.ch.inventory.hide = 20;
  d.do({ t: 'clan.donate', gold: 1000 });
  d.do({ t: 'clan.donate', item: 'hide', qty: 20 });
  d.do({ t: 'clan.build', target: 'training' });
  assert.match(d.err(), /Leader and the Treasurer/);
  b.do({ t: 'clan.build', target: 'training' });
  assert.equal(b.last('state').clan.wings.training, 1);
  // only one Treasurer: appointing Dorn moves Bren back to Officer
  a.do({ t: 'clan.rank', name: 'Dorn', rank: 'treasurer' });
  assert.equal(b.last('state').clan.roster.find(m => m.name === 'Bren').rank, 'officer');
  c.do({ t: 'clan.rank', name: 'Dorn', rank: 'member' });
  assert.match(c.err(), /Only the leader/);
});

test('clans: armory lends gear that can be recalled and cannot be sold', () => {
  const { found, world } = clanSetup();
  const { a, b, c, d } = found();
  const gear = Object.keys(require('../server/game/data').ITEMS).find(id => { const it = require('../server/game/data').ITEMS[id]; return it.type === 'weapon' && !it.clanBound && !it.unique && !(it.level > 1); });
  b.p.ch.inventory[gear] = 1;
  b.do({ t: 'clan.armory.give', item: gear });
  assert.equal(a.last('state').clan.armory[gear], 1);
  c.do({ t: 'clan.armory.borrow', item: gear });
  assert.equal(c.p.ch.inventory[gear], 1);
  c.do({ t: 'shop.sell', item: gear, qty: 1 });
  assert.match(c.err(), /on loan/);
  c.do({ t: 'market.list', item: gear, qty: 1, price: 5 });
  assert.match(c.err(), /on loan/);
  c.do({ t: 'clan.vault.put', item: gear, qty: 1 });
  assert.match(c.err(), /on loan/);
  c.do({ t: 'inv.equip', item: gear });
  assert.equal(c.p.ch.equipment.weapon, gear);
  // a member can't recall; the leader can, even while it's worn
  d.do({ t: 'clan.armory.recall', name: 'Cass' });
  assert.match(d.err(), /Officer/);
  a.do({ t: 'clan.armory.recall', name: 'Cass' });
  assert.equal(c.p.ch.equipment.weapon, null);
  assert.equal(a.last('state').clan.armory[gear], 1);
  // lend to someone, then they leave: it comes back
  a.do({ t: 'clan.armory.lend', item: gear, name: 'Dorn' });
  assert.equal(d.p.ch.inventory[gear], 1);
  d.do({ t: 'clan.leave' });
  assert.ok(!d.p.ch.inventory[gear]);
  assert.equal(a.last('state').clan.armory[gear], 1);
  assert.ok(world);
});

// ---- pubs: local chat inside an inn or pub ----
function atDoor(world, a, mapId, name) {
  const map = world.maps.get(mapId);
  const r = map.objectTiles(map.objects('place').find(o => o.name === name));
  world.online.get(a.id).ch.pos = { map: mapId, x: r.x, y: r.y };
  a.do({ t: 'map.use' });
}

test('every village and city has exactly one pub; inns are only for resting', () => {
  const { Maps } = require('../server/game/maps');
  const maps = new Maps();
  for (const id of ['reedhaven', 'port_varrow', 'port_varrow_tiles']) {
    const pubs = maps.get(id).objects('place').filter(o => o.properties.some(p => p.name === 'action' && p.value === 'pub'));
    assert.equal(pubs.length, 1, id);
  }
  const { world, mk } = walker('Ashe');
  const a = mk();
  atDoor(world, a, 'reedhaven', 'The Lantern Inn');
  assert.equal(a.last('map.use').action, 'inn');
  assert.equal(a.last('pub.state'), undefined, 'the inn has no chat');
  assert.equal(world.online.get(a.id).pub, null);
});

test('walking into a pub puts you in its room; only people inside hear pub chat', () => {
  const { world, mk, mk2 } = walker('Ashe');
  const a = mk(), b = mk2('Bryn'), c = mk2('Cato');
  atDoor(world, a, 'reedhaven', 'The Mudlark');
  const st = a.last('pub.state');
  assert.equal(st.pub.name, 'The Mudlark');
  assert.deepEqual(st.people.map(x => x.name), ['Ashe']);
  atDoor(world, b, 'reedhaven', 'The Mudlark');
  assert.deepEqual(b.last('pub.state').people.map(x => x.name), ['Ashe', 'Bryn']);
  assert.equal(a.last('pub.people').notice, 'Bryn walks in.');

  a.do({ t: 'chat.send', channel: 'pub', text: 'Anyone seen the bog warden?' });
  assert.equal(b.last('pub.chat').message.text, 'Anyone seen the bog warden?');
  assert.equal(a.last('pub.chat').message.name, 'Ashe');
  assert.ok(!c.inbox.some(m => m.t === 'pub.chat'), 'someone outside hears nothing');
  assert.ok(!c.inbox.some(m => m.t === 'chat' && m.message.text.includes('bog warden')), 'not sent to global chat');

  // someone who walks in later sees what was said recently
  atDoor(world, c, 'reedhaven', 'The Mudlark');
  assert.equal(c.last('pub.state').messages.at(-1).text, 'Anyone seen the bog warden?');
});

test('pub chat is separate per pub, and leaving, walking off or signing out takes you out', () => {
  const { world, mk, mk2 } = walker('Ashe');
  const a = mk(), b = mk2('Bryn');
  atDoor(world, a, 'port_varrow', 'The Salt Lantern');
  atDoor(world, b, 'reedhaven', 'The Mudlark');
  a.do({ t: 'chat.send', channel: 'pub', text: 'Hello Varrow' });
  assert.ok(!b.inbox.some(m => m.t === 'pub.chat'), 'the pub in another town hears nothing');

  // b goes to Port Varrow's pub: leaves the Mudlark, joins the Salt Lantern
  atDoor(world, b, 'port_varrow', 'The Salt Lantern');
  assert.deepEqual(b.last('pub.state').people.map(x => x.name), ['Ashe', 'Bryn']);
  assert.equal(world.pubs.rooms.size, 1, 'empty pubs are tidied away');

  b.do({ t: 'pub.leave' });
  assert.equal(b.last('pub.left').t, 'pub.left');
  assert.equal(a.last('pub.people').notice, 'Bryn heads out.');
  b.do({ t: 'chat.send', channel: 'pub', text: 'still here?' });
  assert.equal(b.last('error').message, "You're not in a pub.");

  atDoor(world, b, 'port_varrow', 'The Salt Lantern');
  const { x, y } = world.online.get(b.id).ch.pos;
  b.do({ t: 'map.step', x, y: y + 1 });
  assert.equal(world.online.get(b.id).pub, null, 'walking off leaves the pub');
  assert.equal(a.last('pub.people').people.length, 1);

  world.disconnect(a.id, world.online.get(a.id).send);
  assert.equal(world.pubs.rooms.size, 0);
});

test('players from different clans talk in the same pub and see each other\'s tags', () => {
  const { world, mk, mk2 } = walker('Ashe');
  const a = mk(), b = mk2('Bryn');
  // Clans v2 founds clans by charter; put each player straight into their own clan here.
  const mkClan = (pl, name, tag) => {
    const clanId = Number(world.store.q.insertClan.run(name, tag, pl.id === a.id ? 'Ashe' : 'Bryn', 0).lastInsertRowid);
    world.clans.join(pl.id, world.online.get(pl.id).ch.name, clanId, 'leader', 0);
  };
  mkClan(a, 'Reed Wolves', 'RW');
  mkClan(b, 'Iron Tide', 'IT');
  atDoor(world, a, 'reedhaven', 'The Mudlark');
  atDoor(world, b, 'reedhaven', 'The Mudlark');
  assert.deepEqual(b.last('pub.state').people.map(x => `${x.name} [${x.clan}]`), ['Ashe [RW]', 'Bryn [IT]']);
  b.do({ t: 'chat.send', channel: 'pub', text: 'Truce for a drink?' });
  assert.equal(a.last('pub.chat').message.text, 'Truce for a drink?');
});

// ---------- jobs, step J1 ----------
const Jobs = require('../server/game/jobs');

test('jobs: five jobs; pick one from level 5, and it is for good', () => {
  assert.deepEqual(Object.keys(Jobs.JOBS), ['mining', 'fishing', 'smithing', 'brewing', 'breeder']);
  assert.ok(Jobs.JOBS.mining.exclusive && Jobs.JOBS.breeder.exclusive && !Jobs.JOBS.smithing.exclusive);
  const ch = C.createCharacter('Tamsin', 'human');
  assert.equal(ch.job, null);
  assert.throws(() => C.chooseJob(ch, 'mining'), /level 5/);
  levelTo(ch, 5);
  assert.equal(C.selfView(ch).canChooseJob, true);
  assert.throws(() => C.chooseJob(ch, 'farming'), C.GameError);
  C.chooseJob(ch, 'smithing');
  assert.deepEqual(ch.job, { id: 'smithing', level: 1, xp: 0, trained: 0 });
  assert.throws(() => C.chooseJob(ch, 'mining'), /for good/);
  const v = C.selfView(ch);
  assert.equal(v.canChooseJob, false);
  assert.equal(v.job.title, 'Novice Smith');
  assert.equal(v.job.xpNext, Jobs.jobXpForLevel(1));
});

test('jobs: job XP levels up, titles at 25/50/75/100, capped at 100', () => {
  const ch = C.createCharacter('Brann', 'human');
  levelTo(ch, 5);
  C.chooseJob(ch, 'mining');
  ch.job.trained = 9; // trainers are tested on their own
  let need = 0; for (let l = 1; l < 25; l++) need += Jobs.jobXpForLevel(l);
  const log = C.gainJobXp(ch, need);
  assert.equal(ch.job.level, 25);
  assert.ok(log.includes('You are now an Apprentice Miner.'));
  assert.equal(Jobs.jobTitle(ch.job), 'Apprentice Miner');
  C.gainJobXp(ch, 1e9);
  assert.equal(ch.job.level, 100);
  assert.equal(ch.job.xp, 0);
  assert.equal(Jobs.jobTitle(ch.job), 'Grandmaster Miner');
  assert.deepEqual(C.gainJobXp(ch, 500), []);
  assert.equal(C.selfView(ch).job.xpNext, 0);
});

test('jobs: race bonus gives +10% job XP only in that race\'s job', () => {
  const dwarf = C.createCharacter('Durgin', 'dwarf'); levelTo(dwarf, 5); C.chooseJob(dwarf, 'smithing');
  const dwarf2 = C.createCharacter('Durgan', 'dwarf'); levelTo(dwarf2, 5); C.chooseJob(dwarf2, 'fishing');
  C.gainJobXp(dwarf, 300); C.gainJobXp(dwarf2, 40);
  assert.equal(dwarf.job.xp, Math.round(300 * 1.1 * Jobs.JOBS.smithing.xpMult), 'race bonus, then the Smithing pace');
  assert.equal(dwarf2.job.xp, 40);
  assert.equal(C.selfView(dwarf).job.raceBonus, true);
  for (const race of Object.keys(require('../server/game/data').RACES)) assert.ok(Jobs.JOBS[Jobs.RACE_JOB_BONUS[race]], `${race} has a job bonus`);
});

test('jobs: old saves load with no job; bad saved jobs are cleaned up', () => {
  const ch = C.createCharacter('Oldie', 'elf');
  delete ch.job;
  assert.equal(C.load(JSON.stringify(ch)).job, null);
  ch.job = { id: 'tailoring', level: 9, xp: 3 };
  assert.equal(C.load(JSON.stringify(ch)).job, null);
  ch.job = { id: 'breeder', level: 400, xp: -5 };
  assert.deepEqual(C.load(JSON.stringify(ch)).job, { id: 'breeder', level: 100, xp: 0, trained: 9 });
});

test('jobs: choosing a job over the network announces it and shows in state', () => {
  const { world, mk, store } = setup();
  const a = mk('jobber');
  a.do({ t: 'char.create', name: 'Pell', race: 'orc' });
  a.do({ t: 'job.choose', job: 'mining' });
  assert.match(a.last('error').message, /level 5/);
  const p = world.online.get(a.id);
  levelTo(p.ch, 5);
  a.do({ t: 'job.choose', job: 'mining' });
  const st = a.last('state');
  assert.equal(st.me.job.title, 'Novice Miner');
  assert.equal(st.me.job.raceBonus, true);
  assert.ok(a.inbox.some(m => m.t === 'chat' && /Pell has become a Miner/.test(m.message.text)));
  const saved = JSON.parse(store.q.charByName.get('Pell').data);
  assert.equal(saved.job.id, 'mining');
  assert.ok(a.last('content').content.jobs.list.length === 5);
});

// ---------- jobs, step J2: gathering ----------
const Gather = require('../server/game/gather');

function gatherSetup(job, race = 'human', { rng = () => 0.5, level = 5 } = {}) {
  const store = DB.open(':memory:');
  const clock = { t: 1_000_000 };
  const world = new World(store, { rng, now: () => clock.t });
  const id = Number(store.q.insertUser.run('g' + job, 's', 'h', Date.now()).lastInsertRowid);
  const inbox = [];
  world.connect(id, m => inbox.push(m));
  const send = m => world.handle(id, m);
  send({ t: 'char.create', name: 'Gath' + job.slice(0, 3), race });
  const p = world.online.get(id);
  levelTo(p.ch, level);
  if (job !== 'none') C.chooseJob(p.ch, job);
  const last = t => [...inbox].reverse().find(m => m.t === t);
  return { world, p, clock, send, last, inbox };
}

test('gathering: only Miners mine and only Fishers fish, with a tool', () => {
  const s = gatherSetup('smithing');
  s.send({ t: 'gather.start', zone: 'mossbarrow' });
  assert.match(s.last('error').message, /Only Miners can mine/);
  const m = gatherSetup('mining');
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  assert.match(m.last('error').message, /need a pickaxe/);
  m.p.ch.inventory.pickaxe = 1;
  m.send({ t: 'gather.start', zone: 'mossbarrow', quick: true });
  const g = m.last('gather').game;
  assert.equal(g.style, 'tapbar');
  assert.equal(g.kind, 'mining');
  assert.ok(g.mark[0] >= 0.35 && g.mark[1] <= 0.9 && g.mark[1] > g.mark[0]);
  const f = gatherSetup('fishing');
  f.p.ch.inventory.rod = 1;
  f.send({ t: 'gather.start', zone: 'thornwood' });
  assert.match(f.last('error').message, /no water/);
});

test('gathering: finishing gives ore and job XP; hitting the mark gives a bonus', () => {
  const m = gatherSetup('mining', 'human', { rng: () => 0.9 }); // 0.9: no extra ore, no gem, relic, or ambush
  m.p.ch.inventory.pickaxe = 1;
  m.send({ t: 'gather.start', zone: 'mossbarrow', quick: true });
  m.send({ t: 'gather.finish', tap: null });
  assert.match(m.last('error').message, /Not done yet/);
  m.clock.t += 3000;
  m.send({ t: 'gather.finish', tap: null });
  let d = m.last('gather.done');
  assert.equal(d.hit, false);
  assert.equal(m.p.ch.inventory.ore_t0, 1);
  assert.equal(m.p.ch.job.xp, Gather.GATHER.xp(0));
  m.send({ t: 'gather.start', zone: 'mossbarrow', quick: true });
  const g = m.last('gather').game;
  m.clock.t += 3000;
  m.send({ t: 'gather.finish', tap: (g.mark[0] + g.mark[1]) / 2 });
  d = m.last('gather.done');
  assert.equal(d.hit, true);
  assert.equal(m.p.ch.inventory.ore_t0, 3);
});

test('gathering: a tap outside the mark or too late does not count', () => {
  const sess = { startedAt: 0, durationMs: 3000, mark: [0.5, 0.6] };
  assert.equal(Gather.hitMark(sess, 0.55, 3000), true);
  assert.equal(Gather.hitMark(sess, 0.4, 3000), false);
  assert.equal(Gather.hitMark(sess, 0.55, 1000), false); // bar had not reached the mark yet
  assert.equal(Gather.hitMark(sess, 'x', 3000), false);
});

test('gathering: spots empty after 3 gathers each and refill after 2 minutes', () => {
  const m = gatherSetup('mining', 'human', { rng: () => 0.9 });
  m.p.ch.inventory.pickaxe = 1;
  for (let i = 0; i < 9; i++) { m.send({ t: 'gather.start', zone: 'mossbarrow', quick: true }); m.clock.t += 3000; m.send({ t: 'gather.finish' }); }
  assert.equal(m.p.ch.inventory.ore_t0, 9);
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  assert.match(m.last('error').message, /empty for now/);
  m.clock.t += 120000;
  m.send({ t: 'gather.start', zone: 'mossbarrow' });
  assert.ok(m.last('gather'));
  assert.equal(m.inbox.filter(x => x.t === 'gather').length, 10);
});

test('gathering: higher-tier spots need job level; rare finds; ambush starts a fight', () => {
  const m = gatherSetup('mining', 'human', { level: 15 });
  m.p.ch.inventory.pickaxe = 1;
  m.send({ t: 'gather.start', zone: 'saltmarsh' });
  assert.match(m.last('error').message, /Mining level 10/);
  // rolls: low numbers give extra ore, a gem and the relic
  const ch = m.p.ch; ch.job.level = 80;
  const res = Gather.roll(ch, { kind: 'mining', tier: 1, zone: 'saltmarsh' }, false, () => 0.001);
  assert.equal(res.items.ore_t1, 3);
  assert.equal(res.items.gem_t1, 1);
  assert.equal(res.items.tidepearl, 1);
  const a = gatherSetup('fishing', 'human', { rng: () => 0.01 });
  a.p.ch.inventory.rod = 1;
  a.send({ t: 'gather.start', zone: 'mossbarrow', quick: true });
  a.clock.t += 3000;
  a.send({ t: 'gather.finish' });
  const d = a.last('gather.done');
  assert.ok(d.ambush);
  assert.ok(a.p.battle && !a.p.battle.over);
  assert.ok(a.p.ch.inventory.fish_t0 >= 1);
});

test('gathering: every zone can be mined, fish only where there is water, items exist', () => {
  const T = Gather.zoneTable();
  assert.equal(Object.keys(T).length, 12);
  assert.ok(Object.values(T).every(z => z.mining));
  assert.equal(Object.values(T).filter(z => z.fishing).length, 8);
  const D = require('../server/game/data');
  for (let t = 0; t < 10; t++) for (const id of [Gather.oreId(t), Gather.gemId(t), Gather.fishId(t)]) assert.ok(D.ITEMS[id], id);
  assert.ok(D.SHOP.includes('pickaxe') && D.SHOP.includes('rod'));
});

// ---------- jobs, step J3: brewing ----------
const Brew = require('../server/game/brew');

test('brewing: only Brewers brew, in a town, with the right level and ingredients', () => {
  const s = gatherSetup('smithing');
  s.send({ t: 'brew.start', recipe: 'tonic' });
  assert.match(s.last('error').message, /Only Brewers/);
  const b = gatherSetup('brewing');
  b.send({ t: 'brew.start', recipe: 'tonic' });
  assert.match(b.last('error').message, /missing ingredients/);
  b.p.ch.inventory.fish_t0 = 5; b.p.ch.inventory.reed = 5;
  b.send({ t: 'brew.start', recipe: 'brinetonic' });
  assert.match(b.last('error').message, /Brewing level 10/);
  const pos = b.p.ch.pos; b.p.ch.pos = { map: 'somewhere_wild', x: 0, y: 0 };
  b.send({ t: 'brew.start', recipe: 'tonic' });
  assert.match(b.last('error').message, /cauldron/);
  b.p.ch.pos = pos;
  b.send({ t: 'brew.start', recipe: 'tonic' });
  assert.equal(b.last('brew').game.recipe, 'tonic');
});

test('brewing: a brew uses ingredients, makes potions, gives XP; the mark adds one', () => {
  const b = gatherSetup('brewing', 'fae'); // Fae: +10% Brewing XP
  b.p.ch.inventory = { fish_t0: 2, reed: 2 };
  b.send({ t: 'brew.start', recipe: 'tonic' });
  b.clock.t += 2500;
  b.send({ t: 'brew.finish', tap: null });
  assert.equal(b.p.ch.inventory.tonic, 2);
  assert.equal(b.p.ch.inventory.fish_t0, 1);
  assert.equal(b.p.ch.job.xp, Math.round(Brew.BREW.xp(1) * 1.1 * Jobs.JOBS.brewing.xpMult));
  b.send({ t: 'brew.start', recipe: 'tonic' });
  const g = b.last('brew').game;
  b.clock.t += 2500;
  b.send({ t: 'brew.finish', tap: (g.mark[0] + g.mark[1]) / 2 });
  assert.equal(b.last('brew.done').hit, true);
  assert.equal(b.p.ch.inventory.tonic, 5);
  assert.equal(b.p.ch.inventory.fish_t0, undefined);
});

test('brewing: every recipe uses real items and makes a real item', () => {
  const D = require('../server/game/data');
  for (const [id, r] of Object.entries(Brew.RECIPES)) {
    assert.ok(D.ITEMS[r.makes], `${id} makes ${r.makes}`);
    for (const need of Object.keys(r.needs)) assert.ok(D.ITEMS[need], `${id} needs ${need}`);
  }
});

test('brewing: an elixir boosts stats for 10 fights, one at a time, and not in a fight', () => {
  const b = gatherSetup('brewing', 'human', { rng: () => 0.99 });
  const ch = b.p.ch;
  const before = C.stats(ch).atk;
  ch.inventory.elixir_might = 2; ch.inventory.elixir_guard = 1;
  b.send({ t: 'inv.use', item: 'elixir_might' });
  assert.deepEqual(ch.elixir, { id: 'elixir_might', fights: 10 });
  assert.ok(C.stats(ch).atk > before);
  for (let i = 0; i < 10; i++) { Combat.startBattle(ch, 'mossbarrow', () => 0.99); }
  assert.equal(ch.elixir.fights, 0);
  assert.ok(C.stats(ch).atk > before, 'still on during the 10th fight');
  Combat.startBattle(ch, 'mossbarrow', () => 0.99);
  assert.equal(ch.elixir, null);
  assert.equal(C.stats(ch).atk, before);
  b.send({ t: 'inv.use', item: 'elixir_might' });
  b.send({ t: 'inv.use', item: 'elixir_guard' });
  assert.equal(ch.elixir.id, 'elixir_guard');
  const bt = Combat.startBattle(ch, 'mossbarrow', () => 0.99);
  ch.inventory.elixir_might = 1;
  assert.throws(() => Combat.act(ch, bt, { type: 'item', item: 'elixir_might' }, () => 0.5), /before a fight/);
});

test('brewing: a Companion Feast gives bond and companion XP', () => {
  const ch = C.createCharacter('Feeder', 'human'); levelTo(ch, 10); // companions can't outlevel you
  const pet = C.makePet(ch, 'sludgepup', 1, 'common', 'p1');
  ch.pets.push(pet); ch.activePet = 'p1';
  ch.inventory.feast = 1;
  const xpBefore = pet.xp || 0, levelBefore = pet.level;
  C.feedPet(ch, 'p1', 'feast');
  assert.ok((pet.bondPts || 0) > 0 || (pet.bond || 1) > 1);
  assert.ok(pet.level > levelBefore || pet.xp > xpBefore);
  assert.equal(ch.inventory.feast, undefined);
  assert.throws(() => C.feedPet(ch, 'p1', 'tonic'), /won't eat/);
});

test('brewing: tame morsels give a small tame bonus, and only the best one counts', () => {
  const ch = C.createCharacter('Morsel', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  const t = b.foes[0];
  t.hp = Math.floor(t.maxHp * 0.5);
  const base = Combat.tameChance(ch, b, t);
  ch.inventory.morsel_wild = 2; ch.inventory.morsel_savory = 1;
  Combat.act(ch, b, { type: 'item', item: 'morsel_savory' }, () => 0.99);
  t.hp = Math.floor(t.maxHp * 0.5);
  const withSavory = Combat.tameChance(ch, b, t);
  assert.ok(Math.abs(withSavory - base - 0.05) < 1e-9, 'savory morsel adds 5%');
  Combat.act(ch, b, { type: 'item', item: 'morsel_wild' }, () => 0.99);
  t.hp = Math.floor(t.maxHp * 0.5);
  assert.equal(ch.inventory.morsel_wild, 1);
  assert.equal(Combat.tameChance(ch, b, t), withSavory, 'a weaker morsel does not stack');
  assert.ok(!require('../server/game/data').SHOP.includes('morsel_wild'), 'only Brewers make them');
});

test('Breeder job: levels add pens, shorter eggs, better odds, perks and XP', () => {
  const BR = require('../server/game/breeder');
  const T = D.TAME;
  const ch = C.createCharacter('Penny', 'elf');
  ch.level = 30; ch.gold = 50000; ch.inventory.beasttreat = 10; ch.stableSlots = 10;
  ch.job = { id: 'breeder', level: 1, xp: 0 };
  const mk = (uid, q) => { const p = C.makePet(ch, 'sludgepup', 30, q, uid); p.bond = 5; ch.stable.push(p); return p; };
  mk('a', 'rare'); mk('b', 'rare'); mk('c', 'rare'); mk('d', 'rare');
  // Lv 1: 1 pen, 8 hour eggs, 20% one step up
  assert.equal(BR.BREEDER.pens(1), 1); assert.equal(BR.BREEDER.pens(100), 5);
  const o1 = BR.qualityOdds(ch, T, 'rare', 'rare');
  assert.ok(Math.abs(o1.notable - 0.2) < 1e-9 && Math.abs(o1.rare - 0.8) < 1e-9);
  const r = C.breedPets(ch, 'a', 'b', 0, () => 0.5);
  assert.equal(r.egg.hatchAt, 8 * 3600e3);
  assert.ok(r.xp > 0);
  assert.throws(() => C.breedPets(ch, 'c', 'd', 0), /pen holds 1 egg/);
  // hatching pays XP, double for a new species
  const h1 = C.hatchEgg(ch, r.egg.eid, 8 * 3600e3);
  assert.equal(h1.xp, BR.BREEDER.xp.hatch(2) * 2);
  assert.deepEqual(ch.bredSpecies, ['sludgepup']);
  // Lv 100: 5 pens, 4 hour eggs, +10% up odds, 4% Mythic, twins, babies at bond 5
  ch.job.level = 100;
  const o100 = BR.qualityOdds(ch, T, 'rare', 'rare');
  assert.ok(Math.abs(o100.notable - 0.3) < 1e-9);
  assert.ok(Math.abs(BR.qualityOdds(ch, T, 'legendary', 'legendary').mythic - 0.04) < 1e-9);
  const r2 = C.breedPets(ch, 'c', 'd', 0, () => 0.05); // low roll: twins
  assert.equal(r2.eggs.length, 2);
  assert.equal(r2.egg.hatchAt, 4 * 3600e3);
  const h2 = C.hatchEgg(ch, r2.eggs[0].eid, 4 * 3600e3);
  assert.equal(h2.pet.bond, 5);
  assert.equal(h2.xp, BR.BREEDER.xp.hatch(D.TAME.qualities.findIndex(q => q.id === h2.pet.quality)), 'no first-species bonus twice');
  // non-Breeders can't hatch
  const other = C.createCharacter('Nope', 'human');
  other.eggs = [{ eid: 'x', id: 'sludgepup', quality: 'common', hatchAt: 0 }];
  assert.throws(() => C.hatchEgg(other, 'x', 1), /Only Breeders/);
});

test('Breeder orders: hire a Breeder to breed or hatch; the baby goes to the owner', () => {
  const { mk, world } = setup();
  const a = mk('owner'), b = mk('breeder');
  a.do({ t: 'char.create', name: 'Olen', race: 'human' });
  b.do({ t: 'char.create', name: 'Bree', race: 'elf' });
  const olen = world.online.get(a.id).ch, bree = world.online.get(b.id).ch;
  olen.level = 30; olen.gold = 1000; olen.stableSlots = 6;
  bree.level = 30; bree.gold = 5000; bree.inventory.beasttreat = 3;
  bree.job = { id: 'breeder', level: 50, xp: 0 }; // 3 pens
  for (const uid of ['x', 'y']) { const p = C.makePet(olen, 'sludgepup', 30, 'rare', uid); p.bond = 5; olen.stable.push(p); }
  // only Breeders breed
  a.do({ t: 'stable.breed', a: 'x', b: 'y' });
  assert.match(a.last('error').message, /Only Breeders/);
  // post a breeding order to Bree: the fee is held, the pair is promised
  a.do({ t: 'order.post', kind: 'breed', a: 'x', b: 'y', fee: 400, worker: 'bree' });
  assert.equal(olen.gold, 600);
  assert.ok(olen.stable.every(p => p.order));
  a.do({ t: 'pet.release', uid: 'x' });
  assert.match(a.last('error').message, /promised/);
  b.do({ t: 'order.list' });
  const ord = b.last('orders').orders[0];
  assert.equal(ord.kind, 'breed');
  b.do({ t: 'order.accept', id: ord.id });
  assert.equal(bree.gold, 5000 + 400 - 20 * 60, 'Breeder gets the fee and pays the pen');
  assert.ok(bree.eggs.length >= 1 && bree.eggs[0].for === 'Olen');
  assert.ok(olen.stable.every(p => !p.order && p.breeds === 1), 'parents stay with the owner');
  assert.ok(bree.job.xp > 0);
  // the Breeder hatches it later; the baby goes to Olen
  const t = world.now();
  bree.eggs.forEach(e => { e.hatchAt = t - 1; });
  b.do({ t: 'stable.hatch', eid: bree.eggs[0].eid });
  assert.equal(olen.pets.length + olen.stable.length, 3);
  assert.equal(olen.pets[0].level, 1);
  // a hatching order for an egg Olen owns, then cancelled: egg and gold come back
  olen.eggs = [{ eid: 'old', id: 'sludgepup', quality: 'common', hatchAt: 0 }];
  a.do({ t: 'order.post', kind: 'hatch', eid: 'old', fee: 50 });
  assert.equal(olen.eggs.length, 0); assert.equal(olen.gold, 550);
  a.do({ t: 'order.list' });
  const h = a.last('orders').orders.find(o => o.kind === 'hatch');
  a.do({ t: 'order.cancel', id: h.id });
  assert.equal(olen.eggs.length, 1); assert.equal(olen.gold, 600);
  // posted to any Breeder this time; Bree takes it and hatches it for Olen
  a.do({ t: 'order.post', kind: 'hatch', eid: 'old', fee: 50 });
  b.do({ t: 'order.list' });
  b.do({ t: 'order.accept', id: b.last('orders').orders.find(o => o.kind === 'hatch').id });
  b.do({ t: 'stable.hatch', eid: 'old' });
  assert.equal(olen.pets.length + olen.stable.length, 4);
});

test('Breeder XP from caring: fights won with a companion, its level-ups, feeding; no lure in the shop', () => {
  const BR = require('../server/game/breeder');
  assert.ok(!D.SHOP.includes('lure'), 'Bait Lure is out of the shop (Logan)');
  const ch = C.createCharacter('Carer', 'elf'); levelTo(ch, 20);
  ch.job = { id: 'breeder', level: 1, xp: 0 };
  const pet = C.makePet(ch, 'sludgepup', 9, 'common', 'p1');
  ch.pets.push(pet); ch.activePet = 'p1';
  const before = ch.job.level * 1e6 + ch.job.xp;
  C.petGainXp(ch, pet, C.petXpForLevel(pet.level)); // one companion level
  assert.ok(ch.job.level * 1e6 + ch.job.xp > before, 'companion level-up pays');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0, { foes: ['sludgepup'] });
  let guard = 0;
  while (!b.over && guard++ < 60) Combat.act(ch, b, { type: 'attack' }, () => 0.3);
  assert.ok(b.log.some(l => /Breeder XP for raising/.test(l)));
  assert.equal(BR.BREEDER.xp.fightWin(30), 15);
});

// ---------- smithing (J5) ----------
function smithSetup(level = 1) {
  const SM = require('../server/game/smith');
  const ch = C.createCharacter('Hammer', 'dwarf'); levelTo(ch, 10);
  ch.job = { id: 'smithing', level, xp: 0 };
  ch.pos = { map: 'reedhaven', x: 1, y: 1 };
  return { SM, ch };
}

test('smithing: only Smiths forge, at a forge; forged gear says who made it and caps at Notable', () => {
  const { SM, ch } = smithSetup(1);
  const other = C.createCharacter('Nope', 'human'); other.pos = ch.pos;
  assert.throws(() => SM.startForge(other, 'blade_t0', 0), /Only Smiths/);
  assert.throws(() => SM.startForge(ch, 'blade_t0', 0), /missing/);
  Object.assign(ch.inventory, { ore_t0: 8, hide: 2 });
  const g = SM.startForge(ch, 'blade_t0', 0, () => 0.5);
  assert.throws(() => SM.startForge(ch, 'blade_t1', 0), /level 10/);
  const res = SM.finishForge(ch, g, true, C.removeItem, () => 0.999);
  assert.match(res.item, /^g0_blade_(common|uncommon|rare|notable)~Hammer$/);
  assert.equal(ch.inventory.ore_t0, 4);
  const it = D.ITEMS[res.item];
  assert.equal(it.maker, 'Hammer');
  assert.match(it.desc, /Made by Hammer/);
  assert.deepEqual(it.stats, D.ITEMS[it.baseId].stats);
  // rarity never goes past Notable, even for a master on the mark
  ch.job.level = 100;
  for (let i = 0; i < 50; i++) { ch.inventory.ore_t0 = 4; ch.inventory.hide = 1; const r = SM.finishForge(ch, g, true, C.removeItem, Math.random); assert.ok(!/legendary|mythic/.test(r.item)); }
  // forged gear equips and counts
  C.addItem(ch, res.item, 1);
  C.equip(ch, res.item);
  assert.equal(ch.equipment.weapon, res.item);
});

test('smithing: tiered tools are needed for higher tier spots', () => {
  const GA = require('../server/game/gather');
  assert.equal(GA.GATHER.requireToolTier, true);
  const { SM } = smithSetup();
  assert.ok(SM.RECIPES.pickaxe_t3 && D.ITEMS.pickaxe_t3.tool === 'mining' && D.ITEMS.pickaxe_t3.tier === 3);
});

test('smithing: gem refining steps up a grade on the green zone, cracks into shards on a miss', () => {
  const { SM, ch } = smithSetup(10);
  ch.inventory.gem_t2 = 2;
  assert.throws(() => SM.startRefine(ch, 'gem_t2', 0), /level 25/);
  ch.job.level = 25;
  const g = SM.startRefine(ch, 'gem_t2', 0, () => 0.5);
  assert.ok(Math.abs((g.mark[1] - g.mark[0]) - 0.20) < 0.002, 'Cut zone is 20%');
  const hit = SM.finishRefine(ch, g, true, C.addItem, C.removeItem);
  assert.equal(hit.item, 'gem_t2_c'); assert.equal(ch.inventory.gem_t2_c, 1);
  const g2 = SM.startRefine(ch, 'gem_t2_c', 0, () => 0.5);
  assert.ok(Math.abs((g2.mark[1] - g2.mark[0]) - 0.12) < 0.002, 'Polished zone is 12%');
  const miss = SM.finishRefine(ch, g2, false, C.addItem, C.removeItem, () => 0.1);
  assert.equal(miss.shards, 3); assert.equal(ch.inventory.gem_t2_c, undefined);
  ch.inventory.gemshard_t2 = 5;
  SM.fuseShards(ch, 2, C.addItem, C.removeItem);
  assert.equal(ch.inventory.gem_t2, 2); assert.equal(ch.inventory.gemshard_t2, undefined);
});

test('smithing: gem setting +1 to +10, cracks, shattering; a One of One only breaks', () => {
  const { SM, ch } = smithSetup(50);
  const base = 'g4_plate_rare';
  C.addItem(ch, base, 1); ch.inventory.gem_t8_x = 1; ch.inventory.gem_t0 = 5; ch.gold = 10000;
  // success: +1 with a Radiant Frost Diamond (Defense)
  let r = SM.setGem(ch, base, 'gem_t8_x', D.ITEMS, C.addItem, C.removeItem, () => 0);
  assert.ok(r.ok); assert.equal(r.item, 'g4_plate_rare~~8x');
  const plus1 = D.ITEMS[r.item];
  assert.equal(plus1.plus, 1); assert.match(plus1.name, /\+1$/);
  const baseDef = D.ITEMS[base].stats.def;
  assert.equal(plus1.stats.def, Math.round(baseDef * 1.06) + SM.gemBonus(8, 4, 4).def);
  assert.equal(SM.setChance(0, 4), 1, 'Radiant adds 5 points');
  // three fails: two cracks, then it shatters into fragments
  r = SM.setGem(ch, r.item, 'gem_t0', D.ITEMS, C.addItem, C.removeItem, () => 0.999);
  assert.equal(r.cracks, 1);
  r = SM.setGem(ch, r.item, 'gem_t0', D.ITEMS, C.addItem, C.removeItem, () => 0.999);
  assert.equal(r.cracks, 2); assert.match(D.ITEMS[r.item].desc, /2 cracks/);
  r = SM.setGem(ch, r.item, 'gem_t0', D.ITEMS, C.addItem, C.removeItem, () => 0.999);
  assert.ok(r.shattered); assert.equal(ch.inventory.fragment, 3);
  assert.ok(!Object.keys(ch.inventory).some(id => id.startsWith('g4_plate')));
  // a One of One breaks into a relic instead of vanishing
  C.addItem(ch, 'oo_tuskbreaker~~~2', 1);
  r = SM.setGem(ch, 'oo_tuskbreaker~~~2', 'gem_t0', D.ITEMS, C.addItem, C.removeItem, () => 0.999);
  assert.ok(r.broken); assert.equal(r.item, 'oo_tuskbreaker~~~B');
  assert.equal(D.ITEMS[r.item].type, 'relic');
  assert.ok(D.ITEMS[r.item].unique);
  // junk ids don't resolve
  assert.equal(D.ITEMS['g4_plate_rare~~9z'], undefined);
  assert.equal(D.ITEMS['tonic~Hammer'], undefined);
});

test('smithing: world handlers forge, refine and set through the server', () => {
  const { mk, world } = setup();
  const a = mk('smith');
  a.do({ t: 'char.create', name: 'Anvil', race: 'dwarf' });
  const ch = world.online.get(a.id).ch;
  ch.job = { id: 'smithing', level: 50, xp: 0 };
  Object.assign(ch.inventory, { ore_t0: 4, hide: 1, gem_t0: 1 });
  a.do({ t: 'forge.start', recipe: 'blade_t0' });
  assert.ok(a.last('forge'));
  a.do({ t: 'forge.finish', tap: null });
  // too soon: the server refuses
  assert.match(a.last('error').message, /Not done/);
});

test('job trainers: XP stops at every 10 levels until you pay the trainer', () => {
  const ch = C.createCharacter('Trainee', 'human'); levelTo(ch, 5);
  C.chooseJob(ch, 'mining');
  C.gainJobXp(ch, 1e7);
  assert.equal(ch.job.level, 10, 'stops at 10');
  assert.equal(ch.job.xp, Jobs.jobXpForLevel(10), 'bar is full');
  assert.equal(C.selfView(ch).job.needsTraining, true);
  assert.equal(C.selfView(ch).job.trainFee, 2000);
  ch.gold = 100;
  assert.throws(() => Jobs.train(ch), /2000 gold/);
  ch.gold = 5000;
  const { fee } = Jobs.train(ch);
  assert.equal(fee, 2000); assert.equal(ch.gold, 3000);
  assert.equal(ch.job.level, 11, 'the full bar spends right away');
  C.gainJobXp(ch, 1e9);
  assert.equal(ch.job.level, 20);
  assert.equal(Jobs.trainFee(ch.job), 4500);
  ch.job.trained = 8; ch.job.level = 90;
  assert.equal(Jobs.trainFee(ch.job), 50000, '50,000 to go past 90');
  // old saves keep the levels they already have
  assert.equal(Jobs.trainCap({ id: 'mining', level: 52, xp: 0 }), 60);
});

// ---------- advanced crafting (J6) ----------
test('J6: hidden recipes need their scroll; scrolls drop from elites and bosses; only the right job learns', () => {
  const SC = require('../server/game/scrolls'), BR = require('../server/game/brew');
  assert.deepEqual(SC.HIDDEN.map(h => h.id).sort(), ['elixir_hoard', 'elixir_insight', 'gemlens', 'polish']);
  const ch = C.createCharacter('Seer', 'fae'); levelTo(ch, 10);
  ch.job = { id: 'brewing', level: 60, xp: 0, trained: 9 }; ch.pos = { map: 'reedhaven', x: 1, y: 1 }; ch.gold = 1000;
  Object.assign(ch.inventory, { fish_t4: 1, sporedust: 2, wildessence: 1 });
  assert.throws(() => BR.start(ch, 'elixir_insight', 0), /haven't learned/);
  // drops: never from normal monsters, sometimes from elites and bosses
  assert.equal(SC.roll('normal', 50, () => 0), null);
  assert.equal(SC.roll('elite', 50, () => 0.5), null);
  assert.ok(SC.roll('boss', 50, () => 0.01));
  assert.equal(SC.roll('elite', 1, () => 0), 'scroll_polish', 'low monsters drop the lowest hidden recipe');
  // a Smith can't learn a Brewer scroll
  const smith = C.createCharacter('Hammy', 'dwarf'); smith.job = { id: 'smithing', level: 50, xp: 0 }; smith.inventory.scroll_elixir_insight = 1;
  assert.throws(() => SC.learn(smith, 'scroll_elixir_insight'), /Only a Brewer/);
  ch.inventory.scroll_elixir_insight = 1;
  SC.learn(ch, 'scroll_elixir_insight');
  assert.deepEqual(ch.recipes, ['elixir_insight']);
  assert.ok(BR.start(ch, 'elixir_insight', 0, () => 0.5));
  // Elixir of Insight raises fight XP
  assert.deepEqual(D.ITEMS.elixir_insight.elixir, { xpMult: 0.15 });
});

test('J6: gold sinks: high-tier station fees and gem setting fees', () => {
  const SM = require('../server/game/smith'), BR = require('../server/game/brew');
  assert.equal(SM.stationFee(SM.RECIPES.blade_t4), 0, 'no fee below tier 6');
  assert.ok(SM.stationFee(SM.RECIPES.blade_t5) > 0);
  const ch = C.createCharacter('Feeder', 'dwarf'); levelTo(ch, 60);
  ch.job = { id: 'smithing', level: 60, xp: 0 }; ch.pos = { map: 'reedhaven', x: 1, y: 1 }; ch.gold = 0;
  Object.assign(ch.inventory, { ore_t5: 4, scarabshell: 1 });
  assert.throws(() => SM.startForge(ch, 'blade_t5', 0), /forge fee/);
  ch.gold = 1000;
  const g = SM.startForge(ch, 'blade_t5', 0, () => 0.5);
  const r = SM.finishForge(ch, g, false, C.removeItem, () => 0.5);
  assert.equal(ch.gold, 1000 - r.fee);
  assert.equal(SM.SMITH.setFee(1, 0), 125); assert.equal(SM.SMITH.setFee(10, 9), 35000);
  const brewR = BR.RECIPES.elixir_fortune;
  assert.ok(BR.recipeList().find(x => x.id === 'elixir_fortune').fee > 0 && brewR.level >= 50);
});

test('J6: crafted rarity table; relic catalysts for Experts; Grandmasters never make Common', () => {
  const SM = require('../server/game/smith');
  const ch = C.createCharacter('Cat', 'dwarf'); levelTo(ch, 60);
  ch.job = { id: 'smithing', level: 74, xp: 0 }; ch.pos = { map: 'reedhaven', x: 1, y: 1 }; ch.gold = 5000;
  Object.assign(ch.inventory, { ore_t0: 40, hide: 10, bogpearl: 2 });
  assert.throws(() => SM.startForge(ch, 'blade_t0', 0, () => 0.5, 'bogpearl'), /level 75/);
  ch.job.level = 75;
  assert.throws(() => SM.startForge(ch, 'blade_t0', 0, () => 0.5, 'fang'), /relic/);
  const g = SM.startForge(ch, 'blade_t0', 0, () => 0.5, 'bogpearl');
  // roll 0.70 lands in Rare on the catalyst table (25 / 40 / 25 / 10) but Uncommon on the skilled one
  const r = SM.finishForge(ch, g, false, C.removeItem, () => 0.70);
  assert.match(r.item, /_rare~/); assert.equal(ch.inventory.bogpearl, 1);
  ch.job.level = 100;
  const g2 = SM.startForge(ch, 'blade_t0', 0, () => 0.5);
  const r2 = SM.finishForge(ch, g2, false, C.removeItem, () => 0.0);
  assert.match(r2.item, /_uncommon~/, 'Grandmasters never make Common');
});

test("J6: Smith's Polish mends a crack; a Gem Lens adds 10 points", () => {
  const SM = require('../server/game/smith');
  const ch = C.createCharacter('Mendy', 'dwarf');
  ch.job = { id: 'smithing', level: 60, xp: 0 }; ch.pos = { map: 'reedhaven', x: 1, y: 1 }; ch.gold = 10000;
  C.addItem(ch, 'g1_ring_rare~~~2', 1); ch.inventory.smithpolish = 1;
  const next = SM.mendCrack(ch, 'g1_ring_rare~~~2', D.ITEMS, C.addItem, C.removeItem);
  assert.equal(next, 'g1_ring_rare~~~1'); assert.equal(D.ITEMS[next].cracks, 1);
  ch.inventory.gemlens = 1; ch.inventory.gem_t0 = 1;
  const r = SM.setGem(ch, next, 'gem_t0', D.ITEMS, C.addItem, C.removeItem, () => 0.5, { lens: true });
  assert.ok(Math.abs(r.chance - 1) < 1e-9, '95% + 10 points, capped at 100%');
  assert.equal(ch.inventory.gemlens, undefined);
});

test('J6 over the network: read a scroll from the bag, train with the job trainer, discovered recipes in content', () => {
  const { mk, world, store } = setup();
  const a = mk('reader');
  a.do({ t: 'char.create', name: 'Quill', race: 'fae' });
  const ch = world.online.get(a.id).ch;
  levelTo(ch, 5); C.chooseJob(ch, 'brewing'); ch.gold = 2400;
  ch.inventory.scroll_elixir_hoard = 1;
  a.do({ t: 'inv.use', item: 'scroll_elixir_hoard' });
  assert.deepEqual(ch.recipes, ['elixir_hoard']);
  assert.equal(ch.inventory.scroll_elixir_hoard, undefined);
  C.gainJobXp(ch, 1e7);
  a.do({ t: 'job.train' });
  assert.equal(ch.gold, 400);
  assert.ok(ch.job.level > 10);
  assert.deepEqual(world.staticContent().discovered, []);
  store.q.discover.run('elixir_hoard', 'Quill', 1);
  assert.deepEqual(world.staticContent().discovered, ['elixir_hoard']);
});

test('J7 trading post: NPC pays 30%, paid listing time, bids held, accept/deny, expiry to the box', () => {
  const { mk, world } = setup();
  assert.equal(D.SELL_RATE, 0.3);
  assert.equal(D.listingFee(100, '12h'), 5); assert.equal(D.listingFee(10000, '7d'), 700); assert.equal(D.listingFee(1000, '3d'), 40);
  const a = mk('seller'), b = mk('bidder'), c = mk('other');
  a.do({ t: 'char.create', name: 'Sela', race: 'human' });
  b.do({ t: 'char.create', name: 'Bido', race: 'human' });
  c.do({ t: 'char.create', name: 'Cora', race: 'human' });
  const sela = world.online.get(a.id).ch, bido = world.online.get(b.id).ch, cora = world.online.get(c.id).ch;
  sela.gold = 1000; bido.gold = 1000; cora.gold = 1000;
  sela.inventory.ore_t1 = 20;
  a.do({ t: 'market.list', item: 'ore_t1', qty: 10, price: 500, duration: '3d' });
  assert.equal(sela.gold, 1000 - 25, '3 days: 4% of 500 = 20, floor 25');
  let l = a.last('market').listings[0];
  assert.ok(l.left > 71 * 3600e3);
  // bids hold gold; a bid at the asking price is refused (buy it instead)
  b.do({ t: 'market.bid', id: l.id, amount: 500 });
  assert.match(b.last('error').message, /just buy it/);
  b.do({ t: 'market.bid', id: l.id, amount: 300 });
  c.do({ t: 'market.bid', id: l.id, amount: 350 });
  assert.equal(bido.gold, 700); assert.equal(cora.gold, 650);
  b.do({ t: 'market.bid', id: l.id, amount: 400 }); // raise: only the difference is held
  assert.equal(bido.gold, 600);
  a.do({ t: 'market.browse' });
  l = a.last('market').listings[0];
  assert.equal(l.topBid, 400); assert.equal(l.bids.length, 2);
  // seller says no to Cora: her gold is back
  a.do({ t: 'market.bidDeny', id: l.bids.find(x => x.bidder === 'Cora').id });
  assert.equal(cora.gold, 1000);
  c.do({ t: 'market.bid', id: l.id, amount: 380 });
  // seller takes Bido's bid: 5% tax, Cora refunded, item waits in Bido's box
  a.do({ t: 'market.bidAccept', id: l.bids.find(x => x.bidder === 'Bido').id });
  assert.equal(sela.gold, 975 + 400 - 20);
  assert.equal(cora.gold, 1000);
  assert.equal(bido.gold, 600);
  b.do({ t: 'market.browse' });
  const box = b.last('market').box;
  assert.equal(box.length, 1); assert.equal(box[0].item, 'ore_t1'); assert.equal(box[0].qty, 10);
  b.do({ t: 'box.claim', id: 'all' });
  assert.equal(bido.inventory.ore_t1, 10);
  // buy now refunds open bids and taxes the seller
  a.do({ t: 'market.list', item: 'ore_t1', qty: 5, price: 200, duration: '12h' });
  l = a.last('market').listings[0];
  c.do({ t: 'market.bid', id: l.id, amount: 100 });
  b.do({ t: 'market.buy', id: l.id });
  assert.equal(cora.gold, 1000, 'outbid by a buyout: refunded');
  assert.equal(bido.gold, 400);
  // a listing that runs out goes back to the seller's box and refunds bids
  a.do({ t: 'market.list', item: 'ore_t1', qty: 5, price: 200, duration: '12h' });
  l = a.last('market').listings[0];
  c.do({ t: 'market.bid', id: l.id, amount: 150 });
  const t0 = world.now(); world.now = () => t0 + 13 * 3600e3;
  a.do({ t: 'market.browse' });
  assert.equal(a.last('market').listings.length, 0);
  assert.equal(cora.gold, 1000);
  assert.equal(a.last('market').box[0].item, 'ore_t1');
  a.do({ t: 'box.claim', id: a.last('market').box[0].id });
  assert.equal(sela.inventory.ore_t1, 5);
  // NPC sale pays 30%
  const g = sela.gold; a.do({ t: 'shop.sell', item: 'ore_t1', qty: 5 });
  assert.equal(sela.gold, g + Math.max(1, Math.floor(D.ITEMS.ore_t1.price * 0.3)) * 5);
});

test('J7 crafting orders: hire a Smith to forge or set a gem, a Brewer to brew; results go to the box', () => {
  const { mk, world } = setup();
  const a = mk('cust'), s = mk('smith'), w = mk('brewer');
  a.do({ t: 'char.create', name: 'Cust', race: 'human' });
  s.do({ t: 'char.create', name: 'Anvil', race: 'dwarf' });
  w.do({ t: 'char.create', name: 'Brewa', race: 'elf' });
  const cust = world.online.get(a.id).ch, anvil = world.online.get(s.id).ch, brewa = world.online.get(w.id).ch;
  anvil.job = { id: 'smithing', level: 60, xp: 0, trained: 9 }; brewa.job = { id: 'brewing', level: 30, xp: 0, trained: 9 };
  cust.gold = 2000; anvil.gold = 1000;
  // missing materials: refused
  a.do({ t: 'order.post', kind: 'craft', recipe: 'blade_t0', fee: 50 });
  assert.match(a.last('error').message, /materials/);
  Object.assign(cust.inventory, { ore_t0: 4, hide: 1 });
  a.do({ t: 'order.post', kind: 'craft', recipe: 'blade_t0', fee: 50, worker: 'Brewa' });
  assert.match(a.last('error').message, /not a Smith/);
  a.do({ t: 'order.post', kind: 'craft', recipe: 'blade_t0', fee: 50 });
  assert.equal(cust.gold, 1950); assert.ok(!cust.inventory.ore_t0);
  // a Brewer can't see or take it
  w.do({ t: 'order.list' });
  assert.equal(w.last('orders').orders.length, 0);
  s.do({ t: 'order.list' });
  const ord = s.last('orders').orders[0];
  assert.match(ord.info, /Forge/);
  s.do({ t: 'order.accept', id: ord.id });
  assert.equal(anvil.gold, 1050);
  assert.ok(anvil.job.xp > 0);
  assert.ok(!anvil.inventory.ore_t0, 'the smith used the held materials, not their own');
  a.do({ t: 'market.browse' });
  const made = a.last('market').box[0];
  assert.match(made.item, /^g0_blade_\w+~Anvil$/);
  // gem setting order
  a.do({ t: 'box.claim', id: made.id });
  cust.inventory.gem_t0 = 1;
  a.do({ t: 'order.post', kind: 'gemset', item: made.item, gem: 'gem_t0', fee: 30, worker: 'Anvil' });
  assert.ok(!cust.inventory[made.item] && !cust.inventory.gem_t0);
  s.do({ t: 'order.list' });
  s.do({ t: 'order.accept', id: s.last('orders').orders[0].id });
  a.do({ t: 'market.browse' });
  assert.match(a.last('market').box[0].item, /^g0_blade_\w+~Anvil~/, 'the gemmed (or cracked) gear comes back');
  // a cancelled craft order hands everything back
  Object.assign(cust.inventory, { herb: 10 });
  const brewRecipe = Object.entries(require('../server/game/brew').RECIPES).find(([, r]) => !r.hidden && r.level <= 30);
  for (const [id, n] of Object.entries(brewRecipe[1].needs)) cust.inventory[id] = n;
  a.do({ t: 'order.post', kind: 'craft', recipe: brewRecipe[0], fee: 20 });
  a.do({ t: 'order.list' });
  const bo = a.last('orders').orders.find(o => o.kind === 'craft');
  assert.match(bo.info, /Brew/);
  const before = cust.gold;
  a.do({ t: 'order.cancel', id: bo.id });
  assert.equal(cust.gold, before + 20);
  a.do({ t: 'market.browse' });
  assert.ok(a.last('market').box.some(x => x.item === Object.keys(brewRecipe[1].needs)[0]));
});

test('J8 Masterwork: Legendary/Mythic/One of One forging, weekly tries, scroll kept on a fail', () => {
  const MW = require('../server/game/masterwork');
  const ch = C.createCharacter('Grand', 'dwarf'); ch.pos = { map: 'reedhaven', x: 1, y: 1 };
  ch.job = { id: 'smithing', level: 70, xp: 0, trained: 9 };
  const kit = () => Object.assign(ch.inventory, { scroll_mwl_blade: 1, fragment: 40, emberking_trophy: 1, bogpearl: 1, tidepearl: 1, gem_t2_f: 1 });
  kit(); ch.gold = 60000;
  assert.throws(() => MW.plan(ch, 'scroll_mwl_blade', 'emberking', 0), /level 75/);
  ch.job.level = 75;
  assert.throws(() => MW.plan(ch, 'scroll_mwl_blade', null, 0), /trophy/);
  ch.inventory.gem_t2_f = 0;
  assert.throws(() => MW.plan(ch, 'scroll_mwl_blade', 'emberking', 0), /Flawless/);
  ch.inventory.gem_t2_f = 1;
  const pl = MW.plan(ch, 'scroll_mwl_blade', 'emberking', 0);
  assert.equal(pl.makes, 'g9_blade_legendary', 'the trophy sets the tier');
  // a fail spends everything but the scroll
  const fail = MW.attempt(ch, 'scroll_mwl_blade', 'emberking', 0, C.removeItem, () => 0.99);
  assert.equal(fail.ok, false); assert.equal(fail.near, 'far');
  assert.equal(ch.inventory.scroll_mwl_blade, 1); assert.ok(!ch.inventory.fragment); assert.equal(ch.gold, 35000);
  kit(); ch.inventory.scroll_mwl_blade = 1;
  assert.throws(() => MW.plan(ch, 'scroll_mwl_blade', 'emberking', 3 * 86400e3), /next Legendary try is in 4 days/);
  const ok = MW.attempt(ch, 'scroll_mwl_blade', 'emberking', 8 * 86400e3, C.removeItem, () => 0.1);
  assert.equal(ok.item, 'g9_blade_legendary~Grand');
  assert.ok(!ch.inventory.scroll_mwl_blade, 'scroll used up on success');
  assert.equal(D.ITEMS[ok.item].rarity, 'legendary');
  // Mythic needs Smith 100, 100 Mythic Fragments, 3 trophies, 5 relics
  ch.job.level = 100; ch.gold = 200000;
  Object.assign(ch.inventory, { scroll_mwm_ring: 1, fragment_m: 100, mudjaw_trophy: 3, bogpearl: 5, gem_t0_x: 1 });
  const m = MW.attempt(ch, 'scroll_mwm_ring', 'mudjaw', 0, C.removeItem, () => 0.05);
  assert.equal(m.item, 'g0_ring_mythic~Grand');
  // One of One: only while nobody owns it
  Object.assign(ch.inventory, { scroll_oo_tuskbreaker: 1, mudjaw_shard: 25, mudjaw_trophy: 1, gem_t0_f: 1 }); ch.gold = 300000;
  assert.throws(() => MW.plan(ch, 'scroll_oo_tuskbreaker', null, 0, null, () => false), /already owns/);
  const oo = MW.attempt(ch, 'scroll_oo_tuskbreaker', null, 0, C.removeItem, () => 0.01, null, () => true);
  assert.equal(oo.ok, true); assert.equal(oo.item, 'oo_tuskbreaker'); assert.ok(oo.oneOfOne);
});

test('J8: salvage, boss drops, restoring a broken One of One (also by order)', () => {
  const MW = require('../server/game/masterwork');
  const B = require('../server/game/bestiary');
  // bosses drop their shards and fragments; elites drop Legendary Fragments sometimes
  const bossDrops = B.dropsFor(B.ZONE_DEFS[Object.keys(B.ZONE_DEFS).find(z => B.ZONE_DEFS[z].boss === 'mudjaw')], 'boss').map(d => d[0]);
  assert.ok(bossDrops.includes('mudjaw_shard') && bossDrops.includes('fragment') && bossDrops.includes('fragment_m'));
  assert.ok(MW.rollScrolls('mudjaw', () => 0.001).includes('scroll_oo_tuskbreaker'));
  const ch = C.createCharacter('Grand', 'dwarf'); ch.pos = { map: 'reedhaven', x: 1, y: 1 };
  ch.job = { id: 'smithing', level: 100, xp: 0, trained: 9 };
  C.addItem(ch, 'g3_bow_notable', 1);
  assert.deepEqual(MW.salvage(ch, 'g3_bow_notable', D.ITEMS, C.addItem, C.removeItem), { item: 'fragment', qty: 3 });
  C.addItem(ch, 'g3_bow_rare', 1);
  assert.throws(() => MW.salvage(ch, 'g3_bow_rare', D.ITEMS, C.addItem, C.removeItem), /Notable/);
  // restore, through a world order from a non-Smith owner
  const { mk, world } = setup();
  const a = mk('owner'), s = mk('grand');
  a.do({ t: 'char.create', name: 'Ownr', race: 'human' });
  s.do({ t: 'char.create', name: 'Grand', race: 'dwarf' });
  const ownr = world.online.get(a.id).ch, grand = world.online.get(s.id).ch;
  grand.job = { id: 'smithing', level: 100, xp: 0, trained: 9 };
  const broken = 'oo_tuskbreaker~~~B';
  assert.ok(D.ITEMS[broken].broken);
  Object.assign(ownr.inventory, { [broken]: 1, mudjaw_shard: 10, mudjaw_trophy: 1 }); ownr.gold = 151000;
  a.do({ t: 'order.post', kind: 'restore', item: broken, fee: 500 });
  assert.equal(ownr.gold, 500);
  s.do({ t: 'order.list' });
  const goldBefore = grand.gold;
  s.do({ t: 'order.accept', id: s.last('orders').orders[0].id });
  assert.equal(grand.gold, goldBefore + 500, 'the Smith gets the fee; the owner paid the restoring');
  a.do({ t: 'market.browse' });
  assert.equal(a.last('market').box[0].item, 'oo_tuskbreaker');
});

test('J8 world: Masterwork forge handler announces and awards a One of One once', () => {
  const { mk, world } = setup();
  const s = mk('grand');
  s.do({ t: 'char.create', name: 'Grand', race: 'dwarf' });
  const ch = world.online.get(s.id).ch;
  ch.job = { id: 'smithing', level: 100, xp: 0, trained: 9 };
  world.rng = () => 0.01;
  Object.assign(ch.inventory, { scroll_oo_tuskbreaker: 1, mudjaw_shard: 25, mudjaw_trophy: 1, gem_t0_f: 1 }); ch.gold = 300000;
  s.do({ t: 'masterwork.forge', scroll: 'scroll_oo_tuskbreaker' });
  const done = s.last('masterwork.done');
  assert.ok(done && done.ok, JSON.stringify(s.last('error')));
  assert.equal(ch.inventory.oo_tuskbreaker, 1);
  // nobody can forge a second copy
  ch.masterwork = {};
  Object.assign(ch.inventory, { scroll_oo_tuskbreaker: 1, mudjaw_shard: 25, mudjaw_trophy: 1, gem_t0_f: 1 }); ch.gold = 300000;
  s.do({ t: 'masterwork.forge', scroll: 'scroll_oo_tuskbreaker' });
  assert.match(s.last('error').message, /already owns/);
  // Legendary goes to the bag with the maker's name
  Object.assign(ch.inventory, { scroll_mwl_plate: 1, fragment: 40, mudjaw_trophy: 1, bogpearl: 2, gem_t0_f: 1 });
  s.do({ t: 'masterwork.forge', scroll: 'scroll_mwl_plate', boss: 'mudjaw' });
  assert.equal(s.last('masterwork.done').item, 'g0_plate_legendary~Grand');
});

test('supply orders: gold held up front, partial fills pay the filler, items go to the box', () => {
  const { mk, world } = setup();
  const s = mk('smith'), m = mk('miner');
  s.do({ t: 'char.create', name: 'Anvil', race: 'dwarf' });
  m.do({ t: 'char.create', name: 'Digby', race: 'orc' });
  const anvil = world.online.get(s.id).ch, digby = world.online.get(m.id).ch;
  anvil.gold = 1000; digby.gold = 0; digby.inventory.ore_t2 = 30;
  s.do({ t: 'supply.post', item: 'hide', qty: 5, price: 2 });
  assert.match(s.last('error').message, /ore, gems and fish/);
  s.do({ t: 'supply.post', item: 'ore_t2', qty: 50, price: 12 });
  assert.equal(anvil.gold, 400);
  const o = m.last('market') ? null : null; m.do({ t: 'market.browse' });
  const so = m.last('market').supply[0];
  assert.equal(so.left, 50);
  m.do({ t: 'supply.fill', id: so.id, qty: 20 });
  assert.equal(digby.gold, 240 - 12, '5% tax');
  assert.equal(digby.inventory.ore_t2, 10);
  s.do({ t: 'market.browse' });
  assert.equal(s.last('market').box[0].qty, 20);
  assert.equal(s.last('market').supply[0].left, 30);
  s.do({ t: 'supply.cancel', id: so.id });
  assert.equal(anvil.gold, 400 + 30 * 12);
});

test('shops: each shop has its own stock, and you buy only where you stand', () => {
  const { mk, world } = setup();
  const a = mk('buyer');
  a.do({ t: 'char.create', name: 'Buyer', race: 'human' });
  const ch = world.online.get(a.id).ch; ch.gold = 1000;
  assert.ok(D.SHOPS.weapons.items.includes('g1_blade_common'));
  for (const s of Object.values(D.SHOPS)) for (const id of s.items) {
    assert.ok(D.ITEMS[id], id);
    assert.ok(!/^(ore|gem|fish)_t/.test(id), 'ore, gems and fish only come from players');
    assert.ok(!D.ITEMS[id].rarity || ['common', 'rare'].includes(D.ITEMS[id].rarity) || !D.ITEMS[id].stats, id);
  }
  a.do({ t: 'shop.buy', item: 'tonic', qty: 1 });
  assert.equal(ch.inventory.tonic, 4, 'the trader works from the town quick menu');
  a.do({ t: 'shop.buy', item: 'g1_blade_common', qty: 1, shop: 'weapons' });
  assert.match(a.last('error').message, /Walk into that shop/);
  world.online.get(a.id).atShop = { id: 'weapons', map: ch.pos.map };
  a.do({ t: 'shop.buy', item: 'g1_blade_common', qty: 1, shop: 'weapons' });
  assert.equal(ch.inventory.g1_blade_common, 1);
  a.do({ t: 'shop.buy', item: 'tonic', qty: 1, shop: 'weapons' });
  assert.match(a.last('error').message, /doesn't sell that/);
});

test('crafting pace: Smithing and Brewing take about 300 busy hours to level 100', () => {
  const G = require('../server/game/gear'), SM = require('../server/game/smith'), BR = require('../server/game/brew');
  const tierAt = L => { let t = 0; G.TIER_LEVEL.forEach((lv, i) => { if (L >= lv) t = i; }); return t; };
  const recLv = L => Math.max(...Object.values(BR.RECIPES).filter(r => r.level <= L && !r.hidden).map(r => r.level));
  const hours = (xp, mult) => { let t = 0; for (let L = 1; L < 100; L++) t += Jobs.jobXpForLevel(L) / (xp(L) * mult * 400); return t; };
  const smith = hours(L => SM.SMITH.xp(tierAt(L)), Jobs.JOBS.smithing.xpMult);
  const brew = hours(L => BR.BREW.xp(recLv(L)), Jobs.JOBS.brewing.xpMult);
  assert.ok(smith > 250 && smith < 350, `Smithing ${smith}`);
  assert.ok(brew > 250 && brew < 350, `Brewing ${brew}`);
});
