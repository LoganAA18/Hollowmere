// Turn-based combat. The server holds the battle so clients can't cheat.
// `rng` is injectable for tests.
//
// A battle has two sides. allies: the player (later, party members), their
// companion and any summoned spirit. foes: one to four monsters. Each round
// everyone acts once, fastest first. The fight pauses on the player's turn.
const D = require('./data');
const { MONSTERS, ZONES, CLASSES, ITEMS, DEFEAT, REST_SPOTS, SKILLS, EFFECTS, STAT_RULES, RACE_KITS } = D;
const C = require('./character');
const B = require('./bestiary');
const G = require('./gear');

const MAX_FOES = 4;
const MAX_RESOLVE = 5;
const MAX_COMBO = 5;

function pickWeighted(list, rng) {
  const total = list.reduce((a, [, w]) => a + w, 0);
  let roll = rng() * total;
  for (const [id, w] of list) { roll -= w; if (roll < 0) return id; }
  return list[list.length - 1][0];
}

// ---------- building a fight ----------
// A foe carries its own stats so practice monsters (balance tests) work the same way.
function monsterUnit(id, key) {
  const m = MONSTERS[id];
  return foeUnit({ id, ...m }, key);
}
function foeUnit(m, key) {
  return {
    key, kind: 'foe', id: m.id, name: m.name, level: m.level, hp: m.hp, maxHp: m.hp, boss: !!m.boss, effects: [],
    rank: m.rank || (m.boss ? 'boss' : 'normal'), moves: m.moves || [], cds: {}, once: [], zone: m.zone || null,
    st: { str: m.str, def: m.def, mdef: m.mdef ?? Math.round(m.def * 0.6), agi: m.agi, magic: !!m.magic, inflicts: m.inflicts || null,
      weak: m.weak || [], resist: m.resist || [] },
    reward: m.reward || null,
  };
}

// Gives same-named foes letters: "Sludgepup A", "Sludgepup B".
function nameFoes(foes) {
  const count = {};
  for (const f of foes) count[f.name] = (count[f.name] || 0) + 1;
  const seen = {};
  for (const f of foes) if (count[f.name] > 1) { seen[f.name] = (seen[f.name] || 0) + 1; f.name += ' ' + 'ABCD'[seen[f.name] - 1]; }
}

function startBattle(ch, zoneId, rng = Math.random, { foes: forced, units } = {}) {
  let foes;
  if (units) foes = units; // already-built foes (balance simulator)
  else {
    const zone = ZONES[zoneId];
    if (!zone) throw new C.GameError('Unknown place.');
    if (ch.level < zone.minLevel) throw new C.GameError(`You need level ${zone.minLevel} to go there.`);
    // forced: a list of monster ids (tests, map events), at the zone's lowest level (bosses at their own)
    const list = forced ? forced.map(id => B.monsterAt(id, MONSTERS[id].boss ? MONSTERS[id].level : zone.levels[0], MONSTERS[id].boss ? 'boss' : 'normal', forced.length, zoneId))
      : B.encounter(zoneId, ch.level, rng);
    foes = list.map((m, i) => foeUnit({ ...m, zone: zoneId }, 'f' + i));
  }
  if (ch.hp <= 0) throw new C.GameError('You are too hurt to fight. Rest in town first.');
  if (!units) require('./brew').tickElixir(ch); // an elixir lasts a number of fights
  nameFoes(foes);
  const allies = [{ key: 'p:' + ch.name, kind: 'player', name: ch.name, effects: [], resolve: 0, combo: 0, charge: 0 }];
  const pet = activePet(ch);
  if (pet) {
    C.fixPet(ch, pet);
    const maxHp = C.petStats(ch, pet).hp;
    if (pet.hp <= 0) pet.hp = Math.max(1, Math.round(maxHp * D.TAME.koRecover));
    allies.push({ key: 'pet', kind: 'pet', name: pet.nickname, id: pet.id, uid: pet.uid, hp: pet.hp, maxHp, effects: [] });
  }
  const where = ZONES[zoneId] ? ZONES[zoneId].name : 'shadows';
  const b = {
    zone: zoneId, round: 0, queue: [], turn: null,
    allies, foes,
    tameBonus: {},       // per foe key
    morsel: {},          // best tame morsel tossed, per foe key (they don't stack)
    defeated: [],        // rewards of foes beaten
    used: [],            // once-per-fight skills already used
    readyAt: {},         // skill cooldowns: first round each skill can be used again
    undyingUsed: false,
    over: false, result: null,
    log: [foes.length === 1
      ? `A ${foes[0].name} (Lv ${foes[0].level}) emerges from the ${where}!`
      : `${foes.length} creatures emerge from the ${where}: ${foes.map(f => f.name).join(', ')}!`],
  };
  advance(ch, b, rng);
  return b;
}

function activePet(ch) {
  return ch.activePet ? ch.pets.find(p => p.uid === ch.activePet) : null;
}

const kit = ch => RACE_KITS[ch.race];
const me = b => b.allies[0];

// ---------- stats for any unit ----------
function hasEffect(u, id) { return u.effects.some(e => e.id === id); }

function unitStats(ch, u) {
  let s;
  if (u.kind === 'player') {
    const p = C.stats(ch);
    s = { atk: p.atk, matk: p.matk, def: p.def, mdef: p.mdef, spd: p.spd, dodge: p.dodge, crit: p.crit, maxHp: p.hp };
  } else if (u.kind === 'pet' || u.kind === 'spirit') {
    const p = C.stats(ch);
    // The spirit beast is wild magic: it grows with your Luck and Spirit like a companion does.
    if (u.kind === 'spirit') s = { atk: C.spiritAtk(p, ch.level), matk: p.matk, def: p.def, mdef: p.mdef, spd: p.spd, dodge: 0, crit: 0.1, maxHp: 1 };
    else {
      // Companions: their own six stats from quality, level and role, plus a share of your Spirit and Luck.
      const pet = ch.pets.find(x => x.uid === u.uid);
      const ps = C.petStats(ch, pet);
      s = { atk: ps.atk, matk: ps.matk, def: ps.def, mdef: ps.mdef, spd: ps.spd, dodge: ps.dodge, crit: ps.crit, maxHp: ps.hp, magic: ps.magic };
    }
  } else {
    s = { atk: u.st.str, matk: u.st.str, def: u.st.def, mdef: u.st.mdef, spd: u.st.agi,
      dodge: Math.min(0.15, u.st.agi * 0.005), crit: 0.05, maxHp: u.maxHp };
  }
  if (hasEffect(u, 'slow')) s.spd *= 0.6;
  if (hasEffect(u, 'overclock')) s.spd *= 1.3;
  if (hasEffect(u, 'harden')) { s.def *= 1.5; s.mdef *= 1.5; }
  if (hasEffect(u, 'sunder')) s.def *= 0.5;
  if (hasEffect(u, 'evade')) s.dodge = Math.min(0.6, s.dodge + 0.25);
  if (hasEffect(u, 'exposed')) s.dodge = 0;
  if (hasEffect(u, 'focus')) s.crit += 0.4;
  return s;
}

