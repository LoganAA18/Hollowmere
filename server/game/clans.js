// Clans: the community core of Hollowmere.
//
// One clan per character. A clan is founded with a charter (Lv 50 founder,
// a gold fee and 3 signers), grows a Clan Level from what its members do,
// and builds a Clan Castle with donated gold and materials. The castle is the
// game's big gold sink: tiers, wings with bonuses, and weekly upkeep.
//
// Everything here runs on the server. World wires these handlers in and calls
// the battle hooks; nothing else in the game needs to know clan rules.
const D = require('./data');
const { ITEMS } = D;
const C = require('./character');

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;

// ---- tunable rules ----
const RULES = {
  foundLevel: Number(process.env.HOLLOWMERE_CLAN_FOUND_LEVEL) || 50,
  foundFee: 1000,
  signersNeeded: 3,
  rejoinCooldownMs: 14 * DAY,     // Logan: 14-day ban before joining another clan
  trialMs: 3 * DAY,            // perks switch on after this long in the clan
  leaderAwayMs: 14 * DAY,      // inactive leader hands over after this long
  maxLevel: 10,
  logSize: 30,
};

// General and Treasurer are officer-level posts (one of each per clan).
// Treasurer: with the Leader, the only ones who spend the treasury. General: leads sieges (later).
const RANK_LEVEL = { recruit: 0, member: 1, officer: 2, general: 2, treasurer: 2, leader: 3 };
const RANKS = Object.keys(RANK_LEVEL);
const RANK_NAMES = { recruit: 'Recruit', member: 'Member', officer: 'Officer', general: 'General', treasurer: 'Treasurer', leader: 'Leader' };
const ONE_PER_CLAN = ['general', 'treasurer'];
const ARMORY_LOAN_MAX = 3; // pieces a member can have on loan at once
const GEAR_SLOTS = ['weapon', 'armor', 'charm'];
const lvl = r => RANK_LEVEL[r] ?? 0;

// Castle tiers. Tier n opens n+1 wing slots and lets each wing reach level n.
const TIERS = [
  null,
  { name: 'Camp', clanLevel: 1, gold: 0, mats: {} },
  { name: 'Hall', clanLevel: 2, gold: 2000, mats: { reed: 40, hide: 20 } },
  { name: 'Keep', clanLevel: 4, gold: 6000, mats: { ore: 40, fang: 30 } },
  { name: 'Castle', clanLevel: 6, gold: 15000, mats: { ore: 100, shard: 40 } },
  { name: 'Citadel', clanLevel: 8, gold: 40000, mats: { ore: 200, shard: 100, fang: 60 } },
];
const MAX_TIER = TIERS.length - 1;

// Wings: what the leaders choose to build. Each level costs more.
// Perk strength by wing level (Logan, 2026-12-19): small at level 1, mild at the top
// (level 5 needs a Citadel), never game-breaking. Index = wing level.
const PERKS = {
  training:  [0, 0.01, 0.02, 0.03, 0.045, 0.06],   // extra XP from fights
  treasury:  [0, 0.01, 0.02, 0.03, 0.045, 0.06],   // extra gold from fights
  stable:    [0, 0.01, 0.015, 0.02, 0.03, 0.04],   // added to the tame chance
  infirmary: [0, 0.05, 0.10, 0.15, 0.20, 0.25],    // share of the gold lost on a defeat given back
  workshop:  [0, 0.03, 0.05, 0.07, 0.09, 0.10],    // off job station and trainer fees
};
const perk = (id, level) => PERKS[id][Math.max(0, Math.min(PERKS[id].length - 1, level || 0))];
const pct = v => `${Math.round(v * 1000) / 10}%`;
const ladder = id => PERKS[id].slice(1).map(pct).join(' / ');

const WINGS = {
  training: { name: 'Training Yard', mat: 'hide', desc: `More XP from fights: ${ladder('training')} by level` },
  treasury: { name: 'Treasury', mat: 'shard', desc: `More gold from fights: ${ladder('treasury')} by level` },
  infirmary: { name: 'Infirmary', mat: 'reed', desc: `Gives back part of the gold lost when you fall: ${ladder('infirmary')} by level` },
  stable: { name: 'Stable', mat: 'fang', desc: `Better taming chance: +${ladder('stable')} by level` },
  barracks: { name: 'Barracks', mat: 'ore', desc: '+3 member slots per level' },
  store: { name: 'Merit Store', mat: 'ore', desc: 'Unlocks better items in the clan shop' },
  vault: { name: 'Vault', mat: 'ore', desc: 'Shared item storage: +10 slots per level' },
  workshop: { name: 'Workshop', mat: 'hide', desc: `Off job station and trainer fees: ${ladder('workshop')} by level, +1 market listing per level` },
};
const VAULT_BASE = 20;      // item stacks the vault holds before any Vault wing
const VAULT_DAILY = 10;     // items a Member may take out per day (Officers and the Leader: no limit)

// Your clan castle is a rest spot: resting there is free, and you wake there when you fall.
D.REST_SPOTS.clan_castle = { name: 'your clan castle', town: 'Reedhaven' };
function wingCost(level) { // cost to reach `level`
  return { gold: 500 * level * level, mat: 10 * level };
}

// Clan-only items, bought with Merit. They can't be sold on the market.
const CLAN_ITEMS = {
  clantonic: { name: 'Clan Field Tonic', type: 'consumable', heal: 60, price: 1, merit: 8, store: 0, clanBound: true, desc: 'Restores 60 HP. Clan issue.' },
  clanlure: { name: 'Clan Bait Lure', type: 'consumable', tame: 0.15, price: 1, merit: 15, store: 0, clanBound: true, desc: 'A stronger lure, clan issue: +15% tame chance. Lures don\'t stack: only your best one counts.' },
  clanether: { name: 'Clan Glow Draught', type: 'consumable', mana: 35, price: 1, merit: 10, store: 1, clanBound: true, desc: 'Restores 35 MP. Clan issue.' },
  clanblade: { name: 'Banner Blade', type: 'weapon', stats: { str: 5, agi: 1 }, price: 1, merit: 120, store: 2, clanBound: true, desc: '+5 STR, +1 AGI' },
  clanwand: { name: 'Banner Wand', type: 'weapon', stats: { int: 6 }, price: 1, merit: 140, store: 2, clanBound: true, desc: '+6 INT' },
  clanmail: { name: 'Banner Mail', type: 'armor', stats: { def: 5, hp: 16 }, price: 1, merit: 150, store: 3, clanBound: true, desc: '+5 DEF, +16 HP' },
};
Object.assign(ITEMS, CLAN_ITEMS);

