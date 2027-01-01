/**
 * The limits a sandbox and a hosted service meet when they start (docs/account-balance-design.md §5, billing-limits.ts), over
 * the PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, through the real sandbox and service lifecycles:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-limits.pg.spec.ts
 *
 * Each scenario is run twice, on accounts of its own: with limits enforced, and only recorded, where the same requests all
 * start and each decision leaves one record.
 *
 *   (1) ten sandboxes asked for at one moment with a few core-minutes left: only those that fit start;
 *   (2) what is refused and never held: a size the plan never runs, more time beyond what is left, a hosted service;
 *   (3) each reason a sandbox is held for, in the words its agent reads;
 *   (3b) a person on Free with a balance goes on beyond the 10 core-hours, at 2 cores and no more;
 *   (4) a held one starts once an administrator grants an amount or a service stops, and is dropped once its session ended;
 *   (5) an old sandbox is recycled for one that was held only when it is let go;
 *   (6) a held request changes no other account's place in the queue;
 *   (7) with billing off nothing is limited or recorded.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';
import type { ManagedSandboxKind } from '@prisma/client';

import type { SandboxCreateRequest } from '../managed-runners/sandbox-lifecycle';
import { SandboxControl } from '../managed-runners/sandbox-control';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import type { PrismaService } from '../prisma/prisma.service';
import { QUEUE_MINUTE as MINUTE, queueWorld } from '../test-support/sandbox-queue-world';
import { parkedSandboxSession } from '../test-support/sandbox-world';
import { serviceWorld } from '../test-support/service-world';
import { MILLICORE_MS_PER_CORE_HOUR, type PaidPlan, periodFrom } from './billing';
import { type ComputeAsk, computeLimit, PLAN_LIMIT } from './billing-limits';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV, readBillingLimits } from './billing-switch';
import { BillingService } from './billing.service';

const URL_ = process.env.COORDINATOR_PG_URL;
const DAY = 24 * 60 * MINUTE;
/** Millicore-milliseconds of `n` core-minutes. */
const coreMinutes = (n: number) => BigInt(n) * 1000n * BigInt(MINUTE);

test('the setting: record unless it says enforce', () => {
  for (const said of [undefined, '', ' record ', 'RECORD']) assert.deepEqual(readBillingLimits(said), { enforced: false, problem: null });
  assert.deepEqual(readBillingLimits('Enforce'), { enforced: true, problem: null });
  for (const said of ['true', 'on', 'enforced']) {
    const read = readBillingLimits(said);
    assert.equal(read.enforced, false, said);
    assert.match(read.problem!, /ORBIT_BILLING_LIMITS=.* limits are only recorded/);
  }
});

