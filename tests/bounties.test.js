const test = require('node:test');
const assert = require('node:assert');
const C = require('../server/game/character');
const Bo = require('../server/game/bounties');
const D = require('../server/game/data');

const DAY = Date.parse('2026-12-20T12:00:00Z');

function hero(level = 1, job = null) {
  const ch = C.createCharacter('Ashe', 'human');
  ch.level = level; ch.job = job;
  return ch;
}

test('bounties: three a day, same all day, new board the next day', () => {
  const ch = hero(5);
  const a = Bo.view(ch, DAY).list.map(b => b.text);
  assert.strictEqual(a.length, Bo.RULES.perDay);
  assert.deepStrictEqual(Bo.view(ch, DAY + 3_600_000).list.map(b => b.text), a);
  const ids = Bo.view(ch, DAY + 86_400_000).list.map(b => b.id);
  assert.ok(ids.every(id => id.startsWith('2026-12-21')));
});

test('bounties: they point at zones open to your level', () => {
  for (const level of [1, 12, 40, 90]) {
    const ch = hero(level);
    for (const b of Bo.board(ch, DAY).offers) if (b.zone) assert.ok(D.ZONES[b.zone].levels[0] <= level, `${b.zone} at Lv${level}`);
  }
});

test('bounties: only taken bounties count, then claim pays once', () => {
  const ch = hero(3);
  const b = Bo.board(ch, DAY).offers.find(o => o.kind !== 'gather');
  const foe = { id: b.monster || D.ZONES[b.zone].monsters[0][0], zone: b.zone };
  Bo.victory(ch, [foe], DAY);
  assert.strictEqual(Bo.view(ch, DAY).list.find(x => x.id === b.id).have, 0);
  Bo.take(ch, b.id, DAY);
  assert.throws(() => Bo.claim(ch, b.id, DAY), /Not done/);
  const news = Bo.victory(ch, Array(b.count).fill(foe), DAY);
  assert.ok(news.some(l => /ready to claim/.test(l)));
  const gold = ch.gold, xpBefore = ch.xp + C.xpForLevel(ch.level) * 0; // xp may roll into a level
  const lines = Bo.claim(ch, b.id, DAY);
  assert.strictEqual(ch.gold, gold + b.reward.gold);
  assert.ok(lines[0].startsWith('Bounty done'));
  assert.ok(ch.xp !== xpBefore || ch.level > 3);
  assert.throws(() => Bo.take(ch, b.id, DAY), /already finished/);
});

test('bounties: a wrong-zone kill does not count', () => {
  const ch = hero(30);
  const b = Bo.board(ch, DAY).offers.find(o => o.kind !== 'gather');
  Bo.take(ch, b.id, DAY);
  Bo.victory(ch, [{ id: 'nope', zone: 'not_a_zone' }], DAY);
  assert.strictEqual(Bo.view(ch, DAY).list.find(x => x.id === b.id).have, 0);
});

test('bounties: gatherers get a gathering bounty', () => {
  const ch = hero(10, 'fishing');
  const b = Bo.board(ch, DAY).offers.find(o => o.kind === 'gather');
  assert.ok(b && b.job === 'fishing');
  Bo.take(ch, b.id, DAY);
  Bo.gathered(ch, 'mining', DAY);
  assert.strictEqual(Bo.view(ch, DAY).list.find(x => x.id === b.id).have, 0);
  for (let i = 0; i < b.count; i++) Bo.gathered(ch, 'fishing', DAY);
  assert.strictEqual(Bo.view(ch, DAY).list.find(x => x.id === b.id).have, b.count);
});
