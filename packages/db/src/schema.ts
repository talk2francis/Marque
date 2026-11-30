/**
 * Marque database schema.
 *
 * TWO DATA TIERS (AGENTS.md invariant 12) — do not confuse them:
 *
 *  DERIVED STATE      rebuildable by re-running ingest from cursor zero.
 *                     agent, agentService, agentCategory, ingestCursor.
 *
 *  FIRST-PARTY OBS.   measurements we made and can never recreate.
 *                     probe, funnelSnapshot, builderListing, conformance*,
 *                     charter, run, receipt, sealedCall, poolTickObservation, jobAnswer.
 *                     Never included in a rebuild drill. Never dropped.
 *
 * Tables in the first-party tier are marked FIRST-PARTY below.
 */
import { sql } from 'drizzle-orm'
import {
  pgTable, text, integer, bigint, boolean, timestamp, jsonb, doublePrecision, uuid,
  uniqueIndex, index, primaryKey, serial, numeric, smallint, unique,
} from 'drizzle-orm/pg-core'

/** How a number came to be known. Never widen without updating the UI legend. */
export const PROVENANCE = ['ONCHAIN', 'MEASURED', 'TESTED', 'CLAIMED'] as const
export type Provenance = (typeof PROVENANCE)[number]

/** The four hackathon categories, plus the honest escape hatch. */
export const CATEGORIES = [
  'rebalancing', 'grid', 'yield', 'health_factor', 'security', 'unclassified',
] as const
export type Category = (typeof CATEGORIES)[number]

/** Service transport kinds we know how to speak. */
export const SERVICE_KINDS = ['a2a', 'mcp', 'x402', 'erc8183', 'termix', 'rest', 'web'] as const
export type ServiceKind = (typeof SERVICE_KINDS)[number]

/** Which parse source produced a service row. They disagree; we record the winner. */
export const SERVICE_SOURCES = ['top_level', 'offchain_array', 'onchain_key'] as const
export type ServiceSource = (typeof SERVICE_SOURCES)[number]

/**
 * Probe failure taxonomy. Anything unclassified is a bug in the classifier,
 * not a new class.
 *
 * `unbound` and `empty_tools` are NOT transport failures — the endpoint
 * answered correctly and quickly. They mean the agent behind it has never been
 * bound to a runtime and exposes nothing callable, which docs/FINDINGS.md F-01
 * shows is how the overwhelming majority of BSC agents actually fail. They are
 * kept distinct so the graveyard can say *why* rather than just "dead".
 */
export const FAILURE_CLASSES = [
  'dns', 'tls', 'timeout', 'refused', 'http_4xx', 'http_5xx',
  'bad_schema', 'blocked_ssrf', 'template_unresolved', 'rate_limited',
  'unbound', 'empty_tools', 'unknown',
] as const
export type FailureClass = (typeof FAILURE_CLASSES)[number]

// ---------------------------------------------------------------------------
// DERIVED STATE
// ---------------------------------------------------------------------------

export const agent = pgTable('agent', {
  /** 8004scan's canonical "chainId:registry:tokenId" string. Our primary key. */
  id: text('id').primaryKey(),
  chainId: integer('chain_id').notNull(),
  tokenId: text('token_id').notNull(),
  contractAddress: text('contract_address').notNull(),
  ownerAddress: text('owner_address'),
  name: text('name'),
  description: text('description'),
  imageUrl: text('image_url'),
  agentWallet: text('agent_wallet'),
  supportedProtocols: jsonb('supported_protocols').$type<string[]>().notNull().default([]),
  x402Supported: boolean('x402_supported').notNull().default(false),
  tags: jsonb('tags').$type<string[]>().notNull().default([]),

  /** Full upstream record, so a reparse never needs a refetch. */
  rawMetadata: jsonb('raw_metadata').$type<Record<string, unknown>>(),

  /**
   * 8004scan's own health verdict. NEVER displayed as current health
   * (AGENTS.md gotcha 6 — their health_checked_at can be months stale).
   * Our own probe table is the only source for displayed liveness.
   */
  scanHealthStatus: text('scan_health_status'),
  scanHealthCheckedAt: timestamp('scan_health_checked_at', { withTimezone: true }),
  scanTotalScore: doublePrecision('scan_total_score'),
  scanParseStatus: text('scan_parse_status'),
  /** Their parse error codes, e.g. IA002 — powers the honest graveyard view. */
  scanParseCodes: jsonb('scan_parse_codes').$type<string[]>().notNull().default([]),
  isEndpointVerified: boolean('is_endpoint_verified').notNull().default(false),

  /** True once we have fetched the detail record (services only exist there). */
  detailFetched: boolean('detail_fetched').notNull().default(false),
  detailFetchedAt: timestamp('detail_fetched_at', { withTimezone: true }),

  registryCreatedAt: timestamp('registry_created_at', { withTimezone: true }),
  firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  chainTokenUq: uniqueIndex('agent_chain_token_uq').on(t.chainId, t.tokenId),
  chainIdx: index('agent_chain_idx').on(t.chainId),
  // Full population counts can join identity and chain without reading wide metadata rows.
  idChainCoverIdx: index('agent_id_chain_cover_idx').on(t.id, t.chainId),
  ownerIdx: index('agent_owner_idx').on(t.ownerAddress),
  walletIdx: index('agent_wallet_idx').on(t.agentWallet),
  // Seller history matches a normalized provider on its chain, not raw casing.
  chainWalletLowerIdx: index('agent_chain_wallet_lower_idx').on(t.chainId, sql`lower(${t.agentWallet})`),
  detailIdx: index('agent_detail_idx').on(t.chainId, t.detailFetched),
}))

