// SQLite storage using Node's built-in driver (no native build step needed).
const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');

function open(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE NOT NULL,
      salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS characters (
      user_id INTEGER PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL,
      data TEXT NOT NULL, clan_id INTEGER, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS chat (
      id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, channel TEXT NOT NULL,
      name TEXT NOT NULL, text TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS clans (
      id INTEGER PRIMARY KEY, name TEXT UNIQUE COLLATE NOCASE NOT NULL,
      tag TEXT UNIQUE COLLATE NOCASE NOT NULL, leader TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS market (
      id INTEGER PRIMARY KEY, seller TEXT NOT NULL, item TEXT NOT NULL,
      qty INTEGER NOT NULL, price INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS uniques (
      item TEXT PRIMARY KEY, finder TEXT NOT NULL, found INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS discoveries (
      recipe TEXT PRIMARY KEY, finder TEXT NOT NULL, found INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS job_orders (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, owner TEXT NOT NULL, worker TEXT NOT NULL DEFAULT '',
      fee INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS trades (
      id INTEGER PRIMARY KEY, sender TEXT NOT NULL, recipient TEXT NOT NULL,
      give TEXT NOT NULL, want TEXT NOT NULL, created INTEGER NOT NULL);
  `);
  // companions on the market board (added 2026-12-19): the companion's saved data
  try { db.exec('ALTER TABLE market ADD COLUMN pet TEXT'); } catch { /* already there */ }
  // trading post (jobs step J7): listings run for a paid time; old listings never expire
  try { db.exec('ALTER TABLE market ADD COLUMN expires INTEGER'); } catch { /* already there */ }
  // crafting orders (J7): which job an open order is for (older rows were all breeding orders)
  try { db.exec("ALTER TABLE job_orders ADD COLUMN job TEXT NOT NULL DEFAULT 'breeder'"); } catch { /* already there */ }
  // several characters per account (added 2026-12-19): characters.user_id is now the
  // character's own id; account_id says which account owns it. Older rows were one
  // character per account, keyed by the account id, so they keep it.
  try { db.exec('ALTER TABLE characters ADD COLUMN account_id INTEGER'); } catch { /* already there */ }
  db.exec('UPDATE characters SET account_id = user_id WHERE account_id IS NULL');
  db.exec('CREATE INDEX IF NOT EXISTS characters_account ON characters (account_id)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS bids (
      id INTEGER PRIMARY KEY, listing INTEGER NOT NULL, bidder TEXT NOT NULL, amount INTEGER NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS post_box (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, item TEXT, qty INTEGER NOT NULL DEFAULT 1, pet TEXT, note TEXT, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS supply_orders (
      id INTEGER PRIMARY KEY, owner TEXT NOT NULL, item TEXT NOT NULL, want INTEGER NOT NULL, filled INTEGER NOT NULL DEFAULT 0,
      price INTEGER NOT NULL, created INTEGER NOT NULL);
  `);

  // staff tools (added 2026-12-19): roles, bans and mutes live on the account
  try { db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'player'"); } catch { /* already there */ }
  try { db.exec('ALTER TABLE users ADD COLUMN banned_until INTEGER'); } catch { /* already there */ } // -1 = for good
  try { db.exec('ALTER TABLE users ADD COLUMN ban_reason TEXT'); } catch { /* already there */ }
  try { db.exec('ALTER TABLE users ADD COLUMN muted_until INTEGER'); } catch { /* already there */ }
  try { db.exec('ALTER TABLE users ADD COLUMN mute_reason TEXT'); } catch { /* already there */ }
  try { db.exec('ALTER TABLE chat ADD COLUMN badge TEXT'); } catch { /* already there */ } // MOD / GM next to staff names
  db.exec(`
    CREATE TABLE IF NOT EXISTS mod_log (
      id INTEGER PRIMARY KEY, ts INTEGER NOT NULL, staff TEXT NOT NULL, staff_account INTEGER,
      action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', detail TEXT NOT NULL DEFAULT '');
  `);

  // item editor (added 2026-12-20): items admins make on the live server
  db.exec(`
    CREATE TABLE IF NOT EXISTS custom_items (
      id TEXT PRIMARY KEY, data TEXT NOT NULL, retired INTEGER NOT NULL DEFAULT 0,
      author TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
  `);

  // quests and the quest editor (added 2026-12-20)
  db.exec(`
    CREATE TABLE IF NOT EXISTS quests (
      id TEXT PRIMARY KEY, data TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, updated INTEGER NOT NULL);
  `);

  // email sign-up and account recovery (added 2026-12-20). The email is stored
  // encrypted (email_enc) with a keyed fingerprint (email_hash) for lookups; see
  // accounts/vault.js. Accounts made before this have no email until the player adds one.
  try { db.exec('ALTER TABLE users ADD COLUMN email_enc TEXT'); } catch { /* already there */ }
  try { db.exec('ALTER TABLE users ADD COLUMN email_hash TEXT'); } catch { /* already there */ }
  try { db.exec('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0'); } catch { /* already there */ }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users (email_hash) WHERE email_hash IS NOT NULL;
    CREATE TABLE IF NOT EXISTS account_codes (
      user_id INTEGER NOT NULL, purpose TEXT NOT NULL, code_hash TEXT NOT NULL,
      expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL, data TEXT,
      PRIMARY KEY (user_id, purpose));
  `);

  const q = {
    quests: db.prepare('SELECT * FROM quests ORDER BY created, id'),
    insertQuest: db.prepare('INSERT INTO quests (id, data, author, created, updated) VALUES (?, ?, ?, ?, ?)'),
    updateQuest: db.prepare('UPDATE quests SET data = ?, updated = ? WHERE id = ?'),
    customItems: db.prepare('SELECT * FROM custom_items ORDER BY created'),
    insertCustomItem: db.prepare('INSERT INTO custom_items (id, data, author, created, updated) VALUES (?, ?, ?, ?, ?)'),
    updateCustomItem: db.prepare('UPDATE custom_items SET data = ?, updated = ? WHERE id = ?'),
    retireCustomItem: db.prepare('UPDATE custom_items SET retired = ?, updated = ? WHERE id = ?'),
    insertUser: db.prepare('INSERT INTO users (username, salt, hash, created) VALUES (?, ?, ?, ?)'),
    insertEmailUser: db.prepare('INSERT INTO users (username, salt, hash, created, email_enc, email_hash) VALUES (?, ?, ?, ?, ?, ?)'),
    userByEmail: db.prepare('SELECT * FROM users WHERE email_hash = ?'),
    deleteUser: db.prepare('DELETE FROM users WHERE id = ?'),
    setEmail: db.prepare('UPDATE users SET email_enc = ?, email_hash = ?, email_verified = ? WHERE id = ?'),
    setEmailVerified: db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?'),
    setPassword: db.prepare('UPDATE users SET salt = ?, hash = ? WHERE id = ?'),
    codeFor: db.prepare('SELECT * FROM account_codes WHERE user_id = ? AND purpose = ?'),
    putCode: db.prepare('INSERT OR REPLACE INTO account_codes (user_id, purpose, code_hash, expires, tries, sent, data) VALUES (?, ?, ?, ?, 0, ?, ?)'),
    codeTried: db.prepare('UPDATE account_codes SET tries = tries + 1 WHERE user_id = ? AND purpose = ?'),
    deleteCode: db.prepare('DELETE FROM account_codes WHERE user_id = ? AND purpose = ?'),
    deleteCodesFor: db.prepare('DELETE FROM account_codes WHERE user_id = ?'),
    deleteSessionsFor: db.prepare('DELETE FROM sessions WHERE user_id = ?'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ?'),
    userById: db.prepare('SELECT * FROM users WHERE id = ?'),
    setRole: db.prepare('UPDATE users SET role = ? WHERE id = ?'),
    setBan: db.prepare('UPDATE users SET banned_until = ?, ban_reason = ? WHERE id = ?'),
    setMute: db.prepare('UPDATE users SET muted_until = ?, mute_reason = ? WHERE id = ?'),
    insertModLog: db.prepare('INSERT INTO mod_log (ts, staff, staff_account, action, target, detail) VALUES (?, ?, ?, ?, ?, ?)'),
    recentModLog: db.prepare('SELECT * FROM mod_log ORDER BY id DESC LIMIT ?'),
    modLogFor: db.prepare('SELECT * FROM mod_log WHERE target = ? COLLATE NOCASE OR staff = ? COLLATE NOCASE ORDER BY id DESC LIMIT ?'),
    deleteChatBy: db.prepare("DELETE FROM chat WHERE name = ? COLLATE NOCASE AND channel = 'global' AND ts >= ?"),
    insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, created) VALUES (?, ?, ?)'),
    sessionUser: db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?'),
    deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
    charByUser: db.prepare('SELECT * FROM characters WHERE user_id = ?'),
    charByName: db.prepare('SELECT * FROM characters WHERE name = ?'),
    insertChar: db.prepare('INSERT INTO characters (user_id, account_id, name, data, updated) VALUES (?, ?, ?, ?, ?)'),
    insertNewChar: db.prepare('INSERT INTO characters (account_id, name, data, updated) VALUES (?, ?, ?, ?)'),
    charsByAccount: db.prepare('SELECT user_id, name, data, updated FROM characters WHERE account_id = ? ORDER BY user_id'),
    accountOfName: db.prepare('SELECT account_id FROM characters WHERE name = ?'),
    saveChar: db.prepare('UPDATE characters SET data = ?, clan_id = ?, updated = ? WHERE user_id = ?'),
    insertChat: db.prepare('INSERT INTO chat (ts, channel, name, text, badge) VALUES (?, ?, ?, ?, ?)'),
    recentChat: db.prepare('SELECT ts, channel, name, text, badge FROM chat WHERE channel = ? ORDER BY id DESC LIMIT ?'),
    insertClan: db.prepare('INSERT INTO clans (name, tag, leader, created) VALUES (?, ?, ?, ?)'),
    clanById: db.prepare('SELECT * FROM clans WHERE id = ?'),
    listClans: db.prepare(`SELECT c.id, c.name, c.tag, c.leader, COUNT(ch.user_id) AS members
      FROM clans c LEFT JOIN characters ch ON ch.clan_id = c.id GROUP BY c.id ORDER BY members DESC, c.id LIMIT 50`),
    clanMembers: db.prepare('SELECT name FROM characters WHERE clan_id = ? ORDER BY name'),
    deleteClan: db.prepare('DELETE FROM clans WHERE id = ?'),
    setClanLeader: db.prepare('UPDATE clans SET leader = ? WHERE id = ?'),
    insertListing: db.prepare('INSERT INTO market (seller, item, qty, price, created, expires) VALUES (?, ?, ?, ?, ?, ?)'),
    insertPetListing: db.prepare("INSERT INTO market (seller, item, qty, price, created, pet, expires) VALUES (?, 'companion', 1, ?, ?, ?, ?)"),
    expiredListings: db.prepare('SELECT * FROM market WHERE expires IS NOT NULL AND expires <= ?'),
    insertBid: db.prepare('INSERT INTO bids (listing, bidder, amount, created) VALUES (?, ?, ?, ?)'),
    bidById: db.prepare('SELECT * FROM bids WHERE id = ?'),
    deleteBid: db.prepare('DELETE FROM bids WHERE id = ?'),
    bidsForListing: db.prepare('SELECT * FROM bids WHERE listing = ? ORDER BY amount DESC, id'),
    bidByBidder: db.prepare('SELECT * FROM bids WHERE listing = ? AND bidder = ? COLLATE NOCASE'),
    bidsByBidder: db.prepare('SELECT * FROM bids WHERE bidder = ? COLLATE NOCASE ORDER BY id DESC'),
    allBids: db.prepare('SELECT * FROM bids'),
    insertBox: db.prepare('INSERT INTO post_box (owner, item, qty, pet, note, created) VALUES (?, ?, ?, ?, ?, ?)'),
    boxFor: db.prepare('SELECT * FROM post_box WHERE owner = ? COLLATE NOCASE ORDER BY id'),
    boxById: db.prepare('SELECT * FROM post_box WHERE id = ?'),
    deleteBox: db.prepare('DELETE FROM post_box WHERE id = ?'),
    discover: db.prepare('INSERT OR IGNORE INTO discoveries (recipe, finder, found) VALUES (?, ?, ?)'),
    discoveries: db.prepare('SELECT recipe, finder FROM discoveries'),
    insertOrder: db.prepare('INSERT INTO job_orders (kind, owner, worker, fee, data, created, job) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    orderById: db.prepare('SELECT * FROM job_orders WHERE id = ?'),
    deleteOrder: db.prepare('DELETE FROM job_orders WHERE id = ?'),
    ordersFor: db.prepare("SELECT * FROM job_orders WHERE owner = ? COLLATE NOCASE OR worker = ? COLLATE NOCASE OR (worker = '' AND job = ?) ORDER BY id DESC LIMIT 50"),
    insertSupply: db.prepare('INSERT INTO supply_orders (owner, item, want, price, created) VALUES (?, ?, ?, ?, ?)'),
    supplyById: db.prepare('SELECT * FROM supply_orders WHERE id = ?'),
    supplyOrders: db.prepare('SELECT * FROM supply_orders ORDER BY id DESC LIMIT 100'),
    supplyByOwner: db.prepare('SELECT COUNT(*) AS n FROM supply_orders WHERE owner = ? COLLATE NOCASE'),
    fillSupply: db.prepare('UPDATE supply_orders SET filled = filled + ? WHERE id = ?'),
    deleteSupply: db.prepare('DELETE FROM supply_orders WHERE id = ?'),
    ordersByOwner: db.prepare('SELECT COUNT(*) AS n FROM job_orders WHERE owner = ? COLLATE NOCASE'),
    insertTrade: db.prepare('INSERT INTO trades (sender, recipient, give, want, created) VALUES (?, ?, ?, ?, ?)'),
    tradeById: db.prepare('SELECT * FROM trades WHERE id = ?'),
    deleteTrade: db.prepare('DELETE FROM trades WHERE id = ?'),
    tradesFor: db.prepare('SELECT * FROM trades WHERE sender = ? COLLATE NOCASE OR recipient = ? COLLATE NOCASE ORDER BY id DESC LIMIT 50'),
    tradesBySender: db.prepare('SELECT COUNT(*) AS n FROM trades WHERE sender = ? COLLATE NOCASE'),
    listingById: db.prepare('SELECT * FROM market WHERE id = ?'),
    deleteListing: db.prepare('DELETE FROM market WHERE id = ?'),
    listings: db.prepare('SELECT * FROM market ORDER BY id DESC LIMIT 100'),
    uniqueOwner: db.prepare('SELECT * FROM uniques WHERE item = ?'),
    claimUnique: db.prepare('INSERT OR IGNORE INTO uniques (item, finder, found) VALUES (?, ?, ?)'),
    listingsBySeller: db.prepare('SELECT COUNT(*) AS n FROM market WHERE seller = ?'),
  };

  function tx(fn) {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; }
    catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  return { db, q, tx, close: () => db.close() };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function checkPassword(password, salt, hash) {
  const h = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return h.length === expected.length && crypto.timingSafeEqual(h, expected);
}

function newToken() {
  const token = crypto.randomBytes(32).toString('base64url');
  return { token, tokenHash: hashToken(token) };
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

module.exports = { open, hashPassword, checkPassword, newToken, hashToken };