function xpForClanLevel(level) { return Math.round(1000 * Math.pow(level, 1.6)); }
function memberCap(st) { return Math.min(50, 18 + 2 * st.level + 3 * (st.wings.barracks || 0)); } // hard cap 50 (Logan)
function upkeep(st) {
  const wings = Object.values(st.wings).reduce((a, n) => a + n, 0);
  return 100 * (st.tier - 1) * (st.tier - 1) + 25 * wings;
}
function vaultCap(st) { return VAULT_BASE + 10 * (st.wings.vault || 0); }
function dayOf(t) { return Math.floor(t / DAY); }
function takenToday(m, now) { return m.taken_day === dayOf(now) ? m.taken : 0; }
function goalTarget(members) { return 25 * Math.max(3, members); }

function newState(now) {
  const week = Math.floor(now / WEEK);
  return {
    xp: 0, level: 1, tier: 1, wings: {},
    treasury: { gold: 0, mats: {} },
    vault: {}, armory: {}, loans: {},
    open: true, motd: '', invites: {}, log: [],
    week, upkeepWeek: week, paused: false,
    goal: { target: goalTarget(1), progress: 0, done: false },
  };
}

function rankAtLeast(rank, min) { return lvl(rank) >= lvl(min); }
function cleanName(s) { return String(s || '').trim(); }

