import { readFileSync } from 'node:fs'
import type { Hex } from 'viem'

/** The session master, from the environment or the Charters env file. Its own function so a test can prove a key-free mode never calls it. */
export function readSessionMaster(dir: string): Hex | undefined {
  if (process.env['CHARTERS_SESSION_MASTER']) return process.env['CHARTERS_SESSION_MASTER'] as Hex
  try { return readFileSync(`${dir}/charters.env`, 'utf8').match(/^CHARTERS_SESSION_MASTER=(.+)$/m)?.[1]?.trim() as Hex | undefined } catch { return undefined }
}
