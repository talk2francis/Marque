import { sql, type SQL } from 'drizzle-orm'

/** True when the job was opened for a wallet this identity used before it moved, no later than the block it moved at.
 * A job opened later for the old wallet is not the agent's work: whoever holds that key could take it. */
export function previousWalletJob(identity: SQL, chainId: SQL, provider: SQL, createdBlock: SQL): SQL {
  return sql`exists (
    select 1 from agent_previous_wallet pw
    where pw.chain_id = ${chainId} and pw.wallet = lower(${provider})
      and pw.agent_id = ${identity} and ${createdBlock} <= pw.until_block
  )`
}

/** The one identity a job opened outside Marque belongs to, or null. A wallet an identity moved away from keeps its
 * jobs up to that block. Otherwise the wallet must belong to exactly one identity on the network. */
export function outsideJobIdentity(chainId: SQL, provider: SQL, createdBlock: SQL): SQL {
  return sql`coalesce(
    (select pw.agent_id from agent_previous_wallet pw
      where pw.chain_id = ${chainId} and pw.wallet = lower(${provider}) and ${createdBlock} <= pw.until_block),
    (select case when count(*) = 1 then min(one.id) end from agent one
      where one.chain_id = ${chainId} and lower(one.agent_wallet) = lower(${provider}))
  )`
}
