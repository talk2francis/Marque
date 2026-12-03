#!/usr/bin/env node
// Stage a database pair on the already rehearsed, private rebuild host.
// node restore-final.mjs DECRYPTED_DIRECTORY MAIN_DB CHARTERS_DB NEW_SETTINGS_FILE
import { spawn, spawnSync } from 'node:child_process'
import { createReadStream, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { createGunzip } from 'node:zlib'

const current = '/root/.marque/secrets.env'
const names = ['DATABASE_URL', 'CHARTERS_DATABASE_URL']
const prefixes = ['marque', 'charters']
const hostEnv = { PATH: '/usr/sbin:/usr/bin:/bin', LC_ALL: 'C.UTF-8' }
const stop = (message) => { throw new Error(message) }
const privateFile = (file) => {
  const info = lstatSync(file)
  return info.isFile() && info.uid === 0 && (info.mode & 0o777) === 0o600
}
const privateDirectory = (file) => {
  const info = lstatSync(file)
  return info.isDirectory() && info.uid === 0 && (info.mode & 0o077) === 0
}
const admin = (args) => {
  const result = spawnSync('runuser', ['-u', 'postgres', '--', 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-d', 'postgres', ...args], {
    cwd: '/', env: hostEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (result.status !== 0) stop('the local Postgres database administration check failed')
  return result.stdout.trim()
}
const restore = async (dump, url, label) => {
  const child = spawn('setpriv', ['--reuid=nobody', '--regid=nogroup', '--clear-groups', '--no-new-privs',
    'psql', '-Xq', '--no-password', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-f', '-'], {
    cwd: '/', stdio: ['pipe', 'ignore', 'ignore'],
    env: { ...hostEnv, HOME: '/nonexistent', PGHOST: '127.0.0.1', PGPORT: '5432',
      PGDATABASE: url.pathname.slice(1), PGUSER: url.username, PGPASSWORD: url.password, PGCONNECT_TIMEOUT: '10' },
  })
  const exit = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', (status) => status === 0 ? resolve() : reject(new Error('psql failed')))
  })
  try { await Promise.all([exit, pipeline(createReadStream(dump), createGunzip(), child.stdin)]) }
  catch { stop(`the ${label} restore failed`) }
}

async function main() {
  const [dir, first, second, staged] = process.argv.slice(2)
  if (process.getuid() !== 0 || process.argv.length !== 6 || !isAbsolute(dir) ||
      !isAbsolute(staged) || staged === current) stop('give a private input directory, two new database names and a new settings file')
  const databases = [first, second]
  const valid = (name) => /^[a-z][a-z0-9_]{0,62}$/.test(name) && !['postgres', 'template0', 'template1'].includes(name)
  if (!databases.every(valid) || first === second) stop('use two different new application database names')
  if (!privateFile(current)) stop('the current settings must be a root-owned regular file with mode 600')
  if (!privateDirectory(dir) || !privateDirectory(dirname(staged))) stop('the input and staged settings directories must be private and root-owned')
  const input = readdirSync(dir)
  const files = prefixes.map((prefix) => {
    const matches = input.filter((name) => new RegExp(`^${prefix}-[0-9]{8}T[0-9]{6}Z\\.sql\\.gz$`).test(name))
    if (matches.length !== 1 || !privateFile(join(dir, matches[0]))) stop(`give exactly one private ${prefix} dump`)
    return matches[0]
  })
  if (files[0].slice('marque-'.length) !== files[1].slice('charters-'.length)) stop('the dumps must come from the same backup')
  for (const file of files) {
    const result = spawnSync('gzip', ['-t', '--', join(dir, file)], { env: hostEnv, stdio: 'ignore' })
    if (result.status !== 0) stop('a compressed dump is unreadable')
  }
  let settings = readFileSync(current, 'utf8')
  const urls = names.map((key, index) => {
    const pattern = new RegExp(`^${key}=([^\\r\\n]+)$`, 'gm')
    const matches = [...settings.matchAll(pattern)]
    if (matches.length !== 1) stop(`${key} must occur once in the current settings`)
    let url
    try { url = new URL(matches[0][1]) } catch { stop(`${key} is not valid`) }
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      (url.port || '5432') !== '5432' || !valid(url.username) || !/^[A-Za-z0-9_-]{24,}$/.test(url.password) ||
      url.search || url.hash) stop(`${key} is not a local application database address`)
    url.pathname = `/${databases[index]}`
    settings = settings.replace(pattern, `${key}=${url}`)
    return url
  })
  const occupied = admin(['-c', `select count(*) from pg_database where datname in ('${first}','${second}')`])
  if (occupied !== '0') stop('a target database already exists')
  const logins = [...new Set(urls.map((url) => url.username))]
  for (const login of logins) {
    const limited = admin(['-c', `select count(*) from pg_roles where rolname='${login}' and rolcanlogin and not rolsuper and not rolcreaterole and not rolcreatedb and not rolreplication and not rolbypassrls`])
    if (limited !== '1') stop('a website database login is missing or has administrative privileges')
  }
  // Reserve the staging destination before touching Postgres. Do not write usable settings to it until both restores pass.
  writeFileSync(staged, '', { flag: 'wx', mode: 0o600 })
  for (const [index, database] of databases.entries()) {
    admin(['-c', `create database "${database}" with owner "${urls[index].username}" template template0`])
    await restore(join(dir, files[index]), urls[index], prefixes[index])
    console.log(`Restored ${prefixes[index]} into ${database}`)
  }
  writeFileSync(staged, settings, { mode: 0o600 })
  console.log('PASS: both new databases are staged. Compare the data before using the staged settings.')
}

main().catch((error) => {
  const message = error.code ? 'a local file or program could not be opened safely' : error.message
  console.error(`FAIL: ${message}. Keep the existing settings in use.`)
  process.exitCode = 1
})
