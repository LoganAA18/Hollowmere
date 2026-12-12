// Level 100 showdown: every race x path x stat build against the practice gauntlet.
//   node tools/balance/lv100.js   (N=60 by default)
const path = require('node:path');
const D = require(path.join(__dirname, '..', '..', 'server', 'game', 'data'));
const S = require('./sim');
const N = Number(process.env.N || 60);
const rows = [];
let seed = 1;
for (const race of Object.keys(D.RACES)) for (const [cls, c] of Object.entries(D.CLASSES)) for (const p of Object.keys(c.paths)) for (const build of Object.keys(S.BUILDS)) {
  const r = { race, cls, path: p, build };
  let rounds = 0;
  for (const kind of ['standard', 'group', 'boss']) {
    let w = 0;
    for (let i = 0; i < N; i++) { const f = S.fight(race, cls, p, 100, kind, seed++, build); w += f.won; if (kind === 'boss') rounds += f.rounds; }
    r[kind] = w / N;
  }
  r.bossRounds = rounds / N;
  r.score = (r.standard + r.group + 2 * r.boss) / 4;
  rows.push(r);
}
console.log(JSON.stringify(rows));
