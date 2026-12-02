import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import webRuntime from './web-runtime.cjs'

const USABLE = 100 - 3 // Postgres max_connections less superuser_reserved_connections
const SPARE = 5 // the nightly pg_dump (two databases), a psql session and one-off scripts
const ALERTS = 2 // ops/marque-alerts.mjs

const source = readFileSync(new URL('../ecosystem.config.cjs', import.meta.url), 'utf8')
const module = { exports: {} }
const fs = {
  existsSync: (path) => path === '/root/.marque/secrets.env',
  // The host's own setting must not override a per-process limit.
  readFileSync: (path) => { if (path === '/root/.marque/secrets.env') return 'PGPOOL_MAX=10\nCHARTERS_PGPOOL_MAX=10\n'; throw new Error('missing fixture file') },
  readlinkSync: () => { throw new Error('missing fixture file') },
}
runInNewContext(source, { module, require: (name) => (name === './ops/web-runtime.cjs' ? webRuntime : fs), process: { env: {} } })
const apps = module.exports.apps

test('every process that opens database connections has its own limit', () => {
  const uses = (app) => app.cwd.endsWith('/apps/worker') || app.cwd.endsWith('/apps/web')
  // 13 since 2 Dec 2026: the keeper moved to the signing server.
  assert.ok(apps.filter(uses).length >= 13)
  for (const app of apps.filter(uses)) {
    for (const key of ['PGPOOL_MAX', 'CHARTERS_PGPOOL_MAX']) assert.match(String(app.env[key]), /^[1-5]$/, `${app.name} ${key}`)
  }
})

test('both web slots and every worker together stay under the Postgres limit', () => {
  const chartersUsers = new Set(['marque-web', 'marque-web-b', 'marque-mcp', 'marque-charters-worker', 'charters-fixture-mm'])
  let total = ALERTS
  for (const app of apps) {
    if (!app.cwd.endsWith('/apps/worker') && !app.cwd.endsWith('/apps/web')) continue
    const each = Number(app.env.PGPOOL_MAX) + (chartersUsers.has(app.name) ? Number(app.env.CHARTERS_PGPOOL_MAX) : 0)
    total += each * (app.instances ?? 1)
  }
  assert.ok(total + SPARE <= USABLE, `worst case ${total} + ${SPARE} spare is over ${USABLE}`)
  console.log(`worst case: ${total} of ${USABLE} connections`)
})
