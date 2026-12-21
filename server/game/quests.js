'use strict';
// Quests (Logan, 2026-12-20): NPCs on the maps hand out quests, players do them, and admins
// write new ones in the quest editor (/quests/) on the live server without touching code.
//
// A quest is given by an NPC that stands on a map (placed in the map editor) and is handed in
// to that NPC or another one. NPCs are named "<map id>/<npc id>", where the npc id is the NPC's
// "NPC id" property in the map editor, or its name in lower case with _ for spaces.
//
// What a quest can ask for (objectives):
//   kill     defeat N monsters: one kind, any monster in a zone or map area, or any monster;
//            optionally only elites or only bosses
//   collect  have N of an item when you hand the quest in (taken then, unless "keep").
//            Optionally the item drops only for players on this quest, from a monster or zone
//   deliver  bring N of an item to an NPC (taken when you talk to them)
//   talk     talk to an NPC (they say a line)
//   visit    walk to a spot on a map
//   level    reach a level
// Objectives count all at once, or one after another when the quest is "in order".
//
// Rewards: XP, gold, items, and optionally "pick one of" items. Items can also be handed out
// when the quest starts (a letter to deliver, say). Requirements: level range, classes, races,
// jobs and quests that must be done first. Quests run once, once a day, or again after a wait.
// A quest can name the next quest of a chain; it is offered right away if the same NPC gives it.
//
// Quests are drafts (only admins see them in the game, to test), live, or retired (no longer
// offered; players who have it can still finish it). Quests are never deleted.

const D = require('./data');
const B = require('./bestiary');
const C = require('./character');
const J = require('./jobs');
const { props: mapProps } = require('../../client/engine/tilemap.js');

const OBJECTIVES = {
  kill:    { name: 'Defeat monsters' },
  collect: { name: 'Collect items' },
  deliver: { name: 'Deliver items to someone' },
  talk:    { name: 'Talk to someone' },
  visit:   { name: 'Go to a place' },
  level:   { name: 'Reach a level' },
};
const STATUSES = ['draft', 'live', 'retired'];
const REPEATS = { once: 'Once', daily: 'Once a day', repeatable: 'Again after a wait' };
const RANKS = ['any', 'elite', 'boss'];
const MAX_QUESTS = 2000;
const MAX_OBJECTIVES = 8;
const MAX_ACTIVE = 20;      // quests a character can have going at once
const MAX_ITEM_LINES = 6;   // reward items, choices, start items
const MAX_QTY = 500;
const TALK_RANGE = 2;       // tiles from an NPC you can talk from
const DAY = 86_400_000;
const BAG = 40;

class QuestError extends Error {}
const fail = msg => { throw new QuestError(msg); };
const num = (v, min, max, label, { whole = true } = {}) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) fail(`${label} must be ${whole ? 'a whole number' : 'a number'} from ${min} to ${max}.`);
  return n;
};
// Plain text: no control characters or angle brackets, spaces squashed. Dialog keeps line breaks.
const text = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const story = (v, max) => String(v == null ? '' : v).replace(/\r/g, '').replace(/[\u0000-\u0009\u000b-\u001f<>]/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 30);

// ---------- NPCs and places on the maps ----------
// Every NPC on every map, by key "<map>/<npc id>". Rebuilt when the editor asks (maps can change).
function npcKey(mapId, n) { return `${mapId}/${slug(n.npcId || n.name) || 'npc'}`; }
function directory(maps) {
  const npcs = new Map(), mapInfo = new Map(), areas = new Set();
  for (const id of maps.list ? maps.list() : []) {
    const m = maps.get(id);
    if (!m) continue;
    mapInfo.set(id, {
      id, name: mapProps(m.json).name || id.replace(/_/g, ' '), width: m.width, height: m.height,
      places: m.objects('place').map(o => ({ name: o.name || mapProps(o).label || 'Somewhere', ...m.objectTiles(o) })),
    });
    for (const o of m.objects('encounter')) if (o.name) areas.add(o.name);
    for (const n of m.npcs()) {
      const key = npcKey(id, n);
      if (!npcs.has(key)) npcs.set(key, { key, map: id, name: n.name, sprite: n.sprite, dialog: n.dialog, x: n.tx, y: n.ty });
    }
  }
  return { npcs, maps: mapInfo, areas };
}

const allMonsters = () => ({ ...Object.fromEntries(Object.entries(D.MONSTERS || {}).map(([id, m]) => [id, m.name])), ...Object.fromEntries(Object.entries(B.MONSTER_DEFS).map(([id, m]) => [id, m.name])) });
const monsterName = id => (B.MONSTER_DEFS[id] || (D.MONSTERS || {})[id] || {}).name || id;
const itemName = id => (D.ITEMS[id] ? D.ITEMS[id].name : id);

