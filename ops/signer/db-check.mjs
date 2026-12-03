// Logs in to the database in a keeper.env file, read from standard input, and reads the job columns the keeper needs.
// It changes nothing and prints nothing from the database.   node db-check.mjs < keeper.env
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'

const url = readFileSync(0, 'utf8').match(/^DATABASE_URL=(postgres:\/\/signer_keeper:[A-Za-z0-9_-]{40,}@10\.77\.0\.1:5433\/[a-z][a-z0-9_]{0,62})$/m)?.[1]
const postgres = createRequire(new URL('../../packages/db/package.json', import.meta.url))('postgres')
try {
  if (!url) throw new Error('not a keeper.env file')
  const sql = postgres(url, { max: 1, connect_timeout: 10, idle_timeout: 1, onnotice: () => undefined })
  await sql`select chain_id, job_id, state, intent_id, provider from commerce_job limit 1`
  await sql`select status from worker_status where worker = 'keeper'`
  await sql.end({ timeout: 5 })
} catch {
  // The error is not printed: it could include the address it was given.
  console.error('FAIL: the keeper could not log in to the database and read its tables')
  process.exit(1)
}
