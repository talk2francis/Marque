// Creates one signing key, encrypted, for the service user that runs it. Prints only the public address.
//   node keygen.mjs DIR    DIR must be an empty folder that this user owns, with mode 0700
// Layout: DIR/.env.local (WALLET_PASSWORD) and DIR/wallets/<address>.json (Web3 keystore v3: scrypt, aes-128-ctr).
// loadKeystore() in packages/commerce (imported below) and the seller SDK both read it. The key and the password are never printed,
// passed as arguments or put in the environment. If any step fails, this run's files are removed.
import { createCipheriv, randomBytes, randomUUID, scryptSync } from 'node:crypto'
import { chmodSync, closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, rmSync, writeSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { keccak256, recoverMessageAddress, toHex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { loadKeystore } from '../../packages/commerce/src/keystore.ts'

const stop = (m) => { console.error(`FAIL: ${m}`); process.exit(1) }
const dir = process.argv[2]
if (process.argv.length !== 3 || !dir || !isAbsolute(dir) || resolve(dir) !== dir) stop('give one absolute folder path')
const uid = process.getuid()
if (uid === 0 || process.geteuid() === 0) stop('never run this as root')
process.umask(0o077)
let st
try { st = lstatSync(dir) } catch { stop('the folder does not exist') }
if (!st.isDirectory()) stop('the path is not a real folder')
if (st.uid !== uid) stop('another user owns the folder')
if ((st.mode & 0o7777) !== 0o700) stop('the folder mode is not 0700')
if (readdirSync(dir).length) stop('the folder is not empty, so an existing key could be there; nothing was changed')

// From here on, the folder was empty, so everything in it was made by this run.
const cleanUp = () => { for (const f of ['.env.local', 'wallets']) rmSync(join(dir, f), { recursive: true, force: true }) }
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { cleanUp(); process.exit(1) })
const save = (path, text) => {
  const fd = openSync(path, 'wx', 0o400) // refuses to replace a file
  try { writeSync(fd, text); fsyncSync(fd) } finally { closeSync(fd) }
}
const key = randomBytes(32)
try {
  const password = randomBytes(32).toString('base64url')
  const { address } = privateKeyToAccount(toHex(key))
  const salt = randomBytes(32), iv = randomBytes(16)
  const kdfparams = { dklen: 32, n: 262144, r: 8, p: 1, salt: salt.toString('hex') }
  const dk = scryptSync(Buffer.from(password, 'utf8'), salt, 32, { N: kdfparams.n, r: 8, p: 1, maxmem: 512 * 1024 * 1024 })
  const cipher = createCipheriv('aes-128-ctr', dk.subarray(0, 16), iv)
  const ciphertext = Buffer.concat([cipher.update(key), cipher.final()])
  const mac = keccak256(Buffer.concat([dk.subarray(16, 32), ciphertext])).slice(2)
  dk.fill(0)
  mkdirSync(join(dir, 'wallets'), { mode: 0o700 })
  save(join(dir, '.env.local'), `WALLET_PASSWORD=${password}\n`)
  save(join(dir, 'wallets', `${address}.json`), JSON.stringify({
    version: 3, id: randomUUID(), address: address.slice(2).toLowerCase(),
    crypto: { cipher: 'aes-128-ctr', cipherparams: { iv: iv.toString('hex') }, ciphertext: ciphertext.toString('hex'), kdf: 'scrypt', kdfparams, mac },
  }))
  // Read the key back the way the services do, sign with it, and recover the address from the signature.
  const reopened = privateKeyToAccount(loadKeystore(dir))
  const message = `Marque signer self-test ${randomUUID()}`
  const recovered = await recoverMessageAddress({ message, signature: await reopened.signMessage({ message }) })
  if (reopened.address !== address || recovered !== address) throw new Error('self-test')
  chmodSync(join(dir, 'wallets'), 0o500)
  console.log(address)
} catch {
  // The error text is not printed: a library error could include the values it was given.
  cleanUp()
  stop('the key could not be created and checked; its files were removed')
} finally {
  key.fill(0)
}