// ---------- checking what the editor sent ----------
function itemLines(list, label, { allowUnique = false } = {}) {
  const arr = Array.isArray(list) ? list : [];
  if (arr.length > MAX_ITEM_LINES) fail(`Up to ${MAX_ITEM_LINES} ${label}.`);
  const out = [];
  for (const r of arr) {
    const item = String(r && r.item || '');
    if (!item) continue;
    const it = D.ITEMS[item];
    if (!it || item.includes('~')) fail(`No item called "${item}" (${label}).`);
    if (it.unique && !allowUnique) fail(`${it.name} is a One of One; quests can't hand those out.`);
    out.push({ item, qty: num(r.qty ?? 1, 1, MAX_QTY, `How many ${it.name}`) });
  }
  return out;
}

// dir: directory(); known: Map of quest id -> saved quest (for requirements and chains)
function normalize(input, dir, known, selfId = null) {
  const s = input || {};
  const name = text(s.name, 50);
  if (name.length < 2) fail('Give the quest a name (2 to 50 characters).');
  const status = STATUSES.includes(s.status) ? s.status : 'draft';
  const giver = String(s.giver || '');
  if (!dir.npcs.has(giver)) fail('Pick who gives the quest (an NPC on a map).');
  const turnIn = String(s.turnIn || '');
  if (turnIn && !dir.npcs.has(turnIn)) fail('The NPC to hand the quest in to is not on any map.');
  const lv = s.level || {};
  const level = { min: num(lv.min ?? 1, 1, 100, 'Lowest level'), max: num(lv.max ?? 100, 1, 100, 'Highest level') };
  if (level.max < level.min) fail('The highest level is below the lowest level.');
  const pickSet = (arr, table, label) => {
    const out = [...new Set(Array.isArray(arr) ? arr.map(String) : [])];
    for (const id of out) if (!table[id]) fail(`Unknown ${label} "${id}".`);
    return out;
  };
  const classes = pickSet(s.classes, D.CLASSES, 'class');
  const races = pickSet(s.races, D.RACES, 'race');
  const jobs = pickSet(s.jobs, J.JOBS, 'job');
  const requires = [...new Set(Array.isArray(s.requires) ? s.requires.map(String) : [])];
  for (const id of requires) { if (id === selfId) fail("A quest can't require itself."); if (!known.has(id)) fail(`No quest with id "${id}" to require.`); }
  const repeat = REPEATS[s.repeat] ? s.repeat : 'once';
  const cooldownHours = repeat === 'repeatable' ? num(s.cooldownHours ?? 0, 0, 24 * 30, 'Wait before repeating (hours)', { whole: false }) : 0;
  const next = String(s.next || '');
  if (next && (next === selfId || !known.has(next))) fail('The next quest in the chain does not exist.');
  const d = s.dialog || {};
  const dialog = { offer: story(d.offer, 800), accept: story(d.accept, 400), progress: story(d.progress, 400), done: story(d.done, 800) };
  if (!dialog.offer) fail('Write what the NPC says when offering the quest.');

  const objs = Array.isArray(s.objectives) ? s.objectives : [];
  if (!objs.length) fail('Add at least one objective.');
  if (objs.length > MAX_OBJECTIVES) fail(`Up to ${MAX_OBJECTIVES} objectives per quest.`);
  const monsters = allMonsters();
  const objectives = objs.map((o, i) => {
    const n = `Objective ${i + 1}`;
    const type = String(o && o.type || '');
    if (!OBJECTIVES[type]) fail(`${n}: pick what the player has to do.`);
    const out = { type };
    const note = text(o.note, 80);
    if (note) out.note = note;
    if (type === 'kill') {
      const target = String(o.target || '');
      if (target && !monsters[target] && !B.ZONE_DEFS[target] && !dir.areas.has(target)) fail(`${n}: no monster, zone or map area called "${target}".`);
      out.target = target;
      out.rank = RANKS.includes(o.rank) ? o.rank : 'any';
      out.count = num(o.count ?? 1, 1, MAX_QTY, `${n}: how many`);
    } else if (type === 'collect' || type === 'deliver') {
      const it = D.ITEMS[o.item];
      if (!it || String(o.item).includes('~')) fail(`${n}: pick an item.`);
      if (it.unique) fail(`${n}: One of One items can't be quest items.`);
      out.item = String(o.item);
      out.count = num(o.count ?? 1, 1, MAX_QTY, `${n}: how many`);
      if (type === 'collect') {
        if (o.keep) out.keep = true;
        const from = String(o.dropFrom || '');
        if (from) {
          if (!monsters[from] && !B.ZONE_DEFS[from] && !dir.areas.has(from)) fail(`${n}: no monster, zone or map area called "${from}" to drop it.`);
          out.dropFrom = from;
          out.dropChance = num(o.dropChance, 0.001, 1, `${n}: drop chance (as a fraction)`, { whole: false });
        }
      } else {
        if (!dir.npcs.has(String(o.npc || ''))) fail(`${n}: pick who to deliver to.`);
        out.npc = String(o.npc);
        const t = story(o.text, 300); if (t) out.text = t;
      }
    } else if (type === 'talk') {
      if (!dir.npcs.has(String(o.npc || ''))) fail(`${n}: pick who to talk to.`);
      out.npc = String(o.npc);
      const t = story(o.text, 400); if (t) out.text = t;
    } else if (type === 'visit') {
      const m = dir.maps.get(String(o.map || ''));
      if (!m) fail(`${n}: pick a map.`);
      out.map = m.id;
      out.x = num(o.x, 0, m.width - 1, `${n}: x`);
      out.y = num(o.y, 0, m.height - 1, `${n}: y`);
      out.radius = num(o.radius ?? 1, 0, 30, `${n}: how close`);
      const label = text(o.label, 50); if (label) out.label = label;
    } else if (type === 'level') {
      out.level = num(o.level, 2, 100, `${n}: level`);
    }
    return out;
  });

  const r = s.rewards || {};
  const rewards = {
    xp: num(r.xp ?? 0, 0, 10_000_000, 'XP reward'),
    gold: num(r.gold ?? 0, 0, 10_000_000, 'Gold reward'),
    items: itemLines(r.items, 'reward items'),
    choice: itemLines(r.choice, '"pick one" rewards'),
  };
  if (rewards.choice.length === 1) fail('"Pick one" needs at least two items to choose from (or put the item in the normal rewards).');
  const startItems = itemLines(s.startItems, 'items given at the start');
  const out = { name, status, summary: story(s.summary, 400), giver, turnIn: turnIn && turnIn !== giver ? turnIn : '', level, classes, races, jobs, requires, repeat, cooldownHours, ordered: !!s.ordered, dialog, objectives, rewards, startItems, next };
  return out;
}

