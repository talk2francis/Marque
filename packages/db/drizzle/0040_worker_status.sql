SET LOCAL lock_timeout = '500ms';
--> statement-breakpoint
SET LOCAL statement_timeout = '4s';
--> statement-breakpoint
-- Additive: a new table only. The latest status of a worker that may run on another server.
CREATE TABLE IF NOT EXISTS "worker_status" (
  "worker" text PRIMARY KEY NOT NULL,
  "status" jsonb NOT NULL,
  "at" timestamp with time zone NOT NULL
);