const getHp = (ch, u) => (u.kind === 'player' ? ch.hp : u.kind === 'spirit' ? 1 : u.hp);
function setHp(ch, u, v) {
  if (u.kind === 'player') ch.hp = Math.max(0, Math.min(C.stats(ch).hp, v));
  else if (u.kind === 'foe' || u.kind === 'pet') u.hp = Math.max(0, Math.min(u.maxHp, v));
}
const alive = (ch, u) => (u.kind === 'spirit' ? u.turnsLeft > 0 : getHp(ch, u) > 0);
const liveFoes = b => b.foes.filter(f => f.hp > 0);
const label = u => (u.kind === 'player' ? 'You' : u.kind === 'foe' ? `The ${u.name}` : u.name);
const verb = (u, you, them) => (u.kind === 'player' ? you : them);

// Lowers a unit's HP, honouring Unbreakable, Rebirth and the Revenant's Undying.
function hurt(ch, b, u, amount) {
  let hp = getHp(ch, u) - amount;
  if (hp <= 0 && hasEffect(u, 'unbreakable')) hp = 1;
  if (hp <= 0 && u.kind === 'player') {
    const ward = u.effects.find(e => e.id === 'lifeward');
    if (ward) {
      u.effects = u.effects.filter(e => e !== ward);
      hp = Math.round(C.stats(ch).hp * 0.5);
      b.log.push('Rebirth! You rise again.');
    } else if (kit(ch).passive.undying && !b.undyingUsed) {
      b.undyingUsed = true; hp = 1;
      b.log.push('Undying: you refuse to fall!');
    }
  }
  setHp(ch, u, hp);
}

// ---------- effects ----------
function addEffect(ch, b, target, eff, source) {
  if (target.kind === 'player' && (kit(ch).passive.immune || []).includes(eff.id)) {
    b.log.push(`Your plating shrugs off ${EFFECTS[eff.id].name.toLowerCase()}.`);
    return false;
  }
  let turns = eff.turns;
  if (target.kind === 'player' && EFFECTS[eff.id].bad) turns -= kit(ch).twist.shorterBad || 0;
  if (turns <= 0) return false;
  const old = target.effects.find(e => e.id === eff.id);
  const entry = { id: eff.id, turns };
  if (eff.id === 'bleed') entry.power = Math.max(1, Math.round(source.atk * 0.35));
  if (eff.id === 'burn') entry.power = Math.max(1, Math.round(Math.max(source.matk * 0.3, source.atk * 0.35)));
  // your poisons hurt by your attack; monster poison takes 6% of max HP
  if (eff.id === 'poison' && target.kind === 'foe' && source) entry.power = Math.max(1, Math.round(source.atk * 0.3));
  if (eff.root) entry.root = true;
  if (eff.id === 'regen') entry.pct = eff.pct || 0.06;
  if (old) Object.assign(old, entry); // re-applying refreshes it
  else target.effects.push(entry);
  return true;
}

// Runs at the start of a unit's turn. Returns false if the unit can't act.
function tickEffects(ch, b, u) {
  if (u.kind === 'spirit') { u.turnsLeft -= 1; return u.turnsLeft >= 0; }
  const s = unitStats(ch, u);
  let canAct = true;
  for (const e of u.effects) {
    if (u.kind === 'pet') continue;
    if (e.id === 'poison') {
      const d = e.power || Math.max(1, Math.round(s.maxHp * 0.06)); hurt(ch, b, u, d); b.log.push(`${label(u)} ${verb(u, 'take', 'takes')} ${d} poison damage.`);
      const pp = D.pathPassive(ch.race, ch.path);
      if (u.kind === 'foe' && pp && pp.dotHeal && pp.dotHeal.id === 'poison') heal(ch, b, Math.round(d * pp.dotHeal.pct), pp.name);
    }
    if (e.id === 'bleed') {
      hurt(ch, b, u, e.power); b.log.push(`${label(u)} ${verb(u, 'bleed', 'bleeds')} for ${e.power}.`);
      const pp = D.pathPassive(ch.race, ch.path);
      if (u.kind === 'foe' && pp && pp.dotHeal && pp.dotHeal.id === 'bleed') heal(ch, b, Math.round(e.power * pp.dotHeal.pct), pp.name);
    }
    if (e.id === 'burn') {
      hurt(ch, b, u, e.power); b.log.push(`${label(u)} ${verb(u, 'burn', 'burns')} for ${e.power}.`);
      const pp = D.pathPassive(ch.race, ch.path);
      if (u.kind === 'foe' && pp && pp.dotHeal && pp.dotHeal.id === 'burn') heal(ch, b, Math.round(e.power * pp.dotHeal.pct), pp.name);
    }
    if (e.id === 'regen') {
      const before = getHp(ch, u);
      setHp(ch, u, before + Math.max(1, Math.round(s.maxHp * e.pct)));
      if (getHp(ch, u) > before) b.log.push(`${label(u)} ${verb(u, 'mend', 'mends')} ${getHp(ch, u) - before} HP.`);
    }
    if (e.id === 'stun' || e.id === 'freeze') { canAct = false; b.log.push(`${label(u)} ${verb(u, 'are', 'is')} ${e.id === 'freeze' ? 'frozen' : 'stunned'} and can't move!`); }
  }
  for (const e of u.effects) e.turns -= 1;
  const ending = u.effects.filter(e => e.turns <= 0).map(e => e.id);
  u.effects = u.effects.filter(e => e.turns > 0);
  if (ending.includes('overclock')) { addEffect(ch, b, u, { id: 'slow', turns: 2 }); b.log.push('Your gears overheat: slowed.'); }
  return canAct && alive(ch, u);
}

