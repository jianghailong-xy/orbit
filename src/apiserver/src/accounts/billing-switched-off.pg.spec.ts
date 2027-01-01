/**
 * Hosted services that billing stopped, once ORBIT_BILLING_ENABLED is off (service-sweep.ts, service-lifecycle.ts
 * #restartForBilling), over a real PostgreSQL migrated from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/billing-switched-off.pg.spec.ts
 *
 *   (1) one stopped with PLAN_LIMIT and one with PLAN_NOT_STARTED start with the next sweep and nobody is told, while
 *       those that their owner, an agent, an administrator or Settings stopped stay stopped, and so does one of an account
 *       that is off or has hosted apps turned off;
 *   (2) with no service that billing stopped, a sweep reads once more than before, and writes, starts and announces nothing;
 *   (3) billing on again finds no limit state of before: it announces nothing of the earlier stop, and records, stops and
 *       announces a new one once.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';

import type { ServiceLifecycle } from '../managed-runners/service-lifecycle';
import { ServiceSweep } from '../managed-runners/service-sweep';
import { serviceWorld } from '../test-support/service-world';
import { MILLICORE_MS_PER_CORE_HOUR, type PaidPlan, periodFrom } from './billing';
import { BILLING_ENABLED_ENV, BILLING_LIMITS_ENV } from './billing-switch';

const DAY = 24 * 60 * 60_000;
const coreMinutes = (n: number) => BigInt(n * 60_000 * 1000);

test('hosted services that billing stopped, once billing is switched off', {
  skip: !process.env.COORDINATOR_PG_URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const saved = [BILLING_ENABLED_ENV, BILLING_LIMITS_ENV, 'PROVIDER_SECRET_KEY'].map((name) => [name, process.env[name]] as const);
  const setEnv = (name: string, value: string | undefined) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  t.after(() => { for (const [name, value] of saved) setEnv(name, value); });
  const billing = (state: 'off' | 'record' | 'enforce') => {
    setEnv(BILLING_ENABLED_ENV, state === 'off' ? undefined : 'true');
    setEnv(BILLING_LIMITS_ENV, state === 'off' ? undefined : state);
  };
  setEnv('PROVIDER_SECRET_KEY', `switched-off-${randomUUID()}`);

  const w = await serviceWorld(t);
  const { db } = w;
  w.images['web:1'] = { files: { '/app/index.js': 'ok' } };
  w.world.clock.now = new Date();
  await db.serviceDeploymentSetting.create({ data: { id: 1, largestCpuMillis: null, maxServicesPerAccount: 12, largestDiskGiB: null } });
  const now = () => w.world.clock.now;
  const sweep = () => new ServiceSweep(w.lifecycle()).sweep();

  const paid = async (plan: PaidPlan, seats: number | null) => {
    const id = plan === 'TEAM'
      ? (await db.account.create({ data: { id: randomUUID(), kind: 'TEAM', name: 'Harbor', slug: randomUUID(), plan: 'TEAM', preferences: { servicesEnabled: true } } })).id
      : (await db.user.create({ data: { email: `${randomUUID()}@off.invalid`, name: 'Owner', preferences: { servicesEnabled: true } } })).id;
    const startsAt = new Date(now().getTime() - DAY);
    const { id: billingAccountId } = await db.billingAccount.create({ data: { accountId: id, currency: 'USD' } });
    await db.billingPeriod.create({ data: { billingAccountId, ...periodFrom({ plan, seats, currency: 'USD', anchorDay: startsAt.getUTCDate() }, startsAt) } });
    return id;
  };
  const use = (accountId: string, millicoreMs: bigint) => {
    const endedAt = new Date(now().getTime() - 1000);
    return db.managedSandbox.create({ data: {
      accountId, deploymentId: 'before', imageRef: 'postgres:17', pvcName: randomUUID(), cpu: 1000, memoryMiB: 1024, diskGiB: 4, state: 'PURGED',
      runs: { create: { cpu: Number(millicoreMs / 10_000n), startedAt: new Date(endedAt.getTime() - 10_000), endedAt } },
    } });
  };
  const app = async (accountId: string, name: string) => {
    const { id } = await w.lifecycle().create({ accountId }, { from: { image: 'web:1' }, command: 'web:1', port: 8080, name, cpuMillis: 1000 });
    return (await w.settled(id)).id;
  };
  const stateOf = async (id: string) => {
    const { state, stopReason } = await w.read(id);
    return [state, stopReason];
  };
  /** The marks of an account's crossings that are about its hosted services. */
  const marks = async (accountId: string) => Object.entries(await db.billingLimitState.findUnique({ where: { accountId } }) ?? {})
    .filter(([name, value]) => name.startsWith('service') && value !== null).map(([name]) => name).sort();

  billing('enforce');
  const person = await paid('PRO', null);
  const team = await paid('TEAM', 1);
  const offInSettings = await paid('PRO', null);
  const disabled = await paid('PRO', null);
  const limited = await app(person, 'limited');
  const unplanned = await app(team, 'unplanned');
  const settingsOff = await app(offInSettings, 'settings-off');
  const accountOff = await app(disabled, 'account-off');
  const others = {
    OWNER: await app(person, 'by-owner'),
    AGENT: await app(person, 'by-agent'),
    ADMIN: await app(person, 'by-admin'),
    TURNED_OFF_IN_SETTINGS: await app(person, 'by-settings'),
  };
  for (const reason of ['OWNER', 'AGENT', 'ADMIN'] as const) {
    await w.lifecycle().stop({ accountId: person }, others[reason], reason);
    await w.settled(others[reason], 'STOPPED');
  }
  await w.lifecycle().stop({ accountId: person }, others.TURNED_OFF_IN_SETTINGS, 'OWNER');
  await w.settled(others.TURNED_OFF_IN_SETTINGS, 'STOPPED');
  await db.managedService.update({ where: { id: others.TURNED_OFF_IN_SETTINGS }, data: { stopReason: 'TURNED_OFF_IN_SETTINGS' } });

  await t.test('(1) those that billing stopped start with the next sweep, and no other does', async () => {
    // The person is warned first, so that every mark of a crossing is there; then nothing is left.
    await use(person, 100n * BigInt(MILLICORE_MS_PER_CORE_HOUR) - coreMinutes(20));
    await sweep();
    assert.equal(w.told(limited).at(-1), 'USAGE_LOW');
    w.notices.length = 0;
    for (const account of [person, offInSettings, disabled]) await use(account, 100n * BigInt(MILLICORE_MS_PER_CORE_HOUR));
    await db.billingPeriod.updateMany({ where: { billingAccount: { accountId: team } }, data: { endsAt: now(), renews: false } });
    await sweep();
    for (const id of [limited, settingsOff, accountOff]) assert.deepEqual(await stateOf(id), ['STOPPED', 'PLAN_LIMIT']);
    assert.deepEqual(await stateOf(unplanned), ['STOPPED', 'PLAN_NOT_STARTED']);
    assert.deepEqual([w.told(limited), w.told(unplanned)], [['STOPPED'], ['STOPPED']]);
    assert.ok((await marks(person)).includes('serviceStoppedAt') && (await marks(person)).includes('serviceWarned30mAt'));
    assert.ok((await marks(team)).includes('serviceStoppedAt'));
    await db.user.update({ where: { id: offInSettings }, data: { preferences: { servicesEnabled: false } } });
    await db.user.update({ where: { id: disabled }, data: { disabledAt: now() } });

    billing('off');
    w.notices.length = 0;
    await sweep();
    for (const id of [limited, unplanned]) {
      assert.notEqual((await w.read(id)).state, 'STOPPED', 'the next sweep starts it');
      assert.equal((await w.settled(id)).stopReason, null);
    }
    for (const id of [limited, unplanned]) assert.deepEqual(w.told(id), [], 'a start is not announced, and its stop not again');
    assert.deepEqual([await marks(person), await marks(team)], [[], []]);

    for (const [reason, id] of Object.entries(others)) assert.deepEqual(await stateOf(id), ['STOPPED', reason]);
    assert.deepEqual(await stateOf(settingsOff), ['STOPPED', 'PLAN_LIMIT'], 'hosted apps are off in its Settings');
    assert.deepEqual(await stateOf(accountOff), ['DELETED', 'ACCOUNT_DISABLED'], 'as every app of an account that is off');
    assert.equal(await db.managedServiceRun.count({ where: { serviceId: accountOff, endedAt: null } }), 0);
  });

  await t.test('(2) with none that billing stopped, a sweep does what it did before, after one read', async () => {
    billing('off');
    await db.managedService.update({ where: { id: settingsOff }, data: { stopReason: 'OWNER' } });
    for (const id of [limited, unplanned]) {
      await w.lifecycle().stop({ accountId: (await w.read(id)).accountId }, id, 'OWNER');
      await w.settled(id, 'STOPPED');
    }
    const all = async () => [
      await db.managedService.findMany({ orderBy: { id: 'asc' } }), await db.managedServiceRun.findMany({ orderBy: { id: 'asc' } }),
      await db.billingLimitState.findMany({ orderBy: { accountId: 'asc' } }), await db.billingLimitRecord.count(),
    ];
    const before = await all();
    w.notices.length = 0;
    const asked: string[] = [];
    const watched = db.$extends({ query: { $allOperations: ({ model, operation, args, query }) => {
      asked.push(`${model}.${operation}`);
      return query(args);
    } } }) as unknown as PrismaClient;
    const lifecycle = Object.create(w.lifecycle(), { db: { value: watched } }) as ServiceLifecycle;
    await new ServiceSweep(lifecycle).sweep();
    assert.deepEqual(asked, ['ManagedService.findMany', 'ManagedService.findMany'], 'the read of those billing stopped, and the sweep’s own');
    assert.deepEqual(await all(), before);
    assert.deepEqual(w.notices, []);
  });

  await t.test('(3) billing on again: nothing is left of the earlier stop, and a new one is told once', async () => {
    billing('off');
    // As (1) left them: running, after billing had stopped them.
    for (const id of [limited, unplanned]) {
      await w.lifecycle().startService({ accountId: (await w.read(id)).accountId }, id);
      await w.settled(id);
    }
    await db.billingEntry.create({ data: {
      billingAccountId: (await db.billingAccount.findUniqueOrThrow({ where: { accountId: person } })).id,
      kind: 'GRANT', amountMicros: 1_000_000_000n, currency: 'USD', reason: 'more',
    } });
    w.notices.length = 0;
    const records = () => db.billingLimitRecord.count({ where: { accountId: team, asked: 'SERVICE', outcome: 'STOPPED' } });
    const recorded = await records();

    billing('record');
    await sweep();
    await sweep();
    assert.deepEqual([await stateOf(limited), await stateOf(unplanned)], [['RUNNING', null], ['RUNNING', null]]);
    assert.deepEqual([w.told(limited), w.told(unplanned)], [[], []]);
    assert.deepEqual(await marks(person), []);
    assert.equal(await records(), recorded + 1, 'the team’s new crossing is recorded: no mark of the old one hides it');

    billing('enforce');
    await sweep();
    await sweep();
    assert.deepEqual([await stateOf(limited), w.told(limited)], [['RUNNING', null], []]);
    assert.deepEqual([await stateOf(unplanned), w.told(unplanned)], [['STOPPED', 'PLAN_NOT_STARTED'], ['STOPPED']], 'a new stop, told once');
  });
});
