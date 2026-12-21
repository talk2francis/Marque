import { describe, expect, it } from 'vitest'
import sharp from 'sharp'
import { differenceHash, identityOf, portraitSources, registryImageRaster } from './registry-image'

const bytes = (s: string) => new TextEncoder().encode(s)
const svg = (inside: string) => bytes(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64">${inside}</svg>`)

describe('declared registry artwork', () => {
  it('rasterizes an inert declared SVG into WebP instead of returning XML', async () => {
    const result = await registryImageRaster(svg('<path fill="red" d="M0 0h64v64H0z"/>'), 'image/svg+xml')
    expect(result).not.toBeNull()
    expect(await sharp(result!).metadata()).toMatchObject({ format: 'webp', width: 64, height: 64 })
  })
  it.each([
    '<script>alert(1)</script>', '<foreignObject><div>HTML</div></foreignObject>',
    '<image href="file:///etc/passwd"/>', '<use href="https://example.org/a.svg#x"/>',
    '<path onload="alert(1)"/>', '<style>@import "https://example.org/a.css";</style>',
    '<path fill="url(https://example.org/a.svg#x)"/>', '<path fill="u&#114;l(file:///etc/passwd)"/>',
  ])('rejects active or external SVG content: %s', async content => {
    expect(await registryImageRaster(svg(content), 'image/svg+xml')).toBeNull()
  })
  it('rejects HTML, entity definitions, oversized input and a false content type', async () => {
    expect(await registryImageRaster(bytes('<html>not an image</html>'), 'image/png')).toBeNull()
    expect(await registryImageRaster(bytes('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>'), 'image/svg+xml')).toBeNull()
    expect(await registryImageRaster(new Uint8Array(1_500_001), 'image/webp')).toBeNull()
    expect(await registryImageRaster(svg('<path/>'), 'image/png')).toBeNull()
  })
  it('accepts checked raster input while enforcing image dimensions', async () => {
    const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer()
    expect(await registryImageRaster(png, 'image/png')).not.toBeNull()
    const large = await sharp({ create: { width: 2048, height: 8, channels: 3, background: 'white' } }).png().toBuffer()
    expect(await registryImageRaster(large, 'image/png')).toBeNull()
  })
})

describe('where a registered picture is read from', () => {
  it('reads https as is, ipfs:// and ar:// through public gateways, and inline images without fetching', () => {
    const cid = 'bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi'
    expect(portraitSources(['https://a.example/x.png'])).toEqual([{ url: 'https://a.example/x.png' }])
    expect(portraitSources([`ipfs://${cid}/a.png`])).toEqual([{ url: `https://ipfs.filebase.io/ipfs/${cid}/a.png` }, { url: `https://ipfs.io/ipfs/${cid}/a.png` }])
    expect(portraitSources(['ar://abc'])).toEqual([{ url: 'https://arweave.net/abc' }])
    const png = Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')
    const inline = portraitSources([`data:image/png;base64,${png}`])
    expect(inline).toHaveLength(1)
    expect('inline' in inline[0]! && inline[0].type).toBe('image/png')
  })
  it('ignores anything else, repeats and over-long values, and tries at most four sources', () => {
    expect(portraitSources(['http://a.example/x.png', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html;base64,PGI+', null, '', 'https://a.example/' + 'x'.repeat(2100)])).toEqual([])
    expect(portraitSources(['https://a.example/x.png', 'https://a.example/x.png'])).toHaveLength(1)
    expect(portraitSources(Array.from({ length: 9 }, (_, i) => `https://a.example/${i}.png`))).toHaveLength(4)
  })
  it('reads the chain and token of an identity id only', () => {
    expect(identityOf('56:0x8004a169fb4a3325136eb29fa0ceb6d2e539a432:42')).toEqual({ chainId: 56, tokenId: '42' })
    expect(identityOf('97:7')).toEqual({ chainId: 97, tokenId: '7' })
    expect(identityOf('marque:keel')).toBeNull()
    expect(identityOf('1:5')).toBeNull()
  })
})

describe('artwork fingerprints', () => {
  const square = (fill: string, size = 64) => sharp({ create: { width: size, height: size, channels: 3, background: fill } })
  const gradient = async (size: number) => {
    const px = Buffer.alloc(size * size * 3)
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { const i = (y * size + x) * 3, v = 128 + 100 * Math.sin((x / size) * Math.PI * 3) * Math.cos((y / size) * Math.PI * 2); px[i] = v; px[i + 1] = v * 0.8; px[i + 2] = 255 - v }
    return new Uint8Array(await sharp(px, { raw: { width: size, height: size, channels: 3 } }).webp({ quality: 90 }).toBuffer())
  }
  it('gives a resized copy of the same picture the same or a near hash, and a different picture a far one', async () => {
    const a = await differenceHash(await gradient(256)), b = await differenceHash(await gradient(128))
    const c = await differenceHash(new Uint8Array(await square('#204080').png().toBuffer()))
    expect(a).toMatch(/^[0-9a-f]{16}$/)
    const bits = (x: string, y: string) => [...(BigInt('0x' + x) ^ BigInt('0x' + y)).toString(2)].filter((d) => d === '1').length
    expect(bits(a!, b!)).toBeLessThanOrEqual(5)
    expect(c).toBe('0000000000000000')
  })
})