// ---------- one hit ----------
// opts: power, magic, element, critBonus, sureCrit, ignoreDef, skill (true when from a skill), extraMult
// Returns damage dealt (0 on a miss or dodge).
function strike(ch, b, attacker, target, opts, rng) {
  const { power = 1, magic = false, element = null, critBonus = 0, sureCrit = false, ignoreDef = false, skill = false, extraMult = 1, pen: skillPen = 0 } = opts;
  const a = unitStats(ch, attacker), t = unitStats(ch, target);
  if (hasEffect(attacker, 'daze') && rng() < 0.3) { b.log.push(`${label(attacker)} ${verb(attacker, 'swing', 'swings')} wildly and ${verb(attacker, 'miss', 'misses')}!`); return 0; }
  if (rng() < t.dodge) {
    b.log.push(target.kind === 'player' ? `You dodge ${label(attacker).toLowerCase()}'s attack!` : `${label(target)} dodges!`);
    return 0;
  }
  let dmg;
  if (D.ARMOR.enabled) {
    const pen = skillPen + (attacker.kind === 'player' ? C.classPen(ch.cls) : attacker.kind === 'pet' || attacker.kind === 'spirit' ? D.ARMOR.petPen : 0);
    const tough = target.kind === 'player' ? C.classTough(ch.cls) : (target.st && target.st.tough) || 0;
    dmg = C.armorHit((magic ? a.matk : a.atk) * power, magic ? t.mdef : ignoreDef ? 0 : t.def, rng, pen, tough);
  }
  else {
    dmg = damage(magic ? a.matk : a.atk, magic || ignoreDef ? 0 : t.def, power, rng);
    if (magic) dmg = Math.max(1, Math.round(dmg - t.mdef * 0.5));
  }

  // attacker bonuses
  let mult = extraMult;
  if (hasEffect(attacker, 'fury')) mult *= 1.3;
  if (hasEffect(attacker, 'inspired')) mult *= 1.2;
  if (hasEffect(attacker, 'weaken')) mult *= 0.75;
  if (attacker.kind === 'player') {
    const k = kit(ch);
    if (k.passive.rage && ch.hp < C.stats(ch).hp / 2) mult *= 1 + k.passive.rage;
    if (skill && hasEffect(attacker, 'overclock')) mult *= 1.25;
    if (skill && !magic && k.twist.weaponSkill) mult *= 1 + k.twist.weaponSkill;
    const emp = attacker.effects.find(e => e.id === 'empower');
    if (emp) { mult *= 1.5; attacker.effects = attacker.effects.filter(e => e !== emp); }
  }
  // target modifiers
  if (hasEffect(target, 'ward')) mult *= 0.7;
  if (hasEffect(target, 'mark') && attacker.kind !== 'foe') mult *= 1.25;
  if (target.kind === 'player' && kit(ch).passive.damageResist) mult *= 1 - kit(ch).passive.damageResist;
  if (element && target.kind === 'foe') {
    if (target.st.weak.includes(element)) mult *= 1.5;
    if (target.st.resist.includes(element)) mult *= 0.5;
  }
  dmg = Math.max(1, Math.round(dmg * mult));

  // crits
  let crit = sureCrit;
  const sc = attacker.effects.find(e => e.id === 'surecrit');
  if (sc) { crit = true; attacker.effects = attacker.effects.filter(e => e !== sc); }
  const twistCrit = attacker.kind === 'player' && skill ? kit(ch).twist.skillCrit || 0 : 0;
  if (!crit) crit = rng() < Math.min(STAT_RULES.maxCrit + critBonus + 0.4, a.crit + critBonus + twistCrit);
  if (crit) dmg = Math.round(dmg * 1.5);

  const g = target.effects.find(e => e.id === 'guard');
  if (g) { dmg = Math.max(1, Math.floor(dmg / 2)); target.effects = target.effects.filter(e => e !== g); }
  hurt(ch, b, target, dmg);
  const whom = target.kind === 'player' ? 'you' : `the ${target.name}`;
  b.log.push(`${crit ? 'Critical! ' : ''}${label(attacker)} ${verb(attacker, 'hit', 'hits')} ${whom} for ${dmg}${g ? ' (guarded)' : ''}.`);

  // after the hit
  if (attacker.kind === 'player') {
    attacker.combo = Math.min(MAX_COMBO, attacker.combo + 1);
    if (hasEffect(attacker, 'lifesteal')) heal(ch, b, Math.round(dmg * 0.2), 'Bloodthirst');
    const pp = D.pathPassive(ch.race, ch.path);
    if (pp && pp.hitEffect && !hasEffect(target, pp.hitEffect.id) && rng() < pp.hitEffect.chance) tryInflict(ch, b, target, { id: pp.hitEffect.id, turns: pp.hitEffect.turns }, a, rng);
  }
  if (attacker.kind === 'pet' && hasEffect(me(b), 'bond')) heal(ch, b, Math.round(dmg * 0.3), 'Wild Bond');
  if (target.kind === 'player') {
    if (attacker.kind === 'foe') b.lastHitBy = attacker.key;
    target.resolve = Math.min(MAX_RESOLVE, target.resolve + 1);
    const sn = target.effects.find(e => e.id === 'snare');
    if (sn && attacker.kind === 'foe' && attacker.hp > 0) {
      target.effects = target.effects.filter(e => e !== sn);
      addEffect(ch, b, attacker, { id: 'stun', turns: 1 });
      if (sn.root) addEffect(ch, b, attacker, { id: 'slow', turns: 2 });
      b.log.push(`The ${attacker.name} is caught in your ${sn.root ? 'vines' : 'snare'}!`);
    }
    if (!magic && attacker.kind === 'foe' && attacker.hp > 0 && hasEffect(target, 'thorns')) {
      const back = Math.max(1, Math.round(dmg * 0.25));
      hurt(ch, b, attacker, back);
      b.log.push(`Thorns cut the ${attacker.name} for ${back}.`);
    }
  }
  return dmg;
}

function damage(atk, def, power, rng) {
  const base = atk * power - def * 0.5;
  const spread = 0.85 + rng() * 0.3;
  return Math.max(1, Math.round(base * spread));
}

function heal(ch, b, amount, why) {
  const before = ch.hp;
  ch.hp = Math.min(C.stats(ch).hp, ch.hp + Math.max(0, amount));
  if (ch.hp > before) b.log.push(`${why ? why + ': you' : 'You'} recover ${ch.hp - before} HP.`);
}

function tryInflict(ch, b, target, eff, source, rng) {
  if (!eff || target.hp <= 0 || rng() >= (eff.chance ?? 1)) return;
  if (!addEffect(ch, b, target, eff, source)) return;
  const name = EFFECTS[eff.id].name.toLowerCase();
  b.log.push(target.kind === 'player' ? `You are ${name}!` : `The ${target.name} is ${name}!`);
}

// ---------- the turn loop ----------
function newRound(ch, b, rng) {
  b.round += 1;
  const units = [...b.allies, ...b.foes].filter(u => alive(ch, u));
  const withSpeed = units.map(u => [u, unitStats(ch, u).spd * (0.9 + rng() * 0.2)]);
  withSpeed.sort((x, y) => y[1] - x[1]);
  b.queue = withSpeed.map(([u]) => u.key);
}

function unitByKey(b, key) { return b.allies.find(u => u.key === key) || b.foes.find(u => u.key === key); }

// Runs monster and companion turns until it's the player's turn or the fight ends.
function advance(ch, b, rng) {
  let guard = 0;
  while (!b.over && guard++ < 300) {
    if (!b.queue.length) newRound(ch, b, rng);
    const u = unitByKey(b, b.queue.shift());
    if (!u || !alive(ch, u)) continue;
    const canAct = tickEffects(ch, b, u);
    if (checkEnd(ch, b, rng)) return b;
    if (!canAct) continue;
    if (u.kind === 'player') { b.turn = u.key; return b; }
    if (u.kind === 'pet' || u.kind === 'spirit') allyTurn(ch, b, u, rng);
    else foeTurn(ch, b, u, rng);
    if (checkEnd(ch, b, rng)) return b;
  }
  return b;
}

function allyTurn(ch, b, u, rng) {
  const targets = liveFoes(b);
  if (!targets.length) return;
  if (u.kind === 'pet') return petTurn(ch, b, u, rng);
  strike(ch, b, u, targets[Math.floor(rng() * targets.length)], {}, rng);
}

