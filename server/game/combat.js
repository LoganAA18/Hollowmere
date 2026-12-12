// Turn-based combat v2. The server holds the battle so clients can't cheat.
// `rng` is injectable for tests.
//
// A battle has two sides. allies: the player (and later, party members) plus
// their companion. foes: one or more monsters. Each round everyone acts once,
// fastest first. The fight pauses whenever it's the player's turn.
const { MONSTERS, ZONES, CLASSES, ITEMS, RACES, DEFEAT, REST_SPOTS, SKILLS, EFFECTS, STAT_RULES } = require('./data');
const C = require('./character');

const MAX_FOES = 4;

function pickWeighted(list, rng) {
  const total = list.reduce((a, [, w]) => a + w, 0);
  let roll = rng() * total;
  for (const [id, w] of list) { roll -= w; if (roll < 0) return id; }
  return list[list.length - 1][0];
}

// ---------- building a fight ----------
function monsterUnit(id, key) {
  const m = MONSTERS[id];
  return { key, kind: 'foe', id, name: m.name, level: m.level, hp: m.hp, maxHp: m.hp, boss: !!m.boss, effects: [] };
}

// Gives same-named foes letters: "Sludgepup A", "Sludgepup B".
function nameFoes(foes) {
  const count = {};
  for (const f of foes) count[f.name] = (count[f.name] || 0) + 1;
  const seen = {};
  for (const f of foes) if (count[f.name] > 1) { seen[f.name] = (seen[f.name] || 0) + 1; f.name += ' ' + 'ABCD'[seen[f.name] - 1]; }
}

function startBattle(ch, zoneId, rng = Math.random, { foes: forced } = {}) {
  const zone = ZONES[zoneId];
  if (!zone) throw new C.GameError('Unknown place.');
  if (ch.level < zone.minLevel) throw new C.GameError(`You need level ${zone.minLevel} to go there.`);
  if (ch.hp <= 0) throw new C.GameError('You are too hurt to fight. Rest in town first.');
  let ids = forced;
  if (!ids) {
    const first = pickWeighted(zone.monsters, rng);
    ids = [first];
    if (!MONSTERS[first].boss) {
      const size = Math.min(MAX_FOES, pickWeighted(zone.groupSize || [[1, 1]], rng));
      const pool = zone.monsters.filter(([id]) => !MONSTERS[id].boss);
      while (ids.length < size) ids.push(pickWeighted(pool, rng));
    }
  }
  const foes = ids.map((id, i) => monsterUnit(id, 'f' + i));
  nameFoes(foes);
  const allies = [{ key: 'p:' + ch.name, kind: 'player', name: ch.name, effects: [] }];
  const pet = activePet(ch);
  if (pet) allies.push({ key: 'pet', kind: 'pet', name: pet.nickname, id: pet.id, effects: [] });
  const b = {
    zone: zoneId, round: 0, queue: [], turn: null,
    allies, foes,
    tameBonus: {},       // per foe key
    defeated: [],        // monster ids beaten, for rewards
    over: false, result: null,
    log: [foes.length === 1
      ? `A ${foes[0].name} (Lv ${foes[0].level}) emerges from the ${zone.name}!`
      : `${foes.length} creatures emerge from the ${zone.name}: ${foes.map(f => f.name).join(', ')}!`],
  };
  advance(ch, b, rng);
  return b;
}

function activePet(ch) {
  return ch.activePet ? ch.pets.find(p => p.uid === ch.activePet) : null;
}

// ---------- stats for any unit ----------
function hasEffect(u, id) { return u.effects.some(e => e.id === id); }

