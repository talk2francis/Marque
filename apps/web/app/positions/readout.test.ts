import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DUST_USD, LOAN_LINE } from '@marque/positions'
import { readout, verdictText, type Readout } from './readout'
import type { PositionsResponse } from './types'
import { BNB, CAKE, L_CAKE, L_WBNB, base, idle, usdtFirstRange, venus } from './test-fixtures'

const read = (r: PositionsResponse, approvals: Parameters<typeof readout>[1]['approvals'] = null): Readout =>
  readout(r, { line: LOAN_LINE, dustUsd: DUST_USD, approvals })
const rangesOf = (...positions: PositionsResponse['pancakeV3']['positions']) => ({ pancakeV3: { ok: true, error: null, emptyPositions: 0, positions } })
const groupsOf = (x: Readout) => Object.fromEntries(x.groups.map((g) => [g.group, g.rows.map((r) => r.id)]))

describe('the verdict and the groups, per fixture', () => {
  it('a loan under the line needs you now, with its liquidation move in the verdict', () => {
    const x = read(base({ venus: venus(2220) }))
    expect(verdictText(x.verdict)).toBe('Holds $3,112 and owes $2,220 on Venus. One thing needs you now: the Venus loan could be liquidated if BNB falls 17.6%.')
    expect(x.verdict.find((s) => s.tone === 'risk')?.t).toBe('17.6%')
    expect(groupsOf(x)).toEqual({ need: ['loan'] })
    const loan = x.groups[0]!.rows[0]!
    expect(loan.sentence).toBe('Venus could liquidate it if BNB falls 17.6%, to $375.00.')
    expect(loan.value).toBe('Health 1.12')
    expect(loan.pill).toEqual({ text: 'Under your line', tone: 'risk' })
    expect(x.summary.needs).toBe(1)
    expect(x.netUsd).toBeCloseTo(4.2 * BNB + 1200 - 2220, 6)
  })
  it('a safe loan is fine for now', () => {
    const x = read(base({ venus: venus(1000) }))
    expect(verdictText(x.verdict)).toBe('Holds $3,112 and owes $1,000 on Venus. Nothing needs you now.')
    expect(groupsOf(x)).toEqual({ fine: ['loan'] })
    expect(x.groups[0]!.rows[0]!.pill).toEqual({ text: 'Safe', tone: 'ok' })
    expect(x.steps).toEqual([])
  })
  it('no loan says nothing is borrowed', () => {
    const x = read(base({ ...idle(2400, 50) }))
    expect(verdictText(x.verdict)).toBe('Holds $2,400. Nothing is borrowed on Venus. Nothing needs you now.')
  })
  it('an LP in range is fine, with its dollar range', () => {
    const x = read(base(rangesOf(usdtFirstRange('11', 'WBNB', L_WBNB, 430, 470, BNB))))
    expect(groupsOf(x)).toEqual({ fine: ['range-11'] })
    const row = x.groups[0]!.rows[0]!
    expect(row.name).toBe('WBNB / USDT range')
    expect(row.sentence).toBe('Earning fees while BNB stays between $430 and $470.')
    expect(row.value).toBe('$3,240')
    expect(row.pill.text).toBe('In range')
  })
  it('an LP below its range earns nothing and holds only the token', () => {
    const x = read(base(rangesOf(usdtFirstRange('12', 'CAKE', L_CAKE, 1.55, 1.9, CAKE))))
    expect(groupsOf(x)).toEqual({ idle: ['range-12'] })
    const row = x.groups[0]!.rows[0]!
    expect(row.sentence).toBe('CAKE fell under the range, so it holds only CAKE and earns no fees.')
    expect(row.kind === 'range' && row.range.holds).toBe('589 CAKE')
    expect(row.pill).toEqual({ text: 'Out of range', tone: 'warn' })
    expect(x.steps.map((s) => s.parts.map((p) => p.t).join(''))).toEqual(['Re-centre the CAKE range so it earns again.'])
  })
  it('an LP above its range holds only the dollar side', () => {
    const x = read(base(rangesOf(usdtFirstRange('13', 'CAKE', L_CAKE, 1.55, 1.9, 2))))
    expect(x.groups[0]!.rows[0]!.sentence).toBe('CAKE rose above the range, so it holds only USDT and earns no fees.')
  })
  it('idle stablecoins above break-even earn nothing', () => {
    const x = read(base({ ...idle(2400, 50) }))
    expect(groupsOf(x)).toEqual({ idle: ['idle'] })
    const row = x.groups[0]!.rows[0]!
    expect(row.name).toBe('Idle USDC')
    expect(row.sentence).toBe('In the wallet, not invested. Could earn about $63 a year.')
    expect(row.pill).toEqual({ text: 'Not earning', tone: 'warn' })
    expect(x.summary.idleUsd).toBe(2400)
    expect(x.steps.map((s) => s.parts.map((p) => p.t).join(''))).toEqual(['Put the idle $2,400 to work, about $63 a year.'])
  })
  it('idle stablecoins below break-even are fine for now and get no step', () => {
    const x = read(base({ ...idle(30, 50) }))
    expect(groupsOf(x)).toEqual({ fine: ['idle'] })
    expect(x.steps).toEqual([])
  })
  it('dust only lists the small balances and no positions', () => {
    const x = read(base({ spot: { ok: true, totalValueUsd: 0.56, idleStableUsd: 0.15, balances: [
      { symbol: 'BNB', amount: 0.0009, priceUsd: BNB, valueUsd: 0.0009 * BNB },
      { symbol: 'USDT', amount: 0.15, priceUsd: 1, valueUsd: 0.15 },
    ] } }))
    expect(x.groups).toEqual([])
    expect(x.dust.map((d) => d.symbol)).toEqual(['BNB', 'USDT'])
    expect(x.summary.hidden).toBe(2)
    expect(verdictText(x.verdict)).toBe('Holds $0.56. Nothing is borrowed on Venus. Nothing needs you now.')
  })
  it('an empty wallet says so instead of a zero', () => {
    const x = read(base())
    expect(x.empty).toBe(true)
    expect(verdictText(x.verdict)).toMatch(/^Nothing to read here yet/)
  })
  it('a reader that did not answer is named, never counted as zero', () => {
    const x = read(base({ venus: { ...venus(2220), ok: false, error: 'timeout' } }))
    expect(x.missing).toEqual(['Venus'])
    expect(x.empty).toBe(false)
    expect(x.groups).toEqual([])
  })
  it('a spot token over $1 is a grid candidate, fine for now', () => {
    const x = read(base({ spot: { ok: true, totalValueUsd: 546, idleStableUsd: 0, balances: [{ symbol: 'BNB', amount: 1.2, priceUsd: BNB, valueUsd: 1.2 * BNB }] } }))
    const row = x.groups[0]!.rows[0]!
    expect(row.group).toBe('fine')
    expect(row.sentence).toBe('1.20 BNB in the wallet. A grid could trade it inside a band you set.')
    expect(row.pill).toEqual({ text: 'Grid candidate', tone: 'steel' })
  })
})

