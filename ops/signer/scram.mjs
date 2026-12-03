// Prints PostgreSQL's one-way login check (a SCRAM-SHA-256 verifier) for the password in a keeper.env file, read from
// standard input. The database can check a login with it, but it cannot be used to log in. The password is never
// printed.   node scram.mjs < keeper.env
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'

const m = readFileSync(0, 'utf8').match(/^DATABASE_URL=postgres:\/\/signer_keeper:([A-Za-z0-9_-]{40,})@10\.77\.0\.1:5433\/[a-z_]+$/m)
if (!m) {
  console.error('FAIL: that is not a keeper.env file')
  process.exit(1)
}
const salt = randomBytes(16)
const salted = pbkdf2Sync(m[1], salt, 4096, 32, 'sha256')
const hmac = (text) => createHmac('sha256', salted).update(text).digest()
const stored = createHash('sha256').update(hmac('Client Key')).digest('base64')
console.log(`SCRAM-SHA-256$4096:${salt.toString('base64')}$${stored}:${hmac('Server Key').toString('base64')}`)
