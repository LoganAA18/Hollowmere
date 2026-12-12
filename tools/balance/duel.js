// Sim-only player-vs-player duels (PvP isn't in the game yet).
// Uses the real character stats, skills, race kits and effect rules, in a
// simplified two-fighter loop. Companions and spirit beasts add their hits.
//
//   node tools/balance/duel.js            class + build round robin (Human), then races
//   N=60 node tools/balance/duel.js
const path = require('node:path');
const G = path.join(__dirname, '..', '..', 'server', 'game');
const D = require(path.join(G, 'data'));
const C = require(path.join(G, 'character'));
const S = require('./sim');

if (process.env.ARMOR === '0') D.ARMOR.enabled = false; // ARMOR=0 compares against the old rule
// TRIM=1 tries a Deadeye trim: Heartseeker power 3.0 -> 2.0 (HS=), Eagle Eye gives crit focus only
if (process.env.TRIM === '1') {
  D.SKILLS.heartseeker = { ...D.SKILLS.heartseeker, power: Number(process.env.HS || 2.0) };
  D.SKILLS.eagleeye = { ...D.SKILLS.eagleeye, selfs: [{ id: 'focus', turns: 4 }] };
}
const N = Number(process.env.N || 40);
const LEVEL = Number(process.env.LEVEL || 100);
const MAX_ROUNDS = 60;
// Sudden death: from this round on, damage rises 20% a round and healing falls,
// so two sustain builds can't stall forever.
const SUDDEN = 15;
let ROUND = 1;
const fatigue = () => ROUND < SUDDEN ? 1 : 1 + 0.2 * (ROUND - SUDDEN + 1);
const BAD = id => !!D.EFFECTS[id].bad;

function fighter(race, cls, p, build) {
  const ch = S.makeChar(race, cls, p, LEVEL, build);
  const st = C.stats(ch);
  return { ch, st, race, cls, path: p, build, kit: D.RACE_KITS[race], hp: st.hp, mp: st.mp,
    effects: [], readyAt: {}, resolve: 0, combo: 0, charge: 0, used: [], undying: false, spirit: 0,
    pet: cls === 'stalker' ? D.MONSTERS.reedskulk : null };
}

const has = (f, id) => f.effects.some(e => e.id === id);
const take = (f, id) => { const e = f.effects.find(x => x.id === id); if (e) f.effects = f.effects.filter(x => x !== e); return e; };

function stat(f, k) {
  let v = f.st[k];
  if (k === 'spd') { if (has(f, 'slow')) v *= 0.6; if (has(f, 'overclock')) v *= 1.3; }
  if ((k === 'def' || k === 'mdef') && has(f, 'harden')) v *= 1.5;
  if (k === 'def' && has(f, 'sunder')) v *= 0.5;
  if (k === 'dodge') { if (has(f, 'evade')) v = Math.min(0.6, v + 0.25); if (has(f, 'exposed')) v = 0; }
  if (k === 'crit' && has(f, 'focus')) v += 0.4;
  return v;
}

function addEffect(f, e, src) {
  if (BAD(e.id) && (f.kit.passive.immune || []).includes(e.id)) return;
  let turns = e.turns - (BAD(e.id) ? f.kit.twist.shorterBad || 0 : 0);
  if (turns <= 0) return;
  const entry = { id: e.id, turns, src };
  if (e.id === 'bleed') entry.power = Math.round(src.st.atk * 0.35);
  if (e.id === 'burn') entry.power = Math.round(Math.max(src.st.matk * 0.3, src.st.atk * 0.35));
  if (e.id === 'poison') entry.power = Math.round(src.st.atk * 0.3);
  if (e.root) entry.root = true;
  if (e.id === 'regen') entry.pct = e.pct || 0.06;
  f.effects = f.effects.filter(x => x.id !== e.id).concat(entry);
}

