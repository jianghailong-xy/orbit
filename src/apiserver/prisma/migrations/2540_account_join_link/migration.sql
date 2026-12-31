-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2540: a team's link, the people who ask to join by it, and the email that answers them
--       (docs/team-onboarding-design.md §4 to §6).
--
-- WHAT IT ADDS
-- ------------
--   account_join_link     the link an owner or admin shares: its token's sha256 (`token_hash`, what an opened link is
--                         looked up by) and the token encrypted with PROVIDER_SECRET_KEY (`token_enc`, what it is shown
--                         again from). `account_join_link_live_key` keeps one per team that is not revoked.
--   account_join_request  who asked, by which link, and what came of it. `account_join_request_pending_key` keeps one
--                         unanswered request per person and team.
--   email_outbox          a fourth kind, JOIN_ANSWER, with `join_request_id` naming the request. The unique key gains
--                         that column; for the other kinds it is null and nulls compare equal (0618), so theirs is
--                         unchanged. Every row there is satisfies the new checks, and so does every row the release
--                         before writes.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema and never writes the new kind, but its outbox worker takes a kind it
-- does not know for a welcome email. After a rollback, stop the ones still queued:
--   UPDATE email_outbox SET status = 'SKIPPED' WHERE kind = 'JOIN_ANSWER' AND status = 'PENDING';
--
-- LOCKS
-- -----
-- As 2356: the foreign keys take SHARE ROW EXCLUSIVE on "user" (rank 10, common/lock-order.ts) and "account" (12), asked
-- for in that order, 2 s at a time, 1 s apart, up to 45 tries. Then email_outbox, a small table, for catalog changes and
-- two indexes. No row is rewritten. prisma migrate deploy sends the file whole, as one transaction.
--
-- NUMBERING
-- ---------
-- 2540: on 2026-12-31 the highest number on any branch or local worktree was 2535.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "user", "account" IN SHARE ROW EXCLUSIVE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END
$$;

CREATE TABLE "account_join_link" (
  "id"            UUID           NOT NULL,
  "account_id"    UUID           NOT NULL,
  "token_hash"    TEXT           NOT NULL,
  "token_enc"     TEXT           NOT NULL,
  "created_by_id" UUID,
  "created_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at"    TIMESTAMPTZ(3),
  CONSTRAINT "account_join_link_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "account_join_link_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_join_link_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "account_join_link_token_hash_key" ON "account_join_link" ("token_hash");
CREATE UNIQUE INDEX "account_join_link_live_key" ON "account_join_link" ("account_id") WHERE "revoked_at" IS NULL;
CREATE INDEX "account_join_link_account_id_idx" ON "account_join_link" ("account_id");
CREATE INDEX "account_join_link_created_by_id_idx" ON "account_join_link" ("created_by_id");

CREATE TABLE "account_join_request" (
  "id"            UUID           NOT NULL,
  "account_id"    UUID           NOT NULL,
  "link_id"       UUID           NOT NULL,
  "user_id"       UUID           NOT NULL,
  "state"         TEXT           NOT NULL DEFAULT 'PENDING',
  "created_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decided_at"    TIMESTAMPTZ(3),
  "decided_by_id" UUID,
  CONSTRAINT "account_join_request_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "account_join_request_state_chk" CHECK ("state" IN ('PENDING', 'APPROVED', 'DECLINED', 'WITHDRAWN')),
  CONSTRAINT "account_join_request_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_join_request_link_id_fkey" FOREIGN KEY ("link_id") REFERENCES "account_join_link" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_join_request_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_join_request_decided_by_id_fkey" FOREIGN KEY ("decided_by_id") REFERENCES "user" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "account_join_request_pending_key" ON "account_join_request" ("account_id", "user_id")
  WHERE "state" = 'PENDING';
CREATE INDEX "account_join_request_account_id_state_idx" ON "account_join_request" ("account_id", "state");
CREATE INDEX "account_join_request_link_id_created_at_idx" ON "account_join_request" ("link_id", "created_at");
CREATE INDEX "account_join_request_user_id_created_at_idx" ON "account_join_request" ("user_id", "created_at");
CREATE INDEX "account_join_request_decided_by_id_idx" ON "account_join_request" ("decided_by_id");

ALTER TABLE "email_outbox" ADD COLUMN "join_request_id" UUID,
  ADD CONSTRAINT "email_outbox_join_request_id_fkey" FOREIGN KEY ("join_request_id") REFERENCES "account_join_request" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION;
CREATE INDEX "email_outbox_join_request_id_idx" ON "email_outbox" ("join_request_id");

CREATE UNIQUE INDEX "email_outbox_kind_user_session_invite_join_key"
  ON "email_outbox" ("kind", "user_id", "session_id", "invite_id", "join_request_id") NULLS NOT DISTINCT;
DROP INDEX "email_outbox_kind_user_session_invite_key";

ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_chk";
ALTER TABLE "email_outbox"
  ADD CONSTRAINT "email_outbox_kind_chk" CHECK ("kind" IN ('WELCOME', 'SESSION_INVITE', 'ACCOUNT_INVITE', 'JOIN_ANSWER')),
  ADD CONSTRAINT "email_outbox_join_request_id_chk" CHECK (("join_request_id" IS NOT NULL) = ("kind" = 'JOIN_ANSWER'));
