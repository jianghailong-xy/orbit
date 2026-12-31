-- 2531: what is said about a hold (docs/design/parallel-landing-queue.md §3.12.6).
--
--   1. `landing_hold.result_notified_at` — when the person who approved a hold was told how it ended. Null until then,
--      so it is told once. The reminder before a hold's end has its own column since 2522 (`reminded_at`).
--   2. Widens `project_coordinator_wake_event_chk` (last restated by 2287) by 'LANDING_HOLD_SUGGESTED': a landing had to
--      start over a second time because its target branch moved, and its coordinator may ask for a hold. The whole list
--      is restated: one that leaves a spelling out revokes it.
--
-- LOCKS
-- =====
-- ACCESS EXCLUSIVE on `landing_hold` and `project_coordinator_wake`, each for one ALTER. A nullable column without a
-- default rewrites nothing. The CHECK reads the wakes once. Taken in short tries as 2522 takes its own: 2 s each, 1 s
-- apart, at most 45. It can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- No row is written. An older apiserver never reads the column and never writes the new event.
-- 2531: every branch together held numbers up to 2530 when this was numbered (2026-12-30).

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "landing_hold" ADD COLUMN IF NOT EXISTS "result_notified_at" TIMESTAMPTZ(3);
      ALTER TABLE "project_coordinator_wake"
        DROP CONSTRAINT IF EXISTS "project_coordinator_wake_event_chk",
        ADD CONSTRAINT "project_coordinator_wake_event_chk" CHECK ("event" IN (
          'ATTEMPT_ENDED_UNSETTLED',
          'ATTEMPT_BUDGET_SPENT',
          'PROJECT_TASKS_SETTLED',
          'PROJECT_ACCEPTANCE_LANDED',
          'CRITERION_READY',
          'CRITERION_UNLANDED',
          'PROJECT_BLOCKER_RAISED',
          'TASK_RUN_STOPPED',
          'PROJECT_MERGED_INTO_UPSTREAM',
          'LANDING_WORK_READY',
          'LANDING_CANDIDATE_DECLINED',
          'LANDING_HOLD_SUGGESTED',
          'COMPLETION_EVIDENCE_REVISED',
          'COMPLETION_ACK_STALE',
          'CRITERIA_DECISION_PENDING',
          'TASK_DISPATCH_REFUSED',
          'DEPENDENT_READY',
          'PROJECT_SETTLED_UNMERGED',
          'EXECUTABLE_RESULT_RECORDED',
          'VERIFICATION_VERDICT_RECORDED',
          'EVIDENCE_JUDGMENT_REQUESTED',
          'EVIDENCE_JUDGMENT_DECIDED',
          'EVIDENCE_JUDGMENT_REQUEST_SUPERSEDED',
          'HUMAN_SIGNOFF_REQUESTED',
          'HUMAN_SIGNOFF_DECIDED',
          'HUMAN_SIGNOFF_REQUEST_SUPERSEDED',
          'FAILURE_CONTINUATION_ACTIONABLE'
        ));
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2531: "landing_hold" or "project_coordinator_wake" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2531_landing_hold_words) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