// PVP=1 tries PvP-only rules: less damage and healing, and no single hit over a share of max HP.
const PVP = process.env.PVP === '1' ? { dmg: 0.6, heal: 0.8, maxHit: 0.35 } : null;
function hurt(f, amt) {
  if (PVP) amt = Math.min(amt * PVP.dmg, f.st.hp * PVP.maxHit);
  f.hp -= Math.round(amt * fatigue());
  if (f.hp <= 0 && has(f, 'unbreakable')) f.hp = 1;
  if (f.hp <= 0 && take(f, 'lifeward')) f.hp = Math.round(f.st.hp * 0.5);
  if (f.hp <= 0 && f.kit.passive.undying && !f.undying) { f.undying = true; f.hp = 1; }
}
const heal = (f, amt) => { f.hp = Math.min(f.st.hp, f.hp + Math.max(0, Math.round(amt * (PVP ? PVP.heal : 1) / fatigue()))); };

// One hit, same formula as the real engine.
function strike(a, t, o, rng) {
  const { power = 1, magic = false, critBonus = 0, sureCrit = false, ignoreDef = false, skill = false, extra = 1, atkOverride, pen = 0 } = o;
  if (has(a, 'daze') && rng() < 0.3) return 0;
  if (rng() < stat(t, 'dodge')) return 0;
  const atk = atkOverride ?? (magic ? a.st.matk : a.st.atk);
  let dmg;
  if (D.ARMOR.enabled) dmg = C.armorHit(atk * power, magic ? stat(t, 'mdef') : ignoreDef ? 0 : stat(t, 'def'), rng, pen, C.classTough(t.cls));
  else {
    dmg = Math.max(1, Math.round((atk * power - (magic || ignoreDef ? 0 : stat(t, 'def') * 0.5)) * (0.85 + rng() * 0.3)));
    if (magic) dmg = Math.max(1, Math.round(dmg - stat(t, 'mdef') * 0.5));
  }
  let m = extra;
  if (has(a, 'fury')) m *= 1.3;
  if (has(a, 'inspired')) m *= 1.2;
  if (has(a, 'weaken')) m *= 0.75;
  if (a.kit.passive.rage && a.hp < a.st.hp / 2) m *= 1 + a.kit.passive.rage;
  if (skill && has(a, 'overclock')) m *= 1.25;
  if (skill && !magic && a.kit.twist.weaponSkill) m *= 1 + a.kit.twist.weaponSkill;
  if (atkOverride == null && take(a, 'empower')) m *= 1.5;
  if (has(t, 'ward')) m *= 0.7;
  if (has(t, 'mark')) m *= 1.25;
  if (t.kit.passive.damageResist) m *= 1 - t.kit.passive.damageResist;
  dmg = Math.max(1, Math.round(dmg * m));
  let crit = sureCrit || (atkOverride == null && !!take(a, 'surecrit'));
  if (!crit) crit = rng() < stat(a, 'crit') + critBonus + (skill ? a.kit.twist.skillCrit || 0 : 0);
  if (crit) dmg = Math.round(dmg * 1.5);
  if (take(t, 'guard')) dmg = Math.max(1, Math.floor(dmg / 2));
  hurt(t, dmg);
  const pp = atkOverride == null && D.pathPassive(a.race, a.path);
  if (pp && pp.hitEffect && !has(t, pp.hitEffect.id) && rng() < pp.hitEffect.chance) addEffect(t, { id: pp.hitEffect.id, turns: pp.hitEffect.turns }, a);
  if (!magic && atkOverride == null && has(t, 'thorns')) hurt(a, Math.max(1, Math.round(dmg * 0.25)));
  if (atkOverride == null) { a.combo = Math.min(5, a.combo + 1); if (has(a, 'lifesteal')) heal(a, Math.round(dmg * 0.2)); }
  t.resolve = Math.min(5, t.resolve + 1);
  const sn = take(t, 'snare');
  if (sn) { addEffect(a, { id: 'stun', turns: 1 }); if (sn.root) addEffect(a, { id: 'slow', turns: 2 }); }
  return dmg;
}

