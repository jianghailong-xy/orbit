import { Prisma } from '@prisma/client';
import { notCountedSql } from '../common/run-not-counted';
import { releaseWasFailureSql } from '../common/session-release';
import { ranOn, type QualityRunRow } from '../runner-api/model-quality';
import { EVIDENCE_WINDOW_DAYS, type FirstRunGroup } from './model-tier-evidence';

const DAY_MS = 86_400_000;

/** What the daily job reads of the server's runs (docs/model-tier-adaptive-design.md §7.1, step 1). */
export interface TierEvidence {
  /** Every task's first counted run of the window, grouped by the facts the evidence module reads. */
  groups: FirstRunGroup[];
  /** Days since the first decision that recorded the tier its pick ran at, which is when evidence begins (§3.3);
   *  null while there is none. */
  evidenceDays: number | null;
}

/**
 * The adaptive tiers' evidence, across owners: each task's first counted work run that a route decision sent to a
 * tier and that ended inside the window or has not ended, counted by the facts model-tier-evidence.ts decides on.
 * The SQL settles only what needs the rows: which run is a task's first counted one (runNotCounted's set left out,
 * as the router leaves it out), whether a failure belongs to it (the run failed, or a verifier's FAIL or the owner's
 * send-back falls between its start and the next counted run's, the Model tiers view's reading), and where its task
 * stands. What a run counts as, the tier and the row it belongs to, its stratum and its weight are the module's.
 *
 * Never a sample (§3.1), and so not read: a task that names a model, a verification task, a foreman task, a shadow
 * decision, and a pick with no tier. Ages are whole days before `now`. Counts and owner ids only; reads only.
 */
export async function readTierEvidence(db: Prisma.TransactionClient, now = new Date()): Promise<TierEvidence> {
  const since = new Date(now.getTime() - EVIDENCE_WINDOW_DAYS * DAY_MS);
  // Whole days from a column to `now`, on epochs: a stored time is UTC with no zone, and the epoch of one is read
  // the same whatever the connection's time zone.
  const daysBefore = (column: string) =>
    Prisma.sql`floor((${now.getTime() / 1000}::float8 - extract(epoch FROM ${Prisma.raw(column)})) / 86400)::int`;
  const groups = await db.$queryRaw<FirstRunGroup[]>(Prisma.sql`
    WITH in_window AS (
      SELECT DISTINCT d.task_id
        FROM task_route_decision d
        JOIN session s ON s.id = d.session_id
       WHERE d.applied AND d.pick_level IS NOT NULL
         AND (s.finished_at IS NULL OR s.finished_at >= ${since})
    ),
    counted AS (
      SELECT s.id, s.task_id, s.owner_id, s.provider, coalesce(s.engine, s.provider) AS engine, s.model,
             s.created_at, s.finished_at, ${releaseWasFailureSql('s')} AS run_failed,
             row_number() OVER history AS ordinal,
             lead(s.created_at) OVER history AS next_created_at
        FROM session s
        JOIN in_window w ON w.task_id = s.task_id
       WHERE s.starts_task_work AND NOT ${notCountedSql('s')}
      WINDOW history AS (PARTITION BY s.task_id ORDER BY s.created_at, s.id)
    ),
    first_runs AS (
      SELECT c.owner_id, c.provider, c.engine, coalesce(c.model, d.model) AS model, c.created_at, c.finished_at,
             d.level, d.pick_level, d.trial_arm, d.trial_row_id, d.features->>'tierSource' AS tier_source,
             t.completion_criterion::text AS completion_criterion, t.acceptance_command IS NOT NULL AS has_command,
             CASE WHEN t.status = 'DONE' THEN 'done'
                  WHEN t.status = 'CANCELLED' OR t.superseded_at IS NOT NULL THEN 'gone'
                  ELSE 'open' END AS task_state,
             (c.run_failed OR EXISTS (
               SELECT 1 FROM task v
                WHERE v.owner_id = c.owner_id AND v.verifies_task_id = c.task_id
                  AND v.verdict = 'FAIL' AND v.updated_at >= c.created_at
                  AND (c.next_created_at IS NULL OR v.updated_at < c.next_created_at)
             ) OR EXISTS (
               SELECT 1 FROM task_evidence_decision e
                WHERE e.owner_id = c.owner_id AND e.task_id = c.task_id
                  AND e.decision = 'SEND_BACK' AND e.decided_at >= c.created_at
                  AND (c.next_created_at IS NULL OR e.decided_at < c.next_created_at)
             )) AS failed,
             c.next_created_at IS NOT NULL AS followed
        FROM counted c
        JOIN task t ON t.id = c.task_id AND t.model IS NULL AND t.verifies_task_id IS NULL AND NOT t.is_foreman
        JOIN task_route_decision d ON d.session_id = c.id AND d.task_id = c.task_id
                                  AND d.applied AND d.pick_level IS NOT NULL
       WHERE c.ordinal = 1 AND (c.finished_at IS NULL OR c.finished_at >= ${since})
    )
    SELECT true AS applied, level, pick_level AS "pickLevel", trial_arm AS "trialArm", trial_row_id AS "trialRowId",
           provider, engine, model, completion_criterion AS "completionCriterion",
           has_command AS "hasAcceptanceCommand", tier_source AS "tierSource",
           failed, followed, task_state AS task,
           ${daysBefore('created_at')} AS "startedDaysAgo", ${daysBefore('finished_at')} AS "endedDaysAgo",
           count(*)::int AS runs, array_agg(DISTINCT owner_id::text) AS "ownerIds"
      FROM first_runs
     GROUP BY level, pick_level, trial_arm, trial_row_id, provider, engine, model, completion_criterion, has_command,
              tier_source, failed, followed, task_state, 15, 16
     ORDER BY level, pick_level, provider, engine, model, 15, 16
  `);
  const [first] = await db.$queryRaw<Array<{ at: Date | null }>>(Prisma.sql`
    SELECT min(created_at) AS at FROM task_route_decision WHERE pick_level IS NOT NULL
  `);
  return { groups, evidenceDays: first?.at ? (now.getTime() - first.at.getTime()) / DAY_MS : null };
}