export const agentService = pgTable('agent_service', {
  id: serial('id').primaryKey(),
  agentId: text('agent_id').notNull().references(() => agent.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<ServiceKind>().notNull(),
  endpoint: text('endpoint').notNull(),
  version: text('version'),
  declaredPrice: text('declared_price'),
  /** Which parse source won for this row (AGENTS.md gotcha 8). */
  source: text('source').$type<ServiceSource>().notNull(),
  /** True when the endpoint contains {agentId}-style placeholders (gotcha 9). */
  isTemplate: boolean('is_template').notNull().default(false),
  /** Template resolved against the agent's own metadata, when we could. */
  resolvedEndpoint: text('resolved_endpoint'),
  /** null = registry metadata not yet reconciled; false retains a historical binding. */
  currentlyDeclared: boolean('currently_declared'),
  declarationCheckedAt: timestamp('declaration_checked_at', { withTimezone: true }),
  raw: jsonb('raw').$type<Record<string, unknown>>(),
  firstSeen: timestamp('first_seen', { withTimezone: true }).notNull().defaultNow(),
  lastSeen: timestamp('last_seen', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  agentKindEndpointUq: uniqueIndex('agent_service_uq').on(t.agentId, t.kind, t.endpoint),
  agentIdx: index('agent_service_agent_idx').on(t.agentId),
  kindIdx: index('agent_service_kind_idx').on(t.kind),
}))

export const agentCategory = pgTable('agent_category', {
  agentId: text('agent_id').notNull().references(() => agent.id, { onDelete: 'cascade' }),
  category: text('category').$type<Category>().notNull(),
  confidence: doublePrecision('confidence').notNull(),
  method: text('method').$type<'keyword' | 'semantic' | 'owner_declared'>().notNull(),
  /** The evidence that produced this label, so a classification is auditable. */
  rationale: text('rationale'),
  assignedAt: timestamp('assigned_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.agentId, t.category] }),
  categoryIdx: index('agent_category_category_idx').on(t.category),
  classifiedIdx: index('agent_category_classified_idx').on(t.agentId).where(sql`${t.category} <> 'unclassified'`),
  latestCoverIdx: index('agent_category_latest_cover_idx')
    .on(t.agentId, sql`(${t.category} <> 'unclassified') desc`, t.confidence.desc(), t.assignedAt.desc(), t.category),
}))

export const ingestCursor = pgTable('ingest_cursor', {
  source: text('source').primaryKey(),
  cursor: bigint('cursor', { mode: 'number' }).notNull().default(0),
  /** Free-form progress detail (last page hash, sweep id, totals seen). */
  detail: jsonb('detail').$type<Record<string, unknown>>(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// ---------------------------------------------------------------------------
// FIRST-PARTY OBSERVATIONS — never deletable, never in a rebuild drill
// ---------------------------------------------------------------------------

/** How alive an endpoint is. `ok` alone cannot express `unbound`. */
export const LIVENESS = ['live', 'discovered', 'unbound', 'bad_schema', 'dead'] as const
export type Liveness = (typeof LIVENESS)[number]

/** FIRST-PARTY. Every liveness measurement we have ever taken. */
export const probe = pgTable('probe', {
  id: serial('id').primaryKey(),
  agentId: text('agent_id').notNull(),
  serviceId: integer('service_id'),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  ok: boolean('ok').notNull(),
  latencyMs: integer('latency_ms'),
  statusCode: integer('status_code'),
  failureClass: text('failure_class').$type<FailureClass>(),
  detail: text('detail'),
  /** Finer-grained than `ok`: distinguishes "dead" from "answers but unbound". */
  liveness: text('liveness').$type<Liveness>(),
  /** Capabilities the endpoint advertised at probe time. */
  skills: jsonb('skills').$type<string[]>().notNull().default([]),
  /** The callable endpoint the descriptor pointed at, if any. */
  executableEndpoint: text('executable_endpoint'),
  /** Negotiated protocol version, where the protocol reports one. */
  protocolVersion: text('protocol_version'),
  /** Normalized task kinds demonstrably addressable through this service. */
  taskKinds: jsonb('task_kinds').$type<string[]>().notNull().default([]),
  /** Protocol-specific discovery evidence: A2A card fields or MCP tool schemas. */
  manifest: jsonb('manifest').$type<Record<string, unknown>>(),
}, (t) => ({
  agentCheckedIdx: index('probe_agent_checked_idx').on(t.agentId, t.checkedAt.desc()),
  agentSkillsCheckedIdx: index('probe_agent_skills_checked_idx').on(t.agentId, sql`${t.checkedAt} desc nulls first`).where(sql`jsonb_array_length(${t.skills}) > 0`),
  serviceCheckedIdx: index('probe_service_checked_idx').on(t.serviceId, t.checkedAt.desc()),
  serviceAgentCheckedIdx: index('probe_service_agent_checked_idx').on(t.serviceId, t.agentId, sql`${t.checkedAt} desc nulls last`),
  checkedIdx: index('probe_checked_idx').on(t.checkedAt.desc()),
  manifestLookupIdx: index('probe_manifest_lookup_idx').on(t.id).where(sql`${t.manifest} is not null`),
}))

/**
 * DERIVED. When each service is next due for a probe, and why.
 *
 * Rebuildable at any time from `probe` history (the worker backfills it when empty),
 * so it is never a first-party observation. It exists so the scheduler reads one
 * index instead of re-deriving "latest probe per service" from millions of rows every
 * cycle, and so a live, classified or first-party service is never queued behind
 * thousands of dead endpoints burning their full timeout (P2-00 probe incident).
 */
// Migration 0037 also maintains probe_schedule_last_probe_cover_idx with INCLUDE
// (agent_id); Drizzle 0.38 cannot represent included columns in its index builder.
export const probeSchedule = pgTable('probe_schedule', {
  serviceId: integer('service_id').primaryKey(),
  agentId: text('agent_id').notNull(),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  lastLiveness: text('last_liveness').$type<Liveness>(),
  /** Dead verdicts in a row at the tail of this service's history. */
  consecutiveDead: integer('consecutive_dead').notNull().default(0),
  /** The newest probe row for this service, so readers join one row by primary key. */
  lastProbeId: integer('last_probe_id'),
  nextDueAt: timestamp('next_due_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  dueIdx: index('probe_schedule_due_idx').on(t.nextDueAt),
  agentIdx: index('probe_schedule_agent_idx').on(t.agentId),
}))

/**
 * FIRST-PARTY. A dated count of the supply funnel, straight from the source.
 * This is what the homepage funnel renders. Because every row is a real
 * measurement with a timestamp, no ratio is ever hardcoded (AGENTS.md gotcha 7).
 */
export const funnelSnapshot = pgTable('funnel_snapshot', {
  id: serial('id').primaryKey(),
  takenAt: timestamp('taken_at', { withTimezone: true }).notNull().defaultNow(),
  chainId: integer('chain_id').notNull(),
  /** Stage key, e.g. 'registered' | 'declares_service' | 'reachable' | 'classified' | 'warranted'. */
  stage: text('stage').notNull(),
  count: integer('count').notNull(),
  /** Where the number came from, so it can be re-derived. */
  method: text('method').notNull(),
}, (t) => ({
  takenIdx: index('funnel_taken_idx').on(t.takenAt.desc()),
  stageIdx: index('funnel_stage_idx').on(t.chainId, t.stage, t.takenAt.desc()),
}))

/**
 * FIRST-PARTY. A materialised conformance case.
 *
 * BSC public RPC retains only ~64 blocks of state (about 30 seconds at 0.45s
 * blocks), so a case cannot be graded by re-reading a pinned block later. The
 * ground truth is therefore CAPTURED once, frozen here with its block number
 * and a hash, and every agent is graded against that identical snapshot.
 *
 * This is stronger than re-fetching, not weaker: every agent sees byte-identical
 * inputs, and the snapshot is published so anyone with an archive node can
 * verify it against the chain. Never regenerated — a changed snapshot would
 * silently invalidate every result taken against it.
 */
export const conformanceCase = pgTable('conformance_case', {
  id: text('id').primaryKey(),
  testId: text('test_id').notNull(),
  category: text('category').$type<Category>().notNull(),
  chainId: integer('chain_id').notNull(),
  blockNumber: text('block_number').notNull(),
  /** The subject of the case: an address, a position id. */
  subject: jsonb('subject').$type<Record<string, string>>().notNull(),
  /** The policy the agent must comply with. Supplied, never inferred. */
  policy: jsonb('policy').notNull(),
  /** Frozen ground truth, computed by us from chain state at capture. */
  groundTruth: jsonb('ground_truth').notNull(),
  /** SHA-256 of recursively sorted-key JSON ground truth, no prefix. */
  groundTruthHash: text('ground_truth_hash').notNull(),
  /** The exact question put to every agent. */
  prompt: text('prompt').notNull(),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
  /** False when superseded by a fresher case for the same subject. */
  active: boolean('active').notNull().default(true),
}, (t) => ({
  testActiveIdx: index('conformance_case_test_idx').on(t.testId, t.active),
}))

export type ConformanceCase = typeof conformanceCase.$inferSelect
export type NewConformanceCase = typeof conformanceCase.$inferInsert

/**
 * FIRST-PARTY. Every conformance run we have ever made.
 *
 * Includes the raw request and response, hashed, because a published pass or
 * fail is only credible if the evidence behind it can be re-read. Never
 * dropped, never recomputed (AGENTS.md invariant 12).
 */
export const conformanceResult = pgTable('conformance_result', {
  id: serial('id').primaryKey(),
  agentId: text('agent_id').notNull(),
  testId: text('test_id').notNull(),
  testVersion: text('test_version').notNull(),
  toleranceRevision: integer('tolerance_revision').notNull(),
  category: text('category').$type<Category>().notNull(),
  /** The pinned case, so a result is reproducible. */
  caseId: text('case_id').notNull(),
  chainId: integer('chain_id').notNull(),
  blockNumber: text('block_number').notNull(),
  pass: boolean('pass').notNull(),
  /** Per-field diffs, each naming what was expected and what arrived. */
  diffs: jsonb('diffs').$type<unknown[]>().notNull().default([]),
  failedFields: jsonb('failed_fields').$type<string[]>().notNull().default([]),
  latencyMs: integer('latency_ms'),
  costUsd: doublePrecision('cost_usd'),
  request: jsonb('request'),
  response: jsonb('response'),
  requestHash: text('request_hash').notNull(),
  responseHash: text('response_hash').notNull(),
  error: text('error'),
  ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  agentRanIdx: index('conformance_agent_ran_idx').on(t.agentId, t.ranAt.desc()),
  testRanIdx: index('conformance_test_ran_idx').on(t.testId, t.ranAt.desc()),
  passIdx: index('conformance_pass_idx').on(t.pass),
}))

export type ConformanceResult = typeof conformanceResult.$inferSelect
export type NewConformanceResult = typeof conformanceResult.$inferInsert

export type Agent = typeof agent.$inferSelect
export type NewAgent = typeof agent.$inferInsert
export type AgentService = typeof agentService.$inferSelect
export type NewAgentService = typeof agentService.$inferInsert
export type Probe = typeof probe.$inferSelect
export type FunnelSnapshot = typeof funnelSnapshot.$inferSelect

/** A published listing is live until its owner withdraws it. */
export const LISTING_STATUS = ['published', 'withdrawn'] as const
export type ListingStatusValue = (typeof LISTING_STATUS)[number]

/**
 * FIRST-PARTY. The builder claim rail (P10a).
 *
 * The `agent` row this points at is DERIVED — ingest rebuilds it from chain and
 * 8004scan. This row is not. It holds three things ingest can never reproduce:
 * a signature proving the owner controls the ERC-8004 key, the listing details
 * the builder supplied to us directly, and the conformance run we did in front
 * of them. Invariant 12 applies in full — never dropped, never part of a
 * rebuild-from-chain drill.
 *
 * Ownership is verified against `ownerOf(tokenId)` read live from the identity
 * contract at claim time; `ownerAddress` is that on-chain value, not 8004scan's.
 */
export const builderListing = pgTable('builder_listing', {
  id: serial('id').primaryKey(),
  /** The ERC-8004 identity as our agent primary key: "chainId:registry:tokenId". */
  agentId: text('agent_id').notNull(),
  chainId: integer('chain_id').notNull(),
  tokenId: text('token_id').notNull(),
  contractAddress: text('contract_address').notNull(),
  /** The signer, verified equal to ownerOf(tokenId) on chain at claim time. */
  ownerAddress: text('owner_address').notNull(),

  /** The exact message signed and its signature, kept so anyone can re-verify. */
  proofMessage: text('proof_message').notNull(),
  proofSignature: text('proof_signature').notNull(),
  proofNonce: text('proof_nonce').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull().defaultNow(),

  /** The guided listing. */
  category: text('category').$type<Category>().notNull(),
  serviceKind: text('service_kind').$type<ServiceKind>().notNull(),
  endpoint: text('endpoint').notNull(),
  /** What the agent takes and returns, in the builder's own words. */
  inputs: text('inputs'),
  outputs: text('outputs'),
  /** Declared price exactly as written. Null = not advertised, itself a finding. */
  price: text('price'),

  /** The conformance run done during the claim. Null = published without testing. */
  conformanceResultId: integer('conformance_result_id'),

  status: text('status').$type<ListingStatusValue>().notNull().default('published'),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
}, (t) => ({
  agentUq: uniqueIndex('builder_listing_agent_uq').on(t.agentId),
  ownerIdx: index('builder_listing_owner_idx').on(t.ownerAddress),
  categoryIdx: index('builder_listing_category_idx').on(t.category),
  statusIdx: index('builder_listing_status_idx').on(t.status),
}))

export type BuilderListing = typeof builderListing.$inferSelect
export type NewBuilderListing = typeof builderListing.$inferInsert

/**
 * P2-10: a builder's signed proof that they own an ERC-8004 identity, on 56 or 97,
 * kept apart from the listing so the checklist can show "proved" before anything is
 * listed. The signature is stored so anyone can re-check it against ownerOf.
 */
export const builderProof = pgTable('builder_proof', {
  id: serial('id').primaryKey(),
  /** "chainId:registry:tokenId", the same key as agent.id. */
  agentKey: text('agent_key').notNull(),
  chainId: integer('chain_id').notNull(),
  tokenId: text('token_id').notNull(),
  registry: text('registry').notNull(),
  ownerAddress: text('owner_address').notNull(),
  message: text('message').notNull(),
  signature: text('signature').notNull(),
  nonce: text('nonce').notNull(),
  verifiedAt: timestamp('verified_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  keyIdx: index('builder_proof_key_idx').on(t.agentKey, t.ownerAddress),
  ownerIdx: index('builder_proof_owner_idx').on(t.ownerAddress),
}))

/**
 * P2-10: what the builder checklist measured, one row per check run: a single safeFetch
 * probe of the endpoint ("Probe now"), or the owner's declared category. First-party
 * observations (invariant 12): appended, never rewritten or dropped.
 */
export const builderCheck = pgTable('builder_check', {
  id: serial('id').primaryKey(),
  agentKey: text('agent_key').notNull(),
  kind: text('kind').$type<'probe' | 'declare'>().notNull(),
  chainId: integer('chain_id').notNull(),
  tokenId: text('token_id').notNull(),
  endpoint: text('endpoint'),
  ok: boolean('ok').notNull(),
  result: jsonb('result').$type<Record<string, unknown>>().notNull(),
  checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  keyIdx: index('builder_check_key_idx').on(t.agentKey, t.kind, t.checkedAt),
}))

// ---------------------------------------------------------------------------
// FIRST-PARTY OBSERVATIONS — the charter, run and receipt record (P7)
//
// These are measurements, not derived state. A charter that was granted and
// revoked on chain, the run that executed under it, and the receipt issued for
// that run are things that HAPPENED. They cannot be rebuilt by re-running
// ingest, and invariant 12 forbids dropping them.
//
// Note what is deliberately NOT here: session key material. Altana's session
// signer stays in process memory for the life of the process and is never
// written to our database. The durable, publicly verifiable record is the
// on-chain anchor plus the policy hash, both of which are stored below.
// ---------------------------------------------------------------------------

/** Terminal states are terminal: nothing moves a charter out of them. */
export const CHARTER_STATUS = ['active', 'revoked', 'expired', 'exhausted', 'failed'] as const
export type CharterStatusValue = (typeof CHARTER_STATUS)[number]

/** FIRST-PARTY. Every charter Marque has ever granted. */
export const charter = pgTable('charter', {
  id: text('id').primaryKey(),
  /** 'altana' or 'registry'. The UI states which, because they differ in kind. */
  provider: text('provider').notNull(),
  chainId: integer('chain_id').notNull(),
  /** The wallet whose assets are at stake. */
  ownerAddress: text('owner_address').notNull(),
  agentId: text('agent_id').notNull(),
  agentName: text('agent_name'),
  /** Which of the four categories this charter was drawn for. */
  category: text('category').$type<Category>().notNull().default('unclassified'),
  status: text('status').$type<CharterStatusValue>().notNull(),

  /**
   * The grant, canonically serialised. Spend limits are stored as DECIMAL
   * STRINGS, never as JSON numbers — an 18-decimal cap exceeds 2^53 and would
   * be silently rounded, which is exactly the class of bug that produces a
   * charter that can never execute.
   */
  policy: jsonb('policy').$type<Record<string, unknown>>().notNull(),
  /** keccak of the canonical policy. What was anchored, and what is verified. */
  policyHash: text('policy_hash').notNull(),
  /** The revocation leaf, once revoked. */
  revokeHash: text('revoke_hash'),

  sessionKeyAddress: text('session_key_address'),
  grantTxHash: text('grant_tx_hash'),
  revokeTxHash: text('revoke_tx_hash'),
  verifyUrl: text('verify_url'),

  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),

  callsUsed: integer('calls_used').notNull().default(0),
  /** symbol -> cumulative spend in the token's smallest unit, as a string. */
  spent: jsonb('spent').$type<Record<string, string>>().notNull().default({}),

  /** Who asked for it: 'visitor' for the public desk, 'operator' for scripts. */
  grantedBy: text('granted_by').notNull().default('visitor'),
  label: text('label'),
}, (t) => ({
  statusIdx: index('charter_status_idx').on(t.status, t.grantedAt.desc()),
  ownerIdx: index('charter_owner_idx').on(t.ownerAddress),
  grantedIdx: index('charter_granted_idx').on(t.grantedAt.desc()),
}))

/** A run's lifecycle. `running` is the only non-terminal value. */
export const RUN_STATUS = ['running', 'complete', 'failed'] as const
export type RunStatusValue = (typeof RUN_STATUS)[number]

/** FIRST-PARTY. Every hire, whether it worked or not. */
export const run = pgTable('run', {
  id: text('id').primaryKey(),
  agentId: text('agent_id').notNull(),
  agentName: text('agent_name'),
  /** Immutable service selected before this run was accepted. */
  serviceId: integer('service_id'),
  protocol: text('protocol'),
  discoveryEndpoint: text('discovery_endpoint'),
  executableEndpoint: text('executable_endpoint'),
  probeId: integer('probe_id'),
  capability: text('capability'),
  inputHash: text('input_hash'),
  correlationId: text('correlation_id'),
  kind: text('kind').notNull(),
  category: text('category').$type<Category>().notNull(),
  charterId: text('charter_id'),
  /** The address the work was done for. */
  subject: text('subject').notNull(),
  chainId: integer('chain_id').notNull(),
  blockNumber: text('block_number').notNull(),
  task: jsonb('task').$type<Record<string, unknown>>().notNull(),

  status: text('status').$type<RunStatusValue>().notNull().default('running'),
  /** Which pipeline stage the run reached. */
  stage: text('stage').notNull().default('quote'),
  ok: boolean('ok'),
  /** Plain-English statement of what stopped the run. */
  failure: text('failure'),
  failureReason: text('failure_reason'),
  /** Stable terminal class, distinct from human-readable failure copy. */
  terminalReason: text('terminal_reason'),

  feeUsd: doublePrecision('fee_usd'),
  /** Exact commercial/quote object, including unsupported or unknown states. */
  quote: jsonb('quote').$type<Record<string, unknown>>(),
  maxSpendUsd: doublePrecision('max_spend_usd').notNull(),
  latencyMs: integer('latency_ms'),
  txHashes: jsonb('tx_hashes').$type<string[]>().notNull().default([]),

  /** The agent's answer, whole. The receipt hash covers it. */
  result: jsonb('result'),

  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
}, (t) => ({
  startedIdx: index('run_started_idx').on(t.startedAt.desc()),
  agentIdx: index('run_agent_idx').on(t.agentId, t.startedAt.desc()),
  charterIdx: index('run_charter_idx').on(t.charterId),
}))

/**
 * FIRST-PARTY. The Run Room timeline.
 *
 * Every event carries a REAL timestamp taken when it happened. The Run Room
 * renders these and nothing else: a timeline with invented intermediate steps
 * would be a fabricated metric wearing a clock (invariant 4).
 */
export const runEvent = pgTable('run_event', {
  id: serial('id').primaryKey(),
  runId: text('run_id').notNull().references(() => run.id, { onDelete: 'cascade' }),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  /** 'quote' | 'authority' | 'execute' | 'tx' | 'grade' | 'receipt' | 'refused' | 'error' */
  kind: text('kind').notNull(),
  label: text('label').notNull(),
  detail: text('detail'),
  txHash: text('tx_hash'),
  data: jsonb('data').$type<Record<string, unknown>>(),
}, (t) => ({
  runAtIdx: index('run_event_run_idx').on(t.runId, t.at),
}))

/**
 * FIRST-PARTY. An attempted run rejected before acceptance.
 *
 * These are not execution receipts: no run was accepted and no external work
 * occurred.  The append-only row makes revoked/expired/unauthorised attempts
 * inspectable without corrupting receipt semantics.
 */
export const runRejection = pgTable('run_rejection', {
  id: text('id').primaryKey(),
  charterId: text('charter_id').notNull(),
  agentId: text('agent_id').notNull(),
  serviceId: integer('service_id'),
  protocol: text('protocol'),
  taskKind: text('task_kind').notNull(),
  subject: text('subject').notNull(),
  reason: text('reason').notNull(),
  detail: text('detail').notNull(),
  rejectedAt: timestamp('rejected_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  charterAtIdx: index('run_rejection_charter_idx').on(t.charterId, t.rejectedAt.desc()),
  agentAtIdx: index('run_rejection_agent_idx').on(t.agentId, t.rejectedAt.desc()),
}))

/** FIRST-PARTY. The four-proof receipt, and its anchor. */
export const receipt = pgTable('receipt', {
  /** Same id as the run. One run, one receipt. */
  id: text('id').primaryKey(),
  runId: text('run_id').notNull(),
  agentId: text('agent_id').notNull(),
  /** execution, settlement, or failure; never infer this from row existence. */
  artifactType: text('artifact_type').notNull().default('execution'),
  /** Content hash of the canonically serialised receipt. */
  hash: text('hash').notNull(),
  body: jsonb('body').$type<Record<string, unknown>>().notNull(),
  /** Transaction that anchored the hash on MarqueRegistry, when anchored. */
  anchorTxHash: text('anchor_tx_hash'),
  anchorBlock: text('anchor_block'),
  anchoredAt: timestamp('anchored_at', { withTimezone: true }),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  hashIdx: index('receipt_hash_idx').on(t.hash),
  issuedIdx: index('receipt_issued_idx').on(t.issuedAt.desc()),
}))

