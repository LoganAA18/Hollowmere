// Account sign-up, email verification and recovery (Logan, 2026-12-20): players sign up
// with an email, confirm it with a code, and can get back in by email if they forget
// their password or username, like a traditional online game.
//
// Routes (all POST /api/<route>, JSON in and out):
//   register     { username, email, password }      -> { verify, username, email }   a code is emailed
//   verify       { username, code }                 -> { token }                      email confirmed, signed in
//   resend       { username }                       -> { ok }                         a fresh sign-up code
//   login        { username (or email), password }  -> { token } or 403 { verify }
//   forgot       { email (or username) }            -> { ok }                         a reset code, if the account exists
//   reset        { email (or username), code, password } -> { token }                 every other sign-in is ended
//   account      { token }                          -> { username, email, verified }
//   setemail     { token, password, email }         -> { ok, email }                  a code goes to the new address
//   confirmemail { token, code }                    -> { ok, email }
//
// Answers never say whether an email has an account, except at sign-up, where a taken
// email has to be refused.
const crypto = require('node:crypto');
const DB = require('../db');
const { validEmail, normalEmail, maskEmail } = require('./vault');

const CODE_MINUTES = 15;          // a code works for this long
const CODE_TRIES = 5;             // wrong guesses before a code is thrown away
const RESEND_SECONDS = 60;        // no new code for the same account and reason more often than this
const UNVERIFIED_HOLD_MS = 24 * 3600_000; // a sign-up that never confirmed its email lets go of it after a day

