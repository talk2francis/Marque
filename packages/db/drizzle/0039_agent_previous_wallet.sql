SET LOCAL lock_timeout = '500ms';
--> statement-breakpoint
SET LOCAL statement_timeout = '4s';
--> statement-breakpoint
-- Additive: a new table only. A wallet an identity was paid through before it moved to a new one.
CREATE TABLE IF NOT EXISTS "agent_previous_wallet" (
  "chain_id" integer NOT NULL,
  "wallet" text NOT NULL,
  "agent_id" text NOT NULL,
  "until_block" bigint NOT NULL,
  "tx_hash" text NOT NULL,
  "recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "agent_previous_wallet_chain_id_wallet_pk" PRIMARY KEY("chain_id","wallet"),
  CONSTRAINT "agent_previous_wallet_lowercase" CHECK ("wallet" ~ '^0x[0-9a-f]{40}$')
);
