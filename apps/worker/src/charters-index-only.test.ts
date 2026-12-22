import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { INDEX_ONLY_PINS, indexOnlyRefusals } from './charters/index-only'

// Offline: chain reads, the database and keystores are stubs. What is real is the worker's own start-up and tick for
// --index-only: which settings it accepts, and that it never asks for the master or a keystore and runs no watch pass.
const m = vi.hoisted(() => ({ calls: [] as string[] }))
// Every file the worker reads is recorded, so a read of charters.env (which also holds the master) is visible.
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  return { ...fs, readFileSync: ((path: Parameters<typeof fs.readFileSync>[0], ...rest: unknown[]) => { if (String(path).endsWith('charters.env')) m.calls.push('charters.env'); return (fs.readFileSync as (...a: unknown[]) => unknown)(path, ...rest) }) as typeof fs.readFileSync }
})
vi.mock('@marque/db', () => ({ closeDb: vi.fn(async () => undefined) }))
vi.mock('@marque/commerce', () => ({ loadKeystore: (p: string) => { m.calls.push(`keystore:${p.split('/').pop()}`); return `0x${'1'.repeat(64)}` } }))
vi.mock('./charters/master.js', () => ({ readSessionMaster: () => { m.calls.push('master'); return `0x${'6'.repeat(64)}` } }))
vi.mock('./charters/indexer.js', () => ({ indexOnce: vi.fn(async () => { m.calls.push('index'); return { events: 0, head: 10n, to: 10n, reorgFrom: null } }) }))
vi.mock('./charters/v2/indexer.js', () => ({ indexOnceV2: vi.fn(async () => { m.calls.push('indexV2'); return { events: 0, head: 10n, to: 10n, reorgFrom: null } }) }))
vi.mock('./charters/watch.js', () => ({ watchOnce: vi.fn(async () => { m.calls.push('watch'); return {} }) }))
vi.mock('./charters/v2/watch.js', () => ({ watchOnceV2: vi.fn(async () => { m.calls.push('watchV2'); return {} }) }))
vi.mock('./charters/sessions.js', () => ({
  networkOf: () => ({ publicRpcUrl: 'https://example.invalid' }),
  altanaFor: vi.fn(async () => { m.calls.push('altana'); return {} }), sessionsOnce: vi.fn(async () => { m.calls.push('sessions'); return {} }),
}))
vi.mock('./charters/signing-scope.js', () => ({
  signingFloor: () => '1', signingExecutors: () => ({ keel: `0x${'a'.repeat(40)}`, bound: `0x${'b'.repeat(40)}` }),
  assertTestnetEndpoints: vi.fn(async () => undefined), testnetReceiptTransport: () => (() => ({})) as never,
}))
vi.mock('viem', async (original) => ({ ...(await original<typeof import('viem')>()), createPublicClient: () => ({ getBalance: async () => 10n ** 18n }) }))

const KEYS = [...Object.keys(INDEX_ONLY_PINS), 'CHARTERS_SESSION_MASTER', 'CHARTERS_DIR', 'CHARTERS_DATABASE_URL']
async function start(env: Record<string, string>, argv = ['--index-only', '--once']) {
  vi.resetModules()
  const dir = mkdtempSync(join(tmpdir(), 'charters-'))
  // A charters.env as on Server 02: the database URL beside the master. An index-only start must never open it.
  writeFileSync(join(dir, 'charters.env'), `CHARTERS_DATABASE_URL=postgres://from-file\nCHARTERS_SESSION_MASTER=0x${'6'.repeat(64)}\n`)
  Object.assign(process.env, { CHARTERS_DIR: dir, CHARTERS_DATABASE_URL: 'postgres://fixture', ...env })
  if (env['CHARTERS_DATABASE_URL'] === '') delete process.env['CHARTERS_DATABASE_URL']
  const before = process.argv
  process.argv = [...before.slice(0, 2), ...argv]
  const lines: Array<Record<string, unknown>> = []
  const out = vi.spyOn(console, 'log').mockImplementation((s: string) => { lines.push(JSON.parse(s)) })
  const err = vi.spyOn(console, 'error').mockImplementation((e: unknown) => { lines.push({ event: 'error', message: e instanceof Error ? e.message : String(e) }) })
  const exit = vi.spyOn(process, 'exit').mockImplementation(((c?: number) => { lines.push({ event: 'exit', code: c }); return undefined as never }) as never)
  await import('./charters')
  await vi.waitFor(() => { if (!lines.some((l) => l['event'] === 'exit') && !m.calls.includes('indexV2')) throw new Error('running') }, { timeout: 5000 })
  await new Promise((r) => setTimeout(r, 50))
  out.mockRestore(); err.mockRestore(); exit.mockRestore(); process.argv = before
  return lines
}

