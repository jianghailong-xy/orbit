-- Hold main: what the holds of one repository cost and gave, in a time range. READ-ONLY.
--
--   psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v repo=https://github.com/<owner>/<repository> \
--     -v since=2027-01-04T00:00:00Z -v until=2027-01-06T00:00:00Z -f scripts/landing-hold-figures.sql
--
-- All three are required. A GitHub repository may be written in any form git takes; any other address as `repo_key` has it.
-- A hold belongs to the range in which it was taken (since <= taken < until), with everything that waited for it, also
-- what happened later. Requests that were never approved are not holds. Every account's holds are read.
--
-- WHAT IT ANSWERS (docs/design/parallel-landing-queue.md §3.12.7)
--   1. One row: the two figures the trial is judged by, and what they are made of. It is there without any hold too.
--        catch_ups_landed_pct      of the catch-ups that ran under a hold and have ended, the share that landed (bar: at least 70).
--                                  One that ran without a hold is not in it, a first round is counted apart, and one still
--                                  running or waiting as a pull request is in catch_ups_undecided. A catch-up that outlived
--                                  its hold counts by how it ended.
--        median_merge_wait_minutes from asking for a session merge to handing it to a runner that took it up, over the
--                                  merges that were (bar: under 45). Those cancelled, refused or withdrawn, those already in
--                                  the branch, and those still waiting are counted apart. So are the pull requests and
--                                  LAND_PROMOTION jobs that waited: the trial is judged on session merges alone.
--   2. One row for each hold.
--   3. One row for each write that waited.
--
-- It reads `landing_hold` and the approvers' names, in one read-only snapshot, and takes no lock a writer waits for.

BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH asked AS (
  SELECT COALESCE('https://github.com/' || lower(substring(url FROM 'github\.com[:/]+([^/]+/[^/]+)$')), url) AS repo_key,
         :'since'::timestamptz AS since, :'until'::timestamptz AS until
    FROM (SELECT regexp_replace(trim(:'repo'), '(/|\.git)+$', '') AS url) given
), hold AS (
  SELECT h.* FROM landing_hold h, asked
   WHERE h.repo_key = asked.repo_key AND h.taking_at >= asked.since AND h.taking_at < asked.until
), round AS (
  -- A landing that was held twice while the same round ran is one round.
  SELECT DISTINCT ON (r->>'candidateId') r->>'kind' AS kind, r->>'result' AS result
    FROM hold, jsonb_array_elements(COALESCE(hold.figures->'rounds', '[]')) r
   ORDER BY r->>'candidateId', r->>'endedAt' NULLS LAST
), rounds AS (
  SELECT count(*) FILTER (WHERE kind = 'CATCH_UP' AND result IS NOT NULL) AS catch_ups,
         count(*) FILTER (WHERE kind = 'CATCH_UP' AND result = 'LANDED') AS catch_ups_landed,
         count(*) FILTER (WHERE kind = 'CATCH_UP' AND result IS NULL) AS catch_ups_undecided,
         count(*) FILTER (WHERE kind = 'FIRST' AND result IS NOT NULL) AS first_rounds,
         count(*) FILTER (WHERE kind = 'FIRST' AND result = 'LANDED') AS first_rounds_landed
    FROM round
), merges AS (
  SELECT count(*) AS delayed,
         count(*) FILTER (WHERE d->>'left' = 'SENT') AS sent,
         count(*) FILTER (WHERE d->>'left' <> 'SENT') AS left_unsent,
         count(*) FILTER (WHERE d->>'left' IS NULL) AS still_waiting,
         percentile_cont(0.5) WITHIN GROUP (
           ORDER BY extract(epoch FROM (d->>'leftAt')::timestamptz - (d->>'queuedAt')::timestamptz) / 60
         ) FILTER (WHERE d->>'left' = 'SENT') AS median_minutes
    FROM hold, jsonb_array_elements(hold.delayed) d
   WHERE d->>'kind' = 'SESSION_MERGE'
), others AS (
  SELECT count(*) FILTER (WHERE d->>'kind' = 'PULL_REQUEST') AS pull_requests,
         count(*) FILTER (WHERE d->>'kind' = 'LAND_PROMOTION') AS promotions
    FROM hold, jsonb_array_elements(hold.delayed) d
), counted AS (
  SELECT count(*) AS holds,
         (SELECT count(*) FROM landing_hold h, asked WHERE h.repo_key = asked.repo_key AND h.taking_at IS NOT NULL) AS holds_ever
    FROM hold
)
SELECT asked.repo_key AS repository, asked.since, asked.until, counted.holds::int AS holds,
       round(100.0 * catch_ups_landed / NULLIF(catch_ups, 0), 1)::float8 AS catch_ups_landed_pct,
       round(median_minutes::numeric, 1)::float8 AS median_merge_wait_minutes,
       catch_ups::int, catch_ups_landed::int, catch_ups_undecided::int, first_rounds::int, first_rounds_landed::int,
       delayed::int AS merges_delayed, sent::int AS merges_sent, left_unsent::int AS merges_left_unsent,
       still_waiting::int AS merges_still_waiting,
       pull_requests::int AS pull_requests_delayed, promotions::int AS promotions_delayed,
       CASE WHEN counted.holds = 0 AND holds_ever = 0 THEN 'No hold was ever taken in this repository, so there is nothing to judge. Check how the repository is written.'
            WHEN counted.holds = 0 THEN format('No hold was taken in this range, so there is nothing to judge. The repository has %s at other times.', holds_ever)
            ELSE concat_ws(' ',
              CASE WHEN catch_ups = 0 THEN 'No catch-up has ended under these holds, so there is no landed share.'
                   ELSE format('%s of %s catch-ups landed.', catch_ups_landed, catch_ups) END,
              CASE WHEN sent = 0 THEN 'No session merge was sent after waiting, so there is no median wait.'
                   ELSE format('The median is over %s session merges.', sent) END)
       END AS answer
  FROM asked, counted, rounds, merges, others;

