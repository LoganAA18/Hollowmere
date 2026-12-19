const D = require('./data');
const J = require('./jobs');
const { MOVES } = require('./bestiary');
const B_MOVE_NAME = id => (MOVES[id] ? MOVES[id].name : id);
const { RACES, LEGACY_RACES, CLASSES, ITEMS, NOVICE, SKILLS, STAT_RULES: R, PROMOTIONS } = D;

const STAT_KEYS = R.keys;
const MAX_INVENTORY = 40;
const MAX_PETS = 1; // you carry one companion; the rest wait in the stable (Logan 2026-12-19)
const SLOTS = ['weapon', 'armor', 'charm'];

const XP_SLOW = 160; // 340 = ~150 h to Lv 100, 160 = ~300 h, 75 = ~630 h
function xpForLevel(level) {
  // XP needed to go from `level` to `level + 1`.
  // Logan 12-19: leveling should be a marathon, not a sprint. The (1 + L^2/XP_SLOW) factor keeps
  // the first levels quick and stretches the late game: at about 80 fights an hour, level 25 in
  // ~7 hours, 50 in ~45 and 100 in ~300 (was ~13 hours to 100). See tools/balance/economy.js.
  return Math.round(20 * Math.pow(level, 1.6) * (1 + (level * level) / XP_SLOW));
}

function validName(name) {
  return typeof name === 'string' && /^[A-Za-z][A-Za-z0-9_]{2,15}$/.test(name);
}

const zeroStats = () => Object.fromEntries(STAT_KEYS.map(k => [k, 0]));

// Everyone starts as a Novice. Class is picked at Lv10, path at Lv25.
function createCharacter(name, raceId) {
  if (!validName(name)) throw new GameError('Names are 3 to 16 letters, numbers or underscores, starting with a letter.');
  if (!RACES[raceId]) throw new GameError('Unknown race.');
  const ch = {
    name, race: raceId, cls: null, path: null,
    level: 1, xp: 0, gold: 25, bank: 0, // bank: gold kept safe at the bank (never lost on defeat)
    hp: 0, mp: 0,
    alloc: zeroStats(), points: 0, freeReset: false,
    inventory: { tonic: 3 },
    equipment: { weapon: null, armor: null, charm: null },
    pets: [], activePet: null, stable: [], stableSlots: 2, eggs: [], recipes: [],
    zone: null, restSpot: D.DEFAULT_REST_SPOT,
    wins: 0,
    job: null, // one job for good, picked from level 5 (jobs.js)
    spots: {}, // personal gathering spots (gather.js)
  };
  rest(ch);
  return ch;
}

// Splits `amount` points across stats by weight, as whole numbers.
function split(amount, focus) {
  const out = zeroStats();
  const entries = Object.entries(focus);
  let given = 0;
  const rema = entries.map(([k, w]) => { const exact = amount * w; out[k] += Math.floor(exact); given += Math.floor(exact); return [k, exact - Math.floor(exact)]; });
  rema.sort((a, b) => b[1] - a[1]);
  for (let i = 0; given < amount; i++, given++) out[rema[i % rema.length][0]] += 1;
  return out;
}

// Bonus stats from every promotion this character has earned so far.
function promotionBonus(ch) {
  const out = zeroStats();
  const cls = ch.cls && CLASSES[ch.cls];
  const path = cls && ch.path && cls.paths[ch.path];
  for (const p of PROMOTIONS) {
    if (ch.level < p.level) continue;
    const focus = p.stage === 'class' ? cls && cls.focus : path && path.focus;
    if (!focus) continue;
    const b = split(p.bonus, focus);
    for (const k of STAT_KEYS) out[k] += b[k];
  }
  return out;
}

// Points past the soft cap count for less.
function effective(v) {
  return v <= R.softCap ? v : R.softCap + (v - R.softCap) * R.softCapRate;
}

// The six stats as shown to the player (before the soft cap), with where they came from.
function baseStats(ch) {
  const race = RACES[ch.race].bonus;
  const promo = promotionBonus(ch);
  const out = {};
  for (const k of STAT_KEYS) out[k] = R.start + (ch.alloc[k] || 0) + (race[k] || 0) + promo[k];
  for (const slot of SLOTS) {
    const id = ch.equipment[slot];
    if (id && ITEMS[id]) for (const [k, v] of Object.entries(ITEMS[id].stats)) if (k in out) out[k] += v;
  }
  return out;
}

