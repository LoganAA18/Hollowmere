// All game content lives here so it can be expanded without touching the engine.
// Every name and description in this file is original to Hollowmere.

// ---------------------------------------------------------------------------
// TUNING: the numbers most likely to change while we balance the game.
// ---------------------------------------------------------------------------
const STAT_RULES = {
  keys: ['str', 'agi', 'int', 'vit', 'spi', 'luk'],
  names: { str: 'Strength', agi: 'Agility', int: 'Intellect', vit: 'Vitality', spi: 'Spirit', luk: 'Luck' },
  start: 5,            // every stat starts here at level 1
  pointsPerLevel: 5,   // points to spend on each level up (about 495 by Lv100)
  cap: 150,            // most a stat can reach from its start + your own points
  softCap: 100,        // past this total, each point counts for less...
  softCapRate: 0.5,    // ...this much (0.5 = half)
  maxDodge: 0.40,      // dodge chance never goes above this
  maxCrit: 0.50,       // critical hit chance never goes above this
};

// Bonus stats for each promotion. They go on top of the cap.
// stage 'class' bonuses follow your class's focus, 'path' bonuses your path's focus.
const PROMOTIONS = [
  { level: 10, bonus: 5, stage: 'class' },
  { level: 25, bonus: 10, stage: 'path' },
  { level: 50, bonus: 15, stage: 'path' },
  { level: 75, bonus: 20, stage: 'path' },
  { level: 100, bonus: 25, stage: 'path' },
];
const CLASS_LEVEL = 10;  // pick a class
const PATH_LEVEL = 25;   // pick a path

// What a lost fight costs. XP loss is a share of the XP needed for your next
// level, and never takes you below the start of your current level.
const DEFEAT = { goldLoss: 0.10, xpLoss: 0.05 };

// Places where you can rest. You wake at the last one you used after losing a fight.
const REST_SPOTS = {
  reedhaven_inn: { name: 'the Wick & Willow Inn', town: 'Reedhaven' },
};
const DEFAULT_REST_SPOT = 'reedhaven_inn';

// The item that refunds every spent stat point (one free reset comes with your path).
const RESET_ITEM = 'unwinding';


// ---------------------------------------------------------------------------
// COMBAT: status effects and skills.
// ---------------------------------------------------------------------------
// Status effects. turns = how many of the target's turns it lasts.
const EFFECTS = {
  poison: { name: 'Poisoned', bad: true, desc: 'Loses 6% of max HP each turn.' },
  bleed:  { name: 'Bleeding', bad: true, desc: 'Takes damage each turn based on who cut it.' },
  stun:   { name: 'Stunned',  bad: true, desc: 'Skips its next turn.' },
  slow:   { name: 'Slowed',   bad: true, desc: 'Acts later in the turn order.' },
  guard:  { name: 'Guarded',  desc: 'The next hit taken is halved.' },
  harden: { name: 'Hardened', desc: 'Defense up by half.' },
  evade:  { name: 'Evasive',  desc: 'Much harder to hit.' },
  regen:  { name: 'Mending',  desc: 'Heals a little each turn.' },
};

