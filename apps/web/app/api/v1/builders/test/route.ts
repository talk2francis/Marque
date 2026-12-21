import { NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  CASES, capturePublishedCase, runConformance, adapterFor, buildWarrantBundle, type TestId,
} from '@marque/conformance'
import { checkTestBurst, clientKey } from '../../../../../lib/limits'
import { agentErrorText, benchEndpoint } from '../../../../../lib/bench-explain'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/**
 * The free public conformance tool.
 *
 * Anyone may point this at any endpoint, which makes it an SSRF primitive if
 * built carelessly. Every outbound request goes through the adapters, and every
 * adapter goes through `safeFetch` — DNS resolved first, private, reserved,
 * link-local and metadata ranges refused, re-validated after each redirect,
 * hard timeout, response size cap.
 *
 * Results here are NOT persisted against an agent's public record. A builder
 * testing their own work-in-progress must be able to fail privately; a tool
 * that published every attempt would simply not be used, and the published
 * record is supposed to mean an agent was tested, not that someone once poked
 * an endpoint that happened to be theirs.
 */

const body = z.object({
  endpoint: z.string().url().max(500),
  taskConsent: z.boolean().optional(),
  // MCS-HF-2 succeeded MCS-HF-1 on 21 Dec 2026; new runs use the successor, stored MCS-HF-1 results stay as recorded.
  testId: z.enum(['MCS-REB-1', 'MCS-GRID-1', 'MCS-YIELD-1', 'MCS-HF-2', 'MCS-RYIELD-1']),
  kind: z.enum(['a2a', 'mcp']).default('a2a'),
})

export async function POST(request: Request) {
  const burst = checkTestBurst(clientKey(request.headers))
  if (!burst.ok) return NextResponse.json({ error: burst.detail }, { status: 429 })

  let input: z.infer<typeof body>
  try {
    input = body.parse(await request.json())
  } catch {
    return NextResponse.json({
      error: 'bad_request',
      detail: 'Provide an endpoint URL, a testId and optionally kind (a2a or mcp).',
    }, { status: 400 })
  }

  if (input.taskConsent !== true) return NextResponse.json({ error: 'task_consent_required', detail: 'This invokes a real task. Confirm that you control or have permission for this endpoint and that the test needs no payment or other side effects.' }, { status: 428 })

  const spec = CASES.find((c) => c.testId === input.testId)
  if (!spec) return NextResponse.json({ error: 'no_such_test' }, { status: 404 })

  // Each attempt gets a fresh, immutable block. A case captured hours ago can no
  // longer be read by an agent through public BSC RPCs; the exact id below also
  // prevents another simultaneous test from replacing this attempt's question.
  let caseId: string
  let observation: Awaited<ReturnType<typeof capturePublishedCase>>
  try {
    const captured = await capturePublishedCase({ id: `${spec.id}-builder-${Date.now()}-${randomUUID().slice(0, 6)}`, testId: spec.testId, subject: spec.subject, policy: spec.policy })
    caseId = captured.testCase.id
    observation = captured
  } catch {
    return NextResponse.json({ error: 'could_not_capture_case', detail: 'The test case could not be read from BNB Chain just now. Try again in a minute.' }, { status: 503 })
  }

  const adapter = adapterFor(input.kind, 'builders:test', 'endpoint under test', benchEndpoint(input.kind, input.endpoint))
  if (!adapter) {
    return NextResponse.json({
      error: 'unsupported_kind',
      detail: 'Only A2A and MCP expose a task interface we can address generically.',
    }, { status: 400 })
  }

  try {
    const outcome = await runConformance({ adapter, testId: input.testId as TestId, caseId, persist: false })
    return NextResponse.json({
      testId: outcome.testId,
      pass: outcome.pass,
      error: outcome.error ?? agentErrorText(outcome.response, outcome.diffs),
      latencyMs: outcome.latencyMs,
      caseId: outcome.caseId,
      blockNumber: outcome.blockNumber,
      diffs: outcome.diffs,
      note: 'This result is not recorded against any public agent record. Testing your own work should not be publishing it.',
      warrant: buildWarrantBundle(observation, outcome),
    })
  } catch (err) {
    return NextResponse.json({
      error: 'run_failed',
      detail: err instanceof Error ? err.message : 'the run failed',
    }, { status: 502 })
  }
}
