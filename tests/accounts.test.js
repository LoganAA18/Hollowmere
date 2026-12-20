// Logan's answers of 2026-12-19: up to 3 characters per account with nothing moving
// between them, the bank (safe gold; a defeat takes 20% of carried gold), the weaker
// Bait Lure, and clan perks that scale from small to mild.
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const C = require('../server/game/character');
const Combat = require('../server/game/combat');
const Clans = require('../server/game/clans');
const { createServer } = require('../server/server');
const WebSocket = require('ws');

function setup() {
  const store = DB.open(':memory:');
  const world = new World(store, { rng: () => 0.5 });
  const account = name => Number(store.q.insertUser.run(name, 's', 'h', Date.now()).lastInsertRowid);
  // plays character `id` on account `acc`, the way the server does after character select
  const play = (acc, id) => {
    const inbox = [];
    const send = m => inbox.push(m);
    world.connect(id, send, { accountId: acc });
    return { id, inbox, err: () => ([...inbox].reverse().find(m => m.t === 'error') || {}).message, do: m => world.handle(id, m), p: () => world.online.get(id) };
  };
  return { store, world, account, play };
}

test('accounts: up to 3 characters, each with its own id; a 4th is refused', () => {
  const { world, account } = setup();
  const acc = account('logan');
  const ids = ['Arlo', 'Bree', 'Cato'].map((n, i) => world.newCharacter(acc, n, ['human', 'elf', 'orc'][i]));
  assert.equal(new Set(ids).size, 3);
  assert.deepEqual(world.accountChars(acc).map(c => c.name), ['Arlo', 'Bree', 'Cato']);
  assert.throws(() => world.newCharacter(acc, 'Dax', 'dwarf'), /3 characters/);
  // another account is unaffected
  const other = account('friend');
  world.newCharacter(other, 'Echo', 'fae');
  assert.equal(world.accountChars(other).length, 1);
  assert.throws(() => world.newCharacter(other, 'arlo', 'fae'), /taken/);
});

test('accounts: older saves (one character keyed by the account) keep working', () => {
  const { world, account, store } = setup();
  const acc = account('old');
  const inbox = [];
  world.connect(acc, m => inbox.push(m)); // the old path: character id = account id
  world.handle(acc, { t: 'char.create', name: 'Oldie', race: 'human' });
  assert.equal(store.q.charByUser.get(acc).account_id, acc);
  assert.deepEqual(world.accountChars(acc).map(c => c.name), ['Oldie']);
  world.newCharacter(acc, 'Newer', 'elf');
  assert.equal(world.accountChars(acc).length, 2);
});

test('accounts: one character online per account; playing another signs the first out', () => {
  const { world, account, play } = setup();
  const acc = account('logan');
  const a = world.newCharacter(acc, 'Arlo', 'human'), b = world.newCharacter(acc, 'Bree', 'elf');
  const pa = play(acc, a);
  pa.p().ch.gold = 77; pa.do({ t: 'stats.spend', alloc: {} });
  play(acc, b);
  assert.ok(!world.online.has(a));
  assert.ok(world.online.has(b));
  assert.ok(pa.inbox.some(m => m.t === 'kicked'));
  assert.equal(C.load(world.store.q.charByUser.get(a).data).gold, 77, 'the first character was saved');
});