// ---------- companion turns (taming step 3) ----------
// Stance: attack = goes for the weakest foe to finish it; follow = hits what you last hit;
// protect = stays by you, hits whatever last hit you, draws more attacks, and puts its shields on you.
// A companion never attacks a monster you are trying to tame.
function petTurn(ch, b, u, rng) {
  const pet = ch.pets.find(x => x.uid === u.uid);
  const stance = (pet && pet.stance) || 'follow';
  const foes = liveFoes(b);
  const pool = foes.filter(f => !f.quality); // quality is rolled on your first tame try
  const pickFrom = list => {
    if (stance === 'attack') return list.reduce((a, f) => (f.hp < a.hp ? f : a));
    if (stance === 'protect') return list.find(f => f.key === b.lastHitBy) || list[0];
    return list.find(f => f.key === b.lastTarget) || list[0];
  };
  const target = pool.length ? pickFrom(pool) : null;
  for (const id of C.petMoves(pet)) if (petTryMove(ch, b, u, id, target, stance, rng)) return;
  if (!target) { b.log.push(`${u.name} circles the ${foes[0].name}, holding back.`); return; }
  const magic = unitStats(ch, u).magic;
  strike(ch, b, u, target, magic ? { magic: true } : {}, rng);
}

function petTryMove(ch, b, u, id, target, stance, rng) {
  const mv = B.MOVES[id];
  u.cds = u.cds || {}; u.once = u.once || [];
  if (!mv || (u.cds[id] || 0) > b.round) return false;
  const player = me(b);
  const frac = x => getHp(ch, x) / unitStats(ch, x).maxHp;
  let ok;
  switch (mv.kind) {
    case 'heal': ok = frac(u) < 0.5; break;
    case 'mend': ok = frac(player) < 0.6; break;
    case 'shield': { const who = stance === 'protect' ? player : u; ok = !mv.effects.every(e => hasEffect(who, e.id)); break; }
    case 'enrage': ok = !u.once.includes(id) && frac(u) < mv.below; break;
    case 'rally': ok = !mv.effects.every(e => hasEffect(player, e.id)); break;
    case 'call': ok = !!target && liveFoes(b).filter(f => !f.quality).length > 1; break; // swarm: worth it vs groups
    case 'hex': ok = !!target && !hasEffect(target, mv.effect.id); break;
    default: ok = !!target;
  }
  if (!ok) return false;
  if (mv.kind !== 'enrage' && rng() >= (mv.chance ?? 1)) return false;
  if (mv.cd) u.cds[id] = b.round + mv.cd + 1;
  const who = u.name;
  const magic = !!mv.magic || unitStats(ch, u).magic;
  switch (mv.kind) {
    case 'heal': {
      const max = unitStats(ch, u).maxHp, before = u.hp;
      setHp(ch, u, u.hp + Math.round(max * mv.pct));
      b.log.push(`${who} uses ${mv.name} and recovers ${u.hp - before} HP.`); break;
    }
    case 'mend': b.log.push(`${who} uses ${mv.name}.`); heal(ch, b, Math.round(C.stats(ch).hp * mv.pct * 0.6), who); break;
    case 'shield': case 'enrage': {
      const to = mv.kind === 'shield' && stance === 'protect' ? player : u;
      for (const e of mv.effects) addEffect(ch, b, to, e);
      if (mv.kind === 'enrage') u.once.push(id);
      b.log.push(mv.kind === 'enrage' ? `${who} flies into a rage!` : `${who} uses ${mv.name}${to === player ? ' on you' : ''}.`); break;
    }
    case 'rally':
      for (const e of mv.effects) addEffect(ch, b, player, e);
      b.log.push(`${who} lets out a ${mv.name}! You feel inspired.`); break;
    case 'call': // a swarm companion calls its kin to nip at every foe
      b.log.push(`${who} calls its kin! They swarm the foes.`);
      for (const f of liveFoes(b).filter(f => !f.quality)) strike(ch, b, u, f, { power: 0.4 }, rng);
      break;
    case 'slam':
      b.log.push(`${who} uses ${mv.name}!`);
      strike(ch, b, u, target, { power: mv.power * 0.8 }, rng); break;
    case 'flurry':
      b.log.push(`${who} uses ${mv.name}!`);
      for (let i = 0; i < mv.hits && target.hp > 0; i++) strike(ch, b, u, target, { power: mv.power }, rng);
      break;
    case 'hex': {
      b.log.push(`${who} uses ${mv.name}!`);
      const d = strike(ch, b, u, target, { power: mv.power, magic }, rng);
      if (d > 0 && target.hp > 0) tryInflict(ch, b, target, { ...mv.effect, chance: 1 }, unitStats(ch, u), rng);
      break;
    }
    case 'drain': {
      b.log.push(`${who} uses ${mv.name}!`);
      const d = strike(ch, b, u, target, { power: mv.power, magic }, rng);
      if (d > 0) setHp(ch, u, u.hp + Math.round(d * mv.heal));
      break;
    }
    default: return false;
  }
  return true;
}

function foeTurn(ch, b, foe, rng) {
  const player = me(b);
  // a wound-up blow lands now (the turn before, it warned you)
  const wind = foe.effects.find(e => e.id === 'windup');
  if (wind) {
    foe.effects = foe.effects.filter(e => e !== wind);
    b.log.push(`The ${foe.name} brings down its ${wind.move}!`);
    strike(ch, b, foe, player, { power: wind.power }, rng);
    return;
  }
  for (const id of foe.moves || []) if (tryMove(ch, b, foe, id, rng)) return;
  const magic = foe.st.magic && rng() < 0.5;
  // basic attacks sometimes go at your companion (more often if it's a tank)
  const pet = b.allies.find(u => u.kind === 'pet' && alive(ch, u));
  let target = player;
  if (pet) {
    const role = MONSTERS[pet.id] && MONSTERS[pet.id].role;
    const owned = ch.pets.find(x => x.uid === pet.uid);
    const tc = (D.TAME.targetChance[role] ?? D.TAME.targetChance.default) + (owned && owned.stance === 'protect' ? D.TAME.protectDraw : 0);
    if (rng() < tc) target = pet;
  }
  const dmg = strike(ch, b, foe, target, { magic }, rng);
  if (dmg > 0 && foe.st.inflicts && target === player) tryInflict(ch, b, player, foe.st.inflicts, unitStats(ch, foe), rng);
}