// Full computed stats: the six stats plus everything fights use.
function stats(ch) {
  const base = baseStats(ch);
  const e = Object.fromEntries(STAT_KEYS.map(k => [k, effective(base[k])]));
  const mods = ch.cls ? CLASSES[ch.cls].mods : NOVICE.mods;
  const L = ch.level;
  const gear = { hp: 0, mp: 0, def: 0, mdef: 0, atk: 0, matk: 0, spd: 0, crit: 0, dodge: 0 };
  for (const slot of SLOTS) {
    const id = ch.equipment[slot];
    if (id && ITEMS[id]) for (const [k, v] of Object.entries(ITEMS[id].stats)) if (k in gear) gear[k] += v;
  }
  const passive = D.RACE_KITS[ch.race].passive;
  const out = {
    ...base,
    hp: (20 + 4 * L + 4 * e.vit) * mods.hp * (passive.hpMult || 1) + gear.hp,
    mp: (10 + 2 * L + 2 * e.int + 2 * e.spi) * mods.mp + gear.mp,
    atk: e.str + 0.5 * L + gear.atk,         // weapon damage
    matk: 1.1 * e.int + 0.5 * L + gear.matk, // spell damage
    def: 0.5 * e.dex + 0.3 * L + gear.def,   // cuts weapon damage taken (Dexterity: blocking, parrying)
    mdef: 0.6 * e.spi + 0.3 * L + gear.mdef, // cuts spell damage taken (Spirit)
    spd: e.agi + 0.2 * L + gear.spd,                    // turn order and fleeing
  };
  if (D.ARMOR.enabled) {
    const a = D.ARMOR[ch.cls || 'novice'];
    const at = ([lo, hi]) => lo + (hi - lo) * (L - 10) / 90;
    out.armor = Math.max(0, Math.round(at(a.armor))); out.ward = Math.max(0, Math.round(at(a.ward)));
    out.def = out.armor + 0.5 * e.dex + gear.def;
    out.mdef = out.ward + 0.6 * e.spi + gear.mdef;
  }
  const ex = require('./brew').elixirMods(ch, ITEMS); // a brewed elixir (brew.js)
  if (ex) for (const k of ['atk', 'matk', 'def', 'mdef', 'spd']) if (ex[k]) out[k] *= 1 + ex[k];
  for (const k of ['hp', 'mp', 'atk', 'matk', 'def', 'mdef', 'spd']) out[k] = Math.max(1, Math.floor(out[k]));
  // chances are 0..1
  out.dodge = Math.min(R.maxDodge, Math.min(R.statDodgeMax, R.dodgePerAgi * e.agi + R.dodgePerLuk * e.luk) + gear.dodge + (passive.dodge || 0));
  out.crit = Math.min(R.maxCrit, 0.03 + 0.0015 * e.agi + 0.002 * e.luk + gear.crit + (passive.crit || 0));
  out.dropMult = 1 + 0.004 * e.luk + (ex && ex.dropMult ? ex.dropMult : 0);
  out.tameBonus = 0.001 * e.luk + (passive.tame || 0);
  return out;
}

// ---------- companions ----------
// Total stat points = 30 + growth x (level - 1) + tamer bonus, spread by the monster's role.
// Fight numbers use the same formulas as players. See TAME in data.js and the taming design doc.
const T = D.TAME;
const petQuality = pet => T.qualities.find(q => q.id === pet.quality) || T.qualities[0];
const petRole = pet => (D.MONSTERS[pet.id] && T.roleSpread[D.MONSTERS[pet.id].role] ? D.MONSTERS[pet.id].role : 'skirmisher');

function petMaxLevel(ch, pet) {
  const qmax = T.maxLevel[petQuality(pet).id] || 100;
  return ch.level < 100 ? Math.min(qmax, ch.level) : qmax;
}

function petXpForLevel(level) {
  return xpForLevel(level) * (level >= 100 ? T.xpPast100Mult : 1);
}

function petStats(ch, pet) {
  const L = pet.level || 1;
  const owner = baseStats(ch);
  const total = (STAT_KEYS.length * R.start + petQuality(pet).growth * (L - 1)
    + T.tamerBonus * (effective(owner.spi) + effective(owner.luk)))
    * ((pet.bond || 1) >= T.bond.statBoostAt ? 1 + T.bond.statBoost : 1);
  const spread = T.roleSpread[petRole(pet)];
  const capped = L <= 100; // past Lv 100 the per-stat cap lifts (Legendary and Mythic only)
  const base = {};
  for (const k of STAT_KEYS) base[k] = Math.round(total * spread[k]);
  if (capped) for (const k of STAT_KEYS) base[k] = Math.min(R.cap, base[k]);
  const e = Object.fromEntries(STAT_KEYS.map(k => [k, effective(base[k])]));
  const role = petRole(pet);
  const out = {
    ...base, role, level: L, quality: petQuality(pet).id, total: Math.round(total),
    hp: Math.max(1, Math.floor((20 + 4 * L + 4 * e.vit) * T.petHpMult)),
    atk: Math.max(1, Math.floor(e.str + 0.5 * L)),
    matk: Math.max(1, Math.floor(1.1 * e.int + 0.5 * L)),
    def: Math.max(1, Math.floor(0.5 * e.dex + 0.3 * L)),
    mdef: Math.max(1, Math.floor(0.6 * e.spi + 0.3 * L)),
    spd: Math.max(1, Math.floor(e.agi + 0.2 * L)),
    magic: role === 'caster' || role === 'support',
  };
  out.dodge = Math.min(R.statDodgeMax, R.dodgePerAgi * e.agi + R.dodgePerLuk * e.luk);
  out.crit = Math.min(R.maxCrit, 0.03 + 0.0015 * e.agi + 0.002 * e.luk);
  return out;
}

