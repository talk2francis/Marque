/**
 * Where a wall picture stands, read from the element itself (21 Dec 2026). The server renders the picture, so the
 * browser may finish it, or fail it, before React hydrates the tile; React attaches onLoad and onError only at
 * hydration and does not replay an event that already happened. The tile therefore reads this once after hydration
 * as well, so a picture that failed early still moves to the next reserve and one that loaded early still shows.
 */
export type PictureState = 'pending' | 'loaded' | 'failed'
export function pictureState(el: Pick<HTMLImageElement, 'complete' | 'naturalWidth' | 'currentSrc' | 'getAttribute'> | null): PictureState {
  if (!el || !el.complete) return 'pending'
  if (el.naturalWidth > 0) return 'loaded'
  // complete with no pixels: broken (a 204, an error, an undecodable body) when a source was set.
  return el.currentSrc || el.getAttribute('src') ? 'failed' : 'pending'
}

/** The next candidate index after `src` failed; repeating a failure of the same picture moves nothing. */
export function afterFailure(at: number, sources: readonly string[], src: string): number {
  return sources[at] === src ? at + 1 : at
}
