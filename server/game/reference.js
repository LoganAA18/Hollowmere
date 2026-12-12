// Practice monsters on a smooth level curve, used by the balance simulator.
// Engine step 3 builds the real monsters from this same curve.
//   standard: one ordinary foe   group: one of three weaker foes   boss: one big foe
const CURVE = {
  hp:  L => 24 + 10 * L + 0.10 * L * L,
  str: L => 5 + 1.25 * L,
  def: L => 1 + 0.55 * L,
  agi: L => 3 + 0.5 * L,
};
const KINDS = {
  standard: { hp: 1, str: 1, def: 1, agi: 1 },
  group:    { hp: 0.55, str: 0.7, def: 0.9, agi: 1 },
  // boss hits get harder as levels rise, because players gain skills and promotion stats
  // a tougher boss to see which setups have room to spare
  challenge:{ hp: 3.5, str: L => 1.8 + 1.1 * (L / 100), def: 1.3, agi: 1, boss: true },
  boss:     { hp: 3.0, str: L => 1.4 + 0.9 * (L / 100), def: 1.2, agi: 0.9, boss: true },
};

function refMonster(level, kind = 'standard', i = 0) {
  const k = KINDS[kind];
  return {
    id: `ref-${kind}`, name: kind === 'boss' || kind === 'challenge' ? 'Practice Colossus' : kind === 'group' ? 'Practice Imp' : 'Practice Brute',
    level, boss: !!k.boss,
    hp: Math.round(CURVE.hp(level) * k.hp), str: Math.round(CURVE.str(level) * (typeof k.str === 'function' ? k.str(level) : k.str)),
    def: Math.round(CURVE.def(level) * k.def), agi: Math.round(CURVE.agi(level) * k.agi),
    magic: i % 2 === 1, // every other group member casts spells too
  };
}

function refEncounter(level, kind) {
  const n = kind === 'group' ? 3 : 1;
  return Array.from({ length: n }, (_, i) => refMonster(level, kind, i));
}

module.exports = { CURVE, KINDS, refMonster, refEncounter };
