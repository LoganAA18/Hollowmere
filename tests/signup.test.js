// Email sign-up and account recovery (Logan, 2026-12-20): sign up with an email,
// confirm it with a code, get back in with "Forgot password?", and the email is stored
// encrypted.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createServer } = require('../server/server');
const Vault = require('../server/accounts/vault');

async function start(opts = {}) {
  const mail = [];
  const app = createServer({ dbFile: ':memory:', mailer: { live: !!opts.live, send: async m => { mail.push(m); } }, onMail: m => mail.push({ ...m, hook: true }), ...opts.server });
  await new Promise(r => app.server.listen(0, r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (route, body) => { const r = await fetch(`${base}/api/${route}`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const lastCode = (purpose, username) => [...mail].reverse().find(m => m.hook && m.purpose === purpose && (!username || m.username === username)).code;
  return { app, post, mail, lastCode };
}

test('vault: emails are encrypted, tamper-proof, and found by a keyed fingerprint', () => {
  const v = Vault.createVault(Buffer.alloc(32, 7));
  const a = v.encrypt('logan@example.com'), b = v.encrypt('logan@example.com');
  assert.notEqual(a, b, 'a fresh IV each time');
  assert.ok(!a.includes('logan'));
  assert.equal(v.decrypt(a), 'logan@example.com');
  const raw = Buffer.from(a.slice(3), 'base64'); raw[raw.length - 1] ^= 1;
  assert.throws(() => v.decrypt('v1:' + raw.toString('base64')));
  assert.equal(v.lookup(' Logan@Example.com '), v.lookup('logan@example.com'));
  assert.notEqual(Vault.createVault(Buffer.alloc(32, 8)).lookup('logan@example.com'), v.lookup('logan@example.com'));
  assert.equal(Vault.maskEmail('logan@example.com'), 'lo***@example.com');
  assert.ok(Vault.validEmail('a.b+c@mail.co') && !Vault.validEmail('nope') && !Vault.validEmail('a@b'));
});

test('vault: the key file is made once in data/accounts and reused; an env key wins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hm-vault-'));
  const dbFile = path.join(dir, 'hollowmere.db');
  const k1 = Vault.loadMasterKey({ dbFile, env: {} });
  const k2 = Vault.loadMasterKey({ dbFile, env: {} });
  assert.deepEqual(k1, k2);
  const file = path.join(dir, 'accounts', 'vault.key');
  assert.ok(fs.existsSync(file));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0, 'only the server user can read it');
  const envKey = Vault.loadMasterKey({ dbFile, env: { HOLLOWMERE_VAULT_KEY: 'x'.repeat(40) } });
  assert.notDeepEqual(envKey, k1);
  assert.throws(() => Vault.loadMasterKey({ dbFile, env: { HOLLOWMERE_VAULT_KEY: 'short' } }));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sign-up: needs an email, emails a code, and only a confirmed account can play', async () => {
  const { app, post, lastCode, mail } = await start();
  try {
    assert.equal((await post('register', { username: 'Logan', password: 'password1' })).status, 400);
    const r = await post('register', { username: 'Logan', email: 'Logan@Example.com', password: 'password1' });
    assert.equal(r.status, 200);
    assert.equal(r.verify, true);
    assert.equal(r.email, 'lo***@example.com');
    assert.equal(r.token, undefined, 'no sign-in before the email is confirmed');
    assert.equal(r.devCode, lastCode('verify'), 'no mail provider: the sign-up code is shown');
    assert.match(mail.find(m => !m.hook).text, new RegExp(r.devCode));

    // the email is stored encrypted, never as plain text
    const u = app.store.q.userByName.get('Logan');
    assert.ok(!JSON.stringify(u).toLowerCase().includes('example.com'));

    // same email or username again is refused
    assert.equal((await post('register', { username: 'Other', email: 'logan@example.com', password: 'password1' })).status, 409);
    assert.equal((await post('register', { username: 'logan', email: 'x@example.com', password: 'password1' })).status, 409);

    // signing in before confirming asks for the code
    const early = await post('login', { username: 'Logan', password: 'password1' });
    assert.equal(early.status, 403);
    assert.equal(early.verify, true);

    // wrong codes count down, the right one signs in
    const bad = await post('verify', { username: 'Logan', code: r.devCode === '000000' ? '111111' : '000000' });
    assert.match(bad.error, /4 tries left/);
    const ok = await post('verify', { username: 'Logan', code: lastCode('verify') });
    assert.ok(ok.token);
    assert.equal((await post('verify', { username: 'Logan', code: '123456' })).status, 400);

    // sign in by username or by email
    assert.ok((await post('login', { username: 'logan', password: 'password1' })).token);
    assert.ok((await post('login', { username: 'LOGAN@example.com', password: 'password1' })).token);
    assert.equal((await post('login', { username: 'logan@example.com', password: 'nope-nope' })).status, 401);

    const acct = await post('account', { token: ok.token });
    assert.deepEqual([acct.username, acct.email, acct.verified], ['Logan', 'lo***@example.com', true]);
  } finally { app.close(); }
});

