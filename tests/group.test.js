// Group battles: several players in one turn-based fight, and parties on the world side.
const test = require('node:test');
const assert = require('node:assert');
const DB = require('../server/db');
const { World } = require('../server/game/world');
const C = require('../server/game/character');
const Combat = require('../server/game/combat');

const strong = (name, race = 'orc') => { const ch = C.createCharacter(name, race); ch.alloc.str = 40; ch.alloc.vit = 20; C.rest(ch); return ch; };
const byName = (chars, b) => chars.find(c => 'p:' + c.name === b.turn);

// Whoever's turn it is attacks the first live foe, until the fight ends.
function fightOut(chars, b, rng = () => 0.5, n = 200) {
  while (!b.over && n-- > 0) {
    const ch = byName(chars, b);
    if (!ch) break;
    Combat.act(ch, b, { type: 'attack', target: b.foes.find(f => f.hp > 0).key }, rng);
  }
}

test('group: two players share one fight, each with their own turn', () => {
  const a = strong('Ash'), z = strong('Zed', 'dwarf');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'reedskulk'] });
  assert.equal(b.group, true);
  assert.deepEqual(b.allies.filter(u => u.kind === 'player').map(u => u.name), ['Ash', 'Zed']);
  assert.ok(b.turn, 'paused on a player turn');
  const now = byName([a, z], b), other = now === a ? z : a;
  assert.throws(() => Combat.act(other, b, { type: 'attack' }, () => 0.5), new RegExp(`It's ${now.name}'s turn`));
  Combat.act(now, b, { type: 'attack' }, () => 0.5);
  assert.ok(b.log.some(l => l.startsWith(`${now.name} hits`)), 'the shared log names the player');
  assert.ok(!b.log.some(l => /\bYou\b/.test(l)), 'no "You" lines in a group log');
});

test('group: a stranger cannot act in a fight they are not in', () => {
  const a = strong('Ash'), z = strong('Zed'), x = strong('Xan');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  assert.throws(() => Combat.act(x, b, { type: 'attack' }, () => 0.5), /not in this fight/);
});

