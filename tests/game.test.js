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
  const ch = C.createCharacter('Ashe', 'vael', 'warden');
  assert.equal(ch.level, 1);
  assert.equal(ch.inventory.tonic, 3);
  assert.equal(ch.hp, C.stats(ch).hp);
  assert.throws(() => C.createCharacter('x', 'vael', 'warden'), C.GameError);
  assert.throws(() => C.createCharacter('Okay', 'elf', 'warden'), C.GameError);
});

test('leveling up and class evolution at level 10', () => {
  const ch = C.createCharacter('Bram', 'grimhide', 'duelist');
  let total = 0; for (let l = 1; l < 10; l++) total += C.xpForLevel(l);
  const log = C.gainXp(ch, total);
  assert.equal(ch.level, 10);
  assert.equal(C.title(ch), 'Bladedancer');
  assert.ok(log.some(l => l.includes('Bladedancer')));
});

test('combat: attacking until victory gives xp, gold and loot', () => {
  const ch = C.createCharacter('Cor', 'grimhide', 'warden');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0); // first monster: sludgepup
  assert.equal(b.monster.id, 'sludgepup');
  let guard = 0;
  while (!b.over && guard++ < 50) Combat.act(ch, b, { type: 'attack' }, () => 0.1);
  assert.equal(b.result, 'victory');
  assert.ok(ch.xp > 0 && ch.gold > 25);
  assert.ok(ch.inventory.reed >= 1);
});

test('combat: taming a weakened creature adds a companion', () => {
  const ch = C.createCharacter('Dax', 'vael', 'stalker');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0);
  b.monster.hp = 1;
  Combat.act(ch, b, { type: 'tame' }, () => 0.1);
  assert.equal(b.result, 'tamed');
  assert.equal(ch.pets.length, 1);
  assert.equal(ch.activePet, ch.pets[0].uid);
});

test('zones are level gated', () => {
  const ch = C.createCharacter('Eli', 'vael', 'arcanist');
  assert.throws(() => Combat.startBattle(ch, 'sunkenspire'), /level 8/);
});

test('world: create character, chat, shop, equip', () => {
  const { mk } = setup();
  const a = mk('alice');
  a.do({ t: 'char.create', name: 'Alia', race: 'cindrel', cls: 'arcanist' });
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
  a.do({ t: 'char.create', name: 'Alia', race: 'vael', cls: 'warden' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  a.do({ t: 'shop.buy', item: 'tonic' });
  assert.match(a.last('error').message, /fight/);
});

test('world: player market moves items and gold between players', () => {
  const { mk, world } = setup();
  const a = mk('alice'), b = mk('bob');
  a.do({ t: 'char.create', name: 'Alia', race: 'vael', cls: 'warden' });
  b.do({ t: 'char.create', name: 'Bren', race: 'thornkin', cls: 'stalker' });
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
  a.do({ t: 'char.create', name: 'Alia', race: 'vael', cls: 'warden' });
  b.do({ t: 'char.create', name: 'Bren', race: 'vael', cls: 'warden' });
  c.do({ t: 'char.create', name: 'Cass', race: 'vael', cls: 'warden' });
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
    p1.send({ t: 'char.create', name: 'Rook', race: 'grimhide', cls: 'warden' });
    p2.send({ t: 'char.create', name: 'Wren', race: 'cindrel', cls: 'arcanist' });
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
    c.do({ t: 'char.create', name: username, race: 'vael', cls: 'warden' });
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
  assert.deepEqual(a.last('map.use'), { t: 'map.use', action: 'townhall', name: 'Town Hall', target: null });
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
  assert.equal(st.battle.monster.id, 'sludgepup');
  assert.equal(st.battle.monster.level, 3);
  assert.equal(st.battle.place, 'Fenbrook Meadow');
  assert.ok(st.battle.monster.maxHp > 22, 'level 3 sludgepup is tougher than level 1');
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