export type Charter = typeof charter.$inferSelect
export type NewCharter = typeof charter.$inferInsert
export type Run = typeof run.$inferSelect
export type NewRun = typeof run.$inferInsert
export type RunEvent = typeof runEvent.$inferSelect
export type NewRunEvent = typeof runEvent.$inferInsert
export type RunRejection = typeof runRejection.$inferSelect
export type NewRunRejection = typeof runRejection.$inferInsert
export type ReceiptRow = typeof receipt.$inferSelect
export type NewReceiptRow = typeof receipt.$inferInsert

// ---------------------------------------------------------------------------
// FIRST-PARTY OBSERVATIONS — the Ledger (P8b)
//
// MCS tests facts; the Ledger tests judgement. These rows are measurements —
// a benchmark run, a stopwatch reading, a sealed recommendation and how it
// resolved. None of them can be rebuilt from chain, and invariant 12 forbids
// dropping them. The Ledger is the single most deletable-looking and least
// deletable thing in this database.
// ---------------------------------------------------------------------------

/** Which arm produced an output. Stripped before blind scoring. */
export const BENCHMARK_ARMS = ['agent', 'manual'] as const
export type BenchmarkArm = (typeof BENCHMARK_ARMS)[number]

/** FIRST-PARTY. One benchmark: a task, a rubric, and the arms that answered it. */
export const benchmark = pgTable('benchmark', {
  /** e.g. ADV-01. Stable and published. */
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  category: text('category').$type<Category>().notNull(),
  /** The agent arm's identity. */
  agentId: text('agent_id').notNull(),
  agentName: text('agent_name'),
  /** The exact task text both arms were given. */
  task: text('task').notNull(),
  taskHash: text('task_hash').notNull(),
  /** Pinned inputs: subject, block, policy. */
  input: jsonb('input').$type<Record<string, unknown>>().notNull(),
  inputHash: text('input_hash').notNull(),

  /**
   * The rubric, PRE-REGISTERED. Written before any arm runs, and hashed, so a
   * later result cannot be graded by a quietly different standard.
   */
  rubricVersion: text('rubric_version').notNull(),
  rubricHash: text('rubric_hash').notNull(),
  rubric: jsonb('rubric').$type<Record<string, unknown>>().notNull(),
  rubricRegisteredAt: timestamp('rubric_registered_at', { withTimezone: true }).notNull().defaultNow(),

  /** Why this benchmark exists and what it would take to falsify the result. */
  method: text('method').notNull(),
  /** False for the stretch benchmark until it is actually run. */
  published: boolean('published').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  categoryIdx: index('benchmark_category_idx').on(t.category),
}))

