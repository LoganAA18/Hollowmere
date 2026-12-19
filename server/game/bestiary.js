// Monsters, their moves, the hunting zones and what they drop. All names are original to Hollowmere.
//
// A monster is defined by a ROLE (its body shape) and a few MOVES. Its numbers come from the
// level curve in reference.js, so the same monster works at any level and stays balanced when
// the curve is tuned. Ranks: normal, elite (a tougher, richer version) and boss.

const { CURVE, KINDS } = require('./reference');

// ---------- roles: multipliers on the level curve ----------
const ROLES = {
  brute:      { hp: 1.2,  str: 1.1,  def: 0.9, agi: 0.8 },  // hits hard, slow
  skirmisher: { hp: 0.85, str: 0.95, def: 0.8, agi: 1.4 },  // fast, fragile, often bleeds
  tank:       { hp: 1.4,  str: 0.8,  def: 1.5, agi: 0.6 },  // armored, shields itself
  caster:     { hp: 0.8,  str: 1.05, def: 0.7, agi: 1.0, magic: true }, // spells and curses
  support:    { hp: 0.9,  str: 0.75, def: 1.0, agi: 1.0, magic: true }, // heals and buffs its pack
  swarm:      { hp: 0.6,  str: 0.7,  def: 0.8, agi: 1.2 },  // weak alone, calls friends
};

// ---------- ranks ----------
const RANKS = {
  normal: { hp: 1, str: 1, def: 1, agi: 1, xp: 1, gold: 1 },
  elite:  { hp: 2.2, str: 1.2, def: 1.15, agi: 1.05, xp: 3, gold: 3 },
  boss:   { hp: KINDS.boss.hp, str: KINDS.boss.str, def: KINDS.boss.def, agi: KINDS.boss.agi, xp: 8, gold: 8 },
};
const ELITE_CHANCE = 0.01;   // chance the first foe of a fight is an elite (Logan 2026-12-18: super rare, 1 in 100)
// several foes at once are each weaker, so a group is about as dangerous as 1.5 to 2 normal foes
// how likely a monster above your level is, by how many levels above (0 = your level or below)
const ABOVE_WEIGHT = [1, 0.6, 0.3];
const GROUP = { 1: { hp: 1, str: 1 }, 2: { hp: 0.7, str: 0.85 }, 3: { hp: 0.55, str: 0.72 }, 4: { hp: 0.45, str: 0.65 } };

