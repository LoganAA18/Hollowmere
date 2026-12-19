// Skills, status effects and race kits. Every name here is original to Hollowmere.
//
// A character's skills = Novice skills + their race's signature skill
// + their race's version of their class kit + their race's version of their path kit.
// Races without their own kit yet use the Human kit for that class or path.
//
// Skill fields:
//   mp, target: 'foe' | 'allFoes' | 'randomFoes' (hits = how many picks) | 'chain' (jumps) | 'self'
//   power (damage x attack), hits, magic (uses spell power), element: 'fire' | 'frost' | 'storm'
//   effect / effects: status on the target(s) { id, turns, chance }
//   self / selfs: status on yourself
//   heal { pct of max HP, spi per point of Spirit }, drain (share of damage healed), mpDrain
//   critBonus, sureCrit, ignoreDef, tameBoost, petStrikes, petAll, summon { turns }
//   spendResolve / spendCombo (extra power per point spent), lowHpBonus (extra power vs foes under 30% HP)
//   markedBonus (extra power vs marked foes), consumeBleed, cleanse (how many bad effects), hpCost (share of max HP)
//   fillCombo, once (once per fight), consumePoison (like consumeBleed), vsEffect { id, bonus } (extra power vs a foe with that effect)
//   a snare self effect with root: true also slows whoever trips it
//   slot: which budget the skill belongs to, for balance reports.

const EFFECTS = {
  poison:  { name: 'Poisoned', bad: true, desc: 'Takes damage each turn (monster poison: 6% of max HP).' },
  bleed:   { name: 'Bleeding', bad: true, desc: 'Takes damage each turn based on who cut it.' },
  burn:    { name: 'Burning', bad: true, desc: 'Takes fire damage each turn.' },
  stun:    { name: 'Stunned', bad: true, desc: 'Skips its next turn.' },
  freeze:  { name: 'Frozen', bad: true, desc: 'Frozen solid: skips its turns.' },
  slow:    { name: 'Slowed', bad: true, desc: 'Acts later in the turn order.' },
  weaken:  { name: 'Weakened', bad: true, desc: 'Deals 25% less damage.' },
  sunder:  { name: 'Sundered', bad: true, desc: 'Armor broken: half defense.' },
  daze:    { name: 'Dazed', bad: true, desc: 'Misses 30% of attacks.' },
  mark:    { name: 'Marked', bad: true, desc: 'Takes 25% more damage from you and your companion.' },
  guard:   { name: 'Guarded', desc: 'The next hit taken is halved.' },
  harden:  { name: 'Hardened', desc: 'Defense up by half.' },
  evade:   { name: 'Evasive', desc: 'Much harder to hit.' },
  regen:   { name: 'Mending', desc: 'Heals a little each turn.' },
  fury:    { name: 'Fury', desc: 'Deals 30% more damage.' },
  inspired:{ name: 'Inspired', desc: 'Deals 20% more damage.' },
  focus:   { name: 'Focused', desc: 'Critical chance up by 40%.' },
  empower: { name: 'Empowered', desc: 'Next attack deals 50% more.' },
  surecrit:{ name: 'Poised', desc: 'Next attack is a critical hit.' },
  ward:    { name: 'Warded', desc: 'Takes 30% less damage.' },
  unbreakable: { name: 'Unbreakable', desc: "Can't drop below 1 HP." },
  lifeward:{ name: 'Rebirth', desc: 'If you fall, rise again with half HP.' },
  lifesteal:{ name: 'Bloodthirst', desc: 'Heals 20% of damage dealt.' },
  snare:   { name: 'Snare set', desc: 'The next foe to attack you is stunned.' },
  bond:    { name: 'Wild Bond', desc: "Your companion's hits heal you." },
  overclock:{ name: 'Overclocked', desc: 'Faster, skills 25% stronger. Slowed afterwards.' },
  thorns:  { name: 'Thorns', desc: 'Foes that hit you with weapons take a quarter of the damage back.' },
  exposed: { name: 'Exposed', bad: true, desc: "Can't dodge." },
  windup:  { name: 'Winding up', desc: 'A huge blow lands next turn. Guard to halve it.' },
};

