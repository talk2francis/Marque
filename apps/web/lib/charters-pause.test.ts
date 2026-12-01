import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { assertGrantWallet } from './charter-funding'
import { CHARTERS_PAUSED_NOTE, assertCreationOpen } from './charters-pause'

const owner = '0x1111111111111111111111111111111111111111'
const hook = (f: string) => readFileSync(new URL(`../app/charters/_components/${f}`, import.meta.url), 'utf8')

describe('pausing new Charters', () => {
  it('stops creation while paused, and allows it when not', () => {
    expect(() => assertCreationOpen(true)).toThrow(CHARTERS_PAUSED_NOTE)
    expect(() => assertCreationOpen(false)).not.toThrow()
    expect(() => assertGrantWallet({ address: owner, chainId: 97 }, owner, 97, true)).toThrow(CHARTERS_PAUSED_NOTE)
    expect(() => assertGrantWallet({ address: owner, chainId: 97 }, owner, 97, false)).not.toThrow()
  })
  it('is checked in both creation hooks, before every signature request', () => {
    expect(hook('useGrant.ts').match(/assertGrantWallet\(getAccount/g)).toHaveLength(4)
    expect(hook('useGrantSteps.ts').match(/assertGrantWallet\(getAccount/g)).toHaveLength(3)
  })
  it('is never checked when ending a Charter or clearing an allowance', () => {
    for (const f of ['useCalls.ts', 'CharterView.tsx', 'CharterV2View.tsx']) expect(hook(f)).not.toMatch(/assertGrantWallet|assertCreationOpen|CHARTERS_PAUSED/)
    const clear = hook('useGrant.ts').split('const clearAllowance')[1]!.split('}, [config])')[0]!
    expect(clear).toContain("functionName: 'approve'")
    expect(clear).not.toMatch(/assertGrantWallet|assertCreationOpen|CHARTERS_PAUSED/)
  })
})
