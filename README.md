# Hollowmere (working title)

An original online, turn-based RPG built for phones. Players share one world:
they chat, trade on a player market, form clans, and hunt and tame creatures in
the fen outside the town of Reedhaven.

## What's in v0.1
- Accounts (username + password) and one character per account
- 4 peoples (Vael, Thornkin, Cindrel, Grimhide) and 4 paths (Warden, Duelist,
  Arcanist, Stalker), each evolving at level 10
- Town: inn, NPC trader, market board, clan hall
- 3 hunting zones (level gated), 6 creatures including a boss
- Turn-based fights: attack, class skill, items, tame, flee
- Companions: tame weakened creatures; one fights beside you
- Live global chat, clan chat, who's online
- Player market (items held in escrow, sellers paid even when offline)
- Installable to a phone home screen (PWA)

## Maps and the map editor
Towns and zones are hand-built from pixel tiles in layers, with buildings
placed as stamps, plus doors, NPCs and monster spawn zones. Maps use the open
Tiled JSON format. With the server running:

- Map editor: http://localhost:8080/editor/
- Walk around the test town: http://localhost:8080/play/

See [docs/MAPS.md](docs/MAPS.md) for the format and how to add your own art.

## Run it
Needs Node.js 22.13 or newer.

    npm install
    npm start            # http://localhost:8080
    npm test

Settings: `PORT` (default 8080), `DB_FILE` (default `data/hollowmere.db`).

## Layout
- `server/server.js`  HTTP + WebSocket server, sign-up/sign-in API
- `server/db.js`      SQLite storage (Node's built-in driver)
- `server/game/data.js`      all game content (races, classes, items, monsters, zones)
- `server/game/character.js` stats, leveling, inventory, equipment
- `server/game/combat.js`    turn-based battle rules
- `server/game/world.js`     online players and every in-game command
- `client/`           the phone app (plain HTML/CSS/JS, no build step)
- `client/engine/tilemap.js`  map engine (drawing, walls, encounters), shared with Node
- `client/editor/`, `client/play/`  map editor and walk-around preview
- `client/maps/`, `client/tiles/`   maps and tile sheets

All rules run on the server, so players can't cheat by editing the app.