// Quest ids a quest leads to through "requires" (for spotting loops).
function requireLoop(id, data, known) {
  const seen = new Set();
  const walk = q => { for (const r of q.requires || []) { if (r === id) return true; if (seen.has(r)) continue; seen.add(r); const k = known.get(r); if (k && walk(k.data)) return true; } return false; };
  return walk(data);
}

// ---------- suggested rewards ----------
// One "unit" is about one normal fight of the quest's level. Quests pay about 1.5x the XP
// and the same gold as fighting for that long, so they are worth doing without replacing fights.
function effort(q) {
  let units = 0;
  for (const o of q.objectives || []) {
    if (o.type === 'kill') units += (o.count || 1) * (o.rank === 'boss' ? 15 : o.rank === 'elite' ? 3 : 1);
    else if (o.type === 'collect') units += o.dropFrom ? Math.min(60, (o.count || 1) / Math.max(0.05, o.dropChance || 1)) : (o.count || 1) * 0.8;
    else if (o.type === 'deliver') units += 2 + (o.count || 1) * 0.3;
    else if (o.type === 'talk') units += 1;
    else if (o.type === 'visit') units += 3;
  }
  return Math.max(1, units);
}
function suggest(q) {
  const L = Math.max(1, Math.min(100, (q.level && q.level.min) || 1));
  const u = effort(q);
  const g = B.GOLD_AT(L);
  return { xp: Math.round(B.XP_AT(L) * u * 1.5), gold: Math.round(((g[0] + g[1]) / 2) * u), units: Math.round(u * 10) / 10 };
}

