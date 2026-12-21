import assert from 'node:assert/strict';
import test from 'node:test';

import {
  INTEGRATION_JOB_CLAIM,
  MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS,
  SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
} from '../projects/project-integration-job';
import { dispatchIntegrationJobs } from './integration-job-relay';

function renderRawQuery(args: unknown[]): { text: string; values: unknown[] } {
  const [first] = args;
  if (first && typeof first === 'object' && 'strings' in first && 'values' in first) {
    const sql = first as { strings: readonly string[]; values: readonly unknown[] };
    return { text: sql.strings.join('?'), values: [...sql.values] };
  }
  return { text: String(first), values: args.slice(1) };
}

test('integration job claimOne enforces runner-level concurrent RUNNING cap for managed and self-hosted runners', async () => {
  const queries: Array<{ text: string; values: unknown[] }> = [];
  const prisma = {
    $queryRaw: async (...args: unknown[]) => {
      queries.push(renderRawQuery(args));
      return [];
    },
  };

  const runnerId = '019a0000-0000-7000-8000-000000000001';
  const leaseOwner = '019a0000-0000-7000-8000-000000000002';

  const handed = await dispatchIntegrationJobs(prisma as never, {
    runnerId,
    leaseOwner,
    draining: false,
    capabilities: [INTEGRATION_JOB_CLAIM],
  });
  assert.deepEqual(handed, []);

  const claim = queries.find((q) => /UPDATE "project_integration_job" j/.test(q.text));
  assert.ok(claim, 'expected claimOne UPDATE query');
  assert.match(
    claim.text,
    /SELECT count\(\*\)\s+FROM "project_integration_job" active\s+WHERE active\."runner_id" = \?::uuid\s+AND active\."state" = 'RUNNING'\s+AND active\."heartbeat_at" >= \?/,
    'claimOne must count non-stale RUNNING integration jobs on the runner',
  );
  assert.match(
    claim.text,
    /WHEN EXISTS \(SELECT 1 FROM "managed_runner" mr WHERE mr\."runner_id" = \?::uuid\)\s+THEN \?/,
    'claimOne must cap managed runners separately from self-hosted runners',
  );
  assert.ok(
    claim.values.includes(MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS),
    `expected managed runner cap (${MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS}) in bound values`,
  );
  assert.ok(
    claim.values.includes(SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS),
    `expected self-hosted runner cap (${SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS}) in bound values`,
  );
});
