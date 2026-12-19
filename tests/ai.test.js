// Monster battle AI: the brain (smart choices) and the referee (fair-fight rules).
const test = require('node:test');
const assert = require('node:assert');
const C = require('../server/game/character');
const Combat = require('../server/game/combat');
const B = require('../server/game/bestiary');
const MAI = require('../server/game/monster-ai');

const hero = (name = 'Ash', race = 'human') => { const ch = C.createCharacter(name, race); ch.alloc.vit = 20; C.rest(ch); return ch; };
// A practice monster with chosen numbers (no zone, so no rewards and no calling for help).
const brute = (key, extra = {}) => Combat.foeUnit({ id: 'gnarlboar', name: 'Test Brute', level: 30, hp: 5000, str: 500, def: 1, agi: 1, moves: [], ...extra }, key);

test('ai: one monster turn takes at most a third-ish of your HP (burst cap)', () => {
  const ch = hero();
  const max = C.stats(ch).hp;
  // the monster is much faster, so it acts first and its hit would be lethal many times over
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [brute('f0', { agi: 999 })] });
  assert.ok(ch.hp > 0, 'still standing');
  assert.ok(max - ch.hp <= Math.floor(max * MAI.AI.burstCap.normal) + 1, `lost ${max - ch.hp} of ${max}`);
  assert.ok(b.turn, 'and it is your turn');
});

test('ai: all monsters together cannot knock you out between two of your turns from full HP (window cap)', () => {
  const ch = hero();
  const max = C.stats(ch).hp;
  const units = ['f0', 'f1', 'f2', 'f3'].map(k => brute(k, { agi: 999 }));
  const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units });
  assert.ok(ch.hp > 0, 'four huge hits in a row, still standing');
  assert.ok(max - ch.hp <= Math.floor(max * MAI.AI.windowCap.normal) + 4, `lost ${max - ch.hp} of ${max}`);
  assert.equal(b.allies[0].lastWindow, max - ch.hp, 'the window is tracked for balance tools');
});

test('ai: bosses hit harder than the normal cap (raids stay dangerous)', () => {
  const ch = hero();
  const max = C.stats(ch).hp;
  Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [brute('f0', { agi: 999, boss: true })] });
  assert.ok(max - ch.hp > max * MAI.AI.burstCap.normal, 'a boss can go past the normal burst cap');
  assert.ok(max - ch.hp <= Math.floor(max * MAI.AI.burstCap.boss) + 1);
});

test('ai: the pack uses one special move a round, not one each', () => {
  const rend = B.MOVES.rend.chance, cd = B.MOVES.rend.cd;
  B.MOVES.rend.chance = 1; B.MOVES.rend.cd = 0;
  try {
    const ch = hero(); ch.alloc.vit = 200; C.rest(ch);
    const units = ['f0', 'f1', 'f2'].map(k => brute(k, { str: 2, agi: 999, moves: ['rend'] }));
    const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units });
    for (let r = 0; r < 4 && !b.over; r++) Combat.act(ch, b, { type: 'guard' }, () => 0.5);
    const perRound = []; let n = 0;
    for (const line of b.log) {
      if (/^You brace/.test(line)) { perRound.push(n); n = 0; }
      if (/uses Rending Bite/.test(line)) n++;
    }
    perRound.push(n);
    assert.ok(perRound.every(x => x <= 1), `specials per round: ${perRound}`);
    assert.ok(perRound.some(x => x === 1), 'but they do use them');
  } finally { B.MOVES.rend.chance = rend; B.MOVES.rend.cd = cd; }
});