// ---------- the editor's checks (warnings that don't stop a save) ----------
function checks(q, dir, known, id = null) {
  const out = [];
  const warn = t => out.push({ level: 'warn', text: t });
  const info = t => out.push({ level: 'info', text: t });
  const npc = k => dir.npcs.get(k);
  if (id && requireLoop(id, q, known)) warn('This quest requires itself through other quests, so nobody can ever take it.');
  for (const r of q.requires || []) { const k = known.get(r); if (k && k.data.status === 'retired') warn(`It requires "${k.data.name}", which is retired: new players can never take this one.`); if (k && k.data.level.min > q.level.max) warn(`It requires "${k.data.name}", which starts at level ${k.data.level.min}, above this quest's highest level.`); }
  if (q.next) {
    const n = known.get(q.next);
    if (n && !(n.data.requires || []).includes(id)) info(`The next quest, "${n.data.name}", doesn't require this one, so players could take it first. Add this quest to its requirements to lock the order.`);
    if (n && n.data.giver !== q.giver && n.data.giver !== (q.turnIn || q.giver)) info(`The next quest is given by ${npc(n.data.giver) ? npc(n.data.giver).name : 'someone else'}; the journal will point players there.`);
  }
  const sug = suggest(q);
  if (q.rewards.xp > sug.xp * 4) warn(`The XP reward is over 4x the suggested ${sug.xp}. That's a lot of levels for a quest.`);
  if (!q.rewards.xp && !q.rewards.gold && !q.rewards.items.length && !q.rewards.choice.length) info('There is no reward. Fine for a story step, but players like something.');
  const bossy = new Set(Object.values(B.ZONE_DEFS).map(z => z.boss));
  q.objectives.forEach((o, i) => {
    const n = `Objective ${i + 1}`;
    if (o.type === 'kill' && o.target && B.MONSTER_DEFS[o.target]) {
      const zones = Object.values(B.ZONE_DEFS).filter(z => z.monsters.some(([m]) => m === o.target) || z.boss === o.target);
      const fits = zones.some(z => z.levels[0] <= q.level.max + 5 && z.levels[1] >= q.level.min - 5);
      if (zones.length && !fits) warn(`${n}: ${monsterName(o.target)} lives in ${zones.map(z => `${z.name} (Lv ${z.levels[0]}-${z.levels[1]})`).join(', ')}, far from this quest's levels.`);
      if (bossy.has(o.target) && o.count > 3) warn(`${n}: ${monsterName(o.target)} is a boss and rarely shows up. ${o.count} of them could take a very long time.`);
    }
    if (o.type === 'kill' && o.rank === 'boss' && o.count > 3) warn(`${n}: bosses are rare (about 2% of fights). ${o.count} bosses is a long hunt.`);
    if (o.type === 'kill' && o.rank === 'elite' && o.count > 5) info(`${n}: elites are about 1 fight in 100. ${o.count} elites is a long hunt.`);
    if (o.type === 'collect' && o.dropFrom && o.dropChance < 0.1 && o.count > 5) warn(`${n}: ${o.count} items at ${Math.round(o.dropChance * 1000) / 10}% each means about ${Math.round(o.count / o.dropChance)} fights.`);
    if (o.type === 'deliver' && !q.startItems.some(s => s.item === o.item)) info(`${n}: players must find ${itemName(o.item)} themselves (it isn't handed out when the quest starts).`);
    if (o.type === 'visit') {
      const map = dir.maps.get(o.map);
      if (map) info(`${n}: the spot is tile ${o.x}, ${o.y} on ${map.name}, within ${o.radius} tile${o.radius === 1 ? '' : 's'}.`);
    }
    if (o.type === 'level' && o.level <= q.level.min) info(`${n}: everyone who can take the quest is already level ${q.level.min}, so this is done at once.`);
    if ((o.type === 'talk' || o.type === 'deliver') && o.npc === (q.turnIn || q.giver) && i === q.objectives.length - 1) info(`${n}: this NPC is also who you hand the quest in to, so it finishes on the same visit.`);
  });
  const g = npc(q.giver), t = npc(q.turnIn || q.giver);
  if (g && t && g.map !== t.map) info(`Hand-in is on another map (${dir.maps.get(t.map) ? dir.maps.get(t.map).name : t.map}).`);
  if (q.status === 'draft') info('Draft: only admins see it in the game. Set it to Live when it is ready.');
  return out;
}

// ---------- a character's quest log ----------
// ch.quests = { active: { [id]: { p: [counts], at, forced } }, done: { [id]: { n, at } } }
function log(ch) {
  if (!ch.quests || typeof ch.quests !== 'object') ch.quests = {};
  if (!ch.quests.active || typeof ch.quests.active !== 'object') ch.quests.active = {};
  if (!ch.quests.done || typeof ch.quests.done !== 'object') ch.quests.done = {};
  return ch.quests;
}
const have = (ch, item) => ch.inventory[item] || 0;

function objectiveCount(ch, q, st, i) {
  const o = q.objectives[i];
  if (st.forced) return need(o);
  if (o.type === 'collect') return Math.min(o.count, have(ch, o.item));
  if (o.type === 'level') return ch.level >= o.level ? 1 : 0;
  return Math.min(need(o), st.p[i] || 0);
}
const need = o => (o.type === 'kill' || o.type === 'collect') ? o.count : 1;
const objectiveDone = (ch, q, st, i) => objectiveCount(ch, q, st, i) >= need(q.objectives[i]);
// The first objective not done yet (for quests in order), or -1.
function current(ch, q, st) {
  for (let i = 0; i < q.objectives.length; i++) if (!objectiveDone(ch, q, st, i)) return i;
  return -1;
}
// Can objective i make progress now? (in-order quests: only the current one)
const open = (ch, q, st, i) => !objectiveDone(ch, q, st, i) && (!q.ordered || current(ch, q, st) === i);
const complete = (ch, q, st) => current(ch, q, st) === -1;

