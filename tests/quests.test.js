const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const Q = require('../server/game/quests');

function setup({ rng = () => 0.3 } = {}) {
  const store = DB.open(':memory:');
  let now = Date.UTC(2026, 11, 20, 12);
  const world = new World(store, { rng, now: () => now, staff: {} });
  const acct = (username, role = 'player') => {
    const id = Number(store.q.insertUser.run(username, 's', 'h', 1).lastInsertRowid);
    if (role !== 'player') store.q.setRole.run(role, id);
    return id;
  };
  const play = (name, role) => {
    const id = acct(name, role);
    const sent = [];
    const p = world.connect(id, m => sent.push(m), { accountId: id });
    world.handle(id, { t: 'char.create', name, race: 'human' });
    const last = t => sent.filter(m => m.t === t).pop();
    const at = (map, x, y) => { p.ch.pos = { map, x, y }; };
    const say = msg => world.handle(id, msg);
    return { id, p, ch: p.ch, sent, last, at, say };
  };
  return { store, world, acct, play, tick: ms => { now += ms; } };
}
const nearMayor = pl => pl.at('reedhaven', 14, 17);

test('starter quests are seeded once, live, and every one passes its own checks', () => {
  const { world } = setup();
  const ids = world.quests.list().map(q => q.id).sort();
  assert.deepEqual(ids, ['q_korga_tonics', 'q_meadow_patrol', 'q_meadow_pests', 'q_old_rust_hides', 'q_welcome']);
  for (const q of world.quests.list()) {
    assert.equal(q.status, 'live');
    assert.ok(!Q.checks(q, world.quests.directory(), world.quests.rows, q.id).some(c => c.level === 'warn'), q.id);
  }
  world.quests.load(); // loading again doesn't add copies
  assert.equal(world.quests.list().length, 5);
});

test('talking, accepting, objectives in any order, hand in, rewards, chain marks', () => {
  const { play } = setup();
  const pl = play('Pat');
  assert.deepEqual(pl.last('state').questMarks, { mayor_ilsa: '!' });
  // too far away to talk
  pl.at('reedhaven', 30, 30);
  pl.say({ t: 'npc.talk', key: 'reedhaven/mayor_ilsa' });
  assert.match(pl.last('error').message, /Walk up/);
  nearMayor(pl);
  pl.say({ t: 'npc.talk', key: 'reedhaven/mayor_ilsa' });
  const d = pl.last('npc.dialog');
  assert.deepEqual(d.offers.map(o => o.id), ['q_welcome']);
  assert.match(d.offers[0].say, /new face/);
  pl.say({ t: 'quest.accept', id: 'q_welcome' });
  assert.equal(pl.last('state').quests.active[0].id, 'q_welcome');
  assert.equal(pl.last('state').quests.active[0].ready, false);
  // Pell first, then Wren: order doesn't matter
  pl.at('reedhaven', 34, 26); pl.say({ t: 'npc.talk', key: 'reedhaven/pell_the_trader' });
  assert.match(pl.last('npc.dialog').lines[0].text, /Tonics/);
  pl.at('reedhaven', 8, 21); pl.say({ t: 'npc.talk', key: 'reedhaven/wren' });
  assert.equal(pl.last('state').quests.active[0].ready, true);
  nearMayor(pl);
  assert.deepEqual(pl.last('state').questMarks.mayor_ilsa, '?');
  const goldBefore = pl.ch.gold;
  pl.say({ t: 'quest.finish', id: 'q_welcome' });
  assert.equal(pl.ch.gold, goldBefore + 25);
  assert.equal(pl.ch.inventory.tonic, 6, 'starting 3 tonics + 3 reward');
  assert.equal(pl.ch.level, 2, '40 XP is level 2');
  assert.ok(pl.ch.quests.done.q_welcome);
  // the next quests open up: Brann for the chain, the Mayor's own errand (level 2)
  assert.equal(pl.last('state').questMarks.captain_brann, '!');
  assert.deepEqual(pl.last('npc.dialog').offers.map(o => o.id), ['q_korga_tonics']);
  // once quests can't be taken again
  pl.say({ t: 'quest.accept', id: 'q_welcome' });
  assert.match(pl.last('error').message, /already done/);
});

