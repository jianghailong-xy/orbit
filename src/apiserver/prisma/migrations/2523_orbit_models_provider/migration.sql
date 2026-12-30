-- 2523 — `orbit-models` becomes a platform value, as `orbit` did in 0436 (docs/orbit-models-design.md §5.1).
--
-- A session on Orbit's own models records it as its provider, and nothing a person connected may answer to it: a session
-- on a `model_provider` row is handed that row's decrypted key.
--
-- WHAT IT DOES
-- ============
--   Whatever holds the slug now — a key, an account pool or a retired name — moves to the first free `orbit-models-N`,
--   and every stored reference follows it: 2309's list, with the DingTalk app's default provider (2489) and the providers
--   an account keeps its SubAgents off. What 0436 left alone is left alone here too. Then a guard row holds the name, so
--   an older API replica resolves no key under it during a rolling deploy, with the check and the triggers that keep it.
--
-- LOCKS
-- =====
-- One view of dispatch identity, as 0436 took it: the three tables that hold slugs, then `session` and `task`, all at once.
-- `model_provider` is taken at ACCESS EXCLUSIVE from the start, since the check and the triggers need it and a later upgrade
-- can deadlock (2227). All are asked for in short tries, as 2522 asks for its own, so a busy table is never queued behind.
--
-- RUNS TWICE
-- ==========
-- With the guard row in place nothing is done: `orbit-models` then means this and is nobody's key.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Nothing older writes the slug, and the guard row reads as a key that cannot be decrypted.

