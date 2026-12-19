// Balance simulator: fights every race x class x path at several levels
// against practice monsters, using a simple player-like fight AI.
//
//   node tools/balance/sim.js            full report (markdown) to stdout
//   node tools/balance/sim.js --json     raw numbers
//   N=200 LEVELS=25,50 node tools/balance/sim.js
const path = require('node:path');
const G = path.join(__dirname, '..', '..', 'server', 'game');
const D = require(path.join(G, 'data'));
const C = require(path.join(G, 'character'));
const Combat = require(path.join(G, 'combat'));
const { refEncounter } = require(path.join(G, 'reference'));

// ARMOR=1 tries the class-armor rule (D.ARMOR) without turning it on in the game
if (process.env.ARMOR === '0') D.ARMOR.enabled = false; // ARMOR=0 compares against the old rule
const N = Number(process.env.N || 120);
const LEVELS = (process.env.LEVELS || '10,25,50,75,100').split(',').map(Number);
const KINDS = ['standard', 'group', 'boss', 'challenge'];

// Seeded random so runs can be compared.
function rngFrom(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Stat builds. 'focused' is the default: the path's (or class's) focus, plus a quarter in Vitality.
const BUILDS = {
  focused:  { focus: 0.75, vit: 0.25 },
  glass:    { focus: 1.0 },
  tank:     { focus: 0.5, vit: 0.5 },
  balanced: { even: 1.0 },
  lucky:    { focus: 0.6, luk: 0.4 },
};
function makeChar(race, cls, pathId, level, build = 'focused') {
  const ch = C.createCharacter('Sim', race);
  ch.level = level;
  ch.points = D.STAT_RULES.pointsPerLevel * (level - 1);
  if (level >= D.CLASS_LEVEL) ch.cls = cls;
  if (level >= D.PATH_LEVEL) ch.path = pathId;
  const focus = { ...(ch.path ? D.CLASSES[cls].paths[pathId].focus : D.CLASSES[cls].focus) };
  const bw = BUILDS[build];
  const w = {};
  for (const [k, v] of Object.entries(focus)) w[k] = (w[k] || 0) + v * (bw.focus || 0);
  for (const k of D.STAT_RULES.keys) if (bw.even) w[k] = (w[k] || 0) + bw.even / 6;
  if (bw.vit) w.vit = (w.vit || 0) + bw.vit;
  if (bw.luk) w.luk = (w.luk || 0) + bw.luk;
  const room = k => D.STAT_RULES.cap - D.STAT_RULES.start - (ch.alloc[k] || 0);
  let left = ch.points;
  for (const [k, v] of Object.entries(w)) { const n = Math.min(room(k), Math.floor(ch.points * v)); ch.alloc[k] += n; left -= n; }
  // leftovers (from caps) go to Vitality, then anything with room
  for (const k of ['vit', ...D.STAT_RULES.keys]) { const n = Math.min(room(k), left); ch.alloc[k] += n; left -= n; }
  ch.points = left;
  // Beastcallers need a companion; give everyone one so Stalkers aren't punished
  if (cls === 'stalker') { ch.pets = [C.makePet(ch, 'reedskulk', ch.level, 'rare', 'p')]; ch.activePet = 'p'; }
  C.rest(ch);
  return ch;
}

// ---------- fight AI ----------
function has(u, id) { return u.effects.some(e => e.id === id); }

