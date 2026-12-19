// Monster battle AI ("the brain"). Logan (2026-12-19): monsters don't fight fairly; they
// play to win against players if they can. No stat boosts or cheating: the same monster,
// just used well.
//
// Each monster turn, a monster looks at the fight and scores what it could do (attack, or
// one of its ready moves) by how much it helps it win right now:
//   - goes for the kill: a hurt player draws the pack, and big hits are worth more on them
//   - heals and shields go to the most hurt monster in the pack (itself included)
//   - hexes you only with an ailment you don't already have; happily stacks poison on bleed
//   - calls for help when outnumbered or losing
//   - never winds up a big blow into a raised guard; uses it when you're open
// Party fights: the pack focuses one player, the weakest link (low HP, low toughness, or a
// healer), and brutes still punish whoever hurts them. A taunt always wins.
// Desperation: the more a monster's side is losing, the harder it fights (more special moves,
// sharper picks). Sharper monsters (elites, bosses, higher levels) pick the best option more often.
//
// Every number is a draft. AI=0 in the environment turns the brain off (old logic), so the
// balance tool can compare: node tools/balance/ai.js.

const AI = {
  enabled: process.env.AI !== '0',
  // how often a monster picks its best option (else a weighted pick among good ones)
  smarts: { normal: 0.6, elite: 0.8, boss: 0.95 },
  smartsPerLevel: 1 / 400,      // +0.25 by level 100
  // desperation: when its side is losing, up to this many more special moves and sharper picks
  pushMax: 0.5,
  pushDeadZone: 0.1,            // within 10% HP share it's an even fight
  // party fights: how often a monster goes after the pack's focus instead of spreading out
  focus: 0.75,
  killBelow: 0.35,              // a player under this HP share is "in reach": hits on them are worth more
  // what an ailment on a player is worth to a monster, in "basic attacks"
  hexValue: { poison: 0.9, bleed: 0.9, burn: 0.9, slow: 0.5, weaken: 0.8, daze: 0.6, freeze: 1.4, stun: 1.2, sunder: 0.9 },
};

const rankOf = f => (f.boss ? 'boss' : f.rank === 'elite' ? 'elite' : 'normal');

function smartsOf(foe) {
  return Math.min(0.98, AI.smarts[rankOf(foe)] + (foe.level || 1) * AI.smartsPerLevel);
}

// Desperation from how the fight is going: playerShare / foeShare are each side's average HP
// share left. Returns 0..pushMax (0 while the monsters are even or ahead).
function desperation(playerShare, foeShare) {
  const behind = playerShare - foeShare;
  return Math.max(0, Math.min(1, (behind - AI.pushDeadZone) / 0.5)) * AI.pushMax;
}

// Scores one option. ctx: { foe, target, mv, frac(u), has(u, id), allies (live foes),
// playerSide (live ally units), hitHard (foe lost a big chunk since its last turn),
// powered (target is buffed up) }
function score(ctx) {
  const { foe, target, mv, frac, has } = ctx;
  // killer instinct: damage is worth more on a player who is almost down
  const reach = frac(target) < AI.killBelow ? 1.5 : 1;
  if (!mv) return reach; // basic attack
  const missing = 1 - frac(foe);
  // heals and shields go to the most hurt monster in the pack (Logan 2026-12-19)
  const worstOf = list => list.reduce((a, f) => (frac(f) < frac(a) ? f : a), list[0]);
  switch (mv.kind) {
    case 'heal': return 0.5 + 3 * (1 - frac(worstOf(ctx.allies)));
    case 'mend': return 0.5 + 3.5 * (1 - frac(worstOf(ctx.allies)));
    case 'shield': {
      const open = ctx.allies.filter(f => !mv.effects.every(e => has(f, e.id)));
      if (!open.length) return 0;
      const w = worstOf(open);
      // shield the friend about to fall, or itself after a heavy hit / against a buffed-up player
      return 0.4 + 2 * (1 - frac(w)) + (w === foe && ctx.hitHard ? 0.8 : 0) + (ctx.powered ? 0.6 : 0);
    }
    case 'enrage': return 3;
    case 'call': return 0.8 + 0.4 * Math.max(0, ctx.playerSide.length - ctx.allies.length + 1) + (frac(foe) < 0.5 ? 0.5 : 0);
    case 'rally': return 0.3 + 0.4 * ctx.allies.filter(f => !mv.effects.every(e => has(f, e.id))).length;
    // a wind-up lands next turn: great on an open target, poor into a guard or a dodge
    case 'slam': return 2.2 * 0.8 * reach * (has(target, 'guard') || has(target, 'ward') ? 0.25 : 1) * (has(target, 'evade') ? 0.6 : 1);
    case 'flurry': return mv.power * mv.hits * reach * (has(target, 'evade') ? 0.6 : 1) * (has(target, 'guard') ? 1.15 : 1);
    case 'hex': {
      if (has(target, mv.effect.id)) return 0.2;
      return mv.power * reach + (AI.hexValue[mv.effect.id] || 0.4);
    }
    case 'drain': return mv.power * reach + mv.power * mv.heal * 2 * missing;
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

// The weakest link in a party: the player easiest to knock out, counting how hurt they are,
// how tough they are (toughness(u) ~ max HP x defence), and healers first.
function weakest(live, { frac, toughness, healer }) {
  const worth = u => frac(u) * toughness(u) * (healer(u) ? 0.7 : 1);
  return live.reduce((a, u) => (worth(u) < worth(a) ? u : a));
}

// Who a monster goes after in a party fight. `live` are the players standing; `focusKey` is
// the pack's focus. brute/tank: sometimes whoever last hurt it; caster: someone its hex works
// on if the focus already has it; otherwise mostly the focus.
function pickTarget(foe, live, { role, aggroKey, focusKey, has, hexId, smarts }, rng) {
  if (live.length <= 1) return live[0];
  const focus = live.find(u => u.key === focusKey);
  const ag = live.find(u => u.key === aggroKey);
  if ((role === 'brute' || role === 'tank') && ag && ag !== focus && rng() < 0.35) return ag;
  if (role === 'caster' && hexId && focus && has(focus, hexId) && rng() < smarts) {
    const open = live.filter(u => !has(u, hexId));
    if (open.length) return open[Math.floor(rng() * open.length)];
  }
  if (focus && rng() < AI.focus) return focus;
  if (ag && rng() < 0.5) return ag;
  return live[Math.floor(rng() * live.length)];
}

module.exports = { AI, desperation, smartsOf, rankOf, score, choose, weakest, pickTarget };
