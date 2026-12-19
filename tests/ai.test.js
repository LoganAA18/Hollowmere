// Monster battle AI: monsters play to win (Logan 2026-12-19). No caps: damage comes from stats.
const test = require('node:test');
const assert = require('node:assert');
const C = require('../server/game/character');
const Combat = require('../server/game/combat');
const B = require('../server/game/bestiary');
const MAI = require('../server/game/monster-ai');

const hero = (name = 'Ash', race = 'human') => { const ch = C.createCharacter(name, race); ch.alloc.vit = 20; C.rest(ch); return ch; };
// A practice monster with chosen numbers (no zone, so no rewards and no calling for help).
const brute = (key, extra = {}) => Combat.foeUnit({ id: 'gnarlboar', name: 'Test Brute', level: 30, hp: 5000, str: 500, def: 1, agi: 1, moves: [], ...extra }, key);
const withMove = (id, patch, fn) => { const old = { ...B.MOVES[id] }; Object.assign(B.MOVES[id], patch); try { fn(); } finally { B.MOVES[id] = old; } };

test('ai: no damage caps, a hard hitter vs a fragile player lands in full', () => {
  const ch = hero();
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [brute('f0', { agi: 999 })] });
  assert.equal(b.result, 'defeat');
});

test('ai: a hurt monster heals instead of attacking', () => {
  withMove('lick', { chance: 1 }, () => {
    const ch = hero();
    const m = brute('f0', { str: 2, moves: ['lick'] }); m.hp = 1000; // 20% HP
    const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [m] });
    Combat.act(ch, b, { type: 'guard' }, () => 0.5);
    assert.ok(b.log.some(l => /uses Lick Wounds/.test(l)), b.log.join('\n'));
  });
});

test('ai: no wind-up into a raised guard', () => {
  withMove('slam', { chance: 1, cd: 0 }, () => {
    const ch = hero(); ch.alloc.vit = 200; C.rest(ch);
    const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [brute('f0', { str: 2, moves: ['slam'] })] });
    Combat.act(ch, b, { type: 'guard' }, () => 0.5);
    const after = b.log.slice(b.log.findIndex(l => /^You brace/.test(l)));
    assert.ok(!after.some(l => /winds up/.test(l)), after.join('\n'));
  });
});

test('ai: a wound-up blow lands on the player it warned', () => {
  withMove('slam', { chance: 1 }, () => {
    const a = hero('Ash'), z = hero('Zed', 'dwarf');
    const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { units: [brute('f0', { str: 3, agi: 999, moves: ['slam'] })] });
    const wind = b.foes[0].effects.find(e => e.id === 'windup');
    assert.ok(wind && wind.at, 'the wind-up remembers its target');
    const warned = b.allies.find(u => u.key === wind.at);
    assert.ok(b.log.some(l => l.includes(`at ${warned.name}`)), 'the log names who it is aimed at');
  });
});

test('ai: the pack focuses the weakest link in a party', () => {
  const a = hero('Ash'), z = hero('Zed', 'dwarf');
  z.hp = Math.round(C.stats(z).hp * 0.3); // Zed is hurt
  const units = ['f0', 'f1', 'f2'].map(k => brute(k, { str: 1, agi: 999 }));
  let s = 3; const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const b = Combat.startGroupBattle([a, z], 'mossbarrow', rng, { units });
  assert.equal(b.focus, 'p:Zed');
  const hits = b.log.filter(l => / hits (Ash|Zed) /.test(l));
  assert.ok(hits.filter(l => /Zed/.test(l)).length > hits.length / 2, hits.join('\n'));
});

test('ai: desperation only kicks in when the monsters are losing', () => {
  assert.equal(MAI.desperation(0.5, 0.6), 0, 'even or ahead: no change');
  assert.ok(MAI.desperation(1, 0.2) > 0.4, 'losing badly: fights much harder');
});

test('ai: scoring prefers the kill, skips a hex you already have', () => {
  const has = (u, id) => (u.fx || []).includes(id);
  const frac = u => u.f;
  const base = { foe: { f: 1 }, target: { f: 1, fx: ['bleed'] }, frac, has, allies: [{ f: 1 }], playerSide: [{}], hitHard: false, powered: false };
  assert.ok(MAI.score({ ...base, mv: B.MOVES.rend }) < 1, 'bleeding you again is worth less than a plain hit');
  assert.ok(MAI.score({ ...base, target: { f: 0.2 } }) > MAI.score(base), 'a player in reach is worth more');
  const hurtFoe = { f: 0.2 };
  assert.ok(MAI.score({ ...base, foe: hurtFoe, allies: [hurtFoe], mv: B.MOVES.lick }) > 2, 'heal is worth a lot at 20% HP');
  assert.ok(MAI.score({ ...base, allies: [{ f: 1 }, { f: 0.2 }], mv: B.MOVES.shell }) > 1.5, 'shielding a friend about to fall is worth a lot');
  assert.equal(MAI.choose([{ id: null, value: 1 }, { id: 'x', value: 3 }], 1, () => 0.5).id, 'x');
  const w = MAI.weakest([{ key: 'tank', f: 0.5 }, { key: 'healer', f: 0.6 }], { frac, toughness: u => (u.key === 'tank' ? 300 : 100), healer: u => u.key === 'healer' });
  assert.equal(w.key, 'healer', 'the squishy healer goes first');
});

test('ai: healers heal and shielders shield the most hurt monster in the pack', () => {
  withMove('lick', { chance: 1 }, () => withMove('shell', { chance: 1 }, () => {
    const ch = hero(); ch.alloc.vit = 200; C.rest(ch);
    const healer = brute('f0', { name: 'Healer', str: 1, agi: 999, moves: ['lick'] });
    const shielder = brute('f1', { name: 'Shielder', str: 1, agi: 998, moves: ['shell'] });
    const hurt = brute('f2', { name: 'Hurt One', str: 1, agi: 1 }); hurt.hp = 500; // 10% HP
    const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [healer, shielder, hurt] });
    assert.ok(b.log.some(l => /uses Lick Wounds on the Hurt One/.test(l)), b.log.join('\n'));
    assert.ok(b.log.some(l => /uses Shell Up to shield the Hurt One/.test(l)), b.log.join('\n'));
    assert.ok(b.foes[2].effects.some(e => e.id === 'guard'));
  }));
});
