-- 2210 — every project is Automatic (docs/all-projects-automatic-design.md §3.2, project 358uXUgICoVSXbbVAoZrw
-- task T2a).
--
-- The owner removed the Automatic switch on 2026-12-04: a project that is Manual today becomes Automatic and keeps
-- running; only a project that is already paused stays paused (§0, D2, D8). Four statements:
--
--   1. ENDED COORDINATORS (D2). A formerly Manual, started project whose coordinator conversation is over would be
--      paused by the orphan sweep (`COORDINATOR_ENDED`) the moment evidence waits for that conversation, which is a
--      pause on the way in. So the sweep's own ledger row is written for it here, as
--      projects/project-orphan-sweep.service.ts#pauseForEndedCoordinator writes it: key
--      `COORDINATOR_ENDED:<sessionId>`, kind EVIDENCE, recipient OWNER, the conversation as `session_id`. The evidence
--      read then takes the project as "paused once and resumed" (projects/coordinator-evidence-queue.ts, `pausedOnce`):
--      it is not paused, and its evidence stays the owner's card until a coordinator is opened.
--      "Over" is `conversationIsOver` (projects/project-open-item.ts) spelled in SQL: the session has ended
--      (`sessionHasEnded`: an end requested, filed in Trash or Completed, released, or held with its turn ABANDONED
--      and an end reason recorded) and is not merely down (`conversationIsDown`: released by a failure — no end
--      reason, last turn FAILED — and still filed open).
--      Every started formerly Manual project gets it, paused or not: one paused by its owner would otherwise hold
--      its evidence for the ended conversation while it is paused, and be paused by the sweep once resumed.
--      `task_id` is history (0585: no foreign key) that nothing reads for this key; it names the project's task
--      that most likely has evidence waiting (open, EVIDENCE_JUDGMENT, with evidence, oldest evidence first), else
--      its oldest task, else the project itself when it has no task at all.
--      It runs first because it selects on `coordinator_enabled = false`.
--   2. BACKFILL. `coordinator_enabled` = true on every Manual project, with the `config_revision` bump every write of
--      an authorization field owes (a client holding the old revision gets one 409 and reloads). `started_at`,
--      `paused_at` and `paused_reason` are not touched. `zz_project_completion_contract_project` refreshes each
--      changed project's completion contract (reason PROJECT_FIELDS_CHANGED), which is true: the field changed.
--   3. DEFAULT true. Catalog only: a project an old replica creates during the rollout lands Automatic.
--   4. LEGACY PAUSES. `LEGACY_AUTOMATIC_OFF` becomes `OWNER`, same `paused_at`: the project stays paused and Resume
--      project lifts it. `project_paused_shape` is not narrowed here, because an old replica may still write the
--      legacy reason during the rollout; 2211 runs 2 and 4 again and narrows it.
--
-- LOCKS. Row locks on the Manual projects and the legacy-paused ones, one contract refresh each; one insert per
-- ended coordinator. No table rewrite.
--
-- TRANSACTION, RE-RUNNABILITY. No DO block; BEGIN/COMMIT (as 0334) so the ledger rows and the backfill they select
-- through commit together: a run that stopped between them would leave a project Automatic with no row and no way
-- for a re-run to find it. A second run writes nothing: 1 selects no Manual project and its key would conflict
-- anyway, 2 and 4 match no row, and 3 sets the default it already has.
--
-- NUMBERING. 2210: the highest on main was 2209 on 2026-12-05.

BEGIN;

INSERT INTO "project_orphan_notice" ("id", "project_id", "owner_id", "task_id", "orphan_key", "kind", "recipient",
                                     "session_id")
SELECT gen_random_uuid(), p."id", p."owner_id",
       COALESCE(
         (SELECT t."id"
            FROM "task" t
           WHERE t."project_id" = p."id"
           ORDER BY (t."status" IN ('OPEN', 'IN_PROGRESS')
                     AND t."completion_criterion" = 'EVIDENCE_JUDGMENT'
                     AND EXISTS (SELECT 1 FROM "task_completion_evidence" e WHERE e."task_id" = t."id")) DESC,
                    (SELECT min(e."submitted_at") FROM "task_completion_evidence" e WHERE e."task_id" = t."id")
                      ASC NULLS LAST,
                    t."created_at", t."id"
           LIMIT 1),
         p."id"),
       'COORDINATOR_ENDED:' || s."id", 'EVIDENCE', 'OWNER', s."id"
  FROM "project" p
  JOIN "session" s ON s."id" = p."coordinator_session_id"
 WHERE p."coordinator_enabled" = false
   AND p."started_at" IS NOT NULL
   -- sessionHasEnded
   AND (s."cancel_requested_at" IS NOT NULL
        OR s."deleted_at" IS NOT NULL
        OR s."completed_at" IS NOT NULL
        OR s."archived_at" IS NOT NULL
        OR s."finished_at" IS NOT NULL
        OR (s."turn_state" = 'ABANDONED' AND COALESCE(s."end_reason", '') <> ''))
   -- and not conversationIsDown
   AND NOT (s."finished_at" IS NOT NULL
            AND s."end_reason" IS NULL
            AND s."last_turn_outcome" IS NOT DISTINCT FROM 'FAILED'
            AND s."deleted_at" IS NULL
            AND s."completed_at" IS NULL
            AND s."archived_at" IS NULL)
ON CONFLICT ("project_id", "orphan_key") DO NOTHING;

UPDATE "project"
   SET "coordinator_enabled" = true,
       "config_revision" = "config_revision" + 1
 WHERE "coordinator_enabled" = false;

ALTER TABLE "project" ALTER COLUMN "coordinator_enabled" SET DEFAULT true;

UPDATE "project"
   SET "paused_reason" = 'OWNER'
 WHERE "paused_reason" = 'LEGACY_AUTOMATIC_OFF';

COMMIT;
