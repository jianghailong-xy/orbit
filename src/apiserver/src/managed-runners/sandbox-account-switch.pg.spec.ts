/**
 * The account's own sandbox switch (Settings → Sandboxes, the preference `sandboxesEnabled`; docs/sandbox-design.md
 * §3, §6, §9), over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle and sweep
 * on a fake sandbox namespace (test-support/sandbox-world.ts), and the two real doors a setting is written through:
 * the owner's `PATCH /users/me/preferences` (UsersController) and the owner's Save on a settings card
 * (`settings_propose`, then `POST /owner-requests/:id/apply-settings`):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-account-switch.pg.spec.ts
 *
 *   (1) on by default: an account that never wrote the setting creates a sandbox, and `settings_get` reads it on;
 *   (2) turning it off stops every sandbox of the account that runs, TURNED_OFF_IN_SETTINGS on its row and in its
 *       history, with its volume kept and its purge date 30 days on; one still on its way ends FAILED with no volume;
 *       one stopped earlier and another account's running one are left as they were;
 *   (3) while it is off, create and wake are refused 403 SANDBOXES_TURNED_OFF, in English, with the Settings row, at
 *       the runner's door, at the owner's and in the lifecycle, and nothing is written; list, stop and delete answer;
 *   (4) turning it on again wakes nothing by itself, and allows wake and create again;
 *   (5) a settings card: a session may propose turning it off, and the owner's Save stops what runs; a session's
 *       proposal to turn it on is refused 403 SETTING_OWNER_ONLY and files nothing;
 *   (6) the sweep stops what the write did not: a sandbox still running under a switch that is off stops within a
 *       sweep, TURNED_OFF_IN_SETTINGS, its volume kept;
 *   (7) a create admitted while the switch was being turned off is either refused or stopped, never left running;
 *   (8) a team, which has no user behind it, owns sandboxes: they run, stop, wake and are purged as a person's, and the
 *       switch in the team's own settings refuses and stops them.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { plainToInstance } from 'class-transformer';
import type { ManagedSandboxStopReason, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import type { AuthUser } from '../common/current-user.decorator';
import type { ProposeSettingsDto } from '../owner-requests/dto';
import { OwnerRequestsController } from '../owner-requests/owner-requests.controller';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { OwnerSecretsService } from '../owner-requests/owner-secrets.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { PushService } from '../push/push.service';
import { RunnerOwnerRequestsController } from '../runner-api/runner-owner-requests.controller';
import { sandboxWorld, type SandboxWorld } from '../test-support/sandbox-world';
import { UpdatePreferencesDto } from '../users/dto';
import { UsersController } from '../users/users.controller';
import type { PersistentVolumeClaim } from './kube-client';
import { SANDBOXES_TURNED_OFF } from './managed-sandbox-capacity';
import { SandboxControl, type SandboxCaller, type SandboxCreateDto } from './sandbox-control';
import { SANDBOX_KEEP_DAYS } from './sandbox-lifecycle';
import type { SandboxRuntime } from './sandbox-worker';

const URL = process.env.COORDINATOR_PG_URL;
const MINUTE = 60_000;
const DAY = 86_400_000;
const REASON: ManagedSandboxStopReason = 'TURNED_OFF_IN_SETTINGS';

/** The refusal `work` ends with: its HTTP status, its code, and the body for what else it says. */
async function refused(work: Promise<unknown>, status: number, code: string): Promise<Record<string, unknown>> {
  let body: Record<string, unknown> = {};
  await assert.rejects(work, (error: { getStatus?: () => number; getResponse?: () => unknown }) => {
    assert.equal(error.getStatus?.(), status);
    body = error.getResponse?.() as Record<string, unknown>;
    assert.equal(body.code, code);
    return true;
  });
  return body;
}

