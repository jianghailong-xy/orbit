/**
 * Pricing plan limit alignment against a real migrated PostgreSQL:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/plan-limits-alignment.pg.spec.ts
 *
 *  (1) Registered self-managed machines (`FREE_REGISTERED_RUNNER_LIMIT = 2`):
 *      - Free allows 2 registered self-managed machines (ignoring Cloud Machines in `managed_runner`);
 *      - On the 3rd new machine, `ORBIT_BILLING_LIMITS=enforce` throws `409 PLAN_LIMIT` (`OVER_PLAN`), while `record`
 *        returns `true` and writes `asked = 'REGISTERED_RUNNER'` to `billing_limit_record` (migration 2548 CHECK);
 *      - After Pro -> Free downgrade with 3 existing machines, existing ones remain and `enforce` blocks only a 4th new one;
 *      - Pro and Team accounts are unrestricted, and `ORBIT_BILLING_ENABLED` off imposes no limit.
 *  (2) Cloud Machine tier sizing (`PLAN_CLOUD_MACHINE_SIZES`):
 *      - Free personal: 2 cores / 4 GiB / 256 GiB disk;
 *      - Pro personal: 4 cores / 8 GiB / 512 GiB disk;
 *      - Team seat (`teamShared = false`): 4 cores / 8 GiB / 512 GiB disk;
 *      - Shared Team Cloud Machine (`teamShared = true`): 8 cores / 16 GiB / 1 TiB disk;
 *      - Explicit administrator `sizeCpuMillis / sizeMemoryMiB` override still takes precedence.
 *  (3) Personal Orbit Drive quotas (`PLAN_DRIVE_BYTES`):
 *      - Free personal: 50 GiB default; Pro personal: 500 GiB default;
 *      - `ORBIT_BILLING_LIMITS=record` unlocks Pro's 500 GiB without shrinking Free below deployment default;
 *      - Administrator custom and unlimited overrides take precedence, and `ORBIT_BILLING_ENABLED` off keeps deployment default.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { ConflictException } from '@nestjs/common';
import { FREE_REGISTERED_RUNNER_LIMIT, PLAN_CLOUD_MACHINE_SIZES, PLAN_DRIVE_BYTES } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { DriveQuotaService } from '../drive/drive-quota.service';
import type { DriveUsageStore } from '../drive/drive-usage.service';
import type { FilesService } from '../files/files.service';
import { managedPvcName } from '../managed-runners/managed-runner-resources';
import { effectiveDefaultSize, mappingSize, runnerVolumeBytes, withCloudMachineTier } from '../managed-runners/managed-runner-size';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import {
  checkRegisteredRunnerLimit,
  lockRegisteredRunnerAccount,
  PLAN_LIMIT,
  recordRegisteredRunnerLimit,
} from './billing-limits';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from './billing-switch';

const URL_ = process.env.COORDINATOR_PG_URL;
const GIB = 2 ** 30;
const TIB = 2 ** 40;

async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const prev = new Map<string, string | undefined>();
  for (const [k, v] of Object.entries(vars)) {
    prev.set(k, process.env[k]);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of prev.entries()) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('plan limits align across registered machines, Cloud Machine sizes, and personal Drive quotas', {
  skip: !URL_, concurrency: 1, timeout: 120_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const makePersonal = async () =>
    (await prisma.user.create({ data: { email: `plan-${randomUUID()}@plan-limits.invalid`, name: 'Plan User' } })).id;

  const makeTeam = async () => {
    const ownerId = await makePersonal();
    const team = await prisma.account.create({
      data: { id: randomUUID(), kind: 'TEAM', plan: 'TEAM', name: 'Plan Team', slug: `plan-team-${randomUUID().slice(0, 12)}`, seats: 3 },
    });
    await prisma.accountMember.create({ data: { accountId: team.id, userId: ownerId, role: 'OWNER' } });
    return { teamId: team.id, ownerId };
  };

  const startPro = async (accountId: string, endsOffsetDays = 29) => {
    const billing = await prisma.billingAccount.upsert({
      where: { accountId },
      update: {},
      create: { accountId, currency: 'USD' },
    });
    const startsAt = new Date(Date.now() - 86_400_000);
    const endsAt = new Date(Date.now() + endsOffsetDays * 86_400_000);
    return prisma.billingPeriod.create({
      data: {
        billingAccountId: billing.id,
        startsAt,
        endsAt,
        anchorDay: startsAt.getUTCDate(),
        plan: 'PRO',
        includedMillicoreMs: 360_000_000_000n,
        currency: 'USD',
        priceMicros: 15_000_000n,
        coreHourPriceMicros: 40_000n,
        renews: endsOffsetDays > 0,
      },
    });
  };

  const addSelfRunner = (ownerId: string, name: string) =>
    prisma.runner.create({ data: { ownerId, name, tokenHash: randomUUID() } });

  const addCloudRunner = async (ownerId: string, opts: { teamShared?: boolean; assignedToId?: string | null; seat?: number } = {}) => {
    const runner = await prisma.runner.create({
      data: { ownerId, name: opts.teamShared ? 'Team Cloud Machine' : `Cloud-${randomUUID().slice(0, 8)}`, tokenHash: randomUUID() },
    });
    return prisma.managedRunner.create({
      data: {
        ownerId,
        runnerId: runner.id,
        clusterKey: 'k3s-plan-test',
        namespace: 'orbit-cloud-test',
        pvcName: managedPvcName(runner.id),
        teamShared: opts.teamShared ?? false,
        assignedToId: opts.assignedToId ?? null,
        seat: opts.seat ?? (opts.teamShared ? 0 : 1),
      },
    });
  };

  await t.test('(1) Free limits registered self-managed machines to 2 (record vs enforce), ignoring Cloud Machines', async () => {
    const freeId = await makePersonal();
    // Cloud Machine in managed_runner does not count toward registered self-managed machines.
    await addCloudRunner(freeId);
    await addSelfRunner(freeId, 'macbook');

    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'enforce' }, async () => {
      // 1 self-managed machine < 2: second machine fits.
      await prisma.$transaction(async (tx) => {
        await lockRegisteredRunnerAccount(tx, freeId);
        assert.equal(await checkRegisteredRunnerLimit(tx, freeId), false);
      });
      await addSelfRunner(freeId, 'linux-workstation');

      // 2 self-managed machines == FREE_REGISTERED_RUNNER_LIMIT: 3rd new machine is refused under enforce.
      await assert.rejects(
        prisma.$transaction(async (tx) => {
          await lockRegisteredRunnerAccount(tx, freeId);
          await checkRegisteredRunnerLimit(tx, freeId);
        }),
        (err: unknown) => {
          assert.ok(err instanceof ConflictException);
          const body = err.getResponse() as { code?: string; reason?: string; message?: string };
          assert.equal(body.code, PLAN_LIMIT);
          assert.equal(body.reason, 'OVER_PLAN');
          assert.match(body.message ?? '', new RegExp(String(FREE_REGISTERED_RUNNER_LIMIT)));
          return true;
        },
      );
    });

    // Under record mode, the 3rd machine is allowed and writes asked = 'REGISTERED_RUNNER' to billing_limit_record.
    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'record' }, async () => {
      const third = await prisma.$transaction(async (tx) => {
        await lockRegisteredRunnerAccount(tx, freeId);
        const over = await checkRegisteredRunnerLimit(tx, freeId);
        assert.equal(over, true);
        const created = await tx.runner.create({ data: { ownerId: freeId, name: 'third-box', tokenHash: randomUUID() } });
        await recordRegisteredRunnerLimit(tx, freeId, created.id);
        return created;
      });
      const records = await prisma.billingLimitRecord.findMany({ where: { accountId: freeId, asked: 'REGISTERED_RUNNER' } });
      assert.equal(records.length, 1);
      assert.deepEqual(
        [records[0].runnerId, records[0].outcome, records[0].reason, records[0].cpu],
        [third.id, 'REFUSED', 'OVER_PLAN', 0],
      );
    });

    // With 3 existing machines on Free (as after a Pro -> Free downgrade), existing rows remain and enforce blocks a 4th.
    assert.equal(await prisma.runner.count({ where: { ownerId: freeId, managedRunner: { is: null } } }), 3);
    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'enforce' }, async () => {
      await assert.rejects(prisma.$transaction((tx) => checkRegisteredRunnerLimit(tx, freeId)));

      // Upgrading to Pro lifts the limit immediately.
      const period = await startPro(freeId);
      assert.equal(await prisma.$transaction((tx) => checkRegisteredRunnerLimit(tx, freeId)), false);

      // Ending Pro returns the account to Free: existing 3 machines stay, new 4th is blocked again.
      await prisma.billingPeriod.update({
        where: { id: period.id },
        data: { endsAt: new Date(Date.now() - 1000), renews: false },
      });
      await assert.rejects(prisma.$transaction((tx) => checkRegisteredRunnerLimit(tx, freeId)));
    });

    // Team accounts and billing-off deployments have no self-managed machine registration cap.
    const { teamId } = await makeTeam();
    for (let i = 0; i < 3; i += 1) await addSelfRunner(teamId, `team-node-${i}`);
    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'enforce' }, async () => {
      assert.equal(await prisma.$transaction((tx) => checkRegisteredRunnerLimit(tx, teamId)), false);
    });
    await withEnv({ [BILLING_ENABLED_ENV]: undefined, [BILLING_LIMITS_ENV]: 'enforce' }, async () => {
      assert.equal(await prisma.$transaction((tx) => checkRegisteredRunnerLimit(tx, freeId)), false);
    });
  });

  await t.test('(2) Cloud Machine sizes follow Free (2c/4G/256G), Pro (4c/8G/512G), Team seat (4c/8G/512G), and Team shared (8c/16G/1T)', async () => {
    const profile = testManagedRunnerProfile({ diskGiBPerCore: 128 });
    const freeId = await makePersonal();
    const proId = await makePersonal();
    await startPro(proId);
    const { teamId, ownerId } = await makeTeam();

    const freeMapping = await addCloudRunner(freeId);
    const proMapping = await addCloudRunner(proId);
    const teamSeatMapping = await addCloudRunner(teamId, { assignedToId: ownerId, seat: 1 });
    const teamSharedMapping = await addCloudRunner(teamId, { teamShared: true });

    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'enforce' }, async () => {
      const freeSized = await withCloudMachineTier(prisma, freeMapping);
      assert.equal(freeSized.planTier, 'FREE');
      assert.deepEqual(mappingSize(freeSized), PLAN_CLOUD_MACHINE_SIZES.FREE);
      assert.deepEqual(effectiveDefaultSize(profile, freeSized.planTier), { cpuMillis: 2000, memoryMiB: 4096 });
      assert.equal(runnerVolumeBytes(profile, freeSized), 256 * GIB);

      const proSized = await withCloudMachineTier(prisma, proMapping);
      assert.equal(proSized.planTier, 'PRO');
      assert.deepEqual(mappingSize(proSized), PLAN_CLOUD_MACHINE_SIZES.PRO);
      assert.deepEqual(effectiveDefaultSize(profile, proSized.planTier), { cpuMillis: 4000, memoryMiB: 8192 });
      assert.equal(runnerVolumeBytes(profile, proSized), 512 * GIB);

      const seatSized = await withCloudMachineTier(prisma, teamSeatMapping);
      assert.equal(seatSized.planTier, 'TEAM_SEAT');
      assert.deepEqual(mappingSize(seatSized), PLAN_CLOUD_MACHINE_SIZES.TEAM_SEAT);
      assert.equal(runnerVolumeBytes(profile, seatSized), 512 * GIB);

      const sharedSized = await withCloudMachineTier(prisma, teamSharedMapping);
      assert.equal(sharedSized.planTier, 'TEAM_SHARED');
      assert.deepEqual(mappingSize(sharedSized), PLAN_CLOUD_MACHINE_SIZES.TEAM_SHARED);
      assert.deepEqual(effectiveDefaultSize(profile, sharedSized.planTier), { cpuMillis: 8000, memoryMiB: 16384 });
      assert.equal(runnerVolumeBytes(profile, sharedSized), TIB);

      // Administrator override still wins over plan tier.
      const adminId = await makePersonal();
      const overridden = await prisma.managedRunner.update({
        where: { id: freeMapping.id },
        data: { sizeCpuMillis: 6000, sizeMemoryMiB: 12288, sizeSetBy: adminId, sizeSetAt: new Date() },
      });
      const overriddenSized = await withCloudMachineTier(prisma, overridden);
      assert.deepEqual(mappingSize(overriddenSized), { cpuMillis: 6000, memoryMiB: 12288 });
      assert.equal(runnerVolumeBytes(profile, overriddenSized), 768 * GIB);
    });
  });

  await t.test('(3) Personal Drive quotas apply Free 50 GiB and Pro 500 GiB with billing on, and deployment default when off', async () => {
    const freeId = await makePersonal();
    const proId = await makePersonal();
    await startPro(proId);

    const store = {
      stored: async () => ({ driveBytes: 60 * GIB }),
      recompute: async () => ({ driveBytes: 60 * GIB }),
      all: async () => new Map(),
    } as unknown as DriveUsageStore;
    const files = { config: { accountQuotaBytes: 100 * GIB } } as unknown as FilesService;
    const service = new DriveQuotaService(prisma as unknown as PrismaService, files, store);

    // Billing off: personal accounts keep the deployment's ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES (100 GiB here).
    await withEnv({ [BILLING_ENABLED_ENV]: undefined }, async () => {
      assert.equal(await service.limitOf(freeId), 100 * GIB);
      assert.equal(await service.limitOf(proId), 100 * GIB);
    });

    // Billing on + enforce: Free = 50 GiB (60 GiB used -> write refused), Pro = 500 GiB (60 GiB used -> write allowed).
    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'enforce' }, async () => {
      assert.equal(await service.limitOf(freeId), PLAN_DRIVE_BYTES.FREE);
      assert.equal(await service.limitOf(proId), PLAN_DRIVE_BYTES.PRO);
      await assert.rejects(service.assertRoom(freeId, 1024));
      await service.assertRoom(proId, 1024);
    });

    // Billing on + record: Pro still gets 500 GiB, while Free is not newly refused below deployment default (100 GiB).
    await withEnv({ [BILLING_ENABLED_ENV]: 'true', [BILLING_LIMITS_ENV]: 'record' }, async () => {
      assert.equal(await service.limitOf(freeId), PLAN_DRIVE_BYTES.FREE);
      await service.assertRoom(freeId, 1024);
      await service.assertRoom(proId, 200 * GIB);
    });
  });
});
