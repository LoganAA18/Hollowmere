# Quests and the quest editor

Added 2026-12-20 (Logan asked for a quest system and a quest editor staff can use).

## In the game
- NPCs placed on maps (map editor, NPC tool) give and take quests. An NPC's quest key is
  `<map id>/<npc id>`; the npc id is the "NPC id" property, or the name in lower case with `_`.
- A yellow **!** over an NPC: a quest you can take. A green **?**: something to hand in or say.
- Walk up to (or click) an NPC to talk. The dialog shows quests to take, to hand in, and in progress.
- The **Quests** tab is the journal (up to 20 quests at once). Players can drop a quest.

## What a quest can ask
| Objective | Done when |
|---|---|
| Defeat monsters | N kills of a monster, of anything in a zone or map area, or of anything; optionally elites/bosses only. Party fights count for everyone. |
| Collect items | The player holds N of the item. Taken at hand-in unless "keep". Optional quest-only drop from a monster/zone/area at a % chance. |
| Deliver items | The player talks to the NPC holding N of the item (handed over then). |
| Talk to someone | The player talks to that NPC (who says a line). |
| Go to a place | The player steps within R tiles of a tile on a map. |
| Reach a level | The player's level. |

Objectives count all at once, or one after another ("in order").

Rewards: XP, gold, items, and "pick one of" items. Items can be handed out at the start.
Requirements: level range, classes, races, jobs, quests done first. Repeat: once, daily (UTC day),
or again after N hours. "Next quest" points to the next step of a chain.

Status: **draft** (only admins see it in the game, to test), **live**, **retired** (no longer
offered, can still be finished). Quests are never deleted.

## The editor (`/quests/`, admins and the owner only)
Open it from Social > Staff > Editors. Everything saves live and goes to the staff log.
- Pick NPCs, maps, monsters, zones and items from lists; a map picker to click the spot for "go to".
- Suggested XP and gold for the quest's level and effort (about 1.5x the XP of fighting as long).
- Live checks: reward too big, monster far from the quest's levels, long boss hunts, chains that
  can be skipped, requirement loops.
- Preview of the journal card and the whole conversation; chain map.
- Test tab: give the quest to the character you're playing, mark all steps done, reset.
- Duplicate, "write the next quest in this chain", export/import JSON (imports come in as drafts).

## Code
`server/game/quests.js` (rules), `server/game/quests-starter.json` (5 starter quests in Reedhaven,
seeded once when the quests table is empty), `admin.js questApi`, `world.js` handlers `npc.talk`,
`quest.accept`, `quest.finish`, `quest.abandon`; client `client/quests/`, journal and dialog in
`client/app.js`, marks in `client/engine/mapview.js`. Tests: `tests/quests.test.js`.
