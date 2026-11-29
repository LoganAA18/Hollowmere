// All game content lives here so it can be expanded without touching the engine.
// Every name and description in this file is original to Hollowmere.

// The eight peoples of Hollowmere. Each has a level 1 sprite in client/sprites/races/<id>.png.
const RACES = {
  human: {
    name: 'Human',
    blurb: 'River-town folk who settled the marsh. Adaptable and steady in all things.',
    bonus: { hp: 4, str: 1, int: 1, agi: 1, def: 1 },
  },
  elf: {
    name: 'Elf',
    blurb: 'Keen-eyed wanderers of the old groves. Light on their feet and quick of mind.',
    bonus: { agi: 3, int: 1, hp: -2 },
  },
  dwarf: {
    name: 'Dwarf',
    blurb: 'Broad, bearded hill-smiths. Slow to move and slower to fall.',
    bonus: { hp: 10, def: 3, agi: -1 },
  },
  orc: {
    name: 'Orc',
    blurb: 'Small, tusked and fierce. Orcs trust strength above all and hit hard.',
    bonus: { str: 3, hp: 6, int: -1 },
  },
  dragonoid: {
    name: 'Dragonoid',
    blurb: 'Scaled folk with old fire in their blood. Hardy hides and heavy claws.',
    bonus: { str: 2, def: 2, hp: 4, agi: -1 },
  },
  fae: {
    name: 'Fae',
    blurb: 'Winged spirits of the reeds and lamplight. Fragile, but full of magic.',
    bonus: { int: 3, mp: 6, agi: 1, hp: -4 },
  },
  revenant: {
    name: 'Revenant',
    blurb: 'The drowned dead who walked back out of the mere. They feel little pain.',
    bonus: { def: 2, int: 2, mp: 4, hp: -2 },
  },
  automaton: {
    name: 'Automaton',
    blurb: 'Brass-and-oak walkers built by a forgotten guild. Sturdy as a city gate.',
    bonus: { def: 4, hp: 8, agi: -2 },
  },
};

// Race ids from v0.1, mapped to the closest current race so old saves still load.
const LEGACY_RACES = { vael: 'human', thornkin: 'dwarf', cindrel: 'dragonoid', grimhide: 'orc' };

// Each class starts at level 1 and evolves at level 10 into an advanced form.
const CLASSES = {
  warden: {
    name: 'Warden',
    blurb: 'Shield-bearer who holds the line and outlasts anything.',
    base: { hp: 44, mp: 10, str: 6, int: 2, agi: 3, def: 7 },
    growth: { hp: 9, mp: 1, str: 2, int: 0.5, agi: 1, def: 2 },
    skill: { id: 'bulwark', name: 'Bulwark Strike', mp: 4, power: 1.3, guard: true,
      desc: 'A shield blow that also halves the next hit you take.' },
    evolvesTo: { level: 10, name: 'Bastion' },
  },
  duelist: {
    name: 'Duelist',
    blurb: 'Twin-blade fighter who strikes fast and often.',
    base: { hp: 34, mp: 12, str: 6, int: 3, agi: 7, def: 3 },
    growth: { hp: 6, mp: 1.5, str: 2, int: 0.5, agi: 2, def: 1 },
    skill: { id: 'flurry', name: 'Flurry', mp: 5, power: 0.75, hits: 3,
      desc: 'Three quick cuts in a single turn.' },
    evolvesTo: { level: 10, name: 'Bladedancer' },
  },
  arcanist: {
    name: 'Arcanist',
    blurb: 'Scholar of the marsh-lights who bends them into fire and frost.',
    base: { hp: 28, mp: 26, str: 2, int: 8, agi: 4, def: 2 },
    growth: { hp: 5, mp: 3, str: 0.5, int: 2.5, agi: 1, def: 0.5 },
    skill: { id: 'wisplance', name: 'Wisp Lance', mp: 6, power: 2.0, magic: true,
      desc: 'A spear of marsh-light that ignores armor.' },
    evolvesTo: { level: 10, name: 'Lightbinder' },
  },
  stalker: {
    name: 'Stalker',
    blurb: 'Bow-hunter and beast-reader. Best at taming wild creatures.',
    base: { hp: 32, mp: 14, str: 5, int: 4, agi: 6, def: 3 },
    growth: { hp: 6, mp: 1.5, str: 1.5, int: 1, agi: 2, def: 1 },
    skill: { id: 'pinshot', name: 'Pinning Shot', mp: 5, power: 1.5, tameBoost: true,
      desc: 'A precise arrow that makes the target easier to tame.' },
    tameBonus: 0.15,
    evolvesTo: { level: 10, name: 'Beastcaller' },
  },
};