test('kills count from fights, quest-only drops fall, collected items are taken, pick one reward', () => {
  const { world, play } = setup({ rng: () => 0.1 });
  const pl = play('Kit');
  pl.ch.quests = { active: {}, done: { q_welcome: { n: 1, at: 1 } } };
  pl.at('reedhaven', 21, 12);
  pl.say({ t: 'quest.accept', id: 'q_meadow_pests' });
  const W = world.quests;
  const pup = { id: 'sludgepup', zone: 'Fenbrook Meadow', rank: 'normal' };
  W.victory(pl.ch, [pup, pup, { id: 'reedskulk', zone: 'Fenbrook Meadow', rank: 'normal' }]);
  assert.equal(pl.ch.quests.active.q_meadow_pests.p[0], 2);
  const news = W.victory(pl.ch, [pup, pup, pup, pup, pup]);
  assert.equal(pl.ch.quests.active.q_meadow_pests.p[0], 6, 'stops at the goal');
  assert.ok(news.some(n => /ready to hand in/.test(n)));
  pl.say({ t: 'quest.finish', id: 'q_meadow_pests' });
  assert.ok(pl.ch.quests.done.q_meadow_pests);
  // Old Rust: 4 hides from reedskulks (50% quest-only drop; rng 0.1 always drops)
  pl.at('reedhaven', 41, 21);
  pl.say({ t: 'quest.accept', id: 'q_old_rust_hides' });
  W.victory(pl.ch, [pup], () => 0.1);
  assert.equal(pl.ch.inventory.hide || 0, 0, 'only reedskulks drop it');
  for (let i = 0; i < 5; i++) W.victory(pl.ch, [{ id: 'reedskulk', zone: 'Fenbrook Meadow', rank: 'normal' }], () => 0.1);
  assert.equal(pl.ch.inventory.hide, 4, 'stops dropping once you have enough');
  pl.say({ t: 'quest.finish', id: 'q_old_rust_hides' });
  assert.match(pl.last('error').message, /Pick one/);
  pl.say({ t: 'quest.finish', id: 'q_old_rust_hides', choice: 1 });
  assert.equal(pl.ch.inventory.reedbow, 1);
  assert.equal(pl.ch.inventory.hide, undefined, 'hides handed over');
});

test('kill credit comes through a real fight (fightOver)', () => {
  const { world, play } = setup({ rng: () => 0.05 });
  const pl = play('Rae');
  pl.ch.quests = { active: {}, done: { q_welcome: { n: 1, at: 1 } } };
  pl.at('reedhaven', 21, 12);
  pl.say({ t: 'quest.accept', id: 'q_meadow_pests' });
  const Combat = require('../server/game/combat');
  pl.ch.level = 20; require('../server/game/character').rest(pl.ch); // win fast
  const b = Combat.startEncounter(pl.ch, 'sludgepup', 1, 'Fenbrook Meadow', () => 0.5);
  world.joinBattle([pl.p], b);
  for (let i = 0; i < 60 && !b.over; i++) pl.say({ t: 'fight.act', action: { type: 'attack' } });
  assert.equal(b.result, 'victory');
  assert.equal(pl.ch.quests.active.q_meadow_pests.p[0], b.defeated.filter(f => f.id === 'sludgepup').length);
  assert.ok(pl.ch.quests.active.q_meadow_pests.p[0] >= 1);
});

test('in-order quests: visit then deliver; start items; daily repeat', () => {
  const { play, tick } = setup();
  const pl = play('Ola');
  pl.ch.level = 3;
  pl.ch.quests = { active: {}, done: { q_welcome: { n: 1, at: 1 }, q_meadow_pests: { n: 1, at: 1 } } };
  nearMayor(pl);
  pl.say({ t: 'quest.accept', id: 'q_korga_tonics' });
  assert.equal(pl.ch.inventory.tonic, 5, '3 starting + 2 to deliver');
  // delivering before visiting the gate does nothing (in order)
  pl.at('reedhaven', 36, 17); pl.say({ t: 'npc.talk', key: 'reedhaven/korga' });
  assert.equal(pl.ch.inventory.tonic, 5);
  // walk onto the gate area
  pl.at('reedhaven', 23, 33);
  pl.say({ t: 'map.step', x: 23, y: 34 });
  assert.equal(pl.ch.quests.active.q_korga_tonics.p[0], 1);
  assert.match(pl.last('toast').message, /Town Gate/);
  pl.at('reedhaven', 36, 17); pl.say({ t: 'npc.talk', key: 'reedhaven/korga' });
  assert.equal(pl.ch.inventory.tonic, 3);
  nearMayor(pl); pl.say({ t: 'quest.finish', id: 'q_korga_tonics' });
  assert.ok(pl.ch.quests.done.q_korga_tonics);
  // daily: once per day
  pl.at('reedhaven', 21, 12);
  pl.say({ t: 'quest.accept', id: 'q_meadow_patrol' });
  pl.ch.quests.active.q_meadow_patrol.p[0] = 10;
  pl.say({ t: 'quest.finish', id: 'q_meadow_patrol' });
  pl.say({ t: 'quest.accept', id: 'q_meadow_patrol' });
  assert.match(pl.last('error').message, /today/);
  tick(24 * 3600e3);
  pl.say({ t: 'quest.accept', id: 'q_meadow_patrol' });
  assert.ok(pl.ch.quests.active.q_meadow_patrol);
  pl.say({ t: 'quest.abandon', id: 'q_meadow_patrol' });
  assert.ok(!pl.ch.quests.active.q_meadow_patrol);
});

