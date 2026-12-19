// Turn-based combat. The server holds the battle so clients can't cheat.
// `rng` is injectable for tests.
//
// A battle has two sides. allies: one player (solo) or a party of up to four
// players, each with their companion and any summoned spirit. foes: monsters.
// Each round everyone acts once, fastest first. The fight pauses on a player's turn.
//
// Group battles: every ally unit carries its owner's character (unit.ch, hidden from
// JSON), so stats, HP, skills and rewards always come from the right player. Solo
// fights talk to "you"; group fights name each player in the shared log.
const D = require('./data');
const { MONSTERS, ZONES, CLASSES, ITEMS, DEFEAT, REST_SPOTS, SKILLS, EFFECTS, STAT_RULES, RACE_KITS } = D;
const C = require('./character');
const B = require('./bestiary');
const G = require('./gear');

const MAX_FOES = 4;
// Group battle tuning (see docs/group-battles.md).
const GROUP = {
  maxPlayers: 2,        // Logan, 2026-12-19: parties of two (was 4)
  getUpAt: 0.05,       // the fallen get back up with 5% of max HP after a win (Logan; was 1 HP)
  maxFoes: 6,          // a party can face up to six monsters
  bossHpPerExtra: 0.8, // a boss gets +80% HP for each player past the first
  // Logan, 2026-12-19: normal fights keep the solo pack size; bosses (and raids) rise to
  // the party's highest level so a high level can't carry a beginner through them.
  // Outside clan battles the partner who joins is played by the party AI (no waiting).
  rewardBonusPerExtra: 0.1, // the reward pool grows 10% per extra player; gold splits evenly, XP by level
  aggroChance: 0.5,    // a monster goes after whoever last hurt it half the time
  turnMs: 30000,       // a player who doesn't act in 30 seconds braces (guards) automatically
};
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

// ---------- whose unit is this? ----------
// Ally units point at their owner's character. Foes and old solo units fall back to `ch`.
function bindOwner(u, ch) { Object.defineProperty(u, 'ch', { value: ch, enumerable: false, writable: true, configurable: true }); return u; }
const own = (ch, u) => (u && u.ch) || ch;
const players = b => b.allies.filter(u => u.kind === 'player');
const playerOf = (b, ch) => b.allies.find(u => u.kind === 'player' && u.ch === ch) || b.allies.find(u => u.kind === 'player' && u.owner === ch.name);
const ownerUnit = (b, u) => (u.kind === 'player' ? u : b.allies.find(x => x.kind === 'player' && x.owner === u.owner)) || b.allies[0];
const petOf = (b, pu) => b.allies.find(u => u.kind === 'pet' && u.owner === pu.owner);
const inFight = u => !u.left;

// Gives same-named foes letters: "Sludgepup A", "Sludgepup B".
function nameFoes(foes) {
  const count = {};
  for (const f of foes) count[f.name] = (count[f.name] || 0) + 1;
  const seen = {};
  for (const f of foes) if (count[f.name] > 1) { seen[f.name] = (seen[f.name] || 0) + 1; f.name += ' ' + 'ABCD'[seen[f.name] - 1]; }
}

// The units one player brings: themselves and their active companion.
// Solo fights keep the old keys ('pet', 'spirit'); group fights add the owner's name.
function allyUnits(ch, solo) {
  const pu = bindOwner({ key: 'p:' + ch.name, kind: 'player', name: ch.name, owner: ch.name, solo, effects: [], resolve: 0, combo: 0, charge: 0,
    used: [], readyAt: {} }, ch);
  const out = [pu];
  const pet = activePet(ch);
  if (pet) {
    C.fixPet(ch, pet);
    const maxHp = C.petStats(ch, pet).hp;
    if (pet.hp <= 0) pet.hp = Math.max(1, Math.round(maxHp * D.TAME.koRecover));
    out.push(bindOwner({ key: solo ? 'pet' : 'pet:' + ch.name, kind: 'pet', name: pet.nickname, owner: ch.name, id: pet.id, uid: pet.uid, hp: pet.hp, maxHp, effects: [] }, ch));
  }
  return out;
}

function newBattle(zoneId, allies, foes, group) {
  const where = ZONES[zoneId] ? ZONES[zoneId].name : 'shadows';
  const b = {
    zone: zoneId, round: 0, queue: [], turn: null,
    group: !!group, maxFoes: group ? GROUP.maxFoes : MAX_FOES,
    allies, foes,
    tameBonus: {},       // per foe key
    morsel: {},          // best tame morsel tossed, per foe key (they don't stack)
    defeated: [],        // rewards of foes beaten
    over: false, result: null,
    log: [foes.length === 1
      ? `A ${foes[0].name} (Lv ${foes[0].level}) emerges from the ${where}!`
      : `${foes.length} creatures emerge from the ${where}: ${foes.map(f => f.name).join(', ')}!`],
  };
  // solo: skill state lives on the player, and b.used / b.readyAt point at the same objects
  if (!group) { b.used = allies[0].used; b.readyAt = allies[0].readyAt; b.undyingUsed = false; }
  return b;
}

function rollFoes(ch, zoneId, rng, forced) {
  const zone = ZONES[zoneId];
  if (!zone) throw new C.GameError('Unknown place.');
  if (ch.level < zone.minLevel) throw new C.GameError(`You need level ${zone.minLevel} to go there.`);
  // forced: a list of monster ids (tests, map events), at the zone's lowest level (bosses at their own)
  return forced ? forced.map(id => B.monsterAt(id, MONSTERS[id].boss ? MONSTERS[id].level : zone.levels[0], MONSTERS[id].boss ? 'boss' : 'normal', forced.length, zoneId))
    : B.encounter(zoneId, ch.level, rng);
}

function startBattle(ch, zoneId, rng = Math.random, { foes: forced, units } = {}) {
  let foes;
  if (units) foes = units; // already-built foes (balance simulator)
  else foes = rollFoes(ch, zoneId, rng, forced).map((m, i) => foeUnit({ ...m, zone: zoneId }, 'f' + i));
  if (ch.hp <= 0) throw new C.GameError('You are too hurt to fight. Rest in town first.');
  if (!units) require('./brew').tickElixir(ch); // an elixir lasts a number of fights
  nameFoes(foes);
  const b = newBattle(zoneId, allyUnits(ch, true), foes, false);
  advance(ch, b, rng);
  return b;
}

// A party fight: players side by side against one shared group of monsters.
// chars[0] started it. The pack is the same size as a solo fight (Logan, Dec 19); a
// boss rises to the party's highest level and grows its HP instead.
// opts.ai: every player but chars[0] is played by the party AI (normal party fights;
// clan battles pass nothing and stay all real time).
function startGroupBattle(chars, zoneId, rng = Math.random, { foes: forced, units, ai = false } = {}) {
  if (!Array.isArray(chars) || chars.length < 1) throw new C.GameError('Nobody to fight.');
  if (chars.length > GROUP.maxPlayers) throw new C.GameError(`A party fights with at most ${GROUP.maxPlayers} players.`);
  if (new Set(chars.map(c => c.name)).size !== chars.length) throw new C.GameError('Each player can only join once.');
  for (const c of chars) {
    if (c.hp <= 0) throw new C.GameError(`${c.name} is too hurt to fight.`);
    if (ZONES[zoneId] && c.level < ZONES[zoneId].minLevel) throw new C.GameError(`${c.name} needs level ${ZONES[zoneId].minLevel} to go there.`);
  }
  let foes;
  if (units) foes = units;
  else foes = rollFoes(chars[0], zoneId, rng, forced).map((m, i) => foeUnit({ ...m, zone: zoneId }, 'f' + i));
  foes = scaleForParty(foes, chars);
  if (!units) for (const c of chars) require('./brew').tickElixir(c); // an elixir lasts a number of fights
  nameFoes(foes);
  const b = newBattle(zoneId, chars.flatMap(c => allyUnits(c, false)), foes, true);
  if (ai) for (const u of players(b)) if (u.ch !== chars[0]) u.ai = true;
  b.log.push(`${chars.map(c => c.name).join(', ')} fight side by side!`);
  if (ai && chars.length > 1) b.log.push(`The party AI fights for ${chars.slice(1).map(c => c.name).join(', ')}.`);
  advance(chars[0], b, rng);
  return b;
}