function chooseAction(ch, b) {
  const self = b.allies[0];
  const s = C.stats(ch);
  const live = b.foes.filter(f => f.hp > 0);
  // focus the weakest foe
  const target = live.reduce((a, f) => (f.hp < a.hp ? f : a), live[0]);
  const hpFrac = ch.hp / s.hp;
  const pet = b.allies.find(u => u.kind === 'pet');
  let best = { type: 'attack', target: target.key }, bestVal = s.atk;
  const foesHp = live.reduce((a, f) => a + f.hp, 0);
  for (const id of C.skills(ch)) {
    const sk = D.SKILLS[id];
    const cost = C.mpCost(ch, id);
    if (cost > ch.mp || (sk.once && b.used.includes(id)) || D.skillBlock(id, b.round, b.readyAt || {})) continue;
    const atk = sk.magic ? s.matk : s.atk;
    let v = 0;
    if (sk.power) {
      const n = sk.target === 'allFoes' ? live.length : sk.target === 'chain' || sk.target === 'randomFoes' ? Math.min(live.length, sk.hits) : 1;
      const hits = sk.target === 'allFoes' || sk.target === 'foe' ? sk.hits || 1 : sk.target === 'randomFoes' ? sk.hits / Math.max(1, n) : 1;
      let p = sk.power * hits * n;
      if (sk.spendResolve) p += sk.spendResolve * self.resolve;
      if (sk.spendCombo) p += sk.spendCombo * self.combo;
      if (sk.lowHpBonus && target.hp < target.maxHp * 0.3) p *= 1 + sk.lowHpBonus;
      if (sk.markedBonus && has(target, 'mark')) p *= 1 + sk.markedBonus;
      if (sk.vsEffect && has(target, sk.vsEffect.id)) p *= 1 + sk.vsEffect.bonus;
      if (sk.critBonus || sk.sureCrit) p *= 1.2;
      v += atk * p;
    }
    if (sk.consumeBurn) v += live.reduce((a, f) => { const bu = f.effects.find(e => e.id === 'burn'); return a + (bu ? bu.power * bu.turns * 2 : 0); }, 0);
    if (sk.consumePoison) v += live.reduce((a, f) => { const po = f.effects.find(e => e.id === 'poison'); return a + (po && po.power ? po.power * po.turns * 2 : 0); }, 0);
    if (sk.consumeBleed) v += live.reduce((a, f) => { const bl = f.effects.find(e => e.id === 'bleed'); return a + (bl ? bl.power * bl.turns * 2 : 0); }, 0);
    for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) {
      const tgts = sk.target === 'allFoes' ? live : [target];
      const fresh = tgts.filter(t => !has(t, e.id)).length;
      if (!fresh) continue;
      const val = { stun: 0.8, freeze: 1.6, slow: 0.3, weaken: 0.6, daze: 0.5, mark: 0.9, sunder: 0.8, exposed: 0.3, bleed: 0.35 * e.turns, burn: 0.3 * e.turns, poison: 0.3 * e.turns }[e.id] || 0.3;
      v += atk * val * fresh * (e.chance ?? 1);
    }
    if (sk.heal) { const amt = s.hp * sk.heal.pct + C.effective(s.spi) * sk.heal.spi; v += hpFrac < 0.35 ? amt * 3 : hpFrac < 0.55 ? amt * 1.2 : hpFrac < 0.75 ? amt * 0.3 : 0; }
    if (sk.drain && sk.power) v += atk * sk.power * sk.drain * (hpFrac < 0.7 ? 1.5 : 0.3);
    for (const e of [sk.self, ...(sk.selfs || [])].filter(Boolean)) {
      if (has(self, e.id) && e.id !== 'guard') continue;
      const off = { fury: 1.0, inspired: 0.7, focus: 0.6, empower: 0.5, surecrit: 0.5, overclock: 0.6, lifesteal: hpFrac < 0.8 ? 0.8 : 0.4, bond: pet ? 0.6 : 0 }[e.id];
      const offBase = e.id === 'bond' && pet ? Combat.unitStats(ch, pet).atk : atk;
      const def = { harden: 0.5, ward: 0.6, evade: 0.5, guard: 0.3, regen: 0.4, snare: 0.4, thorns: 0.4 }[e.id];
      const emergency = { unbreakable: 1, lifeward: 1 }[e.id];
      if (off) v += offBase * off * (foesHp > atk * 3 ? 1 : 0.2);
      if (def) v += atk * def * (hpFrac < 0.8 ? 1 : 0.3);
      if (emergency) v += hpFrac < 0.35 ? atk * 2.5 : 0;
    }
    // companion and spirit skills are worth what the beast hits for, not what you hit for
    const petAtk = pet ? Combat.unitStats(ch, pet).atk : 0;
    if (sk.summon) v += Math.max(atk, C.spiritAtk(s, ch.level)) * 0.8 * sk.summon.turns;
    if (sk.petStrikes && pet) v += petAtk * 0.9 * sk.petStrikes;
    if (sk.petAll && pet) v += petAtk * 0.8 * sk.petAll * live.length;
    if (sk.cleanse) v += self.effects.filter(e => D.EFFECTS[e.id].bad).length * atk * 0.4;
    // keep some MP in reserve for heals
    v -= cost * (ch.mp - cost < s.mp * 0.2 ? 1.2 : 0.4);
    if (v > bestVal) { bestVal = v; best = { type: 'skill', skill: id, target: target.key }; }
  }
  if (hpFrac < 0.3 && best.type === 'attack' && (ch.inventory.tonic || 0) > 0) return { type: 'item', item: 'tonic' };
  // a foe is winding up a big blow: brace for it unless we're about to heal
  const winding = live.some(f => has(f, 'windup'));
  if (winding && !has(self, 'guard') && !(best.type === 'skill' && D.SKILLS[best.skill].heal) && (hpFrac < 0.75 || live.some(f => f.boss))) return { type: 'guard' };
  return best;
}

