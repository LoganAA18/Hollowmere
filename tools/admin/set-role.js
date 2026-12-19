#!/usr/bin/env node
// Give an account a staff role from the server machine (the first Owner has to come from
// somewhere). Run it while the server is stopped, or it may not see the change until the
// player signs in again.
//
//   node tools/admin/set-role.js <username> <player|mod|admin|owner> [db file]
//
// The db file defaults to DB_FILE or data/hollowmere.db, the same as the server.
// You can also start the server with HOLLOWMERE_OWNER=<username> to make that account Owner.
const path = require('node:path');
const DB = require('../../server/db');
const { ROLES } = require('../../server/game/admin');

const [username, role, file] = process.argv.slice(2);
if (!username || !ROLES.includes(role)) {
  console.log(`Usage: node tools/admin/set-role.js <username> <${ROLES.join('|')}> [db file]`);
  process.exit(1);
}
const store = DB.open(file || process.env.DB_FILE || path.join(__dirname, '..', '..', 'data', 'hollowmere.db'));
const u = store.q.userByName.get(username);
if (!u) { console.log(`No account named ${username}.`); process.exit(1); }
store.q.setRole.run(role, u.id);
store.q.insertModLog.run(Date.now(), '(server console)', null, 'setrole', username, `${username} ${role}`);
console.log(`${u.username} is now ${role}.`);
store.close();
