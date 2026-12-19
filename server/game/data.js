// All game content lives here so it can be expanded without touching the engine.
// Every name and description in this file is original to Hollowmere.

// ---------------------------------------------------------------------------
// TUNING: the numbers most likely to change while we balance the game.
// ---------------------------------------------------------------------------
const STAT_RULES = {
  keys: ['str', 'agi', 'int', 'vit', 'dex', 'spi', 'luk'],
  names: { str: 'Strength', agi: 'Agility', int: 'Intellect', vit: 'Vitality', dex: 'Dexterity', spi: 'Spirit', luk: 'Luck' },
  start: 5,            // every stat starts here at level 1
  pointsPerLevel: 5,   // points to spend on each level up (about 495 by Lv100)
  cap: 200,            // most a stat can reach from its start + your own points (Logan, 2026-12-19: was 150)
  softCap: 100,        // past this total, each point counts for less...
  softCapRate: 0.5,    // ...this much (0.5 = half)
  maxDodge: 0.40,      // dodge chance never goes above this (room for gear and abilities later)
  dodgePerAgi: 0.0004, // dodge from stats is kept very low until equipment exists
  dodgePerLuk: 0.0001,
  statDodgeMax: 0.08,  // most dodge your stats alone can give (8%)
  maxCrit: 0.50,       // critical hit chance never goes above this
};

// Taming rules (design doc "Hollowmere taming and companions", Logan 2026-12-18).
// Odds are never shown to the player; the fight log gives hints instead.
const TAME = {
  cap: 0.90,                 // never a sure thing
  hpWeight: 0.85,            // HP factor = 1 - hpWeight x HP left
  lowHpBelow: 0.25,          // under this much HP...
  lowHpMult: 1.25,           // ...the odds get this extra boost
  eliteMult: 0.5,            // elites tame at half odds (bosses never)
  levelGapPenalty: 0.04,     // minus this per level the monster is above you
  disabledBonus: 0.10,       // bonus while the monster is stunned, frozen, dazed or slowed (rooted)
  disabledEffects: ['stun', 'freeze', 'daze', 'slow'],
  eliteFlee: 0.10,           // extra chance an elite runs off after a miss
  // Hidden quality, rolled the first time you try to tame a monster, kept if it joins you.
  // weight: share of wild monsters; flee: chance it runs off after a missed tame; growth: stat points per level (step 2+).
  qualities: [
    { id: 'common',    name: 'Common',    weight: 0.60,  flee: 0.05, growth: 3.0 },
    { id: 'uncommon',  name: 'Uncommon',  weight: 0.25,  flee: 0.10, growth: 3.3 },
    { id: 'rare',      name: 'Rare',      weight: 0.11,  flee: 0.15, growth: 3.6 },
    { id: 'notable',   name: 'Notable',   weight: 0.035, flee: 0.25, growth: 3.9 },
    { id: 'legendary', name: 'Legendary', weight: 0.005, flee: 0.35, growth: 4.35 },
    { id: 'mythic',    name: 'Mythic',    weight: 0,     flee: 0.35, growth: 4.8 }, // never wild: evolving or breeding only
  ],
  // ---- companions (step 2) ----
  // Max companion level by quality. Below Lv 100 a companion is also capped at your level.
  maxLevel: { common: 100, uncommon: 100, rare: 100, notable: 100, legendary: 125, mythic: 200 },
  petXpShare: 0.5,           // companions earn half the XP of each fight they're in
  xpPast100Mult: 3,          // levels past 100 need this many times the XP
  tamerBonus: 0.10,          // share of your Spirit + Luck added to every companion's stat total
  petHpMult: 0.8,            // companion HP = player HP formula x this
  koRecover: 0.5,            // a knocked-out companion is back at this share of HP after the fight
  targetChance: { tank: 0.5, default: 0.25 }, // chance a monster's basic attack goes at your companion
  protectDraw: 0.25,         // Protect stance: this much more often the monster goes for your companion instead of you
  stances: ['attack', 'follow', 'protect'],
  // Town stable (step 4): a gold sink. Starts with 2 spaces; each extra space costs more.
  stable: { start: 2, max: 30, priceBase: 250 }, // space n (3rd and up) costs priceBase x (n - 2)^2
  // Breeding: two of the same species give an egg (Logan 2026-12-18; numbers from the design doc).
  breed: {
    minLevel: 25, minBond: 5,
    feePerLevel: 20,          // gold = feePerLevel x (parent A level + parent B level)
    treats: 1,                // Beast Treats used
    hatchMs: 8 * 3600e3,      // the egg hatches after 8 real hours
    restMs: 3 * 24 * 3600e3,  // each parent rests 3 days after breeding
    lifetime: 5,              // times a companion can breed
    maxEggs: 3,               // eggs waiting at once
    up: 0.20, same: 0.50,     // baby quality: one step above the better parent / same as better / else same as weaker
    mythicFromLegendary: 0.02, // two Legendary parents: chance of a Mythic baby (otherwise Legendary)
  },
  movesAtStart: 1,
  // Bond (step 5): 1-10. Points from fights together and treats; bond n -> n+1 needs pointsPerLevel x n.
  bond: {
    max: 10, pointsPerLevel: 10,
    win: 1, toughWin: 3,     // per fight won together; elite or boss fights count as tough
    treat: 5,                // per Beast Treat
    secondMove: 3, statBoostAt: 5, statBoost: 0.05, thirdMove: 7, comboAt: 10,
    tradeResetTo: 1,         // a traded companion starts over with its new owner (trading comes later)
    bredStart: 3,            // babies you raise start here (breeding comes later)
  },           // wild moves a new companion knows (bond adds more in step 5)
  // How each role spreads its stat points (shares add up to 1).
  roleSpread: {
    tank:       { str: 0.20, agi: 0.10, int: 0.05, vit: 0.25, dex: 0.20, spi: 0.10, luk: 0.10 },
    brute:      { str: 0.40, agi: 0.10, int: 0.05, vit: 0.15, dex: 0.15, spi: 0.05, luk: 0.10 },
    skirmisher: { str: 0.25, agi: 0.30, int: 0.05, vit: 0.10, dex: 0.10, spi: 0.05, luk: 0.15 },
    caster:     { str: 0.05, agi: 0.15, int: 0.40, vit: 0.05, dex: 0.15, spi: 0.10, luk: 0.10 },
    support:    { str: 0.05, agi: 0.10, int: 0.20, vit: 0.15, dex: 0.10, spi: 0.30, luk: 0.10 },
    swarm:      { str: 0.20, agi: 0.20, int: 0.10, vit: 0.10, dex: 0.10, spi: 0.05, luk: 0.25 },
  },
  // Fight-log hints by how good the odds are (highest threshold first).
  hints: [
    [0.60, 'looks at you, unsure.'],
    [0.35, 'is breathing hard.'],
    [0.15, 'eyes you warily.'],
    [0, 'snarls at you.'],
  ],
};