// Monster moves (see bestiary.js MOVES). Returns true if the monster used its turn.
function tryMove(ch, b, foe, id, rng) {
  const mv = B.MOVES[id];
  if (!mv || (foe.cds[id] || 0) > b.round) return false;
  const player = me(b);
  const hurt = u => u.hp / u.maxHp;
  const once = () => foe.once.includes(id);
  let ok;
  switch (mv.kind) {
    case 'heal': ok = hurt(foe) < 0.5; break;
    case 'mend': ok = liveFoes(b).some(f => hurt(f) < 0.6); break;
    case 'shield': ok = !mv.effects.every(e => hasEffect(foe, e.id)); break;
    case 'enrage': ok = !once() && hurt(foe) < mv.below; break;
    // at most one call per fight (two for a boss), and helpers can't call more help
    case 'call': ok = !once() && b.round >= 2 && liveFoes(b).length < MAX_FOES && !!foe.zone && (b.calls || 0) < (foe.boss ? 2 : 1); break;
    case 'hex': ok = !hasEffect(player, mv.effect.id); break;
    case 'rally': ok = liveFoes(b).some(f => !mv.effects.every(e => hasEffect(f, e.id))); break;
    default: ok = true;
  }
  if (!ok) return false;
  if (mv.kind !== 'enrage' && rng() >= (mv.chance ?? 1)) return false;
  if (mv.cd) foe.cds[id] = b.round + mv.cd + 1;
  const who = `The ${foe.name}`;
  switch (mv.kind) {
    case 'heal': {
      const amt = Math.round(foe.maxHp * mv.pct * (foe.boss ? 0.5 : 1)); // bosses have huge HP pools foe.hp = Math.min(foe.maxHp, foe.hp + amt);
      b.log.push(`${who} uses ${mv.name} and recovers ${amt} HP.`); break;
    }
    case 'mend': {
      const t = liveFoes(b).reduce((a, f) => (hurt(f) < hurt(a) ? f : a));
      const amt = Math.round(t.maxHp * mv.pct * (t.boss ? 0.5 : 1)); t.hp = Math.min(t.maxHp, t.hp + amt);
      b.log.push(`${who} uses ${mv.name}: ${t === foe ? 'itself' : 'the ' + t.name} recovers ${amt} HP.`); break;
    }
    case 'shield': case 'enrage':
      for (const e of mv.effects) addEffect(ch, b, foe, e);
      if (mv.kind === 'enrage') foe.once.push(id);
      b.log.push(mv.kind === 'enrage' ? `${who} flies into a rage!` : `${who} uses ${mv.name}.`); break;
    case 'rally':
      for (const f of liveFoes(b)) for (const e of mv.effects) addEffect(ch, b, f, e);
      b.log.push(`${who} lets out a ${mv.name}! Its allies are inspired.`); break;
    case 'call': {
      foe.once.push(id);
      const m = B.helper(foe.zone, foe.level, rng, liveFoes(b).length + 1);
      if (!m) return false;
      const used = new Set(b.foes.map(f => f.key));
      let n = 0; while (used.has('f' + n)) n++;
      const u = foeUnit({ ...m, zone: foe.zone, moves: m.moves.filter(x => x !== 'call') }, 'f' + n);
      b.calls = (b.calls || 0) + 1;
      b.foes.push(u);
      b.log.push(`${who} calls for help! A ${u.name} answers.`); break;
    }
    case 'slam':
      foe.effects.push({ id: 'windup', turns: 2, power: mv.power, move: mv.name });
      b.log.push(`${who} winds up a ${mv.name}! Brace yourself.`); break;
    case 'flurry': {
      b.log.push(`${who} uses ${mv.name}!`);
      for (let i = 0; i < mv.hits && player.hp > 0 && ch.hp > 0; i++) strike(ch, b, foe, player, { power: mv.power }, rng);
      break;
    }
    case 'hex': {
      b.log.push(`${who} uses ${mv.name}!`);
      const d = strike(ch, b, foe, player, { power: mv.power, magic: !!mv.magic }, rng);
      if (d > 0) tryInflict(ch, b, player, { ...mv.effect, chance: 1 }, unitStats(ch, foe), rng);
      break;
    }
    case 'drain': {
      b.log.push(`${who} uses ${mv.name}!`);
      const d = strike(ch, b, foe, player, { power: mv.power, magic: foe.st.magic }, rng);
      if (d > 0) { const amt = Math.round(d * mv.heal); foe.hp = Math.min(foe.maxHp, foe.hp + amt); }
      break;
    }
    default: return false;
  }
  return true;
}

// Ends the fight if one side is down. Returns true when over.
// Copies the companion's fight HP back onto the saved companion.
function syncPet(ch, b) {
  const u = b.allies.find(x => x.kind === 'pet');
  const pet = u && ch.pets.find(x => x.uid === u.uid);
  if (pet && !b.petSettled) pet.hp = u.hp;
  return { u, pet };
}

// After a fight a knocked-out companion is back on its feet at half HP.
function petAfterFight(ch, b) {
  const { u, pet } = syncPet(ch, b);
  if (pet && pet.hp <= 0) pet.hp = Math.max(1, Math.round(u.maxHp * D.TAME.koRecover));
  b.petSettled = true; // the fight is over: keep the saved HP as it is now
}

function checkEnd(ch, b, rng) {
  for (const f of b.foes) {
    if (f.hp <= 0 && !f.down) { f.down = true; f.effects = []; b.defeated.push(f); b.log.push(`The ${f.name} falls.`); }
  }
  for (const u of b.allies) {
    if (u.kind === 'pet' && u.hp <= 0 && !u.down) { u.down = true; u.effects = []; b.log.push(`${u.name} is knocked out!`); }
  }
  syncPet(ch, b);
  if (ch.hp <= 0) { defeat(ch, b); return true; }
  if (!liveFoes(b).length) { win(ch, b, rng); return true; }
  return false;
}

