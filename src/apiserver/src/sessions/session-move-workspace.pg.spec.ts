/**
 * Moving a session to another workspace — `GET /sessions/:id/move-targets` and the cross-workspace
 * half of `POST /sessions/:id/move` (docs/session-folders-move-design.md §5.2, §5.4) — over real
 * HTTP, the real SessionsController behind main.ts's pipe, interceptors and filters, against a real,
 * fully migrated PostgreSQL; and the runner's `worktrees-removable` for a checkout whose session has
 * moved to another runner. Held to:
 *
 *   (1) the panel: the folders of the session's workspace with their counts, every other live
 *       workspace of the owner with whether the session can move there and why not, how the
 *       conversation comes along, and what the confirmation says about the code left behind;
 *   (2) a move on the same runner writes every §5.4 column — workspace, folder, the runner, the
 *       branch kept, the old checkout's columns cleared, the account the session actually ran on
 *       written onto it — touches nothing else, and announces the session and both workspaces;
 *   (3) a move to another runner clears the account columns, and the checkout the old runner still
 *       has is reported removable while the new runner's is kept;
 *   (4) the branch is generated or dropped only where the two workspaces' worktree settings differ;
 *   (5) Codex moves within its runner, on the account it ran on; a runner that cannot run Codex, and
 *       any other runner, is refused;
 *   (6) every §5.2 rule about the session itself: the panel's reason is the move's 409, and a refusal
 *       writes and announces nothing; an idle session is released by the move itself, which waits for it; a
 *       spawned child session moves;
 *   (7) every §5.2 rule about the target workspace, the same way; an offline runner is no refusal;
 *   (8) the rules are asked again under the locks: a session that wakes up, or a workspace that is
 *       disabled, while the move waits for its lock is refused for the reason true when it gets it.
 *   (9) a project's coordinator moves, and the same transaction moves its project's coordination
 *       workspace; the panel names the project and where a new coordinator could open instead; a
 *       refused move writes neither; a coordinator the project has since replaced moves alone.
 *  (10) a move that hands the conversation over clears the runtime session id and sets the
 *       seed-from-record flag to where the session came from, which a later move keeps until it is
 *       taken; the claim and a restarted runner's reclaim hand it on, and the runner's
 *       `session_handoff` event clears it and stores the conversation the handoff went into.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/sessions/session-move-workspace.pg.spec.ts
 *
 * Not destructive: every row belongs to an owner this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { test } from 'node:test';

import { type INestApplication, Module, ValidationPipe } from '@nestjs/common';
import { HttpAdapterHost, NestFactory, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient, RunnerStatus, SessionDispatchOrigin } from '@prisma/client';
import { SESSION_MACHINE_MOVE_V1, sessionMoveHeartbeat } from './session-machine-move';
import { AgentProvider, MAIN_CHECKOUT_GIT_CAPABILITY, RunEventType, RunStatus, SESSION_RELEASE_V1, SessionEndReason } from '@orbit/shared';
import { uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { endStreams } from '../common/graceful-stop';
import { publicIdHeaders } from '../common/public-id-headers';
import { PublicIdExceptionFilter } from '../common/public-id.filter';
import { PublicIdInterceptor } from '../common/public-id.interceptor';
import { TransientDbConflictFilter } from '../common/transient-db-conflict.filter';
import { WorkspaceAliasInterceptor } from '../common/workspace-alias.interceptor';
import { lockSandboxAccount } from '../managed-runners/managed-sandbox-capacity';
import { previewMountsFor } from '../managed-runners/preview-mounts';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import { QueueService } from '../queue/queue.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { RealtimeService } from '../realtime/realtime.service';
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { SessionTagsService } from '../session-tags/session-tags.service';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { fixtureFacts } from '../test-support/session-word';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

// What main.ts installs before the app serves anything: a session row carries BIGINT columns.
(BigInt.prototype as unknown as { toJSON: () => string }).toJSON = function toJSON(this: bigint) {
  return this.toString();
};

type Json = Record<string, any>;
type Answer = { status: number; text: string; json: Json };

/** One request on a connection of its own (agent: false), so no answer rides a pooled socket. */
function send(
  base: string,
  method: string,
  path: string,
  options: { as?: 'owner' | 'other'; body?: unknown } = {},
): Promise<Answer> {
  const payload = options.body === undefined ? undefined : Buffer.from(JSON.stringify(options.body));
  const headers: Record<string, string> = {};
  if (options.as) headers.authorization = `Bearer ${options.as}`;
  if (payload) {
    headers['content-type'] = 'application/json';
    headers['content-length'] = String(payload.length);
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest(`${base}${path}`, { method, agent: false, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: Json = {};
        try { json = JSON.parse(text) as Json; } catch { /* an empty body */ }
        resolve({ status: res.statusCode ?? 0, text, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** The columns that described the checkout in the workspace a session left (§5.4). */
const OLD_CHECKOUT = [
  'base_sha',
  'changed_files',
  'isolation_status',
  'merge_status',
  'merge_error',
  'merge_recovery',
  'merge_recovery_action',
  'merge_requested_at',
  'merge_operation_id',
  'merge_operation_owner',
  'merged_at',
  'merged_source_sha',
  'branch_merged',
  'worktree_branch',
  'worktree_dirty',
  'merge_target',
];

/** What a move leaves exactly as it was: the conversation, its runtime and its record. */
const UNTOUCHED = [
  'title', 'prompt', 'provider', 'provider_builtin', 'status', 'end_reason', 'runtime_session_id',
  'num_turns', 'model', 'effort', 'permission_mode', 'pinned_at', 'completed_at', 'task_id',
  'parent_session_id', 'commit_status',
];

test('moving a session to another workspace: the panel, the move, its refusals and the old checkout', {
  skip: !URL, concurrency: 1, timeout: 480_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const server: PrismaClient = prismaClientFor(url);
  let app: INestApplication | undefined;
  t.after(async () => {
    await app?.close().catch(() => undefined);
    await server.$disconnect().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  const prisma = server as unknown as PrismaService;
  const pub = uuidToBase62;

  // ── the world ──────────────────────────────────────────────────────────────────────────────
  const ownerId = randomUUID();
  const otherId = randomUUID();
  for (const [id, name] of [[ownerId, 'owner'], [otherId, 'other']] as const) {
    await db.user.create({
      data: { id, email: `${name}-${RUN}-${id}@session-move.invalid`, name, passwordHash: 'x' },
    });
  }

  // The Claude account the sessions' own workspace runs them on, one the runner added.
  const SLOT = 'a1b2c3d4';
  const engines = (codexInstalled: boolean) => [
    {
      engine: 'claude', installed: true, auth: 'yes',
      accounts: [
        { id: 'default', home: '/home/orbit/.claude', auth: 'yes' },
        { id: SLOT, home: `/home/orbit/.orbit/claude/${SLOT}`, auth: 'yes' },
      ],
    },
    {
      engine: 'codex', installed: codexInstalled, auth: codexInstalled ? 'yes' : 'unknown',
      accounts: [{ id: 'default', home: '/home/orbit/.codex', auth: 'yes' }],
    },
  ];
  const MOVE = 'session-move/v1';
  const HANDOFF = 'session-handoff/v1';
  const runners = {
    wikova: randomUUID(), // the sessions' own: takes moves and handoffs, runs Claude and Codex
    macMini: randomUUID(), // another that takes moves, with no Codex installed
    oldBox: randomUUID(), // one too old to take a move, which reports Claude alone
    sleepy: randomUUID(), // takes moves and handoffs, runs both, and has not been heard from in an hour
    theirs: randomUUID(), // another owner's
  };
  const machines: Array<[string, string, string, Record<string, unknown>]> = [
    [runners.wikova, 'wikova', ownerId, { capabilities: ['session-codex-steer-v1', MOVE, HANDOFF], engines: engines(true) }],
    [runners.macMini, 'mac-mini', ownerId, { capabilities: [MOVE], engines: engines(false) }],
    [runners.oldBox, 'old-box', ownerId, { capabilities: [], engines: engines(true).slice(0, 1) }],
    [runners.sleepy, 'sleepy', ownerId, {
      capabilities: [MOVE, HANDOFF], engines: engines(true), lastHeartbeatAt: new Date(Date.now() - 3_600_000),
    }],
    [runners.theirs, 'theirs', otherId, { capabilities: [MOVE], engines: engines(true) }],
  ];
  for (const [id, label, owner, extra] of machines) {
    await db.runner.create({
      data: {
        id, ownerId: owner, name: `${label}-${RUN}`, displayName: label, tokenHash: `session-move-${id}`,
        status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date(), capabilitiesReportedAt: new Date(),
        ...extra,
      } as never,
    });
  }

  const ws = {
    home: randomUUID(), // the sessions' own: wikova, isolated, its Claude sessions on SLOT
    sibling: randomUUID(), // wikova, isolated
    notes: randomUUID(), // wikova, not isolated
    site: randomUUID(), // mac-mini
    old: randomUUID(), // old-box
    nap: randomUUID(), // sleepy
    off: randomUUID(), // wikova, disabled
    bare: randomUUID(), // on no runner
    gone: randomUUID(), // wikova, deleted
    theirs: randomUUID(), // another owner's
  };
  const places: Array<[string, string, string | null, Record<string, unknown>]> = [
    [ws.home, 'home', runners.wikova, { enableWorktree: true, claudeAccount: SLOT }],
    [ws.sibling, 'sibling', runners.wikova, { enableWorktree: true }],
    [ws.notes, 'notes', runners.wikova, { enableWorktree: false }],
    [ws.site, 'site', runners.macMini, { enableWorktree: true }],
    [ws.old, 'old', runners.oldBox, { enableWorktree: true }],
    [ws.nap, 'nap', runners.sleepy, { enableWorktree: true }],
    [ws.off, 'off', runners.wikova, { enableWorktree: true, enabled: false }],
    [ws.bare, 'bare', null, {}],
    [ws.gone, 'gone', runners.wikova, { deletedAt: new Date() }],
  ];
  let position = 0;
  for (const [id, label, runnerId, extra] of places) {
    await db.workspace.create({
      data: {
        id, ownerId, runnerId, name: `${label} ${RUN}`, workDir: `/srv/${label}`, enabled: true,
        position: position++, ...extra,
      } as never,
    });
    if (runnerId && !extra.deletedAt) {
      await db.workspaceMachine.create({ data: { workspaceId: id, ownerId, runnerId, workDir: `/srv/${label}` } });
    }
  }
  await db.workspace.create({
    data: { id: ws.theirs, ownerId: otherId, runnerId: runners.theirs, name: `theirs ${RUN}`, enabled: true },
  });

  // The lower-position manual machine is the legacy mirror, but it is not the move target.
  await db.workspaceMachine.updateMany({ where: { workspaceId: ws.sibling }, data: { position: 1 } });
  await db.workspaceMachine.create({
    data: { workspaceId: ws.sibling, ownerId, runnerId: runners.oldBox, schedulingMode: 'MANUAL', workDir: '/manual/sibling' },
  });
  await db.workspace.update({ where: { id: ws.sibling }, data: { runnerId: runners.oldBox, workDir: '/manual/sibling' } });
  const siblingMachine = await db.workspaceMachine.findFirstOrThrow({
    where: { workspaceId: ws.sibling, runnerId: runners.wikova },
  });

  async function folder(workspaceId: string, name: string, owner = ownerId): Promise<string> {
    const id = randomUUID();
    await db.sessionFolder.create({ data: { id, ownerId: owner, workspaceId, name } });
    return id;
  }
  const here = await folder(ws.home, 'Here');
  const bugs = await folder(ws.sibling, 'Bugs');
  const infra = await folder(ws.sibling, 'Infra');
  const elsewhere = await folder(ws.theirs, 'Elsewhere', otherId);

  /**
   * A session written straight into the table: by default an ended Claude conversation in `home`
   * on wikova, with what its runner reported about the checkout it ran in — every column a move
   * clears is set, so that clearing it is visible.
   */
  async function conversation(title: string, extra: Record<string, unknown> = {}): Promise<string> {
    const id = randomUUID();
    const branch = `orbit/${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${RUN}`;
    await db.session.create({
      data: {
        id, ownerId, creatorId: ownerId, workspaceId: ws.home, assignedRunnerId: runners.wikova,
        title, prompt: title, provider: 'claude', providerBuiltin: true,
        turnState: null, endReason: 'ended', startedAt: new Date(Date.now() - 600_000),
        finishedAt: new Date(), numTurns: 3, runtimeSessionId: randomUUID(),
        model: 'claude-opus-5', effort: 'high', permissionMode: 'acceptEdits',
        dispatchOrigin: SessionDispatchOrigin.USER,
        branch, baseSha: 'b'.repeat(40), isolationStatus: 'worktree',
        changedFiles: [
          { path: 'src/a.ts', additions: 3, deletions: 1, status: 'M' },
          { path: 'src/b.ts', additions: 10, deletions: 0, status: 'A' },
          { path: 'README.md', additions: 1, deletions: 1, status: 'M' },
        ],
        branchMerged: false, worktreeBranch: branch, worktreeDirty: false,
        mergeTargets: ['develop', 'main'],
        mergeStatus: 'conflict', mergeError: 'CONFLICT (content): Merge conflict in src/a.ts',
        mergeRequestedAt: new Date(), mergeOperationId: randomUUID(), mergeRecoveryAction: 'preview',
        ...fixtureFacts(extra),
      } as never,
    });
    return id;
  }
  const row = async (id: string): Promise<Json> =>
    (await sql.query('SELECT * FROM session WHERE id = $1::uuid', [id])).rows[0];

  /** A sandbox whose preview wants the files of `sessionId` (managed-runners/kept-mount.ts), and what it remembers of it. */
  const keeping = async (sessionId: string): Promise<string> => (await db.managedSandbox.create({
    data: {
      accountId: ownerId, runsForSessionId: sessionId, deploymentId: `move-${RUN}`, imageRef: 'debian:13', cpu: 500, memoryMiB: 1024, diskGiB: 8, pvcName: `sandbox-${randomUUID()}`,
      state: 'STOPPED', keptMountSessionId: sessionId, keptMountId: 'a'.repeat(32), keptMountState: 'WAITING', keptMountSince: new Date(),
    },
  })).id;
  const kept = async (sandboxId: string) => {
    const s = await db.managedSandbox.findUniqueOrThrow({ where: { id: sandboxId } });
    return [s.keptMountSessionId, s.keptMountId, s.keptMountState, s.keptMountSince, s.keptMountReason];
  };
  const FORGOTTEN = [null, null, null, null, null];

  /** What the service announced, oldest first. The hub itself is stream-for-user.spec's subject. */
  const published: string[] = [];
  const announced = (): string[] => published.splice(0);
  const realtime = {
    notifyRunnerWake: () => undefined,
    publish: () => undefined,
    forgetSessionOwner: (id: string) => { published.push(`forget ${id}`); },
    publishSessionUpdated: (id: string) => { published.push(`session_updated ${id}`); },
    publishWorkspaceChanged: (sessionId: string, workspaceId: string, affectsTaskRows: boolean) => {
      published.push(`workspace_changed ${sessionId} ${workspaceId} ${affectsTaskRows}`);
    },
    // An idle session's move releases it first (SessionsService.releaseForMove): the end's own announcements.
    publishQueuedTurnsChanged: () => undefined,
    notifyInbox: () => undefined,
    requestCancel: (runnerId: string, sessionId: string) => { published.push(`cancel ${runnerId} ${sessionId}`); },
  } as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined };

  // ── the app: the real controller, main.ts's middleware, pipe, interceptors and filters ───────
  const sessions = new SessionsService(prisma, queue as never, realtime);
  @Module({
    controllers: [SessionsController],
    providers: [
      { provide: SessionsService, useValue: sessions },
      // SessionsController's other dependencies: the routes used here touch none of them.
      { provide: PrismaService, useValue: {} },
      { provide: RealtimeService, useValue: {} },
      { provide: SessionTagsService, useValue: {} },
      { provide: MergeReceiptService, useValue: {} },
      { provide: AutoRetryService, useValue: {} },
      JwtAuthGuard,
      Reflector,
      // `Bearer other` is the second account; any other bearer is the owner.
      { provide: JwtService, useValue: { verifyAsync: async (token: string) => ({ sub: token === 'other' ? otherId : ownerId }) } },
    ],
  })
  class SessionMoveHarness {}

  app = await NestFactory.create(SessionMoveHarness, { logger: ['error'], abortOnError: false });
  app.use(publicIdHeaders);
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }));
  app.useGlobalInterceptors(new WorkspaceAliasInterceptor(), new PublicIdInterceptor());
  const httpAdapter = app.get(HttpAdapterHost).httpAdapter;
  app.useGlobalFilters(new TransientDbConflictFilter(new PublicIdExceptionFilter(httpAdapter), httpAdapter));
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();
  const owner = (method: string, p: string, body?: unknown) => send(base, method, `/api${p}`, { as: 'owner', body });
  const other = (method: string, p: string, body?: unknown) => send(base, method, `/api${p}`, { as: 'other', body });
  const move = (sessionId: string, body: unknown) => owner('POST', `/sessions/${pub(sessionId)}/move`, body);
  const targetsOf = (sessionId: string) => owner('GET', `/sessions/${pub(sessionId)}/move-targets`);

  // The runner's own door, called as RunnerAuthGuard would hand it the asking runner.
  const runnerApi = new RunnerApiController(
    prisma, queue as never, realtime, {} as never, {} as never, {} as never,
  );
  const removable = async (runnerId: string, ids: string[]): Promise<string[]> =>
    (await runnerApi.worktreesRemovable({ id: runnerId }, { ids })).removable;

  /** A move the rules refuse: the panel says why, the move answers 409 with the same words, and
   *  nothing is written or announced. */
  async function refused(id: string, to: string, reason: string, panel: 'session' | 'target' = 'session') {
    const before = await row(id);
    const shown = await targetsOf(id);
    assert.equal(shown.status, 200, shown.text);
    if (panel === 'session') {
      assert.equal(shown.json.reason, reason, `the panel's reason for ${before.title}`);
      assert.equal(shown.json.needsEnd, false);
    } else {
      const target = (shown.json.targets as Json[]).find((w) => w.workspaceId === pub(to));
      assert.equal(target?.reason, reason, `the panel's reason for ${before.title} → ${to}`);
    }
    const answer = await move(id, { workspaceId: pub(to) });
    assert.equal(answer.status, 409, `${before.title}: ${answer.text}`);
    assert.equal(answer.json.message, reason, `the move's reason for ${before.title}`);
    assert.deepEqual(await row(id), before, `${before.title}: a refused move wrote to the session`);
    assert.deepEqual(announced(), [], `${before.title}: a refused move announced something`);
  }

  await t.test('(1) the panel: folders, every other workspace and why not, and what stays behind', async () => {
    const panel = await conversation('Panel', { folderId: here });
    await conversation('Trashed in here', { folderId: here, deletedAt: new Date() });
    await conversation('Completed in here', { folderId: here, completedAt: new Date() });
    // Sibling's: two open, one completed and one in Trash; its newest session ran on Codex, which is its badge.
    await conversation('Filed', { workspaceId: ws.sibling, folderId: bugs });
    await conversation('Trashed in bugs', { workspaceId: ws.sibling, folderId: bugs, deletedAt: new Date() });
    await conversation('Completed in bugs', { workspaceId: ws.sibling, folderId: bugs, completedAt: new Date() });
    await conversation('Filed on Codex', { workspaceId: ws.sibling, folderId: bugs, provider: 'codex' });

    const shown = await targetsOf(panel);
    assert.equal(shown.status, 200, shown.text);
    const { targets, folders, ...rest } = shown.json;
    assert.deepEqual(
      {
        workspaceId: rest.workspaceId, folderId: rest.folderId, reason: rest.reason, needsEnd: rest.needsEnd,
        branch: rest.branch, changedFiles: rest.changedFiles, unmergedFiles: rest.unmergedFiles,
        mergeTarget: rest.mergeTarget, coordinates: rest.coordinates,
      },
      {
        workspaceId: pub(ws.home), folderId: pub(here), reason: null, needsEnd: false,
        branch: (await row(panel)).branch, changedFiles: 3, unmergedFiles: 3, mergeTarget: 'main',
        coordinates: null,
      },
    );
    // (PublicIdInterceptor answers every `id` with a `publicId` beside it, which is not this spec's.)
    const folderView = (list: Json[]) => list.map((f) => ({ id: f.id, name: f.name, sessionCount: f.sessionCount }));
    assert.deepEqual(folderView(folders), [{ id: pub(here), name: 'Here', sessionCount: 1 }]);
    const pick = (w: Json) => ({
      workspaceId: w.workspaceId, name: w.name, provider: w.provider, runnerId: w.runnerId,
      runnerName: w.runnerName, runnerOnline: w.runnerOnline, workDir: w.workDir, reason: w.reason,
      conversation: w.conversation, folders: folderView(w.folders), startsCoordinator: w.startsCoordinator,
    });
    const target = (
      id: string, label: string, runnerId: string | null, runnerName: string | null,
      extra: Partial<Json> = {},
    ) => ({
      workspaceId: pub(id), name: `${label} ${RUN}`, provider: 'claude', runnerId: runnerId && pub(runnerId),
      runnerName, runnerOnline: runnerId != null, workDir: `/srv/${label}`, reason: null,
      conversation: runnerId === runners.wikova ? 'continues' : 'rebuilt', folders: [], startsCoordinator: false,
      ...extra,
    });
    // In the sidebar's order; deleted workspaces, another owner's and the session's own are not offered.
    assert.deepEqual((targets as Json[]).map(pick), [
      target(ws.sibling, 'sibling', runners.wikova, 'wikova', {
        provider: 'codex',
        folders: [{ id: pub(bugs), name: 'Bugs', sessionCount: 2 }, { id: pub(infra), name: 'Infra', sessionCount: 0 }],
      }),
      target(ws.notes, 'notes', runners.wikova, 'wikova'),
      target(ws.site, 'site', runners.macMini, 'mac-mini'),
      target(ws.old, 'old', runners.oldBox, 'old-box', { reason: 'Update old-box to move sessions here' }),
      target(ws.nap, 'nap', runners.sleepy, 'sleepy', { runnerOnline: false }),
      target(ws.off, 'off', runners.wikova, 'wikova', { reason: 'This workspace is disabled.' }),
      target(ws.bare, 'bare', null, null, { workDir: null, reason: 'This workspace has no runner.' }),
    ]);

    // What the confirmation says about the code: merged work, and a merge target chosen for it.
    const merged = await conversation('Merged', { branchMerged: true, mergeTarget: 'release' });
    const mergedPanel = (await targetsOf(merged)).json;
    assert.deepEqual(
      [mergedPanel.changedFiles, mergedPanel.unmergedFiles, mergedPanel.mergeTarget],
      [3, 0, 'release'],
    );
    // A session that ran in the shared directory has no branch to leave its changes on.
    const shared = await conversation('Shared', {
      workspaceId: ws.notes, branch: null, isolationStatus: null, worktreeBranch: null, changedFiles: null,
    });
    const sharedPanel = (await targetsOf(shared)).json;
    assert.deepEqual(
      [sharedPanel.branch, sharedPanel.changedFiles, sharedPanel.unmergedFiles, sharedPanel.mergeTarget],
      [null, 0, 0, null],
    );

    // Nobody else's to look at.
    assert.equal((await other('GET', `/sessions/${pub(panel)}/move-targets`)).status, 404);
    assert.equal((await targetsOf(randomUUID())).status, 404);
    assert.deepEqual(announced(), []);
  });

  await t.test('(2) on the same runner: every §5.4 column, nothing else, and both workspaces announced', async () => {
    const id = await conversation('Same runner', { folderId: here, mergeTarget: 'develop' });
    const before = await row(id);
    for (const column of OLD_CHECKOUT.filter((c) => !['merge_recovery', 'merge_operation_owner', 'merged_at', 'merged_source_sha'].includes(c))) {
      assert.notEqual(before[column], null, `the fixture should set ${column}`);
    }
    assert.equal(before.claude_account, null, 'the fixture session follows its workspace');

    const moved = await move(id, { workspaceId: pub(ws.sibling), folderId: pub(bugs) });
    assert.equal(moved.status, 201, moved.text);
    assert.deepEqual(
      { id: moved.json.id, workspaceId: moved.json.workspaceId, folderId: moved.json.folderId },
      { id: pub(id), workspaceId: pub(ws.sibling), folderId: pub(bugs) },
    );

    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.folder_id, bugs);
    assert.equal(after.workspace_machine_id, siblingMachine.id);
    assert.equal(after.assigned_runner_id, runners.wikova, "the target workspace's runner");
    assert.equal(after.branch, before.branch, 'both workspaces isolate: the branch keeps its name');
    for (const column of OLD_CHECKOUT) assert.equal(after[column], null, `${column} still describes the old checkout`);
    assert.deepEqual(after.merge_targets, []);
    // It ran on its workspace's account; on the same machine it stays there rather than follow the
    // new workspace (which names none, i.e. Default).
    assert.equal(after.claude_account, SLOT);
    assert.equal(after.claude_account_pinned, false);
    assert.equal(after.codex_account, null);
    for (const column of UNTOUCHED) assert.deepEqual(after[column], before[column], `${column} changed`);

    assert.deepEqual(announced(), [
      `forget ${id}`,
      `session_updated ${id}`,
      `workspace_changed ${id} ${ws.home} false`,
      `workspace_changed ${id} ${ws.sibling} false`,
    ]);
    // It is where the panel now starts from.
    const panel = (await targetsOf(id)).json;
    assert.equal(panel.workspaceId, pub(ws.sibling));
    assert.equal(panel.folderId, pub(bugs));
    assert.ok((panel.targets as Json[]).some((w) => w.workspaceId === pub(ws.home)), 'the old workspace is a target now');
  });

  await t.test('(3) to another runner: accounts cleared, and the old runner may reclaim its checkout', async () => {
    const id = await conversation('Other runner', {
      folderId: here, claudeAccount: SLOT, claudeAccountPinned: true, codexAccount: 'default', codexAccountPinned: true,
    });
    const before = await row(id);
    const [sandbox, bystander] = [await keeping(id), await keeping(await conversation('Stays'))];
    // Its own runner keeps its checkout: the session is still wikova's.
    assert.deepEqual(await removable(runners.wikova, [id]), []);

    const moved = await move(id, { workspaceId: pub(ws.site) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.site);
    assert.equal(after.folder_id, null, 'no folder named: none');
    assert.equal(after.assigned_runner_id, runners.macMini);
    assert.deepEqual(await kept(sandbox), FORGOTTEN, "its preview's files are not here any more");
    assert.equal((await kept(bystander))[2], 'WAITING', "another session's are where they were");
    assert.equal(after.branch, before.branch);
    for (const column of OLD_CHECKOUT) assert.equal(after[column], null, `${column} still describes the old checkout`);
    // An account id names a slot on one machine: cleared, to follow the new workspace.
    assert.deepEqual(
      [after.claude_account, after.claude_account_pinned, after.codex_account, after.codex_account_pinned],
      [null, false, null, false],
    );
    for (const column of UNTOUCHED) assert.deepEqual(after[column], before[column], `${column} changed`);
    assert.equal(after.seed_from_record, null, 'a Claude conversation is rebuilt on the new runner, never handed over');
    assert.deepEqual(announced(), [
      `forget ${id}`,
      `session_updated ${id}`,
      `workspace_changed ${id} ${ws.home} false`,
      `workspace_changed ${id} ${ws.site} false`,
    ]);

    // The checkout wikova still holds is leftover now; the one mac-mini makes is the session's.
    const open = await conversation('Still on wikova');
    assert.deepEqual(await removable(runners.wikova, [id, open, 'not-a-uuid']), [id, 'not-a-uuid']);
    assert.deepEqual(await removable(runners.macMini, [id]), []);
    // Ended and Completed is leftover wherever it is, as it always was.
    await sql.query('UPDATE session SET completed_at = now() WHERE id = $1::uuid', [id]);
    assert.deepEqual(await removable(runners.macMini, [id]), [id]);
  });

  await t.test('(4) the branch changes only where the two worktree settings differ', async () => {
    const isolated = await conversation('Into shared');
    const out = await move(isolated, { workspaceId: pub(ws.notes) });
    assert.equal(out.status, 201, out.text);
    assert.equal((await row(isolated)).branch, null, 'a workspace that does not isolate runs it with no branch');

    const plain = await conversation('Out of shared', {
      workspaceId: ws.notes, branch: null, isolationStatus: null, worktreeBranch: null, changedFiles: null,
    });
    const into = await move(plain, { workspaceId: pub(ws.sibling) });
    assert.equal(into.status, 201, into.text);
    assert.match((await row(plain)).branch, /^orbit\/out-of-shared-[0-9a-f]{6}$/, 'one that isolates gives it a branch');
    announced();
  });

  await t.test('(5) Codex: within its runner, on the account it ran on; to another runner, by handoff', async () => {
    const codex = await conversation('Codex', { provider: 'codex', runtimeSessionId: `thread-${RUN}` });
    const shown = await targetsOf(codex);
    assert.equal(shown.status, 200, shown.text);
    assert.equal(shown.json.reason, null);
    const reasons = Object.fromEntries((shown.json.targets as Json[]).map((w) => [w.workspaceId, w.reason]));
    assert.equal(reasons[pub(ws.sibling)], null);
    assert.equal(reasons[pub(ws.site)], "mac-mini can't run Codex");
    // old-box reports no Codex at all — too old to say — so what stops it is that it takes no move.
    assert.equal(reasons[pub(ws.old)], 'Update old-box to move sessions here');
    // sleepy seeds a new thread from Orbit's record: the conversation is handed over there (test 10).
    assert.equal(reasons[pub(ws.nap)], null);
    const conversations = Object.fromEntries((shown.json.targets as Json[]).map((w) => [w.workspaceId, w.conversation]));
    assert.equal(conversations[pub(ws.sibling)], 'continues');
    assert.equal(conversations[pub(ws.nap)], 'handedOver');

    await refused(codex, ws.site, "mac-mini can't run Codex", 'target');
    await refused(codex, ws.old, 'Update old-box to move sessions here', 'target');
    const moved = await move(codex, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(codex);
    assert.equal(after.assigned_runner_id, runners.wikova);
    assert.equal(after.codex_account, 'default', "the account its thread lives in, the runner's own");
    assert.equal(after.runtime_session_id, `thread-${RUN}`);
    assert.equal(after.seed_from_record, null, 'on its own runner the thread continues: nothing is handed over');
    announced();
  });

  await t.test('(5b) PI: its session file continues on its own runner; another runner has to take the handoff', async () => {
    const pi = await conversation('PI', { provider: 'pi', providerBuiltin: true, runtimeSessionId: `pi-${RUN}` });
    const shown = await targetsOf(pi);
    assert.equal(shown.status, 200, shown.text);
    assert.equal(shown.json.reason, null);
    const reasons = Object.fromEntries((shown.json.targets as Json[]).map((w) => [w.workspaceId, w.reason]));
    assert.equal(reasons[pub(ws.sibling)], null, 'a workspace on the same runner is offered');
    assert.equal(reasons[pub(ws.site)], 'Update mac-mini to move sessions here', 'mac-mini reads no seed');

    await refused(pi, ws.site, 'Update mac-mini to move sessions here', 'target');
    const moved = await move(pi, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(pi);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.assigned_runner_id, runners.wikova);
    assert.equal(after.runtime_session_id, `pi-${RUN}`, 'the same session file goes on');
    assert.equal(after.seed_from_record, null, 'on its own runner nothing is handed over');
    announced();
  });

  await t.test('Kimi starts from the record even in another workspace on the same runner', async () => {
    const id = await conversation('Kimi', { provider: 'kimi', providerBuiltin: true });
    const before = await row(id);
    const there = ((await targetsOf(id)).json.targets as Json[]).find((w) => w.workspaceId === pub(ws.sibling));
    assert.equal(there?.conversation, 'handedOver', 'the panel does not say the conversation carries over as it is');
    const moved = await move(id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.runtime_session_id, null);
    assert.deepEqual(after.seed_from_record, { workspace: `home ${RUN}`, branch: before.branch });
    announced();
  });

  await t.test('Grok starts from the record even in another workspace on the same runner', async () => {
    const id = await conversation('Grok', { provider: 'grok', providerBuiltin: true });
    const before = await row(id);
    const moved = await move(id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.runtime_session_id, null);
    assert.deepEqual(after.seed_from_record, { workspace: `home ${RUN}`, branch: before.branch });
    announced();
  });

  await t.test('Antigravity starts from the record even in another workspace on the same runner', async () => {
    const id = await conversation('Antigravity', { provider: 'antigravity', providerBuiltin: true });
    const before = await row(id);
    const moved = await move(id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.runtime_session_id, null);
    assert.deepEqual(after.seed_from_record, { workspace: `home ${RUN}`, branch: before.branch });
    announced();
  });

  await t.test('DeepSeek Harness starts from the record even in another workspace on the same runner', async () => {
    const id = await conversation('DeepSeek Harness', { provider: 'dsh', providerBuiltin: true });
    const before = await row(id);
    const moved = await move(id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.runtime_session_id, null);
    assert.deepEqual(after.seed_from_record, { workspace: `home ${RUN}`, branch: before.branch });
    announced();
  });

  await t.test('Cursor CLI starts from the record even in another workspace on the same runner', async () => {
    const id = await conversation('Cursor CLI', { provider: 'cursor', providerBuiltin: true });
    const before = await row(id);
    const moved = await move(id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.runtime_session_id, null);
    assert.deepEqual(after.seed_from_record, { workspace: `home ${RUN}`, branch: before.branch });
    announced();
  });

  await t.test('OpenCode starts from the record even in another workspace on the same runner', async () => {
    const id = await conversation('OpenCode', { provider: 'opencode' });
    const before = await row(id);
    const moved = await move(id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    const after = await row(id);
    assert.equal(after.workspace_id, ws.sibling);
    assert.equal(after.runtime_session_id, null);
    assert.deepEqual(after.seed_from_record, { workspace: `home ${RUN}`, branch: before.branch });
    announced();
  });

  await t.test('(6) the session itself: every §5.2 rule refuses with its reason; a child moves', async () => {
    const LIVE = { endReason: null, finishedAt: null};
    const taskId = randomUUID();
    await db.task.create({
      data: {
        id: taskId, ownerId, title: `task ${RUN}`, creatorType: 'USER', creatorId: ownerId,
        assigneeId: ws.home, completionCriterion: 'EVIDENCE_JUDGMENT',
      } as never,
    });
    const STOP = 'Stop the session first.';
    const cases: Array<[string, string, Record<string, unknown>, ((id: string) => Promise<void>)?]> = [
      ['running', STOP, { ...LIVE, status: RunStatus.RUNNING }],
      ['generating on its own', STOP, { ...LIVE, status: RunStatus.AWAITING_INPUT, engineTurnActive: true }],
      ['waiting to start', STOP, { ...LIVE, status: RunStatus.PENDING }],
      ['a message queued', STOP, { ...LIVE, status: RunStatus.AWAITING_INPUT }, async (id) => {
        await db.conversationTurn.create({
          data: { sessionId: id, seq: 1, clientTurnId: randomUUID(), kind: 'message', content: 'next', status: 'PENDING' },
        });
      }],
      // Without its approval this same session is refused for its background task (below).
      ['an approval being asked', STOP, { ...LIVE, status: RunStatus.AWAITING_INPUT, runningBgShells: ['toolu_bg'] }, async (id) => {
        await db.approval.create({
          data: { sessionId: id, toolName: 'Bash', input: { command: 'rm -rf build' }, toolUseId: 'toolu_ask', backgroundJobId: 'toolu_bg' },
        });
      }],
      ['a background task', 'Background tasks are still running.', { ...LIVE, status: RunStatus.AWAITING_INPUT, runningBgShells: ['toolu_bg'] }],
      ['in Trash', 'Restore the session from Trash first.', { deletedAt: new Date() }],
      ['still importing', 'The session is still being imported.', { importSourceCwd: '/home/orbit/old-project' }],
      ['a task run', "A task run stays in its task's workspace.", { taskId }],
      // A judgment session a project opened for one fact. Its project's coordinator moves (9).
      ['a project judgment session', "A project's coordinator stays in its project's workspace.", {
        dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
      }],
      ['a merge in progress', 'A merge is in progress. Try again when it finishes.', { mergeStatus: 'pending' }],
      ['a commit in progress', 'A commit is in progress. Try again when it finishes.', { commitStatus: 'pending', commitRequestedAt: new Date() }],
      ['a merge repair open', 'Finish the merge repair first.', { mergeRecovery: { code: 'TARGET_DIVERGED', targetBranch: 'main' } }],
      ['an automatic retry armed', 'An automatic retry is scheduled. Try again after it runs.', {
        status: RunStatus.FAILED, endReason: null, retryAt: new Date(Date.now() + 60_000), lastTurnOutcome: 'FAILED',
      }],
    ];
    for (const [title, reason, extra, after] of cases) {
      const id = await conversation(title, extra);
      await after?.(id);
      await refused(id, ws.sibling, reason);
    }

    // Idle but still held: the move releases it itself, waits until its runner has let it go (which is when the runner
    // commits what it left), and then moves it. Nobody is asked to end anything.
    const idle = await conversation('Idle', { ...LIVE, status: RunStatus.AWAITING_INPUT });
    const offered = (await targetsOf(idle)).json;
    assert.deepEqual([offered.reason, offered.needsEnd], [null, true]);
    const waiting = move(idle, { workspaceId: pub(ws.sibling) });
    // The runner's part: told to let go, it releases the session (its finalize).
    const release = async (id: string) => {
      for (let i = 0; (await row(id)).cancel_requested_at == null; i++) {
        assert.ok(i < 200, 'the move never asked for the release');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal((await row(id)).workspace_id, ws.home, 'moved before it was released');
      // Its own end reason, which every client draws as a held idle session rather than as ended.
      assert.equal((await row(id)).end_reason, 'moved');
      await sql.query(
        "UPDATE session SET turn_state = NULL, finished_at = now() WHERE id = $1::uuid",
        [id],
      );
    };
    await release(idle);
    const done = await waiting;
    assert.equal(done.status, 201, done.text);
    assert.equal((await row(idle)).workspace_id, ws.sibling);
    assert.ok(announced().includes(`cancel ${runners.wikova} ${idle}`), 'its runner was told to let it go');

    // A runner still committing when the move stops waiting: refused with why, left where it was, and a second press
    // once it is released moves it at once.
    const slow = await conversation('Idle, slow to let go', { ...LIVE, status: RunStatus.AWAITING_INPUT });
    const wait = SessionsService.moveReleaseWaitMs;
    SessionsService.moveReleaseWaitMs = 300;
    try {
      const late = await move(slow, { workspaceId: pub(ws.sibling) });
      assert.equal(late.status, 409, late.text);
      assert.equal(late.json.message, 'The session’s work is still being saved, so it wasn’t moved. Try again in a moment.');
    } finally {
      SessionsService.moveReleaseWaitMs = wait;
    }
    assert.equal((await row(slow)).workspace_id, ws.home);
    // Its release is under way, so the panel still offers the move, and the move waits for it (no second end).
    assert.deepEqual(
      [(await targetsOf(slow)).json.reason, (await targetsOf(slow)).json.needsEnd],
      [null, true],
    );
    const again = move(slow, { workspaceId: pub(ws.sibling) });
    await release(slow);
    assert.equal((await again).status, 201);
    assert.equal((await row(slow)).workspace_id, ws.sibling);
    announced();

    // Releasing is the old runner's to do, so it has to be up — and nothing is released for a move that can't happen.
    const asleep = await conversation('Idle asleep', {
      ...LIVE, status: RunStatus.AWAITING_INPUT, workspaceId: ws.nap, assignedRunnerId: runners.sleepy,
    });
    const stuck = (await targetsOf(asleep)).json;
    assert.deepEqual([stuck.reason, stuck.needsEnd], ['sleepy has to be online to move this session.', true]);
    const away = await move(asleep, { workspaceId: pub(ws.sibling) });
    assert.equal(away.status, 409, away.text);
    assert.equal(away.json.message, 'sleepy has to be online to move this session.');
    assert.equal((await row(asleep)).cancel_requested_at, null, 'released for a move that was refused');
    assert.deepEqual(announced(), []);

    // An ended session needs nothing of its old runner, online or not.
    const endedAsleep = await conversation('Ended asleep', { workspaceId: ws.nap, assignedRunnerId: runners.sleepy });
    assert.equal((await targetsOf(endedAsleep)).json.reason, null);
    const woke = await move(endedAsleep, { workspaceId: pub(ws.sibling) });
    assert.equal(woke.status, 201, woke.text);
    assert.equal((await row(endedAsleep)).assigned_runner_id, runners.wikova);
    // A retryAt the sweeper would never act on (an ended, not failed, session) is no retry.
    const staleRetry = await conversation('Stale retry', { retryAt: new Date(Date.now() - 60_000) });
    assert.equal((await targetsOf(staleRetry)).json.reason, null);
    // A spawned child can live in another workspace from the start, and moves like any session.
    const parent = await conversation('Parent');
    const child = await conversation('Child', { parentSessionId: parent, rootSessionId: parent, spawnDepth: 1 });
    const spawned = await move(child, { workspaceId: pub(ws.sibling) });
    assert.equal(spawned.status, 201, spawned.text);
    assert.equal((await row(child)).workspace_id, ws.sibling);
    announced();
  });

  await t.test('(7) the target: every §5.2 rule refuses with its reason; an offline runner does not', async () => {
    const id = await conversation('Targets');
    await refused(id, ws.old, 'Update old-box to move sessions here', 'target');
    await refused(id, ws.off, 'This workspace is disabled.', 'target');
    await refused(id, ws.bare, 'This workspace has no runner.', 'target');
    // Not offered at all, and refused when asked for anyway.
    for (const [to, reason] of [
      [ws.gone, 'This workspace was deleted.'],
      [ws.theirs, 'Workspace not found.'],
      [randomUUID(), 'Workspace not found.'],
    ] as const) {
      const before = await row(id);
      const answer = await move(id, { workspaceId: pub(to) });
      assert.equal(answer.status, 409, answer.text);
      assert.equal(answer.json.message, reason);
      assert.deepEqual(await row(id), before);
    }
    // A folder has to be one of the target workspace's.
    for (const folderId of [here, elsewhere, randomUUID()]) {
      const answer = await move(id, { workspaceId: pub(ws.sibling), folderId: pub(folderId) });
      assert.equal(answer.status, 400, answer.text);
      assert.match(answer.json.message, /folderId/);
    }
    assert.equal((await row(id)).workspace_id, ws.home);
    assert.deepEqual(announced(), []);
    // Another owner moves nothing of mine.
    const theirs = await send(base, 'POST', `/api/sessions/${pub(id)}/move`, { as: 'other', body: { workspaceId: pub(ws.theirs) } });
    assert.equal(theirs.status, 404, theirs.text);

    // The runner being offline only means the next message waits for it.
    const moved = await move(id, { workspaceId: pub(ws.nap) });
    assert.equal(moved.status, 201, moved.text);
    assert.equal((await row(id)).assigned_runner_id, runners.sleepy);
    announced();
  });

  /** Wait until a statement matching `query` is waiting for a lock — the move, parked behind `holder`. */
  async function waitForLock(query: string): Promise<void> {
    for (let i = 0; i < 200; i += 1) {
      const waiting = await sql.query(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE $1`,
        [query],
      );
      if (waiting.rows[0].n > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`nothing waited for a lock on ${query}`);
  }

  await t.test('(8) the rules are asked again under the locks', async () => {
    const holder = new Client({ connectionString: url, connectionTimeoutMillis: 15_000 });
    await holder.connect();
    try {
      // The session wakes up while the move waits for it: refused for what it is now.
      const waking = await conversation('Waking');
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM session WHERE id = $1::uuid FOR UPDATE', [waking]);
      await holder.query(
        "UPDATE session SET turn_state = 'IN_FLIGHT', end_reason = NULL, finished_at = NULL WHERE id = $1::uuid",
        [waking],
      );
      const blocked = move(waking, { workspaceId: pub(ws.sibling) });
      await waitForLock('%FROM "session"%FOR NO KEY UPDATE%');
      await holder.query('COMMIT');
      const woke = await blocked;
      assert.equal(woke.status, 409, woke.text);
      assert.equal(woke.json.message, 'Stop the session first.');
      assert.equal((await row(waking)).workspace_id, ws.home);

      // The workspace is disabled while the move waits for it: refused for that.
      const late = await conversation('Late');
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM workspace WHERE id = $1::uuid FOR UPDATE', [ws.sibling]);
      await holder.query('UPDATE workspace SET enabled = false WHERE id = $1::uuid', [ws.sibling]);
      const waiting = move(late, { workspaceId: pub(ws.sibling) });
      await waitForLock('%FROM "workspace"%FOR SHARE%');
      await holder.query('COMMIT');
      const turnedOff = await waiting;
      assert.equal(turnedOff.status, 409, turnedOff.text);
      assert.equal(turnedOff.json.message, 'This workspace is disabled.');
      assert.equal((await row(late)).workspace_id, ws.home);
      assert.deepEqual(announced(), []);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.query('UPDATE workspace SET enabled = true WHERE id = $1::uuid', [ws.sibling]).catch(() => undefined);
      await holder.end().catch(() => undefined);
    }
  });

  await t.test('(9) a project\'s coordinator moves, and its project is coordinated from where it went', async () => {
    const coordinated = async (title: string, extra: Record<string, unknown> = {}) => {
      const id = await conversation(title, extra);
      const projectId = randomUUID();
      await db.project.create({
        data: {
          id: projectId, ownerId, title: `${title} project ${RUN}`,
          coordinatorWorkspaceId: ws.home, coordinatorSessionId: id,
        } as never,
      });
      await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
      return { id, projectId };
    };
    const landing = async (projectId: string) =>
      (await sql.query('SELECT coordinator_workspace_id, coordinator_session_id FROM project WHERE id = $1::uuid', [projectId])).rows[0];

    // The panel names the project, and where a new coordinator could open instead.
    const claude = await coordinated('Coordinator');
    const shown = await targetsOf(claude.id);
    assert.equal(shown.status, 200, shown.text);
    assert.equal(shown.json.reason, null);
    assert.deepEqual(
      { projectId: shown.json.coordinates?.projectId, title: shown.json.coordinates?.title },
      { projectId: pub(claude.projectId), title: `Coordinator project ${RUN}` },
    );
    const starts = Object.fromEntries((shown.json.targets as Json[]).map((w) => [w.workspaceId, w.startsCoordinator]));
    assert.deepEqual(
      [starts[pub(ws.sibling)], starts[pub(ws.old)], starts[pub(ws.off)], starts[pub(ws.bare)]],
      [true, true, false, false],
      'a usable workspace takes a new coordinator even where this conversation cannot go; a disabled or unbound one does not',
    );

    // The move writes the project's coordination workspace with the session, in one transaction.
    const moved = await move(claude.id, { workspaceId: pub(ws.sibling) });
    assert.equal(moved.status, 201, moved.text);
    assert.equal((await row(claude.id)).workspace_id, ws.sibling);
    assert.deepEqual(await landing(claude.projectId), { coordinator_workspace_id: ws.sibling, coordinator_session_id: claude.id });
    announced();

    // A refusal writes neither: mac-mini has no Codex, and the project stays put too.
    const codex = await coordinated('Codex coordinator', { provider: 'codex', runtimeSessionId: `thread-${RUN}-c` });
    const refusal = await move(codex.id, { workspaceId: pub(ws.site) });
    assert.equal(refusal.status, 409, refusal.text);
    assert.equal((await row(codex.id)).workspace_id, ws.home);
    assert.deepEqual(await landing(codex.projectId), { coordinator_workspace_id: ws.home, coordinator_session_id: codex.id });
    assert.deepEqual(announced(), []);

    // A conversation the project has since replaced is an ordinary session: it moves, the project does not.
    const replaced = await coordinated('Replaced coordinator');
    const next = await conversation('Next coordinator');
    await db.project.update({ where: { id: replaced.projectId }, data: { coordinatorSessionId: next } });
    const old = await move(replaced.id, { workspaceId: pub(ws.notes) });
    assert.equal(old.status, 201, old.text);
    assert.equal((await row(replaced.id)).workspace_id, ws.notes);
    assert.deepEqual(await landing(replaced.projectId), { coordinator_workspace_id: ws.home, coordinator_session_id: next });
    announced();
  });

  await t.test('(10) a move by handoff: the runtime session id goes and the flag is set, until the runner says it was taken', async () => {
    // Codex across runners: its thread stays behind in the old machine's account directory.
    const codex = (title: string) => conversation(title, {
      provider: 'codex', runtimeSessionId: `thread-${randomUUID()}`, model: null, usesRuntimeDefaultModel: true,
    });

    // To another runner: the thread it names stays behind on wikova, and the flag says where the conversation is.
    const roaming = await codex('Codex handoff');
    const before = await row(roaming);
    const seed = { workspace: `home ${RUN}`, branch: before.branch };
    const moved = await move(roaming, { workspaceId: pub(ws.nap) });
    assert.equal(moved.status, 201, moved.text);
    let after = await row(roaming);
    assert.equal(after.assigned_runner_id, runners.sleepy);
    assert.equal(after.runtime_session_id, null, 'the thread lives on wikova: nothing here could resume it');
    assert.deepEqual(after.seed_from_record, seed);
    for (const column of UNTOUCHED.filter((c) => c !== 'runtime_session_id')) {
      assert.deepEqual(after[column], before[column], `${column} changed`);
    }
    // Moved on before it ran there, to another runner again: the conversation is still in home, and the flag says so.
    const again = await move(roaming, { workspaceId: pub(ws.sibling) });
    assert.equal(again.status, 201, again.text);
    after = await row(roaming);
    assert.deepEqual([after.assigned_runner_id, after.runtime_session_id, after.seed_from_record], [runners.wikova, null, seed]);
    // And on its runner, where a Codex thread would continue: it names none, so the handoff still waits.
    const within = await move(roaming, { workspaceId: pub(ws.home) });
    assert.equal(within.status, 201, within.text);
    after = await row(roaming);
    assert.deepEqual([after.assigned_runner_id, after.runtime_session_id, after.seed_from_record], [runners.wikova, null, seed]);
    announced();

    // The next message's claim hands the flag on, and no thread to resume; so does a restarted runner's reclaim.
    const seeded = await codex('Codex seeded');
    const seededBefore = await row(seeded);
    assert.equal((await move(seeded, { workspaceId: pub(ws.nap) })).status, 201);
    announced();
    await db.session.update({
      where: { id: seeded }, data: fixtureFacts({ status: RunStatus.PENDING, finishedAt: null, endReason: null }) as never,
    });
    const quiet = new Proxy({}, {
      get: (_target, name) => name === 'then' ? undefined : String(name).startsWith('drain') ? async () => [] : () => undefined,
    }) as unknown as RealtimeService;
    const claims = new QueueService(prisma, quiet);
    const api = new RunnerApiController(
      prisma, claims as never, quiet as never, {} as never, { issue: async () => 'orchestration-credential' } as never, {} as never,
    );
    const sleepy = { id: runners.sleepy, ownerId, version: null, capabilities: [MOVE] };
    await api.heartbeat(sleepy, { status: RunnerStatus.ONLINE, idleCapacity: 1 } as never, MOVE, 'claude,codex');
    const job = await claims.claimSessionForRunner({
      id: runners.sleepy, supportedProviders: [AgentProvider.CLAUDE, AgentProvider.CODEX], onlySessionIds: [seeded],
    });
    assert.equal(job?.sessionId, seeded, 'the seeded session is claimed');
    assert.equal(job?.runtimeSessionId, undefined, 'no thread to resume');
    assert.deepEqual(job?.seedFromRecord, { workspace: `home ${RUN}`, branch: seededBefore.branch });
    const reclaimed = (await api.reclaim(sleepy, 'claude,codex')).sessions.find((s) => s.sessionId === seeded);
    assert.deepEqual(reclaimed?.seedFromRecord, job?.seedFromRecord, 'a runner restarted before the handoff seeds again');

    // The new thread's init is no handoff taken: the engine may never have had the prompt that carries it.
    const at = () => new Date().toISOString();
    await api.events({ id: runners.sleepy }, seeded, {
      events: [{ seq: 1, type: RunEventType.SYSTEM, ts: at(), payload: { subtype: 'init', provider: 'codex', sessionId: 'thread-first' } }],
    } as never);
    after = await row(seeded);
    assert.deepEqual([after.runtime_session_id, after.seed_from_record], ['thread-first', job?.seedFromRecord]);
    // The runner's session_handoff is: the flag goes, and the conversation it names is the one later claims resume.
    await api.events({ id: runners.sleepy }, seeded, {
      events: [
        { seq: 2, type: RunEventType.USER, ts: at(), payload: { text: 'carry on' } },
        {
          seq: 3, type: RunEventType.SYSTEM, ts: at(),
          payload: { subtype: 'session_handoff', sessionId: 'thread-seeded', messages: 12, summarized: 4 },
        },
      ],
    } as never);
    after = await row(seeded);
    assert.deepEqual([after.runtime_session_id, after.seed_from_record], ['thread-seeded', null]);
    // Spent: a session_handoff after it is not one that changes what the session resumes.
    await api.events({ id: runners.sleepy }, seeded, {
      events: [{ seq: 4, type: RunEventType.SYSTEM, ts: at(), payload: { subtype: 'session_handoff', sessionId: 'thread-stray' } }],
    } as never);
    assert.equal((await row(seeded)).runtime_session_id, 'thread-seeded');
    assert.equal(
      (await api.reclaim(sleepy, 'claude,codex')).sessions.find((s) => s.sessionId === seeded)?.seedFromRecord,
      undefined,
    );
  });

  await t.test('two-machine workspace: GET and POST agree, release pushes and only verified fetch reassigns', async () => {
    const source = await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId: ws.home } });
    const target = await db.workspaceMachine.create({ data: {
      workspaceId: ws.home, ownerId, runnerId: runners.macMini, schedulingMode: 'MANUAL', position: 1,
      workDir: '/mini/home',
    } });
    const capable = [MOVE, SESSION_MACHINE_MOVE_V1];
    const setRunner = (id: string, capabilities = capable, online = true) => db.runner.update({
      where: { id }, data: { capabilities, lastHeartbeatAt: new Date(Date.now() - (online ? 0 : 600_000)) },
    });
    await setRunner(runners.wikova);
    await setRunner(runners.macMini);
    const body = { workspaceId: pub(ws.home), machineId: pub(target.id) };
    const create = (title: string, overrides: Json = {}) => conversation(title, {
      workspaceMachineId: source.id, folderId: here, claudeAccount: SLOT, ...overrides,
    });
    const idle = await create('Switch idle', { endReason: null, finishedAt: null, status: RunStatus.AWAITING_INPUT });
    const panel = await targetsOf(idle);
    assert.equal(panel.status, 200, panel.text);
    assert.equal(panel.json.machineReason, null);
    assert.deepEqual(panel.json.machines.map((m: Json) => [m.machineId, m.current, m.available, m.reason]), [
      [pub(source.id), true, false, 'This session is already on this machine.'],
      [pub(target.id), false, true, null],
    ]);
    const reject = async (id: string, reason: string) => {
      const before = await row(id);
      const picker = (await targetsOf(id)).json;
      assert.equal(picker.machines[1].available, false);
      assert.equal(picker.machineReason ?? picker.machines[1].reason, reason);
      const answer = await move(id, body);
      assert.equal(answer.status, 409, answer.text);
      assert.equal(answer.json.message, reason);
      assert.deepEqual(await row(id), before);
    };
    await reject(await create('Running switch', {
      endReason: null, finishedAt: null, status: RunStatus.RUNNING,
    }), 'Stop the session first.');
    await setRunner(runners.wikova, capable, false);
    await reject(idle, 'wikova has to be online to move this session.');
    await setRunner(runners.wikova, [MOVE]);
    await reject(idle, 'Update wikova to move sessions from here');
    await setRunner(runners.wikova);
    await setRunner(runners.macMini, [MOVE], false);
    await reject(idle, 'mac-mini is offline.');
    await setRunner(runners.macMini, [MOVE]);
    await reject(idle, 'Update mac-mini to move sessions here');
    await setRunner(runners.macMini);
    assert.equal((await move(idle, { machineId: pub(siblingMachine.id) })).status, 409);

    const leaseOwner = randomUUID();
    const waitFor = async (sessionId: string, phase: string) => {
      for (let i = 0; i < 200; i++) {
        const attempt = await db.sessionMachineMove.findUnique({ where: { sessionId } });
        if (attempt?.phase === phase) return attempt.operationId;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`The move never reached ${phase}`);
    };
    // The push names the branch the session is merged into, as its claims do: the old machine no longer remembers it.
    const project = await db.project.create({ data: { ownerId, title: `target ${RUN}` } });
    await db.projectCodebase.create({
      data: {
        ownerId, projectId: project.id, canonicalRepoUrl: `https://github.com/example/target-${project.id}`,
        upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/project/line', refAuthority: 'REMOTE',
      },
    });
    const lineTask = await db.task.create({
      data: {
        ownerId, title: `target ${RUN}`, creatorType: 'USER', creatorId: ownerId, projectId: project.id,
        completionCriterion: 'EVIDENCE_JUDGMENT',
      },
    });
    await db.workspace.update({ where: { id: ws.home }, data: { defaultMergeTarget: 'develop' } });
    for (const [overrides, mergeTarget] of [
      [{ mergeTarget: 'release/1', taskId: lineTask.id }, 'release/1'], [{ taskId: lineTask.id }, 'project/line'], [{}, 'develop'],
    ] as const) {
      const sessionId = await create('Push target', overrides);
      await db.sessionMachineMove.create({
        data: {
          sessionId, operationId: randomUUID(), runnerId: runners.wikova, phase: 'push', workDir: source.workDir,
          branch: 'orbit/target', expiresAt: new Date(Date.now() + 60_000),
        },
      });
      const [asked] = await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [], false);
      assert.deepEqual([asked.action, asked.sessionId, asked.mergeTarget], ['push', sessionId, mergeTarget]);
      await db.sessionMachineMove.delete({ where: { sessionId } });
    }
    await db.workspace.update({ where: { id: ws.home }, data: { defaultMergeTarget: null } });
    const released = await create('Push refusal');
    const before = await row(released);
    const failed = move(released, { machineId: body.machineId });
    const pushId = await waitFor(released, 'push');
    const [push] = await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [], false);
    assert.equal(push.action, 'push');
    assert.equal(push.workDir, source.workDir);
    assert.equal('mergeTarget' in push, false);
    const moveSyncError = 'The source repository has no origin remote.';
    await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [
      { sessionId: released, moveSyncId: pushId, status: 'failed', moveSyncError },
    ], false);
    const refusedPush = await failed;
    assert.equal(refusedPush.status, 409, refusedPush.text);
    assert.equal(refusedPush.json.message, moveSyncError);
    assert.deepEqual(await row(released), before);

    const retry = move(released, body);
    const retryId = await waitFor(released, 'push');
    assert.notEqual(retryId, pushId);
    await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [{
      sessionId: released, moveSyncId: retryId, status: 'pushed',
      moveSyncRef: `refs/orbit/session-move/${pub(released)}`, moveSyncSha: 'f'.repeat(40),
    }], false);
    await waitFor(released, 'fetch');
    const fetchError = 'The target repository has no origin remote.';
    await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [
      { sessionId: released, moveSyncId: retryId, status: 'failed', moveSyncError: fetchError },
    ], false);
    const refusedFetch = await retry;
    assert.equal(refusedFetch.status, 409, refusedFetch.text);
    assert.equal(refusedFetch.json.message, fetchError);
    assert.deepEqual(await row(released), before);

    // Even a valid fetch cannot overwrite a change committed while the switch waits for the session lock.
    const racing = move(released, body);
    const transfer = {
      sessionId: released, moveSyncId: await waitFor(released, 'push'),
      moveSyncRef: `refs/orbit/session-move/${pub(released)}`, moveSyncSha: 'd'.repeat(40),
    };
    await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [{ ...transfer, status: 'pushed' }], false);
    await waitFor(released, 'fetch');
    const holder = new Client({ connectionString: url });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query("UPDATE session SET title = 'Renamed', updated_at = now() WHERE id = $1::uuid", [released]);
      await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [{ ...transfer, status: 'fetched' }], false);
      await waitForLock('%FROM "session"%FOR NO KEY UPDATE%');
      await holder.query('COMMIT');
      const refusedChange = await racing;
      assert.equal(refusedChange.status, 409, refusedChange.text);
      assert.equal(refusedChange.json.message, 'The session or machine changed during the move. Try again.');
      const changed = await row(released);
      assert.equal(changed.title, 'Renamed');
      assert.equal(changed.assigned_runner_id, runners.wikova);
      assert.equal(changed.workspace_machine_id, source.id);
      assert.equal(changed.move_sync_ref, null);
    } finally {
      await holder.end();
    }

    const old = await row(idle);
    const idleSandbox = await keeping(idle);
    const pending = move(idle, body);
    const moveSyncId = await waitFor(idle, 'release');
    assert.equal((await row(idle)).end_reason, 'moved');
    const takeover = await runnerApi.takeoverLeases({ id: runners.wikova }, idle, { leaseOwner });
    assert.equal(takeover.moveSyncId, moveSyncId);
    const tip = { moveSyncRef: `refs/orbit/session-move/${pub(idle)}`, moveSyncSha: 'a'.repeat(40) };
    const base = { moveSyncBaseSha: '1'.repeat(40) };
    await runnerApi.release({ id: runners.wikova }, idle, {
      moveSyncId, leaseOwner, ...tip, ...base, branchSha: 'b'.repeat(40), releaseProtocol: SESSION_RELEASE_V1,
    });
    await waitFor(idle, 'fetch');
    const result = { sessionId: idle, moveSyncId, status: 'fetched' as const, ...tip };
    const fetch = await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [], false);
    assert.deepEqual(fetch, [{
      moveSyncId, leaseOwner, sessionId: idle, workDir: target.workDir, branch: old.branch, action: 'fetch', ...tip, ...base,
    }]);
    for (const stale of [{ moveSyncId: pushId }, { sessionId: released }, { moveSyncSha: 'c'.repeat(40) }, { moveSyncRef: 'wrong' }]) {
      assert.deepEqual(await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [{ ...result, ...stale }], false), fetch);
    }
    assert.equal((await row(idle)).assigned_runner_id, runners.wikova);
    assert.equal((await kept(idleSandbox))[2], 'WAITING', 'not moved yet');
    announced();
    assert.deepEqual(await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [result], false), []);
    const done = await pending;
    assert.equal(done.status, 201, done.text);
    const after = await row(idle);
    assert.equal(after.assigned_runner_id, runners.macMini);
    assert.equal(after.workspace_machine_id, target.id);
    assert.deepEqual(await kept(idleSandbox), FORGOTTEN, 'a switch of machine forgets them too');
    assert.equal(after.folder_id, here);
    assert.equal(after.branch, old.branch);
    assert.equal(after.move_sync_ref, tip.moveSyncRef);
    assert.equal(after.move_sync_sha, tip.moveSyncSha);
    assert.equal(after.base_sha, base.moveSyncBaseSha);
    assert.equal(after.claude_account, null);
    assert.deepEqual(announced(), [`session_updated ${idle}`]);
    const detail = await owner('GET', `/sessions/${pub(idle)}`);
    assert.equal(detail.status, 200, detail.text);
    assert.equal(detail.json.assignedRunner.id, pub(runners.macMini));
    assert.deepEqual((await db.runEvent.findMany({ where: { sessionId: idle }, orderBy: { seq: 'asc' } }))
      .map(event => (event.payload as Json).notice).filter(Boolean), ['Moving to mac-mini…', 'Moved from wikova to mac-mini']);

    // The conversation, by engine. mac-mini runs Codex from here on; whether it takes a handoff is what is asked.
    await db.runner.update({ where: { id: runners.macMini }, data: { engines: engines(true) } });
    const conversationOf = async (id: string) => {
      const { assigned_runner_id, runtime_session_id, seed_from_record } = await row(id);
      return { assigned_runner_id, runtime_session_id, seed_from_record };
    };
    /** One switch of a released session, answered by both runners; `fetched` false fails the target's checkout.
     *  The source names no usable base, as a runner older than the field names none. */
    const transferTo = async (id: string, machineId: string, from: string, onto: string, fetched = true, base: Json = {}) => {
      const answer = move(id, { workspaceId: pub(ws.home), machineId });
      const report = {
        sessionId: id, moveSyncId: await waitFor(id, 'push'),
        moveSyncRef: `refs/orbit/session-move/${pub(id)}`, moveSyncSha: 'e'.repeat(40), ...base,
      };
      const untouched = await conversationOf(id);
      await sessionMoveHeartbeat(prisma, from, leaseOwner, [{ ...report, status: 'pushed' }], false);
      await waitFor(id, 'fetch');
      assert.deepEqual(await conversationOf(id), untouched, 'nothing is written before the target confirmed the checkout');
      const [asked] = await sessionMoveHeartbeat(prisma, onto, leaseOwner, [], false);
      assert.deepEqual([asked.action, asked.moveSyncSha, 'moveSyncBaseSha' in asked], ['fetch', report.moveSyncSha, false]);
      await sessionMoveHeartbeat(prisma, onto, leaseOwner, [fetched
        ? { ...report, status: 'fetched' }
        : { sessionId: id, moveSyncId: report.moveSyncId, status: 'failed', moveSyncError: 'The local session branch has conflicting commits.' },
      ], false);
      return answer;
    };
    const waiting = { workspace: 'earlier', branch: 'orbit/earlier' };
    for (const provider of ['codex', 'kimi', 'opencode', 'antigravity', 'dsh', 'cursor', 'grok', 'pi']) {
      await setRunner(runners.macMini);
      const id = await create(`${provider} switch`, { provider });
      await reject(id, 'Update mac-mini to move sessions here');
      const seeded = await create(`${provider} switch, handoff waiting`, { provider, seedFromRecord: waiting });
      await reject(seeded, 'Update mac-mini to move sessions here');

      await setRunner(runners.macMini, [...capable, HANDOFF]);
      const start = await conversationOf(id);
      assert.ok(start.runtime_session_id);
      for (const each of [id, seeded]) {
        const kept = await conversationOf(each);
        const failedSwitch = await transferTo(each, body.machineId, runners.wikova, runners.macMini, false);
        assert.equal(failedSwitch.status, 409, failedSwitch.text);
        assert.deepEqual(await conversationOf(each), kept, `${provider}: a failed switch changed the conversation`);
        const switched = await transferTo(each, body.machineId, runners.wikova, runners.macMini);
        assert.equal(switched.status, 201, switched.text);
      }
      const seed = { machine: 'wikova', branch: (await row(id)).branch };
      assert.deepEqual(await conversationOf(id), {
        assigned_runner_id: runners.macMini, runtime_session_id: null, seed_from_record: seed,
      }, provider);
      // A handoff still waiting from a workspace move: its work is still where that move left it.
      assert.deepEqual(await conversationOf(seeded), {
        assigned_runner_id: runners.macMini, runtime_session_id: null, seed_from_record: waiting,
      }, provider);
      if (provider !== 'codex') continue;
      // Moved to another workspace before its handoff is taken: the branch stays behind this time, and the flag says so.
      // (Test 10's heartbeat left sleepy declaring move support alone.)
      await db.runner.update({ where: { id: runners.sleepy }, data: { capabilities: [MOVE, HANDOFF] } });
      const on = await move(id, { workspaceId: pub(ws.nap) });
      assert.equal(on.status, 201, on.text);
      assert.deepEqual(await conversationOf(id), {
        assigned_runner_id: runners.sleepy, runtime_session_id: null,
        seed_from_record: { workspace: `home ${RUN}`, branch: seed.branch },
      });
    }

    // Claude is rebuilt under the id it has, so it asks for no handoff and none is set.
    await setRunner(runners.macMini);
    const claude = await create('Claude switch');
    const { runtime_session_id } = await conversationOf(claude);
    assert.ok(runtime_session_id);
    const rebuilt = await transferTo(claude, body.machineId, runners.wikova, runners.macMini);
    assert.equal(rebuilt.status, 201, rebuilt.text);
    assert.deepEqual(await conversationOf(claude), {
      assigned_runner_id: runners.macMini, runtime_session_id, seed_from_record: null,
    });
    const unreadable = await create('Claude switch, unreadable base');
    const switched = await transferTo(unreadable, body.machineId, runners.wikova, runners.macMini, true, { moveSyncBaseSha: 'main' });
    assert.equal(switched.status, 201, switched.text);

    // The new machine's first claim, and its reclaim after a restart before the checkout is recorded, carry the base too.
    // Without one they carry the ref and the commit alone.
    const quiet = new Proxy({}, {
      get: (_target, name) => name === 'then' ? undefined : String(name).startsWith('drain') ? async () => [] : () => undefined,
    }) as unknown as RealtimeService;
    const claims = new QueueService(prisma, quiet);
    const api = new RunnerApiController(
      prisma, claims as never, quiet as never, {} as never, { issue: async () => 'orchestration-credential' } as never, {} as never,
    );
    await db.runner.update({ where: { id: runners.macMini }, data: { maxConcurrent: 10 } });
    for (const [id, sent] of [[idle, base], [claude, {}], [unreadable, {}]] as const) {
      await db.session.update({
        where: { id }, data: fixtureFacts({ status: RunStatus.PENDING, finishedAt: null, endReason: null, cancelRequestedAt: null }) as never,
      });
      const job = await claims.claimSessionForRunner({
        id: runners.macMini, supportedProviders: [AgentProvider.CLAUDE], onlySessionIds: [id],
      });
      const { move_sync_ref: moveSyncRef, move_sync_sha: moveSyncSha } = await row(id);
      const again = (await api.reclaim({ id: runners.macMini, ownerId, capabilities: capable }, 'claude'))
        .sessions.find((s) => s.sessionId === id);
      for (const claim of [job, again]) {
        const { moveSyncRef: ref, moveSyncSha: sha, ...rest } = claim!;
        assert.deepEqual([ref, sha], [moveSyncRef, moveSyncSha]);
        assert.deepEqual('moveSyncBaseSha' in rest ? { moveSyncBaseSha: rest.moveSyncBaseSha } : {}, sent);
      }
    }
    announced();
  });

  await t.test('two-machine workspace: a new machine slower than the request waits still gets the session', async (t) => {
    const source = await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId: ws.home, runnerId: runners.wikova } });
    const target = await db.workspaceMachine.findFirstOrThrow({ where: { workspaceId: ws.home, runnerId: runners.macMini } });
    for (const id of [runners.wikova, runners.macMini]) {
      await db.runner.update({ where: { id }, data: {
        capabilities: [MOVE, SESSION_MACHINE_MOVE_V1, MAIN_CHECKOUT_GIT_CAPABILITY], lastHeartbeatAt: new Date(),
      } });
    }
    const leaseOwner = randomUUID();
    const sha = 'e'.repeat(40);
    const STILL_MOVING = 'Still moving to mac-mini. The conversation will say whether it moved.';
    // The limits, shortened: the request waits REQUEST_MS (45 s in production) from the start of the switch.
    const REQUEST_MS = 1_500;
    const limits = SessionsService as unknown as { moveReleaseWaitMs: number; moveCheckoutWaitMs: number };
    const production = { moveReleaseWaitMs: limits.moveReleaseWaitMs, moveCheckoutWaitMs: limits.moveCheckoutWaitMs };
    limits.moveReleaseWaitMs = REQUEST_MS;
    limits.moveCheckoutWaitMs = 30_000;
    t.after(() => Object.assign(limits, production));

    const until = async <T>(what: string, read: () => Promise<T | null | undefined | false>): Promise<T> => {
      for (let i = 0; i < 400; i++) {
        const value = await read();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.fail(`never happened: ${what}`);
    };
    const attemptOf = (sessionId: string) => db.sessionMachineMove.findUnique({ where: { sessionId } });
    const lines = async (sessionId: string) =>
      (await db.runEvent.findMany({ where: { sessionId }, orderBy: { seq: 'asc' } }))
        .map(event => (event.payload as Json).notice).filter(Boolean);
    const onSource = async (id: string) => {
      const now = await row(id);
      assert.deepEqual([now.assigned_runner_id, now.workspace_machine_id, now.move_sync_sha], [runners.wikova, source.id, null]);
      return now;
    };
    const onTarget = async (id: string) => {
      const now = await row(id);
      assert.deepEqual([now.assigned_runner_id, now.workspace_machine_id, now.move_sync_ref, now.move_sync_sha, now.branch_sha],
        [runners.macMini, target.id, `refs/orbit/session-move/${pub(id)}`, sha, sha]);
    };
    const create = (title: string) => conversation(title, { workspaceMachineId: source.id });
    /** Press the switch, and let the old machine push: the switch is then with the new machine. */
    const start = async (id: string) => {
      const began = Date.now();
      const answer = move(id, { machineId: pub(target.id) });
      const { operationId } = await until('the push was asked for', async () => {
        const attempt = await attemptOf(id);
        return attempt?.phase === 'push' && attempt;
      });
      const transfer = {
        sessionId: id, moveSyncId: operationId, moveSyncRef: `refs/orbit/session-move/${pub(id)}`, moveSyncSha: sha,
      };
      await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [{ ...transfer, status: 'pushed' }], false);
      await until('the fetch was asked for', async () => (await attemptOf(id))?.phase === 'fetch');
      return { answer, began, transfer, confirm: () =>
        sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [{ ...transfer, status: 'fetched' }], false) };
    };
    const stillMoving = async (answer: Promise<Answer>) => {
      const got = await answer;
      assert.equal(got.status, 409, got.text);
      assert.deepEqual([got.json.message, got.json.code], [STILL_MOVING, 'MACHINE_SWITCH_RUNNING']);
    };

    await t.test('it confirms after the request has ended: the session moves, at the released commit', async () => {
      const id = await create('Slow target');
      const slow = await start(id);
      await new Promise(resolve => setTimeout(resolve, slow.began + 2 * REQUEST_MS - Date.now()));
      await slow.confirm();
      const answer = await slow.answer;
      await until('the switch ended', async () => !(await attemptOf(id)));
      await onTarget(id);
      await stillMoving(Promise.resolve(answer));
      await until('the outcome was written', async () => (await lines(id)).length === 2);
      assert.deepEqual(await lines(id), ['Moving to mac-mini…', 'Moved from wikova to mac-mini']);
    });

    await t.test('the client is gone before the switch ends: it still finishes', async () => {
      const id = await create('Client left');
      const request = httpRequest(`${base}/api/sessions/${pub(id)}/move`, {
        method: 'POST', agent: false, headers: { authorization: 'Bearer owner', 'content-type': 'application/json' },
      });
      request.on('error', () => undefined);
      request.end(JSON.stringify({ machineId: pub(target.id) }));
      const { operationId: moveSyncId } = await until('the push was asked for', async () => {
        const attempt = await attemptOf(id);
        return attempt?.phase === 'push' && attempt;
      });
      request.destroy();
      const transfer = { sessionId: id, moveSyncId, moveSyncRef: `refs/orbit/session-move/${pub(id)}`, moveSyncSha: sha };
      await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [{ ...transfer, status: 'pushed' }], false);
      await until('the fetch was asked for', async () => (await attemptOf(id))?.phase === 'fetch');
      await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [{ ...transfer, status: 'fetched' }], false);
      await until('the switch ended', async () => (await lines(id)).length === 2);
      await onTarget(id);
      assert.deepEqual(await lines(id), ['Moving to mac-mini…', 'Moved from wikova to mac-mini']);
    });

    await t.test("a live-edit preview's files: the old machine's until the switch finishes, however late, and kept if it does not", async () => {
      const previews = { deploymentId: `move-${RUN}`, on: true };
      const listed = async (id: string, runnerId: string) =>
        (await previewMountsFor(db, previews, { id: runnerId, ownerId }, new Date())).filter(mount => mount.sessionId === id).map(mount => mount.sandboxId);
      // Released by a move, as a switch leaves an idle session: only a session its person ended stops its preview.
      const released = (title: string) => conversation(title, { workspaceMachineId: source.id, endReason: SessionEndReason.MOVED });
      const previewed = async (id: string) => {
        const sandboxId = await keeping(id);
        await db.managedSandbox.update({ where: { id: sandboxId }, data: { state: 'RUNNING', runStartedAt: new Date(), keptMountState: 'CONNECTED' } });
        await db.managedSandboxRoute.create({
          data: { sandboxId, port: 3000, host: `${randomUUID()}.preview.invalid`, startCommand: 'npm run dev', startCwd: '/mnt/worktree/app' },
        });
        return sandboxId;
      };

      const id = await released('Preview, slow target');
      const [sandbox, bystander] = [await previewed(id), await previewed(await released('Stays with its preview'))];
      const before = await kept(sandbox);
      const slow = await start(id);
      await stillMoving(slow.answer);
      assert.deepEqual(await kept(sandbox), before, 'nothing is forgotten while the new machine fetches');
      assert.deepEqual(await listed(id, runners.wikova), [sandbox], 'the released session is still on the old machine, which keeps the files there');
      // The end of the switch waits for a wake, an unmount or a report of the account's sandboxes, and holds no row while it does.
      await db.$transaction(async tx => {
        await lockSandboxAccount(tx, ownerId);
        await slow.confirm();
        await until('the switch waits for the sandboxes', async () => (await sql.query(
          `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
        )).rowCount);
        await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${id}::uuid FOR UPDATE NOWAIT`;
        await tx.$queryRaw`SELECT session_id FROM "session_machine_move" WHERE session_id = ${id}::uuid FOR UPDATE NOWAIT`;
        await onSource(id);
        assert.deepEqual(await kept(sandbox), before);
      }, { timeout: 20_000 });
      await until('the switch ended', async () => (await lines(id)).length === 2);
      await onTarget(id);
      assert.deepEqual(await kept(sandbox), FORGOTTEN, 'the files are on another machine now');
      assert.deepEqual([await listed(id, runners.wikova), await listed(id, runners.macMini)], [[], []], 'neither machine is to connect any');
      assert.equal((await kept(bystander))[2], 'CONNECTED', "another session's stay");

      const stays = await released('Preview, silent target');
      const stayed = await previewed(stays);
      const wanted = await kept(stayed);
      limits.moveCheckoutWaitMs = 2 * REQUEST_MS;
      const silent = await start(stays);
      await stillMoving(silent.answer);
      await until('the failure was written', async () => (await lines(stays)).length === 2);
      limits.moveCheckoutWaitMs = 30_000;
      assert.deepEqual(await silent.confirm(), []);
      await onSource(stays);
      assert.deepEqual(await kept(stayed), wanted, 'a switch that did not happen forgets nothing');
      assert.deepEqual(await listed(stays, runners.wikova), [stayed]);
    });

    await t.test('its recap is written while it moves: the switch still finishes', async () => {
      // Ending a session asks for its last recap, so one can land at any point of the switch (sessions/recap.ts).
      const id = await create('Recap while moving');
      const recap = (recapText: string) => db.session.update({ where: { id }, data: { recapText, recapAt: new Date(), recapEventSeq: 1 } });
      const answer = move(id, { machineId: pub(target.id) });
      const { operationId: moveSyncId } = await until('the push was asked for', async () => {
        const attempt = await attemptOf(id);
        return attempt?.phase === 'push' && attempt;
      });
      await recap('Before the push');
      const transfer = { sessionId: id, moveSyncId, moveSyncRef: `refs/orbit/session-move/${pub(id)}`, moveSyncSha: sha };
      await sessionMoveHeartbeat(prisma, runners.wikova, leaseOwner, [{ ...transfer, status: 'pushed' }], false);
      await until('the fetch was asked for', async () => (await attemptOf(id))?.phase !== 'push');
      await recap('During the fetch');
      await new Promise(resolve => setTimeout(resolve, 600)); // two polls
      await sessionMoveHeartbeat(prisma, runners.macMini, leaseOwner, [{ ...transfer, status: 'fetched' }], false);
      const done = await answer;
      assert.equal(done.status, 201, done.text);
      await onTarget(id);
      assert.equal((await db.session.findUniqueOrThrow({ where: { id } })).recapText, 'During the fetch');
    });

    await t.test('it never confirms: the session stays, says so, and a retry onto the checkout it made works', async () => {
      const id = await create('Silent target');
      limits.moveCheckoutWaitMs = 2 * REQUEST_MS;
      const silent = await start(id);
      await stillMoving(silent.answer);
      await onSource(id);
      await until('the failure was written', async () => (await lines(id)).length === 2);
      limits.moveCheckoutWaitMs = 30_000;
      assert.deepEqual(await lines(id), ['Moving to mac-mini…', "Couldn't move to mac-mini"]);
      assert.equal(await attemptOf(id), null);
      // Its checkout finished after all. The late answer moves nothing.
      assert.deepEqual(await silent.confirm(), []);
      await onSource(id);
      // The new machine has the checkout now, so it confirms the retry at once.
      const retry = await start(id);
      assert.notEqual(retry.transfer.moveSyncId, silent.transfer.moveSyncId);
      await silent.confirm();
      assert.equal((await attemptOf(id))?.phase, 'fetch', 'the earlier attempt answered for the retry');
      await retry.confirm();
      const done = await retry.answer;
      assert.equal(done.status, 201, done.text);
      await onTarget(id);
      assert.deepEqual((await lines(id)).slice(2), ['Moving to mac-mini…', 'Moved from wikova to mac-mini']);
    });

    await t.test('a second switch is refused while one runs, and a message keeps the session where it is', async () => {
      const id = await create('Message while moving');
      const running = await start(id);
      await stillMoving(running.answer);
      const second = await move(id, { machineId: pub(target.id) });
      assert.equal(second.status, 409, second.text);
      assert.equal(second.json.message, 'A machine switch is already in progress.');
      assert.equal((await attemptOf(id))?.operationId, running.transfer.moveSyncId);

      const sent = await owner('POST', `/sessions/${pub(id)}/resume`, { content: 'carry on here', clientTurnId: randomUUID() });
      assert.equal(sent.status, 201, sent.text);
      await until('the switch was given up', async () => !(await attemptOf(id)));
      await running.confirm();
      const kept = await onSource(id);
      assert.equal(kept.finished_at, null, 'the message has the session working on the old machine');
      const turns = await db.conversationTurn.findMany({ where: { sessionId: id, kind: 'message' } });
      assert.deepEqual(turns.map(turn => [turn.content, turn.status]), [['carry on here', 'PENDING']]);
      await until('the failure was written', async () => (await lines(id)).length === 2);
      assert.deepEqual(await lines(id), ['Moving to mac-mini…', "Couldn't move to mac-mini"]);
    });

    await t.test('the session is already running again: its runner is handed the failure line to number', async () => {
      const id = await create('Running again');
      const running = await start(id);
      await db.session.update({ where: { id }, data: { turnState: 'IN_FLIGHT', endReason: null, finishedAt: null } });
      const answer = await running.answer;
      assert.equal(answer.status, 409, answer.text);
      assert.equal(answer.json.message, 'The session or machine changed during the move. Try again.');
      await onSource(id);
      assert.deepEqual(await lines(id), ['Moving to mac-mini…'], 'a line written past a live runner takes its next number');
      const [turn] = await db.conversationTurn.findMany({ where: { sessionId: id } });
      assert.deepEqual([turn.kind, turn.status, turn.content], ['notice', 'PENDING', JSON.stringify({ notice: "Couldn't move to mac-mini" })]);
    });

    await t.test('the apiserver is killed: its attempt lapses and the switch can be made again', async () => {
      const id = await create('Stopped server');
      const cut = await start(id);
      await stillMoving(cut.answer);
      // It cannot clean up. Its attempt is no longer renewed, so it blocks the next switch for at most REQUEST_MS.
      const held = await attemptOf(id);
      assert.ok(held!.expiresAt.getTime() <= Date.now() + REQUEST_MS, 'the attempt outlives its server');
      await db.sessionMachineMove.update({ where: { sessionId: id }, data: { expiresAt: new Date(0), operationId: 'dead-server' } });
      await cut.confirm();
      await onSource(id);
      const again = await start(id);
      await again.confirm();
      assert.equal((await again.answer).status, 201);
      await onTarget(id);
    });

    // Last: a stop is for the whole process.
    await t.test('the apiserver is stopped: the running switch is taken back before the database closes', async () => {
      const id = await create('Stopped server');
      const cut = await start(id);
      await stillMoving(cut.answer);
      endStreams();
      await sessions.onModuleDestroy();
      assert.equal(await attemptOf(id), null, 'nothing is left to block the next switch');
      await cut.confirm();
      const kept = await onSource(id);
      assert.notEqual(kept.finished_at, null);
      assert.deepEqual(await lines(id), ['Moving to mac-mini…', "Couldn't move to mac-mini"]);
    });
  });
});