const SKILLS = {
  // ---------- Novice (everyone) ----------
  steady:    { slot: 'novice-1', name: 'Steady Strike', mp: 3, target: 'foe', power: 1.4, desc: 'A careful, heavier swing.' },
  patchup:   { slot: 'novice-5', name: 'Patch Up', mp: 6, target: 'self', heal: { pct: 0.25, spi: 0 }, desc: 'Bind your wounds: heal about a quarter of your HP.' },

  // ---------- Race signature skills (Lv 3) ----------
  rally:        { slot: 'race', name: 'Rally', mp: 5, target: 'self', cleanse: 1, self: { id: 'inspired', turns: 4 }, desc: 'Human. Shake off one bad effect and deal 20% more damage for 3 turns.' },
  moonstep:     { slot: 'race', name: 'Moonlit Step', mp: 5, target: 'self', selfs: [{ id: 'evade', turns: 2 }, { id: 'empower', turns: 3 }], desc: 'Elf. Become evasive; your next attack deals 50% more.' },
  stoneskin:    { slot: 'race', name: 'Stoneskin', mp: 6, target: 'self', selfs: [{ id: 'harden', turns: 3 }, { id: 'guard', turns: 2 }], desc: 'Dwarf. Hardened and guarded.' },
  bloodroar:    { slot: 'race', name: 'Bloodroar', mp: 4, target: 'self', hpCost: 0.05, self: { id: 'fury', turns: 3 }, desc: 'Orc. Pay a little HP for 30% more damage over 3 turns.' },
  dragonbreath: { slot: 'race', name: 'Dragon Breath', mp: 7, target: 'allFoes', power: 0.8, magic: true, element: 'fire', effect: { id: 'burn', turns: 3, chance: 0.6 }, desc: 'Dragonoid. Fire on every foe; often sets them burning.' },
  pixiedust:    { slot: 'race', name: 'Pixie Dust', mp: 6, target: 'allFoes', effect: { id: 'daze', turns: 2, chance: 1 }, desc: 'Fae. Every foe is dazed and misses 30% of attacks.' },
  gravetouch:   { slot: 'race', name: 'Grave Touch', mp: 5, target: 'foe', power: 1.1, magic: true, drain: 0.5, mpDrain: 3, desc: 'Revenant. Drain HP and a little MP from a foe.' },
  overclock:    { slot: 'race', name: 'Overclock', mp: 5, target: 'self', self: { id: 'overclock', turns: 3 }, desc: 'Automaton. Faster and 25% stronger skills for 2 turns, then slowed.' },

  // ---------- Human class kits (Lv 10, 14, 18, 22) ----------
  // Warden: Resolve (taking hits builds it, some skills spend it)
  bulwark:    { slot: 'class-10', name: 'Bulwark Strike', mp: 4, target: 'foe', power: 1.3, self: { id: 'guard', turns: 2 }, desc: 'A shield blow that also halves the next hit you take.' },
  shieldbash: { slot: 'class-14', name: 'Shield Bash', mp: 6, target: 'foe', power: 1.0, effect: { id: 'stun', turns: 1, chance: 0.6 }, desc: 'Often stuns the target for a turn.' },
  ironhide:   { slot: 'class-18', name: 'Iron Hide', mp: 5, target: 'self', self: { id: 'harden', turns: 3 }, desc: 'Defense up by half for 3 turns.' },
  retaliate:  { slot: 'class-22', name: 'Retaliate', mp: 6, target: 'foe', power: 0.8, spendResolve: 0.4, desc: 'Spend all Resolve: more damage for each point.' },
  // Duelist: Combo (every hit builds it, finishers spend it)
  flurry:     { slot: 'class-10', name: 'Flurry', mp: 5, target: 'foe', power: 0.75, hits: 3, desc: 'Three quick cuts in a single turn.' },
  rend:       { slot: 'class-14', name: 'Rend', mp: 5, target: 'foe', power: 0.9, effect: { id: 'bleed', turns: 3, chance: 1 }, desc: 'A deep cut that bleeds for 3 turns.' },
  quickstep:  { slot: 'class-18', name: 'Quickstep', mp: 4, target: 'self', self: { id: 'evade', turns: 2 }, desc: 'Much harder to hit for 2 turns.' },
  execution:  { slot: 'class-22', name: 'Execution', mp: 7, target: 'foe', power: 0.8, spendCombo: 0.35, lowHpBonus: 0.5, desc: 'Finisher: spends Combo for more damage. Extra damage on badly hurt foes.' },
  // Arcanist: elements
  wisplance:  { slot: 'class-10', name: 'Wisp Lance', mp: 6, target: 'foe', power: 2.0, magic: true, desc: 'A spear of marsh-light that ignores armor.' },
  frostbind:  { slot: 'class-14', name: 'Frostbind', mp: 6, target: 'foe', power: 1.2, magic: true, element: 'frost', effect: { id: 'slow', turns: 3, chance: 1 }, desc: 'Frost. Chilling light that slows the target.' },
  mend:       { slot: 'class-18', name: 'Mend', mp: 7, target: 'self', heal: { pct: 0.2, spi: 1.5 }, desc: 'Heal yourself. Stronger with Spirit.' },
  emberburst: { slot: 'class-22', name: 'Ember Burst', mp: 8, target: 'foe', power: 1.4, magic: true, element: 'fire', effect: { id: 'burn', turns: 3, chance: 1 }, desc: 'Fire. Sets the target burning for 3 turns.' },
  // Stalker: marks and the companion
  pinshot:    { slot: 'class-10', name: 'Pinning Shot', mp: 5, target: 'foe', power: 1.5, tameBoost: 0.15, desc: 'A precise arrow that makes the target easier to tame.' },
  huntersmark:{ slot: 'class-14', name: "Hunter's Mark", mp: 4, target: 'foe', power: 0.6, effect: { id: 'mark', turns: 4, chance: 1 }, desc: 'Mark a foe: you and your companion deal 25% more to it.' },
  volley:     { slot: 'class-18', name: 'Volley', mp: 8, target: 'allFoes', power: 0.75, desc: 'Rain arrows on every foe.' },
  snaretrap:  { slot: 'class-22', name: 'Snare Trap', mp: 5, target: 'self', self: { id: 'snare', turns: 4 }, desc: 'The next foe that attacks you is stunned.' },

  // ---------- Human path kits (Lv 25, 50, 75, 100) ----------
  fortify:       { slot: 'path-25', name: 'Fortify', mp: 8, target: 'self', heal: { pct: 0.15, spi: 1 }, self: { id: 'regen', turns: 3, pct: 0.06 }, desc: 'Heal now and keep mending for 3 turns.' },
  tauntroar:     { slot: 'path-50', name: 'Taunting Roar', mp: 8, target: 'allFoes', taunt: 3, effect: { id: 'weaken', turns: 3, chance: 1 }, desc: 'Every foe is weakened and deals 25% less damage. In a party, they all come after you for 3 rounds.' },
  unbreakable:   { slot: 'path-75', name: 'Unbreakable', mp: 10, target: 'self', self: { id: 'unbreakable', turns: 2 }, desc: "You can't drop below 1 HP for 2 turns." },
  laststand:     { slot: 'path-100', name: 'Last Stand', mp: 14, target: 'self', once: true, heal: { pct: 0.4, spi: 2 }, selfs: [{ id: 'harden', turns: 3 }, { id: 'guard', turns: 2 }], desc: 'Once per fight: a big heal, hardened and guarded at once.' },
  cleave:        { slot: 'path-25', name: 'Cleave', mp: 8, target: 'allFoes', power: 1.1, desc: 'One wide swing hits every foe.' },
  earthshaker:   { slot: 'path-50', name: 'Earthshaker', mp: 11, target: 'allFoes', power: 1.0, effect: { id: 'stun', turns: 1, chance: 0.3 }, desc: 'Slam the ground: hits every foe and may stun them.' },
  warcry:        { slot: 'path-75', name: 'Warcry', mp: 9, target: 'self', selfs: [{ id: 'fury', turns: 4 }, { id: 'harden', turns: 4 }], desc: '30% more damage and defense up by half for 3 turns.' },
  sunder:        { slot: 'path-100', name: 'Sunder', mp: 14, target: 'foe', power: 2.2, spendResolve: 0.4, effect: { id: 'sunder', turns: 3, chance: 1 }, desc: 'A huge blow that spends all Resolve and breaks armor.' },
  whirlwind:     { slot: 'path-25', name: 'Whirlwind', mp: 9, target: 'allFoes', power: 0.9, hits: 2, desc: 'Spin through every foe, twice.' },
  bladewaltz:    { slot: 'path-50', name: 'Blade Waltz', mp: 10, target: 'randomFoes', power: 0.7, hits: 5, desc: 'Five cuts on random foes.' },
  mirage:        { slot: 'path-75', name: 'Mirage', mp: 8, target: 'self', selfs: [{ id: 'evade', turns: 2 }, { id: 'surecrit', turns: 3 }], desc: 'Become evasive; your next attack is a critical hit.' },
  thousandcuts:  { slot: 'path-100', name: 'Thousand Cuts', mp: 16, target: 'allFoes', power: 0.7, hits: 4, fillCombo: true, desc: 'Four cuts on every foe. Fills your Combo.' },
  drain:         { slot: 'path-25', name: 'Blood Drain', mp: 8, target: 'foe', power: 1.5, drain: 0.6, desc: 'Heal for half the damage dealt.' },
  hemorrhage:    { slot: 'path-50', name: 'Hemorrhage', mp: 10, target: 'allFoes', power: 0.6, effect: { id: 'bleed', turns: 3, chance: 1 }, desc: 'Every foe starts bleeding.' },
  crimsonfrenzy: { slot: 'path-75', name: 'Crimson Frenzy', mp: 8, target: 'self', hpCost: 0.1, selfs: [{ id: 'fury', turns: 3 }, { id: 'lifesteal', turns: 3 }], desc: 'Pay 10% HP for fury and life steal over 3 turns.' },
  sanguinefeast: { slot: 'path-100', name: 'Sanguine Feast', mp: 14, target: 'allFoes', consumeBleed: 2, drain: 0.5, desc: 'Cash in every bleed at once for double damage and heal from it.' },
  starfall:      { slot: 'path-25', name: 'Starfall', mp: 12, target: 'allFoes', power: 1.15, magic: true, desc: 'Falling lights strike every foe.' },
  chainlightning:{ slot: 'path-50', name: 'Chain Lightning', mp: 12, target: 'chain', hits: 3, power: 1.4, magic: true, element: 'storm', desc: 'Storm. Lightning jumps between up to 3 foes.' },
  glacialprison: { slot: 'path-75', name: 'Glacial Prison', mp: 12, target: 'foe', power: 1.0, magic: true, element: 'frost', effect: { id: 'freeze', turns: 2, chance: 1 }, desc: 'Frost. Freeze one foe solid for 2 turns.' },
  lumennova:     { slot: 'path-100', name: 'Lumen Nova', mp: 22, target: 'allFoes', power: 2.1, magic: true, desc: 'A huge blast of light on every foe.' },
  renew:         { slot: 'path-25', name: 'Renew', mp: 9, target: 'self', heal: { pct: 0.2, spi: 2 }, self: { id: 'regen', turns: 4, pct: 0.08 }, desc: 'A big heal that keeps mending for 4 turns.' },
  purify:        { slot: 'path-50', name: 'Purify', mp: 8, target: 'self', cleanse: 9, heal: { pct: 0.15, spi: 1 }, desc: 'Clear every bad effect and heal.' },
  sanctuary:     { slot: 'path-75', name: 'Sanctuary', mp: 12, target: 'self', ally: true, selfs: [{ id: 'ward', turns: 3 }, { id: 'regen', turns: 3, pct: 0.06 }], desc: 'Take 30% less damage and mend for 3 turns.' },
  rebirth:       { slot: 'path-100', name: 'Rebirth', mp: 16, target: 'self', once: true, ally: true, revive: 0.5, self: { id: 'lifeward', turns: 5 }, desc: 'Once per fight: if you fall in the next 5 turns, rise with half HP. In a party, cast it on a fallen friend to bring them back at half HP.' },
  packcall:      { slot: 'path-25', name: 'Call the Pack', mp: 7, target: 'foe', petStrikes: 2, desc: 'Your companion strikes twice right now.' },
  wildbond:      { slot: 'path-50', name: 'Wild Bond', mp: 8, target: 'self', self: { id: 'bond', turns: 4 }, desc: "For 4 turns your companion's hits heal you." },
  stampede:      { slot: 'path-75', name: 'Stampede', mp: 11, target: 'allFoes', petAll: 1.2, desc: 'Your companion tramples every foe.' },
  spiritwild:    { slot: 'path-100', name: 'Spirit of the Wild', mp: 16, target: 'self', summon: { turns: 3 }, desc: 'A spirit beast joins the fight for 3 turns.' },
  aimedshot:     { slot: 'path-25', name: 'Aimed Shot', mp: 9, target: 'foe', power: 2.8, critBonus: 0.3, desc: 'A slow, deadly shot with a high critical chance.' },
  piercing:      { slot: 'path-50', name: 'Piercing Arrow', mp: 10, target: 'randomFoes', hits: 2, distinct: true, power: 1.8, ignoreDef: true, desc: 'Ignores armor and passes through 2 foes.' },
  eagleeye:      { slot: 'path-75', name: 'Eagle Eye', mp: 9, target: 'self', selfs: [{ id: 'focus', turns: 4 }, { id: 'evade', turns: 3 }], desc: 'Shoot from cover: critical chance up by 40% for 3 turns, and harder to hit for 2.' },
  heartseeker:   { slot: 'path-100', name: 'Heartseeker', mp: 16, target: 'foe', power: 3.0, sureCrit: true, markedBonus: 1.0, desc: 'Always a critical hit. Double damage on a marked foe.' },
  // ---------- Elf class kits (Lv 10, 14, 18, 22): same budgets as Human, Elf twists ----------
  barkstrike:  { slot: 'class-10', name: 'Barkskin Strike', mp: 4, target: 'foe', power: 1.2, self: { id: 'regen', turns: 2, pct: 0.04 }, desc: 'A blow that wraps you in bark: light regrowth for 2 turns.' },
  thornlash:   { slot: 'class-14', name: 'Thorn Lash', mp: 6, target: 'foe', power: 0.9, effect: { id: 'slow', turns: 2, chance: 1 }, desc: 'A whip of thorns that slows the foe for 2 turns.' },
  livingbark:  { slot: 'class-18', name: 'Living Bark', mp: 6, target: 'self', selfs: [{ id: 'harden', turns: 3 }, { id: 'regen', turns: 3, pct: 0.03 }], desc: 'Defense up by half and light regrowth for 3 turns.' },
  briarretort: { slot: 'class-22', name: 'Briar Retort', mp: 7, target: 'foe', power: 0.7, spendResolve: 0.35, self: { id: 'thorns', turns: 2 }, desc: 'Spend all Resolve on a counter, then grow thorns for 2 turns.' },
  leafflurry:  { slot: 'class-10', name: 'Leaf Flurry', mp: 5, target: 'foe', power: 0.7, hits: 3, critBonus: 0.1, desc: 'Three quick cuts, each more likely to crit.' },
  whispercut:  { slot: 'class-14', name: 'Whisper Cut', mp: 5, target: 'foe', power: 0.85, effect: { id: 'poison', turns: 3, chance: 1 }, desc: 'A quiet cut that poisons for 3 turns.' },
  windstep:    { slot: 'class-18', name: 'Windstep', mp: 5, target: 'self', selfs: [{ id: 'evade', turns: 2 }, { id: 'inspired', turns: 2 }], desc: 'Harder to hit and 20% more damage for 2 turns.' },
  moonfinish:  { slot: 'class-22', name: 'Moonlit Finish', mp: 7, target: 'foe', power: 0.8, spendCombo: 0.35, vsEffect: { id: 'poison', bonus: 0.4 }, desc: 'Finisher: spends Combo. Extra damage on a poisoned foe.' },
  moonbolt:    { slot: 'class-10', name: 'Moonbolt', mp: 6, target: 'foe', power: 2.0, magic: true, element: 'frost', desc: 'Frost. A cold bolt of moonlight.' },
  frostbloom:  { slot: 'class-14', name: 'Frost Bloom', mp: 6, target: 'foe', power: 1.1, magic: true, element: 'frost', effects: [{ id: 'slow', turns: 3, chance: 1 }, { id: 'freeze', turns: 1, chance: 0.15 }], desc: 'Frost. Slows, with a small chance to freeze.' },
  dewmend:     { slot: 'class-18', name: 'Dew Mend', mp: 7, target: 'self', heal: { pct: 0.18, spi: 1.4 }, cleanse: 1, desc: 'Heal yourself and wash off one bad effect.' },
  starshard:   { slot: 'class-22', name: 'Starshard Burst', mp: 9, target: 'allFoes', power: 1.3, magic: true, desc: 'Shards of starlight hit every foe.' },
  silverarrow: { slot: 'class-10', name: 'Silver Arrow', mp: 5, target: 'foe', power: 1.5, tameBoost: 0.15, desc: 'A precise arrow that makes the target easier to tame.' },
  owlsmark:    { slot: 'class-14', name: "Owl's Mark", mp: 5, target: 'foe', power: 0.5, effects: [{ id: 'mark', turns: 4, chance: 1 }, { id: 'exposed', turns: 3, chance: 1 }], desc: "Mark a foe (25% more damage to it) and it can't dodge for 3 turns." },
  leafstorm:   { slot: 'class-18', name: 'Leafstorm Volley', mp: 8, target: 'allFoes', power: 0.7, effect: { id: 'slow', turns: 2, chance: 0.35 }, desc: 'Arrows on every foe; some are slowed.' },
  vinesnare:   { slot: 'class-22', name: 'Vine Snare', mp: 6, target: 'self', self: { id: 'snare', turns: 4, root: true }, desc: 'The next foe that attacks you is stunned and slowed.' },

  // ---------- Elf path kits (Lv 25, 50, 75, 100) ----------
  rootstance:  { slot: 'path-25', name: 'Rootguard Stance', mp: 8, target: 'self', selfs: [{ id: 'guard', turns: 2 }, { id: 'regen', turns: 3, pct: 0.07 }], desc: 'Guard and regrow for 3 turns.' },
  thornwall:   { slot: 'path-50', name: 'Thornwall', mp: 9, target: 'allFoes', effect: { id: 'weaken', turns: 3, chance: 1 }, self: { id: 'thorns', turns: 3 }, desc: 'Every foe is weakened, and attackers take thorn damage.' },
  elderbark:   { slot: 'path-75', name: 'Elderbark', mp: 10, target: 'self', self: { id: 'unbreakable', turns: 2 }, desc: "You can't drop below 1 HP for 2 turns." },
  worldroot:   { slot: 'path-100', name: 'Worldroot', mp: 14, target: 'self', once: true, heal: { pct: 0.35, spi: 2 }, selfs: [{ id: 'harden', turns: 3 }, { id: 'regen', turns: 4, pct: 0.06 }], desc: 'Once per fight: a big heal, hardened, and long regrowth.' },
  crescent:    { slot: 'path-25', name: 'Crescent Cleave', mp: 8, target: 'allFoes', power: 1.1, desc: 'A moonsteel arc that hits every foe.' },
  moonbreaker: { slot: 'path-50', name: 'Moonbreaker', mp: 11, target: 'allFoes', power: 1.0, effect: { id: 'daze', turns: 2, chance: 0.5 }, desc: 'Slam every foe; many are dazed.' },
  eclipse:     { slot: 'path-75', name: 'Eclipse', mp: 9, target: 'self', selfs: [{ id: 'fury', turns: 4 }, { id: 'ward', turns: 3 }], desc: '30% more damage and 30% less damage taken.' },
  moonfall:    { slot: 'path-100', name: 'Moonfall', mp: 14, target: 'foe', power: 2.2, spendResolve: 0.4, effect: { id: 'sunder', turns: 3, chance: 1 }, desc: 'A falling-moon blow that spends all Resolve and breaks armor.' },
  galespin:    { slot: 'path-25', name: 'Gale Spin', mp: 9, target: 'allFoes', power: 0.9, hits: 2, desc: 'Spin through every foe twice on the wind.' },
  windsong:    { slot: 'path-50', name: 'Windsong', mp: 10, target: 'randomFoes', power: 0.7, hits: 5, desc: 'Five cuts on random foes.' },
  leafveil:    { slot: 'path-75', name: 'Leafveil', mp: 8, target: 'self', selfs: [{ id: 'evade', turns: 2 }, { id: 'snare', turns: 2, root: true }], desc: 'Vanish in leaves: harder to hit, and the next attacker is caught and slowed.' },
  thousandleaves: { slot: 'path-100', name: 'Thousand Leaves', mp: 16, target: 'allFoes', power: 0.7, hits: 4, fillCombo: true, desc: 'Four cuts on every foe. Fills your Combo.' },
  nightkiss:   { slot: 'path-25', name: 'Nightshade Kiss', mp: 8, target: 'foe', power: 1.35, drain: 0.55, effect: { id: 'poison', turns: 3, chance: 1 }, desc: 'A draining strike that also poisons.' },
  thornvenom:  { slot: 'path-50', name: 'Thorn Venom', mp: 10, target: 'allFoes', power: 0.6, effect: { id: 'poison', turns: 3, chance: 1 }, desc: 'Every foe is poisoned.' },
  witherbloom: { slot: 'path-75', name: 'Witherbloom', mp: 8, target: 'self', hpCost: 0.1, selfs: [{ id: 'fury', turns: 3 }, { id: 'lifesteal', turns: 3 }], desc: 'Pay 10% HP for fury and life steal over 3 turns.' },
  nightbloom:  { slot: 'path-100', name: 'Nightbloom', mp: 14, target: 'allFoes', consumePoison: 2, drain: 0.5, desc: 'Cash in every poison at once for double damage and heal from it.' },
  lunarlance:  { slot: 'path-25', name: 'Lunar Lance', mp: 12, target: 'allFoes', power: 1.15, magic: true, element: 'frost', desc: 'Frost. Moon-lances strike every foe.' },
  aurorachain: { slot: 'path-50', name: 'Aurora Chain', mp: 12, target: 'chain', hits: 3, power: 1.4, magic: true, desc: 'Aurora light jumps between up to 3 foes.' },
  frostmoon:   { slot: 'path-75', name: 'Frostmoon Prison', mp: 12, target: 'foe', power: 1.0, magic: true, element: 'frost', effect: { id: 'freeze', turns: 2, chance: 1 }, desc: 'Frost. Freeze one foe solid for 2 turns.' },
  starbornnova:{ slot: 'path-100', name: 'Starborn Nova', mp: 22, target: 'allFoes', power: 2.1, magic: true, desc: 'A burst of starlight on every foe.' },
  dewfall:     { slot: 'path-25', name: 'Dewfall', mp: 9, target: 'self', heal: { pct: 0.15, spi: 1.5 }, self: { id: 'regen', turns: 4, pct: 0.1 }, desc: 'A gentle heal and strong regrowth for 4 turns.' },
  clearspring: { slot: 'path-50', name: 'Clear Spring', mp: 8, target: 'self', cleanse: 9, heal: { pct: 0.15, spi: 1 }, desc: 'Wash off every bad effect and heal.' },
  wellspring:  { slot: 'path-75', name: 'Wellspring', mp: 12, target: 'self', ally: true, selfs: [{ id: 'ward', turns: 3 }, { id: 'regen', turns: 3, pct: 0.06 }], desc: 'Healing water: 30% less damage and mending for 3 turns.' },
  springheart: { slot: 'path-100', name: 'Springheart', mp: 16, target: 'self', once: true, ally: true, revive: 0.5, self: { id: 'lifeward', turns: 5 }, desc: 'Once per fight: if you fall in the next 5 turns, rise with half HP. In a party, cast it on a fallen friend to bring them back at half HP.' },
  moonwolf:    { slot: 'path-25', name: 'Moonwolf Call', mp: 7, target: 'foe', petStrikes: 2, desc: 'Your companion strikes twice right now.' },
  owlbond:     { slot: 'path-50', name: 'Owl Bond', mp: 9, target: 'foe', self: { id: 'bond', turns: 4 }, effect: { id: 'exposed', turns: 3, chance: 1 }, desc: "Your companion's hits heal you, and the owl stops the foe from dodging." },
  moonpack:    { slot: 'path-75', name: 'Moonpack Charge', mp: 11, target: 'allFoes', petAll: 1.2, desc: 'Your companion tramples every foe.' },
  wildsoul:    { slot: 'path-100', name: 'Wildsoul', mp: 16, target: 'self', summon: { turns: 3 }, desc: 'A spirit wolf joins the fight for 3 turns.' },
  sunshot:     { slot: 'path-25', name: 'Sunshot', mp: 9, target: 'foe', power: 2.8, critBonus: 0.3, desc: 'A sun-bright shot with a high critical chance.' },
  dawnpiercer: { slot: 'path-50', name: 'Dawnpiercer', mp: 10, target: 'randomFoes', hits: 2, distinct: true, power: 1.8, ignoreDef: true, desc: 'Ignores armor and passes through 2 foes.' },
  galewing:    { slot: 'path-75', name: 'Galewing', mp: 8, target: 'self', self: { id: 'focus', turns: 4 }, desc: 'Critical chance up by 40% for 4 turns.' },
  sunpiercer:  { slot: 'path-100', name: 'Sunpiercer', mp: 16, target: 'foe', power: 3.0, sureCrit: true, markedBonus: 1.0, desc: 'Always a critical hit. Double damage on a marked foe.' },
};