test('ai: a normal monster will not add a second poison/bleed/burn on top of one', () => {
  const rend = B.MOVES.rend.chance;
  B.MOVES.rend.chance = 1;
  try {
    const ch = hero(); ch.alloc.vit = 200; C.rest(ch);
    // a slow monster, so you act first and can be poisoned before it ever moves
    const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [brute('f0', { str: 2, agi: 1, moves: ['rend'] })] });
    assert.ok(b.turn, 'your turn first');
    b.allies[0].effects.push({ id: 'poison', turns: 9, power: 1 });
    for (let r = 0; r < 3 && !b.over; r++) Combat.act(ch, b, { type: 'guard' }, () => 0.5);
    assert.ok(b.log.some(l => /The Test Brute hits you/.test(l)), 'it attacks');
    assert.ok(!b.log.some(l => /uses Rending Bite/.test(l)), 'no bleed on top of poison');
  } finally { B.MOVES.rend.chance = rend; }
});

test('ai: a wound-up blow lands on the player it warned', () => {
  const a = hero('Ash'), z = hero('Zed', 'dwarf');
  const slam = B.MOVES.slam.chance;
  B.MOVES.slam.chance = 1;
  try {
    const b = Combat.startGroupBattle([a, z], 'mossbarrow', () => 0.5, { units: [brute('f0', { str: 3, agi: 999, moves: ['slam'] })] });
    const wind = b.foes[0].effects.find(e => e.id === 'windup');
    assert.ok(wind && wind.at, 'the wind-up remembers its target');
    const warned = b.allies.find(u => u.key === wind.at);
    assert.ok(b.log.some(l => l.includes(`at ${warned.name}`)), 'the log names who it is aimed at');
  } finally { B.MOVES.slam.chance = slam; }
});

test('ai: the mood eases off when you are losing and pushes when you are winning', () => {
  assert.deepEqual(MAI.mood(0.6, 0.6, false), { ease: 0, push: 0 }, 'an even fight changes nothing');
  const losing = MAI.mood(0.2, 0.9, false);
  assert.ok(losing.ease > 0.4 && losing.push === 0);
  const winning = MAI.mood(1, 0.2, false);
  assert.ok(winning.push > 0.25 && winning.ease === 0);
  assert.ok(MAI.mood(0.2, 0.9, true).ease < losing.ease, 'bosses feel it less');
});

test('ai: the brain heals when hurt, never shields twice, and skips a hex you already have', () => {
  const has = (u, id) => (u.fx || []).includes(id);
  const frac = u => u.f;
  const base = { foe: { f: 0.2 }, target: { fx: ['bleed'] }, frac, has, allies: [{ f: 0.2 }], playerSide: [{}], hitHard: false, powered: false, steady: false };
  assert.ok(MAI.score({ ...base, mv: B.MOVES.lick }) > 2, 'heal is worth a lot at 20% HP');
  assert.ok(MAI.score({ ...base, foe: { f: 0.45 }, mv: B.MOVES.lick }) < MAI.score({ ...base, mv: B.MOVES.lick }));
  assert.ok(MAI.score({ ...base, mv: B.MOVES.rend }) < 1, 'bleeding you again is worth less than a plain hit');
  assert.ok(MAI.score({ ...base, target: { fx: ['guard'] }, mv: B.MOVES.slam }) < 1, 'no big wind-up into a raised guard');
  // choose: the best option when sharp
  const opts = [{ id: null, value: 1 }, { id: 'x', value: 3 }];
  assert.equal(MAI.choose(opts, 1, () => 0.5).id, 'x');
});

test('ai: monsters above your level are rarer', () => {
  let s = 7; const rng = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const count = {};
  for (let i = 0; i < 3000; i++) for (const f of B.encounter('mossbarrow', 1, rng, { boss: false, elite: false })) count[f.level] = (count[f.level] || 0) + 1;
  assert.ok(count[1] > count[2] && count[2] > count[3], JSON.stringify(count));
  assert.ok(count[3] > 0, 'but they still show up');
});

test('ai: AI=0 switch turns the referee off (balance tools compare both)', () => {
  MAI.AI.enabled = false;
  try {
    const ch = hero();
    const b = Combat.startBattle(ch, 'mossbarrow', () => 0.5, { units: [brute('f0', { agi: 999 })] });
    assert.equal(b.result, 'defeat', 'without the referee the huge hit lands in full');
  } finally { MAI.AI.enabled = true; }
});
