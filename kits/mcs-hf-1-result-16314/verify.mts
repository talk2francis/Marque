/**
 * Reproducibility kit for one stored Marque conformance result (MCS-HF-1, result 16314, BSC block 137201787).
 *
 *   pnpm kit:verify                       offline checks only
 *   BSC_ARCHIVE_RPC_URL=... pnpm kit:verify   plus a chain replay of the ground truth at the case block
 *   pnpm kit:verify --public              plus a comparison with Marque's public commitment for result 16314
 *
 * Prints one JSON report and exits 0 only when every check that ran matches expected.json. The archive URL is read
 * from the environment and never printed. See README.md for what each check does and does not prove.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyWarrantBundle, hfGroundTruth, hfPrompt, stableHash, MCS_VERSION, MCS_TOLERANCE_REVISION, MCS_CODE_ANCHOR } from '@marque/conformance'
import { archiveClient } from '@marque/chain'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const raw = readFileSync(path.join(here, 'bundle.json'))
const bundle = JSON.parse(raw.toString('utf8'))
const expected = JSON.parse(readFileSync(path.join(here, 'expected.json'), 'utf8'))
const checks: Array<{ check: string; ok: boolean; detail: string }> = []
const add = (check: string, ok: boolean, detail: string) => checks.push({ check, ok, detail })
type Report = { state?: string; testCode?: string; checkerProvenance?: { status?: string; sourceSha256?: string; commits?: string[] }; integrity?: string; serviceKey?: string | null; binding?: string; replay?: { agreesWithRecord?: boolean; pass?: boolean } }
const sha = (b: Buffer | string) => `0x${createHash('sha256').update(b).digest('hex')}`

// 1. The file is the one this kit ships.
add('bundle file digest', sha(raw) === expected.bundleFileSha256, sha(raw))

// 2. Offline verification with the checker in this checkout, as of one minute after the recorded run and as of now.
const ranAt = Date.parse(bundle.payload.result.ranAt)
const asOfRecord = verifyWarrantBundle(JSON.parse(raw.toString('utf8')), { now: new Date(ranAt + 60_000) }) as Report
const today = verifyWarrantBundle(JSON.parse(raw.toString('utf8'))) as Report
add('bundle digest', bundle.hash === expected.bundleHash && asOfRecord.integrity === 'MATCH', bundle.hash)
add('verdict as of the record', asOfRecord.state === expected.stateAsOfRecord, String(asOfRecord.state))
add('re-graded answer agrees with the record', asOfRecord.replay?.agreesWithRecord === true && asOfRecord.replay?.pass === true, JSON.stringify(asOfRecord.replay))
add('recorded service binding', asOfRecord.serviceKey === expected.serviceKey && asOfRecord.binding === 'EXACT_RECORDED_SERVICE', String(asOfRecord.serviceKey))
add('verdict today (older than 72 hours)', today.state === 'EXPIRED', String(today.state))
add('test version and tolerance revision', MCS_VERSION === expected.testVersion && MCS_TOLERANCE_REVISION === expected.toleranceRevision, `${MCS_VERSION} / ${MCS_TOLERANCE_REVISION}`)

// 3. The checker source actually in this checkout, hashed the same way as scripts/generate-mcs-code-anchor.mjs.
const files: string[] = []
const scan = (dir: string) => {
  for (const e of readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const name = `${dir}/${e.name}`
    if (e.isDirectory()) scan(name)
    else if (e.isFile() && name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'packages/conformance/src/code-anchor.ts') files.push(name)
  }
}
for (const pkg of ['conformance', 'positions', 'chain', 'probe', 'db']) scan(`packages/${pkg}/src`)
files.push('pnpm-lock.yaml')
const sourceHash = sha(JSON.stringify(files.sort().map((name) => ({ path: name, sha256: sha(readFileSync(path.join(root, name))) }))))
add('checker source in this checkout matches its published anchor', sourceHash === MCS_CODE_ANCHOR.sha256, sourceHash)
// The run recorded a stale anchor constant; production history names the source that graded it (code-anchor-history.ts).
const prov = asOfRecord.checkerProvenance
add('checker that graded the run', asOfRecord.testCode === expected.testCodeStatus && prov?.sourceSha256 === expected.checkerSourceAtRecord && (prov?.commits ?? []).includes(expected.checkerCommitAtRecord),
  `${asOfRecord.testCode}: source ${prov?.sourceSha256} at ${expected.checkerCommitAtRecord.slice(0, 7)}`)

// 4. Optional: re-read the chain at the case block and rebuild the ground truth and the task text.
const tc = bundle.payload.testCase
const client = archiveClient()
if (client) {
  try {
    const testCase = { ...tc, blockNumber: BigInt(tc.blockNumber) }
    const gt = await hfGroundTruth(testCase, { client })
    add('chain replay: ground truth digest', stableHash(gt) === tc.groundTruthHash, stableHash(gt))
    add('chain replay: task text', hfPrompt(testCase, gt) === tc.prompt, 'identical to the stored prompt')
  } catch (e) {
    add('chain replay', false, e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, '<rpc>').slice(0, 200) : 'error')
  }
} else checks.push({ check: 'chain replay', ok: true, detail: 'SKIPPED: set BSC_ARCHIVE_RPC_URL to an archive BSC endpoint to run it' })

// 5. Optional: Marque's public commitment for this result.
if (process.argv.includes('--public')) {
  try {
    const pub = await fetch(`https://marque.trade/api/v1/conformance/${expected.resultId}`).then((r) => r.json()) as { requestHash?: string; responseHash?: string; commitments?: { serviceKey?: string; caseHash?: string } }
    const r = bundle.payload.result
    add('public commitment', pub.requestHash === r.requestHash && pub.responseHash === r.responseHash && pub.commitments?.serviceKey === expected.serviceKey && pub.commitments?.caseHash === expected.caseHash,
      `request ${pub.requestHash}, response ${pub.responseHash}`)
  } catch (e) { add('public commitment', false, e instanceof Error ? e.message.slice(0, 200) : 'error') }
}

const ok = checks.every((c) => c.ok)
console.log(JSON.stringify({
  kit: 'marque MCS-HF-1 result 16314', ok,
  recordedTestCodeHash: bundle.payload.result.request?.evidence?.testCodeHash,
  note: 'recordedTestCodeHash is the anchor constant the run reported, which was stale; the checker that graded the run is named by production history. For a re-grade with that exact checker: pnpm mcs:historical-replay kits/mcs-hf-1-result-16314/bundle.json. See README.md.',
  checks,
}, null, 2))
process.exit(ok ? 0 : 1)
