import 'server-only'
import { sql } from 'drizzle-orm'
import { outsideJobIdentity } from '@marque/commerce/provider-history'
import { boundedCommerceRead } from '@marque/commerce/reads'

/** Exact Marque intents survive a change of wallet. Outside jobs belong to the one identity outsideJobIdentity names. */
export async function agentSampleJobs(agentId: string, chainId: number) {
  const result = await boundedCommerceRead(sql`
    select j.job_id, j.deliverable, j.provider, e.block_time, e.tx_hash
    from commerce_job j
    left join hire_intent i on i.id = j.intent_id and i.chain_id = j.chain_id and i.job_id = j.job_id
    left join commerce_event e on e.chain_id = j.chain_id and e.job_id = j.job_id and e.name = 'JobSubmitted'
    where j.chain_id = ${chainId}
      and j.state in ('SUBMITTED', 'DISPUTED', 'COMPLETED', 'PAID') and j.deliverable is not null
      and (i.agent_id = ${agentId} or (
        j.intent_id is null and ${outsideJobIdentity(sql`j.chain_id`, sql`j.provider`, sql`j.created_block`)} = ${agentId}
      ))
    order by j.updated_block desc nulls last limit 3`)
  return ((result as { rows?: unknown[] }).rows ?? result) as Array<Record<string, unknown>>
}