// ---------- stable ----------
const stableSlots = ch => ch.stableSlots || T.stable.start;
function nextStableCost(ch) {
  const n = stableSlots(ch) + 1;
  return n > T.stable.max ? null : T.stable.priceBase * (n - 2) ** 2;
}
function buyStableSlot(ch) {
  const cost = nextStableCost(ch);
  if (cost == null) throw new GameError(`Your stable is as big as it gets (${T.stable.max} spaces).`);
  if (ch.gold < cost) throw new GameError(`The next stable space costs ${cost} gold.`);
  ch.gold -= cost;
  ch.stableSlots = stableSlots(ch) + 1;
  return cost;
}
function stablePet(ch, uid) {
  const i = ch.pets.findIndex(x => x.uid === uid);
  if (i < 0) throw new GameError('No such companion with you.');
  if (ch.stable.length >= stableSlots(ch)) throw new GameError('Your stable is full. Buy another space first.');
  const [pet] = ch.pets.splice(i, 1);
  if (ch.activePet === uid) ch.activePet = ch.pets[0]?.uid ?? null;
  ch.stable.push(pet);
  return pet;
}
function unstablePet(ch, uid) {
  const i = ch.stable.findIndex(x => x.uid === uid);
  if (i < 0) throw new GameError('No such companion in your stable.');
  const [pet] = ch.stable.splice(i, 1);
  // hands full: swap, the one with you takes its stall
  if (ch.pets.length >= MAX_PETS) {
    const out = ch.pets.shift();
    if (ch.activePet === out.uid) ch.activePet = null;
    ch.stable.splice(i, 0, out);
  }
  ch.pets.push(pet);
  if (!ch.activePet) ch.activePet = pet.uid;
  return pet;
}
// Where a newly tamed companion goes: with you, else the stable, else nowhere (null).
function roomForPet(ch) {
  if (ch.pets.length < MAX_PETS) return 'party';
  if ((ch.stable || []).length < stableSlots(ch)) return 'stable';
  return null;
}

