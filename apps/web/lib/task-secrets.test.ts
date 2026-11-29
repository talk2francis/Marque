import { describe, expect, it } from 'vitest'
import { english } from 'viem/accounts'
import { blocks, scanTask } from './task-secrets'

const kinds = (t: string, list: readonly string[] | undefined = english) => scanTask(t, list).map((f) => `${f.kind}:${f.level}`)
// A valid-looking 12-word phrase from the BIP-39 list (not a real wallet).
const PHRASE = 'abandon ability able about above absent absorb abstract absurd abuse access accident'

describe('task secret check', () => {
  it('passes an ordinary task', () => {
    expect(kinds('Find the best USDT yield on Venus for 500 USDT, low risk, 30 days')).toEqual([])
  })
  it('blocks a seed phrase found by the word list', () => {
    expect(kinds(`Here is my wallet: ${PHRASE}, please rebalance it`)).toEqual(['seed_phrase:block'])
    expect(blocks(scanTask(PHRASE, english))).toBe(true)
  })
  it('blocks a seed phrase next to a keyword even before the word list loads', () => {
    expect(kinds(`my seed is ${PHRASE}`, undefined)).toContain('seed_phrase:block')
  })
  it('does not call ordinary English a seed phrase', () => {
    expect(kinds('Check the health factor of my Venus position and tell me if I should add more collateral before the weekend')).toEqual([])
  })
  it('blocks a bare 64-hex private key', () => {
    expect(kinds(`key ${'a'.repeat(64)}`)).toContain('private_key:block')
  })
  it('warns on a 0x 64-hex value without key words (it may be a transaction hash)', () => {
    expect(kinds(`Explain tx 0x${'b'.repeat(64)}`)).toEqual(['hex64:warn'])
  })
  it('blocks a 0x 64-hex value next to a key word', () => {
    expect(kinds(`private key: 0x${'c'.repeat(64)}`)).toEqual(['private_key:block'])
  })
  it('passes a wallet address (40 hex)', () => {
    expect(kinds('Rebalance 0x0d8c9Ad8eebB6879fefA218f0799219BcAAbE999')).toEqual([])
  })
  it('blocks an extended private key', () => {
    expect(kinds(`xprv${'9'.repeat(107)}`)).toContain('extended_key:block')
  })
  it('warns on an email address and a phone number', () => {
    expect(kinds('Email me at someone@example.com or call +234 801 234 5678')).toEqual(['email:warn', 'phone:warn'])
  })
  it('does not call an amount or a block number a phone number', () => {
    expect(kinds('Grid between 580 and 640, 12 levels, budget 1500 USDT, from block 136064198')).toEqual([])
  })
})
