import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const sdk = vi.hoisted(() => ({ createClient: vi.fn((_opts: Record<string, unknown>) => ({ createWallet: vi.fn() })) }))
vi.mock('@altananetwork/sdk', async (original) => ({ ...(await original<typeof import('@altananetwork/sdk')>()), createClient: sdk.createClient }))
import { ALTANA_CLIENT_SAFETY, altanaFor } from './sessions'

const root = join(__dirname, '..', '..', '..', '..')
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'dist' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) sources(path, out)
    else if (/\.(ts|tsx|mts|mjs|js|cjs)$/.test(name) && !/\.test\./.test(name)) out.push(path)
  }
  return out
}

describe('Altana clients send nothing beyond what was asked', () => {
  it('turns off automatic ERC-8004 identity and the attribution tag', () => {
    expect(ALTANA_CLIENT_SAFETY).toEqual({ agentIdentity: false, attribution: false })
  })

  it('passes both options from the worker client (session-only client, no key, no network)', async () => {
    await altanaFor([56], { address: `0x${'1'.repeat(40)}`, master: `0x${'2'.repeat(64)}` })
    expect(sdk.createClient).toHaveBeenCalledTimes(1)
    expect(sdk.createClient.mock.calls[0]![0]).toMatchObject({ agentIdentity: false, attribution: false })
  })

  it('every createClient from the Altana SDK in apps and packages turns both off', () => {
    const files = [...sources(join(root, 'apps')), ...sources(join(root, 'packages'))]
      .filter((f) => readFileSync(f, 'utf8').includes('@altananetwork/sdk'))
    expect(files.length).toBeGreaterThan(0)
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(/createClient\(\{([^\n]*)\}\)/g)) {
        const args = m[1]!
        expect(/ALTANA_CLIENT_SAFETY|agentIdentity: false/.test(args), `${f}: ${m[0]}`).toBe(true)
        expect(/ALTANA_CLIENT_SAFETY|attribution: false/.test(args), `${f}: ${m[0]}`).toBe(true)
      }
      expect(/createClient\((?!\{)/.test(text.replace(/createPublicClient\(|createWalletClient\(/g, '')), `${f} calls createClient without an inline options object`).toBe(false)
    }
  })
})
