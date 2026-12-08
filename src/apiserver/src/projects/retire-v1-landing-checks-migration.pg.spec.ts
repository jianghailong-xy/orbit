import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { Client } from 'pg';

import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const SCHEMA_PATH = path.join(REPO_ROOT, 'src/apiserver/prisma/schema.prisma');
const MIGRATION_PATH = path.join(
  REPO_ROOT,
  'src/apiserver/prisma/migrations/2254_retire_v1_landing_checks/migration.sql',
);
const DOWN_PATH = path.join(REPO_ROOT, 'scripts/retire-v1-landing-checks-down.sql');

const RETIRED_CODEBASE_COLUMNS = [
  'landing_check_command',
  'landing_check_timeout_seconds',
  'landing_check_none',
  'landing_check_set_by',
  'landing_check_set_by_session_id',
  'landing_check_set_at',
  'merge_check_command',
  'merge_check_timeout_seconds',
] as const;

const RETIRED_TASK_COLUMNS = [
  'landing_check_exempt',
  'landing_check_exempt_reason',
  'landing_check_exempt_by_session_id',
  'landing_check_exempt_owner_set_at',
] as const;

test('schema.prisma has zero references to retired v1 landing check columns', () => {
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  for (const col of [...RETIRED_CODEBASE_COLUMNS, ...RETIRED_TASK_COLUMNS]) {
    assert.ok(!schema.includes(col), `schema.prisma still references retired column ${col}`);
  }
  for (const field of [
    'landingCheckCommand',
    'landingCheckTimeoutSeconds',
    'landingCheckNone',
    'landingCheckSetBy',
    'landingCheckSetBySessionId',
    'landingCheckSetAt',
    'mergeCheckCommand',
    'mergeCheckTimeoutSeconds',
    'landingCheckExempt',
    'landingCheckExemptReason',
    'landingCheckExemptBySessionId',
    'landingCheckExemptOwnerSetAt',
  ]) {
    assert.ok(!schema.includes(field), `schema.prisma still references retired field ${field}`);
  }
});

