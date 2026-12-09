-- 2225 — drop `project.coordinator_enabled` (docs/all-projects-automatic-design.md §3.3, project 358uXUgICoVSXbbVAoZrw
-- task T9). The design calls it 2211; 2211 to 2224 were taken on main by the time it shipped.
--
-- Every project has been Automatic since 2210, and the release carrying the code that no longer reads the column is
-- on every deployment (v0.1.261-beta.167). An apiserver replica still on an older build selects the column in every
-- project read, which is why it outlived the code by one release; nothing reads it now.
--
-- ORDER. Each step has a reason to be where it is:
--
--   1. MOP-UP: 2210's statements 2 and 4 again, for rows an older replica wrote during that rollout: a project
--      switched off (`coordinator_enabled = false`, with the `config_revision` bump every write of an authorization
--      field owes) and a `LEGACY_AUTOMATIC_OFF` pause (now `OWNER`, same `paused_at`). They come before step 4,
--      whose CHECK refuses the legacy reason, and before step 5, which would take an off with it unnoticed.
--   2. FUNCTION BODIES. Three functions name the column, as the catalog says on a database migrated to 2224
--      (`prosrc LIKE '%coordinator_enabled%'`):
--        * `project_completion_contract_snapshot`: the key `coordinatorEnabled` leaves the permission material and
--          the permission boundary. The body is `pg_get_functiondef` on a database migrated to 2224, which is 0292's
--          text unchanged; nothing else in it moves.
--        * `project_event_runner_projects`, `project_event_workspace_projects` (0118): each ends in
--          `WHERE p."coordinator_enabled" = true`, which every row has met since 2210, so the predicate goes and the
--          rest stays. Nothing calls them today; they are rewritten rather than left to fail on a call.
--      A plpgsql or SQL body is resolved when it runs, not when the column goes, so a body left behind would fail on
--      a user's request instead of here.
--   3. TRIGGER. `zz_project_completion_contract_project` names the column in its `UPDATE OF` list, which makes
--      `DROP COLUMN` fail with 2BP01; it is dropped and created again with the same list minus the column
--      (DROP + CREATE: a trigger's event list cannot be altered). Its function only refreshes the contract.
--   4. CHECK. `project_paused_shape` as 2195 left it, without `LEGACY_AUTOMATIC_OFF`.
--   5. DROP COLUMN. Its default (pg_attrdef) goes with it. No CASCADE: a dependency nobody saw should stop the
--      migration, not be taken along.
--   6. CONTRACTS. The permission digest and the contract digest move for every project, because a key left their
--      material. Every completion contract is refreshed here, with this migration's own reason
--      AUTOMATIC_SWITCH_REMOVED, as 0292 did with AUTOMATION_POLICY_REMOVED; otherwise the next unrelated write would
--      refresh it and record PROJECT_FIELDS_CHANGED for fields that did not change. Lock order project →
--      project_completion_contract, the same as every other caller of project_refresh_completion_contract; that
--      table has no trigger.
--   7. GATE, last: 0292's five catalog queries for the column (function bodies, constraint definitions, index
--      definitions, views, trigger definitions), then the column is gone, the trigger is there without it, the CHECK
--      refuses the legacy reason, and every contract row carries AUTOMATIC_SWITCH_REMOVED.
--
-- TRANSACTION. The DO block makes Prisma send the file whole, as one transaction (as 0292): a gate that refuses rolls
-- every step back, and its RAISE is the error the migration runner prints.
--
-- LOCKS. ACCESS EXCLUSIVE on "project" from the first ALTER/DROP TRIGGER to COMMIT (catalog changes; no table
-- rewrite: DROP COLUMN only marks the attribute dropped), plus one row lock per project and per contract row.
--
-- RE-RUNNABILITY. Prisma applies it once. Run again by hand it would stop at step 1, which names the column; the
-- second `prisma migrate deploy` applies nothing.

-- ── 1. mop-up ────────────────────────────────────────────────────────────────────────────────────────────────────────
UPDATE "project"
   SET "coordinator_enabled" = true,
       "config_revision" = "config_revision" + 1
 WHERE "coordinator_enabled" = false;

UPDATE "project"
   SET "paused_reason" = 'OWNER'
 WHERE "paused_reason" = 'LEGACY_AUTOMATIC_OFF';

