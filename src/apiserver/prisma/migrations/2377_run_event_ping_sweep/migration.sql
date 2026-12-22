-- 2377 — where the sweep of run_event's stored progress pings has got to.
--
-- Progress pings have not been stored since 2026-09-18; the ones stored before then are deleted by a background sweep
-- in the apiserver (realtime/run-event-ping-sweep.ts), which walks run_event's heap once, a range of pages at a time.
--
--   run_event_ping_sweep   at most one row (id = 1), written when the sweep first starts. `next_page` is the first heap
--                          page it has not covered, and moves in the transaction that deletes the pages before it.
--                          `end_page` is how many pages the heap had when the sweep started: pages added later hold no
--                          ping. `completed_at` is set once, when `next_page` reaches `end_page`, and nothing is scanned
--                          after that.
--
-- Only this table is created. Nothing here reads, writes, indexes or locks run_event or any other table.

CREATE TABLE "run_event_ping_sweep" (
  "id"           SMALLINT NOT NULL DEFAULT 1,
  "next_page"    BIGINT NOT NULL DEFAULT 0,
  "end_page"     BIGINT NOT NULL,
  "rows_deleted" BIGINT NOT NULL DEFAULT 0,
  "wal_bytes"    BIGINT NOT NULL DEFAULT 0,
  "started_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMPTZ(3),
  CONSTRAINT "run_event_ping_sweep_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "run_event_ping_sweep_one_row_chk" CHECK ("id" = 1)
);