const draftQuest = (extra = {}) => ({
  name: 'Eels in the Well', status: 'draft', summary: 'Something is down the well.', giver: 'reedhaven/wren',
  level: { min: 1, max: 100 }, repeat: 'once', dialog: { offer: 'There are eels in the well!', done: 'Thank you!' },
  objectives: [{ type: 'kill', target: 'mirebeetle', count: 2 }, { type: 'level', level: 2 }],
  rewards: { xp: 30, gold: 10, items: [{ item: 'tonic', qty: 1 }], choice: [] }, ...extra,
});

test('quest editor: admins only, save, live, retire, checks, suggestions, staff log', () => {
  const { world, acct, store } = setup();
  const player = acct('Pat'), mod = acct('Mo', 'mod'), admin = acct('Ada', 'admin');
  assert.equal(world.staff.questApi(player, { action: 'list' }).status, 403);
  assert.equal(world.staff.questApi(mod, { action: 'list' }).status, 403);
  const list = world.staff.questApi(admin, { action: 'list' });
  assert.equal(list.status, 200);
  assert.ok(list.body.content.npcs.some(n => n.key === 'reedhaven/wren'));
  assert.ok(list.body.content.maps.find(m => m.id === 'reedhaven').places.length);
  // bad input is refused with a plain reason
  assert.match(world.staff.questApi(admin, { action: 'save', quest: draftQuest({ giver: 'nowhere/nobody' }) }).body.error, /gives the quest/);
  assert.match(world.staff.questApi(admin, { action: 'save', quest: draftQuest({ objectives: [] }) }).body.error, /at least one objective/);
  assert.match(world.staff.questApi(admin, { action: 'save', quest: draftQuest({ rewards: { choice: [{ item: 'tonic', qty: 1 }] } }) }).body.error, /at least two/);
  const r = world.staff.questApi(admin, { action: 'save', quest: draftQuest() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.quest.id, 'q_eels_in_the_well');
  assert.ok(r.body.quest.suggest.xp > 0);
  assert.ok(r.body.quest.checks.some(c => /Draft/.test(c.text)));
  assert.equal(store.q.recentModLog.all(1)[0].action, 'quest.create');
  // requires loop is refused
  const a = r.body.quest.id;
  const b = world.staff.questApi(admin, { action: 'save', quest: draftQuest({ name: 'Second', requires: [a] }) }).body.quest.id;
  assert.match(world.staff.questApi(admin, { action: 'save', quest: { ...draftQuest(), id: a, requires: [b] } }).body.error, /require itself/);
  // check action warns about huge rewards without saving
  const chk = world.staff.questApi(admin, { action: 'check', quest: draftQuest({ rewards: { xp: 999999, gold: 0, items: [], choice: [] } }) });
  assert.ok(chk.body.checks.some(c => c.level === 'warn' && /XP/.test(c.text)));
  assert.equal(world.staff.questApi(admin, { action: 'status', id: a, status: 'live' }).body.quest.status, 'live');
  assert.equal(world.staff.questApi(admin, { action: 'status', id: a, status: 'retired' }).body.quest.status, 'retired');
});

test('drafts show only to admins in the game; test tools work on your character', () => {
  const { world, play } = setup();
  const admin = play('Ada', 'admin');
  const pat = play('Pat');
  const id = world.staff.questApi(admin.id, { action: 'save', quest: draftQuest() }).body.quest.id;
  pat.at('reedhaven', 8, 21); pat.say({ t: 'npc.talk', key: 'reedhaven/wren' });
  assert.ok(!pat.last('npc.dialog').offers.some(o => o.id === id), 'players never see drafts');
  admin.at('reedhaven', 8, 21); admin.say({ t: 'npc.talk', key: 'reedhaven/wren' });
  const offer = admin.last('npc.dialog').offers.find(o => o.id === id);
  assert.ok(offer && offer.draft);
  // test tools
  assert.equal(world.staff.questApi(admin.id, { action: 'test', id, op: 'give' }).status, 200);
  assert.ok(admin.ch.quests.active[id]);
  world.staff.questApi(admin.id, { action: 'test', id, op: 'finish' });
  admin.say({ t: 'quest.finish', id });
  assert.ok(admin.ch.quests.done[id]);
  world.staff.questApi(admin.id, { action: 'test', id, op: 'reset' });
  assert.ok(!admin.ch.quests.done[id]);
  // export -> import makes drafts with new ids
  const exported = world.quests.list().filter(q => q.id === id);
  const imp = world.staff.questApi(admin.id, { action: 'import', quests: exported });
  assert.equal(imp.status, 200);
  assert.equal(world.quests.get(imp.body.imported[0]).status, 'draft');
  assert.notEqual(imp.body.imported[0], id);
});

test('the quest editor page and API are staff only over HTTP', async () => {
  const { createServer } = require('../server/server');
  const app = createServer({ dbFile: ':memory:', mailer: { live: false, send: async () => {} } });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/quests/`)).status, 403);
    const r = await fetch(`${base}/api/quests`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"action":"list"}' });
    assert.equal(r.status, 403);
  } finally { app.close(); }
});