// Race signature skill, passive and twist. The twist changes how every skill works.
const RACE_KITS = {
  human:     { signature: 'rally',        passive: { xpMult: 1.1 },          passiveText: 'Quick learner: +10% XP.',
               twist: { mpMult: 0.9 },             twistText: 'Versatile: skills cost 10% less MP.' },
  elf:       { signature: 'moonstep',     passive: { dodge: 0.05 },          passiveText: 'Light-footed: +5% dodge.',
               twist: { skillCrit: 0.08 },         twistText: 'Keen: skills get +8% critical chance.' },
  dwarf:     { signature: 'stoneskin',    passive: { hpMult: 1.1 },          passiveText: 'Hardy: +10% max HP.',
               twist: { shorterBad: 1 },           twistText: 'Stubborn: bad effects on you wear off a turn sooner.' },
  orc:       { signature: 'bloodroar',    passive: { rage: 0.2 },            passiveText: 'Rage: +20% damage below half HP.',
               twist: { weaponSkill: 0.1 },        twistText: 'Brutal: weapon skills deal 10% more.' },
  dragonoid: { signature: 'dragonbreath', passive: { damageResist: 0.08 },   passiveText: 'Scales: take 8% less damage from everything.',
               twist: { burnChance: 0.2 },         twistText: 'Smolder: damaging skills have a 20% chance to burn.' },
  fae:       { signature: 'pixiedust',    passive: { tame: 0.1, crit: 0.05 }, passiveText: 'Fae luck: +10% tame chance and +5% critical chance.',
               twist: { freeSkill: 0.15 },         twistText: 'Whimsy: 15% chance a skill costs no MP.' },
  revenant:  { signature: 'gravetouch',   passive: { undying: true },        passiveText: 'Undying: once per fight, survive a killing blow at 1 HP.',
               twist: { skillDrain: 0.05 },        twistText: 'Hunger: damaging skills heal you 5% of the damage.' },
  automaton: { signature: 'overclock',    passive: { immune: ['poison', 'bleed'] }, passiveText: 'Plated: immune to poison and bleed.',
               twist: { chargeEvery: 3, chargeBonus: 0.5 }, twistText: 'Charge: every 3rd skill deals 50% more.' },
};
const SIGNATURE_LEVEL = 3;

