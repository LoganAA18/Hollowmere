'use strict';
// Staff tools (Logan, 2026-12-19): roles for chosen players, moderation (warn, mute, kick,
// ban) and a dev kit for testing (spawn monsters, give items, gold, XP, teleport...).
//
// Roles live on the ACCOUNT, so a ban or a role covers all of an account's characters.
//   player    everyone
//   mod       moderators: look players up, warn, mute, kick, ban up to 7 days, clear chat, teleport
//   admin     everything a mod can do + the dev kit (on the live server too), permanent bans, making mods
//   owner     everything + making admins. Set with HOLLOWMERE_OWNER or tools/admin/set-role.js
//
// Staff type commands in chat ("/ban Bram 1d spamming") or use the Staff tab, which sends
// the same commands. Every staff action is written to the staff log (mod_log table), so
// staff can be held to account too.
//
// Logan (2026-12-19): moderators can teleport, and admins keep the dev kit on the live server.

const D = require('./data');
const C = require('./character');
const Combat = require('./combat');
const Energy = require('./energy');
const Gear = require('./gear');
const CI = require('./custom-items');
const Q = require('./quests');

const ROLES = ['player', 'mod', 'admin', 'owner'];
const RANK = Object.fromEntries(ROLES.map((r, i) => [r, i]));
const ROLE_NAME = { player: 'Player', mod: 'Moderator', admin: 'Admin', owner: 'Owner' };
const BADGE = { mod: 'MOD', admin: 'GM', owner: 'GM' };
const MOD_MAX_BAN_MS = 7 * 24 * 3600e3;
const UNIT_MS = { m: 60e3, h: 3600e3, d: 24 * 3600e3, w: 7 * 24 * 3600e3 };

class StaffError extends C.GameError {}
const fail = msg => { throw new StaffError(msg); };

// "30m", "2h", "1d", "1w" -> ms; "perm" -> Infinity.
function parseDuration(s) {
  s = String(s || '').toLowerCase();
  if (['perm', 'permanent', 'forever'].includes(s)) return Infinity;
  const m = s.match(/^(\d{1,4})([mhdw])$/);
  if (!m || Number(m[1]) < 1) return null;
  return Number(m[1]) * UNIT_MS[m[2]];
}
function showDuration(ms) {
  if (ms === Infinity) return 'for good';
  for (const [u, n] of [['week', UNIT_MS.w], ['day', UNIT_MS.d], ['hour', UNIT_MS.h], ['minute', UNIT_MS.m]]) {
    if (ms >= n && ms % n === 0) { const k = ms / n; return `for ${k} ${u}${k > 1 ? 's' : ''}`; }
  }
  return `for ${Math.round(ms / UNIT_MS.m)} minutes`;
}
const until = (now, ms) => (ms === Infinity ? -1 : now + ms); // -1 in the database = never ends
const isActive = (t, now) => t === -1 || (t != null && t > now);
const whenEnds = (t, now) => (t === -1 ? 'never ends' : `ends in ${Math.max(1, Math.ceil((t - now) / UNIT_MS.m))} min`);

function int(v, min, max, label) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
  return n;
}
const find = (table, q) => {
  q = String(q || '').toLowerCase();
  if (!q) return null;
  if (table[q]) return q;
  const hits = Object.keys(table).filter(id => id.toLowerCase() === q || String(table[id].name || '').toLowerCase() === q);
  return hits.length === 1 ? hits[0] : null;
};
const search = (table, q, max = 30) => {
  q = String(q || '').toLowerCase();
  return Object.entries(table).filter(([id, v]) => !q || id.toLowerCase().includes(q) || String(v.name || '').toLowerCase().includes(q)).slice(0, max);
};

class Staff {
  constructor(world, { owner = process.env.HOLLOWMERE_OWNER } = {}) {
    this.world = world;
    this.ownerName = owner ? String(owner).toLowerCase() : null; // that account is always Owner, even if made later
  }
  get q() { return this.world.store.q; }
  now() { return this.world.now(); }

