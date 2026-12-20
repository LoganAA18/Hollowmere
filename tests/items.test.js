const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const D = require('../server/game/data');
const B = require('../server/game/bestiary');
const C = require('../server/game/character');
const { World } = require('../server/game/world');
const CI = require('../server/game/custom-items');
const { createServer } = require('../server/server');

function setup(store = DB.open(':memory:')) {
  const world = new World(store, { rng: () => 0.5, staff: {} });
  const acct = (username, role = 'player') => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', Date.now()).lastInsertRowid);
    if (role !== 'player') store.q.setRole.run(role, id);
    return id;
  };
  return { store, world, acct };
}
const pike = (extra = {}) => ({ name: 'Marshwarden Pike', type: 'weapon', kind: 'blade', level: 12, rarity: 'rare', price: 500,
  stats: { atk: 20, str: 3, crit: 0.05 }, flavor: 'Tall as a reed.', shops: ['weapons'], drops: [{ from: 'sunkenspire', chance: 0.02 }], ...extra });

test('only admins and the owner can use the item editor', () => {
  const { world, acct } = setup();
  const player = acct('Pat'), mod = acct('Mo', 'mod'), admin = acct('Ada', 'admin');
  assert.equal(world.staff.itemApi(player, { action: 'list' }).status, 403);
  assert.equal(world.staff.itemApi(mod, { action: 'list' }).status, 403);
  assert.equal(world.staff.itemApi(null, { action: 'list' }).status, 403);
  const ok = world.staff.itemApi(admin, { action: 'list' });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.content.items.tonic, 'editor gets every item to copy from');
  assert.ok(ok.body.content.zones.length > 5);
});

