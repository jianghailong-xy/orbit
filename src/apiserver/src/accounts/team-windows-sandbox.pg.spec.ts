/**
 * A team's 4-core Windows sandboxes against its pooled allowance (docs/team-design.md §8.1,
 * managed-runners/managed-sandbox-capacity.ts), over the production apiserver, the real sandbox lifecycle, readiness and
 * admission, a fake Kubernetes namespace with a KVM Node, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/accounts/team-windows-sandbox.pg.spec.ts
 *
 *   (1) the running limit, 2 × seats, counts sandboxes and not cores: four of 4 cores run at 2 seats, and the fifth waits
 *       until one of them stops;
 *   (2) each hour of one is 4 core-hours of the pool and of the member who started it: at exactly their cap that member
 *       waits and another does not, and at exactly the pool's 400 core-hours everybody does.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { censusFixtures, type CensusAccount } from '../auth/tenant-isolation-fixtures';
import { SandboxControl, type SandboxCaller } from '../managed-runners/sandbox-control';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { sandboxWorld } from '../test-support/sandbox-world';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const HOUR = 3_600_000;

test("a team's 4-core Windows sandboxes against its pooled allowance", { skip: !URL, concurrency: 1, timeout: 300_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const jwtSecret = `team-windows-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, { MODEL_CATALOG_URL: 'http://127.0.0.1:9/' });
  const { api, ok, account, team, runner, workspace, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });

  const w = await sandboxWorld(db, { kvm: true });
  // A month that is over, so that the usage page reads all of it whatever the day.
  w.clock.now = new Date('2026-11-10T00:00:00.000Z');
  /** Readiness as of now: every canary, the Windows one too, passed. Nothing runs when this is asked. */
  const ready = async () => {
    await w.sweepNow();
    await w.readiness!.refreshWindows();
  };
  await ready();
  const control = new SandboxControl(
    db as unknown as PrismaService,
    { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime,
  );
  const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
  const advanceUntil = async (id: string, what: string, done: (now: Awaited<ReturnType<typeof row>>) => boolean) => {
    for (let i = 0; i < 10 && !done(await row(id)); i += 1) await w.lifecycle.advance(id);
    const last = await row(id);
    assert.ok(done(last), `${id} is not ${what}: ${last.state} ${last.failure ?? ''}`);
  };

  /** A team of 2 seats, its OWNER and a MEMBER, and how each asks for a sandbox: the OWNER in the app, the MEMBER's agent in their session. */
  const twoSeats = async (name: string) => {
    const [ownerUser, memberUser] = [await account(`${name}-owner`, 'MEMBER'), await account(`${name}-member`, 'MEMBER')];
    const teamId = await team(name, [[ownerUser, 'OWNER'], [memberUser, 'MEMBER']]);
    await db.account.update({ where: { id: teamId }, data: { seats: 2 } });
    const runnerId = await runner(teamId, `${name}-runner`);
    const sessionId = await session(teamId, await workspace(teamId, runnerId, `${name}-ws`), runnerId, `${name} session`, memberUser.userId);
    const inTeam = (who: CensusAccount): CensusAccount => ({ ...who, accountId: teamId });
    return {
      teamId, owner: inTeam(ownerUser), member: inTeam(memberUser),
      asOwner: { accountId: teamId, actorId: ownerUser.userId, runnerId: null } as SandboxCaller,
      asMember: { accountId: teamId, runnerId, sessionHeader: sessionId } as SandboxCaller,
    };
  };
  /** Asks for a 4-core Windows sandbox; `hold` is why the team's allowance keeps it waiting, null for one that starts. */
  const ask = async (caller: SandboxCaller) => {
    const id = toUuid((await control.create(caller, { kind: 'WINDOWS', cpu: 4, ttlMinutes: 480, purpose: 'Run the Windows tests' })).id);
    const { state, allowanceHold: hold, cpu, kind } = await row(id);
    assert.deepEqual([kind, cpu, state], ['WINDOWS', 4_000, hold ? 'QUEUED' : 'STARTING']);
    return { id, hold };
  };
  const run = async (id: string) => advanceUntil(id, 'RUNNING', ({ state }) => state === 'RUNNING');
  const started = async (caller: SandboxCaller) => {
    const { id, hold } = await ask(caller);
    assert.equal(hold, null, 'it starts');
    await run(id);
    return id;
  };
  const stop = async (caller: SandboxCaller, id: string) => {
    await control.stop(caller, id);
    await advanceUntil(id, 'stopped', ({ reservedPods }) => reservedPods === 0);
  };
  const usageOf = async (owner: CensusAccount) => {
    const usage = ok(await api(owner, 'GET', '/api/account/usage?month=2026-11'), 'usage').json;
    return Object.fromEntries(usage.members.map((one: { email: string; sandboxCoreHours: number }) => [one.email, one.sandboxCoreHours]));
  };

  await t.test('(1) the running limit counts sandboxes, not cores', async () => {
    const { owner, asOwner, asMember } = await twoSeats('limit');
    const running: string[] = [];
    // 16 cores in all, where the limit at 2 seats is 4.
    for (const caller of [asOwner, asMember, asMember, asMember]) running.push(await started(caller));
    const usage = ok(await api(owner, 'GET', '/api/account/usage'), 'usage').json;
    assert.equal(usage.allowances.runningSandboxes, 4);
    const fifth = await ask(asOwner);
    assert.equal(fifth.hold, 'RUNNING');

    await stop(asMember, running[1]);
    w.later(3_000);
    assert.ok((await w.lifecycle.queuePass()).moved.includes(fifth.id), 'one stopped, so the fifth starts');
    await run(fifth.id);
    for (const id of [running[0], running[2], running[3], fifth.id]) await stop(asOwner, id);
  });

  await t.test('(2) an hour is 4 core-hours of the pool, and of the member who started it', async () => {
    const { teamId, owner, member, asOwner, asMember } = await twoSeats('pool');
    /** Four at once for 6¼ hours: 100 core-hours, 25 of them the OWNER's. */
    const round = async () => {
      await ready();
      const ids: Array<[SandboxCaller, string]> = [];
      for (const caller of [asOwner, asMember, asMember, asMember]) ids.push([caller, await started(caller)]);
      w.later(6.25 * HOUR);
      for (const [caller, id] of ids) await stop(caller, id);
    };
    const cap = (sandboxCoreHoursCap: number | null) =>
      api(owner, 'PUT', `/api/account/members/${member.userId}/cap`, { sandboxCoreHoursCap }).then((reply) => ok(reply, 'the cap'));
    const cancelled = async (caller: SandboxCaller, id: string) => stop(caller, id);

    await round();
    const runs = await db.managedSandboxRun.findMany({ where: { sandbox: { accountId: teamId } }, select: { actorId: true, cpu: true, startedAt: true, endedAt: true } });
    assert.deepEqual(
      runs.map((one) => [one.actorId, one.cpu, one.endedAt!.getTime() - one.startedAt.getTime()]).sort(),
      [owner, member, member, member].map((who) => [who.userId, 4_000, 6.25 * HOUR]).sort(),
      'each run is recorded at 4 cores for the one who started it',
    );
    assert.deepEqual(await usageOf(owner), { [owner.email]: 25, [member.email]: 75 });

    // The member's cap: not reached a core-hour above what they used, and reached at it. The OWNER's use is not theirs.
    await ready();
    await cap(76);
    const under = await ask(asMember);
    assert.equal(under.hold, null);
    await cancelled(asMember, under.id);
    await cap(75);
    const capped = await ask(asMember);
    assert.equal(capped.hold, 'MEMBER_CAP');
    await cancelled(asMember, capped.id);
    const others = await ask(asOwner);
    assert.equal(others.hold, null, 'the cap is one member\'s');
    await cancelled(asOwner, others.id);
    await cap(null);

    // The pool, 2 × 200 core-hours: the fourth round starts at 300, and at 400 everybody waits.
    for (let i = 0; i < 3; i += 1) await round();
    assert.deepEqual(await usageOf(owner), { [owner.email]: 100, [member.email]: 300 }, 'more than one seat\'s 200 for one member');
    await ready();
    for (const caller of [asOwner, asMember]) assert.equal((await ask(caller)).hold, 'CORE_HOURS');
  });
});
