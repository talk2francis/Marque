import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OPERATOR } from '../../../lib/operator'
import { PUBLISHED, RETIRED } from './notice'

const wallets: Array<{ address: string; role: string }> = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../../config/team-wallets.json'), 'utf8'),
).wallets
const page = readFileSync(resolve(__dirname, 'page.tsx'), 'utf8')

describe('M7 security notice', () => {
  it('lists the seven retired addresses exactly as config/team-wallets.json does, each marked retired on 2 Dec', () => {
    expect(RETIRED.map(([s]) => s)).toEqual(['Bound', 'Lattice', 'Sluicegate', 'Keel', 'Redcell', 'Tidemark', 'Keeper'])
    for (const [service, address] of RETIRED) {
      const w = wallets.find((x) => x.address === address)
      expect(w, `${service} ${address}`).toBeDefined()
      expect(w!.role).toMatch(/old wallet until 2 Dec 2026$/)
      expect(w!.role.toLowerCase()).toContain(service.toLowerCase())
    }
  })
  it('states a real publication date and the security contact the operator page uses', () => {
    expect(PUBLISHED).toMatch(/^\d{1,2} December 2026$/)
    expect(page).not.toContain('[date of deploy]')
    expect(page).toContain(`mailto:${OPERATOR.security}`)
  })
})
