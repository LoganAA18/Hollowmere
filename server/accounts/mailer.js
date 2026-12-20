// Sends account emails (sign-up codes, password resets).
//
// Hosted server: set RESEND_API_KEY and MAIL_FROM (for example
// "Hollowmere <no-reply@yourdomain.com>") and mail goes out through Resend's HTTP API.
// Any other provider can be dropped in by passing { send } to createServer.
//
// With no provider set (playing on your own PC), nothing is emailed: the message is
// printed in the server window instead, so you can still copy the code.
function createMailer({ env = process.env, log = console.log } = {}) {
  const key = env.RESEND_API_KEY, from = env.MAIL_FROM;
  if (key && from) {
    return {
      live: true,
      async send({ to, subject, text }) {
        const r = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ from, to: [to], subject, text }),
        });
        if (!r.ok) throw new Error(`mail provider said ${r.status}: ${(await r.text()).slice(0, 200)}`);
      },
    };
  }
  return {
    live: false,
    async send({ to, subject, text }) {
      log(`\n---- Hollowmere email (not sent: no mail provider set) ----\nTo: ${to}\nSubject: ${subject}\n\n${text}\n----------------------------------------------------------\n`);
    },
  };
}

module.exports = { createMailer };
