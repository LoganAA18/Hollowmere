const Energy = require('./energy');
// Parties and group battles on the world side.
//
// A party is 2 online players (Logan, Dec 19). Parties live in memory only: signing
// out leaves your party (a fight you are in waits for you, see World.disconnect). When any member starts a fight (hunting a zone, or a monster jumps out
// on a map tile), every other member who is on the same map, not already fighting,
// and not knocked out joins the same fight. Each player still takes their own turns;
// the fight waits for whoever's turn it is, and braces for them after 30 seconds.
const C = require('./character');
const Combat = require('./combat');
const { ZONES, MONSTERS } = require('./data');

const MAX_PARTY = Combat.GROUP.maxPlayers;
const INVITE_MS = 2 * 60 * 1000; // an invite lasts two minutes

// ---- helpers mixed into World ----
const methods = {
  // Online player by character name (any case).
  byName(name) {
    const n = String(name || '').trim().toLowerCase();
    for (const p of this.online.values()) if (p.ch && p.ch.name.toLowerCase() === n) return p;
    return null;
  },

  partyOf(p) { return p.partyId ? this.parties.get(p.partyId) : null; },
  partyMembers(party) { return party.members.map(id => this.online.get(id)).filter(Boolean); },

  // Is this player in a fight that is still going for them?
  fighting(p) { return !!(p.battle && p.ch && !Combat.doneFor(p.ch, p.battle)); },

  partyView(p) {
    const party = this.partyOf(p);
    if (!party) return null;
    return {
      leader: (this.online.get(party.leader) || {}).ch ? this.online.get(party.leader).ch.name : null,
      max: MAX_PARTY,
      members: this.partyMembers(party).map(o => {
        const s = C.stats(o.ch);
        return { name: o.ch.name, level: o.ch.level, hp: o.ch.hp, maxHp: s.hp, map: o.ch.pos ? o.ch.pos.map : null,
          near: !!(o.ch.pos && p.ch.pos && o.ch.pos.map === p.ch.pos.map), fighting: this.fighting(o), you: o === p };
      }),
    };
  },

  sendParty(party) { for (const o of this.partyMembers(party)) this.sendState(o); },

  leaveParty(p, why) {
    const party = this.partyOf(p);
    if (!party) return;
    party.members = party.members.filter(id => id !== p.userId);
    p.partyId = null;
    const left = this.partyMembers(party);
    if (left.length <= 1) {
      for (const o of left) { o.partyId = null; o.send({ t: 'toast', message: 'Your party has broken up.' }); this.sendState(o); }
      this.parties.delete(party.id);
      return;
    }
    if (party.leader === p.userId) party.leader = party.members[0];
    for (const o of left) o.send({ t: 'toast', message: `${p.ch.name} ${why || 'left the party'}.` });
    this.sendParty(party);
  },

  // Who fights alongside p right now: p first, then party members on the same map who are free.
  fightCrew(p, zoneId) {
    const party = this.partyOf(p);
    if (!party) return [p];
    const zone = zoneId && ZONES[zoneId];
    const crew = [p];
    for (const o of this.partyMembers(party)) {
      if (o === p || !o.ch || !o.ch.pos || !p.ch.pos) continue;
      if (o.ch.pos.map !== p.ch.pos.map) continue;
      if (this.fighting(o) || o.ch.hp <= 0) continue;
      if (!Energy.has(o.ch, 'fight', this.now())) continue; // out of energy: they sit this one out
      if (zone && o.ch.level < zone.minLevel) continue;
      crew.push(o);
    }
    return crew;
  },

  // Put everyone in the crew into one battle and tell them.
  joinBattle(crew, b) {
    for (const o of crew) {
      o.battle = b;
      o.fightGold = o.ch.gold; // for clan bonuses when the fight ends
      if (o !== crew[0]) { o.send({ t: 'toast', message: `${crew[0].ch.name} started a fight. You join in!` }); }
    }
    if (b.group) { this.groupBattles.add(b); b.turnSeen = b.turnNo; b.turnAt = this.now(); }
  },

  // Everyone in a battle (still connected) except `but`.
  awayTurn(b) { for (const o of this.away.values()) if (o.battle === b && Combat.isTurn(o.ch, b)) return true; return false; },
  battlers(b, but) { return [...this.online.values(), ...this.away.values()].filter(o => o.battle === b && o !== but); },

  // After anything changes in a group fight: send every player the new state, save them,
  // move anyone who lost back to their spawn, and announce boss kills once.
  syncBattle(b, actor) {
    if (b.turnNo !== b.turnSeen) { b.turnSeen = b.turnNo; b.turnAt = this.now(); }
    const all = [...this.online.values(), ...this.away.values()].filter(o => o.battle === b);
    for (const o of all) this.afterFight(o, b);
    if (b.over) {
      this.groupBattles.delete(b);
      if (b.result === 'victory' && !b.announced) {
        b.announced = true;
        const names = all.filter(o => !Combat.leftFight(o.ch, b)).map(o => o.ch.name);
        for (const f of b.defeated) if (f.boss) this.systemChat(`${names.join(', ')} ${names.length > 1 ? 'have' : 'has'} defeated the ${MONSTERS[f.id] ? MONSTERS[f.id].name : f.name}!`);
      }
    }
    for (const o of all) if (o !== actor) { this.save(o); this.sendState(o); }
    // a player who dropped out and missed the end: their character is saved, the fight is done
    if (b.over) for (const o of all) if (o.away) this.away.delete(o.userId);
  },

  // Per-player end of fight: losing sends you back to the map's start point.
  afterFight(p, b) {
    if (!b.over || p.fightSettled === b) return;
    p.fightSettled = b;
    this.fightOver(p, b, p.fightGold != null ? p.fightGold : p.ch.gold);
    if (b.result === 'defeat' && !Combat.leftFight(p.ch, b) && p.ch.pos) {
      this.toSpawn(p, p.ch.pos.map);
      p.send({ t: 'map.pos', x: p.ch.pos.x, y: p.ch.pos.y });
      this.mapBroadcast(p, { t: 'map.moved', player: this.mapPlayer(p) });
    }
  },

  // Called about once a second: a player who has held up a group fight past the turn
  // timer braces automatically.
  tick() {
    const t = this.now();
    for (const b of [...this.groupBattles]) {
      if (b.over) { this.groupBattles.delete(b); continue; }
      if (b.turnNo !== b.turnSeen) { b.turnSeen = b.turnNo; b.turnAt = t; }
      // a player who dropped out braces right away; anyone else gets the 30 second timer
      if (b.turn && (this.awayTurn(b) || t - b.turnAt >= Combat.GROUP.turnMs)) {
        try { Combat.autoAct(b, this.rng); } catch (e) { console.error(e); continue; }
        this.syncBattle(b);
      }
    }
    for (const [id, inv] of this.invites) if (t > inv.until) this.invites.delete(id);
  },
};