test('group: winning splits a bigger pool evenly and everyone gets their own loot rolls', () => {
  const a = strong('Ash'), z = strong('Zed');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'] });
  const goldA = a.gold, goldZ = z.gold;
  fightOut([a, z], b);
  assert.equal(b.result, 'victory');
  assert.ok(a.xp > 0 && z.xp > 0, 'both earn XP');
  assert.equal(a.xp, z.xp, 'XP is split evenly');
  assert.equal(a.gold - goldA, z.gold - goldZ, 'gold is split evenly');
  // each player gets their own victory lines; the shared log gets one line per player
  assert.ok(b.log.some(l => l.startsWith('Ash: +')) && b.log.some(l => l.startsWith('Zed: +')));
  assert.ok(Combat.view(a, b).log.some(l => l.startsWith('Victory! +')));

  // compare with a solo fight: the split is (1 + 10%) / 2 of the same pool
  const s = strong('Sol');
  const sb = Combat.startBattle(s, 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'] });
  while (!sb.over) Combat.act(s, sb, { type: 'attack', target: sb.foes.find(f => f.hp > 0).key }, () => 0.5);
  assert.equal(a.xp, Math.round(s.xp * (1 + Combat.GROUP.rewardBonusPerExtra) / 2));
});

test('group: XP is split by level so a high level cannot carry a beginner', () => {
  const hi = strong('Hig'), lo = strong('Low');
  hi.level = 9; C.rest(hi);
  const b = Combat.startGroupBattle([hi, lo], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'] });
  const goldHi = hi.gold, goldLo = lo.gold, xpHi = hi.xp;
  fightOut([hi, lo], b);
  assert.equal(b.result, 'victory');
  const gotHi = hi.xp - xpHi, gotLo = lo.xp;
  assert.ok(gotLo > 0, 'the beginner still earns');
  assert.ok(Math.abs(gotHi - gotLo * 9) <= 9, `level 9 gets ~9x the level 1 share (${gotHi} vs ${gotLo})`);
  assert.equal(hi.gold - goldHi, lo.gold - goldLo, 'gold stays even');
});

test('group: parties of two at most (Logan, Dec 19)', () => {
  const chars = ['Ash', 'Bob'].map(n => { const ch = strong(n); ch.level = 6; return ch; });
  let i = 0; const rng = () => [0.9, 0.1, 0.3, 0.7][i++ % 4];
  const b = Combat.startGroupBattle(chars, 'gloamwood', rng);
  i = 0;
  const solo = Combat.startBattle(Object.assign(strong('Sol'), { level: 6 }), 'gloamwood', rng);
  assert.equal(b.foes.length, solo.foes.length, 'a party meets the same pack as a solo hunter (Logan, Dec 19)');
  assert.throws(() => Combat.startGroupBattle([...chars, strong('Edd')], 'gloamwood', rng), /at most 2/);
  assert.throws(() => Combat.startGroupBattle([chars[0], chars[0]], 'gloamwood', rng), /only join once/);
});

test('group: bosses get more HP for each extra player', () => {
  const solo = Combat.startBattle(strong('Sol'), 'mossbarrow', () => 0.5, { foes: ['mudjaw'] });
  const duo = Combat.startGroupBattle([strong('Abe'), strong('Bea')], 'mossbarrow', () => 0.5, { foes: ['mudjaw'] });
  assert.equal(duo.foes[0].maxHp, Math.round(solo.foes[0].maxHp * (1 + Combat.GROUP.bossHpPerExtra)));
});

test('group: a boss rises to the party\'s highest level so nobody gets carried', () => {
  const lo = strong('Low'), hi = strong('High');
  hi.level = 60;
  const B = require('../server/game/bestiary');
  const duo = Combat.startGroupBattle([lo, hi], 'mossbarrow', () => 0.5, { foes: ['mudjaw'] });
  const boss = duo.foes[0];
  assert.equal(boss.level, 60);
  assert.equal(boss.maxHp, Math.round(B.monsterAt('mudjaw', 60, 'boss', 1, 'mossbarrow').hp * (1 + Combat.GROUP.bossHpPerExtra)));
  // normal monsters don't scale
  const pack = Combat.startGroupBattle([strong('Ann'), Object.assign(strong('Ben'), { level: 60 })], 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  assert.ok(pack.foes[0].level < 60);
});

test('group: outside clan battles the party AI plays the partner, so nobody waits', () => {
  const a = strong('Ash'), z = strong('Zed');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'], ai: true });
  assert.ok(b.log.includes('The party AI fights for Zed.'));
  assert.notEqual(b.turn, 'p:Zed', 'the fight never waits on the AI partner');
  assert.throws(() => Combat.act(z, b, { type: 'attack' }, () => 0.5), /party AI/);
  assert.equal(Combat.view(z, b).aiPlays, true);
  assert.equal(Combat.view(a, b).aiPlays, false);
  let n = 0;
  while (!b.over && n++ < 100) {
    assert.equal(b.turn, 'p:Ash');
    Combat.act(a, b, { type: 'guard' }, () => 0.5);
  }
  assert.equal(b.over, true);
  assert.equal(b.result, 'victory', `the AI partner fought it out: ${b.result}\n${b.log.slice(-8).join('\n')}`);
  assert.ok(b.log.some(l => l.startsWith('Zed ')), 'Zed took turns');
});

test('party AI: brings back a fallen partner, then patches up a hurt one', () => {
  const a = strong('Ash'), z = strong('Zed');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  const zu = b.allies.find(u => u.name === 'Zed');
  z.inventory = { wakesalve: 1, tonic: 2 };
  a.hp = 0;
  assert.deepEqual(Combat.smartAction(z, b, zu), { type: 'item', item: 'wakesalve', ally: 'Ash' });
  a.hp = Math.floor(require('../server/game/character').stats(a).hp * 0.2);
  const pick = Combat.smartAction(z, b, zu);
  assert.equal(pick.ally, 'Ash');
  assert.equal(pick.type, 'item');
  a.hp = require('../server/game/character').stats(a).hp;
  assert.ok(['attack', 'skill'].includes(Combat.smartAction(z, b, zu).type), 'all well: it fights');
});

test('group: a fallen player is down, the others fight on, and they get back up on a win', () => {
  const a = strong('Ash'), z = strong('Zed');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  // knock Zed out mid-fight
  assert.equal(b.turn, 'p:Ash', 'ties keep party order');
  z.hp = 0;
  assert.throws(() => Combat.act(z, b, { type: 'attack' }, () => 0.5), /turn|down/);
  fightOut([a, z], b);
  assert.equal(b.result, 'victory');
  assert.ok(b.log.some(l => l === 'Zed falls! The others fight on.'));
  assert.equal(z.hp, Math.max(1, Math.floor(C.stats(z).hp * 0.05)), 'back up with 5% HP');
  assert.ok(z.xp > 0, 'still shares the win');
});

test('group: when everyone is down the party loses and each pays the defeat cost', () => {
  const a = strong('Ash'), z = strong('Zed');
  a.gold = 100; z.gold = 100;
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['mudjaw'] });
  a.hp = 1; z.hp = 1;
  let n = 0;
  while (!b.over && n++ < 20) Combat.act(byName([a, z], b), b, { type: 'attack' }, () => 0.5);
  assert.equal(b.over, true);
  assert.equal(b.result, 'defeat');
  assert.ok(a.gold < 100 && z.gold < 100);
  assert.equal(a.hp, C.stats(a).hp, 'wakes rested');
  assert.ok(Combat.view(z, b).log.some(l => l.startsWith('You wake at')));
});

test('group: fleeing takes the whole party out together (Logan, Dec 19)', () => {
  const a = strong('Ash'), z = strong('Zed');
  a.alloc.agi = 60; C.rest(a);
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.1, { foes: ['sludgepup', 'sludgepup', 'sludgepup'] });
  while (b.turn !== 'p:Ash' && !b.over) Combat.act(byName([a, z], b), b, { type: 'guard' }, () => 0.1);
  z.hp = 0; // a fallen partner is carried out too
  Combat.act(a, b, { type: 'flee' }, () => 0.1);
  assert.equal(b.over, true, 'nobody is left behind');
  assert.equal(b.result, 'fled');
  assert.ok(b.log.includes('The party runs for it together.'));
  assert.ok(z.hp > 0, 'the fallen partner gets up');
  assert.equal(a.xp, 0, 'no reward for running');
  assert.equal(z.xp, 0);
});

