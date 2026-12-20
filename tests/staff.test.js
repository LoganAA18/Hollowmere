const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const { parseDuration } = require('../server/game/admin');
const { createServer } = require('../server/server');

function setup() {
  const store = DB.open(':memory:');
  let clock = 1_000_000;
  const world = new World(store, { rng: () => 0.5, now: () => clock, staff: {} });
  const mk = (username, role = 'player', race = 'human') => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', Date.now()).lastInsertRowid);
    if (role !== 'player') store.q.setRole.run(role, id);
    const inbox = [];
    const send = m => inbox.push(m);
    world.connect(id, send);
    world.handle(id, { t: 'char.create', name: username, race });
    const out = () => [...inbox].reverse().find(m => m.t === 'staff.out');
    return { id, inbox, send, p: () => world.online.get(id), ch: () => world.online.get(id).ch,
      last: t => [...inbox].reverse().find(m => m.t === t),
      cmd: text => { world.handle(id, { t: 'staff.cmd', text }); return out(); },
      say: text => world.handle(id, { t: 'chat.send', channel: 'global', text }) };
  };
  return { store, world, mk, tick: ms => { clock += ms; } };
}
const err = out => (out.lines.find(l => l.error) || {}).error;

test('durations parse', () => {
  assert.equal(parseDuration('30m'), 30 * 60e3);
  assert.equal(parseDuration('2h'), 2 * 3600e3);
  assert.equal(parseDuration('1w'), 7 * 24 * 3600e3);
  assert.equal(parseDuration('perm'), Infinity);
  assert.equal(parseDuration('soon'), null);
  assert.equal(parseDuration('0d'), null);
});

test('players get no staff tools; staff see their role in state', () => {
  const { mk } = setup();
  const bob = mk('Bob');
  const mod = mk('Mara', 'mod');
  assert.equal(bob.last('state').staff, null);
  assert.equal(mod.last('state').staff.role, 'mod');
  assert.equal(mod.last('state').staff.devKit, false);
  bob.cmd('/give me tonic 5');
  assert.match(bob.last('error').message, /Unknown command/);
  // a player typing a slash just chats
  bob.say('/shrug');
  assert.equal(bob.last('chat').message.text, '/shrug');
});

test('mute stops chat for the whole account until it runs out', () => {
  const { mk, tick } = setup();
  const bob = mk('Bob');
  const mod = mk('Mara', 'mod');
  assert.match(err(mod.cmd('/mute Bob forever')), /time like/);
  mod.cmd('/mute Bob 10m spam');
  assert.equal(bob.last('staff.warning').text, 'You are muted for 10 minutes. Reason: spam');
  bob.say('hello');
  assert.match(bob.last('error').message, /muted/);
  tick(11 * 60e3);
  bob.say('hello again');
  assert.equal(bob.last('chat').message.text, 'hello again');
  mod.cmd('/mute Bob 1h');
  mod.cmd('/unmute Bob');
  tick(1000);
  bob.say('free');
  assert.equal(bob.last('chat').message.text, 'free');
});

test('ban kicks the account, blocks it, and mods are capped at 7 days', () => {
  const { mk, world, tick } = setup();
  const bob = mk('Bob');
  const mod = mk('Mara', 'mod');
  assert.match(err(mod.cmd('/ban Bob 2w cheating')), /up to 7 days/);
  assert.match(err(mod.cmd('/ban Bob 1d')), /reason/);
  mod.cmd('/ban Bob 1d botting');
  assert.match(bob.last('kicked').reason, /banned for 1 day. Reason: botting/);
  assert.equal(world.online.has(bob.id), false);
  assert.ok(world.staff.banOf(bob.id));
  tick(25 * 3600e3);
  assert.equal(world.staff.banOf(bob.id), null);
  // admins can ban for good; only admins lift a permanent ban
  const adm = mk('Ada', 'admin');
  adm.cmd('/ban Bob perm real money trading');
  assert.equal(world.staff.banOf(bob.id).until, -1);
  assert.match(err(mod.cmd('/unban Bob')), /Only an admin/);
  adm.cmd('/unban Bob');
  assert.equal(world.staff.banOf(bob.id), null);
});

test('staff cannot act on equal or higher ranks', () => {
  const { mk } = setup();
  const mod = mk('Mara', 'mod');
  const mod2 = mk('Milo', 'mod');
  const adm = mk('Ada', 'admin');
  assert.match(err(mod.cmd('/kick Milo')), /Moderator/);
  assert.match(err(mod.cmd('/ban Ada 1d x')), /Admin/);
  assert.match(err(adm.cmd('/setrole Milo admin')), /Owner/);
  adm.cmd('/setrole Milo player');
  assert.equal(mod2.p().role, 'player');
  assert.equal(mod2.last('state').staff, null);
});

