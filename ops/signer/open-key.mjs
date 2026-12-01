// Checks that an encrypted key opens and matches its file name. Prints only the public address.   node open-key.mjs DIR
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { privateKeyToAccount } from 'viem/accounts'
import { loadKeystore } from '../../packages/commerce/src/keystore.ts'

try {
  const dir = process.argv[2]
  const files = readdirSync(join(dir, 'wallets'))
  const { address } = privateKeyToAccount(loadKeystore(dir))
  if (files.length !== 1 || files[0] !== `${address.toLowerCase()}.json`) throw new Error('mismatch')
  console.log(address)
} catch {
  // The error text is not printed: it could include the values it was given.
  console.error('FAIL: the key did not open or does not match its file name')
  process.exit(1)
}