// Class armor (on since 2026-12-12). Rules:
//   Defense = class armor + half Vitality, Ward = class ward + 0.6 Spirit
//   hit Power (attack x skill multiplier) above Defense: damage = Power - Defense
//   Power at or below Defense: a graze for `graze` of Power, so nobody is immune
// Values are [at Lv 10, at Lv 100], straight line in between (and below).
// Penetration (pen) ignores a share of the target's Defense; Toughness cancels pen:
//   effective Defense = Defense x (1 - clamp(pen - toughness, 0, maxPen))
//   pen = class pen + skill pen (+ gear later). Multi-hit skills get perHitPen for
//   every hit after the first (up to multiHitMax), so many small cuts aren't wasted on armor.
const ARMOR = {
  enabled: true,   // Logan turned it on 2026-12-12
  graze: 0.10,
  maxPen: 0.6,
  perHitPen: 0.10, multiHitMax: 0.40,
  petPen: 0.30,
  novice:   { armor: [2, 2],   ward: [2, 2],   pen: 0,    tough: 0 },
  warden:   { armor: [20, 80], ward: [8, 30],  pen: 0,    tough: 0.15 },  // heavy
  duelist:  { armor: [12, 47], ward: [5, 20],  pen: 0.10, tough: 0.05 },  // medium
  stalker:  { armor: [8, 33],  ward: [6, 25],  pen: 0.10, tough: 0 },     // light
  arcanist: { armor: [4, 14],  ward: [20, 70], pen: 0,    tough: 0 },     // cloth, strongest ward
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
// Losing a fight takes 20% of the gold you carry (Logan, 2026-12-19; was 10%). Gold in the bank is safe.
const DEFEAT = { goldLoss: 0.20, xpLoss: 0.05 };

// Places where you can rest. You wake at the last one you used after losing a fight.
const REST_SPOTS = {
  reedhaven_inn: { name: 'the Wick & Willow Inn', town: 'Reedhaven' },
};
const DEFAULT_REST_SPOT = 'reedhaven_inn';

// The item that refunds every spent stat point (one free reset comes with your path).
const RESET_ITEM = 'unwinding';


// Skills, effects and race kits live in skills-data.js.
const SK = require('./skills-data');
const B = require('./bestiary');
const G = require('./gear');
const GA = require('./gather');
const BR = require('./brew');
const SM = require('./smith');
const SC = require('./scrolls');
const MWK = require('./masterwork');

// ---------------------------------------------------------------------------
// The eight peoples of Hollowmere. Each has a level 1 sprite in client/sprites/races/<id>.png.
// bonus = extra stat points on top of the starting 5 (6 points each, so races stay even).
// ---------------------------------------------------------------------------
const RACES = {
  human: {
    name: 'Human',
    blurb: 'River-town folk who settled the marsh. Adaptable and steady in all things.',
    bonus: { str: 1, agi: 1, int: 1, vit: 1, dex: 1, spi: 1, luk: 1 },
  },
  elf: {
    name: 'Elf',
    blurb: 'Keen-eyed wanderers of the old groves. Light on their feet and quick of mind.',
    bonus: { agi: 3, int: 2, spi: 1, dex: 1 },
  },
  dwarf: {
    name: 'Dwarf',
    blurb: 'Broad, bearded hill-smiths. Slow to move and slower to fall.',
    bonus: { vit: 3, str: 2, dex: 1, luk: 1 },
  },
  orc: {
    name: 'Orc',
    blurb: 'Small, tusked and fierce. Orcs trust strength above all and hit hard.',
    bonus: { str: 4, vit: 2, dex: 1 },
  },
  dragonoid: {
    name: 'Dragonoid',
    blurb: 'Scaled folk with old fire in their blood. Hardy hides and heavy claws.',
    bonus: { str: 2, vit: 2, int: 2, dex: 1 },
  },
  fae: {
    name: 'Fae',
    blurb: 'Winged spirits of the reeds and lamplight. Fragile, but full of magic.',
    bonus: { int: 2, spi: 2, luk: 2, dex: 1 },
  },
  revenant: {
    name: 'Revenant',
    blurb: 'The drowned dead who walked back out of the mere. They feel little pain.',
    bonus: { int: 3, spi: 2, vit: 1, dex: 1 },
  },
  automaton: {
    name: 'Automaton',
    blurb: 'Brass-and-oak walkers built by a forgotten guild. Sturdy as a city gate.',
    bonus: { vit: 3, dex: 2, str: 1, int: 1 },
  },
};

// Race ids from v0.1, mapped to the closest current race so old saves still load.
const LEGACY_RACES = { vael: 'human', thornkin: 'dwarf', cindrel: 'dragonoid', grimhide: 'orc' };

// Everyone starts as a Novice until they pick a class at level 10.
const NOVICE = {
  name: 'Novice',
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
    focus: { vit: 0.35, dex: 0.25, str: 0.4 },
    paths: {
      guardian: { name: 'Guardian', blurb: 'An unbreakable wall for the party.', focus: { vit: 0.4, dex: 0.3, spi: 0.1, str: 0.2 },
        forms: ['Bulwark', 'Bastion', 'Aegis', 'Last Wall'],
        raceForms: { elf: ['Rootguard', 'Thornwall', 'Elderbark', 'Worldroot'], dwarf: ['Stoneguard', 'Granitewall', 'Mountainheart', 'Everstone'] } },
      warbringer: { name: 'Warbringer', blurb: 'Heavy armor, heavier blows.', focus: { str: 0.5, vit: 0.3, dex: 0.2 },
        forms: ['Ironclad', 'Warbringer', 'Siegebreaker', 'Earthsunder'],
        raceForms: { elf: ['Silverthorn', 'Moonbreaker', 'Eclipse Knight', 'Moonfall'], dwarf: ['Hammerhand', 'Thunderforge', 'Stormanvil', 'Skyhammer'] } },
    },
  },
  duelist: {
    name: 'Duelist',
    blurb: 'Twin-blade fighter who strikes fast and often.',
    mods: { hp: 1.15, mp: 0.9 },
    focus: { agi: 0.6, str: 0.4 },
    paths: {
      bladedancer: { name: 'Bladedancer', blurb: 'Speed and many hits.', focus: { agi: 0.6, str: 0.3, luk: 0.1 },
        forms: ['Whirlblade', 'Bladedancer', 'Stormblade', 'Edge Sovereign'],
        raceForms: { elf: ['Leafdancer', 'Windsong', 'Galeblade', 'Thousand Leaves'], dwarf: ['Axespinner', 'Chainwhirl', 'Cinderstep', 'Starsteel Tempest'] } },
      bloodreaver: { name: 'Bloodreaver', blurb: 'Bleeds and life-stealing strikes.', focus: { str: 0.6, agi: 0.3, vit: 0.1 },
        forms: ['Cutthroat', 'Bloodreaver', 'Crimson Wraith', 'Sanguine Lord'],
        raceForms: { elf: ['Nightshade', 'Thornreaver', 'Witherkin', 'Nightbloom'], dwarf: ['Berserker', 'Bloodbeard', 'Ragebear', 'Wrathborn'] } },
    },
  },
  arcanist: {
    name: 'Arcanist',
    blurb: 'Scholar of the marsh-lights who bends them into fire and frost.',
    mods: { hp: 0.85, mp: 1.15 },
    focus: { int: 0.7, spi: 0.3 },
    paths: {
      lightbinder: { name: 'Lightbinder', blurb: 'Raw spell damage.', focus: { int: 0.8, spi: 0.2 },
        forms: ['Wispcaller', 'Lightbinder', 'Starweaver', 'Lumen Archon'],
        raceForms: { elf: ['Moonwhisper', 'Frostmoon', 'Aurora Sage', 'Starborn Oracle'], dwarf: ['Runecarver', 'Gemcaller', 'Crystalseer', 'Deepcrown'] } },
      mender: { name: 'Mender', blurb: 'Healing and protection.', focus: { spi: 0.6, int: 0.3, dex: 0.1 },
        forms: ['Mender', 'Lifebinder', 'Dawnsinger', 'Everbloom'],
        raceForms: { elf: ['Dewtender', 'Bloomweaver', 'Wellspring Chanter', 'Springheart'], dwarf: ['Brewmender', 'Hearthkeeper', 'Hearthsinger', 'Everhearth'] } },
    },
  },
  stalker: {
    name: 'Stalker',
    blurb: 'Bow-hunter and beast-reader. Best at taming wild creatures.',
    mods: { hp: 1.1, mp: 1 },
    focus: { agi: 0.4, str: 0.3, luk: 0.3 },
    tameBonus: 0.15,
    paths: {
      beastcaller: { name: 'Beastcaller', blurb: 'Stronger companions and taming.', focus: { luk: 0.4, spi: 0.3, agi: 0.3 },
        forms: ['Trapper', 'Beastcaller', 'Wildlord', 'Wildheart'],
        raceForms: { elf: ['Glade Tracker', 'Skycaller', 'Moonpack Ranger', 'Wildsoul'], dwarf: ['Cragtracker', 'Ramcaller', 'Burrowmaster', 'Mountainsoul'] } },
      deadeye: { name: 'Deadeye', blurb: 'Long-range critical shots.', focus: { agi: 0.5, str: 0.3, luk: 0.2 },
        forms: ['Sharpshot', 'Deadeye', 'Windpiercer', 'Starfall Archer'],
        raceForms: { elf: ['Silverstring', 'Farsight', 'Galewing', 'Sunpiercer'], dwarf: ['Boltslinger', 'Brassight', 'Ballistar', 'Runeshot'] } },
    },
  },
};

