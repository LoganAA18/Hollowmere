// HTTP (static client + auth API) and WebSocket (live game) server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const DB = require('./db');
const { World } = require('./game/world');
const { GameError } = require('./game/character');
const Vault = require('./accounts/vault');
const { createMailer } = require('./accounts/mailer');
const { createAccounts } = require('./accounts/accounts');

const CLIENT_DIR = path.join(__dirname, '..', 'client');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.tsj': 'application/json', '.tmj': 'application/json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.mp3': 'audio/mpeg' };

function createServer({ dbFile = process.env.DB_FILE || path.join(__dirname, '..', 'data', 'hollowmere.db'), mailer = createMailer(), onMail = null, env = process.env } = {}) {
  if (dbFile !== ':memory:') fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const store = DB.open(dbFile);
  const world = new World(store);
  const vault = Vault.createVault(Vault.loadMasterKey({ dbFile, env }));
  if (!mailer.live && (env.NODE_ENV === 'production' || env.RENDER)) console.warn('Hollowmere: no mail provider set (RESEND_API_KEY + MAIL_FROM). Sign-up codes show on screen and password resets cannot reach players.');
  const accounts = createAccounts({ store, vault, mailer, staff: world.staff, issue: id => issue(id), onMail });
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
    const done = accounts.handle(route, body);
    if (done) return json(res, done.status, done.body);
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
    res.end(`<!doctype html><meta charset="utf-8"><title>Staff only</title>
<style>@font-face{font-family:Cinzel;font-weight:700;src:url(/fonts/Cinzel-700.woff2) format('woff2')}@font-face{font-family:'Alegreya Sans';font-weight:400;src:url(/fonts/AlegreyaSans-400.woff2) format('woff2')}
body{margin:0;height:100vh;display:grid;place-items:center;background:radial-gradient(ellipse at 50% 30%,#2a1d12,#120c08 70%);color:#e8dcc0;font:17px 'Alegreya Sans',system-ui,sans-serif}
.box{max-width:28em;text-align:center;padding:28px 32px;border-radius:10px;background:linear-gradient(#2e2117,#1b130c);border:2px solid #b8893a;box-shadow:0 0 0 5px #241910,0 0 0 6px #6b5236,0 20px 50px rgba(0,0,0,.7)}
h1{font:700 30px Cinzel,serif;color:#f3cf75;margin:0 0 10px;letter-spacing:.04em}a{display:inline-block;margin-top:8px;padding:10px 22px;border-radius:6px;color:#2a1a08;text-decoration:none;font-weight:700;background:linear-gradient(#f3cf75,#c9953a);border:1.5px solid #5b3d17}</style>
<div class="box"><h1>Staff only</h1><p>This tool is for Hollowmere admins. Sign in to the game with an admin account, then open it again from the Staff tab.</p><a href="/">Go to the game</a></div>`);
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