test('a new weapon goes live: ITEMS, shop, drops, description, staff log', () => {
  const { world, acct, store } = setup();
  const admin = acct('Ada', 'admin');
  const r = world.staff.itemApi(admin, { action: 'save', item: pike() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const id = r.body.item.id;
  assert.equal(id, 'c_marshwarden_pike');
  const it = D.ITEMS[id];
  assert.equal(it.type, 'weapon');
  assert.deepEqual(it.stats, { atk: 20, str: 3, crit: 0.05 });
  assert.match(it.desc, /^Rare · Lv 12 · \+20 Attack, \+3 STR, \+5% Critical\. Tall as a reed\.$/);
  assert.ok(D.SHOPS.weapons.items.includes(id));
  // every monster built in that zone can drop it; elites 4x, bosses 12x (capped)
  const pickDrop = m => m.reward.drops.find(([x]) => x === id);
  const anyMonster = B.ZONE_DEFS.sunkenspire.monsters[0][0];
  assert.deepEqual(pickDrop(B.monsterAt(anyMonster, 10, 'normal', 1, 'sunkenspire')), [id, 0.02]);
  assert.deepEqual(pickDrop(B.monsterAt(anyMonster, 10, 'elite', 1, 'sunkenspire')), [id, 0.08]);
  assert.ok(Math.abs(pickDrop(B.monsterAt(B.ZONE_DEFS.sunkenspire.boss, 13, 'boss', 1, 'sunkenspire'))[1] - 0.24) < 1e-9);
  assert.equal(pickDrop(B.monsterAt(anyMonster, 10, 'normal', 1, 'elderhollow')), undefined);
  const log = store.q.recentModLog.all(5);
  assert.equal(log[0].action, 'item.create');
  assert.equal(log[0].staff, 'Ada');
  // a second item with the same name gets its own id
  assert.equal(world.staff.itemApi(admin, { action: 'save', item: pike({ shops: [], drops: [] }) }).body.item.id, 'c_marshwarden_pike_2');
});

test('players can equip, buy and use custom items', () => {
  const { world, acct } = setup();
  const admin = acct('Ada', 'admin');
  const sword = world.staff.itemApi(admin, { action: 'save', item: pike({ level: 1, shops: ['trader'], stats: { atk: 20 } }) }).body.item.id;
  const pot = world.staff.itemApi(admin, { action: 'save', item: { name: 'Big Tonic', type: 'consumable', rarity: 'uncommon', level: 1, price: 20, heal: 50, shops: ['trader'] } }).body.item.id;
  const ch = C.createCharacter('Pat', 'human');
  const atk = C.stats(ch).atk;
  C.addItem(ch, sword, 1);
  C.equip(ch, sword);
  assert.equal(C.stats(ch).atk, atk + 20);
  assert.equal(D.ITEMS[pot].heal, 50);
  assert.ok(D.SHOPS.trader.items.includes(pot));
});

test('editing changes the live item; retire takes it out of shops and drops but keeps it', () => {
  const { world, acct } = setup();
  const admin = acct('Ada', 'admin');
  const id = world.staff.itemApi(admin, { action: 'save', item: pike() }).body.item.id;
  const r = world.staff.itemApi(admin, { action: 'save', item: pike({ id, name: 'Marshwarden Glaive', stats: { atk: 25 }, shops: ['armor'] }) });
  assert.equal(r.status, 200);
  assert.equal(D.ITEMS[id].name, 'Marshwarden Glaive');
  assert.deepEqual(D.ITEMS[id].stats, { atk: 25 });
  assert.ok(!D.SHOPS.weapons.items.includes(id), 'moved out of the old shop');
  assert.ok(D.SHOPS.armor.items.includes(id));
  world.staff.itemApi(admin, { action: 'retire', id });
  assert.ok(D.ITEMS[id], 'copies players hold keep working');
  assert.ok(D.ITEMS[id].retired);
  assert.ok(!D.SHOPS.armor.items.includes(id));
  assert.deepEqual(CI.dropsFor('x', 'sunkenspire', 'normal').filter(([x]) => x === id), []);
  world.staff.itemApi(admin, { action: 'restore', id });
  assert.ok(D.SHOPS.armor.items.includes(id));
});

test('items come back after a restart (loaded from the database)', () => {
  const { world, acct, store } = setup();
  const admin = acct('Ada', 'admin');
  const id = world.staff.itemApi(admin, { action: 'save', item: pike() }).body.item.id;
  // a world on another database drops them...
  new World(DB.open(':memory:'), { staff: {} });
  assert.equal(D.ITEMS[id], undefined);
  assert.ok(!D.SHOPS.weapons.items.includes(id));
  // ...and a restart on the same database brings them back
  new World(store, { staff: {} });
  assert.equal(D.ITEMS[id].name, 'Marshwarden Pike');
  assert.ok(D.SHOPS.weapons.items.includes(id));
});

test('bad input is refused with a clear message', () => {
  const { world, acct } = setup();
  const admin = acct('Ada', 'admin');
  const err = item => world.staff.itemApi(admin, { action: 'save', item }).body.error;
  assert.match(err(pike({ name: 'x' })), /name/);
  assert.match(err(pike({ type: 'spaceship' })), /kind of item/);
  assert.match(err(pike({ rarity: 'oneofone' })), /rarity/);
  assert.match(err(pike({ level: 101 })), /Level/);
  assert.match(err(pike({ stats: {} })), /at least one stat/);
  assert.match(err(pike({ stats: { atk: 1e9 } })), /Attack/);
  assert.match(err(pike({ stats: { wings: 3 } })), /Unknown stat/);
  assert.match(err(pike({ kind: 'robe' })), /can't be a robe/);
  assert.match(err(pike({ shops: ['nowhere'] })), /No shop/);
  assert.match(err(pike({ drops: [{ from: 'moon', chance: 0.1 }] })), /No zone or monster/);
  assert.match(err(pike({ drops: [{ from: 'sunkenspire', chance: 2 }] })), /Drop chance/);
  assert.match(err({ name: 'Water', type: 'consumable', rarity: 'common' }), /heal HP or restore MP/);
  assert.match(err(pike({ id: 'c_nope' })), /no longer exists/);
  assert.equal(CI.normalize(pike({ name: '<b>Pike</b>' })).name, 'b Pike /b');
});

test('the map editor and item editor pages are locked to admins', async () => {
  const app = createServer({ dbFile: ':memory:', mailer: { live: false, send: async () => {} } });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const post = (route, body, headers = {}) => fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const player = (await (await post('verify', { username: 'Pat', code: (await (await post('register', { username: 'Pat', email: 'pat@example.com', password: 'password1' })).json()).devCode })).json()).token;
    const admin = (await (await post('verify', { username: 'Ada', code: (await (await post('register', { username: 'Ada', email: 'ada@example.com', password: 'password1' })).json()).devCode })).json()).token;
    app.store.q.setRole.run('admin', app.store.q.userByName.get('Ada').id);
    const page = (p, token) => fetch(base + p, { headers: token ? { Cookie: `hm_token=${encodeURIComponent(token)}` } : {}, redirect: 'manual' });
    for (const p of ['/editor/', '/editor/editor.js', '/EDITOR/index.html', '/items/', '/items/items.js', '/play/', '/maps/../editor/']) {
      assert.equal((await page(p)).status, 403, `${p} without sign-in`);
      assert.equal((await page(p, player)).status, 403, `${p} as a player`);
    }
    assert.equal((await page('/editor/', admin)).status, 200);
    assert.equal((await page('/items/', admin)).status, 200);
    // the game itself, maps and the shared map engine stay open
    for (const p of ['/', '/app.js', '/engine/tilemap.js', '/maps/reedhaven.json']) assert.equal((await page(p)).status, 200, p);
    // the API: token in the body or the cookie
    assert.equal((await post('items', { token: player, action: 'list' })).status, 403);
    assert.equal((await post('items', { action: 'list' }, { Cookie: `hm_token=${admin}` })).status, 200);
    const made = await post('items', { token: admin, action: 'save', item: pike({ shops: [], drops: [] }) });
    assert.equal(made.status, 200);
    assert.equal((await made.json()).item.name, 'Marshwarden Pike');
  } finally { app.close(); }
});