test('2254_retire_v1_landing_checks backfills merge_check_command into hard_guardrails, drops columns, and is idempotent',
  { skip, timeout: 120_000 }, async () => {
    assertCoordinatorPgUrlIsIsolated(URL);
    const client = new Client({ connectionString: URL, connectionTimeoutMillis: 2_000 });
    await client.connect();
    try {
      await verifyCoordinatorPgIdentity(client);

      const migrationSql = readFileSync(MIGRATION_PATH, 'utf8');
      const downSql = readFileSync(DOWN_PATH, 'utf8');

      // Verify current migrated schema already dropped all 12 columns.
      const existing = await client.query<{ table_name: string; column_name: string }>(`
        SELECT table_name, column_name
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND (
             (table_name = 'project_codebase' AND column_name = ANY($1::text[]))
             OR (table_name = 'task' AND column_name = ANY($2::text[]))
           )
      `, [[...RETIRED_CODEBASE_COLUMNS], [...RETIRED_TASK_COLUMNS]]);
      assert.deepEqual(existing.rows, [], 'migrated DB must have none of the 12 retired columns');

      // Re-run 2254 inside a rolled-back transaction after restoring the legacy columns via the down script
      // to verify backfill behavior (insert, unsealed append, sealed untouched, idempotency) and clean drop.
      await client.query('BEGIN');
      try {
        await client.query(downSql);

        const ownerId = randomUUID();
        await client.query(
          `INSERT INTO "user" ("id", "email", "name", "password_hash") VALUES ($1::uuid, $2, 'Retire Test', 'hash')`,
          [ownerId, `retire-v1-${ownerId}@example.invalid`],
        );

        const pNoPolicy = randomUUID();
        const pUnsealed = randomUUID();
        const pSealed = randomUUID();
        for (const [id, title] of [
          [pNoPolicy, 'No policy yet'],
          [pUnsealed, 'Unsealed draft policy'],
          [pSealed, 'Owner-sealed policy'],
        ] as const) {
          await client.query(
            `INSERT INTO "project" ("id", "owner_id", "title", "updated_at") VALUES ($1::uuid, $2::uuid, $3, now())`,
            [id, ownerId, title],
          );
          await client.query(
            `INSERT INTO "project_codebase" (
               "id", "project_id", "owner_id", "slot", "canonical_repo_url",
               "upstream_ref", "integration_ref", "ref_authority",
               "merge_check_command", "merge_check_timeout_seconds",
               "landing_check_command", "updated_at"
             ) VALUES (
               $1::uuid, $2::uuid, $3::uuid, 'primary', $4,
               'refs/heads/main', 'refs/heads/main', 'REMOTE',
               $5, 900, 'npm run fast', now()
             )`,
            [
              randomUUID(),
              id,
              ownerId,
              `https://example.invalid/org/${id}`,
              id === pNoPolicy
                ? '  npm run legacy-a  '
                : id === pUnsealed
                  ? 'npm run legacy-b'
                  : 'npm run legacy-sealed-ignored',
            ],
          );
        }

        await client.query(
          `INSERT INTO "project_landing_policy" (
             "id", "project_id", "owner_id", "authority", "policy_text",
             "hard_guardrails", "policy_revision", "confirmed_at", "confirmed_by_user_id", "updated_at"
           ) VALUES
           ($1::uuid, $2::uuid, $3::uuid, 'ASK_OWNER', 'Draft rules',
            '[{"kind":"REQUIRE_GITHUB_PR"}]'::jsonb, 1, NULL, NULL, now()),
           ($4::uuid, $5::uuid, $3::uuid, 'AUTOMATIC', 'Sealed owner rules',
            '[]'::jsonb, 2, now(), $3::uuid, now())`,
          [randomUUID(), pUnsealed, ownerId, randomUUID(), pSealed],
        );

        // Execute 2254 once, then a second time to verify idempotency.
        await client.query(migrationSql);
        await client.query(migrationSql);

        const policies = await client.query<{
          project_id: string;
          authority: string;
          confirmed_at: Date | null;
          hard_guardrails: unknown;
        }>(
          `SELECT "project_id"::text, "authority", "confirmed_at", "hard_guardrails"
             FROM "project_landing_policy"
            WHERE "project_id" = ANY($1::uuid[])`,
          [[pNoPolicy, pUnsealed, pSealed]],
        );
        const byProject = new Map(policies.rows.map((r) => [r.project_id, r]));

        // 1. Project with no policy row got an unsealed row carrying the trimmed legacy command.
        assert.equal(byProject.get(pNoPolicy)?.authority, 'ASK_OWNER');
        assert.equal(byProject.get(pNoPolicy)?.confirmed_at, null);
        assert.deepEqual(byProject.get(pNoPolicy)?.hard_guardrails, [
          { kind: 'SHELL', name: 'Legacy merge check', command: 'npm run legacy-a' },
        ]);

        // 2. Unsealed policy row preserved its existing guardrail and appended the legacy command.
        assert.deepEqual(byProject.get(pUnsealed)?.hard_guardrails, [
          { kind: 'REQUIRE_GITHUB_PR' },
          { kind: 'SHELL', name: 'Legacy merge check', command: 'npm run legacy-b' },
        ]);

        // 3. Sealed policy row (confirmed_at IS NOT NULL) was NOT mutated (D1).
        assert.deepEqual(byProject.get(pSealed)?.hard_guardrails, []);

        // 4. All 12 columns are gone again.
        const after = await client.query<{ table_name: string; column_name: string }>(`
          SELECT table_name, column_name
            FROM information_schema.columns
           WHERE table_schema = 'public'
             AND (
               (table_name = 'project_codebase' AND column_name = ANY($1::text[]))
               OR (table_name = 'task' AND column_name = ANY($2::text[]))
             )
        `, [[...RETIRED_CODEBASE_COLUMNS], [...RETIRED_TASK_COLUMNS]]);
        assert.deepEqual(after.rows, []);
      } finally {
        await client.query('ROLLBACK');
      }
    } finally {
      await client.end();
    }
  });
