// Balance check for the real hunting zones: every race x class (x path) at each zone's
// low, middle and top level, against normal fights, elite fights and the zone boss.
// Also "fights per rest": how many normal fights in a row before you'd need to rest.
//
//   node tools/balance/zones.js          markdown report
//   N=40 ZONES=mossbarrow,ashfall node tools/balance/zones.js
//   GEAR=uncommon node tools/balance/zones.js   (everyone wears class gear of that rarity)
const path = require('node:path');
const G = path.join(__dirname, '..', '..', 'server', 'game');
const D = require(path.join(G, 'data'));
const C = require(path.join(G, 'character'));
const Combat = require(path.join(G, 'combat'));
const B = require(path.join(G, 'bestiary'));
const S = require('./sim');
const Gear = require(path.join(G, 'gear'));

// GEAR=common|uncommon|...|mythic dresses every hero in their class's gear of that rarity, at their tier.
const GEAR = process.env.GEAR || null;
function mk(race, cls, p, L) {
  const ch = S.makeChar(race, cls, p, L); ch.inventory = {};
  if (GEAR) {
    for (const kind of Gear.CLASS_KINDS[cls]) ch.equipment[Gear.KINDS[kind].slot] = Gear.gearId(Gear.tierFor(L), kind, GEAR);
    C.rest(ch);
  }
  return ch;
}

const N = Number(process.env.N || 24);
const ONLY = process.env.ZONES ? process.env.ZONES.split(',') : null;

function setups(level) {
  const out = [];
  for (const race of Object.keys(D.RACES)) for (const [cls, c] of Object.entries(D.CLASSES)) {
    if (level >= D.PATH_LEVEL) for (const p of Object.keys(c.paths)) out.push([race, cls, p]);
    else out.push([race, cls, null]);
  }
  return out;
}

function run1(ch, zoneId, opts, rng) {
  const units = B.encounter(zoneId, ch.level, rng, opts).map((m, i) => Combat.foeUnit({ ...m, zone: zoneId }, 'f' + i));
  const b = Combat.startBattle(ch, zoneId, rng, { units });
  let t = 0;
  while (!b.over && t < 160) { Combat.act(ch, b, S.chooseAction(ch, b), rng); t++; }
  return { won: b.result === 'victory', rounds: b.round };
}

function zoneReport(zoneId) {
  const z = B.ZONE_DEFS[zoneId];
  const [lo, hi] = z.levels;
  const levels = [...new Set([lo, Math.round((lo + hi) / 2), hi])];
  const rows = [];
  let seed = 1;
  for (const L of levels) {
    const ss = setups(L);
    let nw = 0, nr = 0, hpLost = 0, ew = 0, bw = 0, br = 0, chain = 0, n = 0, worst = { rate: 2 };
    const perPath = {};
    for (const [race, cls, p] of ss) {
      let w = 0, bossWins = 0;
      for (let i = 0; i < N; i++) {
        const rng = S.rngFrom(seed++);
        let ch = mk(race, cls, p, L);
        const r = run1(ch, zoneId, { boss: false, elite: false }, rng);
        w += r.won; nr += r.rounds; hpLost += r.won ? 1 - ch.hp / C.stats(ch).hp : 1;
        ch = mk(race, cls, p, L);
        ew += run1(ch, zoneId, { boss: false, elite: true }, rng).won;
        ch = mk(race, cls, p, L);
        const rb = run1(ch, zoneId, { boss: true }, rng); bossWins += rb.won; br += rb.rounds;
        // fights in a row with no rest (stop at 8, or when HP falls under 25%)
        ch = mk(race, cls, p, L);
        let k = 0;
        while (k < 8) { const rr = run1(ch, zoneId, { boss: false, elite: false }, rng); if (!rr.won) break; k++; if (ch.hp < C.stats(ch).hp * 0.25) break; ch.mp = C.stats(ch).mp; }
        chain += k;
        n++;
      }
      nw += w; bw += bossWins;
      const key = p || cls;
      perPath[key] = perPath[key] || { w: 0, b: 0, n: 0 }; perPath[key].w += w; perPath[key].b += bossWins; perPath[key].n += N;
      if (w / N < worst.rate) worst = { rate: w / N, who: `${race} ${p || cls}` };
    }
    const weakBoss = Object.entries(perPath).sort((a, b) => a[1].b / a[1].n - b[1].b / b[1].n)[0];
    rows.push({ L, normal: nw / n, rounds: nr / n, hpLost: hpLost / n, elite: ew / n, boss: bw / n, bossRounds: br / n, chain: chain / n,
      worst, weakBoss: `${weakBoss[0]} ${Math.round(100 * weakBoss[1].b / weakBoss[1].n)}%` });
  }
  return { zoneId, name: z.name, levels: z.levels, rows };
}

if (require.main === module) {
  const pct = x => `${Math.round(x * 100)}%`;
  const out = ['# Zone balance (focused builds, every race and class/path)', '',
    'Targets: normal fights ~97%+ wins, 15-35% HP lost, 3-6 fights before resting; elite 70-90%; boss 50-85% at the zone\'s top level.', '',
    '| Zone | Lv | Normal win | HP lost | Fights per rest | Elite win | Boss win | Boss rounds | Weakest normal | Weakest vs boss |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const id of Object.keys(B.ZONE_DEFS)) {
    if (ONLY && !ONLY.includes(id)) continue;
    const r = zoneReport(id);
    for (const x of r.rows) out.push(`| ${r.name} | ${x.L} | ${pct(x.normal)} | ${pct(x.hpLost)} | ${x.chain.toFixed(1)} | ${pct(x.elite)} | ${pct(x.boss)} | ${x.bossRounds.toFixed(1)} | ${x.worst.who} ${pct(x.worst.rate)} | ${x.weakBoss} |`);
  }
  console.log(out.join('\n'));
}

module.exports = { zoneReport };