function createAccounts({ store, vault, mailer, staff, issue, now = () => Date.now(), onMail = null }) {
  const q = store.q;
  const out = (status, body) => ({ status, body });
  const fail = (status, error, extra = {}) => out(status, { error, ...extra });

  const emailOf = u => { try { return u && u.email_enc ? vault.decrypt(u.email_enc) : null; } catch { return null; } };
  const findUser = login => {
    const s = String(login || '').trim();
    if (!s) return null;
    return s.includes('@') ? q.userByEmail.get(vault.lookup(s)) : q.userByName.get(s);
  };
  const accountOfToken = token => {
    const r = token && q.sessionUser.get(DB.hashToken(String(token)));
    return r ? q.userById.get(r.user_id) : null;
  };
  const passwordProblem = pw => (pw.length < 8 || pw.length > 200 ? 'Passwords need at least 8 characters.' : null);

  // ---- one-time codes ----
  function sendCode(user, purpose, to, data = null) {
    const prev = q.codeFor.get(user.id, purpose);
    const sameAsk = !prev || !data || !prev.data || JSON.parse(prev.data).hash === JSON.parse(data).hash;
    if (prev && now() - prev.sent < RESEND_SECONDS * 1000 && sameAsk) return { throttled: true };
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    q.putCode.run(user.id, purpose, vault.codeHash(user.id, purpose, code), now() + CODE_MINUTES * 60_000, now(), data);
    const mail = letter(purpose, user.username, code);
    const msg = { to, subject: mail.subject, text: mail.text };
    if (onMail) onMail({ ...msg, code, purpose, username: user.username });
    Promise.resolve(mailer.send(msg)).catch(e => console.error(`Hollowmere: could not send ${purpose} email:`, e.message));
    return { code };
  }

  // checks a code; a right code is used up, a wrong one counts against the tries
  function useCode(user, purpose, code) {
    const row = user && q.codeFor.get(user.id, purpose);
    if (!row) return { error: 'That code has expired. Ask for a new one.' };
    if (row.expires < now() || row.tries >= CODE_TRIES) { q.deleteCode.run(user.id, purpose); return { error: 'That code has expired. Ask for a new one.' }; }
    const given = vault.codeHash(user.id, purpose, String(code || '').replace(/\D/g, ''));
    const ok = given.length === row.code_hash.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(row.code_hash));
    if (!ok) {
      q.codeTried.run(user.id, purpose);
      const left = CODE_TRIES - row.tries - 1;
      if (left <= 0) q.deleteCode.run(user.id, purpose);
      return { error: left > 0 ? `That code isn't right. ${left} ${left === 1 ? 'try' : 'tries'} left.` : 'Too many wrong codes. Ask for a new one.' };
    }
    q.deleteCode.run(user.id, purpose);
    return { row };
  }

  function letter(purpose, username, code) {
    const foot = `\n\nThe code works for ${CODE_MINUTES} minutes. If you didn't ask for this, you can ignore this email.\n\nHollowmere`;
    if (purpose === 'verify') return { subject: `Your Hollowmere code: ${code}`,
      text: `Welcome to Hollowmere, ${username}!\n\nEnter this code in the game to confirm your email:\n\n    ${code}${foot}` };
    if (purpose === 'reset') return { subject: `Reset your Hollowmere password: ${code}`,
      text: `Someone asked to reset the password for your Hollowmere account.\n\nYour username is: ${username}\n\nTo choose a new password, enter this code in the game:\n\n    ${code}${foot}` };
    return { subject: `Confirm your new Hollowmere email: ${code}`,
      text: `Hi ${username},\n\nTo use this address for your Hollowmere account, enter this code in the game:\n\n    ${code}${foot}` };
  }

  // a sign-up that never confirmed can't hold an email (or a username) forever
  function releaseStale(user) {
    if (!user || !user.email_hash || user.email_verified || now() - user.created < UNVERIFIED_HOLD_MS) return false;
    if (q.charsByAccount.all(user.id).length) return false;
    q.deleteCodesFor.run(user.id); q.deleteSessionsFor.run(user.id); q.deleteUser.run(user.id);
    return true;
  }

  const routes = {
    register(body) {
      const username = String(body.username || '').trim();
      const password = String(body.password || '');
      const email = normalEmail(body.email);
      if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) return fail(400, 'Usernames are 3 to 20 letters, numbers or underscores.');
      if (!validEmail(email)) return fail(400, 'Enter a real email address. You need it to confirm your account and to get back in.');
      const pw = passwordProblem(password); if (pw) return fail(400, pw);
      const byName = q.userByName.get(username);
      if (byName && !releaseStale(byName)) return fail(409, 'That username is taken.');
      const byEmail = q.userByEmail.get(vault.lookup(email));
      if (byEmail && !releaseStale(byEmail)) return fail(409, 'That email already has an account. Sign in, or use "Forgot password?".');
      const { salt, hash } = DB.hashPassword(password);
      const id = Number(q.insertEmailUser.run(username, salt, hash, now(), vault.encrypt(email), vault.lookup(email)).lastInsertRowid);
      const sent = sendCode(q.userById.get(id), 'verify', email);
      return out(200, { verify: true, username, email: maskEmail(email), ...devCode(sent) });
    },

    verify(body) {
      const u = q.userByName.get(String(body.username || '').trim());
      if (!u || !u.email_hash) return fail(400, 'That code has expired. Ask for a new one.');
      if (u.email_verified) return fail(400, 'This account is already confirmed. Sign in instead.');
      const r = useCode(u, 'verify', body.code);
      if (r.error) return fail(400, r.error);
      q.setEmailVerified.run(u.id);
      const ban = staff.banOf(u.id);
      if (ban) return fail(403, staff.banText(ban));
      return out(200, issue(u.id));
    },

    resend(body) {
      const u = q.userByName.get(String(body.username || '').trim());
      if (u && u.email_hash && !u.email_verified) {
        const sent = sendCode(u, 'verify', emailOf(u));
        if (sent.throttled) return out(200, { ok: true, wait: RESEND_SECONDS });
        return out(200, { ok: true, ...devCode(sent) });
      }
      return out(200, { ok: true });
    },

    login(body) {
      const u = findUser(body.username || body.login);
      if (!u || !DB.checkPassword(String(body.password || ''), u.salt, u.hash)) return fail(401, 'Wrong username or password.');
      const ban = staff.banOf(u.id);
      if (ban) return fail(403, staff.banText(ban));
      if (u.email_hash && !u.email_verified) {
        const sent = sendCode(u, 'verify', emailOf(u)); // throttled, so signing in twice doesn't spam
        return fail(403, 'Confirm your email first. We sent you a code.', { verify: true, username: u.username, email: maskEmail(emailOf(u)), ...devCode(sent) });
      }
      return out(200, issue(u.id));
    },

    forgot(body) {
      const u = findUser(body.email || body.username || body.login);
      const email = emailOf(u);
      if (u && email) sendCode(u, 'reset', email); // reset codes are never shown on screen, only emailed
      return out(200, { ok: true, message: 'If that account has an email, a reset code is on its way. Check your inbox (and spam).' });
    },

    reset(body) {
      const u = findUser(body.email || body.username || body.login);
      const pw = passwordProblem(String(body.password || ''));
      if (pw) return fail(400, pw);
      if (!u || !u.email_hash) return fail(400, 'That code has expired. Ask for a new one.');
      const r = useCode(u, 'reset', body.code);
      if (r.error) return fail(400, r.error);
      const { salt, hash } = DB.hashPassword(String(body.password));
      store.tx(() => {
        q.setPassword.run(salt, hash, u.id);
        q.setEmailVerified.run(u.id); // the code came to their inbox, so the email is theirs
        q.deleteSessionsFor.run(u.id); // anyone else signed in is signed out
      });
      const ban = staff.banOf(u.id);
      if (ban) return fail(403, staff.banText(ban));
      return out(200, { ...issue(u.id), username: u.username });
    },

    account(body) {
      const u = accountOfToken(body.token);
      if (!u) return fail(401, 'Sign in again.');
      const pending = q.codeFor.get(u.id, 'email');
      let pendingEmail = null;
      if (pending && pending.expires > now()) { try { pendingEmail = maskEmail(vault.decrypt(JSON.parse(pending.data).enc)); } catch { /* ignore */ } }
      return out(200, { username: u.username, email: maskEmail(emailOf(u)) || null, verified: !!u.email_verified, pendingEmail });
    },

    setemail(body) {
      const u = accountOfToken(body.token);
      if (!u) return fail(401, 'Sign in again.');
      if (!DB.checkPassword(String(body.password || ''), u.salt, u.hash)) return fail(401, 'Wrong password.');
      const email = normalEmail(body.email);
      if (!validEmail(email)) return fail(400, 'Enter a real email address.');
      const other = q.userByEmail.get(vault.lookup(email));
      if (other && other.id === u.id) return fail(400, 'That is already your email.');
      if (other && !releaseStale(other)) return fail(409, 'That email already has an account.');
      const sent = sendCode(u, 'email', email, JSON.stringify({ enc: vault.encrypt(email), hash: vault.lookup(email) }));
      return out(200, { ok: true, email: maskEmail(email), ...(sent.throttled ? { wait: RESEND_SECONDS } : {}) });
    },

    confirmemail(body) {
      const u = accountOfToken(body.token);
      if (!u) return fail(401, 'Sign in again.');
      const r = useCode(u, 'email', body.code);
      if (r.error) return fail(400, r.error);
      const { enc, hash } = JSON.parse(r.row.data);
      const other = q.userByEmail.get(hash);
      if (other && other.id !== u.id) return fail(409, 'That email already has an account.');
      q.setEmail.run(enc, hash, 1, u.id);
      // tell the old address, so a stolen session can't quietly take the account
      const old = emailOf(u);
      if (old) Promise.resolve(mailer.send({ to: old, subject: 'Your Hollowmere email was changed',
        text: `Hi ${u.username},\n\nThe email on your Hollowmere account was just changed to ${maskEmail(vault.decrypt(enc))}.\nIf this wasn't you, use "Forgot password?" in the game right away, or contact staff.\n\nHollowmere` })).catch(() => {});
      return out(200, { ok: true, email: maskEmail(vault.decrypt(enc)) });
    },
  };

  // With no mail provider (a server on your own PC), the sign-up code is shown on screen
  // so you can still make accounts. Reset codes are never shown: that would let anyone
  // take any account.
  function devCode(sent) { return !mailer.live && sent && sent.code ? { devCode: sent.code } : {}; }

  return {
    routes: Object.keys(routes),
    handle(route, body) { return Object.hasOwn(routes, route) ? routes[route](body || {}) : null; },
  };
}

module.exports = { createAccounts, CODE_MINUTES, CODE_TRIES };