WITH asked AS (
  SELECT COALESCE('https://github.com/' || lower(substring(url FROM 'github\.com[:/]+([^/]+/[^/]+)$')), url) AS repo_key,
         :'since'::timestamptz AS since, :'until'::timestamptz AS until
    FROM (SELECT regexp_replace(trim(:'repo'), '(/|\.git)+$', '') AS url) given
)
SELECT h.id AS hold_id, h.branch_ref AS branch, h.project_id, h.approved_by_id, approver.name AS approved_by, h.approved_at,
       h.taking_at AS taken_at, h.held_at, h.ended_at, h.freed_at,
       round((extract(epoch FROM h.ended_at - h.held_at) / 60)::numeric, 1)::float8 AS held_minutes,
       h.limit_minutes, h.extension_count AS extensions, h.extended_minutes,
       h.state, h.outcome, h.reason,
       (SELECT string_agg(concat(r->>'kind', ' ', COALESCE(r->>'result', 'UNDECIDED')), ', ' ORDER BY n)
          FROM jsonb_array_elements(h.figures->'rounds') WITH ORDINALITY AS rounds(r, n)) AS rounds,
       (SELECT count(*)::int FROM jsonb_array_elements(h.delayed) d WHERE d->>'kind' = 'SESSION_MERGE') AS merges_delayed,
       (SELECT count(*)::int FROM jsonb_array_elements(h.delayed) d WHERE d->>'kind' = 'PULL_REQUEST') AS pull_requests_delayed,
       (SELECT count(*)::int FROM jsonb_array_elements(h.delayed) d WHERE d->>'kind' = 'LAND_PROMOTION') AS promotions_delayed,
       (SELECT count(DISTINCT d->>'projectId')::int FROM jsonb_array_elements(h.delayed) d
         WHERE d->>'projectId' <> h.project_id::text) AS projects_delayed,
       (SELECT count(*)::int FROM jsonb_array_elements(h.delayed) d WHERE d->'skips' <> '[]') AS skipped,
       jsonb_array_length(COALESCE(h.figures->'letFirst', '[]')) AS merge_now
  FROM landing_hold h
  JOIN asked ON h.repo_key = asked.repo_key AND h.taking_at >= asked.since AND h.taking_at < asked.until
  LEFT JOIN "user" approver ON approver.id = h.approved_by_id
 ORDER BY h.taking_at, h.id;

WITH asked AS (
  SELECT COALESCE('https://github.com/' || lower(substring(url FROM 'github\.com[:/]+([^/]+/[^/]+)$')), url) AS repo_key,
         :'since'::timestamptz AS since, :'until'::timestamptz AS until
    FROM (SELECT regexp_replace(trim(:'repo'), '(/|\.git)+$', '') AS url) given
)
SELECT h.id AS hold_id, d->>'kind' AS kind, d->>'id' AS id, d->>'projectId' AS project_id, d->>'requestedBy' AS requested_by,
       (d->>'queuedAt')::timestamptz AS queued_at, (d->>'leftAt')::timestamptz AS left_at,
       CASE WHEN d->>'kind' <> 'PROJECT_LANDING' THEN COALESCE(d->>'left', 'WAITING') END AS "left",
       round((extract(epoch FROM (d->>'leftAt')::timestamptz - (d->>'queuedAt')::timestamptz) / 60)::numeric, 1)::float8 AS waited_minutes,
       (SELECT string_agg(concat(s->>'reason', ' x', s->>'count'), ', ' ORDER BY s->>'firstAt') FROM jsonb_array_elements(d->'skips') s) AS skipped,
       (SELECT min(f->>'allowedAt')::timestamptz FROM jsonb_array_elements(h.figures->'letFirst') f
         WHERE f->>'kind' = d->>'kind' AND f->>'id' = d->>'id'
           AND f->>'allowedAt' >= d->>'queuedAt' AND (d->>'leftAt' IS NULL OR f->>'allowedAt' <= d->>'leftAt')) AS merge_now_at
  FROM landing_hold h
  JOIN asked ON h.repo_key = asked.repo_key AND h.taking_at >= asked.since AND h.taking_at < asked.until
 CROSS JOIN LATERAL jsonb_array_elements(h.delayed) d
 ORDER BY h.taking_at, h.id, d->>'queuedAt', d->>'id';

COMMIT;