test('group: a slow player braces automatically, and a dropped player leaves the fight', () => {
  const a = strong('Ash'), z = strong('Zed');
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'] });
  const who = byName([a, z], b);
  Combat.autoAct(b, () => 0.5);
  assert.ok(b.log.some(l => l === `${who.name} hesitates...`));
  assert.ok(b.log.some(l => l.startsWith(`${who.name} braces`)));
  const other = who === a ? z : a;
  Combat.dropPlayer(other, b, () => 0.5);
  assert.equal(Combat.leftFight(other, b), true);
  assert.ok(!b.over);
  fightOut([a, z], b);
  assert.equal(b.result, 'victory');
});

test('group: companions fight for their own owner', () => {
  const a = strong('Ash'), z = strong('Zed');
  for (const ch of [a, z]) {
    const pet = C.makePet(ch, 'sludgepup', 3, 'common', 'u' + ch.name);
    ch.pets.push(pet); ch.activePet = pet.uid;
  }
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'reedskulk'] });
  const pets = b.allies.filter(u => u.kind === 'pet');
  assert.deepEqual(pets.map(u => u.key), ['pet:Ash', 'pet:Zed']);
  assert.equal(Combat.view(a, b).pet.name, pets[0].name);
  assert.equal(Combat.view(a, b).party.length, 2);
  assert.ok(Combat.view(z, b).party.find(m => m.you).name === 'Zed');
  fightOut([a, z], b);
  assert.equal(b.result, 'victory');
  assert.ok(a.pets[0].bondPts > 0 && z.pets[0].bondPts > 0, 'each companion grows closer to its own owner');
});