/** FIRST-PARTY. One arm, one repetition. Every arm runs at least twice. */
export const benchmarkRun = pgTable('benchmark_run', {
  id: serial('id').primaryKey(),
  benchmarkId: text('benchmark_id').notNull().references(() => benchmark.id, { onDelete: 'restrict' }),
  arm: text('arm').$type<BenchmarkArm>().notNull(),
  /** 1 or 2. A single run is an anecdote. */
  rep: integer('rep').notNull(),
  /**
   * Which sitting of this arm the run belongs to.
   *
   * Re-running an arm does not overwrite the previous sitting: first-party
   * observations are never deleted (invariant 12), so a second sitting adds
   * rows alongside the first. Without a batch, `rep` collides across sittings
   * and any lookup by (benchmark, arm, rep) silently picks one of them —
   * which is the same guess-on-behalf-of-the-counterparty bug this project
   * has paid for repeatedly. The Ledger publishes the LATEST batch and keeps
   * the earlier ones visible as history.
   */
  batch: text('batch').notNull().default('legacy'),

  /** The answer, whole. Hashed, so the output shown is the output graded. */
  output: jsonb('output'),
  outputText: text('output_text'),
  outputHash: text('output_hash').notNull(),

  /** Wall clock. Measured, never estimated (escalation gate 4). */
  elapsedMs: integer('elapsed_ms').notNull(),
  /** How the elapsed figure was obtained, in words. Published. */
  timingMethod: text('timing_method').notNull(),

  blockNumber: text('block_number').notNull(),
  /** ERC-8183 job id, when the arm was hired through the commerce rail. */
  jobId: text('job_id'),
  txHashes: jsonb('tx_hashes').$type<string[]>().notNull().default([]),

  /** Itemized: gas, LLM, agent fee and human time are separate lines. */
  costBreakdown: jsonb('cost_breakdown').$type<Record<string, unknown>>().notNull(),

  /** Filled after blind scoring. Null until then, never a placeholder zero. */
  scoreBreakdown: jsonb('score_breakdown').$type<Record<string, number>>(),
  scoreTotal: doublePrecision('score_total'),
  scoreOutOf: doublePrecision('score_out_of'),
  scoreReasons: jsonb('score_reasons').$type<Record<string, string>>(),
  scoredAt: timestamp('scored_at', { withTimezone: true }),
  /** True when the scorer could not see which arm this was. */
  scoredBlind: boolean('scored_blind').notNull().default(false),

  /** The full manifest, and its hash. */
  manifest: jsonb('manifest').$type<Record<string, unknown>>().notNull(),
  manifestHash: text('manifest_hash').notNull(),

  /** Screen recording or other evidence for a manual arm. */
  evidenceUrl: text('evidence_url'),
  note: text('note'),
  ranAt: timestamp('ran_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  benchArmIdx: index('benchmark_run_bench_idx').on(t.benchmarkId, t.arm, t.rep),
  batchIdx: index('benchmark_run_batch_idx').on(t.benchmarkId, t.arm, t.batch),
  hashIdx: index('benchmark_run_hash_idx').on(t.manifestHash),
}))

