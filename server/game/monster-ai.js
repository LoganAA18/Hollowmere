// Monster battle AI ("the brain") and the fair-fight rules ("the referee").
//
// The brain: each monster turn, a monster looks at the fight and scores what it could do
// (attack, or one of its ready moves) by how useful it is right now: heal when hurt, shield
// after a heavy hit, hex you only if you don't already have that ailment, call help when
// outnumbered, never wind up a big blow into a raised guard. Sharper monsters (elites,
// bosses, higher levels) pick the best option more often; the rest mix it up, so fights
// don't play out the same way every time. Very young monsters sometimes hesitate.
//
// The referee: rules that stop a fight from turning one-sided in a single bad moment.
//   - burst cap:   one monster turn can't take more than a share of a player's max HP
//   - window cap:  all monsters together can't take more than a share of your max HP between
//                  two of your turns (so you never go from healthy to knocked out unseen)
//   - pack rule:   a pack uses one special move a round (more in big party fights), so
//                  three monsters never all hex or slam you at once
//   - steady:      after a stun or freeze wears off you can't be stunned or frozen again
//                  for a couple of rounds (no stun-lock)
//   - fair aim:    a wound-up blow lands on the player it warned, so they can brace
//   - one sore at a time: a normal monster won't add a second poison/bleed/burn on top of one
//                  you already have (elites and bosses will)
//
// The mood (tempo): monsters read who is winning. When you're losing badly they get cocky and
// ease off (fewer special moves, no calling for help while you're under half HP), so a bad start
// can still be turned around. When you're stomping them they get desperate and play their
// best moves, so an easy fight still has some bite. Bosses feel it only half as much.
// Damage over time (poison, bleed, burn) is not capped: you can see it coming and cure it.
//
// Every number is a draft. AI=0 in the environment turns the brain and referee off
// (balance tools compare both: node tools/balance/ai.js).

const AI = {
  enabled: process.env.AI !== '0',
  // how often a monster picks its best option (else a weighted pick among good ones)
  smarts: { normal: 0.4, elite: 0.65, boss: 0.85 },
  smartsPerLevel: 1 / 400,      // +0.25 by level 100
  // a young normal monster may hesitate: 15% at Lv 1, gone by Lv 15
  hesitate: L => Math.max(0, 0.15 - 0.01 * (L - 1)),
  // most of a player's max HP one monster turn can take, by the monster's rank
  burstCap: { normal: 0.35, elite: 0.45, boss: 0.6 },
  // most of a player's max HP all monsters can take between two of that player's turns,
  // by the toughest monster still standing (null = no cap)
  windowCap: { normal: 0.55, elite: 0.65, boss: 0.8 },
  // offensive specials a pack may use per round (bosses don't count and aren't limited)
  packSpecials: nPlayers => 1 + Math.floor((nPlayers - 1) / 2),
  offensive: ['slam', 'flurry', 'hex', 'drain', 'call', 'rally'],
  steadyRounds: 2,
  // what an ailment on a player is worth to a monster, in "basic attacks"
  // the mood: how far monsters ease off when you're losing, and push when you're winning
  easeMax: 0.5,                 // up to half as many special moves, and a bit less sharp
  pushMax: 0.3,                 // up to 30% more special moves, and sharper
  moodDeadZone: 0.15,           // an even-ish fight (within 15% HP share) changes nothing
  callBelow: 0.5,               // a normal monster won't call for help while you're under half HP
  dots: ['poison', 'bleed', 'burn'],
  hexValue: { poison: 0.9, bleed: 0.9, burn: 0.9, slow: 0.4, weaken: 0.8, daze: 0.6, freeze: 1.2, stun: 1.0, sunder: 0.8 },
};

const RANK_ORDER = { normal: 0, elite: 1, boss: 2 };
const rankOf = f => (f.boss ? 'boss' : f.rank === 'elite' ? 'elite' : 'normal');

function smartsOf(foe) {
  return Math.min(0.97, AI.smarts[rankOf(foe)] + (foe.level || 1) * AI.smartsPerLevel);
}

// The toughest rank among the monsters still standing (for the window cap).
function topRank(foes) {
  let r = 'normal';
  for (const f of foes) if (f.hp > 0 && RANK_ORDER[rankOf(f)] > RANK_ORDER[r]) r = rankOf(f);
  return r;
}

// The mood from how the fight is going. playerShare / foeShare: average HP share left on each side.
// Returns { ease, push }, each 0..max.
function mood(playerShare, foeShare, boss) {
  const p = playerShare - foeShare;
  const k = boss ? 0.5 : 1;
  const ramp = x => Math.max(0, Math.min(1, (x - AI.moodDeadZone) / 0.5));
  return { ease: ramp(-p) * AI.easeMax * k, push: ramp(p) * AI.pushMax * k };
}

