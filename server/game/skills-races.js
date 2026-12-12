// Race versions of the class and path kits for Dwarf, Orc, Dragonoid, Fae, Revenant and Automaton.
// Each race skill is built from the Human skill in the same slot, so it has the same power budget.
// A race renames it and swaps some effects to fit its theme (for example Dragonoid bleeds become burns).
// Human and Elf kits are written out by hand in skills-data.js.

// Skill order every list below follows.
const CLASS_ORDER = {
  warden:   ['bulwark', 'shieldbash', 'ironhide', 'retaliate'],
  duelist:  ['flurry', 'rend', 'quickstep', 'execution'],
  arcanist: ['wisplance', 'frostbind', 'mend', 'emberburst'],
  stalker:  ['pinshot', 'huntersmark', 'volley', 'snaretrap'],
};
const PATH_ORDER = {
  guardian:    ['fortify', 'tauntroar', 'unbreakable', 'laststand'],
  warbringer:  ['cleave', 'earthshaker', 'warcry', 'sunder'],
  bladedancer: ['whirlwind', 'bladewaltz', 'mirage', 'thousandcuts'],
  bloodreaver: ['drain', 'hemorrhage', 'crimsonfrenzy', 'sanguinefeast'],
  lightbinder: ['starfall', 'chainlightning', 'glacialprison', 'lumennova'],
  mender:      ['renew', 'purify', 'sanctuary', 'rebirth'],
  beastcaller: ['packcall', 'wildbond', 'stampede', 'spiritwild'],
  deadeye:     ['aimedshot', 'piercing', 'eagleeye', 'heartseeker'],
};

