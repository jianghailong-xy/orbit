-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2356: an invitation to a team, and the email that carries it (docs/team-design.md §4, §9 phase 3).
--
-- WHAT IT ADDS
-- ------------
--   account_invite   one row per invitation: the address invited, the role offered, who invited, until when. The token
--                    in the emailed link is kept as its sha256 (`token_hash`, what an accept is looked up by) and
--                    encrypted with PROVIDER_SECRET_KEY (`token_enc`, what the outbox worker writes the link from).
--                    An invitation is open until it is accepted, revoked or past `expires_at`;
--                    `account_invite_open_key` keeps one unanswered invitation per team and address.
--   email_outbox     a third kind, ACCOUNT_INVITE. Its person may have no account yet, so `user_id` is null for it and
--                    `invite_id` names the invitation. The unique key gains `invite_id`; for the other two kinds it is
--                    null and nulls compare equal (0618), so theirs is unchanged.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema and never writes the new kind. Its outbox worker, claiming a queued
-- ACCOUNT_INVITE row while both releases run, fails on the null account and rolls its claim back: the row stays PENDING
-- and this release's worker sends it. After a rollback there is none, and such a row would hold back every later email:
--   UPDATE email_outbox SET status = 'SKIPPED' WHERE kind = 'ACCOUNT_INVITE' AND status = 'PENDING';
--
-- LOCKS
-- -----
-- The foreign keys take SHARE ROW EXCLUSIVE on "user" (rank 10, common/lock-order.ts) and "account" (12), asked for in
-- that order, 2 s at a time, 1 s apart, up to 45 tries (as 2343). Then email_outbox, a small table, for catalog changes
-- and one index. No row is rewritten. prisma migrate deploy sends the file whole, as one transaction.
--
-- NUMBERING
-- ---------
-- 2356: on 2026-12-22 the highest number on any branch or local worktree was 2355.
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

CREATE TABLE "account_invite" (
  "id"             UUID           NOT NULL,
  "account_id"     UUID           NOT NULL,
  "email"          TEXT           NOT NULL,
  "role"           "account_role" NOT NULL,
  "token_hash"     TEXT           NOT NULL,
  "token_enc"      TEXT           NOT NULL,
  "invited_by_id"  UUID,
  "created_at"     TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at"     TIMESTAMPTZ(3) NOT NULL,
  "accepted_at"    TIMESTAMPTZ(3),
  "accepted_by_id" UUID,
  "revoked_at"     TIMESTAMPTZ(3),
  CONSTRAINT "account_invite_pkey" PRIMARY KEY ("id"),
  -- Compared with a person's address in lower case, so it is kept that way.
  CONSTRAINT "account_invite_email_chk" CHECK ("email" = lower("email") AND "email" <> ''),
  CONSTRAINT "account_invite_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_invite_invited_by_id_fkey" FOREIGN KEY ("invited_by_id") REFERENCES "user" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "account_invite_accepted_by_id_fkey" FOREIGN KEY ("accepted_by_id") REFERENCES "user" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "account_invite_token_hash_key" ON "account_invite" ("token_hash");
CREATE UNIQUE INDEX "account_invite_open_key" ON "account_invite" ("account_id", "email")
  WHERE "accepted_at" IS NULL AND "revoked_at" IS NULL;
CREATE INDEX "account_invite_account_id_idx" ON "account_invite" ("account_id");
CREATE INDEX "account_invite_invited_by_id_created_at_idx" ON "account_invite" ("invited_by_id", "created_at");
CREATE INDEX "account_invite_accepted_by_id_idx" ON "account_invite" ("accepted_by_id");

ALTER TABLE "email_outbox" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "email_outbox" ADD COLUMN "invite_id" UUID,
  ADD CONSTRAINT "email_outbox_invite_id_fkey" FOREIGN KEY ("invite_id") REFERENCES "account_invite" ("id")
    ON DELETE CASCADE ON UPDATE NO ACTION;
CREATE INDEX "email_outbox_invite_id_idx" ON "email_outbox" ("invite_id");

CREATE UNIQUE INDEX "email_outbox_kind_user_session_invite_key"
  ON "email_outbox" ("kind", "user_id", "session_id", "invite_id") NULLS NOT DISTINCT;
DROP INDEX "email_outbox_kind_user_session_key";

ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_chk";
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_session_id_chk";
ALTER TABLE "email_outbox"
  ADD CONSTRAINT "email_outbox_kind_chk" CHECK ("kind" IN ('WELCOME', 'SESSION_INVITE', 'ACCOUNT_INVITE')),
  ADD CONSTRAINT "email_outbox_session_id_chk" CHECK (("session_id" IS NOT NULL) = ("kind" = 'SESSION_INVITE')),
  ADD CONSTRAINT "email_outbox_invite_id_chk"
    CHECK (("invite_id" IS NOT NULL) = ("kind" = 'ACCOUNT_INVITE') AND ("user_id" IS NULL) = ("kind" = 'ACCOUNT_INVITE'));
