# Monster battle AI

Logan asked (2026-12-19) for a battle AI so fights don't feel so rough and one-sided, then decided:
**monsters don't fight fairly, they play to win against players if they can**, and **how hard a
hit lands comes from monster stats against player stats** (no damage caps, no mercy rules).
The AI never adds stats or cheats: the same monster, just used well.

Code: `server/game/monster-ai.js` (rules and draft numbers) and `smartFoeTurn` in `server/game/combat.js`.
Tests: `tests/ai.test.js`. Old vs new report: `node tools/balance/ai.js` (`AI=0` turns the brain off).

## The brain

Before, a monster tried its moves in a fixed order and used the first one whose dice roll passed.
Now each monster turn it scores every option by how much it helps it win right now:

- **Goes for the kill**: hits are worth more on a player under 35% HP, and a monster with a player in
  reach hits the player, not their companion.
- **Heals** when hurt; a support mends the friend about to fall. **Shields** after a heavy hit or when
  you've buffed yourself up. **Enrages** the moment it can. **Calls for help** when outnumbered or hurt.
- **Hexes** only with an ailment you don't already have (and happily stacks poison on bleed).
- **Never winds up a big blow into a raised guard**; it saves it for when you're open. A wound-up blow
  lands on the player it warned ("winds up a Crushing Blow at Zed!").

**Sharpness** (how often it picks its best option, else a weighted pick among good ones):
normal 60%, elite 80%, boss 95%, plus a bit per level (+25% at Lv 100).

**Desperation**: the more the monsters' side is losing (HP share), the harder they fight: up to 50%
more special moves and sharper picks. Even or ahead: no change.

## Pack teamwork (Logan 2026-12-19)

Monsters that can heal heal the **most hurt monster in the pack** (itself included), and monsters that
can defend (Shell Up, Warding Glow) **shield the most hurt monster** that isn't shielded yet
("The Mire Beetle uses Shell Up to shield the Reedskulk."). In mock fights against packs of 4,
monsters heal or shield about twice as often as before.

## Party fights: focus fire

Each round the pack picks a **focus**: the weakest link, i.e. the player easiest to knock out
(low HP, low toughness, and healers count as weaker, so the healer goes first). Most attacks (75%)
go at the focus. Brutes and tanks still punish whoever last hurt them sometimes; casters switch to
someone their hex works on if the focus already has it. **A taunt always wins** (Warden Guard,
Taunting Roar), so a tank can pull the pack off the healer.

## Results (`N=8 node tools/balance/ai.js`, old → new, full table in `monster-ai-report.md`)

- Solo normal fights: about the same win rate, slightly more HP lost (1-3 points). Solo damage is
  mostly decided by stats, as Logan wants.
- Bosses: a few points harder; Frozen Herald 82% → 64% (it now uses freeze, war cry and ward well).
- Party fights (simple bot play, 3 players): players get knocked out far more often because the pack
  focuses one of them (e.g. Dune Sea 10% → 31%, Frostfang 13% → 51%), and party wins drop late
  (Frostfang 94% → 81%, Ashfall 60% → 45%). Real players can answer with taunts, heals and revives.

## Mock fights: plain stats, no gear (`node tools/balance/mock.js`, report in `monster-ai-mock.md`)

A Human of each class with no weapon, armor or charm, solo against packs of 1-4 mock monsters at their
level (one per role, with that role's usual moves; the monsters' gear assumption taken out).

- Solo packs are still easy (93-100% wins), because a pack's monsters are each made much weaker
  (`GROUP` in `bestiary.js`: in a pack of 4, each has 45% HP and 65% hit). The smarter pack adds
  1-3 points of HP lost and longer fights, but the stat split decides most of it.
- With a tougher split (pack of 4 at 60% HP / 80% hit, not in the game) packs bite: 4-packs at
  Lv 100 drop to 66% wins with the new brain (74% with the old logic), and the brain matters more.

## Open questions for Logan

- Is focus fire in parties too much (75% of attacks on one player)? Tunable in `AI.focus`.
- Next step idea: show each monster's intent (attack / special / defend) before its turn.
- Found while testing (not changed): Arcanists are weak at Lv 4-8 (54% wins at Sunken Spire Lv 8),
  some classes can't beat some bosses even at the zone's top level, and Ashfall party fights are
  already hard. Since damage comes from stats, a monster stat / class balance pass is the lever.