test('solo fights still talk to "you"', () => {
  const ch = strong('Sol');
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { foes: ['sludgepup'] });
  Combat.act(ch, b, { type: 'attack' }, () => 0.5);
  assert.ok(b.log.some(l => l.startsWith('You hit')));
  assert.equal(Combat.view(ch, b).group, undefined);
});

// ---- world: parties ----
function worldWith(rng = () => 0.5) {
  const store = DB.open(':memory:');
  let t = 1000;
  const clock = { t: 1000 };
  const world = new World(store, { rng, now: () => clock.t });
  const mk = (name) => {
    const id = Number(store.q.insertUser.run(name, 's', 'h', Date.now()).lastInsertRowid);
    const inbox = [];
    world.connect(id, m => inbox.push(m));
    const c = { id, inbox, last: tt => [...inbox].reverse().find(m => m.t === tt), do: m => world.handle(id, m), p: () => world.online.get(id) };
    c.do({ t: 'char.create', name, race: 'orc' });
    const p = c.p(); p.ch.alloc.str = 40; p.ch.alloc.vit = 20; C.rest(p.ch);
    return c;
  };
  return { world, mk, clock };
}

test('world: invite, accept, and the party shows on everyone\'s state', () => {
  const { mk } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  a.do({ t: 'party.invite', name: 'zed' });
  assert.equal(z.last('party.invite').from, 'Ash');
  z.do({ t: 'party.accept', from: 'Ash' });
  const pa = a.last('state').party, pz = z.last('state').party;
  assert.equal(pa.leader, 'Ash');
  assert.deepEqual(pa.members.map(m => m.name), ['Ash', 'Zed']);
  assert.equal(pz.members.find(m => m.you).name, 'Zed');
  // only the leader invites; nobody joins twice
  const x = mk('Xan');
  z.do({ t: 'party.invite', name: 'Xan' });
  assert.equal(z.last('error').message, 'Only the party leader can invite.');
  a.do({ t: 'party.invite', name: 'Zed' });
  assert.equal(a.last('error').message, 'Zed is already in a party.');
  x.do({ t: 'party.accept', from: 'Ash' });
  assert.equal(x.last('error').message, 'That invite has run out.');
});

