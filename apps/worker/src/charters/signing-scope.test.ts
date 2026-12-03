import { describe, expect, it } from 'vitest'
import { signingFloor } from './signing-scope'

const dedicatedTestnet = {
  CHARTERS_S02_TESTNET: '1',
  CHARTERS_CHAINS: '97',
  CHARTERS_DATABASE_URL: 'fixture-only',
  CHARTERS_CUTOVER_BLOCK: '100',
}

describe('Server 02 Charter scope', () => {
  it('leaves the existing observer unchanged', () => {
    expect(signingFloor(56, {})).toBe('0')
    expect(signingFloor(97, {})).toBe('0')
  })

  it('requires exactly testnet and a reviewed starting block', () => {
    expect(signingFloor(97, dedicatedTestnet)).toBe('100')
    expect(() => signingFloor(56, dedicatedTestnet)).toThrow('exactly chain 97')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_CHAINS: '56,97' })).toThrow('exactly chain 97')
    for (const block of ['', '0', '-1', '1.2', '0100']) {
      expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_CUTOVER_BLOCK: block })).toThrow('approved cutover block')
    }
  })

  it('refuses the marketplace database or admin keys in the watcher', () => {
    expect(() => signingFloor(97, { ...dedicatedTestnet, DATABASE_URL: 'fixture-only' })).toThrow('dedicated database')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_DATABASE_URL: '' })).toThrow('dedicated database')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_KEYS_IN_WORKER: '1' })).toThrow('separate key process')
    expect(() => signingFloor(97, { ...dedicatedTestnet, CHARTERS_ALTANA_KINDS: 'loan,yield' })).toThrow('direct executor')
  })
})