function fight(race, cls, pathId, level, kind, seed, build = 'focused') {
  const rng = rngFrom(seed);
  const ch = makeChar(race, cls, pathId, level, build);
  ch.inventory = {}; // no potions: measure the kit itself
  const units = refEncounter(level, kind).map((m, i) => Combat.foeUnit(m, 'f' + i));
  const b = Combat.startBattle(ch, 'practice', rng, { units });
  let turns = 0;
  while (!b.over && turns < 60) { Combat.act(ch, b, chooseAction(ch, b), rng); turns++; }
  const won = b.result === 'victory';
  return { won, rounds: b.round, hpLeft: won ? ch.hp / C.stats(ch).hp : 0 };
}

function run() {
  const rows = [];
  let seed = 1;
  for (const level of LEVELS) {
    for (const race of Object.keys(D.RACES)) {
      for (const cls of Object.keys(D.CLASSES)) {
        const paths = level >= D.PATH_LEVEL ? Object.keys(D.CLASSES[cls].paths) : [null];
        for (const p of paths) {
          const r = { level, race, cls, path: p };
          for (const kind of KINDS) {
            let wins = 0, rounds = 0, hp = 0;
            for (let i = 0; i < N; i++) { const f = fight(race, cls, p, level, kind, seed++); wins += f.won; rounds += f.rounds; hp += f.hpLeft; }
            r[kind] = { win: wins / N, rounds: rounds / N, hpLeft: hp / N };
          }
          // one number per combo: average win rate, with bosses counting double
          r.score = (r.standard.win + r.group.win + 2 * r.boss.win) / 4;
          r.hard = r.challenge.win;
          rows.push(r);
        }
      }
    }
  }
  return rows;
}

const pct = x => `${Math.round(x * 100)}%`;
const median = a => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

function report(rows) {
  const out = [];
  out.push(`# Balance report (${N} fights per cell)\n`);
  out.push('Score = average win rate, bosses count double. Target: every combo within 15% of the median for its level.\n');
  for (const level of LEVELS) {
    const lr = rows.filter(r => r.level === level);
    const med = median(lr.map(r => r.score));
    const outliers = lr.filter(r => Math.abs(r.score - med) > 0.15);
    out.push(`## Level ${level}: median score ${pct(med)}, ${outliers.length} of ${lr.length} combos outside the target\n`);
    // by class/path
    const groups = {};
    for (const r of lr) (groups[r.path || r.cls] ||= []).push(r);
    out.push('| Class / path | Standard win | Group win | Boss win | Rounds (boss) | Score | Spread across races | Hard boss win |');
    out.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const [g, rs] of Object.entries(groups)) {
      const avg = k => rs.reduce((a, r) => a + r[k].win, 0) / rs.length;
      const sc = rs.map(r => r.score);
      out.push(`| ${g} | ${pct(avg('standard'))} | ${pct(avg('group'))} | ${pct(avg('boss'))} | ${(rs.reduce((a, r) => a + r.boss.rounds, 0) / rs.length).toFixed(1)} | ${pct(sc.reduce((a, b) => a + b, 0) / sc.length)} | ${pct(Math.min(...sc))} to ${pct(Math.max(...sc))} | ${pct(avg('challenge'))} |`);
    }
    // by race
    const byRace = {};
    for (const r of lr) (byRace[r.race] ||= []).push(r);
    out.push('\n| Race | Score | Hard boss win |');
    out.push('| --- | --- | --- |');
    for (const [race, rs] of Object.entries(byRace)) out.push(`| ${race} | ${pct(rs.reduce((a, r) => a + r.score, 0) / rs.length)} | ${pct(rs.reduce((a, r) => a + r.hard, 0) / rs.length)} |`);
    out.push('');
  }
  return out.join('\n');
}

if (require.main === module) {
  const t = Date.now();
  const rows = run();
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
  else console.log(report(rows) + `\n_${rows.length} combos, ${((Date.now() - t) / 1000).toFixed(1)}s_`);
}

module.exports = { run, report, makeChar, chooseAction, fight, BUILDS, rngFrom };
