'use strict';
// Energy pacing: how many hours of non-stop action a day the bar allows, and what that makes
// the ~300-hour fight to level 100 in days on the calendar. Run: node tools/balance/energy.js [fightsPerHour]
const E = require('../../server/game/energy');
const C = require('../../server/game/character');
const FPH = Number(process.argv[2]) || 80;
const perHour = FPH * E.ENERGY.cost.fight; // energy an hour of hunting burns
const HOURS_TO_100 = (() => { let s = 0; for (let l = 10; l < 100; l++) s += C.xpForLevel(l); let all = 0; for (let l = 1; l < 100; l++) all += C.xpForLevel(l); return 300 * s / all; })();
console.log(`# Energy pacing (${FPH} fights an hour, a hunt costs ${E.ENERGY.cost.fight}, so ${perHour} energy an hour)\n`);
console.log(`Fight hours from Lv10 (when energy starts) to Lv100: about ${Math.round(HOURS_TO_100)}\n`);
console.log('| Vit & Dex | Bar | Refill/day | + 2 inn bonuses | + potions (300) | Action hours/day (refill only / all) | Days to Lv100 (refill only / all) |');
console.log('|---|---|---|---|---|---|---|');
for (const v of [5, 30, 60, 100, 150]) {
  const ch = C.createCharacter('Test', 'human'); ch.level = 50; ch.alloc.vit = v - 6; ch.alloc.dex = v - 6;
  const day = E.perMinute(ch) * 1440, inn = 2 * E.ENERGY.inn.amount, pot = E.ENERGY.drinkCap.amount;
  const h1 = day / perHour, h2 = (day + inn + pot) / perHour;
  console.log(`| ${v} | ${E.maxEnergy(ch)} | ${Math.round(day)} | ${inn} | ${pot} | ${h1.toFixed(1)} / ${h2.toFixed(1)} | ${Math.round(HOURS_TO_100 / h1)} / ${Math.round(HOURS_TO_100 / h2)} |`);
}