// How an objective reads in the journal.
function objectiveText(o, dir) {
  if (o.note) return o.note;
  const who = k => (dir && dir.npcs.get(k) ? dir.npcs.get(k).name : 'someone');
  if (o.type === 'kill') {
    const rank = o.rank === 'elite' ? 'elite ' : o.rank === 'boss' ? 'boss ' : '';
    if (!o.target) return `Defeat ${o.count} ${rank}monster${o.count === 1 ? '' : 's'}`;
    if (B.ZONE_DEFS[o.target]) return `Defeat ${o.count} ${rank}monster${o.count === 1 ? '' : 's'} in ${B.ZONE_DEFS[o.target].name}`;
    if (dir && dir.areas.has(o.target)) return `Defeat ${o.count} ${rank}monster${o.count === 1 ? '' : 's'} in ${o.target}`;
    return `Defeat ${o.count} ${rank}${monsterName(o.target)}${o.count === 1 ? '' : 's'}`;
  }
  if (o.type === 'collect') {
    const src = o.dropFrom ? ` (from ${B.ZONE_DEFS[o.dropFrom] ? `monsters in ${B.ZONE_DEFS[o.dropFrom].name}` : dir && dir.areas.has(o.dropFrom) ? `monsters in ${o.dropFrom}` : `${monsterName(o.dropFrom)}s`})` : '';
    return `Collect ${o.count} × ${itemName(o.item)}${src}`;
  }
  if (o.type === 'deliver') return `Bring ${o.count} × ${itemName(o.item)} to ${who(o.npc)}`;
  if (o.type === 'talk') return `Talk to ${who(o.npc)}`;
  if (o.type === 'visit') return o.label ? `Go to ${o.label}` : `Go to the marked spot on ${dir && dir.maps.get(o.map) ? dir.maps.get(o.map).name : o.map} (${o.x}, ${o.y})`;
  if (o.type === 'level') return `Reach level ${o.level}`;
  return '?';
}

// ---------- the live registry ----------
class Quests {
  constructor(store, maps) {
    this.store = store;
    this.maps = maps;
    this.rows = new Map(); // id -> { id, data, author, created, updated }
    this.dir = null;
  }
  get q() { return this.store.q; }
  directory(refresh = false) { if (!this.dir || refresh) this.dir = directory(this.maps); return this.dir; }

  load({ seed = true } = {}) {
    this.rows.clear();
    if (!this.q.quests) return this;
    for (const r of this.q.quests.all()) {
      try { this.rows.set(r.id, { id: r.id, data: JSON.parse(r.data), author: r.author, created: r.created, updated: r.updated }); } catch { /* skip a broken row */ }
    }
    if (seed && !this.rows.size) this.seedStarters();
    return this;
  }
  // The first time the server starts with quests: a short starter chain in Reedhaven to show
  // what the editor can do. Admins can edit or retire them like any other quest.
  seedStarters() {
    const dir = this.directory();
    const starters = require('./quests-starter.json');
    const now = Date.now();
    const known = new Map(starters.map(s => [s.id, { id: s.id, data: s }])); // they point at each other
    for (const s of starters) {
      try {
        const data = normalize(s, dir, known, s.id);
        this.q.insertQuest.run(s.id, JSON.stringify(data), 'Hollowmere', now, now);
        this.rows.set(s.id, { id: s.id, data, author: 'Hollowmere', created: now, updated: now });
      } catch (e) { if (!(e instanceof QuestError)) throw e; /* a starter that no longer fits the maps is skipped */ }
    }
  }

  get(id) { const r = this.rows.get(String(id)); return r ? r.data : null; }
  list() { return [...this.rows.values()].sort((a, b) => a.created - b.created || a.id.localeCompare(b.id)).map(r => ({ id: r.id, ...r.data, author: r.author, created: r.created, updated: r.updated })); }
  entry(id) { return this.list().find(e => e.id === id); }

  save(input, author, now = Date.now()) {
    const dir = this.directory(true);
    let id = input && input.id ? String(input.id) : null;
    if (id && !this.rows.has(id)) fail('That quest no longer exists. Reload the editor.');
    const data = normalize(input, dir, this.rows, id);
    if (id && requireLoop(id, data, this.rows)) fail('This quest would require itself through other quests. Remove one of the requirements.');
    if (id) {
      const row = this.rows.get(id);
      row.data = data; row.updated = now;
      this.q.updateQuest.run(JSON.stringify(data), now, id);
    } else {
      if (this.rows.size >= MAX_QUESTS) fail(`The server already has ${MAX_QUESTS} quests.`);
      const base = 'q_' + (slug(data.name) || 'quest');
      id = base;
      for (let n = 2; this.rows.has(id); n++) id = `${base}_${n}`;
      this.q.insertQuest.run(id, JSON.stringify(data), author, now, now);
      this.rows.set(id, { id, data, author, created: now, updated: now });
    }
    return this.entry(id);
  }
  setStatus(id, status, now = Date.now()) {
    const row = this.rows.get(String(id));
    if (!row) fail('No quest with that id.');
    if (!STATUSES.includes(status)) fail('Unknown status.');
    row.data = { ...row.data, status }; row.updated = now;
    this.q.updateQuest.run(JSON.stringify(row.data), now, row.id);
    return this.entry(row.id);
  }

