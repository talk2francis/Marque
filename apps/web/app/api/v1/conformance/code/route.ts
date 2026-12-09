import { NextResponse } from 'next/server'
import { MCS_CODE_ANCHOR, MCS_VERSION, MCS_TOLERANCE_REVISION, MCS_CHECKER_HISTORY } from '@marque/conformance'

export const dynamic = 'force-dynamic'

export function GET() {
  return NextResponse.json({
    version: 1, testVersion: MCS_VERSION, toleranceRevision: MCS_TOLERANCE_REVISION,
    code: MCS_CODE_ANCHOR,
    history: { note: 'Before 9 Dec 2026 some recorded anchor values were stale. This is the production record used to name the checker of an older result; see docs/operations/MCS_CODE_ANCHOR_CORRECTION_2026-12-09.md.', hosts: MCS_CHECKER_HISTORY },
    limitations: ['A content-addressed source manifest, not an onchain anchor or issuer signature.', 'Compare with the source checkout and lockfile using scripts/generate-mcs-code-anchor.mjs --check (enforced in CI since 9 Dec 2026).'],
  }, { headers: { 'Cache-Control': 'no-store' } })
}
