'use client'
import { AgentAvatar } from '../_components/AgentAvatar'
import { MarqueMark } from '../_components/MarqueMark'
import { useAgentTerms } from '../_components/terms/useTerms'
import { briefHref, saveBrief, type Brief } from '../../lib/brief'
import { referenceMarkHref } from '../../lib/reference-agents'
import s from '../desk/desk.module.css'
import type { StepAgent } from './agents'

/**
 * An agent for a next step (UI pack 4.7). Its name opens its page; Hire carries a brief for this address (category
 * and address filled in, editable, nothing sent) to the existing Tender for its category, as the Desk's row action
 * did. The price is re-read in the browser like every price on the site and shows only while its quote is live.
 * A Marque reference agent always carries its mark (AGENTS.md invariant 17).
 */
function LivePrice({ agent }: { agent: StepAgent }) {
  const { terms, now } = useAgentTerms(agent.agentId, agent.commerce)
  if (now === null) return <em className={s.price}>{agent.priceLabel}</em>
  return terms.state === 'fresh' && terms.priceLabel ? <em className={s.price}>{terms.priceLabel}</em> : null
}

function hire(brief: Brief) {
  return { href: briefHref(brief), onClick: () => saveBrief(brief) }
}

/** The small chip under a step. */
export function StepChip({ agent, brief }: { agent: StepAgent; brief: Brief }) {
  return (
    <div className={s.mini}>
      <AgentAvatar id={agent.agentId} name={agent.name} reference={agent.reference} imageUrl={agent.imageUrl} size={26} />
      <a className={s.miniName} href={agent.href}>{agent.name}</a>
      {agent.reference ? (
        <a className={s.refMark} href={referenceMarkHref} title="Marque reference agent: operated by Marque to support category supply">
          <MarqueMark size={12} variant="simple" /><span className={s.sr}>Marque reference agent</span>
        </a>
      ) : null}
      <LivePrice agent={agent} />
      <a className={s.miniHire} {...hire(brief)} aria-label={`Hire for this step, ${agent.name} among the agents asked`}>Hire</a>
    </div>
  )
}

/** The fuller card inside an open row. */
export function AgentCard({ agent, brief }: { agent: StepAgent; brief: Brief }) {
  return (
    <div className={s.agent}>
      <AgentAvatar id={agent.agentId} name={agent.name} reference={agent.reference} imageUrl={agent.imageUrl} size={34} />
      <span className={s.agentT}>
        <a className={s.agentName} href={agent.href}>{agent.name}</a>
        {agent.reference
          ? <a className={s.agentSub} href={referenceMarkHref}>Marque reference agent</a>
          : agent.blurb ? <span className={s.agentSub}>{agent.blurb}</span> : null}
      </span>
      <LivePrice agent={agent} />
      <a className={`${s.b} ${s.bSm}`} {...hire(brief)} aria-label={`Hire for this step, ${agent.name} among the agents asked`}>Hire</a>
    </div>
  )
}
