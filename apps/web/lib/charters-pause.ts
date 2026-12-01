/**
 * New Charters are paused while signing moves to a separate server, and Marque's agents and backup do not act on
 * existing ones. The owner can still act when its conditions are met, and can end a Charter. Its on-chain exits still
 * work, and an allowance left by an unfinished one can still be cleared.
 * Set this to false to open them again, only once the agents and backup are running.
 */
export const CHARTERS_PAUSED: boolean = true
/** Wording for the page of a Charter that is still active, or null. It never blocks acting or ending. */
export const WATCHERS_NOTICE: string | null = CHARTERS_PAUSED
  ? 'Marque’s agents and backup are paused while we move signing to a separate server, so they will not act on this charter for now. The owner can still act when its conditions are met, or end it, on this page.'
  : null
export const CHARTERS_PAUSED_NOTE = 'Paused while we move signing to a separate server'
export const CHARTERS_PAUSED_WORDS = `${CHARTERS_PAUSED_NOTE}. You can still end a charter, or clear an allowance left by one you did not finish.`

/** Every step that creates a Charter calls this before it asks for a signature. */
export function assertCreationOpen(paused: boolean = CHARTERS_PAUSED): void {
  if (paused) throw new Error(`${CHARTERS_PAUSED_NOTE}.`)
}
