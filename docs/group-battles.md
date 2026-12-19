# Group battles

Several players in one turn-based fight. This is the base for group boss raids,
clan bosses and clan sieges later. Code: `server/game/combat.js` (the fight),
`server/game/party.js` (parties and the world side), tests in `tests/group.test.js`.

## How it plays

- **Parties:** two players at most (Logan, Dec 19; was 4). Most fights are solo, so
  parties stay small. The leader invites from the Online list; the other player gets a
  Join / No thanks card. Parties live in memory: signing out leaves your party, and a
  party of one breaks up.
- **Starting a fight:** when anyone in a party hunts a zone, or a monster jumps out on
  a map tile, the other member joins if they are on the **same map**, not already
  fighting, not knocked out, and high enough level for the zone.
- **Monster scaling (Logan, Dec 19):** normal fights are static: a party meets the same
  pack a solo hunter would. Bosses (and raids later) rise to the party's highest level,
  never lower, and get +80% HP for the second player, so a high level can't carry a
  beginner through them.
- **Turns:** everyone, players, companions and monsters, goes in speed order as before.
- **The party AI (Logan, Dec 19):** outside clan battles, the player who starts the fight
  plays their own turns and the partner who joins is played by a smart party AI, right
  away, so nobody waits. The partner can watch but can't take over. The AI brings a
  fallen partner back (revive skill, then Wakeroot Salve), heals a partner under 40% HP
  while it is steady, has a Warden draw the monsters off a hurt partner, and otherwise
  picks the strongest skill or attack, drinks a potion when low and braces for a
  wound-up blow. Clan battles stay all real time (each player takes their own turns). The fight screen shows a card per player with HP
  and whose turn it is.
- **Turn timer:** if a player doesn't act within 30 seconds, they brace (Guard)
  automatically so one slow player can't stall the group.
- **Monsters pick targets:** half the time they go after whoever last hurt them,
  otherwise any player still standing. Companions can still draw the blow (tanks and
  Protect stance more often), exactly like solo.
- **Falling:** a player at 0 HP is down and skips turns; the others fight on. If the
  party wins, the fallen get back up with 5% of max HP (Logan, Dec 19; was 1 HP) and
  still share the rewards. If everyone
  is down, the party loses and each player pays the normal defeat cost (gold + XP) and
  wakes at their rest spot.
- **Fleeing:** the whole party runs together (Logan, Dec 19; was only you). Nobody
  gets rewards, and a fallen member is pulled out with 5% HP. Same flee roll as solo.
- **Signing out mid-fight:** the fight stays where it is (Logan, Dec 19). A solo fight
  waits for you and picks up when you sign back in. In a party fight your partner plays
  on, and the fight braces (Guard) for you on your turns right away, without the 30
  second wait. Sign back in and you take your own turns again. Clan wars will use a
  time limit to get back instead (not built yet).

## Numbers (all in `GROUP` in combat.js, easy to tune)

| Rule | Value |
| --- | --- |
| Players per fight | 2 |
| Monsters per fight | same pack as solo (static) |
| Map-tile monster | one, same as solo |
| Boss level | rises to the party's highest level (never lower) |
| Boss HP | +80% per extra player (2 players = 1.8x) |
| Rewards | XP and gold pool +10% per extra player; gold splits evenly, XP splits by level (a Lv 9 with a Lv 1 takes 9/10 of the XP), so high levels can't carry beginners (Logan, Dec 19) |
| Loot | personal: each player rolls their own drops at their share of the odds; sure drops and boss gear go to everyone |
| Aggro | 50% chance a monster goes after whoever last hurt it |
| Turn timer | 30 seconds, then auto-Guard (at once for a player who signed out) |
| Getting up after a win | 5% of max HP |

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