// ---------- breeding ----------
const QUALITY_ORDER = () => T.qualities.map(q => q.id);
function findPet(ch, uid) { return [...ch.pets, ...(ch.stable || [])].find(x => x.uid === uid); }
function breedFee(a, b) { return T.breed.feePerLevel * ((a.level || 1) + (b.level || 1)); }
function rollBabyQuality(qa, qb, rng) {
  const order = QUALITY_ORDER();
  const ia = order.indexOf(qa), ib = order.indexOf(qb);
  const hi = Math.max(ia, ib), lo = Math.min(ia, ib);
  const r = rng();
  if (order[hi] === 'legendary' && order[lo] === 'legendary') return r < T.breed.mythicFromLegendary ? 'mythic' : 'legendary';
  if (r < T.breed.up) return order[Math.min(hi + 1, order.indexOf('legendary'))]; // Mythic only from two Legendaries
  if (r < T.breed.up + T.breed.same) return order[hi];
  return order[lo];
}
// Checks that two companions can breed now (also used when posting a breeding order).
function breedPair(owner, uidA, uidB, now, orderId) {
  const B = T.breed;
  if (uidA === uidB) throw new GameError('Pick two different companions.');
  const a = findPet(owner, uidA), b = findPet(owner, uidB);
  if (!a || !b) throw new GameError('No such companion.');
  if (a.id !== b.id) throw new GameError('Only two of the same kind can breed.');
  for (const p of [a, b]) {
    if ((p.level || 1) < B.minLevel) throw new GameError(`${p.nickname} must be level ${B.minLevel} or higher.`);
    if ((p.bond || 1) < B.minBond) throw new GameError(`${p.nickname} needs bond ${B.minBond} or higher.`);
    if ((p.breeds || 0) >= B.lifetime) throw new GameError(`${p.nickname} has bred ${B.lifetime} times already.`);
    if ((p.breedReadyAt || 0) > now) throw new GameError(`${p.nickname} is still resting from breeding.`);
    if (p.order && p.order !== orderId) throw new GameError(`${p.nickname} is already promised to a breeding order.`);
  }
  return [a, b];
}
// A Breeder (ch) breeds two companions. They belong to ch, or to owner for a breeding order;
// then the egg sits in the Breeder's pen and the baby goes to the owner when it hatches.
function breedPets(ch, uidA, uidB, now, rng = Math.random, owner = ch, orderId) {
  const B = T.breed, BR = require('./breeder');
  try { BR.mustBeBreeder(ch, 'breed companions'); } catch (e) { throw new GameError(e.message); }
  const L = ch.job.level, P = BR.BREEDER.perks;
  const [a, b] = breedPair(owner, uidA, uidB, now, orderId);
  ch.eggs = ch.eggs || [];
  const pens = BR.BREEDER.pens(L);
  if (ch.eggs.length >= pens) throw new GameError(`Your ${pens === 1 ? 'pen holds 1 egg' : `${pens} pens hold ${pens} eggs`} at once. Hatch one first.`);
  const fee = breedFee(a, b);
  if (ch.gold < fee) throw new GameError(`Breeding these two costs ${fee} gold for the pen.`);
  if ((ch.inventory.beasttreat || 0) < B.treats) throw new GameError('Breeding needs a Beast Treat.');
  removeItem(ch, 'beasttreat', B.treats);
  ch.gold -= fee;
  for (const p of [a, b]) { p.breeds = (p.breeds || 0) + 1; p.breedReadyAt = now + B.restMs; }
  const odds = BR.qualityOdds(ch, T, a.quality, b.quality);
  const hatchAt = now + Math.round(B.hatchMs * BR.BREEDER.hatchMult(L));
  const lay = n => ({ eid: now.toString(36) + Math.floor(rng() * 1e6).toString(36) + n, id: a.id, quality: BR.pickFromOdds(odds, rng), hatchAt, ...(owner !== ch ? { for: owner.name } : {}) });
  for (const p of [a, b]) delete p.order;
  const eggs = [lay(0)];
  if (L >= P.twins && ch.eggs.length + 1 < pens && rng() < P.twinChance) eggs.push(lay(1));
  ch.eggs.push(...eggs);
  return { egg: eggs[0], eggs, fee, xp: BR.breedXp(T, a, b) };
}
// A Breeder hatches an egg in their pen. An egg from an order (egg.for) hatches for its
// owner: pass the owner's character, and the baby goes to them.
function hatchEgg(ch, eid, now, owner = ch) {
  const i = (ch.eggs || []).findIndex(e => e.eid === eid);
  if (i < 0) throw new GameError('No such egg.');
  const egg = ch.eggs[i];
  const BR = require('./breeder');
  try { BR.mustBeBreeder(ch, 'hatch eggs'); } catch (e) { throw new GameError(e.message); }
  if (egg.hatchAt > now) throw new GameError('The egg is still warm. Give it time.');
  if ((egg.for || ch.name) !== owner.name) throw new GameError('That egg belongs to someone else.');
  const where = roomForPet(owner);
  if (!where) throw new GameError(owner === ch ? 'No room: free a stable space first.' : `${owner.name} has no room for the baby. Ask them to free a stable space.`);
  ch.eggs.splice(i, 1);
  const pet = makePet(owner, egg.id, 1, egg.quality, 'e' + egg.eid);
  pet.bond = BR.has(ch, 'strongBond') ? BR.BREEDER.perks.strongBondStart : T.bond.bredStart; pet.bondPts = 0;
  const xp = BR.hatchXp(ch, T, egg);
  ch.bredSpecies = ch.bredSpecies || [];
  if (!ch.bredSpecies.includes(egg.id)) ch.bredSpecies.push(egg.id);
  if (where === 'party') { owner.pets.push(pet); if (!owner.activePet) owner.activePet = pet.uid; } else owner.stable.push(pet);
  return { pet, where, xp, owner: egg.for || null };
}