// ---------- monster moves ----------
// Each turn a monster tries its moves in order; the first one that is ready (cooldown),
// whose condition holds and whose chance roll passes is used. Otherwise it attacks.
//   kind: heal (self), mend (most hurt ally), shield, enrage (once, when hurt), call (once, summons help),
//         slam (winds up one turn, then a big hit: guard against it!), flurry (several small hits),
//         hex (puts an effect on you), drain (hit and heal), rally (buffs every foe)
const MOVES = {
  lick:      { kind: 'heal', name: 'Lick Wounds', pct: 0.2, cd: 4, chance: 0.7, when: 'hurt' },
  regrow:    { kind: 'heal', name: 'Regrow', pct: 0.25, cd: 4, chance: 0.7, when: 'hurt' },
  mendpack:  { kind: 'mend', name: 'Mend', pct: 0.25, cd: 3, chance: 0.8 },
  shell:     { kind: 'shield', name: 'Shell Up', effects: [{ id: 'guard', turns: 2 }, { id: 'harden', turns: 2 }], cd: 4, chance: 0.4 },
  ward:      { kind: 'shield', name: 'Warding Glow', effects: [{ id: 'ward', turns: 3 }], cd: 5, chance: 0.4 },
  enrage:    { kind: 'enrage', name: 'Enrage', effects: [{ id: 'fury', turns: 99 }], below: 0.4 },
  call:      { kind: 'call', name: 'Call for Help', chance: 0.35 },
  slam:      { kind: 'slam', name: 'Crushing Blow', power: 2.2, cd: 4, chance: 0.35 },
  flurry:    { kind: 'flurry', name: 'Frenzy', power: 0.55, hits: 3, cd: 3, chance: 0.35 },
  poisonspit:{ kind: 'hex', name: 'Poison Spit', power: 0.6, effect: { id: 'poison', turns: 3 }, cd: 4, chance: 0.4 },
  rend:      { kind: 'hex', name: 'Rending Bite', power: 0.8, effect: { id: 'bleed', turns: 3 }, cd: 3, chance: 0.4 },
  chill:     { kind: 'hex', name: 'Chill', power: 0.7, magic: true, effect: { id: 'slow', turns: 2 }, cd: 3, chance: 0.4 },
  curse:     { kind: 'hex', name: 'Withering Curse', power: 0.5, magic: true, effect: { id: 'weaken', turns: 3 }, cd: 4, chance: 0.4 },
  glare:     { kind: 'hex', name: 'Dazzling Glare', power: 0.5, magic: true, effect: { id: 'daze', turns: 2 }, cd: 4, chance: 0.4 },
  scorch:    { kind: 'hex', name: 'Scorch', power: 0.8, magic: true, effect: { id: 'burn', turns: 3 }, cd: 3, chance: 0.45 },
  freeze:    { kind: 'hex', name: 'Frost Grip', power: 0.6, magic: true, effect: { id: 'freeze', turns: 1 }, cd: 5, chance: 0.3 },
  crush:     { kind: 'hex', name: 'Armor Crush', power: 1.0, effect: { id: 'sunder', turns: 3 }, cd: 4, chance: 0.35 },
  leech:     { kind: 'drain', name: 'Leech', power: 1.0, heal: 0.5, cd: 3, chance: 0.4 },
  warcry:    { kind: 'rally', name: 'War Cry', effects: [{ id: 'inspired', turns: 3 }], cd: 5, chance: 0.4 },
};

