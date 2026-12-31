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
 *   3c. The one exception: the read-only mount of a listed preview (preview-mounts.ts) stays when its session's run ended
 *      in any way that leaves the sandbox running, and goes when the session was ended, completed or trashed. It goes
 *      too when it is not the mount that carries the files, when its runner does not declare preview-mount/v1, and when
 *      the preview is no longer listed.
 *   4. A landing SHELL step's mount, which has no session by design, is left alone by the sweep while its step runs.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { PREVIEW_MOUNT_V1 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { PREVIEW_ENDS_WITH, PREVIEW_OUTLIVES, previewRoute, sandboxWorld } from '../test-support/sandbox-world';
import { sandboxRunPodName } from './managed-sandbox-pods';
import { attachExec } from './sandbox-exec-records';
import { staysForPreview } from './preview-mounts';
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

  await t.test("3c. a listed preview's mount outlives a failed run, and no deliberate end", async () => {
    // Previews on, over the same deployment, so the sweep has a list to read.
    const p = await sandboxWorld(db, { previews: true });
    await p.sweepNow();
    assert.equal(await p.readiness?.refusal(), null, 'ready');
    const owner = await p.account();
    const kept = async (state: 'CONNECTED' | 'WAITING' = 'CONNECTED') => {
      const sessionId = await p.session(owner);
      const sandbox = await p.running(owner, sessionId);
      const { assignedRunnerId } = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { assignedRunnerId: true } });
      await db.runner.update({ where: { id: assignedRunnerId! }, data: { capabilities: [PREVIEW_MOUNT_V1] } });
      await db.managedSandboxRoute.create({ data: { sandboxId: sandbox.id, port: 3000, host: `${randomUUID()}.preview.invalid`, startCommand: 'npm run dev', startCwd: '/mnt/worktree' } });
      const id = mountId();
      const at = await takeMount(db, { accountId: owner, sandboxId: sandbox.id, sessionId, mountId: id, mode: 'READ_ONLY' }, p.clock.now);
      p.supervisors.set(sandboxRunPodName(sandbox.id), { commandsRunning: 1, mounts: [{ id, state: 'live' }] });
      await db.managedSandbox.update({
        where: { id: sandbox.id },
        data: { keptMountSessionId: sessionId, keptMountId: state === 'CONNECTED' ? id : 'an-earlier-one', keptMountState: state, keptMountSince: p.clock.now },
      });
      return { sessionId, sandboxId: sandbox.id, runnerId: assignedRunnerId!, id, at };
    };
    const swept = async (sandboxId: string) => {
      p.later(MINUTE);
      const report = await p.sweepNow();
      return { unmounted: report.unmounted.filter((m) => m.sandboxId === sandboxId).length, stopped: report.stopped.some((s) => s.id === sandboxId) };
    };

    for (const [how, ended] of Object.entries(PREVIEW_OUTLIVES)) {
      const m = await kept();
      await db.session.update({ where: { id: m.sessionId }, data: ended });
      assert.deepEqual(await swept(m.sandboxId), { unmounted: 0, stopped: false }, `it stays after ${how}`);
      assert.equal((await exec(m.at.execId)).state, 'RUNNING', how);
      assert.equal((await p.row(m.sandboxId)).keptMountState, 'CONNECTED', how);
    }
    for (const [how, ended] of Object.entries(PREVIEW_ENDS_WITH)) {
      const m = await kept();
      const mount = { sandboxId: m.sandboxId, mountId: m.id, sessionId: m.sessionId, mode: 'READ_ONLY' } as const;
      assert.equal(await staysForPreview(db, p.lifecycle.previewMounts, mount, p.clock.now), true);
      await db.session.update({ where: { id: m.sessionId }, data: ended });
      assert.equal(await staysForPreview(db, p.lifecycle.previewMounts, mount, p.clock.now), false, `the exception ends when the session is ${how}`);
      // The sandbox itself is stopped by the same sweep, and its mount ends with it.
      const { unmounted, stopped } = await swept(m.sandboxId);
      assert.ok(unmounted === 1 || stopped, `it goes when the session is ${how}`);
      if (stopped) await p.drive(m.sandboxId, 'STOPPED');
      assert.notEqual((await exec(m.at.execId)).state, 'RUNNING', how);
    }

    const failed = PREVIEW_OUTLIVES['a failed turn'];
    const waiting = await kept('WAITING');
    await db.session.update({ where: { id: waiting.sessionId }, data: failed });
    assert.equal((await swept(waiting.sandboxId)).unmounted, 0, 'made while the files are waited for, and not reported yet');
    for (const [what, change] of Object.entries<(m: Awaited<ReturnType<typeof kept>>) => Promise<unknown>>({
      'another mount carries the files': (m) => db.managedSandbox.update({ where: { id: m.sandboxId }, data: { keptMountId: 'another' } }),
      'nothing wants the files': (m) => db.managedSandbox.update({ where: { id: m.sandboxId }, data: { keptMountSessionId: null, keptMountId: null, keptMountState: null, keptMountSince: null } }),
      'its runner does not declare preview-mount/v1': (m) => db.runner.update({ where: { id: m.runnerId }, data: { capabilities: [] } }),
      'the preview has no saved command': (m) => db.managedSandboxRoute.updateMany({ where: { sandboxId: m.sandboxId }, data: { startCommand: null, startCwd: null } }),
      'it is read-write': (m) => db.managedSandboxExec.update({ where: { id: m.at.execId }, data: { mountMode: 'READ_WRITE' } }),
    })) {
      const m = await kept();
      await db.session.update({ where: { id: m.sessionId }, data: failed });
      await change(m);
      assert.deepEqual(await swept(m.sandboxId), { unmounted: 1, stopped: false }, `it goes when ${what}`);
      assert.equal((await exec(m.at.execId)).state, 'EXITED', what);
    }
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
