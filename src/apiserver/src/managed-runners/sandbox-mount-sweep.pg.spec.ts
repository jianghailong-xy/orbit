/**
 * The worktree mount under the sandbox sweep and a stop (sandbox-sweep.ts, sandbox-lifecycle.ts,
 * sandbox-mount-records.ts; docs/sandbox-worktree-mount-plan.md §6.6.3, §6.6.4 and row API of §6.11) over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the fake sandbox namespace of sandbox-sweep.pg.spec.ts
 * and a clock the test moves. The supervisor's `ctl status` names the mount, and `ctl unmount` takes it out:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-mount-sweep.pg.spec.ts
 *
 *   1. Idle ignores a live mount: a sandbox whose only activity is a mount its runner holds, beating every minute, is
 *      told at 10 idle minutes and stopped IDLE at 15, while the sweep reads the mount (its memory is noted).
 *      The stop ends the mount's row with the stop's state, as it ends a command's; nothing of it is listed after.
 *   2. A stop for another reason ends the mount's row with that stop's state: OUT_OF_MEMORY.
 *   3. The sweep unmounts the mount of a session that ended, and of one that was deleted, in a sandbox that runs on:
 *      `ctl unmount` in its Pod, the row EXITED, the sandbox untouched. A live session's mount is left alone, and one
 *      `ctl unmount` could not end is tried again at the next sweep.
 *   4. A landing SHELL step's mount, which has no session by design, is left alone by the sweep while its step runs.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { PREVIEW_OUTLIVES, previewRoute, sandboxWorld } from '../test-support/sandbox-world';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { attachExec } from './sandbox-exec-records';
import { beatMount, sandboxMountViews, takeMount } from './sandbox-mount-records';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const mountId = () => randomUUID().replace(/-/g, '');

test('a worktree mount under the sweep and a stop', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  const w = await sandboxWorld(db);
  await w.sweepNow();
  assert.equal(await w.readiness?.refusal(), null, 'ready');
  const accountId = await w.account();
  const exec = (id: string) => db.managedSandboxExec.findUniqueOrThrow({ where: { id } });

  await t.test('1. idle ignores a live mount, and the stop ends its row with the stop\'s state', async () => {
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId);
    const pod = sandboxRunPodName(sandbox.id);
    const id = mountId();
    const at = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId, mountId: id, mode: 'READ_WRITE' }, w.clock.now);
    const command = await attachExec(db, { accountId, sandboxId: sandbox.id, sessionId, tty: false }, w.clock.now);
    // The supervisor: no command running, no client on one, and the mount live with its daemon's memory.
    w.supervisors.set(pod, { mounts: [{ id, state: 'live', memory: { budgetBytes: 268_435_456, heldBytes: 3_145_728 } }] });
    const activeAt = sandbox.lastActiveAt ?? sandbox.runStartedAt!;

    // The mounting runner stays connected throughout: its relay beats the row, and the sandbox's last exec with it.
    for (let minute = 1; minute <= 9; minute++) {
      w.later(MINUTE);
      assert.equal(await beatMount(db, at, w.clock.now), true);
      assert.deepEqual((await w.sweepNow()).stopped, [], `minute ${minute}`);
    }
    assert.equal((await w.row(sandbox.id)).lastActiveAt?.getTime(), sandbox.lastActiveAt?.getTime(), 'a held mount is no activity');
    assert.ok(!w.told.some((n) => n.key === `sandbox:${sandbox.id}:idle:${activeAt.getTime()}`), 'not told at 9 minutes');
    w.later(MINUTE);
    await beatMount(db, at, w.clock.now);
    await w.sweepNow();
    assert.ok(w.told.some((n) => n.key === `sandbox:${sandbox.id}:idle:${activeAt.getTime()}` && n.sessionId === sessionId), 'told at 10 idle minutes, mount or no mount');
    const read = await exec(at.execId);
    assert.deepEqual([read.mountMemoryBudgetBytes, read.mountMemoryHeldBytes], [268_435_456n, 3_145_728n], 'the sweep read the mount: its memory is noted');
    const view = (await sandboxMountViews(db, [sandbox.id], w.clock.now)).get(sandbox.id);
    assert.deepEqual([view?.mountId, view?.state, view?.attached, view?.memory], [id, 'RUNNING', true, { budgetBytes: '268435456', heldBytes: '3145728' }]);

    w.later(5 * MINUTE);
    await beatMount(db, at, w.clock.now);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: sandbox.id, reason: 'IDLE' }], 'stopped idle at 15 minutes with the mount held');
    const stopped = await w.drive(sandbox.id, 'STOPPED');
    assert.equal(stopped.stopReason, 'IDLE');
    const [mount, cmd] = [await exec(at.execId), await exec(command.execId)];
    assert.equal(cmd.state, 'KILLED', "a command's row under an idle stop");
    assert.deepEqual([mount.state, mount.attachedCount, mount.endedAt?.getTime()], ['KILLED', 0, cmd.endedAt?.getTime()], "the mount's row ends as the command's does");
    assert.equal(await beatMount(db, at, w.clock.now), false, 'and its relay holds nothing any more');
    assert.equal((await sandboxMountViews(db, [sandbox.id], w.clock.now)).get(sandbox.id), undefined, 'a mount that stopped with its sandbox is not shown');
    assert.deepEqual(w.unmounts, [], 'nothing was unmounted: the Pod went');
  });

  await t.test("2. a stop for another reason ends the mount's row with that stop's state", async () => {
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId);
    const at = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId, mountId: mountId(), mode: 'READ_ONLY' }, w.clock.now);
    w.cluster.stopPod(sandboxRunPodName(sandbox.id), 137, 'OOMKilled');
    await w.lifecycle.advance(sandbox.id);
    assert.equal((await w.drive(sandbox.id, 'STOPPED')).stopReason, 'OUT_OF_MEMORY');
    const mount = await exec(at.execId);
    assert.deepEqual([mount.state, mount.attachedCount, mount.mountMode], ['OUT_OF_MEMORY', 0, 'READ_ONLY']);
    assert.ok(mount.endedAt);
  });

  await t.test("3. the sweep unmounts an ended session's mount, and a deleted session's, in a sandbox that runs on", async () => {
    const owning = await w.session(accountId);
    const mounting = await w.session(accountId);
    const sandbox = await w.running(accountId, owning);
    const pod = sandboxRunPodName(sandbox.id);
    const id = mountId();
    const at = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId: mounting, mountId: id, mode: 'READ_WRITE' }, w.clock.now);
    // A command runs in it, so nothing here is the idle stop.
    w.supervisors.set(pod, { commandsRunning: 1, mounts: [{ id, state: 'live' }] });
    w.later(MINUTE);
    assert.deepEqual((await w.sweepNow()).unmounted, [], "a live session's mount is left alone");
    assert.equal((await exec(at.execId)).state, 'RUNNING');
    assert.deepEqual(w.unmounts, []);

    // The mounting session ends. The first `ctl unmount` fails: the row stays, for the next sweep.
    await db.session.update({ where: { id: mounting }, data: { completedAt: new Date() } });
    w.supervisors.get(pod)!.unmountExitCode = 1;
    w.later(MINUTE);
    assert.deepEqual((await w.sweepNow()).unmounted, []);
    assert.deepEqual(w.unmounts, [{ pod, mountId: id }]);
    assert.equal((await exec(at.execId)).state, 'RUNNING', 'not ended while the mount is still there');
    assert.ok(w.logs.some((l) => l.level === 'warn' && l.message.includes(`mount ${id} of an ended session could not be unmounted`)));
    delete w.supervisors.get(pod)!.unmountExitCode;
    w.later(MINUTE);
    const report = await w.sweepNow();
    assert.deepEqual(report.unmounted, [{ sandboxId: sandbox.id, mountId: id }]);
    assert.deepEqual(report.stopped, [], 'the sandbox runs on');
    assert.deepEqual(w.unmounts.at(-1), { pod, mountId: id });
    assert.deepEqual(w.supervisors.get(pod)!.mounts, [], 'unmounted in the sandbox');
    const ended = await exec(at.execId);
    assert.deepEqual([ended.state, ended.attachedCount, ended.mountEndReason, ended.endedAt?.getTime()], ['EXITED', 0, null, w.clock.now.getTime()], 'ended as an unmount ends it');
    assert.equal((await w.row(sandbox.id)).state, 'RUNNING');
    assert.equal((await sandboxMountViews(db, [sandbox.id], w.clock.now)).get(sandbox.id), undefined);
    w.later(MINUTE);
    const before = w.unmounts.length;
    assert.deepEqual((await w.sweepNow()).unmounted, [], 'once');
    assert.equal(w.unmounts.length, before);

    // A mounting session that was deleted leaves a mount no session can reattach to.
    const deleted = await w.session(accountId);
    const id2 = mountId();
    const at2 = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId: deleted, mountId: id2, mode: 'READ_ONLY' }, w.clock.now);
    w.supervisors.set(pod, { commandsRunning: 1, mounts: [{ id: id2, state: 'live' }] });
    await db.session.delete({ where: { id: deleted } });
    assert.equal((await exec(at2.execId)).sessionId, null);
    w.later(MINUTE);
    assert.deepEqual((await w.sweepNow()).unmounted, [{ sandboxId: sandbox.id, mountId: id2 }]);
    assert.equal((await exec(at2.execId)).state, 'EXITED');
    assert.equal((await w.row(sandbox.id)).state, 'RUNNING');
  });

  await t.test("3b. a failed session's mount is unmounted in its own previewed sandbox, which runs on", async () => {
    const sessionId = await w.session(accountId);
    const sandbox = await w.running(accountId, sessionId);
    await previewRoute(db, sandbox.id);
    const id = mountId();
    const at = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId, mountId: id, mode: 'READ_WRITE' }, w.clock.now);
    w.supervisors.set(sandboxRunPodName(sandbox.id), { mounts: [{ id, state: 'live' }] });
    await db.session.update({ where: { id: sessionId }, data: PREVIEW_OUTLIVES['a failed turn'] });
    w.later(MINUTE);
    const report = await w.sweepNow();
    assert.ok(!report.stopped.some((s) => s.id === sandbox.id), 'its preview keeps it running');
    assert.deepEqual(report.unmounted, [{ sandboxId: sandbox.id, mountId: id }]);
    assert.equal((await exec(at.execId)).state, 'EXITED');
    assert.equal((await w.row(sandbox.id)).state, 'RUNNING');
  });

  await t.test("4. a landing step's mount, which has no session, is not taken for a deleted session's", async () => {
    // agent-first-landing.md §6.4.1, tree "mount": the claim's runner mounts the step's sandbox with no session, and
    // the step can run for minutes. The sweep must not unmount it as it would a deleted session's.
    const owning = await w.session(accountId);
    const sandbox = await w.running(accountId, owning);
    await sql.query(`UPDATE managed_sandbox SET purpose = $2, created_by_session_id = NULL WHERE id = $1`, [sandbox.id, `[landingStep:${randomUUID()}] landing shell attempt 1: Unit suite`]);
    const pod = sandboxRunPodName(sandbox.id);
    const id = mountId();
    const at = await takeMount(db, { accountId, sandboxId: sandbox.id, sessionId: null, mountId: id, mode: 'READ_WRITE' }, w.clock.now);
    w.supervisors.set(pod, { commandsRunning: 1, mounts: [{ id, state: 'live' }] });
    const before = w.unmounts.length;
    for (let i = 0; i < 3; i++) {
      w.later(MINUTE);
      await beatMount(db, at, w.clock.now);
      assert.deepEqual((await w.sweepNow()).unmounted, [], `minute ${i + 1}: the step's mount is left alone`);
    }
    assert.equal(w.unmounts.length, before, 'no ctl unmount was sent');
    assert.equal((await exec(at.execId)).state, 'RUNNING');
    assert.deepEqual(w.supervisors.get(pod)!.mounts, [{ id, state: 'live' }]);
  });
});
