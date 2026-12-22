/**
 * Key-free catch-up (`charters.ts --index-only`): the Charters worker indexes chain 97 (v1 and v2) and writes its
 * status, and nothing else. It never reads the session master or any keystore, never runs a watch pass, and can never
 * act. Every setting that could turn a path on must be stated explicitly; a default is not accepted, because the
 * defaults turn the Altana and backup paths on. A session master in the process environment stops it too: a key-free
 * process must not be handed the key at all. Its database credential must be supplied in its own environment: the
 * worker never opens `charters.env`, because that file also holds the session master.
 */
export const INDEX_ONLY_PINS = {
  CHARTERS_CHAINS: '97',
  CHARTERS_V2: '1',
  CHARTERS_ALTANA: '0',
  CHARTERS_BACKUP: '0',
  CHARTERS_V2_KINDS: 'none',
  CHARTERS_ACT_ONLY: 'none',
  CHARTERS_KEYS_IN_WORKER: '0',
} as const

/** The reasons an index-only start is refused; empty when every pin holds. */
export function indexOnlyRefusals(env: Readonly<Record<string, string | undefined>>): string[] {
  const out: string[] = []
  for (const [name, want] of Object.entries(INDEX_ONLY_PINS)) {
    const got = env[name]
    if (got === undefined) out.push(`${name} must be set to ${want}`)
    else if (got.trim() !== want) out.push(`${name} must be ${want}`)
  }
  if (env['CHARTERS_SESSION_MASTER'] !== undefined) out.push('CHARTERS_SESSION_MASTER must not be in the environment')
  if (!env['CHARTERS_DATABASE_URL']?.trim()) out.push('CHARTERS_DATABASE_URL must be supplied in the environment (charters.env is never opened)')
  return out
}
