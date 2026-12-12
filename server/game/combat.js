// Turn-based combat. Pure functions over a battle object; the server holds the
// battle so clients can't cheat. `rng` is injectable for tests.
const { MONSTERS, ZONES, CLASSES, ITEMS, RACES, DEFEAT, REST_SPOTS } = require('./data');
const C = require('./character');

function pickWeighted(list, rng) {
  const total = list.reduce((a, [, w]) => a + w, 0);
  let roll = rng() * total;
  for (const [id, w] of list) { roll -= w; if (roll < 0) return id; }
  return list[list.length - 1][0];
}

function startBattle(ch, zoneId, rng = Math.random) {
  const zone = ZONES[zoneId];
  if (!zone) throw new C.GameError('Unknown place.');
  if (ch.level < zone.minLevel) throw new C.GameError(`You need level ${zone.minLevel} to go there.`);
  if (ch.hp <= 0) throw new C.GameError('You are too hurt to fight. Rest in town first.');
  const id = pickWeighted(zone.monsters, rng);
  const m = MONSTERS[id];
  return {
    zone: zoneId,
    monster: { id, name: m.name, level: m.level, hp: m.hp, maxHp: m.hp, boss: !!m.boss },
    guard: false,
    tameBonus: 0,
    over: false,
    result: null,
    log: [`A ${m.name} (Lv ${m.level}) emerges from the ${zone.name}!`],
  };
}

function damage(atk, def, power, rng, ignoreDef = false) {
  const base = atk * power - (ignoreDef ? 0 : def * 0.5);
  const spread = 0.85 + rng() * 0.3;
  return Math.max(1, Math.round(base * spread));
}

function petStrike(ch, b, rng) {
  if (!ch.activePet) return;
  const pet = ch.pets.find(p => p.uid === ch.activePet);
  if (!pet) return;
  const m = MONSTERS[pet.id];
  const atk = m.str * 0.6 * (1 + 0.08 * (ch.level - 1));
  const dmg = damage(atk, MONSTERS[b.monster.id].def, 1, rng);
  b.monster.hp = Math.max(0, b.monster.hp - dmg);
  b.log.push(`${pet.nickname} strikes for ${dmg}.`);
}

function tameChance(ch, b) {
  const m = MONSTERS[b.monster.id];
  const hpFrac = b.monster.hp / b.monster.maxHp;
  const cls = ch.cls && CLASSES[ch.cls];
  let p = m.tameRate * (1 - hpFrac * 0.85) + b.tameBonus + ((cls && cls.tameBonus) || 0) + C.stats(ch).tameBonus;
  return Math.max(0, Math.min(0.95, p));
}