// Skills. target: 'foe' (one), 'allFoes', or 'self'.
// power = damage multiplier, magic = uses Spell power and ignores armor,
// heal = { pct of max HP, spi = per point of Spirit }, effect = status it can cause.
const SKILLS = {
  // Novice
  steady:    { name: 'Steady Strike', mp: 3, target: 'foe', power: 1.4, desc: 'A careful, heavier swing.' },
  patchup:   { name: 'Patch Up', mp: 4, target: 'self', heal: { pct: 0.2, spi: 1 }, desc: 'Bind your wounds: heal about a fifth of your HP.' },
  // Warden
  bulwark:   { name: 'Bulwark Strike', mp: 4, target: 'foe', power: 1.3, self: { id: 'guard', turns: 2 }, desc: 'A shield blow that also halves the next hit you take.' },
  shieldbash:{ name: 'Shield Bash', mp: 6, target: 'foe', power: 1.0, effect: { id: 'stun', turns: 1, chance: 0.6 }, desc: 'Often stuns the target for a turn.' },
  ironhide:  { name: 'Iron Hide', mp: 5, target: 'self', self: { id: 'harden', turns: 3 }, desc: 'Defense up by half for 3 turns.' },
  fortify:   { name: 'Fortify', mp: 8, target: 'self', heal: { pct: 0.15, spi: 1 }, self: { id: 'regen', turns: 3, pct: 0.06 }, desc: 'Guardian. Heal now and keep mending for 3 turns.' },
  cleave:    { name: 'Cleave', mp: 8, target: 'allFoes', power: 0.9, desc: 'Warbringer. One wide swing hits every foe.' },
  // Duelist
  flurry:    { name: 'Flurry', mp: 5, target: 'foe', power: 0.75, hits: 3, desc: 'Three quick cuts in a single turn.' },
  rend:      { name: 'Rend', mp: 5, target: 'foe', power: 0.9, effect: { id: 'bleed', turns: 3, chance: 1 }, desc: 'A deep cut that bleeds for 3 turns.' },
  quickstep: { name: 'Quickstep', mp: 4, target: 'self', self: { id: 'evade', turns: 2 }, desc: 'Much harder to hit for 2 turns.' },
  whirlwind: { name: 'Whirlwind', mp: 9, target: 'allFoes', power: 0.8, hits: 2, desc: 'Bladedancer. Spin through every foe, twice.' },
  drain:     { name: 'Blood Drain', mp: 8, target: 'foe', power: 1.4, drain: 0.5, desc: 'Bloodreaver. Heal for half the damage dealt.' },
  // Arcanist
  wisplance: { name: 'Wisp Lance', mp: 6, target: 'foe', power: 2.0, magic: true, desc: 'A spear of marsh-light that ignores armor.' },
  frostbind: { name: 'Frostbind', mp: 6, target: 'foe', power: 1.2, magic: true, effect: { id: 'slow', turns: 3, chance: 1 }, desc: 'Chilling light that slows the target.' },
  mend:      { name: 'Mend', mp: 7, target: 'self', heal: { pct: 0.25, spi: 2 }, desc: 'Heal yourself. Stronger with Spirit.' },
  starfall:  { name: 'Starfall', mp: 12, target: 'allFoes', power: 1.3, magic: true, desc: 'Lightbinder. Falling lights strike every foe.' },
  renew:     { name: 'Renew', mp: 9, target: 'self', heal: { pct: 0.2, spi: 2 }, self: { id: 'regen', turns: 4, pct: 0.08 }, desc: 'Mender. A big heal that keeps mending for 4 turns.' },
  // Stalker
  pinshot:   { name: 'Pinning Shot', mp: 5, target: 'foe', power: 1.5, tameBoost: 0.15, desc: 'A precise arrow that makes the target easier to tame.' },
  venomshot: { name: 'Venom Arrow', mp: 5, target: 'foe', power: 1.0, effect: { id: 'poison', turns: 4, chance: 1 }, desc: 'Poisons the target for 4 turns.' },
  volley:    { name: 'Volley', mp: 8, target: 'allFoes', power: 0.75, desc: 'Rain arrows on every foe.' },
  packcall:  { name: 'Call the Pack', mp: 7, target: 'foe', petStrikes: 2, desc: 'Beastcaller. Your companion strikes twice right now.' },
  aimedshot: { name: 'Aimed Shot', mp: 9, target: 'foe', power: 2.4, critBonus: 0.3, desc: 'Deadeye. A slow, deadly shot with a high critical chance.' },
};