// ---------- monsters ----------
// mats: this monster's own extra materials (on top of its zone's table). tame: base tame chance.
const M = (name, role, moves, extra = {}) => ({ name, role, moves, tame: 0.3, ...extra });
const MONSTER_DEFS = {
  // Fen (Reedhaven)
  sludgepup:   M('Sludgepup', 'swarm', ['call', 'poisonspit'], { tame: 0.6, desc: 'A puddle of muck with a puppy\'s grin.' }),
  reedskulk:   M('Reedskulk', 'skirmisher', ['rend'], { tame: 0.45, desc: 'A lean marsh stalker that strikes from the reeds.' }),
  mirebeetle:  M('Mire Beetle', 'tank', ['shell'], { tame: 0.4, desc: 'A beetle wearing a shell of dried mud.' }),
  gnarlboar:   M('Gnarlboar', 'brute', ['slam', 'enrage'], { desc: 'A boar with bark for bristles.' }),
  wispling:    M('Wispling', 'caster', ['chill'], { tame: 0.25, desc: 'A drifting marsh-light with a cold touch.' }),
  bogsprite:   M('Bog Sprite', 'support', ['mendpack', 'glare'], { tame: 0.3, desc: 'A tiny bog spirit that patches up its friends.' }),
  drownedthrall: M('Drowned Thrall', 'brute', ['call', 'slam'], { tame: 0.1, desc: 'A sodden servant of the Spire.' }),
  spirelantern:M('Spire Lantern', 'caster', ['curse', 'ward'], { tame: 0.15, desc: 'A lantern that hovers by itself and drains your strength.' }),
  // Coast (Port Varrow)
  shellsnapper:M('Shellsnapper', 'tank', ['shell', 'crush'], { desc: 'A crab the size of a cart wheel.' }),
  tidegull:    M('Tidegull', 'skirmisher', ['flurry'], { tame: 0.4, desc: 'A gull that steals more than fish.' }),
  kelpwisp:    M('Kelp Wisp', 'caster', ['chill', 'lick'], { desc: 'Glowing kelp that drifts ashore.' }),
  saltbrute:   M('Saltcrust Brute', 'brute', ['slam'], { desc: 'A hulking shore creature crusted with salt.' }),
  reefshark:   M('Reef Shark', 'skirmisher', ['rend', 'flurry'], { tame: 0.2, desc: 'It smells blood from a mile out.' }),
  drownedsailor:M('Drowned Sailor', 'brute', ['call', 'slam'], { tame: 0.1, desc: 'The wreck still has crew.' }),
  coralcaller: M('Coralcaller', 'support', ['mendpack', 'ward'], { desc: 'Sings the reef back together.' }),
  // Forest (Thornwick)
  thornling:   M('Thornling', 'swarm', ['call', 'rend'], { tame: 0.5, desc: 'A thorny sprout that never walks alone.' }),
  briarwolf:   M('Briar Wolf', 'skirmisher', ['rend', 'warcry'], { tame: 0.35, desc: 'A wolf with brambles in its fur.' }),
  barkhulk:    M('Barkhulk', 'tank', ['shell', 'regrow'], { tame: 0.2, desc: 'Moves only when you\'re not looking.' }),
  rootwyrm:    M('Rootwyrm', 'brute', ['slam', 'crush'], { tame: 0.15, desc: 'A serpent of living root.' }),
  sporecap:    M('Sporecap', 'caster', ['poisonspit', 'glare'], { tame: 0.4, desc: 'A walking mushroom that sneezes poison.' }),
  mossdrake:   M('Moss Drake', 'skirmisher', ['flurry', 'lick'], { tame: 0.2, desc: 'A small green drake that nests in old trees.' }),
  // Desert (Emberdune)
  sandskink:   M('Sand Skink', 'skirmisher', ['flurry'], { tame: 0.45, desc: 'Fast as a blink, gone into the sand.' }),
  duneworm:    M('Duneworm', 'brute', ['slam', 'enrage'], { tame: 0.1, desc: 'The dunes ripple before it rises.' }),
  sunscarab:   M('Sun Scarab', 'tank', ['shell', 'scorch'], { tame: 0.3, desc: 'Its shell is too hot to touch.' }),
  mirageshade: M('Mirage Shade', 'caster', ['glare', 'curse'], { tame: 0.2, desc: 'Is it there at all?' }),
  oasisnaga:   M('Oasis Naga', 'caster', ['chill', 'leech'], { tame: 0.15, desc: 'Guards the last water for miles.' }),
  glasswing:   M('Glasswing', 'skirmisher', ['flurry', 'glare'], { tame: 0.3, desc: 'A dragonfly with wings of sunglass.' }),
  tombguardian:M('Tomb Guardian', 'tank', ['ward', 'crush'], { tame: 0.05, desc: 'A sandstone soldier still on duty.' }),
  // Snow (Frosthold)
  frostwolf:   M('Frost Wolf', 'skirmisher', ['rend', 'warcry'], { tame: 0.35, desc: 'Hunts in packs along the pass.' }),
  icehulk:     M('Ice Hulk', 'tank', ['shell', 'slam'], { tame: 0.1, desc: 'A glacier that learned to walk.' }),
  rimewitch:   M('Rime Witch', 'support', ['freeze', 'mendpack'], { tame: 0.1, desc: 'Her song turns breath to frost.' }),
  frostdrake:  M('Frost Drake', 'caster', ['chill', 'freeze'], { tame: 0.15, desc: 'Breathes snow instead of fire.' }),
  snowstalker: M('Snowstalker', 'skirmisher', ['rend', 'flurry'], { tame: 0.25, desc: 'White on white, until it strikes.' }),
  glacierwarden: M('Glacier Warden', 'tank', ['ward', 'crush'], { tame: 0.05, desc: 'Ancient armor full of ice.' }),
  // Volcanic (Ashfall)
  cinderimp:   M('Cinder Imp', 'swarm', ['call', 'scorch'], { tame: 0.4, desc: 'Giggles as it sets things on fire.' }),
  magmabrute:  M('Magma Brute', 'brute', ['slam', 'scorch'], { tame: 0.1, desc: 'Cooling rock over a molten heart.' }),
  ashwraith:   M('Ash Wraith', 'caster', ['curse', 'leech'], { tame: 0.1, desc: 'A ghost made of smoke and grudges.' }),
  obsidiangolem: M('Obsidian Golem', 'tank', ['shell', 'crush'], { tame: 0.05, desc: 'Sharp edges everywhere.' }),

  // ---------- bosses (one per zone) ----------
  mudjaw:      M('Old Mudjaw', 'brute', ['slam', 'enrage', 'call'], { tame: 0, boss: true, power: 0.8, trophy: 'Mudjaw Tusk', desc: 'The fen\'s oldest boar, and its angriest.' }),
  hollowstag:  M('The Hollow Stag', 'caster', ['chill', 'regrow', 'enrage'], { tame: 0, boss: true, power: 0.9, trophy: 'Hollow Antler', desc: 'A stag of marsh-light and bone.' }),
  bogwarden:   M('Drowned Sentinel', 'tank', ['slam', 'shell', 'call'], { tame: 0, boss: true, power: 1.15, trophy: 'Sentinel Helm', desc: 'Something old still keeps watch.' }),
  brinemother: M('The Brinemother', 'tank', ['call', 'shell', 'crush'], { tame: 0, boss: true, power: 1.12, trophy: 'Brinemother Claw', desc: 'Every crab on the shore is her child.' }),
  barnacle:    M('The Barnacled Captain', 'brute', ['slam', 'call', 'enrage'], { tame: 0, boss: true, trophy: 'Captain\'s Spyglass', desc: 'He never left his ship.' }),
  thornmother: M('The Thornmother', 'support', ['call', 'regrow', 'rend'], { tame: 0, boss: true, trophy: 'Thornmother Bloom', desc: 'The forest\'s heart, and its thorns.' }),
  elderroot:   M('The Elderroot', 'tank', ['slam', 'regrow', 'crush'], { tame: 0, boss: true, trophy: 'Elderroot Heartwood', desc: 'A tree older than the town.' }),
  wormqueen:   M('The Duneworm Queen', 'brute', ['slam', 'call', 'enrage'], { tame: 0, boss: true, trophy: 'Queen\'s Mandible', desc: 'The whole desert trembles.' }),
  sunkensovereign: M('The Sunken Sovereign', 'caster', ['curse', 'leech', 'ward'], { tame: 0, boss: true, power: 1.15, trophy: 'Sovereign\'s Crown', desc: 'A king beneath the oasis.' }),
  rimefang:    M('Rimefang', 'brute', ['slam', 'freeze', 'enrage'], { tame: 0, boss: true, trophy: 'Rimefang Pelt', desc: 'A giant white beast of the pass.' }),
  frozenherald:M('The Frozen Herald', 'caster', ['freeze', 'warcry', 'ward'], { tame: 0, boss: true, trophy: 'Herald\'s Horn', desc: 'It announces the end of summer.' }),
  emberking:   M('Emberking Vharos', 'brute', ['slam', 'scorch', 'enrage', 'call'], { tame: 0, boss: true, power: 0.8, trophy: 'Vharos Crown', desc: 'He rules the mountain of fire.' }),
};

