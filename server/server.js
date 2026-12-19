// HTTP (static client + auth API) and WebSocket (live game) server.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const DB = require('./db');
const { World } = require('./game/world');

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

  function readBody(req) {
    return new Promise((resolve, reject) => {
      let data = '';
      req.on('data', c => { data += c; if (data.length > 10_000) { reject(new Error('too big')); req.destroy(); } });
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
      return json(res, 200, issue(u.id));
    }
    if (route === 'logout') {
      if (body.token) store.q.deleteSession.run(DB.hashToken(body.token));
      return json(res, 200, { ok: true });
    }
    return json(res, 404, { error: 'Not found' });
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
    if (m) return api(req, res, m[1]).catch(e => { console.error(e); json(res, 500, { error: 'Server error' }); });
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    serveStatic(req, res);
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
  wss.on('connection', (ws, req) => {
    const token = new URL(req.url, 'http://x').searchParams.get('token');
    const row = token && store.q.sessionUser.get(DB.hashToken(token));
    if (!row) { ws.send(JSON.stringify({ t: 'auth.failed' })); return ws.close(); }
    const userId = row.user_id;
    const send = msg => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
    const player = world.connect(userId, send);
    player.close = () => ws.close();
    let tokens = 20, last = Date.now();
    ws.on('message', raw => {
      // simple token bucket: 20 messages, refills 12 per second (walking sends a message per step)
      const t = Date.now(); tokens = Math.min(20, tokens + (t - last) / 80); last = t;
      if (tokens < 1) return send({ t: 'error', message: 'Too fast.' });
      tokens -= 1;
      let msg; try { msg = JSON.parse(raw); } catch { return; }
      world.handle(userId, msg);
    });
    ws.on('close', () => world.disconnect(userId, send));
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
