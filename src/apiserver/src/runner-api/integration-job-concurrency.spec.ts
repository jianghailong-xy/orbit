import assert from 'node:assert/strict';
import test from 'node:test';

import {
  FAST_LANE_INTEGRATION_JOB_KINDS,
  FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS,
  INTEGRATION_JOB_CLAIM,
  INTEGRATION_OBSERVE_CLAIM,
  MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS,
  SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
  isFastLaneIntegrationJobKind,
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

test('FAST_LANE_INTEGRATION_JOB_KINDS and isFastLaneIntegrationJobKind classify git control jobs cleanly', () => {
  assert.deepEqual(
    [...FAST_LANE_INTEGRATION_JOB_KINDS],
    ['STAGE_TASK', 'PREPARE_CANDIDATE', 'LAND_CANDIDATE', 'OBSERVE_LANDING'],
  );
  assert.equal(FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS, 2);
  for (const kind of FAST_LANE_INTEGRATION_JOB_KINDS) {
    assert.equal(isFastLaneIntegrationJobKind(kind), true, `${kind} must be fast-lane`);
  }
  for (const kind of ['LANDING_STEP_SHELL', 'LAND_TASK', 'CHECK_PROMOTION', 'LAND_PROMOTION']) {
    assert.equal(isFastLaneIntegrationJobKind(kind), false, `${kind} must remain in normal/heavy pool`);
  }
});

test('integration job claimOne enforces separate fast-lane (+2) and normal runner concurrency pools and prioritizes fast-lane kinds', async () => {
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
    /c\."kind" = ANY\(\?::text\[\]\)\s+AND \(\s+SELECT count\(\*\)\s+FROM "project_integration_job" active\s+WHERE active\."runner_id" = \?::uuid\s+AND active\."state" = 'RUNNING'\s+AND active\."heartbeat_at" >= \?\s+AND active\."kind" = ANY\(\?::text\[\]\)\s+\) < \?/,
    'claimOne must enforce a dedicated fast-lane concurrency pool counting only fast-lane jobs',
  );
  assert.match(
    claim.text,
    /NOT \(c\."kind" = ANY\(\?::text\[\]\)\)\s+AND \(\s+SELECT count\(\*\)\s+FROM "project_integration_job" active\s+WHERE active\."runner_id" = \?::uuid\s+AND active\."state" = 'RUNNING'\s+AND active\."heartbeat_at" >= \?\s+AND NOT \(active\."kind" = ANY\(\?::text\[\]\)\)\s+\) < CASE/,
    'claimOne must enforce the normal/heavy concurrency pool counting only non-fast-lane jobs',
  );
  assert.match(
    claim.text,
    /WHEN EXISTS \(SELECT 1 FROM "managed_runner" mr WHERE mr\."runner_id" = \?::uuid\)\s+THEN \?/,
    'claimOne must cap managed runners separately from self-hosted runners',
  );
  assert.match(
    claim.text,
    /ORDER BY CASE WHEN c\."kind" = ANY\(\?::text\[\]\) THEN 0 ELSE 1 END,\s+c\."created_at", c\."id"/,
    'claimOne must prioritize fast-lane kinds ahead of normal/heavy kinds',
  );
  assert.ok(
    claim.values.includes(FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS),
    `expected fast-lane cap (${FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS}) in bound values`,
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

test('dispatchIntegrationJobs with observe capability checks fast-lane work, then OBSERVE_LANDING (fast-lane capped), then normal work', async () => {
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
    capabilities: [INTEGRATION_JOB_CLAIM, INTEGRATION_OBSERVE_CLAIM],
  });
  assert.deepEqual(handed, []);

  const claims = queries.filter((q) => /UPDATE "project_integration_job" j/.test(q.text));
  assert.equal(claims.length, 3, 'expected fast-lane claimOne, claimObservation, then normal claimOne');
  assert.match(claims[1].text, /WHERE c\."kind" = 'OBSERVE_LANDING'/);
  assert.match(
    claims[1].text,
    /AND active\."kind" = ANY\(\?::text\[\]\)\s+\) < \?/,
    'claimObservation must share the runner fast-lane concurrency cap',
  );
  assert.ok(
    claims[1].values.includes(FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS),
    'claimObservation must bind FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS',
  );
});