-- ── 2. function bodies ──────────────────────────────────────────────────────────────────────────────────────────────
-- The body after 0292 with `coordinatorEnabled` removed from permission_material and permission_boundary. Every other
-- key, name and ordering is as it was, because this material is the input of the digests.
CREATE OR REPLACE FUNCTION project_completion_contract_snapshot(p_project UUID)
RETURNS JSONB AS $$
DECLARE
  result JSONB;
BEGIN
  WITH base AS (
    SELECT p.* FROM "project" p WHERE p."id" = p_project
  ), material AS (
    SELECT base.*,
      -- The operating materials stay exactly as they were: bound to the live values and to
      -- authorizationRevision, because a bound action must still notice the moment any of them
      -- changes underneath it, in either direction. `automationPolicy` was the third until 0292, and
      -- `coordinatorEnabled` was in the permission material until 2225; both are gone from the project.
      jsonb_build_object(
        'authorizationRevision', base."config_revision"::text,
        'convergenceThresholds', base."convergence_thresholds",
        'unboundedAuthorizedBy', base."unbounded_authorized_by"
      ) AS risk_material,
      jsonb_build_object(
        'authorizationRevision', base."config_revision"::text,
        'maxConcurrentTasks', base."max_concurrent_tasks"
      ) AS permission_material,
      jsonb_build_object(
        'attemptBudget', base."attempt_budget",
        'authorizationRevision', base."config_revision"::text,
        'sessionBudgetPerDay', base."session_budget_per_day"
      ) AS budget_material,
      jsonb_build_object(
        'coordinatorAgentIds', COALESCE((
          SELECT jsonb_agg(m."agent_id"::text ORDER BY m."agent_id")
            FROM "project_member" m
           WHERE m."project_id" = base."id" AND m."role" = 'COORDINATOR'::"project_role"
        ), '[]'::jsonb),
        'members', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'agentId', m."agent_id"::text,
            'role', m."role"::text
          ) ORDER BY m."agent_id", m."role")
            FROM "project_member" m
           WHERE m."project_id" = base."id"
        ), '[]'::jsonb),
        'ownerId', base."owner_id"::text
      ) AS recipient_material
      FROM base
  ), digested AS (
    SELECT material.*,
      outcome_sha256_json(risk_material) AS risk_digest,
      outcome_sha256_json(permission_material) AS permission_digest,
      outcome_sha256_json(budget_material) AS budget_digest,
      outcome_sha256_json(recipient_material) AS recipient_digest,
      -- The semantic side of the same values, without authorizationRevision: a revision counter is
      -- how an operating digest notices movement, not part of what the project IS.
      jsonb_build_object(
        'convergenceThresholds', material."convergence_thresholds",
        'unboundedAuthorizedBy', material."unbounded_authorized_by"
      ) AS risk_boundary,
      jsonb_build_object(
        'maxConcurrentTasks', material."max_concurrent_tasks"
      ) AS permission_boundary,
      jsonb_build_object(
        'attemptBudget', material."attempt_budget",
        'sessionBudgetPerDay', material."session_budget_per_day"
      ) AS budget_boundary
      FROM material
  ), assembled AS (
    SELECT digested.*,
      jsonb_build_object(
        'budget', budget_boundary,
        'criteria', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'semanticHash', d."semantic_hash"::text,
            'text', d."text"
          ) ORDER BY d."semantic_hash", d."text", d."id")
            FROM "project_acceptance_criterion_definition" d
           WHERE d."project_id" = digested."id"
        ), '[]'::jsonb),
        -- Unchanged and deliberately so: this is the ABA lane. definitionId + semanticRevision are
        -- what stop an edit-then-revert, a delete/recreate or an identity replacement from landing
        -- back on a digest that was cut for different rows.
        'criteriaVersions', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'definitionId', d."id"::text,
            'semanticHash', d."semantic_hash"::text,
            'semanticRevision', d."semantic_revision"
          ) ORDER BY d."id")
            FROM "project_acceptance_criterion_definition" d
           WHERE d."project_id" = digested."id"
        ), '[]'::jsonb),
        'goal', digested."goal",
        'outcomes', COALESCE((
          SELECT jsonb_agg(d."text" ORDER BY d."text", d."id")
            FROM "project_acceptance_criterion_definition" d
           WHERE d."project_id" = digested."id"
        ), '[]'::jsonb),
        'ownerId', digested."owner_id"::text,
        'permissions', permission_boundary,
        'recipients', recipient_material,
        'recipientDigest', recipient_digest,
        'riskBoundary', risk_boundary
      ) AS semantic_material,
      jsonb_build_object(
        'collectorVersions', '[]'::jsonb,
        'environment', jsonb_build_object('instructions', digested."instructions"),
        'verifiers', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'definitionId', d."id"::text,
            'verificationMethod', d."verification_method"
          ) ORDER BY d."id")
            FROM "project_acceptance_criterion_definition" d
           WHERE d."project_id" = digested."id"
        ), '[]'::jsonb)
      ) AS evaluation_plan_material
      FROM digested
  )
  SELECT jsonb_build_object(
    'budgetDigest', budget_digest,
    'contractDigest', outcome_sha256_json(semantic_material),
    'evaluationPlanDigest', outcome_sha256_json(evaluation_plan_material),
    'evaluationPlanMaterial', evaluation_plan_material,
    'permissionDigest', permission_digest,
    'recipientDigest', recipient_digest,
    'riskPolicyDigest', risk_digest,
    'semanticMaterial', semantic_material
  ) INTO result FROM assembled;
  IF result IS NULL THEN
    RAISE EXCEPTION 'PROJECT_NOT_FOUND: project % has no completion contract', p_project
      USING ERRCODE = 'raise_exception';
  END IF;
  RETURN result;