test('owner makes admins; the staff log records actions', () => {
  const { mk, store } = setup();
  const own = mk('Logan', 'owner');
  const bob = mk('Bob');
  own.cmd('/setrole Bob admin');
  assert.equal(bob.p().role, 'admin');
  assert.equal(bob.last('state').staff.devKit, true);
  const log = own.cmd('/log Bob');
  assert.ok(log.lines.some(l => /setrole Bob admin/.test(l.text)));
  assert.ok(store.q.recentModLog.all(5).length >= 1);
});

test('dev kit: give, gold, level, heal, pet, spawn', () => {
  const { mk } = setup();
  const adm = mk('Ada', 'admin');
  const bob = mk('Bob');
  adm.cmd('/give Bob tonic 5');
  assert.equal(bob.ch().inventory.tonic, 8);
  assert.match(bob.last('toast').message, /staff gift/);
  adm.cmd('/gold me 1000');
  assert.equal(adm.ch().gold, 1025);
  adm.cmd('/gold me -99999');
  assert.equal(adm.ch().gold, 0);
  adm.cmd('/level Bob 12');
  assert.equal(bob.ch().level, 12);
  assert.equal(bob.ch().points, 55);
  assert.match(err(adm.cmd('/level Bob 5')), /only go up/);
  adm.cmd('/gear me 20 blade rare');
  assert.ok(Object.keys(adm.ch().inventory).some(id => /blade_rare/.test(id)));
  bob.ch().hp = 1;
  adm.cmd('/heal Bob');
  assert.ok(bob.ch().hp > 1);
  const monster = Object.keys(require('../server/game/data').MONSTERS)[0];
  adm.cmd(`/pet me ${monster} 3 common`);
  assert.equal(adm.ch().pets.length, 1);
  const out = adm.cmd(`/spawn ${monster} 4`);
  assert.match(out.lines[0].text, /Spawned .* Lv 4/);
  assert.ok(adm.p().battle);
  assert.ok(adm.last('state').battle);
  assert.match(err(adm.cmd('/give me oo_rimefang')), /only be earned/);
});

test('mods can teleport but not use the dev kit', () => {
  const { mk, world } = setup();
  const mod = mk('Mara', 'mod');
  const bob = mk('Bob');
  const other = world.maps.list().find(m => m !== bob.ch().pos.map);
  mod.cmd(`/tp ${other}`);
  assert.equal(mod.ch().pos.map, other);
  mod.cmd('/summon Bob');
  assert.equal(bob.ch().pos.map, other);
  assert.match(err(mod.cmd('/gold me 5')), /needs an Admin/);
  assert.ok(!mod.cmd('/help').lines.some(l => /\/spawn/.test(l.text)));
});

test('staff commands typed in chat run and are never posted', () => {
  const { mk } = setup();
  const adm = mk('Ada', 'admin');
  const bob = mk('Bob');
  adm.say('/give Bob tonic 1');
  assert.equal(bob.ch().inventory.tonic, 4);
  assert.ok(!bob.inbox.some(m => m.t === 'chat' && /give/.test(m.message.text)));
  adm.say('hello all');
  assert.equal(bob.last('chat').message.badge, 'GM');
});

test('teleport, goto and summon move players between maps', () => {
  const { mk, world } = setup();
  const adm = mk('Ada', 'admin');
  const bob = mk('Bob');
  const maps = world.maps.list();
  assert.ok(maps.includes('reedhaven'));
  const other = maps.find(m => m !== bob.ch().pos.map) || bob.ch().pos.map;
  adm.cmd(`/tp ${other}`);
  assert.equal(adm.ch().pos.map, other);
  adm.cmd('/summon Bob');
  assert.equal(bob.ch().pos.map, other);
  adm.cmd('/tp reedhaven');
  adm.cmd('/goto Bob');
  assert.equal(adm.ch().pos.map, other);
});

test('banned accounts cannot sign in', async () => {
  const app = createServer({ dbFile: ':memory:', mailer: { live: false, send: async () => {} } });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://localhost:${app.server.address().port}`;
  const post = (route, body) => fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('register', { username: 'Trouble', email: 'trouble@example.com', password: 'password1' })).status, 200);
    const u = app.store.q.userByName.get('Trouble');
    app.store.q.setBan.run(-1, 'griefing', u.id);
    const r = await post('login', { username: 'Trouble', password: 'password1' });
    assert.equal(r.status, 403);
    assert.match((await r.json()).error, /banned.*griefing/);
  } finally { app.close(); }
});