  // ---- account lookups ----
  account(id) { return id == null || !this.q.userById ? null : this.q.userById.get(id); }
  roleOf(accountId) {
    const u = this.account(accountId);
    if (u && this.ownerName && String(u.username).toLowerCase() === this.ownerName) return 'owner';
    return u && ROLES.includes(u.role) ? u.role : 'player';
  }
  rank(p) { return RANK[p.role || 'player'] || 0; }
  // Is the account banned right now? Returns { until, reason } or null.
  banOf(accountId) {
    const u = this.account(accountId);
    return u && isActive(u.banned_until, this.now()) ? { until: u.banned_until, reason: u.ban_reason || '' } : null;
  }
  banText(ban) {
    return `This account is banned${ban.until === -1 ? '' : ` until ${new Date(ban.until).toUTCString()}`}.${ban.reason ? ` Reason: ${ban.reason}` : ''}`;
  }
  mutedUntil(p) {
    const u = this.account(p.accountId);
    return u && isActive(u.muted_until, this.now()) ? u.muted_until : null;
  }
  // Throws if the player is muted (chat, pub chat).
  assertCanChat(p) {
    const t = this.mutedUntil(p);
    if (t) fail(`You are muted (${whenEnds(t, this.now())}).`);
  }
  // What the client needs: your role, and whether the dev kit is on for you.
  view(p) {
    const role = p.role || 'player';
    if (role === 'player') return null;
    return { role, name: ROLE_NAME[role], devKit: this.devKitFor(p), editors: this.rank(p) >= RANK.admin, maps: this.world.maps.list ? this.world.maps.list() : [] };
  }
  devKitFor(p) { return this.rank(p) >= RANK.admin; }
  badge(p) { return BADGE[p.role] || null; }

  log(p, action, target, detail = '') {
    if (this.q.insertModLog) this.q.insertModLog.run(this.now(), p.ch ? p.ch.name : '?', p.accountId ?? null, action, target || '', String(detail).slice(0, 300));
  }

  // A target by character name ("me" = you). Returns { name, accountId, role, online } or fails.
  target(p, name, { online = false } = {}) {
    if (!name) fail('Name a player.');
    if (String(name).toLowerCase() === 'me') name = p.ch.name;
    const row = this.q.charByName.get(String(name));
    if (!row) fail(`No character named ${name}.`);
    const o = [...this.world.online.values()].find(x => x.ch && x.ch.name.toLowerCase() === row.name.toLowerCase()) || null;
    if (online && !o) fail(`${row.name} isn't online.`);
    const accountId = row.account_id ?? row.user_id;
    return { name: row.name, accountId, role: this.roleOf(accountId), online: o, row };
  }
  // Moderation only goes downhill: you can't act on someone of your rank or higher.
  outranks(p, t) {
    if (t.accountId === p.accountId) fail("You can't use that on your own account.");
    if (this.rank(p) <= RANK[t.role]) fail(`${t.name} is ${ROLE_NAME[t.role] === 'Admin' ? 'an' : 'a'} ${ROLE_NAME[t.role]}; you can't do that to them.`);
  }
  // Every online character of an account.
  onlineOf(accountId) { return [...this.world.online.values()].filter(o => o.accountId === accountId); }
  kickAccount(accountId, reason) {
    for (const o of this.onlineOf(accountId)) {
      o.send({ t: 'kicked', reason });
      this.world.disconnect(o.userId, o.send);
      o.close && o.close();
    }
  }

  // ---- staff web pages (map editor, item editor) ----
  // Who may open a staff page: the map editor and the item editor are for admins and up.
  canUseEditors(accountId) { return accountId != null && !this.banOf(accountId) && RANK[this.roleOf(accountId)] >= RANK.admin; }

