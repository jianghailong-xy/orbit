// DATABASE_URL=<read-only reporting database> node scripts/help-ask-session-recovery.mjs <stage-1 rollout ISO timestamp>
// Compare equal periods on either side of rollout. Session turns have a durable recovery timestamp;
// a machine's latest heartbeat cannot establish when it first came back in a historical window.
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { toUuid } from '@orbit/shared';

const HALF_HOUR = 30 * 60 * 1000;
const WEEK = 7 * 24 * 60 * 60 * 1000;

export async function sessionRecovery(db, rollout, now = new Date()) {
  if (!Number.isFinite(rollout.getTime())) throw new Error('Supply the rollout timestamp, including its time zone.');
  const span = Math.max(0, Math.min(WEEK, now - rollout - HALF_HOUR));
  const cut = rollout.toISOString();
  // Both cohorts have the same follow-up time. Stage 0 follow-up must finish before rollout.
  const { rows } = await db.query(`
    SELECT owner_id, origin->>'objectId' AS id, created_at AT TIME ZONE 'UTC' AS opened,
           CASE WHEN created_at < ($1::timestamptz AT TIME ZONE 'UTC') THEN 'before' ELSE 'after' END AS cohort
      FROM help_ask_conversation
     WHERE origin->>'objectKind' = 'session' AND origin->>'objectId' IS NOT NULL
       AND ((created_at >= ($2::timestamptz AT TIME ZONE 'UTC') AND created_at < ($3::timestamptz AT TIME ZONE 'UTC')
             AND origin->>'surface' <> 'failure-card' AND origin->>'failureKind' IS NOT NULL)
         OR (created_at >= ($1::timestamptz AT TIME ZONE 'UTC') AND created_at < ($4::timestamptz AT TIME ZONE 'UTC')
             AND origin->>'surface' = 'failure-card'))
     ORDER BY created_at`, [cut, new Date(+rollout - HALF_HOUR - span).toISOString(),
    new Date(+rollout - HALF_HOUR).toISOString(), new Date(+rollout + span).toISOString()]);
  // Stage 0 stored the route id; newer cards may carry a UUID. Count each failed session once per cohort.
  const objects = new Map();
  for (const row of rows) {
    let id;
    try { id = toUuid(row.id); } catch { continue; }
    const key = [row.cohort, row.owner_id, id].join('/');
    if (!objects.has(key)) objects.set(key, { ...row, id });
  }
  const result = await db.query(`
    WITH observed AS (
      SELECT a.cohort, EXISTS (
        SELECT 1 FROM conversation_turn t
         WHERE t.session_id = s.id AND t.kind = 'message' AND t.outcome = 'ANSWERED'
           AND t.answered_at > a.opened AT TIME ZONE 'UTC'
           AND t.answered_at <= (a.opened AT TIME ZONE 'UTC') + interval '30 minutes'
      ) AS recovered
        FROM jsonb_to_recordset($1::jsonb) a(cohort text, owner_id uuid, id uuid, opened timestamptz)
        JOIN session s ON s.id = a.id AND s.owner_id = a.owner_id
    )
    SELECT c.cohort, count(o.cohort)::int AS observed,
           count(*) FILTER (WHERE o.recovered)::int AS recovered,
           round(100.0 * count(*) FILTER (WHERE o.recovered) / nullif(count(o.cohort), 0), 1)::float AS percent
      FROM (VALUES ('before'), ('after')) c(cohort) LEFT JOIN observed o USING (cohort)
     GROUP BY c.cohort ORDER BY c.cohort DESC`, [JSON.stringify([...objects.values()])]);
  return result.rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    console.table(await sessionRecovery(db, new Date(process.argv[2])));
  } finally {
    await db.end();
  }
}