// Bosses rise to the party's highest level (never down) and get more HP for every
// extra player, so a raid is still a raid and nobody gets carried through it.
function scaleForParty(foes, chars) {
  const n = chars.length;
  if (n <= 1) return foes;
  const top = Math.max(...chars.map(c => c.level));
  return foes.map(f => {
    if (!f.boss) return f;
    if (top > f.level && B.MONSTER_DEFS[f.id]) {
      const g = foeUnit({ ...B.monsterAt(f.id, Math.min(100, top), 'boss', foes.length, f.zone), zone: f.zone }, f.key);
      g.name = f.name; f = g;
    }
    f.maxHp = Math.round(f.maxHp * (1 + GROUP.bossHpPerExtra * (n - 1))); f.hp = f.maxHp;
    return f;
  });
}

function activePet(ch) {
  return ch.activePet ? ch.pets.find(p => p.uid === ch.activePet) : null;
}

const kit = ch => RACE_KITS[ch.race];

// ---------- stats for any unit ----------
function hasEffect(u, id) { return u.effects.some(e => e.id === id); }

function unitStats(ch, u) {
  ch = own(ch, u);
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

const getHp = (ch, u) => (u.kind === 'player' ? own(ch, u).hp : u.kind === 'spirit' ? 1 : u.hp);
function setHp(ch, u, v) {
  if (u.kind === 'player') { const c = own(ch, u); c.hp = Math.max(0, Math.min(C.stats(c).hp, v)); }
  else if (u.kind === 'foe' || u.kind === 'pet') u.hp = Math.max(0, Math.min(u.maxHp, v));
}
const alive = (ch, u) => !u.left && (u.kind === 'spirit' ? u.turnsLeft > 0 : getHp(ch, u) > 0);
const liveFoes = b => b.foes.filter(f => f.hp > 0);
// Log wording: solo fights say "You"; group fights name the player.
const you = u => u.kind === 'player' && u.solo !== false;
const label = u => (u.kind === 'player' ? (you(u) ? 'You' : u.name) : u.kind === 'foe' ? `The ${u.name}` : u.name);
const whom = u => (u.kind === 'player' ? (you(u) ? 'you' : u.name) : u.kind === 'foe' ? `the ${u.name}` : u.name);
const your = u => (you(u) ? 'your' : `${u.name}'s`);
const Your = u => (you(u) ? 'Your' : `${u.name}'s`);
const verb = (u, youForm, them) => (you(u) ? youForm : them);

// Lowers a unit's HP, honouring Unbreakable, Rebirth and the Revenant's Undying.
function hurt(ch, b, u, amount) {
  ch = own(ch, u);
  let hp = getHp(ch, u) - amount;
  if (hp <= 0 && hasEffect(u, 'unbreakable')) hp = 1;
  if (hp <= 0 && u.kind === 'player') {
    const ward = u.effects.find(e => e.id === 'lifeward');
    if (ward) {
      u.effects = u.effects.filter(e => e !== ward);
      hp = Math.round(C.stats(ch).hp * 0.5);
      b.log.push(`Rebirth! ${label(u)} ${verb(u, 'rise', 'rises')} again.`);
    } else if (kit(ch).passive.undying && !u.undyingUsed) {
      u.undyingUsed = true; hp = 1;
      if (u.solo) b.undyingUsed = true;
      b.log.push(`Undying: ${whom(u)} ${verb(u, 'refuse', 'refuses')} to fall!`);
    }
  }
  setHp(ch, u, hp);
}

// ---------- effects ----------
function addEffect(ch, b, target, eff, source) {
  ch = own(ch, target);
  if (target.kind === 'player' && (kit(ch).passive.immune || []).includes(eff.id)) {
    b.log.push(`${Your(target)} plating shrugs off ${EFFECTS[eff.id].name.toLowerCase()}.`);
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
  if (target.kind === 'foe' && b.actor) entry.by = b.actor; // who gets Bloodreaver-style DoT healing
  if (eff.id === 'regen') entry.pct = eff.pct || 0.06;
  if (old) Object.assign(old, entry); // re-applying refreshes it
  else target.effects.push(entry);
  return true;
}

// Runs at the start of a unit's turn. Returns false if the unit can't act.
function tickEffects(ch, b, u) {
  if (u.kind === 'spirit') { u.turnsLeft -= 1; return u.turnsLeft >= 0; }
  ch = own(ch, u);
  const s = unitStats(ch, u);
  let canAct = true;
  // a DoT on a monster can heal the player who put it there (e.g. Bloodreaver)
  const dotHeal = (e, d) => {
    if (u.kind !== 'foe') return;
    const src = (e.by && b.allies.find(x => x.key === e.by)) || players(b)[0];
    if (!src || !alive(ch, src)) return;
    const sc = own(ch, src), pp = D.pathPassive(sc.race, sc.path);
    if (pp && pp.dotHeal && pp.dotHeal.id === e.id) heal(sc, b, Math.round(d * pp.dotHeal.pct), pp.name);
  };
  for (const e of u.effects) {
    if (u.kind === 'pet') continue;
    if (e.id === 'poison') {
      const d = e.power || Math.max(1, Math.round(s.maxHp * 0.06)); hurt(ch, b, u, d); b.log.push(`${label(u)} ${verb(u, 'take', 'takes')} ${d} poison damage.`);
      dotHeal(e, d);
    }
    if (e.id === 'bleed') {
      hurt(ch, b, u, e.power); b.log.push(`${label(u)} ${verb(u, 'bleed', 'bleeds')} for ${e.power}.`);
      dotHeal(e, e.power);
    }
    if (e.id === 'burn') {
      hurt(ch, b, u, e.power); b.log.push(`${label(u)} ${verb(u, 'burn', 'burns')} for ${e.power}.`);
      dotHeal(e, e.power);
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
  if (ending.includes('overclock')) { addEffect(ch, b, u, { id: 'slow', turns: 2 }); b.log.push(`${Your(u)} gears overheat: slowed.`); }
  return canAct && alive(ch, u);
}

// ---------- one hit ----------
// opts: power, magic, element, critBonus, sureCrit, ignoreDef, skill (true when from a skill), extraMult
// Returns damage dealt (0 on a miss or dodge).
function strike(ch, b, attacker, target, opts, rng) {
  const { power = 1, magic = false, element = null, critBonus = 0, sureCrit = false, ignoreDef = false, skill = false, extraMult = 1, pen: skillPen = 0 } = opts;
  const ac = own(ch, attacker), tc = own(ch, target); // attacker's and target's characters
  const a = unitStats(ch, attacker), t = unitStats(ch, target);
  if (hasEffect(attacker, 'daze') && rng() < 0.3) { b.log.push(`${label(attacker)} ${verb(attacker, 'swing', 'swings')} wildly and ${verb(attacker, 'miss', 'misses')}!`); return 0; }
  if (rng() < t.dodge) {
    b.log.push(target.kind === 'player' ? `${label(target)} ${verb(target, 'dodge', 'dodges')} ${label(attacker).toLowerCase()}'s attack!` : `${label(target)} dodges!`);
    return 0;
  }
  let dmg;
  if (D.ARMOR.enabled) {
    const pen = skillPen + (attacker.kind === 'player' ? C.classPen(ac.cls) : attacker.kind === 'pet' || attacker.kind === 'spirit' ? D.ARMOR.petPen : 0);
    const tough = target.kind === 'player' ? C.classTough(tc.cls) : (target.st && target.st.tough) || 0;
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
    const k = kit(ac);
    if (k.passive.rage && ac.hp < C.stats(ac).hp / 2) mult *= 1 + k.passive.rage;
    if (skill && hasEffect(attacker, 'overclock')) mult *= 1.25;
    if (skill && !magic && k.twist.weaponSkill) mult *= 1 + k.twist.weaponSkill;
    const emp = attacker.effects.find(e => e.id === 'empower');
    if (emp) { mult *= 1.5; attacker.effects = attacker.effects.filter(e => e !== emp); }
  }
  // target modifiers
  if (hasEffect(target, 'ward')) mult *= 0.7;
  if (hasEffect(target, 'mark') && attacker.kind !== 'foe') mult *= 1.25;
  if (target.kind === 'player' && kit(tc).passive.damageResist) mult *= 1 - kit(tc).passive.damageResist;
  if (element && target.kind === 'foe') {
    if (target.st.weak.includes(element)) mult *= 1.5;
    if (target.st.resist.includes(element)) mult *= 0.5;
  }
  dmg = Math.max(1, Math.round(dmg * mult));

  // crits
  let crit = sureCrit;
  const sc = attacker.effects.find(e => e.id === 'surecrit');
  if (sc) { crit = true; attacker.effects = attacker.effects.filter(e => e !== sc); }
  const twistCrit = attacker.kind === 'player' && skill ? kit(ac).twist.skillCrit || 0 : 0;
  if (!crit) crit = rng() < Math.min(STAT_RULES.maxCrit + critBonus + 0.4, a.crit + critBonus + twistCrit);
  if (crit) dmg = Math.round(dmg * 1.5);

  const g = target.effects.find(e => e.id === 'guard');
  if (g) { dmg = Math.max(1, Math.floor(dmg / 2)); target.effects = target.effects.filter(e => e !== g); }
  hurt(ch, b, target, dmg);
  b.log.push(`${crit ? 'Critical! ' : ''}${label(attacker)} ${verb(attacker, 'hit', 'hits')} ${whom(target)} for ${dmg}${g ? ' (guarded)' : ''}.`);
  // monsters remember who hurt them (group fights: they often turn on that player)
  if (target.kind === 'foe' && attacker.kind !== 'foe') target.aggro = ownerUnit(b, attacker).key;

  // after the hit
  if (attacker.kind === 'player') {
    attacker.combo = Math.min(MAX_COMBO, attacker.combo + 1);
    if (hasEffect(attacker, 'lifesteal')) heal(ac, b, Math.round(dmg * 0.2), 'Bloodthirst');
    const pp = D.pathPassive(ac.race, ac.path);
    if (pp && pp.hitEffect && !hasEffect(target, pp.hitEffect.id) && rng() < pp.hitEffect.chance) tryInflict(ac, b, target, { id: pp.hitEffect.id, turns: pp.hitEffect.turns }, a, rng);
  }
  if (attacker.kind === 'pet' && hasEffect(ownerUnit(b, attacker), 'bond')) heal(ac, b, Math.round(dmg * 0.3), 'Wild Bond');
  if (target.kind === 'player') {
    if (attacker.kind === 'foe') { target.lastHitBy = attacker.key; if (target.solo) b.lastHitBy = attacker.key; }
    target.resolve = Math.min(MAX_RESOLVE, target.resolve + 1);
    const sn = target.effects.find(e => e.id === 'snare');
    if (sn && attacker.kind === 'foe' && attacker.hp > 0) {
      target.effects = target.effects.filter(e => e !== sn);
      addEffect(tc, b, attacker, { id: 'stun', turns: 1 });
      if (sn.root) addEffect(tc, b, attacker, { id: 'slow', turns: 2 });
      b.log.push(`The ${attacker.name} is caught in ${your(target)} ${sn.root ? 'vines' : 'snare'}!`);
    }
    if (!magic && attacker.kind === 'foe' && attacker.hp > 0 && hasEffect(target, 'thorns')) {
      const back = Math.max(1, Math.round(dmg * 0.25));
      hurt(tc, b, attacker, back);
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

// Heals the player whose character is `ch`.
function heal(ch, b, amount, why) {
  const pu = playerOf(b, ch);
  if (pu && (pu.left || pu.down)) return; // no healing someone who has fallen (revives come later)
  const before = ch.hp;
  ch.hp = Math.min(C.stats(ch).hp, ch.hp + Math.max(0, amount));
  const who = pu && !you(pu) ? pu.name : null;
  if (ch.hp > before) b.log.push(`${why ? why + ': ' + (who || 'you') : who || 'You'} ${who ? 'recovers' : 'recover'} ${ch.hp - before} HP.`);
}

function tryInflict(ch, b, target, eff, source, rng) {
  if (!eff || getHp(ch, target) <= 0 || rng() >= (eff.chance ?? 1)) return;
  if (!addEffect(ch, b, target, eff, source)) return;
  const name = EFFECTS[eff.id].name.toLowerCase();
  b.log.push(target.kind === 'player' ? `${label(target)} ${verb(target, 'are', 'is')} ${name}!` : `The ${target.name} is ${name}!`);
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
    if (u.kind === 'player') {
      b.turn = u.key; b.turnNo = (b.turnNo || 0) + 1;
      if (u.ai) return aiTurn(b, u, rng); // the party AI plays this player's turn right away
      return b;
    }
    if (u.kind === 'pet' || u.kind === 'spirit') allyTurn(ch, b, u, rng);
    else foeTurn(ch, b, u, rng);
    if (checkEnd(ch, b, rng)) return b;
  }
  return b;
}

function allyTurn(ch, b, u, rng) {
  const targets = liveFoes(b);
  if (!targets.length) return;
  if (u.kind === 'pet') return petTurn(own(ch, u), b, u, rng);
  strike(own(ch, u), b, u, targets[Math.floor(rng() * targets.length)], {}, rng);
}

// ---------- companion turns (taming step 3) ----------
// Stance: attack = goes for the weakest foe to finish it; follow = hits what you last hit;
// protect = stays by you, hits whatever last hit you, draws more attacks, and puts its shields on you.
// A companion never attacks a monster you are trying to tame.
function petTurn(ch, b, u, rng) {
  ch = own(ch, u);
  const owner = ownerUnit(b, u);
  const pet = ch.pets.find(x => x.uid === u.uid);
  const stance = (pet && pet.stance) || 'follow';
  const foes = liveFoes(b);
  const pool = foes.filter(f => !f.quality); // quality is rolled on your first tame try
  const pickFrom = list => {
    if (stance === 'attack') return list.reduce((a, f) => (f.hp < a.hp ? f : a));
    if (stance === 'protect') return list.find(f => f.key === owner.lastHitBy) || list[0];
    return list.find(f => f.key === owner.lastTarget) || list[0];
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
  ch = own(ch, u);
  const player = ownerUnit(b, u);
  const frac = x => getHp(ch, x) / unitStats(ch, x).maxHp;
  let ok;
  switch (mv.kind) {
    case 'heal': ok = frac(u) < 0.5; break;
    case 'mend': ok = !player.left && frac(player) < 0.6; break;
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
      b.log.push(mv.kind === 'enrage' ? `${who} flies into a rage!` : `${who} uses ${mv.name}${to === player ? ' on ' + whom(player) : ''}.`); break;
    }
    case 'rally':
      for (const e of mv.effects) addEffect(ch, b, player, e);
      b.log.push(`${who} lets out a ${mv.name}! ${label(player)} ${verb(player, 'feel', 'feels')} inspired.`); break;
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

// Who a monster goes after. Solo: you (sometimes your companion). Group: the player
// who last hurt it half the time, otherwise any player still standing; companions
// (tanks and Protect stance more often) can draw the blow away from their owner.
function pickPlayer(ch, b, foe, rng) {
  const live = players(b).filter(u => alive(ch, u));
  // taunted: it must go after the player who taunted it (Warden Guard, Taunting Roar)
  if (foe.taunt && foe.taunt.until >= b.round) { const t = live.find(u => u.key === foe.taunt.key); if (t) return t; }
  if (live.length <= 1) return live[0] || players(b)[0];
  const ag = live.find(u => u.key === foe.aggro);
  if (ag && rng() < GROUP.aggroChance) return ag;
  return live[Math.floor(rng() * live.length)];
}

function foeTurn(ch, b, foe, rng) {
  // a wound-up blow lands now (the turn before, it warned you)
  const wind = foe.effects.find(e => e.id === 'windup');
  if (wind) {
    foe.effects = foe.effects.filter(e => e !== wind);
    b.log.push(`The ${foe.name} brings down its ${wind.move}!`);
    strike(ch, b, foe, pickPlayer(ch, b, foe, rng), { power: wind.power }, rng);
    return;
  }
  const player = pickPlayer(ch, b, foe, rng);
  for (const id of foe.moves || []) if (tryMove(ch, b, foe, id, rng, player)) return;
  const magic = foe.st.magic && rng() < 0.5;
  // basic attacks sometimes go at the companion (more often if it's a tank)
  const pet = petOf(b, player);
  let target = player;
  if (pet && alive(ch, pet)) {
    const pc = own(ch, pet);
    const role = MONSTERS[pet.id] && MONSTERS[pet.id].role;
    const owned = pc.pets.find(x => x.uid === pet.uid);
    const tc = (D.TAME.targetChance[role] ?? D.TAME.targetChance.default) + (owned && owned.stance === 'protect' ? D.TAME.protectDraw : 0);
    if (rng() < tc) target = pet;
  }
  const dmg = strike(ch, b, foe, target, { magic }, rng);
  if (dmg > 0 && foe.st.inflicts && target === player) tryInflict(ch, b, player, foe.st.inflicts, unitStats(ch, foe), rng);
}

// Monster moves (see bestiary.js MOVES). Returns true if the monster used its turn.
function tryMove(ch, b, foe, id, rng, player = pickPlayer(ch, b, foe, rng)) {
  const mv = B.MOVES[id];
  if (!mv || (foe.cds[id] || 0) > b.round) return false;
  const hurt = u => u.hp / u.maxHp;
  const once = () => foe.once.includes(id);
  let ok;
  switch (mv.kind) {
    case 'heal': ok = hurt(foe) < 0.5; break;
    case 'mend': ok = liveFoes(b).some(f => hurt(f) < 0.6); break;
    case 'shield': ok = !mv.effects.every(e => hasEffect(foe, e.id)); break;
    case 'enrage': ok = !once() && hurt(foe) < mv.below; break;
    // at most one call per fight (two for a boss), and helpers can't call more help
    case 'call': ok = !once() && b.round >= 2 && liveFoes(b).length < (b.maxFoes || MAX_FOES) && !!foe.zone && (b.calls || 0) < (foe.boss ? 2 : 1); break;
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
      const amt = Math.round(foe.maxHp * mv.pct * (foe.boss ? 0.5 : 1)); // bosses have huge HP pools
      foe.hp = Math.min(foe.maxHp, foe.hp + amt);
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
      for (let i = 0; i < mv.hits && getHp(ch, player) > 0; i++) strike(ch, b, foe, player, { power: mv.power }, rng);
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

// Copies each companion's fight HP back onto the saved companion.
function syncPet(ch, b) {
  let first = null;
  for (const u of b.allies.filter(x => x.kind === 'pet')) {
    const c = own(ch, u);
    const pet = c.pets.find(x => x.uid === u.uid);
    if (pet && !b.petSettled && !u.settled) pet.hp = u.hp;
    if (!first && (c === ch || !b.group)) first = { u, pet };
  }
  return first || { u: null, pet: null };
}

// After a fight a knocked-out companion is back on its feet at half HP.
function petAfterFight(ch, b, only) {
  syncPet(ch, b);
  for (const u of b.allies.filter(x => x.kind === 'pet' && (!only || x.owner === only.name))) {
    const c = own(ch, u), pet = c.pets.find(x => x.uid === u.uid);
    if (pet && pet.hp <= 0) pet.hp = Math.max(1, Math.round(u.maxHp * D.TAME.koRecover));
    u.settled = true;
  }
  if (!only) b.petSettled = true; // the fight is over: keep the saved HP as it is now
}

// Ends the fight if one side is down. Returns true when over.
function checkEnd(ch, b, rng) {
  for (const f of b.foes) {
    if (f.hp <= 0 && !f.down) { f.down = true; f.effects = []; b.defeated.push(f); b.log.push(`The ${f.name} falls.`); }
  }
  for (const u of b.allies) {
    if (u.kind === 'pet' && u.hp <= 0 && !u.down) { u.down = true; u.effects = []; b.log.push(`${u.name} is knocked out!`); }
    // group: a player at 0 HP is down but the fight goes on while anyone stands
    if (b.group && u.kind === 'player' && !u.left && !u.down && own(ch, u).hp <= 0) { u.down = true; u.effects = []; b.log.push(`${u.name} falls! The others fight on.`); }
  }
  syncPet(ch, b);
  if (b.group && !players(b).some(u => !u.left)) { b.over = true; b.result = 'fled'; b.turn = null; b.petSettled = true; return true; }
  if (!b.group) {
    if (ch.hp <= 0) { defeat(ch, b); return true; }
    if (!liveFoes(b).length) { win(ch, b, rng); return true; }
    return false;
  }
  const standing = players(b).filter(u => !u.left && own(ch, u).hp > 0);
  if (!standing.length) { groupDefeat(ch, b); return true; }
  if (!liveFoes(b).length) { groupWin(ch, b, rng); return true; }
  return false;
}

// ---------- party support ----------
// A monster taunted by `pu` goes after them until round `until` (group fights only).
function taunt(b, pu, foes, rounds) {
  if (!b.group) return;
  for (const f of foes) if (f.hp > 0) f.taunt = { key: pu.key, until: b.round + rounds };
}

// The teammate an action aims at (group fights), or null for yourself.
function allyTarget(ch, b, self, name) {
  if (!name || !b.group) return null;
  const u = players(b).find(x => x.name.toLowerCase() === String(name).toLowerCase());
  if (!u || u.left) throw new C.GameError(`${name} isn't in this fight.`);
  return u === self ? null : u;
}

// Wakes a fallen teammate with a share of their max HP.
function revive(b, u, pct, how) {
  const c = u.ch;
  c.hp = Math.max(1, Math.round(C.stats(c).hp * pct));
  u.down = false;
  b.log.push(`${how} ${u.name} is back on their feet with ${c.hp} HP!`);
}

// ---------- player actions ----------
// action: { type: 'attack' | 'skill' | 'item' | 'tame' | 'flee', skill?, item?, target? }
function act(ch, b, action, rng = Math.random) {
  const self = playerOf(b, ch);
  if (!self) throw new C.GameError("You're not in this fight.");
  if (b.over || self.left) throw new C.GameError('This fight is over.');
  if (b.group && ch.hp <= 0) throw new C.GameError("You're down. Your party fights on.");
  if (self.ai && !(action && action.byAi)) throw new C.GameError('The party AI plays your turns in this fight.');
  if (b.turn !== self.key) throw new C.GameError(b.group ? `It's ${(unitByKey(b, b.turn) || {}).name || 'someone else'}'s turn.` : "It's not your turn.");
  b.actor = self.key;
  const Me = label(self), me_ = whom(self), my = your(self), v = (y, t) => verb(self, y, t);
  const pick = () => {
    const live = liveFoes(b);
    const t = live.find(f => f.key === (action && action.target)) || live[0];
    if (t) { self.lastTarget = t.key; if (!b.group) b.lastTarget = t.key; }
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
      const ally = allyTarget(ch, b, self, action.ally);
      if (ally) {
        if (!(sk.target === 'self' && (sk.heal || sk.cleanse || sk.ally))) throw new C.GameError(`${sk.name} can't be cast on someone else.`);
        const down = ally.ch.hp <= 0;
        if (down && !sk.revive) throw new C.GameError(`${ally.name} has fallen. Only a revive can help now.`);
      }
      if (sk.once && self.used.includes(id)) throw new C.GameError(`${sk.name} can only be used once per fight.`);
      const blocked = D.skillBlock(id, b.round, self.readyAt);
      if (blocked) throw new C.GameError(blocked);
      const cost = C.mpCost(ch, id);
      if (ch.mp < cost) throw new C.GameError('Not enough MP.');
      const free = kit(ch).twist.freeSkill && rng() < kit(ch).twist.freeSkill;
      if (!free) ch.mp -= cost;
      if (sk.once) self.used.push(id);
      D.startCooldown(id, b.round, self.readyAt);
      b.log.push(`${Me} ${v('use', 'uses')} ${sk.name}!${free ? ' (Whimsy: no MP spent)' : ''}`);
      useSkill(ch, b, self, sk, pick, rng, ally);
      break;
    }
    case 'item': {
      const it = ITEMS[action.item];
      if (!it || it.type !== 'consumable') throw new C.GameError("You can't use that here.");
      if (it.treat) throw new C.GameError('Feed treats to your companion outside a fight.');
      if (it.elixir) throw new C.GameError('Drink elixirs before a fight, from your bag.');
      if (it.energy) throw new C.GameError('Drink energy potions after the fight, from your bag.');
      const ally = allyTarget(ch, b, self, action.ally);
      if (it.revive) {
        if (!ally) throw new C.GameError(b.group ? 'Pick a fallen friend to use it on.' : 'That only helps a fallen friend in a party fight.');
        if (ally.ch.hp > 0) throw new C.GameError(`${ally.name} is still standing.`);
        C.removeItem(ch, action.item, 1);
        revive(b, ally, it.revive, `${Me} ${v('rub', 'rubs')} ${it.name} on ${ally.name}.`);
        break;
      }
      if (ally) {
        if (!it.heal) throw new C.GameError("You can only share healing items.");
        if (ally.ch.hp <= 0) throw new C.GameError(`${ally.name} has fallen. Only a revive can help now.`);
        C.removeItem(ch, action.item, 1);
        const before = ally.ch.hp;
        ally.ch.hp = Math.min(C.stats(ally.ch).hp, ally.ch.hp + it.heal);
        b.log.push(`${Me} ${v('give', 'gives')} ${ally.name} a ${it.name}: +${ally.ch.hp - before} HP.`);
        break;
      }
      C.removeItem(ch, action.item, 1);
      const s = C.stats(ch);
      if (it.heal) { const before = ch.hp; ch.hp = Math.min(s.hp, ch.hp + it.heal); b.log.push(`${Me} ${v('drink', 'drinks')} a ${it.name} and ${v('recover', 'recovers')} ${ch.hp - before} HP.`); }
      if (it.mana) { const before = ch.mp; ch.mp = Math.min(s.mp, ch.mp + it.mana); b.log.push(`${Me} ${v('drink', 'drinks')} a ${it.name} and ${v('recover', 'recovers')} ${ch.mp - before} MP.`); }
      if (it.morsel) { const t = pick(); b.morsel = b.morsel || {}; b.morsel[t.key] = Math.max(b.morsel[t.key] || 0, it.morsel); b.log.push(`${Me} ${v('toss', 'tosses')} a ${it.name}. The ${t.name} gobbles it up. It ${tameHint(ch, b, t)}`); }
      // lures don't stack (Logan, 2026-12-19): only the best lure tossed at a monster counts
      if (it.tame) { const t = pick(); b.lure = b.lure || {}; b.lure[t.key] = Math.max(b.lure[t.key] || 0, it.tame); b.log.push(`${Me} ${v('toss', 'tosses')} a ${it.name}. The ${t.name} sniffs at it. It ${tameHint(ch, b, t)}`); }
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
        b.log.push(`The ${t.name} bows its head. It joins ${me_}! (${q.name}, Lv ${pet.level})` + (where === 'stable' ? ` ${my[0].toUpperCase() + my.slice(1)} hands are full, so it heads to the stable.` : ''));
        b.foes = b.foes.filter(f => f !== t);
        b.tamed = (b.tamed || 0) + 1;
      } else if (rng() < fleeChance(t)) {
        b.log.push(`The ${t.name} resists ${my} call and bolts into the wild!`);
        b.foes = b.foes.filter(f => f !== t);
        b.escaped = (b.escaped || 0) + 1;
      } else {
        b.log.push(`The ${t.name} resists ${my} call. It ${tameHint(ch, b, t)}`);
      }
      break;
    }
    case 'together': {
      // bond 10 combo, once per fight; what it does depends on the companion's role
      const u = petOf(b, self);
      const pet = u && alive(ch, u) && ch.pets.find(x => x.uid === u.uid);
      if (!pet) throw new C.GameError('You need your companion on its feet.');
      if ((pet.bond || 1) < D.TAME.bond.comboAt) throw new C.GameError(`Reach bond ${D.TAME.bond.comboAt} with ${pet.nickname} first.`);
      if (self.togetherUsed) throw new C.GameError('Once per fight.');
      self.togetherUsed = true; if (!b.group) b.togetherUsed = true;
      const role = (MONSTERS[pet.id] && MONSTERS[pet.id].role) || 'skirmisher';
      const t = pick();
      b.log.push(`${Me} and ${pet.nickname} move as one!`);
      if (role === 'support') {
        const before = ch.hp;
        ch.hp = Math.min(C.stats(ch).hp, ch.hp + Math.round(C.stats(ch).hp * 0.3));
        self.effects = self.effects.filter(e => !(EFFECTS[e.id] && EFFECTS[e.id].bad));
        b.log.push(`${pet.nickname} mends ${me_} for ${ch.hp - before} HP and clears ${my} ailments.`);
      } else if (role === 'tank') {
        addEffect(ch, b, self, { id: 'guard', turns: 2 }); addEffect(ch, b, self, { id: 'harden', turns: 2 });
        if (t) strike(ch, b, u, t, { power: 1.2 }, rng);
        b.log.push(`${pet.nickname} plants itself in front of ${me_}.`);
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
      // Wardens in a party: bracing also calls every monster onto you until your next turn
      if (b.group && ch.cls === 'warden' && !action.auto) {
        taunt(b, self, liveFoes(b), 1);
        b.log.push(`${Me} ${v('raise', 'raises')} a shield and ${v('call', 'calls')} the monsters on!`);
      } else b.log.push(`${Me} ${v('brace', 'braces')} ${you(self) ? 'yourself' : 'for the next blow'}.`);
      break;
    }
    case 'flee': {
      const s = unitStats(ch, self);
      if (liveFoes(b).some(f => f.boss)) { b.log.push("There's no escaping this one!"); break; }
      const fastest = Math.max(...liveFoes(b).map(f => unitStats(ch, f).spd));
      const p = Math.min(0.9, Math.max(0.1, 0.5 + (s.spd - fastest) * 0.05));
      if (rng() < p) {
        b.log.push(`${Me} ${v('slip', 'slips')} away into the reeds.`);
        // Logan, 2026-12-19: the whole party runs together; nobody is left behind
        if (b.group) {
          b.log.push('The party runs for it together.');
          for (const u of players(b).filter(x => !x.left)) { const c = own(ch, u); if (c.hp <= 0) getUp(b, u, c); leave(ch, b, u, 'fled'); }
          b.turn = null; checkEnd(ch, b, rng); return b;
        }
        b.over = true; b.result = 'fled'; b.turn = null; petAfterFight(ch, b); return b;
      }
      b.log.push(`${Me} can't get away!`);
      break;
    }
    default:
      throw new C.GameError('Unknown action.');
  }
  b.turn = null;
  if (checkEnd(ch, b, rng)) return b;
  if (!b.foes.length) { if (b.group) groupWin(ch, b, rng); else win(ch, b, rng); return b; } // last foe tamed
  return advance(ch, b, rng);
}

// Group: one player leaves the fight (fled or disconnected). Their companion goes with them.
// The rest fight on; nobody left standing means the fight is lost for those still in it.
function leave(ch, b, self, why = 'fled') {
  if (self.left) return;
  self.left = true; self.result = why;
  const c = own(ch, self);
  petAfterFight(c, b, c);
  for (const u of b.allies) if (u.owner === self.owner) u.left = true;
  b.queue = b.queue.filter(k => { const u = unitByKey(b, k); return u && !u.left; });
  if (why !== 'fled') b.log.push(`${self.name} has left the fight.`);
}

// ---------- the party AI (Logan, Dec 19) ----------
// Plays a party member's turn: picks the best move for the fight, not just an attack.
// Order: bring a fallen partner back, patch up a partner in danger, a Warden draws the
// monsters off a hurt partner, then the strongest skill or attack (same scoring the
// balance bots use), drinking a potion when low and bracing for a wound-up blow.
const hasE = (u, id) => u.effects.some(e => e.id === id);
function usableSkill(ch, b, self, id) {
  const sk = SKILLS[id];
  return !(C.mpCost(ch, id) > ch.mp || (sk.once && self.used.includes(id)) || D.skillBlock(id, b.round, self.readyAt || {}));
}
function bagItem(ch, test) {
  return Object.keys(ch.inventory || {}).filter(id => ch.inventory[id] > 0 && ITEMS[id] && ITEMS[id].type === 'consumable' && !ITEMS[id].treat && !ITEMS[id].elixir && !ITEMS[id].energy && test(ITEMS[id]))
    .sort((x, y) => (ITEMS[x].heal || ITEMS[x].revive || 0) - (ITEMS[y].heal || ITEMS[y].revive || 0));
}
function smartAction(ch, b, self) {
  const s = C.stats(ch);
  const hpFrac = ch.hp / s.hp;
  const live = liveFoes(b);
  const mates = players(b).filter(u => u !== self && !u.left);
  const fallen = mates.find(u => u.ch.hp <= 0);
  const known = C.skills(ch);
  // 1. a fallen partner: revive skill, then a revive item
  if (fallen) {
    const rev = known.find(id => SKILLS[id].revive && SKILLS[id].target === 'self' && usableSkill(ch, b, self, id));
    if (rev) return { type: 'skill', skill: rev, ally: fallen.name };
    const it = bagItem(ch, i => i.revive)[0];
    if (it) return { type: 'item', item: it, ally: fallen.name };
  }
  // 2. a partner in danger, while you're steady
  const hurtMate = mates.filter(u => u.ch.hp > 0).sort((x, y) => x.ch.hp / C.stats(x.ch).hp - y.ch.hp / C.stats(y.ch).hp)[0];
  const mateFrac = hurtMate ? hurtMate.ch.hp / C.stats(hurtMate.ch).hp : 1;
  if (hurtMate && mateFrac < 0.4 && hpFrac >= 0.5) {
    const hs = known.filter(id => SKILLS[id].heal && SKILLS[id].target === 'self' && usableSkill(ch, b, self, id))
      .sort((x, y) => SKILLS[y].heal.pct - SKILLS[x].heal.pct)[0];
    if (hs) return { type: 'skill', skill: hs, ally: hurtMate.name };
    const missing = C.stats(hurtMate.ch).hp - hurtMate.ch.hp;
    const it = bagItem(ch, i => i.heal).find(id => ITEMS[id].heal >= missing * 0.5) || bagItem(ch, i => i.heal).pop();
    if (it) return { type: 'item', item: it, ally: hurtMate.name };
  }
  // 3. a Warden pulls the monsters off a hurt partner
  if (ch.cls === 'warden' && hurtMate && mateFrac < 0.5 && hpFrac > 0.6 && live.some(f => !(f.taunt && f.taunt.key === self.key && f.taunt.until >= b.round))) return { type: 'guard' };
  // 4. the best move for yourself
  const target = live.reduce((a, f) => (f.hp < a.hp ? f : a), live[0]);
  if (!target) return { type: 'guard' };
  const pet = petOf(b, self);
  let best = { type: 'attack', target: target.key }, bestVal = s.atk;
  const foesHp = live.reduce((a, f) => a + f.hp, 0);
  for (const id of known) {
    const sk = SKILLS[id];
    if (!usableSkill(ch, b, self, id) || sk.revive && !sk.power && !sk.heal) continue;
    const cost = C.mpCost(ch, id);
    const atk = sk.magic ? s.matk : s.atk;
    let v = 0;
    if (sk.power) {
      const n = sk.target === 'allFoes' ? live.length : sk.target === 'chain' || sk.target === 'randomFoes' ? Math.min(live.length, sk.hits) : 1;
      const hits = sk.target === 'allFoes' || sk.target === 'foe' ? sk.hits || 1 : sk.target === 'randomFoes' ? sk.hits / Math.max(1, n) : 1;
      let p = sk.power * hits * n;
      if (sk.spendResolve) p += sk.spendResolve * self.resolve;
      if (sk.spendCombo) p += sk.spendCombo * self.combo;
      if (sk.lowHpBonus && target.hp < target.maxHp * 0.3) p *= 1 + sk.lowHpBonus;
      if (sk.markedBonus && hasE(target, 'mark')) p *= 1 + sk.markedBonus;
      if (sk.vsEffect && hasE(target, sk.vsEffect.id)) p *= 1 + sk.vsEffect.bonus;
      if (sk.critBonus || sk.sureCrit) p *= 1.2;
      v += atk * p;
    }
    for (const key of ['burn', 'poison', 'bleed']) {
      const flag = 'consume' + key[0].toUpperCase() + key.slice(1);
      if (sk[flag]) v += live.reduce((a, f) => { const e = f.effects.find(x => x.id === key); return a + (e ? (e.power || 1) * e.turns * 2 : 0); }, 0);
    }
    for (const e of [sk.effect, ...(sk.effects || [])].filter(Boolean)) {
      const tg = sk.target === 'allFoes' ? live : [target];
      const fresh = tg.filter(t => !hasE(t, e.id)).length;
      if (!fresh) continue;
      const val = { stun: 0.8, freeze: 1.6, slow: 0.3, weaken: 0.6, daze: 0.5, mark: 0.9, sunder: 0.8, exposed: 0.3, bleed: 0.35 * e.turns, burn: 0.3 * e.turns, poison: 0.3 * e.turns }[e.id] || 0.3;
      v += atk * val * fresh * (e.chance ?? 1);
    }
    if (sk.heal) { const amt = s.hp * sk.heal.pct + C.effective(s.spi) * sk.heal.spi; v += hpFrac < 0.35 ? amt * 3 : hpFrac < 0.55 ? amt * 1.2 : hpFrac < 0.75 ? amt * 0.3 : 0; }
    if (sk.drain && sk.power) v += atk * sk.power * sk.drain * (hpFrac < 0.7 ? 1.5 : 0.3);
    for (const e of [sk.self, ...(sk.selfs || [])].filter(Boolean)) {
      if (hasE(self, e.id) && e.id !== 'guard') continue;
      const off = { fury: 1.0, inspired: 0.7, focus: 0.6, empower: 0.5, surecrit: 0.5, overclock: 0.6, lifesteal: hpFrac < 0.8 ? 0.8 : 0.4, bond: pet ? 0.6 : 0 }[e.id];
      const offBase = e.id === 'bond' && pet ? unitStats(ch, pet).atk : atk;
      const def = { harden: 0.5, ward: 0.6, evade: 0.5, guard: 0.3, regen: 0.4, snare: 0.4, thorns: 0.4 }[e.id];
      const emergency = { unbreakable: 1, lifeward: 1 }[e.id];
      if (off) v += offBase * off * (foesHp > atk * 3 ? 1 : 0.2);
      if (def) v += atk * def * (hpFrac < 0.8 ? 1 : 0.3);
      if (emergency) v += hpFrac < 0.35 ? atk * 2.5 : 0;
    }
    const petAtk = pet && alive(ch, pet) ? unitStats(ch, pet).atk : 0;
    if (sk.summon) v += Math.max(atk, C.spiritAtk(s, ch.level)) * 0.8 * sk.summon.turns;
    if (sk.petStrikes && petAtk) v += petAtk * 0.9 * sk.petStrikes;
    if (sk.petAll && petAtk) v += petAtk * 0.8 * sk.petAll * live.length;
    if (sk.cleanse) v += self.effects.filter(e => EFFECTS[e.id].bad).length * atk * 0.4;
    v -= cost * (ch.mp - cost < s.mp * 0.2 ? 1.2 : 0.4); // keep some MP back for heals
    if (v > bestVal) { bestVal = v; best = { type: 'skill', skill: id, target: target.key }; }
  }
  if (hpFrac < 0.3 && best.type === 'attack') { const it = bagItem(ch, i => i.heal).pop(); if (it) return { type: 'item', item: it }; }
  const winding = live.some(f => hasE(f, 'windup'));
  if (winding && !hasE(self, 'guard') && !(best.type === 'skill' && SKILLS[best.skill].heal) && (hpFrac < 0.75 || live.some(f => f.boss))) return { type: 'guard' };
  return best;
}
function aiTurn(b, u, rng) {
  const ch = u.ch;
  let a;
  try { a = smartAction(ch, b, u); } catch (e) { a = { type: 'guard' }; }
  try { return act(ch, b, { ...a, byAi: true }, rng); } catch (e) {
    if (!(e instanceof C.GameError)) throw e;
    return act(ch, b, { type: 'guard', byAi: true }, rng);
  }
}

// Group: a player whose turn timer ran out braces automatically so the fight keeps moving.
function autoAct(b, rng = Math.random) {
  if (b.over || !b.turn) return b;
  const pu = unitByKey(b, b.turn);
  if (!pu || pu.kind !== 'player') return b;
  b.log.push(`${pu.name} hesitates...`);
  return act(pu.ch, b, { type: 'guard', auto: true }, rng);
}

// Group: drop a player from the fight (e.g. they signed out). Runs the fight on if it was their turn.
function dropPlayer(ch, b, rng = Math.random) {
  const pu = playerOf(b, ch);
  if (!pu || pu.left || b.over) return b;
  const wasTurn = b.turn === pu.key;
  leave(ch, b, pu, 'left');
  if (wasTurn) b.turn = null;
  const next = players(b).find(u => !u.left) || pu;
  if (checkEnd(next.ch, b, rng)) return b;
  if (!b.turn) advance(next.ch, b, rng);
  return b;
}

function useSkill(ch, b, self, sk, pick, rng, ally = null) {
  const s = C.stats(ch);
  const k = kit(ch);
  if (sk.hpCost) { ch.hp = Math.max(1, ch.hp - Math.round(s.hp * sk.hpCost)); }
  // party support: heals, cleanses and protective effects can land on a teammate instead
  const to = ally || self, tc = own(ch, to);
  if (ally && sk.revive && tc.hp <= 0) { revive(b, ally, sk.revive, `${label(self)}'s ${sk.name}:`); return; }
  if (sk.cleanse) {
    const bad = to.effects.filter(e => EFFECTS[e.id].bad).slice(0, sk.cleanse);
    if (bad.length) { to.effects = to.effects.filter(e => !bad.includes(e)); b.log.push(`${label(to)} ${verb(to, 'shake', 'shakes')} off ${bad.map(e => EFFECTS[e.id].name.toLowerCase()).join(', ')}.`); }
  }
  // heal size: a share of the target's max HP plus the caster's Spirit
  if (sk.heal) heal(tc, b, Math.round(C.stats(tc).hp * sk.heal.pct + C.effective(s.spi) * sk.heal.spi), ally ? `${self.name}'s ${sk.name}` : undefined);
  for (const e of [sk.self, ...(sk.selfs || [])].filter(Boolean)) {
    if (addEffect(tc, b, to, e, unitStats(ch, self))) b.log.push(`${label(to)} ${verb(to, 'are', 'is')} ${EFFECTS[e.id].name.toLowerCase()}.`);
  }
  if (sk.summon) {
    b.allies = b.allies.filter(u => !(u.kind === 'spirit' && u.owner === self.owner));
    b.allies.push(bindOwner({ key: b.group ? 'spirit:' + self.owner : 'spirit', kind: 'spirit', owner: self.owner,
      name: b.group ? `${self.name}'s spirit beast` : 'The spirit beast', effects: [], turnsLeft: sk.summon.turns }, ch));
    b.log.push(`A spirit beast answers ${your(self)} call!`);
  }
  if (sk.target === 'self') { chargeTick(ch, b, self); return; }

  // Automaton Charge: every Nth skill is stronger.
  let extra = 1;
  if (k.twist.chargeEvery) {
    self.charge += 1;
    if (self.charge >= k.twist.chargeEvery) { self.charge = 0; extra *= 1 + k.twist.chargeBonus; b.log.push('Fully charged!'); }
  }
  if (sk.spendResolve) { extra *= 1 + (sk.spendResolve * self.resolve) / sk.power; if (self.resolve) b.log.push(`${label(self)} ${verb(self, 'pour', 'pours')} ${self.resolve} Resolve into the blow.`); self.resolve = 0; }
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
  if (sk.taunt) { taunt(b, self, targets, sk.taunt); if (b.group) b.log.push(`The monsters turn on ${whom(self)}!`); }
  if (sk.fillCombo) self.combo = MAX_COMBO;
  if (sk.mpDrain) { const before = ch.mp; ch.mp = Math.min(s.mp, ch.mp + sk.mpDrain); if (ch.mp > before) b.log.push(`${label(self)} ${verb(self, 'drain', 'drains')} ${ch.mp - before} MP.`); }
  if (sk.drain && dealt > 0) heal(ch, b, Math.round(dealt * sk.drain), 'Drain');
  if (k.twist.skillDrain && dealt > 0) heal(ch, b, Math.round(dealt * k.twist.skillDrain), 'Hunger');

  const mine = petOf(b, self);
  const pet = mine && alive(ch, mine) ? mine : null;
  if (sk.petStrikes || sk.petAll) {
    if (!pet) b.log.push(mine ? `${Your(self)} companion is knocked out!` : `${label(self)} ${verb(self, 'have', 'has')} no companion along!`);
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
  const pu = playerOf(b, ch); // clan Stable bonus: this player's own
  p += (b.tameBonus[t.key] || 0) + ((b.lure && b.lure[t.key]) || 0) + ((b.morsel && b.morsel[t.key]) || 0) + ((cls && cls.tameBonus) || 0) + C.stats(ch).tameBonus + ((pu && pu.clanTame) || 0);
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
  b.log.push(`You collapse. You wake at ${REST_SPOTS[ch.restSpot].name}, short ${gold} gold and ${xp} XP.${ch.bank ? ' Your gold in the bank is safe.' : ''}`);
  b.over = true; b.result = 'defeat'; b.turn = null;
}

function win(ch, b, rng) {
  b.over = true; b.turn = null;
  b.result = b.defeated.length ? 'victory' : b.tamed ? 'tamed' : 'escaped';
  petAfterFight(ch, b);
  const rewards = b.defeated.map(f => f.reward).filter(Boolean);
  if (!rewards.length) return;
  const r = award(ch, b, rewards, rng, 1, line => b.log.push(line));
  b.loot = r.loot;
}

// Gives one player their part of the rewards. share = 1 solo; in a group each player gets
// an even split of a pool that grows a little per extra player. Loot is personal: everyone
// rolls their own drops (at share odds), sure drops and boss gear go to every player.
function award(ch, b, rewards, rng, share, say, totals, xpShare = share) {
  let gold = 0, xp = 0;
  const loot = [];
  const dropMult = C.stats(ch).dropMult;
  rewards.forEach((r, i) => {
    gold += totals ? totals.gold[i] : r.gold[0] + Math.floor(rng() * (r.gold[1] - r.gold[0] + 1));
    xp += r.xp;
    for (const [item, chance] of r.drops) if ((chance >= 1 || rng() < Math.min(0.95, chance * dropMult * share)) && C.addItem(ch, item, 1)) loot.push(item);
    if (r.gear) {
      const boss = r.gear.rank === 'boss';
      const rolls = boss ? 2 : 1; // bosses: one sure piece, a second at the normal-boss odds below
      for (let k = 0; k < rolls; k++) {
        if (!boss && share < 1 && rng() >= share) continue;
        const id = k === 0 ? G.roll(r.gear.level, r.gear.rank, ch.cls, dropMult, rng) : (rng() < 0.35 ? G.roll(r.gear.level, 'boss', ch.cls, dropMult, rng) : null);
        if (id && C.addItem(ch, id, 1)) loot.push(id);
      }
      const scroll = require('./scrolls').roll(r.gear.rank, r.gear.level, rng);
      if (scroll && C.addItem(ch, scroll, 1)) loot.push(scroll);
      if (r.gear.boss) for (const mw of require('./masterwork').rollScrolls(r.gear.boss, rng)) if (C.addItem(ch, mw, 1)) loot.push(mw);
    }
  });
  const ex = require('./brew').elixirMods(ch, ITEMS) || {};
  gold = Math.round(gold * share * (1 + (ex.goldMult || 0)));
  xp = Math.round(xp * xpShare * (kit(ch).passive.xpMult || 1) * (1 + (ex.xpMult || 0)));
  ch.gold += gold;
  ch.wins += rewards.length;
  const lootText = loot.map(id => ITEMS[id].rarity && ITEMS[id].stats ? `${ITEMS[id].name} (${G.RARITY[ITEMS[id].rarity].name})` : ITEMS[id].name).join(', ');
  say(`Victory! +${xp} XP, +${gold} gold.`);
  if (loot.length) say(`Found: ${lootText}.`);
  for (const line of C.gainXp(ch, xp)) say(line);
  // the companion that fought with you (even if knocked out) earns a share
  const u = b.allies.find(x => x.kind === 'pet' && own(ch, x) === ch);
  const pet = u && ch.pets.find(x => x.uid === u.uid);
  if (pet) {
    for (const line of C.petGainXp(ch, pet, Math.round(xp * D.TAME.petXpShare))) say(line);
    const tough = b.defeated.some(f => f.rank === 'elite' || f.boss);
    for (const line of C.addBond(ch, pet, tough ? D.TAME.bond.toughWin : D.TAME.bond.win)) say(line);
    // Breeders earn job XP for raising companions in the field
    const BR = require('./breeder');
    if (BR.isBreeder(ch)) {
      const care = BR.BREEDER.xp.fightWin(pet.level || 1) * (tough ? BR.BREEDER.xp.toughMult : 1);
      say(`+${care} Breeder XP for raising ${pet.nickname}.`);
      for (const line of C.gainJobXp(ch, care)) say(line);
    }
  }
  return { gold, xp, loot, lootText };
}

// A fallen player gets back up with a little HP (5% of max) once the fight ends in a win or a party flight.
function getUp(b, u, c) { c.hp = Math.max(1, Math.floor(C.stats(c).hp * GROUP.getUpAt)); b.log.push(`${u.name} gets back up.`); }

// Group: every player still in the fight shares the win, even those who fell (they get up
// with 5% HP). Each sees their own rewards; the shared log gets a one-line summary per player.
function groupWin(ch, b, rng) {
  b.over = true; b.turn = null;
  b.result = b.defeated.length ? 'victory' : b.tamed ? 'tamed' : 'escaped';
  petAfterFight(ch, b);
  const team = players(b).filter(u => !u.left);
  for (const u of team) if (own(ch, u).hp <= 0) getUp(b, u, own(ch, u));
  const rewards = b.defeated.map(f => f.reward).filter(Boolean);
  if (!rewards.length) return;
  const n = team.length;
  const pool = 1 + GROUP.rewardBonusPerExtra * (n - 1);
  const share = pool / n;
  // XP is split by level (Logan, 2026-12-19): a high-level player takes the bigger part,
  // so they can't carry a beginner up fast. Gold and loot odds stay even.
  const levels = team.reduce((a, u) => a + own(ch, u).level, 0);
  const totals = { gold: rewards.map(r => r.gold[0] + Math.floor(rng() * (r.gold[1] - r.gold[0] + 1))) };
  b.notes = b.notes || {};
  b.loot = [];
  for (const u of team) {
    const c = own(ch, u);
    const notes = (b.notes[c.name] = b.notes[c.name] || []);
    u.xpShare = pool * c.level / levels; // clan bonuses scale with it
    const r = award(c, b, rewards, rng, share, line => notes.push(line), totals, u.xpShare);
    b.log.push(`${c.name}: +${r.xp} XP, +${r.gold} gold${r.loot.length ? `, found ${r.lootText}` : ''}.`);
    u.loot = r.loot;
  }
}

// Group: everyone still in the fight is down. Each pays the normal defeat cost.
function groupDefeat(ch, b) {
  syncPet(ch, b);
  b.petSettled = true;
  b.notes = b.notes || {};
  for (const u of players(b).filter(x => !x.left)) {
    const c = own(ch, u);
    const gold = Math.floor(c.gold * DEFEAT.goldLoss);
    c.gold -= gold;
    const xp = C.loseXp(c, DEFEAT.xpLoss);
    c.zone = null;
    C.rest(c);
    (b.notes[c.name] = b.notes[c.name] || []).push(`You wake at ${REST_SPOTS[c.restSpot].name}, short ${gold} gold and ${xp} XP.`);
  }
  b.log.push('The whole party has fallen.');
  b.over = true; b.result = 'defeat'; b.turn = null;
}

// What the client sees: units with HP, effects and the upcoming turn order.
// Group fights add the party (every player's HP and MP) and whose turn it is.
function view(ch, b) {
  if (!b) return null;
  const fx = u => u.effects.map(e => ({ id: e.id, name: EFFECTS[e.id].name, turns: e.turns, bad: !!EFFECTS[e.id].bad }));
  const self = playerOf(b, ch) || b.allies[0];
  const over = b.over || !!self.left;
  const mine = petOf(b, self);
  const notes = (b.notes && b.notes[ch.name]) || [];
  const turnUnit = b.turn && unitByKey(b, b.turn);
  const out = {
    zone: b.zone, place: b.place || null, round: b.round, over, result: self.left ? self.result : b.result,
    log: b.log.slice(-40).concat(over ? notes : []),
    yourTurn: !over && b.turn === self.key,
    me: { effects: fx(self), resolve: self.resolve, combo: self.combo, charge: self.charge },
    used: self.used || b.used || [],
    readyAt: self.readyAt || b.readyAt || {},
    pet: mine ? { name: mine.name, hp: Math.max(0, mine.hp), maxHp: mine.maxHp, down: mine.hp <= 0,
      together: !self.togetherUsed && !b.togetherUsed && ((ch.pets.find(x => x.uid === mine.uid) || {}).bond || 1) >= D.TAME.bond.comboAt } : null,
    spirit: b.allies.some(u => u.kind === 'spirit' && u.owner === self.owner && u.turnsLeft > 0),
    foes: b.foes.map(f => ({ key: f.key, name: f.name, level: f.level, hp: f.hp, maxHp: f.maxHp, boss: f.boss, rank: f.rank, effects: fx(f) })),
    next: b.queue.map(k => unitByKey(b, k)).filter(u => u && alive(ch, u)).map(u => (u === self ? 'You' : u.name)),
  };
  if (b.group) {
    out.group = true;
    out.aiPlays = !!self.ai; // the party AI plays this player's turns
    out.turnOf = turnUnit && !over ? (turnUnit === self ? 'You' : turnUnit.name) : null;
    out.party = players(b).map(u => {
      const c = own(ch, u), st = C.stats(c), pet = petOf(b, u);
      return { name: u.name, you: u === self, level: c.level, hp: Math.max(0, c.hp), maxHp: st.hp, mp: c.mp, maxMp: st.mp,
        down: c.hp <= 0, left: !!u.left, turn: b.turn === u.key, ai: !!u.ai, effects: fx(u),
        pet: pet ? { name: pet.name, hp: Math.max(0, pet.hp), maxHp: pet.maxHp, down: pet.hp <= 0 } : null };
    });
  }
  return out;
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

// A map-tile monster met by a party: just the one, like solo (a boss scales to the party).
function startGroupEncounter(chars, monsterId, level, placeName, rng = Math.random, opts = {}) {
  if (!B.MONSTER_DEFS[monsterId] || chars.some(c => c.hp <= 0)) return null;
  const home = Object.keys(B.ZONE_DEFS).find(z => B.ZONE_DEFS[z].monsters.some(([id]) => id === monsterId) || B.ZONE_DEFS[z].boss === monsterId) || null;
  level = Math.max(1, Math.min(100, Math.round(level || (MONSTERS[monsterId] || {}).level || 1)));
  const boss = !!B.MONSTER_DEFS[monsterId].boss;
  const count = 1; // Logan, Dec 19: the same single monster as solo (a boss scales to the party instead)
  const units = [];
  for (let i = 0; i < count; i++) units.push(foeUnit({ ...B.monsterAt(monsterId, level, boss ? 'boss' : 'normal', count, home), zone: home }, 'f' + i));
  const b = startGroupBattle(chars, home, rng, { units, ai: opts.ai });
  b.place = placeName || null;
  b.log.unshift(`${count > 1 ? `${count} wild ${units[0].name.replace(/ [A-D]$/, '')}s` : `A wild ${units[0].name}`} (Lv ${level}) jump${count > 1 ? '' : 's'} out${placeName ? ` in ${placeName}` : ''}!`);
  return b;
}

// Is the fight over for this player? (In a group fight you can flee while the others fight on.)
function doneFor(ch, b) { if (!b || b.over) return true; const u = playerOf(b, ch); return !u || !!u.left; }
function isTurn(ch, b) { const u = b && playerOf(b, ch); return !!(u && b.turn === u.key); }
function leftFight(ch, b) { const u = b && playerOf(b, ch); return !!(u && u.left); }

module.exports = { __petTurn: petTurn, smartAction, startEncounter, startBattle, startGroupBattle, startGroupEncounter, autoAct, dropPlayer, doneFor, leftFight, isTurn, GROUP, act, tameChance, fleeChance, rollQuality, pickWeighted, view, unitStats, foeUnit, MAX_RESOLVE, MAX_COMBO };
