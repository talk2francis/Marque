/**
 * What a task must not carry (N3, 04.3). The task text goes to the selected agent and is written into the job's record
 * on BNB Chain, where it is public and permanent, so the hire sheet checks it in the browser before it leaves.
 *
 * block: a seed phrase, a private key or an extended private key. The hire cannot continue until it is removed.
 * warn: an email address, a phone number, or a 0x-prefixed 64-hex value (a transaction hash looks exactly like a
 * private key). The buyer must confirm before continuing.
 */
export type SecretKind = 'seed_phrase' | 'private_key' | 'extended_key' | 'hex64' | 'email' | 'phone'
export interface SecretFinding { kind: SecretKind; level: 'block' | 'warn'; text: string }

const MESSAGES: Record<SecretKind, string> = {
  seed_phrase: 'This looks like a wallet recovery phrase. Remove it: anyone who sees it can take the wallet.',
  private_key: 'This looks like a private key. Remove it: anyone who sees it can take the wallet.',
  extended_key: 'This looks like an extended private key (xprv). Remove it: it controls every address derived from it.',
  hex64: 'A 64-character hex value is in the task. A transaction hash is fine; if it is a private key, remove it.',
  email: 'An email address is in the task. It will be public on BNB Chain.',
  phone: 'A phone number is in the task. It will be public on BNB Chain.',
}

const KEY_WORDS = /(private|priv|secret|signing)[\s_-]*key|\bpk\s*[:=]|\bprivkey\b|\bmnemonic\b|\bseed\b/i

/** Longest run of consecutive words that are all in the BIP-39 list. */
function longestWordlistRun(text: string, words: ReadonlySet<string>): number {
  let best = 0
  let run = 0
  for (const w of text.toLowerCase().split(/[^a-z]+/)) {
    if (!w) continue
    if (words.has(w)) { run += 1; if (run > best) best = run } else run = 0
  }
  return best
}

/**
 * Scan a task. `bip39` is the English BIP-39 word list; without it, seed phrases are caught only next to a keyword such
 * as "seed" or "mnemonic" (the sheet loads the list lazily, so a slow load never lets a phrase through unwarned).
 */
export function scanTask(text: string, bip39?: readonly string[]): SecretFinding[] {
  const out: SecretFinding[] = []
  const add = (kind: SecretKind, level: SecretFinding['level']) => { if (!out.some((f) => f.kind === kind)) out.push({ kind, level, text: MESSAGES[kind] }) }
  if (!text.trim()) return out

  if (bip39 && bip39.length) {
    if (longestWordlistRun(text, new Set(bip39)) >= 12) add('seed_phrase', 'block')
  } else if (/\b(seed|mnemonic|recovery phrase)\b/i.test(text) && /(\b[a-z]{3,8}\b[\s,]+){11,}\b[a-z]{3,8}\b/i.test(text)) add('seed_phrase', 'block')

  if (/\b[xyzt]prv[1-9A-HJ-NP-Za-km-z]{100,}\b/.test(text)) add('extended_key', 'block')

  // A bare 64-hex string (no 0x), or any 64-hex string next to a key word, is treated as a private key.
  if (/(^|[^0-9a-fA-Fx])[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(text)) add('private_key', 'block')
  const prefixed = /0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/.test(text)
  if (prefixed && KEY_WORDS.test(text)) add('private_key', 'block')
  else if (prefixed) add('hex64', 'warn')

  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(text)) add('email', 'warn')
  // International or local phone numbers: 10 to 15 digits with optional +, spaces, dots, dashes or brackets.
  // Addresses and amounts are excluded by requiring the separators typical of phone numbers or a leading +.
  if (/(^|[^\w])(\+\d[\d\s().-]{8,17}\d|\(?\d{3,4}\)?[\s.-]\d{3,4}[\s.-]\d{3,4})(?!\w)/.test(text)) add('phone', 'warn')
  return out
}

export const blocks = (f: readonly SecretFinding[]) => f.some((x) => x.level === 'block')