// ---------- player actions ----------
// action: { type: 'attack' | 'skill' | 'item' | 'tame' | 'flee', skill?, item?, target? }
function act(ch, b, action, rng = Math.random) {
  if (b.over) throw new C.GameError('This fight is over.');
  const self = me(b);
  if (b.turn !== self.key) throw new C.GameError("It's not your turn.");
  const pick = () => {
    const live = liveFoes(b);
    const t = live.find(f => f.key === (action && action.target)) || live[0];
    if (t) b.lastTarget = t.key;
    return t;
  };

  switch (action && action.type) {
    case 'attack':
      strike(ch, b, self, pick(), {}, rng);
      break;
    case 'skill': {
      const id = action.skill;
      if (!C.skills(ch).includes(id)) throw new C.GameError("You don't know that skill yet.");
      const sk = SKILLS[id];
      if (sk.once && b.used.includes(id)) throw new C.GameError(`${sk.name} can only be used once per fight.`);
      const blocked = D.skillBlock(id, b.round, b.readyAt || (b.readyAt = {}));
      if (blocked) throw new C.GameError(blocked);
      const cost = C.mpCost(ch, id);
      if (ch.mp < cost) throw new C.GameError('Not enough MP.');
      const free = kit(ch).twist.freeSkill && rng() < kit(ch).twist.freeSkill;
      if (!free) ch.mp -= cost;
      if (sk.once) b.used.push(id);
      D.startCooldown(id, b.round, b.readyAt);
      b.log.push(`You use ${sk.name}!${free ? ' (Whimsy: no MP spent)' : ''}`);
      useSkill(ch, b, self, sk, pick, rng);
      break;
    }
    case 'item': {
      const it = ITEMS[action.item];
      if (!it || it.type !== 'consumable') throw new C.GameError("You can't use that here.");
      if (it.treat) throw new C.GameError('Feed treats to your companion outside a fight.');
      if (it.elixir) throw new C.GameError('Drink elixirs before a fight, from your bag.');
      C.removeItem(ch, action.item, 1);
      const s = C.stats(ch);
      if (it.heal) { const before = ch.hp; ch.hp = Math.min(s.hp, ch.hp + it.heal); b.log.push(`You drink a ${it.name} and recover ${ch.hp - before} HP.`); }
      if (it.mana) { const before = ch.mp; ch.mp = Math.min(s.mp, ch.mp + it.mana); b.log.push(`You drink a ${it.name} and recover ${ch.mp - before} MP.`); }
      if (it.morsel) { const t = pick(); b.morsel = b.morsel || {}; b.morsel[t.key] = Math.max(b.morsel[t.key] || 0, it.morsel); b.log.push(`You toss a ${it.name}. The ${t.name} gobbles it up. It ${tameHint(ch, b, t)}`); }
      if (it.tame) { const t = pick(); b.tameBonus[t.key] = (b.tameBonus[t.key] || 0) + it.tame; b.log.push(`You toss a ${it.name}. The ${t.name} sniffs at it. It ${tameHint(ch, b, t)}`); }
      break;
    }
    case 'tame': {
      if (!C.roomForPet(ch)) throw new C.GameError('Your companions and your stable are full. Make room in the stable first.');
      const t = pick();
      if (!MONSTERS[t.id] || t.boss) throw new C.GameError("That can't be tamed.");
      if (!t.quality) t.quality = rollQuality(ch, rng); // hidden until it joins you
      if (rng() < tameChance(ch, b, t)) {
        const uid = Date.now().toString(36) + Math.floor(rng() * 1e6).toString(36);
        const pet = C.makePet(ch, t.id, t.level, t.quality, uid);
        const where = C.roomForPet(ch);
        if (where === 'party') { ch.pets.push(pet); if (!ch.activePet) ch.activePet = uid; }
        else { if (!ch.stable) ch.stable = []; ch.stable.push(pet); }
        const q = qualityDef(t.quality);
        b.log.push(`The ${t.name} bows its head. It joins you! (${q.name}, Lv ${pet.level})` + (where === 'stable' ? ' Your hands are full, so it heads to your stable.' : ''));
        b.foes = b.foes.filter(f => f !== t);
        b.tamed = (b.tamed || 0) + 1;
      } else if (rng() < fleeChance(t)) {
        b.log.push(`The ${t.name} resists your call and bolts into the wild!`);
        b.foes = b.foes.filter(f => f !== t);
        b.escaped = (b.escaped || 0) + 1;
      } else {
        b.log.push(`The ${t.name} resists your call. It ${tameHint(ch, b, t)}`);
      }
      break;
    }
    case 'together': {
      // bond 10 combo, once per fight; what it does depends on the companion's role
      const u = b.allies.find(x => x.kind === 'pet' && alive(ch, x));
      const pet = u && ch.pets.find(x => x.uid === u.uid);
      if (!pet) throw new C.GameError('You need your companion on its feet.');
      if ((pet.bond || 1) < D.TAME.bond.comboAt) throw new C.GameError(`Reach bond ${D.TAME.bond.comboAt} with ${pet.nickname} first.`);
      if (b.togetherUsed) throw new C.GameError('Once per fight.');
      b.togetherUsed = true;
      const role = (MONSTERS[pet.id] && MONSTERS[pet.id].role) || 'skirmisher';
      const t = pick();
      b.log.push(`You and ${pet.nickname} move as one!`);
      if (role === 'support') {
        const before = ch.hp;
        ch.hp = Math.min(C.stats(ch).hp, ch.hp + Math.round(C.stats(ch).hp * 0.3));
        self.effects = self.effects.filter(e => !(EFFECTS[e.id] && EFFECTS[e.id].bad));
        b.log.push(`${pet.nickname} mends you for ${ch.hp - before} HP and clears your ailments.`);
      } else if (role === 'tank') {
        addEffect(ch, b, self, { id: 'guard', turns: 2 }); addEffect(ch, b, self, { id: 'harden', turns: 2 });
        if (t) strike(ch, b, u, t, { power: 1.2 }, rng);
        b.log.push(`${pet.nickname} plants itself in front of you.`);
      } else if (role === 'caster') {
        if (t) {
          const d = strike(ch, b, u, t, { power: 1.6, magic: true }, rng);
          const hex = C.petMoves(pet).map(id => B.MOVES[id]).find(mv => mv && mv.kind === 'hex');
          if (d > 0 && hex && t.hp > 0) tryInflict(ch, b, t, { ...hex.effect, chance: 1 }, unitStats(ch, u), rng);
        }
      } else if (t) {
        strike(ch, b, self, t, { power: 1.3 }, rng);
        if (t.hp > 0) strike(ch, b, u, t, { power: 1.5, critBonus: role === 'skirmisher' ? 0.25 : 0 }, rng);
      }
      break;
    }
    case 'guard': {
      // brace: the next hit is halved (good against a wound-up blow) and you build Resolve
      addEffect(ch, b, self, { id: 'guard', turns: 2 });
      self.resolve = Math.min(MAX_RESOLVE, self.resolve + 1);
      b.log.push('You brace yourself.');
      break;
    }
    case 'flee': {
      const s = unitStats(ch, self);
      if (liveFoes(b).some(f => f.boss)) { b.log.push("There's no escaping this one!"); break; }
      const fastest = Math.max(...liveFoes(b).map(f => unitStats(ch, f).spd));
      const p = Math.min(0.9, Math.max(0.1, 0.5 + (s.spd - fastest) * 0.05));
      if (rng() < p) { b.log.push('You slip away into the reeds.'); b.over = true; b.result = 'fled'; b.turn = null; petAfterFight(ch, b); return b; }
      b.log.push("You can't get away!");
      break;
    }
    default:
      throw new C.GameError('Unknown action.');
  }
  b.turn = null;
  if (checkEnd(ch, b, rng)) return b;
  if (!b.foes.length) { win(ch, b, rng); return b; } // last foe tamed
  return advance(ch, b, rng);
}