test('sign-up: five wrong codes throw the code away', async () => {
  const { app, post } = await start();
  try {
    const r = await post('register', { username: 'Guess', email: 'guess@example.com', password: 'password1' });
    const wrong = r.devCode === '999999' ? '999998' : '999999';
    for (let i = 0; i < 5; i++) await post('verify', { username: 'Guess', code: wrong });
    const after = await post('verify', { username: 'Guess', code: r.devCode });
    assert.equal(after.status, 400);
    assert.match(after.error, /expired/);
  } finally { app.close(); }
});

test('recovery: forgot password emails a code (never shown) that sets a new password and signs others out', async () => {
  const { app, post, lastCode, mail } = await start();
  try {
    const r = await post('register', { username: 'Mira', email: 'mira@example.com', password: 'password1' });
    const old = (await post('verify', { username: 'Mira', code: r.devCode })).token;

    const unknown = await post('forgot', { email: 'nobody@example.com' });
    const known = await post('forgot', { email: 'MIRA@example.com' });
    assert.equal(unknown.status, 200);
    assert.equal(known.message, unknown.message, "doesn't reveal which emails have accounts");
    assert.equal(known.devCode, undefined, 'reset codes are only emailed');
    const letter = [...mail].reverse().find(m => !m.hook);
    assert.equal(letter.to, 'mira@example.com');
    assert.match(letter.text, /Your username is: Mira/, 'the email also recovers a forgotten username');

    assert.equal((await post('reset', { email: 'mira@example.com', code: lastCode('reset'), password: 'short' })).status, 400);
    const done = await post('reset', { email: 'mira@example.com', code: lastCode('reset'), password: 'brandnew99' });
    assert.ok(done.token);
    assert.equal(done.username, 'Mira');
    assert.equal((await post('account', { token: old })).status, 401, 'the old sign-in is ended');
    assert.equal((await post('login', { username: 'Mira', password: 'password1' })).status, 401);
    assert.ok((await post('login', { username: 'Mira', password: 'brandnew99' })).token);
    // the code is used up
    assert.equal((await post('reset', { email: 'mira@example.com', code: lastCode('reset'), password: 'another99' })).status, 400);
  } finally { app.close(); }
});

test('older accounts without an email can add one; changing it tells the old address', async () => {
  const { app, post, lastCode, mail } = await start();
  try {
    // an account from before email sign-up
    const DB = require('../server/db');
    const { salt, hash } = DB.hashPassword('password1');
    app.store.q.insertUser.run('Oldtimer', salt, hash, Date.now());
    const token = (await post('login', { username: 'Oldtimer', password: 'password1' })).token;
    assert.ok(token, 'still signs in');
    assert.equal((await post('account', { token })).email, null);

    assert.equal((await post('setemail', { token, password: 'wrong-pass', email: 'old@example.com' })).status, 401);
    const set = await post('setemail', { token, password: 'password1', email: 'old@example.com' });
    assert.equal(set.email, 'ol***@example.com');
    assert.equal((await post('account', { token })).pendingEmail, 'ol***@example.com');
    assert.ok((await post('confirmemail', { token, code: lastCode('email') })).ok);
    assert.equal((await post('account', { token })).email, 'ol***@example.com');
    assert.ok((await post('login', { username: 'old@example.com', password: 'password1' })).token);

    // change it: the code goes to the new address, and the old one is told
    await post('setemail', { token, password: 'password1', email: 'new@example.com' });
    assert.ok((await post('confirmemail', { token, code: lastCode('email') })).ok);
    await new Promise(r => setTimeout(r, 10));
    assert.ok(mail.some(m => !m.hook && m.to === 'old@example.com' && /was changed/.test(m.subject)));
    assert.equal((await post('login', { username: 'old@example.com', password: 'password1' })).status, 401);
    assert.ok((await post('login', { username: 'new@example.com', password: 'password1' })).token);
  } finally { app.close(); }
});

test('a sign-up that never confirmed lets go of its email and name after a day', async () => {
  const { app, post } = await start();
  try {
    await post('register', { username: 'Squat', email: 'taken@example.com', password: 'password1' });
    assert.equal((await post('register', { username: 'Real', email: 'taken@example.com', password: 'password1' })).status, 409);
    app.store.db.prepare('UPDATE users SET created = ? WHERE username = ?').run(Date.now() - 25 * 3600_000, 'Squat');
    assert.equal((await post('register', { username: 'Real', email: 'taken@example.com', password: 'password1' })).status, 200);
    assert.equal(app.store.q.userByName.get('Squat'), undefined);
  } finally { app.close(); }
});

test('with a real mail provider, sign-up codes are not shown on screen', async () => {
  const { app, post, mail } = await start({ live: true });
  try {
    const r = await post('register', { username: 'Live', email: 'live@example.com', password: 'password1' });
    assert.equal(r.devCode, undefined);
    assert.ok(mail.some(m => !m.hook && m.to === 'live@example.com'));
  } finally { app.close(); }
});