/**
 * FIRST-PARTY. A pool's tick, observed by us, on a schedule.
 *
 * There is no other source. BSC keeps ~64 blocks of state, the official
 * PancakeSwap V3 subgraph is about four months behind head, and public log
 * queries reach back roughly 37 minutes (docs/FINDINGS.md F-06). So "how long
 * has this position been out of range" is answerable only from observations we
 * made ourselves and can never recreate — invariant 12 applies in full: this
 * table is never dropped and never rebuilt from chain.
 */
export const poolTickObservation = pgTable('pool_tick_observation', {
  id: serial('id').primaryKey(),
  pool: text('pool').notNull(),
  /** The tick at the moment we looked. */
  tick: integer('tick').notNull(),
  /** Chain head when we read it, so the reading can be placed exactly. */
  blockNumber: text('block_number').notNull(),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  poolTimeIdx: index('pool_tick_pool_time_idx').on(t.pool, t.observedAt),
}))

/** When we started watching a pool. Before this, we have no data and say so. */
export const poolWatch = pgTable('pool_watch', {
  pool: text('pool').primaryKey(),
  fee: integer('fee').notNull(),
  token0Symbol: text('token0_symbol'),
  token1Symbol: text('token1_symbol'),
  /** Why we watch it: a position we were asked about, or a benchmark pool. */
  reason: text('reason').notNull(),
  watchingSince: timestamp('watching_since', { withTimezone: true }).notNull().defaultNow(),
  lastObservedAt: timestamp('last_observed_at', { withTimezone: true }),
})

/** How a sealed call turned out. `unresolved` is honest, not a placeholder. */
export const SEAL_OUTCOMES = ['correct', 'incorrect', 'unresolved', 'void'] as const
export type SealOutcomeValue = (typeof SEAL_OUTCOMES)[number]

/**
 * FIRST-PARTY. Every recommendation, hashed and anchored BEFORE its outcome.
 *
 * This table is what makes a track record falsifiable. Without it any win rate
 * is assembled after the fact from a set chosen once the answers were known.
 */
export const sealedCall = pgTable('sealed_call', {
  id: serial('id').primaryKey(),
  /** keccak(recommendation ‖ block ‖ agentId ‖ timestamp). */
  hash: text('hash').notNull().unique(),
  agentId: text('agent_id').notNull(),
  category: text('category').$type<Category>().notNull(),

  /** The recommendation exactly as issued. */
  recommendation: jsonb('recommendation').$type<Record<string, unknown>>().notNull(),
  /** The subject it was about, so a scorer knows what to re-read. */
  subject: text('subject').notNull(),
  /** Block at issue. The seal precedes the outcome by construction. */
  blockNumber: text('block_number').notNull(),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull().defaultNow(),

  /** What must be true later for this to count as correct. Written at issue. */
  resolutionRule: text('resolution_rule').notNull(),
  resolveAfter: timestamp('resolve_after', { withTimezone: true }).notNull(),

  /** The on-chain seal. Null means the anchor did not land, and we say so. */
  sealTxHash: text('seal_tx_hash'),
  sealBlock: text('seal_block'),
  sealedAt: timestamp('sealed_at', { withTimezone: true }),
  /** 97 while charters and seals live on testnet. */
  chainId: integer('chain_id').notNull().default(97),

  outcome: text('outcome').$type<SealOutcomeValue>().notNull().default('unresolved'),
  /** What the chain said when the call was resolved. */
  resolutionEvidence: jsonb('resolution_evidence').$type<Record<string, unknown>>(),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  resolvedAtBlock: text('resolved_at_block'),
}, (t) => ({
  agentIdx: index('sealed_call_agent_idx').on(t.agentId, t.issuedAt.desc()),
  outcomeIdx: index('sealed_call_outcome_idx').on(t.outcome),
  resolveIdx: index('sealed_call_resolve_idx').on(t.resolveAfter),
}))

export type Benchmark = typeof benchmark.$inferSelect
export type NewBenchmark = typeof benchmark.$inferInsert
export type BenchmarkRun = typeof benchmarkRun.$inferSelect
export type NewBenchmarkRun = typeof benchmarkRun.$inferInsert
export type SealedCall = typeof sealedCall.$inferSelect
export type NewSealedCall = typeof sealedCall.$inferInsert

/**
 * Anonymous product telemetry (P10.5J). FIRST-PARTY.
 *
 * No PII, ever: no IP, no user-agent, no wallet address, no cookie. A row is a
 * bare event name plus an optional small, non-identifying `meta` (a category, a
 * count). The point is to state real-world usage as a MEASURED number with a
 * window, not to profile anyone. Names are validated against a fixed allowlist
 * server-side; anything else is dropped.
 */
export const PRODUCT_EVENTS = [
  'marketplace_search', 'position_read', 'agent_profile_view', 'compare_add',
  'preflight_run', 'hire_started', 'hire_completed', 'charter_granted',
  'charter_revoked', 'builder_test_run', 'third_party_listing', 'judge_flow_completed',
  'hire_failed',
  // Set and Earn funnel: checking progress, the next step, a new Pass, and each practice (BSC testnet) or mainnet
  // hire's deposit, delivery and rating, as seen by the buyer's own browser.
  'quest_check', 'quest_next_click', 'pass_created',
  'practice_funded', 'practice_delivered', 'practice_rated',
  'mainnet_funded', 'mainnet_delivered', 'mainnet_rated',
  // The launch film (27 Oct): plays, how far (quarters), chapter jumps, evidence opened from the frame, and the
  // buttons it leads to. Text column, so no migration.
  'film_play', 'film_quarter', 'film_chapter', 'film_evidence', 'film_cta',
  // The home page's questions (5 Nov): which answer was opened, by its id. Text column, so no migration.
  'faq_open',
] as const
export type ProductEventName = (typeof PRODUCT_EVENTS)[number]

