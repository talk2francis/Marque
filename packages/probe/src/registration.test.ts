import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('./safe-fetch.js', () => ({ safeFetch: m.fetch }))
const { matchesCidV0, readRegistrationMetadata } = await import('./registration.js')

// `ipfs add` of the 12 bytes "hello world\n": a published, well-known CID.
const HELLO = 'QmT78zSuBmuS4z925WZfrqQ1qHaJ56DQaTfyMUF7F8ff5o'
const helloBytes = new TextEncoder().encode('hello world\n')
const answer = (bytes: Uint8Array, status = 200) => ({ ok: true, status, headers: {}, body: '', bodyBytes: bytes, bytes: bytes.length })

describe('IPFS registration reads', () => {
  beforeEach(() => m.fetch.mockReset())

  it('accepts only the bytes the CID names', () => {
    expect(matchesCidV0(HELLO, helloBytes)).toBe(true)
    expect(matchesCidV0(HELLO, new TextEncoder().encode('hello world!'))).toBe(false)
    expect(matchesCidV0('bafkreigh2akiscaildc', helloBytes)).toBe(false)
  })

  it('refuses valid JSON from a gateway when it does not hash to the CID', async () => {
    m.fetch.mockResolvedValue(answer(new TextEncoder().encode('{"services":[{"endpoint":"https://forged.example"}]}')))
    expect(await readRegistrationMetadata(`ipfs://${HELLO}`, { ipfs: true })).toBeNull()
    expect(m.fetch).toHaveBeenCalledOnce()
  })

  it('reads a record whose bytes match', async () => {
    const { createHash } = await import('node:crypto')
    const json = Buffer.from('{"name":"Example","services":[]}')
    const file = Buffer.concat([Buffer.from([8, 2, 18, json.length]), json, Buffer.from([24, json.length])])
    const digest = createHash('sha256').update(Buffer.concat([Buffer.from([10, file.length]), file])).digest('hex')
    let n = BigInt(`0x1220${digest}`), cid = ''
    while (n) { cid = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)] + cid; n /= 58n }
    m.fetch.mockResolvedValue(answer(json))
    expect(await readRegistrationMetadata(`ipfs://${cid}`, { ipfs: true })).toEqual({ name: 'Example', services: [] })
  })

  it('stays off unless asked for, and never requests a path or another kind of CID', async () => {
    expect(await readRegistrationMetadata(`ipfs://${HELLO}`)).toBeNull()
    expect(await readRegistrationMetadata(`ipfs://${HELLO}/../../x`, { ipfs: true })).toBeNull()
    expect(await readRegistrationMetadata('ipfs://bafkreigh2akiscaildc', { ipfs: true })).toBeNull()
    expect(m.fetch).not.toHaveBeenCalled()
  })
})