// ---------- trading companions ----------
// Takes a companion out of your hands or stable (for the market or a trade).
function takePet(ch, uid) {
  for (const list of [ch.pets, ch.stable || []]) {
    const i = list.findIndex(x => x.uid === uid);
    if (i >= 0) {
      if (list[i].bound) throw new GameError(`${list[i].nickname} can't be traded.`);
      if (list[i].order) throw new GameError(`${list[i].nickname} is promised to a breeding order. Cancel the order first.`);
      const [pet] = list.splice(i, 1);
      if (ch.activePet === uid) ch.activePet = ch.pets[0]?.uid ?? null;
      return pet;
    }
  }
  throw new GameError('No such companion.');
}
// A companion arriving from another player: bond starts over, fresh id.
function receivePet(ch, pet, uid) {
  const where = roomForPet(ch);
  if (!where) throw new GameError('No room for another companion.');
  const got = { ...pet, uid, bond: T.bond.tradeResetTo, bondPts: 0 };
  fixPet(ch, got);
  if (where === 'party') { ch.pets.push(got); if (!ch.activePet) ch.activePet = got.uid; } else ch.stable.push(got);
  return got;
}
const petRoom = ch => MAX_PETS + stableSlots(ch) - ch.pets.length - (ch.stable || []).length;
const petSummary = pet => ({ uid: pet.uid, id: pet.id, nickname: pet.nickname, level: pet.level, quality: pet.quality, bond: pet.bond || 1 });

// ---------- bond ----------
const BD = () => T.bond;
const bondNeed = level => BD().pointsPerLevel * level;
function addBond(ch, pet, points) {
  const log = [];
  pet.bond = pet.bond || 1; pet.bondPts = (pet.bondPts || 0) + points;
  while (pet.bond < BD().max && pet.bondPts >= bondNeed(pet.bond)) {
    pet.bondPts -= bondNeed(pet.bond);
    pet.bond += 1;
    log.push(`Your bond with ${pet.nickname} grows to ${pet.bond}!` + bondUnlockText(pet));
  }
  if (pet.bond >= BD().max) pet.bondPts = 0;
  return log;
}
function bondUnlockText(pet) {
  const b = BD();
  if (pet.bond === b.secondMove && moveList(pet).length > 1) return ` It learns ${B_MOVE_NAME(moveList(pet)[1])}.`;
  if (pet.bond === b.statBoostAt) return ' It grows stronger (+5% stats).';
  if (pet.bond === b.thirdMove && moveList(pet).length > 2) return ` It learns ${B_MOVE_NAME(moveList(pet)[2])}.`;
  if (pet.bond === b.comboAt) return ' You can now fight Together in battle.';
  return '';
}
function feedPet(ch, uid, item = 'beasttreat') {
  const pet = [...ch.pets, ...(ch.stable || [])].find(x => x.uid === uid);
  if (!pet) throw new GameError('No such companion.');
  const it = ITEMS[item];
  if (!it || !it.treat) throw new GameError("Companions won't eat that.");
  const full = (pet.bond || 1) >= BD().max;
  if (full && !it.petXp) throw new GameError(`${pet.nickname}'s bond is already as strong as it gets.`);
  if (!(ch.inventory[item] > 0)) throw new GameError(`You have no ${it.name}.`);
  removeItem(ch, item, 1);
  // a Beast Treat gives the standard bond step; brewed feasts give their own amount and XP
  const log = [`${pet.nickname} gobbles the ${item === 'beasttreat' ? 'treat' : it.name} happily.`];
  if (!full) log.push(...addBond(ch, pet, item === 'beasttreat' ? BD().treat : it.treat));
  if (it.petXp) log.push(...petGainXp(ch, pet, it.petXp));
  const care = require('./breeder');
  if (care.isBreeder(ch) && care.BREEDER.xp.feed[item]) log.push(...gainJobXp(ch, care.BREEDER.xp.feed[item]));
  return log;
}
const moveList = pet => (D.MONSTERS[pet.id] && D.MONSTERS[pet.id].moves) || [];

// Moves a companion knows: the first of its wild moves now; bond unlocks more later (step 5).
function petMoves(pet) {
  const bond = pet.bond || 1;
  const extra = (bond >= BD().secondMove ? 1 : 0) + (bond >= BD().thirdMove ? 1 : 0);
  return moveList(pet).slice(0, T.movesAtStart + extra);
}

// A freshly tamed (or bred) companion at a level, at full HP.
function makePet(ch, id, level, quality, uid) {
  const pet = { uid, id, nickname: D.MONSTERS[id].name, quality: quality || 'common', level: 1, xp: 0, hp: 0, stance: 'follow', bond: 1, bondPts: 0 };
  pet.level = Math.max(1, Math.min(level || 1, petMaxLevel(ch, pet)));
  pet.hp = petStats(ch, pet).hp;
  return pet;
}

