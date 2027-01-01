/**
 * Running sandboxes, hosted services and unstarted-team Cloud Machines against an account's plan and balance
 * (docs/account-balance-design.md §5, billing-running.ts), over a real PostgreSQL migrated from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-running.pg.spec.ts
 *
 *   (1) enforce mode: a sandbox and a hosted service run through the 3-day forecast, the 30-minute warning and zero:
 *       one warning each, hysteresis above 30 minutes (and 3 days), both stop at zero with PLAN_LIMIT and end their run
 *       rows, the agent session is told the real reason (CORE_HOURS, BALANCE_EMPTY, SPEND_CAP), and every live OWNER of
 *       a multi-owner team gets the owner notices;
 *   (2) macOS, Windows and Android sandboxes explicitly warn that their files will be lost, and stop to PURGED at zero
 *       while remaining readable in the agent's sandbox list for 24 hours;
 *   (3) after a grant, limit-stopped hosted services start again once at least an hour is left for all of them together,
 *       do not start with less than an hour left, and leave owner-, agent- and crash-stopped services stopped;
 *   (4) record-only mode stops nothing and warns nobody, and writes one record per crossing;
 *   (5) in a multi-account sweep, an account with enough left is never warned, stopped or recorded;
 *   (6) with ORBIT_BILLING_ENABLED off, nothing is warned, stopped, slept or recorded;
 *   (7) a team without a paid period — both one whose plan ended and one that never had a plan when billing is turned on —
 *       with a running sandbox, hosted service, Cloud Machine and self-hosted runner: in record-only mode none stops; in
 *       enforce mode the sandbox and service stop (PLAN_NOT_STARTED), the Cloud Machine sleeps with its PVC, runner and
 *       workspace kept and refuses wakes (TEAM_PLAN_NOT_STARTED), the team's own runner still claims work, and after a
 *       plan starts the service restarts and the Cloud Machine wakes on the same PVC.
 *   (9) a 30-minute warning that could not be sent is sent once by a later sweep, in the same words under the same key,
 *       and dropped once its sandbox stopped or the account is above 30 minutes; the owners' warning and stop notices too.
 *  (10) a person on Free with a balance goes on beyond the 10 core-hours, is warned once and stopped where the balance or the
 *       cap ends, with that reason, and their service starts again after a grant; while limits are only recorded nothing is
 *       warned or stopped, and the balance goes below zero.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { AgentProvider, RunStatus } from '@orbit/shared';
import type { ManagedSandbox, ManagedSandboxState } from '@prisma/client';

import type { PersistentVolumeClaim, Pod } from '../managed-runners/kube-client';
import { managedPodName } from '../managed-runners/managed-runner-resources';
import { IDLE, managedRunnerWorld } from '../test-support/managed-runner-world';
import { managedRunnerHeartbeat } from '../managed-runners/managed-runner-sleep';
import { recordManagedDemand, sleepingRunnersWithDemand } from '../managed-runners/managed-runner-work';
import { sandboxRunPodName, sandboxUnpackPodName } from '../managed-runners/managed-sandbox-pods';
import { SandboxControl } from '../managed-runners/sandbox-control';
import type { SandboxCreateRequest } from '../managed-runners/sandbox-lifecycle';
import { SandboxSweep } from '../managed-runners/sandbox-sweep';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import { deliverServicePushNotice, ServiceSweep } from '../managed-runners/service-sweep';
import type { PrismaService } from '../prisma/prisma.service';
import { decideSessionSource } from '../projects/session-source';
import { QueueService } from '../queue/queue.service';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { FakeMacChannel } from '../test-support/fake-mac-channel';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import { signedIn, signedInReport } from '../test-support/runner-logins';
import { parkedSandboxSession, sandboxWorld } from '../test-support/sandbox-world';
import { serviceWorld } from '../test-support/service-world';
import { TEAM_PLAN_NOT_STARTED } from './allowances';
import { MILLICORE_MS_PER_CORE_HOUR, type PaidPlan, periodFrom } from './billing';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from './billing-switch';
import { BillingService } from './billing.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const coreMinutes = (n: number) => BigInt(n) * 1000n * BigInt(MINUTE);
const coreHours = (n: number) => BigInt(n) * BigInt(MILLICORE_MS_PER_CORE_HOUR);

test('running sandboxes, hosted services and unstarted-team Cloud Machines under billing limits', {
  skip: !URL_, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const savedEnv = Object.fromEntries(
    [BILLING_ENABLED_ENV, BILLING_LIMITS_ENV, 'PROVIDER_SECRET_KEY'].map((name) => [name, process.env[name]]),
  );
  const setEnv = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  const macs: FakeMacChannel[] = [];
  t.after(async () => {
    for (const mac of macs) await mac.stop().catch(() => undefined);
    for (const [name, value] of Object.entries(savedEnv)) setEnv(name, value);
  });
  setEnv(BILLING_ENABLED_ENV, 'true');
  setEnv(BILLING_LIMITS_ENV, 'enforce');
  setEnv('PROVIDER_SECRET_KEY', `running-limits-${randomUUID()}`);

  const hosted = await serviceWorld(t);
  hosted.images['web:1'] = { files: { '/app/index.js': 'ok' } };
  const { db } = hosted;
  await db.serviceDeploymentSetting.create({
    data: { id: 1, largestCpuMillis: null, maxServicesPerAccount: 12, largestDiskGiB: null },
  });

  const mac = await FakeMacChannel.start('mac-billing');
  macs.push(mac);
  mac.maxMachines = 4;
  const macOwner = (await db.user.create({
    data: { email: `mac-owner-${randomUUID()}@limits.invalid`, name: 'MacOwner', preferences: { servicesEnabled: true } },
  })).id;

  const w = await sandboxWorld(db, { kvm: true, macos: testMacosProfile(macOwner, [mac.host]) });
  const mr = managedRunnerWorld(db);
  w.clock.now = new Date();
  const syncClocks = (at: Date) => {
    w.clock.now = at;
    hosted.world.clock.now = at;
  };
  const later = (ms: number) => {
    const next = new Date(w.clock.now.getTime() + ms);
    syncClocks(next);
    mr.advance(ms);
  };
  syncClocks(w.clock.now);
  await w.sweepNow();

  const serviceNoticeOwners: Array<{ accountId: string; kind: string; owners: readonly string[] | undefined }> = [];
  const origNotify = (hosted.lifecycle() as unknown as { options: { notify?: (a: string, n: { kind: string }, o?: readonly string[]) => Promise<void> } }).options.notify;
  (hosted.lifecycle() as unknown as { options: { notify?: (a: string, n: { kind: string }, o?: readonly string[]) => Promise<void> } }).options.notify =
    async (accountId, notice, owners) => {
      serviceNoticeOwners.push({ accountId, kind: notice.kind, owners });
      await origNotify?.(accountId, notice);
    };

  const control = new SandboxControl(db as unknown as PrismaService, {
    enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep,
  } as unknown as SandboxRuntime);
  const serviceSweep = new ServiceSweep(hosted.lifecycle());
  const billing = new BillingService(db as unknown as PrismaService);
  const quietRealtime = new Proxy({}, { get: (_target, key) => (key === 'then' ? undefined : () => undefined) }) as never;
  const queue = new QueueService(db as unknown as PrismaService, quietRealtime);
  const { id: adminId } = await db.user.create({
    data: { email: `admin-${randomUUID()}@limits.invalid`, name: 'Admin', role: 'ADMIN' },
  });

  const person = async (label = 'Owner') => (await db.user.create({
    data: { email: `${label.toLowerCase()}-${randomUUID()}@limits.invalid`, name: label, preferences: { servicesEnabled: true, acceptBetaUpdates: true } },
  })).id;

  const makeAccount = async (plan: 'FREE' | PaidPlan = 'PRO', seats: number | null = null) => {
    let id: string = randomUUID();
    if (plan === 'TEAM') {
      await db.account.create({
        data: { id, kind: 'TEAM', name: `Team-${id.slice(0, 6)}`, slug: id, plan: 'TEAM', preferences: { servicesEnabled: true } },
      });
    } else {
      id = await person();
    }
    if (plan !== 'FREE') {
      const startsAt = new Date(w.clock.now.getTime() - DAY);
      const { id: billingAccountId } = await db.billingAccount.create({ data: { accountId: id, currency: 'USD' } });
      await db.billingPeriod.create({
        data: { billingAccountId, ...periodFrom({ plan, seats, currency: 'USD', anchorDay: startsAt.getUTCDate() }, startsAt) },
      });
    }
    return id;
  };

  /** Consumes `millicoreMs` on `accountId` 2 seconds before now so the exact remaining allowance is controlled. */
  const burn = (accountId: string, millicoreMs: bigint) => {
    const endedAt = new Date(w.clock.now.getTime() - 1000);
    const seconds = 10;
    const cpu = Number(millicoreMs / BigInt(seconds * 1000));
    return db.managedSandbox.create({
      data: {
        accountId, deploymentId: 'prior-usage', imageRef: 'postgres:17', pvcName: randomUUID(),
        cpu: 1000, memoryMiB: 1024, diskGiB: 4, state: 'PURGED',
        runs: { create: { cpu, startedAt: new Date(endedAt.getTime() - seconds * 1000), endedAt } },
      },
    });
  };

  const leaveMinutes = (accountId: string, includedHours: number, minutesLeft: number) =>
    burn(accountId, coreHours(includedHours) - coreMinutes(minutesLeft));

  const sandboxRow = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });

  const driveSandbox = async (id: string, target: ManagedSandboxState, steps = 25): Promise<ManagedSandbox> => {
    for (let i = 0; i < steps; i += 1) {
      const cur = await sandboxRow(id);
      if (cur.state === target) return cur;
      await w.lifecycle.advance(id);
      const unpack = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
      if (unpack && unpack.status?.phase !== 'Succeeded') w.cluster.stopPod(sandboxUnpackPodName(id), 0);
      const runPod = w.cluster.object<Pod>('pods', sandboxRunPodName(id));
      if (cur.state === 'STOPPING' && runPod && runPod.status?.phase === 'Running') {
        w.cluster.stopPod(sandboxRunPodName(id), 0);
      }
    }
    const last = await sandboxRow(id);
    assert.equal(last.state, target, `sandbox ${id}: expected ${target}, got ${last.state} (${last.failure ?? ''})`);
    return last;
  };

  const startSandbox = async (accountId: string, sessionId: string | null, over: Partial<SandboxCreateRequest> = {}) => {
    const created = await w.lifecycle.create({
      accountId,
      createdBySessionId: sessionId,
      runsForSessionId: sessionId,
      createdByRunnerId: null,
      ttlMinutes: 480,
      ...(over.kind && over.kind !== 'LINUX' ? {} : { cpuMillis: 1000, imageRef: 'postgres:17' }),
      ...over,
    });
    return driveSandbox(created.id, 'RUNNING');
  };

  const startService = async (accountId: string, name: string, cpuMillis = 1000) => {
    const created = await hosted.lifecycle().create({ accountId }, {
      from: { image: 'web:1' }, command: 'web:1', port: 8080, name: `${name}-${randomUUID().slice(0, 6)}`, cpuMillis,
    });
    const settled = await hosted.settled(created.id);
    const delta = hosted.world.clock.now.getTime() - w.clock.now.getTime();
    if (delta > 0) {
      syncClocks(hosted.world.clock.now);
      mr.advance(delta);
    }
    return settled;
  };

  const settleStoppedSandbox = async (id: string, expected: 'STOPPED' | 'PURGED' = 'STOPPED') => {
    const cur = await sandboxRow(id);
    if (cur.state === expected) return cur;
    const runPod = w.cluster.object<Pod>('pods', sandboxRunPodName(id));
    if (runPod) w.cluster.stopPod(sandboxRunPodName(id), 0);
    return driveSandbox(id, expected);
  };

  const openSandboxRuns = (sandboxId: string) =>
    db.managedSandboxRun.count({ where: { sandboxId, endedAt: null } });
  const openServiceRuns = (serviceId: string) =>
    db.managedServiceRun.count({ where: { serviceId, endedAt: null } });

  await t.test('(1) enforce mode: 3-day forecast, 30-minute warning once with >30m hysteresis, stop at zero with PLAN_LIMIT and real agent reasons, and multi-owner team delivery', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');

    // A team with two live OWNERs and one MEMBER to verify §6.5 multi-owner notification delivery alongside AC 1.
    const teamId = await makeAccount('TEAM', 1); // 200 core-hours included
    const [ownerA, ownerB, memberC] = [await person('OwnerA'), await person('OwnerB'), await person('MemberC')];
    await db.accountMember.createMany({
      data: [
        { accountId: teamId, userId: ownerA, role: 'OWNER' },
        { accountId: teamId, userId: ownerB, role: 'OWNER' },
        { accountId: teamId, userId: memberC, role: 'MEMBER' },
      ],
    });
    const sessionId = await parkedSandboxSession(db, teamId, undefined, ownerA);

    // Leave 160 core-hours: with 1-core sandbox + 1-core service = 2 cores, 160 / 2 = 80 hours (> 3 days = 72 hours).
    await burn(teamId, coreHours(40));
    const sb = await startSandbox(teamId, sessionId);
    const svc = await startService(teamId, 'api');
    const clearNotices = () => {
      w.told.length = 0;
      w.ownerNotices.length = 0;
      hosted.notices.length = 0;
      serviceNoticeOwners.length = 0;
    };
    clearNotices();

    // > 3 days left: neither sweep warns or stops.
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 0);
    assert.equal(w.ownerNotices.length, 0);
    assert.equal(hosted.notices.length, 0);

    // Burn 20 more core-hours so ~70 hours (within 3 days at 2 cores) remain: service warns owners once, sandbox does not.
    await burn(teamId, coreHours(20));
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 0, '3-day forecast is for hosted services only');
    assert.equal(hosted.notices.length, 1);
    assert.equal(hosted.notices[0].kind, 'USAGE_FORECAST');
    assert.match(hosted.notices[0].title, /within 3 days/);
    assert.deepEqual(
      [...(serviceNoticeOwners.filter((n) => n.accountId === teamId && n.kind === 'USAGE_FORECAST')[0].owners ?? [])].sort(),
      [ownerA, ownerB].sort(),
      'both live OWNERs of the team receive the service warning, and the MEMBER does not',
    );

    // Next sweep still within 3 days: does NOT warn again.
    hosted.notices.length = 0;
    later(MINUTE);
    await serviceSweep.sweep();
    assert.equal(hosted.notices.length, 0, '3-day forecast fires once per crossing');

    // Now drop to 50 core-minutes left: at 2 cores burning together, 50 core-minutes = 25 minutes left (<= 30m)!
    await burn(teamId, coreHours(139) + coreMinutes(10));
    // Touch sandbox activity so 15m idle sweep never triggers during billing checks.
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();

    assert.equal(w.told.length, 1, 'one 30m warning to the sandbox session');
    assert.match(w.told[0].text, /has about 2\d minutes left.*too little is left of the core-hours.*its files are kept/i);
    assert.doesNotMatch(w.told[0].text, /\$|¥|USD|CNY/, 'agent message carries no currency amount');
    assert.deepEqual(
      w.ownerNotices.filter((n) => n.accountId === teamId).map((n) => n.userId).sort(),
      [ownerA, ownerB].sort(),
      'both live OWNERs receive the sandbox 30m warning',
    );
    assert.equal(hosted.notices.length, 1, 'one 30m warning for the hosted service');
    assert.equal(hosted.notices[0].kind, 'USAGE_LOW');

    // Another sweep at 24 minutes left, AND a tiny grant that leaves it at 28 minutes (still <= 30m): no repeat warning!
    clearNotices();
    later(MINUTE);
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    await billing.grant(teamId, adminId, 0.01, 'USD', 'Tiny grant still under 30m'); // $0.01 at $0.04/core-hr = 15 core-min = +7.5m -> ~31.5m? Wait: $0.004 = 6 core-min (+3m -> ~27m <= 30m!)
    // Adjust down so remaining stays at ~27m (<= 30m):
    await billing.adjust(teamId, adminId, -0.006, 'USD', 'Keep under 30m');
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 0, 'still <= 30m: sandbox does not warn again');
    assert.equal(hosted.notices.length, 0, 'still <= 30m: service does not warn again');

    // Raise strictly above 30 minutes (+$0.20 = 5 core-hours = +150m at 2 cores), sweep to reset, then burn back to 20m left: warns once again!
    await billing.grant(teamId, adminId, 0.20, 'USD', 'Above 30 minutes');
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 0);
    assert.equal(hosted.notices.length, 0);
    await burn(teamId, coreHours(5));
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 1, 're-armed after rising above 30 minutes');
    assert.equal(hosted.notices.length, 1, 'service 30m warning also re-armed above 30 minutes');

    // Advance 25 minutes to zero (nothing left): next sweep stops BOTH with PLAN_LIMIT and ends their run rows!
    clearNotices();
    for (let m = 0; m < 25; m += 5) {
      later(5 * MINUTE);
      await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    }
    later(3 * MINUTE);
    const swept = await w.sweepNow();
    await serviceSweep.sweep();

    assert.deepEqual(swept.stopped, [{ id: sb.id, reason: 'PLAN_LIMIT' }]);
    const stoppedSb = await settleStoppedSandbox(sb.id, 'STOPPED');
    const stoppedSvc = await hosted.read(svc.id);
    assert.deepEqual([stoppedSb.state, stoppedSb.stopReason, Boolean(stoppedSb.pvcName)], ['STOPPED', 'PLAN_LIMIT', true]);
    assert.deepEqual([stoppedSvc.state, stoppedSvc.stopReason, Boolean(stoppedSvc.pvcName)], ['STOPPED', 'PLAN_LIMIT', true]);
    assert.equal(await openSandboxRuns(sb.id), 0, 'sandbox run row ended');
    assert.equal(await openServiceRuns(svc.id), 0, 'service run row ended');

    // Agent session was told the real reason (BALANCE_EMPTY here because the team had a positive balance that ran out) and no currency amount.
    assert.equal(w.told.length, 1);
    assert.match(w.told[0].text, /stopped \(PLAN_LIMIT\).*balance cannot pay for more.*Its files are kept/i);
    assert.doesNotMatch(w.told[0].text, /\$|¥|USD|CNY/);
    assert.equal(hosted.notices.some((n) => n.kind === 'STOPPED' && /No core-hours are left/.test(n.message)), true);

    // Also verify CORE_HOURS (no balance ever granted) and SPEND_CAP stop reasons told to the agent session.
    for (const kind of ['CORE_HOURS', 'SPEND_CAP'] as const) {
      const acct = await makeAccount('PRO');
      if (kind === 'SPEND_CAP') {
        await billing.grant(acct, adminId, 10, 'USD', 'Funded');
        await db.billingAccount.update({ where: { accountId: acct }, data: { spendCapMicros: 20_000n } }); // $0.02 = 30 core-min
      }
      await leaveMinutes(acct, 100, kind === 'SPEND_CAP' ? 0 : 20);
      const sess = await parkedSandboxSession(db, acct);
      const s = await startSandbox(acct, sess);
      w.told.length = 0;
      later(35 * MINUTE);
      await db.managedSandbox.update({ where: { id: s.id }, data: { lastActiveAt: w.clock.now } });
      await w.sweepNow();
      await settleStoppedSandbox(s.id, 'STOPPED');
      assert.equal(w.told.length, 1, kind);
      assert.match(
        w.told[0].text,
        kind === 'CORE_HOURS' ? /stopped \(PLAN_LIMIT\).*Nothing is left of the core-hours/ : /stopped \(PLAN_LIMIT\).*reached its spend cap/,
        kind,
      );
      assert.doesNotMatch(w.told[0].text, /\$|¥|USD|CNY/);
    }
  });

  await t.test('(2) macOS, Windows and Android sandboxes warn that their files will be lost, and purge on stop while staying listed for 24h', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');

    // Give macOwner a PRO period with 40 core-minutes left for each ephemeral run in turn (macOS is 4 cores -> needs 120 core-min to start!).
    const startsAt = new Date(w.clock.now.getTime() - DAY);
    const { id: macBillingId } = await db.billingAccount.create({ data: { accountId: macOwner, currency: 'USD' } });
    await db.billingPeriod.create({
      data: { billingAccountId: macBillingId, ...periodFrom({ plan: 'PRO', seats: null, currency: 'USD', anchorDay: startsAt.getUTCDate() }, startsAt) },
    });

    for (const kind of ['MACOS', 'WINDOWS', 'ANDROID'] as const) {
      const acct = kind === 'MACOS' ? macOwner : await makeAccount('PRO');
      const sess = await parkedSandboxSession(db, acct);
      // Start with plenty of hours so the 30-minute admission gate lets the ephemeral sandbox start.
      const sb = await startSandbox(acct, sess, {
        kind,
        profile: kind === 'MACOS' ? 'macos26-dev' : kind === 'WINDOWS' ? 'win11-dev' : 'api36-phone',
        purpose: `${kind} ephemeral test`,
      });
      const cpu = sb.cpu; // millicores
      // Burn down so 20 minutes at `cpu` remain (<= 30m).
      const periodRow = await db.billingPeriod.findFirstOrThrow({ where: { billingAccount: { accountId: acct } } });
      const usedSoFar = (await db.managedSandboxRun.findMany({ where: { sandbox: { accountId: acct } } }))
        .reduce((sum, r) => sum + BigInt(r.cpu) * BigInt(Math.max(0, ((r.endedAt ?? w.clock.now).getTime() - r.startedAt.getTime()))), 0n);
      const wantLeft = BigInt(cpu) * BigInt(20 * MINUTE);
      if (periodRow.includedMillicoreMs - usedSoFar > wantLeft) {
        await burn(acct, periodRow.includedMillicoreMs - usedSoFar - wantLeft);
      }

      w.told.length = 0;
      w.ownerNotices.length = 0;
      await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
      await w.sweepNow();

      assert.equal(w.told.length, 1, `${kind}: session received 30m warning`);
      assert.match(w.told[0].text, /its files will be lost/i, `${kind}: session warning explicitly states files will be lost`);
      assert.equal(w.ownerNotices.length, 1, `${kind}: owner received 30m warning`);
      assert.match(w.ownerNotices[0].message, /files will be lost/i, `${kind}: owner warning explicitly states files will be lost`);

      // Burn the remaining 20 minutes so nothing is left, then sweep: stops and purges!
      w.told.length = 0;
      await burn(acct, wantLeft + 1000n);
      await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
      const report = await w.sweepNow();
      assert.deepEqual(report.stopped, [{ id: sb.id, reason: 'PLAN_LIMIT' }], `${kind}: stopped with PLAN_LIMIT`);
      const purged = await settleStoppedSandbox(sb.id, 'PURGED');
      assert.deepEqual([purged.state, purged.stopReason, purged.purgeReason], ['PURGED', 'PLAN_LIMIT', null], kind);
      assert.equal(await openSandboxRuns(sb.id), 0, `${kind}: run row ended`);
      assert.equal(w.told.length, 1, `${kind}: session told on stop`);
      assert.match(w.told[0].text, /stopped \(PLAN_LIMIT\).*discarded/i, kind);

      // Agent's sandbox_list still lists the recently ended PURGED row with stopReason PLAN_LIMIT and failure detail.
      const { assignedRunnerId } = await db.session.findUniqueOrThrow({ where: { id: sess }, select: { assignedRunnerId: true } });
      const page = await control.listPage({ accountId: acct, runnerId: assignedRunnerId, sessionHeader: sess }, acct, {});
      const listed = page.items.find((item) => item.purpose === `${kind} ephemeral test`);
      assert.ok(listed, `${kind}: PURGED sandbox remains listed for 24h`);
      assert.equal(listed.stopReason, 'PLAN_LIMIT');
      assert.match(listed.failure ?? '', /Nothing is left of the core-hours/);
    }
  });

  await t.test('(3) after a grant, only limit-stopped services restart, and only once an hour is left for all of them together', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');

    const acct = await makeAccount('PRO');
    const limitA = await startService(acct, 'limit-a', 1000);
    const limitB = await startService(acct, 'limit-b', 1000);
    const byOwner = await startService(acct, 'by-owner', 1000);
    const byAgent = await startService(acct, 'by-agent', 1000);
    const crashed = await startService(acct, 'crashed', 1000);

    // Owner stops byOwner, agent stops byAgent, and crashed settles in CRASH_LOOP.
    await hosted.lifecycle().stop({ accountId: acct }, byOwner.id, 'OWNER');
    await hosted.settled(byOwner.id, 'STOPPED');
    await hosted.lifecycle().stop({ accountId: acct }, byAgent.id, 'AGENT');
    await hosted.settled(byAgent.id, 'STOPPED');
    await hosted.lifecycle().stop({ accountId: acct }, crashed.id, 'OWNER');
    await hosted.settled(crashed.id, 'STOPPED');
    await db.managedService.update({
      where: { id: crashed.id },
      data: { state: 'CRASH_LOOP', stopReason: 'CRASH_LOOP', nextRetryAt: null },
    });

    // Burn all remaining included hours so limitA and limitB stop with PLAN_LIMIT.
    await burn(acct, coreHours(100));
    await serviceSweep.sweep();
    assert.deepEqual([(await hosted.read(limitA.id)).state, (await hosted.read(limitA.id)).stopReason], ['STOPPED', 'PLAN_LIMIT']);
    assert.deepEqual([(await hosted.read(limitB.id)).state, (await hosted.read(limitB.id)).stopReason], ['STOPPED', 'PLAN_LIMIT']);
    assert.deepEqual([(await hosted.read(crashed.id)).state, (await hosted.read(crashed.id)).stopReason], ['CRASH_LOOP', 'CRASH_LOOP']);

    // Grant $0.06 (= 1.5 core-hours at $0.04/core-hour): enough for 1 service for 1.5h, NOT enough for both 1-core services together (needs 2 core-hours)!
    await billing.grant(acct, adminId, 0.06, 'USD', 'Less than an hour for both');
    await serviceSweep.sweep();
    assert.equal((await hosted.read(limitA.id)).state, 'STOPPED', 'less than 1 hour together: limitA stays stopped');
    assert.equal((await hosted.read(limitB.id)).state, 'STOPPED', 'less than 1 hour together: limitB stays stopped');
    assert.equal((await hosted.read(byOwner.id)).state, 'STOPPED');
    assert.equal((await hosted.read(byAgent.id)).state, 'STOPPED');
    assert.equal((await hosted.read(crashed.id)).state, 'CRASH_LOOP');

    // Grant another $0.04 (now 2.5 core-hours >= 2.0 core-hours needed for 1 hour of limitA + limitB together): BOTH restart!
    await billing.grant(acct, adminId, 0.04, 'USD', 'Over an hour for both together');
    const [restartedA, restartedB] = [await hosted.settled(limitA.id, 'RUNNING'), await hosted.settled(limitB.id, 'RUNNING')];
    assert.equal(restartedA.state, 'RUNNING');
    assert.equal(restartedA.stopReason, null);
    assert.equal(restartedB.state, 'RUNNING');
    assert.equal(restartedB.stopReason, null);
    assert.equal(await openServiceRuns(limitA.id), 1);
    assert.equal(await openServiceRuns(limitB.id), 1);

    // Owner-stopped, agent-stopped and crash-stopped services stay stopped!
    assert.deepEqual([(await hosted.read(byOwner.id)).state, (await hosted.read(byOwner.id)).stopReason], ['STOPPED', 'OWNER']);
    assert.deepEqual([(await hosted.read(byAgent.id)).state, (await hosted.read(byAgent.id)).stopReason], ['STOPPED', 'AGENT']);
    assert.deepEqual([(await hosted.read(crashed.id)).state, (await hosted.read(crashed.id)).stopReason], ['CRASH_LOOP', 'CRASH_LOOP']);

    await hosted.lifecycle().stop({ accountId: acct }, limitA.id, 'OWNER');
    await hosted.lifecycle().stop({ accountId: acct }, limitB.id, 'OWNER');
  });

  await t.test('(4) record-only mode stops nothing, warns nobody, and leaves the records once per crossing', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'record');

    const acct = await makeAccount('PRO'); // 100 core-hours
    const sess = await parkedSandboxSession(db, acct);
    const sb = await startSandbox(acct, sess);
    const svc = await startService(acct, 'rec-svc');
    w.told.length = 0;
    w.ownerNotices.length = 0;
    hosted.notices.length = 0;

    // 1) Within 3 days (~50 hours left at 2 cores = 100 core-hours -> already at 50 hours!):
    await w.sweepNow();
    await serviceSweep.sweep();
    await serviceSweep.sweep(); // second pass: no duplicate record
    assert.equal(w.told.length, 0);
    assert.equal(w.ownerNotices.length, 0);
    assert.equal(hosted.notices.length, 0);

    // 2) Within 30 minutes (leave ~35 core-minutes = 17.5 minutes at 2 cores):
    await burn(acct, coreHours(99) + coreMinutes(25));
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await w.sweepNow();
    await serviceSweep.sweep();
    await serviceSweep.sweep();

    // 3) Zero left:
    await burn(acct, coreHours(1));
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await w.sweepNow();
    await serviceSweep.sweep();
    await serviceSweep.sweep();

    assert.equal(w.told.length, 0, 'record-only warns no session');
    assert.equal(w.ownerNotices.length, 0, 'record-only warns no sandbox owner');
    assert.equal(hosted.notices.length, 0, 'record-only warns no service owner and stops no service');
    assert.equal((await sandboxRow(sb.id)).state, 'RUNNING', 'sandbox stays RUNNING');
    assert.equal((await hosted.read(svc.id)).state, 'RUNNING', 'service stays RUNNING');
    assert.equal(await openSandboxRuns(sb.id), 1);
    assert.equal(await openServiceRuns(svc.id), 1);

    const rows = await db.billingLimitRecord.findMany({
      where: { accountId: acct },
      orderBy: [{ createdAt: 'asc' }, { asked: 'asc' }],
    });
    assert.deepEqual(
      rows.map((r) => `${r.asked} ${r.outcome} ${r.reason}`),
      [
        'SERVICE WARNED_3D CORE_HOURS',
        'SANDBOX WARNED CORE_HOURS',
        'SERVICE WARNED CORE_HOURS',
        'SANDBOX STOPPED CORE_HOURS',
        'SERVICE STOPPED CORE_HOURS',
      ],
    );

    await w.lifecycle.stop(acct, sb.id, 'OWNER');
    await settleStoppedSandbox(sb.id, 'STOPPED');
    await hosted.lifecycle().stop({ accountId: acct }, svc.id, 'OWNER');
  });

  await t.test('(5) multi-account sweep: an account with enough left is never warned or stopped beside low and empty accounts', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');

    // TEAM with 2 seats = 400 core-hours: at 2 cores (sandbox + service), 400 / 2 = 200 hours (> 8 days, well above 3 days!).
    const plenty = await makeAccount('TEAM', 2);
    const plentyOwner = await person('PlentyOwner');
    await db.accountMember.create({ data: { accountId: plenty, userId: plentyOwner, role: 'OWNER' } });
    const low = await makeAccount('PRO');
    const empty = await makeAccount('PRO');

    const [sPlenty, sLow, sEmpty] = await Promise.all([
      parkedSandboxSession(db, plenty, undefined, plentyOwner),
      parkedSandboxSession(db, low),
      parkedSandboxSession(db, empty),
    ]);
    const [sbPlenty, sbLow, sbEmpty] = await Promise.all([
      startSandbox(plenty, sPlenty),
      startSandbox(low, sLow),
      startSandbox(empty, sEmpty),
    ]);
    const [svcPlenty, svcLow, svcEmpty] = await Promise.all([
      startService(plenty, 'plenty-app'),
      startService(low, 'low-app'),
      startService(empty, 'empty-app'),
    ]);

    await leaveMinutes(low, 100, 40); // 20 minutes at 2 cores
    await burn(empty, coreHours(101)); // 0 left
    w.told.length = 0;
    w.ownerNotices.length = 0;
    hosted.notices.length = 0;

    for (const id of [sbPlenty.id, sbLow.id, sbEmpty.id]) {
      await db.managedSandbox.update({ where: { id }, data: { lastActiveAt: w.clock.now } });
    }
    const swept = await w.sweepNow();
    await serviceSweep.sweep();
    await settleStoppedSandbox(sbEmpty.id, 'STOPPED');

    assert.deepEqual(swept.stopped, [{ id: sbEmpty.id, reason: 'PLAN_LIMIT' }]);
    assert.equal((await hosted.read(svcEmpty.id)).stopReason, 'PLAN_LIMIT');
    assert.equal((await sandboxRow(sbLow.id)).state, 'RUNNING');
    assert.equal((await hosted.read(svcLow.id)).state, 'RUNNING');
    assert.equal(w.told.some((n) => n.accountId === low), true);

    // `plenty` was swept in the same batch and never warned, stopped, or recorded.
    assert.equal((await sandboxRow(sbPlenty.id)).state, 'RUNNING');
    assert.equal((await hosted.read(svcPlenty.id)).state, 'RUNNING');
    assert.equal(w.told.some((n) => n.accountId === plenty), false);
    assert.equal(w.ownerNotices.some((n) => n.accountId === plenty), false);
    assert.equal(hosted.notices.some((n) => n.serviceId === svcPlenty.id), false);
    assert.equal(await db.billingLimitState.findUnique({ where: { accountId: plenty } }), null);
    assert.equal(await db.billingLimitRecord.count({ where: { accountId: plenty } }), 0);

    for (const [acct, sbId, svcId] of [[plenty, sbPlenty.id, svcPlenty.id], [low, sbLow.id, svcLow.id]] as const) {
      await w.lifecycle.stop(acct, sbId, 'OWNER');
      await settleStoppedSandbox(sbId, 'STOPPED');
      await hosted.lifecycle().stop({ accountId: acct }, svcId, 'OWNER');
    }
  });

  await t.test('(6) with ORBIT_BILLING_ENABLED off, nothing is warned, stopped, slept or recorded even at zero', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    const acct = await makeAccount('PRO');
    const sess = await parkedSandboxSession(db, acct);
    const sb = await startSandbox(acct, sess);
    const svc = await startService(acct, 'off-app');
    await burn(acct, coreHours(150));

    setEnv(BILLING_ENABLED_ENV, undefined);
    w.told.length = 0;
    w.ownerNotices.length = 0;
    hosted.notices.length = 0;
    await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
    const swept = await w.sweepNow();
    await serviceSweep.sweep();

    assert.deepEqual(swept.stopped, []);
    assert.equal((await sandboxRow(sb.id)).state, 'RUNNING');
    assert.equal((await hosted.read(svc.id)).state, 'RUNNING');
    assert.equal(w.told.length, 0);
    assert.equal(w.ownerNotices.length, 0);
    assert.equal(hosted.notices.length, 0);
    assert.equal(await db.billingLimitRecord.count({ where: { accountId: acct } }), 0);

    await w.lifecycle.stop(acct, sb.id, 'OWNER');
    await settleStoppedSandbox(sb.id, 'STOPPED');
    await hosted.lifecycle().stop({ accountId: acct }, svc.id, 'OWNER');
    setEnv(BILLING_ENABLED_ENV, 'true');
  });

  await t.test('(7) team without a paid period (plan ended, and never had a plan when billing turns on): sandbox, service, Cloud Machine and self-hosted runner in record and enforce modes', async () => {
    const queuePendingTurn = async (ownerId: string, creatorId: string, runnerId: string, workspaceId: string) => {
      const decision = await decideSessionSource(db as unknown as PrismaService, null);
      return db.session.create({
        data: {
          title: 'team work',
          prompt: 'run check',
          turnState: turnStateOfWord(RunStatus.PENDING),
          ownerId,
          creatorId,
          requestedById: creatorId,
          responsibleId: creatorId,
          workspaceId,
          assignedRunnerId: runnerId,
          provider: 'claude',
          providerBuiltin: true,
          ...decision.columns,
        },
      });
    };

    const alignWithWallClock = () => {
      const target = Math.max(Date.now() + 1000, w.clock.now.getTime(), mr.now().getTime());
      if (target > mr.now().getTime()) mr.advance(target - mr.now().getTime());
      syncClocks(new Date(target));
    };

    for (const scenario of ['plan-ended', 'never-had-plan'] as const) {
      const memberId = await person(`TeamOwner-${scenario}`);
      const secondOwnerId = await person(`TeamOwner2-${scenario}`);
      const teamId = randomUUID();
      await db.account.create({
        data: {
          id: teamId, kind: 'TEAM', name: `Team-${scenario}`, slug: teamId, plan: 'TEAM', seats: 2,
          preferences: { servicesEnabled: true, acceptBetaUpdates: true },
        },
      });
      await db.accountMember.createMany({
        data: [
          { accountId: teamId, userId: memberId, role: 'OWNER' },
          { accountId: teamId, userId: secondOwnerId, role: 'OWNER' },
        ],
      });
      mr.runnerSide.engines = [signedInReport('claude', [memberId])];

      if (scenario === 'plan-ended') {
        setEnv(BILLING_ENABLED_ENV, 'true');
        setEnv(BILLING_LIMITS_ENV, 'enforce');
        await billing.startPlan(teamId, adminId, 'TEAM', 2, 'USD');
        alignWithWallClock();
      } else {
        // Billing was off before the team started a plan: sandbox, service and Cloud Machine are already running!
        setEnv(BILLING_ENABLED_ENV, undefined);
        alignWithWallClock();
      }

      // 1) Start a running sandbox, a running hosted service, a READY Cloud Machine (with a workspace), and a self-hosted runner!
      const sbSession = await parkedSandboxSession(db, teamId, undefined, memberId);
      const sb = await startSandbox(teamId, sbSession);
      const svc = await startService(teamId, `team-svc-${scenario}`);

      await mr.service.ensure(teamId, `ensure-${scenario}`, memberId);
      const ensured = await mr.mappingOf(teamId);
      await signedIn(db, ensured.runnerId, teamId, 'claude', [memberId]);
      const mrOutcomes = await mr.drive(teamId);
      assert.equal(mrOutcomes.at(-1), 'READY', `${scenario}: Cloud Machine starts READY`);
      const readyMapping = await mr.mappingOf(teamId);
      const pvcBefore = mr.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', readyMapping.pvcName)!;
      const cloudWorkspace = await db.workspace.create({
        data: {
          ownerId: teamId, runnerId: readyMapping.runnerId, targetRunnerId: readyMapping.runnerId,
          name: `cloud-ws-${scenario}`, enabled: true, workDir: '/work/cloud',
        },
      });

      const ownRunnerId = randomUUID();
      await db.runner.create({
        data: {
          id: ownRunnerId, name: `self-hosted-${scenario}`, ownerId: teamId,
          tokenHash: createHash('sha256').update(`own-${ownRunnerId}`).digest('hex'),
          status: 'ONLINE', maxConcurrent: 4,
          engines: [signedInReport('claude', [memberId])] as never,
        },
      });
      await signedIn(db, ownRunnerId, teamId, 'claude', [memberId]);
      const ownWorkspace = await db.workspace.create({
        data: {
          ownerId: teamId, runnerId: ownRunnerId, targetRunnerId: ownRunnerId,
          name: `own-ws-${scenario}`, enabled: true, workDir: '/work/own',
        },
      });

      // Now transition the team into having NO paid period:
      if (scenario === 'plan-ended') {
        await billing.endPlan(teamId, adminId);
        alignWithWallClock();
      } else {
        setEnv(BILLING_ENABLED_ENV, 'true');
      }

      // 2) First check RECORD-ONLY mode: none of the running sandbox, service or Cloud Machine stops, and records are written!
      setEnv(BILLING_LIMITS_ENV, 'record');
      w.told.length = 0;
      w.ownerNotices.length = 0;
      hosted.notices.length = 0;
      await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });
      await w.sweepNow();
      await serviceSweep.sweep();
      for (const id of await mr.primary.dueMappings(50)) {
        if (id === readyMapping.id) await mr.primary.reconcile(id);
      }

      assert.equal((await sandboxRow(sb.id)).state, 'RUNNING', `${scenario} record-only: sandbox stays RUNNING`);
      assert.equal((await hosted.read(svc.id)).state, 'RUNNING', `${scenario} record-only: service stays RUNNING`);
      assert.equal((await mr.mappingOf(teamId)).managementState, 'READY', `${scenario} record-only: Cloud Machine stays READY`);
      assert.equal(w.told.length, 0);
      assert.equal(hosted.notices.length, 0);
      const recorded = await db.billingLimitRecord.findMany({
        where: { accountId: teamId },
        orderBy: [{ asked: 'asc' }],
      });
      assert.deepEqual(
        recorded.map((r) => `${r.asked} ${r.outcome} ${r.reason}`),
        [
          'CLOUD_MACHINE STOPPED PLAN_NOT_STARTED',
          'SANDBOX STOPPED PLAN_NOT_STARTED',
          'SERVICE STOPPED PLAN_NOT_STARTED',
        ],
        `${scenario} record-only: recorded all three without stopping any`,
      );
      assert.equal(recorded.find((r) => r.asked === 'CLOUD_MACHINE')?.runnerId, readyMapping.runnerId);

      // 3) Now turn on ENFORCE mode: sandbox and service stop with PLAN_NOT_STARTED, Cloud Machine drains to SLEEPING with files kept!
      setEnv(BILLING_LIMITS_ENV, 'enforce');
      w.told.length = 0;
      w.ownerNotices.length = 0;
      hosted.notices.length = 0;
      serviceNoticeOwners.length = 0;
      await db.managedSandbox.update({ where: { id: sb.id }, data: { lastActiveAt: w.clock.now } });

      const swept = await w.sweepNow();
      await serviceSweep.sweep();
      assert.deepEqual(swept.stopped, [{ id: sb.id, reason: 'PLAN_NOT_STARTED' }], scenario);
      const stoppedSb = await settleStoppedSandbox(sb.id, 'STOPPED');
      const stoppedSvc = await hosted.read(svc.id);
      assert.deepEqual([stoppedSb.state, stoppedSb.stopReason, Boolean(stoppedSb.pvcName)], ['STOPPED', 'PLAN_NOT_STARTED', true]);
      assert.deepEqual([stoppedSvc.state, stoppedSvc.stopReason, Boolean(stoppedSvc.pvcName)], ['STOPPED', 'PLAN_NOT_STARTED', true]);
      assert.equal(await openSandboxRuns(sb.id), 0);
      assert.equal(await openServiceRuns(svc.id), 0);

      // Messages name the unstarted plan, NOT hours running out, AND every live owner is told once despite the prior record-only pass!
      assert.equal(w.told.length, 1);
      const [why, otherwise] = scenario === 'plan-ended' ? [/plan has ended/, /not started/] : [/plan has not started/, /ended/];
      const machine = 'does not wake until an administrator starts a ' + (scenario === 'plan-ended' ? 'new plan' : 'plan');
      const said = (text: string) => {
        assert.match(text, why, scenario);
        assert.doesNotMatch(text, otherwise, scenario);
      };
      assert.match(w.told[0].text, /stopped \(PLAN_NOT_STARTED\)/);
      said(w.told[0].text);
      for (const notice of w.ownerNotices.filter((n) => n.accountId === teamId)) {
        assert.equal(notice.title, `Sandboxes stopped: plan ${scenario === 'plan-ended' ? 'ended' : 'not started'}`);
        said(notice.message);
      }
      assert.doesNotMatch(w.told[0].text, /core-hours.*includes/i);
      assert.deepEqual(
        w.ownerNotices.filter((n) => n.accountId === teamId).map((n) => n.userId).sort(),
        [memberId, secondOwnerId].sort(),
        `${scenario}: every live owner receives the sandbox stop notice after switching from record to enforce`,
      );
      assert.deepEqual(hosted.said(svc.id), [scenario === 'plan-ended'
        ? "This team's plan has ended. Its files are kept, and Orbit starts it again once a new plan starts."
        : "This team's plan has not started. Its files are kept, and Orbit starts it again once the plan starts."]);
      assert.equal((await hosted.view(svc.id, teamId)).planEnded, scenario === 'plan-ended' ? true : undefined);
      assert.deepEqual(
        [...(serviceNoticeOwners.find((n) => n.accountId === teamId && n.kind === 'STOPPED')?.owners ?? [])].sort(),
        [memberId, secondOwnerId].sort(),
        `${scenario}: every live owner receives the hosted service stop notice after switching from record to enforce`,
      );

      // Queue a turn on the Cloud Machine AND a turn on the team's self-hosted runner:
      const cloudTurn = await queuePendingTurn(teamId, memberId, readyMapping.runnerId, cloudWorkspace.id);
      const ownTurn = await queuePendingTurn(teamId, memberId, ownRunnerId, ownWorkspace.id);

      // Even before reconcile, the Cloud Machine's claim is refused, while the team's self-hosted runner claims and takes work!
      const cloudClaim = await queue.claimSessionForRunner({
        id: readyMapping.runnerId,
        supportedProviders: [AgentProvider.CLAUDE],
        managedInstance: { mappingId: readyMapping.id, generation: readyMapping.generation, podUid: readyMapping.podUid! },
      });
      assert.equal(cloudClaim, null, `${scenario}: Cloud Machine cannot claim work without a paid period`);

      const ownClaim = await queue.claimSessionForRunner({
        id: ownRunnerId,
        supportedProviders: [AgentProvider.CLAUDE],
      });
      assert.equal(ownClaim?.sessionId, ownTurn.id, `${scenario}: team's own self-hosted runner still takes work!`);

      // Reconcile drives the Cloud Machine to DRAINING -> heartbeat confirms sleepReady despite queued cloudTurn -> kubelet exit -> SLEEPING!
      assert.ok((await mr.primary.dueMappings(50)).includes(readyMapping.id));
      assert.equal(await mr.primary.reconcile(readyMapping.id), 'DRAINING', scenario);
      const draining = await mr.mappingOf(teamId);
      const beat = await managedRunnerHeartbeat(
        db as unknown as PrismaService,
        { mappingId: draining.id, generation: draining.generation, podUid: draining.podUid! },
        { ...IDLE, sleepReady: draining.stopRequestedAt!.toISOString() },
        mr.now(),
      );
      assert.deepEqual(beat.sleep, { requestedAt: draining.stopRequestedAt!.toISOString(), confirmed: true }, scenario);
      mr.cluster.stopPod(managedPodName(draining.runnerId));
      for (let i = 0; i < 6 && (await mr.mappingOf(teamId)).managementState !== 'SLEEPING'; i += 1) {
        await mr.primary.reconcile(draining.id);
      }
      const sleeping = await mr.mappingOf(teamId);
      assert.equal(sleeping.managementState, 'SLEEPING', scenario);
      assert.equal(sleeping.pvcUid, readyMapping.pvcUid, 'PVC uid kept');
      assert.equal(
        mr.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', sleeping.pvcName)?.metadata.uid,
        pvcBefore.metadata.uid,
        'Cloud Machine disk PVC kept in cluster',
      );
      assert.equal((await db.runner.findUnique({ where: { id: sleeping.runnerId } })) !== null, true, 'Runner row kept');
      assert.equal((await db.workspace.findUnique({ where: { id: cloudWorkspace.id } }))?.deletedAt, null, 'Workspace kept');

      // Status names TEAM_PLAN_NOT_STARTED, and neither demand, sweepDemand nor wake wakes it!
      const st = await mr.service.status(teamId, memberId);
      assert.equal(st.reason?.code, TEAM_PLAN_NOT_STARTED, scenario);
      said(st.reason?.message ?? '');
      assert.ok(st.reason?.message.includes(machine), st.reason?.message);
      assert.equal(st.usable, false);
      assert.equal(await recordManagedDemand(db as unknown as PrismaService, sleeping.runnerId, mr.now()), null);
      assert.equal((await sleepingRunnersWithDemand(db as unknown as PrismaService, 50, mr.now())).includes(sleeping.runnerId), false);
      await assert.rejects(
        mr.service.wake(teamId, `wake-blocked-${scenario}`, memberId),
        (err: { getStatus(): number; getResponse(): { code: string } }) =>
          err.getStatus() === 403 && err.getResponse().code === TEAM_PLAN_NOT_STARTED,
      );
      assert.equal((await mr.mappingOf(teamId)).managementState, 'SLEEPING');

      // 4) Start a paid plan: the limit-stopped service restarts by itself, and the Cloud Machine wakes on the same PVC and claims cloudTurn!
      await billing.startPlan(teamId, adminId, 'TEAM', 2, 'USD');
      alignWithWallClock();
      const restartedSvc = await hosted.settled(svc.id, 'RUNNING');
      assert.equal(restartedSvc.state, 'RUNNING', `${scenario}: service restarts once plan starts`);
      assert.equal(restartedSvc.stopReason, null);

      const wokenCount = await mr.primary.sweepDemand();
      assert.ok(wokenCount >= 1, `${scenario}: sweepDemand finds queued work once plan starts`);
      const wakeOutcomes = await mr.drive(teamId);
      assert.equal(wakeOutcomes.at(-1), 'READY', `${scenario}: Cloud Machine wakes back to READY`);
      const wokenMapping = await mr.mappingOf(teamId);
      assert.equal(wokenMapping.generation, readyMapping.generation + 1, 'next generation on same mapping');
      assert.equal(wokenMapping.pvcUid, readyMapping.pvcUid, 'same PVC kept across sleep and wake');
      const wokenStatus = await mr.service.status(teamId, memberId);
      assert.equal(wokenStatus.usable, true);

      const resumedClaim = await queue.claimSessionForRunner({
        id: wokenMapping.runnerId,
        supportedProviders: [AgentProvider.CLAUDE],
        managedInstance: { mappingId: wokenMapping.id, generation: wokenMapping.generation, podUid: wokenMapping.podUid! },
      });
      assert.equal(resumedClaim?.sessionId, cloudTurn.id, `${scenario}: woken Cloud Machine claims its waiting turn`);

      // Clean up active resources of this scenario before the next iteration.
      await hosted.lifecycle().stop({ accountId: teamId }, svc.id, 'OWNER');
      await mr.putToSleep(teamId).catch(() => undefined);
    }
  });

  await t.test('(8) billing-off vs billing-on team service push notices, record-to-enforce rollout crossings, crash-loop retry in record vs enforce, and per-sandbox stop fault isolation', async () => {
    // --- A. Team hosted-service notice with billing OFF vs billing ON ---
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    const noticeTeam = await makeAccount('TEAM', 2);
    const [owner1, owner2, regularMember] = [await person('NoticeOwner1'), await person('NoticeOwner2'), await person('NoticeMember')];
    await db.accountMember.createMany({
      data: [
        { accountId: noticeTeam, userId: owner1, role: 'OWNER' },
        { accountId: noticeTeam, userId: owner2, role: 'OWNER' },
        { accountId: noticeTeam, userId: regularMember, role: 'MEMBER' },
      ],
    });
    const teamApp = await startService(noticeTeam, 'team-notice-app');

    const pushCalls: Array<{ accountId: string; userId: string | undefined; title: string }> = [];
    const fakePush = {
      notifyOwner: async (accountId: string, notice: { title: string; message: string; priority: 'normal' }, userId?: string) => {
        pushCalls.push({ accountId, userId, title: notice.title });
        return { delivered: true };
      },
    };

    // With billing OFF: ServiceLifecycle.notify passes ownerUserIds = undefined, and deliverServicePushNotice makes ONE
    // notifyOwner(accountId, payload) call with no per-member userId (unchanged from pre-billing).
    setEnv(BILLING_ENABLED_ENV, undefined);
    serviceNoticeOwners.length = 0;
    pushCalls.length = 0;
    await hosted.lifecycle().stop({ accountId: noticeTeam }, teamApp.id, 'AGENT');
    await hosted.settled(teamApp.id, 'STOPPED');
    await serviceSweep.sweep();
    const offRecorded = serviceNoticeOwners.filter((n) => n.accountId === noticeTeam && n.kind === 'STOPPED');
    assert.equal(offRecorded.length, 1);
    assert.equal(offRecorded[0].owners, undefined, 'billing off: ServiceLifecycle.notify passes no owner list');
    await deliverServicePushNotice(db, fakePush, noticeTeam, hosted.notices.at(-1)!, offRecorded[0].owners);
    assert.deepEqual(
      pushCalls.map((c) => [c.accountId, c.userId]),
      [[noticeTeam, undefined]],
      'billing off: exactly one notifyOwner(accountId, ...) call with undefined userId',
    );

    // With billing ON: ServiceLifecycle.notify resolves every live OWNER, and deliverServicePushNotice notifies each OWNER once.
    setEnv(BILLING_ENABLED_ENV, 'true');
    await hosted.lifecycle().startService({ accountId: noticeTeam }, teamApp.id);
    await hosted.settled(teamApp.id, 'RUNNING');
    serviceNoticeOwners.length = 0;
    pushCalls.length = 0;
    await hosted.lifecycle().stop({ accountId: noticeTeam }, teamApp.id, 'AGENT');
    await hosted.settled(teamApp.id, 'STOPPED');
    await serviceSweep.sweep();
    const onRecorded = serviceNoticeOwners.filter((n) => n.accountId === noticeTeam && n.kind === 'STOPPED');
    assert.equal(onRecorded.length, 1);
    assert.deepEqual([...(onRecorded[0].owners ?? [])].sort(), [owner1, owner2].sort());
    await deliverServicePushNotice(db, fakePush, noticeTeam, hosted.notices.at(-1)!, onRecorded[0].owners);
    assert.deepEqual(
      pushCalls.map((c) => [c.accountId, c.userId]).sort((a, b) => (a[1] ?? '').localeCompare(b[1] ?? '')),
      [[noticeTeam, owner1], [noticeTeam, owner2]].sort((a, b) => (a[1] ?? '').localeCompare(b[1] ?? '')),
      'billing on: notifyOwner is called once for each live OWNER and not for MEMBER',
    );

    // --- B. Record-only -> enforce rollout preserves warnings (3d and 30m) and stop notices ---
    const rolloutTeam = await makeAccount('TEAM', 1); // 200 core-hours
    const [roOwnerA, roOwnerB] = [await person('RolloutOwnerA'), await person('RolloutOwnerB')];
    await db.accountMember.createMany({
      data: [
        { accountId: rolloutTeam, userId: roOwnerA, role: 'OWNER' },
        { accountId: rolloutTeam, userId: roOwnerB, role: 'OWNER' },
      ],
    });
    const roSess = await parkedSandboxSession(db, rolloutTeam, undefined, roOwnerA);
    const roSb = await startSandbox(rolloutTeam, roSess);
    const roSvc = await startService(rolloutTeam, 'rollout-app');

    // 1) Cross <= 3d (~70h left at 2 cores = 140 core-hours) in RECORD mode, then switch to ENFORCE: still warns once!
    setEnv(BILLING_LIMITS_ENV, 'record');
    await burn(rolloutTeam, coreHours(60));
    hosted.notices.length = 0;
    serviceNoticeOwners.length = 0;
    await serviceSweep.sweep();
    assert.equal(hosted.notices.length, 0, 'record mode at <=3d sends no notice');
    assert.equal(await db.billingLimitRecord.count({ where: { accountId: rolloutTeam, outcome: 'WARNED_3D' } }), 1);

    setEnv(BILLING_LIMITS_ENV, 'enforce');
    await serviceSweep.sweep();
    assert.equal(hosted.notices.length, 1, 'switching to enforce after recorded WARNED_3D still warns owners once');
    assert.equal(hosted.notices[0].kind, 'USAGE_FORECAST');
    hosted.notices.length = 0;
    await serviceSweep.sweep();
    assert.equal(hosted.notices.length, 0, 'no second 3d warning in enforce');

    // 2) Cross <= 30m (~20m left at 2 cores = 40 core-minutes) in RECORD mode, then switch to ENFORCE: warns session and all owners once!
    setEnv(BILLING_LIMITS_ENV, 'record');
    await burn(rolloutTeam, coreHours(139) + coreMinutes(20));
    w.told.length = 0;
    w.ownerNotices.length = 0;
    hosted.notices.length = 0;
    serviceNoticeOwners.length = 0;
    await db.managedSandbox.update({ where: { id: roSb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 0);
    assert.equal(w.ownerNotices.length, 0);
    assert.equal(hosted.notices.length, 0);
    assert.equal(await db.billingLimitRecord.count({ where: { accountId: rolloutTeam, outcome: 'WARNED' } }), 2);

    setEnv(BILLING_LIMITS_ENV, 'enforce');
    await db.managedSandbox.update({ where: { id: roSb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 1, 'recorded WARNED then enforced still warns the sandbox session once');
    assert.deepEqual(
      w.ownerNotices.filter((n) => n.accountId === rolloutTeam).map((n) => n.userId).sort(),
      [roOwnerA, roOwnerB].sort(),
      'recorded WARNED then enforced still warns every live owner once',
    );
    assert.equal(hosted.notices.length, 1, 'recorded WARNED then enforced still warns service owners once');
    assert.equal(hosted.notices[0].kind, 'USAGE_LOW');

    w.told.length = 0;
    w.ownerNotices.length = 0;
    hosted.notices.length = 0;
    await db.managedSandbox.update({ where: { id: roSb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal(w.told.length, 0, 'enforced 30m warning does not repeat');
    assert.equal(w.ownerNotices.length, 0);
    assert.equal(hosted.notices.length, 0);

    // 3) Cross <= 0 in RECORD mode, then switch to ENFORCE: stops both and tells every live owner once!
    setEnv(BILLING_LIMITS_ENV, 'record');
    await burn(rolloutTeam, coreHours(2));
    await db.managedSandbox.update({ where: { id: roSb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    assert.equal((await sandboxRow(roSb.id)).state, 'RUNNING');
    assert.equal((await hosted.read(roSvc.id)).state, 'RUNNING');
    assert.equal(await db.billingLimitRecord.count({ where: { accountId: rolloutTeam, outcome: 'STOPPED' } }), 2);

    setEnv(BILLING_LIMITS_ENV, 'enforce');
    w.told.length = 0;
    w.ownerNotices.length = 0;
    hosted.notices.length = 0;
    serviceNoticeOwners.length = 0;
    await db.managedSandbox.update({ where: { id: roSb.id }, data: { lastActiveAt: w.clock.now } });
    await w.sweepNow();
    await serviceSweep.sweep();
    await settleStoppedSandbox(roSb.id, 'STOPPED');
    assert.equal((await sandboxRow(roSb.id)).stopReason, 'PLAN_LIMIT');
    assert.equal((await hosted.read(roSvc.id)).stopReason, 'PLAN_LIMIT');
    assert.deepEqual(
      w.ownerNotices.filter((n) => n.accountId === rolloutTeam).map((n) => n.userId).sort(),
      [roOwnerA, roOwnerB].sort(),
      'recorded STOPPED then enforced still tells every live owner once for sandboxes',
    );
    assert.deepEqual(
      [...(serviceNoticeOwners.find((n) => n.accountId === rolloutTeam && n.kind === 'STOPPED')?.owners ?? [])].sort(),
      [roOwnerA, roOwnerB].sort(),
      'recorded STOPPED then enforced still tells every live owner once for hosted services',
    );

    // --- C. CRASH_LOOP retry in record-only mode vs enforce mode ---
    const crashTeamId = randomUUID();
    const crashOwner = await person('CrashOwner');
    await db.account.create({
      data: { id: crashTeamId, kind: 'TEAM', name: 'CrashTeam', slug: crashTeamId, plan: 'TEAM', preferences: { servicesEnabled: true } },
    });
    await db.accountMember.create({ data: { accountId: crashTeamId, userId: crashOwner, role: 'OWNER' } });
    await billing.startPlan(crashTeamId, adminId, 'TEAM', 1, 'USD');
    const crashSvc = await startService(crashTeamId, 'crash-retry-app');
    // End the team's plan so planNotStarted(account) is true.
    await billing.endPlan(crashTeamId, adminId);
    const targetNow = Math.max(Date.now() + 1000, w.clock.now.getTime());
    syncClocks(new Date(targetNow));

    // Put the previously live service into CRASH_LOOP with a due retry.
    await hosted.lifecycle().stop({ accountId: crashTeamId }, crashSvc.id, 'OWNER');
    await hosted.settled(crashSvc.id, 'STOPPED');
    await db.managedService.update({
      where: { id: crashSvc.id },
      data: { state: 'CRASH_LOOP', stopReason: 'CRASH_LOOP', nextRetryAt: new Date(w.clock.now.getTime() - 1000), failure: null },
    });

    // In record-only mode, the due CRASH_LOOP retry is NOT blocked and brings the service back to RUNNING!
    setEnv(BILLING_LIMITS_ENV, 'record');
    const retriedInRecord = await hosted.settled(crashSvc.id, 'RUNNING');
    syncClocks(hosted.world.clock.now);
    assert.equal(retriedInRecord.state, 'RUNNING', 'record-only mode retries a due CRASH_LOOP service even without a team plan');

    // Now put it back in CRASH_LOOP with a due retry under ENFORCE mode: the retry IS blocked and failure explains why!
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    await hosted.lifecycle().stop({ accountId: crashTeamId }, crashSvc.id, 'OWNER');
    await hosted.settled(crashSvc.id, 'STOPPED');
    await db.managedService.update({
      where: { id: crashSvc.id },
      data: { state: 'CRASH_LOOP', stopReason: 'CRASH_LOOP', nextRetryAt: new Date(w.clock.now.getTime() - 1000), failure: null },
    });
    await serviceSweep.sweep();
    const blockedInEnforce = await hosted.read(crashSvc.id);
    assert.deepEqual(
      [blockedInEnforce.state, blockedInEnforce.stopReason, blockedInEnforce.nextRetryAt],
      ['CRASH_LOOP', 'CRASH_LOOP', null],
      'enforce mode blocks the CRASH_LOOP retry and clears nextRetryAt',
    );
    assert.match(
      blockedInEnforce.failure ?? '',
      /The app kept failing, and Orbit did not try it again:.*plan has ended.*Start it again once the limit allows\./,
      'enforce mode writes the owner-visible failure explanation on the CRASH_LOOP row',
    );

    // --- D. SandboxSweep.billingLimits fault isolation when note() throws for one sandbox ---
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    const faultTeam = await makeAccount('TEAM', 2);
    const [faultOwnerA, faultOwnerB] = [await person('FaultOwnerA'), await person('FaultOwnerB')];
    await db.accountMember.createMany({
      data: [
        { accountId: faultTeam, userId: faultOwnerA, role: 'OWNER' },
        { accountId: faultTeam, userId: faultOwnerB, role: 'OWNER' },
      ],
    });
    const [faultSess1, faultSess2] = [
      await parkedSandboxSession(db, faultTeam, undefined, faultOwnerA),
      await parkedSandboxSession(db, faultTeam, undefined, faultOwnerB),
    ];
    const sbFailOnce = await startSandbox(faultTeam, faultSess1);
    const sbHealthy = await startSandbox(faultTeam, faultSess2);
    await burn(faultTeam, coreHours(405)); // 0 left

    const realNote = w.lifecycle.note.bind(w.lifecycle);
    let threwForFirst = false;
    w.lifecycle.note = (async (row: Parameters<typeof realNote>[0], data: Parameters<typeof realNote>[1]) => {
      if (!threwForFirst && row.id === sbFailOnce.id && 'failure' in data) {
        threwForFirst = true;
        throw new Error('simulated note failure on first sandbox');
      }
      return realNote(row, data);
    }) as typeof w.lifecycle.note;

    try {
      w.ownerNotices.length = 0;
      await db.managedSandbox.updateMany({ where: { id: { in: [sbFailOnce.id, sbHealthy.id] } }, data: { lastActiveAt: w.clock.now } });
      const firstPass = await w.sweepNow();
      assert.equal(threwForFirst, true);
      assert.deepEqual(firstPass.stopped, [{ id: sbHealthy.id, reason: 'PLAN_LIMIT' }], 'second sandbox still stops on the first pass');
      await settleStoppedSandbox(sbHealthy.id, 'STOPPED');
      assert.deepEqual(
        w.ownerNotices.filter((n) => n.accountId === faultTeam).map((n) => n.userId).sort(),
        [faultOwnerA, faultOwnerB].sort(),
        'owners still get their stop notice when one sandbox fails to stop and another stops',
      );
      assert.equal((await sandboxRow(sbFailOnce.id)).state, 'RUNNING', 'failed sandbox stays for retry on next sweep');
    } finally {
      w.lifecycle.note = realNote;
    }

    w.ownerNotices.length = 0;
    const secondPass = await w.sweepNow();
    assert.deepEqual(secondPass.stopped, [{ id: sbFailOnce.id, reason: 'PLAN_LIMIT' }], 'next sweep stops the remaining sandbox');
    await settleStoppedSandbox(sbFailOnce.id, 'STOPPED');
    assert.equal(
      w.ownerNotices.filter((n) => n.accountId === faultTeam).length,
      0,
      'owners are not sent a duplicate stop notice on the retry pass',
    );

    // And when the ONLY running sandbox of an account throws on the first pass, sandboxStoppedAt is cleared so owners
    // still receive their stop notice on the retry pass!
    const singleFaultAcct = await makeAccount('PRO');
    const singleFaultSess = await parkedSandboxSession(db, singleFaultAcct);
    const singleSb = await startSandbox(singleFaultAcct, singleFaultSess);
    await burn(singleFaultAcct, coreHours(105));
    let singleThrew = false;
    w.lifecycle.note = (async (row: Parameters<typeof realNote>[0], data: Parameters<typeof realNote>[1]) => {
      if (!singleThrew && row.id === singleSb.id && 'failure' in data) {
        singleThrew = true;
        throw new Error('simulated note failure on sole sandbox');
      }
      return realNote(row, data);
    }) as typeof w.lifecycle.note;
    try {
      w.ownerNotices.length = 0;
      await db.managedSandbox.update({ where: { id: singleSb.id }, data: { lastActiveAt: w.clock.now } });
      const failedPass = await w.sweepNow();
      assert.deepEqual(failedPass.stopped, []);
      assert.equal(w.ownerNotices.filter((n) => n.accountId === singleFaultAcct).length, 0);
    } finally {
      w.lifecycle.note = realNote;
    }
    const retryPass = await w.sweepNow();
    assert.deepEqual(retryPass.stopped, [{ id: singleSb.id, reason: 'PLAN_LIMIT' }]);
    await settleStoppedSandbox(singleSb.id, 'STOPPED');
    assert.equal(
      w.ownerNotices.filter((n) => n.accountId === singleFaultAcct).length,
      1,
      'owner still receives the stop notice once when the sole sandbox succeeds on the retry pass',
    );
  });

  await t.test('(9) a 30-minute warning whose send failed is sent once by a later sweep, while it still holds; so are the owners\' notices', async () => {
    setEnv(BILLING_ENABLED_ENV, 'true');
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    const awaySessions = new Set<string>();
    const awayOwners = new Set<string>();
    const tries: Array<{ sessionId: string; key: string; text: string }> = [];
    const told: typeof tries = [];
    const ownersTold: Array<{ userId: string; title: string }> = [];
    const sweep = new SandboxSweep(db, w.kube, w.lifecycle, w.readiness, {
      now: () => w.clock.now,
      log: { log: () => {}, warn: () => {}, error: () => {} },
      notifier: {
        tell: async (_accountId, sessionId, key, text) => {
          if (!key.includes(':billing-warn:')) return;
          tries.push({ sessionId, key, text });
          if (awaySessions.has(sessionId)) throw new Error('the database is away');
          told.push({ sessionId, key, text });
        },
        tellOwner: async (_accountId, userId, { title }) => {
          if (awayOwners.has(userId)) throw new Error('the database is away');
          ownersTold.push({ userId, title });
        },
      },
    });
    const nextSweep = async () => {
      later(MINUTE);
      await db.managedSandbox.updateMany({ where: { state: 'RUNNING' }, data: { lastActiveAt: w.clock.now } });
      await sweep.sweep();
    };
    const triesOf = (sessionId: string) => tries.filter((n) => n.sessionId === sessionId);
    const toldOf = (sessionId: string) => told.filter((n) => n.sessionId === sessionId);
    /** A Pro account with one sandbox for each of `count` sessions and 25 minutes left at their rate. */
    const low = async (count: number) => {
      const accountId = await makeAccount('PRO');
      const sessions: string[] = [];
      const sandboxes: ManagedSandbox[] = [];
      for (let i = 0; i < count; i += 1) {
        sessions.push(await parkedSandboxSession(db, accountId));
        sandboxes.push(await startSandbox(accountId, sessions[i]));
      }
      await leaveMinutes(accountId, 100, 25 * count);
      return { accountId, sessions, sandboxes };
    };

    // One of two sessions cannot be sent it: the other is, once, and the first is by the sweep that can.
    const a = await low(2);
    const [awayA, reachedA] = a.sessions;
    awaySessions.add(awayA);
    awayOwners.add(a.accountId);
    await nextSweep();
    await nextSweep();
    assert.equal(toldOf(awayA).length, 0);
    assert.equal(toldOf(reachedA).length, 1, 'the other session is warned all the same');
    awaySessions.clear();
    awayOwners.clear();
    await nextSweep();
    assert.equal(toldOf(awayA).length, 1, 'a later sweep sends the warning that failed');
    assert.equal(triesOf(awayA).length, 3, 'one try a sweep');
    assert.equal(new Set(triesOf(awayA).map((n) => `${n.key} ${n.text}`)).size, 1, 'the same key and the same words');
    assert.match(toldOf(awayA)[0].text, /has about \d+ minutes left/);
    const ownerA = () => ownersTold.filter((n) => n.userId === a.accountId).map((n) => n.title);
    assert.deepEqual(ownerA(), ['Sandbox core-hours running low'], 'the owner whose warning failed is sent it too');
    await nextSweep();
    assert.equal(toldOf(awayA).length, 1, 'a sent warning is not repeated');
    assert.equal(toldOf(reachedA).length, 1);
    assert.equal(ownerA().length, 1);

    // The stop at zero: the owner's notice fails on the sweep that stops them, and a later one sends it once.
    awayOwners.add(a.accountId);
    await burn(a.accountId, coreHours(1));
    await nextSweep();
    for (const { id } of a.sandboxes) assert.equal((await settleStoppedSandbox(id)).stopReason, 'PLAN_LIMIT');
    assert.equal(ownerA().length, 1);
    awayOwners.clear();
    await nextSweep();
    await nextSweep();
    assert.deepEqual(ownerA().slice(1), ['Sandboxes stopped: no core-hours left']);

    // The sandbox stopped before its warning could be sent.
    const b = await low(1);
    awaySessions.add(b.sessions[0]);
    awayOwners.add(b.accountId);
    await nextSweep();
    assert.equal(triesOf(b.sessions[0]).length, 1);
    await w.lifecycle.stop(b.accountId, b.sandboxes[0].id, 'AGENT');
    await settleStoppedSandbox(b.sandboxes[0].id);
    awaySessions.clear();
    awayOwners.clear();
    await nextSweep();
    assert.equal(toldOf(b.sessions[0]).length, 0, 'a stopped sandbox is not warned of');
    assert.ok(!ownersTold.some((n) => n.userId === b.accountId));

    // The account rose above 30 minutes before its warning could be sent; the next crossing has a warning of its own.
    const c = await low(1);
    awaySessions.add(c.sessions[0]);
    awayOwners.add(c.accountId);
    await nextSweep();
    assert.equal(triesOf(c.sessions[0]).length, 1);
    await billing.grant(c.accountId, adminId, 0.20, 'USD', 'Above 30 minutes'); // 5 core-hours
    awaySessions.clear();
    awayOwners.clear();
    await nextSweep();
    await nextSweep();
    assert.equal(toldOf(c.sessions[0]).length, 0, 'an account above 30 minutes is not warned');
    assert.ok(!ownersTold.some((n) => n.userId === c.accountId));
    await burn(c.accountId, coreHours(5));
    await nextSweep();
    await nextSweep();
    assert.equal(toldOf(c.sessions[0]).length, 1);
    assert.notEqual(toldOf(c.sessions[0])[0].key, triesOf(c.sessions[0])[0].key, 'the warning of the new crossing');
  });

  await t.test('(10) Free with a balance: on beyond the 10 core-hours, warned once and stopped where it ends', async () => {
    // The middle of a month, so that none ends while the clocks move on.
    const next = w.clock.now;
    syncClocks(new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 15, 12)));
    await w.sweepNow();
    /** On Free, 30 core-hours over before the balance, of which 50 core-minutes can be paid for: by the balance, or up to the cap. */
    const free = async (cap: boolean) => {
      const id = await makeAccount('FREE');
      await burn(id, coreHours(40));
      const pays = (50n * 40_000n) / 60n + 1n;
      await db.billingAccount.create({ data: {
        accountId: id, currency: 'USD', spendCapMicros: cap ? pays : null,
        entries: { create: { kind: 'GRANT', amountMicros: cap ? 5_000_000n : pays, currency: 'USD', reason: 'A trial' } },
      } });
      later(1000);
      await billing.renewDue(w.clock.now);
      return id;
    };
    const sweeps = async (sandboxId: string) => {
      await db.managedSandbox.update({ where: { id: sandboxId }, data: { lastActiveAt: w.clock.now } });
      const { stopped } = await w.sweepNow();
      await serviceSweep.sweep();
      return stopped.filter(({ id }) => id === sandboxId);
    };

    for (const [mode, cap] of [['enforce', false], ['enforce', true], ['record', false]] as const) {
      setEnv(BILLING_LIMITS_ENV, mode);
      const what = `${mode}${cap ? ', with a cap' : ''}`;
      const reason = cap ? 'SPEND_CAP' : 'BALANCE_EMPTY';
      const acct = await free(cap);
      const session = await parkedSandboxSession(db, acct);
      const sb = await startSandbox(acct, session);
      const told = () => w.told.filter((each) => each.accountId === acct);
      const owners = () => w.ownerNotices.filter((each) => each.accountId === acct);

      assert.deepEqual(await sweeps(sb.id), [], what);
      assert.deepEqual([told().length, owners().length], [0, 0], `${what}: 50 minutes are left`);
      later(25 * MINUTE);
      for (let i = 0; i < 3; i += 1) { assert.deepEqual(await sweeps(sb.id), [], what); later(MINUTE); }
      if (mode === 'enforce') {
        assert.deepEqual([told().length, owners().length], [1, 1], `${what}: warned once`);
        assert.match(told()[0].text, cap ? /has about 2\d minutes left.*at its spend cap or too near it/ : /has about 2\d minutes left.*its balance is empty or too low/, what);
      }
      later(30 * MINUTE);
      const stopped = await sweeps(sb.id);
      const records = (await db.billingLimitRecord.findMany({ where: { accountId: acct }, orderBy: { id: 'asc' } })).map((each) => `${each.asked} ${each.outcome} ${each.reason}`);
      if (mode === 'record') {
        assert.deepEqual([stopped, (await sandboxRow(sb.id)).state, told().length, owners().length], [[], 'RUNNING', 0, 0]);
        assert.deepEqual(records, [`SANDBOX WARNED ${reason}`, `SANDBOX STOPPED ${reason}`]);
        await billing.chargeDue(new Date(w.clock.now.getTime() + DAY));
        const { _sum } = await db.billingEntry.aggregate({ where: { billingAccount: { accountId: acct } }, _sum: { amountMicros: true } });
        assert.ok(_sum.amountMicros! < 0n, 'charged as Pro is, below zero');
        await w.lifecycle.stop(acct, sb.id, 'OWNER');
        await settleStoppedSandbox(sb.id, 'STOPPED');
        continue;
      }
      assert.deepEqual([stopped, records], [[{ id: sb.id, reason: 'PLAN_LIMIT' }], []], what);
      assert.equal((await settleStoppedSandbox(sb.id, 'STOPPED')).stopReason, 'PLAN_LIMIT');
      assert.equal(told().length, 2, what);
      assert.match(told()[1].text, cap ? /stopped \(PLAN_LIMIT\).*reached its spend cap/ : /stopped \(PLAN_LIMIT\).*its balance cannot pay for more.*add to the balance/, what);
      assert.doesNotMatch(told().map(({ text }) => text).join(' '), /\$|¥|USD|CNY/, 'an agent is told no amount');
    }

    // A hosted service uses the same core-hours: it stops with them and starts again by itself once an hour can be paid for.
    setEnv(BILLING_LIMITS_ENV, 'enforce');
    const acct = await free(false);
    await billing.grant(acct, adminId, 0.04, 'USD', 'An hour more');
    const svc = await startService(acct, 'free-app');
    later(111 * MINUTE);
    await serviceSweep.sweep();
    assert.deepEqual((({ state, stopReason }) => [state, stopReason])(await hosted.read(svc.id)), ['STOPPED', 'PLAN_LIMIT']);
    await billing.grant(acct, adminId, 1, 'USD', 'More');
    await serviceSweep.sweep();
    assert.equal((await hosted.settled(svc.id)).state, 'RUNNING');
    await hosted.lifecycle().stop({ accountId: acct }, svc.id, 'OWNER');
  });
});