// ---------- zones ----------
// levels: monsters spawn at a level in this range (never far above you). mats: [item, chance] for every kill.
// relic: a rare, valuable material. boss: chance a fight is the zone boss instead.
const ZONE_DEFS = {
  mossbarrow:  { name: 'Mossbarrow Fen', biome: 'fen', levels: [1, 5], blurb: 'Shallow pools and reed beds just past the town gate.',
    monsters: [['sludgepup', 5], ['reedskulk', 4], ['mirebeetle', 2]], groupSize: [[1, 9], [2, 1]],
    mats: [['reed', 0.5], ['hide', 0.35]], relic: 'bogpearl', boss: 'mudjaw', bossChance: 0.02, gear: [['rustblade', 0.02], ['hidevest', 0.02]] },
  gloamwood:   { name: 'Gloamwood Edge', biome: 'fen', levels: [4, 9], blurb: 'Twisted trees where the marsh-lights drift after dusk.',
    monsters: [['mirebeetle', 3], ['gnarlboar', 4], ['wispling', 3], ['bogsprite', 2]], groupSize: [[1, 5], [2, 4], [3, 1]],
    mats: [['hide', 0.4], ['fang', 0.35], ['shard', 0.2]], relic: 'bogpearl', boss: 'hollowstag', bossChance: 0.03, gear: [['wispwand', 0.02], ['reedbow', 0.02]] },
  sunkenspire: { name: 'Sunken Spire', biome: 'fen', levels: [8, 13], blurb: 'A half-drowned tower. Something old still keeps watch.',
    monsters: [['wispling', 3], ['drownedthrall', 4], ['spirelantern', 3], ['bogsprite', 1]], groupSize: [[1, 4], [2, 4], [3, 2]],
    mats: [['ore', 0.4], ['shard', 0.35]], relic: 'bogpearl', boss: 'bogwarden', bossChance: 0.04, gear: [['ironmace', 0.02], ['ironmail', 0.02]] },
  saltmarsh:   { name: 'Saltmarsh Shallows', biome: 'coast', levels: [12, 18], blurb: 'Tide pools and salt flats south of Port Varrow.',
    monsters: [['shellsnapper', 3], ['tidegull', 4], ['kelpwisp', 3], ['saltbrute', 2]], groupSize: [[1, 4], [2, 4], [3, 2]],
    mats: [['brinescale', 0.45], ['driftwood', 0.35]], relic: 'tidepearl', boss: 'brinemother', bossChance: 0.03 },
  wreckreef:   { name: 'Wreckers\' Reef', biome: 'coast', levels: [17, 24], blurb: 'Ship bones and coral, half under the waves.',
    monsters: [['reefshark', 4], ['drownedsailor', 4], ['coralcaller', 2], ['shellsnapper', 2]], groupSize: [[1, 4], [2, 4], [3, 2]],
    mats: [['coralshard', 0.4], ['driftwood', 0.35]], relic: 'tidepearl', boss: 'barnacle', bossChance: 0.04 },
  thornwood:   { name: 'Thornwood', biome: 'forest', levels: [23, 32], blurb: 'A forest so thick the paths close behind you.',
    monsters: [['thornling', 4], ['briarwolf', 4], ['barkhulk', 2], ['sporecap', 2]], groupSize: [[1, 4], [2, 3], [3, 2], [4, 1]],
    mats: [['thornbranch', 0.45], ['ambersap', 0.3]], relic: 'heartseed', boss: 'thornmother', bossChance: 0.03 },
  elderhollow: { name: 'Elderroot Hollow', biome: 'forest', levels: [31, 41], blurb: 'The oldest trees, and what lives under them.',
    monsters: [['rootwyrm', 3], ['sporecap', 3], ['mossdrake', 3], ['barkhulk', 2]], groupSize: [[1, 4], [2, 4], [3, 2]],
    mats: [['sporedust', 0.4], ['ambersap', 0.35]], relic: 'heartseed', boss: 'elderroot', bossChance: 0.04 },
  dunesea:     { name: 'The Dune Sea', biome: 'desert', levels: [40, 51], blurb: 'Waves of sand that move overnight.',
    monsters: [['sandskink', 4], ['duneworm', 2], ['sunscarab', 3], ['mirageshade', 3]], groupSize: [[1, 4], [2, 4], [3, 2]],
    mats: [['sunglass', 0.4], ['scarabshell', 0.35]], relic: 'oasisgem', boss: 'wormqueen', bossChance: 0.03 },
  sunkenoasis: { name: 'Sunken Oasis', biome: 'desert', levels: [50, 61], blurb: 'A buried palace beneath the last water.',
    monsters: [['oasisnaga', 3], ['glasswing', 4], ['tombguardian', 3], ['mirageshade', 2]], groupSize: [[1, 4], [2, 4], [3, 2]],
    mats: [['dunesilk', 0.4], ['sunglass', 0.35]], relic: 'oasisgem', boss: 'sunkensovereign', bossChance: 0.04 },
  rimepass:    { name: 'Rime Pass', biome: 'snow', levels: [60, 72], blurb: 'The only road over the mountains, when it is open.',
    monsters: [['frostwolf', 4], ['icehulk', 2], ['rimewitch', 2], ['snowstalker', 3]], groupSize: [[1, 3], [2, 4], [3, 3]],
    mats: [['frostpelt', 0.45], ['rimecrystal', 0.3]], relic: 'winterheart', boss: 'rimefang', bossChance: 0.03 },
  frostfang:   { name: 'Frostfang Peaks', biome: 'snow', levels: [71, 84], blurb: 'Above the clouds, the cold never leaves.',
    monsters: [['frostdrake', 3], ['snowstalker', 3], ['glacierwarden', 3], ['rimewitch', 2]], groupSize: [[1, 3], [2, 4], [3, 3]],
    mats: [['glacierore', 0.4], ['rimecrystal', 0.35]], relic: 'winterheart', boss: 'frozenherald', bossChance: 0.04 },
  ashfall:     { name: 'Ashfall Caldera', biome: 'volcanic', levels: [83, 100], blurb: 'A mountain that is still burning inside.',
    monsters: [['cinderimp', 4], ['magmabrute', 3], ['ashwraith', 3], ['obsidiangolem', 2]], groupSize: [[1, 3], [2, 4], [3, 2], [4, 1]],
    mats: [['obsidian', 0.4], ['cinderoil', 0.35], ['magmacore', 0.15]], relic: 'emberheart', boss: 'emberking', bossChance: 0.04 },
};

