// Monster AI check: the same fights with the old monster logic and with the new brain + referee
// (server/game/monster-ai.js). Every race x class (x path) at each zone's low, middle and top level.
//
//   node tools/balance/ai.js                 markdown report
//   N=10 ZONES=mossbarrow,ashfall node tools/balance/ai.js
//
// Columns per side (old / new):
//   win      normal fights won            HP lost   average share of max HP lost in a won fight
//   spike    share of fights where the monsters took 50%+ of your max HP between two of your turns
//   sudden   share of LOST fights where you were above half HP on your last turn (knocked out unseen)
//   boss     zone boss fights won (top level only)
// "old" also uses flat monster levels (before this change a monster 2 levels above you was as
// common as one at your level).
const path = require('node:path');
const G = path.join(__dirname, '..', '..', 'server', 'game');
const D = require(path.join(G, 'data'));
const C = require(path.join(G, 'character'));
const Combat = require(path.join(G, 'combat'));
const B = require(path.join(G, 'bestiary'));
const MAI = require(path.join(G, 'monster-ai'));
const S = require('./sim');

const N = Number(process.env.N || 6);
const ONLY = process.env.ZONES ? process.env.ZONES.split(',') : null;

function setups(level) {
  const out = [];
  for (const race of Object.keys(D.RACES)) for (const [cls, c] of Object.entries(D.CLASSES)) {
    if (level >= D.PATH_LEVEL) for (const p of Object.keys(c.paths)) out.push([race, cls, p]);
    else out.push([race, cls, null]);
  }
  return out;
}

function fight(race, cls, p, L, zoneId, opts, seed) {
  const rng = S.rngFrom(seed);
  const ch = S.makeChar(race, cls, p, L); ch.inventory = {};
  const max = C.stats(ch).hp;
  const units = B.encounter(zoneId, L, rng, opts).map((m, i) => Combat.foeUnit({ ...m, zone: zoneId }, 'f' + i));
  const b = Combat.startBattle(ch, zoneId, rng, { units });
  const pu = b.allies[0];
  let t = 0, spike = false, lastTurnHp = ch.hp;
  while (!b.over && t < 160) {
    lastTurnHp = ch.hp;
    Combat.act(ch, b, S.chooseAction(ch, b), rng); t++;
    const w = b.over ? pu.window || 0 : pu.lastWindow || 0;
    if (w >= 0.5 * max) spike = true;
  }
  const won = b.result === 'victory';
  return { won, hpLost: won ? 1 - ch.hp / max : 1, spike, sudden: !won && b.result === 'defeat' && lastTurnHp > 0.5 * max, rounds: b.round };
}

// "old" = the logic before this change: no brain/referee and flat monster levels
function setMode(enabled) {
  MAI.AI.enabled = enabled;
  B.ABOVE_WEIGHT.splice(0, 3, ...(enabled ? NEW_WEIGHT : [1, 1, 1]));
}
const NEW_WEIGHT = [...B.ABOVE_WEIGHT];

// A party of 3 (mixed classes) against a zone's group encounter. Simple party play: hit the
// weakest monster, brace when a blow is wound up at you. Measures spikes per player.
function groupSide(enabled, zoneId, L, fights) {
  setMode(enabled);
  const classes = Object.keys(D.CLASSES), races = Object.keys(D.RACES);
  let n = 0, w = 0, sp = 0, pn = 0, downs = 0, sudden = 0;
  for (let i = 0; i < fights; i++) {
    const rng = S.rngFrom(90000 + i);
    const chars = [0, 1, 2].map(k => {
      const cls = classes[(i + k) % classes.length];
      const p = L >= D.PATH_LEVEL ? Object.keys(D.CLASSES[cls].paths)[(i + k) % 2] : null;
      const ch = S.makeChar(races[(i * 3 + k) % races.length], cls, p, L); ch.inventory = {}; ch.name = 'P' + k; return ch;
    });
    const max = chars.map(c => C.stats(c).hp);
    const b = Combat.startGroupBattle(chars, zoneId, rng);
    const lastHp = chars.map(c => c.hp), spiked = [false, false, false];
    let t = 0;
    while (!b.over && b.turn && t < 400) {
      const pu = b.allies.find(u => u.key === b.turn), k = chars.indexOf(pu.ch);
      const w0 = pu.lastWindow || 0; if (w0 >= 0.5 * max[k]) spiked[k] = true;
      lastHp[k] = pu.ch.hp;
      const live = b.foes.filter(f => f.hp > 0);
      const winding = live.some(f => f.effects.some(e => e.id === 'windup' && (!e.at || e.at === pu.key)));
      const target = live.reduce((a, f) => (f.hp < a.hp ? f : a), live[0]);
      Combat.act(pu.ch, b, winding ? { type: 'guard' } : { type: 'attack', target: target.key }, rng); t++;
      for (const u of b.allies) if (u.kind === 'player' && u.down && !u.counted) {
        u.counted = true; const j = chars.indexOf(u.ch); downs++; if (lastHp[j] > 0.5 * max[j]) sudden++;
      }
    }
    n++; w += b.result === 'victory'; sp += spiked.filter(Boolean).length; pn += 3;
  }
  return { win: w / n, spike: sp / pn, sudden: downs ? sudden / downs : 0, downs: downs / pn };
}