class Clans {
  constructor(world) {
    this.world = world;
    const db = world.store.db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS clan_state (clan_id INTEGER PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS clan_members (
        user_id INTEGER PRIMARY KEY, clan_id INTEGER NOT NULL, name TEXT NOT NULL, rank TEXT NOT NULL,
        joined INTEGER NOT NULL, merit INTEGER NOT NULL DEFAULT 0, donated INTEGER NOT NULL DEFAULT 0,
        week INTEGER NOT NULL DEFAULT 0, donated_week INTEGER NOT NULL DEFAULT 0, wins_week INTEGER NOT NULL DEFAULT 0,
        taken INTEGER NOT NULL DEFAULT 0, taken_day INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS clan_charters (
        id INTEGER PRIMARY KEY, founder_user INTEGER UNIQUE NOT NULL, founder_name TEXT NOT NULL,
        name TEXT UNIQUE COLLATE NOCASE NOT NULL, tag TEXT UNIQUE COLLATE NOCASE NOT NULL,
        signers TEXT NOT NULL, created INTEGER NOT NULL);
    `);
    // older saves: add the vault columns if they're missing
    const cols = db.prepare('PRAGMA table_info(clan_members)').all().map(c => c.name);
    if (!cols.includes('taken')) db.exec('ALTER TABLE clan_members ADD COLUMN taken INTEGER NOT NULL DEFAULT 0; ALTER TABLE clan_members ADD COLUMN taken_day INTEGER NOT NULL DEFAULT 0;');
    this.q = {
      getState: db.prepare('SELECT data FROM clan_state WHERE clan_id = ?'),
      putState: db.prepare('INSERT INTO clan_state (clan_id, data) VALUES (?, ?) ON CONFLICT(clan_id) DO UPDATE SET data = excluded.data'),
      delState: db.prepare('DELETE FROM clan_state WHERE clan_id = ?'),
      member: db.prepare('SELECT * FROM clan_members WHERE user_id = ?'),
      siblingInClan: db.prepare('SELECT name FROM characters WHERE account_id = ? AND clan_id = ? AND user_id != ?'),
      members: db.prepare(`SELECT m.*, c.updated FROM clan_members m JOIN characters c ON c.user_id = m.user_id
        WHERE m.clan_id = ? AND c.clan_id = m.clan_id ORDER BY m.name`),
      addMember: db.prepare(`INSERT INTO clan_members (user_id, clan_id, name, rank, joined, week) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET clan_id = excluded.clan_id, name = excluded.name, rank = excluded.rank,
        joined = excluded.joined, merit = 0, donated = 0, week = excluded.week, donated_week = 0, wins_week = 0`),
      delMember: db.prepare('DELETE FROM clan_members WHERE user_id = ?'),
      setRank: db.prepare('UPDATE clan_members SET rank = ? WHERE user_id = ?'),
      saveMember: db.prepare('UPDATE clan_members SET merit = ?, donated = ?, week = ?, donated_week = ?, wins_week = ?, taken = ?, taken_day = ? WHERE user_id = ?'),
      charUserByName: db.prepare('SELECT user_id, name, clan_id, data, updated FROM characters WHERE name = ?'),
      setCharClan: db.prepare('UPDATE characters SET clan_id = ? WHERE user_id = ?'),
      charsInClan: db.prepare('SELECT user_id FROM characters WHERE clan_id = ?'),
      countMembers: db.prepare('SELECT COUNT(*) AS n FROM characters WHERE clan_id = ?'),
      charterById: db.prepare('SELECT * FROM clan_charters WHERE id = ?'),
      charterByFounder: db.prepare('SELECT * FROM clan_charters WHERE founder_user = ?'),
      charters: db.prepare('SELECT * FROM clan_charters ORDER BY id DESC LIMIT 30'),
      insertCharter: db.prepare('INSERT INTO clan_charters (founder_user, founder_name, name, tag, signers, created) VALUES (?, ?, ?, ?, ?, ?)'),
      setSigners: db.prepare('UPDATE clan_charters SET signers = ? WHERE id = ?'),
      delCharter: db.prepare('DELETE FROM clan_charters WHERE id = ?'),
      clanByName: db.prepare('SELECT id FROM clans WHERE name = ? OR tag = ?'),
      charterByNameTag: db.prepare('SELECT id FROM clan_charters WHERE name = ? OR tag = ?'),
      allClans: db.prepare(`SELECT c.id, c.name, c.tag, c.leader, COUNT(ch.user_id) AS members
        FROM clans c LEFT JOIN characters ch ON ch.clan_id = c.id GROUP BY c.id`),
    };
  }

  now() { return this.world.now(); }
  week() { return Math.floor(this.now() / WEEK); }

  rules() {
    return {
      foundLevel: RULES.foundLevel, foundFee: RULES.foundFee, signersNeeded: RULES.signersNeeded,
      cooldownDays: RULES.rejoinCooldownMs / DAY, trialDays: RULES.trialMs / DAY,
      ranks: RANK_NAMES, loanMax: ARMORY_LOAN_MAX,
      tiers: TIERS.slice(1), wings: WINGS, maxLevel: RULES.maxLevel, vaultBase: VAULT_BASE, vaultDaily: VAULT_DAILY,
      shop: Object.entries(CLAN_ITEMS).map(([id, it]) => ({ id, merit: it.merit, store: it.store })),
    };
  }

  // ---- state helpers ----
  load(clanId) {
    const row = this.q.getState.get(clanId);
    const st = row ? C.load(row.data) : newState(this.now());
    if (!row) this.q.putState.run(clanId, JSON.stringify(st));
    return st;
  }
  store(clanId, st) { this.q.putState.run(clanId, JSON.stringify(st)); }
  log(st, text) {
    st.log.unshift({ ts: this.now(), text });
    st.log.length = Math.min(st.log.length, RULES.logSize);
  }

  // Member row for a character, created on the fly for clans from before ranks existed.
  memberRow(userId, clanId) {
    let m = this.q.member.get(userId);
    if (!m || m.clan_id !== clanId) {
      const clan = this.world.store.q.clanById.get(clanId);
      const ch = this.charOf(userId);
      const rank = clan && ch && clan.leader === ch.name ? 'leader' : 'member';
      this.q.addMember.run(userId, clanId, ch ? ch.name : '?', rank, 0, this.week());
      m = this.q.member.get(userId);
    }
    if (m.week !== this.week()) { m.week = this.week(); m.donated_week = 0; m.wins_week = 0; this.saveMember(m); }
    return m;
  }
  saveMember(m) { this.q.saveMember.run(m.merit, m.donated, m.week, m.donated_week, m.wins_week, m.taken || 0, m.taken_day || 0, m.user_id); }

  charOf(userId) {
    const p = this.world.online.get(userId) || this.world.away.get(userId);
    if (p && p.ch) return p.ch;
    const row = this.world.store.q.charByUser.get(userId);
    return row ? C.load(row.data) : null;
  }
  // Two characters of one account can't share a clan (they could pass items and gold
  // through the vault, armory and donations; Logan: nothing moves between your characters).
  noSibling(p, clanId) {
    if (p.accountId == null) return;
    const r = this.q.siblingInClan.get(p.accountId, clanId, p.userId);
    if (r) throw new C.GameError(`Your character ${r.name} is already in that clan. Your characters can't share one.`);
  }
  // also a player who dropped out mid-fight (world.away): their live character is the one to change
  onlineByUser(userId) { const p = this.world.online.get(userId) || this.world.away.get(userId); return p && p.ch ? p : null; }

  inTrial(m) { return this.now() - m.joined < RULES.trialMs; }

  // Weekly rollover, upkeep, leader hand-off, recruit promotion. Called whenever a clan is looked at.
  tick(clanId) {
    // Characters who joined before ranks existed get a member row.
    for (const r of this.q.charsInClan.all(clanId)) if (!this.q.member.get(r.user_id) || this.q.member.get(r.user_id).clan_id !== clanId) this.memberRow(r.user_id, clanId);
    const st = this.load(clanId);
    let changed = false;
    const week = this.week();
    if (st.week !== week) {
      st.week = week;
      st.goal = { target: goalTarget(this.q.countMembers.get(clanId).n), progress: 0, done: false };
      changed = true;
    }
    if (st.upkeepWeek < week) {
      const due = upkeep(st);
      if (due === 0) { st.upkeepWeek = week; st.paused = false; }
      else if (st.treasury.gold >= due) {
        st.treasury.gold -= due; st.upkeepWeek = week; st.paused = false;
        this.log(st, `Paid ${due} gold castle upkeep.`);
      } else if (!st.paused) {
        st.paused = true;
        this.log(st, `Not enough gold for upkeep (${due}). Castle bonuses are paused until it is paid.`);
      }
      changed = true;
    }
    const members = this.q.members.all(clanId);
    for (const m of members) {
      if (m.rank === 'recruit' && !this.inTrial(m)) { this.q.setRank.run('member', m.user_id); m.rank = 'member'; }
    }
    const clan = this.world.store.q.clanById.get(clanId);
    if (clan) {
      const leader = members.find(m => m.name === clan.leader);
      const away = !leader || (!this.onlineByUser(leader.user_id) && this.now() - leader.updated > RULES.leaderAwayMs);
      if (away && members.length) {
        const active = members.filter(m => m !== leader && (this.onlineByUser(m.user_id) || this.now() - m.updated <= RULES.leaderAwayMs));
        const pick = [...active].sort((a, b) => lvl(b.rank) - lvl(a.rank) || b.merit - a.merit)[0];
        if (pick) {
          if (leader) this.q.setRank.run('officer', leader.user_id);
          this.q.setRank.run('leader', pick.user_id);
          this.world.store.q.setClanLeader.run(pick.name, clanId);
          this.log(st, `${clan.leader} has been away too long. ${pick.name} now leads the clan.`);
          changed = true;
        }
      }
    }
    if (changed) this.store(clanId, st);
    return st;
  }

  addClanXp(clanId, st, amount) {
    if (st.level >= RULES.maxLevel) return;
    st.xp += amount;
    while (st.level < RULES.maxLevel && st.xp >= xpForClanLevel(st.level)) {
      st.xp -= xpForClanLevel(st.level);
      st.level += 1;
      if (st.level >= RULES.maxLevel) st.xp = 0;
      this.log(st, `The clan reached level ${st.level}!`);
      this.store(clanId, st);
      this.world.clanSystem(clanId, `The clan reached level ${st.level}!`);
    }
  }

  // Bonuses this player gets right now (zero during the trial or while upkeep is unpaid).
  bonuses(p) {
    const none = { xp: 0, gold: 0, tame: 0, infirmary: 0, workshop: 0, listings: 0, active: false };
    if (!p.clanId) return none;
    const st = this.load(p.clanId);
    const m = this.memberRow(p.userId, p.clanId);
    if (this.inTrial(m) || st.paused) return none;
    const w = st.wings;
    return { xp: perk('training', w.training), gold: perk('treasury', w.treasury), tame: perk('stable', w.stable),
      infirmary: perk('infirmary', w.infirmary),
      workshop: perk('workshop', w.workshop), listings: w.workshop || 0, active: true };
  }

  // ---- views ----
  info(p) {
    if (!p.clanId) return null;
    const clan = this.world.store.q.clanById.get(p.clanId);
    if (!clan) return null;
    const st = this.tick(p.clanId);
    const me = this.memberRow(p.userId, p.clanId);
    const members = this.q.members.all(p.clanId).map(m => ({
      name: m.name, rank: m.rank, merit: m.merit, donated: m.donated,
      donatedWeek: m.week === this.week() ? m.donated_week : 0,
      winsWeek: m.week === this.week() ? m.wins_week : 0,
      online: !!this.onlineByUser(m.user_id),
    })).sort((a, b) => lvl(b.rank) - lvl(a.rank) || a.name.localeCompare(b.name));
    const next = st.tier < MAX_TIER ? { tier: st.tier + 1, ...TIERS[st.tier + 1] } : null;
    return {
      id: clan.id, name: clan.name, tag: clan.tag, leader: clan.leader,
      motd: st.motd, open: st.open,
      level: st.level, xp: st.xp, xpNext: st.level < RULES.maxLevel ? xpForClanLevel(st.level) : 0,
      memberCap: memberCap(st), memberCount: members.length,
      tier: st.tier, tierName: TIERS[st.tier].name, nextTier: next,
      wings: st.wings, wingSlots: st.tier + 1, wingMax: st.tier,
      wingCosts: Object.fromEntries(Object.keys(WINGS).map(id => [id, (st.wings[id] || 0) < st.tier ? wingCost((st.wings[id] || 0) + 1) : null])),
      treasury: st.treasury, paused: st.paused,
      vault: st.vault || {}, vaultCap: vaultCap(st), vaultDaily: rankAtLeast(me.rank, 'officer') ? null : Math.max(0, VAULT_DAILY - takenToday(me, this.now())),
      atCastle: p.ch.restSpot === 'clan_castle',
      armory: st.armory || {}, loans: Object.entries(st.loans || {}).map(([uid, l]) => ({ name: l.name, items: l.items, mine: Number(uid) === p.userId })),
      myLoans: p.ch.clanLoans || {}, loanMax: ARMORY_LOAN_MAX, upkeep: upkeep(st),
      upkeepDue: (st.upkeepWeek + 1) * WEEK,
      goal: st.goal, log: st.log.slice(0, 15),
      invites: Object.keys(st.invites),
      members: members.map(m => m.name), // kept for older clients
      roster: members,
      me: { rank: me.rank, merit: me.merit, donated: me.donated, trialEnds: me.joined + RULES.trialMs, bonuses: this.bonuses(p) },
    };
  }

  list(p) {
    const clans = this.q.allClans.all().map(c => {
      const st = this.load(c.id);
      return { id: c.id, name: c.name, tag: c.tag, leader: c.leader, members: c.members,
        level: st.level, xp: st.xp, tier: st.tier, tierName: TIERS[st.tier].name, open: st.open,
        invited: !!(p.ch && st.invites[p.ch.name.toLowerCase()]) };
    }).sort((a, b) => b.level - a.level || b.tier - a.tier || b.xp - a.xp || b.members - a.members).slice(0, 50);
    const charters = this.q.charters.all().map(c => ({ id: c.id, name: c.name, tag: c.tag, founder: c.founder_name,
      signers: JSON.parse(c.signers).map(s => s.name), mine: c.founder_user === p.userId }));
    return { clans, charters };
  }

  // ---- membership changes ----
  checkFree(ch, clanId, who = 'You') {
    if (clanId) throw new C.GameError(who === 'You' ? 'Leave your clan first. A character can only be in one clan.' : `${who} is already in a clan.`);
    if (ch.clanCooldownUntil && ch.clanCooldownUntil > this.now()) {
      const ms = ch.clanCooldownUntil - this.now();
      const left = ms > 2 * DAY ? `${Math.ceil(ms / DAY)} days` : `${Math.ceil(ms / 3600000)} hours`;
      throw new C.GameError(who === 'You' ? `You left a clan recently. You can join another in ${left}.`
        : `${who} left a clan recently and can't join yet.`);
    }
  }

  setClan(userId, clanId) {
    const p = this.onlineByUser(userId);
    if (p) { p.clanId = clanId; this.world.save(p); }
    this.q.setCharClan.run(clanId, userId);
  }

  join(userId, name, clanId, rank, joined) {
    this.q.addMember.run(userId, clanId, name, rank, joined, this.week());
    this.setClan(userId, clanId);
    const p = this.onlineByUser(userId);
    if (p) p.send({ t: 'chat.history', channel: `clan:${clanId}`, messages: this.world.chatHistory(`clan:${clanId}`) });
  }

  // Remove a member (leave or kick) and start their cooldown.
  remove(userId, clanId) {
    this.returnAllLoans(userId, clanId, 'left the clan');
    const p = this.onlineByUser(userId);
    const until = this.now() + RULES.rejoinCooldownMs;
    const homeless = ch => { if (ch.restSpot === 'clan_castle') ch.restSpot = D.DEFAULT_REST_SPOT; };
    if (p) { p.ch.clanCooldownUntil = until; homeless(p.ch); p.clanId = null; this.world.save(p); this.world.sendState(p); }
    else {
      const row = this.world.store.q.charByUser.get(userId);
      if (row) {
        const ch = C.load(row.data); ch.clanCooldownUntil = until; homeless(ch);
        this.world.store.q.saveChar.run(JSON.stringify(ch), null, this.now(), userId);
      }
    }
    this.q.setCharClan.run(null, userId);
    this.q.delMember.run(userId);
    const rest = this.q.members.all(clanId);
    if (rest.length === 0) {
      this.world.store.q.deleteClan.run(clanId);
      this.q.delState.run(clanId);
      return;
    }
    const clan = this.world.store.q.clanById.get(clanId);
    const leaderLeft = clan && !rest.some(m => m.name === clan.leader);
    if (leaderLeft) {
      const pick = [...rest].sort((a, b) => lvl(b.rank) - lvl(a.rank) || b.merit - a.merit)[0];
      this.q.setRank.run('leader', pick.user_id);
      this.world.store.q.setClanLeader.run(pick.name, clanId);
      this.world.clanSystem(clanId, `${pick.name} now leads the clan.`);
    }
  }

  // Charter is complete: found the clan.
  found(charter) {
    const signers = JSON.parse(charter.signers);
    const founderCh = this.charOf(charter.founder_user);
    const r = this.world.store.q.insertClan.run(charter.name, charter.tag, charter.founder_name, this.now());
    const clanId = Number(r.lastInsertRowid);
    this.q.delCharter.run(charter.id);
    const st = newState(this.now());
    st.goal.target = goalTarget(1 + signers.length);
    this.log(st, `${charter.founder_name} founded the clan with ${signers.map(s => s.name).join(', ')}.`);
    this.store(clanId, st);
    const foundingJoin = this.now() - RULES.trialMs; // founding members skip the trial
    this.join(charter.founder_user, founderCh.name, clanId, 'leader', foundingJoin);
    for (const s of signers) this.join(s.userId, s.name, clanId, 'member', foundingJoin);
    this.world.broadcastOnline();
    this.world.systemChat(`${charter.founder_name} founded the clan ${charter.name} [${charter.tag}]!`);
    for (const uid of [charter.founder_user, ...signers.map(s => s.userId)]) {
      const o = this.onlineByUser(uid); if (o) this.world.sendState(o);
    }
  }

  requireMember(p, min = 'recruit') {
    if (!p.clanId) throw new C.GameError("You're not in a clan.");
    this.tick(p.clanId);
    const m = this.memberRow(p.userId, p.clanId);
    if (!rankAtLeast(m.rank, min)) throw new C.GameError(`Only a clan ${RANK_NAMES[min]}${min === 'leader' ? '' : ' or higher'} can do that.`);
    return m;
  }

  target(p, name) {
    const row = this.q.charUserByName.get(cleanName(name));
    if (!row || row.clan_id !== p.clanId) throw new C.GameError("That player isn't in your clan.");
    return { row, m: this.memberRow(row.user_id, p.clanId) };
  }

  refresh(clanId, except) { for (const o of this.world.online.values()) if (o.clanId === clanId && o !== except) this.world.sendState(o); }

  // ---- armory ----
  // Gear on loan can be used but not sold, traded, listed or stored. Throws if `qty` of `id` isn't free.
  static assertFree(ch, id, qty) {
    const loaned = (ch.clanLoans || {})[id] || 0;
    if (!loaned) return;
    const worn = Object.values(ch.equipment || {}).filter(x => x === id).length;
    const freeInBag = (ch.inventory[id] || 0) - Math.max(0, loaned - worn);
    if (freeInBag < qty) throw new C.GameError(`${ITEMS[id] ? ITEMS[id].name : 'That'} is on loan from your clan armory.`);
  }

  // Take one loaned piece back from a character (bag first, then what they wear).
  pullBack(ch, id) {
    if ((ch.inventory[id] || 0) > 0) C.removeItem(ch, id, 1);
    else {
      const slot = Object.keys(ch.equipment || {}).find(k => ch.equipment[k] === id);
      if (!slot) return false;
      ch.equipment[slot] = null;
      C.clampVitals(ch);
    }
    ch.clanLoans[id] -= 1;
    if (!ch.clanLoans[id]) delete ch.clanLoans[id];
    return true;
  }

  // Run fn(ch) on a character online or offline and save it.
  editChar(userId, fn) {
    const p = this.onlineByUser(userId);
    if (p) { const r = fn(p.ch); this.world.save(p); this.world.sendState(p); return r; }
    const row = this.world.store.q.charByUser.get(userId);
    if (!row) return null;
    const ch = C.load(row.data);
    const r = fn(ch);
    this.world.store.q.saveChar.run(JSON.stringify(ch), row.clan_id ?? null, this.now(), userId);
    return r;
  }

  recall(st, userId, id, why) {
    const loan = st.loans[userId];
    if (!loan || !loan.items[id]) return false;
    const ok = this.editChar(userId, ch => this.pullBack(ch, id));
    loan.items[id] -= 1;
    if (!loan.items[id]) delete loan.items[id];
    if (!Object.keys(loan.items).length) delete st.loans[userId];
    if (ok) st.armory[id] = (st.armory[id] || 0) + 1;
    this.log(st, `${ITEMS[id].name} returned to the armory from ${loan.name}${why ? ` (${why})` : ''}${ok ? '' : ', but it was missing'}.`);
    return true;
  }

  returnAllLoans(userId, clanId, why) {
    const st = this.load(clanId);
    st.armory = st.armory || {}; st.loans = st.loans || {};
    const loan = st.loans[userId];
    if (!loan) return;
    for (const [id, n] of Object.entries(loan.items)) for (let i = 0; i < n; i++) this.recall(st, userId, id, why);
    this.store(clanId, st);
  }

  lend(st, userId, name, id) {
    const loan = st.loans[userId] || { name, items: {} };
    const count = Object.values(loan.items).reduce((a, n) => a + n, 0);
    if (count >= ARMORY_LOAN_MAX) throw new C.GameError(`${name} already has ${ARMORY_LOAN_MAX} pieces on loan.`);
    if (!(st.armory[id] > 0)) throw new C.GameError("The armory doesn't have that.");
    const ok = this.editChar(userId, ch => {
      if (!C.addItem(ch, id, 1)) return false;
      ch.clanLoans = ch.clanLoans || {};
      ch.clanLoans[id] = (ch.clanLoans[id] || 0) + 1;
      return true;
    });
    if (!ok) throw new C.GameError(`${name}'s bag is full.`);
    st.armory[id] -= 1;
    if (!st.armory[id]) delete st.armory[id];
    loan.items[id] = (loan.items[id] || 0) + 1;
    st.loans[userId] = loan;
  }

  // ---- battle hooks ----
  // The Stable wing's taming bonus rides on this player's own unit, so in a party fight
  // it helps only the clan member who throws the tame, never their partymates.
  onBattleStart(p) {
    const b = this.bonuses(p);
    if (!b.tame || !p.battle) return;
    const u = p.battle.allies.find(x => x.kind === 'player' && x.name === p.ch.name);
    if (u) u.clanTame = b.tame;
  }

  // opts.say: where this player's lines go (a group fight keeps per-player notes);
  // opts.xpShare: this player's part of the fight's XP in a group fight.
  onBattleEnd(p, goldBefore, { say, xpShare = 1 } = {}) {
    const bt = p.battle;
    if (!p.clanId || !bt || !bt.over) return;
    const bonus = this.bonuses(p);
    const log = say || (line => bt.log.push(line));
    if (bt.result === 'victory') {
      const rewards = (bt.defeated || []).map(f => f.reward).filter(Boolean);
      const mon = { xp: Math.round(rewards.reduce((a, r) => a + (r.xp || 0), 0) * xpShare) };
      const wins = Math.max(1, rewards.length);
      const goldGain = Math.max(0, p.ch.gold - goldBefore);
      // Small fights still show a bonus: at least 1 when the wing is built.
      const xpB = bonus.xp ? Math.max(1, Math.round(mon.xp * bonus.xp)) : 0;
      const goldB = bonus.gold && goldGain ? Math.max(1, Math.floor(goldGain * bonus.gold)) : 0;
      if (xpB || goldB) {
        p.ch.gold += goldB;
        log(`Clan bonus: +${xpB} XP, +${goldB} gold.`);
        if (xpB) for (const line of C.gainXp(p.ch, xpB)) log(line);
      }
      const st = this.load(p.clanId);
      const m = this.memberRow(p.userId, p.clanId);
      m.merit += wins; m.wins_week += wins;
      this.saveMember(m);
      this.addClanXp(p.clanId, st, mon.xp);
      if (!st.goal.done) {
        st.goal.progress += wins;
        if (st.goal.progress >= st.goal.target) this.completeGoal(p.clanId, st);
      }
      this.store(p.clanId, st);
    } else if (bt.result === 'defeat' && bonus.infirmary) {
      const lost = Math.max(0, goldBefore - p.ch.gold);
      const back = Math.floor(lost * bonus.infirmary);
      if (back) { p.ch.gold += back; log(`The clan infirmary covers ${back} gold of your losses.`); }
    }
  }

  completeGoal(clanId, st) {
    st.goal.done = true;
    const reward = 25;
    const helpers = this.q.members.all(clanId).filter(m => m.week === this.week() && m.wins_week > 0);
    for (const m of helpers) { m.merit += reward; this.saveMember(m); }
    this.addClanXp(clanId, st, 500 * st.level);
    this.log(st, `Weekly goal complete! ${helpers.length} member${helpers.length === 1 ? '' : 's'} earned ${reward} Merit.`);
    this.store(clanId, st);
    this.world.clanSystem(clanId, `Weekly goal complete! Everyone who helped earned ${reward} Merit.`);
  }
}

// ---- message handlers (merged into World's handler table) ----
const HANDLERS = {
  'clan.list'(p) { p.send({ t: 'clans', ...this.clans.list(p) }); return false; },

  'clan.charter'(p, { name, tag }) {
    const K = this.clans;
    K.checkFree(p.ch, p.clanId);
    if (p.ch.level < RULES.foundLevel) throw new C.GameError(`You must be level ${RULES.foundLevel} to found a clan. You can join one at any level.`);
    if (K.q.charterByFounder.get(p.userId)) throw new C.GameError('You already have a charter going.');
    name = cleanName(name); tag = cleanName(tag).toUpperCase();
    if (!/^[A-Za-z][A-Za-z ']{2,23}$/.test(name)) throw new C.GameError('Clan names are 3 to 24 letters.');
    if (!/^[A-Z]{2,4}$/.test(tag)) throw new C.GameError('Tags are 2 to 4 letters.');
    if (K.q.clanByName.get(name, tag) || K.q.charterByNameTag.get(name, tag)) throw new C.GameError('That clan name or tag is taken.');
    if (p.ch.gold < RULES.foundFee) throw new C.GameError(`Founding a clan costs ${RULES.foundFee} gold.`);
    p.ch.gold -= RULES.foundFee;
    K.q.insertCharter.run(p.userId, p.ch.name, name, tag, '[]', this.now());
    this.systemChat(`${p.ch.name} is gathering signatures to found ${name} [${tag}]. ${RULES.signersNeeded} players are needed to sign.`);
    p.send({ t: 'toast', message: `Charter drawn up. Find ${RULES.signersNeeded} players to sign it.` });
    HANDLERS['clan.list'].call(this, p);
  },

  'clan.sign'(p, { id }) {
    const K = this.clans;
    K.checkFree(p.ch, p.clanId);
    const c = K.q.charterById.get(Number(id));
    if (!c) throw new C.GameError('That charter is gone.');
    if (c.founder_user === p.userId) throw new C.GameError("You can't sign your own charter.");
    let signers = JSON.parse(c.signers);
    if (signers.some(s => s.userId === p.userId)) throw new C.GameError("You've already signed it.");
    for (const n of [c.founder_name, ...signers.map(s => s.name)]) if (this.accountOf(n) === p.accountId) throw new C.GameError("You can't sign a charter with your own characters.");
    signers.push({ userId: p.userId, name: p.ch.name });
    // Drop anyone who joined another clan since signing.
    signers = signers.filter(s => { const r = this.store.q.charByUser.get(s.userId); return r && !r.clan_id; });
    K.q.setSigners.run(JSON.stringify(signers), c.id);
    this.notify(c.founder_name, `${p.ch.name} signed your clan charter (${signers.length}/${RULES.signersNeeded}).`);
    if (signers.length >= RULES.signersNeeded) K.found({ ...c, signers: JSON.stringify(signers) });
    else p.send({ t: 'toast', message: `You signed the charter for ${c.name}.` });
    HANDLERS['clan.list'].call(this, p);
  },

  'clan.charter.cancel'(p) {
    const K = this.clans;
    const c = K.q.charterByFounder.get(p.userId);
    if (!c) throw new C.GameError("You don't have a charter.");
    K.q.delCharter.run(c.id);
    p.ch.gold += RULES.foundFee;
    p.send({ t: 'toast', message: 'Charter torn up. Your fee was returned.' });
    HANDLERS['clan.list'].call(this, p);
  },

  'clan.join'(p, { id }) {
    const K = this.clans;
    K.checkFree(p.ch, p.clanId);
    const c = this.store.q.clanById.get(Number(id));
    if (!c) throw new C.GameError('No such clan.');
    const st = K.tick(c.id);
    const key = p.ch.name.toLowerCase();
    if (!st.open && !st.invites[key]) throw new C.GameError('That clan is invite only.');
    K.noSibling(p, c.id);
    if (K.q.countMembers.get(c.id).n >= memberCap(st)) throw new C.GameError('That clan is full.');
    delete st.invites[key];
    K.log(st, `${p.ch.name} joined as a Recruit.`);
    K.store(c.id, st);
    K.join(p.userId, p.ch.name, c.id, 'recruit', this.now());
    this.clanSystem(c.id, `${p.ch.name} joined the clan.`);
    this.broadcastOnline();
  },

  'clan.invite'(p, { name }) {
    const K = this.clans;
    K.requireMember(p, 'officer');
    const row = K.q.charUserByName.get(cleanName(name));
    if (!row) throw new C.GameError('No player by that name.');
    K.checkFree(C.load(row.data), row.clan_id, row.name);
    const st = K.load(p.clanId);
    st.invites[row.name.toLowerCase()] = this.now();
    K.log(st, `${p.ch.name} invited ${row.name}.`);
    K.store(p.clanId, st);
    const clan = this.store.q.clanById.get(p.clanId);
    this.notify(row.name, `${p.ch.name} invited you to join ${clan.name} [${clan.tag}]. Open Social, then Clan.`);
    p.send({ t: 'toast', message: `Invited ${row.name}.` });
  },

  'clan.leave'(p) {
    const K = this.clans;
    if (!p.clanId) throw new C.GameError("You're not in a clan.");
    const id = p.clanId;
    const st = K.load(id);
    K.log(st, `${p.ch.name} left.`);
    K.store(id, st);
    K.remove(p.userId, id);
    if (this.store.q.clanById.get(id)) this.clanSystem(id, `${p.ch.name} left the clan.`);
    this.broadcastOnline();
  },

  'clan.kick'(p, { name }) {
    const K = this.clans;
    const me = K.requireMember(p, 'officer');
    const { row, m } = K.target(p, name);
    if (row.user_id === p.userId) throw new C.GameError('Use Leave instead.');
    if (lvl(m.rank) >= lvl(me.rank)) throw new C.GameError('You can only remove members ranked below you.');
    const st = K.load(p.clanId);
    K.log(st, `${p.ch.name} removed ${row.name}.`);
    K.store(p.clanId, st);
    K.remove(row.user_id, p.clanId);
    this.notify(row.name, 'You were removed from your clan.');
    this.clanSystem(p.clanId, `${row.name} was removed from the clan.`);
    this.broadcastOnline();
  },

  'clan.rank'(p, { name, rank }) {
    const K = this.clans;
    const me = K.requireMember(p, 'officer');
    if (!RANKS.includes(rank) || rank === 'leader') throw new C.GameError('Unknown rank.');
    const { row, m } = K.target(p, name);
    if (row.user_id === p.userId) throw new C.GameError("You can't change your own rank.");
    if (m.rank === 'leader') throw new C.GameError('Hand over leadership instead.');
    if (me.rank !== 'leader' && (lvl(rank) >= 2 || lvl(m.rank) >= 2)) throw new C.GameError('Only the leader can appoint or demote Officers, the General and the Treasurer.');
    const st = K.load(p.clanId);
    if (ONE_PER_CLAN.includes(rank)) {
      const holder = K.q.members.all(p.clanId).find(x => x.rank === rank && x.user_id !== row.user_id);
      if (holder) { K.q.setRank.run('officer', holder.user_id); K.log(st, `${holder.name} steps down as ${RANK_NAMES[rank]} and is now an Officer.`); }
    }
    K.q.setRank.run(rank, row.user_id);
    K.log(st, `${p.ch.name} made ${row.name} ${RANK_NAMES[rank]}.`);
    K.store(p.clanId, st);
    this.clanSystem(p.clanId, `${row.name} is now ${ONE_PER_CLAN.includes(rank) ? 'the' : rank === 'officer' ? 'an' : 'a'} ${RANK_NAMES[rank]}.`);
  },

  'clan.lead'(p, { name }) {
    const K = this.clans;
    K.requireMember(p, 'leader');
    const { row } = K.target(p, name);
    if (row.user_id === p.userId) throw new C.GameError('You already lead the clan.');
    K.q.setRank.run('officer', p.userId);
    K.q.setRank.run('leader', row.user_id);
    this.store.q.setClanLeader.run(row.name, p.clanId);
    this.clanSystem(p.clanId, `${p.ch.name} handed leadership to ${row.name}.`);
  },

  'clan.settings'(p, { open, motd }) {
    const K = this.clans;
    const me = K.requireMember(p, 'officer');
    const st = K.load(p.clanId);
    if (open !== undefined) {
      if (me.rank !== 'leader') throw new C.GameError('Only the leader can change who may join.');
      st.open = !!open;
    }
    if (motd !== undefined) st.motd = String(motd).replace(/\s+/g, ' ').trim().slice(0, 160);
    K.store(p.clanId, st);
    for (const o of this.online.values()) if (o.clanId === p.clanId) this.sendState(o);
  },

  'clan.donate'(p, { gold, item, qty }) {
    const K = this.clans;
    const m = K.requireMember(p);
    const st = K.load(p.clanId);
    let value = 0, what;
    if (item) {
      const it = ITEMS[item];
      if (!it || it.type !== 'material') throw new C.GameError('Only gold and materials can be donated.');
      const n = Number(qty);
      if (!Number.isInteger(n) || n < 1 || n > 9999) throw new C.GameError('Amount must be a whole number.');
      C.removeItem(p.ch, item, n);
      st.treasury.mats[item] = (st.treasury.mats[item] || 0) + n;
      value = it.price * n; what = `${n} × ${it.name}`;
    } else {
      const g = Number(gold);
      if (!Number.isInteger(g) || g < 1) throw new C.GameError('Gold must be a whole number.');
      if (p.ch.gold < g) throw new C.GameError('Not enough gold.');
      p.ch.gold -= g;
      st.treasury.gold += g;
      value = g; what = `${g} gold`;
    }
    const merit = Math.floor(value / 10);
    m.merit += merit; m.donated += value; m.donated_week += value;
    K.saveMember(m);
    K.log(st, `${p.ch.name} donated ${what}.`);
    K.addClanXp(p.clanId, st, Math.floor(value / 2));
    K.store(p.clanId, st);
    if (st.paused) K.tick(p.clanId); // try to pay overdue upkeep
    p.send({ t: 'toast', message: `Donated ${what}.${merit ? ` +${merit} Merit.` : ''}` });
    for (const o of this.online.values()) if (o.clanId === p.clanId && o !== p) this.sendState(o);
  },

  'clan.build'(p, { target }) {
    const K = this.clans;
    const me = K.requireMember(p, 'officer');
    if (me.rank !== 'leader' && me.rank !== 'treasurer') throw new C.GameError('Only the Leader and the Treasurer can spend the treasury.');
    const st = K.load(p.clanId);
    const pay = (gold, mats) => {
      if (st.treasury.gold < gold) throw new C.GameError(`The treasury needs ${gold} gold.`);
      for (const [id, n] of Object.entries(mats)) {
        if ((st.treasury.mats[id] || 0) < n) throw new C.GameError(`The treasury needs ${n} × ${ITEMS[id].name}.`);
      }
      st.treasury.gold -= gold;
      for (const [id, n] of Object.entries(mats)) { st.treasury.mats[id] -= n; if (!st.treasury.mats[id]) delete st.treasury.mats[id]; }
    };
    let msg;
    if (target === 'tier') {
      if (st.tier >= MAX_TIER) throw new C.GameError('Your castle is already a Citadel.');
      const next = TIERS[st.tier + 1];
      if (st.level < next.clanLevel) throw new C.GameError(`The clan must be level ${next.clanLevel} to build a ${next.name}.`);
      pay(next.gold, next.mats);
      st.tier += 1;
      msg = `The clan castle grew into a ${next.name}!`;
    } else if (WINGS[target]) {
      const cur = st.wings[target] || 0;
      if (cur === 0 && Object.keys(st.wings).length >= st.tier + 1) throw new C.GameError('No free wing slots. Upgrade the castle first.');
      if (cur >= st.tier) throw new C.GameError(`Upgrade the castle to raise the ${WINGS[target].name} further.`);
      const cost = wingCost(cur + 1);
      pay(cost.gold, { [WINGS[target].mat]: cost.mat });
      st.wings[target] = cur + 1;
      msg = cur ? `${WINGS[target].name} raised to level ${cur + 1}.` : `Built the ${WINGS[target].name}.`;
    } else throw new C.GameError('Unknown building.');
    K.log(st, `${p.ch.name}: ${msg}`);
    K.store(p.clanId, st);
    this.clanSystem(p.clanId, msg);
    if (target === 'tier') {
      const clan = this.store.q.clanById.get(p.clanId);
      this.systemChat(`${clan.name} [${clan.tag}] raised their castle to a ${TIERS[st.tier].name}!`);
    }
  },

  // Rest at the clan castle: free, and it becomes where you wake if you fall.
  'clan.rest'(p) {
    const K = this.clans;
    K.requireMember(p);
    C.rest(p.ch);
    p.ch.restSpot = 'clan_castle';
    const got = require('./energy').innBonus(p.ch, this.now()); // shares the inn's "well rested" timer
    p.send({ t: 'toast', message: 'You rest in your clan castle. You will wake here if you fall.' + (got ? ` Well rested: +${got} energy.` : '') });
  },

  'clan.vault.put'(p, { item, qty }) {
    const K = this.clans;
    K.requireMember(p);
    const it = ITEMS[item];
    if (!it) throw new C.GameError('Unknown item.');
    if (it.clanBound) throw new C.GameError('Clan shop items stay with you.');
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 1 || n > 9999) throw new C.GameError('Amount must be a whole number.');
    const st = K.load(p.clanId);
    st.vault = st.vault || {};
    Clans.assertFree(p.ch, item, n);
    if (!st.vault[item] && Object.keys(st.vault).length >= vaultCap(st)) throw new C.GameError('The clan vault is full. Build or raise the Vault wing.');
    C.removeItem(p.ch, item, n);
    st.vault[item] = (st.vault[item] || 0) + n;
    K.log(st, `${p.ch.name} put ${n} × ${it.name} in the vault.`);
    K.store(p.clanId, st);
    p.send({ t: 'toast', message: `Stored ${n} × ${it.name}.` });
    for (const o of this.online.values()) if (o.clanId === p.clanId && o !== p) this.sendState(o);
  },

  'clan.vault.take'(p, { item, qty }) {
    const K = this.clans;
    const m = K.requireMember(p, 'member');
    const st = K.load(p.clanId);
    st.vault = st.vault || {};
    const n = Number(qty);
    if (!Number.isInteger(n) || n < 1) throw new C.GameError('Amount must be a whole number.');
    if ((st.vault[item] || 0) < n) throw new C.GameError("The vault doesn't have that many.");
    const officer = rankAtLeast(m.rank, 'officer');
    const day = dayOf(this.now());
    if (m.taken_day !== day) { m.taken_day = day; m.taken = 0; }
    if (!officer && m.taken + n > VAULT_DAILY) throw new C.GameError(`Members can take ${VAULT_DAILY} items a day from the vault (${VAULT_DAILY - m.taken} left today).`);
    if (!C.addItem(p.ch, item, n)) throw new C.GameError('Your bag is full.');
    st.vault[item] -= n;
    if (!st.vault[item]) delete st.vault[item];
    if (!officer) { m.taken += n; K.saveMember(m); }
    K.log(st, `${p.ch.name} took ${n} × ${ITEMS[item].name} from the vault.`);
    K.store(p.clanId, st);
    p.send({ t: 'toast', message: `Took ${n} × ${ITEMS[item].name}.` });
    for (const o of this.online.values()) if (o.clanId === p.clanId && o !== p) this.sendState(o);
  },

  // ---- armory: members give gear, the clan lends it out, officials can recall it ----
  'clan.armory.give'(p, { item }) {
    const K = this.clans;
    const m = K.requireMember(p);
    const it = ITEMS[item];
    if (!it || !GEAR_SLOTS.includes(it.type)) throw new C.GameError('Only weapons, armor and charms go in the armory.');
    if (it.clanBound) throw new C.GameError('Clan shop items stay with you.');
    if (it.unique) throw new C.GameError("A One of One can't be given to the armory.");
    Clans.assertFree(p.ch, item, 1);
    C.removeItem(p.ch, item, 1);
    const st = K.load(p.clanId);
    st.armory = st.armory || {};
    st.armory[item] = (st.armory[item] || 0) + 1;
    const merit = Math.floor((it.price || 0) / 10);
    m.merit += merit; m.donated += it.price || 0; m.donated_week += it.price || 0;
    K.saveMember(m);
    K.log(st, `${p.ch.name} gave ${it.name} to the armory.`);
    K.store(p.clanId, st);
    K.refresh(p.clanId, p);
    p.send({ t: 'toast', message: `Gave ${it.name} to the armory.${merit ? ` +${merit} Merit.` : ''}` });
  },

  'clan.armory.borrow'(p, { item }) {
    const K = this.clans;
    K.requireMember(p, 'member');
    const st = K.load(p.clanId);
    st.armory = st.armory || {}; st.loans = st.loans || {};
    K.lend(st, p.userId, p.ch.name, item);
    K.log(st, `${p.ch.name} borrowed ${ITEMS[item].name}.`);
    K.store(p.clanId, st);
    K.refresh(p.clanId, p);
    p.send({ t: 'toast', message: `Borrowed ${ITEMS[item].name}. It goes back to the armory if you leave the clan.` });
  },

  'clan.armory.lend'(p, { item, name }) {
    const K = this.clans;
    K.requireMember(p, 'officer');
    const { row } = K.target(p, name);
    const st = K.load(p.clanId);
    st.armory = st.armory || {}; st.loans = st.loans || {};
    K.lend(st, row.user_id, row.name, item);
    K.log(st, `${p.ch.name} lent ${ITEMS[item].name} to ${row.name}.`);
    K.store(p.clanId, st);
    K.refresh(p.clanId, p);
    this.notify(row.name, `${p.ch.name} lent you ${ITEMS[item].name} from the clan armory.`);
  },

  'clan.armory.return'(p, { item }) {
    const K = this.clans;
    K.requireMember(p);
    const st = K.load(p.clanId);
    st.armory = st.armory || {}; st.loans = st.loans || {};
    if (!K.recall(st, p.userId, item, 'returned')) throw new C.GameError("You don't have that on loan.");
    K.store(p.clanId, st);
    K.refresh(p.clanId, p);
  },

  'clan.armory.recall'(p, { name, item }) {
    const K = this.clans;
    K.requireMember(p, 'officer');
    const { row } = K.target(p, name);
    const st = K.load(p.clanId);
    st.armory = st.armory || {}; st.loans = st.loans || {};
    const ids = item ? [item] : Object.keys((st.loans[row.user_id] || {}).items || {});
    let n = 0;
    for (const id of ids) while (st.loans[row.user_id] && st.loans[row.user_id].items[id] && K.recall(st, row.user_id, id, `recalled by ${p.ch.name}`)) { n++; if (item) break; }
    if (!n) throw new C.GameError(`${row.name} has nothing on loan${item ? ' of that kind' : ''}.`);
    K.store(p.clanId, st);
    K.refresh(p.clanId, p);
    this.notify(row.name, `${p.ch.name} recalled clan gear to the armory.`);
  },

  'clan.shop.buy'(p, { item }) {
    const K = this.clans;
    const m = K.requireMember(p);
    const it = CLAN_ITEMS[item];
    if (!it) throw new C.GameError('The clan shop has no such item.');
    const st = K.load(p.clanId);
    if ((st.wings.store || 0) < it.store) throw new C.GameError(`Needs Merit Store level ${it.store}.`);
    if (m.merit < it.merit) throw new C.GameError(`You need ${it.merit} Merit.`);
    if (!C.addItem(p.ch, item, 1)) throw new C.GameError('Your bag is full.');
    m.merit -= it.merit;
    K.saveMember(m);
    p.send({ t: 'toast', message: `Got ${it.name}.` });
  },
};

module.exports = { PERKS, Clans, HANDLERS, RULES, RANKS, RANK_NAMES, ARMORY_LOAN_MAX, TIERS, WINGS, CLAN_ITEMS, WEEK, DAY, VAULT_BASE, VAULT_DAILY, xpForClanLevel };