// ---------- loot items (materials, relics, boss trophies) ----------
const mat = (name, level, desc) => ({ name, type: 'material', price: Math.round(3 + level * 0.6), desc });
const relic = (name, level, desc) => ({ name, type: 'material', rarity: 'rare', price: Math.round(40 + level * 6), desc });
const LOOT_ITEMS = {
  bogpearl:    relic('Bog Pearl', 8, 'A rare pearl from the fen. Prized by jewelers.'),
  brinescale:  mat('Brine Scale', 15, 'Salt-crusted scale from a shore creature.'),
  driftwood:   mat('Driftwood Plank', 17, 'Sea-hardened wood.'),
  coralshard:  mat('Coral Shard', 20, 'Sharp, bright coral.'),
  tidepearl:   relic('Tide Pearl', 20, 'A pearl that hums with the tide.'),
  thornbranch: mat('Thornwood Branch', 27, 'Flexible wood covered in thorns.'),
  ambersap:    mat('Amber Sap', 32, 'Sticky gold sap that hardens like glass.'),
  sporedust:   mat('Spore Dust', 36, 'Fine powder from forest mushrooms. Don\'t breathe it.'),
  heartseed:   relic('Heartseed', 36, 'A seed that beats like a heart.'),
  sunglass:    mat('Sunglass Shard', 45, 'Sand melted into glass by the sun.'),
  scarabshell: mat('Scarab Shell', 46, 'Light, hard and warm to the touch.'),
  dunesilk:    mat('Dune Silk', 55, 'Silk spun by something under the sand.'),
  oasisgem:    relic('Oasis Gem', 55, 'A blue gem with water moving inside it.'),
  frostpelt:   mat('Frost Pelt', 66, 'Thick white fur that never gets wet.'),
  rimecrystal: mat('Rime Crystal', 70, 'Ice that does not melt.'),
  glacierore:  mat('Glacier Ore', 78, 'Blue metal found under the ice.'),
  winterheart: relic('Winter Heart', 78, 'A crystal that is always cold.'),
  obsidian:    mat('Obsidian Chip', 88, 'Volcanic glass with an edge like a razor.'),
  cinderoil:   mat('Cinder Oil', 90, 'Oil that catches fire by itself.'),
  magmacore:   mat('Magma Core', 95, 'A fist of rock still glowing inside.'),
  emberheart:  relic('Ember Heart', 95, 'The heart of the mountain\'s fire.'),
};
// one trophy per boss
for (const [zoneId, z] of Object.entries(ZONE_DEFS)) {
  const b = MONSTER_DEFS[z.boss];
  LOOT_ITEMS[`${z.boss}_trophy`] = { name: b.trophy, type: 'material', rarity: 'notable', price: Math.round(60 + z.levels[1] * 8),
    desc: `Taken from ${b.name}. Proof of the hunt, and worth a lot to collectors.` };
  // boss shards (step J8): only this boss drops them; Masterwork and One of One restoring use them
  LOOT_ITEMS[`${z.boss}_shard`] = { name: `${b.name.replace(/^The /, '')} Shard`, type: 'material', rarity: 'legendary', price: Math.round(40 + z.levels[1] * 5),
    desc: `A shard of ${b.name}. Only it drops them. Masterwork forging and restoring its One of One need them.` };
}

