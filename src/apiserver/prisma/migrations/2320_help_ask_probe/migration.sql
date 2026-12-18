-- 2320 — the guide's machine checks (docs/guide-in-ask-design.md §4.4, board docs/mocks/guide-in-ask 02 ③): a few
-- named, read-only checks a machine collects for an Ask, shown to the person, and sent to the guide's model only when
-- they agree (help/help-ask-probes.ts).
--
-- WHAT IT ADDS
-- ============
--   `help_ask_probe` — one collection: the Ask it is for (`ask_id`), whose it is (`owner_id`), the machine asked
--   (`runner_id`, history with no foreign key, and `machine`, its name when asked), the checks asked for (`probes`, a
--   JSON array of `{ name, engine?, workspaceId?, label }` whose names are the fixed list of @orbit/shared
--   GUIDE_PROBES), and where it stands (`state`):
--     PENDING     asked, waiting for the machine's next heartbeat;
--     COLLECTING  handed to the machine on one heartbeat, once;
--     COLLECTED   the machine answered: `result` holds its redacted outputs, and the person can read them. Nothing
--                 has reached a model;
--     SENT        the person sent it to the guide: only now is `result` put in a prompt;
--     DISCARDED   the person dropped it, or a newer collection on the same machine replaced it: `result` is NULL.
--   `help_ask_probe_result_chk` holds `result` to the two states that may have one, so a discarded collection keeps
--   no output. `help_ask_probe_runner_open_key` holds a machine to one collection it has yet to answer, which is the
--   one slot the heartbeat hands over.
--
--   The person deleted, or the Ask deleted, takes its collections along.
--
-- LOCKS
-- =====
-- The foreign keys take SHARE ROW EXCLUSIVE on `user` and `help_ask_conversation` for a moment, taken in short tries
-- as 1668 takes its own: 2 s each, 1 s apart, at most 45. The table is new and empty. Every statement can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table nothing older reads or writes.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "help_ask_probe" (
        "id"           UUID NOT NULL,
        "owner_id"     UUID NOT NULL,
        "ask_id"       UUID NOT NULL,
        "runner_id"    UUID NOT NULL,
        "machine"      TEXT NOT NULL,
        "probes"       JSONB NOT NULL,
        "state"        TEXT NOT NULL DEFAULT 'PENDING',
        "result"       JSONB,
        "created_at"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "collected_at" TIMESTAMP(3),
        "decided_at"   TIMESTAMP(3),
        CONSTRAINT "help_ask_probe_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "help_ask_probe_state_chk"
          CHECK ("state" IN ('PENDING', 'COLLECTING', 'COLLECTED', 'SENT', 'DISCARDED')),
        CONSTRAINT "help_ask_probe_probes_chk" CHECK (jsonb_typeof("probes") = 'array'),
        CONSTRAINT "help_ask_probe_result_chk"
          CHECK (("state" IN ('COLLECTED', 'SENT')) = ("result" IS NOT NULL)),
        CONSTRAINT "help_ask_probe_owner_id_fkey" FOREIGN KEY ("owner_id")
          REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "help_ask_probe_ask_id_fkey" FOREIGN KEY ("ask_id")
          REFERENCES "help_ask_conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "help_ask_probe_ask_id_created_at_idx"
        ON "help_ask_probe"("ask_id", "created_at");
      CREATE UNIQUE INDEX IF NOT EXISTS "help_ask_probe_runner_open_key"
        ON "help_ask_probe"("runner_id") WHERE "state" IN ('PENDING', 'COLLECTING');
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2320: "user" or "help_ask_conversation" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2320_help_ask_probe) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
