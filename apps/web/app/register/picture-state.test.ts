import { describe, expect, it } from 'vitest'
import { afterFailure, pictureState } from './picture-state'

const img = (complete: boolean, naturalWidth: number, src: string | null) =>
  ({ complete, naturalWidth, currentSrc: src ?? '', getAttribute: (n: string) => (n === 'src' ? src : null) })

describe('pictureState', () => {
  it('reads a picture that finished before hydration', () => {
    expect(pictureState(img(true, 132, '/img/agent/56/1'))).toBe('loaded')
  })
  it('reads a picture that failed before hydration (onError never fires for it)', () => {
    expect(pictureState(img(true, 0, '/img/agent/56/1'))).toBe('failed')
  })
  it('leaves a picture still loading to its own events', () => {
    expect(pictureState(img(false, 0, '/img/agent/56/1'))).toBe('pending')
    expect(pictureState(null)).toBe('pending')
    expect(pictureState(img(true, 0, null))).toBe('pending')
  })
})

describe('afterFailure', () => {
  const sources = ['/a', '/b', '/c']
  it('moves to the next reserve once per failed picture', () => {
    expect(afterFailure(0, sources, '/a')).toBe(1)
    // The same failure seen twice (the early check and a late onError) moves only once.
    expect(afterFailure(1, sources, '/a')).toBe(1)
    expect(afterFailure(1, sources, '/b')).toBe(2)
    expect(afterFailure(2, sources, '/c')).toBe(3) // past the last: the plain name face
  })
})
