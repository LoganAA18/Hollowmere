// Mock fights: plain player stats (no weapon, armor or charm) against mock monsters at the
// player's level, solo against packs of 1 to 4. Old monster logic vs the new brain.
// Monsters normally assume you wear gear of your level (GEARED x1.12 on HP and hit); the mock
// monsters take that out, so it's stats against stats.
//
//   node tools/balance/mock.js            markdown report
//   N=40 LEVELS=10,50 node tools/balance/mock.js
//   SPLIT=0.85/0.95,0.7/0.85,0.6/0.8 node tools/balance/mock.js   (try a tougher pack split)
//
// Mock pack: a random mix of six mock monsters, one per role, each with that role's usual moves.
const path = require('node:path');
const G = path.join(__dirname, '..', '..', 'server', 'game');
const D = require(path.join(G, 'data'));
const C = require(path.join(G, 'character'));
const Combat = require(path.join(G, 'combat'));
const B = require(path.join(G, 'bestiary'));
const MAI = require(path.join(G, 'monster-ai'));
const S = require('./sim');

const N = Number(process.env.N || 24);
const LEVELS = (process.env.LEVELS || '5,10,25,50,75,100').split(',').map(Number);
const GEARED = 1.12;
// SPLIT="0.85/0.95,0.7/0.85,0.6/0.8" tries another pack split (HP/hit per monster for packs of 2, 3, 4)
if (process.env.SPLIT) process.env.SPLIT.split(',').forEach((v, i) => { const [hp, str] = v.split('/').map(Number); B.GROUP[i + 2] = { hp, str }; });

const MOCKS = {
  mock_brute:      ['Mock Brute', 'brute', ['slam', 'enrage']],
  mock_skirmisher: ['Mock Skirmisher', 'skirmisher', ['rend', 'flurry']],
  mock_tank:       ['Mock Tank', 'tank', ['shell', 'crush']],
  mock_caster:     ['Mock Caster', 'caster', ['scorch', 'curse']],
  mock_support:    ['Mock Healer', 'support', ['mendpack', 'ward']],
  mock_swarm:      ['Mock Swarmling', 'swarm', ['poisonspit']],
};
for (const [id, [name, role, moves]] of Object.entries(MOCKS)) B.MONSTER_DEFS[id] = { name, role, moves, tame: 0 };
const ids = Object.keys(MOCKS);

function pack(L, n, rng) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const m = B.monsterAt(ids[Math.floor(rng() * ids.length)], L, 'normal', n, null);
    m.hp = Math.max(5, Math.round(m.hp / GEARED)); m.str = Math.max(1, Math.round(m.str / GEARED));
    out.push(Combat.foeUnit(m, 'f' + i));
  }
  return out;
}

function run(enabled, cls, L, n, seed) {
  MAI.AI.enabled = enabled;
  const rng = S.rngFrom(seed);
  const p = L >= D.PATH_LEVEL ? Object.keys(D.CLASSES[cls].paths)[seed % 2] : null;
  const ch = S.makeChar('human', cls, p, L); ch.inventory = {};
  const max = C.stats(ch).hp;
  const b = Combat.startBattle(ch, 'practice', rng, { units: pack(L, n, rng) });
  let t = 0;
  while (!b.over && t < 200) { Combat.act(ch, b, S.chooseAction(ch, b), rng); t++; }
  const won = b.result === 'victory';
  return { won, lost: won ? 1 - ch.hp / max : 1, rounds: b.round, heals: b.log.filter(l => /recovers \d+ HP|to shield the/.test(l) && !/^(You|Your)/.test(l)).length };
}

if (require.main === module) {
  const pct = x => `${Math.round(x * 100)}%`;
  const out = ['# Mock fights: plain stats, no gear, solo vs packs', '',
    `Human of each class, ${N} fights per class per cell, mock monsters at your level with the gear assumption removed. Cells are old logic → new brain.`, '',
    '| Lv | Pack | Win | HP lost (wins) | Rounds | Monster heals/shields per fight | Weakest class (new) |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const L of LEVELS) for (const n of [1, 2, 3, 4]) {
    const agg = { false: { w: 0, lost: 0, r: 0, h: 0, k: 0 }, true: { w: 0, lost: 0, r: 0, h: 0, k: 0 } };
    const perCls = {};
    let seed = L * 1000 + n * 100;
    for (const cls of Object.keys(D.CLASSES)) for (let i = 0; i < N; i++) {
      const s = seed++;
      for (const on of [false, true]) {
        const r = run(on, cls, L, n, s), a = agg[on];
        a.k++; a.w += r.won; a.lost += r.won ? r.lost : 0; a.r += r.rounds; a.h += r.heals;
        if (on) { perCls[cls] = perCls[cls] || [0, 0]; perCls[cls][0] += r.won; perCls[cls][1]++; }
      }
    }
    const o = agg.false, nw = agg.true;
    const weak = Object.entries(perCls).sort((x, y) => x[1][0] / x[1][1] - y[1][0] / y[1][1])[0];
    out.push(`| ${L} | ${n} | ${pct(o.w / o.k)} → ${pct(nw.w / nw.k)} | ${pct(o.lost / Math.max(1, o.w))} → ${pct(nw.lost / Math.max(1, nw.w))} | ${(o.r / o.k).toFixed(1)} → ${(nw.r / nw.k).toFixed(1)} | ${(o.h / o.k).toFixed(1)} → ${(nw.h / nw.k).toFixed(1)} | ${weak[0]} ${pct(weak[1][0] / weak[1][1])} |`);
  }
  MAI.AI.enabled = true;
  console.log(out.join('\n'));
}
