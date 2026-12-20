// The game world: holds online players, handles every client message, and
// persists characters. Network-agnostic so it can be tested directly.
const { RACES, CLASSES, ITEMS, ZONES, SHOP, SHOPS, SELL_RATE, TRADING_POST, listingFee, saleTax, TOWN, MONSTERS, STAT_RULES, PROMOTIONS, CLASS_LEVEL, PATH_LEVEL, DEFEAT, RESET_ITEM, SKILLS, EFFECTS, RACE_KITS, RARE_NPCS } = require('./data');
const { Maps, DEFAULT_MAP, spriteFor } = require('./maps');
const { props: mapProps } = require('../../client/engine/tilemap.js');
const C = require('./character');
const Combat = require('./combat');
const Clans = require('./clans');
const Gear = require('./gear');
const { Pubs } = require('./pubs');
const Jobs = require('./jobs');
const Gather = require('./gather');
const Brew = require('./brew');
const Smith = require('./smith');
const Scrolls = require('./scrolls');
const MW = require('./masterwork');
const Fees = require('./fees');
const Energy = require('./energy');
// job actions that charge a station or trainer fee (the clan Workshop takes 10% off)
const FEE_ACTIONS = new Set(['forge.start', 'forge.finish', 'brew.start', 'brew.finish', 'job.train']);
const Party = require('./party');
const { Staff } = require('./admin');
const { CustomItems } = require('./custom-items');
const Quests = require('./quests');
const Bounties = require('./bounties');

const CHAT_MAX = 200;
const CHAT_HISTORY = 40;
const CHAT_COOLDOWN_MS = 800;
const MAX_LISTINGS = 10;
const MAX_TRADES = 5;
const MAX_CHARS = 3; // characters per account (Logan, 2026-12-19)
const MAX_ORDERS = 3; // breeding and hatching orders a player can have posted at once

// One side of a trade: { pets: [uid], items: { id: qty }, gold }.
function cleanSide(side) {
  side = side || {};
  const pets = Array.isArray(side.pets) ? [...new Set(side.pets.map(String))].slice(0, 6) : [];
  const items = {};
  for (const [id, q] of Object.entries(side.items || {})) {
    if (!ITEMS[id]) throw new C.GameError('Unknown item.');
    if (ITEMS[id].unique) continue; // One of One items move by their own rules
    items[id] = int(q, 1, 999, 'Amount');
  }
  const gold = side.gold ? int(side.gold, 0, 100_000_000, 'Gold') : 0;
  return { pets, items, gold };
}
function checkSide(ch, side, who) {
  for (const uid of side.pets) {
    const pet = C.findPet(ch, uid);
    if (!pet) throw new C.GameError(`${who} no longer ${who === 'You' ? 'have' : 'has'} one of those companions.`);
    if (pet.bound) throw new C.GameError(`${pet.nickname} can't be traded.`);
  }
  for (const [id, q] of Object.entries(side.items)) {
    if ((ch.inventory[id] || 0) < q) throw new C.GameError(`${who} ${who === 'You' ? "don't" : "doesn't"} have enough ${ITEMS[id].name}.`);
    Clans.Clans.assertFree(ch, id, q);
  }
  if (ch.gold < side.gold) throw new C.GameError(`${who} ${who === 'You' ? "don't" : "doesn't"} have enough gold.`);
}
function bagFits(ch, items) {
  const fresh = Object.keys(items).filter(id => !ch.inventory[id]).length;
  return Object.keys(ch.inventory).length + fresh <= 40;
}
function moveGoods(from, to, side) {
  for (const [id, q] of Object.entries(side.items)) { C.removeItem(from, id, q); C.addItem(to, id, q); }
  from.gold -= side.gold; to.gold += side.gold;
}
// Walking: a small burst of steps is fine (network hiccups), but not faster
// than about one tile every 140ms on average.
const STEP_BURST = 4;
const STEP_MS = 140;

// Runs `fn` only if the player has the energy for `action`, then pays for it.
function withEnergy(world, p, action, fn) {
  const now = world.now();
  try { Energy.need(p.ch, action, now); } catch (e) { if (e instanceof Energy.EnergyError) throw new C.GameError(e.message); throw e; }
  const out = fn();
  Energy.spend(p.ch, action, now);
  return out;
}

class World {
  constructor(store, { rng = Math.random, now = Date.now, maps = new Maps(), staff: staffOpts } = {}) {
    this.store = store;
    this.maxChars = MAX_CHARS;
    // One of One items: only one copy ever, recorded in the database
    if (store.q.uniqueOwner) Gear.setRegistry({
      isClaimed: id => !!store.q.uniqueOwner.get(id),
      claim: (id, owner) => store.q.claimUnique.run(id, owner, this.now ? this.now() : Date.now()).changes === 1,
    });
    this.maps = maps;
    this.rng = rng;
    this.now = now;
    this.online = new Map(); // userId -> { userId, ch, clanId, send, battle, lastChat, pub, partyId }
    // Dropped out mid-fight (Logan, 2026-12-19): the fight waits where it is. Solo fights pause;
    // in a party fight the others play on and you brace on your turns. Signing back in picks it up.
    this.away = new Map(); // userId -> the player record, kept with its live character and fight
    this.clans = new Clans.Clans(this);
    this.pubs = new Pubs(this);
    this.parties = new Map(); // party id -> { id, leader: userId, members: [userId] } (memory only)
    this.invites = new Map(); // 'toUserId:fromUserId' -> { from, to, until }
    this.nextPartyId = 1;
    this.groupBattles = new Set(); // group fights still running (for the turn timer)
    this.staff = new Staff(this, staffOpts); // roles, moderation and the dev kit (admin.js)
    this.customItems = new CustomItems(store).load(); // items admins made in the item editor
    this.quests = new Quests.Quests(store, maps).load(); // quests (admins write them in the quest editor)
  }

  // ---- connection lifecycle ----
  // userId is the character's id (older saves: the account's id, one character each).
  // accountId is the account that owns it; one account plays one character at a time.
  connect(userId, send, { accountId } = {}) {
    const row = this.store.q.charByUser.get(userId);
    if (accountId == null) accountId = row && row.account_id != null ? row.account_id : userId;
    for (const o of [...this.online.values()]) {
      if (o.userId !== userId && o.accountId !== accountId) continue;
      this.pubs.leave(o, true);
      o.send({ t: 'kicked', reason: 'You signed in somewhere else.' });
      o.close && o.close();
      if (o.userId !== userId) this.disconnect(o.userId, o.send); // another character on this account
    }
    const back = this.away.get(userId);
    if (back) { // back to a fight that waited for you
      this.away.delete(userId);
      Object.assign(back, { send, accountId, away: false, awayAt: null, stepTokens: STEP_BURST, stepAt: 0 });
      back.role = this.staff.roleOf(accountId);
      this.online.set(userId, back);
      this.sendState(back);
      this.broadcastOnline(); this.mapJoin(back);
      if (back.battle && back.battle.group) this.syncBattle(back.battle, back);
      return back;
    }
    const p = { userId, accountId, send, ch: null, clanId: null, battle: null, lastChat: 0, pub: null, stepTokens: STEP_BURST, stepAt: 0 };
    p.role = this.staff.roleOf(accountId);
    if (row) { p.ch = C.load(row.data); p.clanId = row.clan_id; this.ensurePos(p); }
    this.online.set(userId, p);
    this.sendState(p);
    if (p.ch) { this.broadcastOnline(); this.mapJoin(p); }
    return p;
  }

  disconnect(userId, send) {
    const p = this.online.get(userId);
    if (!p || p.send !== send) return;
    if (p.partyId) this.leaveParty(p, 'signed out');
    // dropping out of a fight leaves it where it is: it waits for you (party fights play on)
    if (p.battle && !p.battle.over && p.ch && !Combat.doneFor(p.ch, p.battle)) {
      this.pubs.leave(p, true);
      this.save(p);
      this.online.delete(userId);
      Object.assign(p, { away: true, awayAt: this.now(), send: () => {}, close: null });
      this.away.set(userId, p);
      if (p.battle.group) { const b = p.battle; this.groupBattles.add(b); if (Combat.isTurn(p.ch, b)) { Combat.autoAct(b, this.rng); this.syncBattle(b); } }
      this.broadcastOnline(); this.mapBroadcast(p, { t: 'map.left', name: p.ch.name });
      return;
    }
    p.battle = null;
    this.pubs.leave(p, true);
    this.save(p);
    this.online.delete(userId);
    if (p.ch) { this.broadcastOnline(); this.mapBroadcast(p, { t: 'map.left', name: p.ch.name }); }
  }

  // Save everyone and stop writing (used on shutdown).
  shutdown() {
    for (const p of [...this.online.values(), ...this.away.values()]) this.save(p);
    this.closed = true;
  }

  // ---- outbound ----
  sendState(p) {
    if (p.ch) this.applyFeeCut(p); // the trainer fee the client shows
    p.send({
      t: 'state',
      me: p.ch ? { ...C.selfView(p.ch), energy: Energy.view(p.ch, this.now()) } : null,
      clan: p.clanId ? this.clans.info(p) : null,
      battle: p.ch ? Combat.view(p.ch, p.battle) : null,
      party: p.ch ? this.partyView(p) : null,
      staff: this.staff.view(p),
      quests: p.ch ? this.quests.journal(p.ch) : null,
      bounties: p.ch ? Bounties.view(p.ch, this.now()) : null,
      questMarks: p.ch && p.ch.pos ? this.questMarks(p) : null,
      content: p.ch ? null : this.creationContent(),
      defs: p.ch ? defsFor([...Object.keys(p.ch.inventory || {}), ...Object.values(p.ch.equipment || {}).filter(Boolean)]) : {},
    });
  }

  creationContent() {
    return {
      races: Object.entries(RACES).map(([id, r]) => { const k = RACE_KITS[id]; return { id, name: r.name, blurb: r.blurb, bonus: r.bonus, signature: SKILLS[k.signature].name, signatureDesc: SKILLS[k.signature].desc, passive: k.passiveText, twist: k.twistText }; }),
      statNames: STAT_RULES.names,
      classLevel: CLASS_LEVEL,
    };
  }

  staticContent() {
    return {
      town: TOWN,
      races: Object.entries(RACES).map(([id, r]) => ({ id, name: r.name })),
      zones: Object.entries(ZONES).map(([id, z]) => ({ id, name: z.name, minLevel: z.minLevel, levels: z.levels, biome: z.biome, blurb: z.blurb })),
      items: ITEMS,
      rarities: Gear.RARITIES.map(({ id, name, color, shadow }) => ({ id, name, color, shadow: !!shadow })),
      shop: SHOP,
      shops: SHOPS,
      sellRate: SELL_RATE,
      tradingPost: TRADING_POST,
      monsters: Object.fromEntries(Object.entries(MONSTERS).map(([id, m]) => [id, { name: m.name, level: m.level }])),
      classes: Object.entries(CLASSES).map(([id, c]) => ({ id, name: c.name, blurb: c.blurb, focus: c.focus,
        paths: Object.entries(c.paths).map(([pid, pt]) => ({ id: pid, name: pt.name, blurb: pt.blurb, focus: pt.focus, forms: pt.forms, raceForms: pt.raceForms || {} })) })),
      effects: EFFECTS,
      rules: { stats: STAT_RULES, promotions: PROMOTIONS, classLevel: CLASS_LEVEL, pathLevel: PATH_LEVEL, defeat: DEFEAT, resetItem: RESET_ITEM },
      clan: this.clans.rules(),
      smith: Smith.content(),
      masterwork: MW.content(),
      discovered: this.store.q.discoveries ? this.store.q.discoveries.all().map(r => r.recipe) : [],
      jobs: { ...Jobs.content(), gather: Gather.zoneTable(), gatherRules: { refillMs: Gather.GATHER.refillMs, usesPerSpot: Gather.GATHER.usesPerSpot, spotsPerZone: Gather.GATHER.spotsPerZone }, recipes: Brew.recipeList(), stations: Brew.BREW.stations },
      tame: { qualities: require('./data').TAME.qualities.map(q => ({ id: q.id, name: q.name })), breed: { up: require('./data').TAME.breed.up, same: require('./data').TAME.breed.same, mythicFromLegendary: require('./data').TAME.breed.mythicFromLegendary } },
    };
  }