// effects: swap one effect for another everywhere in the race's kits.
// elements: swap spell elements (frost, fire, storm).
// Names follow CLASS_ORDER then PATH_ORDER.
const RACE_SETS = {
  dwarf: {
    theme: 'Stone, thunder, runes and hearth. Dwarves brace instead of dodging.',
    effects: { evade: 'harden' },
    elements: { frost: 'storm' },
    descs: { frostbind: 'Storm. A thunder rune that slows the target.' },
    names: {
      warden:   ['Anvil Strike', 'Stonebash', 'Granite Hide', "Mountain's Answer"],
      duelist:  ['Axe Flurry', 'Notched Cut', 'Brace', "Headsman's Chop"],
      arcanist: ['Rune Spark', 'Thunder Rune', 'Hearth Draught', 'Forgefire Burst'],
      stalker:  ['Bolt Shot', "Miner's Mark", 'Bolt Hail', 'Tripwire'],
      guardian:    ['Stoneguard Stance', 'Granite Roar', 'Mountainheart', 'Everstone'],
      warbringer:  ['Thunder Sweep', 'Forgequake', 'Stormanvil Cry', 'Skyhammer'],
      bladedancer: ['Chainwhirl', 'Cinderstep Waltz', 'Iron Brace', 'Starsteel Tempest'],
      bloodreaver: ['Bear Maul', 'Bloodbeard Rend', 'Ragebear', 'Wrathfeast'],
      lightbinder: ['Gemfall', 'Crystal Arc', 'Deep Geode', 'Deepcrown Nova'],
      mender:      ['Hearthbrew', 'Cleansing Ale', 'Hearthsong', 'Everhearth'],
      beastcaller: ['Ram Charge', 'Cave Bond', 'Burrow Stampede', 'Mountainsoul'],
      deadeye:     ['Brass Bolt', 'Ballista Bolt', 'Brassight', 'Runeshot'],
    },
  },
  orc: {
    theme: 'War drums, javelins and spirits. Orcs weaken foes instead of slowing them, and rage instead of dodging.',
    effects: { slow: 'weaken', evade: 'fury' },
    elements: { frost: 'fire' },
    descs: { frostbind: 'Fire. Choking ash that weakens the target.', aimedshot: 'A heavy, deadly throw with a high critical chance.' },
    names: {
      warden:   ['Tusk Bash', 'Skull Crack', 'Scarred Hide', 'Payback'],
      duelist:  ['Savage Flurry', 'Jagged Cut', 'War Fury', 'Skullsplitter'],
      arcanist: ['Fire Spit', 'Ash Curse', 'Blood Mend', 'Pyre Burst'],
      stalker:  ['Javelin Toss', 'Prey Mark', 'Javelin Rain', 'Spike Pit'],
      guardian:    ['Warhide', 'Bellow', 'Bonewall', 'Last Roar'],
      warbringer:  ['Wide Chop', 'Ground Pound', 'War Drums', 'Gutbreaker'],
      bladedancer: ['Spin Slash', 'Frenzy Cuts', 'Battle Trance', 'Hundred Slashes'],
      bloodreaver: ['Gore Drain', 'Savage Wounds', 'Bloodrage', 'Gorefeast'],
      lightbinder: ['Ash Rain', 'Storm Totem', 'Cinder Cage', 'Pyre Nova'],
      mender:      ['Shaman Salve', 'Spirit Cleanse', 'Ancestor Ward', "Ancestor's Return"],
      beastcaller: ['Warg Call', 'Warg Bond', 'Warg Stampede', 'Great Spirit'],
      deadeye:     ['Heavy Javelin', 'Skewer', "Hunter's Trance", 'Heartspear'],
    },
  },
  dragonoid: {
    theme: 'Claws, scales and fire. Dragonoid wounds burn instead of bleeding, and scales ward instead of dodging.',
    effects: { bleed: 'burn', evade: 'ward' },
    elements: { frost: 'fire' },
    descs: { frostbind: 'Fire. Thick smoke that slows the target.' },
    names: {
      warden:   ['Scale Slam', 'Tail Sweep', 'Scale Harden', "Dragon's Spite"],
      duelist:  ['Claw Flurry', 'Searing Rake', 'Ember Scales', 'Clawfinish'],
      arcanist: ['Flame Lance', 'Smoke Bind', 'Inner Fire', 'Dragonfire Burst'],
      stalker:  ['Fire Dart', "Hunter's Brand", 'Ember Volley', 'Ash Snare'],
      guardian:    ['Scaleguard', 'Dread Roar', 'Wyrmheart', 'Ancient Scales'],
      warbringer:  ['Wing Cleave', 'Tail Quake', 'Dragon Rage', 'Wyrmbreaker'],
      bladedancer: ['Claw Storm', 'Raking Waltz', 'Wing Veil', 'Thousand Claws'],
      bloodreaver: ['Searing Drain', 'Ember Wounds', 'Blood Blaze', 'Inferno Feast'],
      lightbinder: ['Meteor Fall', 'Storm Breath', 'Obsidian Prison', 'Sun Dragon Nova'],
      mender:      ['Warm Embers', 'Purifying Flame', 'Hearth Wings', 'Phoenix Heart'],
      beastcaller: ['Drake Call', 'Drake Bond', 'Drake Stampede', 'Elder Wyrm'],
      deadeye:     ['Ember Shot', 'Searing Bolt', 'Dragon Eye', 'Wyrmpiercer'],
    },
  },
  fae: {
    theme: 'Mushrooms, beetles, moths and flowers. Fae poison instead of bleeding and daze instead of stunning.',
    effects: { bleed: 'poison', stun: 'daze' },
    elements: {},
    names: {
      warden:   ['Beetle Bash', 'Spore Puff', 'Shell Up', 'Thorny Reply'],
      duelist:  ['Petal Flurry', 'Toxin Prick', 'Flutter', 'Pixie Finish'],
      arcanist: ['Glimmer Lance', 'Frost Petal', 'Nectar Mend', 'Glitter Burst'],
      stalker:  ['Thistle Dart', 'Moth Mark', 'Seed Volley', 'Mushroom Ring'],
      guardian:    ['Beetleshell', 'Buzzing Taunt', 'Hardshell', 'Elder Beetle'],
      warbringer:  ['Petal Cleave', 'Spore Quake', 'Wild Bloom', 'Stag Beetle Crush'],
      bladedancer: ['Moth Whirl', 'Wingdust Waltz', 'Glamour', 'Thousand Wings'],
      bloodreaver: ['Venom Sip', 'Spore Cloud', 'Nightcap Frenzy', 'Toxic Feast'],
      lightbinder: ['Starlit Spores', 'Fairy Chain', 'Dewdrop Prison', 'Moonflower Nova'],
      mender:      ['Blossom Mend', 'Cleansing Dew', 'Flower Circle', 'Rebloom'],
      beastcaller: ['Critter Call', 'Glow Bond', 'Critter Stampede', 'Great Moth'],
      deadeye:     ['Thorn Shot', 'Needle Arrow', 'Moth Eyes', 'Wasp Sting'],
    },
  },
  revenant: {
    theme: 'Graves, souls and eye-light. Revenant wounds rot (poison), chills weaken, and they fade into wards.',
    effects: { bleed: 'poison', slow: 'weaken', evade: 'ward' },
    elements: {},
    descs: { frostbind: 'Frost. A grave chill that weakens the target.' },
    names: {
      warden:   ['Grave Slam', 'Tomb Bash', 'Bone Plate', 'Vengeance'],
      duelist:  ['Ghost Flurry', 'Rot Cut', 'Fade', "Reaper's Cut"],
      arcanist: ['Soul Lance', 'Grave Chill', 'Soul Mend', 'Wraithfire'],
      stalker:  ['Bone Arrow', 'Death Mark', 'Bone Volley', 'Grasping Hands'],
      guardian:    ['Tombguard', 'Wail', 'Deathless', 'Crypt Lord'],
      warbringer:  ['Scythe Sweep', 'Grave Quake', 'Dread Cry', 'Soul Sunder'],
      bladedancer: ['Spectral Spin', 'Haunting Waltz', 'Ghost Veil', 'Thousand Souls'],
      bloodreaver: ['Soul Drain', 'Grave Rot', 'Hunger', 'Soul Feast'],
      lightbinder: ['Wisp Fall', 'Soul Chain', 'Coffin Prison', 'Gravelight Nova'],
      mender:      ['Grave Mend', 'Exorcise', 'Hallowed Ground', 'Undying Vigil'],
      beastcaller: ['Ghoul Call', 'Soul Bond', 'Ghoul Stampede', 'Bone Dragon'],
      deadeye:     ['Ghost Shot', 'Soul Arrow', 'Eye-light', 'Reaper Shot'],
    },
  },
  automaton: {
    theme: 'Pistons, saws and arc coils. Automatons brace on plating instead of dodging, and run on lightning.',
    effects: { evade: 'harden' },
    elements: { frost: 'storm' },
    names: {
      warden:   ['Piston Punch', 'Hammer Arm', 'Plating', 'Recoil Strike'],
      duelist:  ['Blade Arms', 'Saw Cut', 'Thrusters', 'Overdrive Finish'],
      arcanist: ['Arc Lance', 'Static Bind', 'Self Repair', 'Surge Burst'],
      stalker:  ['Rivet Shot', 'Target Lock', 'Rivet Barrage', 'Shock Trap'],
      guardian:    ['Bulkhead', 'Siren Blare', 'Failsafe', 'Fortress Protocol'],
      warbringer:  ['Hammer Sweep', 'Quake Drive', 'Combat Mode', 'Breaker Drill'],
      bladedancer: ['Spin Cycle', 'Blade Storm', 'Mirror Plating', 'Thousand Blades'],
      bloodreaver: ['Leech Coil', 'Shrapnel', 'Red Line', 'Oil Feast'],
      lightbinder: ['Arc Rain', 'Tesla Chain', 'Cryo Lock', 'Reactor Nova'],
      mender:      ['Repair Pulse', 'Debug', 'Repair Field', 'Backup Core'],
      beastcaller: ['Drone Call', 'Drone Link', 'Drone Swarm', 'War Mech'],
      deadeye:     ['Rail Shot', 'Pierce Round', 'Targeting Lens', 'Rail Cannon'],
    },
  },
};

