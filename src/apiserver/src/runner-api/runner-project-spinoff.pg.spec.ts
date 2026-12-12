/**
 * POST /api/runner/projects with `newCoordinator: true` — server-verified spin-off create door —
 * against a real PostgreSQL migrated from empty (`scripts/run-pg-spec.sh`) through the production
 * apiserver (`build/main.js`: RunnerAuthGuard, publicIdHeaders, ValidationPipe, PublicIdInterceptor,
 * approvals route, and owner decision route).
 *
 * Verifies:
 *   (1) bound OPEN, bound DONE, bound CANCELLED, and unbound sessions each create a new project
 *       with a fresh coordinator anchored to the calling session's engine/provider/model (overriding
 *       a newer workspace-default session) when presenting a valid human-decided `approvalId` with
 *       Session Orchestration OFF; `brief` up to 10,000 chars is accepted and 10,001 chars is 400;
 *   (2) missing, auto-allowed (`decidedById == null`), pending, denied, mismatched-payload,
 *       wrong-tool, cross-session, and cross-owner `approvalId` are each refused 403 and write nothing;
 *   (3) headless callers (no `x-orbit-session-id`) and one-shot judgment sessions
 *       (`dispatchOrigin = PROJECT_COORDINATOR`) passing `newCoordinator: true` are refused 403 and
 *       write nothing;
 *   (4) `origin_session_id` and unique `created_by_approval_id` are recorded on `project` (with no
 *       `brief` column), `parent_session_id` is null on the new coordinator session, and the calling
 *       session's binding and title are untouched;
 *   (5) response to the calling session contains the created project and `coordinatorSessionId`
 *       without `coordinatorInstructions`;
 *   (6) cross-workspace `workspaceId` remains orchestration-gated.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/runner-api/runner-project-spinoff.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { JwtService } from '@nestjs/jwt';
import { Prisma, ProjectStatus, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { type RunnerEngineHealth, toUuid, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { buildCoordinatorInstructions, coordinatorOpeningIsCurrent } from '../projects/coordinator-opening';
import { PROJECT_SPINOFF_JUDGMENT_FORBIDDEN } from '../projects/coordinator-authority';
import {
  PROJECT_CREATE_APPROVAL_TOOL_NAME,
  PROJECT_SPINOFF_APPROVAL_MISMATCHED,
  PROJECT_SPINOFF_APPROVAL_REQUIRED,
  PROJECT_SPINOFF_SESSION_REQUIRED,
} from '../projects/project-spinoff-approval';
import '../test-support/daemon-routes-over-http';

const URL = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const ENGINES: RunnerEngineHealth[] = [
  { engine: 'codex', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.codex', codexHome: '/root/.codex', auth: 'yes' }] },
  { engine: 'claude', installed: true, auth: 'yes', accounts: [{ id: 'default', home: '/root/.claude', auth: 'yes' }] },
] as RunnerEngineHealth[];

test('project_create newCoordinator: true spin-off door and migration invariants', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const jwtSecret = `runner-project-spinoff-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret, signOptions: { expiresIn: '1h' } });
  let server: Apiserver | null = null;
  t.after(async () => {
    await server?.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);
  server = await startApiserver(url, jwtSecret);

  // ── Schema & migration check ──────────────────────────────────────────────────────────────────
  const cols = await sql.query<{ column_name: string; is_nullable: string; udt_name: string }>(`
    SELECT column_name, is_nullable, udt_name
      FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project'
       AND column_name IN ('created_by_approval_id', 'origin_session_id', 'brief')
     ORDER BY column_name
  `);
  assert.deepEqual(cols.rows, [
    { column_name: 'created_by_approval_id', is_nullable: 'YES', udt_name: 'uuid' },
    { column_name: 'origin_session_id', is_nullable: 'YES', udt_name: 'uuid' },
  ], 'project must have nullable uuid created_by_approval_id and origin_session_id, and NO brief column');

  const uniqueIdx = await sql.query<{ indexname: string; indexdef: string }>(`
    SELECT indexname, indexdef
      FROM pg_indexes
     WHERE schemaname = 'public' AND tablename = 'project'
       AND indexname = 'project_created_by_approval_id_key'
  `);
  assert.equal(uniqueIdx.rows.length, 1);
  assert.match(uniqueIdx.rows[0].indexdef, /UNIQUE INDEX/i);

  // ── Fixtures ──────────────────────────────────────────────────────────────────────────────────
  async function createOwner(name: string) {
    const id = randomUUID();
    const email = `${name}-${RUN}@project-spinoff.test`;
    // Orchestration explicitly OFF (default preferences = {}).
    await db.user.create({ data: { id, email, name, passwordHash: 'x', preferences: {} } });
    return { id, login: () => jwt.signAsync({ sub: id, email }) };
  }

  async function createRunner(ownerId: string, name: string) {
    const id = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await db.runner.create({
      data: {
        id,
        ownerId,
        name: `${name}-${RUN}`,
        displayName: `${name} display`,
        tokenHash: sha256(token),
        status: 'ONLINE',
        capabilities: [],
        capabilitiesReportedAt: new Date(),
        lastHeartbeatAt: new Date(Date.now() + 2 * 3_600_000),
        engines: ENGINES as unknown as Prisma.InputJsonValue,
      },
    });
    return { id, token };
  }

  async function createWorkspace(ownerId: string, runnerId: string, name: string) {
    const id = randomUUID();
    await db.workspace.create({
      data: { id, ownerId, runnerId, name: `${name}-${RUN}`, enabled: true, workDir: '/srv/orbit' },
    });
    return id;
  }

  let clock = Date.now() - 600_000;
  async function createSession(
    ownerId: string,
    runnerId: string,
    workspaceId: string,
    opts: {
      title: string;
      engine?: string;
      provider?: string;
      model?: string | null;
      dispatchOrigin?: SessionDispatchOrigin;
      openedBy?: 'PERSON' | 'COORDINATOR';
    },
  ) {
    clock += 1_000;
    const id = randomUUID();
    await db.session.create({
      data: {
        id,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runnerId,
        title: opts.title,
        prompt: 'origin session prompt',
        engine: opts.engine ?? 'codex',
        provider: opts.provider ?? 'codex',
        providerBuiltin: true,
        model: opts.model === undefined ? 'gpt-5.4' : opts.model,
        turnState: null,
        runtimeSessionId: randomUUID(),
        startedAt: new Date(clock),
        runClaimedAt: new Date(clock),
        createdAt: new Date(clock),
        dispatchOrigin: opts.dispatchOrigin ?? SessionDispatchOrigin.USER,
        openedBy: opts.openedBy ?? 'PERSON',
      },
    });
    return id;
  }

  async function bindProject(ownerId: string, sessionId: string, workspaceId: string, title: string, status: ProjectStatus) {
    const id = randomUUID();
    await db.project.create({
      data: {
        id,
        ownerId,
        title,
        status,
        coordinatorSessionId: sessionId,
        coordinatorWorkspaceId: workspaceId,
      },
    });
    return id;
  }

  const alice = await createOwner('alice');
  const bob = await createOwner('bob');
  const machine = await createRunner(alice.id, 'machine');
  const homeWs = await createWorkspace(alice.id, machine.id, 'home');
  const otherWs = await createWorkspace(alice.id, machine.id, 'elsewhere');

  const bobMachine = await createRunner(bob.id, 'bob-machine');
  const bobWs = await createWorkspace(bob.id, bobMachine.id, 'bob-home');
  const bobSession = await createSession(bob.id, bobMachine.id, bobWs, { title: 'Bob session' });

  // Four live calling sessions on codex / gpt-5.4: bound OPEN, bound DONE, bound CANCELLED, unbound.
  const openCaller = await createSession(alice.id, machine.id, homeWs, {
    title: 'Coordinator of OPEN', engine: 'codex', provider: 'codex', model: 'gpt-5.4', openedBy: 'COORDINATOR',
  });
  const openProjectId = await bindProject(alice.id, openCaller, homeWs, 'Existing OPEN', ProjectStatus.OPEN);

  const doneCaller = await createSession(alice.id, machine.id, homeWs, {
    title: 'Coordinator of DONE', engine: 'codex', provider: 'codex', model: 'gpt-5.4', openedBy: 'COORDINATOR',
  });
  const doneProjectId = await bindProject(alice.id, doneCaller, homeWs, 'Existing DONE', ProjectStatus.DONE);

  const cancelledCaller = await createSession(alice.id, machine.id, homeWs, {
    title: 'Coordinator of CANCELLED', engine: 'codex', provider: 'codex', model: 'gpt-5.4', openedBy: 'COORDINATOR',
  });
  const cancelledProjectId = await bindProject(alice.id, cancelledCaller, homeWs, 'Existing CANCELLED', ProjectStatus.CANCELLED);

  const unboundCaller = await createSession(alice.id, machine.id, homeWs, {
    title: 'Unbound caller', engine: 'codex', provider: 'codex', model: 'gpt-5.4', openedBy: 'PERSON',
  });

  // One-shot judgment session on the same workspace.
  const judgmentCaller = await createSession(alice.id, machine.id, homeWs, {
    title: 'Judgment session',
    engine: 'codex',
    provider: 'codex',
    model: 'gpt-5.4',
    dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
    openedBy: 'COORDINATOR',
  });

  // A NEWER person-opened session on claude / claude-sonnet-4-6 in the same workspace:
  // proves the new coordinator follows the calling session's anchor (codex/gpt-5.4), NOT the workspace default!
  await createSession(alice.id, machine.id, homeWs, {
    title: 'Workspace default Claude session',
    engine: 'claude',
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    openedBy: 'PERSON',
  });

  const fileCard = async (
    sessionId: string,
    token: string,
    input: Record<string, unknown>,
    toolName = PROJECT_CREATE_APPROVAL_TOOL_NAME,
  ) => {
    const res = await call(server!, 'POST', `/api/runner/sessions/${uuidToBase62(sessionId)}/approvals`, token, {
      toolName,
      input,
    });
    assert.ok(res.status < 300, `fileCard failed: ${res.status} ${res.text}`);
    return res.json.id as string;
  };

  const decideCard = async (
    ownerLogin: () => Promise<string>,
    sessionId: string,
    approvalId: string,
    behavior: 'allow' | 'deny',
  ) => {
    const res = await call(
      server!,
      'POST',
      `/api/sessions/${uuidToBase62(sessionId)}/approvals/${approvalId}/decision`,
      await ownerLogin(),
      { behavior },
    );
    assert.ok(res.status < 300, `decideCard failed: ${res.status} ${res.text}`);
  };

  const postProject = (
    body: Record<string, unknown>,
    sessionId?: string,
    runnerToken = machine.token,
  ) =>
    call(
      server!,
      'POST',
      '/api/runner/projects',
      runnerToken,
      body,
      // Send base62 public id header (no orchestration token!) to exercise real HTTP wire decoding.
      sessionId ? { 'x-orbit-session-id': uuidToBase62(sessionId) } : undefined,
    );

  // ── (1), (4), (5): bound OPEN, bound DONE, bound CANCELLED, and unbound sessions ──────────────
  await t.test('(1)/(4)/(5)/(7) bound and unbound sessions spin off with a current opening and caller receipt', async () => {
    const scenarios = [
      {
        label: 'bound OPEN',
        callerId: openCaller,
        existingProjectId: openProjectId,
        existingTitle: 'Coordinator of OPEN',
        brief: 'Carry over context from OPEN project.',
      },
      {
        label: 'bound DONE',
        callerId: doneCaller,
        existingProjectId: doneProjectId,
        existingTitle: 'Coordinator of DONE',
        brief: undefined,
      },
      {
        label: 'bound CANCELLED',
        callerId: cancelledCaller,
        existingProjectId: cancelledProjectId,
        existingTitle: 'Coordinator of CANCELLED',
        brief: 'Fresh start after CANCELLED project.',
      },
      {
        label: 'unbound',
        callerId: unboundCaller,
        existingProjectId: null,
        existingTitle: 'Unbound caller',
        // Exercise the exact 10,000-character upper bound on brief.
        brief: 'b'.repeat(10_000),
      },
    ] as const;

    const approvalUuids: string[] = [];

    for (const s of scenarios) {
      const payload = {
        title: `Spin-off from ${s.label} ${RUN}`,
        goal: `Goal for ${s.label}`,
        instructions: `Instructions for ${s.label}`,
        acceptanceCriteriaItems: [
          { text: `Criterion for ${s.label}`, verificationMethod: 'PostgreSQL integration test passes' },
        ],
        newCoordinator: true,
        brief: s.brief,
      };
      const approvalId = await fileCard(s.callerId, machine.token, payload);
      await decideCard(alice.login, s.callerId, approvalId, 'allow');

      // Verify the human decision stamped decidedById on the approval row.
      const approvalRow = await db.approval.findUniqueOrThrow({ where: { id: toUuid(approvalId) } });
      assert.equal(approvalRow.status, 'ALLOWED');
      assert.equal(approvalRow.decidedById, alice.id);
      approvalUuids.push(approvalRow.id);

      const res = await postProject({ ...payload, approvalId }, s.callerId);
      assert.equal(res.status, 201, `${s.label} expected 201, got ${res.status}: ${res.text}`);

      // (5) Response contains created project and coordinatorSessionId, WITHOUT coordinatorInstructions.
      assert.equal('coordinatorInstructions' in res.json, false, `${s.label} must not return coordinatorInstructions`);
      assert.equal(res.json.title, payload.title);
      assert.equal(res.json.goal, payload.goal);
      assert.equal(res.json.instructions, payload.instructions);
      assert.ok(typeof res.json.coordinatorSessionId === 'string' && res.json.coordinatorSessionId.length > 0);
      assert.equal(res.json.originSessionId, uuidToBase62(s.callerId));
      assert.equal(res.json.createdByApprovalId, uuidToBase62(approvalRow.id));

      const createdProjectUuid = toUuid(res.json.id as string);
      const newCoordUuid = toUuid(res.json.coordinatorSessionId as string);
      assert.notEqual(newCoordUuid, s.callerId, `${s.label} must open a fresh coordinator, not reuse caller`);

      // (4) Verify DB rows directly via second connection / Prisma.
      const projectRow = await db.project.findUniqueOrThrow({ where: { id: createdProjectUuid } });
      assert.equal(projectRow.originSessionId, s.callerId);
      assert.equal(projectRow.createdByApprovalId, approvalRow.id);
      assert.equal(projectRow.coordinatorSessionId, newCoordUuid);
      assert.equal(projectRow.coordinatorWorkspaceId, homeWs);

      const coordSession = await db.session.findUniqueOrThrow({ where: { id: newCoordUuid } });
      assert.equal(coordSession.parentSessionId, null, 'new coordinator must have parentSessionId = null');
      assert.equal(coordSession.workspaceId, homeWs);
      assert.equal(coordSession.engine, 'codex', `${s.label}: engine must anchor to caller, not workspace default`);
      assert.equal(coordSession.provider, 'codex', `${s.label}: provider must anchor to caller`);
      assert.equal(coordSession.providerBuiltin, true);
      assert.equal(coordSession.model, 'gpt-5.4', `${s.label}: model must anchor to caller`);

      // (7) The server's opening is still current, with origin and brief after the standing body.
      // Smart model selection is on for this owner (preferences = {}).
      const standing = buildCoordinatorInstructions(payload.title, createdProjectUuid, true);
      assert.equal(coordSession.promptByOrbit, true);
      assert.ok(coordSession.prompt.startsWith(standing + '\n\n'));
      assert.equal(coordinatorOpeningIsCurrent(coordSession.prompt, createdProjectUuid, true), true);
      const appended = coordSession.prompt.slice(standing.length);
      const originId = uuidToBase62(s.callerId);
      const originProjectId = s.existingProjectId ? uuidToBase62(s.existingProjectId) : null;
      const originProject = originProjectId ? ` in [project](orbit-project:${originProjectId}) (id: ${originProjectId})` : '';
      assert.ok(appended.startsWith(
        `\n\nSpin-off origin: [session](orbit-session:${originId}) (origin_session_id: ${originId})${originProject}.\n\n`,
      ));
      assert.match(appended, /On turn 1, always read project_get for this project and read the origin brief if provided/);
      assert.match(appended, /File tasks and call project_request_start only if the brief explicitly states a task plan and asks you to file it/);
      assert.match(appended, /Otherwise report readiness and wait for the owner/);
      if (s.brief) {
        assert.ok(appended.endsWith(`<origin_brief>\n${s.brief}\n</origin_brief>`));
      } else {
        assert.doesNotMatch(appended, /<origin_brief>/);
      }

      // Calling session was NOT rebound and NOT renamed.
      const callerSessionAfter = await db.session.findUniqueOrThrow({ where: { id: s.callerId } });
      assert.equal(callerSessionAfter.title, s.existingTitle);
      if (s.existingProjectId) {
        const existingProj = await db.project.findUniqueOrThrow({ where: { id: s.existingProjectId } });
        assert.equal(existingProj.coordinatorSessionId, s.callerId);
      } else {
        const boundCount = await db.project.count({ where: { coordinatorSessionId: s.callerId } });
        assert.equal(boundCount, 0, 'unbound caller must remain unbound');
      }
    }

    // Brief > 10,000 chars is rejected 400 at DTO validation.
    const tooLong = await postProject({
      title: `Too long brief ${RUN}`,
      newCoordinator: true,
      brief: 'b'.repeat(10_001),
    }, unboundCaller);
    assert.equal(tooLong.status, 400, tooLong.text);

    // DB unique constraint on created_by_approval_id refuses duplicates while allowing multiple NULLs.
    await assert.rejects(
      () =>
        sql.query(
          `INSERT INTO "project" ("id", "title", "owner_id", "created_by_approval_id", "updated_at")
           VALUES ($1::uuid, 'dup', $2::uuid, $3::uuid, NOW())`,
          [randomUUID(), alice.id, approvalUuids[0]],
        ),
      (err: { code?: string }) => err?.code === '23505',
    );
  });

  // ── (2) Invalid approvals are refused 403 and write nothing ───────────────────────────────────
  await t.test('(2) missing, auto-allowed, pending, denied, mismatched, wrong-tool, cross-session, cross-owner approvals refused 403', async () => {
    const beforeProjects = await db.project.count({ where: { ownerId: alice.id } });
    const beforeSessions = await db.session.count({ where: { ownerId: alice.id } });

    const basePayload = {
      title: `Refused spin-off ${RUN}`,
      goal: 'Must not be created',
      newCoordinator: true,
      brief: 'Original brief',
    };

    // 2a. Missing approvalId
    const missing = await postProject(basePayload, openCaller);
    assert.equal(missing.status, 403, missing.text);
    assert.equal(missing.json.code, PROJECT_SPINOFF_APPROVAL_REQUIRED);

    // 2b. Auto-allowed (status = ALLOWED, decidedById = null)
    const autoApprovalId = randomUUID();
    await db.approval.create({
      data: {
        id: autoApprovalId,
        sessionId: openCaller,
        toolName: PROJECT_CREATE_APPROVAL_TOOL_NAME,
        input: basePayload as unknown as Prisma.InputJsonValue,
        status: 'ALLOWED',
        decidedById: null,
        decidedAt: new Date(),
        message: 'Allowed by workspace standing rule',
      },
    });
    const autoRes = await postProject({ ...basePayload, approvalId: uuidToBase62(autoApprovalId) }, openCaller);
    assert.equal(autoRes.status, 403, autoRes.text);
    assert.equal(autoRes.json.code, PROJECT_SPINOFF_APPROVAL_REQUIRED);

    // 2c. Pending approval
    const pendingId = await fileCard(openCaller, machine.token, basePayload);
    const pendingRes = await postProject({ ...basePayload, approvalId: pendingId }, openCaller);
    assert.equal(pendingRes.status, 403, pendingRes.text);
    assert.equal(pendingRes.json.code, PROJECT_SPINOFF_APPROVAL_REQUIRED);

    // 2d. Denied approval (human clicked deny)
    const deniedId = await fileCard(openCaller, machine.token, basePayload);
    await decideCard(alice.login, openCaller, deniedId, 'deny');
    const deniedRes = await postProject({ ...basePayload, approvalId: deniedId }, openCaller);
    assert.equal(deniedRes.status, 403, deniedRes.text);
    assert.equal(deniedRes.json.code, PROJECT_SPINOFF_APPROVAL_REQUIRED);

    // 2e. Mismatched payload (different title, different brief, and card without newCoordinator: true)
    const humanValidId = await fileCard(openCaller, machine.token, basePayload);
    await decideCard(alice.login, openCaller, humanValidId, 'allow');

    const diffTitle = await postProject({ ...basePayload, title: 'Tampered title', approvalId: humanValidId }, openCaller);
    assert.equal(diffTitle.status, 403, diffTitle.text);
    assert.equal(diffTitle.json.code, PROJECT_SPINOFF_APPROVAL_MISMATCHED);

    const diffBrief = await postProject({ ...basePayload, brief: 'Tampered brief', approvalId: humanValidId }, openCaller);
    assert.equal(diffBrief.status, 403, diffBrief.text);
    assert.equal(diffBrief.json.code, PROJECT_SPINOFF_APPROVAL_MISMATCHED);

    const defaultModeCardId = await fileCard(openCaller, machine.token, {
      title: basePayload.title,
      goal: basePayload.goal,
      brief: basePayload.brief,
    });
    await decideCard(alice.login, openCaller, defaultModeCardId, 'allow');
    const modeMismatch = await postProject({ ...basePayload, approvalId: defaultModeCardId }, openCaller);
    assert.equal(modeMismatch.status, 403, modeMismatch.text);
    assert.equal(modeMismatch.json.code, PROJECT_SPINOFF_APPROVAL_MISMATCHED);

    // 2f. Wrong toolName (human-approved orbit_task_create)
    const wrongToolId = await fileCard(openCaller, machine.token, basePayload, 'orbit_task_create');
    await decideCard(alice.login, openCaller, wrongToolId, 'allow');
    const wrongToolRes = await postProject({ ...basePayload, approvalId: wrongToolId }, openCaller);
    assert.equal(wrongToolRes.status, 403, wrongToolRes.text);
    assert.equal(wrongToolRes.json.code, PROJECT_SPINOFF_APPROVAL_MISMATCHED);

    // 2g. Cross-session approval (human-approved card raised by unboundCaller, presented by openCaller)
    const otherSessionCardId = await fileCard(unboundCaller, machine.token, basePayload);
    await decideCard(alice.login, unboundCaller, otherSessionCardId, 'allow');
    const crossSessionRes = await postProject({ ...basePayload, approvalId: otherSessionCardId }, openCaller);
    assert.equal(crossSessionRes.status, 403, crossSessionRes.text);
    assert.equal(crossSessionRes.json.code, PROJECT_SPINOFF_APPROVAL_MISMATCHED);

    // 2h. Cross-owner approval (human-approved card belonging to Bob, presented by Alice)
    const bobCardId = await fileCard(bobSession, bobMachine.token, basePayload);
    await decideCard(bob.login, bobSession, bobCardId, 'allow');
    const crossOwnerRes = await postProject({ ...basePayload, approvalId: bobCardId }, openCaller);
    assert.equal(crossOwnerRes.status, 403, crossOwnerRes.text);
    assert.equal(crossOwnerRes.json.code, PROJECT_SPINOFF_APPROVAL_REQUIRED);

    // Nothing was written across all refusals.
    assert.equal(await db.project.count({ where: { ownerId: alice.id } }), beforeProjects);
    assert.equal(await db.session.count({ where: { ownerId: alice.id } }), beforeSessions);
  });

  // ── (3) Headless callers and one-shot judgment sessions refused 403 ───────────────────────────
  await t.test('(3) headless callers and one-shot judgment sessions passing newCoordinator: true are refused 403', async () => {
    const beforeProjects = await db.project.count({ where: { ownerId: alice.id } });
    const beforeSessions = await db.session.count({ where: { ownerId: alice.id } });

    const payload = {
      title: `Blocked caller ${RUN}`,
      newCoordinator: true,
      brief: 'Should never be created',
    };

    // Headless caller (no x-orbit-session-id header) even with a valid approvalId.
    const validCardId = await fileCard(openCaller, machine.token, payload);
    await decideCard(alice.login, openCaller, validCardId, 'allow');
    const headlessRes = await postProject({ ...payload, approvalId: validCardId }, undefined);
    assert.equal(headlessRes.status, 403, headlessRes.text);
    assert.equal(headlessRes.json.code, PROJECT_SPINOFF_SESSION_REQUIRED);

    // One-shot judgment session (dispatchOrigin = PROJECT_COORDINATOR), even with its own valid human-approved card.
    const judgmentCardId = await fileCard(judgmentCaller, machine.token, payload);
    await decideCard(alice.login, judgmentCaller, judgmentCardId, 'allow');
    const judgmentRes = await postProject({ ...payload, approvalId: judgmentCardId }, judgmentCaller);
    assert.equal(judgmentRes.status, 403, judgmentRes.text);
    assert.equal(judgmentRes.json.code, PROJECT_SPINOFF_JUDGMENT_FORBIDDEN);

    assert.equal(await db.project.count({ where: { ownerId: alice.id } }), beforeProjects);
    assert.equal(await db.session.count({ where: { ownerId: alice.id } }), beforeSessions);
  });

  // ── (6) Cross-workspace workspaceId stays orchestration-gated ─────────────────────────────────
  await t.test('(6) cross-workspace workspaceId remains orchestration-gated even with newCoordinator: true', async () => {
    const beforeProjects = await db.project.count({ where: { ownerId: alice.id } });
    const beforeSessions = await db.session.count({ where: { ownerId: alice.id } });

    const payload = {
      title: `Cross-workspace ${RUN}`,
      workspaceId: uuidToBase62(otherWs),
      newCoordinator: true,
    };
    const cardId = await fileCard(openCaller, machine.token, payload);
    await decideCard(alice.login, openCaller, cardId, 'allow');

    // Orchestration is off and no orchestration token is sent -> refused 403.
    const res = await postProject({ ...payload, approvalId: cardId }, openCaller);
    assert.equal(res.status, 403, res.text);

    assert.equal(await db.project.count({ where: { ownerId: alice.id } }), beforeProjects);
    assert.equal(await db.session.count({ where: { ownerId: alice.id } }), beforeSessions);
  });

  await t.test('human approval survives concurrent and serial retries and resolves the current coordinator', async () => {
    const payload = { title: 'Replay test', newCoordinator: true };
    const approvalId = await fileCard(openCaller, machine.token, { ...payload, coordinator: { mode: 'bind' } });
    const row = await db.approval.findUniqueOrThrow({ where: { id: toUuid(approvalId) } });
    assert.deepEqual((row.input as Prisma.JsonObject).coordinator, {
      mode: 'new', currentProject: { id: uuidToBase62(openProjectId), title: 'Existing OPEN', status: 'OPEN' },
      workspace: { id: uuidToBase62(homeWs), name: `home-${RUN}` }, engine: 'codex',
    });
    await decideCard(alice.login, openCaller, approvalId, 'deny');
    const allowed = await fileCard(openCaller, machine.token, payload);
    assert.notEqual(allowed, approvalId);
    await decideCard(alice.login, openCaller, allowed, 'allow');
    const count = await db.approval.count({ where: { sessionId: openCaller } });
    assert.equal(await fileCard(openCaller, machine.token, { newCoordinator: true, title: payload.title }), allowed);
    assert.equal(await db.approval.count({ where: { sessionId: openCaller } }), count);

    const create = () => postProject({ ...payload, approvalId: allowed }, openCaller);
    const [first, second] = await Promise.all([create(), create()]);
    const third = await create();
    for (const result of [first, second, third]) {
      assert.equal(result.status, 201, result.text);
      assert.equal(result.json.id, first.json.id);
      assert.ok(result.json.coordinatorSessionId);
      assert.equal(result.json.coordinatorSessionId, first.json.coordinatorSessionId);
    }
    assert.equal(await db.project.count({ where: { createdByApprovalId: toUuid(allowed) } }), 1);
    const readDestination = async () => {
      const result = await call(server!, 'GET', `/api/sessions/${uuidToBase62(openCaller)}/approvals`, await alice.login());
      assert.equal(result.status, 200, result.text);
      // Approval create uses the runner's UUID protocol. The session read serves public IDs.
      const card = result.json.find((entry: { id: string }) => toUuid(entry.id) === toUuid(allowed));
      assert.ok(card?.createdProject, result.text);
      const { id, coordinatorSessionId } = card.createdProject;
      return { id, coordinatorSessionId };
    };
    assert.deepEqual(await readDestination(), { id: first.json.id, coordinatorSessionId: first.json.coordinatorSessionId });
    const replacement = await createSession(alice.id, machine.id, homeWs, { title: 'Replacement coordinator' });
    await db.project.update({ where: { id: toUuid(first.json.id) }, data: { coordinatorSessionId: replacement } });
    assert.deepEqual(await readDestination(), { id: first.json.id, coordinatorSessionId: uuidToBase62(replacement) });
  });

  await t.test('retry heals a stamped insert after coordinator bind fails', async () => {
    const payload = { title: 'Interrupted spin-off', newCoordinator: true };
    const approvalId = await fileCard(openCaller, machine.token, payload);
    await decideCard(alice.login, openCaller, approvalId, 'allow');
    const requestId = randomUUID();
    const create = () => call(server!, 'POST', '/api/runner/projects', machine.token, { ...payload, approvalId },
      { 'x-orbit-session-id': uuidToBase62(openCaller), 'x-orbit-request-id': requestId });
    await sql.query(`CREATE FUNCTION fail_spinoff_bind() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated coordinator bind failure'; END $$;
      CREATE TRIGGER fail_spinoff_bind BEFORE UPDATE OF coordinator_session_id ON project
      FOR EACH ROW WHEN (NEW.created_by_approval_id = '${toUuid(approvalId)}' AND NEW.coordinator_session_id IS NOT NULL)
      EXECUTE FUNCTION fail_spinoff_bind()`);
    try {
      assert.ok((await create()).status >= 400);
    } finally {
      await sql.query('DROP TRIGGER fail_spinoff_bind ON project; DROP FUNCTION fail_spinoff_bind()');
    }
    const partial = await db.project.findUniqueOrThrow({ where: { createdByApprovalId: toUuid(approvalId) } });
    assert.equal(partial.coordinatorSessionId, null);
    const healed = await create();
    assert.equal(healed.status, 201, healed.text);
    assert.equal(healed.json.id, uuidToBase62(partial.id));
    assert.equal(healed.json.requestReceipt.replayed, true);
    const coordinator = await db.session.findUniqueOrThrow({ where: { id: toUuid(healed.json.coordinatorSessionId) } });
    assert.equal(coordinator.deletedAt, null);
  });

  await t.test('capable bound caller reconciles receipts before refusal and legacy caller still gets a card', async () => {
    const caller = await createSession(alice.id, machine.id, homeWs, { title: 'Receipt origin' });
    const payload = { title: 'Original create' };
    const ask = (input: typeof payload, acceptsNewCoordinator?: boolean) =>
      call(server!, 'POST', `/api/runner/sessions/${uuidToBase62(caller)}/approvals`, machine.token,
        { toolName: PROJECT_CREATE_APPROVAL_TOOL_NAME, input, acceptsNewCoordinator });
    const created = await call(server!, 'POST', '/api/runner/projects', machine.token, payload,
      { 'x-orbit-session-id': uuidToBase62(caller), 'x-orbit-request-id': randomUUID() });
    assert.equal(created.status, 201, created.text);
    const other = { title: 'Another project' };
    const refusal = await ask(other, true);
    assert.equal(refusal.status, 409, refusal.text);
    assert.equal(refusal.json.code, 'ALREADY_COORDINATING');
    assert.match(refusal.json.message, /newCoordinator: true/);
    assert.equal(refusal.json.recovery.actionCode, 'RETRY_WITH_NEW_COORDINATOR');
    assert.equal(await db.approval.count({ where: { sessionId: caller } }), 0);
    const replay = await ask(payload, true);
    assert.equal(replay.status, 201, replay.text);
    assert.equal(replay.json.status, 'ALLOWED');
    assert.equal(replay.json.supportsNewCoordinator, true);
    const legacy = await ask(other);
    assert.equal(legacy.status, 201, legacy.text);
    assert.equal(legacy.json.status, 'PENDING');
    assert.equal(legacy.json.supportsNewCoordinator, true);
    const row = await db.approval.findUniqueOrThrow({ where: { id: toUuid(legacy.json.id) } });
    assert.equal(((row.input as Prisma.JsonObject).coordinator as Prisma.JsonObject).mode, 'bind');
  });
});