// Class and path kits, per race. Missing races fall back to 'human'.
const CLASS_KITS = {
  human: {
    warden:   [['bulwark', 10], ['shieldbash', 14], ['ironhide', 18], ['retaliate', 22]],
    duelist:  [['flurry', 10], ['rend', 14], ['quickstep', 18], ['execution', 22]],
    arcanist: [['wisplance', 10], ['frostbind', 14], ['mend', 18], ['emberburst', 22]],
    stalker:  [['pinshot', 10], ['huntersmark', 14], ['volley', 18], ['snaretrap', 22]],
  },
  elf: {
    warden:   [['barkstrike', 10], ['thornlash', 14], ['livingbark', 18], ['briarretort', 22]],
    duelist:  [['leafflurry', 10], ['whispercut', 14], ['windstep', 18], ['moonfinish', 22]],
    arcanist: [['moonbolt', 10], ['frostbloom', 14], ['dewmend', 18], ['starshard', 22]],
    stalker:  [['silverarrow', 10], ['owlsmark', 14], ['leafstorm', 18], ['vinesnare', 22]],
  },
};
const PATH_KITS = {
  human: {
    guardian:    [['fortify', 25], ['tauntroar', 50], ['unbreakable', 75], ['laststand', 100]],
    warbringer:  [['cleave', 25], ['earthshaker', 50], ['warcry', 75], ['sunder', 100]],
    bladedancer: [['whirlwind', 25], ['bladewaltz', 50], ['mirage', 75], ['thousandcuts', 100]],
    bloodreaver: [['drain', 25], ['hemorrhage', 50], ['crimsonfrenzy', 75], ['sanguinefeast', 100]],
    lightbinder: [['starfall', 25], ['chainlightning', 50], ['glacialprison', 75], ['lumennova', 100]],
    mender:      [['renew', 25], ['purify', 50], ['sanctuary', 75], ['rebirth', 100]],
    beastcaller: [['packcall', 25], ['wildbond', 50], ['stampede', 75], ['spiritwild', 100]],
    deadeye:     [['aimedshot', 25], ['piercing', 50], ['eagleeye', 75], ['heartseeker', 100]],
  },
  elf: {
    guardian:    [['rootstance', 25], ['thornwall', 50], ['elderbark', 75], ['worldroot', 100]],
    warbringer:  [['crescent', 25], ['moonbreaker', 50], ['eclipse', 75], ['moonfall', 100]],
    bladedancer: [['galespin', 25], ['windsong', 50], ['leafveil', 75], ['thousandleaves', 100]],
    bloodreaver: [['nightkiss', 25], ['thornvenom', 50], ['witherbloom', 75], ['nightbloom', 100]],
    lightbinder: [['lunarlance', 25], ['aurorachain', 50], ['frostmoon', 75], ['starbornnova', 100]],
    mender:      [['dewfall', 25], ['clearspring', 50], ['wellspring', 75], ['springheart', 100]],
    beastcaller: [['moonwolf', 25], ['owlbond', 50], ['moonpack', 75], ['wildsoul', 100]],
    deadeye:     [['sunshot', 25], ['dawnpiercer', 50], ['galewing', 75], ['sunpiercer', 100]],
  },
};
const NOVICE_KIT = [['steady', 1], ['patchup', 5]];

