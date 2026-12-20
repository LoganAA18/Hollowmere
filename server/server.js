// HTTP (static client + auth API) and WebSocket (live game) server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const DB = require('./db');
const { World } = require('./game/world');
const { GameError } = require('./game/character');

const CLIENT_DIR = path.join(__dirname, '..', 'client');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.tsj': 'application/json', '.tmj': 'application/json' };

function createServer({ dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'hollowmere.db') } = {}) {
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const store = DB.open(dbFile);
  const world = new World(store);
  const ticker = setInterval(() => world.tick(), 1000); // group fight turn timer
  ticker.unref();
  const attempts = new Map(); // ip -> { n, reset }

  function rateLimited(ip) {
    const t = Date.now();
    const a = attempts.get(ip) || { n: 0, reset: t + 60_000 };
    if (t > a.reset) { a.n = 0; a.reset = t + 60_000; }
    a.n += 1; attempts.set(ip, a);
    return a.n > 20;
  }

  function json(res, code, body) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  }

  function readBody(req, max = 10_000) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', c => { data += c; if (data.length > max) { reject(new Error('too big')); req.destroy(); } });
      req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { reject(e); } });
    });
  }

  async function api(req, res, route) {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    if (rateLimited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many tries. Wait a minute.' });
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Bad request.' }); }
    const username = String(body.username || '').trim();
    const password = String(body.password || '');
    if (route === 'register') {
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return json(res, 400, { error: 'Usernames are 3 to 20 letters, numbers or underscores.' });
      if (password.length < 8 || password.length > 200) return json(res, 400, { error: 'Passwords need at least 8 characters.' });
      if (store.q.userByName.get(username)) return json(res, 409, { error: 'That username is taken.' });
      const { salt, hash } = DB.hashPassword(password);
      const r = store.q.insertUser.run(username, salt, hash, Date.now());
      return json(res, 200, issue(Number(r.lastInsertRowid)));
    }
    if (route === 'login') {
      const u = store.q.userByName.get(username);
      if (!u || !DB.checkPassword(password, u.salt, u.hash)) return json(res, 401, { error: 'Wrong username or password.' });
      const ban = world.staff.banOf(u.id);
      if (ban) return json(res, 403, { error: world.staff.banText(ban) });
      return json(res, 200, issue(u.id));
    }
    if (route === 'logout') {
      if (body.token) store.q.deleteSession.run(DB.hashToken(body.token));
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Not found' });
  }

  // ---- staff pages (Logan, 2026-12-20): the map editor and the item editor are admins only ----
  // The game page keeps the sign-in token in a cookie too (hm_token), so these pages can check it.
  const STAFF_PAGES = ['/editor/', '/play/', '/items/', '/quests/'];
  const accountOf = token => { const r = token && store.q.sessionUser.get(DB.hashToken(String(token))); return r ? r.user_id : null; };
  const cookieToken = req => { const m = /(?:^|;\s*)hm_token=([^;]+)/.exec(req.headers.cookie || ''); try { return m ? decodeURIComponent(m[1]) : null; } catch { return null; } };
  const staffAttempts = new Map();
  function staffLimited(ip) { // the editor saves often, so it gets its own, looser limit
    const t = Date.now();
    const a = staffAttempts.get(ip) || { n: 0, reset: t + 60_000 };
    if (t > a.reset) { a.n = 0; a.reset = t + 60_000; }
    a.n += 1; staffAttempts.set(ip, a);
    return a.n > 120;
  }
  async function itemsApi(req, res, kind = 'items') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    if (staffLimited(req.socket.remoteAddress)) return json(res, 429, { error: 'Too many requests. Wait a minute.' });
    let body;
    try { body = await readBody(req, kind === 'quests' ? 1_000_000 : 40_000); } catch { return json(res, 400, { error: 'Bad request.' }); }
    const account = accountOf(body.token || cookieToken(req));
    const out = kind === 'quests' ? world.staff.questApi(account, body) : world.staff.itemApi(account, body);
    return json(res, out.status, out.body);
  }
  function staffOnlyPage(res) {
    res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Staff only</title><body style="font:16px system-ui;background:#1b1a17;color:#eee;display:grid;place-items:center;height:100vh;margin:0">
<div style="max-width:28em;text-align:center"><h1>Staff only</h1><p>This tool is for Hollowmere admins. Sign in to the game with an admin account, then open it again from the Staff tab.</p><p><a style="color:#e3c341" href="/">Go to the game</a></p></div>`);
  }

  function issue(userId) {
    const { token, tokenHash } = DB.newToken();
    store.q.insertSession.run(tokenHash, userId, Date.now());
    return { token };
  }

  function serveStatic(req, res) {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(CLIENT_DIR, p));
    if (!file.startsWith(CLIENT_DIR + path.sep)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err && err.code === 'EISDIR') { res.writeHead(301, { Location: p + '/' }); return res.end(); }
      if (err) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }

  const server = http.createServer((req, res) => {
    const m = req.url.match(/^\/api\/(\w+)$/);
    if (m && m[1] === 'quests') return itemsApi(req, res, 'quests').catch(e => { console.error(e); json(res, 500, { error: 'Server error' }); });
    if (m && m[1] === 'items') return itemsApi(req, res).catch(e => { console.error(e); json(res, 500, { error: 'Server error' }); });
    if (m) return api(req, res, m[1]).catch(e => { console.error(e); json(res, 500, { error: 'Server error' }); });
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    let pathname = '/';
    try { pathname = path.posix.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)); } catch { /* serveStatic answers */ }
    if (STAFF_PAGES.some(pg => (pathname.toLowerCase() + '/').startsWith(pg)) && !world.staff.canUseEditors(accountOf(cookieToken(req)))) return staffOnlyPage(res);
    serveStatic(req, res);
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  wss.on('connection', (ws, req) => {
    const token = new URL(req.url, 'http://x').searchParams.get('token');
    const row = token && store.q.sessionUser.get(DB.hashToken(token));
    if (!row) { ws.send(JSON.stringify({ t: 'auth.failed' })); return ws.close(); }
    const accountId = row.user_id;
    const ban = world.staff.banOf(accountId);
    if (ban) { ws.send(JSON.stringify({ t: 'kicked', reason: world.staff.banText(ban) })); return ws.close(); }
    const send = msg => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
    // An account holds up to 3 characters. Until one is picked, the socket sits in the
    // character select ("lobby"); then every message goes to the world as that character.
    let charId = null;
    const lobby = (extra = {}) => send({ t: 'chars', chars: world.accountChars(accountId), max: world.maxChars, content: world.creationContent(), ...extra });
    const play = id => {
      if (!world.accountChars(accountId).some(c => c.id === id)) return send({ t: 'error', message: 'Not your character.' });
      if (charId != null) world.disconnect(charId, send);
      charId = id;
      send({ t: 'char.playing', id });
      const player = world.connect(id, send, { accountId });
      player.close = () => ws.close();
      world.handle(id, { t: 'hello' }); // content, chat history, map
    };
    lobby();
    const lobbyMsg = msg => {
      try {
        if (msg.t === 'chars.list' || msg.t === 'hello') return lobby();
        if (msg.t === 'char.play') return play(Number(msg.id));
        if (msg.t === 'char.create') return play(world.newCharacter(accountId, msg.name, msg.race));
        send({ t: 'error', message: 'Pick a character first.', ref: msg.t });
      } catch (e) {
        if (!(e instanceof GameError)) console.error(e);
        send({ t: 'error', message: e instanceof GameError ? e.message : 'Something went wrong.', ref: msg.t });
      }
    };
    let tokens = 20, last = Date.now();
    ws.on('message', raw => {
      // simple token bucket: 20 messages, refills 12 per second (walking sends a message per step)
      const t = Date.now(); tokens = Math.min(20, tokens + (t - last) / 80); last = t;
      if (tokens < 1) return send({ t: 'error', message: 'Too fast.' });
      tokens -= 1;
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      if (msg.t === 'char.switch') { if (charId != null) world.disconnect(charId, send); charId = null; return lobby({ switched: true }); }
      if (charId == null) return lobbyMsg(msg);
      world.handle(charId, msg);
    });
    ws.on('close', () => { if (charId != null) world.disconnect(charId, send); });
  });

  return { server, world, store, close: () => {
    clearInterval(ticker);
    world.shutdown();
    for (const c of wss.clients) c.terminate();
    wss.close(); server.close(); store.close();
  } };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8080);
  const app = createServer();
  app.server.listen(port, () => console.log(`Hollowmere server on http://localhost:${port}`));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { app.close(); process.exit(0); });
}

module.exports = { createServer };