const BASE_ITEMS = {
  // consumables
  tonic: { name: 'Marsh Tonic', type: 'consumable', heal: 30, price: 12, desc: 'Restores 30 HP.' },
  ether: { name: 'Glow Draught', type: 'consumable', mana: 15, price: 18, desc: 'Restores 15 MP.' },
  wakesalve: { name: 'Wakeroot Salve', type: 'consumable', revive: 0.3, price: 60, desc: 'Party fights: wakes a fallen friend with 30% HP.' },
  // Weakened 2026-12-19 (Logan): was +20% and stacked; now +10% and only your best lure counts per monster.
  lure: { name: 'Bait Lure', type: 'consumable', tame: 0.1, price: 25, desc: 'Toss it at a monster in a fight: +10% tame chance. Lures don\'t stack: only your best one counts.' },
  beasttreat: { name: 'Beast Treat', type: 'consumable', treat: 5, price: 40, desc: 'Feed it to a companion outside a fight to raise its bond.' },
  wildessence: { name: 'Wild Essence', type: 'material', price: 15, desc: 'What a released companion leaves behind. Used in breeding later.' },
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
  // materials, relics and boss trophies from the hunting zones
  ...B.LOOT_ITEMS,
  // gear that drops from monsters (gear.js): 10 tiers x 9 kinds x 6 rarities
  ...G.ITEMS,
  // One of One: from events, quests or blacksmithing; only one copy ever (gear.js)
  ...G.oneOfOneItems(),
  // gathering: tools, ores, gems and fish (gather.js)
  ...GA.ITEMS,
  // brewing: potions, elixirs, companion feasts (brew.js)
  ...BR.ITEMS,
  // smithing: graded gems, gem shards, forge fragments, tiered tools (smith.js)
  ...SM.ITEMS,
  // recipe scrolls for hidden recipes (scrolls.js)
  ...SC.ITEMS,
  // Masterwork scrolls and Mythic Fragments (masterwork.js)
  ...MWK.ITEMS,
};
// Gear with a maker, set gems or cracks has its own id (<base>~<maker>~<gems>~<cracks>, see
// smith.js). ITEMS looks those up on demand, so they work everywhere a normal item id does.
const ITEMS = new Proxy(BASE_ITEMS, {
  get(t, k) { if (typeof k === 'string' && !(k in t) && k.includes('~')) return SM.dynamicItem(t, k); return t[k]; },
});

