-- 2551: a stopped session may continue on another engine (docs/limit-engine-switch-design.md).
--
-- WHAT IT CHANGES
-- ---------------
--   session_engine_immutable()  still refuses a recorded engine changing, except in an UPDATE that leaves the row with
--                               no runtime session id and with the seed-from-record flag set. The next engine then
--                               starts a conversation of its own from Orbit's record, so a runtime session id never
--                               reaches a CLI that did not make it, which is what the guard protects.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it never changes a recorded engine. A session switched already
-- reads as any session of its new engine.
CREATE OR REPLACE FUNCTION session_engine_immutable()
RETURNS trigger AS $$
BEGIN
  IF OLD."engine" IS NOT NULL AND NEW."engine" IS DISTINCT FROM OLD."engine"
     AND NOT (NEW."engine" IS NOT NULL AND NEW."runtime_session_id" IS NULL AND NEW."seed_from_record" IS NOT NULL) THEN
    RAISE EXCEPTION 'session % runs on %, and a session''s engine changes only with a new conversation', OLD."id", OLD."engine"
      USING ERRCODE = 'check_violation', CONSTRAINT = 'session_engine_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