export const productEvent = pgTable('product_event', {
  id: serial('id').primaryKey(),
  name: text('name').$type<ProductEventName>().notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  /** Small, non-identifying context only — e.g. { category: 'yield' }. */
  meta: jsonb('meta').$type<Record<string, string | number>>(),
}, (t) => ({
  nameAtIdx: index('product_event_name_at_idx').on(t.name, t.at.desc()),
  atIdx: index('product_event_at_idx').on(t.at.desc()),
}))

export type ProductEvent = typeof productEvent.$inferSelect
export type NewProductEvent = typeof productEvent.$inferInsert

// ---------------------------------------------------------------------------
// FIRST-PARTY. Append-only provenance corrections for benchmark runs (P8b).
//
// A benchmark_run row is an irreplaceable first-party observation and is NEVER
// rewritten (invariant 12). But some early manual runs recorded block_number
// as `0` because the intake did not copy the block from the task. That block
// IS recoverable — the run's manifest task_hash matches an immutable frozen
// benchmark task that pins exactly one block.
//
// This table records that recovery WITHOUT touching the raw row: the original
// value stays `0`, the effective value is derived and cited, and every surface
// can show both. A row here is an attestation, not an edit. It is append-only:
// no update path, no delete path.
// ---------------------------------------------------------------------------

export const benchmarkRunProvenance = pgTable('benchmark_run_provenance', {
  id: serial('id').primaryKey(),
  runId: integer('run_id').notNull().references(() => benchmarkRun.id, { onDelete: 'restrict' }),
  /** The field being corrected, e.g. 'block_number'. */
  field: text('field').notNull(),
  /** What the raw row holds, unchanged. */
  originalValue: text('original_value'),
  /** The value trusted for the comparison. */
  effectiveValue: text('effective_value').notNull(),
  /** Machine code for the recovery, e.g. 'recovered_from_frozen_task'. */
  reasonCode: text('reason_code').notNull(),
  /** Human sentence a judge can read. */
  reason: text('reason').notNull(),
  /** The immutable frozen task hash the effective value was derived from. */
  sourceTaskHash: text('source_task_hash'),
  /** Optional corroborating evidence (e.g. a screen recording URL). */
  sourceEvidenceUrl: text('source_evidence_url'),
  /** Which run of the repair tool wrote this, for idempotency and audit. */
  repairVersion: text('repair_version').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  runFieldIdx: index('benchmark_run_provenance_run_field_idx').on(t.runId, t.field),
}))

export type BenchmarkRunProvenance = typeof benchmarkRunProvenance.$inferSelect
export type NewBenchmarkRunProvenance = typeof benchmarkRunProvenance.$inferInsert

// ---------------------------------------------------------------------------
// PHASE 2: commerce, quest tracking and ratings (SPEC-COMMERCE 11, SPEC-TRACKING)
//
// First-party (never deleted): agent_alias, commerce_quote, hire_intent,
// notify_attempt, rating_comment.
// Derived (rebuildable from chain): commerce_job, commerce_event, rating,
// chain_cursor.
// ---------------------------------------------------------------------------

/**
 * FIRST-PARTY. Legacy agent ids that resolve to a canonical ERC-8004 identity. Old runs,
 * receipts and conformance results keep `marque:<slug>`; display and search resolve it.
 */
export const agentAlias = pgTable('agent_alias', {
  alias: text('alias').primaryKey(),
  chainId: integer('chain_id').notNull(),
  tokenId: text('token_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * FIRST-PARTY. Every signed ERC-8183 quote we asked for: `probe` (the quote worker's
 * harmless price check, never used to create a job) or `user` (a buyer's real task).
 * Failed attempts are stored too, with the reason: a seller that will not quote is a
 * published observation.
 */
// Migration 0037 maintains commerce_quote_agent_history_cover_idx with INCLUDE
// (ok), which Drizzle 0.38 cannot represent. Preserve this manual covering index.
export const commerceQuote = pgTable('commerce_quote', {
  id: serial('id').primaryKey(),
  source: text('source').$type<'probe' | 'user'>().notNull(),
  agentId: text('agent_id').notNull(),
  serviceId: integer('service_id'),
  endpoint: text('endpoint').notNull(),
  ok: boolean('ok').notNull(),
  failure: text('failure'),
  detail: text('detail'),
  chainId: integer('chain_id'),
  provider: text('provider'),
  priceRaw: text('price_raw'),
  token: text('token'),
  tokenSymbol: text('token_symbol'),
  tokenDecimals: integer('token_decimals'),
  quoteExpiresAt: timestamp('quote_expires_at', { withTimezone: true }),
  estimatedCompletionSeconds: integer('estimated_completion_seconds'),
  negotiationHash: text('negotiation_hash'),
  providerSig: text('provider_sig'),
  /** False for a plain quote accepted only because its provider is the registered wallet. */
  signed: boolean('signed'),
  quoteHash: text('quote_hash'),
  latencyMs: integer('latency_ms'),
  raw: jsonb('raw').$type<Record<string, unknown>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  agentCreatedIdx: index('commerce_quote_agent_created_idx').on(t.agentId, t.createdAt.desc()),
  createdIdx: index('commerce_quote_created_idx').on(t.createdAt.desc()),
  okCreatedAgentCoverIdx: index('commerce_quote_ok_created_agent_cover_idx')
    .on(t.createdAt.desc(), t.agentId).where(sql`${t.ok}`),
  serviceCreatedIdx: index('commerce_quote_service_created_idx').on(t.serviceId, t.createdAt.desc()),
  hashIdx: index('commerce_quote_hash_idx').on(t.quoteHash),
  // Match the read queries' exact timestamp/id order, including PostgreSQL's
  // DESC null ordering. Narrow keys keep historical JSON out of winner scans.
  serviceLatestIdx: index('commerce_quote_service_latest_idx')
    .on(t.serviceId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())
    .where(sql`${t.serviceId} is not null`),
  agentReadIdx: index('commerce_quote_agent_read_idx')
    .on(t.agentId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst(), t.serviceId)
    .where(sql`${t.serviceId} is not null`),
  agentOkIdx: index('commerce_quote_agent_ok_idx')
    .on(t.agentId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())
    .where(sql`${t.ok} and ${t.chainId}::text = split_part(${t.agentId}, ':', 1)`),
}))

/**
 * FIRST-PARTY. A buyer's intent to hire one exact service at one signed quote. Binds to an
 * on-chain job only when that wallet itself sends the matching createJob (SPEC-TRACKING 5).
 * The category is Marque's classification at hire time, frozen so a later reclassification
 * cannot move a completed quest step.
 */
export const hireIntent = pgTable('hire_intent', {
  id: uuid('id').primaryKey().defaultRandom(),
  wallet: text('wallet').notNull(),
  agentId: text('agent_id').notNull(),
  serviceId: integer('service_id'),
  category: text('category').notNull(),
  chainId: integer('chain_id').notNull(),
  quoteId: integer('quote_id').notNull(),
  provider: text('provider').notNull(),
  token: text('token').notNull(),
  priceRaw: text('price_raw').notNull(),
  description: text('description').notNull(),
  descriptionHash: text('description_hash').notNull(),
  expiredAt: bigint('expired_at', { mode: 'number' }).notNull(),
  state: text('state').notNull().default('intent'),
  jobId: text('job_id'),
  createTx: text('create_tx'),
  bindSource: text('bind_source').$type<'browser' | 'indexer'>(),
  clientIp: text('client_ip'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  boundAt: timestamp('bound_at', { withTimezone: true }),
}, (t) => ({
  walletIdx: index('hire_intent_wallet_idx').on(t.wallet, t.createdAt.desc()),
  jobUq: uniqueIndex('hire_intent_job_uq').on(t.chainId, t.jobId),
  descIdx: index('hire_intent_desc_idx').on(t.descriptionHash),
}))

/** FIRST-PARTY. Every notify_funded we sent, with the seller's answer. */
export const notifyAttempt = pgTable('notify_attempt', {
  id: serial('id').primaryKey(),
  chainId: integer('chain_id').notNull(),
  jobId: text('job_id').notNull(),
  intentId: uuid('intent_id'),
  endpoint: text('endpoint').notNull(),
  attempt: integer('attempt').notNull(),
  ok: boolean('ok').notNull(),
  status: text('status'),
  detail: text('detail'),
  latencyMs: integer('latency_ms'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  jobIdx: index('notify_attempt_job_idx').on(t.chainId, t.jobId),
}))

/** DERIVED. Every indexed ERC-8183 / ERC-8004 reputation event. Idempotent on (chain, tx, log). */
export const commerceEvent = pgTable('commerce_event', {
  chainId: integer('chain_id').notNull(),
  txHash: text('tx_hash').notNull(),
  logIndex: integer('log_index').notNull(),
  blockNumber: bigint('block_number', { mode: 'number' }).notNull(),
  blockTime: timestamp('block_time', { withTimezone: true }),
  contract: text('contract').notNull(),
  name: text('name').notNull(),
  jobId: text('job_id'),
  args: jsonb('args').$type<Record<string, unknown>>().notNull(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.txHash, t.logIndex] }),
  jobIdx: index('commerce_event_job_idx').on(t.chainId, t.jobId),
  nameIdx: index('commerce_event_name_idx').on(t.chainId, t.name, t.blockNumber),
}))

