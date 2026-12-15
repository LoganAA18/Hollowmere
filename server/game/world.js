// The game world: holds online players, handles every client message, and
// persists characters. Network-agnostic so it can be tested directly.
const { RACES, CLASSES, ITEMS, ZONES, SHOP, SELL_RATE, TOWN, MONSTERS, STAT_RULES, PROMOTIONS, CLASS_LEVEL, PATH_LEVEL, DEFEAT, RESET_ITEM, SKILLS, EFFECTS, RACE_KITS } = require('./data');
const C = require('./character');
const Combat = require('./combat');
const Gear = require('./gear');

const CHAT_MAX = 200;
const CHAT_HISTORY = 40;
const CHAT_COOLDOWN_MS = 800;
const CLAN_COST = 100;
const MAX_LISTINGS = 10;

class World {
  constructor(store, { rng = Math.random, now = Date.now } = {}) {
    this.store = store;
    // One of One items: only one copy ever, recorded in the database
    if (store.q.uniqueOwner) Gear.setRegistry({
      isClaimed: id => !!store.q.uniqueOwner.get(id),
      claim: (id, owner) => store.q.claimUnique.run(id, owner, this.now ? this.now() : Date.now()).changes === 1,
    });
    this.rng = rng;
    this.now = now;
    this.online = new Map(); // userId -> { userId, ch, clanId, send, battle, lastChat }
  }

  // ---- connection lifecycle ----
  connect(userId, send) {
    const old = this.online.get(userId);
    if (old) { old.send({ t: 'kicked', reason: 'You signed in somewhere else.' }); old.close && old.close(); }
    const row = this.store.q.charByUser.get(userId);
    const p = { userId, send, ch: null, clanId: null, battle: null, lastChat: 0 };
    if (row) { p.ch = C.load(row.data); p.clanId = row.clan_id; }
    this.online.set(userId, p);
    this.sendState(p);
    if (p.ch) this.broadcastOnline();
    return p;
  }

  disconnect(userId, send) {
    const p = this.online.get(userId);
    if (!p || p.send !== send) return;
    if (p.battle) p.battle = null; // walking away from a fight just ends it
    this.save(p);
    this.online.delete(userId);
    if (p.ch) this.broadcastOnline();
  }

  // Save everyone and stop writing (used on shutdown).
  shutdown() {
    for (const p of this.online.values()) this.save(p);
    this.closed = true;
  }

