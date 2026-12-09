// Recompute, from git, the MCS source hash and the recorded anchor constant of every commit listed in
// packages/conformance/src/code-anchor-history.ts, and fail on any difference. Needs a full clone (git fetch --unshallow).
// The production facts in that table (checkout times, worker starts) come from the servers and are not checked here.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'

const git = (...args) => execFileSync('git', args, { maxBuffer: 1 << 28 })
const sha = bytes => `0x${createHash('sha256').update(bytes).digest('hex')}`
const target = 'packages/conformance/src/code-anchor.ts'
function at(commit) {
  const names = git('ls-tree', '-r', '--name-only', commit, ...['conformance', 'positions', 'chain', 'probe', 'db'].map(p => `packages/${p}/src`)).toString().split('\n')
  const files = names.filter(n => n.endsWith('.ts') && !n.endsWith('.test.ts') && n !== target).concat('pnpm-lock.yaml').sort()
  const source = sha(JSON.stringify(files.map(n => ({ path: n, sha256: sha(git('show', `${commit}:${n}`)) }))))
  const anchor = /"sha256": "(0x[0-9a-f]{64})"/.exec(git('show', `${commit}:${target}`).toString())?.[1]
  return { source, anchor }
}
const text = fs.readFileSync('packages/conformance/src/code-anchor-history.ts', 'utf8')
const hosts = JSON.parse(/MCS_CHECKER_HISTORY: readonly ProductionHost\[\] = (\[[\s\S]*?\n\]) as const/.exec(text)[1])
let commits = 0, bad = 0
for (const host of hosts) for (const s of host.states) for (const c of s.commits) {
  commits++
  const got = at(c)
  if (got.source !== s.source || got.anchor !== s.anchor) { bad++; console.error(`${host.id} ${c}: listed ${s.source}/${s.anchor}, git ${got.source}/${got.anchor}`) }
}
console.log(JSON.stringify({ commits, mismatches: bad }))
if (bad) process.exit(1)