  // ---- what a player sees ----
  visible(q, tester) { return q && (q.status === 'live' || (tester && q.status === 'draft')); }
  // Why this character can't take quest id (null = they can).
  blocker(ch, id, { tester = false, now = Date.now() } = {}) {
    const q = this.get(id), L = log(ch);
    if (!this.visible(q, tester)) return 'That quest is not offered.';
    if (L.active[id]) return 'You are already on that quest.';
    const done = L.done[id];
    if (done) {
      if (q.repeat === 'once') return 'You have already done that quest.';
      if (q.repeat === 'daily' && Math.floor(done.at / DAY) === Math.floor(now / DAY)) return 'You have done that one today. Come back tomorrow.';
      if (q.repeat === 'repeatable' && now - done.at < q.cooldownHours * 3_600_000) return `You can do that again in ${waitText(q.cooldownHours * 3_600_000 - (now - done.at))}.`;
    }
    for (const r of q.requires) if (!L.done[r]) return `Finish "${(this.get(r) || {}).name || r}" first.`;
    if (ch.level < q.level.min) return `You need to be level ${q.level.min}.`;
    if (ch.level > q.level.max) return `That quest is for level ${q.level.max} and below.`;
    if (q.classes.length && !q.classes.includes(ch.cls)) return `Only for ${q.classes.map(c => D.CLASSES[c].name).join(' or ')}.`;
    if (q.races.length && !q.races.includes(ch.race)) return `Only for ${q.races.map(r => D.RACES[r].name).join(' or ')}.`;
    if (q.jobs.length && !q.jobs.includes(ch.job)) return `Only for ${q.jobs.map(j => J.JOBS[j].noun).join('s or ')}s.`;
    return null;
  }

  card(ch, id, { withProgress = false } = {}) {
    const q = this.get(id), dir = this.directory();
    const st = log(ch).active[id];
    const turnIn = dir.npcs.get(q.turnIn || q.giver), giver = dir.npcs.get(q.giver);
    const c = {
      id, name: q.name, summary: q.summary, repeat: q.repeat, ordered: q.ordered, draft: q.status === 'draft',
      level: q.level, giver: giver ? giver.name : '?', turnIn: turnIn ? turnIn.name : '?',
      turnInMap: turnIn ? (dir.maps.get(turnIn.map) || {}).name || turnIn.map : '', turnInKey: q.turnIn || q.giver,
      rewards: { xp: q.rewards.xp, gold: q.rewards.gold, items: q.rewards.items.map(r => ({ ...r, name: itemName(r.item), rarity: (D.ITEMS[r.item] || {}).rarity })), choice: q.rewards.choice.map(r => ({ ...r, name: itemName(r.item), rarity: (D.ITEMS[r.item] || {}).rarity })) },
      startItems: q.startItems.map(r => ({ ...r, name: itemName(r.item) })),
      objectives: q.objectives.map((o, i) => ({ text: objectiveText(o, dir), need: need(o), type: o.type, npc: o.npc || undefined })),
    };
    if (withProgress && st) {
      const cur = q.ordered ? current(ch, q, st) : -1;
      c.objectives.forEach((o, i) => { o.have = objectiveCount(ch, q, st, i); o.done = o.have >= o.need; o.locked = q.ordered && cur !== -1 && i > cur; });
      c.ready = complete(ch, q, st);
      c.started = st.at;
    }
    return c;
  }

  // The journal: quests in progress, plus how many are done.
  journal(ch) {
    const L = log(ch);
    return {
      active: Object.keys(L.active).filter(id => this.get(id)).map(id => this.card(ch, id, { withProgress: true })),
      done: Object.keys(L.done).length, max: MAX_ACTIVE,
    };
  }

  // Quest marks over the NPCs of one map: "!" a quest to take, "?" something to hand in or say.
  marks(ch, mapId, { tester = false, now = Date.now() } = {}) {
    const out = {}, L = log(ch), dir = this.directory();
    const prefix = `${mapId}/`;
    const set = (key, m) => { if (!key.startsWith(prefix)) return; const k = key.slice(prefix.length); if (out[k] !== '?') out[k] = m; };
    for (const [id, st] of Object.entries(L.active)) {
      const q = this.get(id); if (!q) continue;
      if (complete(ch, q, st)) set(q.turnIn || q.giver, '?');
      q.objectives.forEach((o, i) => { if ((o.type === 'talk' || (o.type === 'deliver' && have(ch, o.item) >= o.count)) && open(ch, q, st, i)) set(o.npc, '?'); });
    }
    for (const r of this.rows.values()) {
      if (!r.data.giver.startsWith(prefix) || out[r.data.giver.slice(prefix.length)]) continue;
      if (!this.blocker(ch, r.id, { tester, now })) set(r.data.giver, '!');
    }
    return out;
  }