// Scores one option. ctx: { foe, target, mv, frac(u), has(u, id), allies (live foes),
// playerSide (live ally units), hitHard (foe lost a big chunk since its last turn),
// powered (target is buffed up), steady (target can't be stunned/frozen now) }
function score(ctx) {
  const { foe, target, mv, frac, has } = ctx;
  if (!mv) return 1; // basic attack
  const missing = 1 - frac(foe);
  switch (mv.kind) {
    case 'heal': return 0.6 + 3 * missing;
    case 'mend': {
      const worst = ctx.allies.reduce((a, f) => (frac(f) < frac(a) ? f : a), ctx.allies[0]);
      return 0.6 + 3.2 * (1 - frac(worst));
    }
    case 'shield': return 0.5 + (ctx.hitHard ? 0.7 : 0) + (ctx.powered ? 0.5 : 0);
    case 'enrage': return 3;
    case 'call': return 0.7 + 0.35 * Math.max(0, ctx.playerSide.length - ctx.allies.length + 1) + (frac(foe) < 0.5 ? 0.4 : 0);
    case 'rally': return 0.3 + 0.35 * ctx.allies.filter(f => !mv.effects.every(e => has(f, e.id))).length;
    case 'slam': return 2.2 * 0.75 * (has(target, 'guard') || has(target, 'ward') ? 0.3 : 1) * (has(target, 'evade') ? 0.6 : 1);
    case 'flurry': return mv.power * mv.hits * (has(target, 'evade') ? 0.6 : 1);
    case 'hex': {
      if (has(target, mv.effect.id)) return 0.2;
      if ((mv.effect.id === 'freeze' || mv.effect.id === 'stun') && ctx.steady) return mv.power;
      return mv.power + (AI.hexValue[mv.effect.id] || 0.4);
    }
    case 'drain': return mv.power + mv.power * mv.heal * 2 * missing;
    default: return 0.5;
  }
}

// Picks among options [{ id, mv, value }]: the best one `smarts` of the time,
// otherwise a weighted pick that favours good options.
function choose(options, smarts, rng) {
  if (options.length === 1) return options[0];
  const best = options.reduce((a, o) => (o.value > a.value ? o : a));
  if (rng() < smarts) return best;
  const w = options.map(o => Math.max(0.05, o.value) ** 2);
  let x = rng() * w.reduce((a, v) => a + v, 0);
  for (let i = 0; i < options.length; i++) { x -= w[i]; if (x < 0) return options[i]; }
  return options[options.length - 1];
}

// Who a monster goes after in a party fight, by its role. `live` are the players standing.
// brute/tank: whoever last hurt it (often); skirmisher: a hurt player (sometimes);
// caster: someone its hex would work on; support and the rest: anyone.
function pickTarget(foe, live, { role, aggroKey, frac, has, hexId, smarts }, rng) {
  if (live.length <= 1) return live[0];
  const ag = live.find(u => u.key === aggroKey);
  if ((role === 'brute' || role === 'tank') && ag && rng() < 0.65) return ag;
  if (role === 'skirmisher' && rng() < smarts * 0.5) {
    const hurtOne = live.reduce((a, u) => (frac(u) < frac(a) ? u : a));
    if (frac(hurtOne) < 0.6) return hurtOne;
  }
  if (role === 'caster' && hexId && rng() < smarts) {
    const open = live.filter(u => !has(u, hexId));
    if (open.length) return open[Math.floor(rng() * open.length)];
  }
  if (ag && rng() < 0.5) return ag;
  return live[Math.floor(rng() * live.length)];
}

// How much of `dmg` a monster hit may really deal to a player, under the burst and window caps.
// turnDealt: what this monster turn already dealt to the player; windowTaken: what all monsters
// dealt since the player's last turn.
function capHit(dmg, { maxHp, rank, top, turnDealt, windowTaken }) {
  let room = AI.burstCap[rank] * maxHp - turnDealt;
  const wc = AI.windowCap[top];
  if (wc != null) room = Math.min(room, wc * maxHp - windowTaken);
  return Math.max(1, Math.min(dmg, Math.floor(room)));
}

const hesitateLine = (name, role) => ({
  swarm: `The ${name} sniffs around, distracted.`,
  skirmisher: `The ${name} circles, looking for an opening.`,
  tank: `The ${name} hunkers down and watches.`,
  brute: `The ${name} paws the ground, working up its nerve.`,
  caster: `The ${name}'s spell fizzles out.`,
  support: `The ${name} hangs back nervously.`,
}[role] || `The ${name} hesitates.`);

module.exports = { AI, mood, smartsOf, topRank, rankOf, score, choose, pickTarget, capHit, hesitateLine };
