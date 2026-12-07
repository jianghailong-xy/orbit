import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The Automatic switch's column, for PostgreSQL specs that replay the Manual era over a database
 * migrated to the head.
 *
 * Migration 2225 dropped `project.coordinator_enabled` and took `LEGACY_AUTOMATIC_OFF` out of
 * `project_paused_shape`. A spec that replays 2210 (or seeds the rows a Manual project left) needs
 * the schema as it stood before 2225: `putBackAutomaticSwitchColumn` restores the column (every row
 * on, as 2210 left them) and 2195's CHECK, and `dropAutomaticSwitchColumnAgain` runs the shipped
 * 2225 file to take them out again, so the rest of the spec, and every spec after it, meets the head
 * schema. Both run over every project in the database, so a spec that uses them is a file of its
 * own or does it last.
 */
type Sql = { query(text: string): Promise<unknown> };

const MIGRATION_2225 = path.resolve(
  __dirname, '../../prisma/migrations/2225_drop_project_coordinator_enabled/migration.sql');

export async function putBackAutomaticSwitchColumn(sql: Sql): Promise<void> {
  await sql.query(`ALTER TABLE "project"
    ADD COLUMN "coordinator_enabled" BOOLEAN NOT NULL DEFAULT true,
    DROP CONSTRAINT "project_paused_shape",
    ADD CONSTRAINT "project_paused_shape" CHECK (
      ("paused_at" IS NULL AND "paused_reason" IS NULL)
      OR (
        "paused_at" IS NOT NULL
        AND "paused_reason" IN ('OWNER', 'LEGACY_AUTOMATIC_OFF', 'COORDINATOR_ENDED')
        AND "started_at" IS NOT NULL
      )
    )`);
}

export async function dropAutomaticSwitchColumnAgain(sql: Sql): Promise<void> {
  await sql.query(readFileSync(MIGRATION_2225, 'utf8'));
}