function petAtk(f) { const e = k => C.effective(f.st[k]); return f.pet.str * 0.6 + 0.8 * e('luk') + 0.5 * e('spi') + 0.6 * LEVEL; } // same as combat.js

function useSkill(a, t, id, rng) {
  const sk = D.SKILLS[id];
  const cost = C.mpCost(a.ch, id);
  if (!(a.kit.twist.freeSkill && rng() < a.kit.twist.freeSkill)) a.mp -= cost;
  if (sk.once) a.used.push(id);
  D.startCooldown(id, ROUND, a.readyAt);
  if (sk.hpCost) a.hp = Math.max(1, a.hp - Math.round(a.st.hp * sk.hpCost));
  if (sk.cleanse) { let n = sk.cleanse; a.effects = a.effects.filter(e => !(BAD(e.id) && n-- > 0)); }
  if (sk.heal) heal(a, Math.round(a.st.hp * sk.heal.pct + C.effective(a.st.spi) * sk.heal.spi));
  for (const e of [sk.self, ...(sk.selfs || [])].filter(Boolean)) addEffect(a, e, a);
  if (sk.summon) a.spirit = sk.summon.turns;
  if (sk.target === 'self') return;
  let extra = 1;
  if (a.kit.twist.chargeEvery && ++a.charge >= a.kit.twist.chargeEvery) { a.charge = 0; extra *= 1 + a.kit.twist.chargeBonus; }
  if (sk.spendResolve) { extra *= 1 + (sk.spendResolve * a.resolve) / sk.power; a.resolve = 0; }
  if (sk.spendCombo) { extra *= 1 + (sk.spendCombo * a.combo) / sk.power; a.combo = 0; }
  // In a duel there is one target: multi-target skills hit it once per pick (hits for chain/random count once).
  let dealt = 0;
  if (sk.consumeBurn) { const bu = take(t, 'burn'); if (bu) { const d = Math.round(bu.power * bu.turns * sk.consumeBurn * extra); hurt(t, d); dealt += d; } }
  if (sk.consumePoison) { const po = take(t, 'poison'); if (po && po.power) { const d = Math.round(po.power * po.turns * sk.consumePoison * extra); hurt(t, d); dealt += d; } }
  if (sk.consumeBleed) { const bl = take(t, 'bleed'); if (bl) { const d = Math.round(bl.power * bl.turns * sk.consumeBleed * extra); hurt(t, d); dealt += d; } }
  if (sk.power) {
    let m = extra;
    if (sk.lowHpBonus && t.hp < t.st.hp * 0.3) m *= 1 + sk.lowHpBonus;
    if (sk.markedBonus && has(t, 'mark')) m *= 1 + sk.markedBonus;
    if (sk.vsEffect && has(t, sk.vsEffect.id)) m *= 1 + sk.vsEffect.bonus;
    const hits = sk.target === 'chain' ? 1 : sk.target === 'randomFoes' ? (sk.distinct ? 1 : sk.hits) : sk.hits || 1;
    let total = 0;
    for (let i = 0; i < hits && t.hp > 0; i++) total += strike(a, t, { power: sk.power, magic: !!sk.magic, critBonus: sk.critBonus || 0, sureCrit: !!sk.sureCrit, ignoreDef: !!sk.ignoreDef, skill: true, extra: m, pen: C.skillPen(sk) + C.classPen(a.cls) }, rng);
    dealt += total;
    if (total > 0) {
      for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) if (rng() < (e.chance ?? 1)) addEffect(t, e, a);
      if (a.kit.twist.burnChance && rng() < a.kit.twist.burnChance) addEffect(t, { id: 'burn', turns: 2 }, a);
    }
  } else if (!sk.petAll) {
    for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) if (rng() < (e.chance ?? 1)) addEffect(t, e, a);
  }
  if (sk.mpDrain) { a.mp = Math.min(a.st.mp, a.mp + sk.mpDrain); t.mp = Math.max(0, t.mp - sk.mpDrain); }
  if (sk.drain && dealt) heal(a, Math.round(dealt * sk.drain));
  if (a.kit.twist.skillDrain && dealt) heal(a, Math.round(dealt * a.kit.twist.skillDrain));
  if (a.pet && sk.petStrikes) for (let i = 0; i < sk.petStrikes; i++) petHit(a, t, 1, rng);
  if (a.pet && sk.petAll) petHit(a, t, sk.petAll, rng);
}