function unitStats(ch, u) {
  let s;
  if (u.kind === 'player') {
    const p = C.stats(ch);
    s = { atk: p.atk, matk: p.matk, def: p.def, mdef: p.mdef, spd: p.spd, dodge: p.dodge, crit: p.crit, maxHp: p.hp };
  } else if (u.kind === 'pet') {
    const m = MONSTERS[u.id];
    const grow = 1 + 0.08 * (ch.level - 1);
    s = { atk: m.str * 0.6 * grow, matk: m.str * 0.6 * grow, def: m.def, mdef: m.def, spd: m.agi * grow, dodge: 0, crit: 0.05, maxHp: 1 };
  } else {
    const m = MONSTERS[u.id];
    s = { atk: m.str, matk: m.str, def: m.def, mdef: m.mdef ?? Math.round(m.def * 0.6), spd: m.agi,
      dodge: Math.min(0.15, m.agi * 0.005), crit: 0.05, maxHp: u.maxHp };
  }
  if (hasEffect(u, 'slow')) s.spd *= 0.6;
  if (hasEffect(u, 'harden')) { s.def *= 1.5; s.mdef *= 1.5; }
  if (hasEffect(u, 'evade')) s.dodge = Math.min(0.6, s.dodge + 0.25);
  return s;
}

const getHp = (ch, u) => (u.kind === 'player' ? ch.hp : u.hp);
function setHp(ch, u, v) {
  if (u.kind === 'player') ch.hp = Math.max(0, Math.min(C.stats(ch).hp, v));
  else if (u.kind === 'foe') u.hp = Math.max(0, Math.min(u.maxHp, v));
}
const alive = (ch, u) => u.kind === 'pet' || getHp(ch, u) > 0;
const liveFoes = b => b.foes.filter(f => f.hp > 0);
const label = u => (u.kind === 'player' ? 'You' : u.kind === 'pet' ? u.name : `The ${u.name}`);

function damage(atk, def, power, rng) {
  const base = atk * power - def * 0.5;
  const spread = 0.85 + rng() * 0.3;
  return Math.max(1, Math.round(base * spread));
}

// ---------- effects ----------
function addEffect(target, eff, source) {
  const old = target.effects.find(e => e.id === eff.id);
  const entry = { id: eff.id, turns: eff.turns };
  if (eff.id === 'bleed') entry.power = Math.max(1, Math.round(source.atk * 0.35));
  if (eff.id === 'regen') entry.pct = eff.pct || 0.06;
  if (old) Object.assign(old, entry); // re-applying refreshes it
  else target.effects.push(entry);
}

// Runs at the start of a unit's turn. Returns false if the unit can't act.
function tickEffects(ch, b, u) {
  const s = unitStats(ch, u);
  let canAct = true;
  for (const e of u.effects) {
    if (e.id === 'poison' && u.kind !== 'pet') {
      const d = Math.max(1, Math.round(s.maxHp * 0.06));
      setHp(ch, u, getHp(ch, u) - d);
      b.log.push(`${label(u)} ${u.kind === 'player' ? 'take' : 'takes'} ${d} poison damage.`);
    }
    if (e.id === 'bleed' && u.kind !== 'pet') {
      setHp(ch, u, getHp(ch, u) - e.power);
      b.log.push(`${label(u)} ${u.kind === 'player' ? 'bleed' : 'bleeds'} for ${e.power}.`);
    }
    if (e.id === 'regen' && u.kind !== 'pet') {
      const hpl = Math.max(1, Math.round(s.maxHp * e.pct));
      const before = getHp(ch, u);
      setHp(ch, u, before + hpl);
      if (getHp(ch, u) > before) b.log.push(`${label(u)} ${u.kind === 'player' ? 'mend' : 'mends'} ${getHp(ch, u) - before} HP.`);
    }
    if (e.id === 'stun') { canAct = false; b.log.push(`${label(u)} ${u.kind === 'player' ? 'are' : 'is'} stunned and can't move!`); }
  }
  // count down; guard lasts until it absorbs a hit or runs out
  for (const e of u.effects) e.turns -= 1;
  u.effects = u.effects.filter(e => e.turns > 0);
  return canAct && alive(ch, u);
}

