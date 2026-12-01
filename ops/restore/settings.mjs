// Used by restore-new-host.sh:   node settings.mjs drill HOST   or   node settings.mjs rebuild FILE
// Writes /root/.marque/secrets.env, then creates the database logins and empty databases. It prints only
// "KEY role database" for each database, and never a value from the settings.
// drill: public settings from drill.env, plus a new random database password and website secret.
// rebuild: the given file, in which every secret must be new.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const stop = (why) => { console.error(`FAIL: ${why}`); process.exit(1) }
const [mode, arg] = process.argv.slice(2)
if (!['drill', 'rebuild'].includes(mode) || !arg) stop('usage: settings.mjs drill HOST | rebuild FILE')

const OUT = '/root/.marque/secrets.env'
const FORBIDDEN = /(_PK$|PRIVATE_?KEY|WALLET_PASSWORD|KEYSTORE|MNEMONIC|SEED|SESSION_MASTER)/i
const DATABASES = ['DATABASE_URL', 'CHARTERS_DATABASE_URL']

/**
 * Reads plain NAME=value lines. The build reads this file as shell, systemd reads it in its own way, and PM2's settings
 * (ecosystem.config.cjs) keep any quotes as part of the value. A plain value means the same thing to all three, so quotes
 * and anything a shell could change or run are refused.
 */
function parse(text) {
  const out = new Map()
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim() || line.startsWith('#')) continue
    const m = line.match(/^([A-Z][A-Z0-9_]*)=([A-Za-z0-9_.,:/@%+=?-]*)$/)
    if (!m) stop(`line ${i + 1} of the settings is not a plain NAME=value line (quotes, spaces and symbols like & or $ are not allowed)`)
    if (out.has(m[1])) stop(`${m[1]} is in the settings twice`)
    if (FORBIDDEN.test(m[1])) stop(`${m[1]} must never be on this server`)
    out.set(m[1], m[2])
  }
  return out
}

let env
if (mode === 'drill') {
  const password = randomBytes(24).toString('hex')
  env = parse(readFileSync(new URL('./drill.env', import.meta.url), 'utf8'))
  env.set('MARQUE_PUBLIC_URL', `https://${arg}`)
  env.set('DATABASE_URL', `postgresql://marque:${password}@127.0.0.1:5432/marque`)
  env.set('CHARTERS_DATABASE_URL', `postgresql://marque:${password}@127.0.0.1:5432/marque_charters`)
  env.set('MARQUE_CLAIM_SECRET', randomBytes(32).toString('hex'))
} else {
  env = parse(readFileSync(arg, 'utf8'))
  for (const k of [...DATABASES, 'REDIS_URL', 'MARQUE_PUBLIC_URL', 'MARQUE_CLAIM_SECRET']) if (!env.get(k)) stop(`${k} is missing from the settings`)
}

// Every database is on this server. Two databases may share a login, but then they must share its password too.
const logins = new Map()
const databases = []
for (const key of DATABASES) {
  let u
  try { u = new URL(env.get(key)) } catch { stop(`${key} is not a database address`) }
  const role = decodeURIComponent(u.username), password = decodeURIComponent(u.password), db = u.pathname.slice(1)
  if (!['postgres:', 'postgresql:'].includes(u.protocol) || !['127.0.0.1', 'localhost'].includes(u.hostname) || (u.port || '5432') !== '5432') stop(`${key} must be on this server, on port 5432`)
  if (!/^[a-z][a-z0-9_]*$/.test(role) || !/^[a-z][a-z0-9_]*$/.test(db) || role === 'postgres' || db === 'postgres') stop(`${key} has an unexpected login or database name`)
  if (!/^[A-Za-z0-9_-]{24,}$/.test(password)) stop(`${key} needs a password of at least 24 letters, digits, - or _`)
  if (logins.has(role) && logins.get(role) !== password) stop('the same database login has two passwords')
  if (databases.some((d) => d.db === db)) stop('both databases have the same name')
  logins.set(role, password)
  databases.push({ key, role, db })
}

// "wx" stops if the file is already there.
writeFileSync(OUT, [...env].map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' })

// The password goes to psql on its input, never on a command line, and Postgres does not log these statements.
const sql = ["set log_statement = 'none'; set log_min_duration_statement = -1; set log_min_error_statement = 'panic'; set password_encryption = 'scram-sha-256';",
  ...[...logins].map(([role, password]) => `create role ${role} login nosuperuser nocreatedb nocreaterole password '${password}';`),
  ...databases.map(({ role, db }) => `create database ${db} owner ${role};`)].join('\n')
const r = spawnSync('sudo', ['-u', 'postgres', 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { input: sql, stdio: ['pipe', 'ignore', 'ignore'], cwd: '/' })
if (r.status !== 0) stop('could not create the database logins and databases')
for (const { key, role, db } of databases) console.log(key, role, db)
