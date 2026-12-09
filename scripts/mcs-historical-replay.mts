/**
 * Re-grade a stored MCS result with the checker source that actually graded it, when production history names it.
 *
 *   pnpm mcs:historical-replay <bundle.json>
 *
 * 1. Verifies the bundle with today's checker and reads its checkerProvenance (see code-anchor-history.ts).
 * 2. If one historical source is established, checks out a commit carrying it into a temporary worktree, confirms the
 *    MCS source there hashes to that value, installs its locked dependencies, and re-grades the stored answer with
 *    that revision's own grade(). The diffs must equal the recorded diffs exactly.
 * Needs a full clone and network for the dependency install. Prints one JSON report; exit 0 only on agreement.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { verifyWarrantBundle, stableHash } from '@marque/conformance'

const file = process.argv[2]
if (!file) { console.error('usage: pnpm mcs:historical-replay <bundle.json>'); process.exit(2) }
const bundle = JSON.parse(readFileSync(file, 'utf8'))
const today = verifyWarrantBundle(bundle) as { state: string; integrity?: string; testCode?: string; checkerProvenance?: { status: string; commits?: string[]; sourceSha256?: string; reason?: string } }
const prov = today.checkerProvenance
const report: Record<string, unknown> = { state: today.state, integrity: today.integrity ?? null, testCode: today.testCode ?? null, checkerProvenance: prov ?? null }
const done = (ok: boolean) => { console.log(JSON.stringify({ ok, ...report }, null, 2)); process.exit(ok ? 0 : 1) }
if (today.integrity !== 'MATCH') { report.note = 'integrity did not match; nothing to replay'; done(false) }
if (!prov || (prov.status !== 'HISTORICAL_MATCH' && prov.status !== 'LEGACY_STALE_ANCHOR')) {
  report.note = prov?.status === 'CURRENT_SOURCE' ? 'graded by the current source; the ordinary replay already applies' : 'no single historical checker is established for this result'
  done(prov?.status === 'CURRENT_SOURCE')
}

const commit = prov!.commits![prov!.commits!.length - 1]!
const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim()
const dir = mkdtempSync(path.join(tmpdir(), 'mcs-historical-'))
const git = (...a: string[]) => execFileSync('git', ['-C', root, ...a], { maxBuffer: 1 << 28 })
const sha = (b: Buffer | string) => `0x${createHash('sha256').update(b).digest('hex')}`
try {
  git('worktree', 'add', '--detach', '--quiet', dir, commit)
  const names = execFileSync('git', ['-C', dir, 'ls-files', ...['conformance', 'positions', 'chain', 'probe', 'db'].map(p => `packages/${p}/src`)]).toString().split('\n')
  const files = names.filter(n => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== 'packages/conformance/src/code-anchor.ts').concat('pnpm-lock.yaml').sort()
  const source = sha(JSON.stringify(files.map(n => ({ path: n, sha256: sha(readFileSync(path.join(dir, n))) }))))
  report.pinnedCommit = commit
  report.pinnedSource = source
  if (source !== prov!.sourceSha256) { report.note = 'the pinned commit does not hash to the established source'; done(false) }
  execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts', '--silent'], { cwd: dir, stdio: 'ignore' })
  const r = bundle.payload.result
  writeFileSync(path.join(dir, 'replay.json'), JSON.stringify({ testId: r.testId, groundTruth: bundle.payload.testCase.groundTruth, response: r.response }))
  const runner = `import { readFileSync } from 'node:fs'\nimport { grade } from './packages/conformance/src/index.ts'\nconst i = JSON.parse(readFileSync('replay.json', 'utf8'))\nconsole.log(JSON.stringify(i.response === null ? [] : grade(i.testId, i.groundTruth, i.response)))\n`
  writeFileSync(path.join(dir, 'replay.mts'), runner)
  const diffs = JSON.parse(execFileSync(path.join(dir, 'node_modules/.bin/tsx'), ['replay.mts'], { cwd: dir }).toString())
  const failed = diffs.filter((d: { pass: boolean }) => !d.pass).map((d: { field: string }) => d.field)
  const pass = r.error === null && diffs.length > 0 && failed.length === 0
  report.historicalReplay = { checker: 'PINNED_HISTORICAL_SOURCE', pass, recordedPass: r.pass, sameDiffs: stableHash(diffs) === stableHash(r.diffs), failedFields: failed }
  done(pass === r.pass && stableHash(diffs) === stableHash(r.diffs))
} finally {
  try { git('worktree', 'remove', '--force', dir) } catch { /* already gone */ }
  rmSync(dir, { recursive: true, force: true })
}
