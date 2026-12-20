# Staff tools: roles, moderation and the dev kit

Roles belong to the **account**, so a ban or a role covers all 3 of its characters.

| Role | Can do |
|---|---|
| Player | nothing extra |
| Moderator | look players up, warn, mute, kick, ban up to 7 days, unban, clear someone's chat, read the staff log, teleport / go to / summon |
| Admin | all of that, permanent bans, announcements, end a stuck fight, make or remove mods, **the dev kit** (on the live server too) |
| Owner | all of that, and make or remove admins |

Staff can't act on someone of their own rank or higher, or on their own account.
Every staff action goes into the staff log (`mod_log` table, `/log`), so staff are accountable too.
Staff names show a red **MOD** or **GM** tag in chat, so players can tell real staff from fakes.

## Becoming Owner
Start the server with `HOLLOWMERE_OWNER=<username>` (that account is always Owner), or run
`node tools/admin/set-role.js <username> owner` on the server machine.

## Using the tools
Staff get a **Staff** tab under Social with buttons, or can type commands in chat (they are never posted).
`/help` lists everything your role can use.

Moderation: `/who Name`, `/warn Name reason`, `/mute Name 30m reason`, `/unmute Name`, `/kick Name reason`,
`/ban Name 1d reason` (m, h, d, w, or `perm` for admins), `/unban Name`, `/clearchat Name`, `/log [Name]`,
`/goto Name`, `/summon Name`, `/tp map [x y]`.

Admin: `/say message`, `/setrole Name player|mod|admin`, `/endfight Name`.

Dev kit (admins): `/spawn monster [level]`, `/monsters [search]`, `/items [search]`, `/give Name item [qty]`,
`/gear Name level kind rarity`, `/gold Name amount`, `/xp Name amount`, `/level Name N`, `/points Name amount`,
`/heal Name`, `/pet Name monster [level] [quality]`. Use `me` as the name for yourself.
One of One items can't be given: they can only be earned.

## Live server
Logan (2026-12-19): admins keep the dev kit on the live server, so choose admins carefully. Everything they give is in the staff log.

## Map editor and item editor (admins only)
Both open from **Social > Staff > Editors**, or at `/editor/` and `/items/`. The server only serves them
(and the `/play/` map preview) to a signed-in admin or the owner; everyone else gets a "Staff only" page.
The game keeps the sign-in token in a `hm_token` cookie so these pages can check it.

The **item editor** makes weapons, armor, charms, potions and materials on the live server, no code needed:
name, rarity (name colour), level, price, stats, flavor text, which NPC shops sell it, and which zones or
monsters drop it (elites 4x, bosses 12x the chance). "Fill with normal stats" copies the regular drop of the
same level and rarity as a starting point, and the side panel compares the two.
Items save in the `custom_items` table, go live at once and get ids starting `c_`.
They can't be deleted (players may own copies); **Retire** takes one out of shops and drops instead.
Every create, edit, retire and restore goes in the staff log. Code: `server/game/custom-items.js`.
