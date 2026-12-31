/**
 * Every decision door in a team (docs/team-design.md §5; decision-cases.ts is the roster), over HTTP to the production
 * apiserver: the same answer is refused to an admin and to another member, with nothing written, and taken from the one
 * the work answers to, who is then named in the row that records it. Beside them, what is not that one's: a card about
 * the team's resources, an admin's; a permission prompt, the member's whose turn it is on; and work an admin has handed
 * to somebody else.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/auth/decisions.pg.spec.ts
 *
 * What is asked about is M's, and shared with the team, so that a refusal is the rule's and not the door's for private
 * work (private-work.pg.spec.ts). Everybody is refused at every door before M answers at any, so that nothing an answer
 * of M's sets going is taken for a refused one's doing.
 *
 * Not destructive: every row belongs to a user this run creates.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
import { SETTING_DEFAULTS, toUuid, uuidToBase62, type TieredSettingKey } from '@orbit/shared';
import type { PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { generateUserCode } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { handoffCrossingKey } from '../projects/project-handoff';
import { IN_CHARGE, IN_CHARGE_UNNAMED } from './decision-cases';
import { startApiserver, type Apiserver, type Reply } from './pat-test-apiserver';
import { TEAM_ROLE_REQUIRED } from './team-role';
import { TENANT_ISOLATION_CASES, type TenantCase, type TenantRequest } from './tenant-isolation-cases';
import { WRITE_TRAP, censusFixtures, methodOf, pathOf, switchedOn, takeSingletonSweeps, type CensusAccount } from './tenant-isolation-fixtures';
import { NOT_IN_CHARGE } from './work-decisions';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const PROVIDER_SECRET_KEY = `decisions-${RUN}`;
const SHA = (digit: string) => digit.repeat(40);

test("a team's decisions are each made by the one they wait for, by name", { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  let server: Apiserver | undefined;
  const filesDir = mkdtempSync(path.join(tmpdir(), 'decisions-files-'));
  t.after(async () => {
    await server?.stop();
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
    rmSync(filesDir, { recursive: true, force: true });
  });
  await verifyCoordinatorPgIdentity(sql);
  process.env.PROVIDER_SECRET_KEY = PROVIDER_SECRET_KEY;
  const jwtSecret = `decisions-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret, {
    ORBIT_WIKI: 'on', PROVIDER_SECRET_KEY, MODEL_CATALOG_URL: 'http://127.0.0.1:9/', ORBIT_DRIVE_DIR: filesDir, ...switchedOn(filesDir),
  });
  const { api, ok, idOf, account, team, tenant, session } = censusFixtures({ run: RUN, db, sql, server, jwt: new JwtService({ secret: jwtSecret }) });

  // M makes the work as an OWNER, who may make all of a set, and is then a MEMBER, as N is. P is an ADMIN.
  const people = { o: await account('o', 'MEMBER'), m: await account('m', 'MEMBER'), p: await account('p', 'MEMBER'), n: await account('n', 'MEMBER') };
  const teamId = await team('d', [[people.o, 'OWNER'], [people.m, 'OWNER'], [people.p, 'ADMIN'], [people.n, 'MEMBER']]);
  const [m, p, n] = [people.m, people.p, people.n].map((who): CensusAccount => ({ ...who, accountId: teamId }));
  const of = await tenant(m, 'd');
  // From here the server's sweeps are stopped: every 30 seconds the reaper ends the sessions whose task is done, which the
  // landings below have, and what it writes would be read as written by whoever was being refused just then.
  await takeSingletonSweeps(sql, db);
  const now = new Date();
  const asM = async (method: string, at: string, body?: unknown): Promise<Reply> => ok(await api(m, method, `/api${at}`, body), `${method} ${at}`);
  const newSession = (title: string) => session(teamId, of.workspaceId, of.runnerId, title, m.userId);

  // ── what M is asked, beside what the census's set has ────────────────────────────────────────

  const task = async (title: string, extra: object = {}): Promise<string> =>
    idOf(await asM('POST', '/tasks', {
      title, completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0, autoRunWhenReady: false, ...extra,
    }), title);
  /** A project with a place for its coordinator to open. */
  const project = async (title: string, ...criteria: Array<{ text: string; satisfiedBy?: string }>): Promise<string> => {
    const id = idOf(await asM('POST', '/projects', {
      title, acceptanceCriteriaItems: (criteria.length > 0 ? criteria : [{ text: 'it holds' }]).map((one) => ({ verificationMethod: 'a spec', ...one })),
    }), title);
    await db.project.update({ where: { id }, data: { coordinatorWorkspaceId: of.workspaceId } });
    return id;
  };
  const criteriaOf = async (projectId: string): Promise<Array<{ id: string; text: string; verificationMethod: string }>> =>
    (await asM('GET', `/projects/${projectId}`)).json.acceptanceCriteriaItems;
  const digestOf = async (projectId: string): Promise<string> =>
    (await asM('GET', `/projects/${projectId}/acceptance/confirmation`)).json.currentVersion.digest;
  const startOf = async (projectId: string) => ({ criteriaDigest: await digestOf(projectId), line: 'MAIN', maxConcurrentTasks: 2, mergeCheckCommand: null });
  /** A project that lands on a branch of its own, and that branch. */
  const line = async (title: string) => {
    const projectId = await project(title);
    const targetRef = `refs/heads/project/${projectId}`;
    const { id: codebaseId } = await db.projectCodebase.create({ data: {
      ownerId: teamId, projectId, canonicalRepoUrl: `https://git.invalid/${projectId}`, upstreamRef: 'refs/heads/main', integrationRef: targetRef,
      refAuthority: 'REMOTE', remoteName: 'origin', integrationRefSource: 'DEFAULT_RULE', integrationStartedAt: now,
    } });
    return { projectId, codebaseId, targetRef };
  };
  /** The landing of a task done in a worktree, on a line of its own. */
  const landing = async (title: string, data: object = {}) => {
    const { projectId, codebaseId, targetRef } = await line(title);
    const [taskId, sessionId] = [await task(title, { projectId }), await newSession(title)];
    await db.session.update({ where: { id: sessionId }, data: { taskId, isolationStatus: 'worktree', branch: `orbit/${sessionId}`, baseSha: SHA('b') } });
    // Past the triggers that keep how a task came to be done.
    await sql.query('SET session_replication_role = replica');
    await sql.query(`UPDATE "task" SET status = 'DONE' WHERE id = $1`, [taskId]);
    await sql.query('RESET session_replication_role');
    const { id: landingId } = await db.projectLanding.create({ data: {
      id: randomUUID(), projectId, ownerId: teamId, codebaseId, subject: 'TASK', taskId, sessionId: await newSession(`${title}, landing`),
    } });
    const { id: jobId } = await db.projectIntegrationJob.create({ data: {
      projectId, ownerId: teamId, codebaseId, landingId, kind: 'LAND_TASK', taskId, serialKey: randomUUID(), targetRef, upstreamRef: 'refs/heads/main',
      sourceRef: `refs/heads/orbit/${sessionId}`, idempotencyKey: `decisions:${landingId}`, ...data,
    } });
    return { projectId, taskId, jobId };
  };
  const landings = await line('landings');
  await db.projectLandingPolicy.create({ data: {
    projectId: landings.projectId, ownerId: teamId, authority: 'ASK_OWNER', policyText: 'x', policyRevision: 1, confirmedAt: now, confirmedByUserId: m.userId,
  } });
  /** A landing that waits for its approval: every check of it passed, unless it says otherwise. */
  const candidate = async (data: object = {}, status = 'PASSED'): Promise<TenantRequest> => {
    const { id: landingId } = await db.projectLanding.create({ data: {
      id: randomUUID(), projectId: landings.projectId, ownerId: teamId, codebaseId: landings.codebaseId, subject: 'CANDIDATE', sessionId: await newSession('a candidate'),
    } });
    const commit = { candidateCommitSha: SHA('c'), candidateTreeSha: SHA('d') };
    const { id: candidateId } = await db.projectLandingCandidate.create({ data: {
      projectId: landings.projectId, ownerId: teamId, codebaseId: landings.codebaseId, landingId, serialKey: `decisions:${landingId}`, policyRevision: 1,
      upstreamRef: 'refs/heads/main', state: 'AWAITING_OWNER', gateVerdict: 'PASS', ...commit, ...data,
    } });
    const { id: planId } = await db.projectLandingPlan.create({ data: { candidateId, ownerId: teamId, ...commit, riskLevel: 'LOW', rationale: 'x' } });
    await db.projectLandingPlanStep.create({ data: { planId, candidateId, ownerId: teamId, kind: 'AGENT_CHECK', name: 'x', why: 'x', spec: {}, status, finishedAt: now } });
    return { params: { id: landings.projectId, candidateId }, body: {} };
  };
  const promotion = async (): Promise<TenantRequest> => {
    const { projectId, codebaseId, targetRef } = await line('a merge into main');
    const { id: promotionId } = await db.projectPromotion.create({ data: {
      projectId, ownerId: teamId, codebaseId, sourceKind: 'PROJECT_BRANCH', sourceRef: targetRef, sourceSha: SHA('a'), upstreamRef: 'refs/heads/main', state: 'READY', includedTaskIds: [],
    } });
    return { params: { projectId, promotionId } };
  };
  const item = async (kind: string, payload: object, body?: object): Promise<TenantRequest> => {
    const projectId = await project(`asked about: ${kind}`);
    const { id: itemId } = await db.projectOpenItem.create({ data: {
      projectId, ownerId: teamId, kind, state: 'OPEN', assignee: 'OWNER', assigneeReason: 'DEFAULT', dedupeKey: `${kind}:${randomUUID()}`, title: kind,
      payload, waitingSince: now, assignedAt: now, askedBySessionId: of.sessionId, taskId: await task(kind, { projectId }),
    } as never });
    return { params: { id: projectId, itemId }, ...(body && { body }) };
  };
  const question = () => item('COORDINATOR_QUESTION', { question: 'ship it?', options: [], blocksTaskIds: [], ifUnanswered: null });
  /** What a session of M's asked for. */
  const request = async (kind: string, data: object = {}, body: object = {}): Promise<TenantRequest> => {
    const { id } = await db.ownerRequest.create({ data: { ownerId: teamId, askedBySessionId: await newSession(`asks for ${kind}`), kind, state: 'PENDING', title: kind, why: 'x', ...data } });
    return { params: { id }, body };
  };
  /** A setting an agent proposed to `person`: one of their own, or one of the account's. */
  const setting = (scope: 'person' | 'account', person: CensusAccount, key: TieredSettingKey | 'newWorkVisibility', from: unknown, to: unknown) =>
    ({ payload: { scope, personId: person.userId, changes: [{ key, tier: 2, from, to }] } });
  const card = async (sessionId: string, asks: object = {}): Promise<string> =>
    (await db.approval.create({ data: { sessionId, toolName: 'Bash', input: { command: 'true' }, ...asks } })).id;
  const schedule = async (accessLevel = 'CHECK_ONLY', askedBySessionId?: string): Promise<TenantRequest> => ({ body: {}, params: { id: (await db.scheduleChangeRequest.create({ data: {
    ownerId: teamId, kind: 'CREATE', askedBy: 'SESSION', askedBySessionId: askedBySessionId ?? await newSession('asks for a schedule'),
    proposed: {
      workspaceId: of.workspaceId, intent: 'x', title: 'x', prompt: 'x', readBack: null, rule: { kind: 'DAILY', time: '10:00' }, timezone: 'UTC', accessLevel, startAt: null, endAt: null, baseline: null,
    },
    envelopeAsked: { workspaceId: of.workspaceId, accessLevel, runsPerWeek: 7 },
  } })).id } });
  const inAnHour = new Date(Date.now() + 3_600_000);
  /** A machine that asks to be registered, and a Feishu app to be connected, each by the code its page is opened with. */
  const machine = async (): Promise<string> =>
    (await db.deviceEnrollment.create({ data: { deviceCodeHash: randomUUID(), userCode: generateUserCode(), name: 'a machine', expiresAt: inAnHour } })).userCode;
  const feishuApp = async (): Promise<string> => (await db.feishuSetupSession.create({ data: {
    pollTokenHash: randomUUID(), userCode: generateUserCode(), platform: 'FEISHU', appId: `cli_${RUN}${RUN}`, approvalExpiresAt: inAnHour, pollExpiresAt: inAnHour,
  } })).userCode;
  const wikiCard = async (kind: string, data: object, body?: object): Promise<TenantRequest> =>
    ({ params: { id: (await db.wikiChatDraft.create({ data: { ownerId: teamId, spaceId: of.wikiSpaceId, sessionId: of.wikiChatId, kind, rationale: 'x', ...data } })).id }, ...(body && { body }) });
  const confirmedByHand = async () => {
    const projectId = await project('confirmed by hand', { text: 'it reads well', satisfiedBy: 'CONFIRMATION' });
    return { params: { id: projectId, criterionId: (await criteriaOf(projectId))[0].id } };
  };

  /** A failed landing is its project's coordinator's to run again, so the press of the one in charge is refused as well. */
  const SKIP_CHECK = 'POST /projects/:id/tasks/:taskId/integration/skip-merge-check';
  /** Where the set has nothing M can answer, or has it once for two doors: what stands it up, and M's answer. */
  const ASKED: Readonly<Record<string, () => Promise<TenantRequest>>> = {
    'POST /tasks/:taskId/owner-confirmation': async () => {
      const taskId = await task('confirmed by its person', {
        completionCriterion: 'OWNER_CONFIRMED', ownerConfirmationReason: 'DEPLOY', acceptanceCommand: undefined, acceptanceExpectedExitCode: undefined,
      });
      const sessionId = await newSession('asks to be confirmed');
      await db.session.update({ where: { id: sessionId }, data: { taskId } });
      const { id: requestId } = await db.taskOwnerConfirmationRequest.create({ data: { taskId, ownerId: teamId, sessionId, turnId: randomUUID() } });
      return { params: { taskId }, body: { decision: 'CONFIRM', requestId } };
    },
    'POST /account/approvals/:approvalId/decision': async () => ({ params: { approvalId: await card(of.sessionId) }, body: { behavior: 'allow' } }),
    'POST /sessions/:id/merge': async () => {
      const id = await newSession('to merge');
      await db.session.update({ where: { id }, data: { isolationStatus: 'worktree', branch: 'orbit/to-merge', baseSha: SHA('b') } });
      return { params: { id }, body: {} };
    },
    'POST /sessions/:id/guests': async () => ({ params: { id: of.sessionId }, body: { email: of.inviteeEmail } }),

    'POST /projects/:id/acceptance/confirmation': async () => {
      const id = await project('to confirm');
      return { params: { id }, body: { criteriaDigest: await digestOf(id) } };
    },
    'POST /projects/:id/start': async () => {
      const id = await project('to start');
      return { params: { id }, body: await startOf(id) };
    },
    'POST /projects/:id/pause': async () => {
      const id = await project('to pause');
      await asM('POST', `/projects/${id}/start`, await startOf(id));
      return { params: { id } };
    },
    'POST /projects/:id/done': async () => {
      const id = await project('to call done');
      await asM('POST', `/projects/${id}/start`, await startOf(id));
      return { params: { id }, body: { criteriaDigest: await digestOf(id), acceptedGaps: [] } };
    },
    'POST /projects/:id/sessions/complete': async () => {
      const id = await project('over');
      await asM('PATCH', `/projects/${id}`, { status: 'CANCELLED' });
      return { params: { id } };
    },
    // Fewer criteria than there are is held for a decision, whoever asks.
    'POST /projects/:id/acceptance/criteria-decisions/:intentId': async () => {
      const id = await project('to loosen', { text: 'it holds' }, { text: 'it holds twice' });
      const baseSeal = await digestOf(id);
      await asM('PATCH', `/projects/${id}`, { acceptanceCriteriaItems: (await criteriaOf(id)).slice(0, 1) });
      const { id: intentId, commitToken } = await db.projectRatifiedActionIntent.findFirstOrThrow({ where: { projectId: id } });
      return { params: { id, intentId }, body: { commitToken, decision: 'APPROVE', baseSeal } };
    },
    'POST /projects/:id/criteria/:criterionId/confirmations': confirmedByHand,
    'POST /projects/:id/criteria/:criterionId/confirmations/withdraw': async () => {
      const { params } = await confirmedByHand();
      await asM('POST', `/projects/${params.id}/criteria/${params.criterionId}/confirmations`, {});
      return { params, body: { reason: 'it does not' } };
    },
    'POST /projects/:id/criteria/:criterionKey/move': async () => {
      const id = await project('to split', { text: 'it holds' }, { text: 'it holds twice' });
      return { params: { id, criterionKey: (await criteriaOf(id))[1].id }, body: { newProject: { title: 'a follow-up' } } };
    },
    'POST /projects/:id/done-requests/:itemId/decline': () => item('DONE_REQUEST', { criteriaDigest: '0'.repeat(64), stateDigest: '1'.repeat(64), judgment: 'done', gaps: [], warnings: [] }, { note: 'not yet' }),
    'POST /projects/:id/open-items/:itemId/resolve': async () => ({ ...await question(), body: { note: 'handled' } }),
    'POST /projects/:id/open-items/:itemId/accept': () => item('LANDED_WITHOUT_CONFIRMATION', {}),
    'POST /sessions/:id/task-moves/decision': async () => {
      const [fromProjectId, toProjectId] = [await project('moved from'), await project('moved to')];
      const [subjectTaskId, payloadDigest] = [await task('to move', { projectId: fromProjectId }), 'f'.repeat(64)];
      const crossing = { ownerId: teamId, fromProjectId, toProjectId, kind: 'MOVE_TASK', subjectTaskId, payloadDigest } as const;
      const crossingKey = handoffCrossingKey(crossing);
      const { id: handoffId } = await db.projectHandoffApproval.create({ data: {
        id: randomUUID(), ...crossing, crossingKey, state: 'PENDING', title: 'to move', requestedBySessionId: of.sessionId, requestedAt: now,
      } });
      return { params: { id: of.sessionId }, body: { decision: 'DENY', moves: [{ handoffId: uuidToBase62(handoffId), crossingKey }] } };
    },

    'POST /projects/:id/landings/:candidateId/approve': async () => ({ ...await candidate(), body: { candidateTreeSha: SHA('d'), policyRevision: 1 } }),
    'POST /projects/:id/landings/:candidateId/decline': async () => ({ ...await candidate(), body: { reason: 'not this one' } }),
    'POST /projects/:id/landings/:candidateId/cancel': () => candidate(),
    'POST /projects/:id/landings/:candidateId/clear-injection': () => candidate({ gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'PROMPT_INJECTION' }, 'FAILED'),
    'POST /projects/:projectId/promotions/:promotionId/decline': promotion,
    [SKIP_CHECK]: async () => {
      const { projectId, taskId, jobId } = await landing('to land unchecked', {
        state: 'CHECK_FAILED', phase: 'CHECK', finishedAt: now, checks: [{ name: 'LANDING_CHECK', command: 'false', expectedExitCode: 0, exitCode: 1, timedOut: false }],
      });
      await db.projectOpenItem.create({ data: {
        projectId, ownerId: teamId, kind: 'INTEGRATION_CHECK_FAILED', state: 'OPEN', assignee: 'COORDINATOR', assigneeReason: 'DEFAULT', dedupeKey: jobId, title: 'a check failed',
        payload: { jobId }, waitingSince: now, assignedAt: now, taskId,
      } });
      return { params: { id: projectId, taskId }, body: { reason: 'the check cannot run here' } };
    },
    'POST /projects/:id/integration/jobs/:jobId/abandon': async () => {
      const { projectId, jobId } = await landing('to abandon', { state: 'RUNNING', claimLeaseOwner: 'gone', claimGeneration: 1n, claimedAt: now, startedAt: now, heartbeatAt: now });
      return { params: { id: projectId, jobId } };
    },

    'POST /owner-requests/:id/done': () => request('MANUAL_STEP'),
    'POST /owner-requests/:id/decline': () => request('MANUAL_STEP', {}, { reason: 'not now' }),
    'POST /owner-requests/:id/confirm-public-preview': async () => {
      await db.sandboxDeploymentSetting.upsert({ where: { id: 1 }, create: { id: 1, publicPreviews: true }, update: { publicPreviews: true } });
      const sandboxId = randomUUID();
      await sql.query(
        `INSERT INTO "managed_sandbox"("id","account_id","runs_for_session_id","deployment_id","purpose","image_ref","pvc_name","cpu","memory_mib","disk_gib","state","stopped_at")
         VALUES ($1::uuid,$2,$3,'census','a preview','census',$1::text,1000,1024,10,'STOPPED',now())`, [sandboxId, teamId, of.sessionId]);
      const { id: routeId } = await db.managedSandboxRoute.create({ data: { sandboxId, port: 3000, host: `${randomUUID()}.preview.invalid`, pendingPublicApproval: true } });
      return request('PUBLIC_PREVIEW', { payload: { routeId, publicMinutes: 60 } });
    },
    'POST /owner-requests/:id/create-wiki': async () => {
      const [workspaceId, repoUrlNorm] = [randomUUID(), `github.com/decisions/${RUN}`];
      await db.workspace.create({ data: { id: workspaceId, ownerId: teamId, runnerId: of.runnerId, name: `wiki ${RUN}`, enabled: true, repoUrl: `https://${repoUrlNorm}` } });
      return request('WIKI_CREATE', { workspaceId, repoUrlNorm });
    },
    'POST /owner-requests/:id/reopen-project': async () => {
      const projectId = await project('to reopen');
      await asM('PATCH', `/projects/${projectId}`, { status: 'CANCELLED' });
      return request('PROJECT_REOPEN', { projectId, payload: { projectId, statusAtAsk: 'CANCELLED', settledAt: now.toISOString(), plannedWork: 'x', askers: [] } });
    },
    'POST /owner-requests/:id/apply-landing-policy': async () => {
      const projectId = await project('to land by a policy');
      return request('LANDING_POLICY_CHANGE', { projectId, payload: { projectId, basePolicyRevision: 0, previousPolicyText: '', proposedPolicyText: 'x', reason: 'x' } });
    },
    'POST /owner-requests/:id/apply-settings': () => request('SETTINGS_CHANGE', setting('person', m, 'newWorkVisibility', 'PRIVATE', 'TEAM')),
    'POST /schedule-requests/:id/allow': () => schedule(),
    'POST /schedule-requests/:id/decline': () => schedule(),

    'POST /documents/chats/:sessionId/groups/:groupId/apply': async () => ({ params: { sessionId: of.driveChatId, groupId: (await db.driveChatChangeGroup.create({
      data: { ownerId: teamId, sessionId: of.driveChatId, turnId: randomUUID(), status: 'PENDING', held: true },
    })).id } }),
    'POST /documents/chats/:sessionId/questions/:questionId': async () => {
      const { id: _, ...asked } = await db.driveChatQuestion.findUniqueOrThrow({ where: { id: of.driveChatQuestionId } });
      const { id: questionId } = await db.driveChatQuestion.create({ data: { ...asked, turnId: randomUUID() } as never });
      return { params: { sessionId: of.driveChatId, questionId }, body: { choice: 'KEEP_BOTH' } };
    },
    'POST /wiki/chat-drafts/:id/edit': () => wikiCard('entry', { ops: [{
      seq: 0, op: 'add', entryId: null, baseRevision: null, similar: [], tainted: false,
      payload: { op: 'add', entry: { kind: 'concept', title: 'x', summary: 'y', fields: { definition: 'x', boundaries: 'y' } }, sources: [{ kind: 'task', ref: of.taskId }] },
    }] }, { ops: [{ seq: 0, changes: { title: 'A better title' } }] }),
    'POST /wiki/chat-drafts/:id/discard': () => wikiCard('rewrite', { sections: [{ doc: of.wikiDocSlug, key: of.wikiDocSectionKey }] }),
  };

  const doors = [...Object.keys(IN_CHARGE), ...IN_CHARGE_UNNAMED.flatMap(({ routes }) => routes)];
  assert.deepEqual(Object.keys(ASKED).filter((route) => !doors.includes(route)), [], 'an answer to a door the roster does not name');
  const answers = new Map<string, TenantRequest>();
  for (const route of doors) answers.set(route, await (ASKED[route]?.() ?? (TENANT_ISOLATION_CASES[route] as TenantCase).request(of, of)));

  /** What an admin answers in M's work, and the column that then names them. */
  const WIDENS: Readonly<Record<string, { stored: string; asked: TenantRequest }>> = {
    'POST /owner-requests/:id/apply': { stored: 'owner_request.resolved_by_user_id', asked: { params: { id: of.changeRequestId }, body: { maxConcurrent: 3 } } },
    'POST /owner-requests/:id/secret': { stored: 'owner_request_secret.entered_by_id', asked: await request('SECRET', { secretSpec: { name: 'A key', runnerId: of.runnerId, envVar: 'DECISIONS_KEY' } }, { value: 'a-secret-value' }) },
    'POST /owner-requests/:id/apply-account-settings': { stored: 'owner_request.resolved_by_user_id', asked: await request('SETTINGS_CHANGE', setting('account', m, 'relaxBlockedPins', SETTING_DEFAULTS.relaxBlockedPins, true)) },
    'POST /account/move-requests/:id/approve': { stored: 'work_move_request.decided_by_id', asked: { params: { id: (await db.workMoveRequest.create({ data: { accountId: teamId, kind: 'task', workId: await task('to move out'), requestedById: m.userId } })).id } } },
    'POST /sessions/:id/approvals/:approvalId/decision': { stored: 'approval.decided_by_id', asked: { params: { id: of.sessionId, approvalId: await card(of.sessionId, { toolName: 'orbit_provider_create', input: { label: 'x' } }) }, body: { behavior: 'deny', message: 'no' } } },
    'POST /schedule-requests/:id/allow': { stored: 'schedule_change_request.decided_by_user_id', asked: await schedule('LAND') },
    'POST /runners/device/:userCode/approve': { stored: 'device_enrollment.approved_by_id', asked: { params: { userCode: await machine() } } },
    'POST /integrations/feishu/setup-sessions/:userCode/deny': { stored: 'feishu_setup_session.decided_by_id', asked: { params: { userCode: await feishuApp() } } },
  };

  // A turn on a machine that went quiet is taken back (realtime/reaper.service.ts), and nobody is asked what it asked.
  await db.runner.update({ where: { id: of.runnerId }, data: { status: 'ONLINE', lastHeartbeatAt: new Date(Date.now() + 2 * 3_600_000) } });
  /** A session of `person`'s, running a turn of N's. */
  const onTurnOfN = async (person: CensusAccount, title: string) => {
    const id = await session(teamId, of.workspaceId, of.runnerId, title, person.userId);
    const { id: turnId } = await db.conversationTurn.create({ data: {
      sessionId: id, seq: 2, clientTurnId: randomUUID(), content: 'x', sentById: n.userId, status: 'IN_FLIGHT', deliveredAt: now, leaseDeadlineAt: new Date(Date.now() + 3_600_000),
    } });
    await db.session.update({ where: { id }, data: { turnState: 'IN_FLIGHT' } });
    return { id, turnId };
  };
  const PROMPT = 'POST /sessions/:id/approvals/:approvalId/decision';
  const { id: joinedId, turnId } = await onTurnOfN(m, 'N asks in it');
  const prompt: TenantRequest = { params: { id: joinedId, approvalId: await card(joinedId, { turnId }) }, body: { behavior: 'allow' } };

  /** What of a project is M's to change: what it is judged by, how it runs, and whether it is over. */
  const EDIT = 'PATCH /projects/:id';
  const editedId = await project('edited');
  const edit = (body: object): TenantRequest => ({ params: { id: editedId }, body });
  const EDITS = [{ acceptanceCriteriaItems: [] }, { integration: { mergeCheckCommand: 'true' } }, { status: 'CANCELLED' }].map((body) => edit({ title: 'x', ...body }));

  await sql.query(`UPDATE "account_member" SET role = 'MEMBER' WHERE account_id = $1 AND user_id = $2`, [teamId, m.userId]);
  for (const table of ['session', 'task', 'project', 'schedule']) await sql.query(`UPDATE "${table}" SET visibility = 'TEAM' WHERE owner_id = $1`, [teamId]);
  /** A question in a project of M's that the team does not see yet. */
  const RESOLVE = 'POST /projects/:id/open-items/:itemId/resolve';
  const handed = await ASKED[RESOLVE]();
  /** What N asks in a conversation private to them: four cards about the team's resources, and a task for a project of M's. */
  const alone = await onTurnOfN(n, 'N alone');
  const inIt = { turnId: alone.turnId };
  const PRIVATELY: Readonly<Record<string, string>> = {
    provider: await card(alone.id, { ...inIt, toolName: 'orbit_provider_create', input: { label: 'x' } }),
    secret: String((await request('SECRET', { askedBySessionId: alone.id, secretSpec: { name: 'Another', runnerId: of.runnerId, envVar: 'DECISIONS_OTHER' } })).params.id),
    schedule: String((await schedule('LAND', alone.id)).params.id),
    setting: String((await request('SETTINGS_CHANGE', {
      askedBySessionId: alone.id, ...setting('account', n, 'coordinatorLivenessWindowSeconds', SETTING_DEFAULTS.coordinatorLivenessWindowSeconds, 3_600),
    })).params.id),
    task: await card(alone.id, { ...inIt, toolName: 'orbit_task_create', input: { projectId: uuidToBase62(editedId), title: 'x' } }),
  };

  // ── asking, and what is written while it is answered ─────────────────────────────────────────

  await sql.query(WRITE_TRAP);
  type Written = { tbl: string; row: Record<string, unknown> };
  const mark = async (): Promise<string> => (await sql.query(`SELECT coalesce(max("seq"), 0)::text AS "seq" FROM "tenant_census_write"`)).rows[0].seq;
  const writtenSince = async (since: string): Promise<Written[]> =>
    (await sql.query(`SELECT "tbl", "row" FROM "tenant_census_write" WHERE "seq" > $1 ORDER BY "seq"`, [since])).rows;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const send = (who: CensusAccount, route: string, asked: TenantRequest): Promise<Reply> => api(who, methodOf(route), pathOf(route, asked), asked.body);

  /** Each of these is told whose it is (`by`: a member, or null for the team's admins), and nothing is written. */
  const refused = async (asks: Array<[who: CensusAccount, route: string, asked: TenantRequest, by: string | null]>) => {
    // The server's own timers write as well: until what was set going before this has been quiet for three seconds.
    let since = await mark();
    for (let quiet = 0; quiet < 3;) {
      await sleep(1_000);
      const now = await mark();
      quiet = now === since ? quiet + 1 : 0;
      since = now;
    }
    const wrong: string[] = [];
    await Promise.all(Array.from({ length: 8 }, async (_, lane) => {
      for (const [who, route, asked, by] of asks.filter((_ask, index) => index % 8 === lane)) {
        const { status, json, text } = await send(who, route, asked);
        const told = status === 403 && (by === null ? json?.code === TEAM_ROLE_REQUIRED : json?.code === NOT_IN_CHARGE && toUuid(json.responsibleId) === by);
        if (!told) wrong.push(`${route}: ${status} ${text.slice(0, 200)}`);
      }
    }));
    await sleep(2_000);
    const written = (await writtenSince(since)).map(({ tbl, row }) => `${tbl} ${JSON.stringify(row).slice(0, 200)}`);
    assert.deepEqual({ wrong, written }, { wrong: [], written: [] });
  };
  /** What is wrong with `who`'s answer: null when it is taken, and `stored` names them. */
  const answer = async (who: CensusAccount, route: string, asked: TenantRequest, stored: string): Promise<string | null> => {
    const before = await mark();
    const { status, text } = await send(who, route, asked);
    await sleep(25);
    const written = await writtenSince(before);
    const [table, column] = stored.split('.');
    const named = written.filter(({ tbl }) => tbl === table).map(({ row }) => row[column]).filter((id) => id !== null);
    // The team is an account: no row says it asked for, answered or decided anything.
    const byTheTeam = written.flatMap(({ tbl, row }) => Object.entries(row).filter(([, value]) => value === teamId).map(([key]) => `${tbl}.${key}`))
      .filter((column) => !/^account\.id$|\.(owner|account)_id$/.test(column));
    return status < 300 && named.length > 0 && named.every((id) => id === who.userId) && byTheTeam.length === 0
      ? null : `${route}: ${status} ${text.slice(0, 300)}; ${stored} is ${JSON.stringify(named)}; the team in ${byTheTeam.join(', ') || 'nothing'}`;
  };

  await t.test('everybody but the one it waits for is refused, an admin too, and nothing is written', async () => {
    await refused([
      ...[...answers].flatMap(([route, asked]) => [p, n].map((who) => [who, route, asked, m.userId] as [CensusAccount, string, TenantRequest, string])),
      ...Object.entries(WIDENS).flatMap(([route, { asked }]) => [n, m].map((who) => [who, route, asked, null] as [CensusAccount, string, TenantRequest, null])),
      [m, PROMPT, prompt, n.userId], [p, PROMPT, prompt, n.userId],
      ...EDITS.flatMap((asked) => [p, n].map((who) => [who, EDIT, asked, m.userId] as [CensusAccount, string, TenantRequest, string])),
    ]);
  });

  await t.test('M, in charge of the work, is answered at every door and named where it is recorded', async () => {
    // The runner of the landing to abandon has gone silent.
    await sql.query(`UPDATE "project_integration_job" SET heartbeat_at = now() - interval '2 days' WHERE id = $1`,
      [answers.get('POST /projects/:id/integration/jobs/:jobId/abandon')!.params.jobId]);
    const wrong: Array<string | null> = [];
    for (const [route, asked] of answers) {
      if (route === SKIP_CHECK) {
        const { status, json } = await send(m, route, asked);
        const landings = await db.projectIntegrationJob.count({ where: { taskId: String(asked.params.taskId) } });
        assert.deepEqual([status, json?.code, landings], [403, 'INTEGRATION_RETRY_OWNER_ONLY', 1], 'the coordinator\'s, and nothing is queued');
      } else if (route in IN_CHARGE) wrong.push(await answer(m, route, asked, IN_CHARGE[route]));
      else {
        const { status, text } = await send(m, route, asked);
        if ([401, 403, 404].includes(status) || status >= 500) wrong.push(`${route}: ${status} ${text.slice(0, 300)}`);
      }
    }
    assert.deepEqual(wrong.filter(Boolean), []);
  });

  await t.test("what widens access to the team's resources is an admin's to answer, in M's work too", async () => {
    for (const [route, { stored, asked }] of Object.entries(WIDENS)) assert.equal(await answer(p, route, asked, stored), null);
    // A code, once answered, is read in the team it was answered in, and not in P's own account.
    for (const [route, { asked }] of Object.entries(WIDENS).filter(([at]) => at.includes(':userCode'))) {
      const read = route.replace('POST', 'GET').replace(/\/\w+$/, '');
      assert.deepEqual([(await send({ ...people.o, accountId: teamId }, read, asked)).status, (await send(people.p, read, asked)).status], [200, 404], read);
    }
  });

  await t.test("a permission prompt is answered by the member whose turn it is on, in M's session too", async () => {
    assert.equal(await answer(n, PROMPT, prompt, IN_CHARGE[PROMPT]), null);
  });

  await t.test('a card asked in a private conversation is shown to the one who answers it, with who asks and nothing of the conversation', async () => {
    const DECIDE = 'POST /account/approvals/:approvalId/decision';
    /** The cards of N's that this member is shown as waiting on them, wherever a client lists such cards. */
    const waitingOn = async (who: CensusAccount) => {
      const [approvals, requests, schedules] = (await Promise.all(['account/approvals', 'owner-requests', 'schedule-requests'].map((at) => api(who, 'GET', `/api/${at}`)))).map(({ json }) => json);
      return Object.entries(PRIVATELY).flatMap(([what, id]) => [...approvals, ...requests.requests, ...schedules.requests]
        .filter((one) => toUuid(one.id) === id && one.decider.you)
        .map((one) => [what, toUuid(one.requestedById), one.sessionTitle ?? null]));
    };
    assert.deepEqual(await waitingOn(p), ['provider', 'secret', 'schedule', 'setting'].map((what) => [what, n.userId, null]));
    assert.deepEqual(await waitingOn(m), [['task', n.userId, null]]);
    for (const who of [p, m]) assert.equal((await api(who, 'GET', `/api/sessions/${alone.id}`)).status, 404);
    // The card's id opens the card: not the conversation named beside it, and not to a member it does not wait for.
    const decide = (id: string, behavior = 'deny'): TenantRequest => ({ params: { approvalId: id }, body: { behavior } });
    assert.equal((await send(p, PROMPT, { ...decide(PRIVATELY.provider), params: { id: alone.id, approvalId: PRIVATELY.provider } })).status, 404);
    for (const [who, what] of [[m, 'provider'], [p, 'task']] as const) assert.equal((await send(who, DECIDE, decide(PRIVATELY[what]))).status, 404);

    assert.equal(await answer(p, DECIDE, decide(PRIVATELY.provider), IN_CHARGE[DECIDE]), null);
    assert.equal(await answer(m, DECIDE, decide(PRIVATELY.task, 'allow'), IN_CHARGE[DECIDE]), null);
    const typed = { params: { id: PRIVATELY.secret }, body: { value: 'another-secret-value' } };
    assert.equal(await answer(p, 'POST /owner-requests/:id/secret', typed, 'owner_request_secret.entered_by_id'), null);
    const saved = { params: { id: PRIVATELY.setting }, body: {} };
    assert.equal(await answer(p, 'POST /owner-requests/:id/apply-account-settings', saved, 'owner_request.resolved_by_user_id'), null);
    const allowed = { params: { id: PRIVATELY.schedule }, body: {} };
    assert.equal(await answer(p, 'POST /schedule-requests/:id/allow', allowed, 'schedule_change_request.decided_by_user_id'), null);
    const { scheduleId } = await db.scheduleChangeRequest.findUniqueOrThrow({ where: { id: PRIVATELY.schedule } });
    const { requestedById, responsibleId } = await db.schedule.findUniqueOrThrow({ where: { id: scheduleId! } });
    assert.deepEqual([requestedById, responsibleId], [n.userId, n.userId], 'what an admin allows is still of the member who asked for it');
  });

  await t.test('whoever opens a shared project may read what it waits for, and by default reads only what waits on them', async () => {
    const { params: { id, itemId } } = await question();
    // M shares new work by now: their settings card above said so.
    await sql.query(`UPDATE "project" SET visibility = 'PRIVATE' WHERE id = $1`, [id]);
    const read = async (who: CensusAccount, query = ''): Promise<string[] | number> => {
      const { status, json } = await api(who, 'GET', `/api/projects/${id}/open-items${query}`);
      return status === 200 ? json.needsYou.map((one: { itemId: string }) => toUuid(one.itemId)) : status;
    };
    assert.deepEqual([await read(n), await read(n, '?scope=team')], [404, 404], 'the project is M\'s alone');
    await sql.query(`UPDATE "project" SET visibility = 'TEAM' WHERE id = $1`, [id]);
    assert.deepEqual([await read(n, '?scope=team'), await read(n)], [[itemId], []]);
    assert.deepEqual([await read(m, '?scope=team'), await read(m)], [[itemId], [itemId]]);
  });

  await t.test("the rest of a project is any member's to edit", async () => {
    for (const who of [p, n]) assert.equal((await send(who, EDIT, edit({ title: who.userId }))).json?.title, who.userId);
    assert.equal((await send(m, EDIT, edit({ status: 'CANCELLED' }))).json?.status, 'CANCELLED');
  });

  await t.test('an admin puts N in charge of what M shares, and N decides from then on, nobody else', async () => {
    const { id } = handed.params;
    const handOver = () => send(p, 'PATCH /account/work/:kind/:id/responsible', { params: { kind: 'project', id }, body: { userId: n.userId } });
    const recorded = () => db.activity.findMany({ where: { type: 'team.work_handed_over', payload: { path: ['id'], equals: id } }, select: { actorId: true, payload: true } });

    assert.equal((await handOver()).status, 404, "M's private work is not an admin's to hand on");
    assert.deepEqual([(await db.project.findUniqueOrThrow({ where: { id: String(id) } })).responsibleId, await recorded()], [m.userId, []]);
    await sql.query(`UPDATE "project" SET visibility = 'TEAM' WHERE id = $1`, [id]);
    const { status, text } = await handOver();
    assert.equal(status, 200, text);
    assert.deepEqual(await recorded(), [{ actorId: p.userId, payload: { accountId: teamId, kind: 'project', id, from: m.userId, to: n.userId } }]);
    await refused([[m, RESOLVE, handed, n.userId], [p, RESOLVE, handed, n.userId]]);
    assert.equal(await answer(n, RESOLVE, handed, IN_CHARGE[RESOLVE]), null);
  });
});