// action: { type: 'attack' | 'skill' | 'item' | 'tame' | 'flee', item? }
// Returns the battle; mutates ch and b.
function act(ch, b, action, rng = Math.random) {
  if (b.over) throw new C.GameError('This fight is over.');
  const s = C.stats(ch);
  const mdef = MONSTERS[b.monster.id];

  switch (action && action.type) {
    case 'attack': {
      let dmg = damage(s.atk, mdef.def, 1, rng);
      const crit = rng() < s.crit;
      if (crit) dmg = Math.round(dmg * 1.5);
      b.monster.hp = Math.max(0, b.monster.hp - dmg);
      b.log.push(`${crit ? 'Critical! ' : ''}You hit the ${b.monster.name} for ${dmg}.`);
      break;
    }
    case 'skill': {
      const sk = C.skill(ch);
      if (ch.mp < sk.mp) throw new C.GameError('Not enough MP.');
      ch.mp -= sk.mp;
      const hits = sk.hits || 1;
      let total = 0;
      for (let i = 0; i < hits; i++) {
        const atk = sk.magic ? s.matk : s.atk;
        total += damage(atk, mdef.def, sk.power, rng, !!sk.magic);
      }
      b.monster.hp = Math.max(0, b.monster.hp - total);
      b.log.push(`${sk.name}! ${hits > 1 ? `${hits} hits for ` : ''}${total} damage.`);
      if (sk.guard) b.guard = true;
      if (sk.tameBoost) { b.tameBonus += 0.15; b.log.push('The creature is pinned and wary.'); }
      break;
    }
    case 'item': {
      const it = ITEMS[action.item];
      if (!it || it.type !== 'consumable') throw new C.GameError("You can't use that here.");
      C.removeItem(ch, action.item, 1);
      if (it.heal) { const before = ch.hp; ch.hp = Math.min(s.hp, ch.hp + it.heal); b.log.push(`You drink a ${it.name} and recover ${ch.hp - before} HP.`); }
      if (it.mana) { const before = ch.mp; ch.mp = Math.min(s.mp, ch.mp + it.mana); b.log.push(`You drink a ${it.name} and recover ${ch.mp - before} MP.`); }
      if (it.tame) { b.tameBonus += it.tame; b.log.push(`You toss a ${it.name}. The ${b.monster.name} sniffs at it.`); }
      break;
    }
    case 'tame': {
      if (ch.pets.length >= C.MAX_PETS) throw new C.GameError(`You can keep at most ${C.MAX_PETS} companions.`);
      const p = tameChance(ch, b);
      if (rng() < p) {
        const uid = Date.now().toString(36) + Math.floor(rng() * 1e6).toString(36);
        const pet = { uid, id: b.monster.id, nickname: b.monster.name };
        ch.pets.push(pet);
        if (!ch.activePet) ch.activePet = uid;
        b.log.push(`The ${b.monster.name} bows its head. It joins you!`);
        b.over = true; b.result = 'tamed';
        return b;
      }
      b.log.push(`The ${b.monster.name} resists your call.`);
      break;
    }
    case 'flee': {
      const p = Math.min(0.9, Math.max(0.1, 0.5 + (s.spd - mdef.agi) * 0.05));
      if (rng() < p) { b.log.push('You slip away into the reeds.'); b.over = true; b.result = 'fled'; return b; }
      b.log.push("You can't get away!");
      break;
    }
    default:
      throw new C.GameError('Unknown action.');
  }

  if (b.monster.hp > 0) petStrike(ch, b, rng);
  if (b.monster.hp <= 0) return win(ch, b, rng);

  // Monster turn
  if (rng() < s.dodge) { b.log.push(`You dodge the ${b.monster.name}'s attack!`); return b; }
  const magicHit = !!mdef.magic && rng() < 0.5;
  let dmg = damage(mdef.str, magicHit ? s.mdef : s.def, 1, rng);
  if (b.guard) { dmg = Math.max(1, Math.floor(dmg / 2)); b.guard = false; }
  ch.hp = Math.max(0, ch.hp - dmg);
  b.log.push(`The ${b.monster.name} hits you for ${dmg}.`);
  if (ch.hp <= 0) defeat(ch, b);
  return b;
}

// Losing costs some gold and XP, then you wake at the last place you rested.
function defeat(ch, b) {
  const gold = Math.floor(ch.gold * DEFEAT.goldLoss);
  ch.gold -= gold;
  const xp = C.loseXp(ch, DEFEAT.xpLoss);
  C.rest(ch);
  ch.zone = null;
  b.log.push(`You collapse. You wake at ${REST_SPOTS[ch.restSpot].name}, short ${gold} gold and ${xp} XP.`);
  b.over = true; b.result = 'defeat';
}

function win(ch, b, rng) {
  const m = MONSTERS[b.monster.id];
  const gold = m.gold[0] + Math.floor(rng() * (m.gold[1] - m.gold[0] + 1));
  ch.gold += gold;
  ch.wins += 1;
  const xp = Math.round(m.xp * (RACES[ch.race].xpMult || 1));
  b.log.push(`The ${m.name} falls. +${xp} XP, +${gold} gold.`);
  const loot = [];
  const dropMult = C.stats(ch).dropMult;
  for (const [id, chance] of m.drops) {
    if (rng() < Math.min(0.95, chance * dropMult) && C.addItem(ch, id, 1)) loot.push(id);
  }
  if (loot.length) b.log.push(`Found: ${loot.map(id => ITEMS[id].name).join(', ')}.`);
  b.log.push(...C.gainXp(ch, xp));
  b.over = true; b.result = 'victory'; b.loot = loot;
  return b;
}

module.exports = { startBattle, act, tameChance, pickWeighted };
