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
    assert.equal(Object.values(r.bonus).reduce((a, b) => a + b, 0), 6, id);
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
  assert.throws(() => C.spendPoints(ch, { str: 200 }), /can only reach 150/);
  C.spendPoints(ch, { str: 130 }); // 5 start + 145 own = 150, allowed
  assert.equal(ch.alloc.str, 145);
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
  Combat.act(ch, b, { type: 'attack' }, () => 0.99); // no crit, no dodge, monster survives? force:
  if (!b.over) { ch.hp = 1; Combat.act(ch, b, { type: 'attack' }, () => 0.99); }
  assert.equal(b.result, 'defeat');
  assert.equal(ch.gold, 90);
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
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0); // first monster: sludgepup
  assert.equal(b.monster.id, 'sludgepup');
  let guard = 0;
  while (!b.over && guard++ < 50) Combat.act(ch, b, { type: 'attack' }, () => 0.1);
  assert.equal(b.result, 'victory');
  assert.ok(ch.xp > 0 && ch.gold > 25);
  assert.ok(ch.inventory.reed >= 1);
});

test('combat: taming a weakened creature adds a companion', () => {
  const ch = C.createCharacter('Dax', 'human');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0);
  b.monster.hp = 1;
  Combat.act(ch, b, { type: 'tame' }, () => 0.1);
  assert.equal(b.result, 'tamed');
  assert.equal(ch.pets.length, 1);
  assert.equal(ch.activePet, ch.pets[0].uid);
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
  assert.equal(a.last('state').me.gold, 45);
  assert.ok(a.inbox.some(m => m.t === 'toast' && m.message.includes('Bren bought')));
  // offline seller still gets paid
  a.do({ t: 'market.list', item: 'tonic', qty: 1, price: 3 });
  const l2 = a.last('market').listings[0];
  world.disconnect(a.id, world.online.get(a.id).send);
  b.do({ t: 'market.buy', id: l2.id });
  const row = world.store.q.charByName.get('Alia');
  assert.equal(JSON.parse(row.data).gold, 48);
});

test('world: clan founding and private clan chat', () => {
  const { mk, world } = setup();
  const a = mk('alice'), b = mk('bob'), c = mk('cara');
  a.do({ t: 'char.create', name: 'Alia', race: 'human', cls: 'warden' });
  b.do({ t: 'char.create', name: 'Bren', race: 'human', cls: 'warden' });
  c.do({ t: 'char.create', name: 'Cass', race: 'human', cls: 'warden' });
  world.online.get(a.id).ch.gold = 200;
  a.do({ t: 'clan.create', name: 'Reed Wardens', tag: 'rw' });
  const clan = a.last('state').clan;
  assert.equal(clan.tag, 'RW');
  b.do({ t: 'clan.join', id: clan.id });
  assert.deepEqual(b.last('state').clan.members.sort(), ['Alia', 'Bren']);
  world.online.get(b.id).lastChat = 0;
  b.do({ t: 'chat.send', channel: 'clan', text: 'secret plan' });
  assert.ok(a.inbox.some(m => m.t === 'chat' && m.message.text === 'secret plan'));
  assert.ok(!c.inbox.some(m => m.t === 'chat' && m.message.text === 'secret plan'));
  a.do({ t: 'clan.leave' });
  assert.equal(b.last('state').clan.leader, 'Bren');
});

test('network: two players sign up, see each other, and chat', async () => {
  const app = createServer({ dbFile: ':memory:' });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const reg = async (u) => (await (await fetch(`${base}/api/register`, { method: 'POST', body: JSON.stringify({ username: u, password: 'password123' }) })).json()).token;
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
    assert.ok(st.battle.monster.name);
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