test('the limits of a plan', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const env = Object.fromEntries([BILLING_ENABLED_ENV, BILLING_LIMITS_ENV, 'PROVIDER_SECRET_KEY'].map((name) => [name, process.env[name]]));
  const set = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  t.after(() => { for (const [name, value] of Object.entries(env)) set(name, value); });
  set(BILLING_ENABLED_ENV, 'true');
  set('PROVIDER_SECRET_KEY', `limits-${randomUUID()}`);

  const hosted = await serviceWorld(t);
  hosted.images['web:1'] = { files: { '/app/index.js': 'x' } };
  const { db } = hosted;
  await db.serviceDeploymentSetting.create({ data: { id: 1, largestCpuMillis: null, maxServicesPerAccount: 9, largestDiskGiB: null } });
  const w = await queueWorld(db);
  // The administrator's changes are made now, so the two worlds' clocks start from now too.
  const later = (ms: number) => { w.clock.now = new Date(w.clock.now.getTime() + ms); hosted.world.clock.now = w.clock.now; };
  w.clock.now = new Date();
  later(0);
  await w.sweepNow();
  const control = new SandboxControl(db as unknown as PrismaService, {
    enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep,
  } as unknown as SandboxRuntime);
  const billing = new BillingService(db as unknown as PrismaService);
  const { id: adminId } = await db.user.create({ data: { email: `${randomUUID()}@limits.invalid`, name: 'Admin', role: 'ADMIN' } });

  const person = async () => (await db.user.create({ data: { email: `${randomUUID()}@limits.invalid`, name: 'Alex' } })).id;
  /** An account on Free, or on `plan` since yesterday. */
  const account = async (plan: 'FREE' | PaidPlan = 'FREE', seats: number | null = null) => {
    let id: string = randomUUID();
    if (plan === 'TEAM') await db.account.create({ data: { id, kind: 'TEAM', name: 'Team', slug: id, plan: 'TEAM' } });
    else id = await person();
    if (plan !== 'FREE') {
      const startsAt = new Date(w.clock.now.getTime() - DAY);
      const { id: billingAccountId } = await db.billingAccount.create({ data: { accountId: id, currency: 'USD' } });
      await db.billingPeriod.create({ data: { billingAccountId, ...periodFrom({ plan, seats, currency: 'USD', anchorDay: startsAt.getUTCDate() }, startsAt) } });
    }
    return id;
  };
  /** One second of a run a moment ago, of whatever size used `millicoreMs`. */
  const uses = (accountId: string, millicoreMs: bigint, actorId: string | null = null) => {
    const endedAt = w.clock.now;
    const cpu = Number(millicoreMs / 1000n);
    return db.managedSandbox.create({ data: {
      accountId, deploymentId: 'before', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 1000, memoryMiB: 1024, diskGiB: 4, state: 'PURGED',
      runs: { create: { cpu, actorId, startedAt: new Date(endedAt.getTime() - 1000), endedAt } },
    } });
  };
  /** Leaves `minutes` core-minutes of the `included` core-hours. */
  const leaves = (accountId: string, included: number, minutes: number) =>
    uses(accountId, BigInt(included) * BigInt(MILLICORE_MS_PER_CORE_HOUR) - coreMinutes(minutes));
  const records = async (accountId: string) => (await db.billingLimitRecord.findMany({ where: { accountId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }));
  const said = async (accountId: string) => (await records(accountId)).map(({ asked, outcome, reason }) => `${asked} ${outcome} ${reason}`);
  const ask = (accountId: string, cores = 1, over: Partial<SandboxCreateRequest> = {}) => w.ask(accountId, { cpuMillis: cores * 1000, ...over });
  const holdOf = async (id: string) => { const row = await w.row(id); return row.state === 'QUEUED' ? row.allowanceHold : row.state; };
  /** Stops whatever the account has left running or waiting, so that the next case has the cluster to itself. */
  const clear = async (accountId: string) => {
    for (const { id } of await db.managedSandbox.findMany({ where: { accountId, reservedPods: { gt: 0 } }, select: { id: true } })) {
      await w.lifecycle.stop(accountId, id, 'AGENT');
      await w.settle(id);
    }
  };
  const pass = async () => { later(3_000); return w.lifecycle.queuePass(); };
  const service = (accountId: string, cpuMillis: number, requiredSecrets: string[] = []) => hosted.lifecycle().create({ accountId }, {
    from: { image: 'web:1' }, command: 'web:1', port: 8080, name: `web-${randomUUID().slice(0, 8)}`, cpuMillis, requiredSecrets,
  });
  const refusal = (reason: string, words: RegExp) => (error: { getStatus(): number; getResponse(): { code: string; reason: string; message: string } }) => {
    const { code, reason: why, message } = error.getResponse();
    assert.deepEqual([error.getStatus(), code, why], [409, PLAN_LIMIT, reason], message);
    assert.match(message, words);
    assert.doesNotMatch(message, /\$|¥|USD|CNY/, 'no amount');
    return true;
  };

  for (const mode of ['enforce', 'record'] as const) {
    const enforced = mode === 'enforce';
    await t.test(`limits: ${mode}`, async (m) => {
      set(BILLING_LIMITS_ENV, enforced ? 'enforce' : undefined);

      await m.test('(1) of ten asked for at once, those that fit start', async () => {
        const mine = await account('PRO');
        await leaves(mine, 100, 45);
        const made = await Promise.all(Array.from({ length: 10 }, () => ask(mine)));
        const holds = await Promise.all(made.map(({ id }) => holdOf(id)));
        const started = holds.filter((hold) => hold === 'RESOLVING').length;
        assert.equal(started, enforced ? 4 : 10, '10 minutes of each: 45 core-minutes are enough for four');
        assert.equal(holds.filter((hold) => hold === 'CORE_HOURS').length, 10 - started);
        const left = await records(mine);
        assert.deepEqual(left.map((r) => [r.outcome, r.reason, r.neededMillicoreMs, r.leftMillicoreMs]),
          enforced ? [] : [5, 6, 7, 8, 9, 10].map((n) => ['HELD', 'CORE_HOURS', coreMinutes(10 * n), coreMinutes(45)]));
        assert.equal(new Set(left.map(({ sandboxId }) => sandboxId)).size, enforced ? 0 : 6);
        await pass();
        assert.equal((await Promise.all(made.map(({ id }) => holdOf(id)))).filter((hold) => hold === 'CORE_HOURS').length, enforced ? 6 : 0);
        assert.equal((await records(mine)).length, enforced ? 0 : 6, 'and a pass records nothing again');
        await clear(mine);
      });

      await m.test('(2) a size the plan never runs is refused, on a create and on a wake', async () => {
        const free = await account();
        const large = ask(free, 4);
        if (enforced) {
          await assert.rejects(large, refusal('OVER_PLAN', /A sandbox of 4 cores cannot start here: the Free plan never runs more than 2 cores at once\. Ask for less cpu/));
          assert.equal(await db.managedSandbox.count({ where: { accountId: free } }), 0);
        } else {
          assert.equal((await large).state, 'RESOLVING');
          await clear(free);
        }
        const small = await w.made(free);
        await w.stopped(free, small.id);
        const wake = w.lifecycle.wake({ accountId: free, sandboxId: small.id, runsForSessionId: null, cpuMillis: 4000 } as never);
        if (enforced) {
          await assert.rejects(wake, refusal('OVER_PLAN', /Free plan/));
          assert.equal((await w.row(small.id)).state, 'STOPPED');
        } else assert.equal((await wake).state, 'WAKING');
        await clear(free);
        assert.deepEqual(await said(free), enforced ? [] : ['SANDBOX REFUSED OVER_PLAN', 'SANDBOX REFUSED OVER_PLAN']);
      });

      await m.test('(2) more time beyond what is left is refused, and the sandbox keeps its end', async () => {
        const free = await account();
        await leaves(free, 10, 15);
        const { id } = await w.made(free);
        const first = await w.lifecycle.extend(free, id, 30);
        assert.deepEqual(await said(free), [], '15 core-minutes are 10 minutes of its one core, counted once');
        later(6 * MINUTE);
        const more = w.lifecycle.extend(free, id, 30);
        if (enforced) await assert.rejects(more, refusal('CORE_HOURS', new RegExp(`got no more time: .* It still stops at ${first.stopsAt!.toISOString()}`)));
        const ends = (await more.catch(() => w.row(id))).stopsAt!.getTime() - first.stopsAt!.getTime();
        assert.equal(ends, enforced ? 0 : 30 * MINUTE);
        assert.deepEqual([(await w.row(id)).state, await said(free)], ['RUNNING', enforced ? [] : ['MORE_TIME REFUSED CORE_HOURS']]);
        await w.stopped(free, id);
      });

      await m.test('(2) a hosted service that does not fit is refused, when it is made and when it is started again', async () => {
        const pro = await account('PRO');
        await leaves(pro, 100, 30);
        const large = service(pro, 1000);
        if (enforced) {
          await assert.rejects(large, refusal('CORE_HOURS', /A hosted service of 1 core was not started: too little is left .* does not wait in a queue/));
          assert.equal(await db.managedService.count({ where: { accountId: pro } }), 0);
        } else await hosted.lifecycle().delete({ accountId: pro }, (await large).id);
        const { id } = await service(pro, 250);
        await hosted.settled(id);
        await hosted.lifecycle().stop({ accountId: pro }, id);
        await hosted.settled(id, 'STOPPED');
        await uses(pro, coreMinutes(20));
        const again = hosted.lifecycle().startService({ accountId: pro }, id);
        if (enforced) {
          await assert.rejects(again, refusal('CORE_HOURS', /was not started/));
          await assert.rejects(hosted.lifecycle().restart({ accountId: pro }, id), refusal('CORE_HOURS', /was not started/));
          await assert.rejects(hosted.lifecycle().deploy({ accountId: pro }, id, { command: 'web:1' }), refusal('CORE_HOURS', /was not started/));
          assert.equal((await hosted.read(id)).state, 'STOPPED');
        } else {
          assert.equal((await again).state, 'DEPLOYING');
          await hosted.settled(id);
          await hosted.lifecycle().restart({ accountId: pro }, id);
          assert.equal((await said(pro)).length, 2, 'one that runs is not decided again');
        }
        assert.deepEqual(await said(pro), enforced ? [] : ['SERVICE REFUSED CORE_HOURS', 'SERVICE REFUSED CORE_HOURS']);
        await hosted.drop(id).catch(() => hosted.lifecycle().delete({ accountId: pro }, id));

        const over = service(await account(), 4000);
        if (enforced) await assert.rejects(over, refusal('OVER_PLAN', /A hosted service of 4 cores was not started: the Free plan/));
        else await hosted.lifecycle().delete({ accountId: (await over).accountId }, (await over).id);
      });

      await m.test('(2) one that waited for a secret starts only if there is still enough for it', async () => {
        const pro = await account('PRO');
        const waiting = await service(pro, 1000, ['API_KEY']);
        await hosted.pass(waiting.id);
        assert.equal((await hosted.read(waiting.id)).state, 'AWAITING_SECRETS');
        await leaves(pro, 100, 30);
        await hosted.pass(waiting.id);
        assert.deepEqual([(await hosted.read(waiting.id)).state, await said(pro)], ['AWAITING_SECRETS', []], 'nothing is decided while it cannot start');
        await hosted.lifecycle().putSecret(waiting, undefined, 'API_KEY', 'a value');
        const after = await hosted.settled(waiting.id, enforced ? 'FAILED' : 'RUNNING');
        if (enforced) assert.match(after.failure!, /Its secrets are set, and it was not started: too little is left/);
        assert.deepEqual(await said(pro), enforced ? [] : ['SERVICE REFUSED CORE_HOURS']);
        await hosted.lifecycle().delete({ accountId: pro }, waiting.id);
      });

      await m.test('(3b) on Free a balance pays beyond the 10 core-hours, and for no larger size', async () => {
        const free = await account();
        await uses(free, 60n * BigInt(MILLICORE_MS_PER_CORE_HOUR));
        const none = await ask(free);
        assert.equal(await holdOf(none.id), enforced ? 'CORE_HOURS' : 'RESOLVING');
        assert.deepEqual(await said(free), enforced ? [] : ['SANDBOX HELD CORE_HOURS']);
        await clear(free);
        // $0.02 is half a core-hour, whatever was used before it. The job opens the period at this world's time.
        await db.billingAccount.create({ data: { accountId: free, currency: 'USD', entries: { create: { kind: 'GRANT', amountMicros: 20_000n, currency: 'USD' } } } });
        await billing.renewDue(w.clock.now);
        const { id } = await w.made(free);
        assert.equal((await w.row(id)).state, 'RUNNING');
        const hosts = service(free, 1000);
        if (enforced) await assert.rejects(hosts, refusal('BALANCE_EMPTY', /its balance is empty or too low to pay for more\. Its owner can ask .* to add to the balance/));
        else await hosted.lifecycle().delete({ accountId: free }, (await hosts).id);
        // A third core at once, and one sandbox of 4, whatever the balance.
        await billing.grant(free, adminId, 100, 'USD', 'Much more');
        assert.equal(await holdOf((await ask(free, 2)).id), enforced ? 'RUNNING' : 'RESOLVING');
        const large = ask(free, 4);
        if (enforced) await assert.rejects(large, refusal('OVER_PLAN', /the Free plan never runs more than 2 cores at once/));
        else assert.equal((await large).state, 'RESOLVING');
        assert.deepEqual((await said(free)).slice(1), enforced ? [] : ['SERVICE REFUSED BALANCE_EMPTY', 'SANDBOX HELD RUNNING', 'SANDBOX REFUSED OVER_PLAN']);
        await clear(free);
      });

      await m.test('(3) each reason has the words its agent reads', async () => {
        const included = "too little is left of the core-hours this account's plan includes";
        const ADMIN = 'an administrator of this Orbit server';
        const owner = await person();
        const scenes: Record<string, { why: string; can: string; account: () => Promise<string>; actorId?: string }> = {
          CORE_HOURS: {
            why: included, can: `More come with its next period. Before then its owner can ask ${ADMIN} for a larger plan, or for extra usage, which its balance pays for.`,
            account: async () => { const id = await account(); await leaves(id, 10, 9); return id; },
          },
          BALANCE_EMPTY: {
            why: `${included}, and its balance is empty or too low to pay for more`,
            can: `Its owner can ask ${ADMIN} to add to the balance. More core-hours come with its next period.`,
            account: async () => { const id = await account('PRO'); await billing.grant(id, adminId, 0.005, 'USD', 'A trial'); await leaves(id, 100, 0); return id; },
          },
          SPEND_CAP: {
            why: `${included}, and its extra usage is at its spend cap or too near it`,
            can: `Its owner can ask ${ADMIN} to raise the cap. More core-hours come with its next period.`,
            account: async () => {
              const id = await account('PRO');
              await billing.grant(id, adminId, 5, 'USD', 'A trial');
              await db.billingAccount.update({ where: { accountId: id }, data: { spendCapMicros: 5_000n } });
              await leaves(id, 100, 0);
              return id;
            },
          },
          MEMBER_CAP: {
            why: 'too little is left of the sandbox core-hours this team allows the member it runs for in a month',
            can: 'An owner of the team can raise that limit. It starts again with the next calendar month.', actorId: owner,
            account: async () => {
              const id = await account('TEAM', 2);
              await db.accountMember.create({ data: { accountId: id, userId: owner, role: 'OWNER', sandboxCoreHoursCap: 1 } });
              await uses(id, coreMinutes(51), owner);
              return id;
            },
          },
          RUNNING: {
            why: 'with what this account runs already, it is more than its plan allows at once',
            can: 'Free runs 2 cores in all and Pro 32, hosted services included, and a team 2 sandboxes for each seat. Stop one that is no longer '
              + `needed, or its owner can ask ${ADMIN} for a larger plan or more seats.`,
            account: async () => { const id = await account('TEAM', 1); await ask(id); await ask(id); return id; },
          },
        };
        for (const [hold, scene] of Object.entries(scenes)) {
          const accountId = await scene.account();
          const caller = { accountId, actorId: scene.actorId ?? null, runnerId: null };
          const receipt = await control.create(caller, { purpose: hold, cpu: 1, seed: 'none' });
          if (!enforced) {
            assert.deepEqual([receipt.state, receipt.hold, receipt.message, await said(accountId)], ['RESOLVING', undefined, undefined, [`SANDBOX HELD ${hold}`]], hold);
          } else {
            const words = `Sandbox ${uuidToBase62(receipt.id)} is held, and waits for no room: ${scene.why}. ${scene.can} `
              + 'It starts by itself once that lets it and there is room, and this session is told. It waits until then unless it is stopped or this session ends.';
            assert.deepEqual([receipt.state, receipt.hold, receipt.queuePosition, receipt.message], ['QUEUED', hold, null, words], hold);
            await assert.rejects(w.lifecycle.extend(accountId, receipt.id, 10), /Only a running sandbox/);
            assert.deepEqual(await records(accountId), []);
          }
          await clear(accountId);
        }

        // Its plan ended: held, or refused more time and a service, whatever the setting says.
        const team = await account('TEAM', 1);
        const running = await w.made(team);
        await db.billingPeriod.updateMany({ where: { billingAccount: { accountId: team } }, data: { endsAt: w.clock.now, renews: false } });
        const receipt = await control.create({ accountId: team, actorId: null, runnerId: null }, { purpose: 'No plan', cpu: 1, seed: 'none' });
        assert.equal(receipt.hold, 'PLAN_NOT_STARTED');
        assert.match(receipt.message!, /is held, and waits for no room: this team's plan has ended, and an administrator of this Orbit server must start a new one\..*It starts once a new plan starts and there is room/);
        await assert.rejects(w.lifecycle.extend(team, running.id, 10), refusal('PLAN_NOT_STARTED', /got no more time: this team's plan has ended/));
        await pass();
        assert.equal(await holdOf(receipt.id), 'PLAN_NOT_STARTED');
        assert.deepEqual(await records(team), []);
        await clear(team);
      });

      await m.test('(4) a held one starts once an administrator grants an amount, and is dropped once its session ended', async () => {
        const pro = await account('PRO');
        await leaves(pro, 100, 0);
        const session = await parkedSandboxSession(db, pro);
        const [first, second] = [await ask(pro), await ask(pro, 1, { runsForSessionId: session, createdBySessionId: session })];
        assert.deepEqual([await holdOf(first.id), await holdOf(second.id)], enforced ? ['CORE_HOURS', 'CORE_HOURS'] : ['RESOLVING', 'RESOLVING']);
        assert.equal((await said(pro)).length, enforced ? 0 : 2);
        await pass();
        assert.equal(await holdOf(first.id), enforced ? 'CORE_HOURS' : 'RESOLVING');
        await db.session.update({ where: { id: session }, data: { completedAt: new Date() } });
        await billing.grant(pro, adminId, 5, 'USD', 'A trial');
        const { moved } = await pass();
        if (enforced) {
          assert.deepEqual(moved, [first.id]);
          const dropped = await w.row(second.id);
          assert.deepEqual([dropped.state, dropped.stopReason], ['CANCELLED', 'SESSION_ENDED'], 'never started, though there was enough for it');
        }
        assert.equal((await w.settle(first.id)).state, 'RUNNING');
        await clear(pro);
      });

      await m.test('(4) what runs too many at once waits for a hosted service to stop', async () => {
        const free = await account();
        const { id } = await service(free, 1500);
        await hosted.settled(id);
        const waits = await ask(free);
        assert.deepEqual([await holdOf(waits.id), await said(free)], enforced ? ['RUNNING', []] : ['RESOLVING', ['SANDBOX HELD RUNNING']]);
        await pass();
        assert.equal(await holdOf(waits.id), enforced ? 'RUNNING' : 'RESOLVING');
        await db.managedSandboxQueue.updateMany({ data: { retryAt: new Date(w.clock.now.getTime() + 30_000) } });
        await hosted.lifecycle().stop({ accountId: free }, id);
        await hosted.settled(id, 'STOPPED');
        later(0);
        await pass();
        assert.equal((await w.settle(waits.id)).state, 'RUNNING');
        await w.stopped(free, waits.id);
      });

      await m.test('(5) nothing is recycled for one that is held until it is let go', async () => {
        const kept = w.lifecycle as unknown as { keptLimit: number };
        const usual = kept.keptLimit;
        kept.keptLimit = 1;
        try {
          const pro = await account('PRO');
          const old = await w.made(pro);
          await w.stopped(pro, old.id);
          await leaves(pro, 100, 0);
          const waits = await ask(pro);
          await pass();
          assert.equal((await w.row(old.id)).state, enforced ? 'STOPPED' : 'PURGED');
          await billing.grant(pro, adminId, 5, 'USD', 'A trial');
          await pass();
          assert.deepEqual([(await w.row(old.id)).purgeReason, (await w.settle(waits.id)).state], ['RECYCLED', 'RUNNING']);
          await w.stopped(pro, waits.id);
        } finally {
          kept.keptLimit = usual;
        }
      });

      await m.test('(6) a held one changes no other account’s place', async () => {
        const free = await account();
        await leaves(free, 10, 0);
        const held = await ask(free);
        w.quota({ pods: 0 });
        // Recorded only, it was let into the queue for room, and takes its place there like any other.
        await w.settle(held.id);
        later(1_000);
        const other = await account('PRO');
        const waits = await w.made(other);
        assert.deepEqual([waits.state, waits.allowanceHold], ['QUEUED', null], 'for room');
        assert.equal(await w.lifecycle.queuePosition(waits), enforced ? 1 : 2);
        w.quota(null);
        await clear(free);
        await clear(other);
      });
    });
  }

  await t.test('what each kind needs, with nothing written', async () => {
    const pro = await account('PRO');
    await leaves(pro, 100, 59);
    const limit = (asked: ComputeAsk['asked'], cpu = 1000) => db.$transaction((tx) => computeLimit(tx, { accountId: pro, asked, cpu, at: w.clock.now }));
    const needed = async (asked: ComputeAsk['asked']) => (await limit(asked, 32_000))!.neededMillicoreMs! / coreMinutes(32);
    assert.deepEqual(await Promise.all((['LINUX', 'WINDOWS', 'ANDROID', 'MACOS', 'MORE_TIME', 'SERVICE'] satisfies (ManagedSandboxKind | 'MORE_TIME' | 'SERVICE')[]).map(needed)),
      [10n, 30n, 30n, 30n, 10n, 60n]);
    assert.deepEqual([await limit('MACOS'), (await limit('SERVICE'))!.reason], [null, 'CORE_HOURS']);
    assert.equal((await limit('LINUX', 32_500))!.reason, 'OVER_PLAN');
    assert.deepEqual(await records(pro), []);
  });

  await t.test('(7) with billing off nothing is limited or recorded', async () => {
    set(BILLING_ENABLED_ENV, undefined);
    set(BILLING_LIMITS_ENV, 'enforce');
    const free = await account();
    await leaves(free, 10, 0);
    const large = await ask(free, 4);
    assert.equal(large.state, 'RESOLVING');
    assert.deepEqual(await records(free), []);
  });
});
