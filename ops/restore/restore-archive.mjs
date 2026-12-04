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
  await checkRestoreAuthority(url)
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
  await checkRestoreAuthority(url)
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

/** Check the authenticated login, rather than a role selected inside an administrator session. */
export async function checkRestoreAuthority(url) {
  const expected = `${url.username}|${url.pathname.slice(1)}|t`
  const actual = await checkRestoredDatabase(url, `
    select session_user, current_database(),
      current_user = session_user and d.datdba = r.oid and r.rolcanlogin
      and not (r.rolsuper or r.rolcreaterole or r.rolcreatedb or r.rolreplication or r.rolbypassrls)
      and not exists (select from pg_auth_members m where m.member = r.oid)
      and not exists (
        select from pg_roles elevated
        where elevated.rolname in ('pg_read_server_files', 'pg_write_server_files', 'pg_execute_server_program')
          and pg_has_role(r.oid, elevated.oid, 'MEMBER')
      )
      and has_database_privilege(d.oid, 'CONNECT') and has_database_privilege(d.oid, 'CREATE')
    from pg_database d join pg_roles r on r.rolname = session_user
    where d.datname = current_database()
  `)
  if (actual !== expected) throw new Error('restore requires its actual database owner login without administrative privileges or memberships')
}

/** The legacy gzip stream has the same database and Unix privilege boundary as custom archives. */
export async function restoreLegacySql(url) {
  await checkRestoreAuthority(url)
  const child = asDatabaseOwner(url, 'psql', [
    '-X', '-q', '--set=ON_ERROR_STOP=1', '--single-transaction', '--file=-',
  ], ['inherit', 'ignore', 'ignore'])
  await finished(child)
  await checkRestoreAuthority(url)
}
