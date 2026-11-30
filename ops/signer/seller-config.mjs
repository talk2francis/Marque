// Writes one seller's studio.toml into its own work folder, from the approved code's config. Run by the service user
// before each start:   node seller-config.mjs SERVICE
// It changes only the wallet address and keystore folder, plus, for a testnet seller, the network, the token and x402
// (the same changes as scripts/testnet-sellers.mjs). It reads the address from the keystore's file name, not its contents.
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..')
const VAR = '/var/lib/marque-signer', TESTNET_U = '0xc70B8741B8B07A6d61E54fd4B20f22Fa648E5565'
const fail = (m) => { console.error(`FAIL: ${m}`); process.exit(1) }
const name = process.argv[2]
const row = readFileSync('/etc/marque-signer/services.conf', 'utf8').split('\n').map((l) => l.trim().split(/\s+/)).find((r) => r[0] === name && r[2] === 'seller')
if (!row) fail('unknown seller')
const [, , , , chain, key] = row
const wallets = join(VAR, 'keys', key, 'wallets')
const files = readdirSync(wallets).filter((f) => /^0x[0-9a-fA-F]{40}\.json$/.test(f))
if (files.length !== 1) fail('expected exactly one keystore')
const address = files[0].slice(0, 42)
const once = (text, re, to) => { const n = (text.match(new RegExp(re.source, re.flags + 'g')) ?? []).length; if (n !== 1) fail(`expected one match for ${re.source}, found ${n}`); return text.replace(re, to) }
let out = readFileSync(join(ROOT, 'agents', key, 'studio.toml'), 'utf8')
out = once(out, /^address[ \t]*=[ \t]*"0x[0-9a-fA-F]{40}"/m, `address = "${address}"`)
out = once(out, /^keystore_dir[ \t]*=.*$/m, `keystore_dir = "${wallets}"`)
if (chain === '97') {
  out = once(out, /^default[ \t]*=[ \t]*"bsc-mainnet"/m, 'default = "bsc-testnet"')
  out = once(out, /^currency[ \t]*=[ \t]*"0x[0-9a-fA-F]{40}".*$/m, `currency = "${TESTNET_U}"`)
  out = out.replace(/(\[payments\.b402_seller\][^[]*?)enabled\s*=\s*true/s, '$1enabled = false')
} else if (chain !== '56' || !/^default[ \t]*=[ \t]*"bsc-mainnet"/m.test(out)) fail('unexpected network')
const target = join(VAR, 'work', name, 'studio.toml')
writeFileSync(`${target}.new`, out, { mode: 0o600 })
renameSync(`${target}.new`, target)