// Words in a description that change when an effect is swapped.
const WORDS = {
  bleed: ['bleeds', 'bleeding', 'bleed'], burn: ['burns', 'burning', 'burn'], poison: ['poisons', 'poisoned', 'poison'],
  stun: ['stuns', 'stunned', 'stun'], daze: ['dazes', 'dazed', 'daze'], slow: ['slows', 'slowed', 'slow'],
  weaken: ['weakens', 'weakened', 'weaken'],
};
const ELEMENT_WORD = { frost: 'Frost', fire: 'Fire', storm: 'Storm' };
const CONSUME = { bleed: 'consumeBleed', poison: 'consumePoison', burn: 'consumeBurn' };

function swapEffect(e, map) { return e && map[e.id] ? { ...e, id: map[e.id] } : e; }

function raceSkill(base, set, name) {
  const sk = { ...base, name, base: base.id };
  const fx = set.effects || {};
  if (sk.effect) sk.effect = swapEffect(sk.effect, fx);
  if (sk.effects) sk.effects = sk.effects.map(e => swapEffect(e, fx));
  if (sk.self) sk.self = swapEffect(sk.self, fx);
  if (sk.selfs) sk.selfs = sk.selfs.map(e => swapEffect(e, fx));
  let desc = base.desc;
  const freezes = [sk.effect, ...(sk.effects || [])].some(e => e && e.id === 'freeze');
  if (sk.element && !freezes && set.elements && set.elements[sk.element]) {
    const to = set.elements[sk.element];
    desc = desc.replace(ELEMENT_WORD[sk.element], ELEMENT_WORD[to]);
    sk.element = to;
  }
  if (sk.consumeBleed && fx.bleed) { sk[CONSUME[fx.bleed]] = sk.consumeBleed; delete sk.consumeBleed; }
  for (const [from, to] of Object.entries(fx)) {
    if (!WORDS[from] || !WORDS[to]) continue;
    WORDS[from].forEach((w, i) => { desc = desc.replace(new RegExp(`\\b${w}\\b`, 'g'), WORDS[to][i]); });
  }
  if (fx.evade && /harder to hit|evasive/i.test(desc)) {
    const what = { harden: 'defense up by half', ward: 'take 30% less damage', fury: '30% more damage' }[fx.evade];
    desc = desc.replace(/[Mm]uch harder to hit|[Hh]arder to hit|[Bb]ecome evasive/, m => (m[0] === m[0].toUpperCase() ? what[0].toUpperCase() + what.slice(1) : what));
  }
  desc = desc.replace('starts poisoned', 'is poisoned').replace(/attacks you is (dazed|weakened)/, 'attacks you is stunned');
  sk.desc = (set.descs && set.descs[base.id]) || desc;
  delete sk.id;
  return sk;
}

// Adds every race skill to `skills` and fills the race entries of the kit tables.
function build(skills, classKits, pathKits) {
  for (const [race, set] of Object.entries(RACE_SETS)) {
    classKits[race] = {}; pathKits[race] = {};
    for (const [order, kits, levels] of [[CLASS_ORDER, classKits, [10, 14, 18, 22]], [PATH_ORDER, pathKits, [25, 50, 75, 100]]]) {
      for (const [key, ids] of Object.entries(order)) {
        kits[race][key] = ids.map((baseId, i) => {
          const id = `${race}_${baseId}`;
          skills[id] = raceSkill({ ...skills[baseId], id: baseId }, set, set.names[key][i]);
          return [id, levels[i]];
        });
      }
    }
  }
}

module.exports = { RACE_SETS, CLASS_ORDER, PATH_ORDER, build };