// ---------- one attack ----------
// Returns damage dealt (0 on a dodge).
function strike(ch, b, attacker, target, { power = 1, magic = false, critBonus = 0, rng }) {
  const a = unitStats(ch, attacker), t = unitStats(ch, target);
  if (rng() < t.dodge) {
    b.log.push(target.kind === 'player' ? `You dodge ${label(attacker).toLowerCase()}'s attack!` : `${label(target)} dodges!`);
    return 0;
  }
  let dmg = damage(magic ? a.matk : a.atk, magic ? 0 : t.def, power, rng);
  if (magic) dmg = Math.max(1, Math.round(dmg - t.mdef * 0.3));
  const crit = rng() < Math.min(STAT_RULES.maxCrit + critBonus, a.crit + critBonus);
  if (crit) dmg = Math.round(dmg * 1.5);
  const g = target.effects.find(e => e.id === 'guard');
  if (g) { dmg = Math.max(1, Math.floor(dmg / 2)); target.effects = target.effects.filter(e => e !== g); }
  setHp(ch, target, getHp(ch, target) - dmg);
  const who = label(attacker), whom = target.kind === 'player' ? 'you' : `the ${target.name}`;
  b.log.push(`${crit ? 'Critical! ' : ''}${who} ${attacker.kind === 'player' ? 'hit' : 'hits'} ${whom} for ${dmg}${g ? ' (guarded)' : ''}.`);
  return dmg;
}

function tryInflict(b, target, eff, source, rng) {
  if (!eff || rng() >= (eff.chance ?? 1)) return;
  addEffect(target, eff, source);
  const verb = { poison: 'is poisoned', bleed: 'starts bleeding', stun: 'is stunned', slow: 'is slowed' }[eff.id] || `is ${EFFECTS[eff.id].name.toLowerCase()}`;
  b.log.push(target.kind === 'player' ? `You are ${EFFECTS[eff.id].name.toLowerCase()}!` : `The ${target.name} ${verb}!`);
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
  while (!b.over && guard++ < 200) {
    if (!b.queue.length) newRound(ch, b, rng);
    const u = unitByKey(b, b.queue.shift());
    if (!u || !alive(ch, u)) continue;
    const canAct = tickEffects(ch, b, u);
    if (checkEnd(ch, b, rng)) return b;
    if (!canAct) continue;
    if (u.kind === 'player') { b.turn = u.key; return b; }
    if (u.kind === 'pet') petTurn(ch, b, u, rng);
    else foeTurn(ch, b, u, rng);
    if (checkEnd(ch, b, rng)) return b;
  }
  return b;
}

function petTurn(ch, b, pet, rng) {
  const targets = liveFoes(b);
  if (!targets.length) return;
  const t = targets[Math.floor(rng() * targets.length)];
  strike(ch, b, pet, t, { rng });
}

function foeTurn(ch, b, foe, rng) {
  const m = MONSTERS[foe.id];
  const player = b.allies[0];
  const magic = !!m.magic && rng() < 0.5;
  const dmg = strike(ch, b, foe, player, { magic, rng });
  if (dmg > 0 && m.inflicts) tryInflict(b, player, m.inflicts, unitStats(ch, foe), rng);
}

// Ends the fight if one side is down. Returns true when over.
function checkEnd(ch, b, rng) {
  for (const f of b.foes) {
    if (f.hp <= 0 && !f.down) { f.down = true; f.effects = []; b.defeated.push(f.id); b.log.push(`The ${f.name} falls.`); }
  }
  if (ch.hp <= 0) { defeat(ch, b); return true; }
  if (!liveFoes(b).length) { win(ch, b, rng); return true; }
  return false;
}