  // ---- things that move quests along ----
  // Talking to an NPC: finishes "talk to" steps and hands over deliveries. Returns lines said.
  talk(ch, key) {
    const L = log(ch), lines = [], dir = this.directory();
    for (const [id, st] of Object.entries(L.active)) {
      const q = this.get(id); if (!q) continue;
      // in-order quests can finish several steps on one visit (talk, then deliver to the same NPC)
      for (let guard = 0; guard < q.objectives.length; guard++) {
        let moved = false;
        q.objectives.forEach((o, i) => {
          if (o.npc !== key || !open(ch, q, st, i)) return;
          if (o.type === 'talk') { st.p[i] = 1; moved = true; lines.push({ quest: q.name, text: o.text || '' , step: objectiveText(o, dir) }); }
          if (o.type === 'deliver' && have(ch, o.item) >= o.count) {
            C.removeItem(ch, o.item, o.count); st.p[i] = 1; moved = true;
            lines.push({ quest: q.name, text: o.text || '', step: `Handed over ${o.count} × ${itemName(o.item)}.` });
          }
        });
        if (!moved || !q.ordered) break;
      }
    }
    return lines;
  }

  // A won fight: counts kills and rolls quest-only drops. Returns news lines for the player.
  victory(ch, defeated, rng = Math.random) {
    const L = log(ch), news = [];
    for (const [id, st] of Object.entries(L.active)) {
      const q = this.get(id); if (!q) continue;
      const before = complete(ch, q, st);
      for (const f of defeated || []) {
        q.objectives.forEach((o, i) => {
          if (!open(ch, q, st, i)) return;
          const matches = t => !t || t === f.id || t === f.zone;
          if (o.type === 'kill' && matches(o.target) && (o.rank === 'any' || (o.rank === 'boss' ? (f.boss || f.rank === 'boss') : f.rank === 'elite' || f.rank === 'boss' || f.boss))) {
            st.p[i] = Math.min(o.count, (st.p[i] || 0) + 1);
            if (st.p[i] === o.count) news.push(`${q.name}: ${objectiveText(o, this.directory())} (done)`);
          }
          if (o.type === 'collect' && o.dropFrom && matches(o.dropFrom) && have(ch, o.item) < o.count && rng() < o.dropChance) {
            if (C.addItem(ch, o.item, 1)) news.push(`${q.name}: found ${itemName(o.item)} (${Math.min(o.count, have(ch, o.item))}/${o.count})`);
            else news.push(`${q.name}: a ${itemName(o.item)} dropped, but your bag is full.`);
          }
        });
      }
      if (!before && complete(ch, q, st)) news.push(`${q.name} is ready to hand in.`);
    }
    return news;
  }

  // A step on a map: finishes "go to" steps. Returns news lines.
  step(ch, mapId, x, y) {
    const L = log(ch), news = [];
    for (const [id, st] of Object.entries(L.active)) {
      const q = this.get(id); if (!q) continue;
      q.objectives.forEach((o, i) => {
        if (o.type !== 'visit' || o.map !== mapId || !open(ch, q, st, i)) return;
        if (Math.abs(o.x - x) + Math.abs(o.y - y) > o.radius) return;
        st.p[i] = 1;
        news.push(`${q.name}: ${objectiveText(o, this.directory())} (done)`);
        if (complete(ch, q, st)) news.push(`${q.name} is ready to hand in.`);
      });
    }
    return news;
  }

  // ---- taking and handing in ----
  accept(ch, id, { tester = false, now = Date.now(), force = false } = {}) {
    const q = this.get(id);
    if (!q) fail('No such quest.');
    const L = log(ch);
    if (!force) { const why = this.blocker(ch, id, { tester, now }); if (why) fail(why); }
    else if (L.active[id]) fail('Already on that quest.');
    if (Object.keys(L.active).length >= MAX_ACTIVE) fail(`You can have ${MAX_ACTIVE} quests going at once. Finish or drop one first.`);
    if (!bagRoom(ch, q.startItems, {})) fail('Make room in your bag first: this quest gives you items to carry.');
    for (const r of q.startItems) C.addItem(ch, r.item, r.qty);
    L.active[id] = { p: q.objectives.map(() => 0), at: now };
    return q;
  }

  abandon(ch, id) {
    const L = log(ch);
    if (!L.active[id]) fail("You're not on that quest.");
    delete L.active[id];
  }