  // ---- outbound ----
  sendState(p) {
    p.send({
      t: 'state',
      me: p.ch ? C.selfView(p.ch) : null,
      clan: p.clanId ? this.clanInfo(p.clanId) : null,
      battle: p.ch ? Combat.view(p.ch, p.battle) : null,
      content: p.ch ? null : this.creationContent(),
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
      sellRate: SELL_RATE,
      monsters: Object.fromEntries(Object.entries(MONSTERS).map(([id, m]) => [id, { name: m.name, level: m.level }])),
      classes: Object.entries(CLASSES).map(([id, c]) => ({ id, name: c.name, blurb: c.blurb, focus: c.focus,
        paths: Object.entries(c.paths).map(([pid, pt]) => ({ id: pid, name: pt.name, blurb: pt.blurb, focus: pt.focus, forms: pt.forms, raceForms: pt.raceForms || {} })) })),
      effects: EFFECTS,
      rules: { stats: STAT_RULES, promotions: PROMOTIONS, classLevel: CLASS_LEVEL, pathLevel: PATH_LEVEL, defeat: DEFEAT, resetItem: RESET_ITEM },
      clanCost: CLAN_COST,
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

  clanInfo(id) {
    const c = this.store.q.clanById.get(id);
    if (!c) return null;
    return { id: c.id, name: c.name, tag: c.tag, leader: c.leader, members: this.store.q.clanMembers.all(id).map(r => r.name) };
  }

  // Run fn against a character by name, whether they are online or not.
  withCharByName(name, fn) {
    for (const p of this.online.values()) {
      if (p.ch && p.ch.name.toLowerCase() === name.toLowerCase()) { fn(p.ch); this.save(p); this.sendState(p); return true; }
    }
    const row = this.store.q.charByName.get(name);
    if (!row) return false;
    const ch = C.load(row.data);
    fn(ch);
    this.store.q.saveChar.run(JSON.stringify(ch), row.clan_id ?? null, this.now(), row.user_id);
    return true;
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
      if (p.battle && !p.battle.over && BLOCKED_IN_BATTLE.has(msg.t)) throw new C.GameError("You're in a fight!");
      const reply = fn.call(this, p, msg);
      this.save(p);
      if (reply !== false) this.sendState(p);
    } catch (e) {
      if (e instanceof C.GameError) p.send({ t: 'error', message: e.message, ref: msg && msg.t });
      else { console.error(e); p.send({ t: 'error', message: 'Something went wrong.', ref: msg && msg.t }); }
    }
  }
}

const BLOCKED_IN_BATTLE = new Set(['fight.start', 'town.rest', 'stats.spend', 'stats.reset', 'class.choose', 'path.choose', 'shop.buy', 'shop.sell', 'inv.equip', 'inv.unequip',
  'pet.active', 'pet.release', 'market.list', 'market.buy', 'market.cancel']);

function int(v, min, max, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new C.GameError(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}

const HANDLERS = {
  content(p) { p.send({ t: 'content', content: this.staticContent() }); return false; },

  'char.create'(p, { name, race }) {
    if (p.ch) throw new C.GameError('You already have a character.');
    const ch = C.createCharacter(String(name || '').trim(), race);
    if (this.store.q.charByName.get(ch.name)) throw new C.GameError('That name is taken.');
    this.store.q.insertChar.run(p.userId, ch.name, JSON.stringify(ch), this.now());
    p.ch = ch;
    p.send({ t: 'content', content: this.staticContent() });
    p.send({ t: 'chat.history', channel: 'global', messages: this.chatHistory('global') });
    this.broadcastOnline();
    this.systemChat(`${ch.name} the ${RACES[race].name} has arrived in ${TOWN.name}.`);
  },

  hello(p) {
    p.send({ t: 'content', content: this.staticContent() });
    p.send({ t: 'chat.history', channel: 'global', messages: this.chatHistory('global') });
    if (p.clanId) p.send({ t: 'chat.history', channel: `clan:${p.clanId}`, messages: this.chatHistory(`clan:${p.clanId}`) });
    p.send({ t: 'online', players: this.onlineList() });
    return false;
  },

  // ---- chat ----
  'chat.send'(p, { channel, text }) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
    if (!text) return false;
    const t = this.now();
    if (t - p.lastChat < CHAT_COOLDOWN_MS) throw new C.GameError('Slow down a little.');
    p.lastChat = t;
    let ch = 'global';
    if (channel === 'clan') {
      if (!p.clanId) throw new C.GameError("You're not in a clan.");
      ch = `clan:${p.clanId}`;
    }
    this.store.q.insertChat.run(t, ch, p.ch.name, text);
    const msg = { t: 'chat', channel: ch, message: { ts: t, name: p.ch.name, text } };
    if (ch === 'global') this.broadcast(msg);
    else this.broadcast(msg, o => o.clanId === p.clanId);
    return false;
  },

  // ---- town ----
  'town.rest'(p) {
    const cost = 2 * p.ch.level;
    const s = C.stats(p.ch);
    if (p.ch.hp === s.hp && p.ch.mp === s.mp) throw new C.GameError("You're already fully rested.");
    if (p.ch.hp > 0 && p.ch.gold < cost) throw new C.GameError(`A bed costs ${cost} gold.`);
    if (p.ch.hp > 0) p.ch.gold -= cost; // knocked-out players get patched up for free
    C.rest(p.ch);
    p.ch.restSpot = 'reedhaven_inn';
    p.send({ t: 'toast', message: 'You wake refreshed.' });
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

  'shop.buy'(p, { item, qty }) {
    if (!SHOP.includes(item)) throw new C.GameError("The trader doesn't sell that.");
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
    C.removeItem(p.ch, item, qty);
    const gold = Math.max(1, Math.floor(ITEMS[item].price * SELL_RATE)) * qty;
    p.ch.gold += gold;
    p.send({ t: 'toast', message: `Sold for ${gold} gold.` });
  },

  // ---- inventory ----
  'inv.use'(p, { item }) {
    const it = ITEMS[item];
    if (!it || it.type !== 'consumable' || it.tame) throw new C.GameError("You can't use that right now.");
    if (p.battle && !p.battle.over) throw new C.GameError('Use items from the fight screen.');
    const s = C.stats(p.ch);
    C.removeItem(p.ch, item, 1);
    if (it.heal) p.ch.hp = Math.min(s.hp, p.ch.hp + it.heal);
    if (it.mana) p.ch.mp = Math.min(s.mp, p.ch.mp + it.mana);
  },
  'inv.equip'(p, { item }) { C.equip(p.ch, item); },
  'inv.unequip'(p, { slot }) { C.unequip(p.ch, slot); },

  // ---- companions ----
  'pet.active'(p, { uid }) {
    if (uid !== null && !p.ch.pets.find(x => x.uid === uid)) throw new C.GameError('No such companion.');
    p.ch.activePet = uid;
  },
  'pet.release'(p, { uid }) {
    const i = p.ch.pets.findIndex(x => x.uid === uid);
    if (i < 0) throw new C.GameError('No such companion.');
    const [pet] = p.ch.pets.splice(i, 1);
    if (p.ch.activePet === uid) p.ch.activePet = p.ch.pets[0]?.uid ?? null;
    p.send({ t: 'toast', message: `${pet.nickname} wanders back into the wild.` });
  },
  'pet.rename'(p, { uid, nickname }) {
    const pet = p.ch.pets.find(x => x.uid === uid);
    if (!pet) throw new C.GameError('No such companion.');
    nickname = String(nickname || '').trim();
    if (!/^[A-Za-z][A-Za-z ']{1,15}$/.test(nickname)) throw new C.GameError('Use 2 to 16 letters.');
    pet.nickname = nickname;
  },

  // ---- combat ----
  'fight.start'(p, { zone }) {
    p.battle = Combat.startBattle(p.ch, zone, this.rng);
    p.ch.zone = zone;
  },
  'fight.act'(p, { action }) {
    if (!p.battle || p.battle.over) throw new C.GameError("You're not in a fight.");
    Combat.act(p.ch, p.battle, action, this.rng);
    if (p.battle.over && p.battle.result === 'victory') {
      for (const f of p.battle.defeated) if (f.boss) this.systemChat(`${p.ch.name} has defeated the ${MONSTERS[f.id] ? MONSTERS[f.id].name : f.name}!`);
    }
  },
  'fight.leave'(p) {
    if (p.battle && !p.battle.over) throw new C.GameError('Finish the fight or flee first.');
    p.battle = null;
  },

  // ---- player market ----
  'market.browse'(p) {
    p.send({ t: 'market', listings: this.store.q.listings.all() });
    return false;
  },
  'market.list'(p, { item, qty, price }) {
    if (!ITEMS[item]) throw new C.GameError('Unknown item.');
    qty = int(qty, 1, 999, 'Amount');
    price = int(price, 1, 1_000_000, 'Price');
    if (this.store.q.listingsBySeller.get(p.ch.name).n >= MAX_LISTINGS) throw new C.GameError(`You can have ${MAX_LISTINGS} listings at once.`);
    C.removeItem(p.ch, item, qty);
    this.store.q.insertListing.run(p.ch.name, item, qty, price, this.now());
    p.send({ t: 'toast', message: 'Listed on the market board.' });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.buy'(p, { id }) {
    const l = this.store.q.listingById.get(Number(id));
    if (!l) throw new C.GameError('That listing is gone.');
    if (l.seller.toLowerCase() === p.ch.name.toLowerCase()) throw new C.GameError("That's your own listing.");
    if (p.ch.gold < l.price) throw new C.GameError('Not enough gold.');
    if (!p.ch.inventory[l.item] && Object.keys(p.ch.inventory).length >= 40) throw new C.GameError('Your bag is full.');
    this.store.tx(() => {
      this.store.q.deleteListing.run(l.id);
      p.ch.gold -= l.price;
      C.addItem(p.ch, l.item, l.qty);
      this.save(p);
      this.withCharByName(l.seller, s => { s.gold += l.price; });
    });
    this.notify(l.seller, `${p.ch.name} bought your ${l.qty} × ${ITEMS[l.item].name} for ${l.price} gold.`);
    p.send({ t: 'toast', message: `Bought ${l.qty} × ${ITEMS[l.item].name}.` });
    HANDLERS['market.browse'].call(this, p);
  },
  'market.cancel'(p, { id }) {
    const l = this.store.q.listingById.get(Number(id));
    if (!l || l.seller.toLowerCase() !== p.ch.name.toLowerCase()) throw new C.GameError('Not your listing.');
    if (!C.addItem(p.ch, l.item, l.qty)) throw new C.GameError('Your bag is full.');
    this.store.q.deleteListing.run(l.id);
    HANDLERS['market.browse'].call(this, p);
  },

  // ---- clans ----
  'clan.list'(p) { p.send({ t: 'clans', clans: this.store.q.listClans.all() }); return false; },
  'clan.create'(p, { name, tag }) {
    if (p.clanId) throw new C.GameError('Leave your clan first.');
    name = String(name || '').trim(); tag = String(tag || '').trim().toUpperCase();
    if (!/^[A-Za-z][A-Za-z ']{2,23}$/.test(name)) throw new C.GameError('Clan names are 3 to 24 letters.');
    if (!/^[A-Z]{2,4}$/.test(tag)) throw new C.GameError('Tags are 2 to 4 letters.');
    if (p.ch.gold < CLAN_COST) throw new C.GameError(`Founding a clan costs ${CLAN_COST} gold.`);
    try {
      const r = this.store.q.insertClan.run(name, tag, p.ch.name, this.now());
      p.clanId = Number(r.lastInsertRowid);
    } catch { throw new C.GameError('That clan name or tag is taken.'); }
    p.ch.gold -= CLAN_COST;
    this.save(p);
    this.broadcastOnline();
    this.systemChat(`${p.ch.name} founded the clan ${name} [${tag}].`);
  },
  'clan.join'(p, { id }) {
    if (p.clanId) throw new C.GameError('Leave your clan first.');
    const c = this.store.q.clanById.get(Number(id));
    if (!c) throw new C.GameError('No such clan.');
    p.clanId = c.id;
    this.save(p);
    this.clanSystem(c.id, `${p.ch.name} joined the clan.`);
    p.send({ t: 'chat.history', channel: `clan:${c.id}`, messages: this.chatHistory(`clan:${c.id}`) });
    this.broadcastOnline();
  },
  'clan.leave'(p) {
    if (!p.clanId) throw new C.GameError("You're not in a clan.");
    const id = p.clanId;
    const c = this.store.q.clanById.get(id);
    p.clanId = null;
    this.save(p);
    const rest = this.store.q.clanMembers.all(id).map(r => r.name);
    if (rest.length === 0) this.store.q.deleteClan.run(id);
    else if (c && c.leader === p.ch.name) this.store.q.setClanLeader.run(rest[0], id);
    if (rest.length) this.clanSystem(id, `${p.ch.name} left the clan.`);
    this.broadcastOnline();
  },
};

World.prototype.chatHistory = function (channel) {
  return this.store.q.recentChat.all(channel, CHAT_HISTORY).reverse();
};
World.prototype.systemChat = function (text) {
  const t = this.now();
  this.store.q.insertChat.run(t, 'global', '*', text);
  this.broadcast({ t: 'chat', channel: 'global', message: { ts: t, name: '*', text } });
};
World.prototype.clanSystem = function (clanId, text) {
  const t = this.now();
  const ch = `clan:${clanId}`;
  this.store.q.insertChat.run(t, ch, '*', text);
  this.broadcast({ t: 'chat', channel: ch, message: { ts: t, name: '*', text } }, o => o.clanId === clanId);
  for (const o of this.online.values()) if (o.clanId === clanId) this.sendState(o);
};
World.prototype.notify = function (name, message) {
  for (const p of this.online.values()) if (p.ch && p.ch.name.toLowerCase() === name.toLowerCase()) p.send({ t: 'toast', message });
};

module.exports = { World };
