import { sql, type SQL } from 'drizzle-orm'
import { isAddress } from 'viem'

/**
 * CHARTERS_ACT_ONLY: the Charters this process may grant a session for, revoke a session of, or act on.
 *
 *   unset          every Charter, as before (no change for a process that has no acting path)
 *   none           no Charter at all: indexing and read-only previews only
 *   0xabc…,0xdef…  exactly these Charter addresses (comma separated)
 *
 * The recovery round (22 Dec 2026) runs one Charter at a time: Range Keeper first, every other Charter refused by
 * this list even if a flag, a retry timer or a stale queue row would otherwise reach it. An unreadable value stops the
 * process at start (fail closed), never widens to every Charter.
 */
export type ActAllowlist = ReadonlySet<string> | null

export function parseActAllowlist(raw: string | undefined): ActAllowlist {
  if (raw === undefined) return null
  const v = raw.trim()
  if (v === '') throw new Error('CHARTERS_ACT_ONLY is set but empty: name the Charter addresses, or none')
  if (v.toLowerCase() === 'none') return new Set()
  const parts = v.split(',').map((x) => x.trim())
  const bad = parts.filter((x) => !isAddress(x, { strict: false }))
  if (bad.length) throw new Error(`CHARTERS_ACT_ONLY has ${bad.length} value(s) that are not addresses`)
  return new Set(parts.map((x) => x.toLowerCase()))
}

let cached: { raw: string | undefined; list: ActAllowlist } | null = null
/** The process's list, read from the environment once (and again only if the variable changes, as in tests). */
export function actAllowlist(): ActAllowlist {
  const raw = process.env['CHARTERS_ACT_ONLY']
  if (!cached || cached.raw !== raw) cached = { raw, list: parseActAllowlist(raw) }
  return cached.list
}

export const allowsCharter = (list: ActAllowlist, address: string): boolean => list === null || list.has(address.toLowerCase())

/** A SQL condition on a Charter address column, for the grant and revoke queues (so the queue, the key-free check and
 * the pass can never disagree about what is in scope). */
export function allowlistSql(column: SQL, list: ActAllowlist = actAllowlist()): SQL {
  if (list === null) return sql``
  if (list.size === 0) return sql` and false`
  return sql` and lower(${column}) in (${sql.join([...list].map((a) => sql`${a}`), sql`, `)})`
}

/** A process that can grant, revoke or act must name its scope: refuse to start without CHARTERS_ACT_ONLY. */
export function requireActAllowlist(why: string): ReadonlySet<string> {
  const list = actAllowlist()
  if (list === null) throw new Error(`CHARTERS_ACT_ONLY must be set (${why}): name the Charter addresses, or none`)
  return list
}