  // Hand in a finished quest. choice = index into the "pick one" list. Returns { q, lines }.
  finish(ch, id, choice, now = Date.now()) {
    const q = this.get(id), L = log(ch), st = L.active[id];
    if (!q || !st) fail("You're not on that quest.");
    if (!complete(ch, q, st)) fail('That quest is not done yet.');
    let pick = null;
    if (q.rewards.choice.length) {
      pick = q.rewards.choice[Number(choice)];
      if (!Number.isInteger(Number(choice)) || !pick) fail('Pick one of the rewards first.');
    }
    const take = st.forced ? {} : Object.fromEntries(q.objectives.filter(o => o.type === 'collect' && !o.keep).map(o => [o.item, o.count]));
    const gets = [...q.rewards.items, ...(pick ? [pick] : [])];
    if (!bagRoom(ch, gets, take)) fail('Make room in your bag for the rewards first.');
    for (const [item, n] of Object.entries(take)) C.removeItem(ch, item, n);
    for (const r of gets) C.addItem(ch, r.item, r.qty);
    ch.gold += q.rewards.gold;
    const lines = [];
    const got = [];
    if (q.rewards.xp) got.push(`${q.rewards.xp} XP`);
    if (q.rewards.gold) got.push(`${q.rewards.gold} gold`);
    for (const r of gets) got.push(`${r.qty} × ${itemName(r.item)}`);
    lines.push(`Quest complete: ${q.name}!${got.length ? ` You got ${got.join(', ')}.` : ''}`);
    if (q.rewards.xp) lines.push(...C.gainXp(ch, q.rewards.xp));
    delete L.active[id];
    const prev = L.done[id];
    L.done[id] = { n: (prev ? prev.n : 0) + 1, at: now };
    return { q, lines };
  }

  // Staff test: mark every objective of a quest you have as done.
  forceDone(ch, id) {
    const st = log(ch).active[id];
    if (!st) fail('Take the quest first.');
    st.forced = true;
  }
  reset(ch, id) {
    const L = log(ch);
    delete L.active[id]; delete L.done[id];
  }
}

function bagRoom(ch, gets, take) {
  const inv = { ...ch.inventory };
  for (const [item, n] of Object.entries(take)) { inv[item] = (inv[item] || 0) - n; if (inv[item] <= 0) delete inv[item]; }
  let slots = Object.keys(inv).length;
  for (const r of gets) if (!inv[r.item]) { inv[r.item] = r.qty; slots++; }
  return slots <= BAG;
}
function waitText(ms) {
  const m = Math.ceil(ms / 60000);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h} h ${m % 60} min` : `${Math.ceil(h / 24)} days`;
}

// ---------- what the editor needs for its menus ----------
function editorContent(quests) {
  const dir = quests.directory(true);
  const monsters = allMonsters();
  const zoneOf = {};
  for (const [zid, z] of Object.entries(B.ZONE_DEFS)) { for (const [m] of z.monsters) (zoneOf[m] = zoneOf[m] || []).push(zid); (zoneOf[z.boss] = zoneOf[z.boss] || []).push(zid); }
  const xpTable = [], goldTable = [];
  for (let L = 1; L <= 100; L++) { xpTable.push(B.XP_AT(L)); const g = B.GOLD_AT(L); goldTable.push((g[0] + g[1]) / 2); }
  return {
    objectives: Object.entries(OBJECTIVES).map(([id, o]) => ({ id, name: o.name })),
    repeats: Object.entries(REPEATS).map(([id, name]) => ({ id, name })),
    statuses: STATUSES,
    npcs: [...dir.npcs.values()].map(n => ({ ...n, mapName: (dir.maps.get(n.map) || {}).name || n.map })),
    maps: [...dir.maps.values()],
    areas: [...dir.areas],
    zones: Object.entries(B.ZONE_DEFS).map(([id, z]) => ({ id, name: z.name, levels: z.levels, monsters: z.monsters.map(([m]) => m), boss: z.boss })),
    monsters: Object.fromEntries(Object.entries(monsters).map(([id, name]) => [id, { name, zones: zoneOf[id] || [], boss: Object.values(B.ZONE_DEFS).some(z => z.boss === id) }])),
    items: Object.fromEntries(Object.entries(D.ITEMS).filter(([id, it]) => !id.includes('~') && !it.unique).map(([id, it]) => [id, { name: it.name, type: it.type, rarity: it.rarity || 'common', level: it.level || 1, custom: !!it.custom, retired: !!it.retired }])),
    rarities: require('./gear').RARITIES.map(({ id, name, color }) => ({ id, name, color })),
    classes: Object.entries(D.CLASSES).map(([id, c]) => ({ id, name: c.name })),
    races: Object.entries(D.RACES).map(([id, r]) => ({ id, name: r.name })),
    jobs: Object.entries(J.JOBS).map(([id, j]) => ({ id, name: j.name })),
    xpTable, goldTable, levelXp: Array.from({ length: 100 }, (_, i) => C.xpForLevel(i + 1)),
    limits: { objectives: MAX_OBJECTIVES, itemLines: MAX_ITEM_LINES, active: MAX_ACTIVE, talkRange: TALK_RANGE },
  };
}

module.exports = { Quests, QuestError, normalize, checks, suggest, effort, objectiveText, editorContent, directory, npcKey, OBJECTIVES, REPEATS, STATUSES, MAX_ACTIVE, TALK_RANGE };