  onlineList() {
    return [...this.online.values()].filter(p => p.ch).map(p => ({
      ...C.publicView(p.ch), clan: p.clanId ? this.clanTag(p.clanId) : null,
    }));
  }

  broadcast(msg, filter = () => true) {
    for (const p of this.online.values()) if (p.ch && filter(p)) p.send(msg);
  }

  broadcastOnline() { this.broadcast({ t: 'online', players: this.onlineList() }); }

  save(p) {
    if (!p.ch || this.closed) return;
    this.store.q.saveChar.run(JSON.stringify(p.ch), p.clanId ?? null, this.now(), p.userId);
  }

  // Gives a One of One to a player (for events, quests and blacksmithing to call).
  // Only the first award of each item ever succeeds; the whole server hears about it.
  awardOneOfOne(ch, id, how = 'earned') {
    const it = ITEMS[id];
    if (!it || !it.unique) throw new C.GameError('Not a One of One.');
    if (!Gear.isOneOfOneFree(id)) return false;
    if (!ch.inventory[id] && Object.keys(ch.inventory).length >= 40) throw new C.GameError('Make room in your bag first.');
    if (!Gear.claimOneOfOne(id, ch.name)) return false;
    C.addItem(ch, id, 1);
    this.systemChat(`${ch.name} has ${how} ${it.name}, a One of One. No other copy will ever exist.`);
    return true;
  }

  clanTag(id) { const c = this.store.q.clanById.get(id); return c ? c.tag : null; }

  // ---- accounts: up to MAX_CHARS characters each, nothing moves between them ----
  accountChars(accountId) {
    return this.store.q.charsByAccount.all(accountId).map(r => {
      return { id: r.user_id, ...C.publicView(C.load(r.data)), online: this.online.has(r.user_id) };
    });
  }
  // Makes a new character on an account and returns its id.
  newCharacter(accountId, name, race) {
    if (this.store.q.charsByAccount.all(accountId).length >= MAX_CHARS) throw new C.GameError(`An account can hold ${MAX_CHARS} characters.`);
    const ch = C.createCharacter(String(name || '').trim(), race);
    if (this.store.q.charByName.get(ch.name)) throw new C.GameError('That name is taken.');
    const r = this.store.q.insertNewChar.run(accountId, ch.name, JSON.stringify(ch), this.now());
    this.systemChat(`${ch.name} the ${RACES[race].name} has arrived in ${TOWN.name}.`);
    return Number(r.lastInsertRowid);
  }
  // The bank is open anywhere in town: not in a fight, not out where monsters roam.
  atBank(p) {
    const map = this.ensurePos(p);
    if (map.encounterAt(p.ch.pos.x, p.ch.pos.y)) throw new C.GameError('The bank is back in town.');
  }
  accountOf(name) { const r = this.store.q.accountOfName && this.store.q.accountOfName.get(name); return r ? r.account_id : null; }
  // Blocks trading, buying, bidding and orders between two characters of one account.
  noSelfDeal(p, otherName) {
    if (!otherName || p.accountId == null) return;
    if (this.accountOf(otherName) === p.accountId) throw new C.GameError("Your own characters can't trade with each other.");
  }

  // Run fn against a character by name, whether they are online or not.
  withCharByName(name, fn) {
    for (const p of [...this.online.values(), ...this.away.values()]) {
      if (p.ch && p.ch.name.toLowerCase() === name.toLowerCase()) { fn(p.ch); this.save(p); this.sendState(p); return true; }
    }
    const row = this.store.q.charByName.get(name);
    if (!row) return false;
    const ch = C.load(row.data);
    fn(ch);
    this.store.q.saveChar.run(JSON.stringify(ch), row.clan_id ?? null, this.now(), row.user_id);
    return true;
  }

  // ---- trading post helpers ----
  // Give a bid's gold back to its bidder (online or not) and drop it.
  refundBid(b, why) {
    this.store.q.deleteBid.run(b.id);
    this.withCharByName(b.bidder, ch => { ch.gold += b.amount; });
    this.notify(b.bidder, `${why} Your ${b.amount} gold is back.`);
  }
  // Remove a listing and hand every open bid on it back.
  closeListing(l, why) {
    for (const b of this.store.q.bidsForListing.all(l.id)) this.refundBid(b, `A listing you bid on is closed: ${why}.`);
    this.store.q.deleteListing.run(l.id);
  }
  // Listings past their time go back to the seller's box; bids are refunded.
  sweepMarket() {
    const due = this.store.q.expiredListings.all(this.now());
    if (!due.length) return;
    this.store.tx(() => {
      for (const l of due) {
        this.closeListing(l, 'its time ran out');
        this.store.q.insertBox.run(l.seller, l.pet ? 'companion' : l.item, l.qty, l.pet || null, 'Listing ran out', this.now());
        const what = l.pet ? JSON.parse(l.pet).nickname : `${l.qty} × ${ITEMS[l.item] ? ITEMS[l.item].name : l.item}`;
        this.notify(l.seller, `Your listing of ${what} ran out. It is in your trading post box.`);
      }
    });
  }

  // ---- maps ----
  // Make sure the character stands on a real, walkable tile of a real map.
  ensurePos(p) {
    const pos = p.ch.pos;
    const map = pos && this.maps.get(pos.map);
    if (map && Number.isInteger(pos.x) && Number.isInteger(pos.y) && !map.isSolid(pos.x, pos.y)) return map;
    return this.toSpawn(p, DEFAULT_MAP);
  }
  toSpawn(p, mapId) {
    const map = this.maps.get(mapId) || this.maps.get(DEFAULT_MAP);
    const s = map.spawn();
    p.ch.pos = { map: mapId, x: s.x, y: s.y };
    return map;
  }
  mapPlayer(p) {
    return { name: p.ch.name, sprite: spriteFor(p.ch.race), level: p.ch.level, x: p.ch.pos.x, y: p.ch.pos.y,
      clan: p.clanId ? this.clanTag(p.clanId) : null };
  }
  sameMap(p) {
    return [...this.online.values()].filter(o => o !== p && o.ch && o.ch.pos && o.ch.pos.map === p.ch.pos.map);
  }
  mapBroadcast(p, msg) { for (const o of this.sameMap(p)) o.send(msg); }
  // Tell the player which map they are on and who else is there; tell the others they arrived.
  mapJoin(p) {
    this.ensurePos(p);
    p.send({ t: 'map.state', map: p.ch.pos.map, x: p.ch.pos.x, y: p.ch.pos.y, sprite: spriteFor(p.ch.race),
      players: this.sameMap(p).map(o => this.mapPlayer(o)), questMarks: this.questMarks(p) });
    this.mapBroadcast(p, { t: 'map.moved', player: this.mapPlayer(p) });
  }
  // Move a player to another map. They arrive just inside the exit on the far side that
  // leads back to where they came from (or at the map's start point if there is none).
  travel(p, target, via) {
    const to = this.maps.get(target);
    if (!to) throw new C.GameError("That road isn't open yet.");
    const from = p.ch.pos.map;
    this.pubs.leave(p);
    this.mapBroadcast(p, { t: 'map.left', name: p.ch.name });
    const at = arrivalPoint(to, from);
    p.ch.pos = { map: target, x: at.x, y: at.y };
    p.send({ t: 'map.travel', from, to: target, name: mapProps(to.json).name || target, via: via || null });
    this.mapJoin(p);
    return false;
  }
  // Something happened while walking (rare NPC etc.).
  rareVisit(p, id) {
    const n = RARE_NPCS[id];
    const out = { t: 'map.event', kind: 'npc', id, name: n ? n.name : id.replace(/_/g, ' '), text: n ? n.text : '', sprite: n ? n.sprite : null };
    if (n) {
      const s = C.stats(p.ch);
      if (n.heal) { p.ch.hp = Math.min(s.hp, p.ch.hp + Math.ceil(s.hp * n.heal)); p.ch.mp = Math.min(s.mp, p.ch.mp + Math.ceil(s.mp * n.heal)); }
      if (n.gold) p.ch.gold += n.gold;
      if (n.gift && C.addItem(p.ch, n.gift[0], n.gift[1])) out.gift = n.gift;
    }
    p.send(out);
  }

  // ---- inbound ----
  handle(userId, msg) {
    const p = this.online.get(userId);
    if (!p) return;
    try {
      if (!msg || typeof msg.t !== 'string') throw new C.GameError('Bad message.');
      const fn = HANDLERS[msg.t];
      if (!fn) throw new C.GameError('Unknown command.');
      if (!p.ch && !['char.create', 'content', 'hello'].includes(msg.t)) throw new C.GameError('Create a character first.');
      if (this.fighting(p) && BLOCKED_IN_BATTLE.has(msg.t)) throw new C.GameError("You're in a fight!");
      if (p.ch && FEE_ACTIONS.has(msg.t)) this.applyFeeCut(p);
      const reply = fn.call(this, p, msg);
      // plain footsteps aren't worth a database write; position is saved with the next real change or on sign-out
      if (!(msg.t === 'map.step' && reply === false)) this.save(p);
      if (reply !== false) this.sendState(p);
    } catch (e) {
      if (e instanceof C.GameError) p.send({ t: 'error', message: e.message, ref: msg && msg.t });
      else { console.error(e); p.send({ t: 'error', message: 'Something went wrong.', ref: msg && msg.t }); }
    }
  }
}

// Where you appear on `map` when you come from map `from`: the nearest open tile next to
// the exit that leads back to `from`, so walking back the way you came returns you.
function arrivalPoint(map, from) {
  const back = map.objects('place').find(o => mapProps(o).action === 'exit' && mapProps(o).target === from);
  if (!back) return map.spawn();
  const r = map.objectTiles(back);
  const start = { x: r.x + Math.floor(r.w / 2), y: r.y + Math.floor(r.h / 2) };
  const seen = new Set([`${start.x},${start.y}`]);
  const queue = [start];
  while (queue.length) {
    const c = queue.shift();
    if (!map.isSolid(c.x, c.y) && !map.placeAt(c.x, c.y)) return c;
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
      const n = { x: c.x + dx, y: c.y + dy }, k = `${n.x},${n.y}`;
      if (seen.has(k) || n.x < 0 || n.y < 0 || n.x >= map.width || n.y >= map.height || seen.size > 400) continue;
      seen.add(k); queue.push(n);
    }
  }
  return map.spawn();
}

const BLOCKED_IN_BATTLE = new Set(['map.step', 'map.use', 'fight.start', 'town.rest', 'stats.spend', 'stats.reset', 'class.choose', 'path.choose', 'job.choose', 'gather.start', 'gather.finish', 'brew.start', 'brew.finish', 'forge.start', 'forge.finish', 'refine.start', 'refine.finish', 'gem.fuse', 'gem.set', 'gem.mend', 'bank.deposit', 'bank.withdraw', 'masterwork.forge', 'masterwork.restore', 'forge.salvage', 'job.train', 'shop.buy', 'shop.sell', 'inv.equip', 'inv.unequip', 'quest.accept', 'quest.finish', 'npc.talk', 'bounty.claim',
  'pet.active', 'pet.release', 'pet.stance', 'pet.feed', 'stable.store', 'stable.take', 'stable.buy', 'stable.breed', 'stable.hatch', 'market.list', 'market.listPet', 'market.buy', 'market.cancel', 'trade.offer', 'trade.accept', 'clan.donate', 'clan.shop.buy', 'clan.rest', 'clan.vault.put', 'clan.vault.take', 'clan.armory.give', 'clan.armory.borrow', 'clan.armory.return', 'order.post', 'order.accept', 'order.cancel']);

