# Group battles

Several players in one turn-based fight. This is the base for group boss raids,
clan bosses and clan sieges later. Code: `server/game/combat.js` (the fight),
`server/game/party.js` (parties and the world side), tests in `tests/group.test.js`.

## How it plays

- **Parties:** up to 4 players. The leader invites from the Online list; the other
  player gets a Join / No thanks card. Parties live in memory: signing out leaves your
  party, and a party of one breaks up.
- **Starting a fight:** when anyone in a party hunts a zone, or a monster jumps out on
  a map tile, every other member who is on the **same map**, not already fighting, not
  knocked out (and high enough level for the zone) joins the same fight. Others stay out.
- **Turns:** everyone, players, companions and monsters, goes in speed order as before.
  Each player takes their own turn. The fight screen shows a card per player with HP
  and whose turn it is.
- **Turn timer:** if a player doesn't act within 30 seconds, they brace (Guard)
  automatically so one slow player can't stall the group.
- **Monsters pick targets:** half the time they go after whoever last hurt them,
  otherwise any player still standing. Companions can still draw the blow (tanks and
  Protect stance more often), exactly like solo.
- **Falling:** a player at 0 HP is down and skips turns; the others fight on. If the
  party wins, the fallen get back up with 1 HP and still share the rewards. If everyone
  is down, the party loses and each player pays the normal defeat cost (gold + XP) and
  wakes at their rest spot.
- **Fleeing:** takes only you (and your companion) out of the fight. You get nothing;
  the rest fight on. Signing out mid-fight counts as leaving.

## Numbers (all in `GROUP` in combat.js, easy to tune)

| Rule | Value |
| --- | --- |
| Players per fight | 4 |
| Monsters per fight | up to 6 (solo stays 4) |
| Extra monsters | each player past the first brings one more zone encounter |
| Map-tile monster | one of it per player (a boss comes alone) |
| Boss HP | +80% per extra player (2 players = 1.8x, 4 = 3.4x) |
| Rewards | XP and gold pool +10% per extra player; gold splits evenly, XP splits by level (a Lv 9 with a Lv 1 takes 9/10 of the XP), so high levels can't carry beginners (Logan, Dec 19) |
| Loot | personal: each player rolls their own drops at their share of the odds; sure drops and boss gear go to everyone |
| Aggro | 50% chance a monster goes after whoever last hurt it |
| Turn timer | 30 seconds, then auto-Guard |

## Built for later

- Raids and clan bosses can call `Combat.startGroupBattle(chars, zone, rng, { units })`
  with their own boss units; boss HP scaling is automatic.
- Every ally unit knows its owner, so skills, passives, companions, cooldowns and
  once-per-fight skills already work per player.

## Party support (follow-up to PR 8)

- **Healing a teammate:** tap their card on the fight screen, then use a heal skill or a
  healing item. Any self skill that heals or cleanses works, plus Mender's Sanctuary and
  Fae's Wellspring. The heal is a share of the teammate's max HP plus the caster's Spirit.
- **Reviving:** a fallen teammate can only be brought back by a revive:
  - Wakeroot Salve (new shop item, 60 gold): back with 30% HP.
  - Mender's Rebirth (and the Fae version, Springheart): back with 50% HP, once per fight.
- **Taunt:** a Warden who Guards in a party calls every monster onto them until their
  next turn. Taunting Roar (Guardian, Lv 50) does it for 3 rounds. The automatic Guard
  from the turn timer never taunts.
- More taunts, heals and revives come with the bigger ability choice per class line
  Logan asked for (Dec 19).
- **Who starts a party fight:** any member, not just the leader (Claude's call, Dec 19).
  Only members on the same map who are free get pulled in, so nobody is dragged from
  across the world, and letting anyone start keeps the party moving when the leader
  is busy in a menu.
