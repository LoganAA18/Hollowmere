# Maps, tiles and the map editor

Hollowmere maps are grids of pixel tiles stacked in layers, plus "objects"
(doors, NPCs, spawn zones, the player start). They are saved in the
**Tiled JSON format**, an open, documented format used by many games:
<https://doc.mapeditor.org/en/stable/reference/json-map-format/>.

That means there are two ways to make a map:

1. **Our editor**, in the browser: run the game server and open
   <http://localhost:8080/editor/>. Nothing to install.
2. **[Tiled](https://www.mapeditor.org/)**, the free desktop editor. Open any
   file in `client/maps/` and save as JSON.

To walk around a map: <http://localhost:8080/play/> (the test town), or press
**Play** in the editor. Add `?race=elf` (or any race) to pick the hero.

## Files

| Path | What it is |
|---|---|
| `client/maps/*.json` | Maps (Tiled map JSON) |
| `client/maps/catalog.json` | Monster ids, rare NPC ids, NPC looks and door actions offered in the editor's lists |
| `client/tiles/town.png` | The starter tile sheet (32×32 px tiles, 16 per row) |
| `client/tiles/town.tsj` | Tiled tileset for it: which tiles are walls, named stamps, terrain sets |
| `client/sprites/map/*.png` | Characters at map size (made from the race sprites) |
| `client/engine/tilemap.js` | The engine: loading, drawing, walls, encounters, path finding |
| `client/editor/` | The map editor |
| `client/play/` | The walk-around preview |
| `tools/art/make_town_tiles.py` | Draws the starter tile sheet (placeholder art) |
| `tools/build_test_town.js` | Builds the test town `reedhaven.json` |

## Layers

Layers are drawn bottom to top. The usual set:

| Layer | Use |
|---|---|
| Ground | Grass, dirt, sand. Fill the whole map. |
| Paths | Roads, paths, ponds (use the Terrain tool so edges blend) |
| Decor | Flowers, lamp posts, plaza stones: things that sit on the ground |
| Buildings | Houses, castle, stalls, trees, fences |
| *(characters are drawn here)* | |
| Overhead | Anything that should cover the player: archways, tree tops, roof overhangs. Any layer whose name starts with Overhead/Above/Roof, or has the property `overhead = true`, is drawn above characters. |
| Collision | Hidden. Any tile painted here is a wall, whatever it looks like. Use it to block or fine-tune areas. |
| Objects | Doors, NPCs, spawn zones, player start |

You can add, rename, hide and reorder layers.

## Walls (what players can't walk through)

A tile blocks movement if:
- its tile in the tileset has the property `solid = true` (in the editor:
  tick **Mark walls** under Tiles, then tap tiles in the sheet to toggle), or
- the `Collision` layer has any tile on it, or
- an NPC stands there.

A tile layer with the property `passable = true` never blocks.
Tick **Walls** in the editor toolbar to see every blocked tile in red.

## Stamps (buildings and props)

A stamp is a named block of tiles from a sheet, such as "Town Hall" (6×6) or
"Market stall (red)" (3×2). Pick one under **Buildings & props** and tap the
map once to place the whole thing. To make your own: drag across the tiles in
the sheet, then press **Save selection as building/stamp**.

Stamps are stored in the tileset's `stamps` property as JSON:
`[{"name": "Town Hall", "x": 0, "y": 6, "w": 6, "h": 6}, …]` (x, y, w, h in tiles).

## Terrain (paths, roads, ponds with blended edges)

A terrain set is 13 tiles: 9 for a block (corners, edges, middle) and 4 inner
corners. The Terrain tool picks the right one automatically as you paint.
Right-click (or the Erase tool) removes terrain. Sets are stored in the
tileset's `terrains` property:

```json
{ "base": [0, 1, 2, 3],
  "sets": [{ "name": "Dirt path", "tiles": { "tl": 16, "t": 17, "tr": 18, "l": 32, "c": 33, "r": 34,
             "bl": 48, "b": 49, "br": 50, "itl": 36, "itr": 35, "ibl": 20, "ibr": 19 } }] }
```

`itl` is the tile used when only the top-left diagonal neighbour is missing.

## Objects

Objects live on an object layer. Their `type` (Tiled calls it "class") says
what they are. Sizes and positions are in pixels, as in Tiled; they snap to
tiles.

### `encounter` – spawn zone
A box of tiles (can be a single tile). Each time a player **lands on a tile**
inside it, the game rolls:

| Property | Meaning |
|---|---|
| `chance` | % chance per step that a monster appears (0–100). 0 = safe. |
| `monsters` | Weighted list: `sludgepup:50, reedskulk:35, mirebeetle:15`. Bigger numbers are more common. |
| `levelMin`, `levelMax` | Monster level range |
| `rareNpcs` | `wandering_merchant:2, lost_cat:0.5` – % chance each, per step, that this NPC turns up |

Rare NPCs are rolled first; if none turns up, the monster roll happens. When
zones overlap, the one listed last wins, so a small zone drawn on top of a big
one overrides it (for example a monster nest inside a field).

### `npc` – a character who stays on the map
| Property | Meaning |
|---|---|
| `sprite` | Look: `human`, `elf`, `dwarf`, `orc`, `dragonoid`, `fae`, `revenant`, `automaton` |
| `dialog` | What they say when a player talks to them |
| `facing` | `left` or `right` |
| `npcId` | Optional id for quests and shops later |

### `place` – door or something to use
A box in front of a door (or a board, a stall…). Standing on it shows a button.

| Property | Meaning |
|---|---|
| `action` | What the game opens: `townhall`, `castle`, `clanhall`, `inn`, `market`, `shop`, `smithy`, `house`, `exit` |
| `text` | Button text, e.g. "Enter Town Hall" |
| `target` | For exits: the map file to go to |

### `spawn` – player start
One point. New arrivals appear here.

Any object can carry extra custom properties; the editor shows them under
**Custom properties** so programmers can add new features without changing
the editor.

## Using your own art

- **Tile sheet:** a PNG grid of equal-size tiles (32×32 matches the starter
  set, but any size works). In the editor: Tiles → **Upload**. Then tick
  **Mark walls** to set which tiles block, and save stamps for buildings.
- **A whole building as one picture:** put it on a sheet whose size is a
  multiple of the tile size, upload it, select the whole block and save it as
  a stamp.
- When you download a map that uses an uploaded sheet, keep the PNG next to
  the map file. (The editor also embeds the picture in the file as
  `imagedata`, so the game can load it even without the PNG.)
- Pixel art should stay crisp: the engine only scales in whole-pixel steps
  during play.

## For programmers

`client/engine/tilemap.js` works in the browser (`window.HMMap`) and in Node
(`require`), so the server can use the same rules for walls and encounters.

```js
const map = await HMMap.load('../maps/reedhaven.json');
map.isSolid(x, y);          // wall?
map.encounterAt(x, y);      // zone settings or null
map.rollStep(x, y, rng);    // {kind:'monster', monster, level} | {kind:'npc', npc} | null
map.placeAt(x, y);          // door / place under the player
map.npcs(); map.spawn(); map.findPath(sx, sy, tx, ty);
```

Tile ids in layer data follow Tiled rules: `0` is empty, otherwise
`firstgid + tile index`, and the top three bits are flip flags.

## Painted ground (organic roads and ponds)

Paths and ponds built from the town tiles follow the tile grid. To get curved,
hand-drawn-looking ground, run the painter after you change a map's layout:

    python3 tools/art/paint_ground.py client/maps/<map>.json

It reads the **Ground** and **Paths** layers as the layout (grass, dirt, cobble,
plaza, water), paints the whole ground as one picture with curved edges, wobbly
widths, overhanging grass and layered shorelines, then cuts it into tiles
(`client/tiles/<map>_ground.png/.tsj`) on a **Painted ground** layer. The layout
layers are kept but hidden: show them in the editor to change roads, then run the
painter again. Water cells are written to the **Collision** layer so they still
block walking.

## Composed maps (build scripts)

Bigger maps are blocked out by small scripts in `tools/maps/` (helpers in
`tools/maps/maplib.js`), then painted:

    node tools/maps/build_port_varrow.js
    python3 tools/art/paint_ground.py client/maps/port_varrow.json

Doors can carry extra properties: `shop` (which shop's stock to open, for
example `weapons`, `alchemy`, `bazaar`), `hall` (which clan hall) and
`target` (the map an `exit` leads to). The game uses them once travel between
maps and per-shop stock are built. Preview any map at
`/play/?map=../maps/port_varrow.json`.

## Picture maps (a painted picture is the map)

Port Varrow uses a painted picture as its whole ground art. The picture is cut
into a grid as its own tileset (`client/tiles/port_varrow_picture.png`), shown
on a "Picture" layer; Decor/Buildings/Overhead stay free for extra props.
Collision is guessed from the picture and then fixed by hand:

    python3 tools/maps/build_port_varrow_picture.py   # uses tools/maps/art/port_varrow_clean.png

Labels painted on a picture can be removed with `tools/maps/inpaint.py`.
The older tile-built version of the city is kept as `port_varrow_tiles.json`.