// ---------------------------------------------------------------------------
// The eight peoples of Hollowmere. Each has a level 1 sprite in client/sprites/races/<id>.png.
// bonus = extra stat points on top of the starting 5 (6 points each, so races stay even).
// ---------------------------------------------------------------------------
const RACES = {
  human: {
    name: 'Human',
    blurb: 'River-town folk who settled the marsh. Adaptable and steady in all things.',
    bonus: { str: 1, agi: 1, int: 1, vit: 1, spi: 1, luk: 1 },
    perk: 'Quick learners: +10% XP from fights.', xpMult: 1.1,
  },
  elf: {
    name: 'Elf',
    blurb: 'Keen-eyed wanderers of the old groves. Light on their feet and quick of mind.',
    bonus: { agi: 3, int: 2, spi: 1 },
  },
  dwarf: {
    name: 'Dwarf',
    blurb: 'Broad, bearded hill-smiths. Slow to move and slower to fall.',
    bonus: { vit: 3, str: 2, luk: 1 },
  },
  orc: {
    name: 'Orc',
    blurb: 'Small, tusked and fierce. Orcs trust strength above all and hit hard.',
    bonus: { str: 4, vit: 2 },
  },
  dragonoid: {
    name: 'Dragonoid',
    blurb: 'Scaled folk with old fire in their blood. Hardy hides and heavy claws.',
    bonus: { str: 2, vit: 2, int: 2 },
  },
  fae: {
    name: 'Fae',
    blurb: 'Winged spirits of the reeds and lamplight. Fragile, but full of magic.',
    bonus: { int: 2, spi: 2, luk: 2 },
  },
  revenant: {
    name: 'Revenant',
    blurb: 'The drowned dead who walked back out of the mere. They feel little pain.',
    bonus: { int: 3, spi: 2, vit: 1 },
  },
  automaton: {
    name: 'Automaton',
    blurb: 'Brass-and-oak walkers built by a forgotten guild. Sturdy as a city gate.',
    bonus: { vit: 4, str: 1, int: 1 },
  },
};

// Race ids from v0.1, mapped to the closest current race so old saves still load.
const LEGACY_RACES = { vael: 'human', thornkin: 'dwarf', cindrel: 'dragonoid', grimhide: 'orc' };

// Everyone starts as a Novice until they pick a class at level 10.
const NOVICE = {
  name: 'Novice',
  skills: [['steady', 1], ['patchup', 5]],
  mods: { hp: 1, mp: 1 },
};