// ---------- rewards ----------
const XP_AT = L => Math.round(6 + 1.1 * Math.pow(L, 1.6));   // about 18 normal fights a level
const GOLD_AT = L => [Math.round(2 + 0.8 * L), Math.round(5 + 1.6 * L)];

// Drop table for one foe: [item, chance]; chance >= 1 always drops.
function dropsFor(zone, rank) {
  const out = [];
  if (rank === 'boss') {
    for (const [id] of zone.mats) out.push([id, 1]);
    out.push([`${zone.boss}_trophy`, 1], [zone.relic, 0.35], ['tonic', 0.6], ['ether', 0.4]);
    // Masterwork materials (step J8, draft rates)
    out.push([`${zone.boss}_shard`, 1], [`${zone.boss}_shard`, 0.25], ['fragment', 1], ['fragment', 0.5], ['fragment_m', 0.15]);
    for (const [id, c] of zone.gear || []) out.push([id, Math.min(1, c * 12)]);
    return out;
  }
  for (const [id, c] of zone.mats) out.push([id, rank === 'elite' ? Math.min(1, c * 2) : c]);
  out.push([zone.relic, rank === 'elite' ? 0.08 : 0.01], ['tonic', 0.08], ['ether', 0.05]);
  if (rank === 'elite') out.push(['fragment', 0.1]);
  for (const [id, c] of zone.gear || []) out.push([id, rank === 'elite' ? c * 4 : c]);
  return out;
}