function petHit(a, t, power, rng) {
  const d = strike(a, t, { power, atkOverride: petAtk(a), pen: D.ARMOR.petPen }, rng);
  if (d && has(a, 'bond')) heal(a, Math.round(d * 0.3));
}

// Duel AI: same idea as the monster AI, scored against one opponent.
function choose(a, t) {
  const hpFrac = a.hp / a.st.hp;
  let best = null, bestVal = a.st.atk;
  for (const id of C.skills(a.ch)) {
    const sk = D.SKILLS[id];
    const cost = C.mpCost(a.ch, id);
    if (cost > a.mp || (sk.once && a.used.includes(id)) || D.skillBlock(id, ROUND, a.readyAt)) continue;
    const atk = sk.magic ? a.st.matk : a.st.atk;
    let v = 0;
    if (sk.power) {
      const hits = sk.target === 'chain' ? 1 : sk.target === 'randomFoes' ? (sk.distinct ? 1 : sk.hits) : sk.hits || 1;
      let p = sk.power * hits + (sk.spendResolve || 0) * a.resolve + (sk.spendCombo || 0) * a.combo;
      if (sk.lowHpBonus && t.hp < t.st.hp * 0.3) p *= 1 + sk.lowHpBonus;
      if (sk.markedBonus && has(t, 'mark')) p *= 1 + sk.markedBonus;
      if (sk.vsEffect && has(t, sk.vsEffect.id)) p *= 1 + sk.vsEffect.bonus;
      if (sk.critBonus || sk.sureCrit) p *= 1.2;
      v += atk * p;
    }
    for (const [key, id] of [['consumeBleed', 'bleed'], ['consumePoison', 'poison'], ['consumeBurn', 'burn']]) if (sk[key]) { const d = t.effects.find(e => e.id === id); if (d && d.power) v += d.power * d.turns * sk[key]; }
    for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) if (!has(t, e.id)) v += atk * ({ stun: 0.8, freeze: 1.6, slow: 0.3, weaken: 0.6, daze: 0.5, mark: 0.9, sunder: 0.8, exposed: 0.3, bleed: 0.35 * e.turns, burn: 0.3 * e.turns, poison: 0.3 * e.turns }[e.id] || 0.3) * (e.chance ?? 1);
    if (sk.heal) { const amt = a.st.hp * sk.heal.pct + C.effective(a.st.spi) * sk.heal.spi; v += hpFrac < 0.35 ? amt * 3 : hpFrac < 0.55 ? amt * 1.2 : hpFrac < 0.75 ? amt * 0.3 : 0; }
    if (sk.drain && sk.power) v += atk * sk.power * sk.drain * (hpFrac < 0.7 ? 1.5 : 0.3);
    for (const e of [sk.self, ...(sk.selfs || [])].filter(Boolean)) {
      if (has(a, e.id) && e.id !== 'guard') continue;
      v += atk * ({ fury: 1, inspired: 0.7, focus: 0.6, empower: 0.5, surecrit: 0.5, overclock: 0.6, lifesteal: 0.6, bond: a.pet ? 0.6 : 0,
        harden: 0.5, ward: 0.6, evade: 0.5, guard: 0.3, regen: 0.4, snare: 0.4, thorns: 0.4 }[e.id] || 0);
      if (e.id === 'unbreakable' || e.id === 'lifeward') v += hpFrac < 0.35 ? atk * 2.5 : 0;
    }
    if (sk.summon) v += atk * 1.6;
    if (a.pet && sk.petStrikes) v += petAtk(a) * sk.petStrikes;
    if (a.pet && sk.petAll) v += petAtk(a) * sk.petAll;
    if (sk.cleanse) v += a.effects.filter(e => BAD(e.id)).length * atk * 0.4;
    v -= cost * (a.mp - cost < a.st.mp * 0.2 ? 1.2 : 0.4);
    if (v > bestVal) { bestVal = v; best = id; }
  }
  return best;
}

