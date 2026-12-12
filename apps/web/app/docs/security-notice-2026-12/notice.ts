/**
 * M7 security notice (founder-approved wording, 11 Dec 2026). The text lives in page.tsx exactly as approved; only
 * the publication date below was filled in, as the approval allows. The retired addresses are checked against
 * config/team-wallets.json by notice.test.ts, so the notice cannot drift from the published team wallet list.
 */
export const PUBLISHED = '12 December 2026'

export const RETIRED: ReadonlyArray<readonly [service: string, address: `0x${string}`]> = [
  ['Bound', '0x5B1c9fBc684a1722Bb5C66C0B22F149dA69768d6'],
  ['Lattice', '0x5aAF7b5B2170986C59279682Bd714c475ae8C718'],
  ['Sluicegate', '0x253F7Ad5D52099C4a2293418a661e9974DfB5e84'],
  ['Keel', '0xdF1074a272C53A1a10b96Fa0201Eb58bbbaaFe00'],
  ['Redcell', '0x1F0D0eF5a279888E3b86c8a99A8A99F19fCEc587'],
  ['Tidemark', '0x8122991297DC98Dc5c735fDE90a501528922aFdC'],
  ['Keeper', '0x781ee69bf9f9C14E2BC496181714f4DF5348556a'],
]