END;
$$ LANGUAGE plpgsql;

-- 0118's bodies without their last line, `WHERE p."coordinator_enabled" = true`; the join stays.
CREATE OR REPLACE FUNCTION "project_event_runner_projects"(p_runner_id UUID)
RETURNS TABLE(project_id UUID)
LANGUAGE sql STABLE AS $$
  SELECT DISTINCT candidates.project_id
    FROM (
      SELECT pm."project_id"
        FROM "workspace" w
        JOIN "project_member" pm ON pm."agent_id" = w."id"
       WHERE w."runner_id" = p_runner_id
      UNION ALL
      SELECT t."project_id"
        FROM "workspace" w
        JOIN "task" t ON t."assignee_id" = w."id"
       WHERE w."runner_id" = p_runner_id AND t."project_id" IS NOT NULL
      UNION ALL
      SELECT p."id"
        FROM "workspace" w
        JOIN "project" p ON p."coordinator_workspace_id" = w."id"
       WHERE w."runner_id" = p_runner_id
    ) candidates
    JOIN "project" p ON p."id" = candidates.project_id
$$;

CREATE OR REPLACE FUNCTION "project_event_workspace_projects"(p_workspace_id UUID)
RETURNS TABLE(project_id UUID)
LANGUAGE sql STABLE AS $$
  SELECT DISTINCT candidates.project_id
    FROM (
      SELECT pm."project_id"
        FROM "project_member" pm
       WHERE pm."agent_id" = p_workspace_id
      UNION ALL
      SELECT t."project_id"
        FROM "task" t
       WHERE t."assignee_id" = p_workspace_id AND t."project_id" IS NOT NULL
      UNION ALL
      SELECT p."id"
        FROM "project" p
       WHERE p."coordinator_workspace_id" = p_workspace_id
    ) candidates
    JOIN "project" p ON p."id" = candidates.project_id
$$;

-- ── 3. the trigger, without the column ──────────────────────────────────────────────────────────────────────────────
DROP TRIGGER zz_project_completion_contract_project ON "project";

CREATE TRIGGER zz_project_completion_contract_project
  AFTER INSERT OR UPDATE OF
    "goal", "instructions", "max_concurrent_tasks",
    "session_budget_per_day", "config_revision", "convergence_thresholds", "attempt_budget",
    "unbounded_authorized_by"
  ON "project" FOR EACH ROW EXECUTE FUNCTION project_completion_contract_project_trigger();

