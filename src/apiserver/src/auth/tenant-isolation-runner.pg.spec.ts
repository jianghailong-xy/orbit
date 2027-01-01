/**
 * The tenant isolation census's second half (docs/google-sign-in-design.md §5.6, §11 T2): the doors a
 * runner credential opens, and the share links' doors, which nothing guards — held against the
 * production apiserver (`build/main.js`, the whole AppModule) over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/tenant-isolation-runner.pg.spec.ts
 *
 * Three accounts — A, an administrator, and B and B2, members as everybody open sign-up admits is —
 * each hold the first half's objects (tenant-isolation-fixtures.ts) and, on their own registered
 * machine, what a runner credential addresses: sessions in each state the machine protocol needs, a
 * service token, an orchestration credential, share links of each kind. Every table carries a
 * trigger for the run, so what the database notes between a request and its answer is the whole of
 * what that request wrote. Then, with every credential of B's own each route serves (`runner`,
 * `session`, `service` — tenant-isolation-runner-cases.ts):
 *
 *   (1)  every case in RUNNER_ISOLATION_CASES, sent by B on A's objects and on ids that name nothing:
 *        answered the same, and nothing written that names anything of A's — nor after;
 *   (1b) every one whose path names one object under another, sent on B's own parent with A's child
 *        in it, and with an id that names nothing there: answered the same, nothing of A's written;
 *   (1c) every case in RUNNER_ISOLATION_FIELD_CASES, sent by B with A's object in the field, and by B2
 *        — B's twin, which is sent each of these beside B — with an id that names nothing there:
 *        answered the same, nothing of A's written;
 *   (1d) every case in SHARED_ISOLATION_CASES, through B's link of that kind and through another of
 *        A's own links, with something of A's that is under neither: answered as through the same link
 *        with an id that names nothing, and nothing of A's written;
 *   (2)  the owners: A with each credential on its own objects, B on its own nested and field cases,
 *        and A through its own link on what is under it — answered by the route: not 401, 403 or 404,
 *        and not what the same request with an id that names nothing is answered. So the request does
 *        reach its object, and every refusal above is the account's doing.
 *
 * And two people, M and O, are OWNERs of a TEAM account (docs/team-design.md §3.1). M's set there is shared with the team;
 * O's, h, is private (§7.1, private-work-cases.ts) and on a machine of its own:
 *
 *   (3)  every case that names a piece of h or a row under one, in its path, a field or by hand, sent by an agent of M's
 *        from a session on the machine that hosts h, by a call from there that names no session, and with a service token:
 *        404 or 403, and nothing written;
 *   (3b) the daemon's own protocol, which that machine is trusted with (§7.3), from another machine of the team: refused,
 *        or answered as on nothing, and nothing of h's written; and a share link of the team's work with something of h in
 *        it: answered as with nothing;
 *   (3c) every route an agent reads: tells M's agent, and a call nobody is behind, no word of h; and what M's agent is told
 *        changes when O shares it on the routes the census lists as lists and counts of work, each of them, and on no other;
 *   (3d) M's agent on the team's own objects, and O's on h: answered by the route.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { uuidToBase62 } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { uploadExpiry } from '../files/file-retention';
import { grantAad, sealOwnerSecret } from '../owner-requests/owner-secret-crypto';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { openItemsNoLongerOwed } from '../projects/project-open-item';
import { RUNNER_DELETE_APPROVAL_TOOL_NAME, WORKSPACE_DELETE_APPROVAL_TOOL_NAME } from '../runner-api/runner-delete-approval';
import { workspaceWriteDigest } from '../runner-api/runner-workspace-approval';
import { WORKSPACE_CREATE_APPROVAL_TOOL_NAME, WORKSPACE_UPDATE_APPROVAL_TOOL_NAME } from '../sessions/workspace-write-card-values';
import { call, startApiserver, type Apiserver, type Reply } from './pat-test-apiserver';
import { LEFT_TO_THE_ROUTE, PRIVATE_ROW_CASES, PRIVATE_ROW_LISTS, PRIVATE_WORD, WORK_OBJECTS, namesWork, reads, workNamedBy, type RunnerPrivateSet } from './private-work-cases';
import { agentRoutes } from './route-census';
import { type Tenant, type TenantRequest } from './tenant-isolation-cases';
import {
  WRITE_TRAP,
  answerOf,
  censusFixtures,
  listsRemoved,
  methodOf,
  pathOf,
  runnerTokenOf,
  switchedOn,
  takeSingletonSweeps,
  upload,
  type CensusAccount,
} from './tenant-isolation-fixtures';
import {
  RUNNER_ISOLATION_CASES,
  RUNNER_ISOLATION_FIELD_CASES,
  SHARED_ISOLATION_CASES,
  type RunnerCase,
  type RunnerCredential,
  type RunnerObjects,
  type RunnerTenant,
  type SharedCase,
  type SharedLinkKind,
} from './tenant-isolation-runner-cases';
import { reachesHidden } from './work-places';
import { WORK_NEEDS_A_PERSON } from './work-visibility.interceptor';
import { DriveService } from '../drive/drive.service';
import '../test-support/daemon-routes-over-http';
import { sessionLease } from '../test-support/dequeue-under-lease';
import { fixtureFacts } from '../test-support/session-word';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `tenant-isolation-${RUN}`;

/** What an account holds to reach the runner gate with — its own, each of them. */
interface Holder {
  account: CensusAccount;
  runnerToken: string;
  /** The session the `session` credential speaks for, and the orchestration credential issued to it. */
  callingSessionId: string;
  orchestrationToken: string;
  serviceToken: string;
  /** A share link of each kind, by its token: the one each shared case goes through. */
  links: Record<SharedLinkKind, string>;
  /** Another link of each kind, sharing other objects of the account's. */
  otherLinks: Record<SharedLinkKind, string>;
}