/** DERIVED. One row per ERC-8183 job, recomputed from its events (packages/commerce state.ts). */
export const commerceJob = pgTable('commerce_job', {
  chainId: integer('chain_id').notNull(),
  jobId: text('job_id').notNull(),
  client: text('client').notNull(),
  provider: text('provider').notNull(),
  evaluator: text('evaluator'),
  hook: text('hook'),
  token: text('token'),
  budgetRaw: text('budget_raw'),
  fundedRaw: text('funded_raw'),
  expiredAt: bigint('expired_at', { mode: 'number' }),
  deliverable: text('deliverable'),
  state: text('state').notNull(),
  intentId: uuid('intent_id'),
  createdBlock: bigint('created_block', { mode: 'number' }),
  updatedBlock: bigint('updated_block', { mode: 'number' }),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.jobId] }),
  clientIdx: index('commerce_job_client_idx').on(t.client),
  providerIdx: index('commerce_job_provider_idx').on(t.provider),
  intentIdx: index('commerce_job_intent_idx').on(t.intentId),
}))

/**
 * FIRST-PARTY OBS. The answer a seller delivered for a job, kept the first time Marque read it and its bytes hashed to
 * the deliverable on chain (26 Nov 2026). Sellers often serve answers from temporary hosts; once one goes away the
 * chain still holds the hash, and this keeps the verified original so the job room can still show it. Rows are only
 * written after the hash check and are re-checked against the chain hash on every read.
 */
export const jobAnswer = pgTable('job_answer', {
  chainId: integer('chain_id').notNull(),
  jobId: text('job_id').notNull(),
  hash: text('hash').notNull(),
  raw: text('raw').notNull(),
  url: text('url'),
  source: text('source'),
  hashAlgorithm: text('hash_algorithm').notNull().default('keccak256'),
  firstReadAt: timestamp('first_read_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.jobId, t.hash] }),
}))

/**
 * FIRST-PARTY OBS. A wallet an ERC-8004 identity was paid through before it moved to a new one. Jobs opened for that
 * wallet up to until_block (the block the identity moved at) stay on the identity's record; later ones do not.
 */
export const agentPreviousWallet = pgTable('agent_previous_wallet', {
  chainId: integer('chain_id').notNull(),
  wallet: text('wallet').notNull(),
  agentId: text('agent_id').notNull(),
  untilBlock: bigint('until_block', { mode: 'number' }).notNull(),
  txHash: text('tx_hash').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.wallet] }),
}))

/** FIRST-PARTY OBS. The latest status of a worker that may run on another server. One row per worker, replaced in place. */
export const workerStatus = pgTable('worker_status', {
  worker: text('worker').primaryKey(),
  status: jsonb('status').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull(),
})

/** DERIVED. ERC-8004 feedback (NewFeedback / FeedbackRevoked). */
export const rating = pgTable('rating', {
  chainId: integer('chain_id').notNull(),
  agentTokenId: text('agent_token_id').notNull(),
  client: text('client').notNull(),
  feedbackIndex: text('feedback_index').notNull(),
  value: text('value').notNull(),
  valueDecimals: integer('value_decimals').notNull(),
  tag1: text('tag1'),
  tag2: text('tag2'),
  endpoint: text('endpoint'),
  feedbackUri: text('feedback_uri'),
  feedbackHash: text('feedback_hash'),
  txHash: text('tx_hash').notNull(),
  blockNumber: bigint('block_number', { mode: 'number' }).notNull(),
  blockTime: timestamp('block_time', { withTimezone: true }),
  revoked: boolean('revoked').notNull().default(false),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.agentTokenId, t.client, t.feedbackIndex] }),
  clientIdx: index('rating_client_idx').on(t.client),
}))

/** FIRST-PARTY. The optional comment behind a rating's feedbackURI, keyed by its hash. */
export const ratingComment = pgTable('rating_comment', {
  feedbackHash: text('feedback_hash').primaryKey(),
  chainId: integer('chain_id').notNull(),
  jobId: text('job_id').notNull(),
  agentTokenId: text('agent_token_id').notNull(),
  client: text('client').notNull(),
  stars: integer('stars').notNull(),
  comment: text('comment'),
  canonical: text('canonical').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
})

/** DERIVED. Indexer progress per chain and contract. */
export const chainCursor = pgTable('chain_cursor', {
  chainId: integer('chain_id').notNull(),
  contract: text('contract').notNull(),
  lastBlock: bigint('last_block', { mode: 'number' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.contract] }),
}))

/**
 * DERIVED. Every ERC-8183 job created in the Set and Earn window on chains 56 and 97, whoever
 * the marketplace (SPEC-ADOPTION 2.3). Read from the kernel's getJob plus the indexed events;
 * rebuildable from chain at any time, so it is never first-party.
 */