-- ── 4. the pause CHECK refuses the legacy reason ────────────────────────────────────────────────────────────────────
ALTER TABLE "project"
  DROP CONSTRAINT "project_paused_shape",
  ADD CONSTRAINT "project_paused_shape" CHECK (
    ("paused_at" IS NULL AND "paused_reason" IS NULL)
    OR (
      "paused_at" IS NOT NULL
      AND "paused_reason" IN ('OWNER', 'COORDINATOR_ENDED')
      AND "started_at" IS NOT NULL
    )
  );

-- ── 5. the column ───────────────────────────────────────────────────────────────────────────────────────────────────
ALTER TABLE "project" DROP COLUMN "coordinator_enabled";

-- ── 6. every completion contract, with this migration's reason ──────────────────────────────────────────────────────
SELECT project_refresh_completion_contract(c."project_id", 'AUTOMATIC_SWITCH_REMOVED')
  FROM "project_completion_contract" c ORDER BY c."project_id";

-- ── 7. the gate ─────────────────────────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  stale TEXT;
  trigger_list TEXT;
  shape TEXT;
BEGIN
  SELECT string_agg(obj, E'\n  ' ORDER BY obj) INTO stale FROM (
    SELECT 'prosrc: '||p.oid::regprocedure::text AS obj
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.prosrc LIKE '%coordinator_enabled%'
    UNION ALL
    SELECT 'constraintdef: '||conrelid::regclass::text||'.'||conname
      FROM pg_constraint WHERE pg_get_constraintdef(oid) LIKE '%coordinator_enabled%'
    UNION ALL
    SELECT 'indexdef: '||indexname
      FROM pg_indexes WHERE schemaname = 'public' AND indexdef LIKE '%coordinator_enabled%'
    UNION ALL
    SELECT 'viewdef: '||schemaname||'.'||viewname
      FROM pg_views WHERE definition LIKE '%coordinator_enabled%'
    UNION ALL
    SELECT 'triggerdef: '||c.relname||'.'||t.tgname
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE NOT t.tgisinternal AND pg_get_triggerdef(t.oid) LIKE '%coordinator_enabled%'
  ) AS left_over;
  IF stale IS NOT NULL THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_LEFT_READERS:%', E'\n  '||stale
      USING ERRCODE = 'raise_exception';
  END IF;

  -- The five queries cannot see a column nobody reads, so this one is asked on its own.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'project' AND column_name = 'coordinator_enabled') THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_LEFT_COLUMN: project.coordinator_enabled'
      USING ERRCODE = 'raise_exception';
  END IF;

  -- The trigger was dropped and created again; a wrong list would only show as a contract not refreshed later.
  SELECT pg_get_triggerdef(t.oid) INTO trigger_list
    FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
   WHERE c.relname = 'project' AND t.tgname = 'zz_project_completion_contract_project';
  IF trigger_list IS NULL THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_LOST_TRIGGER: zz_project_completion_contract_project'
      USING ERRCODE = 'raise_exception';
  END IF;
  IF trigger_list NOT LIKE '%goal, instructions, max_concurrent_tasks, session_budget_per_day, config_revision, '
                             'convergence_thresholds, attempt_budget, unbounded_authorized_by ON %' THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_TRIGGER_LOST_COLUMNS: %', trigger_list
      USING ERRCODE = 'raise_exception';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO shape
    FROM pg_constraint WHERE conrelid = 'project'::regclass AND conname = 'project_paused_shape';
  IF shape IS NULL OR shape LIKE '%LEGACY_AUTOMATIC_OFF%' OR shape NOT LIKE '%COORDINATOR_ENDED%' THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_PAUSE_SHAPE: %', COALESCE(shape, 'missing')
      USING ERRCODE = 'raise_exception';
  END IF;

  IF EXISTS (SELECT 1 FROM "project" WHERE "paused_reason" = 'LEGACY_AUTOMATIC_OFF') THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_LEFT_LEGACY_PAUSE'
      USING ERRCODE = 'raise_exception';
  END IF;

  IF EXISTS (SELECT 1 FROM "project_completion_contract"
              WHERE "last_change_reason" IS DISTINCT FROM 'AUTOMATIC_SWITCH_REMOVED') THEN
    RAISE EXCEPTION 'AUTOMATIC_SWITCH_REMOVAL_CONTRACT_NOT_REFRESHED'
      USING ERRCODE = 'raise_exception';
  END IF;
END;
$$;