describe('next steps', () => {
  it('puts the loan first, then idle, then ranges out of range, at most four', () => {
    const x = read(base({
      venus: venus(2220), ...idle(2400, 50),
      ...rangesOf(usdtFirstRange('12', 'CAKE', L_CAKE, 1.55, 1.9, CAKE), usdtFirstRange('14', 'CAKE', L_CAKE, 1.55, 1.9, CAKE), usdtFirstRange('15', 'CAKE', L_CAKE, 1.55, 1.9, CAKE)),
    }))
    expect(x.steps).toHaveLength(4)
    expect(x.steps[0]!.parts.map((p) => p.t).join('')).toBe('Repay 560 USDT so the loan is back at health 1.50.')
    expect(x.steps[0]!.brief).toEqual({ category: 'health_factor', address: x.steps[0]!.brief.category === 'health_factor' ? x.steps[0]!.brief.address : '', targetHf: 1.5 })
    expect(x.steps.map((s) => s.category)).toEqual(['health_factor', 'yield', 'rebalancing', 'rebalancing'])
  })
})

describe('token approvals (no reader yet)', () => {
  it('shows no approvals row, clause or step without a reader', () => {
    const x = read(base({ venus: venus(2220) }), null)
    expect(x.groups.flatMap((g) => g.rows).some((r) => r.kind === 'approvals')).toBe(false)
    expect(verdictText(x.verdict)).not.toMatch(/unverified/)
  })
  it('would add the row, the second clause and its step once a reader passes rows', () => {
    const x = read(base({ venus: venus(2220) }), [{ token: 'USDT', spender: '0x0000000000000000000000000000000000000bad', spenderName: null, verified: false, unlimited: true, amount: null, linkedToPosition: false }])
    expect(verdictText(x.verdict)).toBe('Holds $3,112 and owes $2,220 on Venus. Two things need you now: the Venus loan could be liquidated if BNB falls 17.6%, and an unverified contract can spend all of its USDT.')
    expect(x.steps.map((s) => s.category)).toEqual(['health_factor', 'security'])
  })
})

describe('production code carries no sample figures or names', () => {
  const dirs = [path.resolve(__dirname), path.resolve(__dirname, '../desk')]
  const files = dirs.flatMap((d) => readdirSync(d).filter((f) => /\.(tsx?|css)$/.test(f) && !/\.test\.ts$/.test(f) && f !== 'test-fixtures.ts').map((f) => path.join(d, f)))
  const figures = ['10,159', '2,220', '7,939', '3,260', '3,240', '455.30', '560 USDT', '17.6', '375.00', '0x9c2e']
  const names = ['Keel', 'Brinkwatch', 'Redcell', 'Sluicegate', 'Mandate Range', 'Lattice', 'Bound', 'Telegram', 'Hanken']
  it.each(files)('%s', (f) => {
    const src = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
    for (const b of figures) expect(src.includes(b), `${path.basename(f)} contains ${b}`).toBe(false)
    for (const b of names) expect(new RegExp(`\\b${b}\\b`).test(src), `${path.basename(f)} names ${b}`).toBe(false)
    expect(/[\u2013\u2014]/.test(readFileSync(f, 'utf8'))).toBe(false)
  })
})