function petGainXp(ch, pet, amount) {
  const log = [];
  const max = petMaxLevel(ch, pet);
  if (pet.level >= max) { pet.xp = 0; return log; }
  pet.xp = (pet.xp || 0) + amount;
  while (pet.level < max && pet.xp >= petXpForLevel(pet.level)) {
    pet.xp -= petXpForLevel(pet.level);
    pet.level += 1;
    log.push(`${pet.nickname} reached level ${pet.level}!`);
    const BR = require('./breeder');
    if (BR.isBreeder(ch)) log.push(...gainJobXp(ch, BR.BREEDER.xp.petLevelUp(pet.level)));
  }
  if (pet.level >= max) pet.xp = 0;
  return log;
}

// Older saves: companions without levels join at your level (capped by quality), Common, full HP.
function fixPet(ch, pet) {
  if (!pet.quality) pet.quality = 'common';
  if (!pet.level) pet.level = Math.max(1, Math.min(ch.level, (D.MONSTERS[pet.id] && D.MONSTERS[pet.id].level) || ch.level));
  pet.level = Math.min(pet.level, Math.max(1, petMaxLevel(ch, pet)));
  if (pet.xp == null) pet.xp = 0;
  if (!T.stances.includes(pet.stance)) pet.stance = 'follow';
  if (!pet.bond) { pet.bond = 1; pet.bondPts = 0; }
  const max = petStats(ch, pet).hp;
  if (pet.hp == null || pet.hp > max) pet.hp = max;
}

function petView(ch, pet) {
  const s = petStats(ch, pet);
  return { ...pet, stats: s, maxHp: s.hp, bondNext: pet.bond >= T.bond.max ? null : bondNeed(pet.bond || 1), moves: petMoves(pet).map(id => ({ id, name: B_MOVE_NAME(id) })), xpNext: pet.level >= petMaxLevel(ch, pet) ? null : petXpForLevel(pet.level), maxLevel: petMaxLevel(ch, pet) };
}

function title(ch) {
  const cls = ch.cls && CLASSES[ch.cls];
  if (!cls) return NOVICE.name;
  const path = ch.path && cls.paths[ch.path];
  if (!path) return `${cls.name} Trainee`;
  const forms = (path.raceForms && path.raceForms[ch.race]) || path.forms;
  const tier = PROMOTIONS.filter(p => p.stage === 'path' && ch.level >= p.level).length;
  return forms[Math.max(0, tier - 1)];
}

// Every skill on this character's track, with the level it unlocks:
// Novice skills, race signature, then their race's class and path kits.
function skillTrack(ch) {
  const list = [...D.NOVICE_KIT, [D.RACE_KITS[ch.race].signature, D.SIGNATURE_LEVEL]];
  if (ch.cls) list.push(...D.classKit(ch.race, ch.cls));
  if (ch.cls && ch.path) list.push(...D.pathKit(ch.race, ch.path));
  return list;
}
function mpCost(ch, id) { return Math.max(1, Math.round(SKILLS[id].mp * (D.RACE_KITS[ch.race].twist.mpMult || 1))); }
function skills(ch) { return skillTrack(ch).filter(([, lv]) => ch.level >= lv).map(([id]) => id); }
function upcomingSkills(ch) { return skillTrack(ch).filter(([, lv]) => ch.level < lv).map(([id, level]) => ({ id, level })); }

// Adds XP and handles level-ups. Returns a list of messages.
function gainXp(ch, amount) {
  const log = [];
  ch.xp += amount;
  while (ch.xp >= xpForLevel(ch.level)) {
    ch.xp -= xpForLevel(ch.level);
    const before = title(ch);
    const knownBefore = skills(ch);
    ch.level += 1;
    ch.points += R.pointsPerLevel;
    rest(ch);
    log.push(`You reached level ${ch.level}! +${R.pointsPerLevel} stat points.`);
    if (title(ch) !== before) log.push(`Your path deepens: you are now a ${title(ch)}.`);
    for (const id of skills(ch)) if (!knownBefore.includes(id)) log.push(`New skill: ${SKILLS[id].name}!`);
    if (ch.level === D.CLASS_LEVEL && !ch.cls) log.push('You can now choose a class on your Hero page.');
    if (ch.level === D.PATH_LEVEL && ch.cls && !ch.path) log.push('You can now choose your path on your Hero page.');
    if (ch.level === J.JOB_LEVEL && !ch.job) log.push('You can now choose a job on your Hero page.');
  }
  return log;
}

// Lose some XP toward the next level, never dropping below the start of this level.
function loseXp(ch, share) {
  const lost = Math.min(ch.xp, Math.floor(xpForLevel(ch.level) * share));
  ch.xp -= lost;
  return lost;
}

