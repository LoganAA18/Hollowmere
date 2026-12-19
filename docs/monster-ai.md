# Monster battle AI

Logan asked (2026-12-19) for a battle AI so fights don't feel so rough and one-sided.
Code: `server/game/monster-ai.js` (rules and numbers) and `smartFoeTurn` in `server/game/combat.js`.
Tests: `tests/ai.test.js`. Before/after report: `node tools/balance/ai.js` (set `AI=0` to turn it all off).

## The brain: monsters think about their turn

Before, a monster tried its moves in a fixed order and used the first one whose dice roll passed.
Now each monster turn it scores every option and picks one:

- **Heals** when it's hurt (more the more hurt it is); a support heals the most hurt friend.
- **Shields** after it just took a heavy hit, or when you've buffed yourself up. Never twice.
- **Hexes** only if you don't already have that ailment; won't freeze you while you're "steady".
- **Calls for help** when outnumbered or hurt, never more than once a fight.
- **Never winds up a big blow into a raised guard**, and holds back flurries while you're evading.
- **Enrages** the moment it can.

Sharper monsters pick their best option more often: normal 40%, elite 65%, boss 85%, plus a bit
per level (+25% at Lv 100). The rest of the time they make a weighted pick among good options,
so fights don't play out the same way each time.

**Young monsters hesitate**: a normal monster may lose a turn (15% at Lv 1, gone by Lv 15),
never two turns in a row. The log says what it's doing ("The Sludgepup sniffs around, distracted.").

**Party fights, by role**: brutes and tanks go after whoever last hurt them; skirmishers sometimes
pounce on a hurt player; casters aim their hex at someone who doesn't have it yet. A taunt always wins.

## The mood: monsters read who is winning

Monsters compare both sides' HP. When you're losing badly they get cocky and ease off (up to half
as many special moves, no calling for help, a bit less sharp), so a bad start can still be turned
around. When you're stomping them they get desperate (up to 30% more specials, sharper), so an
easy fight still has some bite. An even fight changes nothing. Bosses feel the mood half as much.

## The referee: no fight turns one-sided in one bad moment

| Rule | What it does | Draft number |
| --- | --- | --- |
| Burst cap | One monster turn can't take more than this share of your max HP | normal 35%, elite 45%, boss 60% |
| Window cap | All monsters together, between two of your turns | normal 55%, elite 65%, boss 80% |
| Pack rule | Offensive specials (slam, flurry, hex, drain, call, rally) per round for the whole pack | 1 (2 with 3-4 players); bosses not limited |
| One sore at a time | A normal monster won't add poison/bleed/burn on top of one you already have | elites and bosses will |
| No help while you're down | A normal monster won't call for help while you're under half HP | 50% |
| Steady | After a stun or freeze wears off, you can't be stunned or frozen again for a bit | 2 rounds |
| Fair aim | A wound-up blow lands on the player it warned ("winds up a Crushing Blow at Zed!") | |

Poison, bleed and burn ticks aren't capped: you can see them coming and cure them.

## Fairer monster levels

Zone fights used to pick a monster level up to 2 above yours with equal odds. At low levels a
monster 2 levels up won only 74% of fights for you (vs 100% at your level). Now a monster 1 level
up is 60% as likely and 2 levels up 30% as likely (`ABOVE_WEIGHT` in `bestiary.js`). Leveling gets
about 1% slower (fewer bonus-XP fights), which is within noise of the 300-hour target.

## Results (`N=8 node tools/balance/ai.js`, old → new)

- Lv 1 Mossbarrow: wins 86% → 94%, HP lost 25% → 23%, fights a round shorter.
- Lv 4 Gloamwood: 89% → 95%. Lv 8 Sunken Spire: 79% → 86%.
- Mid and late zones: wins about the same (already ~100%), HP lost about the same.
- Huge single-moment losses (50%+ of your HP between two turns) drop to 0% everywhere;
  knock-outs from above half HP in party fights go to 0%.
- Bosses: mostly within a few points. The Frozen Herald gets harder (82% → 65%) because it now
  uses freeze, war cry and ward at the right moments; still inside the 50-85% boss target.

## Open questions for Logan

- Are the caps the right size? Lower caps = gentler; higher = more dangerous.
- Should the mood also apply to bosses at all (now half strength)?
- Next step idea: show each monster's **intent** (attack / special / defend) above it before its
  turn, so you can plan around it. Needs a small client change.
- Found while testing (not changed here): Arcanists are weak at Lv 4-8 (54% wins at Sunken Spire
  Lv 8) and some classes can't beat some bosses even at the zone's top level (e.g. Duelists vs Old Mudjaw at Lv 5). Worth a
  class balance pass.
