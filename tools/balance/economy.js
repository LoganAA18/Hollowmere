'use strict';
// Economy balance pass (jobs step J9). Estimates gold earned per hour of fighting at each level,
// what drops are worth at the NPC (30%) and at the trading post, and how long each gold sink
// costs in hours of fighting. Run: node tools/balance/economy.js [fightsPerHour]
// Assumptions (drafts): a fight plus walking takes about 45 seconds (80 fights an hour); players
// fight in the zone that fits their level; trading post prices are about 2x NPC price.
const B = require('../../server/game/bestiary');
const D = require('../../server/game/data');
const Jobs = require('../../server/game/jobs');
const SM = require('../../server/game/smith');
const MW = require('../../server/game/masterwork');
const C = require('../../server/game/character');

const FPH = Number(process.argv[2]) || 80;
let seed = 7; const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const zoneFor = L => Object.entries(B.ZONE_DEFS).filter(([, z]) => z.levels[0] <= L).pop()[0];
const npc = id => Math.max(1, Math.floor((D.ITEMS[id] || { price: 0 }).price * D.SELL_RATE));

function fightHour(L, fights = 4000) {
  const zid = zoneFor(L);
  let gold = 0, lootNpc = 0, lootFull = 0, gearNpc = 0, xp = 0;
  for (let i = 0; i < fights; i++) {
    for (const f of B.encounter(zid, L, rng)) {
      const r = f.reward; if (!r) continue;
      gold += (r.gold[0] + r.gold[1]) / 2; xp += r.xp;
      for (const [id, c] of r.drops) { const p = Math.min(1, c); lootNpc += p * npc(id); lootFull += p * (D.ITEMS[id] ? D.ITEMS[id].price : 0); }
      const gid = require('../../server/game/gear').roll(r.gear.level, r.gear.rank, 'warden', 1, rng);
      if (gid) gearNpc += npc(gid);
    }
  }
  const k = FPH / fights;
  return { zone: zid, gold: gold * k, lootNpc: lootNpc * k, lootPost: lootFull * k * 0.95 * 0.67, gearNpc: gearNpc * k, xpPerHour: xp * k, hoursPerLevel: C.xpForLevel(L) / (xp * k) };
}

const rows = [];
for (const L of [5, 10, 20, 30, 40, 50, 60, 75, 90, 100]) {
  const h = fightHour(L);
  const income = h.gold + h.lootNpc + h.gearNpc;
  rows.push({ L, ...h, income });
}
const f0 = n => Math.round(n).toLocaleString('en-US');
console.log(`# Economy pass (${FPH} fights an hour)\n`);
console.log('| Lv | Zone | Gold drops/h | Loot at NPC/h | Gear at NPC/h | Total/h | Hours per char level |');
console.log('|---|---|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.L} | ${r.zone} | ${f0(r.gold)} | ${f0(r.lootNpc)} | ${f0(r.gearNpc)} | ${f0(r.income)} | ${r.hoursPerLevel.toFixed(2)} |`);

const incomeAt = L => { let best = rows[0]; for (const r of rows) if (r.L <= L) best = r; return best.income; };
console.log('\n## Sinks in hours of fighting income\n');
console.log('| Sink | Gold | Hours at the level it is paid |');
console.log('|---|---|---|');
for (let k = 1; k <= 9; k++) { const fee = Jobs.trainFee({ id: 'mining', level: 10 * k, xp: 0, trained: k - 1 }), L = Math.min(100, 10 * k + 5); console.log(`| Job trainer past ${10 * k} | ${f0(fee)} | ${(fee / incomeAt(L)).toFixed(1)} h (char Lv ${L}) |`); }
let setTotal = 0; for (let p = 1; p <= 10; p++) setTotal += SM.SMITH.setFee(p, 9);
console.log(`| Gem setting +1..+10 on tier 10 gear (fees only, one try each) | ${f0(setTotal)} | ${(setTotal / incomeAt(100)).toFixed(1)} h |`);
for (const [id, R] of Object.entries(MW.MW.ranks)) console.log(`| Masterwork ${R.name} try (gold only) | ${f0(R.gold)} | ${(R.gold / incomeAt(R.level)).toFixed(1)} h |`);
console.log(`| Restore a One of One (gold only) | ${f0(MW.MW.restore.gold)} | ${(MW.MW.restore.gold / incomeAt(100)).toFixed(1)} h |`);
for (const t of [0, 4, 6, 9]) { const fee = SM.stationFee(SM.RECIPES[`blade_t${t}`]); console.log(`| Forge station fee, tier ${t + 1} blade | ${fee} | ${(fee / incomeAt(SM.RECIPES['blade_t' + t].level || 1) * 60).toFixed(1)} min |`); }
const inn = L => 2 * L; console.log(`| Inn at Lv 50 | ${inn(50)} | ${(inn(50) / incomeAt(50) * 60).toFixed(1)} min |`);