function useSkill(ch, b, self, sk, pick, rng) {
  const s = C.stats(ch);
  const k = kit(ch);
  if (sk.hpCost) { ch.hp = Math.max(1, ch.hp - Math.round(s.hp * sk.hpCost)); }
  if (sk.cleanse) {
    const bad = self.effects.filter(e => EFFECTS[e.id].bad).slice(0, sk.cleanse);
    if (bad.length) { self.effects = self.effects.filter(e => !bad.includes(e)); b.log.push(`You shake off ${bad.map(e => EFFECTS[e.id].name.toLowerCase()).join(', ')}.`); }
  }
  if (sk.heal) heal(ch, b, Math.round(s.hp * sk.heal.pct + C.effective(s.spi) * sk.heal.spi));
  for (const e of [sk.self, ...(sk.selfs || [])].filter(Boolean)) {
    if (addEffect(ch, b, self, e, unitStats(ch, self))) b.log.push(`You are ${EFFECTS[e.id].name.toLowerCase()}.`);
  }
  if (sk.summon) {
    b.allies = b.allies.filter(u => u.kind !== 'spirit');
    b.allies.push({ key: 'spirit', kind: 'spirit', name: 'The spirit beast', effects: [], turnsLeft: sk.summon.turns });
    b.log.push('A spirit beast answers your call!');
  }
  if (sk.target === 'self') { chargeTick(ch, b, self); return; }

  // Automaton Charge: every Nth skill is stronger.
  let extra = 1;
  if (k.twist.chargeEvery) {
    self.charge += 1;
    if (self.charge >= k.twist.chargeEvery) { self.charge = 0; extra *= 1 + k.twist.chargeBonus; b.log.push('Fully charged!'); }
  }
  if (sk.spendResolve) { extra *= 1 + (sk.spendResolve * self.resolve) / sk.power; if (self.resolve) b.log.push(`You pour ${self.resolve} Resolve into the blow.`); self.resolve = 0; }
  const comboSpent = sk.spendCombo ? self.combo : 0;
  if (sk.spendCombo) { extra *= 1 + (sk.spendCombo * comboSpent) / sk.power; if (comboSpent) b.log.push(`Combo x${comboSpent}!`); self.combo = 0; }

  let targets;
  const live = liveFoes(b);
  if (sk.target === 'allFoes') targets = live;
  else if (sk.target === 'randomFoes') {
    targets = [];
    const pool = [...live];
    for (let i = 0; i < sk.hits && pool.length; i++) {
      const j = Math.floor(rng() * pool.length);
      targets.push(pool[j]);
      if (sk.distinct) pool.splice(j, 1);
    }
  } else if (sk.target === 'chain') {
    const first = pick();
    targets = [first, ...live.filter(f => f !== first)].slice(0, sk.hits);
  } else targets = [pick()];
  const perTargetHits = sk.target === 'randomFoes' || sk.target === 'chain' ? 1 : sk.hits || 1;

  let dealt = 0;
  for (const t of targets) {
    if (t.hp <= 0) continue;
    if (sk.consumeBleed) {
      const bl = t.effects.find(e => e.id === 'bleed');
      if (bl) {
        const d = Math.round(bl.power * bl.turns * sk.consumeBleed * extra);
        t.effects = t.effects.filter(e => e !== bl);
        hurt(ch, b, t, d); dealt += d;
        b.log.push(`The ${t.name}'s wounds burst for ${d}!`);
      }
    }
    if (sk.consumeBurn) {
      const bu = t.effects.find(e => e.id === 'burn');
      if (bu) {
        const d = Math.round(bu.power * bu.turns * sk.consumeBurn * extra);
        t.effects = t.effects.filter(e => e !== bu);
        hurt(ch, b, t, d); dealt += d;
        b.log.push(`The flames on the ${t.name} flare for ${d}!`);
      }
    }
    if (sk.consumePoison) {
      const po = t.effects.find(e => e.id === 'poison');
      if (po) {
        const d = Math.round((po.power || 1) * po.turns * sk.consumePoison * extra);
        t.effects = t.effects.filter(e => e !== po);
        hurt(ch, b, t, d); dealt += d;
        b.log.push(`The poison in the ${t.name} blooms for ${d}!`);
      }
    }
    if (sk.power) {
      let mult = extra;
      if (sk.vsEffect && hasEffect(t, sk.vsEffect.id)) mult *= 1 + sk.vsEffect.bonus;
      if (sk.lowHpBonus && t.hp < t.maxHp * 0.3) mult *= 1 + sk.lowHpBonus;
      if (sk.markedBonus && hasEffect(t, 'mark')) mult *= 1 + sk.markedBonus;
      let total = 0;
      for (let i = 0; i < perTargetHits && t.hp > 0; i++) {
        total += strike(ch, b, self, t, { power: sk.power, magic: !!sk.magic, element: sk.element, critBonus: sk.critBonus || 0,
          sureCrit: !!sk.sureCrit, ignoreDef: !!sk.ignoreDef, skill: true, extraMult: mult, pen: C.skillPen(sk) }, rng);
      }
      dealt += total;
      if (total > 0) {
        for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) tryInflict(ch, b, t, e, unitStats(ch, self), rng);
        if (k.twist.burnChance && rng() < k.twist.burnChance) tryInflict(ch, b, t, { id: 'burn', turns: 2 }, unitStats(ch, self), rng);
      }
    } else if (!sk.petAll) {
      for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) tryInflict(ch, b, t, e, unitStats(ch, self), rng);
    }
    if (sk.tameBoost) { b.tameBonus[t.key] = (b.tameBonus[t.key] || 0) + sk.tameBoost; b.log.push(`The ${t.name} is pinned and wary.`); }
  }
  if (sk.fillCombo) self.combo = MAX_COMBO;
  if (sk.mpDrain) { const before = ch.mp; ch.mp = Math.min(s.mp, ch.mp + sk.mpDrain); if (ch.mp > before) b.log.push(`You drain ${ch.mp - before} MP.`); }
  if (sk.drain && dealt > 0) heal(ch, b, Math.round(dealt * sk.drain), 'Drain');
  if (k.twist.skillDrain && dealt > 0) heal(ch, b, Math.round(dealt * k.twist.skillDrain), 'Hunger');

  const pet = b.allies.find(u => u.kind === 'pet' && alive(ch, u));
  if (sk.petStrikes || sk.petAll) {
    if (!pet) b.log.push(b.allies.some(u => u.kind === 'pet') ? 'Your companion is knocked out!' : 'You have no companion with you!');
    else if (sk.petStrikes) for (let i = 0; i < sk.petStrikes; i++) { const t = pick(); if (t) strike(ch, b, pet, t, {}, rng); }
    else for (const t of liveFoes(b)) strike(ch, b, pet, t, { power: sk.petAll }, rng);
  }
}

function chargeTick(ch, b, self) {
  const k = kit(ch);
  if (k.twist.chargeEvery) self.charge = Math.min(k.twist.chargeEvery - 1, self.charge + 1);
}

// Hidden tame odds (never shown; see TAME in data.js).
function tameChance(ch, b, t) {
  const T = D.TAME;
  const m = MONSTERS[t.id];
  const hpFrac = t.hp / t.maxHp;
  const cls = ch.cls && CLASSES[ch.cls];
  let p = m.tameRate * (1 - hpFrac * T.hpWeight);
  if (hpFrac < T.lowHpBelow) p *= T.lowHpMult;
  if (t.rank === 'elite') p *= T.eliteMult;
  p -= Math.max(0, (t.level || 0) - ch.level) * T.levelGapPenalty;
  if (t.effects.some(e => T.disabledEffects.includes(e.id))) p += T.disabledBonus;
  p += (b.tameBonus[t.key] || 0) + ((b.morsel && b.morsel[t.key]) || 0) + ((cls && cls.tameBonus) || 0) + C.stats(ch).tameBonus;
  return Math.max(0, Math.min(T.cap, p));
}

function qualityDef(id) { return D.TAME.qualities.find(q => q.id === id) || D.TAME.qualities[0]; }

// Luck nudges the roll toward better quality, like gear drops.
function rollQuality(ch, rng) {
  const luck = C.stats(ch).dropMult;
  const qs = D.TAME.qualities.filter(q => q.weight > 0).map((q, i) => [q.id, i === 0 ? q.weight : q.weight * luck]);
  return pickWeighted(qs, rng);
}

