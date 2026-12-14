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
    pl.do({ t: 'char.create', name, race: 'vael', cls: 'warden' });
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
  assert.match(e.err(), /48 hours/);
  tick(49 * 3600 * 1000);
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
  assert.equal(a.last('state').clan.me.bonuses.xp, 0.04);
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