// Start of a fighter's turn: damage over time, mending, stuns, countdowns.
function tick(f) {
  let canAct = true;
  for (const e of f.effects) {
    if (e.id === 'poison') hurt(f, e.power || Math.round(f.st.hp * 0.06));
    if (e.id === 'bleed' || e.id === 'burn') hurt(f, e.power);
    const pp = e.src && D.pathPassive(e.src.race, e.src.path);
    if (pp && pp.dotHeal && pp.dotHeal.id === e.id && e.power) heal(e.src, Math.round(e.power * pp.dotHeal.pct));
    if (e.id === 'regen') heal(f, Math.round(f.st.hp * e.pct));
    if (e.id === 'stun' || e.id === 'freeze') canAct = false;
  }
  const endingOverclock = f.effects.some(e => e.id === 'overclock' && e.turns === 1);
  f.effects = f.effects.map(e => ({ ...e, turns: e.turns - 1 })).filter(e => e.turns > 0);
  if (endingOverclock) addEffect(f, { id: 'slow', turns: 2 });
  return canAct;
}

function duel(A, B, seed) {
  const rng = S.rngFrom(seed);
  const a = fighter(...A), b = fighter(...B);
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    ROUND = round;
    const order = stat(a, 'spd') * (0.9 + rng() * 0.2) >= stat(b, 'spd') * (0.9 + rng() * 0.2) ? [a, b] : [b, a];
    for (const f of order) {
      const o = f === a ? b : a;
      const canAct = tick(f);
      if (f.hp <= 0 || o.hp <= 0) break;
      if (canAct) {
        const id = choose(f, o);
        if (id) useSkill(f, o, id, rng); else strike(f, o, { pen: C.classPen(f.cls) }, rng);
        if (f.pet) petHit(f, o, 1, rng);
        if (f.spirit > 0) { strike(f, o, { atkOverride: C.spiritAtk(f.st, LEVEL), pen: D.ARMOR.petPen }, rng); f.spirit--; }
      }
      if (o.hp <= 0 || f.hp <= 0) break;
    }
    if (a.hp <= 0 || b.hp <= 0) return { winner: a.hp > 0 ? 'A' : b.hp > 0 ? 'B' : 'draw', rounds: round };
  }
  // time out: the one with more HP left (as a share) wins
  const fa = a.hp / a.st.hp, fb = b.hp / b.st.hp;
  return { winner: fa > fb ? 'A' : fb > fa ? 'B' : 'draw', rounds: MAX_ROUNDS, timeout: true };
}

const STATS = { fights: 0, rounds: 0, timeouts: 0, sudden: 0 };
function roundRobin(setups) {
  const res = setups.map(s => ({ s, w: 0, l: 0, d: 0, vs: {} }));
  let seed = 1;
  for (let i = 0; i < setups.length; i++) for (let j = i + 1; j < setups.length; j++) {
    let wi = 0, wj = 0;
    for (let k = 0; k < N; k++) {
      // alternate who is listed first so neither side gets a tie-break edge
      const r = k % 2 ? duel(setups[j], setups[i], seed++) : duel(setups[i], setups[j], seed++);
      const iWon = k % 2 ? r.winner === 'B' : r.winner === 'A';
      const jWon = k % 2 ? r.winner === 'A' : r.winner === 'B';
      if (iWon) wi++; else if (jWon) wj++;
      STATS.fights++; STATS.rounds += r.rounds; if (r.timeout) STATS.timeouts++; if (r.rounds >= SUDDEN) STATS.sudden++;
    }
    res[i].w += wi; res[i].l += wj; res[i].d += N - wi - wj;
    res[j].w += wj; res[j].l += wi; res[j].d += N - wi - wj;
    res[i].vs[j] = wi / N; res[j].vs[i] = wj / N;
  }
  for (const r of res) r.rate = r.w / (r.w + r.l + r.d);
  return res;
}