// Dwarf, Orc, Dragonoid, Fae, Revenant and Automaton kits are built from the Human ones (see skills-races.js).
require('./skills-races').build(SKILLS, CLASS_KITS, PATH_KITS);

const classKit = (race, cls) => (CLASS_KITS[race] && CLASS_KITS[race][cls]) || CLASS_KITS.human[cls] || [];
const pathKit = (race, path) => (PATH_KITS[race] && PATH_KITS[race][path]) || PATH_KITS.human[path] || [];

// ---------- path passives ----------
// Always on once you take the path. Only paths that need extra identity have one so far.
const PATH_PASSIVES = {
  // hitEffect: chance for your hits to start an effect; dotHeal: your damage-over-time of that kind heals you
  bloodreaver: { name: 'Crimson Thirst', hitEffect: { id: 'bleed', turns: 2, chance: 0.25 }, dotHeal: { id: 'bleed', pct: 0.5 },
    text: 'Your hits have a 25% chance to start a 2-turn bleed, and your bleeds heal you for half the damage they deal.',
    byRace: {
      elf: { name: 'Nightshade Thirst', hitEffect: { id: 'poison', turns: 2, chance: 0.25 }, dotHeal: { id: 'poison', pct: 0.5 },
        text: 'Your hits have a 25% chance to poison for 2 turns, and your poisons heal you for half the damage they deal.' },
      fae: { name: 'Venom Thirst', hitEffect: { id: 'poison', turns: 2, chance: 0.25 }, dotHeal: { id: 'poison', pct: 0.5 },
        text: 'Your hits have a 25% chance to poison for 2 turns, and your poisons heal you for half the damage they deal.' },
      revenant: { name: 'Grave Thirst', hitEffect: { id: 'poison', turns: 2, chance: 0.25 }, dotHeal: { id: 'poison', pct: 0.5 },
        text: 'Your hits have a 25% chance to rot the foe (poison) for 2 turns, and your rot heals you for half the damage it deals.' },
      dragonoid: { name: 'Ember Thirst', hitEffect: { id: 'burn', turns: 2, chance: 0.25 }, dotHeal: { id: 'burn', pct: 0.5 },
        text: 'Your hits have a 25% chance to burn for 2 turns, and your burns heal you for half the damage they deal.' },
    },
  },
};
// The path passive for this race (a race can have its own version).
function pathPassive(race, path) {
  const p = PATH_PASSIVES[path];
  if (!p) return null;
  return (p.byRace && p.byRace[race]) || p;
}

