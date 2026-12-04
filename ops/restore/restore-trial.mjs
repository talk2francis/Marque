import { lstatSync, readFileSync } from 'node:fs'
import { checkRestoreAuthority, checkRestoredDatabase, restoreArchive, restoreLegacySql } from './restore-archive.mjs'

try {
  const [key, operation, table] = process.argv.slice(2)
  if (process.getuid() !== 0 || !operation || process.argv.length > 5 || !['DATABASE_URL', 'CHARTERS_DATABASE_URL'].includes(key)) {
    throw new Error('give one application database setting name and an archive path or check')
  }
  const settings = '/root/.marque/secrets.env'
  const info = lstatSync(settings)
  if (!info.isFile() || info.uid !== 0 || (info.mode & 0o777) !== 0o600) throw new Error('settings are not private')
  const lines = readFileSync(settings, 'utf8').split('\n').filter((line) => line.startsWith(key + '='))
  if (lines.length !== 1) throw new Error('expected one configured application database address')
  let url
  try { url = new URL(lines[0].slice(key.length + 1)) } catch { throw new Error('invalid application database address') }
  if (operation === '--legacy-sql' && !table) await restoreLegacySql(url)
  else if (operation === '--verify-login' && !table) {
    await checkRestoreAuthority(url)
    console.log('PASS: authenticated database owner has no administrative role or membership.')
  }
  else if (operation === '--analyze' && !table) await checkRestoredDatabase(url, 'ANALYZE')
  else if (operation === '--count' && ['agent', 'probe', 'conformance_result', 'receipt', 'sealed_call',
    'commerce_job', 'commerce_event', 'hire_intent', 'rating', 'charter_v2'].includes(table)) {
    const count = await checkRestoredDatabase(url, `select count(*) from public."${table}"`)
    if (!/^[0-9]+$/.test(count)) throw new Error('a row count was not returned')
    console.log(count)
  } else if (operation.startsWith('/') && !table) await restoreArchive(operation, url)
  else throw new Error('unknown restore operation')
} catch (error) {
  console.error(`FAIL: ${error.code ? 'a local file could not be opened safely' : error.message}`)
  process.exitCode = 1
}