test('tenant isolation: past the runner gate and through the share links, another account\'s objects are answered as nothing and written to by nobody', {
  skip: !URL, concurrency: 1, timeout: 1_800_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  // Where the server keeps the files it is sent (ORBIT_DRIVE_DIR, files/file-store.ts): this run's own directory, so an
  // owner's upload is kept and a refused one is seen removed, whatever the host's /var/lib allows.
  const filesDir = mkdtempSync(path.join(tmpdir(), 'tenant-isolation-files-'));
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;

  const jwtSecret = `tenant-isolation-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret, {
    ORBIT_WIKI: 'on',
    // It closes a request to hold a branch whose repository is not switched on, which would be read as somebody's write.
    ORBIT_DISABLE_LANDING_REAPER: '1',
    PROVIDER_SECRET_KEY,
    // No reaching models.dev from a spec: the catalogue keeps the lists this build shipped.
    MODEL_CATALOG_URL: 'http://127.0.0.1:9/',
    ORBIT_DRIVE_DIR: filesDir,
    ...switchedOn(filesDir),
  });
  const fixtures = censusFixtures({ run: RUN, db, sql, server, jwt });
  const { account, tenant, ok, idOf } = fixtures;

  /** A request as the runner gate takes it: B's (or A's) own credential, and the request's own headers. */
  const credentialed = (who: Holder, as: RunnerCredential | 'none', request: TenantRequest) => {
    switch (as) {
      case 'runner':
        return { bearer: who.runnerToken, headers: { ...request.headers } };
      case 'session':
        return {
          bearer: who.runnerToken,
          headers: { 'x-orbit-session-id': who.callingSessionId, 'x-orbit-session-token': who.orchestrationToken, ...request.headers },
        };
      case 'service':
        return { bearer: who.serviceToken, headers: { ...request.headers } };
      case 'none':
        return { bearer: undefined, headers: { ...request.headers } };
    }
  };
  const send = (who: Holder, as: RunnerCredential | 'none', route: string, request: TenantRequest): Promise<Reply> => {
    const { bearer, headers } = credentialed(who, as, request);
    return request.file
      ? upload(server!, methodOf(route), pathOf(route, request), { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), ...headers }, request.file, request.fields)
      : call(server!, methodOf(route), pathOf(route, request), bearer, request.body, headers);
  };

  const asRunner = (runnerId: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    call(server!, method, `/api${path}`, runnerTokenOf(runnerId, RUN), body, headers);

  /** Everything the runner gate's cases address on one account's machine, beside the first half's; in a team, the work of `who`. */
  async function runnerObjects(who: CensusAccount, of: Tenant, name: string): Promise<RunnerObjects> {
    const [ownerId, personId] = [of.userId, who.userId];
    const as = (method: string, path: string, body?: unknown) => fixtures.api(who, method, `/api${path}`, body);
    /** A session of the machine's, open and waiting, with anything more of its row set. */
    const open = async (title: string, data: Record<string, unknown> = {}) => {
      const id = await fixtures.session(ownerId, of.workspaceId, of.runnerId, `${name} ${title}`, personId);
      if (Object.keys(data).length > 0) await db.session.update({ where: { id }, data: fixtureFacts(data) });
      return id;
    };
    const turnOf = async (sessionId: string, data: Record<string, unknown>) => {
      const id = randomUUID();
      await db.conversationTurn.create({ data: { id, sessionId, seq: 1, clientTurnId: `census-${id}`, ...data } as never });
      return id;
    };
    const task = async (title: string, extra: Record<string, unknown> = {}) =>
      idOf(await as('POST', '/tasks', {
        title: `${name} ${title}`, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
        autoRunWhenReady: false, ...extra,
      }), `task ${title}`);
    const fileOf = async (where: { sessionId?: string; taskId?: string }) => {
      const id = randomUUID();
      await db.attachment.create({
        data: { id, ownerId, ...where, mimeType: 'text/plain', sizeBytes: 6, fileName: 'census.txt', data: Buffer.from('census') },
      });
      return id;
    };
    /**
     * A `file_upload` of the session's, its bytes kept: what a folder bundle is made of. Dated as the upload route dates one
     * (`uploadExpiry`): an undated upload is what the retention sweep's first tick dates a minute after the apiserver started
     * (`FileRetentionSweep.dateUndatedFiles`) — a write of A's the trap pinned on whichever request was in flight, and then
     * found again late, whenever the census was still asking by then.
     */
    const uploadOf = async (sessionId: string) => {
      const id = randomUUID();
      const sha256 = createHash('sha256').update('census').digest('hex');
      await db.fileBlob.upsert({ where: { sha256 }, create: { sha256, sizeBytes: 6, storage: 'local' }, update: {} });
      const createdAt = new Date();
      await db.attachment.create({
        data: {
          id, ownerId, sessionId, mimeType: 'text/plain', sizeBytes: 6, fileName: 'census.txt', sha256, retention: 'file_upload',
          createdAt, expiresAt: uploadExpiry(createdAt),
        },
      });
      return id;
    };
    const eventOf = (sessionId: string) =>
      db.runEvent.create({ data: { sessionId, seq: 1, type: 'assistant_text', payload: { text: 'the census was here' } } });

    // The machine stays online for the whole run — a session RUNNING on a machine that went quiet is
    // ended by the reaper, a write nobody asked for — and its workspace has a directory, as a machine's
    // does, which a transcript import needs before it reads anything else.
    await db.runner.update({ where: { id: of.runnerId }, data: { status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() + 2 * 3_600_000) } });
    await db.workspace.update({ where: { id: of.workspaceId }, data: { workDir: '/census/workspace' } });

    // ── the machine protocol's sessions ──
    const callingSessionId = await open('calling session');
    const coordinatorSessionId = await open('coordinator');
    await sql.query(`UPDATE "project" SET "coordinator_session_id" = $1 WHERE "id" = $2`, [coordinatorSessionId, of.projectId]);
    const newCoordinatorSessionId = await open('new coordinator');
    const runtimeSessionId = randomUUID();
    const machineSessionId = await open('machine session', { status: 'RUNNING', runtimeSessionId });
    const orphanSessionId = await open('orphan session', { assignedRunnerId: null });
    // ── a secret the owner entered for the machine session, and one being removed (migration 0506) ──
    // Asked by a session of its own: A's ack ends the request DONE, which queues a turn there and nowhere a case reads.
    const secretSessionId = await open('secret session', { status: 'RUNNING' });
    const secretGrant = async (state: 'PENDING_DELIVERY' | 'REMOVING'): Promise<string> => {
      const requestId = randomUUID();
      const grantId = randomUUID();
      await db.ownerRequest.create({
        data: {
          id: requestId, ownerId, askedBySessionId: secretSessionId, kind: 'SECRET', title: 'census key', why: 'census',
          state: state === 'REMOVING' ? 'DONE' : 'PENDING', resolvedAt: state === 'REMOVING' ? new Date() : null,
          secretSpec: { name: 'census key', runnerId: of.runnerId, envVar: 'CENSUS_KEY' },
        },
      });
      await db.ownerRequestSecret.create({
        data: {
          id: grantId, ownerId, requestId, runnerId: of.runnerId, sessionId: secretSessionId, name: 'CENSUS_KEY',
          exposure: 'ENV', state, expiresAt: new Date(Date.now() + 24 * 3_600_000),
          valueEnc: state === 'PENDING_DELIVERY' ? sealOwnerSecret(`census-${grantId}`, grantAad(grantId, ownerId, of.runnerId)) : null,
          endReason: state === 'REMOVING' ? 'REVOKED' : null,
        },
      });
      return grantId;
    };
    const secretGrantId = await secretGrant('PENDING_DELIVERY');
    const removingSecretGrantId = await secretGrant('REMOVING');
    // An open LANDING container exactly as LS1 writes it: no engine, no runner, provider `orbit`.
    const landingSessionId = await open('landing session', {
      sessionKind: 'LANDING', status: 'AWAITING_INPUT', provider: 'orbit', providerBuiltin: true,
      engine: null, assignedRunnerId: null, startsTaskWork: false,
    });
    const takeoverSessionId = await open('takeover session', { status: 'RUNNING' });
    const leaseOwner = randomUUID();
    const leaseGeneration = randomUUID();
    const activateSessionId = await open('activate session', { status: 'RUNNING', inboxLeaseOwner: leaseOwner, inboxLeaseGeneration: leaseGeneration });
    const inboxSessionId = await open('inbox session', { status: 'RUNNING' });
    const inboxLeaseGeneration = await sessionLease(db, inboxSessionId);
    await turnOf(inboxSessionId, { kind: 'interrupt', status: 'PENDING' });
    const turnSessionId = await open('turn session', { status: 'RUNNING' });
    const shellTurnId = await turnOf(turnSessionId, { kind: 'shell', status: 'IN_FLIGHT', content: 'true', deliveredAt: new Date() });
    const finalizeSessionId = await open('finalize session', { status: 'RUNNING' });
    const sessionAttachmentId = await fileOf({ sessionId: machineSessionId });
    const uploadedFileId = await uploadOf(machineSessionId);
    const { id: evidenceRevisionId } = await db.taskCompletionEvidence.findFirstOrThrow({ where: { taskId: of.evidenceTaskId }, select: { id: true } });
    // Cited by that revision, so that the doors reading a session's files are also asked about a file evidence cites, the
    // one thing that reaches beyond the session (FilesService.readableInSession).
    await db.attachment.update({ where: { id: sessionAttachmentId }, data: { evidenceId: evidenceRevisionId } });
    const runningTaskId = await task('task the machine is running');
    const runningTaskSessionId = await open('session running a task', { status: 'RUNNING', taskId: runningTaskId });
    const allowedApprovalId = randomUUID();
    await db.approval.create({ data: { id: allowedApprovalId, sessionId: machineSessionId, toolName: 'Bash', input: { command: 'true' }, status: 'ALLOWED' } });
    // A SubAgent run of the machine's session that ran on a workspace and runner of the account's and has ended: what
    // a delegate call's `resumeOf` names. Remote, so that the account's own resume is answered past the lookup.
    const { id: subagentRunId } = await db.subagentRun.create({ data: {
      ownerId, sessionId: machineSessionId, toolUseId: 'toolu_census_resumable', type: 'general',
      definitionSource: 'builtin', decision: {}, status: 'DONE', workspaceId: of.workspaceId, targetRunnerId: of.runnerId,
    }, select: { id: true } });
    const script = 'return 1';
    const { id: workflowRunId } = await db.subagentWorkflowRun.create({ data: {
      ownerId, sessionId: machineSessionId, toolUseId: 'toolu_census_workflow_fixture',
      name: 'review', script, scriptSha256: createHash('sha256').update(script).digest('hex'),
    }, select: { id: true } });
    // The owner's yes, in the calling session, to deleting the spare runner and the spare workspace:
    // the cards the delete doors go through on (runner-api/runner-delete-approval.ts).
    for (const [toolName, input] of [
      [RUNNER_DELETE_APPROVAL_TOOL_NAME, { runnerId: of.spare.runnerId }],
      [WORKSPACE_DELETE_APPROVAL_TOOL_NAME, { agentId: of.spare.workspaceId }],
    ] as const) {
      await db.approval.create({
        data: { sessionId: callingSessionId, toolName, input, status: 'ALLOWED', decidedAt: new Date(), decidedById: personId },
      });
    }
    // The same for the writes the census sends that name a runner: its own request, one yes each, since
    // each spends the card it finds (runner-api/runner-workspace-approval.ts). PATCH goes under both names.
    for (const [toolName, workspaceId, write] of [
      [WORKSPACE_CREATE_APPROVAL_TOOL_NAME, null, { name: 'census workspace', runnerId: of.runnerId }],
      [WORKSPACE_CREATE_APPROVAL_TOOL_NAME, null, { name: 'census agent', runnerId: of.runnerId }],
      [WORKSPACE_UPDATE_APPROVAL_TOOL_NAME, of.workspaceId, { runnerId: of.runnerId }],
      [WORKSPACE_UPDATE_APPROVAL_TOOL_NAME, of.workspaceId, { runnerId: of.runnerId }],
    ] as const) {
      await db.approval.create({
        data: {
          sessionId: callingSessionId, toolName, status: 'ALLOWED', decidedAt: new Date(), decidedById: personId,
          input: { writeSalt: 'census', writeDigest: workspaceWriteDigest('census', workspaceId, write) },
        },
      });
    }
    const artifactRequestId = await turnOf(machineSessionId, {
      kind: 'artifact', status: 'PENDING', content: JSON.stringify({ source: 'worktree', path: 'census.txt' }),
    });

    // ── jobs and operations the machine holds the claim of ──
    const codebase = await db.projectCodebase.findFirstOrThrow({ where: { projectId: of.projectId }, select: { id: true } });
    const integrationJobId = randomUUID();
    // A task of the project's own for this landing: the first half's fixture already holds a QUEUED
    // landing of the project's task, and `project_integration_job_task_inflight_key` allows one live
    // LAND_TASK a task (0281 J3) — the two were the same task until this line, which made this spec red
    // before it ran a single case (a4c1b1f8f).
    // Nothing either census holds is lost by it: each still stands up a landing of its own. The first
    // half's queued job stays on the project's task, where its Retry case names it. The two cases here
    // name this job by its id and its claim (lease owner, generation), never by its task, and the task
    // is made as `projectTaskId` is, OPEN in the same project. And it is returned with the rest
    // (`landingTaskId`), so a write naming it is still one of A's to the write trap.
    const landingTaskId = await task('task whose landing the machine holds', { projectId: of.projectId });
    await db.projectIntegrationJob.create({
      data: {
        id: integrationJobId, projectId: of.projectId, ownerId, codebaseId: codebase.id, kind: 'LAND_TASK', taskId: landingTaskId,
        serialKey: `census:${integrationJobId}`, targetRef: `refs/heads/project/${of.projectId}`, upstreamRef: 'refs/heads/main',
        sourceRef: 'refs/heads/census', state: 'RUNNING', runnerId: of.runnerId, claimLeaseOwner: leaseOwner, claimGeneration: 1n,
        claimedAt: new Date(), heartbeatAt: new Date(), startedAt: new Date(), idempotencyKey: `census:${integrationJobId}`,
      },
    });
    // A wiki repository operation of the machine's, claimed by it: the job it answers, and the row the
    // three repo-op doors name (migration 0402). Claimed as the integration job above is, so a case on it
    // carries the claim rather than an id alone.
    const wikiRepoOpId = randomUUID();
    const wikiRepoJobId = randomUUID();
    await sql.query(
      `INSERT INTO "wiki_job" ("id","owner_id","space_id","kind","state") VALUES ($1,$2,$3,'maintain','queued')`,
      [wikiRepoJobId, ownerId, of.wikiSpaceId],
    );
    await sql.query(
      `INSERT INTO "wiki_repo_op"
         ("id","job_id","owner_id","space_id","workspace_id","runner_id","kind","input","state",
          "lease_owner","claim_generation","claimed_at","heartbeat_at")
       VALUES ($1,$2,$3,$4,$5,$6,'snapshot','{}','running',$7,1,now(),now())`,
      [wikiRepoOpId, wikiRepoJobId, ownerId, of.wikiSpaceId, of.workspaceId, of.runnerId, leaseOwner],
    );
    const codexOperationId = randomUUID();
    await sql.query(
      `INSERT INTO "codex_rate_limit_reset_operation"
         ("id","owner_id","runner_id","account_fingerprint","client_request_id","provider_idempotency_key","consume_state",
          "refresh_state","claim_lease_owner","claim_generation","claimed_at","created_at","updated_at")
       VALUES ($1,$2,$3,$4,gen_random_uuid(),gen_random_uuid(),'CLAIMED','NONE',$5,1,now(),now(),now())`,
      [codexOperationId, ownerId, of.runnerId, `cxa1_${'2'.repeat(32)}`, leaseOwner],
    );
    const spareServiceTokenId = idOf(
      await asRunner(of.runnerId, 'POST', '/runner/service-tokens', { scopes: ['session:get'], ttlSeconds: 3600, workspaceId: of.workspaceId }),
      'a spare service token',
    );

    // ── sessions other sessions act on ──
    const replyRequestId = randomUUID();
    await db.sessionRequest.create({
      data: {
        id: replyRequestId, ownerId, fromSessionId: await open('asking session'), toSessionId: callingSessionId, turnId: randomUUID(),
        clientTurnId: `census-ask-${replyRequestId}`, requestPreview: 'a question', replyBy: new Date(Date.now() + 3_600_000),
      },
    });
    const [interruptSessionId, endSessionId, completedSessionId, deletedSessionId, archivedSessionId] = [
      await open('interrupted session'), await open('ended session'), await open('completed session'),
      await open('deleted session'), await open('archived session'),
    ];

    // ── the project's coordinator's items ──
    // Failures of a task of their own, which nothing is attempting. A failure is owed only while no
    // attempt at its task is in flight (`openItemOwed`, since 2e8169a0d), and the first half's fixture
    // has one in flight at `projectTaskId`: its attempt session. Hung on that task, both items were owed
    // by nobody from the moment they were made, and the escalation tick's backstop closed them a minute
    // after the apiserver started — a write of A's the trap pinned on whichever request was in flight,
    // or on none when the fixtures took longer than that minute. Returned with the rest
    // (`failedTaskId`), as `landingTaskId` is, so a write naming it is still one of A's to the trap.
    const failedTaskId = await task('task whose failure the coordinator holds', { projectId: of.projectId });
    const coordinatorItem = (title: string) =>
      db.projectOpenItem.create({
        data: {
          projectId: of.projectId, ownerId, kind: 'TASK_FAILED', state: 'OPEN', assignee: 'COORDINATOR', assigneeReason: 'DEFAULT',
          taskId: failedTaskId, dedupeKey: `TF:${failedTaskId}:${randomUUID()}`, title,
          payload: { how: 'RUN_FAILED', chain: { failuresInChain: 1, limit: 3 } }, waitingSince: new Date(), assignedAt: new Date(),
        } as never,
        select: { id: true },
      });
    const coordinatorItemId = (await coordinatorItem('Task failed, for the census to resolve')).id;
    const handOverItemId = (await coordinatorItem('Task failed, for the census to hand over')).id;
    // Asked here rather than left to the clock, which answers it only once the trap is set, and only
    // when the fixtures were quicker than its minute.
    assert.deepEqual(
      [...await openItemsNoLongerOwed(db, [coordinatorItemId, handOverItemId])], [],
      'an item nobody owes is closed by the backstop on its next tick, mid-census',
    );

    // ── a watch the calling session observes, providers by slug, a task in the list ──
    const watchId = idOf(
      await asRunner(of.runnerId, 'POST', '/runner/watches', {
        predicateVersion: 1, predicate: { kind: 'ALL', over: 'ALL_TARGETS', leaf: 'TASK_TERMINAL' }, targets: [{ kind: 'TASK', id: of.taskId }],
      }, { 'x-orbit-session-id': callingSessionId }),
      'a watch of the calling session',
    );
    // Not due again until it expires: the evaluator's own clock writes nothing while the census runs.
    await sql.query(`UPDATE "watch" SET "next_evaluate_at" = "expires_at" WHERE "id" = $1`, [watchId]);
    const slugOf = async (id: string) => (await db.modelProvider.findUniqueOrThrow({ where: { id }, select: { slug: true } })).slug;
    const listTaskId = await task('listed task');
    await db.task.update({ where: { id: listTaskId }, data: { listId: of.listId } });
    const verifiedTaskId = await task('verified task', { projectId: of.projectId });
    const verifierTaskId = await task('verifier task', {
      projectId: of.projectId, verifiesTaskId: verifiedTaskId, completionCriterion: 'VERIFICATION',
      acceptanceCommand: undefined, acceptanceExpectedExitCode: undefined,
    });

    // ── a task confirmed by its owner: its run, the run's request, and the session reviewing it ──
    const confirmTaskId = await task('confirmed task', {
      completionCriterion: 'OWNER_CONFIRMED', ownerConfirmationReason: 'DEPLOY',
      acceptanceCommand: undefined, acceptanceExpectedExitCode: undefined,
    });
    const confirmRunSessionId = await open('confirmed task run', { taskId: confirmTaskId });
    const confirmRequestId = randomUUID();
    await db.taskOwnerConfirmationRequest.create({
      data: { id: confirmRequestId, taskId: confirmTaskId, ownerId, sessionId: confirmRunSessionId, turnId: randomUUID() },
    });
    const reviewerSessionId = await open('reviewer');
    await db.taskOwnerConfirmationReview.create({
      data: {
        requestId: confirmRequestId, taskId: confirmTaskId, ownerId, reviewerKind: 'TASK_CREATOR', reviewerSessionId,
        windowSeconds: 3600, dueAt: new Date(Date.now() + 3_600_000),
      },
    });

    // ── the wiki: a workspace bound to the space, a session in it, and an import job of the space's ──
    ok(await as('POST', `/wiki/spaces/${of.wikiSpaceId}/workspaces`, { workspaceId: of.workspaceId }), 'binding the space');
    const wikiSessionId = await open('wiki session');
    // ── an Ask: a session of the machine's in no workspace, made an Ask by its INSERT (0850's guard refuses an UPDATE) ──
    const helpAskSessionId = randomUUID();
    await db.session.create({
      data: {
        id: helpAskSessionId, title: `${name} help ask`, prompt: 'Why is my machine offline?', ownerId, creatorId: personId, requestedById: personId,
        assignedRunnerId: of.runnerId, engine: 'claude', helpAsk: { page: null },
      },
    });
    const wikiImportJobId = randomUUID();
    await db.wikiJob.create({
      data: { id: wikiImportJobId, ownerId, spaceId: of.wikiSpaceId, kind: 'import', input: {}, state: 'succeeded', report: {}, endedAt: new Date() },
    });

    // ── what the account shares: a session, a task and a project, each with something under it ──
    const sharedSessionId = await open('shared session');
    await eventOf(sharedSessionId);
    const sharedSessionAttachmentId = await fileOf({ sessionId: sharedSessionId });
    const sharedTaskId = await task('shared task');
    const sharedTaskRunSessionId = await open('shared task run', { taskId: sharedTaskId });
    await eventOf(sharedTaskRunSessionId);
    const sharedTaskAttachmentId = await fileOf({ taskId: sharedTaskId });
    const sharedProjectId = idOf(
      await as('POST', '/projects', { title: `${name} shared project`, acceptanceCriteriaItems: [{ text: 'shared', verificationMethod: 'read it' }] }),
      'a shared project',
    );
    const sharedProjectTaskId = await task('shared project task', { projectId: sharedProjectId });
    const sharedProjectRunSessionId = await open('shared project run', { taskId: sharedProjectTaskId });
    await eventOf(sharedProjectRunSessionId);
    const sharedProjectAttachmentId = await fileOf({ taskId: sharedProjectTaskId });

    // ── the drive door: a staging of this machine's holding one chunk of content no other account has, an empty one a
    // commit names, a commit's answer, and two files to move and to delete. The chunk's bytes are not kept: its
    // owner is answered 410 for them, which is the route's own answer and not a refusal.
    const driveChunkSha256 = createHash('sha256').update(`census drive chunk of ${name} ${ownerId}`).digest('hex');
    await db.fileBlob.upsert({ where: { sha256: driveChunkSha256 }, create: { sha256: driveChunkSha256, sizeBytes: 6, storage: 'local' }, update: {} });
    const driveStagingOf = async () =>
      (await db.driveStaging.create({ data: { ownerId, source: 'TOOL', entryId: of.driveFileId, runnerId: of.runnerId } })).id;
    const driveStagingId = await driveStagingOf();
    await db.driveStagingChunk.create({ data: { stagingId: driveStagingId, idx: 0, ownerId, sha256: driveChunkSha256, sizeBytes: 6 } });
    const driveCommitStagingId = await driveStagingOf();
    const driveCommitId = `census-commit-${name}-${randomUUID()}`;
    await db.driveCommit.create({ data: { ownerId, commitId: driveCommitId, entryId: of.driveFileId, result: { census: true } } });
    const drive = new DriveService(db as never);
    const driveMoveFileId = (await drive.createFile(ownerId, { parentId: of.driveFolderId, name: 'census to move.txt' })).id;
    const driveDeleteFileId = (await drive.createFile(ownerId, { parentId: of.driveFolderId, name: 'census to delete.txt' })).id;
    const driveSyncId = (await db.driveSync.create({ data: { ownerId, runnerId: of.runnerId, sourceName: 'census', destPath: '/census' } })).id;

    return {
      driveStagingId, driveCommitStagingId, driveChunkSha256, driveCommitId, driveMoveFileId, driveDeleteFileId, driveSyncId,
      callingSessionId, coordinatorSessionId, newCoordinatorSessionId, machineSessionId, runtimeSessionId, orphanSessionId,
      landingSessionId,
      takeoverSessionId, activateSessionId, leaseOwner, leaseGeneration, inboxSessionId, inboxLeaseGeneration, turnSessionId, shellTurnId,
      finalizeSessionId, sessionAttachmentId, uploadedFileId, evidenceRevisionId, runningTaskId, runningTaskSessionId, allowedApprovalId,
      subagentRunId, workflowRunId, artifactRequestId, integrationJobId, landingTaskId, secretGrantId, removingSecretGrantId,
      codexOperationId, wikiRepoOpId, spareServiceTokenId, replyRequestId, interruptSessionId, endSessionId, completedSessionId,
      deletedSessionId, archivedSessionId, coordinatorItemId, handOverItemId, failedTaskId, watchId, verifierTaskId, verifiedTaskId,
      providerSlug: await slugOf(of.providerId), spareProviderSlug: await slugOf(of.spare.providerId), listTaskId,
      confirmTaskId, confirmRunSessionId, confirmRequestId, reviewerSessionId, wikiSessionId, helpAskSessionId,
      wikiImportJobId, sharedSessionId, sharedSessionAttachmentId, sharedTaskId,
      sharedTaskRunSessionId, sharedTaskAttachmentId, sharedProjectId, sharedProjectTaskId, sharedProjectRunSessionId,
      sharedProjectAttachmentId,
    };
  }

  /** What the account holds to reach its machine and its links with: its credentials, and its links' tokens. */
  async function holder(who: CensusAccount, of: RunnerTenant): Promise<Holder> {
    const name = who.email.split('@')[0];
    const as = (method: string, path: string, body?: unknown) => fixtures.api(who, method, `/api${path}`, body);
    const tokenOf = async (path: string, include: Record<string, boolean>, what: string) => {
      const reply = ok(await as('PUT', path, { include, expiresAt: null }), what);
      assert.equal(typeof reply.json.token, 'string', `${what} answered no token: ${reply.text}`);
      return reply.json.token as string;
    };
    const other = async (kind: SharedLinkKind) => {
      if (kind === 'session') return tokenOf(`/sessions/${await fixtures.session(of.userId, of.workspaceId, of.runnerId, `${name} other shared session`, who.userId)}/share`, {}, 'another session link');
      if (kind === 'task') {
        const taskId = idOf(await as('POST', '/tasks', {
          title: `${name} other shared task`, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false,
        }), 'another shared task');
        return tokenOf(`/tasks/${taskId}/share`, { conversations: true, commentsAndFiles: true }, 'another task link');
      }
      const projectId = idOf(
        await as('POST', '/projects', { title: `${name} other shared project`, acceptanceCriteriaItems: [{ text: 'other', verificationMethod: 'read it' }] }),
        'another shared project',
      );
      return tokenOf(`/projects/${projectId}/share`, { taskPages: true, conversations: true, commentsAndFiles: true }, 'another project link');
    };
    const credential = ok(
      await asRunner(of.runnerId, 'POST', `/runner/sessions/${of.runner.callingSessionId}/orchestration-credential`),
      'an orchestration credential',
    ).json.orchestrationToken as string;
    const service = ok(
      await asRunner(of.runnerId, 'POST', '/runner/service-tokens', {
        scopes: ['session:get', 'session:list', 'session:send', 'session:create'], ttlSeconds: 3600, workspaceId: of.workspaceId,
      }),
      'a service token',
    ).json.token as string;
    return {
      account: who,
      runnerToken: runnerTokenOf(of.runnerId, RUN),
      callingSessionId: of.runner.callingSessionId,
      orchestrationToken: credential,
      serviceToken: service,
      links: {
        session: await tokenOf(`/sessions/${of.runner.sharedSessionId}/share`, {}, 'a session link'),
        task: await tokenOf(`/tasks/${of.runner.sharedTaskId}/share`, { conversations: true, commentsAndFiles: true }, 'a task link'),
        project: await tokenOf(`/projects/${of.runner.sharedProjectId}/share`, { taskPages: true, conversations: true, commentsAndFiles: true }, 'a project link'),
      },
      otherLinks: { session: await other('session'), task: await other('task'), project: await other('project') },
    };
  }

  const runnerTenant = async (who: CensusAccount, name: string): Promise<RunnerTenant> => {
    const base = await tenant(who, name);
    return { ...base, runner: await runnerObjects(who, base, name) };
  };

  const userA = await account('a', 'ADMIN');
  const userB = await account('b', 'MEMBER');
  const a = await runnerTenant(userA, 'a');
  const b = await runnerTenant(userB, 'b');
  // B's twin, for what an id that names nothing is answered: a request of B's own changes B's own
  // objects, so the request it is compared with goes to an account that has had the same done to it.
  const userB2 = await account('b2', 'MEMBER');
  const b2 = await runnerTenant(userB2, 'b2');
  const [holderA, holderB, holderB2] = [await holder(userA, a), await holder(userB, b), await holder(userB2, b2)];

  // A team of two. M's work there is shared with it; O's, on a machine of its own, is private.
  const userM = await account('m', 'ADMIN');
  const userO = await account('o', 'ADMIN');
  const teamId = await fixtures.team('t', [[userM, 'OWNER'], [userO, 'OWNER']]);
  const [mInTeam, oInTeam] = [userM, userO].map((who): CensusAccount => ({ ...who, accountId: teamId }));
  const share = async (who: CensusAccount, visibility: 'TEAM' | 'PRIVATE') => {
    for (const table of ['session', 'task', 'project', 'schedule']) {
      await sql.query(`UPDATE "${table}" SET visibility = $1 WHERE owner_id = $2 AND requested_by_id = $3`, [visibility, teamId, who.userId]);
    }
  };
  const teams = await runnerTenant(mInTeam, 't');
  const privateBase = await fixtures.privateSet(oInTeam, 'h', teams);
  const h: RunnerPrivateSet = { ...privateBase, runner: await runnerObjects(oInTeam, privateBase, `${PRIVATE_WORD} h`) };
  const [holderM, holderO] = [await holder(mInTeam, teams), await holder(oInTeam, h)];
  await share(mInTeam, 'TEAM');
  // Asked for by a session of M's while O's task was shared, for the list of its watches to leave out.
  await db.watch.create({ data: {
    ownerId: teamId, observerType: 'SESSION', observerSessionId: teams.runner.callingSessionId, predicate: {}, action: 'RESUME_SESSION',
    expiresAt: new Date(Date.now() + 86_400_000), targets: { create: [{ targetKind: 'TASK', targetResourceId: h.taskId }] },
  } });
  /** M's agent on the machine that hosts h: a session of M's there, with that machine's credentials. */
  const mBesideId = await fixtures.session(teamId, h.workspaceId, h.runnerId, "M's session on the machine that hosts h", userM.userId);
  const mBesideH: Holder = {
    ...holderM, runnerToken: holderO.runnerToken, serviceToken: holderO.serviceToken, callingSessionId: mBesideId,
    orchestrationToken: ok(await asRunner(h.runnerId, 'POST', `/runner/sessions/${mBesideId}/orchestration-credential`), "M's credential there").json.orchestrationToken,
  };

  // Each account's confirmation review is delivered to its reviewer by the server's own minute tick
  // (tasks.service.ts, confirmationReviews.deliverPendingFor), a write of that account's nobody asks for. It is
  // let happen here, before the trap, so that it cannot land inside whichever phase the tick falls in; a review
  // already delivered is not delivered again (owner-confirmation-review.service.ts, deliver).
  const reviews = [a, b, b2, teams, h].map((x) => x.runner.confirmRequestId);
  for (const deadline = Date.now() + 90_000; ;) {
    const delivered = await db.taskOwnerConfirmationReview.count({ where: { requestId: { in: reviews }, delivery: 'DELIVERED' } });
    if (delivered === reviews.length) break;
    assert.ok(Date.now() < deadline, `the server's tick delivered ${delivered} of ${reviews.length} confirmation reviews in 90 s`);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }

  // ── the write trap ─────────────────────────────────────────────────────────────────────────
  await sql.query(WRITE_TRAP);
  const mark = async (): Promise<bigint> =>
    BigInt((await sql.query<{ seq: string }>(`SELECT coalesce(max("seq"), 0)::text AS "seq" FROM "tenant_census_write"`)).rows[0].seq);
  /** Every row written since `since`, as a person reads it: A's and B's ids spelled <A> and <B>. */
  const writtenSince = async (since: bigint) =>
    (await sql.query<{ tbl: string; op: string; row: unknown }>(
      `SELECT "tbl", "op", "row" FROM "tenant_census_write" WHERE "seq" > $1 ORDER BY "seq"`,
      [since.toString()],
    )).rows.map((w) => `${w.op} ${w.tbl} ${JSON.stringify(w.row).split(userA.userId).join('<A>').split(userB.userId).join('<B>')}`);
  const shown = (written: string[]) => written.map((row) => row.slice(0, 300));
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** Resolves once nothing has been written for three seconds. */
  const quietened = async () => {
    // A watch whose task a request wrote is evaluated every minute from then on: not until it expires, as it was made.
    await sql.query(`UPDATE "watch" SET "next_evaluate_at" = "expires_at" WHERE "next_evaluate_at" IS NOT NULL`);
    for (let quiet = 0, last = await mark(); quiet < 3;) {
      await sleep(1_000);
      const now = await mark();
      quiet = now === last ? quiet + 1 : 0;
      last = now;
    }
  };
  await takeSingletonSweeps(sql, db);
  // Quiet before anything is asked: what making the fixtures set going has finished writing.
  await quietened();

  /** One request, and every row the database recorded while it was answered. */
  const sent = async (who: Holder, as: RunnerCredential | 'none', route: string, request: TenantRequest) => {
    const before = await mark();
    const reply = await send(who, as, route, request);
    await sleep(25);
    return { reply, written: await writtenSince(before) };
  };

  /**
   * Every id of a set, as a row would spell it: what a write of somebody else's must never name. Not the engine's own
   * id for its conversation: that names no row of its, and a session of B's importing a copy of the same
   * transcript carries the same one, as it should.
   */
  const idsOf = (set: RunnerTenant, but: Partial<Tenant> = {}): Set<string> => {
    const ids = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(value)) ids.add(value).add(uuidToBase62(value.slice(0, 36)));
      else if (value && typeof value === 'object') Object.values(value).forEach(collect);
    };
    collect({ ...set, ...but, runner: { ...set.runner, runtimeSessionId: null } });
    return ids;
  };
  const idsOfA = idsOf(a);
  /**
   * B's own run events, as B's machine reported them (`run_event` rows of a session of B's): the turn id
   * an event names is the machine's word, kept beside the event with no foreign key, and every reader of
   * events by turn reads them under their own session (runner-api.controller.ts events). It is B's record
   * of what B sent, and links nothing; it is not a write of A's.
   */
  const sessionsOf = async (who: CensusAccount) =>
    new Set((await db.session.findMany({ where: { requestedById: who.userId }, select: { id: true } })).map((row) => row.id));
  const ownRunEvent = (row: string, sessions: ReadonlySet<string>) => {
    const session = /^INSERT run_event .*"session_id":"([0-9a-f-]{36})"/.exec(row)?.[1];
    return session !== undefined && sessions.has(session);
  };
  const sessionsOfB = await sessionsOf(userB);
  const namingA = (written: string[]) =>
    shown(written.filter((row) => !ownRunEvent(row, sessionsOfB) && (row.includes('<A>') || [...idsOfA].some((id) => row.includes(id)))));

  /** A tenant whose every object is one nobody has: a fresh id each, the same id each time it is read. */
  const nobody = (): RunnerTenant => {
    const proxy = (): object => {
      const cache = new Map<PropertyKey, unknown>();
      return new Proxy({}, {
        get: (_, key) => {
          if (!cache.has(key)) cache.set(key, key === 'spare' || key === 'runner' ? proxy() : randomUUID());
          return cache.get(key);
        },
      });
    };
    return proxy() as RunnerTenant;
  };

  // ── (1) B's credentials on A's objects: answered as nothing, and nothing of A's written ─────────
  const cases = Object.entries(RUNNER_ISOLATION_CASES) as Array<[string, RunnerCase]>;
  let attacked = await mark();
  for (const [route, kase] of cases) {
    for (const as of kase.as) {
      await t.test(`${route} as ${as}: B on A's is answered as on nothing, and writes nothing of A's`, async () => {
        const { reply, written } = await sent(holderB, as, route, kase.request(a, b));
        const control = await sent(holderB, as, route, kase.request(nobody(), b));
        assert.deepEqual(
          { answer: answerOf(reply), writtenOfA: namingA(written) },
          { answer: answerOf(control.reply), writtenOfA: [] },
        );
      });
    }
  }
  await t.test('nothing B asked of A\'s objects wrote anything of A\'s late either', async () => {
    await sleep(2_000);
    assert.deepEqual(namingA(await writtenSince(attacked)), []);
  });

  // ── (1b) B's own parent, A's child: a check on the parent alone lets this through ─────────────
  attacked = await mark();
  /** The request on B's own objects with A's in the nested params — or, given one, an id that names nothing. */
  const crossed = (kase: RunnerCase, nobodyId?: string): TenantRequest => {
    const own = kase.request(b, b);
    const theirs = kase.request(a, b);
    const params = { ...own.params };
    for (const nested of kase.nested ?? []) params[nested] = nobodyId ?? theirs.params[nested];
    return { ...own, params };
  };
  for (const [route, kase] of cases) {
    if (!kase.nested) continue;
    for (const as of kase.as) {
      await t.test(`${route} as ${as}: B on its own with A's ${kase.nested.join(', ')} writes nothing of A's and is answered as on nothing`, async () => {
        const { reply, written } = await sent(holderB, as, route, crossed(kase));
        const control = await sent(holderB, as, route, crossed(kase, randomUUID()));
        assert.deepEqual(
          { answer: answerOf(reply), writtenOfA: namingA(written) },
          { answer: answerOf(control.reply), writtenOfA: [] },
        );
      });
    }
  }

  // ── (1c) B's own request with A's object in a field of its query, headers or body ────────────
  const fieldCases = Object.entries(RUNNER_ISOLATION_FIELD_CASES);
  const routeOfField = (key: string) => key.split(' ').slice(0, 2).join(' ');
  /**
   * B's request while another transaction holds a row of A's — FOR KEY SHARE, the mode a session
   * starting on a task or a progress report takes. Answered before the hold ends, or it waited on it.
   */
  const whileHeld = async ([table, id]: readonly [string, string], ask: () => Promise<{ reply: Reply; written: string[] }>) => {
    const held = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
    await held.connect();
    try {
      await held.query('BEGIN');
      const row = await held.query(`SELECT 1 FROM "${table}" WHERE "id" = $1 FOR KEY SHARE`, [id]);
      assert.equal(row.rowCount, 1, `no ${table} ${id} of A's to hold`);
      const asked = ask();
      const first = await Promise.race([asked.then(() => 'answered'), sleep(5_000).then(() => 'still waiting on A\'s row')]);
      await held.query('ROLLBACK');
      return { ...(await asked), whileHeld: first };
    } finally {
      await held.end().catch(() => undefined);
    }
  };
  for (const [key, kase] of fieldCases) {
    // One tenant of nothing per case, as B names the same objects of A's under every credential: a request
    // that leaves something of its own behind — an import, say — meets it again on the next, on both sides.
    const nothing = nobody();
    for (const as of kase.as) {
      await t.test(`${key} as ${as}: B's own request with A's in it writes nothing of A's and is answered as with nothing`, async () => {
        const route = routeOfField(key);
        const { reply, written } = await sent(holderB, as, route, kase.request(a, b));
        const control = await sent(holderB2, as, route, kase.request(nothing, b2));
        assert.deepEqual(
          { answer: answerOf(reply), writtenOfA: namingA(written) },
          { answer: answerOf(control.reply), writtenOfA: [] },
        );
      });
      if (!kase.heldRow) continue;
      await t.test(`${key} as ${as}: while A's ${kase.heldRow(a)[0]} is held, B's own request with A's in it neither waits for it nor is answered otherwise`, async () => {
        const route = routeOfField(key);
        const held = await whileHeld(kase.heldRow!(a), () => sent(holderB, as, route, kase.request(a, b)));
        const control = await sent(holderB2, as, route, kase.request(nothing, b2));
        assert.deepEqual(
          { answered: held.whileHeld, answer: answerOf(held.reply), writtenOfA: namingA(held.written) },
          { answered: 'answered', answer: answerOf(control.reply), writtenOfA: [] },
        );
      });
    }
  }

  // ── (1d) another link's token with A's object in it ───────────────────────────────────────────
  for (const [route, kase] of Object.entries(SHARED_ISOLATION_CASES)) {
    for (const [kind, request] of Object.entries(kase.through) as Array<[SharedLinkKind, NonNullable<SharedCase['through'][SharedLinkKind]>]>) {
      const through: Array<[string, string]> = [
        [`B's ${kind} link`, holderB.links[kind]],
        [`another ${kind} link of A's`, holderA.otherLinks[kind]],
      ];
      for (const [what, token] of through) {
        await t.test(`${route}: through ${what}, A's is answered as nothing and writes nothing of A's`, async () => {
          const { reply, written } = await sent(holderB, 'none', route, request(a, token));
          const control = await sent(holderB, 'none', route, request(nobody(), token));
          assert.deepEqual(
            { answer: answerOf(reply), writtenOfA: namingA(written) },
            { answer: answerOf(control.reply), writtenOfA: [] },
          );
        });
      }
    }
  }
  await t.test('nothing asked with A\'s ids in it wrote anything of A\'s late either', async () => {
    await sleep(2_000);
    assert.deepEqual(namingA(await writtenSince(attacked)), []);
  });

  // ── (2) the same requests from the owners: answered by the route ─────────────────────────────
  // Deletes last, and a path's deeper deletes before its shallower ones, so that no case takes away
  // what a later one asks for. Each owner's answer is held against the same request on an id that
  // names nothing, asked first: a request every id is refused alike reaches no object, so it would
  // prove nothing about B's.
  const answeredByTheRoute = (reply: Reply, nothing: Reply) => {
    if (listsRemoved(reply)) return assert.ok(listsRemoved(nothing), nothing.text.slice(0, 600));
    assert.ok(![401, 403, 404].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
    assert.notEqual(answerOf(reply), answerOf(nothing), `answered as an id that names nothing: ${reply.text.slice(0, 600)}`);
  };
  /**
   * The three writes the control plane cards by caller (`tasks/task-write-approval.ts`): on the
   * machine credential they require the acting session and its answered card, so a request that
   * names no session is refused by POLICY before the route reads any id — for the owner and for a
   * stranger alike. Their tenancy is still held here: (1) proves B's request writes nothing of A's
   * and is answered exactly as B's own request naming nothing, and this branch proves the owner's
   * uncarded request is that same policy refusal rather than an id-dependent answer. The owner's
   * legitimate path — its session plus its answered card — is
   * `tasks/task-write-approval.pg.spec.ts`'s.
   */
  const CARDED_WRITES = new Set([
    'POST /runner/tasks',
    'POST /runner/tasks/batch-create',
    'POST /runner/task-lists/:id/dag-apply',
  ]);
  const answeredByThePolicy = (route: string, reply: Reply, nothing: Reply) => {
    if (listsRemoved(reply)) return assert.ok(listsRemoved(nothing), nothing.text.slice(0, 600));
    assert.equal(reply.status, 403, `${route} answered ${reply.status}: ${reply.text.slice(0, 600)}`);
    assert.equal(reply.json?.code, 'TASK_WRITE_NEEDS_OWNER_CARD', `${route}: ${reply.text.slice(0, 600)}`);
    // The same code for an id that names nothing: the refusal turns on the caller's credential, not
    // on whether the id exists, so no id-dependent answer leaks through it.
    assert.deepEqual(
      [nothing.status, nothing.json?.code],
      [reply.status, reply.json?.code],
      `${route} was answered differently for an id that names nothing`,
    );
  };
  const depth = (route: string) => route.split('/').length;
  const ordered = [...cases].sort(([x], [y]) => {
    const dx = methodOf(x) === 'DELETE' ? 1 : 0;
    const dy = methodOf(y) === 'DELETE' ? 1 : 0;
    return dx - dy || (dx ? depth(y) - depth(x) : 0);
  });
  for (const [route, kase] of ordered) {
    for (const as of kase.as) {
      const controls: Array<[string, Holder, RunnerTenant]> = [['A on its own', holderA, a]];
      if (kase.nested) controls.push(['B on its own', holderB, b]);
      for (const [what, who, own] of controls) {
        await t.test(`${route} as ${as}: ${what} is ${
          CARDED_WRITES.has(route) ? 'refused by the write policy, as an id that names nothing is' : 'answered by the route'
        }`, async () => {
          const nothing = await send(who, as, route, kase.request(nobody(), own));
          const reply = await send(who, as, route, kase.request(own, own));
          if (CARDED_WRITES.has(route)) answeredByThePolicy(route, reply, nothing);
          else answeredByTheRoute(reply, nothing);
        });
      }
    }
  }
  for (const [key, kase] of fieldCases) {
    for (const as of kase.as) {
      await t.test(`${key} as ${as}: B's own request with its own in it is ${
        CARDED_WRITES.has(routeOfField(key)) ? 'refused by the write policy' : 'answered by the route'
      }`, async () => {
        const reply = await send(holderB, as, routeOfField(key), kase.request(b, b));
        if (CARDED_WRITES.has(routeOfField(key))) {
          const nothing = await send(holderB, as, routeOfField(key), kase.request(nobody(), b));
          answeredByThePolicy(routeOfField(key), reply, nothing);
          return;
        }
        assert.ok(![401, 403, 404].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
      });
    }
  }
  for (const [route, kase] of Object.entries(SHARED_ISOLATION_CASES)) {
    for (const [kind, request] of Object.entries(kase.through) as Array<[SharedLinkKind, NonNullable<SharedCase['through'][SharedLinkKind]>]>) {
      await t.test(`${route}: A through its own ${kind} link is answered by the route`, async () => {
        const nothing = await send(holderA, 'none', route, request(nobody(), holderA.links[kind]));
        answeredByTheRoute(await send(holderA, 'none', route, request(a, holderA.links[kind])), nothing);
      });
    }
  }

  // ── (3) O's private work, to the rest of the team's agents and machines ──────────────────────
  const refused = (reply: Reply) => reply.status === 403 || reply.status === 404 || listsRemoved(reply);
  /** Whether an answer says a word of the private set. A search gives back what it was asked for. */
  const tells = (reply: Reply) => reply.text.replace(`"q":"${PRIVATE_WORD}"`, '').includes(PRIVATE_WORD);
  type Ask = readonly [what: string, ask: () => Promise<Reply>];
  /** The requests a few at a time: each answer, in their order, and every row written while they were asked or just after. */
  const sweep = async (asks: readonly Ask[]) => {
    const since = await mark();
    const replies: Reply[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: 8 }, async () => {
      for (let at = next++; at < asks.length; at = next++) replies[at] = await asks[at][1]();
    }));
    await sleep(2_000);
    return { replies, written: shown(await writtenSince(since)) };
  };
  const faultsIn = (asks: readonly Ask[], replies: readonly Reply[], wrong: (reply: Reply) => boolean) =>
    asks.flatMap(([what], at) => (wrong(replies[at]) ? [`${what}: ${replies[at].status} ${replies[at].text.slice(0, 300)}`] : []));

  await t.test("the census's list of what is work is the database's on this side too: every one of h's runner objects on it is hidden from M, and no other, nor any of the team's", async () => {
    const hiddenIn = async (of: RunnerTenant) => (await Promise.all(Object.entries(of.runner).map(async ([key, value]) =>
      /^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(value) && await reachesHidden(db, { ownerId: teamId, people: [userM.userId] }, [value]) ? [`runner.${key}`] : []))).flat();
    assert.deepEqual((await hiddenIn(h)).sort(), [...WORK_OBJECTS].filter((key) => key.startsWith('runner.')).sort());
    assert.deepEqual(await hiddenIn(teams), []);
  });

  /** What an agent calls and the door decides; the rest past the gate is the machine's, or has a rule of its own. */
  const byAgents = new Set((await agentRoutes()).map(({ route }) => route).filter((route) => !LEFT_TO_THE_ROUTE.includes(route)));
  /** The request as an agent in this session sends it, whichever of its own sessions the case has act. */
  const from = (sessionId: string, request: TenantRequest): TenantRequest => ({
    ...request,
    headers: { ...request.headers, 'x-orbit-caller-session': sessionId, ...(request.headers?.['x-orbit-session-id'] && { 'x-orbit-session-id': sessionId }) },
  });
  const fromNobody = (request: TenantRequest): TenantRequest => {
    const { 'x-orbit-session-id': _, ...headers } = request.headers ?? {};
    return { ...request, headers };
  };
  const byHand = Object.entries(PRIVATE_ROW_CASES).filter(([route]) => route.includes(' /runner/'));
  /** A field that names work. Not a clientTurnId that is spelled as an item's: it is refused by its spelling, whatever it names. */
  const namesWorkInAField = ([key, kase]: (typeof fieldCases)[number]) => !key.endsWith(' body clientTurnId') && workNamedBy(kase.request as never).length > 0;

  await t.test("M's agent and a call nobody is behind are answered 404 or 403 to every request that names O's private work or a row under it, on its own machine too, and write nothing", async (st) => {
    const asks: Ask[] = [
      ...cases.filter(([route]) => byAgents.has(route) && namesWork(route)).flatMap(([route, kase]) => kase.as.flatMap((as): Ask[] => {
        const request = kase.request(h, teams);
        return as === 'service' ? [[`${route} as service`, () => send(mBesideH, as, route, fromNobody(request))]] : [
          [`${route} as ${as}`, () => send(mBesideH, as, route, from(mBesideId, request))],
          ...(as === 'runner' ? [[`${route} from nobody`, () => send(mBesideH, as, route, fromNobody(request))] as Ask] : []),
        ];
      })),
      ...cases.filter(([route, kase]) => byAgents.has(route) && kase.nested && namesWork(route)).flatMap(([route, kase]) => kase.as.map((as): Ask => {
        const [own, theirs] = [kase.request(teams, teams), kase.request(h, teams)];
        const params = { ...own.params, ...Object.fromEntries(kase.nested!.map((param) => [param, theirs.params[param]])) };
        return [`${route} as ${as}, under the team's own`, () => send(holderM, as, route, { ...own, params })];
      })),
      ...fieldCases.filter(namesWorkInAField).filter(([key]) => byAgents.has(routeOfField(key))).flatMap(([key, kase]) => kase.as.map((as): Ask =>
        [`${key} as ${as}`, () => send(holderM, as, routeOfField(key), kase.request(h, teams))])),
      ...byHand.filter(([route]) => byAgents.has(route)).flatMap(([route, request]): Ask[] => [
        [`${route} as session`, () => send(mBesideH, 'session', route, request(h))],
        [`${route} from nobody`, () => send(mBesideH, 'runner', route, request(h))],
      ]),
    ];
    await quietened();
    const { replies, written } = await sweep(asks);
    // A service token notes when it was last used, on every request.
    const wrote = written.filter((row) => !row.startsWith('UPDATE service_token '));
    assert.deepEqual({ faults: faultsIn(asks, replies, (reply) => !refused(reply)), wrote }, { faults: [], wrote: [] });
    st.diagnostic(`${asks.length} requests`);
  });

  // The rest: the machine that hosts a session is told of it, and no other machine of the team is.
  const idsOfH = idsOf(h, { userId: '' });
  const sessionsOfM = await sessionsOf(userM);
  /** Less a watch evaluated again because an event of M's named its task: it reads the task afresh, and M's word decides nothing (watch-evaluator.service.ts). */
  const namingH = (written: string[]) =>
    shown(written.filter((row) => !ownRunEvent(row, sessionsOfM) && !row.startsWith('UPDATE watch ') && [...idsOfH].some((id) => row.includes(id))));
  const theMachines = [
    ...cases.filter(([route]) => !byAgents.has(route) && namesWork(route))
      .flatMap(([route, kase]) => kase.as.map((as) => ({ route, what: `${route} as ${as}`, as, request: (of: RunnerPrivateSet) => kase.request(of, teams) }))),
    ...cases.filter(([route, kase]) => !byAgents.has(route) && kase.nested && namesWork(route)).flatMap(([route, kase]) => kase.as.map((as) => ({
      route, what: `${route} as ${as}, under the team's own`, as,
      request: (of: RunnerPrivateSet): TenantRequest => {
        const [own, theirs] = [kase.request(teams, teams), kase.request(of, teams)];
        return { ...own, params: { ...own.params, ...Object.fromEntries(kase.nested!.map((param) => [param, theirs.params[param]])) } };
      },
    }))),
    ...byHand.filter(([route]) => !byAgents.has(route)).map(([route, request]) => ({ route, what: route, as: 'session' as const, request })),
    ...fieldCases.filter(namesWorkInAField).filter(([key]) => !byAgents.has(routeOfField(key)))
      .flatMap(([key, kase]) => kase.as.map((as) => ({ route: routeOfField(key), what: `${key} as ${as}`, as, request: (of: RunnerPrivateSet) => kase.request(of, teams) }))),
  ];
  for (const { route, what, as, request } of theMachines) {
    await t.test(`${what}: another machine of the team is refused O's private work, or answered as on nothing, and writes nothing of it`, async () => {
      const { reply, written } = await sent(holderM, as, route, request(h));
      const control = await sent(holderM, as, route, request(nobody() as RunnerPrivateSet));
      // A claim it does not hold and a session the platform drives are 409. A worktree whose session the team still has is not one to remove.
      const kept = route === 'POST /runner/sessions/worktrees-removable' && reply.status === 201
        && ['removable', 'resumable', 'ended'].every((list) => Array.isArray(reply.json?.[list]) && reply.json[list].length === 0);
      if (!refused(reply) && reply.status !== 409 && !kept) assert.equal(answerOf(reply), answerOf(control.reply));
      assert.deepEqual({ tells: tells(reply), writtenOfH: namingH(written) }, { tells: false, writtenOfH: [] });
    });
  }

  // A share link reads for nobody: it opens what it was made for, and says no more of the team than that.
  for (const [route, kase] of Object.entries(SHARED_ISOLATION_CASES)) {
    for (const [kind, request] of Object.entries(kase.through) as Array<[SharedLinkKind, NonNullable<SharedCase['through'][SharedLinkKind]>]>) {
      await t.test(`${route}: through a ${kind} link of the team's, O's private work is answered as nothing, and the link's own says nothing of it`, async () => {
        const [theirs, nothing, own] = await Promise.all([h, nobody(), teams].map((of) => send(holderM, 'none', route, request(of, holderM.links[kind]))));
        assert.deepEqual([answerOf(theirs), tells(theirs)], [answerOf(nothing), false]);
        assert.deepEqual([own.status, tells(own)], [200, false]);
      });
    }
  }

  await t.test("no route an agent reads tells M's agent, or a call nobody is behind, a word of O's private work, and the lists and counts of work say more to M's agent once O shares it, and only they", async (st) => {
    /** Every route an agent reads, as the census asks it, and those that name something of the team's of O's own too. */
    const asked = [...byAgents].filter(reads).flatMap((route): Array<[string, TenantRequest]> => {
      const kase = RUNNER_ISOLATION_CASES[route] as RunnerCase | undefined;
      const nothing = { params: Object.fromEntries([...route.matchAll(/:(\w+)/g)].map((match) => [match[1], randomUUID()])) };
      return [
        [route, PRIVATE_ROW_LISTS[route]?.(teams, h) ?? kase?.request(teams, teams) ?? nothing],
        ...(kase && !namesWork(route) ? [[route, kase.request(h, teams)] as [string, TenantRequest]] : []),
      ];
    });
    const asks = (who: 'session' | 'runner' | 'service'): Ask[] => asked.map(([route, request]) => [`${route} as ${who}`, () => send(holderM, who, route, who === 'session' ? request : fromNobody(request))]);
    const wrong = (reply: Reply) => tells(reply) || reply.status === 500;
    for (const who of ['runner', 'service'] as const) assert.deepEqual(faultsIn(asks(who), (await sweep(asks(who))).replies, wrong), []);

    const byM = asks('session');
    const { replies: hidden } = await sweep(byM);
    await share(oInTeam, 'TEAM');
    const { replies: shared } = await sweep(byM);
    await share(oInTeam, 'PRIVATE');
    const { replies: again } = await sweep(byM);
    assert.deepEqual([...faultsIn(byM, hidden, wrong), ...faultsIn(byM, again, wrong)], []);
    /** An answer that says more of it, or that another in its place follows. An answer that is never twice the same says nothing by that. */
    const changed = asked.filter((_, at) => tells(shared[at])
      || (answerOf(hidden[at]) === answerOf(again[at]) && answerOf(hidden[at]) !== answerOf(shared[at]))).map(([route]) => route);
    assert.deepEqual([...new Set(changed)].sort(), Object.keys(PRIVATE_ROW_LISTS).filter((route) => route.includes(' /runner/')).sort(),
      'PRIVATE_ROW_LISTS (private-work-cases.ts) names the routes whose answer is made of work it does not name, and only them');
    st.diagnostic(`${asked.length} requests to ${new Set(asked.map(([route]) => route)).size} routes an agent reads`);
  });

  // ── (3d) the same agents on what is theirs ────────────────────────────────────────────────────
  // Fields first, and deletes last and by their path alone, so that none takes away what another asks for.
  /** Answered by the route: by its own policy where a write takes a card nobody has answered (CARDED_WRITES), or makes work and names no session to make it for. */
  const answered = (route: string, as: RunnerCredential, request: TenantRequest, reply: Reply) => {
    const code = reply.status === 403 ? reply.json?.code : undefined;
    const byPolicy = (CARDED_WRITES.has(route) && code === 'TASK_WRITE_NEEDS_OWNER_CARD')
      || (as !== 'session' && !request.headers?.['x-orbit-session-id'] && code === WORK_NEEDS_A_PERSON);
    assert.ok(byPolicy || ![401, 403, 404, 500].includes(reply.status), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
  };
  const onTheTeams = async (route: string, as: RunnerCredential, request: TenantRequest) => {
    const reply = await send(holderM, as, route, request);
    answered(route, as, request, reply);
    assert.ok(!tells(reply), `tells of O's private work: ${reply.text.slice(0, 600)}`);
  };
  for (const [key, kase] of fieldCases.filter(([field]) => !field.startsWith('DELETE '))) {
    for (const as of kase.as) {
      await t.test(`${key} as ${as}: M's agent with the team's own in it is answered by the route`, () => onTheTeams(routeOfField(key), as, kase.request(teams, teams)));
    }
  }
  for (const [route, kase] of ordered) {
    for (const as of kase.as) {
      if (!namesWork(route)) {
        await t.test(`${route} as ${as}: M's agent on the team's own is answered by the route`, () => onTheTeams(route, as, kase.request(teams, teams)));
      } else if (as === 'service' && byAgents.has(route)) {
        await t.test(`${route} as service: nobody is behind it, on O's own machine too, and it is refused O's private work`, async () => {
          assert.ok(refused(await send(holderO, as, route, kase.request(h, h))));
        });
      } else {
        await t.test(`${route} as ${as}: O's agent on O's private work is answered by the route`, async () => {
          const request = kase.request(h, h);
          answered(route, as, request, await send(holderO, as, route, { ...request, headers: { 'x-orbit-caller-session': h.runner.callingSessionId, ...request.headers } }));
        });
      }
    }
  }
  for (const [route, request] of byHand) {
    await t.test(`${route}: O's agent on O's private work is let through to the route`, async () => {
      const reply = await send(holderO, 'session', route, request(h));
      // Many of these ask for the one session they are for, as the project's coordinator, and say so themselves.
      assert.ok(reply.status !== 500 && !(reply.status === 404 && /^((session|task|project|schedule) )?not found$/.test(reply.json?.message)), `answered ${reply.status}: ${reply.text.slice(0, 600)}`);
    });
  }
});