export const campaignJob = pgTable('campaign_job', {
  chainId: integer('chain_id').notNull(),
  jobId: text('job_id').notNull(),
  client: text('client').notNull(),
  provider: text('provider').notNull(),
  evaluator: text('evaluator'),
  hook: text('hook'),
  budgetRaw: text('budget_raw'),
  /** IACP.JobStatus as stored on chain, and its name. */
  status: integer('status').notNull(),
  statusName: text('status_name').notNull(),
  expiredAt: bigint('expired_at', { mode: 'number' }),
  description: text('description').notNull(),
  descriptionHash: text('description_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }),
  fundedAt: timestamp('funded_at', { withTimezone: true }),
  fundedTx: text('funded_tx'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  /** A shortlisted marketplace domain, or null when the job record names none. */
  marketplace: text('marketplace'),
  attribution: text('attribution').$type<'marque_intent' | 'client_ref' | 'via_suffix' | 'envelope'>(),
  clientRef: text('client_ref'),
  readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  pk: primaryKey({ columns: [t.chainId, t.jobId] }),
  clientIdx: index('campaign_job_client_idx').on(t.client),
  providerIdx: index('campaign_job_provider_idx').on(t.chainId, t.provider),
}))

/** A Telegram chat watching one address's quest progress. Deleted on /stop. */
export const questWatch = pgTable('quest_watch', {
  chatId: text('chat_id').notNull(),
  address: text('address').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  lastState: jsonb('last_state').$type<Record<string, unknown>>(),
  /** Reminder and event keys already sent, so a restart never repeats one. */
  sent: jsonb('sent').$type<string[]>().notNull().default([]),
}, (t) => ({
  pk: primaryKey({ columns: [t.chatId, t.address] }),
}))

/**
 * FIRST-PARTY. One Tender (SPEC-SUPPLY 5): a buyer's task sent to every compatible agent at once.
 * `shape` keeps the task's field names and non-identifying values (no address, ever), so unmet
 * demand can be counted by category and task shape (SPEC-SUPPLY 7).
 */
export const tender = pgTable('tender', {
  id: uuid('id').primaryKey().defaultRandom(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  category: text('category').notNull(),
  chainId: integer('chain_id').notNull(),
  taskHash: text('task_hash').notNull(),
  shape: jsonb('shape').$type<Record<string, unknown>>().notNull(),
  asked: integer('asked').notNull(),
  priced: integer('priced').notNull().default(0),
  declined: integer('declined').notNull().default(0),
  failed: integer('failed').notNull().default(0),
  durationMs: integer('duration_ms'),
  source: text('source').$type<'web' | 'api' | 'mcp'>().notNull().default('web'),
}, (t) => ({
  categoryCreatedIdx: index('tender_category_created_idx').on(t.category, t.createdAt.desc()),
}))

/** FIRST-PARTY. Each agent's answer to a Tender, priced or not, with the reason. */
export const tenderQuote = pgTable('tender_quote', {
  id: serial('id').primaryKey(),
  tenderId: uuid('tender_id').notNull(),
  agentId: text('agent_id').notNull(),
  serviceId: integer('service_id'),
  ok: boolean('ok').notNull(),
  outcome: text('outcome').$type<'priced' | 'declined' | 'failed' | 'timeout'>().notNull(),
  detail: text('detail'),
  quoteId: integer('quote_id'),
  priceRaw: text('price_raw'),
  tokenSymbol: text('token_symbol'),
  signed: boolean('signed'),
  latencyMs: integer('latency_ms'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  tenderIdx: index('tender_quote_tender_idx').on(t.tenderId),
}))

/**
 * FIRST-PARTY. Acted-on outcomes (SPEC-ACT 4): a buyer signed an action Marque rebuilt from an agent's
 * decision. `before` is read when the plan is made, `after` at the confirmed block plus 2; both are chain
 * reads, the delta is computed, never estimated. Append-only and never deleted (invariant 12).
 */
export const outcome = pgTable('outcome', {
  id: serial('id').primaryKey(),
  chainId: integer('chain_id').notNull(),
  jobKey: text('job_key').notNull(),
  agentKey: text('agent_key').notNull(),
  userAddress: text('user_address').notNull(),
  category: text('category').notNull(),
  action: text('action').$type<'repay' | 'supply'>().notNull(),
  planJson: jsonb('plan_json').$type<Record<string, unknown>>().notNull(),
  simulatedAfterJson: jsonb('simulated_after_json').$type<Record<string, unknown>>().notNull(),
  txHashes: jsonb('tx_hashes').$type<string[]>().notNull(),
  confirmedBlock: text('confirmed_block').notNull(),
  beforeJson: jsonb('before_json').$type<Record<string, unknown>>().notNull(),
  afterJson: jsonb('after_json').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  agentIdx: index('outcome_agent_idx').on(t.agentKey, t.createdAt.desc()),
  jobIdx: index('outcome_job_idx').on(t.jobKey),
  txUq: uniqueIndex('outcome_tx_uq').on(t.chainId, t.confirmedBlock, t.userAddress, t.action),
}))


// ---------------------------------------------------------------------------------------------------------------
// Charters, kind 1: Loan Guard (AGENTS.md section 14). Migration 0032. Amounts and health values are integers as the
// chain holds them (health with 18 decimals), stored as numeric strings so nothing is rounded.

/** DERIVED. One row per guard a CharterFactory created, rebuilt from GuardCreated, Acted and Ended. */
export const charterGuard = pgTable('charter_guard', {
  chainId: integer('chain_id').notNull(),
  address: text('address').notNull(),
  owner: text('owner').notNull(),
  vDebt: text('v_debt').notNull(),
  token: text('token').notNull(),
  trigger: numeric('trigger', { precision: 78, scale: 0 }).notNull(),
  target: numeric('target', { precision: 78, scale: 0 }).notNull(),
  budget: numeric('budget', { precision: 78, scale: 0 }).notNull(),
  tip: numeric('tip', { precision: 78, scale: 0 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdBlock: bigint('created_block', { mode: 'bigint' }).notNull(),
  createdTx: text('created_tx').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  spent: numeric('spent', { precision: 78, scale: 0 }).notNull().default('0'),
  acts: integer('acts').notNull().default(0),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  endedTx: text('ended_tx'),
  /** 15 or more blocks deep. */
  final: boolean('final').notNull().default(false),
}, (t) => ({
  pk: primaryKey({ name: 'charter_guard_pk', columns: [t.chainId, t.address] }),
  byOwner: index('charter_guard_owner_idx').on(t.chainId, t.owner),
}))

/** DERIVED. Every GuardCreated, Acted, Ended and Swept log, one row each. */
export const charterGuardEvent = pgTable('charter_guard_event', {
  chainId: integer('chain_id').notNull(),
  address: text('address').notNull(),
  kind: text('kind').notNull(),
  blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
  blockHash: text('block_hash').notNull(),
  txHash: text('tx_hash').notNull(),
  logIndex: integer('log_index').notNull(),
  caller: text('caller'),
  data: jsonb('data').notNull(),
  blockTime: timestamp('block_time', { withTimezone: true }),
  final: boolean('final').notNull().default(false),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  uq: unique('charter_guard_event_uq').on(t.chainId, t.txHash, t.logIndex),
  byGuard: index('charter_guard_event_guard_idx').on(t.chainId, t.address, t.blockNumber),
}))

/** FIRST-PARTY. What preview() said, sampled; the health history on a charter page. Never deleted. */
export const charterGuardSample = pgTable('charter_guard_sample', {
  chainId: integer('chain_id').notNull(),
  address: text('address').notNull(),
  blockNumber: bigint('block_number', { mode: 'bigint' }).notNull(),
  state: smallint('state').notNull(),
  health: numeric('health', { precision: 78, scale: 0 }),
  debt: numeric('debt', { precision: 78, scale: 0 }),
  available: numeric('available', { precision: 78, scale: 0 }),
  wouldRepay: numeric('would_repay', { precision: 78, scale: 0 }),
  readAt: timestamp('read_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => ({
  byGuard: index('charter_guard_sample_idx').on(t.chainId, t.address, t.readAt),
}))

/** FIRST-PARTY. Every act() a Marque watcher prepared, written before it is sent. Never deleted. */
export const charterAttempt = pgTable('charter_attempt', {
  id: uuid('id').primaryKey().defaultRandom(),
  chainId: integer('chain_id').notNull(),
  address: text('address').notNull(),
  /** 'altana' (Keel through its session) or 'backup' (direct). */
  path: text('path').notNull(),
  /** prepared, sent, pending, confirmed, reverted, failed, superseded */
  status: text('status').notNull(),
  callsId: text('calls_id'),
  txHash: text('tx_hash'),
  error: text('error'),
  preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  leaseUntil: timestamp('lease_until', { withTimezone: true }).notNull(),
})

/** DERIVED plus our bookkeeping. Keel's Altana session for one guard: public data only, never a key. */
export const charterWatchKey = pgTable('charter_watch_key', {
  chainId: integer('chain_id').notNull(),
  guard: text('guard').notNull(),
  walletAddress: text('wallet_address').notNull(),
  sessionPublicKey: text('session_public_key'),
  keyId: text('key_id'),
  /** serializeSession() output: the public half of the session. */
  session: jsonb('session'),
  expiry: timestamp('expiry', { withTimezone: true }).notNull(),
  grantTx: text('grant_tx'),
  revokeTx: text('revoke_tx'),
  registered: boolean('registered').notNull().default(false),
  /** granting, registered, failed, revoking, revoked */
  status: text('status').notNull(),
  error: text('error'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
}, (t) => ({
  pk: primaryKey({ name: 'charter_watch_key_pk', columns: [t.chainId, t.guard] }),
}))