// ---------- cooldowns ----------
// cd = how many of your turns you wait before using the skill again (0 = every turn).
// A skill can set its own cd; otherwise it gets the default for its slot.
const COOLDOWN_BY_SLOT = {
  'novice-1': 0, 'novice-5': 2, race: 3,
  'class-10': 1, 'class-14': 2, 'class-18': 2, 'class-22': 3,
  'path-25': 2, 'path-50': 3, 'path-75': 4, 'path-100': 4,
};
// Big hitters can't be used before this round, so nobody gets deleted on turn one.
const BIG_HITTER_ROUND = 3;
const BIG_HITTERS = ['aimedshot', 'heartseeker', 'sunder', 'lumennova', 'thousandcuts', 'sanguinefeast',
  'sunshot', 'sunpiercer', 'moonfall', 'starbornnova', 'thousandleaves', 'nightbloom'];
for (const [id, sk] of Object.entries(SKILLS)) {
  if (sk.cd == null) sk.cd = COOLDOWN_BY_SLOT[sk.slot] ?? 2;
  if (sk.fromRound == null && (BIG_HITTERS.includes(id) || BIG_HITTERS.includes(sk.base))) sk.fromRound = BIG_HITTER_ROUND;
}
// Why a skill can't be used this round (or null if it can). readyAt = { skillId: first round it's usable again }
function skillBlock(id, round, readyAt = {}) {
  const sk = SKILLS[id];
  if (round < (sk.fromRound || 1)) return `${sk.name} can be used from round ${sk.fromRound}.`;
  if (round < (readyAt[id] || 0)) { const n = readyAt[id] - round; return `${sk.name} is ready in ${n} turn${n > 1 ? 's' : ''}.`; }
  return null;
}
// Call after using a skill in `round`.
function startCooldown(id, round, readyAt) { const cd = SKILLS[id].cd || 0; if (cd > 0) readyAt[id] = round + cd + 1; }

module.exports = { PATH_PASSIVES, pathPassive, COOLDOWN_BY_SLOT, BIG_HITTER_ROUND, BIG_HITTERS, skillBlock, startCooldown, EFFECTS, SKILLS, RACE_KITS, SIGNATURE_LEVEL, CLASS_KITS, PATH_KITS, NOVICE_KIT, classKit, pathKit };
