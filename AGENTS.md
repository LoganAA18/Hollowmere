# Hollowmere: guide for AI agents and developers

Read this first. It explains what the game is, how the code is laid out, how to
run it, and the design decisions the owner (Logan) has already made, so you
don't re-ask settled questions or undo them.

> The old `README.md` is partly out of date (it still says "phone app", 4 races
> and Lv10 evolutions). Where it disagrees with this file, this file wins.

## What the game is
- An **original** online, turn-based fantasy RPG. Inspired by the feel of
  classic browser MMORPGs (town hub, many zones, fight-or-tame monsters, class
  paths, jobs, player trading, clans, chat). Never copy names, art or content
  from any existing game.
- **Platform: a PC download** (mouse + keyboard, wide screen), connecting to a
  hosted server later. Mobile was dropped on 2026-12-19. UI work should target
  PC (about 1280x800 and up, side panels, hotkeys).
- **Client keys** (client/app.js): T Town, X Fight, H Hero, Q Quests, B Bag,
  O Social; M sound on/off; Esc closes windows; Enter focuses chat (not in battle). Battle:
  Space/A attack, 1-0 skills, I item, E tame, G guard, F flee, C Together,
  Tab/Shift+Tab target, Enter hunt again, Esc back to town. Mouse wheel zooms
  the town map. Use `askConfirm()` (in-game window), never browser `confirm()`.
  Sound effects (`HMSfx.play(name)` in `client/engine/sfx.js`) are recorded files in
  `client/sfx/` made with ElevenLabs (Logan's call, 2026-12-20; see its README); a synthesized
  stand-in plays for any name without a file.
- **Online multiplayer from day one**: accounts, global/clan/pub chat, parties,
  clans, player trading. **All rules run on the server**; the client only shows
  state and sends commands.
- **Community is the core**: clans are meant to matter for survival.
- **Design principle (game-wide)**: nothing good is easy to get. Keep an allure
  of undiscovered things; top items are valuable and owned by few. Leveling is
  a marathon (about 300 hours of fighting to Lv100).

## Tech stack
- Node.js **22.13+**, one dependency (`ws`). Built-in `node:sqlite` for storage,
  scrypt passwords. No build step: the client is plain HTML/CSS/JS.
- Run: `npm install`, `npm start` (http://localhost:8080), `npm test`
  (Node's built-in test runner, 216 tests on main as of 2026-12-20).
- Env: `PORT` (8080), `DB_FILE` (`data/hollowmere.db`),
  `HOLLOWMERE_OWNER=<username>` (gives that account the owner role),
  `HOLLOWMERE_VAULT_KEY` (email encryption key, else `data/accounts/vault.key`,
  back it up separately), `RESEND_API_KEY` + `MAIL_FROM` (email; without them
  the server prints emails to the console and the sign-up screen fills in the code).
- `render.yaml` is a Render blueprint (hosting is paused until the game is refined).

## Code map
| Path | What it does |
|---|---|
| `server/server.js` | HTTP + WebSocket server, static files, staff-only pages |
| `server/db.js` | SQLite tables and storage |
| `server/accounts/` | sign-up, email codes, recovery, encrypted email vault |
| `server/game/world.js` | online players and **every in-game command** (message router) |
| `server/game/data.js` | races, classes, items, shops, trading post rules, stat rules |
| `server/game/character.js` | stats, leveling, inventory, equipment, pets |
| `server/game/combat.js` | turn-based battles (solo + party), taming, group rules |
| `server/game/skills-data.js`, `skills-races.js` | skill kits per race x class x path, cooldowns |
| `server/game/bestiary.js` | monsters, bosses, 12 zones in 6 biomes, pack sizes, loot |
| `server/game/gear.js` | gear tiers, 7 rarities, One of One items |
| `server/game/jobs.js`, `gather.js`, `smith.js`, `brew.js`, `breeder.js`, `masterwork.js`, `scrolls.js`, `fees.js` | the 5 jobs and crafting economy |
| `server/game/clans.js` | clans, castle tiers, wings, vault, armory, merit |
| `server/game/party.js` | parties (max 2) |
| `server/game/pubs.js` | pub rooms with local chat |
| `server/game/energy.js` | one energy bar for fights and jobs |
| `server/game/quests.js` | quests; `quests-starter.json` seeds 5 starter quests |
| `server/game/bounties.js` | optional daily random bounties (Logan 2026-12-20: little gold, small XP or items) |
| `server/game/admin.js`, `custom-items.js` | staff roles, bans/mutes, dev kit, custom items |
| `server/game/maps.js` | positions, walking, doors, travel between maps |
| `client/app.js`, `style.css`, `index.html` | the game client |
| `client/engine/tilemap.js`, `mapview.js` | map engine (shared with Node) |
| `client/editor/`, `client/play/`, `client/items/`, `client/quests/` | map editor, walk preview, item editor, quest editor (admin/owner only) |
| `client/maps/`, `client/tiles/`, `client/sprites/` | Tiled-JSON maps, tile sheets, sprites |
| `tools/balance/` | simulators (sim, lv100, duel, zones, economy, energy). Run them after changing numbers |
| `tools/maps/`, `tools/art/` | map build scripts and tile art scripts |
| `docs/` | system docs: MAPS, accounts, energy, group-battles, quests, staff-tools |

## How to work on it
- Work on a branch and open a pull request. **Never merge to main without Logan's OK.**
- Run `npm test` before and after changes; add tests in `tests/` for new rules.
- Change numbers in the data/config constants (they are grouped and named,
  e.g. `STAT_RULES`, `TAME`, `GROUP`, `JOBS`, `TRADING_POST`), then re-run the
  matching `tools/balance/*.js` sim and report what changed.
- When you make a call Logan didn't decide, write it down (PR description or
  doc) as "Claude's call / agent's call" so he can review it.
- Logan likes small steps with feedback each round, and wants decisions and
  checklists written out in plain words.

## Decisions already made (don't re-ask)
**Characters**
- 8 races: Human, Elf, Dwarf, Orc, Dragonoid, Fae, Revenant, Automaton. Up to
  **3 characters per account**, one online at a time, **no item/gold transfer**
  between an account's characters (also can't share a clan).
- 7 stats: Str, Agi, Int, Vit (HP + energy cap), Dex (defense + energy refill),
  Spirit (MP + magic defense + healing), Luck. Players spend 5 points per level.
  Stat cap **200** per stat; promotion bonuses may exceed it.
- 4 classes (Warden, Duelist, Arcanist, Stalker). Lv1 Novice, Lv10 class
  Trainee, **path choice at Lv25**, new looks at 25/50/75/100. Each race has its
  own path names and themes. Fully unique skill kits per race x class is the goal.
- Dodge stays low from stats (max 8%); armor is on; all skills have cooldowns,
  big hitters only from round 3.
- Defeat: lose **20% of carried gold** + some XP, respawn at last rest spot.
  The bank is personal gold storage, safe on death.

**Combat and monsters**
- Fights 1v1 and 1-vs-pack. Elites are 1% of fights. Monsters **play to win**:
  no damage caps or mercy rules; damage comes from stats. Healers/shielders help
  their most hurt ally; focus fire on the weakest party member (75%) is fine.
  Monster intent is not shown (a class skill to read it may come later).
- Parties: max 2 players. The starter plays; the joiner is a smart party AI
  (no takeover) outside clan battles. Whole party flees together. Signing out
  pauses the fight. Group XP splits by level, gold evenly. 30 s turn timer.

**Loot**
- Gear drops from monsters. Rarity shown by name colour: Common grey, Uncommon
  green, Rare blue, Notable yellow, Legendary red, Mythic orange, and **One of
  One** (black, only one copy on the server, only from events/quests/smithing,
  never from boss drops). Mythic is boss-only and very rare.

**Taming and companions**
- All classes tame. Tame odds are hidden (fight-log hints). A missed tame can
  make the monster flee (more likely the rarer it is). One companion carried at
  a time, others in a stable (paid spaces). Companions level, can be knocked
  out (never die), have bond 1-10, can be traded. No colour schemes, no evolutions.

**Jobs (one per character, permanent)**
- 5 jobs: Mining, Fishing, Smithing, Brewing, Breeder. Only Miners mine; only
  Breeders breed and hatch eggs. Others hire them via crafting/supply orders.
- Smithing makes all gear kinds (crafts cap at Notable); Legendary/Mythic/One of
  One only via Masterwork forging (fragments + Flawless/Radiant gem + weekly tries).
  Gear is powered up with gems; failures crack and can shatter items. No reforge,
  no durability (for now). Crafted gear shows "Made by <name>".
- Economy: NPC sell rate 30%, Trading Post with bids and listing fees, 5% tax.
  No built-in discounts or partnerships: deals are left to players. All gold
  numbers are provisional until an economy pass.
- Energy: one bar shared by fights and jobs; about 4-5 hours of non-stop action a day.

**Social**
- Clans: one per character, found at Lv50, 50-member cap, 14-day ban after
  leaving before joining another. Castle tiers and wings as gold sinks, mild
  perks only. Clan PvP wars by mutual declaration. Clans can hold ONE village or
  city via multi-day chess-like sieges (20 per side, one move a day); siege items
  approved. Sieges/area control are designed but **not built yet**.
- Every city and village has exactly one pub with local chat; inns are rest only.
- Staff roles on the account: player, mod, admin, owner. Mods can ban up to 7
  days and teleport; admins keep the dev kit on the live server.
- Email sign-up with a 6-digit code, sign-in by username or email, password reset.

## Art direction
- 2D pixel art, 1px thin dark outlines, detailed shading, organic/rounded shapes
  (not blocky). Logan produces art with Gemini from layouts and prompts; agents
  clean up and integrate it. Map pictures can be used directly as the map
  (picture layer + collision/doors layer), with no painted people (live NPCs only).
- Sizes: battle characters ~128 px, map walkers 64 px, monsters 90-110 px
  (bosses 160-200), icons 32x32, status icons 16x16, tiles 64 px (current maps
  still 32 px). Most monsters/items have no art yet (letter placeholders).

## Open work (as of 2026-12-20)
- PR #12 "Monster battle AI" (branch `claude/project-thread-riywy5`) is open, not merged.
- UI redesign for PC in progress (warm "Lantern & Wood" look, friendly explore
  screen with left character panel, centre map, right "What's here" panel).
- Not built: clan sieges/area control/siege shop, clan bosses/raids, crests,
  PvP duels, per-class ability picks for personal builds, economy balance pass,
  more zone maps and art, hosting.
- Unconfirmed calls waiting on Logan: quest XP ~1.5x fighting, 20 active quests,
  daily reset midnight UTC; email provider/domain; stat/class balance (Arcanists
  weak Lv4-8, some classes struggle vs some bosses).