function fleeChance(t) {
  return qualityDef(t.quality).flee + (t.rank === 'elite' ? D.TAME.eliteFlee : 0);
}

function tameHint(ch, b, t) {
  const p = tameChance(ch, b, t);
  return D.TAME.hints.find(([min]) => p >= min)[1];
}

// ---------- endings ----------
// Losing costs some gold and XP, then you wake at the last place you rested.
function defeat(ch, b) {
  const gold = Math.floor(ch.gold * DEFEAT.goldLoss);
  ch.gold -= gold;
  const xp = C.loseXp(ch, DEFEAT.xpLoss);
  C.rest(ch);
  ch.zone = null;
  syncPet(ch, b);
  b.petSettled = true;
  C.rest(ch); // you and your companions wake rested
  b.log.push(`You collapse. You wake at ${REST_SPOTS[ch.restSpot].name}, short ${gold} gold and ${xp} XP.`);
  b.over = true; b.result = 'defeat'; b.turn = null;
}

function win(ch, b, rng) {
  b.over = true; b.turn = null;
  b.result = b.defeated.length ? 'victory' : b.tamed ? 'tamed' : 'escaped';
  petAfterFight(ch, b);
  const rewards = b.defeated.map(f => f.reward).filter(Boolean);
  if (!rewards.length) return;
  let gold = 0, xp = 0;
  const loot = [];
  const dropMult = C.stats(ch).dropMult;
  for (const r of rewards) {
    gold += r.gold[0] + Math.floor(rng() * (r.gold[1] - r.gold[0] + 1));
    xp += r.xp;
    for (const [item, chance] of r.drops) if ((chance >= 1 || rng() < Math.min(0.95, chance * dropMult)) && C.addItem(ch, item, 1)) loot.push(item);
    if (r.gear) {
      const rolls = r.gear.rank === 'boss' ? 2 : 1; // bosses: one sure piece, a second at the normal-boss odds below
      for (let i = 0; i < rolls; i++) {
        const id = i === 0 ? G.roll(r.gear.level, r.gear.rank, ch.cls, dropMult, rng) : (rng() < 0.35 ? G.roll(r.gear.level, 'boss', ch.cls, dropMult, rng) : null);
        if (id && C.addItem(ch, id, 1)) loot.push(id);
      }
      const scroll = require('./scrolls').roll(r.gear.rank, r.gear.level, rng);
      if (scroll && C.addItem(ch, scroll, 1)) loot.push(scroll);
      if (r.gear.boss) for (const mw of require('./masterwork').rollScrolls(r.gear.boss, rng)) if (C.addItem(ch, mw, 1)) loot.push(mw);
    }
  }
  const ex = require('./brew').elixirMods(ch, ITEMS) || {};
  xp = Math.round(xp * (kit(ch).passive.xpMult || 1) * (1 + (ex.xpMult || 0)));
  gold = Math.round(gold * (1 + (ex.goldMult || 0)));
  ch.gold += gold;
  ch.wins += rewards.length;
  b.log.push(`Victory! +${xp} XP, +${gold} gold.`);
  if (loot.length) b.log.push(`Found: ${loot.map(id => ITEMS[id].rarity && ITEMS[id].stats ? `${ITEMS[id].name} (${G.RARITY[ITEMS[id].rarity].name})` : ITEMS[id].name).join(', ')}.`);
  b.log.push(...C.gainXp(ch, xp));
  // the companion that fought with you (even if knocked out) earns a share
  const { pet } = syncPet(ch, b);
  if (pet) {
    b.log.push(...C.petGainXp(ch, pet, Math.round(xp * D.TAME.petXpShare)));
    const tough = b.defeated.some(f => f.rank === 'elite' || f.boss);
    b.log.push(...C.addBond(ch, pet, tough ? D.TAME.bond.toughWin : D.TAME.bond.win));
    // Breeders earn job XP for raising companions in the field
    const BR = require('./breeder');
    if (BR.isBreeder(ch)) {
      const care = BR.BREEDER.xp.fightWin(pet.level || 1) * (tough ? BR.BREEDER.xp.toughMult : 1);
      const jl = C.gainJobXp(ch, care);
      b.log.push(`+${care} Breeder XP for raising ${pet.nickname}.`, ...jl);
    }
  }
  b.loot = loot;
}

// What the client sees: units with HP, effects and the upcoming turn order.
function view(ch, b) {
  if (!b) return null;
  const fx = u => u.effects.map(e => ({ id: e.id, name: EFFECTS[e.id].name, turns: e.turns, bad: !!EFFECTS[e.id].bad }));
  const self = me(b);
  return {
    zone: b.zone, place: b.place || null, round: b.round, over: b.over, result: b.result, log: b.log.slice(-40),
    yourTurn: !!b.turn,
    me: { effects: fx(self), resolve: self.resolve, combo: self.combo, charge: self.charge },
    used: b.used,
    readyAt: b.readyAt || {},
    pet: (u => u ? { name: u.name, hp: Math.max(0, u.hp), maxHp: u.maxHp, down: u.hp <= 0, together: !b.togetherUsed && ((ch.pets.find(x => x.uid === u.uid) || {}).bond || 1) >= D.TAME.bond.comboAt } : null)(b.allies.find(u => u.kind === 'pet')),
    spirit: b.allies.find(u => u.kind === 'spirit' && u.turnsLeft > 0) ? true : false,
    foes: b.foes.map(f => ({ key: f.key, name: f.name, level: f.level, hp: f.hp, maxHp: f.maxHp, boss: f.boss, rank: f.rank, effects: fx(f) })),
    next: b.queue.map(k => unitByKey(b, k)).filter(u => u && alive(ch, u)).map(u => (u.kind === 'player' ? 'You' : u.name)),
  };
}

// A monster met on a map tile (spawn zones in the map editor) at a chosen level. It uses
// the loot of its home hunting zone. Returns null if the monster is unknown or you're down.
function startEncounter(ch, monsterId, level, placeName, rng = Math.random) {
  if (!B.MONSTER_DEFS[monsterId] || ch.hp <= 0) return null;
  const home = Object.keys(B.ZONE_DEFS).find(z => B.ZONE_DEFS[z].monsters.some(([id]) => id === monsterId) || B.ZONE_DEFS[z].boss === monsterId) || null;
  level = Math.max(1, Math.min(100, Math.round(level || (MONSTERS[monsterId] || {}).level || 1)));
  const m = B.monsterAt(monsterId, level, B.MONSTER_DEFS[monsterId].boss ? 'boss' : 'normal', 1, home);
  const b = startBattle(ch, home, rng, { units: [foeUnit({ ...m, zone: home }, 'f0')] });
  b.place = placeName || null;
  b.log.unshift(`A wild ${m.name} (Lv ${level}) jumps out${placeName ? ` in ${placeName}` : ''}!`);
  return b;
}

module.exports = { __petTurn: petTurn, startEncounter, startBattle, act, tameChance, fleeChance, rollQuality, pickWeighted, view, unitStats, foeUnit, MAX_RESOLVE, MAX_COMBO };
