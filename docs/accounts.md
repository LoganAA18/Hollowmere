# Accounts: email sign-up, recovery and the encrypted vault

Logan, 2026-12-20: players sign up with an email and confirm it, so they can get back
in like a traditional online game, and private account data is stored encrypted.

## For players
- **New account**: username, email, password. A 6-digit code is emailed; the account
  can't be played until the code is entered. Codes work for 15 minutes, 5 wrong tries.
- **Sign in** with the username or the email.
- **Forgot password or username?**: enter the email (or username). A reset code is
  emailed, and the email also says the username. A new password signs out every other
  device.
- **Older accounts** (made before this) keep working. The character select screen asks
  them to add an email; changing the email later tells the old address.
- A sign-up that never confirms lets go of its username and email after a day.

## What is stored, and how
| Data | How it's kept |
| --- | --- |
| Password | One-way scrypt hash (can't be turned back, not even by us) |
| Email | AES-256-GCM encrypted, plus a keyed fingerprint so we can find the account by email |
| Sign-in tokens, email codes | Only hashes are stored |

The key lives outside the database: `HOLLOWMERE_VAULT_KEY` on the hosted server, or
`data/accounts/vault.key` (made on first start, readable only by the server's user) when
running on your own PC. **Back the key up separately from the database.** Losing it means
stored emails can't be read; leaking it with the database means they can.

## Turning on real email
Set `RESEND_API_KEY` and `MAIL_FROM` (an address on a domain verified with Resend).
Without them the server prints each email in its window, and the sign-up screen fills
the code in for you. Reset codes are never shown on screen. Another provider can be
plugged in through `createServer({ mailer })`.

Code: `server/accounts/` (vault.js, mailer.js, accounts.js). Tests: `tests/signup.test.js`.