// Monsters. tameRate is the base chance at 0% HP; it scales down as HP rises.
// Monsters, zones and loot live in bestiary.js. MONSTERS is a plain table of every monster
// at its home zone's middle level (companions and old saves use it); fights build monsters
// at their real level with bestiary.encounter().
const MONSTERS = B.monsterTable();
const ZONES = Object.fromEntries(Object.entries(B.ZONE_DEFS).map(([id, z]) => [id, {
  name: z.name, biome: z.biome, minLevel: z.levels[0], levels: z.levels, blurb: z.blurb,
  monsters: z.monsters, groupSize: z.groupSize, boss: z.boss,
}]));

// The town NPC trader. Prices come from ITEMS; selling pays 30% (the trading post pays better).
const SHOP = ['tonic', 'ether', 'wakesalve', 'beasttreat', 'rustblade', 'reedbow', 'wispwand', 'hidevest', 'unwinding', 'pickaxe', 'rod'];
const SELL_RATE = 0.3;

// Each NPC shop sells its own stock (shop step, 12-19). Keyed by the `shop` property on a map
// door (Port Varrow), plus 'trader' (Reedhaven's stall, also the town quick menu) and 'smithy'.
// Per the jobs design, NPCs only sell basics: tonics, tier 1 monster materials, tier 1 tools and
// Common gear of tiers 1 and 2. Ore, gems and fish come only from players, better gear from
// drops and Smiths. Every shop buys anything at SELL_RATE.
const commonGear = (kinds, tiers = [0, 1]) => tiers.flatMap(t => kinds.map(k => `g${t}_${k}_common`));
const SHOPS = {
  trader:  { name: "Odd Marten's Stall", blurb: 'Supplies, simple gear, and he buys anything.', items: SHOP },
  smithy:  { name: 'Smithy', blurb: 'Tools and plain iron.', items: ['pickaxe', 'rod', 'hide', ...commonGear(['blade', 'plate'], [0])] },
  weapons: { name: 'Ironbloom Weapons', blurb: 'Plain blades, bows, staves and totems.', items: commonGear(['blade', 'bow', 'staff', 'totem']) },
  armor:   { name: 'Stoutplate Armory', blurb: 'Plate for the front line.', items: commonGear(['plate']) },
  leather: { name: 'Tanner Hobb', blurb: 'Jerkins and hides.', items: ['hide', ...commonGear(['leather'])] },
  tailor:  { name: 'Loom & Needle', blurb: 'Robes for casters.', items: ['reed', ...commonGear(['robe'])] },
  jeweler: { name: 'Glimmer Jewels', blurb: 'Simple rings and amulets. Gems come from Miners.', items: commonGear(['ring', 'amulet']) },
  bows:    { name: 'Fletcher Quill', blurb: 'Bows and nothing but bows.', items: ['reedbow', ...commonGear(['bow'])] },
  magic:   { name: 'Tome & Taper', blurb: 'Wands, staves and a draught that unwinds your training.', items: ['wispwand', 'ether', 'unwinding', ...commonGear(['staff', 'totem'])] },
  alchemy: { name: 'The Copper Alembic', blurb: 'Basic tonics. Stronger brews come from Brewers.', items: ['tonic', 'ether', 'wakesalve'] },
  pets:    { name: 'Pet Emporium', blurb: 'Treats for your companion.', items: ['beasttreat'] },
  stables: { name: 'Wind & Hoof Stables', blurb: 'Treats for the road. Buy stable spaces on your Hero page.', items: ['beasttreat'] },
  bazaar:  { name: 'Bazaar stall', blurb: 'A little of everything.', items: ['tonic', 'ether', 'reed', 'hide'] },
};
for (const s of Object.values(SHOPS)) s.items = s.items.filter(id => BASE_ITEMS[id]);

