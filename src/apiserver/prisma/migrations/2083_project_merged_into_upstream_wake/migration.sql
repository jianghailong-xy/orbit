-- A project's merge into its upstream (a promotion that reached MERGED) is its own coordinator
-- notification.
--
-- Nothing in the wake vocabulary said so. A merge only woke the coordinator when it was the last
-- missing input of `PROJECT_ACCEPTANCE_LANDED`; a merge that left any criterion unlanded woke nobody
-- (project 356pdN9lE8BrVO0QzL5lK, 2026-12-01: four hours until the owner asked). The new event is
-- keyed by the promotion, so each merge is one message. Existing rows are untouched; this only widens
-- the closed event vocabulary.

ALTER TABLE "project_coordinator_wake"
  DROP CONSTRAINT "project_coordinator_wake_event_chk",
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
