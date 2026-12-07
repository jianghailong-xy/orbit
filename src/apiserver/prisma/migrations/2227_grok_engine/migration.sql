-- Reserve the Grok Build dispatch identity and fence acquisition during rolling upgrades.
BEGIN;

DO $$
DECLARE
    candidate TEXT := 'grok-2';
    suffix INTEGER := 2;
BEGIN
    -- Candidate selection and the rewrite are one atomic view of dispatch identity: the three tables
    -- that hold slugs, and the two every dispatch resolves one from. Without these locks a concurrent
    -- older replica could take the chosen suffix, or write a new `provider = 'grok'` reference
    -- between the checks and the updates. Session before task, the canonical order
    -- (common/lock-order.ts). The other tables rewritten below take only their own row locks, as in
    -- 0367: a claim resolves a session's provider from `session` alone.
    --
    -- ACCESS EXCLUSIVE, not SHARE ROW EXCLUSIVE: sections 2 and 3 below ALTER "session", "task" and
    -- "model_provider", which needs ACCESS EXCLUSIVE on each. Taking a weaker lock here and upgrading it
    -- there deadlocked on production (2026-12-07 14:43Z): the ALTER of "session" waited on a running
    -- apiserver transaction's lock on "session", while that transaction waited on a lock this one already
    -- held. Every lock the migration will need is taken once, here, so it never holds one lock while
    -- asking for a stronger one.
    LOCK TABLE "model_provider", "provider_pool", "provider_slug_alias", "session", "task"
        IN ACCESS EXCLUSIVE MODE;

    WHILE EXISTS (SELECT 1 FROM "model_provider" WHERE "slug" = candidate)
       OR EXISTS (SELECT 1 FROM "provider_pool" WHERE "slug" = candidate)
       OR EXISTS (SELECT 1 FROM "provider_slug_alias" WHERE "slug" = candidate) LOOP
        suffix := suffix + 1;
        candidate := 'grok-' || suffix;
    END LOOP;

    -- The holder, if there is one. The dispatch-slug guard keeps the slug in at most one of the three
    -- tables, and checks the new name against the other two as it is written.
    UPDATE "model_provider" SET "slug" = candidate WHERE "slug" = 'grok';
    UPDATE "provider_pool" SET "slug" = candidate WHERE "slug" = 'grok';
    UPDATE "provider_slug_alias" SET "slug" = candidate WHERE "slug" = 'grok';

    -- Dispatch identities, and the key an old OpenCode spelling names in its model.
    UPDATE "session" SET "provider" = candidate WHERE "provider" = 'grok';
    UPDATE "task" SET "provider" = candidate WHERE "provider" = 'grok';
    UPDATE "session"
       SET "model" = 'orbit-' || candidate || substr("model", length('orbit-grok') + 1)
     WHERE "provider" = 'opencode' AND starts_with("model", 'orbit-grok/');
    UPDATE "task"
       SET "model" = 'orbit-' || candidate || substr("model", length('orbit-grok') + 1)
     WHERE "provider" = 'opencode' AND starts_with("model", 'orbit-grok/');

    -- What a run was routed to, beside it.
    UPDATE "task_route_decision" SET "provider" = candidate WHERE "provider" = 'grok';
    UPDATE "task_route_decision"
       SET "baseline" = jsonb_set("baseline", '{provider}', to_jsonb(candidate))
     WHERE "baseline"->>'provider' = 'grok';

    -- A bound plan, rewritten on jsonb's canonical text as 0367 rewrote it: a key and its value always
    -- read `"key": "value"` there and a quote inside a string is always escaped, so each pattern can
    -- only match an object member of exactly that name and value (or, for the model, that prefix), at
    -- any depth — never prose that happens to contain the words. `candidate` needs no escaping.
    UPDATE "task_run_request"
       SET "target" = replace(
               replace("target"::text, '"provider": "grok"', '"provider": "' || candidate || '"'),
               '"model": "orbit-grok/',
               '"model": "orbit-' || candidate || '/'
           )::jsonb
     WHERE "status" = 'BOUND'
       AND (strpos("target"::text, '"provider": "grok"') > 0
            OR strpos("target"::text, '"model": "orbit-grok/') > 0);

    -- Fallback chains, `[{provider, model?}]`, element order kept.
    UPDATE "workspace" w
       SET "provider_fallbacks" = (
               SELECT jsonb_agg(
                          CASE WHEN f->>'provider' = 'grok'
                               THEN jsonb_set(f, '{provider}', to_jsonb(candidate))
                               ELSE f
                          END
                          ORDER BY n)
                 FROM jsonb_array_elements(w."provider_fallbacks") WITH ORDINALITY AS t(f, n)
           )
     WHERE w."provider_fallbacks" @> '[{"provider": "grok"}]'::jsonb;
    UPDATE "agent" a
       SET "provider_fallbacks" = (
               SELECT jsonb_agg(
                          CASE WHEN f->>'provider' = 'grok'
                               THEN jsonb_set(f, '{provider}', to_jsonb(candidate))
                               ELSE f
                          END
                          ORDER BY n)
                 FROM jsonb_array_elements(a."provider_fallbacks") WITH ORDINALITY AS t(f, n)
           )
     WHERE a."provider_fallbacks" @> '[{"provider": "grok"}]'::jsonb;
    UPDATE "agent" SET "default_provider" = candidate WHERE "default_provider" = 'grok';

    UPDATE "workspace"
       SET "model_routing_providers" = array_replace("model_routing_providers", 'grok', candidate)
     WHERE 'grok' = ANY("model_routing_providers");

    -- The last model picked for the provider travels with it, under its new key. The entries are
    -- rebuilt in one pass; a moved entry is aggregated last, so it wins over one already under its
    -- new name (jsonb keeps the last value of a duplicate key).
    UPDATE "user" u
       SET "preferences" = jsonb_set(u."preferences", '{defaultModels}', moved."models")
      FROM (
        SELECT owner."id", jsonb_object_agg(e."key", e."value" ORDER BY e."moved", e."key") AS "models"
          FROM "user" owner
          CROSS JOIN LATERAL (
            SELECT
              CASE
                WHEN d.key = 'grok' THEN candidate
                WHEN d.key = 'opencode/grok' THEN 'opencode/' || candidate
                WHEN d.key ~ '^[^:/]+:grok$' THEN split_part(d.key, ':', 1) || ':' || candidate
                ELSE d.key
              END AS "key",
              CASE
                WHEN d.key IN ('opencode', 'opencode/grok')
                 AND jsonb_typeof(d.value) = 'string'
                 AND starts_with(d.value #>> '{}', 'orbit-grok/')
                  THEN to_jsonb('orbit-' || candidate || substr(d.value #>> '{}', length('orbit-grok') + 1))
                ELSE d.value
              END AS "value",
              (d.key = 'grok' OR d.key = 'opencode/grok' OR d.key ~ '^[^:/]+:grok$') AS "moved"
            FROM jsonb_each(owner."preferences"->'defaultModels') d
          ) e
         WHERE jsonb_typeof(owner."preferences"->'defaultModels') = 'object'
           AND EXISTS (
             SELECT 1 FROM jsonb_each(owner."preferences"->'defaultModels') d
              WHERE d.key = 'grok' OR d.key = 'opencode/grok' OR d.key ~ '^[^:/]+:grok$'
                 OR (d.key = 'opencode' AND jsonb_typeof(d.value) = 'string'
                     AND starts_with(d.value #>> '{}', 'orbit-grok/'))
           )
         GROUP BY owner."id"
      ) moved
     WHERE u."id" = moved."id";

    UPDATE "coordinator_handoff" SET "successor_provider" = candidate WHERE "successor_provider" = 'grok';

    UPDATE "wiki_space"
       SET "settings" = jsonb_set("settings", '{maintenance,provider}', to_jsonb(candidate))
     WHERE "settings"->'maintenance'->>'provider' = 'grok';
END $$;

-- 2. The engine checks: the existing engines and Grok Build.
ALTER TABLE "session" DROP CONSTRAINT "session_engine_check";
ALTER TABLE "session" ADD CONSTRAINT "session_engine_check"
  CHECK ("engine" IS NULL OR "engine" IN ('claude', 'codex', 'kimi', 'antigravity', 'opencode', 'dsh', 'cursor', 'grok'));
ALTER TABLE "task" DROP CONSTRAINT "task_engine_check";
ALTER TABLE "task" ADD CONSTRAINT "task_engine_check"
  CHECK ("engine" IS NULL OR "engine" IN ('claude', 'codex', 'kimi', 'antigravity', 'opencode', 'dsh', 'cursor', 'grok'));

-- 3. The compatibility fence at an older control plane's provider lookup. `runtime` is `claude`
-- because that is what an older replica would have run it as; it never gets that far, since the key
-- cannot be decrypted. Inserted after the move, so the dispatch-slug guard finds nothing else holding
-- the name.
INSERT INTO "model_provider" (
    "id", "slug", "label", "runtime", "base_url", "api_key_enc", "models",
    "default_model", "preset_slug", "follows_preset", "enabled", "position",
    "owner_id", "created_at", "updated_at"
) VALUES (
    '00000000-0000-7000-8000-000000002227',
    'grok',
    '__orbit_builtin_grok_guard__',
    'claude',
    'http://127.0.0.1',
    'orbit-grok-compatibility-guard',
    '[]'::jsonb,
    NULL,
    NULL,
    false,
    true,
    NULL,
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
);

-- Pin only what the fence depends on, exactly as 0080 and 0367 do: deployment-owned (no owner),
-- enabled (a disabled row makes an older replica fall back to Claude silently, the outcome this guards
-- against), and holding the invalid ciphertext. Cosmetic columns stay writable, so a later bulk UPDATE
-- of this table still works.
ALTER TABLE "model_provider"
    ADD CONSTRAINT "model_provider_builtin_grok_guard_shape"
    CHECK (
        "slug" <> 'grok'
        OR (
            "id" = '00000000-0000-7000-8000-000000002227'
            AND "owner_id" IS NULL
            AND "enabled" = true
            AND "api_key_enc" = 'orbit-grok-compatibility-guard'
        )
    );

CREATE OR REPLACE FUNCTION protect_builtin_grok_provider_guard()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'the grok provider slug is reserved for a built-in engine'
        USING ERRCODE = '23514';
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Block only the two operations that would retire the fence: deleting the row, or renaming it off the
-- reserved slug. An UPDATE that leaves `slug = 'grok'` still has to satisfy the CHECK above.
CREATE TRIGGER model_provider_builtin_grok_guard_delete
BEFORE DELETE ON "model_provider"
FOR EACH ROW
WHEN (OLD."slug" = 'grok')
EXECUTE FUNCTION protect_builtin_grok_provider_guard();

CREATE TRIGGER model_provider_builtin_grok_guard_rename
BEFORE UPDATE ON "model_provider"
FOR EACH ROW
WHEN (OLD."slug" = 'grok' AND NEW."slug" IS DISTINCT FROM 'grok')
EXECUTE FUNCTION protect_builtin_grok_provider_guard();

CREATE OR REPLACE FUNCTION guard_grok_runner_acquisition()
RETURNS trigger AS $$
BEGIN
    IF (
           (session_held_turn_state(OLD) = 'QUEUED' AND session_held_turn_state(NEW) = 'IN_FLIGHT')
           OR (NEW."inbox_lease_owner" IS NOT NULL
               AND NEW."inbox_lease_owner" IS DISTINCT FROM OLD."inbox_lease_owner"
               -- A revive: OLD released (`finished_at` set, session_release_fact_chk 1401/1402), NEW queued again.
               AND NOT (OLD."finished_at" IS NOT NULL
                        AND session_held_turn_state(NEW) = 'QUEUED'
                        AND substring(NEW."inbox_lease_owner"::text, 15, 1) = '5'))
           OR (NEW."inbox_lease_generation" IS NOT NULL
               AND NEW."inbox_lease_generation" IS DISTINCT FROM OLD."inbox_lease_generation")
       )
       AND COALESCE(NEW."engine", NEW."provider") = 'grok' THEN
        IF COALESCE(current_setting('orbit.runner_supports_grok', true), '0') <> '1' THEN
            RETURN NULL;
        END IF;
        -- Keep the heartbeat declaration true through acquisition commit. The Session row is already
        -- locked, so never wait in the reverse runner -> session deletion order: a heartbeat or delete
        -- holding the runner makes this attempt skip and the poll retry.
        BEGIN
            PERFORM 1 FROM "runner" r
            WHERE r."id" = NEW."assigned_runner_id"
              AND r."owner_id" = NEW."owner_id"
              AND r."capabilities_reported_at" IS NOT NULL
              AND 'provider:grok' = ANY(r."capabilities")
            FOR SHARE NOWAIT;
            IF NOT FOUND THEN RETURN NULL; END IF;
        EXCEPTION WHEN lock_not_available THEN
            RETURN NULL;
        END;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER session_grok_runner_acquisition_guard
BEFORE UPDATE OF "turn_state", "inbox_lease_owner", "inbox_lease_generation" ON "session"
FOR EACH ROW EXECUTE FUNCTION guard_grok_runner_acquisition();

COMMIT;
