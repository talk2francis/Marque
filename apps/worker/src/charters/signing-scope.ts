import type { CharterChainId } from '@marque/charters'

/** Server 02 acts only on Testnet Charters created at or after the approved cutover block. */
export function signingFloor(chainId: CharterChainId, env = process.env): string {
  const flag = env['CHARTERS_S02_TESTNET']
  if (flag === undefined) return '0'
  if (flag !== '1' || chainId !== 97 || env['CHARTERS_CHAINS'] !== '97') {
    throw new Error('Server 02 Charter signing requires exactly chain 97')
  }
  if (!env['CHARTERS_DATABASE_URL'] || env['DATABASE_URL'] ||
      (env['CHARTERS_KEYS_IN_WORKER'] ?? '0') !== '0') {
    throw new Error('Server 02 Charter signing requires a dedicated database and separate key process')
  }
  if ((env['CHARTERS_ALTANA_KINDS'] ?? 'loan,grid,range').split(',').some((kind) =>
    !['loan', 'grid', 'range'].includes(kind))) {
    throw new Error('Server 02 Yield Sweep uses its direct executor')
  }
  const block = env['CHARTERS_CUTOVER_BLOCK'] ?? ''
  if (!/^[1-9][0-9]{0,17}$/.test(block)) throw new Error('Server 02 Charter signing requires the approved cutover block')
  return block
}
