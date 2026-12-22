import { afterEach, describe, expect, it } from 'vitest'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { actAllowlist, allowlistSql, allowsCharter, parseActAllowlist, requireActAllowlist } from './act-allowlist'
import { exitCodeFor, passOutcome } from './keys-outcome'

const RANGE = '0x7D1817bd605CFd4c51a943D2fe8E72c38600Ed57' // the E5 Range Keeper (chain 97)
const LOAN = '0x2e442016810f4AF8264eC3840A308f8Dd997D125'
const render = (q: ReturnType<typeof sql>) => new PgDialect().sqlToQuery(sql`select 1 where true${q}`)

describe('CHARTERS_ACT_ONLY', () => {
  afterEach(() => { delete process.env['CHARTERS_ACT_ONLY'] })

  it('unset means every Charter (unchanged behaviour), none means no Charter, a list means exactly those', () => {
    expect(parseActAllowlist(undefined)).toBeNull()
    expect(parseActAllowlist('none')).toEqual(new Set())
    expect(parseActAllowlist(` ${RANGE} `)).toEqual(new Set([RANGE.toLowerCase()]))
    expect(allowsCharter(null, LOAN)).toBe(true)
    expect(allowsCharter(new Set(), RANGE)).toBe(false)
    expect(allowsCharter(parseActAllowlist(RANGE), RANGE.toUpperCase().replace('0X', '0x'))).toBe(true)
    expect(allowsCharter(parseActAllowlist(RANGE), LOAN)).toBe(false)
  })

  it('fails closed on an empty or unreadable value instead of widening to every Charter', () => {
    expect(() => parseActAllowlist('')).toThrow(/empty/)
    expect(() => parseActAllowlist(`${RANGE},range`)).toThrow(/not addresses/)
    expect(() => parseActAllowlist(`${RANGE},`)).toThrow(/not addresses/)
  })

  it('narrows the grant and revoke queues in SQL, and an empty list matches nothing', () => {
    expect(render(allowlistSql(sql`c.address`, null)).sql).toBe('select 1 where true')
    expect(render(allowlistSql(sql`c.address`, new Set())).sql).toBe('select 1 where true and false')
    const q = render(allowlistSql(sql`c.address`, parseActAllowlist(`${RANGE},${LOAN}`)))
    expect(q.sql).toBe('select 1 where true and lower(c.address) in ($1, $2)')
    expect(q.params).toEqual([RANGE.toLowerCase(), LOAN.toLowerCase()])
  })

  it('a grant- or act-capable process refuses to start without a list', () => {
    expect(() => requireActAllowlist('test')).toThrow(/must be set/)
    process.env['CHARTERS_ACT_ONLY'] = RANGE
    expect(requireActAllowlist('test')).toEqual(new Set([RANGE.toLowerCase()]))
    expect(actAllowlist()).toEqual(new Set([RANGE.toLowerCase()]))
  })
})

describe('the outcome of a key pass is the grants, not the process', () => {
  it('11 Dec: three grants failed with code 300 and the pass must not read as a success', () => {
    const failed = (c: string) => ({ charter: c, step: 'grant', error: 'relay code 300' })
    const o = passOutcome({ at: 'x', 97: { v1: { granted: 0, revoked: 0, failed: [] }, v2: { granted: 0, revoked: 0, skipped: 1, failed: [failed('a'), failed('b'), failed('c')] } } })
    expect(o).toMatchObject({ ok: false, granted: 0, revoked: 0, failed: 3, chainErrors: 0, chains: 1, grantedCharters: [] })
    expect(exitCodeFor(o, 'grant', new Set([RANGE.toLowerCase()])).code).toBe(2)
  })

  it('ok only when every attempted grant and revoke is verified, and a chain error is never ok', () => {
    expect(passOutcome({ 97: { v1: { granted: 0, revoked: 0, failed: [] }, v2: { granted: 1, revoked: 0, skipped: 0, failed: [] } } }).ok).toBe(true)
    expect(passOutcome({ 97: { v1: { granted: 0, revoked: 0, failed: [] }, v2: { granted: 0, revoked: 0, skipped: 0, failed: [{ step: 'revoke_unconfirmed' }] } } }).ok).toBe(false)
    expect(passOutcome({ 97: { error: 'rpc down' } })).toMatchObject({ ok: false, chainErrors: 1 })
    expect(passOutcome({ 97: { v1: { granted: 0, revoked: 0, failed: [] }, v2: null } }).ok).toBe(true)
  })
})

describe('a pass meant to grant the Range session cannot be mistaken for one successful grant (CHARTERS_KEYS_EXPECT=grant)', () => {
  const only = new Set([RANGE.toLowerCase()])
  const v2 = (granted: string[], failed: unknown[] = []) => ({ 97: { v1: { granted: 0, revoked: 0, failed: [], grantedCharters: [] }, v2: { granted: granted.length, revoked: 0, skipped: 0, failed, grantedCharters: granted } } })
  it('exactly the allowlisted Range Keeper granted and verified: exit 0', () => {
    expect(exitCodeFor(passOutcome(v2([RANGE])), 'grant', only)).toEqual({ code: 0, reason: 'granted exactly the expected Charters' })
  })
  it('an idle pass (nothing queued, no key unlocked) is ok but not a grant: exit 3 with expect, 0 without', () => {
    const idle = passOutcome({}, { idle: true })
    expect(idle).toMatchObject({ ok: true, idle: true, granted: 0, chains: 0 })
    expect(exitCodeFor(idle, 'grant', only).code).toBe(3)
    expect(exitCodeFor(idle, undefined, only)).toEqual({ code: 0, reason: 'idle: nothing to do' })
  })
  it('a pass that worked but granted nothing (refused by the testnet check, deferred, or only revoked): exit 3', () => {
    expect(exitCodeFor(passOutcome(v2([])), 'grant', only).code).toBe(3)
  })
  it('a dry run never satisfies it, even if the status claims a grant', () => {
    expect(exitCodeFor(passOutcome(v2([RANGE]), { dryRun: true }), 'grant', only).code).toBe(3)
  })
  it('another Charter granted, or one more than expected: exit 3', () => {
    expect(exitCodeFor(passOutcome(v2([LOAN])), 'grant', only).code).toBe(3)
    expect(exitCodeFor(passOutcome(v2([RANGE, LOAN])), 'grant', only).code).toBe(3)
  })
  it('a failure still exits 2, and an empty allowlist can never satisfy it', () => {
    expect(exitCodeFor(passOutcome(v2([RANGE], [{ step: 'revoke_unconfirmed' }])), 'grant', only).code).toBe(2)
    expect(exitCodeFor(passOutcome(v2([])), 'grant', new Set()).code).toBe(3)
  })
})
