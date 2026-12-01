/**
 * New Charters are paused while signing moves to a separate server. Nothing else is: the owner can still end a Charter,
 * and its on-chain exits still work. An allowance left by an unfinished one can still be cleared.
 * Set this to false to open them again.
 */
export const CHARTERS_PAUSED: boolean = true
export const CHARTERS_PAUSED_NOTE = 'Paused while we move signing to a separate server'
export const CHARTERS_PAUSED_WORDS = `${CHARTERS_PAUSED_NOTE}. You can still end a charter, or clear an allowance left by one you did not finish.`

/** Every step that creates a Charter calls this before it asks for a signature. */
export function assertCreationOpen(paused: boolean = CHARTERS_PAUSED): void {
  if (paused) throw new Error(`${CHARTERS_PAUSED_NOTE}.`)
}
