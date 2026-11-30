-- Scheduled tasks have no run limit (docs/scheduled-tasks-design.md §4, §7.2): a run is never stopped for time, and
-- the envelope is the workspace, the access level and runs per week (and a WHEN rule's probe command).
--
-- The two columns stay for one release: an apiserver of the release before still reads and writes them while the
-- new one takes over. This gives the one without a default a default, so the new apiserver can leave both out;
-- a later migration drops them and their checks.
--
-- What is stored about the limit goes:
--   * `runLimitMinutes`, and `envelope.runLimitMinutes`, from each revision's before and after, so an Undo compares
--     only the fields that still exist;
--   * the same from each change request's proposal and its two envelopes, and RUN_LIMIT from its widens;
--   * a PENDING request that widened only the run limit asks for nothing now: SUPERSEDED, and its Waiting on you
--     item withdrawn.
-- Runs that failed RUN_LIMIT keep that reason: they did.
--
-- Every statement can run twice.

ALTER TABLE "schedule" ALTER COLUMN "envelope_run_limit_minutes" SET DEFAULT 30;

UPDATE "schedule_revision"
SET "fields" = jsonb_build_object(
  'before', CASE WHEN jsonb_typeof("fields"->'before') = 'object'
    THEN ("fields"->'before') - 'runLimitMinutes'
      || CASE WHEN jsonb_typeof("fields"->'before'->'envelope') = 'object'
           THEN jsonb_build_object('envelope', ("fields"->'before'->'envelope') - 'runLimitMinutes') ELSE '{}'::jsonb END
    ELSE "fields"->'before' END,
  'after', CASE WHEN jsonb_typeof("fields"->'after') = 'object'
    THEN ("fields"->'after') - 'runLimitMinutes'
      || CASE WHEN jsonb_typeof("fields"->'after'->'envelope') = 'object'
           THEN jsonb_build_object('envelope', ("fields"->'after'->'envelope') - 'runLimitMinutes') ELSE '{}'::jsonb END
    ELSE "fields"->'after' END
)
WHERE "fields" @? '$.*.runLimitMinutes' OR "fields" @? '$.*.envelope.runLimitMinutes';

UPDATE "owner_request" o
SET "state" = 'WITHDRAWN', "resolved_at" = CURRENT_TIMESTAMP,
    "resolution_note" = 'Scheduled tasks no longer have a run limit, so there is nothing to allow.'
FROM "schedule_change_request" r
WHERE o."schedule_change_request_id" = r."id"
  AND o."kind" = 'SCHEDULE_WIDEN' AND o."state" = 'PENDING'
  AND r."state" = 'PENDING' AND r."widens" = ARRAY['RUN_LIMIT']::TEXT[];

UPDATE "schedule_change_request"
SET "state" = 'SUPERSEDED'
WHERE "state" = 'PENDING' AND "widens" = ARRAY['RUN_LIMIT']::TEXT[];

UPDATE "schedule_change_request"
SET "proposed" = "proposed" - 'runLimitMinutes',
    "envelope_before" = CASE WHEN jsonb_typeof("envelope_before") = 'object'
      THEN "envelope_before" - 'runLimitMinutes' ELSE "envelope_before" END,
    "envelope_asked" = "envelope_asked" - 'runLimitMinutes',
    "widens" = array_remove("widens", 'RUN_LIMIT')
WHERE "proposed" ? 'runLimitMinutes'
   OR "envelope_before" ? 'runLimitMinutes'
   OR "envelope_asked" ? 'runLimitMinutes'
   OR 'RUN_LIMIT' = ANY("widens");
