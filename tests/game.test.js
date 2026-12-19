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
  const ch = C.createCharacter('Ashe', 'human', 'warden');
  assert.equal(ch.level, 1);
  assert.equal(ch.inventory.tonic, 3);
  assert.equal(ch.hp, C.stats(ch).hp);
  assert.throws(() => C.createCharacter('x', 'human', 'warden'), C.GameError);
  assert.throws(() => C.createCharacter('Okay', 'gnome', 'warden'), C.GameError);
});

test('leveling up and class evolution at level 10', () => {
  const ch = C.createCharacter('Bram', 'orc', 'duelist');
  let total = 0; for (let l = 1; l < 10; l++) total += C.xpForLevel(l);
  const log = C.gainXp(ch, total);
  assert.equal(ch.level, 10);
  assert.equal(C.title(ch), 'Bladedancer');
  assert.ok(log.some(l => l.includes('Bladedancer')));
});

test('combat: attacking until victory gives xp, gold and loot', () => {
  const ch = C.createCharacter('Cor', 'orc', 'warden');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0); // first monster: sludgepup
  assert.equal(b.monster.id, 'sludgepup');
  let guard = 0;
  while (!b.over && guard++ < 50) Combat.act(ch, b, { type: 'attack' }, () => 0.1);
  assert.equal(b.result, 'victory');
  assert.ok(ch.xp > 0 && ch.gold > 25);
  assert.ok(ch.inventory.reed >= 1);
});

test('combat: taming a weakened creature adds a companion', () => {
  const ch = C.createCharacter('Dax', 'human', 'stalker');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0);
  b.monster.hp = 1;
  Combat.act(ch, b, { type: 'tame' }, () => 0.1);
  assert.equal(b.result, 'tamed');
  assert.equal(ch.pets.length, 1);
  assert.equal(ch.activePet, ch.pets[0].uid);
});

test('zones are level gated', () => {
  const ch = C.createCharacter('Eli', 'human', 'arcanist');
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
    const ch = C.createCharacter('Tess', id, 'warden');
    for (const v of Object.values(C.stats(ch))) assert.ok(v >= 1);
  }
});

test('saves with old v0.1 race ids still load', () => {
  assert.equal(C.load(JSON.stringify({ race: 'grimhide' })).race, 'orc');
  assert.equal(C.load(JSON.stringify({ race: 'cindrel' })).race, 'dragonoid');
  assert.equal(C.load(JSON.stringify({ race: 'fae' })).race, 'fae');
});