// ---- client messages ----
const handlers = {
  'party.invite'(p, { name }) {
    const o = this.byName(name);
    if (!o) throw new C.GameError(`${String(name || '').trim() || 'That player'} isn't online.`);
    if (o === p) throw new C.GameError("You can't invite yourself.");
    if (o.partyId) throw new C.GameError(`${o.ch.name} is already in a party.`);
    const party = this.partyOf(p);
    if (party && party.leader !== p.userId) throw new C.GameError('Only the party leader can invite.');
    if (party && party.members.length >= MAX_PARTY) throw new C.GameError(`A party holds ${MAX_PARTY} players.`);
    this.invites.set(o.userId + ':' + p.userId, { from: p.userId, to: o.userId, until: this.now() + INVITE_MS });
    o.send({ t: 'party.invite', from: p.ch.name });
    p.send({ t: 'toast', message: `Invited ${o.ch.name} to your party.` });
    return false;
  },

  'party.accept'(p, { from }) {
    const o = this.byName(from);
    const key = o && p.userId + ':' + o.userId;
    const inv = key && this.invites.get(key);
    if (!inv || this.now() > inv.until) throw new C.GameError('That invite has run out.');
    this.invites.delete(key);
    if (p.partyId) throw new C.GameError('Leave your party first.');
    let party = this.partyOf(o);
    if (!party) {
      party = { id: this.nextPartyId++, leader: o.userId, members: [o.userId] };
      this.parties.set(party.id, party);
      o.partyId = party.id;
    }
    if (party.members.length >= MAX_PARTY) throw new C.GameError('That party is full.');
    party.members.push(p.userId);
    p.partyId = party.id;
    for (const m of this.partyMembers(party)) if (m !== p) m.send({ t: 'toast', message: `${p.ch.name} joined the party.` });
    this.sendParty(party);
  },

  'party.decline'(p, { from }) {
    const o = this.byName(from);
    if (o) { this.invites.delete(p.userId + ':' + o.userId); o.send({ t: 'toast', message: `${p.ch.name} said no thanks.` }); }
    return false;
  },

  'party.leave'(p) {
    if (!p.partyId) throw new C.GameError("You're not in a party.");
    this.leaveParty(p);
  },

  'party.kick'(p, { name }) {
    const party = this.partyOf(p);
    if (!party || party.leader !== p.userId) throw new C.GameError('Only the party leader can do that.');
    const o = this.byName(name);
    if (!o || o.partyId !== party.id || o === p) throw new C.GameError('Not in your party.');
    this.leaveParty(o, 'was removed from the party');
    o.send({ t: 'toast', message: 'You were removed from the party.' });
    this.sendState(o);
  },
};

module.exports = { methods, handlers, MAX_PARTY, INVITE_MS };