const GEARED = 1.12;

// ---------- building monsters ----------
// The stats of monster `id` at `level`, as `rank`, when it comes with groupN foes in total.
function monsterAt(id, level, rank = 'normal', groupN = 1, zoneId = null) {
  const d = MONSTER_DEFS[id];
  const role = ROLES[d.role];
  const r = RANKS[rank];
  const g = GROUP[Math.min(4, groupN)];
  const f = (v, L) => (typeof v === 'function' ? v(L) : v);
  const zone = zoneId && ZONE_DEFS[zoneId];
  // normal fights get a little tougher as you level, so mid and late zones still cost HP;
  // `power` fine-tunes a single boss
  const late = rank === 'boss' ? 1 : 1 + 0.25 * (level / 100);
  // GEARED: monsters assume you wear gear of about your level (step 5)
  const pw = (d.power || 1) * GEARED;
  return {
    id, name: rank === 'elite' ? `Elite ${d.name}` : d.name, level, rank, boss: rank === 'boss',
    hp: Math.max(5, Math.round(CURVE.hp(level) * role.hp * r.hp * g.hp * pw * late)),
    str: Math.max(1, Math.round(CURVE.str(level) * role.str * f(r.str, level) * g.str * pw * late)),
    def: Math.round(CURVE.def(level) * role.def * r.def),
    agi: Math.round(CURVE.agi(level) * role.agi * r.agi),
    magic: !!role.magic,
    moves: d.moves,
    reward: zone ? { xp: Math.round(XP_AT(level) * r.xp * g.hp), gold: GOLD_AT(level).map(v => Math.round(v * r.gold)), drops: dropsFor(zone, rank), gear: { level, rank, boss: rank === 'boss' ? id : null } } : null,
  };
}