// alloc = { str: 2, vit: 3, ... } points to add now.
function spendPoints(ch, alloc) {
  if (!alloc || typeof alloc !== 'object') throw new GameError('Pick some stats.');
  let total = 0;
  for (const [k, v] of Object.entries(alloc)) {
    if (!STAT_KEYS.includes(k)) throw new GameError('Unknown stat.');
    if (!Number.isInteger(v) || v < 0) throw new GameError('Bad amount.');
    if (R.start + (ch.alloc[k] || 0) + v > R.cap) throw new GameError(`${R.names[k]} can only reach ${R.cap} from your own points.`);
    total += v;
  }
  if (total === 0) throw new GameError('Pick some stats.');
  if (total > ch.points) throw new GameError(`You only have ${ch.points} points.`);
  for (const [k, v] of Object.entries(alloc)) ch.alloc[k] = (ch.alloc[k] || 0) + v;
  ch.points -= total;
  clampVitals(ch);
}

// Refund every spent point. Uses the free reset first, otherwise a reset item.
function resetPoints(ch) {
  const spent = STAT_KEYS.reduce((a, k) => a + (ch.alloc[k] || 0), 0);
  if (spent === 0) throw new GameError("You haven't spent any points yet.");
  let used;
  if (ch.freeReset) { ch.freeReset = false; used = 'free'; }
  else { removeItem(ch, D.RESET_ITEM, 1); used = 'item'; }
  ch.alloc = zeroStats();
  ch.points += spent;
  clampVitals(ch);
  return used;
}

function chooseClass(ch, clsId) {
  if (ch.cls) throw new GameError('You already have a class.');
  if (ch.level < D.CLASS_LEVEL) throw new GameError(`Classes open up at level ${D.CLASS_LEVEL}.`);
  if (!CLASSES[clsId]) throw new GameError('Unknown class.');
  ch.cls = clsId;
  rest(ch);
}

function choosePath(ch, pathId) {
  if (!ch.cls) throw new GameError('Choose a class first.');
  if (ch.path) throw new GameError('You already walk a path.');
  if (ch.level < D.PATH_LEVEL) throw new GameError(`Paths open up at level ${D.PATH_LEVEL}.`);
  if (!CLASSES[ch.cls].paths[pathId]) throw new GameError('Unknown path.');
  ch.path = pathId;
  ch.freeReset = true; // one free stat reset to fit the new path
  rest(ch);
}

// Jobs (jobs.js): picks the character's one job, for good.
function chooseJob(ch, id) {
  try { return J.chooseJob(ch, id); } catch (e) { if (e instanceof J.JobError) throw new GameError(e.message); throw e; }
}
const gainJobXp = (ch, amount) => J.gainJobXp(ch, amount);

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
  if (!it || !SLOTS.includes(it.type)) throw new GameError("That can't be equipped.");
  if (it.level && ch.level < it.level) throw new GameError(`You need level ${it.level} to use that.`);
  removeItem(ch, id, 1);
  const old = ch.equipment[it.type];
  if (old) addItem(ch, old, 1);
  ch.equipment[it.type] = id;
  clampVitals(ch);
}

function unequip(ch, slot) {
  if (!SLOTS.includes(slot)) throw new GameError('Bad slot.');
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
  for (const pet of [...(ch.pets || []), ...(ch.stable || [])]) if (pet.level) pet.hp = petStats(ch, pet).hp;
}

// Loads a saved character and upgrades older saves to the current rules.
function load(json) {
  const ch = typeof json === 'string' ? JSON.parse(json) : json;
  if (!RACES[ch.race]) ch.race = LEGACY_RACES[ch.race] || 'human';
  if (!ch.alloc) {
    // v0.1 saves: keep their class, hand back every level's points to spend.
    ch.alloc = zeroStats();
    ch.points = R.pointsPerLevel * (ch.level - 1);
    ch.freeReset = false;
  }
  if (ch.cls && !CLASSES[ch.cls]) ch.cls = null;
  if (ch.path === undefined) ch.path = null;
  ch.equipment = { weapon: null, armor: null, charm: null, ...(ch.equipment || {}) };
  if (!ch.restSpot || !D.REST_SPOTS[ch.restSpot]) ch.restSpot = D.DEFAULT_REST_SPOT;
  if (!Array.isArray(ch.pets)) ch.pets = [];
  if (!Array.isArray(ch.stable)) ch.stable = [];
  if (!Array.isArray(ch.eggs)) ch.eggs = [];
  if (!Array.isArray(ch.bredSpecies)) ch.bredSpecies = [];
  if (!Array.isArray(ch.recipes)) ch.recipes = []; // hidden recipes learned from scrolls
  if (!ch.stableSlots) ch.stableSlots = T.stable.start;
  for (const pet of [...ch.pets, ...ch.stable]) fixPet(ch, pet);
  J.fixJob(ch);
  if (!ch.spots || typeof ch.spots !== 'object') ch.spots = {};
  if (!Number.isInteger(ch.bank) || ch.bank < 0) ch.bank = 0;
  clampVitals(ch);
  return ch;
}