function int(v, min, max, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new C.GameError(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

function smithCall(fn) {
  try { return fn(); } catch (e) { if (e instanceof Smith.SmithError || e instanceof MW.MasterworkError) throw new C.GameError(e.message); throw e; }
}
// Ends a timed minigame session (forging, refining) and returns it.
function takeSession(p, key, now, missing) {
  const g = p[key];
  if (!g) throw new C.GameError(missing);
  if (now - g.startedAt < g.durationMs - Smith.SMITH.earlyMs) throw new C.GameError('Not done yet.');
  p[key] = null;
  return g;
}
// Item info for dynamic gear ids (made by, gems, cracks) the client can't find in content.
const defOf = id => (id && id.includes('~') && ITEMS[id] ? ITEMS[id] : null);
function defsFor(ids) {
  const out = {};
  for (const id of ids) { const d = defOf(id); if (d) out[id] = d; }
  return out;
}

const HANDLERS = {
  content(p) { p.send({ t: 'content', content: this.staticContent() }); return false; },

  'char.create'(p, { name, race }) {
    if (p.ch) throw new C.GameError('You already have a character.');
    const ch = C.createCharacter(String(name || '').trim(), race);
    if (this.store.q.charByName.get(ch.name)) throw new C.GameError('That name is taken.');
    p.ch = ch;
    this.ensurePos(p);
    this.store.q.insertChar.run(p.userId, p.accountId ?? p.userId, ch.name, JSON.stringify(ch), this.now());
    p.send({ t: 'content', content: this.staticContent() });
    p.send({ t: 'chat.history', channel: 'global', messages: this.chatHistory('global') });
    this.broadcastOnline();
    this.systemChat(`${ch.name} the ${RACES[race].name} has arrived in ${TOWN.name}.`);
    this.mapJoin(p);
  },

  hello(p) {
    p.send({ t: 'content', content: this.staticContent() });
    p.send({ t: 'chat.history', channel: 'global', messages: this.chatHistory('global') });
    if (p.clanId) p.send({ t: 'chat.history', channel: `clan:${p.clanId}`, messages: this.chatHistory(`clan:${p.clanId}`) });
    p.send({ t: 'online', players: this.onlineList() });
    if (p.ch) this.mapJoin(p);
    return false;
  },

  // ---- walking on maps ----
  'map.enter'(p) { if (p.ch) this.mapJoin(p); return false; },

  // One step to a neighbouring tile. The client moves right away; if the server
  // disagrees it sends map.pos and the client snaps back.
  'map.step'(p, { x, y }) {
    const map = this.ensurePos(p), pos = p.ch.pos;
    if (p.pub) this.pubs.leave(p); // walking off means you left the pub
    const t = this.now();
    p.stepTokens = Math.min(STEP_BURST, p.stepTokens + (t - p.stepAt) / STEP_MS); p.stepAt = t;
    const reject = () => { p.send({ t: 'map.pos', x: pos.x, y: pos.y }); return false; };
    if (!Number.isInteger(x) || !Number.isInteger(y)) return reject();
    if (Math.abs(x - pos.x) + Math.abs(y - pos.y) !== 1) return reject();
    if (p.stepTokens < 1) return reject();
    if (map.isSolid(x, y)) return reject();
    p.stepTokens -= 1;
    pos.x = x; pos.y = y;
    this.mapBroadcast(p, { t: 'map.moved', player: this.mapPlayer(p) });
    const questNews = this.quests.step(p.ch, pos.map, x, y);
    if (questNews.length) p.send({ t: 'toast', message: questNews.join(' ') });
    const ev = map.rollStep(x, y, this.rng);
    if (ev && ev.kind === 'npc') { this.rareVisit(p, ev.npc); return; }
    // out of energy: wandering monsters leave you alone, so you can always walk home
    if (ev && ev.kind === 'monster' && p.ch.hp > 0 && Energy.has(p.ch, 'fight', t)) {
      // party members on this map who are free (and have the energy) jump in with you
      const crew = this.fightCrew(p);
      const b = crew.length > 1
        ? Combat.startGroupEncounter(crew.map(o => o.ch), ev.monster, ev.level, ev.zone, this.rng, { ai: true })
        : Combat.startEncounter(p.ch, ev.monster, ev.level, ev.zone, this.rng);
      if (b) { for (const o of crew) Energy.spend(o.ch, 'fight', t); this.joinBattle(crew, b); for (const o of crew) this.clans.onBattleStart(o); if (b.group) this.syncBattle(b, p); return; }
    }
    return questNews.length ? undefined : false;
  },

  // Use the door / board / stall the player is standing on.
  // Walking onto a door enters it; walking onto an exit with a target map travels there.
  'map.use'(p) {
    const map = this.ensurePos(p);
    const place = map.placeAt(p.ch.pos.x, p.ch.pos.y);
    if (!place) throw new C.GameError('There is nothing here to use.');
    const extra = mapProps(place.obj);
    if (place.action === 'exit' && extra.target) return this.travel(p, extra.target, place.name);
    if (this.pubs.isPub(place.action)) this.pubs.enter(p, p.ch.pos.map, place);
    // remember which shop the player walked into: shop.buy only sells that shop's stock
    const shop = place.action === 'smithy' ? 'smithy' : place.action === 'shop' ? (extra.shop || 'trader') : null;
    if (shop === 'bank') { p.send({ t: 'map.use', action: 'bank', name: place.name, target: null, shop: null, hall: null }); return false; }
    if (shop) p.atShop = { id: SHOPS[shop] ? shop : 'trader', map: p.ch.pos.map };
    p.send({ t: 'map.use', action: place.action, name: place.name, target: extra.target || null, shop, hall: extra.hall || null });
    return false;
  },

  // ---- chat ----
  'chat.send'(p, { channel, text }) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
    if (!text) return false;
    // staff commands: "/ban Bram 1d spamming" (admin.js); never posted to chat
    if (text.startsWith('/') && p.role && p.role !== 'player') { this.staff.run(p, text); return; }
    this.staff.assertCanChat(p);
    const t = this.now();
    if (t - p.lastChat < CHAT_COOLDOWN_MS) throw new C.GameError('Slow down a little.');
    p.lastChat = t;
    if (channel === 'pub') { this.pubs.say(p, text, t); return false; }
    let ch = 'global';
    if (channel === 'clan') {
      if (!p.clanId) throw new C.GameError("You're not in a clan.");
      ch = `clan:${p.clanId}`;
    }
    const badge = this.staff.badge(p);
    this.store.q.insertChat.run(t, ch, p.ch.name, text, badge);
    const msg = { t: 'chat', channel: ch, message: { ts: t, name: p.ch.name, text, badge } };
    if (ch === 'global') this.broadcast(msg);
    else this.broadcast(msg, o => o.clanId === p.clanId);
    return false;
  },

  // ---- staff tools (admin.js): the Staff tab sends the same commands as chat ----
  'staff.cmd'(p, { text }) {
    if (!p.role || p.role === 'player') throw new C.GameError('Unknown command.');
    this.staff.run(p, String(text || '').slice(0, 300));
  },

  // ---- pubs ----
  'pub.leave'(p) { this.pubs.leave(p); return false; },

  // ---- town ----
  'town.rest'(p) {
    const cost = 2 * p.ch.level;
    const s = C.stats(p.ch), now = this.now();
    const bonusReady = !p.ch.innBonusAt || now - p.ch.innBonusAt >= Energy.ENERGY.inn.everyMs;
    const energyFull = Energy.tick(p.ch, now) >= Energy.maxEnergy(p.ch);
    if (p.ch.hp === s.hp && p.ch.mp === s.mp && (!bonusReady || energyFull)) throw new C.GameError("You're already fully rested.");
    if (p.ch.hp > 0 && p.ch.gold < cost) throw new C.GameError(`A bed costs ${cost} gold.`);
    const paid = p.ch.hp > 0;
    if (paid) p.ch.gold -= cost; // knocked-out players get patched up for free
    C.rest(p.ch);
    p.ch.restSpot = 'reedhaven_inn';
    const got = paid ? Energy.innBonus(p.ch, now) : 0; // a free patch-up after a loss gives no bonus
    p.send({ t: 'toast', message: got ? `You wake refreshed and well rested: +${got} energy.` : 'You wake refreshed.' });
  },

  // ---- bank: gold kept here is never lost when you fall (Logan, 2026-12-19) ----
  // Only the gold you carry is at risk (20% of it on a defeat). Banking is free, works
  // anywhere monsters can't find you (towns, not the wild), and never during a fight.
  'bank.deposit'(p, { gold }) {
    this.atBank(p);
    gold = gold === 'all' ? p.ch.gold : int(gold, 1, 1_000_000_000, 'Gold');
    if (!gold) throw new C.GameError("You aren't carrying any gold.");
    if (p.ch.gold < gold) throw new C.GameError(`You only carry ${p.ch.gold} gold.`);
    p.ch.gold -= gold; p.ch.bank += gold;
    p.send({ t: 'toast', message: `Banked ${gold} gold. ${p.ch.bank} gold is safe in the bank.` });
  },
  'bank.withdraw'(p, { gold }) {
    this.atBank(p);
    gold = gold === 'all' ? p.ch.bank : int(gold, 1, 1_000_000_000, 'Gold');
    if (!gold) throw new C.GameError('Your bank is empty.');
    if (p.ch.bank < gold) throw new C.GameError(`You only have ${p.ch.bank} gold in the bank.`);
    p.ch.bank -= gold; p.ch.gold += gold;
    p.send({ t: 'toast', message: `Took out ${gold} gold. ${p.ch.bank} gold stays in the bank.` });
  },

  // ---- growth: stat points, class and path ----
  'stats.spend'(p, { alloc }) { C.spendPoints(p.ch, alloc); },
  'stats.reset'(p) {
    const used = C.resetPoints(p.ch);
    p.send({ t: 'toast', message: used === 'free' ? 'Your free reset is used. Place your points again.' : 'The draught unwinds you. Place your points again.' });
  },
  'class.choose'(p, { cls }) {
    C.chooseClass(p.ch, cls);
    this.systemChat(`${p.ch.name} has become a ${CLASSES[cls].name}.`);
  },
  'path.choose'(p, { path }) {
    C.choosePath(p.ch, path);
    this.systemChat(`${p.ch.name} now walks the ${CLASSES[p.ch.cls].paths[path].name} path as a ${C.title(p.ch)}.`);
  },

  'job.choose'(p, { job }) {
    C.chooseJob(p.ch, job);
    const J = Jobs.JOBS[job];
    this.systemChat(`${p.ch.name} has become ${/^[AEIOU]/.test(J.noun) ? 'an' : 'a'} ${J.noun}.`);
  },

  'shop.buy'(p, { item, qty, shop }) {
    // Odd Marten's stall is on every town's quick menu; any other shop needs you at its door
    const id = shop && SHOPS[shop] ? shop : 'trader';
    const inTown = !p.ch.pos || ['reedhaven', 'port_varrow'].includes(p.ch.pos.map);
    const here = id === 'trader' ? inTown : !!(p.atShop && p.atShop.id === id && p.ch.pos && p.atShop.map === p.ch.pos.map);
    if (!here) throw new C.GameError('Walk into that shop first.');
    if (!SHOPS[id].items.includes(item)) throw new C.GameError(`${SHOPS[id].name} doesn't sell that.`);
    qty = int(qty ?? 1, 1, 99, 'Amount');
    const cost = ITEMS[item].price * qty;
    if (p.ch.gold < cost) throw new C.GameError('Not enough gold.');
    if (!C.addItem(p.ch, item, qty)) throw new C.GameError('Your bag is full.');
    p.ch.gold -= cost;
    p.send({ t: 'toast', message: `Bought ${qty} × ${ITEMS[item].name}.` });
  },

  'shop.sell'(p, { item, qty }) {
    qty = int(qty ?? 1, 1, 999, 'Amount');
    if (!ITEMS[item]) throw new C.GameError('Unknown item.');
    if (ITEMS[item].unique) throw new C.GameError("A One of One can't be sold to the trader. Trade it to another player instead.");
    Clans.Clans.assertFree(p.ch, item, qty);
    C.removeItem(p.ch, item, qty);
    const gold = Math.max(1, Math.floor(ITEMS[item].price * SELL_RATE)) * qty;
    p.ch.gold += gold;
    p.send({ t: 'toast', message: `Sold for ${gold} gold.` });
  },

  // ---- inventory ----
  'inv.use'(p, { item }) {
    const it = ITEMS[item];
    if (it && it.type === 'scroll') {
      if (this.fighting(p)) throw new C.GameError('Read scrolls outside a fight.');
      let sc;
      try { sc = Scrolls.learn(p.ch, item); } catch (e) { if (e instanceof Scrolls.ScrollError) throw new C.GameError(e.message); throw e; }
      C.removeItem(p.ch, item, 1);
      p.send({ t: 'toast', message: `You learn a hidden recipe: ${sc.name.replace('Recipe Scroll: ', '')}.` });
      return;
    }
    if (it && it.energy) {
      if (this.fighting(p)) throw new C.GameError('Drink it after the fight.');
      let got;
      try { got = Energy.drink(p.ch, it.energy, this.now()); } catch (e) { if (e instanceof Energy.EnergyError) throw new C.GameError(e.message); throw e; }
      C.removeItem(p.ch, item, 1);
      p.send({ t: 'toast', message: `+${got} energy.` });
      return;
    }
    if (!it || it.type !== 'consumable' || it.tame || it.morsel || it.revive) throw new C.GameError("You can't use that right now.");
    if (this.fighting(p)) throw new C.GameError('Use items from the fight screen.');
    if (it.treat) throw new C.GameError('Feed it to a companion from the Hero page.');
    const s = C.stats(p.ch);
    C.removeItem(p.ch, item, 1);
    if (it.heal) p.ch.hp = Math.min(s.hp, p.ch.hp + it.heal);
    if (it.mana) p.ch.mp = Math.min(s.mp, p.ch.mp + it.mana);
    if (it.elixir) p.send({ t: 'toast', message: Brew.drinkElixir(p.ch, item, it) });
  },
  'inv.equip'(p, { item }) { C.equip(p.ch, item); },
  'inv.unequip'(p, { slot }) { C.unequip(p.ch, slot); },

  // ---- companions ----
  'pet.active'(p, { uid }) {
    if (uid !== null && !p.ch.pets.find(x => x.uid === uid)) throw new C.GameError('No such companion.');
    p.ch.activePet = uid;
  },
  'pet.release'(p, { uid }) {
    const promised = C.findPet(p.ch, uid);
    if (promised && promised.order) throw new C.GameError(`${promised.nickname} is promised to a breeding order. Cancel the order first.`);
    const inStable = (p.ch.stable || []).findIndex(x => x.uid === uid);
    if (inStable >= 0) {
      const [gone] = p.ch.stable.splice(inStable, 1);
      C.addItem(p.ch, 'wildessence', 1);
      p.send({ t: 'toast', message: `${gone.nickname} wanders back into the wild, leaving a Wild Essence.` });
      return;
    }
    const i = p.ch.pets.findIndex(x => x.uid === uid);
    if (i < 0) throw new C.GameError('No such companion.');
    const [pet] = p.ch.pets.splice(i, 1);
    if (p.ch.activePet === uid) p.ch.activePet = p.ch.pets[0]?.uid ?? null;
    C.addItem(p.ch, 'wildessence', 1);
    p.send({ t: 'toast', message: `${pet.nickname} wanders back into the wild, leaving a Wild Essence.` });
  },
  'pet.rename'(p, { uid, nickname }) {
    const pet = p.ch.pets.find(x => x.uid === uid);
    if (!pet) throw new C.GameError('No such companion.');
    nickname = String(nickname || '').trim();
    if (!/^[A-Za-z][A-Za-z ']{1,15}$/.test(nickname)) throw new C.GameError('Use 2 to 16 letters.');
    pet.nickname = nickname;
  },
  // ---- stable (a gold sink: 2 spaces to start, each extra one costs more) ----
  'stable.store'(p, { uid }) { const pet = C.stablePet(p.ch, uid); p.send({ t: 'toast', message: `${pet.nickname} settles into the stable.` }); },
  'stable.take'(p, { uid }) { const pet = C.unstablePet(p.ch, uid); p.send({ t: 'toast', message: `${pet.nickname} trots over to you.` }); },
  'stable.breed'(p, { a, b }) {
    const { fee, eggs, xp } = withEnergy(this, p, 'breed', () => C.breedPets(p.ch, a, b, this.now()));
    const hrs = Math.round((eggs[0].hatchAt - this.now()) / 360e3) / 10;
    const log = C.gainJobXp(p.ch, xp);
    p.send({ t: 'toast', message: `For ${fee} gold you settle them in the pen. ${eggs.length > 1 ? 'Twin eggs! They' : 'An egg'} will be ready in ${hrs} hours. +${xp} Breeder XP.` + (log.length ? ' ' + log.join(' ') : '') });
  },
  'stable.hatch'(p, { eid }) {
    const egg = (p.ch.eggs || []).find(e => e.eid === eid);
    let res;
    if (egg && egg.for) {
      if (!this.withCharByName(egg.for, owner => { res = C.hatchEgg(p.ch, eid, this.now(), owner); })) throw new C.GameError('That player is gone.');
      this.notify(egg.for, `${p.ch.name} hatched your egg: a ${res.pet.quality} ${res.pet.nickname} is waiting for you.`);
    } else res = C.hatchEgg(p.ch, eid, this.now());
    const { pet, where, xp } = res;
    const q = require('./data').TAME.qualities.find(x => x.id === pet.quality).name;
    const log = C.gainJobXp(p.ch, xp);
    p.send({ t: 'toast', message: `The egg cracks: a ${q} ${pet.nickname}!` + (res.owner ? ` It goes to ${res.owner}.` : where === 'stable' ? ' It waits in your stable.' : '') + ` +${xp} Breeder XP.` + (log.length ? ' ' + log.join(' ') : '') });
    if (pet.quality === 'mythic' || pet.quality === 'legendary') this.systemChat(`${p.ch.name} hatched a ${q} ${pet.nickname}${res.owner ? ` for ${res.owner}` : ''}!`);
  },
  'stable.buy'(p) { const cost = C.buyStableSlot(p.ch); p.send({ t: 'toast', message: `The stablehand builds another stall for ${cost} gold.` }); },
  'pet.feed'(p, { uid, item }) {
    const log = C.feedPet(p.ch, uid, item || 'beasttreat');
    p.send({ t: 'toast', message: log.join(' ') });
  },
  'pet.stance'(p, { uid, stance }) {
    const pet = p.ch.pets.find(x => x.uid === uid);
    if (!pet) throw new C.GameError('No such companion.');
    if (!require('./data').TAME.stances.includes(stance)) throw new C.GameError('Unknown stance.');
    pet.stance = stance;
  },

  // ---- combat ----
  // Hunting a zone. In a party, members on the same map who are free (and meet the
  // zone's level) join the same fight.
  'fight.start'(p, { zone }) {
    const crew = this.fightCrew(p, zone);
    const b = withEnergy(this, p, 'fight', () => crew.length > 1 ? Combat.startGroupBattle(crew.map(o => o.ch), zone, this.rng, { ai: true }) : Combat.startBattle(p.ch, zone, this.rng));
    for (const o of crew) if (o !== p) Energy.spend(o.ch, 'fight', this.now());
    for (const o of crew) { o.ch.zone = zone; this.pubs.leave(o); }
    this.joinBattle(crew, b);
    for (const o of crew) this.clans.onBattleStart(o);
    if (b.group) this.syncBattle(b, p);
  },
  'fight.act'(p, { action }) {
    if (!p.battle || Combat.doneFor(p.ch, p.battle)) throw new C.GameError("You're not in a fight.");
    const b = p.battle;
    const goldBefore = p.ch.gold;
    Combat.act(p.ch, b, action, this.rng);
    if (b.group) { this.syncBattle(b, p); return; }
    if (b.over) { p.fightSettled = b; this.fightOver(p, b, goldBefore); }
    if (b.over && b.result === 'defeat' && p.ch.pos) {
      this.toSpawn(p, p.ch.pos.map);
      p.send({ t: 'map.pos', x: p.ch.pos.x, y: p.ch.pos.y });
      this.mapBroadcast(p, { t: 'map.moved', player: this.mapPlayer(p) });
    }
    if (b.over && b.result === 'victory') {
      for (const f of b.defeated) if (f.boss) this.systemChat(`${p.ch.name} has defeated the ${MONSTERS[f.id] ? MONSTERS[f.id].name : f.name}!`);
    }
  },
  // ---- gathering (Mining, Fishing) ----
  'gather.start'(p, { zone, quick }) {
    try { p.gathering = withEnergy(this, p, 'gather', () => Gather.start(p.ch, zone, this.now(), this.rng, { quick: !!quick })); }
    catch (e) { if (e instanceof Gather.GatherError) throw new C.GameError(e.message); throw e; }
    const g = p.gathering;
    const { startedAt, spot, ...game } = g; // the client gets the whole game layout (cracks, fish waves, mark)
    p.send({ t: 'gather', game });
    return false;
  },
  'gather.finish'(p, msg) {
    const g = p.gathering;
    if (!g) throw new C.GameError('Start gathering first.');
    const now = this.now();
    if (now - g.startedAt < Gather.endMs(g, msg) - Gather.GATHER.earlyMs) throw new C.GameError('Not done yet.');
    p.gathering = null;
    const { bonus, report } = Gather.score(g, msg, now);
    const hit = report.hit;
    const res = Gather.roll(p.ch, g, bonus, this.rng);
    Gather.useSpot(p.ch, g, now);
    const got = [], lost = [];
    for (const [id, n] of Object.entries(res.items)) (C.addItem(p.ch, id, n) ? got : lost).push(`${n} × ${ITEMS[id].name}`);
    const log = C.gainJobXp(p.ch, res.xp);
    if (got.length) for (const line of Bounties.gathered(p.ch, g.kind, now)) log.push(line);
    let ambush = null;
    if (this.rng() < Gather.GATHER.ambush) {
      try { p.battle = Combat.startBattle(p.ch, g.zone, this.rng); p.ch.zone = g.zone; this.clans.onBattleStart(p); ambush = p.battle.foes.map(f => f.name).join(', '); } catch (e) { if (!(e instanceof C.GameError)) throw e; }
    }
    if (res.finds.length) this.systemChat(`${p.ch.name} found ${res.finds.join(' and ')} while ${g.kind === 'mining' ? 'mining' : 'fishing'} in ${ZONES[g.zone].name}!`);
    p.send({ t: 'gather.done', zone: g.zone, kind: g.kind, style: g.style, ...report, hit, got, lost, xp: Math.round(res.xp * Jobs.xpFactor(p.ch)), log, finds: res.finds, ambush });
  },

  // ---- brewing ----
  'brew.start'(p, { recipe }) {
    try { p.brewing = withEnergy(this, p, 'brew', () => Brew.start(p.ch, recipe, this.now(), this.rng)); }
    catch (e) { if (e instanceof Brew.BrewError) throw new C.GameError(e.message); throw e; }
    const g = p.brewing;
    p.send({ t: 'brew', game: { recipe: g.recipe, style: g.style, durationMs: g.durationMs, mark: g.mark } });
    return false;
  },
  'brew.finish'(p, { tap }) {
    const g = p.brewing;
    if (!g) throw new C.GameError('Start brewing first.');
    const now = this.now();
    if (now - g.startedAt < g.durationMs - Brew.BREW.earlyMs) throw new C.GameError('Not done yet.');
    p.brewing = null;
    const hit = Gather.hitMark(g, tap, now);
    let res;
    try { res = Brew.finish(p.ch, g, hit, C.removeItem); }
    catch (e) { if (e instanceof Brew.BrewError) throw new C.GameError(e.message); throw e; }
    const got = C.addItem(p.ch, res.item, res.qty);
    const log = C.gainJobXp(p.ch, res.xp);
    p.send({ t: 'brew.done', recipe: g.recipe, hit, item: res.item, qty: res.qty, kept: got, xp: Math.round(res.xp * Jobs.xpFactor(p.ch)), log });
  },

  'job.train'(p) {
    if (!p.ch.pos || !['reedhaven', 'port_varrow'].includes(p.ch.pos.map)) throw new C.GameError('Job trainers are in town.');
    let r;
    try { r = Jobs.train(p.ch); } catch (e) { if (e instanceof Jobs.JobError) throw new C.GameError(e.message); throw e; }
    p.send({ t: 'toast', message: [`Your trainer teaches you for ${r.fee} gold. You can level up to ${Jobs.trainCap(p.ch.job)} now.`, ...r.log].join(' ') });
  },
  'gem.mend'(p, { item }) {
    if (Object.values(p.ch.equipment).includes(item)) throw new C.GameError('Take the gear off first.');
    const next = smithCall(() => Smith.mendCrack(p.ch, item, ITEMS, C.addItem, C.removeItem));
    p.send({ t: 'gem.done', ok: true, item: next, def: defOf(next), message: `You polish out a crack: ${ITEMS[next].name}.`, log: [] });
  },
  // ---- Masterwork forging (step J8) ----
  'masterwork.forge'(p, { scroll, boss, gem }) {
    const now = this.now();
    const res = smithCall(() => MW.attempt(p.ch, scroll, boss, now, C.removeItem, this.rng, gem || null, id => Gear.isOneOfOneFree(id)));
    const log = C.gainJobXp(p.ch, res.xp);
    const R = MW.MW.ranks[res.rank];
    let message, item = null;
    if (res.ok && res.oneOfOne) {
      // the server-wide one-copy rule decides; awardOneOfOne announces it
      if (!this.awardOneOfOne(p.ch, res.item, 'forged')) throw new C.GameError('Someone claimed that One of One first.');
      item = res.item;
      message = `The forge roars. You made ${ITEMS[item].name}, a One of One.`;
    } else if (res.ok) {
      item = res.item;
      if (!C.addItem(p.ch, item, 1)) this.store.q.insertBox.run(p.ch.name, item, 1, null, 'Masterwork (your bag was full)', this.now());
      message = `Masterwork! You forged ${ITEMS[item].name}.`;
      this.systemChat(`${p.ch.name} forged a ${R.name} ${ITEMS[item].name} at the Masterwork forge!`);
    } else {
      message = { close: 'So close. The piece held its shape for a heartbeat, then split in the quench.',
        middling: 'It took shape, then cracked as it cooled.', far: 'The fire would not take it. The metal slumped and ran.' }[res.near]
        + ' The materials are spent, but you keep the scroll.';
    }
    p.send({ t: 'masterwork.done', ok: res.ok, rank: res.rank, near: res.near || null, item, def: item ? defOf(item) : null, message,
      xp: Math.round(res.xp * Jobs.xpFactor(p.ch)), log });
  },
  'masterwork.restore'(p, { item }) {
    const res = smithCall(() => MW.restore(p.ch, item, ITEMS, C.addItem, C.removeItem));
    const log = C.gainJobXp(p.ch, res.xp);
    this.systemChat(`${p.ch.name} restored ${ITEMS[res.item].name}. The One of One is whole again.`);
    p.send({ t: 'masterwork.done', ok: true, restored: true, item: res.item, def: defOf(res.item), message: `${ITEMS[res.item].name} is whole again, back at +0.`, xp: Math.round(res.xp * Jobs.xpFactor(p.ch)), log });
  },
  'forge.salvage'(p, { item }) {
    if (Object.values(p.ch.equipment).includes(item)) throw new C.GameError('Take the gear off first.');
    const name = ITEMS[item] ? ITEMS[item].name : 'that';
    const res = smithCall(() => MW.salvage(p.ch, item, ITEMS, C.addItem, C.removeItem));
    p.send({ t: 'toast', message: `You break down ${name} into ${res.qty} ${ITEMS[res.item].name}s.` });
  },
  // ---- smithing (step J5) ----
  'forge.start'(p, { recipe, catalyst }) {
    p.forging = withEnergy(this, p, 'forge', () => smithCall(() => Smith.startForge(p.ch, recipe, this.now(), this.rng, catalyst || null)));
    const g = p.forging;
    p.send({ t: 'forge', game: { recipe: g.recipe, style: g.style, durationMs: g.durationMs, mark: g.mark } });
    return false;
  },
  'forge.finish'(p, { tap }) {
    const g = takeSession(p, 'forging', this.now(), 'Start forging first.');
    const hit = Gather.hitMark(g, tap, this.now());
    const res = smithCall(() => Smith.finishForge(p.ch, g, hit, C.removeItem, this.rng));
    const kept = C.addItem(p.ch, res.item, 1);
    const log = C.gainJobXp(p.ch, res.xp);
    const it = ITEMS[res.item];
    if (it.rarity === 'notable') this.systemChat(`${p.ch.name} forged a Notable ${it.name}!`);
    p.send({ t: 'forge.done', recipe: g.recipe, hit, item: res.item, def: defOf(res.item), kept, xp: Math.round(res.xp * Jobs.xpFactor(p.ch)), log });
  },
  'refine.start'(p, { gem }) {
    p.refining = withEnergy(this, p, 'refine', () => smithCall(() => Smith.startRefine(p.ch, gem, this.now(), this.rng)));
    const g = p.refining;
    p.send({ t: 'refine', game: { gem: g.gem, grade: g.grade, style: g.style, durationMs: g.durationMs, mark: g.mark } });
    return false;
  },
  'refine.finish'(p, { tap }) {
    const g = takeSession(p, 'refining', this.now(), 'Start refining first.');
    const hit = Gather.hitMark(g, tap, this.now());
    const res = smithCall(() => Smith.finishRefine(p.ch, g, hit, C.addItem, C.removeItem, this.rng));
    const log = C.gainJobXp(p.ch, res.xp);
    if (hit && g.grade === Smith.GRADES.length - 1) this.systemChat(`${p.ch.name} refined a ${ITEMS[res.item].name}!`);
    p.send({ t: 'refine.done', gem: g.gem, hit, item: res.item, shards: res.shards || 0, xp: Math.round(res.xp * Jobs.xpFactor(p.ch)), log });
  },
  'gem.fuse'(p, { tier }) {
    const gem = smithCall(() => Smith.fuseShards(p.ch, tier, C.addItem, C.removeItem));
    p.send({ t: 'toast', message: `The shards fuse into a ${ITEMS[gem].name}.` });
  },
  'gem.set'(p, { item, gem, lens }) {
    if (Object.values(p.ch.equipment).includes(item)) throw new C.GameError('Take the gear off first.');
    const res = smithCall(() => Smith.setGem(p.ch, item, gem, ITEMS, C.addItem, C.removeItem, this.rng, { lens: !!lens }));
    const log = C.gainJobXp(p.ch, res.xp);
    const name = ITEMS[item].name;
    let message;
    if (res.ok) message = `The gem takes! ${ITEMS[res.item].name}.`;
    else if (res.shattered) message = `The ${name} cracks a third time and shatters. You keep ${res.fragments} Forge ${res.fragments === 1 ? 'Fragment' : 'Fragments'}.`;
    else if (res.broken) message = `The ${name} breaks. A One of One is never lost: it is now a broken relic.`;
    else message = `The gem shatters and the ${name} cracks (${res.cracks} of ${Smith.MAX_CRACKS}).`;
    if (res.ok && res.plus >= 7) this.systemChat(`${p.ch.name} set a gem: ${ITEMS[res.item].name}!`);
    p.send({ t: 'gem.done', ...res, def: res.item ? defOf(res.item) : null, message, log });
  },

  'fight.leave'(p) {
    if (this.fighting(p)) throw new C.GameError('Finish the fight or flee first.');
    p.battle = null;
  },

  // ---- trading post (jobs step J7): buy now, bids, paid listing time, 5% tax, a box ----
  'market.browse'(p) {
    this.sweepMarket();
    const me = p.ch.name.toLowerCase();
    const now = this.now();
    const bids = this.store.q.allBids.all();
    const byListing = {};
    for (const b of bids) (byListing[b.listing] = byListing[b.listing] || []).push(b);
    const rows = this.store.q.listings.all();
    const listings = rows.map(l => {
      const bs = (byListing[l.id] || []).sort((a, b) => b.amount - a.amount);
      const mine = l.seller.toLowerCase() === me;
      return {
        ...l, left: l.expires ? Math.max(0, l.expires - now) : null,
        topBid: bs.length ? bs[0].amount : 0, bidCount: bs.length,
        myBid: (bs.find(b => b.bidder.toLowerCase() === me) || {}).amount || 0,
        bids: mine ? bs.map(b => ({ id: b.id, bidder: b.bidder, amount: b.amount })) : undefined,
      };
    });
    // bids I hold on listings past the first 100 still show up
    const shown = new Set(rows.map(l => l.id));
    const myBids = this.store.q.bidsByBidder.all(p.ch.name).map(b => {
      const l = shown.has(b.listing) ? rows.find(r => r.id === b.listing) : this.store.q.listingById.get(b.listing);
      return l ? { id: b.id, amount: b.amount, listing: l.id, item: l.item, qty: l.qty, price: l.price, seller: l.seller, pet: l.pet } : null;
    }).filter(Boolean);
    const box = this.store.q.boxFor.all(p.ch.name).map(b => ({ id: b.id, item: b.item, qty: b.qty, pet: b.pet ? JSON.parse(b.pet).nickname : null, note: b.note }));
    const ids = [...listings.map(l => l.item), ...myBids.map(b => b.item), ...box.map(b => b.item)];
    const supply = this.store.q.supplyOrders.all().map(o => ({ ...o, left: o.want - o.filled, mine: o.owner.toLowerCase() === me }));
    p.send({ t: 'market', listings, myBids, box, supply, defs: defsFor(ids) });
    return false;
  },
  'market.list'(p, { item, qty, price, duration }) {
    if (!ITEMS[item]) throw new C.GameError('Unknown item.');
    if (ITEMS[item].clanBound) throw new C.GameError("Clan items can't be sold to other players.");
    qty = int(qty, 1, 999, 'Amount');
    Clans.Clans.assertFree(p.ch, item, qty);
    price = int(price, 1, 10_000_000, 'Price');
    const d = TRADING_POST.durations[duration] ? duration : '1d';
    const fee = listingFee(price, d);
    const maxListings = MAX_LISTINGS + this.clans.bonuses(p).listings;
    if (this.store.q.listingsBySeller.get(p.ch.name).n >= maxListings) throw new C.GameError(`You can have ${maxListings} listings at once.`);
    if ((p.ch.inventory[item] || 0) < qty) throw new C.GameError("You don't have that many.");
    if (p.ch.gold < fee) throw new C.GameError(`Listing for ${TRADING_POST.durations[d].label} costs ${fee} gold.`);
    C.removeItem(p.ch, item, qty);
    p.ch.gold -= fee;
    this.store.q.insertListing.run(p.ch.name, item, qty, price, this.now(), this.now() + TRADING_POST.durations[d].ms);
    p.send({ t: 'toast', message: `Listed at the trading post for ${TRADING_POST.durations[d].label}. You paid ${fee} gold.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.listPet'(p, { uid, price, duration }) {
    price = int(price, 1, 10_000_000, 'Price');
    const d = TRADING_POST.durations[duration] ? duration : '1d';
    const fee = listingFee(price, d);
    const maxListings = MAX_LISTINGS + this.clans.bonuses(p).listings;
    if (this.store.q.listingsBySeller.get(p.ch.name).n >= maxListings) throw new C.GameError(`You can have ${maxListings} listings at once.`);
    if (p.ch.gold < fee) throw new C.GameError(`Listing for ${TRADING_POST.durations[d].label} costs ${fee} gold.`);
    const pet = C.takePet(p.ch, uid);
    p.ch.gold -= fee;
    this.store.q.insertPetListing.run(p.ch.name, price, this.now(), JSON.stringify(pet), this.now() + TRADING_POST.durations[d].ms);
    p.send({ t: 'toast', message: `${pet.nickname} is listed at the trading post for ${TRADING_POST.durations[d].label}. You paid ${fee} gold.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.buy'(p, { id }) {
    const l = this.store.q.listingById.get(Number(id));
    if (!l || (l.expires && l.expires <= this.now())) throw new C.GameError('That listing is gone.');
    if (l.seller.toLowerCase() === p.ch.name.toLowerCase()) throw new C.GameError("That's your own listing.");
    this.noSelfDeal(p, l.seller);
    // a bid of your own on it comes back to you first
    const own = this.store.q.bidByBidder.get(l.id, p.ch.name);
    if (p.ch.gold + (own ? own.amount : 0) < l.price) throw new C.GameError('Not enough gold.');
    const pet = l.pet ? JSON.parse(l.pet) : null;
    if (pet && C.petRoom(p.ch) < 1) throw new C.GameError('No room: free a stable space first.');
    if (!pet && !p.ch.inventory[l.item] && Object.keys(p.ch.inventory).length >= 40) throw new C.GameError('Your bag is full.');
    const tax = saleTax(l.price);
    this.store.tx(() => {
      if (own) { this.store.q.deleteBid.run(own.id); p.ch.gold += own.amount; }
      this.closeListing(l, `${p.ch.name} bought it outright`);
      p.ch.gold -= l.price;
      if (pet) C.receivePet(p.ch, pet, 'm' + l.id + '_' + this.now().toString(36));
      else C.addItem(p.ch, l.item, l.qty);
      this.save(p);
      this.withCharByName(l.seller, s => { s.gold += l.price - tax; });
    });
    const what = pet ? pet.nickname : `${l.qty} × ${ITEMS[l.item].name}`;
    this.notify(l.seller, `${p.ch.name} bought your ${what} for ${l.price} gold. You get ${l.price - tax} after the ${tax} gold tax.`);
    p.send({ t: 'toast', message: pet ? `${pet.nickname} is yours. Bond starts over at 1.` : `Bought ${what}.` });
    HANDLERS['market.browse'].call(this, p);
  },
  // A bid holds the gold until the seller says yes or no, the bidder takes it back,
  // someone buys outright, or the listing runs out. One bid per player per listing: a new one replaces it.
  'market.bid'(p, { id, amount }) {
    const l = this.store.q.listingById.get(Number(id));
    if (!l || (l.expires && l.expires <= this.now())) throw new C.GameError('That listing is gone.');
    if (l.seller.toLowerCase() === p.ch.name.toLowerCase()) throw new C.GameError("You can't bid on your own listing.");
    this.noSelfDeal(p, l.seller);
    amount = int(amount, 1, 10_000_000, 'Your bid');
    if (amount >= l.price) throw new C.GameError(`That is the asking price or more: just buy it for ${l.price} gold.`);
    const old = this.store.q.bidByBidder.get(l.id, p.ch.name);
    if (old && amount <= old.amount) throw new C.GameError(`You already bid ${old.amount}. A new bid must be higher.`);
    if (!old && this.store.q.bidsByBidder.all(p.ch.name).length >= TRADING_POST.maxBids) throw new C.GameError(`You can hold ${TRADING_POST.maxBids} bids at once.`);
    const need = amount - (old ? old.amount : 0);
    if (p.ch.gold < need) throw new C.GameError('Not enough gold: a bid holds the gold until the seller answers.');
    this.store.tx(() => {
      if (old) this.store.q.deleteBid.run(old.id);
      p.ch.gold -= need;
      this.store.q.insertBid.run(l.id, p.ch.name, amount, this.now());
      this.save(p);
    });
    const what = l.pet ? JSON.parse(l.pet).nickname : `${l.qty} × ${ITEMS[l.item].name}`;
    this.notify(l.seller, `${p.ch.name} bids ${amount} gold on your ${what} (asking ${l.price}).`);
    p.send({ t: 'toast', message: `You bid ${amount} gold. It is held until the seller answers.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.bidCancel'(p, { id }) {
    const b = this.store.q.bidById.get(Number(id));
    if (!b || b.bidder.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('Not your bid.');
    this.store.tx(() => { this.store.q.deleteBid.run(b.id); p.ch.gold += b.amount; this.save(p); });
    p.send({ t: 'toast', message: `Bid taken back. ${b.amount} gold is yours again.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.bidAccept'(p, { id }) {
    const b = this.store.q.bidById.get(Number(id));
    const l = b && this.store.q.listingById.get(b.listing);
    if (!l || l.seller.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('That bid is gone.');
    const tax = saleTax(b.amount);
    const what = l.pet ? JSON.parse(l.pet).nickname : `${l.qty} × ${ITEMS[l.item].name}`;
    this.store.tx(() => {
      this.store.q.deleteBid.run(b.id); // the winner's gold is already held: it goes to the seller
      this.closeListing(l, 'the seller took another bid');
      this.store.q.insertBox.run(b.bidder, l.pet ? 'companion_new' : l.item, l.qty, l.pet || null, `Won from ${l.seller} for ${b.amount} gold`, this.now());
      p.ch.gold += b.amount - tax;
      this.save(p);
    });
    this.notify(b.bidder, `${p.ch.name} took your ${b.amount} gold bid for ${what}. It is in your trading post box.`);
    p.send({ t: 'toast', message: `Sold ${what} to ${b.bidder} for ${b.amount} gold. You get ${b.amount - tax} after the ${tax} gold tax.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.bidDeny'(p, { id }) {
    const b = this.store.q.bidById.get(Number(id));
    const l = b && this.store.q.listingById.get(b.listing);
    if (!l || l.seller.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('That bid is gone.');
    this.store.tx(() => { this.refundBid(b, `${p.ch.name} said no to your ${b.amount} gold bid.`); });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.cancel'(p, { id }) {
    const l = this.store.q.listingById.get(Number(id));
    if (!l || l.seller.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('Not your listing.');
    this.store.tx(() => {
      this.closeListing(l, 'the seller took it down');
      this.store.q.insertBox.run(l.seller, l.pet ? 'companion' : l.item, l.qty, l.pet || null, 'Taken down', this.now());
    });
    p.send({ t: 'toast', message: 'Taken down. It is in your trading post box; the listing fee is not refunded.' });
    HANDLERS['market.browse'].call(this, p);
  },
  // Supply orders (J9): a standing order to buy a gathered material (ore, gems, fish) at a set
  // price each. The gold for all of it is held; anyone holding the items can fill part or all,
  // is paid as they hand them over (5% tax), and the items go to the poster's box.
  'supply.post'(p, { item, qty, price }) {
    if (!/^(ore|gem|fish)_t\d$/.test(String(item)) || !ITEMS[item]) throw new C.GameError('Supply orders are for ore, gems and fish.');
    qty = int(qty, 1, 5000, 'Amount');
    price = int(price, 1, 100000, 'Price each');
    if (this.store.q.supplyByOwner.get(p.ch.name).n >= MAX_ORDERS) throw new C.GameError(`You can have ${MAX_ORDERS} supply orders at once.`);
    const total = qty * price;
    if (p.ch.gold < total) throw new C.GameError(`The order holds all the gold up front: ${total} gold.`);
    this.store.tx(() => { p.ch.gold -= total; this.store.q.insertSupply.run(p.ch.name, item, qty, price, this.now()); this.save(p); });
    p.send({ t: 'toast', message: `Supply order posted: ${qty} × ${ITEMS[item].name} at ${price} gold each. ${total} gold is held.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'supply.fill'(p, { id, qty }) {
    const o = this.store.q.supplyById.get(Number(id));
    if (!o) throw new C.GameError('That supply order is gone.');
    if (o.owner.toLowerCase() === p.ch.name.toLowerCase()) throw new C.GameError('That is your own order.');
    this.noSelfDeal(p, o.owner);
    const left = o.want - o.filled;
    qty = int(qty, 1, left, 'Amount');
    if ((p.ch.inventory[o.item] || 0) < qty) throw new C.GameError(`You don't have ${qty} × ${ITEMS[o.item].name}.`);
    const gross = qty * o.price, tax = saleTax(gross);
    this.store.tx(() => {
      C.removeItem(p.ch, o.item, qty);
      p.ch.gold += gross - tax;
      this.store.q.insertBox.run(o.owner, o.item, qty, null, `Supply order, from ${p.ch.name}`, this.now());
      if (qty === left) this.store.q.deleteSupply.run(o.id); else this.store.q.fillSupply.run(qty, o.id);
      this.save(p);
    });
    this.notify(o.owner, `${p.ch.name} filled ${qty} of your ${o.want} × ${ITEMS[o.item].name}${qty === left ? ' (order complete)' : ''}. They are in your trading post box.`);
    p.send({ t: 'toast', message: `Sold ${qty} × ${ITEMS[o.item].name} for ${gross - tax} gold (after the ${tax} gold tax).` });
    HANDLERS['market.browse'].call(this, p);
  },
  'supply.cancel'(p, { id }) {
    const o = this.store.q.supplyById.get(Number(id));
    if (!o || o.owner.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('Not your supply order.');
    const back = (o.want - o.filled) * o.price;
    this.store.tx(() => { this.store.q.deleteSupply.run(o.id); p.ch.gold += back; this.save(p); });
    p.send({ t: 'toast', message: `Supply order closed. ${back} gold is back.` });
    HANDLERS['market.browse'].call(this, p);
  },
  // Take things out of the trading post box: one entry, or all that fit.
  'box.claim'(p, { id }) {
    const rows = id === 'all' ? this.store.q.boxFor.all(p.ch.name) : [this.store.q.boxById.get(Number(id))];
    let got = 0, left = 0;
    this.store.tx(() => {
      for (const r of rows) {
        if (!r || r.owner.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('That is not in your box.');
        if (r.pet) {
          if (C.petRoom(p.ch) < 1) { left++; continue; }
          const pet = JSON.parse(r.pet);
          if (r.item === 'companion_new') C.receivePet(p.ch, pet, 'b' + r.id + '_' + this.now().toString(36));
          else { const where = C.roomForPet(p.ch); if (where === 'party') { p.ch.pets.push(pet); if (!p.ch.activePet) p.ch.activePet = pet.uid; } else p.ch.stable.push(pet); }
        } else if (!ITEMS[r.item] || !C.addItem(p.ch, r.item, r.qty)) { left++; continue; }
        this.store.q.deleteBox.run(r.id);
        got++;
      }
      this.save(p);
    });
    if (!got && left) throw new C.GameError('No room: your bag or stable is full.');
    p.send({ t: 'toast', message: `Took ${got} ${got === 1 ? 'thing' : 'things'} from your box.` + (left ? ` ${left} did not fit.` : '') });
    HANDLERS['market.browse'].call(this, p);
  },

  // ---- direct trades: companions, items and gold for companions, items and gold ----
  // An offer is checked when it's made and again when it's accepted; nothing is held aside in between.
  'trade.peek'(p, { name }) {
    let pets = null;
    const online = [...this.online.values()].find(o => o.ch && o.ch.name.toLowerCase() === String(name).toLowerCase());
    if (online) pets = [...online.ch.pets, ...online.ch.stable];
    else { const row = this.store.q.charByName.get(String(name)); if (row) { const ch = C.load(row.data); pets = [...ch.pets, ...ch.stable]; } }
    if (!pets) throw new C.GameError('No such player.');
    p.send({ t: 'tradePeek', name, pets: pets.filter(x => !x.bound).map(C.petSummary) });
    return false;
  },
  'trade.list'(p) {
    const rows = this.store.q.tradesFor.all(p.ch.name, p.ch.name).map(r => ({ ...r, give: JSON.parse(r.give), want: JSON.parse(r.want) }));
    p.send({ t: 'trades', trades: rows, defs: defsFor(rows.flatMap(r => [...Object.keys(r.give.items || {}), ...Object.keys(r.want.items || {})])) });
    return false;
  },
  'trade.offer'(p, { to, give, want }) {
    to = String(to || '');
    if (to.toLowerCase() === p.ch.name.toLowerCase()) throw new C.GameError("You can't trade with yourself.");
    if (!this.store.q.charByName.get(to)) throw new C.GameError('No such player.');
    this.noSelfDeal(p, to);
    if (this.store.q.tradesBySender.get(p.ch.name).n >= MAX_TRADES) throw new C.GameError(`You can have ${MAX_TRADES} offers out at once.`);
    give = cleanSide(give); want = cleanSide(want);
    if (!give.pets.length && !give.gold && !Object.keys(give.items).length) throw new C.GameError('Offer something.');
    if (!want.pets.length && !want.gold && !Object.keys(want.items).length) throw new C.GameError('Ask for something.');
    checkSide(p.ch, give, 'You');
    // readable names for the offer card (display only; the uids are what count)
    const info = pet => `${pet.nickname} (Lv ${pet.level} ${pet.quality} ${MONSTERS[pet.id] ? MONSTERS[pet.id].name : pet.id})`;
    const live = [...this.online.values()].find(o => o.ch && o.ch.name.toLowerCase() === to.toLowerCase());
    const theirs = live ? live.ch : C.load(this.store.q.charByName.get(to).data);
    for (const uid of want.pets) if (!C.findPet(theirs, uid)) throw new C.GameError(`${to} doesn't have that companion.`);
    give.petInfo = give.pets.map(uid => info(C.findPet(p.ch, uid)));
    want.petInfo = want.pets.map(uid => info(C.findPet(theirs, uid)));
    this.store.q.insertTrade.run(p.ch.name, to, JSON.stringify(give), JSON.stringify(want), this.now());
    this.notify(to, `${p.ch.name} sent you a trade offer.`);
    p.send({ t: 'toast', message: `Offer sent to ${to}.` });
    HANDLERS['trade.list'].call(this, p);
  },
  'trade.accept'(p, { id }) {
    const t = this.store.q.tradeById.get(Number(id));
    if (!t || t.recipient.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('That offer is gone.');
    this.noSelfDeal(p, t.sender);
    const give = JSON.parse(t.give), want = JSON.parse(t.want);
    checkSide(p.ch, want, 'You');
    const stamp = this.now().toString(36);
    this.store.tx(() => {
      const found = this.withCharByName(t.sender, s => {
        checkSide(s, give, t.sender);
        if (C.petRoom(p.ch) + want.pets.length < give.pets.length) throw new C.GameError('You need more stable room for this trade.');
        if (C.petRoom(s) + give.pets.length < want.pets.length) throw new C.GameError(`${t.sender} has no room for those companions.`);
        if (!bagFits(p.ch, give.items) || !bagFits(s, want.items)) throw new C.GameError('A bag is too full for this trade.');
        // take everything first, then hand it over, so room freed by one side counts
        const fromS = give.pets.map(uid => C.takePet(s, uid)), fromMe = want.pets.map(uid => C.takePet(p.ch, uid));
        fromS.forEach((pet, i) => C.receivePet(p.ch, pet, 't' + t.id + 'a' + stamp + i));
        fromMe.forEach((pet, i) => C.receivePet(s, pet, 't' + t.id + 'b' + stamp + i));
        moveGoods(s, p.ch, give); moveGoods(p.ch, s, want);
      });
      if (!found) throw new C.GameError('That player is gone.');
      this.store.q.deleteTrade.run(t.id);
      this.save(p);
    });
    this.notify(t.sender, `${p.ch.name} accepted your trade.`);
    p.send({ t: 'toast', message: 'Trade done. Companions you received start at bond 1.' });
    HANDLERS['trade.list'].call(this, p);
  },
  'trade.decline'(p, { id }) {
    const t = this.store.q.tradeById.get(Number(id));
    if (!t) throw new C.GameError('That offer is gone.');
    const me = p.ch.name.toLowerCase();
    if (t.recipient.toLowerCase() !== me && t.sender.toLowerCase() !== me) throw new C.GameError('Not your offer.');
    this.store.q.deleteTrade.run(t.id);
    if (t.recipient.toLowerCase() === me) this.notify(t.sender, `${p.ch.name} turned down your trade.`);
    HANDLERS['trade.list'].call(this, p);
  },

  // ---- breeding and hatching orders (step J4) ----
  // Only Breeders breed and hatch, so everyone else hires one. The owner posts an order with a
  // fee, to a named Breeder or to any Breeder. The fee (and, for a hatching order, the egg) is
  // held by the order; companions stay with the owner but are promised to it. When a Breeder
  // accepts, they pay the pen costs, get the fee, and the egg goes into their pen; the baby
  // goes to the owner when the Breeder hatches it.
  'order.list'(p) {
    const B = require('./breeder');
    const rows = this.store.q.ordersFor.all(p.ch.name, p.ch.name, p.ch.job ? p.ch.job.id : '-')
      .map(r => ({ id: r.id, kind: r.kind, job: r.job || 'breeder', owner: r.owner, worker: r.worker, fee: r.fee, created: r.created, info: JSON.parse(r.data).info }));
    p.send({ t: 'orders', orders: rows });
    return false;
  },
  'order.post'(p, { kind, a, b, eid, fee, worker, recipe, item, gem }) {
    const B = require('./breeder');
    const JOB_OF = { breed: 'breeder', hatch: 'breeder', gemset: 'smithing', restore: 'smithing', craft: Smith.RECIPES[recipe] ? 'smithing' : Brew.RECIPES[recipe] ? 'brewing' : null };
    const job = JOB_OF[kind];
    if (!job) throw new C.GameError(kind === 'craft' ? 'Unknown recipe.' : 'Unknown order.');
    const noun = Jobs.JOBS[job].noun;
    if (p.ch.job && p.ch.job.id === job) throw new C.GameError(`You are a ${noun}: do it yourself.`);
    if (this.store.q.ordersByOwner.get(p.ch.name).n >= MAX_ORDERS) throw new C.GameError(`You can have ${MAX_ORDERS} orders posted at once.`);
    fee = int(fee, 1, 1000000, 'The fee');
    worker = String(worker || '').trim();
    if (worker) {
      this.noSelfDeal(p, worker);
      const row = this.store.q.charByName.get(worker);
      const live = [...this.online.values()].find(o => o.ch && o.ch.name.toLowerCase() === worker.toLowerCase());
      const w = live ? live.ch : row && C.load(row.data);
      if (!w) throw new C.GameError('No such player.');
      if (!w.job || w.job.id !== job) throw new C.GameError(`${w.name} is not a ${noun}.`);
      worker = w.name;
    }
    if (p.ch.gold < fee) throw new C.GameError(`You need ${fee} gold for the fee.`);
    const mon = id => (MONSTERS[id] ? MONSTERS[id].name : id);
    const insert = data => Number(this.store.q.insertOrder.run(kind, p.ch.name, worker, fee, JSON.stringify(data), this.now(), job).lastInsertRowid);
    let data;
    if (kind === 'breed') {
      const [pa, pb] = C.breedPair(p.ch, a, b, this.now());
      data = { a, b, info: `Breed ${pa.nickname} and ${pb.nickname} (${mon(pa.id)}, ${pa.quality} and ${pb.quality})` };
      p.ch.gold -= fee;
      const id = insert(data);
      pa.order = id; pb.order = id;
    } else if (kind === 'hatch') {
      const i = (p.ch.eggs || []).findIndex(e => e.eid === eid);
      if (i < 0) throw new C.GameError('No such egg.');
      data = { egg: p.ch.eggs[i], info: `Hatch a ${mon(p.ch.eggs[i].id)} egg` };
      p.ch.eggs.splice(i, 1);
      p.ch.gold -= fee;
      insert(data);
    } else if (kind === 'craft') {
      // the customer hands over every material; they are held by the order
      const r = Smith.RECIPES[recipe] || Brew.RECIPES[recipe];
      for (const [id, n] of Object.entries(r.needs)) if ((p.ch.inventory[id] || 0) < n) throw new C.GameError('Bring all the materials: the order holds them for the crafter.');
      const makes = r.makes || Gear.gearId(r.tier, r.kind, 'common');
      data = { recipe, items: { ...r.needs }, info: `${job === 'smithing' ? 'Forge' : 'Brew'} ${ITEMS[makes].name.replace(/^Common /, '')} (needs ${Jobs.JOBS[job].name} level ${r.level})` };
      for (const [id, n] of Object.entries(r.needs)) C.removeItem(p.ch, id, n);
      p.ch.gold -= fee;
      insert(data);
    } else if (kind === 'gemset') {
      const it = ITEMS[item], gm = Smith.parseGem(gem);
      if (!it || !['weapon', 'armor', 'charm'].includes(it.type) || !it.stats) throw new C.GameError('Gems go into gear.');
      if ((it.plus || 0) >= 10) throw new C.GameError('That gear is at +10 already.');
      if (!(p.ch.inventory[item] > 0)) throw new C.GameError('Put the gear in your bag first.');
      if (!gm || !(p.ch.inventory[gem] > 0)) throw new C.GameError('You have no such gem.');
      data = { item, gem, info: `Set a ${ITEMS[gem].name} in ${it.name} (+${(it.plus || 0) + 1})` };
      C.removeItem(p.ch, item, 1); C.removeItem(p.ch, gem, 1);
      p.ch.gold -= fee;
      insert(data);
    }
    else if (kind === 'restore') {
      // the order holds the broken relic, the shards, the trophy and the restoring gold
      const it = ITEMS[item];
      if (!it || !it.broken || !(p.ch.inventory[item] > 0)) throw new C.GameError('Put the broken One of One in your bag first.');
      const boss = MW.OO_BOSS[Smith.parse(item).base.replace(/^oo_/, '')], R = MW.MW.restore;
      const items = { [item]: 1, [MW.shardId(boss)]: R.shards, [MW.trophyId(boss)]: R.trophies };
      for (const [id, n] of Object.entries(items)) if ((p.ch.inventory[id] || 0) < n) throw new C.GameError(`Bring ${R.shards} ${MONSTERS[boss] ? MONSTERS[boss].name : boss} shards and its trophy.`);
      if (p.ch.gold < fee + R.gold) throw new C.GameError(`You need ${R.gold} gold for the restoring plus the fee.`);
      data = { item, items, cost: R.gold, info: `Restore ${it.name} (needs Smithing level 100)` };
      for (const [id, n] of Object.entries(items)) C.removeItem(p.ch, id, n);
      p.ch.gold -= fee + R.gold;
      insert(data);
    }
    if (worker) this.notify(worker, `${p.ch.name} posted an order for you: ${data.info} for ${fee} gold.`);
    p.send({ t: 'toast', message: `Order posted. ${fee} gold is held until a ${noun} takes it.` });
    HANDLERS['order.list'].call(this, p);
  },
  'order.accept'(p, { id }) {
    const B = require('./breeder');
    const o = this.store.q.orderById.get(Number(id));
    if (!o) throw new C.GameError('That order is gone.');
    const job = o.job || 'breeder', noun = Jobs.JOBS[job].noun;
    if (!p.ch.job || p.ch.job.id !== job) throw new C.GameError(`Only a ${noun} can take that order.`);
    if (o.worker && o.worker.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError(`That order is for another ${noun}.`);
    if (o.owner.toLowerCase() === p.ch.name.toLowerCase()) throw new C.GameError('That is your own order.');
    this.noSelfDeal(p, o.owner);
    const data = JSON.parse(o.data);
    let msg, xp = 0, ownerMsg;
    this.store.tx(() => {
      if (o.kind === 'breed') {
        const found = this.withCharByName(o.owner, owner => {
          const r = C.breedPets(p.ch, data.a, data.b, this.now(), Math.random, owner, o.id);
          xp = r.xp;
          msg = `${r.eggs.length > 1 ? 'Twin eggs are' : 'An egg is'} in your pen for ${o.owner}.`;
        });
        if (!found) throw new C.GameError('That player is gone.');
        ownerMsg = `${p.ch.name} took your order: ${data.info}. The baby comes to you when it hatches.`;
      } else if (o.kind === 'hatch') {
        const pens = B.BREEDER.pens(p.ch.job.level);
        if (p.ch.eggs.length >= pens) throw new C.GameError('Your pens are full. Hatch an egg first.');
        p.ch.eggs.push({ ...data.egg, for: o.owner });
        msg = `${o.owner}'s egg is in your pen.`;
        ownerMsg = `${p.ch.name} took your order: ${data.info}. The baby comes to you when it hatches.`;
      } else {
        // The crafter works on the customer's held materials (never their own bag). They pay
        // any station or setting fee; what comes out goes to the customer's trading post box.
        const v = Object.assign({}, p.ch, { inventory: o.kind === 'gemset' ? { [data.item]: 1, [data.gem]: 1 } : { ...data.items } });
        Fees.setFeeCut(v, this.clans.bonuses(p).workshop); // the crafter pays the station fee
        if (o.kind === 'restore') v.gold = data.cost; // the customer paid for the restoring
        const out = [];
        if (o.kind === 'restore') {
          const r = smithCall(() => MW.restore(v, data.item, ITEMS, C.addItem, C.removeItem));
          out.push([r.item, 1]); xp = r.xp;
          this.systemChat(`${p.ch.name} restored ${ITEMS[r.item].name} for ${o.owner}. The One of One is whole again.`);
        } else if (o.kind === 'craft') {
          const isSmith = !!Smith.RECIPES[data.recipe];
          if (isSmith) {
            const g = smithCall(() => Smith.startForge(v, data.recipe, this.now(), this.rng));
            const r = smithCall(() => Smith.finishForge(v, g, false, C.removeItem, this.rng));
            out.push([r.item, 1]); xp = r.xp;
          } else {
            let g;
            try { g = Brew.start(v, data.recipe, this.now(), this.rng); } catch (e) { if (e instanceof Brew.BrewError) throw new C.GameError(e.message); throw e; }
            const r = Brew.finish(v, g, false, C.removeItem);
            out.push([r.item, r.qty]); xp = r.xp;
          }
        } else {
          const r = smithCall(() => Smith.setGem(v, data.item, data.gem, ITEMS, C.addItem, C.removeItem, this.rng));
          for (const [iid, n] of Object.entries(v.inventory)) if (n > 0) out.push([iid, n]);
          xp = r.xp;
          ownerMsg = `${p.ch.name} worked your order: ${r.ok ? `the gem took, ${ITEMS[r.item].name}` : r.shattered ? `the gear shattered into ${r.fragments} Forge Fragments` : r.broken ? 'your One of One broke into a relic' : `the gem failed and the gear cracked (${r.cracks} of ${Smith.MAX_CRACKS})`}. It is in your trading post box.`;
          msg = r.ok ? `The gem takes: ${ITEMS[r.item].name}.` : 'The gem fails.';
        }
        if (o.kind !== 'restore') p.ch.gold = v.gold; // fees the crafter paid
        for (const [iid, n] of out) this.store.q.insertBox.run(o.owner, iid, n, null, `From ${p.ch.name}'s order`, this.now());
        msg = msg || `Made ${out.map(([iid, n]) => `${n} × ${ITEMS[iid].name}`).join(', ')} for ${o.owner}.`;
        ownerMsg = ownerMsg || `${p.ch.name} finished your order: ${out.map(([iid, n]) => `${n} × ${ITEMS[iid].name}`).join(', ')}. It is in your trading post box.`;
      }
      p.ch.gold += o.fee;
      this.store.q.deleteOrder.run(o.id);
      this.save(p);
    });
    const log = xp ? C.gainJobXp(p.ch, xp) : [];
    this.notify(o.owner, ownerMsg);
    p.send({ t: 'toast', message: `${msg} You earned ${o.fee} gold.` + (xp ? ` +${Math.round(xp * Jobs.xpFactor(p.ch))} ${Jobs.JOBS[job].name} XP.` : '') + (log.length ? ' ' + log.join(' ') : '') });
    HANDLERS['order.list'].call(this, p);
  },
  'order.cancel'(p, { id }) {
    const o = this.store.q.orderById.get(Number(id));
    if (!o) throw new C.GameError('That order is gone.');
    const me = p.ch.name.toLowerCase();
    if (o.owner.toLowerCase() !== me && o.worker.toLowerCase() !== me) throw new C.GameError('Not your order.');
    const data = JSON.parse(o.data);
    this.store.tx(() => {
      const found = this.withCharByName(o.owner, owner => {
        owner.gold += o.fee + (data.cost || 0);
        if (o.kind === 'breed') for (const uid of [data.a, data.b]) { const pet = C.findPet(owner, uid); if (pet && pet.order === o.id) delete pet.order; }
        else if (o.kind === 'hatch') owner.eggs.push(data.egg);
      });
      if (!found) throw new C.GameError('That player is gone.');
      // held materials, gear and gems go back through the trading post box
      const held = o.kind === 'craft' || o.kind === 'restore' ? Object.entries(data.items) : o.kind === 'gemset' ? [[data.item, 1], [data.gem, 1]] : [];
      for (const [iid, n] of held) this.store.q.insertBox.run(o.owner, iid, n, null, 'Returned from a cancelled order', this.now());
      this.store.q.deleteOrder.run(o.id);
    });
    const back = ['craft', 'gemset', 'restore'].includes(o.kind) ? ' Your gold is back, and your items are in your trading post box.' : ' Your gold is back.';
    if (o.owner.toLowerCase() !== me) this.notify(o.owner, `${p.ch.name} turned down your order.${back}`);
    else p.send({ t: 'toast', message: `Order cancelled.${back}` });
    HANDLERS['order.list'].call(this, p);
  },

  // ---- clans: see clans.js ----
  ...Clans.HANDLERS,

  // ---- quests (quests.js) ----
  // Talking to an NPC on the map: finishes "talk to" steps and deliveries, then shows what
  // they have for you: quests to take, quests to hand in, and quests still in progress.
  'npc.talk'(p, { key }) {
    const npc = this.npcNear(p, String(key || ''));
    const lines = this.quests.talk(p.ch, npc.key);
    this.sendDialog(p, npc, lines);
  },
  'quest.accept'(p, { id }) {
    const q = this.quests.get(String(id || ''));
    if (!q) throw new C.GameError('No such quest.');
    const npc = this.npcNear(p, q.giver, `Talk to ${this.npcName(q.giver)} to take this quest.`);
    questCall(() => this.quests.accept(p.ch, String(id), { tester: this.staff.devKitFor(p), now: this.now() }));
    const lines = this.quests.talk(p.ch, npc.key); // a first step that is "talk to the giver" is done at once
    const said = q.dialog.accept ? [{ quest: q.name, text: q.dialog.accept }] : [];
    p.send({ t: 'toast', message: `New quest: ${q.name}${q.startItems.length ? ` (you got ${q.startItems.map(r => `${r.qty} × ${ITEMS[r.item].name}`).join(', ')})` : ''}` });
    this.sendDialog(p, npc, [...said, ...lines]);
  },
  'quest.finish'(p, { id, choice }) {
    const q = this.quests.get(String(id || ''));
    if (!q) throw new C.GameError('No such quest.');
    const npc = this.npcNear(p, q.turnIn || q.giver, `Hand this quest in to ${this.npcName(q.turnIn || q.giver)}.`);
    const { lines } = questCall(() => this.quests.finish(p.ch, String(id), choice, this.now()));
    for (const l of lines) p.send({ t: 'toast', message: l });
    this.sendDialog(p, npc, q.dialog.done ? [{ quest: q.name, text: q.dialog.done, done: true }] : []);
  },
  // ---- bounties (bounties.js): optional, random, small rewards ----
  'bounty.take'(p, { id }) { p.send({ t: 'toast', message: Bounties.take(p.ch, id, this.now()) }); },
  'bounty.drop'(p, { id }) { Bounties.drop(p.ch, id, this.now()); },
  'bounty.claim'(p, { id }) {
    const lines = Bounties.claim(p.ch, id, this.now());
    p.send({ t: 'toast', message: lines.join(' ') });
  },
  'quest.abandon'(p, { id }) {
    questCall(() => this.quests.abandon(p.ch, String(id || '')));
    p.send({ t: 'toast', message: 'Quest dropped. You can take it again from the same person.' });
  },
};

function questCall(fn) {
  try { return fn(); } catch (e) { if (e instanceof Quests.QuestError) throw new C.GameError(e.message); throw e; }
}

World.prototype.questMarks = function (p) {
  return this.quests.marks(p.ch, p.ch.pos.map, { tester: this.staff.devKitFor(p), now: this.now() });
};
World.prototype.npcName = function (key) {
  const n = this.quests.directory().npcs.get(key);
  return n ? n.name : 'them';
};
// The NPC with this key, if the player stands close enough to talk to them.
World.prototype.npcNear = function (p, key, farText) {
  const n = this.quests.directory().npcs.get(key);
  const pos = p.ch.pos;
  const far = !n || !pos || n.map !== pos.map || Math.max(Math.abs(n.x - pos.x), Math.abs(n.y - pos.y)) > Quests.TALK_RANGE;
  if (far) throw new C.GameError(farText || 'Walk up to them first.');
  return n;
};
World.prototype.sendDialog = function (p, npc, lines = []) {
  const Q = this.quests, ch = p.ch, tester = this.staff.devKitFor(p), now = this.now();
  const log = ch.quests || { active: {} };
  const offers = [], ready = [], working = [], later = [];
  for (const e of Q.list()) {
    if (e.giver === npc.key && !(log.active || {})[e.id]) {
      const why = Q.blocker(ch, e.id, { tester, now });
      if (!why) offers.push({ ...Q.card(ch, e.id), say: e.dialog.offer });
      else if (Q.visible(e, tester) && (tester || /level \d+\.$/.test(why)) && !/already done/.test(why)) later.push({ id: e.id, name: e.name, why, draft: e.status === 'draft' });
    }
    if ((log.active || {})[e.id] && (e.turnIn || e.giver) === npc.key) {
      const c = Q.card(ch, e.id, { withProgress: true });
      if (c.ready) ready.push({ ...c, say: e.dialog.done });
      else working.push({ ...c, say: e.dialog.progress });
    }
  }
  p.send({ t: 'npc.dialog', npc: { key: npc.key, name: npc.name, sprite: npc.sprite, dialog: npc.dialog }, lines, offers, ready, working, later, tester });
};

// One player's end of a fight (solo or group): clan bonuses and Merit, and
// announcing hidden recipe scrolls nobody has found before.
World.prototype.applyFeeCut = function (p) {
  Fees.setFeeCut(p.ch, this.clans.bonuses(p).workshop);
};

World.prototype.fightOver = function (p, b, goldBefore) {
  if (Combat.leftFight(p.ch, b)) return; // fled a group fight: no rewards
  const u = b.group ? b.allies.find(x => x.kind === 'player' && x.name === p.ch.name) : null;
  const say = b.group ? line => { b.notes = b.notes || {}; (b.notes[p.ch.name] = b.notes[p.ch.name] || []).push(line); } : null;
  this.clans.onBattleEnd(p, goldBefore, { say, xpShare: u && u.xpShare != null ? u.xpShare : 1 });
  if (b.result !== 'victory') return;
  const questNews = [...this.quests.victory(p.ch, b.defeated, this.rng), ...Bounties.victory(p.ch, b.defeated, this.now())];
  if (questNews.length) { if (say) questNews.forEach(say); p.send({ t: 'toast', message: questNews.join(' ') }); }
  for (const id of (u ? u.loot : b.loot) || []) {
    const sc = Scrolls.ITEMS[id];
    if (sc && this.store.q.discover.run(sc.recipe, p.ch.name, this.now()).changes) {
      this.systemChat(`${p.ch.name} found a hidden recipe no one has seen before: ${sc.name.replace('Recipe Scroll: ', '')}!`);
      this.broadcastContent();
    }
  }
};

World.prototype.chatHistory = function (channel) {
  return this.store.q.recentChat.all(channel, CHAT_HISTORY).reverse();
};
World.prototype.systemChat = function (text) {
  const t = this.now();
  this.store.q.insertChat.run(t, 'global', '*', text, null);
  this.broadcast({ t: 'chat', channel: 'global', message: { ts: t, name: '*', text } });
};
World.prototype.clanSystem = function (clanId, text) {
  const t = this.now();
  const ch = `clan:${clanId}`;
  this.store.q.insertChat.run(t, ch, '*', text, null);
  this.broadcast({ t: 'chat', channel: ch, message: { ts: t, name: '*', text } }, o => o.clanId === clanId);
  for (const o of this.online.values()) if (o.clanId === clanId) this.sendState(o);
};
// Everyone online gets fresh content (a hidden recipe was found, so it shows in lists).
World.prototype.broadcastContent = function () {
  const content = this.staticContent();
  for (const p of this.online.values()) if (p.ch) p.send({ t: 'content', content });
};

World.prototype.notify = function (name, message) {
  for (const p of this.online.values()) if (p.ch && p.ch.name.toLowerCase() === name.toLowerCase()) p.send({ t: 'toast', message });
};

// Parties and group battles (party.js)
Object.assign(World.prototype, Party.methods);
Object.assign(HANDLERS, Party.handlers);

module.exports = { World };
