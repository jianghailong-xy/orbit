/**
 * Deleting an account deletes its Orbit Cloud sandboxes (docs/sandbox-design.md §6, ACCOUNT_DELETED), through the
 * account purge (users/account-purge.ts) and the administrator's DELETE /api/admin/users/:id, on the whole application
 * in this process over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, and the sandbox test double
 * (test-support/sandbox-world.ts):
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/users/account-sandbox-deletion.pg.spec.ts
 *
 *   1. an account whose only sandbox is PURGED is deleted by an administrator;
 *   2. a closed account holding a running sandbox, a stopped one and a purged one is purged: every Pod and PVC gone,
 *      the two that were kept PURGED with ACCOUNT_DELETED as their rows went, the purged one's reason as it was;
 *   3. an administrator deletes an account holding the same three, with the same outcome;
 *   4. a closed account not yet due keeps its sandboxes;
 *   5. an administrator's delete that is refused for what else the account owns costs it no sandbox;
 *   6. while Kubernetes refuses to delete a volume the account stays, by either door, and goes once it does;
 *   7. with managed runners off, an account that still holds a volume stays, saying why, and one whose sandboxes are
 *      all gone is deleted.
 *
 * A sandbox's row goes with its account, so what it recorded is read by a trigger this spec adds to its own database.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import type { ManagedSandbox } from '@prisma/client';
import { Client } from 'pg';

import { call } from '../auth/pat-test-apiserver';
import { sandboxRunPodName, sandboxUnpackPodName } from '../managed-runners/managed-sandbox-pods';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { bootDriveChatApp, type DriveChatApp } from '../test-support/drive-chat-cloud-app';
import { sandboxWorld } from '../test-support/sandbox-world';
import { AccountPurge } from './account-purge';

const URL_ = process.env.COORDINATOR_PG_URL;
const DAY = 86_400_000;

test('deleting or purging an account deletes its sandboxes', { skip: !URL_, concurrency: 1, timeout: 900_000 }, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db = prismaClientFor(url);
  const scratch = mkdtempSync(path.join(tmpdir(), 'account-sandbox-deletion-'));
  let app: DriveChatApp | undefined;
  t.after(async () => {
    await app?.close();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(scratch, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  await sql.query(`
    CREATE TABLE spec_deleted_sandbox (id uuid, state text, purge_reason text);
    CREATE FUNCTION spec_keep_deleted_sandbox() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN INSERT INTO spec_deleted_sandbox VALUES (OLD.id, OLD.state::text, OLD.purge_reason::text); RETURN OLD; END $$;
    CREATE TRIGGER spec_keep_deleted_sandbox BEFORE DELETE ON managed_sandbox
      FOR EACH ROW EXECUTE FUNCTION spec_keep_deleted_sandbox();`);

  const world = await sandboxWorld(db);
  await world.sweepNow(); // the readiness checks and the canary: creates are refused until they pass

  const boot = (label: string, cloud: 'on' | 'off') => bootDriveChatApp({
    url, scratch, label, cloud, prisma: db as unknown as PrismaService,
    ...(cloud === 'on' ? { sandbox: { profile: world.profile, kube: world.kube } } : {}),
  });
  app = await boot('on', 'on');

  const admin = (await db.user.create({ data: { email: `admin-${randomUUID()}@example.invalid`, name: 'admin', role: 'ADMIN' } })).id;
  const adminDelete = async (id: string) => call(app!.server, 'DELETE', `/api/admin/users/${id}`, await app!.bearer(admin));
  /** Close the account as its owner does, then age the close past the grace period. */
  const close = async (id: string, daysAgo = 8) => {
    const reply = await call(app!.server, 'DELETE', '/api/users/me', await app!.bearer(id));
    assert.equal(reply.status, 200, reply.text);
    await db.user.update({ where: { id }, data: { closedAt: new Date(Date.now() - daysAgo * DAY) } });
  };
  const purge = (id: string) => app!.app.get(AccountPurge, { strict: false }).purge(id);
  const exists = async (id: string) => (await db.user.count({ where: { id } })) === 1;
  const sandboxesOf = (accountId: string) => db.managedSandbox.count({ where: { accountId } });

  const stopped = async (accountId: string, sessionId: string | null) => {
    const made = await world.running(accountId, sessionId);
    await world.lifecycle.stop(accountId, made.id, 'OWNER');
    return world.drive(made.id, 'STOPPED');
  };
  const purged = async (accountId: string, sessionId: string | null) => {
    const made = await world.running(accountId, sessionId);
    await world.lifecycle.delete(accountId, made.id, 'AGENT');
    await world.lifecycle.advance(made.id);
    return world.row(made.id);
  };
  const three = async (accountId: string, sessionId: string | null = null) => {
    const gone = await purged(accountId, sessionId);
    const kept = await stopped(accountId, sessionId);
    const running = await world.running(accountId, sessionId);
    assert.ok(world.runPodOf(running.id), 'the running sandbox has its Pod');
    for (const s of [kept, running]) assert.ok(await world.kube.persistentVolumeClaims.get(s.pvcName), 'its volume is there');
    return { gone, kept, running };
  };
  const objectsGone = async (sandboxes: ManagedSandbox[]) => {
    for (const s of sandboxes) {
      assert.ok(s.pvcName);
      assert.equal(await world.kube.pods.get(sandboxRunPodName(s.id)), null, `${s.id}: its run Pod is gone`);
      assert.equal(await world.kube.pods.get(sandboxUnpackPodName(s.id)), null, `${s.id}: its unpack Pod is gone`);
      assert.equal(await world.kube.persistentVolumeClaims.get(s.pvcName), null, `${s.id}: its volume is gone`);
    }
  };
  const recorded = async (id: string) =>
    (await sql.query('SELECT state, purge_reason FROM spec_deleted_sandbox WHERE id = $1', [id])).rows;
  const assertDeleted = async (accountId: string, s: Awaited<ReturnType<typeof three>>) => {
    assert.equal(await exists(accountId), false, 'the account is gone');
    assert.equal(await sandboxesOf(accountId), 0, 'and its sandbox rows with it');
    await objectsGone([s.gone, s.kept, s.running]);
    for (const one of [s.kept, s.running]) assert.deepEqual(await recorded(one.id), [{ state: 'PURGED', purge_reason: 'ACCOUNT_DELETED' }]);
    assert.deepEqual(await recorded(s.gone.id), [{ state: 'PURGED', purge_reason: 'AGENT' }], 'an earlier purge keeps its reason');
  };

  await t.test('1. an account whose only sandbox is purged is deleted by an administrator', async () => {
    const account = await world.account();
    await purged(account, null);
    const reply = await adminDelete(account);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(await exists(account), false);
  });

  await t.test('2. the purge of a closed account deletes its running, stopped and purged sandboxes', async () => {
    const account = await world.account();
    const made = await three(account, await world.session(account));
    await close(account);
    assert.ok(await purge(account), 'the account is purged');
    await assertDeleted(account, made);
  });

  await t.test('3. an administrator deletes an account with a running, a stopped and a purged sandbox', async () => {
    const account = await world.account();
    const made = await three(account);
    const reply = await adminDelete(account);
    assert.equal(reply.status, 200, reply.text);
    await assertDeleted(account, made);
  });

  await t.test('4. a closed account not yet due keeps its sandboxes', async () => {
    const account = await world.account();
    const running = await world.running(account, null);
    await close(account, 1);
    assert.equal(await purge(account), null);
    assert.equal((await world.row(running.id)).state, 'RUNNING');
    assert.ok(world.runPodOf(running.id));
  });

  await t.test('5. an administrator\'s delete refused for what else the account owns costs it no sandbox', async () => {
    const account = await world.account();
    const running = await world.running(account, await world.session(account));
    const reply = await adminDelete(account);
    assert.equal(reply.status, 409, reply.text);
    assert.match(reply.text, /still owns runners, workspaces, or tasks/);
    assert.equal((await world.row(running.id)).state, 'RUNNING');
    assert.ok(world.runPodOf(running.id));
    assert.ok(await world.kube.persistentVolumeClaims.get(running.pvcName));
  });

  await t.test('6. while Kubernetes refuses to delete a volume the account stays, and goes once it does', async () => {
    for (const door of ['admin', 'purge'] as const) {
      const account = await world.account();
      const kept = await stopped(account, null);
      if (door === 'purge') await close(account);
      world.cluster.inject({ op: 'delete', kind: 'persistentvolumeclaims', mode: 'status', status: 500 });
      if (door === 'admin') {
        const reply = await adminDelete(account);
        assert.equal(reply.status, 409, reply.text);
        assert.match(reply.text, /ACCOUNT_SANDBOXES_LEFT/);
      } else {
        await assert.rejects(purge(account), /sandboxes/);
      }
      assert.equal(await exists(account), true, `${door}: the account stays`);
      const row = await world.row(kept.id);
      assert.deepEqual([row.state, row.purgeReason], ['PURGED', 'ACCOUNT_DELETED'], `${door}: the row says why`);
      assert.ok(await world.kube.persistentVolumeClaims.get(kept.pvcName), `${door}: the volume is still there`);
      if (door === 'admin') assert.equal((await adminDelete(account)).status, 200);
      else assert.ok(await purge(account));
      assert.equal(await exists(account), false);
      await objectsGone([kept]);
    }
  });

  await t.test('7. with managed runners off, a held volume keeps the account; rows holding nothing do not', async () => {
    const holding = await world.account();
    const kept = await stopped(holding, null);
    const done = await world.account();
    await purged(done, null);
    await app!.close();
    app = undefined;
    app = await boot('off', 'off');
    const refused = await adminDelete(holding);
    assert.equal(refused.status, 409, refused.text);
    assert.match(refused.text, /ACCOUNT_SANDBOXES_LEFT/);
    assert.equal((await world.row(kept.id)).state, 'STOPPED');
    const reply = await adminDelete(done);
    assert.equal(reply.status, 200, reply.text);
    assert.equal(await exists(done), false);
  });
});