  // The item editor page (/items/) talks to this over POST /api/items. Returns the JSON reply.
  itemApi(accountId, body) {
    if (!this.canUseEditors(accountId)) return { status: 403, body: { error: 'The item editor is for admins. Sign in to the game with an admin account first.' } };
    const items = this.world.customItems;
    const who = (this.account(accountId) || {}).username || `#${accountId}`;
    const logIt = (action, target, detail) => { if (this.q.insertModLog) this.q.insertModLog.run(this.now(), who, accountId, action, target, String(detail).slice(0, 300)); };
    try {
      const action = String(body.action || 'list');
      if (action === 'list') return { status: 200, body: { you: who, role: this.roleOf(accountId), items: items.list(), content: CI.editorContent() } };
      if (action === 'save') {
        const isNew = !(body.item && body.item.id);
        const saved = items.save(body.item, who, this.now());
        logIt(isNew ? 'item.create' : 'item.edit', saved.id, `${saved.name} (${saved.rarity} ${saved.type}, Lv ${saved.level})`);
        this.world.broadcastContent();
        return { status: 200, body: { item: saved, items: items.list(), content: CI.editorContent() } };
      }
      if (action === 'retire' || action === 'restore') {
        const saved = items.setRetired(body.id, action === 'retire', this.now());
        logIt(`item.${action}`, saved.id, saved.name);
        this.world.broadcastContent();
        return { status: 200, body: { item: saved, items: items.list(), content: CI.editorContent() } };
      }
      return { status: 400, body: { error: 'Unknown action.' } };
    } catch (e) {
      if (e instanceof CI.ItemError) return { status: 400, body: { error: e.message } };
      throw e;
    }
  }

  // The quest editor page (/quests/) talks to this over POST /api/quests. Returns the JSON reply.
  questApi(accountId, body) {
    if (!this.canUseEditors(accountId)) return { status: 403, body: { error: 'The quest editor is for admins. Sign in to the game with an admin account first.' } };
    const quests = this.world.quests;
    const who = (this.account(accountId) || {}).username || `#${accountId}`;
    const logIt = (action, target, detail) => { if (this.q.insertModLog) this.q.insertModLog.run(this.now(), who, accountId, action, target, String(detail).slice(0, 300)); };
    const known = () => quests.rows;
    const withChecks = e => ({ ...e, checks: Q.checks(e, quests.directory(), known(), e.id), suggest: Q.suggest(e) });
    const all = () => quests.list().map(withChecks);
    const refreshPlayers = () => { for (const o of this.world.online.values()) if (o.ch) this.world.sendState(o); };
    try {
      const action = String(body.action || 'list');
      if (action === 'list') return { status: 200, body: { you: who, role: this.roleOf(accountId), quests: all(), content: Q.editorContent(quests), tester: this.testerChar(accountId) } };
      if (action === 'check') { // warnings for an unsaved draft
        const dir = quests.directory();
        const data = Q.normalize(body.quest, dir, known(), body.quest && body.quest.id ? String(body.quest.id) : null);
        return { status: 200, body: { checks: Q.checks(data, dir, known(), body.quest && body.quest.id ? String(body.quest.id) : null), suggest: Q.suggest(data) } };
      }
      if (action === 'save') {
        const isNew = !(body.quest && body.quest.id);
        const saved = quests.save(body.quest, who, this.now());
        logIt(isNew ? 'quest.create' : 'quest.edit', saved.id, `${saved.name} (${saved.status}, Lv ${saved.level.min}-${saved.level.max}, ${saved.objectives.length} objectives)`);
        refreshPlayers();
        return { status: 200, body: { quest: withChecks(saved), quests: all() } };
      }
      if (action === 'status') {
        const saved = quests.setStatus(body.id, String(body.status || ''), this.now());
        logIt(`quest.${saved.status}`, saved.id, saved.name);
        refreshPlayers();
        return { status: 200, body: { quest: withChecks(saved), quests: all() } };
      }
      if (action === 'import') { // a list of quests from "Export": new copies, as drafts
        const list = Array.isArray(body.quests) ? body.quests.slice(0, 200) : [];
        if (!list.length) return { status: 400, body: { error: 'Nothing to import.' } };
        const made = [];
        for (const raw of list) {
          const { id, author, created, updated, checks, suggest, ...rest } = raw || {};
          try { made.push(quests.save({ ...rest, status: 'draft', requires: (rest.requires || []).filter(r => quests.rows.has(r)), next: quests.rows.has(rest.next) ? rest.next : '' }, who, this.now()).id); }
          catch (e) { if (e instanceof Q.QuestError) return { status: 400, body: { error: `"${(raw && raw.name) || '?'}": ${e.message}${made.length ? ` (${made.length} imported before it)` : ''}`, quests: all() } }; throw e; }
        }
        logIt('quest.import', made.join(', ').slice(0, 120), `${made.length} quests`);
        return { status: 200, body: { imported: made, quests: all() } };
      }
      if (action === 'test') { // try a quest on the character you are playing right now
        const p = [...this.world.online.values()].find(o => o.accountId === accountId && o.ch);
        if (!p) return { status: 400, body: { error: 'Sign in to the game with one of your characters first (keep it open in another tab).' } };
        const id = String(body.id || ''), op = String(body.op || '');
        if (!quests.get(id)) return { status: 400, body: { error: 'Save the quest first.' } };
        if (p.battle && !p.battle.over) return { status: 400, body: { error: `${p.ch.name} is in a fight. Finish it first.` } };
        let msg;
        if (op === 'give') { quests.accept(p.ch, id, { tester: true, now: this.now(), force: true }); msg = `${p.ch.name} has the quest now. Check the journal in the game.`; }
        else if (op === 'finish') { quests.forceDone(p.ch, id); msg = `Every objective is marked done for ${p.ch.name}. Hand it in to the NPC to test the rewards.`; }
        else if (op === 'reset') { quests.reset(p.ch, id); msg = `${p.ch.name} can take the quest again from the start.`; }
        else return { status: 400, body: { error: 'Unknown test.' } };
        logIt(`quest.test.${op}`, id, p.ch.name);
        this.world.save(p); this.world.sendState(p);
        return { status: 200, body: { message: msg, tester: this.testerChar(accountId) } };
      }
      return { status: 400, body: { error: 'Unknown action.' } };
    } catch (e) {
      if (e instanceof Q.QuestError) return { status: 400, body: { error: e.message } };
      throw e;
    }
  }
  // The character an admin is playing (quest tests run on it), with its quest log.
  testerChar(accountId) {
    const p = [...this.world.online.values()].find(o => o.accountId === accountId && o.ch);
    if (!p) return null;
    const L = p.ch.quests || {};
    return { name: p.ch.name, level: p.ch.level, active: Object.keys(L.active || {}), done: Object.keys(L.done || {}) };
  }