/** One SubAgent rating of the window: the model the rated run's result came from, the rater's model, the score. */
export interface TierRating {
  engine: string;
  model: string;
  rater: string;
  score: number;
  ageDays: number;
}

/**
 * The SubAgent ratings of the window, across owners, for the brake on the gate (§3.5): every rated run with the model
 * its result came from, as the Model tiers view reads it (ranOn). A rating never moves a row; the evidence module
 * says which rows these stop from being tried higher. No owner and no run is read out; reads only.
 */
export async function readTierRatings(db: Prisma.TransactionClient, now = new Date()): Promise<TierRating[]> {
  const since = new Date(now.getTime() - EVIDENCE_WINDOW_DAYS * DAY_MS);
  const rated = await db.$queryRaw<QualityRunRow[]>(Prisma.sql`
    SELECT r.attempts->-1->>'engine' AS "attemptEngine", r.attempts->-1->>'provider' AS "attemptProvider",
           r.attempts->-1->>'model' AS "attemptModel",
           r.decision->>'applied' AS applied, r.decision->>'engine' AS "decisionEngine",
           r.decision->>'provider' AS "decisionProvider", r.decision->>'model' AS "decisionModel",
           r.decision->>'runModel' AS "runModel",
           s.engine AS "parentEngine", s.provider AS "parentProvider", s.model AS "parentModel",
           r.rating_score AS "ratingScore", r.rated_at AS "ratedAt",
           r.rater_engine AS "raterEngine", r.rater_provider AS "raterProvider", r.rater_model AS "raterModel"
      FROM subagent_run r
      JOIN session s ON s.id = r.session_id
     WHERE r.rating_score IS NOT NULL AND r.rated_at >= ${since}
  `);
  return rated.flatMap((row) => {
    const ran = ranOn(row);
    if (!ran || row.ratingScore === null || !row.ratedAt) return [];
    return [{
      engine: ran.engine, model: ran.model, rater: row.raterModel ?? '', score: row.ratingScore,
      ageDays: (now.getTime() - row.ratedAt.getTime()) / DAY_MS,
    }];
  });
}