test('world: a party hunt pulls in members on the same map; each acts on their turn', () => {
  const { mk } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  a.do({ t: 'party.invite', name: 'Zed' });
  z.do({ t: 'party.accept', from: 'Ash' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  const ba = a.last('state').battle, bz = z.last('state').battle;
  assert.ok(ba && bz, 'both are in the fight');
  assert.equal(ba.group, true);
  assert.equal(a.p().battle, z.p().battle, 'the same fight');
  // the one who joined is played by the party AI (Logan, Dec 19)
  assert.equal(bz.aiPlays, true);
  z.do({ t: 'fight.act', action: { type: 'attack' } });
  assert.match(z.last('error').message, /party AI/);
  // play it out: only Ash ever has to act
  let n = 0;
  while (!a.p().battle.over && n++ < 200) {
    assert.equal(a.last('state').battle.yourTurn, true);
    a.do({ t: 'fight.act', action: { type: 'attack' } });
  }
  assert.equal(a.last('state').battle.over, true);
  assert.equal(z.last('state').battle.over, true, 'the other player was told too');
  a.do({ t: 'fight.leave' }); z.do({ t: 'fight.leave' });
  assert.equal(a.last('state').battle, null);
});

test('world: members on another map or already fighting stay out', () => {
  const { mk } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  a.do({ t: 'party.invite', name: 'Zed' });
  z.do({ t: 'party.accept', from: 'Ash' });
  z.p().ch.pos = { ...z.p().ch.pos, map: 'somewhere_else' };
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  assert.equal(a.last('state').battle.group, undefined, 'a solo fight');
  assert.equal(z.p().battle, null);
});

test('world: the turn timer braces for a slow player, and signing out leaves the party but the fight waits', () => {
  const { world, mk, clock } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  a.do({ t: 'party.invite', name: 'Zed' });
  z.do({ t: 'party.accept', from: 'Ash' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  const b = a.p().battle;
  const turnNo = b.turnNo;
  world.tick();
  assert.equal(b.turnNo, turnNo, 'nothing happens before the timer');
  clock.t += Combat.GROUP.turnMs;
  world.tick();
  assert.ok(b.over || b.turnNo !== turnNo, 'the fight moved on');
  assert.ok(b.log.some(l => l.endsWith('hesitates...')));
  if (!b.over) {
    const zch = z.p().ch;
    world.disconnect(z.id, z.p().send);
    assert.equal(a.last('state').party, null, 'a party of one breaks up');
    assert.ok(world.away.has(z.id), 'Zed waits in the fight while away');
    assert.equal(Combat.leftFight(zch, b), false, 'Zed is still in the fight');
    // Zed is played by the party AI anyway, so the fight never waits on him
    if (!b.over) {
      assert.notEqual(b.turn, 'p:Zed');
      a.do({ t: 'fight.act', action: { type: 'guard' } });
    }
    if (!b.over) {
      const back = world.connect(z.id, m => z.inbox.push(m));
      assert.equal(world.away.has(z.id), false, 'coming back picks the fight up again');
      assert.equal(back.battle, b);
      assert.equal(back.ch, zch);
    }
  }
});

test('world: a solo fight waits for you when you sign out and picks up when you come back', () => {
  const { world, mk } = worldWith();
  const a = mk('Ash');
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  const b = a.p().battle;
  assert.ok(b && !b.over);
  const hp = a.p().ch.hp;
  world.disconnect(a.id, a.p().send);
  assert.equal(world.online.has(a.id), false);
  assert.ok(world.away.has(a.id));
  world.tick();
  const back = world.connect(a.id, m => a.inbox.push(m));
  assert.equal(back.battle, b, 'same fight, right where it was');
  assert.equal(back.ch.hp, hp);
  assert.equal(a.last('state').battle != null, true, 'the fight shows again');
  assert.equal(b.over, false);
});

// ---- party support: heals, revives, taunts ----
const D = require('../server/game/data');
// Puts it on `ch`'s turn by letting the others guard.
function turnOf(chars, b, ch) {
  let n = 0;
  while (b.turn !== 'p:' + ch.name && !b.over && n++ < 20) Combat.act(byName(chars, b), b, { type: 'guard' }, () => 0.5);
}

test('party: heal skills and potions can go to a teammate', () => {
  const a = strong('Ash'), z = strong('Zed');
  a.level = 6; C.rest(a);
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'] });
  turnOf([a, z], b, a);
  z.hp = 10;
  Combat.act(a, b, { type: 'skill', skill: 'patchup', ally: 'Zed' }, () => 0.5);
  assert.ok(z.hp > 10, 'Zed healed by Ash');
  assert.ok(b.log.some(l => l.startsWith("Ash's Patch Up: Zed recovers")));
  turnOf([a, z], b, a);
  if (!b.over) {
    const hpBefore = z.hp; z.hp = 5; a.inventory.tonic = 1;
    Combat.act(a, b, { type: 'item', item: 'tonic', ally: 'Zed' }, () => 0.5);
    assert.equal(z.hp, Math.min(C.stats(z).hp, 5 + D.ITEMS.tonic.heal));
    assert.ok(hpBefore >= 0);
  }
  // attack skills can't be aimed at a friend
  turnOf([a, z], b, a);
  if (!b.over) assert.throws(() => Combat.act(a, b, { type: 'skill', skill: 'patchup', ally: 'Nobody' }, () => 0.5), /isn't in this fight/);
});

test('party: a Wakeroot Salve brings a fallen friend back; a plain heal cannot', () => {
  const a = strong('Ash'), z = strong('Zed');
  a.level = 6; C.rest(a);
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { foes: ['mudjaw'] });
  turnOf([a, z], b, a);
  z.hp = 0; Combat.act(a, b, { type: 'guard' }, () => 0.5); // Zed is now marked down
  turnOf([a], b, a);
  assert.ok(b.allies.find(u => u.name === 'Zed').down);
  assert.throws(() => Combat.act(a, b, { type: 'skill', skill: 'patchup', ally: 'Zed' }, () => 0.5), /Only a revive/);
  a.inventory.wakesalve = 1;
  Combat.act(a, b, { type: 'item', item: 'wakesalve', ally: 'Zed' }, () => 0.5);
  assert.ok(b.log.some(l => l.includes(`Zed is back on their feet with ${Math.round(C.stats(z).hp * D.ITEMS.wakesalve.revive)} HP`)));
  assert.ok(z.hp > 0 || b.over, 'Zed is up (monsters may have hit since)');
  assert.ok(D.SHOP.includes('wakesalve'));
});

test('party: Mender Rebirth revives a fallen friend at half HP', () => {
  assert.equal(D.SKILLS.rebirth.revive, 0.5);
  assert.ok(D.SKILLS.rebirth.ally);
});

test('party: a Warden guarding calls the monsters onto them', () => {
  const w = strong('Wal', 'human'), z = strong('Zed');
  w.cls = 'warden';
  const b = Combat.startGroupBattle([w, z], 'mossbarrow', () => 0.5, { foes: ['sludgepup', 'sludgepup'] });
  turnOf([w, z], b, w);
  Combat.act(w, b, { type: 'guard' }, () => 0.5);
  assert.ok(b.log.some(l => l === 'Wal raises a shield and calls the monsters on!'));
  for (const f of b.foes.filter(f => f.hp > 0)) assert.equal(f.taunt.key, 'p:Wal');
  // every monster hit after the taunt went to the Warden
  const after = b.log.slice(b.log.indexOf('Wal raises a shield and calls the monsters on!'));
  assert.ok(!after.some(l => / hits Zed /.test(l)), 'nobody hit Zed while taunted');
});

test('party: Taunting Roar taunts every foe for 3 rounds', () => {
  assert.equal(D.SKILLS.tauntroar.taunt, 3);
});

test('world: clanmates in a party fight both earn Merit, and the clan bonus goes in each player\'s own notes', () => {
  const { world, mk } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  const clanId = Number(world.store.q.insertClan.run('Reed Wolves', 'RW', 'Ash', 0).lastInsertRowid);
  world.clans.join(a.id, 'Ash', clanId, 'leader', -1e10); // joined long ago: past the trial
  world.clans.join(z.id, 'Zed', clanId, 'member', -1e10);
  const st = world.clans.load(clanId); st.wings.treasury = 1; world.clans.store(clanId, st);
  a.do({ t: 'party.invite', name: 'Zed' });
  z.do({ t: 'party.accept', from: 'Ash' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  let n = 0;
  while (!a.p().battle.over && n++ < 200) (a.last('state').battle.yourTurn ? a : z).do({ t: 'fight.act', action: { type: 'attack' } });
  const b = a.p().battle;
  assert.equal(b.result, 'victory');
  const wins = b.defeated.length;
  for (const c of [a, z]) assert.equal(world.clans.memberRow(c.id, clanId).merit, wins);
  assert.ok(b.notes.Ash.some(l => /^Clan bonus/.test(l)) && b.notes.Zed.some(l => /^Clan bonus/.test(l)));
  assert.ok(!b.log.some(l => /^Clan bonus/.test(l)), 'not in the shared log');
});

// A clan with the given wings built; members joined long ago (past the trial).
function clanWith(world, wings, ...members) {
  const clanId = Number(world.store.q.insertClan.run('Reed Wolves', 'RW', members[0].name, 0).lastInsertRowid);
  members.forEach((m, i) => world.clans.join(m.id, m.name, clanId, i ? 'member' : 'leader', -1e10));
  const st = world.clans.load(clanId); Object.assign(st.wings, wings); world.clans.store(clanId, st);
  return clanId;
}

test('clan Stable: the taming bonus helps the clan member in a party fight, not their partymates', () => {
  const { world, mk } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  clanWith(world, { stable: 2 }, { id: a.id, name: 'Ash' }); // Zed is not in the clan
  a.do({ t: 'party.invite', name: 'Zed' });
  z.do({ t: 'party.accept', from: 'Ash' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  const b = a.p().battle;
  assert.equal(b.group, true);
  const t = b.foes[0];
  t.hp = Math.floor(t.maxHp * 0.2); // low HP so neither chance sits at 0
  const diff = Combat.tameChance(a.p().ch, b, t) - Combat.tameChance(z.p().ch, b, t);
  assert.ok(Math.abs(diff - 0.015) < 1e-9, `Stable level 2 gives Ash +1.5% (got ${diff})`);
});

test('clan Stable: solo fights still get the taming bonus', () => {
  const { world, mk } = worldWith();
  const a = mk('Ash');
  clanWith(world, { stable: 1 }, { id: a.id, name: 'Ash' });
  a.do({ t: 'fight.start', zone: 'mossbarrow' });
  const b = a.p().battle, t = b.foes[0];
  t.hp = Math.floor(t.maxHp * 0.2);
  const withBonus = Combat.tameChance(a.p().ch, b, t);
  b.allies[0].clanTame = 0;
  assert.ok(Math.abs(withBonus - Combat.tameChance(a.p().ch, b, t) - 0.01) < 1e-9);
});

test('clan Workshop: 10% off the job trainer and the cauldron fee at wing level 5', () => {
  const Jobs = require('../server/game/jobs');
  const Brew = require('../server/game/brew');
  const Fees = require('../server/game/fees');
  const { world, mk } = worldWith();
  const a = mk('Ash'), z = mk('Zed');
  clanWith(world, { workshop: 5 }, { id: a.id, name: 'Ash' });
  for (const c of [a, z]) {
    const ch = c.p().ch; ch.level = 10; C.chooseJob(ch, 'brewing'); C.gainJobXp(ch, 1e7); ch.gold = 5000;
  }
  const full = Jobs.trainFee(a.p().ch.job);
  a.do({ t: 'job.train' }); z.do({ t: 'job.train' });
  assert.equal(a.p().ch.gold, 5000 - Math.round(full * 0.9), 'Ash pays 10% less');
  assert.equal(z.p().ch.gold, 5000 - full, 'Zed pays full price');
  // the cauldron fee (recipes Lv 50+), as the World sets it before a brew
  const ch = a.p().ch;
  ch.job.level = 50; ch.gold = 1000;
  Object.assign(ch.inventory, { fish_t5: 1, dunesilk: 1, gem_t1: 1 });
  world.applyFeeCut(a.p());
  const r = Brew.finish(ch, { recipe: 'elixir_fortune' }, false, C.removeItem);
  assert.equal(r.fee, 225, '250 gold less 10%');
  Fees.setFeeCut(ch, 0);
  assert.equal(Fees.cutFee(ch, 250), 250);
});