// The trading post (jobs step J7). A listing runs for a paid time; the fee is a share of the
// asking price with a floor, and is never refunded. 5% of every sale is taxed away.
const TRADING_POST = {
  durations: {
    '12h': { label: '12 hours', ms: 12 * 3600e3, rate: 0.01, min: 5 },
    '1d':  { label: '1 day',    ms: 24 * 3600e3, rate: 0.02, min: 10 },
    '3d':  { label: '3 days',   ms: 72 * 3600e3, rate: 0.04, min: 25 },
    '7d':  { label: '7 days',   ms: 168 * 3600e3, rate: 0.07, min: 50 },
  },
  tax: 0.05,
  maxBids: 10, // open bids one player can hold
};
const listingFee = (price, dur) => Math.max(TRADING_POST.durations[dur].min, Math.round(price * TRADING_POST.durations[dur].rate));
const saleTax = amount => Math.round(amount * TRADING_POST.tax);

const TOWN = {
  name: 'Reedhaven',
  blurb: 'A lamp-lit market town built on stilts above the fen.',
};

// Rare visitors that can turn up when a player steps on a map tile (see the
// rareNpcs setting on spawn zones in the map editor). gift: [itemId, qty] or gold.
const RARE_NPCS = {
  wandering_bard: { name: 'Wandering Bard', sprite: 'elf', text: 'A bard tips her hat and plays a few bars of an old fen ballad. You feel lighter.', heal: 0.25 },
  lost_cat: { name: 'Lost Cat', sprite: null, text: 'A grey cat winds around your ankles, then drops a coin at your feet and vanishes.', gold: 5 },
  wandering_merchant: { name: 'Wandering Merchant', sprite: 'dwarf', text: '"Spare tonic? Take it, friend. Times are hard for everyone."', gift: ['tonic', 1] },
  masked_stranger: { name: 'Masked Stranger', sprite: 'revenant', text: 'A masked figure watches you from the reeds, then is simply gone.' },
};

module.exports = {
  STAT_RULES, TAME, ARMOR, PROMOTIONS, CLASS_LEVEL, PATH_LEVEL, DEFEAT, REST_SPOTS, DEFAULT_REST_SPOT, RESET_ITEM, NOVICE, ...SK,
  RACES, LEGACY_RACES, CLASSES, ITEMS, MONSTERS, ZONES, SHOP, SHOPS, SELL_RATE, TRADING_POST, listingFee, saleTax, TOWN, RARE_NPCS };
