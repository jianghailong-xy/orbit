import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictException } from '@nestjs/common';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from '../accounts/billing-switch';
import { PLAN_LIMIT } from '../accounts/billing-limits';
import { periodFrom } from '../accounts/billing';
import type { PrismaService } from '../prisma/prisma.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { RunnersService } from './runners.service';

/**
 * Neither registration door speaks for the machine. A runner's status is what it last said about itself and its last
 * beat is its own, so a browser approval and a token registration write neither: a machine not yet running reads
 * offline, not online on a stamp nobody beat (the first workspace rehearsal's F1, task 34pLtXwjTWRAHNTdIy9Kz).
 * Held here as well as in runner-device-enrollment.pg.spec.ts because the merge check runs these.
 */

const OWNER = '11111111-1111-4111-8111-111111111111';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const FUTURE = new Date(Date.now() + 600_000);

type Row = Record<string, unknown>;

function runnerWrites(existing: Row | null) {
  const creates: Row[] = [];
  const updates: Row[] = [];
  const runner = {
    findFirst: async () => existing,
    create: async ({ data }: { data: Row }) => {
      creates.push(data);
      return { id: RUNNER_ID, ...data };
    },
    update: async ({ data }: { data: Row }) => {
      updates.push(data);
      return { id: RUNNER_ID, ...data };
    },
  };
  return { runner, creates, updates };
}

function approvalHarness(existing: Row | null) {
  const writes = runnerWrites(existing);
  const enrollment = {
    id: 'enrollment', status: 'PENDING', name: 'lab-mac', hostname: 'lab-mac', labels: [], maxConcurrent: 4, version: '0.1.250',
    workDir: '/home/orbit/code/app', approvedById: null, expiresAt: FUTURE,
  };
  const prisma = {
    $transaction: async (work: (tx: object) => unknown): Promise<unknown> => work(prisma),
    runner: writes.runner,
    deviceEnrollment: {
      findUnique: async () => enrollment,
      updateMany: async () => ({ count: 1 }),
      update: async () => ({}),
    },
  } as unknown as PrismaService;
  return { service: new RunnersService(prisma), ...writes };
}