test('the account sandbox switch: off stops what runs and refuses creates and wakes; on allows them again', {
  skip: !URL, concurrency: 1, timeout: 900_000,
}, async (t) => {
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
  const prisma = db as unknown as PrismaService;

  /** One deployment, ready, with the routes' rule set over its lifecycle and the doors a setting is written through. */
  const world = async () => {
    const w = await sandboxWorld(db);
    await w.sweepNow();
    assert.equal(await w.readiness?.refusal(), null, 'ready');
    const runtime = { enabled: true, lifecycle: w.lifecycle, readiness: w.readiness, sweep: w.sweep } as unknown as SandboxRuntime;
    const control = new SandboxControl(prisma, runtime);
    const users = new UsersController(prisma, undefined, control);
    const push = { notifyOwnerRequest: async () => undefined } as unknown as PushService;
    const secrets = new OwnerSecretsService(prisma);
    const requests = new OwnerRequestsService(prisma, secrets, push, undefined, undefined, undefined, undefined, control);
    const runnerDoor = new RunnerOwnerRequestsController(prisma, requests);
    const ownerDoor = new OwnerRequestsController(requests, secrets);
    const auth = (accountId: string) => ({ ownerId: accountId, actorId: accountId }) as unknown as AuthUser;
    const patch = (accountId: string, body: Record<string, unknown>) => users.updatePreferences(auth(accountId), plainToInstance(UpdatePreferencesDto, body));
    return { w, control, patch, runnerDoor, ownerDoor, auth };
  };
  const owner = (accountId: string): SandboxCaller => ({ accountId, runnerId: null });
  /** A session of the account on a registered machine, and the caller its tools and CLI are at the runner's door. */
  const agent = async (w: SandboxWorld, accountId: string) => {
    const sessionId = await w.session(accountId);
    const session = await db.session.findUniqueOrThrow({ where: { id: sessionId }, select: { assignedRunnerId: true } });
    const runner = await db.runner.findUniqueOrThrow({ where: { id: session.assignedRunnerId! } });
    return { sessionId, runner, caller: { accountId, runnerId: runner.id, sessionHeader: sessionId } satisfies SandboxCaller };
  };
  const purposeful: SandboxCreateDto = { purpose: 'Run the apiserver pg specs', image: 'postgres:17' };
  const history = async (id: string) =>
    (await db.managedSandboxEvent.findMany({ where: { sandboxId: id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] })).map((event) => [event.kind, event.stopReason]);
  const sandboxesOf = (accountId: string) => db.managedSandbox.count({ where: { accountId } });
  /** STOPPED for the switch, and nothing of its storage went (§6). */
  const stoppedKeepingStorage = async (w: SandboxWorld, id: string) => {
    const stopped = await w.drive(id, 'STOPPED');
    assert.equal(stopped.stopReason, REASON, 'the recorded stop reason');
    assert.equal(w.runPodOf(id), undefined, 'its run Pod is gone');
    const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', stopped.pvcName);
    assert.ok(claim && !claim.metadata.deletionTimestamp, 'its volume is kept');
    assert.equal(stopped.reservedPods, 0, 'its compute is given back');
    assert.ok(stopped.reservedDiskGiB > 0, 'its disk is still held');
    assert.equal(stopped.purgeAt?.getTime(), stopped.stoppedAt!.getTime() + SANDBOX_KEEP_DAYS * DAY, 'purged 30 days on, as after any stop');
    return stopped;
  };

  await t.test('(1) on by default: an account that never wrote the setting creates a sandbox', async () => {
    const { w, control, runnerDoor } = await world();
    const accountId = await w.account();
    const { sessionId, runner, caller } = await agent(w, accountId);
    const account = await db.user.findUniqueOrThrow({ where: { id: accountId }, select: { preferences: true } });
    assert.equal('sandboxesEnabled' in (account.preferences as object), false, 'nothing is stored for it');
    const made = await control.create(caller, purposeful);
    assert.equal(made.state, 'RESOLVING');
    const settings = await runnerDoor.settings(runner, sessionId) as { settings: Array<{ key: string; tier: number; value: unknown; path: string | null; link: string }> };
    const row = settings.settings.find((setting) => setting.key === 'sandboxesEnabled');
    assert.deepEqual(row && [row.tier, row.value, row.path, row.link], [3, true, '/settings/sandboxes', 'orbit-settings:sandboxesEnabled']);
  });

  await t.test('(2) off stops every running sandbox of the account with the recorded reason and keeps its storage', async () => {
    const { w, patch } = await world();
    const accountId = await w.account();
    const stranger = await w.account();
    const { sessionId } = await agent(w, accountId);

    const earlier = await w.running(accountId, sessionId);
    await w.lifecycle.stop(accountId, earlier.id, 'AGENT');
    const stoppedEarlier = await w.drive(earlier.id, 'STOPPED');
    const live = await w.running(accountId, sessionId);
    const onItsWay = await w.lifecycle.create({ accountId, createdBySessionId: sessionId, runsForSessionId: sessionId, createdByRunnerId: null, imageRef: 'postgres:17' });
    const strangers = await w.running(stranger, null);
    w.later(30 * MINUTE);

    const me = await patch(accountId, { sandboxesEnabled: false });
    assert.equal((me.preferences as Record<string, unknown>).sandboxesEnabled, false, 'the setting is saved as every setting is');

    const stopping = await w.row(live.id);
    assert.deepEqual([stopping.state, stopping.stopReason], ['STOPPING', REASON], 'the stop is recorded by the write itself');
    const stopped = await stoppedKeepingStorage(w, live.id);
    assert.equal(stopped.stoppedAt?.getTime(), w.clock.now.getTime());
    assert.deepEqual(await history(live.id), [['CREATED', null], ['STOPPED', REASON]], 'its history says why it stopped');
    const [run] = await db.managedSandboxRun.findMany({ where: { sandboxId: live.id } });
    assert.equal(run.endedAt?.getTime(), w.clock.now.getTime(), 'its run ends when the stop is recorded');

    // One that had not run yet is never kept (§6): CANCELLED with its stopReason, its volume gone.
    await w.lifecycle.advance(onItsWay.id);
    const cancelled = await w.row(onItsWay.id);
    assert.deepEqual([cancelled.state, cancelled.stopReason, cancelled.failure, cancelled.reservedDiskGiB], ['CANCELLED', 'TURNED_OFF_IN_SETTINGS', null, 0], 'nothing of it is kept');

    const untouched = await w.row(earlier.id);
    assert.deepEqual([untouched.state, untouched.stopReason, untouched.purgeAt?.getTime()], ['STOPPED', 'AGENT', stoppedEarlier.purgeAt?.getTime()], 'one stopped earlier keeps its reason and its date');
    assert.equal((await w.row(strangers.id)).state, 'RUNNING', "another account's sandbox runs on");

    // The purge clock is the usual one: gone 30 days after the stop, not sooner.
    w.later(SANDBOX_KEEP_DAYS * DAY - MINUTE);
    assert.deepEqual(await w.lifecycle.purgeExpired(), [earlier.id], 'only the one stopped half an hour before it is due');
    w.later(MINUTE);
    assert.ok((await w.lifecycle.purgeExpired()).includes(live.id));
  });

  await t.test('(3) and (4) create and wake are refused while it is off, and allowed again when it is on', async () => {
    const { w, control, patch } = await world();
    const accountId = await w.account();
    const { sessionId, caller } = await agent(w, accountId);
    const live = await w.running(accountId, sessionId);
    await patch(accountId, { sandboxesEnabled: false });
    await stoppedKeepingStorage(w, live.id);
    const before = await sandboxesOf(accountId);

    for (const [door, who] of [['the runner door', caller], ["the owner's door", owner(accountId)]] as const) {
      const create = await refused(control.create(who, purposeful), 403, SANDBOXES_TURNED_OFF);
      assert.match(String(create.message), /^Sandboxes are turned off for this account in Settings \(Sandboxes\)\. No sandbox is created or woken until the account's owner turns them on there/, door);
      assert.deepEqual(create.settings, [{ key: 'sandboxesEnabled', title: 'Sandboxes', path: '/settings/sandboxes', link: 'orbit-settings:sandboxesEnabled' }], door);
      await refused(control.wake(who, live.id, {}), 403, SANDBOXES_TURNED_OFF);
    }
    await refused(w.lifecycle.create({ accountId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null }), 403, SANDBOXES_TURNED_OFF);
    await refused(w.lifecycle.wake({ accountId, sandboxId: live.id, runsForSessionId: null }), 403, SANDBOXES_TURNED_OFF);
    assert.equal(await sandboxesOf(accountId), before, 'a refused create writes no row');
    const still = await w.row(live.id);
    assert.deepEqual([still.state, still.stopReason], ['STOPPED', REASON], 'a refused wake leaves the sandbox as it was');
    assert.deepEqual(await history(live.id), [['CREATED', null], ['STOPPED', REASON]], 'and writes no line of history');

    // What is there can still be read, and given up, while it is off.
    assert.deepEqual((await control.list(caller, caller.accountId)).map((row) => row.id), [live.id]);
    assert.equal((await control.stop(caller, live.id)).state, 'STOPPED');

    // On again: nothing wakes by itself.
    await patch(accountId, { sandboxesEnabled: true });
    await w.sweepNow();
    assert.equal((await w.row(live.id)).state, 'STOPPED', 'turning it on wakes nothing');
    assert.equal(w.runPodOf(live.id), undefined);

    const woken = await control.wake(caller, live.id, {});
    assert.equal(woken.state, 'WAKING');
    assert.equal((await w.drive(live.id, 'RUNNING')).stopReason, null);
    assert.deepEqual(await history(live.id), [['CREATED', null], ['STOPPED', REASON], ['WOKEN', null]]);
    assert.equal((await control.create(owner(accountId), purposeful)).state, 'RESOLVING', 'and a create is admitted again');
  });

  await t.test('(5) a settings card: a session may propose off, the owner saves it, and what runs stops; on is the owner\'s alone', async () => {
    const { w, runnerDoor, ownerDoor, auth, patch } = await world();
    const accountId = await w.account();
    const { sessionId, runner } = await agent(w, accountId);
    const live = await w.running(accountId, sessionId);
    const propose = (changes: Record<string, unknown>) =>
      runnerDoor.proposeSettings(runner, sessionId, { changes, why: 'The person asked for no sandboxes.' } as ProposeSettingsDto);

    const card = await propose({ sandboxesEnabled: false });
    assert.equal((await w.row(live.id)).state, 'RUNNING', 'filing the card stops nothing');
    await ownerDoor.applySettings(auth(accountId), card.id, { headers: {} }, 'web/1.0');
    assert.deepEqual((await w.row(live.id)).stopReason, REASON);
    await stoppedKeepingStorage(w, live.id);

    const refusal = await refused(propose({ sandboxesEnabled: true }), 403, 'SETTING_OWNER_ONLY');
    assert.equal(refusal.message, '"Sandboxes" gives agents more reach; only you can turn it on, in Settings.');
    assert.equal((await db.user.findUniqueOrThrow({ where: { id: accountId }, select: { preferences: true } }) as { preferences: { sandboxesEnabled?: boolean } }).preferences.sandboxesEnabled, false);
    await patch(accountId, { sandboxesEnabled: true });
  });

  await t.test('(6) the sweep stops what runs under a switch that is off', async () => {
    const { w } = await world();
    const accountId = await w.account();
    const other = await w.account();
    const live = await w.running(accountId, null);
    const theirs = await w.running(other, null);
    // As if the apiserver that saved the setting went away before it stopped anything.
    await db.user.update({ where: { id: accountId }, data: { preferences: { theme: 'dark', sandboxesEnabled: false } } });
    await db.user.update({ where: { id: other }, data: { preferences: { sandboxesEnabled: true } } });

    const report = await w.sweepNow();
    assert.deepEqual(report.stopped, [{ id: live.id, reason: REASON }]);
    await stoppedKeepingStorage(w, live.id);
    assert.equal((await w.row(theirs.id)).state, 'RUNNING');
  });

  await t.test('(7) a create racing the turn-off is refused or stopped, never left running', async () => {
    const { w, control, patch } = await world();
    for (let round = 0; round < 8; round += 1) {
      const accountId = await w.account();
      const [create] = await Promise.allSettled([control.create(owner(accountId), purposeful), patch(accountId, { sandboxesEnabled: false })]);
      const rows = await db.managedSandbox.findMany({ where: { accountId } });
      if (create.status === 'rejected') {
        assert.equal(((create.reason as { getResponse(): { code: string } }).getResponse()).code, SANDBOXES_TURNED_OFF);
        assert.equal(rows.length, 0);
      } else {
        assert.deepEqual(rows.map((row) => row.state), ['CANCELLED'], `round ${round}: admitted before the switch was written, so the turn-off found it and cancelled it`);
        assert.equal(rows[0].stopReason, REASON);
        assert.equal(rows[0].failure, null);
      }
    }
  });

  await t.test('(8) a team, with no user behind it, owns sandboxes, and the switch in its own settings refuses and stops them', async () => {
    const { w, control } = await world();
    const teamId = randomUUID();
    await db.account.create({ data: { id: teamId, kind: 'TEAM', name: 'Team', slug: `team-${teamId.slice(0, 8)}`, plan: 'TEAM' } });
    assert.equal(await db.user.count({ where: { id: teamId } }), 0);

    const live = await w.running(teamId, null);
    assert.equal(live.accountId, teamId);
    const kept = await w.running(teamId, null);
    assert.equal((await control.stop(owner(teamId), kept.id)).state, 'STOPPING');
    await w.drive(kept.id, 'STOPPED');
    assert.equal((await control.wake(owner(teamId), kept.id, {})).state, 'WAKING');
    await w.drive(kept.id, 'RUNNING');
    assert.deepEqual((await w.sweepNow()).stopped, [], 'the sweep leaves a team that has its switch on alone');

    await db.account.update({ where: { id: teamId }, data: { preferences: { sandboxesEnabled: false } } });
    await refused(control.create(owner(teamId), purposeful), 403, SANDBOXES_TURNED_OFF);
    assert.deepEqual((await w.sweepNow()).stopped.sort((a, b) => a.id.localeCompare(b.id)),
      [live.id, kept.id].sort().map((id) => ({ id, reason: REASON })));
    await stoppedKeepingStorage(w, live.id);
    await stoppedKeepingStorage(w, kept.id);
    await refused(control.wake(owner(teamId), live.id, {}), 403, SANDBOXES_TURNED_OFF);

    w.later(SANDBOX_KEEP_DAYS * DAY);
    assert.deepEqual((await w.lifecycle.purgeExpired()).sort(), [live.id, kept.id].sort());
    await assert.rejects(db.account.delete({ where: { id: teamId } }), /managed_sandbox_account_id_fkey/, 'and no team goes while a row of one is left');
  });
});