// Classes (picked at Lv10) and their two paths (picked at Lv25).
// focus = how promotion bonus points are split between stats.
// forms = titles at Lv 25, 50, 75, 100. raceForms swaps in a people's own names.
const CLASSES = {
  warden: {
    name: 'Warden',
    blurb: 'Shield-bearer who holds the line and outlasts anything.',
    mods: { hp: 1.25, mp: 0.8 },
    focus: { vit: 0.6, str: 0.4 },
    skills: [['bulwark', 10], ['shieldbash', 14], ['ironhide', 18]],
    paths: {
      guardian: { name: 'Guardian', blurb: 'An unbreakable wall for the party.', focus: { vit: 0.6, spi: 0.2, str: 0.2 }, skills: [['fortify', 25]],
        forms: ['Bulwark', 'Bastion', 'Aegis', 'Last Wall'],
        raceForms: { elf: ['Rootguard', 'Thornwall', 'Elderbark', 'Worldroot'], dwarf: ['Stoneguard', 'Granitewall', 'Mountainheart', 'Everstone'] } },
      warbringer: { name: 'Warbringer', blurb: 'Heavy armor, heavier blows.', focus: { str: 0.5, vit: 0.5 }, skills: [['cleave', 25]],
        forms: ['Ironclad', 'Warbringer', 'Siegebreaker', 'Earthsunder'],
        raceForms: { elf: ['Silverthorn', 'Moonbreaker', 'Eclipse Knight', 'Moonfall'], dwarf: ['Hammerhand', 'Thunderforge', 'Stormanvil', 'Skyhammer'] } },
    },
  },
  duelist: {
    name: 'Duelist',
    blurb: 'Twin-blade fighter who strikes fast and often.',
    mods: { hp: 1.05, mp: 0.9 },
    focus: { agi: 0.6, str: 0.4 },
    skills: [['flurry', 10], ['rend', 14], ['quickstep', 18]],
    paths: {
      bladedancer: { name: 'Bladedancer', blurb: 'Speed and many hits.', focus: { agi: 0.6, str: 0.3, luk: 0.1 }, skills: [['whirlwind', 25]],
        forms: ['Whirlblade', 'Bladedancer', 'Stormblade', 'Edge Sovereign'],
        raceForms: { elf: ['Leafdancer', 'Windsong', 'Galeblade', 'Thousand Leaves'], dwarf: ['Axespinner', 'Chainwhirl', 'Cinderstep', 'Starsteel Tempest'] } },
      bloodreaver: { name: 'Bloodreaver', blurb: 'Bleeds and life-stealing strikes.', focus: { str: 0.6, agi: 0.3, vit: 0.1 }, skills: [['drain', 25]],
        forms: ['Cutthroat', 'Bloodreaver', 'Crimson Wraith', 'Sanguine Lord'],
        raceForms: { elf: ['Nightshade', 'Thornreaver', 'Witherkin', 'Nightbloom'], dwarf: ['Berserker', 'Bloodbeard', 'Ragebear', 'Wrathborn'] } },
    },
  },
  arcanist: {
    name: 'Arcanist',
    blurb: 'Scholar of the marsh-lights who bends them into fire and frost.',
    mods: { hp: 0.85, mp: 1.3 },
    focus: { int: 0.7, spi: 0.3 },
    skills: [['wisplance', 10], ['frostbind', 14], ['mend', 18]],
    paths: {
      lightbinder: { name: 'Lightbinder', blurb: 'Raw spell damage.', focus: { int: 0.8, spi: 0.2 }, skills: [['starfall', 25]],
        forms: ['Wispcaller', 'Lightbinder', 'Starweaver', 'Lumen Archon'],
        raceForms: { elf: ['Moonwhisper', 'Frostmoon', 'Aurora Sage', 'Starborn Oracle'], dwarf: ['Runecarver', 'Gemcaller', 'Crystalseer', 'Deepcrown'] } },
      mender: { name: 'Mender', blurb: 'Healing and protection.', focus: { spi: 0.6, int: 0.3, vit: 0.1 }, skills: [['renew', 25]],
        forms: ['Mender', 'Lifebinder', 'Dawnsinger', 'Everbloom'],
        raceForms: { elf: ['Dewtender', 'Bloomweaver', 'Wellspring Chanter', 'Springheart'], dwarf: ['Brewmender', 'Hearthkeeper', 'Hearthsinger', 'Everhearth'] } },
    },
  },
  stalker: {
    name: 'Stalker',
    blurb: 'Bow-hunter and beast-reader. Best at taming wild creatures.',
    mods: { hp: 1, mp: 1 },
    focus: { agi: 0.4, str: 0.3, luk: 0.3 },
    skills: [['pinshot', 10], ['venomshot', 14], ['volley', 18]],
    tameBonus: 0.15,
    paths: {
      beastcaller: { name: 'Beastcaller', blurb: 'Stronger companions and taming.', focus: { luk: 0.4, spi: 0.3, agi: 0.3 }, skills: [['packcall', 25]],
        forms: ['Trapper', 'Beastcaller', 'Wildlord', 'Wildheart'],
        raceForms: { elf: ['Glade Tracker', 'Skycaller', 'Moonpack Ranger', 'Wildsoul'], dwarf: ['Cragtracker', 'Ramcaller', 'Burrowmaster', 'Mountainsoul'] } },
      deadeye: { name: 'Deadeye', blurb: 'Long-range critical shots.', focus: { agi: 0.5, str: 0.3, luk: 0.2 }, skills: [['aimedshot', 25]],
        forms: ['Sharpshot', 'Deadeye', 'Windpiercer', 'Starfall Archer'],
        raceForms: { elf: ['Silverstring', 'Farsight', 'Galewing', 'Sunpiercer'], dwarf: ['Boltslinger', 'Brassight', 'Ballistar', 'Runeshot'] } },
    },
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
  // special
  unwinding: { name: 'Unwinding Draught', type: 'special', price: 300, desc: 'Returns every stat point you spent so you can place them again.' },
  ironmail: { name: 'Bog Iron Mail', type: 'armor', stats: { def: 4, hp: 12 }, price: 110, desc: '+4 DEF, +12 HP' },
};

// Monsters. tameRate is the base chance at 0% HP; it scales down as HP rises.
const MONSTERS = {
  sludgepup: { name: 'Sludgepup', level: 1, hp: 22, str: 4, def: 1, agi: 3, xp: 8, gold: [2, 6],
    drops: [['reed', 0.6], ['tonic', 0.1]], tameRate: 0.6, inflicts: { id: 'poison', turns: 3, chance: 0.2 } },
  reedskulk: { name: 'Reedskulk', level: 2, hp: 30, str: 6, def: 2, agi: 5, xp: 12, gold: [4, 9],
    drops: [['reed', 0.5], ['hide', 0.4]], tameRate: 0.45, inflicts: { id: 'bleed', turns: 2, chance: 0.2 } },
  mirebeetle: { name: 'Mire Beetle', level: 3, hp: 42, str: 7, def: 5, agi: 2, xp: 18, gold: [6, 12],
    drops: [['hide', 0.5], ['ore', 0.25]], tameRate: 0.4 },
  gnarlboar: { name: 'Gnarlboar', level: 5, hp: 60, str: 10, def: 4, agi: 4, xp: 30, gold: [10, 20],
    drops: [['fang', 0.5], ['hide', 0.5], ['rustblade', 0.05]], tameRate: 0.3 },
  wispling: { name: 'Wispling', level: 6, hp: 48, str: 12, def: 3, agi: 9, xp: 36, gold: [12, 24], magic: true,
    drops: [['shard', 0.5], ['ether', 0.2], ['wispwand', 0.04]], tameRate: 0.25, inflicts: { id: 'slow', turns: 2, chance: 0.3 } },
  bogwarden: { name: 'Drowned Sentinel', level: 9, hp: 140, str: 16, def: 8, agi: 4, xp: 110, gold: [40, 70],
    drops: [['ore', 0.9], ['shard', 0.6], ['ironmail', 0.1]], tameRate: 0.08, boss: true, inflicts: { id: 'stun', turns: 1, chance: 0.2 } },
};

const ZONES = {
  mossbarrow: {
    name: 'Mossbarrow Fen', minLevel: 1,
    blurb: 'Shallow pools and reed beds just past the town gate.',
    monsters: [['sludgepup', 5], ['reedskulk', 4], ['mirebeetle', 2]],
    groupSize: [[1, 9], [2, 1]], // [how many, weight]; gentle for new players
  },
  gloamwood: {
    name: 'Gloamwood Edge', minLevel: 4,
    blurb: 'Twisted trees where the marsh-lights drift after dusk.',
    monsters: [['mirebeetle', 3], ['gnarlboar', 4], ['wispling', 3]],
    groupSize: [[1, 5], [2, 4], [3, 1]],
  },
  sunkenspire: {
    name: 'Sunken Spire', minLevel: 8,
    blurb: 'A half-drowned tower. Something old still keeps watch.',
    monsters: [['wispling', 4], ['gnarlboar', 3], ['bogwarden', 1]],
    groupSize: [[1, 4], [2, 4], [3, 2]],
  },
};

// The town NPC trader. Prices come from ITEMS; selling pays 40%.
const SHOP = ['tonic', 'ether', 'lure', 'rustblade', 'reedbow', 'wispwand', 'hidevest', 'unwinding'];
const SELL_RATE = 0.4;

const TOWN = {
  name: 'Reedhaven',
  blurb: 'A lamp-lit market town built on stilts above the fen.',
};

module.exports = {
  STAT_RULES, PROMOTIONS, CLASS_LEVEL, PATH_LEVEL, DEFEAT, REST_SPOTS, DEFAULT_REST_SPOT, RESET_ITEM, NOVICE, EFFECTS, SKILLS,
  RACES, LEGACY_RACES, CLASSES, ITEMS, MONSTERS, ZONES, SHOP, SELL_RATE, TOWN };