const ITEMS = {
  // consumables
  tonic: { name: 'Marsh Tonic', type: 'consumable', heal: 30, price: 12, desc: 'Restores 30 HP.' },
  ether: { name: 'Glow Draught', type: 'consumable', mana: 15, price: 18, desc: 'Restores 15 MP.' },
  lure: { name: 'Bait Lure', type: 'consumable', tame: 0.2, price: 25, desc: 'Raises the tame chance in a fight.' },
  // materials
  reed: { name: 'Bogreed Fiber', type: 'material', price: 3, desc: 'Tough reed used in crafting.' },
  hide: { name: 'Mudhide Scrap', type: 'material', price: 5, desc: 'A scrap of rough hide.' },
  fang: { name: 'Gnarlfang', type: 'material', price: 8, desc: 'A curved fang, still sharp.' },
  shard: { name: 'Wisp Shard', type: 'material', price: 14, desc: 'Glass that still glows faintly.' },
  ore: { name: 'Bog Iron', type: 'material', price: 10, desc: 'Lumpy iron dredged from the marsh.' },
  // gear
  rustblade: { name: 'Rusted Shortblade', type: 'weapon', stats: { str: 2 }, price: 30, desc: '+2 STR' },
  reedbow: { name: 'Reed Bow', type: 'weapon', stats: { str: 1, agi: 2 }, price: 40, desc: '+1 STR, +2 AGI' },
  wispwand: { name: 'Wisp Wand', type: 'weapon', stats: { int: 3 }, price: 45, desc: '+3 INT' },
  ironmace: { name: 'Bog Iron Mace', type: 'weapon', stats: { str: 4 }, price: 90, desc: '+4 STR' },
  hidevest: { name: 'Mudhide Vest', type: 'armor', stats: { def: 2, hp: 6 }, price: 35, desc: '+2 DEF, +6 HP' },
  ironmail: { name: 'Bog Iron Mail', type: 'armor', stats: { def: 4, hp: 12 }, price: 110, desc: '+4 DEF, +12 HP' },
};

// Monsters. tameRate is the base chance at 0% HP; it scales down as HP rises.
const MONSTERS = {
  sludgepup: { name: 'Sludgepup', level: 1, hp: 22, str: 4, def: 1, agi: 3, xp: 8, gold: [2, 6],
    drops: [['reed', 0.6], ['tonic', 0.1]], tameRate: 0.6 },
  reedskulk: { name: 'Reedskulk', level: 2, hp: 30, str: 6, def: 2, agi: 5, xp: 12, gold: [4, 9],
    drops: [['reed', 0.5], ['hide', 0.4]], tameRate: 0.45 },
  mirebeetle: { name: 'Mire Beetle', level: 3, hp: 42, str: 7, def: 5, agi: 2, xp: 18, gold: [6, 12],
    drops: [['hide', 0.5], ['ore', 0.25]], tameRate: 0.4 },
  gnarlboar: { name: 'Gnarlboar', level: 5, hp: 60, str: 10, def: 4, agi: 4, xp: 30, gold: [10, 20],
    drops: [['fang', 0.5], ['hide', 0.5], ['rustblade', 0.05]], tameRate: 0.3 },
  wispling: { name: 'Wispling', level: 6, hp: 48, str: 12, def: 3, agi: 9, xp: 36, gold: [12, 24], magic: true,
    drops: [['shard', 0.5], ['ether', 0.2], ['wispwand', 0.04]], tameRate: 0.25 },
  bogwarden: { name: 'Drowned Sentinel', level: 9, hp: 140, str: 16, def: 8, agi: 4, xp: 110, gold: [40, 70],
    drops: [['ore', 0.9], ['shard', 0.6], ['ironmail', 0.1]], tameRate: 0.08, boss: true },
};

const ZONES = {
  mossbarrow: {
    name: 'Mossbarrow Fen', minLevel: 1,
    blurb: 'Shallow pools and reed beds just past the town gate.',
    monsters: [['sludgepup', 5], ['reedskulk', 4], ['mirebeetle', 2]],
  },
  gloamwood: {
    name: 'Gloamwood Edge', minLevel: 4,
    blurb: 'Twisted trees where the marsh-lights drift after dusk.',
    monsters: [['mirebeetle', 3], ['gnarlboar', 4], ['wispling', 3]],
  },
  sunkenspire: {
    name: 'Sunken Spire', minLevel: 8,
    blurb: 'A half-drowned tower. Something old still keeps watch.',
    monsters: [['wispling', 4], ['gnarlboar', 3], ['bogwarden', 1]],
  },
};

// The town NPC trader. Prices come from ITEMS; selling pays 40%.
const SHOP = ['tonic', 'ether', 'lure', 'rustblade', 'reedbow', 'wispwand', 'hidevest'];
const SELL_RATE = 0.4;

const TOWN = {
  name: 'Reedhaven',
  blurb: 'A lamp-lit market town built on stilts above the fen.',
};

module.exports = { RACES, LEGACY_RACES, CLASSES, ITEMS, MONSTERS, ZONES, SHOP, SELL_RATE, TOWN };