test('accounts: your own characters cannot trade, buy, bid, fill orders or share a clan', () => {
  const { world, account, play } = setup();
  const acc = account('logan'), other = account('friend');
  const a = world.newCharacter(acc, 'Arlo', 'human'), b = world.newCharacter(acc, 'Bree', 'elf');
  const f = world.newCharacter(other, 'Fern', 'fae');
  // Bree lists an item and posts a supply order while she is online
  const pb = play(acc, b);
  pb.p().ch.gold = 5000; pb.p().ch.inventory.ore_t1 = 5;
  pb.do({ t: 'market.list', item: 'tonic', qty: 1, price: 50, duration: '1d' });
  const listing = world.store.q.listings.all()[0];
  assert.ok(listing, pb.err());
  pb.do({ t: 'supply.post', item: 'ore_t1', qty: 2, price: 10 });
  const order = world.store.q.supplyOrders.all()[0];
  assert.ok(order, pb.err());
  // now Arlo (same account) tries every way to move gold or items to Bree
  const pa = play(acc, a);
  pa.p().ch.gold = 5000; pa.p().ch.inventory.ore_t1 = 5;
  pa.do({ t: 'market.buy', id: listing.id });
  assert.match(pa.err(), /own characters/);
  pa.do({ t: 'market.bid', id: listing.id, amount: 10 });
  assert.match(pa.err(), /own characters/);
  pa.do({ t: 'supply.fill', id: order.id, qty: 1 });
  assert.match(pa.err(), /own characters/);
  pa.do({ t: 'trade.offer', to: 'Bree', give: { gold: 100 }, want: { gold: 1 } });
  assert.match(pa.err(), /own characters/);
  assert.equal(pa.p().ch.gold, 5000);
  // a character on another account can still buy
  const pf = play(other, f);
  pf.p().ch.gold = 500;
  pf.do({ t: 'market.buy', id: listing.id });
  assert.equal(pf.p().ch.inventory.tonic, 4, pf.err());
  // clans: Arlo can't join a clan Bree is in
  const clanId = Number(world.store.q.insertClan.run('Reed Wolves', 'RW', 'Bree', 0).lastInsertRowid);
  world.clans.join(b, 'Bree', clanId, 'leader', -1e10);
  pa.do({ t: 'clan.join', id: clanId });
  assert.match(pa.err(), /Bree is already in that clan/);
  pf.do({ t: 'clan.join', id: clanId });
  assert.equal(pf.p().clanId, clanId, pf.err());
});

test('bank: deposit and withdraw in town; a defeat takes 20% of carried gold only', () => {
  const { world, account, play } = setup();
  const acc = account('logan');
  const c = play(acc, world.newCharacter(acc, 'Arlo', 'human'));
  const ch = c.p().ch;
  assert.equal(ch.bank, 0);
  ch.gold = 1000;
  c.do({ t: 'bank.deposit', gold: 600 });
  assert.equal(ch.gold, 400); assert.equal(ch.bank, 600);
  c.do({ t: 'bank.withdraw', gold: 100 });
  assert.equal(ch.gold, 500); assert.equal(ch.bank, 500);
  c.do({ t: 'bank.withdraw', gold: 9999 });
  assert.match(c.err(), /only have 500/);
  c.do({ t: 'bank.deposit', gold: 'all' });
  assert.equal(ch.gold, 0); assert.equal(ch.bank, 1000);
  c.do({ t: 'bank.withdraw', gold: 500 });
  // lose a fight: 20% of the 500 carried, the bank untouched
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0);
  ch.hp = 1;
  Combat.act(ch, b, { type: 'attack' }, () => 0.99);
  assert.equal(b.result, 'defeat');
  assert.equal(ch.gold, 400);
  assert.equal(ch.bank, 500);
  assert.ok(b.log.some(l => l.includes('bank is safe')));
});

test('bank: closed out in the wild and during a fight', () => {
  const { world, account, play } = setup();
  const acc = account('logan');
  const c = play(acc, world.newCharacter(acc, 'Arlo', 'human'));
  const ch = c.p().ch;
  ch.gold = 100;
  ch.pos = { map: 'reedhaven', x: 40, y: 33 }; // Fenbrook Meadow, where monsters roam
  const map = world.maps.get('reedhaven');
  assert.ok(!map.isSolid(40, 33) && map.encounterAt(40, 33));
  c.do({ t: 'bank.deposit', gold: 50 });
  assert.match(c.err(), /back in town/);
  assert.equal(ch.bank, 0);
  ch.pos = null; world.ensurePos(c.p()); // back at the town spawn
  c.do({ t: 'fight.start', zone: 'mossbarrow' });
  c.do({ t: 'bank.deposit', gold: 50 });
  assert.match(c.err(), /in a fight/);
});