// The foes for one fight in a zone. The level never goes far above the player.
// opts (balance tools): { boss: true } always the boss, { boss: false } never; { elite: true } first foe is elite.
function encounter(zoneId, playerLevel, rng, opts = {}) {
  const z = ZONE_DEFS[zoneId];
  const pick = list => { const t = list.reduce((a, [, w]) => a + w, 0); let x = rng() * t; for (const [id, w] of list) { x -= w; if (x < 0) return id; } return list[list.length - 1][0]; };
  const hi = Math.max(z.levels[0], Math.min(z.levels[1], playerLevel + 2));
  // levels above yours are rarer (fair fights, see monster-ai.js): +1 at 60%, +2 at 30% of the usual weight
  const lvls = [];
  for (let L = z.levels[0]; L <= hi; L++) lvls.push([L, ABOVE_WEIGHT[Math.max(0, L - playerLevel)] ?? 0.3]);
  const lvl = () => pick(lvls);
  if (opts.boss || (opts.boss !== false && rng() < z.bossChance)) return [monsterAt(z.boss, z.levels[1], 'boss', 1, zoneId)];
  const n = Math.min(4, pick(z.groupSize));
  const out = [];
  for (let i = 0; i < n; i++) {
    const rank = i === 0 && (opts.elite || (opts.elite !== false && rng() < ELITE_CHANCE)) ? 'elite' : 'normal';
    out.push(monsterAt(pick(z.monsters), lvl(), rank, n, zoneId));
  }
  return out;
}

// A same-zone helper for Call for Help.
function helper(zoneId, level, rng, groupN) {
  const z = ZONE_DEFS[zoneId];
  if (!z) return null;
  const pool = z.monsters;
  const t = pool.reduce((a, [, w]) => a + w, 0); let x = rng() * t; let id = pool[0][0];
  for (const [m, w] of pool) { x -= w; if (x < 0) { id = m; break; } }
  return monsterAt(id, level, 'normal', groupN, zoneId);
}

// A plain table of every monster at its zone's middle level (companions, the encyclopedia, old saves).
function monsterTable() {
  const home = {};
  for (const [zid, z] of Object.entries(ZONE_DEFS)) {
    for (const [id] of z.monsters) if (!home[id]) home[id] = zid;
    home[z.boss] = home[z.boss] || zid;
  }
  const out = {};
  for (const [id, d] of Object.entries(MONSTER_DEFS)) {
    const zid = home[id];
    const z = ZONE_DEFS[zid];
    const L = z ? Math.round((z.levels[0] + z.levels[1]) / 2) : 1;
    const m = monsterAt(id, L, d.boss ? 'boss' : 'normal', 1, zid);
    out[id] = { name: d.name, level: L, hp: m.hp, str: m.str, def: m.def, agi: m.agi, magic: m.magic, boss: !!d.boss,
      xp: m.reward ? m.reward.xp : 0, gold: m.reward ? m.reward.gold : [0, 0], drops: m.reward ? m.reward.drops : [],
      tameRate: d.tame, role: d.role, moves: d.moves, desc: d.desc, zone: zid };
  }
  return out;
}

module.exports = { ROLES, RANKS, GROUP, ELITE_CHANCE, ABOVE_WEIGHT, MOVES, MONSTER_DEFS, ZONE_DEFS, LOOT_ITEMS, XP_AT, GOLD_AT, dropsFor, monsterAt, encounter, helper, monsterTable };
