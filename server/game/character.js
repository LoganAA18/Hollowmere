const { RACES, LEGACY_RACES, CLASSES, ITEMS } = require('./data');

const STAT_KEYS = ['hp', 'mp', 'str', 'int', 'agi', 'def'];
const MAX_INVENTORY = 40;
const MAX_PETS = 6;

function xpForLevel(level) {
  // XP needed to go from `level` to `level + 1`.
  return Math.round(20 * Math.pow(level, 1.6));
}

function validName(name) {
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{2,15}$/.test(name);
}

function createCharacter(name, raceId, classId) {
  if (!validName(name)) throw new GameError('Names are 3 to 16 letters, numbers or underscores, starting with a letter.');
  if (!RACES[raceId]) throw new GameError('Unknown race.');
  if (!CLASSES[classId]) throw new GameError('Unknown class.');
  const ch = {
    name, race: raceId, cls: classId,
    level: 1, xp: 0, gold: 25,
    hp: 0, mp: 0,
    inventory: { tonic: 3 },
    equipment: { weapon: null, armor: null },
    pets: [], activePet: null,
    zone: null,
    wins: 0,
  };
  const s = stats(ch);
  ch.hp = s.hp; ch.mp = s.mp;
  return ch;
}

// Full computed stats: class base + growth per level + race bonus + gear.
function stats(ch) {
  const c = CLASSES[ch.cls];
  const r = RACES[ch.race];
  const out = {};
  for (const k of STAT_KEYS) {
    out[k] = c.base[k] + c.growth[k] * (ch.level - 1) + (r.bonus[k] || 0);
  }
  for (const slot of ['weapon', 'armor']) {
    const id = ch.equipment[slot];
    if (id && ITEMS[id]) for (const [k, v] of Object.entries(ITEMS[id].stats)) out[k] += v;
  }
  for (const k of STAT_KEYS) out[k] = Math.max(1, Math.floor(out[k]));
  return out;
}

function title(ch) {
  const c = CLASSES[ch.cls];
  return ch.level >= c.evolvesTo.level ? c.evolvesTo.name : c.name;
}

// Adds XP and handles level-ups. Returns a list of messages.
function gainXp(ch, amount) {
  const log = [];
  ch.xp += amount;
  while (ch.xp >= xpForLevel(ch.level)) {
    ch.xp -= xpForLevel(ch.level);
    const before = title(ch);
    ch.level += 1;
    const s = stats(ch);
    ch.hp = s.hp; ch.mp = s.mp;
    log.push(`You reached level ${ch.level}!`);
    if (title(ch) !== before) log.push(`Your path deepens: you are now a ${title(ch)}.`);
  }
  return log;
}

function addItem(ch, id, qty = 1) {
  if (!ITEMS[id]) throw new GameError('Unknown item.');
  const distinct = Object.keys(ch.inventory).length;
  if (!ch.inventory[id] && distinct >= MAX_INVENTORY) return false;
  ch.inventory[id] = (ch.inventory[id] || 0) + qty;
  return true;
}

function removeItem(ch, id, qty = 1) {
  if (!Number.isInteger(qty) || qty < 1) throw new GameError('Bad quantity.');
  if ((ch.inventory[id] || 0) < qty) throw new GameError("You don't have enough of that.");
  ch.inventory[id] -= qty;
  if (ch.inventory[id] === 0) delete ch.inventory[id];
}

function equip(ch, id) {
  const it = ITEMS[id];
  if (!it || (it.type !== 'weapon' && it.type !== 'armor')) throw new GameError("That can't be equipped.");
  removeItem(ch, id, 1);
  const old = ch.equipment[it.type];
  if (old) addItem(ch, old, 1);
  ch.equipment[it.type] = id;
  clampVitals(ch);
}

function unequip(ch, slot) {
  if (!['weapon', 'armor'].includes(slot)) throw new GameError('Bad slot.');
  const id = ch.equipment[slot];
  if (!id) return;
  if (!addItem(ch, id, 1)) throw new GameError('Your bag is full.');
  ch.equipment[slot] = null;
  clampVitals(ch);
}

function clampVitals(ch) {
  const s = stats(ch);
  ch.hp = Math.min(ch.hp, s.hp);
  ch.mp = Math.min(ch.mp, s.mp);
}

function rest(ch) {
  const s = stats(ch);
  ch.hp = s.hp; ch.mp = s.mp;
}

// Loads a saved character, moving any v0.1 race id onto the current race list.
function load(json) {
  const ch = JSON.parse(json);
  if (!RACES[ch.race]) ch.race = LEGACY_RACES[ch.race] || 'human';
  return ch;
}

// What other players and the client are allowed to see.
function publicView(ch) {
  return { name: ch.name, race: RACES[ch.race].name, raceId: ch.race, title: title(ch), level: ch.level };
}

function selfView(ch) {
  return {
    ...ch,
    title: title(ch),
    stats: stats(ch),
    xpNext: xpForLevel(ch.level),
  };
}

class GameError extends Error {}

module.exports = {
  createCharacter, stats, title, gainXp, xpForLevel, addItem, removeItem,
  equip, unequip, rest, clampVitals, publicView, selfView, validName, load,
  GameError, MAX_PETS,
};
