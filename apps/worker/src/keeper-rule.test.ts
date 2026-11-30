import { describe, expect, it } from 'vitest'
import { zeroAddress } from 'viem'
import { decideOutsideSettle, decideSettle, readKeeperFacts, type KeeperFacts } from './keeper-rule.js'

const WEEK = 604_800n
const base: KeeperFacts = { status: 2, submittedAt: 1_000n, disputeWindow: WEEK, blockTime: 1_000n + WEEK + 1n, disputed: false, rejectVotes: 0, quorum: 0, verdict: 1 }
const disputed: KeeperFacts = { ...base, disputed: true, quorum: 3 }

describe('when the keeper settles', () => {
  it('settles an undisputed delivery after the window', () => {
    expect(decideSettle(base)).toEqual({ action: 'settle', reason: 'window_closed_undisputed' })
  })
  it('waits while the window is open, including its last second', () => {
    expect(decideSettle({ ...base, blockTime: 1_000n + WEEK })).toEqual({ action: 'skip', reason: 'window_open' })
  })
  it('never settles a disputed job with no votes, even when the policy would approve it', () => {
    expect(decideSettle(disputed)).toEqual({ action: 'skip', reason: 'disputed_without_quorum' })
    expect(decideSettle({ ...disputed, blockTime: 9_999_999_999n })).toEqual({ action: 'skip', reason: 'disputed_without_quorum' })
  })
  it('never settles a disputed job one vote short', () => {
    expect(decideSettle({ ...disputed, rejectVotes: 2 })).toEqual({ action: 'skip', reason: 'disputed_without_quorum' })
  })
  it('settles a disputed job once the reject quorum is reached and the policy says reject, inside or after the window', () => {
    for (const blockTime of [2_000n, base.blockTime]) {
      expect(decideSettle({ ...disputed, blockTime, rejectVotes: 3, verdict: 2 })).toEqual({ action: 'settle', reason: 'reject_quorum_reached' })
    }
  })
  it('leaves a disputed job alone when the votes and the policy disagree', () => {
    for (const verdict of [0, 1, 3]) expect(decideSettle({ ...disputed, rejectVotes: 3, verdict })).toEqual({ action: 'skip', reason: 'disputed_verdict_not_reject' })
  })
  it('treats a missing quorum as not reached', () => {
    expect(decideSettle({ ...disputed, quorum: 0, rejectVotes: 5, verdict: 2 })).toEqual({ action: 'skip', reason: 'disputed_without_quorum' })
  })
  it('ignores jobs that are not waiting on a delivery decision', () => {
    for (const status of [0, 1, 3, 4, 5]) expect(decideSettle({ ...base, status })).toEqual({ action: 'skip', reason: 'not_submitted' })
    expect(decideSettle({ ...base, submittedAt: 0n })).toEqual({ action: 'skip', reason: 'not_submitted' })
  })
})

describe('jobs hired outside Marque', () => {
  const mine = `0x${'a'.repeat(40)}`
  const ours = new Set([mine])
  it('settles an undisputed delivery by our own agent after the window', () => {
    expect(decideOutsideSettle({ ...base, provider: mine }, ours)).toEqual({ action: 'settle', reason: 'window_closed_undisputed' })
  })
  it('never settles a job whose provider on chain is not ours, whatever the database says', () => {
    for (const provider of [undefined, '', `0x${'b'.repeat(40)}`]) {
      expect(decideOutsideSettle({ ...base, provider }, ours)).toEqual({ action: 'skip', reason: 'outside_not_our_agent' })
    }
    expect(decideOutsideSettle({ ...base, provider: mine }, new Set())).toEqual({ action: 'skip', reason: 'outside_not_our_agent' })
  })
  it('never settles a disputed one, even with a reject quorum', () => {
    expect(decideOutsideSettle({ ...disputed, provider: mine }, ours)).toEqual({ action: 'skip', reason: 'outside_disputed' })
    expect(decideOutsideSettle({ ...disputed, provider: mine, rejectVotes: 3, verdict: 2 }, ours)).toEqual({ action: 'skip', reason: 'outside_disputed' })
  })
  it('waits while the window is open, and leaves finished jobs alone', () => {
    expect(decideOutsideSettle({ ...base, provider: mine, blockTime: 1_000n + WEEK }, ours)).toEqual({ action: 'skip', reason: 'window_open' })
    expect(decideOutsideSettle({ ...base, provider: mine, status: 3 }, ours)).toEqual({ action: 'skip', reason: 'not_submitted' })
  })
})

describe('what the keeper reads', () => {
  const at = { commerce: '0x1111111111111111111111111111111111111111', router: '0x2222222222222222222222222222222222222222' } as const
  const own = '0x3333333333333333333333333333333333333333'
  const block = { number: 77n, timestamp: base.blockTime }
  const reader = (over: Record<string, unknown> = {}) => {
    const calls: Array<{ address: string; functionName: string; blockNumber?: bigint }> = []
    const values: Record<string, unknown> = { getJob: { status: 2, provider: `0x${'A'.repeat(40)}` }, jobPolicy: own, disputed: true, rejectVotes: 1, disputeQuorumSnapshot: 3, submittedAt: 1_000n, disputeWindow: WEEK, check: [1, '0x'], ...over }
    const readContract = async (c: { address: string; functionName: string; blockNumber?: bigint }) => {
      calls.push(c)
      const v = values[c.functionName]
      if (v instanceof Error) throw v
      return v
    }
    return { pub: { readContract } as never, calls }
  }

  it('uses the job\'s own policy and reads everything at one block', async () => {
    const { pub, calls } = reader()
    const facts = await readKeeperFacts(pub, at, 5n, block)
    expect(decideSettle(facts)).toEqual({ action: 'skip', reason: 'disputed_without_quorum' })
    expect(facts.provider).toBe(`0x${'a'.repeat(40)}`)
    expect(calls.every((c) => c.blockNumber === 77n)).toBe(true)
    expect(calls.filter((c) => !['getJob', 'jobPolicy'].includes(c.functionName)).every((c) => c.address === own)).toBe(true)
  })
  it('fails when the job has no policy, so it is skipped', async () => {
    await expect(readKeeperFacts(reader({ jobPolicy: zeroAddress }).pub, at, 5n, block)).rejects.toThrow('no policy')
  })
  it('fails when any dispute value cannot be read, so it is skipped', async () => {
    for (const name of ['disputed', 'rejectVotes', 'disputeQuorumSnapshot', 'submittedAt', 'disputeWindow', 'check']) {
      await expect(readKeeperFacts(reader({ [name]: new Error(`no ${name}`) }).pub, at, 5n, block), name).rejects.toThrow(`no ${name}`)
    }
  })
  it('reads no policy for a job that has already finished', async () => {
    const { pub, calls } = reader({ getJob: { status: 3 } })
    expect(decideSettle(await readKeeperFacts(pub, at, 5n, block))).toEqual({ action: 'skip', reason: 'not_submitted' })
    expect(calls.map((c) => c.functionName)).toEqual(['getJob'])
  })
})
