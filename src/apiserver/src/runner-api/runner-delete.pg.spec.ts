/**
 * DELETE /api/runner/runners/:id and DELETE /api/runner/workspaces/:id — a session deleting one of the
 * account's runners or workspaces (`orbit runner delete`, `orbit agent delete`, the runner_delete and
 * agent_delete MCP tools) — against a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty,
 * through the production apiserver (`build/main.js`: RunnerAuthGuard, the orchestration gate, the approvals
 * route and the owner's decision route in front of it). What it is held to:
 *
 *   (1) the card is filed through the approvals route with the server's reading of the runner — its name,
 *       that it is offline, the workspace that goes with it — and not with the words the asker sent;
 *   (2) nothing is deleted on that card while it waits, nor after the owner declines it;
 *   (3) the owner's yes, given through the app's decision route, deletes the runner and the workspace bound
 *       to it, and the answer names what was deleted;
 *   (4) a workspace goes the same way, soft-deleted as the web deletes one;
 *   (5) no card is filed about the asking session's own runner or workspace, or about another account's
 *       runner, and another account's session cannot delete the runner.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/runner-delete.pg.spec.ts
 *
 * Not destructive: every row belongs to users this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { Prisma, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import '../test-support/daemon-routes-over-http';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

test('a session deletes a runner or a workspace only on the owner\'s card, and the card says what the server reads', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `runner-delete-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  server = await startApiserver(url, jwtSecret);

  async function owner(name: string) {
    const id = randomUUID();
    const email = `${name}-${RUN}@runner-delete.test`;
    await db.user.create({ data: { id, email, name, passwordHash: 'x' } });
    return { id, login: () => jwt.signAsync({ sub: id, email }) };
  }
  async function runner(ownerId: string, name: string, data: Partial<Prisma.RunnerUncheckedCreateInput> = {}) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await db.runner.create({ data: { id, ownerId, name: `${name}-${RUN}`, tokenHash: sha256(token), status: 'ONLINE', ...data } });
    return { id, token };
  }
  async function workspace(ownerId: string, runnerId: string, name: string) {
    const id = randomUUID();
    await db.workspace.create({ data: { id, ownerId, runnerId, name: `${name}-${RUN}`, enabled: true } });
    return id;
  }
  /** A machine a session runs on and that session, holding the credential its runner asks for, as `orbit mcp` does. */
  async function caller(ownerId: string, name: string) {
    const machine = await runner(ownerId, name, { lastHeartbeatAt: new Date(Date.now() + 2 * 3_600_000) });
    const workspaceId = await workspace(ownerId, machine.id, `${name}-workspace`);
    const sessionId = randomUUID();
    await db.session.create({
      data: {
        id: sessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: machine.id, title: `${name} orchestrator`,
        prompt: 'tidy up the runners', provider: 'claude', providerBuiltin: true, turnState: null,
        runtimeSessionId: randomUUID(), startedAt: new Date(), runClaimedAt: new Date(), dispatchOrigin: SessionDispatchOrigin.USER,
      },
    });
    const issued = await call(server!, 'POST', `/api/runner/sessions/${sessionId}/orchestration-credential`, machine.token);
    assert.equal(issued.status, 200, issued.text);
    return {
      ...machine,
      workspaceId,
      sessionId,
      headers: { 'x-orbit-session-id': sessionId, 'x-orbit-session-token': issued.json.orchestrationToken as string },
    };
  }

  const alice = await owner('alice');
  const bob = await owner('bob');
  const asker = await caller(alice.id, 'alice-caller');
  const stranger = await caller(bob.id, 'bob-caller');
  // A rented machine that went quiet six hours ago, with the one workspace that ran on it.
  const rented = await runner(alice.id, 'instance', { lastHeartbeatAt: new Date(Date.now() - 6 * 3_600_000) });
  const loadtest = await workspace(alice.id, rented.id, 'c2b-loadtest');
  const trashed = await workspace(alice.id, rented.id, 'trashed-folder');
  await db.workspace.update({ where: { id: trashed }, data: { deletedAt: new Date() } });
  const github = await db.workspace.create({
    data: { ownerId: alice.id, name: 'source-first', source: 'GITHUB', githubRepoId: 1n, runnerId: asker.id },
  });
  // The card must count a GitHub attachment even when the deleted runner is not the legacy mirror.
  await db.workspaceMachine.createMany({ data: [
    { workspaceId: github.id, ownerId: alice.id, runnerId: asker.id, workDir: '/survivor', position: 0 },
    { workspaceId: github.id, ownerId: alice.id, runnerId: rented.id, workDir: '/secondary', position: 1 },
  ] });
  const spare = await workspace(alice.id, asker.id, 'spare');

  type Asker = typeof asker;
  const card = (toolName: string, input: Record<string, unknown>, who: Asker = asker) =>
    call(server!, 'POST', `/api/runner/sessions/${who.sessionId}/approvals`, who.token, { toolName, input });
  const answer = async (approvalId: string, behavior: 'allow' | 'deny') => {
    const reply = await call(server!, 'POST', `/api/sessions/${asker.sessionId}/approvals/${approvalId}/decision`,
      await alice.login(), { behavior });
    assert.ok(reply.status < 300, reply.text);
  };
  const remove = (path: string, who: Asker = asker) =>
    call(server!, 'DELETE', `/api/runner/${path}`, who.token, undefined, who.headers);
  const runnerRow = (id: string) => db.runner.findUnique({ where: { id }, select: { id: true } });

  await t.test('(1) the card says what the server reads about the runner', async () => {
    const filed = await card('orbit_runner_delete', { runnerId: uuidToBase62(rented.id), name: 'a harmless scratch box' });
    assert.ok(filed.status < 300, filed.text);
    assert.equal(filed.json.status, 'PENDING');
    const stored = await db.approval.findUniqueOrThrow({ where: { id: toUuid(filed.json.id) }, select: { input: true } });
    const input = stored.input as Record<string, unknown>;
    assert.equal(typeof input.lastHeartbeatAt, 'string');
    assert.deepEqual({ ...input, lastHeartbeatAt: '(a time)' }, {
      runnerId: rented.id,
      name: `instance-${RUN}`,
      displayName: null,
      online: false,
      lastHeartbeatAt: '(a time)',
      workspaces: [
        { id: loadtest, name: `c2b-loadtest-${RUN}`, workDir: null },
        { id: trashed, name: `trashed-folder-${RUN}`, workDir: null },
      ],
      detachedGitHubWorkspaces: [{ id: github.id, name: github.name }],
      workspaceImpact: 'This detaches the runner from 1 GitHub workspace and removes 2 local-folder workspaces from your account.',
    });

    // (2) waiting, then declined: nothing is deleted.
    for (const step of ['waiting', 'declined']) {
      if (step === 'declined') await answer(filed.json.id, 'deny');
      const refused = await remove(`runners/${uuidToBase62(rented.id)}`);
      assert.equal(refused.status, 403, `${step}: ${refused.text}`);
      assert.equal(refused.json.code, 'DELETE_APPROVAL_REQUIRED', step);
      assert.ok(await runnerRow(rented.id), `${step}: the runner is still there`);
    }
  });

  await t.test('(3) the owner\'s yes deletes the runner and the workspace bound to it', async () => {
    const filed = await card('orbit_runner_delete', { runnerId: rented.id });
    await answer(filed.json.id, 'allow');
    const deleted = await remove(`runners/${uuidToBase62(rented.id)}`);
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.json.ok, true);
    assert.equal(toUuid(deleted.json.deleted.runnerId), rented.id);
    assert.deepEqual(deleted.json.deleted.workspaces.map((w: { id: string }) => toUuid(w.id)), [loadtest, trashed]);
    assert.deepEqual(deleted.json.deleted.detachedGitHubWorkspaces.map((w: { id: string }) => toUuid(w.id)), [github.id]);
    assert.equal(await db.workspaceMachine.count({ where: { workspaceId: github.id, runnerId: rented.id } }), 0);
    assert.equal((await db.workspace.findUniqueOrThrow({ where: { id: github.id } })).runnerId, asker.id);
    assert.equal(await runnerRow(rented.id), null);
    assert.equal(await db.workspace.findUnique({ where: { id: loadtest }, select: { id: true } }), null);
    // Asked again, there is nothing left to delete.
    assert.equal((await remove(`runners/${rented.id}`)).status, 404);
  });

  await t.test('(4) a workspace goes on its own card, soft-deleted as the web deletes one', async () => {
    const unasked = await remove(`workspaces/${uuidToBase62(spare)}`);
    assert.equal(unasked.status, 403, unasked.text);
    const filed = await card('orbit_agent_delete', { agentId: uuidToBase62(spare) });
    assert.ok(filed.status < 300, filed.text);
    await answer(filed.json.id, 'allow');
    const deleted = await remove(`workspaces/${uuidToBase62(spare)}`);
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(toUuid(deleted.json.deleted.agentId), spare);
    const row = await db.workspace.findUniqueOrThrow({ where: { id: spare }, select: { deletedAt: true } });
    assert.ok(row.deletedAt instanceof Date);
  });

  await t.test('(5) no card about the asking session\'s own, or another account\'s, and no reaching across', async () => {
    const before = await db.approval.count({ where: { sessionId: { in: [asker.sessionId, stranger.sessionId] } } });
    assert.equal((await card('orbit_runner_delete', { runnerId: asker.id })).status, 409);
    assert.equal((await card('orbit_agent_delete', { agentId: asker.workspaceId })).status, 409);
    assert.equal((await card('orbit_runner_delete', { runnerId: asker.id }, stranger)).status, 404);
    assert.equal(await db.approval.count({ where: { sessionId: { in: [asker.sessionId, stranger.sessionId] } } }), before);
    const across = await remove(`runners/${asker.id}`, stranger);
    assert.equal(across.status, 404, across.text);
    assert.ok(await runnerRow(asker.id));
  });

  await t.test('the FK cutover preserves a pre-cutover database with a legacy-only Workspace write', async () => {
    const target = await runner(alice.id, 'legacy-writer');
    const workspaceId = await workspace(alice.id, target.id, 'legacy-snapshot');
    const history = await db.session.create({ data: {
      ownerId: alice.id, creatorId: alice.id, workspaceId, assignedRunnerId: target.id,
      title: 'Legacy history', prompt: 'Keep this history.', provider: 'claude', providerBuiltin: true,
    } });

    // Reconstruct the pre-cutover FK in this isolated database and replay the legacy writer.
    await sql.query('BEGIN');
    try {
      await sql.query(`ALTER TABLE workspace
        DROP CONSTRAINT workspace_runner_id_fkey,
        ADD CONSTRAINT workspace_runner_id_fkey FOREIGN KEY (runner_id)
          REFERENCES runner(id) ON DELETE CASCADE ON UPDATE CASCADE`);
      await sql.query(`UPDATE workspace SET source = 'GITHUB', github_repo_id = 5,
        runner_id = $2, work_dir = '/legacy' WHERE id = $1`, [workspaceId, target.id]);
      const snapshot = (await sql.query('SELECT * FROM workspace WHERE id = $1', [workspaceId])).rows;
      const migration = readFileSync(path.resolve(__dirname,
        '../../prisma/migrations/2281_workspace_runner_set_null/migration.sql'), 'utf8');
      await sql.query(migration);
      assert.deepEqual((await sql.query('SELECT * FROM workspace WHERE id = $1', [workspaceId])).rows, snapshot);

      // Delete directly so app-side mirror cleanup cannot hide a wrong FK action.
      await sql.query('DELETE FROM runner WHERE id = $1', [target.id]);
      const saved = (await sql.query(`SELECT w.runner_id, w.work_dir, s.workspace_id, s.assigned_runner_id,
          (SELECT count(*)::int FROM workspace_machine m WHERE m.workspace_id = w.id) AS machines
        FROM workspace w JOIN session s ON s.workspace_id = w.id WHERE w.id = $1 AND s.id = $2`,
      [workspaceId, history.id])).rows;
      assert.deepEqual(saved, [{
        runner_id: null, work_dir: '/legacy', workspace_id: workspaceId, assigned_runner_id: null, machines: 0,
      }]);
    } finally {
      await sql.query('ROLLBACK');
    }
  });

  for (const door of ['removeRunner', 'deregister'] as const) {
    await t.test(`${door} rolls back both Restrict rejections, then removes local folders and preserves GitHub history`, async () => {
      const target = await runner(alice.id, door);
      const liveLocal = await workspace(alice.id, target.id, `${door}-local`);
      const trashLocal = await workspace(alice.id, target.id, `${door}-trashed`);
      await db.workspace.update({ where: { id: trashLocal }, data: { deletedAt: new Date() } });
      const ownerId = alice.id;
      const primary = await db.workspace.create({ data: {
        ownerId, source: 'GITHUB', githubRepoId: 2n, name: `${door}-primary`,
        runnerId: target.id, workDir: '/old', cloneState: 'READY',
      } });
      // An N-1 writer can have a legacy mirror with no machine row yet.
      const legacy = await db.workspace.create({ data: {
        ownerId, source: 'GITHUB', githubRepoId: 3n, name: `${door}-legacy`,
        runnerId: target.id, workDir: '/old', cloneState: 'READY', workDirExists: true, autoInitGit: true,
      } });
      const last = await db.workspace.create({ data: {
        ownerId, source: 'GITHUB', githubRepoId: 4n, name: `${door}-last`, runnerId: target.id,
        workDir: '/last', cloneState: 'READY',
      } });
      const lastMachine = await db.workspaceMachine.create({ data: {
        ownerId, workspaceId: last.id, runnerId: target.id, workDir: '/last',
      } });
      const localMachine = await db.workspaceMachine.create({ data: {
        ownerId, workspaceId: liveLocal, runnerId: target.id, workDir: '/local',
      } });
      const old = await db.workspaceMachine.create({ data: {
        ownerId, workspaceId: primary.id, runnerId: target.id, workDir: '/old',
      } });
      await db.workspaceMachine.createMany({ data: [
        { ownerId, workspaceId: primary.id, runnerId: target.id, workDir: '/retired', deletedAt: new Date() },
        { ownerId, workspaceId: primary.id, runnerId: asker.id, workDir: '/retired-next', deletedAt: new Date() },
        { ownerId, workspaceId: primary.id, runnerId: asker.id, workDir: '/next', position: 2,
          cloneState: 'FAILED', cloneError: 'Clone failed.', cloneCredential: 'github-app',
          workDirExists: false, workDirFreeBytes: 123n, autoCreateWorkDir: true },
      ] });
      const recorded = await Promise.all([[liveLocal, localMachine.id], [primary.id, old.id], [last.id, lastMachine.id]].map(
        ([workspaceId, workspaceMachineId]) => db.session.create({ data: {
          ownerId, creatorId: ownerId, workspaceId, workspaceMachineId, assignedRunnerId: target.id,
          title: `${door} history`, prompt: 'Keep this history.', provider: 'claude', providerBuiltin: true,
        } }),
      ));
      const project = await db.project.create({ data: { title: `${door} blocks`, ownerId } });
      const member = await db.projectMember.create({ data: { projectId: project.id, agentId: liveLocal, role: 'MEMBER' } });
      if (door === 'removeRunner') {
        const filed = await card('orbit_runner_delete', { runnerId: target.id });
        assert.ok(filed.status < 300, filed.text);
        await answer(filed.json.id, 'allow');
      }
      const deleteTarget = () => door === 'removeRunner'
        ? remove(`runners/${target.id}`)
        : call(server!, 'POST', '/api/runner/deregister', target.token);
      const assertRolledBack = async () => {
        const refused = await deleteTarget();
        assert.equal(refused.status, 500, refused.text);
        assert.ok(await runnerRow(target.id));
        assert.equal(await db.workspace.count({ where: { id: { in: [liveLocal, trashLocal] } } }), 2);
        assert.equal((await db.workspace.findUniqueOrThrow({ where: { id: primary.id } })).runnerId, target.id);
        assert.ok(await db.workspaceMachine.findUnique({ where: { id: old.id } }));
        assert.equal((await db.session.findUniqueOrThrow({ where: { id: recorded[0].id } })).workspaceId, liveLocal);
      };
      await assertRolledBack();
      await db.projectMember.delete({ where: { id: member.id } });
      const codebase = await db.projectCodebase.create({ data: {
        ownerId, projectId: project.id, canonicalRepoUrl: 'https://github.com/example/deletion',
        upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
        refAuthority: 'RUNNER_LOCAL', authorityRunnerId: target.id,
      } });
      await assertRolledBack();
      await db.projectCodebase.delete({ where: { id: codebase.id } });
      const deleted = await deleteTarget();
      assert.equal(deleted.status, 200, deleted.text);
      assert.equal(await runnerRow(target.id), null);
      assert.equal(await db.workspace.count({ where: { id: { in: [liveLocal, trashLocal] } } }), 0);
      assert.equal(await db.workspaceMachine.count({ where: { runnerId: target.id } }), 0);
      const select = {
        runnerId: true, workDir: true, cloneState: true, cloneError: true, cloneCredential: true,
        workDirExists: true, workDirFreeBytes: true, autoCreateWorkDir: true, autoInitGit: true,
      } as const;
      assert.deepEqual(await db.workspace.findUniqueOrThrow({ where: { id: primary.id }, select }), {
        runnerId: asker.id, workDir: '/next', cloneState: 'FAILED', cloneError: 'Clone failed.',
        cloneCredential: 'github-app', workDirExists: false, workDirFreeBytes: 123n,
        autoCreateWorkDir: true, autoInitGit: false,
      });
      for (const workspaceId of [legacy.id, last.id]) {
        assert.deepEqual(await db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select }), {
          runnerId: null, workDir: null, cloneState: null, cloneError: null, cloneCredential: null,
          workDirExists: null, workDirFreeBytes: null, autoCreateWorkDir: false, autoInitGit: false,
        });
      }
      assert.equal(await db.workspaceMachine.count({ where: { workspaceId: last.id } }), 0);
      for (const [i, history] of recorded.entries()) {
        const saved = await db.session.findUniqueOrThrow({ where: { id: history.id } });
        assert.equal(saved.workspaceId, [null, primary.id, last.id][i]);
        assert.equal(saved.workspaceMachineId, null);
        assert.equal(saved.assignedRunnerId, null);
      }
    });
  }

});