// What other players and the client are allowed to see.
function publicView(ch) {
  return { name: ch.name, race: RACES[ch.race].name, raceId: ch.race, title: title(ch), level: ch.level, job: J.jobTitle(ch.job) };
}

function selfView(ch) {
  const cls = ch.cls && CLASSES[ch.cls];
  return {
    ...ch,
    title: title(ch),
    stats: stats(ch),
    xpNext: xpForLevel(ch.level),
    skills: skills(ch).map(id => ({ id, ...SKILLS[id], mp: mpCost(ch, id) })),
    upcomingSkills: upcomingSkills(ch).map(u => ({ ...u, name: SKILLS[u.id].name })),
    className: cls ? cls.name : null,
    pathName: cls && ch.path ? cls.paths[ch.path].name : null,
    race: ch.race,
    pathPassive: (pp => pp ? { name: pp.name, text: pp.text } : null)(ch.path && D.pathPassive(ch.race, ch.path)),
    raceKit: { signature: D.RACE_KITS[ch.race].signature, passive: D.RACE_KITS[ch.race].passiveText, twist: D.RACE_KITS[ch.race].twistText },
    classPreview: !ch.cls ? Object.fromEntries(Object.keys(CLASSES).map(c => [c, D.classKit(ch.race, c).map(([id, level]) => ({ id, level, name: SKILLS[id].name }))])) : null,
    pathPreview: ch.cls && !ch.path ? Object.fromEntries(Object.keys(CLASSES[ch.cls].paths).map(pt => [pt, D.pathKit(ch.race, pt).map(([id, level]) => ({ id, level, name: SKILLS[id].name }))])) : null,
    canChooseClass: !ch.cls && ch.level >= D.CLASS_LEVEL,
    canChoosePath: !!ch.cls && !ch.path && ch.level >= D.PATH_LEVEL,
    restSpotName: D.REST_SPOTS[ch.restSpot].name,
    pets: (ch.pets || []).map(pet => petView(ch, pet)),
    stable: (ch.stable || []).map(pet => petView(ch, pet)),
    stableSlots: stableSlots(ch), nextStableCost: nextStableCost(ch), maxPets: MAX_PETS,
    ...J.jobView(ch),
    breeder: require('./breeder').view(ch, T),
  };
}

class GameError extends Error {}

// Damage of one hit under the class-armor rule (see ARMOR in data.js).
function armorHit(power, def, rng, pen = 0, tough = 0) {
  def *= 1 - Math.min(D.ARMOR.maxPen, Math.max(0, pen - tough));
  const base = power > def ? power - def : power * D.ARMOR.graze;
  return Math.max(1, Math.round(base * (0.85 + rng() * 0.3)));
}

// Penetration a skill adds: its own `pierce`, or a bonus per extra hit.
function skillPen(sk) {
  if (!sk) return 0;
  if (sk.pierce != null) return sk.pierce;
  const hits = sk.hits || 1;
  return Math.min(D.ARMOR.multiHitMax, D.ARMOR.perHitPen * (hits - 1));
}
const classPen = cls => (D.ARMOR[cls || 'novice'] || D.ARMOR.novice).pen;
const classTough = cls => (D.ARMOR[cls || 'novice'] || D.ARMOR.novice).tough;

// Attack of a summoned spirit beast (stats = your computed stats).
function spiritAtk(p, level) {
  const e = k => effective(p[k]);
  return 0.3 * p.atk + 0.6 * e('luk') + 0.5 * e('spi') + 0.4 * level;
}

module.exports = { spiritAtk, armorHit, skillPen, classPen, classTough,
  createCharacter, stats, baseStats, effective, promotionBonus, title, skills, skillTrack, mpCost, gainXp, loseXp, xpForLevel,
  spendPoints, resetPoints, chooseClass, choosePath, chooseJob, gainJobXp,
  addItem, removeItem, equip, unequip, rest, clampVitals, publicView, selfView, validName, load,
  GameError, MAX_PETS, STAT_KEYS, petStats, petMoves, takePet, receivePet, petRoom, petSummary, addBond, breedPets, breedPair, hatchEgg, breedFee, rollBabyQuality, findPet, feedPet, makePet, buyStableSlot, stablePet, unstablePet, roomForPet, nextStableCost, petGainXp, petMaxLevel, petXpForLevel, petView, fixPet,
};