function tokenHarness(existing: Row | null) {
  const writes = runnerWrites(existing);
  const prisma = {
    $transaction: async (work: (tx: object) => unknown): Promise<unknown> => work(prisma),
    // The account the token registers into is a person's own.
    account: { findUnique: async () => ({ kind: 'PERSONAL' }) },
    runner: writes.runner,
    enrollmentToken: {
      findUnique: async () => ({ id: 'token', ownerId: OWNER, usedAt: null, expiresAt: null }),
      update: async () => ({}),
    },
  } as never;
  const controller = new RunnerApiController(
    prisma,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { controller, ...writes };
}

const SAYS_NOTHING = (data: Row) => {
  assert.equal('status' in data, false, 'a registration writes no status');
  assert.equal('lastHeartbeatAt' in data, false, 'a registration writes no beat');
};

test('approving mints a runner that has said nothing yet: the column defaults leave it OFFLINE, never heard from', async () => {
  const h = approvalHarness(null);
  await h.service.approveDeviceEnrollment(OWNER, 'ABCD-1234');
  assert.equal(h.creates.length, 1);
  SAYS_NOTHING(h.creates[0]);
  assert.equal(h.creates[0].registerDir, '/home/orbit/code/app');
});

test('approving a machine again re-issues its credential and leaves what its beats said', async () => {
  const h = approvalHarness({ id: RUNNER_ID, status: 'ONLINE' });
  await h.service.approveDeviceEnrollment(OWNER, 'ABCD-1234');
  assert.equal(h.updates.length, 1);
  SAYS_NOTHING(h.updates[0]);
  assert.equal(typeof h.updates[0].tokenHash, 'string');
});

test('a token registration says as little, for a new machine and one registered again', async () => {
  for (const existing of [null, { id: RUNNER_ID, status: 'ONLINE' }]) {
    const h = tokenHarness(existing);
    await h.controller.register({ enrollmentToken: 'token', name: 'lab-mac', hostname: 'lab-mac', workDir: '/srv/build' } as never);
    const [data] = existing ? h.updates : h.creates;
    SAYS_NOTHING(data);
    assert.equal(data.registerDir, '/srv/build');
  }
});

function withBillingEnv<T>(enabled: string | undefined, limits: string | undefined, fn: () => Promise<T>): Promise<T> {
  const prevEnabled = process.env[BILLING_ENABLED_ENV];
  const prevLimits = process.env[BILLING_LIMITS_ENV];
  if (enabled === undefined) delete process.env[BILLING_ENABLED_ENV];
  else process.env[BILLING_ENABLED_ENV] = enabled;
  if (limits === undefined) delete process.env[BILLING_LIMITS_ENV];
  else process.env[BILLING_LIMITS_ENV] = limits;
  return fn().finally(() => {
    if (prevEnabled === undefined) delete process.env[BILLING_ENABLED_ENV];
    else process.env[BILLING_ENABLED_ENV] = prevEnabled;
    if (prevLimits === undefined) delete process.env[BILLING_LIMITS_ENV];
    else process.env[BILLING_LIMITS_ENV] = prevLimits;
  });
}

function billedHarness(opts: {
  existing: Row | null;
  registeredCount: number;
  kind?: 'PERSONAL' | 'TEAM';
  proActive?: boolean;
}) {
  const writes = runnerWrites(opts.existing);
  const records: Row[] = [];
  let deviceClaims = 0;
  let tokenBurns = 0;
  const now = new Date();
  const billing = opts.proActive
    ? {
        id: 'ba',
        currency: 'USD' as const,
        spendCapMicros: null,
        periods: [{ id: 'bp', ...periodFrom({ plan: 'PRO', seats: null, currency: 'USD', anchorDay: now.getUTCDate() }, new Date(now.getTime() - 60_000)) }],
      }
    : null;
  const enrollment = {
    id: 'enrollment', status: 'PENDING', name: 'third-box', hostname: 'third-box', labels: [], maxConcurrent: 4, version: '0.1.250',
    workDir: '/home/orbit/code/app', approvedById: null, expiresAt: FUTURE,
  };
  const prisma = {
    $transaction: async (work: (tx: object) => unknown): Promise<unknown> => work(prisma),
    $queryRaw: async () => [{ id: OWNER }],
    account: {
      findUnique: async () => ({ kind: opts.kind ?? 'PERSONAL' }),
      findUniqueOrThrow: async () => ({ kind: opts.kind ?? 'PERSONAL', billing }),
    },
    runner: {
      ...writes.runner,
      count: async () => opts.registeredCount,
    },
    billingLimitRecord: {
      create: async ({ data }: { data: Row }) => {
        records.push(data);
        return { id: 'blr', ...data };
      },
    },
    activity: { create: async () => ({}) },
    deviceEnrollment: {
      findUnique: async () => enrollment,
      updateMany: async () => ((deviceClaims += 1), { count: 1 }),
      update: async () => ({}),
    },
    enrollmentToken: {
      findUnique: async () => ({ id: 'token', ownerId: OWNER, usedAt: null, expiresAt: null }),
      update: async () => ((tokenBurns += 1), {}),
    },
  } as unknown as PrismaService;
  const service = new RunnersService(prisma);
  const controller = new RunnerApiController(prisma, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  return {
    service,
    controller,
    records,
    get deviceClaims() { return deviceClaims; },
    get tokenBurns() { return tokenBurns; },
    ...writes,
  };
}

test('Free allows up to 2 registered machines when enforced, keeps existing re-registrations working, and leaves Pro/Team unlimited', async () => {
  await withBillingEnv('true', 'enforce', async () => {
    // 2nd machine on Free succeeds.
    const second = billedHarness({ existing: null, registeredCount: 1 });
    await second.service.approveDeviceEnrollment(OWNER, 'ABCD-1234');
    assert.equal(second.creates.length, 1);

    // 3rd distinct machine on Free is refused 409 PLAN_LIMIT without claiming the device code or burning the token.
    const thirdDevice = billedHarness({ existing: null, registeredCount: 2 });
    await assert.rejects(
      thirdDevice.service.approveDeviceEnrollment(OWNER, 'ABCD-1234'),
      (err: unknown) => err instanceof ConflictException
        && (err.getResponse() as { code?: string; reason?: string }).code === PLAN_LIMIT
        && (err.getResponse() as { reason?: string }).reason === 'OVER_PLAN',
    );
    assert.equal(thirdDevice.creates.length, 0);
    assert.equal(thirdDevice.deviceClaims, 0, 'device code stays PENDING when refused');

    const thirdToken = billedHarness({ existing: null, registeredCount: 2 });
    await assert.rejects(
      thirdToken.controller.register({ enrollmentToken: 'token', name: 'third-box', hostname: 'third-box' } as never),
      (err: unknown) => err instanceof ConflictException
        && (err.getResponse() as { code?: string }).code === PLAN_LIMIT,
    );
    assert.equal(thirdToken.creates.length, 0);
    assert.equal(thirdToken.tokenBurns, 0, 'enrollment token is not burned when refused');

    // Re-registering an existing machine by name still works even at 2 or 3 (after Pro downgrade).
    for (const count of [2, 3]) {
      const reregDevice = billedHarness({ existing: { id: RUNNER_ID, status: 'ONLINE' }, registeredCount: count });
      await reregDevice.service.approveDeviceEnrollment(OWNER, 'ABCD-1234');
      assert.equal(reregDevice.updates.length, 1);

      const reregToken = billedHarness({ existing: { id: RUNNER_ID, status: 'ONLINE' }, registeredCount: count });
      await reregToken.controller.register({ enrollmentToken: 'token', name: 'third-box', hostname: 'third-box' } as never);
      assert.equal(reregToken.updates.length, 1);
    }

    // Pro and Team register a 3rd+ machine with no cap.
    const pro = billedHarness({ existing: null, registeredCount: 5, proActive: true });
    await pro.controller.register({ enrollmentToken: 'token', name: 'sixth-box', hostname: 'sixth-box' } as never);
    assert.equal(pro.creates.length, 1);

    const team = billedHarness({ existing: null, registeredCount: 5, kind: 'TEAM' });
    await team.service.approveDeviceEnrollment(OWNER, 'ABCD-1234');
    assert.equal(team.creates.length, 1);
  });

  // Record-only mode allows the 3rd machine on Free and records REGISTERED_RUNNER OVER_PLAN.
  await withBillingEnv('true', 'record', async () => {
    const rec = billedHarness({ existing: null, registeredCount: 2 });
    await rec.controller.register({ enrollmentToken: 'token', name: 'third-box', hostname: 'third-box' } as never);
    assert.equal(rec.creates.length, 1);
    assert.deepEqual(rec.records, [{
      accountId: OWNER,
      asked: 'REGISTERED_RUNNER',
      runnerId: RUNNER_ID,
      outcome: 'REFUSED',
      reason: 'OVER_PLAN',
      cpu: 0,
    }]);
  });
});