CREATE OR REPLACE FUNCTION protect_builtin_orbit_models_provider_guard()
RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'the orbit-models provider slug is reserved for the platform'
        USING ERRCODE = '23514';
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  attempt INTEGER := 0;
  candidate TEXT;
  suffix INTEGER;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
        candidate := 'orbit-models-2';
        suffix := 2;
        LOCK TABLE "model_provider" IN ACCESS EXCLUSIVE MODE;
        IF EXISTS (SELECT 1 FROM "model_provider" WHERE "id" = '00000000-0000-7000-8000-000000002523') THEN
            RETURN;
        END IF;
        LOCK TABLE "provider_pool", "provider_slug_alias", "session", "task" IN SHARE ROW EXCLUSIVE MODE;

        WHILE EXISTS (SELECT 1 FROM "model_provider" WHERE "slug" = candidate)
           OR EXISTS (SELECT 1 FROM "provider_pool" WHERE "slug" = candidate)
           OR EXISTS (SELECT 1 FROM "provider_slug_alias" WHERE "slug" = candidate) LOOP
            suffix := suffix + 1;
            candidate := 'orbit-models-' || suffix;
        END LOOP;

        -- The holder, if there is one. The dispatch-slug guard keeps the slug in at most one of the three
        -- tables, and checks the new name against the other two as it is written.
        UPDATE "model_provider" SET "slug" = candidate WHERE "slug" = 'orbit-models';
        UPDATE "provider_pool" SET "slug" = candidate WHERE "slug" = 'orbit-models';
        UPDATE "provider_slug_alias" SET "slug" = candidate WHERE "slug" = 'orbit-models';

        -- Dispatch identities, and the key an old OpenCode spelling names in its model.
        UPDATE "session" SET "provider" = candidate WHERE "provider" = 'orbit-models';
        UPDATE "task" SET "provider" = candidate WHERE "provider" = 'orbit-models';
        UPDATE "session"
           SET "model" = 'orbit-' || candidate || substr("model", length('orbit-orbit-models') + 1)
         WHERE "provider" = 'opencode' AND starts_with("model", 'orbit-orbit-models/');
        UPDATE "task"
           SET "model" = 'orbit-' || candidate || substr("model", length('orbit-orbit-models') + 1)
         WHERE "provider" = 'opencode' AND starts_with("model", 'orbit-orbit-models/');

        -- What a run was routed to, beside it.
        UPDATE "task_route_decision" SET "provider" = candidate WHERE "provider" = 'orbit-models';
        UPDATE "task_route_decision"
           SET "baseline" = jsonb_set("baseline", '{provider}', to_jsonb(candidate))
         WHERE "baseline"->>'provider' = 'orbit-models';

        -- A bound plan, rewritten on jsonb's canonical text as 0436 and 2309 rewrote theirs.
        UPDATE "task_run_request"
           SET "target" = replace(
                   replace("target"::text, '"provider": "orbit-models"', '"provider": "' || candidate || '"'),
                   '"model": "orbit-orbit-models/',
                   '"model": "orbit-' || candidate || '/'
               )::jsonb
         WHERE "status" = 'BOUND'
           AND (strpos("target"::text, '"provider": "orbit-models"') > 0
                OR strpos("target"::text, '"model": "orbit-orbit-models/') > 0);

        -- Fallback chains, `[{provider, model?}]`, element order kept.
        UPDATE "workspace" w
           SET "provider_fallbacks" = (
                   SELECT jsonb_agg(
                              CASE WHEN f->>'provider' = 'orbit-models'
                                   THEN jsonb_set(f, '{provider}', to_jsonb(candidate))
                                   ELSE f
                              END
                              ORDER BY n)
                     FROM jsonb_array_elements(w."provider_fallbacks") WITH ORDINALITY AS t(f, n)
               )
         WHERE w."provider_fallbacks" @> '[{"provider": "orbit-models"}]'::jsonb;
        UPDATE "agent" a
           SET "provider_fallbacks" = (
                   SELECT jsonb_agg(
                              CASE WHEN f->>'provider' = 'orbit-models'
                                   THEN jsonb_set(f, '{provider}', to_jsonb(candidate))
                                   ELSE f
                              END
                              ORDER BY n)
                     FROM jsonb_array_elements(a."provider_fallbacks") WITH ORDINALITY AS t(f, n)
               )
         WHERE a."provider_fallbacks" @> '[{"provider": "orbit-models"}]'::jsonb;
        UPDATE "agent" SET "default_provider" = candidate WHERE "default_provider" = 'orbit-models';

        UPDATE "workspace"
           SET "model_routing_providers" = array_replace("model_routing_providers", 'orbit-models', candidate)
         WHERE 'orbit-models' = ANY("model_routing_providers");

        -- The last model picked for the provider travels with it, under its new key.
        UPDATE "user" u
           SET "preferences" = jsonb_set(u."preferences", '{defaultModels}', moved."models")
          FROM (
            SELECT owner."id", jsonb_object_agg(e."key", e."value" ORDER BY e."moved", e."key") AS "models"
              FROM "user" owner
              CROSS JOIN LATERAL (
                SELECT
                  CASE
                    WHEN d.key = 'orbit-models' THEN candidate
                    WHEN d.key = 'opencode/orbit-models' THEN 'opencode/' || candidate
                    WHEN d.key ~ '^[^:/]+:orbit-models$' THEN split_part(d.key, ':', 1) || ':' || candidate
                    ELSE d.key
                  END AS "key",
                  CASE
                    WHEN d.key IN ('opencode', 'opencode/orbit-models')
                     AND jsonb_typeof(d.value) = 'string'
                     AND starts_with(d.value #>> '{}', 'orbit-orbit-models/')
                      THEN to_jsonb('orbit-' || candidate || substr(d.value #>> '{}', length('orbit-orbit-models') + 1))
                    ELSE d.value
                  END AS "value",
                  (d.key = 'orbit-models' OR d.key = 'opencode/orbit-models' OR d.key ~ '^[^:/]+:orbit-models$') AS "moved"
                FROM jsonb_each(owner."preferences"->'defaultModels') d
              ) e
             WHERE jsonb_typeof(owner."preferences"->'defaultModels') = 'object'
               AND EXISTS (
                 SELECT 1 FROM jsonb_each(owner."preferences"->'defaultModels') d
                  WHERE d.key = 'orbit-models' OR d.key = 'opencode/orbit-models' OR d.key ~ '^[^:/]+:orbit-models$'
                     OR (d.key = 'opencode' AND jsonb_typeof(d.value) = 'string'
                         AND starts_with(d.value #>> '{}', 'orbit-orbit-models/'))
               )
             GROUP BY owner."id"
          ) moved
         WHERE u."id" = moved."id";

        -- The keys and pools an account keeps its SubAgents off.
        UPDATE "user"
           SET "preferences" = jsonb_set("preferences", '{subagentBlockedProviders}', (
                   SELECT jsonb_agg(CASE WHEN b = '"orbit-models"'::jsonb THEN to_jsonb(candidate) ELSE b END ORDER BY n)
                     FROM jsonb_array_elements("preferences"->'subagentBlockedProviders') WITH ORDINALITY AS t(b, n)))
         WHERE jsonb_typeof("preferences"->'subagentBlockedProviders') = 'array'
           AND "preferences"->'subagentBlockedProviders' ? 'orbit-models';

        UPDATE "coordinator_handoff" SET "successor_provider" = candidate WHERE "successor_provider" = 'orbit-models';
        UPDATE "dingtalk_app" SET "default_provider" = candidate WHERE "default_provider" = 'orbit-models';

        UPDATE "wiki_space"
           SET "settings" = jsonb_set("settings", '{maintenance,provider}', to_jsonb(candidate))
         WHERE "settings"->'maintenance'->>'provider' = 'orbit-models';

        INSERT INTO "model_provider" (
            "id", "slug", "label", "runtime", "base_url", "api_key_enc", "models",
            "default_model", "preset_slug", "follows_preset", "enabled", "position",
            "owner_id", "created_at", "updated_at"
        ) VALUES (
            '00000000-0000-7000-8000-000000002523',
            'orbit-models',
            '__orbit_builtin_orbit_models_guard__',
            'claude',
            'http://127.0.0.1',
            'orbit-models-compatibility-guard',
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

        -- Pin only what the fence depends on, as 0436 does.
        ALTER TABLE "model_provider"
            ADD CONSTRAINT "model_provider_builtin_orbit_models_guard_shape"
            CHECK (
                "slug" <> 'orbit-models'
                OR (
                    "id" = '00000000-0000-7000-8000-000000002523'
                    AND "owner_id" IS NULL
                    AND "enabled" = true
                    AND "api_key_enc" = 'orbit-models-compatibility-guard'
                )
            );

        CREATE TRIGGER model_provider_builtin_orbit_models_guard_delete
        BEFORE DELETE ON "model_provider"
        FOR EACH ROW
        WHEN (OLD."slug" = 'orbit-models')
        EXECUTE FUNCTION protect_builtin_orbit_models_provider_guard();

        CREATE TRIGGER model_provider_builtin_orbit_models_guard_rename
        BEFORE UPDATE ON "model_provider"
        FOR EACH ROW
        WHEN (OLD."slug" = 'orbit-models' AND NEW."slug" IS DISTINCT FROM 'orbit-models')
        EXECUTE FUNCTION protect_builtin_orbit_models_provider_guard();
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      attempt := attempt + 1;
      IF attempt >= 600 THEN RAISE; END IF;
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
END $$;