// ---------- player actions ----------
// action: { type: 'attack' | 'skill' | 'item' | 'tame' | 'flee', skill?, item?, target? }
function act(ch, b, action, rng = Math.random) {
  if (b.over) throw new C.GameError('This fight is over.');
  const me = b.allies.find(u => u.kind === 'player');
  if (b.turn !== me.key) throw new C.GameError("It's not your turn.");
  const pick = () => {
    const live = liveFoes(b);
    return live.find(f => f.key === (action && action.target)) || live[0];
  };

  switch (action && action.type) {
    case 'attack':
      strike(ch, b, me, pick(), { rng });
      break;
    case 'skill': {
      const id = action.skill;
      if (!C.skills(ch).includes(id)) throw new C.GameError("You don't know that skill yet.");
      const sk = SKILLS[id];
      if (ch.mp < sk.mp) throw new C.GameError('Not enough MP.');
      ch.mp -= sk.mp;
      b.log.push(`You use ${sk.name}!`);
      useSkill(ch, b, me, sk, pick, rng);
      break;
    }
    case 'item': {
      const it = ITEMS[action.item];
      if (!it || it.type !== 'consumable') throw new C.GameError("You can't use that here.");
      C.removeItem(ch, action.item, 1);
      const s = C.stats(ch);
      if (it.heal) { const before = ch.hp; ch.hp = Math.min(s.hp, ch.hp + it.heal); b.log.push(`You drink a ${it.name} and recover ${ch.hp - before} HP.`); }
      if (it.mana) { const before = ch.mp; ch.mp = Math.min(s.mp, ch.mp + it.mana); b.log.push(`You drink a ${it.name} and recover ${ch.mp - before} MP.`); }
      if (it.tame) { const t = pick(); b.tameBonus[t.key] = (b.tameBonus[t.key] || 0) + it.tame; b.log.push(`You toss a ${it.name}. The ${t.name} sniffs at it.`); }
      break;
    }
    case 'tame': {
      if (ch.pets.length >= C.MAX_PETS) throw new C.GameError(`You can keep at most ${C.MAX_PETS} companions.`);
      const t = pick();
      if (rng() < tameChance(ch, b, t)) {
        const uid = Date.now().toString(36) + Math.floor(rng() * 1e6).toString(36);
        const pet = { uid, id: t.id, nickname: MONSTERS[t.id].name };
        ch.pets.push(pet);
        if (!ch.activePet) ch.activePet = uid;
        b.log.push(`The ${t.name} bows its head. It joins you!`);
        b.foes = b.foes.filter(f => f !== t);
        b.tamed = (b.tamed || 0) + 1;
      } else {
        b.log.push(`The ${t.name} resists your call.`);
      }
      break;
    }
    case 'flee': {
      const s = unitStats(ch, me);
      const fastest = Math.max(...liveFoes(b).map(f => unitStats(ch, f).spd));
      const p = Math.min(0.9, Math.max(0.1, 0.5 + (s.spd - fastest) * 0.05));
      if (liveFoes(b).some(f => f.boss)) { b.log.push("There's no escaping this one!"); break; }
      if (rng() < p) { b.log.push('You slip away into the reeds.'); b.over = true; b.result = 'fled'; b.turn = null; return b; }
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

function useSkill(ch, b, me, sk, pick, rng) {
  const s = C.stats(ch);
  if (sk.heal) {
    const amt = Math.round(s.hp * sk.heal.pct + C.effective(s.spi) * sk.heal.spi);
    const before = ch.hp;
    ch.hp = Math.min(s.hp, ch.hp + amt);
    b.log.push(`You recover ${ch.hp - before} HP.`);
  }
  if (sk.self) { addEffect(me, sk.self, unitStats(ch, me)); b.log.push(`You are ${EFFECTS[sk.self.id].name.toLowerCase()}.`); }
  if (sk.target === 'self') return;
  const targets = sk.target === 'allFoes' ? liveFoes(b) : [pick()];
  for (const t of targets) {
    if (sk.power) {
      let total = 0;
      for (let i = 0; i < (sk.hits || 1) && t.hp > 0; i++) total += strike(ch, b, me, t, { power: sk.power, magic: !!sk.magic, critBonus: sk.critBonus || 0, rng });
      if (sk.drain && total > 0) { const before = ch.hp; ch.hp = Math.min(s.hp, ch.hp + Math.round(total * sk.drain)); b.log.push(`You drain ${ch.hp - before} HP.`); }
      if (total > 0 && t.hp > 0) tryInflict(b, t, sk.effect, unitStats(ch, me), rng);
    } else if (sk.effect) {
      tryInflict(b, t, sk.effect, unitStats(ch, me), rng);
    }
    if (sk.tameBoost) { b.tameBonus[t.key] = (b.tameBonus[t.key] || 0) + sk.tameBoost; b.log.push(`The ${t.name} is pinned and wary.`); }
  }
  if (sk.petStrikes) {
    const pet = b.allies.find(u => u.kind === 'pet');
    if (!pet) b.log.push('You have no companion with you!');
    else for (let i = 0; i < sk.petStrikes; i++) { const t = pick(); if (t) strike(ch, b, pet, t, { rng }); }
  }
}

function tameChance(ch, b, t) {
  const m = MONSTERS[t.id];
  const hpFrac = t.hp / t.maxHp;
  const cls = ch.cls && CLASSES[ch.cls];
  const p = m.tameRate * (1 - hpFrac * 0.85) + (b.tameBonus[t.key] || 0) + ((cls && cls.tameBonus) || 0) + C.stats(ch).tameBonus;
  return Math.max(0, Math.min(0.95, p));
}

// ---------- endings ----------
// Losing costs some gold and XP, then you wake at the last place you rested.
function defeat(ch, b) {
  const gold = Math.floor(ch.gold * DEFEAT.goldLoss);
  ch.gold -= gold;
  const xp = C.loseXp(ch, DEFEAT.xpLoss);
  C.rest(ch);
  ch.zone = null;
  b.log.push(`You collapse. You wake at ${REST_SPOTS[ch.restSpot].name}, short ${gold} gold and ${xp} XP.`);
  b.over = true; b.result = 'defeat'; b.turn = null;
}

function win(ch, b, rng) {
  b.over = true; b.turn = null;
  b.result = b.defeated.length ? 'victory' : 'tamed';
  if (!b.defeated.length) return;
  let gold = 0, xp = 0;
  const loot = [];
  const dropMult = C.stats(ch).dropMult;
  for (const id of b.defeated) {
    const m = MONSTERS[id];
    gold += m.gold[0] + Math.floor(rng() * (m.gold[1] - m.gold[0] + 1));
    xp += m.xp;
    for (const [item, chance] of m.drops) if (rng() < Math.min(0.95, chance * dropMult) && C.addItem(ch, item, 1)) loot.push(item);
  }
  xp = Math.round(xp * (RACES[ch.race].xpMult || 1));
  ch.gold += gold;
  ch.wins += b.defeated.length;
  b.log.push(`Victory! +${xp} XP, +${gold} gold.`);
  if (loot.length) b.log.push(`Found: ${loot.map(id => ITEMS[id].name).join(', ')}.`);
  b.log.push(...C.gainXp(ch, xp));
  b.loot = loot;
}

// What the client sees: units with HP, effects and the upcoming turn order.
function view(ch, b) {
  if (!b) return null;
  const fx = u => u.effects.map(e => ({ id: e.id, name: EFFECTS[e.id].name, turns: e.turns, bad: !!EFFECTS[e.id].bad }));
  return {
    zone: b.zone, round: b.round, over: b.over, result: b.result, log: b.log.slice(-40),
    yourTurn: !!b.turn,
    me: { effects: fx(b.allies[0]) },
    pet: b.allies[1] ? { name: b.allies[1].name } : null,
    foes: b.foes.map(f => ({ key: f.key, name: f.name, level: f.level, hp: f.hp, maxHp: f.maxHp, boss: f.boss, effects: fx(f) })),
    next: b.queue.map(k => unitByKey(b, k)).filter(u => u && alive(ch, u)).map(u => (u.kind === 'player' ? 'You' : u.name)),
  };
}

module.exports = { startBattle, act, tameChance, pickWeighted, view, unitStats };
