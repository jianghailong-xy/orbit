-- 2522: Hold main (docs/landing-hold-design.md, docs/design/parallel-landing-queue.md §3.12). One landing may hold its
-- target branch while it is checked. This is the hold itself; nothing waits on one yet.
--
--   `landing_hold` — one hold, from the request to its end. It belongs to a landing candidate and its catch-ups:
--   `root_candidate_id` is the first of the chain and never changes, `candidate_id` the one that is live now.
--
--     landing_hold_active_key  at most one hold TAKING, HELD or DRAINING per account, repository and target branch.
--     landing_hold_chain_key   a chain has at most one request or running hold. One that ended does not count.
--
-- The project is the one foreign key. Candidates, sessions and people are history here, so deleting one keeps the hold.
-- `turn_*`, `figures` and `delayed` are written by later work: the line of waiting merges and the figures of a hold.
--
-- LOCKS
-- =====
-- The table is new. SHARE ROW EXCLUSIVE on `project` for its foreign key, which project writers wait for, taken in short
-- tries as 2490 takes its own: 2 s each, 1 s apart, at most 45. The check of the key reads an empty table. It can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table nothing older reads or writes. No row is written.
-- 2522: every branch together held numbers up to 2521 when this was numbered (2026-12-30).

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "landing_hold" (
        "id"                      UUID NOT NULL,
        "owner_id"                UUID NOT NULL,
        "repo_key"                TEXT NOT NULL,
        "branch_ref"              TEXT NOT NULL,
        "project_id"              UUID NOT NULL,
        "root_candidate_id"       UUID NOT NULL,
        "candidate_id"            UUID NOT NULL,
        "state"                   TEXT NOT NULL,
        "outcome"                 TEXT,
        "reason"                  TEXT,
        "requested_at"            TIMESTAMPTZ(3) NOT NULL,
        "requested_by_session_id" UUID,
        "requested_by_id"         UUID,
        "request_facts"           JSONB NOT NULL DEFAULT '{}',
        "approved_at"             TIMESTAMPTZ(3),
        "approved_by_id"          UUID,
        "limit_minutes"           INTEGER,
        "taking_at"               TIMESTAMPTZ(3),
        "held_at"                 TIMESTAMPTZ(3),
        "expires_at"              TIMESTAMPTZ(3),
        "extension_count"         INTEGER NOT NULL DEFAULT 0,
        "extended_minutes"        INTEGER NOT NULL DEFAULT 0,
        "reminded_at"             TIMESTAMPTZ(3),
        "awaiting_owner_since"    TIMESTAMPTZ(3),
        "ended_at"                TIMESTAMPTZ(3),
        "freed_at"                TIMESTAMPTZ(3),
        "turn_kind"               TEXT,
        "turn_id"                 UUID,
        "turn_at"                 TIMESTAMPTZ(3),
        "figures"                 JSONB NOT NULL DEFAULT '{}',
        "delayed"                 JSONB NOT NULL DEFAULT '[]',
        CONSTRAINT "landing_hold_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "landing_hold_state_chk" CHECK ("state" IN ('REQUESTED', 'TAKING', 'HELD', 'DRAINING', 'FREE', 'CLOSED')),
        CONSTRAINT "landing_hold_outcome_chk" CHECK ("outcome" IN
          ('LANDED', 'FAILED', 'CANCELLED', 'EXPIRED', 'RELEASED', 'PULL_REQUEST')),
        CONSTRAINT "landing_hold_reason_chk" CHECK ("reason" IN
          ('CONFLICT', 'OWNER_NO_ANSWER', 'SWITCHED_OFF', 'DECLINED', 'OUTDATED')),
        CONSTRAINT "landing_hold_ended_chk" CHECK (("state" IN ('DRAINING', 'FREE')) = ("outcome" IS NOT NULL)),
        CONSTRAINT "landing_hold_taken_chk" CHECK ("state" IN ('REQUESTED', 'CLOSED')
          OR ("approved_at" IS NOT NULL AND "taking_at" IS NOT NULL AND "limit_minutes" > 0)),
        CONSTRAINT "landing_hold_held_chk" CHECK ("state" <> 'HELD' OR ("held_at" IS NOT NULL AND "expires_at" IS NOT NULL)),
        CONSTRAINT "landing_hold_turn_kind_chk" CHECK ("turn_kind" IN
          ('SESSION_MERGE', 'PROJECT_LANDING', 'PULL_REQUEST', 'LAND_PROMOTION', 'PUSH')),
        CONSTRAINT "landing_hold_turn_chk" CHECK (num_nulls("turn_kind", "turn_id", "turn_at") IN (0, 3)),
        CONSTRAINT "landing_hold_project_fk" FOREIGN KEY ("project_id", "owner_id")
          REFERENCES "project"("id", "owner_id") ON DELETE CASCADE
      );
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2522: "project" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2522_landing_hold) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "landing_hold_active_key"
  ON "landing_hold" ("owner_id", "repo_key", "branch_ref")
  WHERE "state" IN ('TAKING', 'HELD', 'DRAINING');
CREATE UNIQUE INDEX IF NOT EXISTS "landing_hold_chain_key"
  ON "landing_hold" ("root_candidate_id")
  WHERE "state" IN ('REQUESTED', 'TAKING', 'HELD');
-- What every write that ends or replaces a candidate asks: is it holding, or asking to?
CREATE INDEX IF NOT EXISTS "landing_hold_candidate_idx"
  ON "landing_hold" ("candidate_id")
  WHERE "state" IN ('REQUESTED', 'TAKING', 'HELD');
CREATE INDEX IF NOT EXISTS "landing_hold_project_idx" ON "landing_hold" ("project_id", "requested_at");