  // ---- entry point: "/cmd args..." from chat or the Staff tab ----
  run(p, text) {
    const out = [];
    const say = line => out.push(line);
    const [rawCmd, ...args] = String(text || '').trim().replace(/^\//, '').split(/\s+/);
    const name = (rawCmd || '').toLowerCase();
    const cmd = COMMANDS[ALIASES[name] || name];
    try {
      if (this.rank(p) < RANK.mod) fail('Unknown command.');
      if (!cmd) fail(`No command /${name}. Type /help for the list.`);
      if (this.rank(p) < RANK[cmd.role]) fail(`/${name} needs ${cmd.role === 'owner' ? 'the Owner' : `an ${ROLE_NAME[cmd.role]}`}.`);
      cmd.run.call(this, p, args, say);
      if (cmd.logged !== false) this.log(p, ALIASES[name] || name, args[0] && cmd.target !== false ? args[0] : '', args.join(' '));
    } catch (e) {
      if (!(e instanceof C.GameError)) throw e;
      out.push({ error: e.message });
    }
    p.send({ t: 'staff.out', cmd: name, lines: out.map(l => (typeof l === 'string' ? { text: l } : l)) });
  }
}

// Shortcut: the reason is everything after the fixed arguments.
const reasonFrom = (args, i) => args.slice(i).join(' ').slice(0, 200);
// Runs fn on a character (online or offline) and saves it.
function onChar(staff, p, name, fn) {
  const t = staff.target(p, name);
  let result;
  staff.world.withCharByName(t.name, ch => { result = fn(ch, t); });
  return { t, result };
}

const ALIASES = { tp: 'teleport', '?': 'help', fill: 'heal', lvl: 'level', who: 'whois', announce: 'say' };

const COMMANDS = {
  // ---------------- everyone on staff ----------------
  help: { role: 'mod', logged: false, usage: '/help', help: 'This list.', run(p, args, say) {
    for (const [id, c] of Object.entries(COMMANDS)) {
      if (this.rank(p) < RANK[c.role] || (c.devKit && !this.devKitFor(p))) continue;
      say(`${c.usage}  ${c.help}`);
    }
  } },

  whois: { role: 'mod', logged: false, usage: '/who Name', help: 'Account, characters, status and where they are.', run(p, [name], say) {
    const t = this.target(p, name);
    const now = this.now(), u = this.account(t.accountId) || {};
    say(`${t.name}: ${ROLE_NAME[t.role]}${t.online ? ', online' : ', offline'}. Account #${t.accountId} (${u.username || '?'}).`);
    const chars = this.q.charsByAccount.all(t.accountId).map(r => { const ch = C.load(r.data); return `${ch.name} Lv ${ch.level} ${C.title(ch)}`; });
    say(`Characters: ${chars.join(', ')}.`);
    const ch = t.online ? t.online.ch : C.load(t.row.data);
    say(`Gold ${ch.gold} carried, ${ch.bank || 0} banked. ${ch.pos ? `On ${ch.pos.map} at ${ch.pos.x},${ch.pos.y}.` : ''}`);
    if (isActive(u.banned_until, now)) say({ error: `Banned (${whenEnds(u.banned_until, now)}). ${u.ban_reason || ''}` });
    if (isActive(u.muted_until, now)) say({ error: `Muted (${whenEnds(u.muted_until, now)}). ${u.mute_reason || ''}` });
    const recent = this.q.modLogFor ? this.q.modLogFor.all(t.name, t.name, 5) : [];
    for (const r of recent) say(`  ${new Date(r.ts).toISOString().slice(0, 16).replace('T', ' ')} ${r.staff}: /${r.action} ${r.detail}`);
  } },

  warn: { role: 'mod', usage: '/warn Name reason', help: 'Sends the player a warning they must read.', run(p, args, say) {
    const t = this.target(p, args[0], { online: true }); this.outranks(p, t);
    const reason = reasonFrom(args, 1) || 'Please follow the rules.';
    t.online.send({ t: 'staff.warning', from: p.ch.name, text: reason });
    say(`Warned ${t.name}: ${reason}`);
  } },

  mute: { role: 'mod', usage: '/mute Name 30m reason', help: 'Stops them chatting (m, h, d, w).', run(p, args, say) {
    const t = this.target(p, args[0]); this.outranks(p, t);
    const ms = parseDuration(args[1]);
    if (!ms || ms === Infinity) fail('Give a time like 10m, 2h or 1d.');
    const reason = reasonFrom(args, 2);
    this.q.setMute.run(until(this.now(), ms), reason, t.accountId);
    for (const o of this.onlineOf(t.accountId)) o.send({ t: 'staff.warning', from: p.ch.name, text: `You are muted ${showDuration(ms)}.${reason ? ` Reason: ${reason}` : ''}` });
    say(`${t.name} is muted ${showDuration(ms)}.`);
  } },
  unmute: { role: 'mod', usage: '/unmute Name', help: 'Lets them chat again.', run(p, [name], say) {
    const t = this.target(p, name);
    this.q.setMute.run(null, null, t.accountId);
    say(`${t.name} can chat again.`);
  } },

  kick: { role: 'mod', usage: '/kick Name reason', help: 'Signs them out (they can come back).', run(p, args, say) {
    const t = this.target(p, args[0], { online: true }); this.outranks(p, t);
    const reason = reasonFrom(args, 1);
    this.kickAccount(t.accountId, `You were signed out by a moderator.${reason ? ` Reason: ${reason}` : ''}`);
    say(`Kicked ${t.name}.`);
  } },

  ban: { role: 'mod', usage: '/ban Name 1d reason', help: 'Bans the whole account (mods up to 7d; admins also "perm").', run(p, args, say) {
    const t = this.target(p, args[0]); this.outranks(p, t);
    const ms = parseDuration(args[1]);
    if (!ms) fail('Give a time like 1h, 3d, 1w or perm.');
    if (ms > MOD_MAX_BAN_MS && this.rank(p) < RANK.admin) fail('Moderators can ban for up to 7 days. Ask an admin for longer.');
    const reason = reasonFrom(args, 2);
    if (!reason) fail('Give a reason; the player sees it.');
    this.q.setBan.run(until(this.now(), ms), reason, t.accountId);
    this.kickAccount(t.accountId, `You have been banned ${showDuration(ms)}. Reason: ${reason}`);
    say(`${t.name}'s account is banned ${showDuration(ms)}.`);
  } },
  unban: { role: 'mod', usage: '/unban Name', help: 'Lifts a ban.', run(p, [name], say) {
    const t = this.target(p, name);
    const ban = this.banOf(t.accountId);
    if (!ban) fail(`${t.name} isn't banned.`);
    if (ban.until === -1 && this.rank(p) < RANK.admin) fail('Only an admin can lift a permanent ban.');
    this.q.setBan.run(null, null, t.accountId);
    say(`${t.name}'s ban is lifted.`);
  } },

  clearchat: { role: 'mod', usage: '/clearchat Name', help: "Deletes their last day of public chat.", run(p, [name], say) {
    const t = this.target(p, name);
    const n = this.q.deleteChatBy.run(t.name, this.now() - UNIT_MS.d).changes;
    this.world.broadcast({ t: 'chat.history', channel: 'global', messages: this.world.chatHistory('global') });
    say(`Removed ${n} message${n === 1 ? '' : 's'} by ${t.name}.`);
  } },

  log: { role: 'mod', logged: false, usage: '/log [Name]', help: 'The staff log (all, or about one player).', run(p, [name], say) {
    const rows = name ? this.q.modLogFor.all(name, name, 30) : this.q.recentModLog.all(30);
    if (!rows.length) say('Nothing logged yet.');
    for (const r of rows) say(`${new Date(r.ts).toISOString().slice(0, 16).replace('T', ' ')} ${r.staff}: /${r.action} ${r.detail}`);
  } },

  // ---------------- admins ----------------
  say: { role: 'admin', target: false, usage: '/say message', help: 'Server announcement to everyone.', run(p, args, say) {
    const text = args.join(' ').slice(0, 200);
    if (!text) fail('Say what?');
    this.world.systemChat(`[Announcement] ${text}`);
    this.world.broadcast({ t: 'toast', message: text });
    say('Announced.');
  } },

  setrole: { role: 'admin', usage: '/setrole Name role', help: 'player, mod, admin (admins need the Owner).', run(p, [name, role], say) {
    role = String(role || '').toLowerCase();
    if (!['player', 'mod', 'admin'].includes(role)) fail('Roles: player, mod, admin.');
    const t = this.target(p, name); this.outranks(p, t);
    if (RANK[role] >= this.rank(p)) fail('Only the Owner can make admins.');
    this.q.setRole.run(role, t.accountId);
    for (const o of this.onlineOf(t.accountId)) { o.role = role; this.world.sendState(o); o.send({ t: 'toast', message: `You are now ${role === 'player' ? 'a regular player' : `${role === 'admin' ? 'an' : 'a'} ${ROLE_NAME[role]}`}.` }); }
    say(`${t.name}'s account is now ${ROLE_NAME[role]}.`);
  } },

  goto: { role: 'mod', usage: '/goto Name', help: 'Teleports you to a player.', run(p, [name], say) {
    const t = this.target(p, name, { online: true });
    if (t.online === p) fail("That's you.");
    moveTo(this.world, p, t.online.ch.pos.map, t.online.ch.pos.x, t.online.ch.pos.y);
    say(`You step next to ${t.name}.`);
  } },
  summon: { role: 'mod', usage: '/summon Name', help: 'Brings a player to you.', run(p, [name], say) {
    const t = this.target(p, name, { online: true });
    if (t.online === p) fail("That's you.");
    if (this.world.fighting(t.online)) fail(`${t.name} is in a fight.`);
    moveTo(this.world, t.online, p.ch.pos.map, p.ch.pos.x, p.ch.pos.y);
    t.online.send({ t: 'toast', message: `${p.ch.name} summoned you.` });
    say(`${t.name} is here.`);
  } },
  teleport: { role: 'mod', target: false, usage: '/tp map [x y]', help: 'Teleports you to a map (its start, or a tile).', run(p, [map, x, y], say) {
    const m = this.world.maps.get(String(map || ''));
    if (!m) fail(`No map ${map}.${this.world.maps.list ? ` Maps: ${this.world.maps.list().join(', ')}.` : ''}`);
    let at = m.spawn();
    if (x != null) {
      at = { x: int(x, 0, m.width - 1, 'x'), y: int(y, 0, m.height - 1, 'y') };
      if (m.isSolid(at.x, at.y)) fail("You can't stand there.");
    }
    moveTo(this.world, p, map, at.x, at.y);
    say(`Teleported to ${map} ${at.x},${at.y}.`);
  } },

  endfight: { role: 'admin', usage: '/endfight Name', help: 'Ends a stuck fight with no result.', run(p, [name], say) {
    const t = this.target(p, name, { online: true });
    if (!t.online.battle) fail(`${t.name} isn't in a fight.`);
    const b = t.online.battle;
    if (b.group && !b.over) { Combat.dropPlayer(t.online.ch, b, this.world.rng); t.online.battle = null; this.world.syncBattle(b); }
    t.online.battle = null;
    this.world.sendState(t.online);
    say(`${t.name}'s fight is over.`);
  } },

  // ---------------- dev kit (admins, live server too) ----------------
  spawn: { role: 'admin', devKit: true, target: false, usage: '/spawn monster [level]', help: 'Starts a fight with any monster.', run(p, [id, level], say) {
    const mid = find(D.MONSTERS, id);
    if (!mid) fail(`No monster ${id}. Try /monsters ${id || ''}`.trim());
    if (this.world.fighting(p)) fail("You're already in a fight.");
    if (p.ch.hp <= 0) C.rest(p.ch);
    const lv = level == null ? D.MONSTERS[mid].level : int(level, 1, 100, 'Level');
    const b = Combat.startEncounter(p.ch, mid, lv, 'a staff spawn', this.world.rng);
    if (!b) fail("That monster can't be fought.");
    this.world.joinBattle([p], b);
    say(`Spawned ${D.MONSTERS[mid].name} Lv ${lv}.`);
  } },
  monsters: { role: 'admin', devKit: true, logged: false, usage: '/monsters [search]', help: 'Monster ids.', run(p, [q], say) {
    const hits = search(D.MONSTERS, q, 40);
    say(hits.length ? hits.map(([id, m]) => `${id} (Lv ${m.level})`).join(', ') : 'No match.');
  } },
  items: { role: 'admin', devKit: true, logged: false, usage: '/items [search]', help: 'Item ids.', run(p, [q], say) {
    const hits = search(D.ITEMS, q, 40);
    say(hits.length ? hits.map(([id, it]) => `${id} (${it.name})`).join(', ') : 'No match.');
  } },

  give: { role: 'admin', devKit: true, usage: '/give Name item [qty]', help: 'Gives an item ("me" for yourself).', run(p, [name, id, qty], say) {
    const item = find(D.ITEMS, id);
    if (!item) fail(`No item ${id}. Try /items ${id || ''}`.trim());
    if (D.ITEMS[item].unique) fail('One of One items can only be earned.');
    const n = qty == null ? 1 : int(qty, 1, 999, 'Amount');
    const { t, result } = onChar(this, p, name, ch => C.addItem(ch, item, n));
    if (!result) fail(`${t.name}'s bag is full.`);
    if (t.online && t.online !== p) t.online.send({ t: 'toast', message: `A staff gift: ${n} × ${D.ITEMS[item].name}.` });
    say(`Gave ${t.name} ${n} × ${D.ITEMS[item].name}.`);
  } },
  gear: { role: 'admin', devKit: true, usage: '/gear Name level kind rarity', help: `Gives gear. Kinds: ${Object.keys(Gear.KINDS).join(', ')}.`, run(p, [name, level, kind, rarity], say) {
    const lv = int(level, 1, 100, 'Level');
    if (!Gear.KINDS[kind]) fail(`Kinds: ${Object.keys(Gear.KINDS).join(', ')}.`);
    rarity = String(rarity || 'common').toLowerCase();
    if (!Gear.RARITY[rarity] || rarity === 'oneofone') fail('Rarities: common, uncommon, rare, notable, legendary, mythic.');
    const id = Gear.gearId(Gear.tierFor(lv), kind, rarity);
    const { t, result } = onChar(this, p, name, ch => C.addItem(ch, id, 1));
    if (!result) fail(`${t.name}'s bag is full.`);
    say(`Gave ${t.name} ${D.ITEMS[id].name}.`);
  } },
  gold: { role: 'admin', devKit: true, usage: '/gold Name amount', help: 'Adds gold (negative takes it).', run(p, [name, amount], say) {
    const n = int(amount, -1e9, 1e9, 'Gold');
    const { t, result } = onChar(this, p, name, ch => { ch.gold = Math.max(0, ch.gold + n); return ch.gold; });
    say(`${t.name} now carries ${result} gold.`);
  } },
  xp: { role: 'admin', devKit: true, usage: '/xp Name amount', help: 'Adds XP (levels up as normal).', run(p, [name, amount], say) {
    const n = int(amount, 1, 1e12, 'XP');
    const { t, result } = onChar(this, p, name, ch => C.gainXp(ch, n).length && ch.level);
    say(`Gave ${t.name} ${n} XP.${result ? ` Now level ${result}.` : ''}`);
  } },
  level: { role: 'admin', devKit: true, usage: '/level Name N', help: 'Raises a character to level N (with stat points).', run(p, [name, level], say) {
    const lv = int(level, 2, 100, 'Level');
    const { t, result } = onChar(this, p, name, ch => {
      if (lv <= ch.level) fail(`${ch.name} is already level ${ch.level}. Levels only go up.`);
      let need = -ch.xp; for (let l = ch.level; l < lv; l++) need += C.xpForLevel(l);
      C.gainXp(ch, need);
      return ch.level;
    });
    say(`${t.name} is now level ${result}.`);
  } },
  points: { role: 'admin', devKit: true, usage: '/points Name amount', help: 'Gives unspent stat points.', run(p, [name, amount], say) {
    const n = int(amount, 1, 10000, 'Points');
    const { t } = onChar(this, p, name, ch => { ch.points += n; });
    say(`Gave ${t.name} ${n} stat points.`);
  } },
  heal: { role: 'admin', devKit: true, usage: '/heal Name', help: 'Full HP, MP and energy.', run(p, [name], say) {
    const { t } = onChar(this, p, name, ch => { C.rest(ch); Energy.tick(ch, this.now()); ch.energy = Energy.maxEnergy(ch); ch.energyAt = this.now(); });
    say(`${t.name} is fully restored.`);
  } },
  pet: { role: 'admin', devKit: true, usage: '/pet Name monster [level] [quality]', help: 'Gives a companion.', run(p, [name, id, level, quality], say) {
    const mid = find(D.MONSTERS, id);
    if (!mid) fail(`No monster ${id}.`);
    const qs = D.TAME.qualities.map(x => x.id);
    quality = String(quality || 'common').toLowerCase();
    if (!qs.includes(quality)) fail(`Qualities: ${qs.join(', ')}.`);
    const lv = level == null ? 1 : int(level, 1, 100, 'Level');
    const { t, result } = onChar(this, p, name, ch => {
      const uid = this.now().toString(36) + Math.floor(this.world.rng() * 1e6).toString(36);
      const pet = C.makePet(ch, mid, lv, quality, uid);
      return C.receivePet(ch, pet, uid);
    });
    say(`Gave ${t.name} a ${quality} ${result.nickname} (Lv ${result.level}).`);
  } },
};

// Moves an online player to a tile on a map, telling everyone who needs to know.
function moveTo(world, p, mapId, x, y) {
  if (world.fighting(p)) fail('Finish the fight first.');
  const m = world.maps.get(mapId);
  if (!m) fail('No such map.');
  world.pubs.leave(p);
  world.mapBroadcast(p, { t: 'map.left', name: p.ch.name });
  const from = p.ch.pos ? p.ch.pos.map : null;
  p.ch.pos = { map: mapId, x, y };
  if (from !== mapId) p.send({ t: 'map.travel', from, to: mapId, name: mapId, via: null });
  world.mapJoin(p);
  world.save(p);
}

module.exports = { Staff, StaffError, ROLES, RANK, ROLE_NAME, COMMANDS, parseDuration, showDuration, MOD_MAX_BAN_MS };
