-- Resolve, once, the SOURCE_UNRESOLVED blockers refused starts left open.
--
-- A refused start is the coordinator's to handle: it is recorded on the task and delivered to the
-- project's coordinator, and it no longer opens a blocker on the project page. This ships with the
-- code that stops raising the kind, and nothing ever ended one of these rows, so without this pass
-- each keeps its project under Needs you for good. The refusals themselves stay on their tasks.
--
-- Only open rows are matched: a resolved episode is final (project_blocker_resolution_final).
-- Running it again changes nothing.
UPDATE "project_blocker"
   SET "resolved_at" = now(),
       "resolved_by" = 'AUTO',
       "resolution_note" = 'refused starts are now handled by the project coordinator',
       "updated_at" = now()
 WHERE "kind" = 'SOURCE_UNRESOLVED'
   AND "resolved_at" IS NULL;
