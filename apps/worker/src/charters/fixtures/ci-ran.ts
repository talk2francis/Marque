import { afterAll, afterEach } from 'vitest'

/**
 * In GitHub Actions only: one notice per integration file saying how many of its tests ran on the fixture database.
 * CI annotations can be read through the API where the job log cannot, so this is how a green CI run shows these files
 * actually ran rather than being skipped. Call it inside the file's `describe.skipIf(...)` block: a skipped block runs
 * no hook, so a skipped file leaves no notice. Prints the database name only, never an address or a credential.
 */
export function noticeRunInCi(file: string, url: string | undefined): void {
  if (process.env['GITHUB_ACTIONS'] !== 'true') return
  let ran = 0
  afterEach(() => { ran += 1 })
  afterAll(() => {
    // Read here, not when the block is collected: a skipped block is still collected, without a database URL.
    const db = url ? new URL(url).pathname.slice(1).replace(/[^a-z0-9_]/g, '') : 'no database'
    console.log(`::notice title=PostgreSQL integration ran::${file}: ${ran} tests ran on ${db}`)
  })
}