if (require.main === module) {
  const pct = x => `${Math.round(x * 100)}%`;
  const builds = Object.keys(S.BUILDS);
  const paths = Object.entries(D.CLASSES).flatMap(([cls, c]) => Object.keys(c.paths).map(p => [cls, p]));
  // 1) class + build round robin, all Human so race doesn't muddy it
  const setups = paths.flatMap(([cls, p]) => builds.map(b => ['human', cls, p, b]));
  const t = Date.now();
  const rr = roundRobin(setups).sort((x, y) => y.rate - x.rate);
  const out = [`# Duel ranking: every path x build at Lv ${LEVEL} (all Human, ${N} duels per pairing)`, '',
    '| Rank | Path | Build | Duel win rate |', '|---|---|---|---|'];
  rr.forEach((r, i) => out.push(`| ${i + 1} | ${r.s[2]} | ${r.s[3]} | ${pct(r.rate)} |`));
  // by path (its best build) and by build
  const byPath = {}, byBuild = {};
  for (const r of rr) { (byPath[r.s[2]] ||= []).push(r); (byBuild[r.s[3]] ||= []).push(r); }
  out.push('', '## Each path at its best build', '', '| Path | Best build | Win rate | Worst build | Win rate |', '|---|---|---|---|---|');
  for (const [p, rs] of Object.entries(byPath).sort((x, y) => y[1][0].rate - x[1][0].rate)) out.push(`| ${p} | ${rs[0].s[3]} | ${pct(rs[0].rate)} | ${rs[rs.length - 1].s[3]} | ${pct(rs[rs.length - 1].rate)} |`);
  out.push('', '## Builds on average', '', '| Build | Average win rate |', '|---|---|');
  for (const [b, rs] of Object.entries(byBuild).map(([b, rs]) => [b, rs.reduce((a, r) => a + r.rate, 0) / rs.length]).sort((x, y) => y[1] - x[1])) out.push(`| ${b} | ${pct(rs)} |`);
  // 2) races: every race x path (focused build) round robin
  const rsetups = Object.keys(D.RACES).flatMap(race => paths.map(([cls, p]) => [race, cls, p, 'focused']));
  const rr2 = roundRobin(rsetups);
  const byRace = {};
  for (const r of rr2) (byRace[r.s[0]] ||= []).push(r.rate);
  out.push('', `## Races (every race x path, focused builds, ${N} duels per pairing)`, '', '| Race | Average win rate |', '|---|---|');
  for (const [race, v] of Object.entries(byRace).map(([k, v]) => [k, v.reduce((a, b) => a + b, 0) / v.length]).sort((x, y) => y[1] - x[1])) out.push(`| ${race} | ${pct(v)} |`);
  const top = [...rr2].sort((x, y) => y.rate - x.rate);
  out.push('', '### Best race + path combos', '', '| Race | Path | Win rate |', '|---|---|---|');
  top.slice(0, 10).forEach(r => out.push(`| ${r.s[0]} | ${r.s[2]} | ${pct(r.rate)} |`));
  out.push('', '### Weakest race + path combos', '', '| Race | Path | Win rate |', '|---|---|---|');
  top.slice(-5).forEach(r => out.push(`| ${r.s[0]} | ${r.s[2]} | ${pct(r.rate)} |`));
  out.push('', `Fight length: ${STATS.fights} duels, avg ${(STATS.rounds / STATS.fights).toFixed(1)} rounds, ${pct(STATS.sudden / STATS.fights)} reached sudden death (round ${SUDDEN}+), ${STATS.timeouts} hit the ${MAX_ROUNDS}-round limit.`);
  out.push('', `_${((Date.now() - t) / 1000).toFixed(0)}s_`);
  console.log(out.join('\n'));
}

module.exports = { duel, roundRobin, fighter };