describe('--index-only is key-free catch-up', () => {
  beforeEach(() => { m.calls = [] })
  afterEach(() => { for (const k of KEYS) delete process.env[k] })

  it('with every pin set: indexes v1 and v2 on 97, never reads the master or a keystore, never watches or acts', async () => {
    const lines = await start({ ...INDEX_ONLY_PINS })
    expect(m.calls).toEqual(['index', 'indexV2'])
    expect(lines.find((l) => l['event'] === 'start')).toMatchObject({ chains: [97], altana: false, backup: false, indexOnly: true, master: false, actOnly: [], keelWatcher: null, backupWatcher: null })
    expect(lines.some((l) => l['event'] === 'exit')).toBe(false)
  })

  it.each(Object.keys(INDEX_ONLY_PINS))('refuses to start when %s is left to its default', async (name) => {
    const env: Record<string, string> = { ...INDEX_ONLY_PINS }
    delete env[name]
    const lines = await start(env)
    expect(lines.find((l) => l['event'] === 'error')?.['message']).toContain(`${name} must be set`)
    expect(m.calls).toEqual([])
  })

  it('refuses mainnet, an acting kind, an allowlisted Charter, keys in the worker, or a master in its environment', async () => {
    for (const bad of <Array<Record<string, string>>>[{ CHARTERS_CHAINS: '56,97' }, { CHARTERS_V2_KINDS: 'range' }, { CHARTERS_ACT_ONLY: '0x7d1817bd605cfd4c51a943d2fe8e72c38600ed57' }, { CHARTERS_KEYS_IN_WORKER: '1' }, { CHARTERS_ALTANA: '1' }, { CHARTERS_SESSION_MASTER: `0x${'6'.repeat(64)}` }]) {
      m.calls = []
      const lines = await start({ ...INDEX_ONLY_PINS, ...bad })
      expect(lines.some((l) => l['event'] === 'error' && String(l['message']).startsWith('--index-only refused'))).toBe(true)
      expect(m.calls).toEqual([])
      for (const k of KEYS) delete process.env[k]
    }
  })

  it('needs its database credential in its own environment and never opens charters.env (which holds the master)', async () => {
    const lines = await start({ ...INDEX_ONLY_PINS, CHARTERS_DATABASE_URL: '' })
    expect(lines.find((l) => l['event'] === 'error')?.['message']).toContain('CHARTERS_DATABASE_URL must be supplied in the environment')
    expect(m.calls).toEqual([])
    m.calls = []
    await start({ ...INDEX_ONLY_PINS })
    expect(m.calls).not.toContain('charters.env')
    expect(process.env['CHARTERS_DATABASE_URL']).toBe('postgres://fixture')
  })

  it('without --index-only the same worker does read the master (the test would catch the mode leaking)', async () => {
    await start({ ...INDEX_ONLY_PINS, CHARTERS_ALTANA: '1', CHARTERS_ACT_ONLY: 'none' }, ['--once', '--dry-run'])
    expect(m.calls).toContain('master')
  })

  it('the pins as a pure check', () => {
    const db = { CHARTERS_DATABASE_URL: 'postgres://fixture' }
    expect(indexOnlyRefusals({ ...INDEX_ONLY_PINS, ...db })).toEqual([])
    expect(indexOnlyRefusals({ ...INDEX_ONLY_PINS, ...db, CHARTERS_V2: ' 1 ' })).toEqual([])
    expect(indexOnlyRefusals({})).toHaveLength(Object.keys(INDEX_ONLY_PINS).length + 1)
    expect(indexOnlyRefusals({ ...INDEX_ONLY_PINS, CHARTERS_DATABASE_URL: ' ' })).toEqual(['CHARTERS_DATABASE_URL must be supplied in the environment (charters.env is never opened)'])
  })
})
