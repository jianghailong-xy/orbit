/**
 * A project task's run that is not on the project's repository gets nothing of the project's delivery
 * (docs/project-source-contract.md SR44; docs/project-integration-line-contract.md §10.5 O-L3).
 *
 * Its workspace names another repository, or holds no git checkout on any machine, so it starts UNBOUND
 * (`offProjectCodebase`). Nobody marks the task for that. The project's line exists in neither place, so:
 *
 *  (1) the claim, the reclaim, the session's detail and the Move panel name the workspace's own merge target;
 *  (2) the prompt says nothing about pushing to the line, or about Orbit landing the branch.
 *
 * The controls are the same task on the project's repository, and a task on the other repository's workspace
 * that names a commit of the project's: both get the line in all four places and the sentence in the prompt.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/off-codebase-run-delivery.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import net from 'node:net';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';

const URL = process.env.COORDINATOR_PG_URL;
const REPO = 'https://github.com/acme/widgets';
const WORKSPACE_TARGET = 'develop';
const GATEWAY_TOKEN = `off-codebase-gateway-${randomUUID()}`;
const SENTENCE = 'Do not push to project/line. If you make commits, Orbit lands your branch after your work is accepted.';

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

test("a run off the project's codebase is given neither its line nor its delivery sentence", {
  skip: !URL, timeout: 300_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL!);
  const sql = new Client({ connectionString: URL! });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  let server: Apiserver | undefined;
  t.after(async () => { await server?.stop(); await db.$disconnect(); await sql.end(); });

  // The claim and the reclaim come over the runner link alone (runner-api/runner-link-required.ts).
  const secret = randomUUID();
  const internalPort = await freePort();
  const { privateKey } = generateKeyPairSync('ed25519');
  server = await startApiserver(URL!, secret, {
    ORBIT_MULTI_MACHINE_READS: 'true',
    RUNNER_LINK_SIGNING_KEY: Buffer.from(privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), 'utf8').toString('base64'),
    RUNNER_LINK_URL: 'wss://link.off-codebase.invalid',
    RUNNER_LINK_GATEWAY_TOKEN: GATEWAY_TOKEN,
    RUNNER_LINK_INTERNAL_PORT: String(internalPort),
    RUNNER_LINK_INTERNAL_HOST: '127.0.0.1',
  });

  const ownerId = randomUUID();
  const email = `${ownerId}@off-codebase.invalid`;
  await db.user.create({ data: { id: ownerId, email, name: 'owner', passwordHash: 'x' } });
  const login = await new JwtService({ secret }).signAsync({ sub: ownerId, email });
  const runnerToken = `runner-${randomUUID()}`;
  const runner = await db.runner.create({
    data: { ownerId, name: 'r', tokenHash: sha256(runnerToken), status: 'ONLINE', maxConcurrent: 8, lastHeartbeatAt: new Date() },
  });

  async function workspace(workDirIsGit: boolean, repoUrl: string | null) {
    const probe = { workDirIsGit, workDirExists: true };
    const made = await db.workspace.create({
      data: {
        ownerId, runnerId: runner.id, name: `w-${randomUUID()}`, workDir: `/repo-${randomUUID()}`, enableWorktree: true,
        defaultMergeTarget: WORKSPACE_TARGET, repoUrl, ...probe,
      },
    });
    await db.workspaceMachine.create({
      data: { ownerId, workspaceId: made.id, runnerId: runner.id, workDir: made.workDir!, position: 0, ...probe },
    });
    return made.id;
  }
  const own = await workspace(true, `${REPO}.git`);
  const otherRepository = await workspace(true, 'git@github.com:acme/gadgets.git');
  const noCheckout = await workspace(false, null);

  const project = await db.project.create({ data: { ownerId, title: 'p', status: 'OPEN', coordinatorWorkspaceId: own } });
  await db.projectCodebase.create({
    data: {
      ownerId, projectId: project.id, canonicalRepoUrl: REPO, remoteName: 'origin', refAuthority: 'REMOTE',
      upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/project/line', integrationStartedAt: new Date(),
    },
  });

  const cases = [
    { name: "the project's own repository", on: own, state: 'SELECTED', target: 'project/line', told: true },
    { name: 'a workspace that names another repository', on: otherRepository, state: 'UNBOUND', target: WORKSPACE_TARGET, told: false },
    { name: 'a workspace with no git checkout', on: noCheckout, state: 'UNBOUND', target: WORKSPACE_TARGET, told: false },
    {
      name: 'a commit of the project named from another repository', on: otherRepository, pinnedRevision: 'a'.repeat(40),
      state: 'SELECTED', target: 'project/line', told: true,
    },
  ];
  const sessions: string[] = [];

  await t.test('each run starts where its workspace is, and only a run on the codebase is told of the line', async () => {
    for (const each of cases) {
      const task = await db.task.create({
        data: {
          ownerId, creatorType: 'USER', creatorId: ownerId, completionCriterion: 'EVIDENCE_JUDGMENT', projectId: project.id,
          assigneeId: each.on, title: each.name, engine: 'claude', pinnedRevision: each.pinnedRevision ?? null,
        },
      });
      const started = await call(server!, 'POST', `/api/tasks/${uuidToBase62(task.id)}/execute`, login, {});
      assert.ok(started.status === 200 || started.status === 201, `${each.name}: ${started.text}`);
      const session = await db.session.findFirstOrThrow({ where: { taskId: task.id } });
      assert.equal(session.sourceState, each.state, each.name);
      assert.ok(session.branch, `${each.name}: a run on a workspace with worktrees on has its own branch`);
      assert.equal(session.prompt.includes(SENTENCE), each.told, `${each.name}: ${session.prompt}`);
      assert.equal(session.prompt.includes('project/line'), each.told, each.name);
      sessions.push(session.id);
    }
  });

  await t.test('the detail and the Move panel', async () => {
    for (const [index, each] of cases.entries()) {
      const id = uuidToBase62(sessions[index]!);
      const detail = await call(server!, 'GET', `/api/sessions/${id}`, login);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.json.mergeTarget, each.target, `${each.name}: the detail`);
      assert.equal(detail.json.projectIntegrationRef ?? null, each.told ? 'refs/heads/project/line' : null, `${each.name}: the detail's line`);
      const panel = await call(server!, 'GET', `/api/sessions/${id}/move-targets`, login);
      assert.equal(panel.status, 200, panel.text);
      assert.equal(panel.json.mergeTarget, each.target, `${each.name}: the Move panel`);
    }
  });

  await t.test('the claim and the reclaim', async () => {
    const leaseOwner = randomUUID();
    const minted = await call(server!, 'POST', '/api/runner/link-token', runnerToken, { leaseOwner });
    assert.equal(minted.status, 200, minted.text);
    let n = 0;
    const viaLink = (method: string, path: string, body?: unknown) =>
      call({ ...server!, port: internalPort }, method, `/api/runner/${path}`, GATEWAY_TOKEN, body, {
        'x-orbit-runner-link-token': minted.json.token, 'x-orbit-link-request-id': `r:${leaseOwner}:${n++}`,
      });
    const beat = await viaLink('POST', 'heartbeat', {
      leaseOwner, status: 'ONLINE', idleCapacity: 8, engines: [{ engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' }],
    });
    assert.ok(beat.status === 200 || beat.status === 201, beat.text);
    const claimed = new Map<string, string | undefined>();
    for (const _ of cases) {
      const claim = await viaLink('GET', 'sessions/claim');
      assert.equal(claim.status, 200, claim.text);
      assert.ok(claim.json?.sessionId, `nothing left to claim after ${claimed.size}`);
      claimed.set(toUuid(claim.json.sessionId), claim.json.mergeTarget);
    }
    const reclaim = await viaLink('GET', 'sessions/reclaim');
    assert.equal(reclaim.status, 200, reclaim.text);
    const held = new Map<string, string | undefined>(
      reclaim.json.sessions.map((s: { sessionId: string; mergeTarget?: string }) => [toUuid(s.sessionId), s.mergeTarget]),
    );
    for (const [index, each] of cases.entries()) {
      assert.equal(claimed.get(sessions[index]!), each.target, `${each.name}: the claim`);
      assert.equal(held.get(sessions[index]!), each.target, `${each.name}: the reclaim`);
    }
  });
});
