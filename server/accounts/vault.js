// The account vault (Logan, 2026-12-20): private account details, such as the email
// address, are stored encrypted, so a copy of the database alone can't be read.
//
// - Emails are encrypted with AES-256-GCM. Each value gets its own random IV, and the
//   GCM tag means a changed value is refused instead of read wrong.
// - To find an account by email without decrypting every row, we also store a keyed
//   fingerprint (HMAC-SHA256) of the lower-cased address. It can't be turned back into
//   the address without the key.
// - Passwords never come here: they stay one-way scrypt hashes (db.js), which is
//   stronger than encryption because nothing can turn them back.
//
// The key: HOLLOWMERE_VAULT_KEY (any long random string) when it is set, which is how
// the hosted server runs. Otherwise a key file is made once in the accounts folder next
// to the database (data/accounts/vault.key), readable only by the server's user.
// Losing the key means losing the stored emails, so back it up with the database, but
// never in the same place.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const VERSION = 'v1';

function loadMasterKey({ dbFile, env = process.env } = {}) {
  if (env.HOLLOWMERE_VAULT_KEY) {
    if (String(env.HOLLOWMERE_VAULT_KEY).length < 32) throw new Error('HOLLOWMERE_VAULT_KEY must be at least 32 characters.');
    return crypto.createHash('sha256').update(String(env.HOLLOWMERE_VAULT_KEY)).digest();
  }
  if (!dbFile || dbFile === ':memory:') return crypto.randomBytes(32); // tests: a fresh key per run
  const dir = path.join(path.dirname(dbFile), 'accounts');
  const file = path.join(dir, 'vault.key');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch { /* Windows */ }
  try {
    const key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    if (key.length !== 32) throw new Error(`${file} is not a valid vault key.`);
    return key;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const key = crypto.randomBytes(32);
    fs.writeFileSync(file, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
    console.log(`Hollowmere: made a new account vault key at ${file}. Back it up: without it, stored emails can't be read.`);
    return key;
  }
}

function createVault(master) {
  if (!Buffer.isBuffer(master) || master.length !== 32) throw new Error('vault key must be 32 bytes');
  // separate keys for separate jobs, all made from the one master key
  const sub = label => Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), `hollowmere ${label}`, 32));
  const encKey = sub('encrypt v1'), lookupKey = sub('lookup v1'), codeKey = sub('codes v1');

  function encrypt(text, field = 'email') {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', encKey, iv);
    c.setAAD(Buffer.from(field));
    const ct = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return `${VERSION}:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
  }

  function decrypt(blob, field = 'email') {
    if (!blob) return null;
    const [ver, data] = String(blob).split(':');
    if (ver !== VERSION || !data) throw new Error('unknown vault format');
    const raw = Buffer.from(data, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', encKey, raw.subarray(0, 12));
    d.setAAD(Buffer.from(field));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  }

  const lookup = email => crypto.createHmac('sha256', lookupKey).update(normalEmail(email)).digest('hex');
  // one-time codes are stored as keyed hashes too, tied to the account and the reason
  const codeHash = (userId, purpose, code) => crypto.createHmac('sha256', codeKey).update(`${userId}:${purpose}:${code}`).digest('hex');

  return { encrypt, decrypt, lookup, codeHash };
}

function normalEmail(email) { return String(email || '').trim().toLowerCase(); }

function validEmail(email) {
  const e = normalEmail(email);
  return e.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e);
}

// "logan@example.com" -> "lo***@example.com", for screens that confirm where a code went
function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return '';
  return `${name.slice(0, Math.min(2, Math.max(1, name.length - 1)))}***@${domain}`;
}

module.exports = { loadMasterKey, createVault, normalEmail, validEmail, maskEmail };