test('Bait Lure: +10%, and lures no longer stack', () => {
  const D = require('../server/game/data');
  assert.equal(D.ITEMS.lure.tame, 0.1);
  assert.ok(D.ITEMS.clanlure.tame < 0.2);
  const ch = C.createCharacter('Tamer', 'human');
  ch.inventory.lure = 3; ch.inventory.clanlure = 1;
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5);
  const t = b.foes[0];
  t.hp = Math.floor(t.maxHp * 0.6);
  const base = Combat.tameChance(ch, b, t);
  Combat.act(ch, b, { type: 'item', item: 'lure', target: t.key }, () => 0.99);
  const one = Combat.tameChance(ch, b, t);
  assert.ok(Math.abs(one - base - 0.1) < 1e-9, `one lure adds 10% (got ${one - base})`);
  if (!b.over) Combat.act(ch, b, { type: 'item', item: 'lure', target: t.key }, () => 0.99);
  assert.ok(Math.abs(Combat.tameChance(ch, b, t) - one) < 1e-9, 'a second lure adds nothing');
});

test('clan perks scale from small to mild over wing levels', () => {
  const P = Clans.PERKS;
  for (const [id, ladder] of Object.entries(P)) {
    for (let i = 1; i < ladder.length; i++) assert.ok(ladder[i] > ladder[i - 1], `${id} grows each level`);
  }
  assert.ok(P.training[1] <= 0.01 && P.training[5] <= 0.06);
  assert.ok(P.treasury[5] <= 0.06);
  assert.ok(P.stable[5] <= 0.04);
  assert.ok(P.workshop[5] <= 0.10);
  assert.ok(P.infirmary[5] <= 0.25);
});

test('server: character select over the network, up to 3, switch and play', async () => {
  const app = createServer({ dbFile: ':memory:', mailer: { live: false, send: async () => {} } });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (route, body) => (await fetch(`${base}/api/${route}`, { method: 'POST', body: JSON.stringify(body) })).json();
  const signup = await post('register', { username: 'multi', email: 'multi@example.com', password: 'password123' });
  const token = (await post('verify', { username: 'multi', code: signup.devCode })).token;
  const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?token=${token}`);
  const inbox = [], waiters = [];
  ws.on('message', d => { inbox.push(JSON.parse(d)); waiters.splice(0).forEach(w => w()); });
  const until = pred => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('timeout')), 2000);
    const check = () => { const i = inbox.findIndex(pred); if (i >= 0) { clearTimeout(t); res(inbox.splice(0, i + 1).pop()); } else waiters.push(check); };
    check();
  });
  const send = m => ws.send(JSON.stringify(m));
  try {
    await new Promise(r => ws.on('open', r));
    let lobby = await until(m => m.t === 'chars');
    assert.equal(lobby.chars.length, 0);
    assert.equal(lobby.max, 3);
    send({ t: 'fight.start', zone: 'mossbarrow' });
    assert.match((await until(m => m.t === 'error')).message, /Pick a character/);
    for (const [name, race] of [['Arlo', 'human'], ['Bree', 'elf'], ['Cato', 'orc']]) {
      send({ t: 'char.create', name, race });
      const st = await until(m => m.t === 'state' && m.me);
      assert.equal(st.me.name, name);
      send({ t: 'char.switch' });
      lobby = await until(m => m.t === 'chars');
    }
    assert.equal(lobby.chars.length, 3);
    send({ t: 'char.create', name: 'Dax', race: 'dwarf' });
    assert.match((await until(m => m.t === 'error')).message, /3 characters/);
    send({ t: 'char.play', id: lobby.chars[1].id });
    assert.equal((await until(m => m.t === 'state' && m.me)).me.name, 'Bree');
  } finally {
    ws.close();
    app.close();
  }
});
