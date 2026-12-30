/**
 * The previews a Cloud runner is told to keep the files of, and its refusals (preview-mounts.ts, and the heartbeat of
 * runner-api.controller.ts; docs/sandbox-worktree-mount-plan.md §6.14), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the production heartbeat, and the lifecycle, sweep and fake sandbox
 * namespace of test-support/sandbox-world:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/preview-mounts.pg.spec.ts
 *
 *   1. Who gets the list: a Cloud runner that declares preview-mount/v1, an empty one included, over HTTPS and over the
 *      link. A Cloud runner that does not declare it, one on a user's own machine that does, and a server without
 *      sandboxes: no field at all, and the rest of the answer the same.
 *   2. What is listed: each rule of the list, broken one at a time, takes the preview off it, and nothing is written.
 *   3. A read that failed sends no list, never an empty one, and the beat is answered.
 *   4. The refusals: the present wait's makes it REFUSED with its reason and takes it off the list; an older wait's, one
 *      after the files came, another runner's and a malformed one change nothing; an unknown reason is MOUNT_FAILED.
 *   5. A runner without the capability: neither its refusals nor its beats change anything, a wake included.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  MANAGED_RUNNER_GENERATION_HEADER,
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_POD_UID_HEADER,
  PREVIEW_MOUNT_V1,
  uuidToBase62,
  type RunnerHeartbeatRequest,
  type RunnerHeartbeatResponse,
} from '@orbit/shared';
import { RunnerStatus, type Prisma, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerPresenceService } from '../runners/runner-presence';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import type { RunnerLinkContext } from '../runner-api/runner-link-call';
import { runnerLinkCredential } from '../runner-api/runner-link-token';
import { PREVIEW_ENDS_WITH, PREVIEW_OUTLIVES, sandboxWorld } from '../test-support/sandbox-world';
import type { ManagedRunnerInstance } from './managed-runner-instance';
import type { SandboxRuntime } from './sandbox-worker';

const URL_ = process.env.COORDINATOR_PG_URL;

test('the previews whose files a Cloud runner keeps, on its heartbeat', { skip: !URL_, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  process.env.DATABASE_URL ??= url;
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  /** The heartbeat's own client: `failing` makes its reads of sandboxes fail, as a database that went away does. */
  let failing = false;
  const plain = prismaClientFor(url);
  const beats = plain.$extends({
    query: { managedSandbox: { findMany: ({ args, query }) => (failing ? Promise.reject(new Error('the read failed')) : query(args)) } },
  }) as unknown as PrismaService;
  const realtime = new RealtimeService(db as unknown as PrismaService, { notifyEngineSignedOut: () => undefined } as never);
  t.after(async () => {
    await plain.$disconnect().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const w = await sandboxWorld(db, { previews: true });
  await w.sweepNow();
  assert.equal(await w.readiness?.refusal(), null, 'ready');
  const door = new RunnerApiController(
    beats, { notifySessionQueued: () => undefined } as never, realtime, { notifyEngineSignedOut: () => undefined } as never, {} as never, {} as never,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    undefined, new RunnerPresenceService(beats), undefined,
  );
  const sandboxes = { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime;
  const withRuntime = (runtime: SandboxRuntime | null) => void ((door as unknown as { sandboxRuntime: SandboxRuntime | null }).sandboxRuntime = runtime);
  withRuntime(sandboxes);

  // ── the runners ──────────────────────────────────────────────────────────────────────────────────────────────────
  const accountId = await w.account();
  interface Cloud { id: string; token: string; podUid: string; instance: ManagedRunnerInstance; ownerId: string }
  let seat = 1;
  const cloudOf = async (ownerId: string): Promise<Cloud> => {
    const id = randomUUID();
    const token = `preview-mounts-${randomUUID()}`;
    const podUid = randomUUID();
    await db.runner.create({ data: { id, ownerId, name: 'cloud', tokenHash: sha256(token), status: RunnerStatus.ONLINE, maxConcurrent: 4, capabilities: [PREVIEW_MOUNT_V1] } });
    const mapping = await db.managedRunner.create({
      data: {
        ownerId, runnerId: id, seat: seat++, clusterKey: w.profile.clusterKey, namespace: w.profile.kubernetes.namespace, pvcName: `mr-data-${id}`,
        desiredState: 'RUNNING', managementState: 'READY', generation: 1, podUid,
      },
    });
    return { id, token, podUid, instance: { mappingId: mapping.id, generation: 1, podUid }, ownerId };
  };
  const cloud = await cloudOf(accountId);
  const CAPABLE = `session-attach/v1, ${PREVIEW_MOUNT_V1}`;
  const beat = (runner: Cloud, body: Partial<RunnerHeartbeatRequest> = {}, capabilities = CAPABLE, managed = true) =>
    door.heartbeat({ id: runner.id, ownerId: runner.ownerId, version: null } as never, body as RunnerHeartbeatRequest, capabilities, 'claude', 'linux', managed ? runner.instance : undefined) as Promise<RunnerHeartbeatResponse>;
  const list = async (runner = cloud) => (await beat(runner)).previewMounts;

  const SINCE = new Date('2026-12-30T01:02:03.456Z');
  /** A session on the Cloud runner, its sandbox RUNNING, a preview of an app in the worktree, and files waited for. */
  const previewed = async (over: Prisma.ManagedSandboxUpdateInput = {}) => {
    const sessionId = await w.session(accountId, cloud.id);
    const { id: sandboxId } = await w.running(accountId, sessionId);
    const route = await db.managedSandboxRoute.create({ data: { sandboxId, port: 3000, host: `${randomUUID()}.preview.invalid`, startCommand: 'npm run dev', startCwd: '/mnt/worktree/app' } });
    await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountSessionId: sessionId, keptMountId: 'a'.repeat(32), keptMountState: 'WAITING', keptMountSince: SINCE, ...over } });
    return { sessionId, sandboxId, routeId: route.id };
  };
  const wish = async (sandboxId: string) => {
    const r = await db.managedSandbox.findUniqueOrThrow({ where: { id: sandboxId } });
    return { session: r.keptMountSessionId, mount: r.keptMountId, state: r.keptMountState, since: r.keptMountSince?.toISOString() ?? null, reason: r.keptMountReason };
  };

  await t.test('1. only a Cloud runner that declares the capability gets the list', async () => {
    assert.deepEqual(await list(), [], 'an empty list is a list');
    const { sessionId, sandboxId } = await previewed();
    const entry = { sandboxId, sessionId, waitSince: SINCE.toISOString() };
    assert.deepEqual(await list(), [entry]);

    const capable = await beat(cloud);
    const older = await beat(cloud, {}, 'session-attach/v1');
    assert.equal('previewMounts' in older, false, 'a Cloud runner that does not declare it');
    const { previewMounts: _list, ...rest } = capable;
    assert.deepEqual(older, rest, 'and the rest of its answer is the same');
    assert.equal('previewMounts' in (await beat(cloud, {}, CAPABLE, false)), false, "a runner on a user's own machine, whatever it declares");
    withRuntime(null);
    assert.equal('previewMounts' in (await beat(cloud)), false, 'a server without sandboxes says nothing');
    withRuntime(sandboxes);

    const context: RunnerLinkContext = {
      leaseOwner: null, requestId: null, afterSeq: null, gatewayId: 'gateway-1', admission: { credential: runnerLinkCredential(sha256(cloud.token)), ownerId: accountId },
    } as never;
    const linked = await door.heartbeat({ id: cloud.id, ownerId: accountId } as never, { leaseOwner: randomUUID() } as RunnerHeartbeatRequest, CAPABLE, 'claude', 'linux', undefined, context, {
      'x-orbit-runner-capabilities': `${CAPABLE},${MANAGED_RUNNER_INSTANCE_CAPABILITY}`,
      [MANAGED_RUNNER_GENERATION_HEADER]: '1',
      [MANAGED_RUNNER_POD_UID_HEADER]: cloud.podUid,
    }) as RunnerHeartbeatResponse;
    assert.deepEqual(linked.previewMounts, [entry], 'over the link too');
    assert.deepEqual(await list(await cloudOf(accountId)), [], "another Cloud runner of the account is not told of this one's");
    await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountState: 'CONNECTED' } });
    assert.deepEqual(await list(), [{ sandboxId, sessionId }], 'connected: still listed, with no wait to answer');
    await db.managedSandboxRoute.deleteMany({ where: { sandboxId } });
  });

  await t.test('2. what is listed, rule by rule', async () => {
    const { sessionId, sandboxId, routeId } = await previewed();
    const entry = { sandboxId, sessionId, waitSince: SINCE.toISOString() };
    const before = await wish(sandboxId);
    const sandbox = (data: Prisma.ManagedSandboxUncheckedUpdateInput) => () => db.managedSandbox.update({ where: { id: sandboxId }, data });
    const route = (data: Prisma.ManagedSandboxRouteUpdateInput) => () => db.managedSandboxRoute.update({ where: { id: routeId }, data });
    const session = (data: Prisma.SessionUpdateInput) => () => db.session.update({ where: { id: sessionId }, data });
    const prefs = (data: object) => () => db.user.update({ where: { id: accountId }, data: { preferences: data } });
    const other = await w.session(accountId, cloud.id);
    const elsewhere = await cloudOf(accountId);
    const stranger = await w.account();
    const TURN = { finishedAt: null, lastTurnOutcome: null, endReason: null, completedAt: null, deletedAt: null };
    const parked = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { turnState: true } });
    type Rule = [what: string, change: () => Promise<unknown>, back: () => Promise<unknown>, listed?: boolean];
    const rules: Rule[] = [
      ['waking', sandbox({ state: 'WAKING' }), sandbox({ state: 'RUNNING' }), true],
      ['queued for room', sandbox({ state: 'QUEUED', queuedFrom: 'WAKING' }), sandbox({ state: 'RUNNING', queuedFrom: null })],
      ['stopping', sandbox({ state: 'STOPPING' }), sandbox({ state: 'RUNNING' })],
      ['stopped', sandbox({ state: 'STOPPED' }), sandbox({ state: 'RUNNING' })],
      ["another deployment's", sandbox({ deploymentId: 'another' }), sandbox({ deploymentId: w.lifecycle.deploymentId })],
      ['sandboxes turned off for the account', prefs({ sandboxesEnabled: false }), prefs({})],
      ['previews turned off for the account', prefs({ previewsEnabled: false }), prefs({})],
      ['no saved command', route({ startCommand: null, startCwd: null }), route({ startCommand: 'npm run dev', startCwd: '/mnt/worktree/app' })],
      ['revoked', route({ revokedAt: new Date() }), route({ revokedAt: null })],
      ['public now', route({ visibility: 'PUBLIC', publicUntil: new Date(Date.now() + 3_600_000) }), route({ visibility: 'OWNER', publicUntil: null })],
      ['public until a time that has passed', route({ visibility: 'PUBLIC', publicUntil: new Date(Date.now() - 1000) }), route({ visibility: 'OWNER', publicUntil: null }), true],
      ['the worktree in the command, not in the directory', route({ startCommand: 'cd /mnt/worktree && npm run dev', startCwd: null }), route({ startCommand: 'npm run dev', startCwd: '/mnt/worktree/app' }), true],
      ['the worktree itself as the directory', route({ startCwd: '/mnt/worktree' }), route({ startCwd: '/mnt/worktree/app' }), true],
      ['an app that names no worktree', route({ startCwd: '/work/app' }), route({ startCwd: '/mnt/worktree/app' })],
      ['a directory that only begins like it', route({ startCwd: '/mnt/worktree-copy' }), route({ startCwd: '/mnt/worktree/app' })],
      ['no wish', sandbox({ keptMountSessionId: null, keptMountId: null, keptMountState: null, keptMountSince: null }), sandbox({ keptMountSessionId: sessionId, keptMountId: before.mount, keptMountState: 'WAITING', keptMountSince: SINCE })],
      ['a refused one', sandbox({ keptMountState: 'REFUSED', keptMountReason: 'NO_SETTINGS' }), sandbox({ keptMountState: 'WAITING', keptMountReason: null })],
      ['woken for another session', sandbox({ runsForSessionId: other }), sandbox({ runsForSessionId: sessionId })],
      ["the owner's own, for no session", sandbox({ runsForSessionId: null }), sandbox({ runsForSessionId: sessionId })],
      ['its session on another runner', session({ assignedRunner: { connect: { id: elsewhere.id } } }), session({ assignedRunner: { connect: { id: cloud.id } } })],
      ["another account's session", sandbox({ accountId: stranger }), sandbox({ accountId })],
      ...Object.entries(PREVIEW_OUTLIVES).map(([how, data]): Rule => [`after ${how}`, session(data), session({ ...TURN, turnState: parked.turnState }), true]),
      ...Object.entries(PREVIEW_ENDS_WITH).map(([how, data]): Rule => [`a session ${how}`, session(data), session({ ...TURN, turnState: parked.turnState })]),
    ];
    for (const [what, change, back, listed] of rules) {
      await change();
      assert.deepEqual(await list(), listed ? [entry] : [], what);
      await back();
      assert.deepEqual(await list(), [entry], `${what}: and back`);
    }
    assert.deepEqual(await wish(sandboxId), before, 'and the list wrote nothing');
    const off = { ...sandboxes, lifecycle: Object.create(w.lifecycle, { previewMounts: { value: { deploymentId: w.lifecycle.deploymentId, on: false } } }) } as SandboxRuntime;
    withRuntime(off);
    assert.deepEqual(await list(), [], 'previews off in the deployment: none is wanted');
    withRuntime(sandboxes);
    await db.managedSandboxRoute.deleteMany({ where: { sandboxId } });
  });

  await t.test('3. a read that failed sends no list', async () => {
    const { sandboxId } = await previewed();
    failing = true;
    let answer: RunnerHeartbeatResponse;
    try {
      answer = await beat(cloud);
    } finally {
      failing = false;
    }
    assert.equal('previewMounts' in answer, false, 'not an empty one');
    assert.ok('agentDirs' in answer, 'and the beat is answered in full');
    assert.equal((await list())!.length, 1);
    await db.managedSandboxRoute.deleteMany({ where: { sandboxId } });
  });

  await t.test('4. a refusal ends the wait it names, and no other', async () => {
    const { sessionId, sandboxId } = await previewed();
    const waiting = await wish(sandboxId);
    const refuse = (refusals: unknown, runner = cloud, capabilities = CAPABLE) => beat(runner, { previewMountRefusals: refusals as never }, capabilities);
    const mine = { sandboxId, waitSince: SINCE.toISOString(), reason: 'CHECKOUT_GONE' };
    const earlier = new Date(SINCE.getTime() - 1).toISOString();
    for (const [what, said] of [
      ['an older wait', [{ ...mine, waitSince: earlier }]],
      ['no list', 'CHECKOUT_GONE'],
      ['malformed ones', [null, 5, {}, { ...mine, waitSince: 5 }, { ...mine, sandboxId: 'not an id' }, { ...mine, sandboxId: randomUUID() }]],
    ] as const) {
      const answer = await refuse(said);
      assert.deepEqual(await wish(sandboxId), waiting, what);
      assert.deepEqual(answer.previewMounts, [{ sandboxId, sessionId, waitSince: SINCE.toISOString() }], `${what}: it is still asked for`);
    }
    await refuse([mine], await cloudOf(accountId));
    assert.deepEqual(await wish(sandboxId), waiting, "another runner's");
    await refuse([mine], await cloudOf(await w.account()));
    assert.deepEqual(await wish(sandboxId), waiting, "another account's");
    await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountState: 'CONNECTED' } });
    await refuse([mine]);
    assert.equal((await wish(sandboxId)).state, 'CONNECTED', 'the files came first');
    await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountState: 'WAITING' } });

    const answer = await refuse([mine]);
    assert.deepEqual(await wish(sandboxId), { ...waiting, state: 'REFUSED', reason: 'CHECKOUT_GONE' });
    assert.deepEqual(answer.previewMounts, [], 'the same answer no longer asks for it');
    await refuse([{ ...mine, reason: 'NO_SETTINGS' }]);
    assert.equal((await wish(sandboxId)).reason, 'CHECKOUT_GONE', 'said again, it changes nothing');

    await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountState: 'WAITING', keptMountReason: null } });
    await refuse([{ ...mine, sandboxId: uuidToBase62(sandboxId), reason: 'A_LATER_REASON' }]);
    assert.deepEqual(await wish(sandboxId), { ...waiting, state: 'REFUSED', reason: 'MOUNT_FAILED' }, "either spelling of the id, and an unknown reason");
    await db.managedSandboxRoute.deleteMany({ where: { sandboxId } });
  });

  await t.test('5. nothing changes for a runner without the capability', async () => {
    const sessionId = await w.session(accountId, cloud.id);
    const { id: sandboxId } = await w.running(accountId, sessionId);
    await db.managedSandboxRoute.create({ data: { sandboxId, port: 3000, host: `${randomUUID()}.preview.invalid`, startCommand: 'npm run dev', startCwd: '/mnt/worktree/app' } });
    const NONE = { session: null, mount: null, state: null, since: null, reason: null };
    const asked: string[] = [];
    w.lifecycle.onPreviewMounts = (id) => void asked.push(id);
    await w.lifecycle.stop(accountId, sandboxId, 'OWNER');
    await w.drive(sandboxId, 'STOPPED');
    await w.lifecycle.wake({ accountId, sandboxId, runsForSessionId: null });
    await w.drive(sandboxId, 'RUNNING');
    assert.deepEqual(await wish(sandboxId), NONE, 'a preview whose runner never reported a standing mount has no wish, woken or not');

    // One rolled back to a release without it: its wishes stay, it is told nothing and heard about nothing.
    await db.managedSandbox.update({ where: { id: sandboxId }, data: { keptMountSessionId: sessionId, keptMountState: 'WAITING', keptMountSince: SINCE } });
    const kept = await wish(sandboxId);
    const answer = await beat(cloud, { previewMountRefusals: [{ sandboxId, waitSince: SINCE.toISOString(), reason: 'NO_SETTINGS' }] }, 'session-attach/v1');
    assert.equal('previewMounts' in answer, false);
    assert.deepEqual(await wish(sandboxId), kept);
    await w.lifecycle.previewMountChanged(sandboxId);
    assert.deepEqual(asked, [], 'nor is it asked for a beat');
    await beat(cloud);
    await w.lifecycle.previewMountChanged(sandboxId);
    assert.deepEqual(asked, [cloud.id], 'one that declares it is');
  });
});
