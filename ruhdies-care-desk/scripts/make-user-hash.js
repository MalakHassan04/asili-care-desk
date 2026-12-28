// Make a password and its bcrypt hash for a new portal account.
// Usage (from this folder, after `npm install`): node scripts/make-user-hash.js
// Put only the HASH in SEED_USERS or the users table; give the password to the person.
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const pw = process.argv[2] || ('Ruhdies-' + crypto.randomInt(1000, 9999) + '-' + crypto.randomBytes(2).toString('hex'));
console.log('password:', pw);
console.log('hash:    ', bcrypt.hashSync(pw, 10));
