/**
 * P0 / T2 dual-write (docs/workspace-machines-design.md §3.3, §6.2): the legacy `Workspace` runner / workDir / clone /
 * probe columns and the workspace's mirror `WorkspaceMachine` row agree after every writer, held against the production
 * apiserver — `build/main.js`, the whole AppModule, run as a child process — over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/workspaces/workspace-machine-dual-write.pg.spec.ts
 *
 *   1. POST /workspaces writes one position-0 machine row that agrees with the workspace;
 *   2. PATCH /workspaces/:id of workDir and autoInitGit moves the same row; of runnerId soft-deletes it and makes the
 *      new runner's row the mirror at its position;
 *   3. POST /sessions `newWorkspace` writes the workspace, its machine row and the session stamped with that row, in one
 *      transaction; a session in an existing workspace is stamped with its runner's row;
 *   4. an HTTPS heartbeat's directory probes write the workspace and this runner's machine row alike; so does a link
 *      heartbeat's statement (writeLinkBeatReports);
 *   5. cloneReports (CLONING, READY with its credential, FAILED with its error) and POST /workspaces/:id/clone/retry
 *      move the machine row's clone state and mirror it onto the workspace;
 *   6. N-1 replica writes — a direct UPDATE of the workspace's legacy columns, a rebind to another runner, a workspace
 *      INSERT with no machine row — are reconciled by the next probe, over HTTPS and over the link;
 *   7. a session an N-1 replica inserted with no workspace_machine_id is stamped at its claim with its workspace's
 *      active row on the claiming runner, never the mirror;
 *   8. mirrorMachine is the lowest-position active row whatever its mode; primaryAutoMachine skips MANUAL rows (and
 *      soft-deleted ones), and is null when every machine is MANUAL.
 *
 * Not destructive: every row belongs to accounts this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { linkBeatDigests, writeLinkBeatReports } from '../runner-api/link-heartbeat';
import '../test-support/daemon-routes-over-http';
import { mirrorMachine, primaryAutoMachine, reconcileMachineDrift } from './workspace-machine';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const CAPS = 'create-workdir/v1,clone-workdir/v1';

interface Machine {
  runnerId: string;
  token: string;
}

test('the workspace mirror and its machine row agree after every writer', {
  skip: !URL_, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  t.after(async () => {
    await server?.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const ownerId = randomUUID();
  const email = `owner-${RUN}@workspace-machine-dual-write.invalid`;
  const password = `pw-${RUN}`;
  await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, 'owner', $3, 'MEMBER')`,
    [ownerId, email, hashPassword(password)]);

  const secret = `workspace-machine-dual-write-${randomUUID()}`;
  server = await startApiserver(url, secret, { ORBIT_MULTI_MACHINE_ATTACH: '' });
  const api = (method: string, route: string, bearer?: string, body?: unknown, headers?: Record<string, string>) =>
    call(server!, method, route, bearer, body, headers);
  const login = await api('POST', '/api/auth/login', undefined, { email, password });
  assert.equal(login.status, 201, login.text);
  const token = login.json.accessToken as string;

  const register = async (name: string): Promise<Machine> => {
    const minted = await api('POST', '/api/runners/enrollment-tokens', token, { label: `dual-write ${RUN}` });
    assert.equal(minted.status, 201, minted.text);
    const registered = await api('POST', '/api/runner/register', undefined, { enrollmentToken: minted.json.token, name, hostname: name });
    assert.equal(registered.status, 201, registered.text);
    return { runnerId: toUuid(registered.json.runnerId), token: registered.json.runnerToken };
  };
  /** An HTTPS heartbeat, as a runner of today sends one. */
  const beat = async (machine: Machine, body: Record<string, unknown> = {}) => {
    const reply = await api('POST', '/api/runner/heartbeat', machine.token, {
      status: 'ONLINE',
      reposRoot: `/srv/${RUN}`,
      engines: [{ engine: 'claude', installed: true, auth: 'yes', version: '2.3.0' }],
      ...body,
    }, { 'x-orbit-runner-capabilities': CAPS });
    assert.equal(reply.status, 201, reply.text);
    return reply;
  };
  const probe = (workspaceId: string, workDir: string, extra: Record<string, unknown> = {}) =>
    ({ agentId: workspaceId, workDir, exists: true, isGitRepo: true, freeBytes: 7_000_000_000, totalBytes: 9_000_000_000, ...extra });

  /** The legacy columns and the mirror machine row (lowest position, active), side by side, and how many are active. */
  const pair = async (workspaceId: string) => {
    const { rows } = await sql.query(
      `SELECT jsonb_build_object(
                'runnerId', w.runner_id, 'workDir', w.work_dir, 'autoCreateWorkDir', w.auto_create_work_dir,
                'autoInitGit', w.auto_init_git, 'cloneState', w.clone_state, 'cloneError', w.clone_error,
                'cloneStartedAt', w.clone_started_at, 'cloneFinishedAt', w.clone_finished_at, 'cloneCredential', w.clone_credential,
                'workDirExists', w.work_dir_exists, 'workDirIsGit', w.work_dir_is_git, 'workDirProbedAt', w.work_dir_probed_at,
                'workDirFreeBytes', w.work_dir_free_bytes, 'workDirTotalBytes', w.work_dir_total_bytes) AS legacy,
              CASE WHEN m.id IS NULL THEN NULL ELSE jsonb_build_object(
                'runnerId', m.runner_id, 'workDir', NULLIF(m.work_dir, ''), 'autoCreateWorkDir', m.auto_create_work_dir,
                'autoInitGit', m.auto_init_git, 'cloneState', m.clone_state, 'cloneError', m.clone_error,
                'cloneStartedAt', m.clone_started_at, 'cloneFinishedAt', m.clone_finished_at, 'cloneCredential', m.clone_credential,
                'workDirExists', m.work_dir_exists, 'workDirIsGit', m.work_dir_is_git, 'workDirProbedAt', m.work_dir_probed_at,
                'workDirFreeBytes', m.work_dir_free_bytes, 'workDirTotalBytes', m.work_dir_total_bytes) END AS machine,
              m.id::text AS "machineId", m.position,
              (SELECT count(*)::int FROM workspace_machine a WHERE a.workspace_id = w.id AND a.deleted_at IS NULL) AS active
         FROM workspace w
         LEFT JOIN LATERAL (
           SELECT * FROM workspace_machine x WHERE x.workspace_id = w.id AND x.deleted_at IS NULL
            ORDER BY x.position, x.created_at, x.id LIMIT 1) m ON true
        WHERE w.id = $1::uuid`,
      [workspaceId],
    );
    assert.equal(rows.length, 1, `workspace ${workspaceId} exists`);
    return rows[0] as { legacy: Record<string, unknown>; machine: Record<string, unknown> | null; machineId: string | null; position: number | null; active: number };
  };
  const agrees = async (workspaceId: string, what: string) => {
    const row = await pair(workspaceId);
    assert.ok(row.machine, `${what}: the workspace has a mirror machine row`);
    assert.deepEqual(row.machine, row.legacy, `${what}: the mirror machine row and the legacy columns agree`);
    return row;
  };
  const sessionMachine = async (sessionId: string): Promise<string | null> =>
    (await sql.query(`SELECT workspace_machine_id::text AS id FROM session WHERE id = $1::uuid`, [sessionId])).rows[0]?.id ?? null;

  const alpha = await register(`alpha-${RUN}`);
  const bravo = await register(`bravo-${RUN}`);
  const charlie = await register(`charlie-${RUN}`);
  for (const machine of [alpha, bravo, charlie]) await beat(machine);

  let created!: string;
  await t.test('1. POST /workspaces writes one position-0 machine row that agrees with it', async () => {
    const reply = await api('POST', '/api/workspaces', token, { name: `app-${RUN}`, runnerId: uuidToBase62(alpha.runnerId), workDir: `/srv/${RUN}/app` });
    assert.equal(reply.status, 201, reply.text);
    created = toUuid(reply.json.id);
    const row = await agrees(created, 'create');
    assert.equal(row.position, 0);
    assert.equal(row.active, 1);
    assert.equal(row.legacy.runnerId, alpha.runnerId);
  });

  await t.test('2. PATCH moves the same row for workDir and autoInitGit, and rebinds it for runnerId', async () => {
    const before = (await pair(created)).machineId;
    const moved = await api('PATCH', `/api/workspaces/${uuidToBase62(created)}`, token, { workDir: `/srv/${RUN}/app-2`, autoInitGit: true });
    assert.equal(moved.status, 200, moved.text);
    const row = await agrees(created, 'PATCH workDir');
    assert.equal(row.machineId, before, 'a directory change keeps the machine row');
    assert.equal(row.legacy.workDir, `/srv/${RUN}/app-2`);
    assert.equal(row.legacy.autoInitGit, true);

    const rebound = await api('PATCH', `/api/workspaces/${uuidToBase62(created)}`, token, { runnerId: uuidToBase62(bravo.runnerId) });
    assert.equal(rebound.status, 200, rebound.text);
    const after = await agrees(created, 'PATCH runnerId');
    assert.equal(after.legacy.runnerId, bravo.runnerId);
    assert.notEqual(after.machineId, before, 'the new runner has a row of its own');
    assert.equal(after.position, 0, 'at the old mirror\'s position');
    assert.equal(after.active, 1, 'the old runner\'s row is soft-deleted');
    const old = await sql.query(`SELECT deleted_at FROM workspace_machine WHERE id = $1::uuid`, [before]);
    assert.ok(old.rows[0]?.deleted_at, 'soft-deleted, not removed: its sessions keep naming it');
  });

  await t.test('2b. moving the folder or the machine forgets the old probe, and a late one does not bring it back', async () => {
    const reply = await api('POST', '/api/workspaces', token, { name: `moves-${RUN}`, runnerId: uuidToBase62(alpha.runnerId), workDir: `/srv/${RUN}/old` });
    assert.equal(reply.status, 201, reply.text);
    const id = toUuid(reply.json.id);
    const remotes = async () => (await prisma.workspaceMachine.findFirstOrThrow({ where: { workspaceId: id, deletedAt: null } })).gitRemotes;
    const patch = async (body: Record<string, unknown>) => {
      const patched = await api('PATCH', `/api/workspaces/${uuidToBase62(id)}`, token, body);
      assert.equal(patched.status, 200, patched.text);
    };
    const unprobed = async (what: string) => {
      const { machine } = await agrees(id, what);
      for (const key of ['workDirExists', 'workDirIsGit', 'workDirProbedAt', 'workDirFreeBytes', 'workDirTotalBytes']) {
        assert.equal(machine![key], null, `${what}: ${key}`);
      }
      assert.equal(await remotes(), null, `${what}: gitRemotes`);
    };
    const old = probe(id, `/srv/${RUN}/old`, { gitRemotes: { origin: 'https://github.com/acme/old.git' } });
    const late = async (machine: Machine, what: string) => {
      await beat(machine, { agentDirProbes: [old] });
      await unprobed(`${what}, over HTTPS`);
      const dto = { agentDirProbes: [old] };
      await writeLinkBeatReports(prisma, {
        runnerId: machine.runnerId, leaseOwner: null, dto: dto as never, reports: ['agentDirProbes'],
        digests: linkBeatDigests(dto as never, {}), storedFacts: {}, storedPlanUsage: null, now: new Date(),
      });
      await unprobed(`${what}, over the link`);
    };
    await beat(alpha, { agentDirProbes: [old] });
    assert.equal((await agrees(id, 'probed')).machine!.workDirIsGit, true);
    assert.deepEqual(await remotes(), { origin: 'https://github.com/acme/old.git' });

    await patch({ name: `moves-renamed-${RUN}`, workDir: `/srv/${RUN}/old` });
    assert.equal((await agrees(id, 'a PATCH that moves nothing')).machine!.workDirIsGit, true);

    await patch({ workDir: `/srv/${RUN}/new` });
    await unprobed('PATCH workDir');
    await late(alpha, 'a late probe of the old folder');
    await beat(alpha, { agentDirProbes: [probe(id, `/srv/${RUN}/new`, { isGitRepo: false })] });
    assert.equal((await agrees(id, 'the new folder probed')).machine!.workDirIsGit, false);

    await patch({ runnerId: uuidToBase62(bravo.runnerId) });
    await unprobed('PATCH runnerId');

    // The machine's own door moves the folder too: the address the old one was learned from goes with its probe.
    await beat(bravo, { reposRoot: `/srv/${RUN}`, agentDirProbes: [probe(id, `/srv/${RUN}/new`, { repoUrl: 'https://github.com/acme/new.git' })] });
    assert.equal((await prisma.workspace.findUniqueOrThrow({ where: { id } })).repoUrl, 'https://github.com/acme/new.git');
    const machineId = (await pair(id)).machineId!;
    const moved = await api('PATCH', `/api/workspaces/${uuidToBase62(id)}/machines/${uuidToBase62(machineId)}`, token, { workDir: `/srv/${RUN}/third` });
    assert.equal(moved.status, 200, moved.text);
    await unprobed('PATCH the machine');
    assert.equal((await prisma.workspace.findUniqueOrThrow({ where: { id } })).repoUrl, null);
  });

  let madeWorkspace!: string;
  await t.test('3. POST /sessions newWorkspace writes the workspace, its machine row and the stamped session together', async () => {
    const reply = await api('POST', '/api/sessions', token, {
      prompt: 'Look around', engine: 'claude', assignedRunnerId: uuidToBase62(alpha.runnerId), newWorkspace: { workDir: `/srv/${RUN}/made` },
    });
    assert.equal(reply.status, 201, reply.text);
    const sessionId = toUuid(reply.json.id);
    madeWorkspace = toUuid(reply.json.workspaceId);
    const row = await agrees(madeWorkspace, 'createInNewWorkspace');
    assert.equal(await sessionMachine(sessionId), row.machineId, 'the session is stamped with the row made with it');

    const second = await api('POST', '/api/sessions', token, { prompt: 'Again', engine: 'claude', workspaceId: uuidToBase62(created) });
    assert.equal(second.status, 201, second.text);
    assert.equal(await sessionMachine(toUuid(second.json.id)), (await pair(created)).machineId, 'a session in an existing workspace is stamped with its runner\'s row');
  });

  await t.test('4. directory probes write the workspace and the machine row alike, over HTTPS and over the link', async () => {
    await beat(bravo, { agentDirProbes: [probe(created, `/srv/${RUN}/app-2`, { freeBytes: 1234, totalBytes: 5678 })] });
    const https = await agrees(created, 'HTTPS probe');
    assert.equal(https.machine!.workDirFreeBytes, 1234);
    assert.equal(https.machine!.workDirExists, true);

    const dto = { agentDirProbes: [probe(madeWorkspace, `/srv/${RUN}/made`, { exists: false, isGitRepo: false, freeBytes: undefined })] };
    const written = await writeLinkBeatReports(prisma, {
      runnerId: alpha.runnerId, leaseOwner: null, dto: dto as never, reports: ['agentDirProbes'],
      digests: linkBeatDigests(dto as never, {}), storedFacts: {}, storedPlanUsage: null, now: new Date(),
    });
    assert.deepEqual(written.machineDrift, [], 'no drift: every writer kept the two together');
    const link = await agrees(madeWorkspace, 'link probe');
    assert.equal(link.machine!.workDirExists, false);
    assert.equal(link.machine!.workDirFreeBytes, null);
  });

  await t.test('5. clone reports and Retry move the machine row\'s clone state and mirror it', async () => {
    const github = async (name: string) => {
      const id = randomUUID();
      await sql.query(
        `INSERT INTO workspace (id, owner_id, name, runner_id, work_dir, source, github_repo_id, github_installation_id, repo_url, clone_state, enable_worktree)
         VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, 'GITHUB', 4242, 77, 'https://github.com/orbit-labs/app.git', 'PENDING', true)`,
        [id, ownerId, `${name}-${RUN}`, charlie.runnerId, `/srv/${RUN}/${name}`],
      );
      // As a release-N replica writes one: its machine row with it (reconciled from the legacy columns).
      await reconcileMachineDrift(prisma, [id]);
      await agrees(id, `${name}: made`);
      return id;
    };
    const ok = await github('cloned');
    await beat(charlie, { cloneReports: [{ workspaceId: ok, state: 'CLONING' }] });
    assert.equal((await agrees(ok, 'CLONING')).machine!.cloneState, 'CLONING');
    await beat(charlie, { cloneReports: [{ workspaceId: ok, state: 'READY', credential: 'github-app' }] });
    const ready = await agrees(ok, 'READY');
    assert.equal(ready.machine!.cloneState, 'READY');
    assert.equal(ready.machine!.cloneCredential, 'github-app');
    assert.ok(ready.machine!.cloneFinishedAt);

    const bad = await github('broken');
    await beat(charlie, { cloneReports: [{ workspaceId: bad, state: 'FAILED', error: 'remote: Repository not found.' }] });
    const failed = await agrees(bad, 'FAILED');
    assert.equal(failed.machine!.cloneState, 'FAILED');
    assert.equal(failed.machine!.cloneError, 'remote: Repository not found.');
    const retried = await api('POST', `/api/workspaces/${uuidToBase62(bad)}/clone/retry`, token);
    assert.equal(retried.status, 200, retried.text);
    const pending = await agrees(bad, 'Retry');
    assert.equal(pending.machine!.cloneState, 'PENDING');
    assert.equal(pending.machine!.cloneError, null);
    const again = await api('POST', `/api/workspaces/${uuidToBase62(bad)}/clone/retry`, token);
    assert.equal(again.status, 409, `a second Retry finds no FAILED machine row: ${again.text}`);
  });

  await t.test('6. an N-1 replica\'s direct Workspace write is reconciled by the next probe', async () => {
    // (a) The legacy columns written alone, as an old replica's PATCH and clone report write them.
    await sql.query(`UPDATE workspace SET work_dir = $2, auto_init_git = false WHERE id = $1::uuid`, [created, `/srv/${RUN}/app-old`]);
    const drifted = await pair(created);
    assert.notDeepEqual(drifted.machine, drifted.legacy, 'the old replica left them disagreeing');
    const keptRow = drifted.machineId;
    await beat(bravo, { agentDirProbes: [probe(created, `/srv/${RUN}/app-old`)] });
    const healed = await agrees(created, 'N-1 column write, then an HTTPS probe');
    assert.equal(healed.machineId, keptRow, 'reconciled in place');
    assert.equal(healed.machine!.workDir, `/srv/${RUN}/app-old`);
    assert.equal(healed.machine!.autoInitGit, false);

    // (b) A rebind to another runner, written alone: the probe from the new runner moves the mirror.
    await sql.query(`UPDATE workspace SET runner_id = $2::uuid WHERE id = $1::uuid`, [created, charlie.runnerId]);
    await beat(charlie, { agentDirProbes: [probe(created, `/srv/${RUN}/app-old`)] });
    const rebound = await agrees(created, 'N-1 rebind, then an HTTPS probe');
    assert.equal(rebound.machine!.runnerId, charlie.runnerId);
    assert.equal(rebound.active, 1);
    assert.notEqual(rebound.machineId, keptRow);

    // (c) A workspace an old replica inserted, with no machine row at all, healed over the link.
    const bare = randomUUID();
    await sql.query(
      `INSERT INTO workspace (id, owner_id, name, runner_id, work_dir, auto_create_work_dir) VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5, true)`,
      [bare, ownerId, `bare-${RUN}`, alpha.runnerId, `/srv/${RUN}/bare`],
    );
    assert.equal((await pair(bare)).machine, null, 'no machine row yet');
    const dto = { agentDirProbes: [probe(bare, `/srv/${RUN}/bare`)] };
    const report = (runnerId: string) => writeLinkBeatReports(prisma, {
      runnerId, leaseOwner: null, dto: dto as never, reports: ['agentDirProbes'],
      digests: linkBeatDigests(dto as never, {}), storedFacts: {}, storedPlanUsage: null, now: new Date(),
    });
    assert.deepEqual((await report(bravo.runnerId)).machineDrift, [], 'another runner cannot request mirror repair');
    const written = await report(alpha.runnerId);
    assert.deepEqual(written.machineDrift, [bare], 'the link statement names the drifted workspace');
    await reconcileMachineDrift(prisma, written.machineDrift);
    const made = await agrees(bare, 'N-1 insert, then a link probe');
    assert.equal(made.position, 0);
    assert.equal(made.machine!.autoCreateWorkDir, true);
    assert.equal(made.machine!.workDirExists, true, 'the probe readings are carried over');
  });

  await t.test('7. a session with no workspace_machine_id is stamped at its claim with its runner\'s row, never the mirror', async () => {
    const lone = await register(`delta-${RUN}`);
    await beat(lone);
    const reply = await api('POST', '/api/sessions', token, {
      prompt: 'Claim me', engine: 'claude', assignedRunnerId: uuidToBase62(lone.runnerId), newWorkspace: { workDir: `/srv/${RUN}/claimed` },
    });
    assert.equal(reply.status, 201, reply.text);
    const sessionId = toUuid(reply.json.id);
    const workspaceId = toUuid(reply.json.workspaceId);
    const own = (await pair(workspaceId)).machineId!;
    // A mirror on another runner at a lower position (a second machine, as attach will make one), and the session as an
    // N-1 replica inserts it: without a machine.
    const mirrorRow = randomUUID();
    await sql.query(
      `INSERT INTO workspace_machine (id, workspace_id, runner_id, owner_id, position, work_dir) VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, -1, '/elsewhere')`,
      [mirrorRow, workspaceId, alpha.runnerId, ownerId],
    );
    assert.equal((await pair(workspaceId)).machineId, mirrorRow, 'the mirror is now another runner\'s row');
    await sql.query(`UPDATE session SET workspace_machine_id = NULL WHERE id = $1::uuid`, [sessionId]);
    const claim = await api('GET', '/api/runner/sessions/claim', lone.token);
    assert.equal(claim.status, 200, claim.text);
    assert.equal(toUuid(claim.json.sessionId), sessionId, claim.text.slice(0, 300));
    assert.equal(await sessionMachine(sessionId), own, 'stamped with the claiming runner\'s row');
  });

  await t.test('8. mirrorMachine ignores the scheduling mode; primaryAutoMachine never picks a MANUAL row', async () => {
    const workspaceId = randomUUID();
    await sql.query(`INSERT INTO workspace (id, owner_id, name) VALUES ($1::uuid, $2::uuid, $3)`, [workspaceId, ownerId, `pool-${RUN}`]);
    const row = async (runnerId: string, position: number, mode: 'AUTO' | 'MANUAL', deleted = false) => {
      const id = randomUUID();
      await sql.query(
        `INSERT INTO workspace_machine (id, workspace_id, runner_id, owner_id, position, scheduling_mode, work_dir, deleted_at)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::workspace_machine_scheduling_mode, '/pool', $7)`,
        [id, workspaceId, runnerId, ownerId, position, mode, deleted ? new Date() : null],
      );
      return id;
    };
    const manualFirst = await row(alpha.runnerId, 0, 'MANUAL');
    const autoGone = await row(bravo.runnerId, 1, 'AUTO', true);
    const autoSecond = await row(charlie.runnerId, 2, 'AUTO');
    assert.equal((await mirrorMachine(prisma, workspaceId))?.id, manualFirst, 'the mirror is the first row, MANUAL or not');
    const auto = await primaryAutoMachine(prisma, workspaceId);
    assert.equal(auto?.id, autoSecond, 'the first AUTO row, past a MANUAL one and a soft-deleted one');
    assert.notEqual(auto?.id, autoGone);
    await sql.query(`UPDATE workspace_machine SET scheduling_mode = 'MANUAL' WHERE id = $1::uuid`, [autoSecond]);
    assert.equal(await primaryAutoMachine(prisma, workspaceId), null, 'no AUTO machine: the automatic feature waits');
    assert.equal((await mirrorMachine(prisma, workspaceId))?.id, manualFirst);
  });
  await t.test('owner machine routes serialize membership, apply the rollout gate and mirror public-ID reorder', async () => {
    const made = await api('POST', '/api/workspaces', token, {
      source: 'MACHINE', name: 'Owner pool', runnerId: uuidToBase62(alpha.runnerId), workDir: '/app',
    });
    assert.equal(made.status, 201, made.text);
    const id = made.json.id;
    const route = `/api/workspaces/${id}/machines`;
    const send = (method: string, suffix: string, body?: object) => api(method, route + suffix, token, body);
    const attach = { runnerId: uuidToBase62(bravo.runnerId) };
    const refusal = async (response: ReturnType<typeof send>, code: string) => {
      const r = await response;
      assert.equal(r.status, 409, r.text);
      assert.equal(r.json.code, code, r.text);
    };
    await refusal(send('POST', '', attach), 'WORKSPACE_SINGLE_MACHINE');
    await prisma.workspace.update({ where: { id: toUuid(id) }, data: {
      source: 'GITHUB', githubRepoId: 42n, repoUrl: 'https://github.com/example/pool.git',
    } });
    const listed = await send('GET', '');
    assert.equal(listed.status, 200, listed.text);
    const first = listed.json[0].id;
    await refusal(send('POST', '', { runnerId: uuidToBase62(alpha.runnerId) }), 'MACHINE_ALREADY_ATTACHED');
    await refusal(send('DELETE', '/' + first), 'CANNOT_DETACH_LAST_MACHINE');
    await refusal(send('POST', '', attach), 'MULTI_MACHINE_ATTACH_DISABLED');
    await refusal(send('POST', '/reorder', { machineIds: [first] }), 'MULTI_MACHINE_ATTACH_DISABLED');

    const enabled = await startApiserver(url, secret, { ORBIT_MULTI_MACHINE_ATTACH: 'true' });
    t.after(() => enabled.stop());
    const request = (method: string, suffix: string, body?: object) => call(enabled, method, route + suffix, token, body);
    for (const workDir of ['/outside', `/srv/${RUN}/../outside`, `/srv/${RUN}-other/app`]) {
      assert.equal((await request('POST', '', { ...attach, workDir })).status, 400);
    }
    const duplicates = await Promise.all([1, 2].map(() => request('POST', '', { ...attach, workDir: `/srv/${RUN}/existing` })));
    assert.deepEqual(duplicates.map(r => r.status).sort(), [201, 409]);
    const second = duplicates.find(r => r.status === 201)!.json.id;
    assert.equal(duplicates.find(r => r.status === 409)!.json.code, 'MACHINE_ALREADY_ATTACHED');
    const reordered = await request('POST', '/reorder', { machineIds: [second, first] });
    assert.equal(reordered.status, 201, reordered.text);
    assert.equal((await agrees(toUuid(id), 'public-ID reorder')).legacy.runnerId, bravo.runnerId);
    const patched = await request('PATCH', '/' + second, { schedulingMode: 'MANUAL', env: { REGION: 'test' } });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(patched.json.schedulingMode, 'MANUAL');
    for (const path of ['/api/workspaces', '/api/workspaces/' + id]) {
      const res = await call(enabled, 'GET', path, token);
      assert.equal(res.status, 200, res.text);
      const workspace = Array.isArray(res.json) ? res.json.find(w => w.id === id) : res.json;
      assert.equal(workspace.source, 'GITHUB');
      assert.deepEqual(workspace.machines.map((m: { id: string }) => m.id), [second, first]);
    }
    await prisma.workspaceMachine.update({ where: { id: toUuid(first) }, data: { cloneState: 'FAILED', cloneError: 'failure' } });
    const retry = await request('POST', '/' + first + '/clone/retry');
    assert.equal(retry.status, 201, retry.text);
    assert.equal(retry.json.cloneState, 'PENDING');
    const removals = await Promise.all([first, second].map(m => request('DELETE', '/' + m)));
    assert.deepEqual(removals.map(r => r.status).sort(), [200, 409]);
    assert.equal(removals.find(r => r.status === 409)!.json.code, 'CANNOT_DETACH_LAST_MACHINE');
    assert.equal((await agrees(toUuid(id), 'concurrent detach')).active, 1);
  });

});
