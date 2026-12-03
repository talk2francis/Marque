import { spawn } from 'node:child_process'
import { closeSync, fstatSync, openSync, constants } from 'node:fs'

function asDatabaseOwner(url, command, args, stdio) {
  const db = url.pathname.slice(1)
  const allowedName = /^[a-z][a-z0-9_]{0,62}$/
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      (url.port || '5432') !== '5432' || !allowedName.test(db) || !allowedName.test(url.username) ||
      ['postgres', 'template0', 'template1'].includes(db) || url.username === 'postgres' ||
      !/^[A-Za-z0-9_-]{24,}$/.test(url.password) || url.search || url.hash) {
    throw new Error('restore requires a local application database login')
  }

  return spawn('setpriv', [
    '--reuid=nobody', '--regid=nogroup', '--clear-groups', '--no-new-privs',
    command, '--no-password', '--dbname', db, ...args,
  ], {
    cwd: '/', stdio,
    env: { PATH: '/usr/bin:/bin', LC_ALL: 'C.UTF-8', HOME: '/nonexistent', PGHOST: '127.0.0.1', PGPORT: '5432',
      PGUSER: url.username, PGPASSWORD: url.password, PGCONNECT_TIMEOUT: '10' },
  })
}

function finished(child) {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (status) => status === 0 ? resolve() : reject(new Error('PostgreSQL command failed')))
  })
}

/** Import a custom-format pg_dump as its database owner and an unprivileged Unix user. */
export async function restoreArchive(path, url) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  let child
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || file.uid !== 0 || (file.mode & 0o777) !== 0o600) {
      throw new Error('restore archive must be root-owned with mode 600')
    }
    // Keep the file seekable for pg_restore. The child gets this descriptor rather than access to the private folder.
    child = asDatabaseOwner(url, 'pg_restore', [
      '--no-owner', '--no-privileges', '--single-transaction',
    ], [fd, 'ignore', 'pipe'])
  } finally {
    closeSync(fd)
  }
  let diagnostics = ''
  child.stderr.setEncoding('utf8').on('data', (text) => {
    diagnostics = (diagnostics + text).slice(-4096)
  })
  try { await finished(child) }
  catch {
    // Report only a fixed category. PostgreSQL errors can contain private row data or URLs.
    const categories = [
      [/unsupported version|unrecognized configuration parameter/i, 'incompatible PostgreSQL versions'],
      [/authentication failed|no password supplied|no pg_hba/i, 'database login was refused'],
      [/connection refused|connection timed out|could not connect/i, 'local database is unreachable'],
      [/permission denied|must be (owner|superuser)/i, 'database permissions were insufficient'],
      [/could not seek|unexpected end|could not read from input|does not appear to be a valid archive/i, 'archive was unreadable'],
      [/setpriv:|not found|failed to execute|could not open/i, 'restricted client could not be started'],
    ]
    const category = categories.find(([pattern]) => pattern.test(diagnostics))?.[1]
    throw new Error(`the restricted archive import failed${category ? ` (${category})` : ''}`)
  }
}

export async function checkRestoredDatabase(url, sql) {
  const child = asDatabaseOwner(url, 'psql', ['-XAtq', '--set=ON_ERROR_STOP=1', '--command', sql], ['ignore', 'pipe', 'ignore'])
  const exit = finished(child)
  const reading = (async () => {
    let output = ''
    for await (const chunk of child.stdout) output += chunk
    return output.trim()
  })()
  const [, output] = await Promise.all([exit, reading])
  return output
}