function side(enabled, zoneId, L, boss) {
  setMode(enabled);
  let n = 0, w = 0, lost = 0, sp = 0, losses = 0, sudden = 0, bw = 0, bn = 0, rounds = 0;
  let seed = 1000 * L + 7;
  for (const [race, cls, p] of setups(L)) for (let i = 0; i < N; i++) {
    const s = seed++;
    const r = fight(race, cls, p, L, zoneId, { boss: false, elite: false }, s);
    n++; w += r.won; lost += r.won ? r.hpLost : 0; sp += r.spike; rounds += r.rounds;
    if (!r.won) { losses++; sudden += r.sudden; }
    if (boss) { bn++; bw += fight(race, cls, p, L, zoneId, { boss: true }, s + 500000).won; }
  }
  return { win: w / n, hpLost: lost / Math.max(1, w), spike: sp / n, sudden: losses ? sudden / losses : 0, boss: bn ? bw / bn : null, rounds: rounds / n };
}

if (require.main === module) {
  const pct = x => (x == null ? '-' : `${Math.round(x * 100)}%`);
  const out = ['# Monster AI: old logic vs new brain + referee', '', `${N} fights per race/class/path at each level. Cells are old → new.`, '',
    '| Zone | Lv | Normal win | HP lost | Spike fights | Sudden KOs | Rounds | Boss win |', '| --- | --- | --- | --- | --- | --- | --- | --- |'];
  for (const [id, z] of Object.entries(B.ZONE_DEFS)) {
    if (ONLY && !ONLY.includes(id)) continue;
    const [lo, hi] = z.levels;
    for (const L of [...new Set([lo, Math.round((lo + hi) / 2), hi])]) {
      const a = side(false, id, L, L === hi), b = side(true, id, L, L === hi);
      out.push(`| ${z.name} | ${L} | ${pct(a.win)} → ${pct(b.win)} | ${pct(a.hpLost)} → ${pct(b.hpLost)} | ${pct(a.spike)} → ${pct(b.spike)} | ${pct(a.sudden)} → ${pct(b.sudden)} | ${a.rounds.toFixed(1)} → ${b.rounds.toFixed(1)} | ${pct(a.boss)} → ${pct(b.boss)} |`);
    }
  }
  out.push('', '## Party of 3 (simple play), zone group fights', '',
    '| Zone | Lv | Party win | Spike (per player) | Players knocked out | Of those, from above half HP |', '| --- | --- | --- | --- | --- | --- |');
  for (const [id, z] of Object.entries(B.ZONE_DEFS)) {
    if (ONLY && !ONLY.includes(id)) continue;
    const L = Math.round((z.levels[0] + z.levels[1]) / 2);
    const a = groupSide(false, id, L, N * 20), b = groupSide(true, id, L, N * 20);
    out.push(`| ${z.name} | ${L} | ${pct(a.win)} → ${pct(b.win)} | ${pct(a.spike)} → ${pct(b.spike)} | ${pct(a.downs)} → ${pct(b.downs)} | ${pct(a.sudden)} → ${pct(b.sudden)} |`);
  }
  setMode(true);
  console.log(out.join('\n'));
}

module.exports = { side };
