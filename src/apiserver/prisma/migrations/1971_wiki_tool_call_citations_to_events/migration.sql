-- 1971: the wiki's citations of a tool_call row become citations of the run_event that row was copied from, and the two
-- wiki columns that could name a tool_call row go (project 356v5h8LCV5f0GRibgpOd, "Remove the tool_call table"; owner
-- decision 2026-12-01: convert them, keep no map from the old ids).
--
-- WHAT IT REWRITES
-- ----------------
-- Until the wiki read tool calls from run_event, a `tool_call` source stored the id of a tool_call row. On production
-- on 2026-12-01 that was 6,944 wiki_source rows (4,624 calls, every one with a tool_use id), and the same ids sat in
-- three more places:
--   - wiki_changeset_op.payload->'sources' (3,818 elements in 2,473 ops), which WikiService.sourceText resolves again:
--     what a verifier reads, and what the sweep that reopens a rejection "for want of text" reads (a source it could no
--     longer resolve would read as no text, and reopen the op);
--   - wiki_doc_footnote (76 rows): a document's footnote, which the page shows and links to its record by;
--   - wiki_doc_section_version.footnotes (38 elements in 13 versions): the footnotes a restore brings back as they were.
-- A tool_call source now names its call by tool_use id, and a resolved one is stored as the event it resolved to
-- (wiki.service.ts `storedAs`). Each of these becomes that same shape: kind 'event', ref the id of the run_event of the
-- call's result, the latest by seq (the one tool_call.output was copied from: ingest lets the later of two results
-- win), or of its tool_use, the first by seq, when the call has no result. The event door reads a tool_result together
-- with its call (its tool, its input and that result's content), which is exactly the text the source was checked
-- against: the 6,944 rows' texts compared equal on production, read-only, before this was written, and so does every
-- quote verdict. A row the mapping cannot reach (its tool_call row or its events gone, no tool_use id) is left as it
-- was and counted; it names no call either way.
--
-- What is left alone: the history that no reader resolves again (wiki_dossier.source_ids, wiki_model_request.material,
-- a section's dispositions ledger), and every `tool_call` source whose ref is already a tool_use id.
--
-- A footnote's locator is the link its check writes for the record it names (wiki-docs.ts `recordLink`: an event's
-- session, seq, time and type), written here as a write would have written it for the event.
--
-- THE COLUMNS
-- -----------
-- wiki_entry_revision.author_tool_call_id and wiki_changeset.tool_call_id were never written by any door: 0 non-null
-- rows each on production on 2026-12-01 (read-only). The wire keeps `authorToolCallId` and `toolCallId`, null.
--
-- HOW IT RUNS
-- -----------
-- The DO block makes Prisma send the whole file as one statement, which PostgreSQL runs as one transaction: the
-- rewrite and the drops commit together or not at all. Each call is found through migration 1943's indexes
-- (run_event_tool_result_session_call_idx, run_event_tool_use_session_call_idx), and the cited calls are a few
-- thousand. The DROP COLUMNs take ACCESS EXCLUSIVE on the two wiki tables for an instant (no data is rewritten).
--
-- NUMBERING
-- ---------
-- 1971: main, every project/* and every pushed orbit/* branch used up to 1963 (scanned 2026-12-01). Not a multiple of
-- 10.

DO $$
DECLARE
  uuid_re CONSTANT text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  cited_sources int;
  rewritten_sources int;
  rewritten_footnotes int;
  unmapped_footnotes int;
  rewritten_version_footnotes int;
  unmapped_version_footnotes int;
  rewritten_op_sources int;
  unmapped_op_sources int;
BEGIN
  -- Every tool_call row id a reader could resolve again, and the event each now names.
  CREATE TEMP TABLE "wiki_tool_call_event_1971" ON COMMIT DROP AS
  WITH "cited" AS (
    SELECT s."ref" FROM "wiki_source" s WHERE s."kind" = 'tool_call' AND s."ref" ~ uuid_re
    UNION SELECT f."ref" FROM "wiki_doc_footnote" f WHERE f."kind" = 'tool_call' AND f."ref" ~ uuid_re
    UNION SELECT e."f"->>'ref'
      FROM "wiki_doc_section_version" v, jsonb_array_elements(CASE WHEN jsonb_typeof(v."footnotes") = 'array' THEN v."footnotes" ELSE '[]'::jsonb END) AS e("f")
     WHERE e."f"->>'kind' = 'tool_call' AND e."f"->>'ref' ~ uuid_re
    UNION SELECT e."s"->>'ref'
      FROM "wiki_changeset_op" o, jsonb_array_elements(CASE WHEN jsonb_typeof(o."payload"->'sources') = 'array' THEN o."payload"->'sources' ELSE '[]'::jsonb END) AS e("s")
     WHERE e."s"->>'kind' = 'tool_call' AND e."s"->>'ref' ~ uuid_re
  )
  SELECT c."ref" AS "callRef", x."owner_id" AS "ownerId", ev."id" AS "eventId", ev."session_id" AS "sessionId", ev."seq",
         ev."type", to_char(ev."created_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "at"
    FROM "cited" c
    JOIN "tool_call" tc ON tc."id" = c."ref"::uuid
    JOIN "session" x ON x."id" = tc."session_id"
    LEFT JOIN LATERAL (
      SELECT r."id" FROM "run_event" r
       WHERE r."session_id" = tc."session_id" AND r."type" = 'tool_result' AND r."payload"->>'toolUseId' = tc."tool_use_id"
       ORDER BY r."seq" DESC LIMIT 1
    ) res ON true
    LEFT JOIN LATERAL (
      SELECT u."id" FROM "run_event" u
       WHERE u."session_id" = tc."session_id" AND u."type" = 'tool_use' AND u."payload"->>'id' = tc."tool_use_id"
       ORDER BY u."seq" LIMIT 1
    ) tu ON true
    JOIN "run_event" ev ON ev."id" = coalesce(res."id", tu."id")
   WHERE tc."tool_use_id" IS NOT NULL AND tc."tool_use_id" <> '';
  CREATE UNIQUE INDEX ON "wiki_tool_call_event_1971" ("callRef");

  SELECT count(*) INTO cited_sources FROM "wiki_source" WHERE "kind" = 'tool_call' AND "ref" ~ uuid_re;

  UPDATE "wiki_source" s
     SET "kind" = 'event', "ref" = m."eventId"::text
    FROM "wiki_tool_call_event_1971" m
   WHERE s."kind" = 'tool_call' AND s."ref" = m."callRef" AND s."owner_id" = m."ownerId";
  GET DIAGNOSTICS rewritten_sources = ROW_COUNT;

  UPDATE "wiki_doc_footnote" f
     SET "kind" = 'event', "ref" = m."eventId"::text,
         "locator" = jsonb_build_object('sessionId', m."sessionId", 'seq', m."seq", 'at', m."at", 'label', m."type")
    FROM "wiki_tool_call_event_1971" m
   WHERE f."kind" = 'tool_call' AND f."ref" = m."callRef" AND f."owner_id" = m."ownerId";
  GET DIAGNOSTICS rewritten_footnotes = ROW_COUNT;
  SELECT count(*) INTO unmapped_footnotes FROM "wiki_doc_footnote" WHERE "kind" = 'tool_call' AND "ref" ~ uuid_re;

  -- A JSON list keeps its order and every element the mapping does not reach as it was.
  SELECT count(*) INTO rewritten_version_footnotes
    FROM "wiki_doc_section_version" v, jsonb_array_elements(CASE WHEN jsonb_typeof(v."footnotes") = 'array' THEN v."footnotes" ELSE '[]'::jsonb END) AS e("f")
    JOIN "wiki_tool_call_event_1971" m ON m."callRef" = e."f"->>'ref'
   WHERE e."f"->>'kind' = 'tool_call' AND m."ownerId" = v."owner_id";
  UPDATE "wiki_doc_section_version" v
     SET "footnotes" = (
       SELECT jsonb_agg(CASE WHEN m."callRef" IS NULL THEN e."f"
                             ELSE e."f" || jsonb_build_object('kind', 'event', 'ref', m."eventId"::text,
                               'locator', jsonb_build_object('sessionId', m."sessionId", 'seq', m."seq", 'at', m."at", 'label', m."type"))
                        END ORDER BY e."n")
         FROM jsonb_array_elements(v."footnotes") WITH ORDINALITY AS e("f", "n")
         LEFT JOIN "wiki_tool_call_event_1971" m
           ON e."f"->>'kind' = 'tool_call' AND m."callRef" = e."f"->>'ref' AND m."ownerId" = v."owner_id"
     )
   WHERE jsonb_typeof(v."footnotes") = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(v."footnotes") AS e("f")
                   JOIN "wiki_tool_call_event_1971" m ON m."callRef" = e."f"->>'ref'
                  WHERE e."f"->>'kind' = 'tool_call' AND m."ownerId" = v."owner_id");
  SELECT count(*) INTO unmapped_version_footnotes
    FROM "wiki_doc_section_version" v, jsonb_array_elements(CASE WHEN jsonb_typeof(v."footnotes") = 'array' THEN v."footnotes" ELSE '[]'::jsonb END) AS e("f")
   WHERE e."f"->>'kind' = 'tool_call' AND e."f"->>'ref' ~ uuid_re;

  SELECT count(*) INTO rewritten_op_sources
    FROM "wiki_changeset_op" o, jsonb_array_elements(CASE WHEN jsonb_typeof(o."payload"->'sources') = 'array' THEN o."payload"->'sources' ELSE '[]'::jsonb END) AS e("s")
    JOIN "wiki_tool_call_event_1971" m ON m."callRef" = e."s"->>'ref'
   WHERE e."s"->>'kind' = 'tool_call' AND m."ownerId" = o."owner_id";
  UPDATE "wiki_changeset_op" o
     SET "payload" = jsonb_set(o."payload", '{sources}', (
       SELECT jsonb_agg(CASE WHEN m."callRef" IS NULL THEN e."s"
                             ELSE e."s" || jsonb_build_object('kind', 'event', 'ref', m."eventId"::text) END ORDER BY e."n")
         FROM jsonb_array_elements(o."payload"->'sources') WITH ORDINALITY AS e("s", "n")
         LEFT JOIN "wiki_tool_call_event_1971" m
           ON e."s"->>'kind' = 'tool_call' AND m."callRef" = e."s"->>'ref' AND m."ownerId" = o."owner_id"
     ))
   WHERE jsonb_typeof(o."payload"->'sources') = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(o."payload"->'sources') AS e("s")
                   JOIN "wiki_tool_call_event_1971" m ON m."callRef" = e."s"->>'ref'
                  WHERE e."s"->>'kind' = 'tool_call' AND m."ownerId" = o."owner_id");
  SELECT count(*) INTO unmapped_op_sources
    FROM "wiki_changeset_op" o, jsonb_array_elements(CASE WHEN jsonb_typeof(o."payload"->'sources') = 'array' THEN o."payload"->'sources' ELSE '[]'::jsonb END) AS e("s")
   WHERE e."s"->>'kind' = 'tool_call' AND e."s"->>'ref' ~ uuid_re;

  RAISE NOTICE '1971: rewrote % of % wiki_source rows citing a tool_call row to event citations; % could not be mapped',
    rewritten_sources, cited_sources, cited_sources - rewritten_sources;
  RAISE NOTICE '1971: rewrote % doc footnotes (% unmapped), % section-version footnotes (% unmapped), % changeset op sources (% unmapped)',
    rewritten_footnotes, unmapped_footnotes, rewritten_version_footnotes, unmapped_version_footnotes, rewritten_op_sources, unmapped_op_sources;
END $$;

ALTER TABLE "wiki_entry_revision" DROP COLUMN "author_tool_call_id";

ALTER TABLE "wiki_changeset" DROP COLUMN "tool_call_id";
