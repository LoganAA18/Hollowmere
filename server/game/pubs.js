// Pubs: the one pub door in each village or city opens a room with its own
// local chat. Only the people inside that building hear what is said there, and
// anyone can talk, whatever clan they belong to.
//
// You are "in" a pub from the moment you walk through its door until you leave,
// walk off, travel, start a fight or sign out.
const C = require('./character');

const PUB_ACTIONS = new Set(['pub']); // inns are just for resting; each village and city has one pub
const HISTORY = 30;                  // lines shown to someone walking in
const HISTORY_MS = 60 * 60 * 1000;   // ...if they were said in the last hour

const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);

class Pubs {
  constructor(world) {
    this.world = world;
    this.rooms = new Map(); // roomId -> { id, name, map, people: Set<p> }
  }

  isPub(action) { return PUB_ACTIONS.has(action); }
  roomOf(p) { return p.pub ? this.rooms.get(p.pub) : null; }
  channel(id) { return `pub:${id}`; }

  people(room) {
    return [...room.people].filter(o => o.ch).map(o => ({ name: o.ch.name, race: o.ch.race, level: o.ch.level, clan: o.clanId ? this.world.clanTag(o.clanId) : null }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  tell(room, msg, skip) { for (const o of room.people) if (o !== skip) o.send(msg); }

  // Walk in through the door the player is standing on.
  enter(p, mapId, place) {
    const id = `${mapId}/${slug(place.name)}`;
    if (p.pub === id) return this.sendState(p, this.rooms.get(id));
    this.leave(p);
    let room = this.rooms.get(id);
    if (!room) { room = { id, name: place.name, map: mapId, people: new Set() }; this.rooms.set(id, room); }
    room.people.add(p);
    p.pub = id;
    this.sendState(p, room);
    this.tell(room, { t: 'pub.people', people: this.people(room), notice: `${p.ch.name} walks in.` }, p);
  }

  sendState(p, room) {
    const since = this.world.now() - HISTORY_MS;
    const messages = this.world.store.q.recentChat.all(this.channel(room.id), HISTORY).reverse()
      .filter(m => m.ts >= since).map(({ ts, name, text }) => ({ ts, name, text }));
    p.send({ t: 'pub.state', pub: { id: room.id, name: room.name }, people: this.people(room), messages });
  }

  leave(p, quiet) {
    const room = this.roomOf(p);
    p.pub = null;
    if (!room) return;
    room.people.delete(p);
    if (!quiet) p.send({ t: 'pub.left' });
    if (room.people.size) this.tell(room, { t: 'pub.people', people: this.people(room), notice: `${p.ch.name} heads out.` });
    else this.rooms.delete(room.id);
  }

  say(p, text, ts) {
    const room = this.roomOf(p);
    if (!room) throw new C.GameError("You're not in a pub.");
    const badge = this.world.staff.badge(p);
    this.world.store.q.insertChat.run(ts, this.channel(room.id), p.ch.name, text, badge);
    this.tell(room, { t: 'pub.chat', message: { ts, name: p.ch.name, text, badge } });
  }
}

module.exports = { Pubs, PUB_ACTIONS };
