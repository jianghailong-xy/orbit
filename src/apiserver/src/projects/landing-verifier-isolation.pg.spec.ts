/**
 * Agent-First Landing P1c: `LANDING_VERIFIER` & `POLICY_GATE` isolation, server-side MCP allowlist
 * guard, `POST /runner/git-credential` write/push refusal, `BROWSER_VISUAL` login isolation,
 * `SANDBOX_SMOKE` `landingStepId` tagging & auto-stop, verifier honesty check (`PASS` without
 * `evidenceFileIds` -> `INCONCLUSIVE` -> retry once -> `JUDGING`), `CHECK_MUTATED_TREE`, and
 * pre-`PUSH` cancellation/supersession teardown (`J-T8`, `M-T6`, `M-T10`), and what skips later stages: a
 * final `FAILED` or `INCONCLUSIVE` does, an agent step ending `NEEDS_OWNER` does not (§5.2).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-verifier-isolation.pg.spec.ts
 */
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  CreatorType,
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  type PrismaClient,
  type Runner,
} from '@prisma/client';
import {
  AgentProvider,
  MANAGED_RUNNER_GENERATION_HEADER,
  MANAGED_RUNNER_INSTANCE_CAPABILITY,
  MANAGED_RUNNER_POD_UID_HEADER,
  uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import { startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import type { ManagedRunnerBrowserService } from '../managed-runners/browser-state';
import { SandboxControl } from '../managed-runners/sandbox-control';
import { extractLandingStepIdFromPurpose } from '../managed-runners/sandbox-lifecycle';
import { sandboxUnpackPodName } from '../managed-runners/managed-sandbox-pods';
import type { SandboxRuntime } from '../managed-runners/sandbox-worker';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { LANDING_SESSION_TOOL_FORBIDDEN } from '../runner-api/landing-mcp-allowlist.guard';
import { LANDING_SESSION_GIT_WRITE_FORBIDDEN } from '../runner-api/runner-git-credential.controller';
import type { SessionsService } from '../sessions/sessions.service';
import { sandboxWorld } from '../test-support/sandbox-world';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { deterministicLandingSessionId } from './landing-candidate';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);

function makeSessionsDouble(prisma: PrismaClient, runnerId: string, workspaceId: string) {
  const created: Array<{ id: string; openedBy?: string; prompt: string }> = [];
  const turns: Array<{ sessionId: string; content: string }> = [];
  const interrupted: string[] = [];

  const sessions = {
    async create(
      ownerId: string,
      dto: { workspaceId?: string; title?: string; prompt: string; provider?: string; model?: string },
      opts?: {
        id?: string;
        openedBy?: string;
        candidateCommit?: { candidateId: string; candidateCommitSha: string; codebase: { id: string; canonicalRepoUrl: string; rootCommitSha: string | null; configRevision: bigint; refAuthority: string } };
      },
    ) {
      const id = opts?.id ?? randomUUID();
      const row = await prisma.session.create({
        data: {
          id,
          ownerId,
          creatorId: ownerId,
          workspaceId: dto.workspaceId ?? workspaceId,
          assignedRunnerId: runnerId,
          title: dto.title ?? 'Landing Internal Session',
          prompt: dto.prompt,
          provider: dto.provider ?? AgentProvider.CODEX,
          engine: dto.provider ?? AgentProvider.CODEX,
          model: dto.model ?? 'gpt-5-codex',
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          openedBy: opts?.openedBy ?? 'LANDING_VERIFIER',
          ...(opts?.candidateCommit
            ? {
                sourceState: 'SELECTED',
                sourceKind: 'CANDIDATE_COMMIT',
                sourceCodebaseId: opts.candidateCommit.codebase.id,
                sourceRepoUrl: opts.candidateCommit.codebase.canonicalRepoUrl,
                sourceRootCommitSha: opts.candidateCommit.codebase.rootCommitSha,
                sourceRef: `refs/heads/orbit/candidate/${opts.candidateCommit.candidateId}`,
                sourceRevisionSha: opts.candidateCommit.candidateCommitSha,
                sourceConfigRevision: opts.candidateCommit.codebase.configRevision,
                sourceRefAuthority: opts.candidateCommit.codebase.refAuthority,
                sourceRequiredContains: [],
              }
            : {}),
        },
        select: { id: true },
      });
      created.push({ id: row.id, openedBy: opts?.openedBy, prompt: dto.prompt });
      return row;
    },
    async receiveBlockedReasonFor(_ownerId: string, sessionId: string): Promise<string | null> {
      const s = await prisma.session.findUnique({
        where: { id: sessionId },
        select: { finishedAt: true, deletedAt: true, completedAt: true },
      });
      if (!s || s.deletedAt) return 'SESSION_GONE';
      if (s.finishedAt || s.completedAt) return 'SESSION_ENDED';
      return null;
    },
    async createTurn(_ownerId: string, sessionId: string, dto: { content: string }) {
      turns.push({ sessionId, content: dto.content });
      return { id: randomUUID(), sessionId };
    },
    async interrupt(_ownerId: string, sessionId: string) {
      interrupted.push(sessionId);
      return { interrupted: true };
    },
  } as unknown as SessionsService;

  return { sessions, created, turns, interrupted };
}

test('Agent-First Landing P1c: LANDING_VERIFIER isolation, MCP allowlist, git-credential refusal, honesty & teardown', {
  skip, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const db = prisma as unknown as PrismaService;
  let server: Apiserver | undefined;

  t.after(async () => {
    await server?.stop();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const jwtSecret = `p1c-verifier-iso-${randomUUID()}`;
  server = await startApiserver(url, jwtSecret);

  // Tenant A (primary) & Tenant B (cross-tenant check).
  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `p1c-ver-${ownerId}@test.invalid`, name: 'Verifier Owner', passwordHash: 'x' },
  });
  const otherOwnerId = randomUUID();
  await prisma.user.create({
    data: { id: otherOwnerId, email: `p1c-other-${otherOwnerId}@test.invalid`, name: 'Other Owner', passwordHash: 'x' },
  });

  const runnerId = randomUUID();
  const runnerToken = `p1c-ver-tok-${randomUUID()}`;
  const runner: Runner = await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `p1c-ver-runner-${runnerId.slice(0, 8)}`,
      tokenHash: createHash('sha256').update(runnerToken).digest('hex'),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });

  const otherRunnerId = randomUUID();
  const otherRunnerToken = `p1c-other-tok-${randomUUID()}`;
  await prisma.runner.create({
    data: {
      id: otherRunnerId,
      ownerId: otherOwnerId,
      name: `p1c-other-runner-${otherRunnerId.slice(0, 8)}`,
      tokenHash: createHash('sha256').update(otherRunnerToken).digest('hex'),
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });

  const repoUrl = `https://github.com/acme/p1c-verifier-${ownerId.slice(0, 8)}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId: runner.id,
      name: `p1c-ver-ws-${ownerId.slice(0, 8)}`,
      workDir: `/tmp/p1c-ver-${ownerId.slice(0, 8)}`,
      repoUrl,
      enabled: true,
    },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);

  const coordinatorSessionId = randomUUID();
  await prisma.session.create({
    data: {
      id: coordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      title: 'Verifier Test Coordinator',
      prompt: 'Coordinate',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      model: 'gpt-5-codex',
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
    },
  });

  const projectId = randomUUID();
  await prisma.project.create({
    data: {
      id: projectId,
      ownerId,
      title: 'P1c Verifier Project',
      status: ProjectStatus.OPEN,
      coordinatorSessionId,
      coordinatorWorkspaceId: workspaceId,
    },
  });

  const codebaseId = randomUUID();
  await prisma.projectCodebase.create({
    data: {
      id: codebaseId,
      projectId,
      ownerId,
      slot: 'primary',
      canonicalRepoUrl: repoUrl,
      rootCommitSha: SHA('a'),
      upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/project/p1c-ver',
      refAuthority: 'REMOTE',
    },
  });

  await prisma.projectLandingPolicy.create({
    data: {
      projectId,
      ownerId,
      authority: 'AUTOMATIC',
      policyText: 'Run verifier checks with screenshot and smoke evidence.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
    },
  });

  const taskId = randomUUID();
  await prisma.task.create({
    data: {
      id: taskId,
      ownerId,
      creatorType: CreatorType.USER,
      creatorId: ownerId,
      projectId,
      title: 'UI settings page update',
      completionCriterion: TaskCompletionCriterion.EXECUTABLE,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      status: 'DONE',
    },
  });

  // Real Postgres-backed SandboxLifecycle + SandboxControl via sandboxWorld.
  const world = await sandboxWorld(prisma);
  await world.sweepNow();
  const sandboxRuntime = {
    enabled: true,
    lifecycle: world.lifecycle,
    sweep: world.sweep,
    readiness: world.readiness,
  } as unknown as SandboxRuntime;
  const sandboxControl = new SandboxControl(db, sandboxRuntime);

  const browserClears: Array<{ ownerId: string; runnerId: string }> = [];
  const browserDouble = {
    async clear(owner: string, _person: string, rId: string) {
      browserClears.push({ ownerId: owner, runnerId: rId });
      return { requestedAt: new Date().toISOString() };
    },
  } as unknown as ManagedRunnerBrowserService;

  const double = makeSessionsDouble(prisma, runner.id, workspaceId);
  const verifiers = new LandingVerifierService(db, double.sessions, sandboxControl, browserDouble);
  const policyGate = new PolicyGateService(db, verifiers, double.sessions);
  const cleanedHoldingRefs: string[] = [];
  const candidates = new LandingCandidateService(
    db,
    policyGate,
    verifiers,
    double.sessions,
    undefined,
    undefined,
    {
      async cleanupHoldingRef(arg) {
        cleanedHoldingRefs.push(arg.candidateRef);
      },
    },
  );

  // Create one live POLICY_GATE session and one live LANDING_VERIFIER session for HTTP guard tests.
  const policyGateSessionId = randomUUID();
  const verifierSessionId = randomUUID();
  await prisma.session.createMany({
    data: [
      {
        id: policyGateSessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        title: 'HTTP Guard Policy Gate',
        prompt: 'Plan',
        provider: AgentProvider.CODEX,
        engine: AgentProvider.CODEX,
        dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
        openedBy: 'POLICY_GATE',
      },
      {
        id: verifierSessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        title: 'HTTP Guard Verifier',
        prompt: 'Verify',
        provider: AgentProvider.CODEX,
        engine: AgentProvider.CODEX,
        dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
        openedBy: 'LANDING_VERIFIER',
      },
    ],
  });

  // ── (1) Server-side MCP allowlist guard over real HTTP apiserver ────────────────────────────────
  await t.test('(1) Server-side MCP allowlist guard enforces POLICY_GATE and LANDING_VERIFIER boundaries', async () => {
    const callRunner = (
      method: string,
      path: string,
      sessionId: string,
      body?: Record<string, unknown>,
      token = runnerToken,
    ) =>
      fetch(`http://127.0.0.1:${server!.port}/api${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Orbit-Session-Id': uuidToBase62(sessionId),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // POLICY_GATE disallowed routes -> 403 LANDING_SESSION_TOOL_FORBIDDEN.
    for (const [method, path, body] of [
      ['POST', '/runner/tasks', { title: 'sneaky task' }],
      ['POST', '/runner/sessions', { prompt: 'sneaky session', workspaceId }],
      ['GET', '/runner/sessions', undefined],
      ['POST', '/runner/wiki/notes', { body: 'poison note' }],
      ['POST', '/runner/projects', { title: 'sneaky project' }],
      ['POST', '/runner/owner-requests', { kind: 'DECISION', title: 'sneaky' }],
      ['POST', '/runner/settings-proposals', { changes: [] }],
      ['POST', '/runner/drive/delete', { path: '/important.txt' }],
      ['POST', `/runner/projects/${uuidToBase62(projectId)}/landings/${uuidToBase62(randomUUID())}/steps/${uuidToBase62(randomUUID())}/verifier-result`, { result: 'PASS', summary: 'forged' }],
    ] as const) {
      const res = await callRunner(method, path, policyGateSessionId, body);
      assert.equal(res.status, 403, `POLICY_GATE must be forbidden on ${method} ${path}`);
      const json = (await res.json()) as { code?: string };
      assert.equal(json.code, LANDING_SESSION_TOOL_FORBIDDEN);
    }

    // POLICY_GATE allowed read-only project, storage, settings & resource routes pass the allowlist guard (not LANDING_SESSION_TOOL_FORBIDDEN).
    const pgProjRes = await callRunner('GET', `/runner/projects/${uuidToBase62(projectId)}`, policyGateSessionId);
    assert.equal(pgProjRes.status, 200);
    for (const readPath of [
      `/runner/files?sessionId=${uuidToBase62(policyGateSessionId)}`,
      '/runner/settings',
      '/runner/tasks',
      '/runner/drive/list?path=%2F',
    ]) {
      const res = await callRunner('GET', readPath, policyGateSessionId);
      assert.notEqual(res.status, 403, `POLICY_GATE must not get 403 on GET ${readPath}`);
    }

    // LANDING_VERIFIER disallowed routes -> 403 LANDING_SESSION_TOOL_FORBIDDEN.
    for (const [method, path, body] of [
      ['POST', '/runner/tasks', { title: 'sneaky task' }],
      ['POST', '/runner/sessions', { prompt: 'sneaky session', workspaceId }],
      ['POST', '/runner/projects', { title: 'sneaky project' }],
      ['POST', '/runner/wiki/notes', { body: 'poison note' }],
      ['POST', '/runner/owner-requests', { kind: 'DECISION', title: 'sneaky' }],
      ['POST', `/runner/projects/${uuidToBase62(projectId)}/landings/${uuidToBase62(randomUUID())}/policy-gate/plan`, {}],
      ['POST', `/runner/projects/${uuidToBase62(projectId)}/landings/${uuidToBase62(randomUUID())}/policy-gate/verdict`, {}],
    ] as const) {
      const res = await callRunner(method, path, verifierSessionId, body);
      assert.equal(res.status, 403, `LANDING_VERIFIER must be forbidden on ${method} ${path}`);
      const json = (await res.json()) as { code?: string };
      assert.equal(json.code, LANDING_SESSION_TOOL_FORBIDDEN);
    }

    // LANDING_VERIFIER allowed file_list route passes the allowlist guard.
    const verFilesRes = await callRunner('GET', `/runner/files?sessionId=${uuidToBase62(verifierSessionId)}`, verifierSessionId);
    assert.equal(verFilesRes.status, 200);

    // Cross-tenant non-oracle: Tenant B sending Tenant A's POLICY_GATE session ID must NOT get LANDING_SESSION_TOOL_FORBIDDEN.
    const crossRes = await callRunner('GET', `/runner/projects/${uuidToBase62(projectId)}`, policyGateSessionId, undefined, otherRunnerToken);
    assert.equal(crossRes.status, 404);
  });

  // ── (2) POST /runner/git-credential refuses write/push scopes for POLICY_GATE & LANDING_VERIFIER ──
  await t.test('(2) POST /runner/git-credential refuses write/push/PUSH_AS_ME scopes for POLICY_GATE and LANDING_VERIFIER', async () => {
    for (const restrictedId of [policyGateSessionId, verifierSessionId]) {
      for (const payload of [
        { workspaceId, host: 'github.com', path: 'acme/repo', purpose: 'PUSH_AS_ME', sessionId: restrictedId },
        { workspaceId, host: 'github.com', path: 'acme/repo', scope: 'PUSH', sessionId: restrictedId },
        { workspaceId, host: 'github.com', path: 'acme/repo', scope: 'WRITE', sessionId: restrictedId },
        { workspaceId, host: 'github.com', path: 'acme/repo' }, // default write-capable token via X-Orbit-Session-Id header
      ]) {
        const res = await fetch(`http://127.0.0.1:${server!.port}/api/runner/git-credential`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${runnerToken}`,
            'Content-Type': 'application/json',
            'X-Orbit-Session-Id': uuidToBase62(restrictedId),
          },
          body: JSON.stringify(payload),
        });
        assert.equal(res.status, 403, `expected 403 for ${JSON.stringify(payload)}`);
        const json = (await res.json()) as { code?: string };
        assert.equal(json.code, LANDING_SESSION_GIT_WRITE_FORBIDDEN);
      }
    }

    // Ordinary COORDINATOR session is NOT refused by LANDING_SESSION_GIT_WRITE_FORBIDDEN (hits WORKSPACE_NOT_FROM_GITHUB 409).
    const coordRes = await fetch(`http://127.0.0.1:${server!.port}/api/runner/git-credential`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${runnerToken}`,
        'Content-Type': 'application/json',
        'X-Orbit-Session-Id': uuidToBase62(coordinatorSessionId),
      },
      body: JSON.stringify({ workspaceId, host: 'github.com', path: 'acme/repo', scope: 'PUSH', sessionId: coordinatorSessionId }),
    });
    assert.equal(coordRes.status, 409);
  });

  // ── (3) BROWSER_VISUAL login isolation, SANDBOX_SMOKE tagging + auto-stop, and Honesty check ────
  await t.test('(3) BROWSER_VISUAL login isolation, SANDBOX_SMOKE landingStepId tagging & auto-stop, and Honesty retry -> JUDGING', async () => {
    // Seed a ManagedRunner row for this owner so BROWSER_VISUAL triggers browser_clear_logins!
    const managedPodUid = randomUUID();
    await prisma.managedRunner.create({
      data: {
        id: randomUUID(),
        runnerId: runner.id,
        ownerId,
        clusterKey: 'p1c-verifier-spec',
        namespace: 'orbit',
        pvcName: `mr-data-${runner.id}`,
        desiredState: 'RUNNING',
        managementState: 'READY',
        generation: 1,
        podUid: managedPodUid,
      },
    });

    const cand = await candidates.createCandidate({
      ownerId,
      projectId,
      codebaseId,
      sourceTaskIds: [taskId],
    });
    const prep = await candidates.onPrepareCompleted({
      ownerId,
      candidateId: cand.candidateId,
      outcome: 'READY',
      baseSha: SHA('a'),
      candidateCommitSha: SHA('b'),
      candidateTreeSha: SHA('c'),
    });

    // Plan with a BROWSER_VISUAL step and a SANDBOX_SMOKE step in Stage 0.
    const submitted = await policyGate.submitPlan({
      ownerId,
      projectId,
      candidateId: cand.candidateId,
      actingSessionId: prep.policySessionId!,
      rawPlan: {
        riskLevel: 'MEDIUM',
        rationale: 'Verify visual UI and sandbox smoke test.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        stages: [{
          stageIndex: 0,
          steps: [
            {
              kind: 'AGENT_CHECK',
              id: 'visual-0',
              name: 'Settings visual check',
              mode: 'BROWSER_VISUAL',
              instructions: 'Open Settings page and capture screenshot.',
              expectedEvidence: 'Screenshot of Settings page',
              why: 'UI change requires visual verification',
            },
            {
              kind: 'AGENT_CHECK',
              id: 'smoke-0',
              name: 'API sandbox smoke',
              mode: 'SANDBOX_SMOKE',
              instructions: 'Boot server in sandbox and hit /health.',
              expectedEvidence: 'HTTP 200 transcript',
              why: 'Verify runtime startup',
            },
          ],
        }],
        explicitlySkipped: [],
      },
    });
    assert.equal(submitted.candidateState, 'VERIFYING');
    assert.equal(submitted.verifierSessionsPlanned.length, 2);

    // Verify BROWSER_VISUAL cleared host browser logins before launch!
    assert.equal(browserClears.length, 1);
    assert.equal(browserClears[0].ownerId, ownerId);
    assert.equal(browserClears[0].runnerId, runner.id);

    const steps = await prisma.projectLandingPlanStep.findMany({
      where: { candidateId: cand.candidateId },
      orderBy: { name: 'asc' },
    });
    const smokeStep = steps.find((s) => s.name === 'API sandbox smoke')!;
    const visualStep = steps.find((s) => s.name === 'Settings visual check')!;
    assert.equal(smokeStep.verifierSessionId, deterministicLandingSessionId('LANDING_VERIFIER', smokeStep.id, 0));
    assert.equal(visualStep.verifierSessionId, deterministicLandingSessionId('LANDING_VERIFIER', visualStep.id, 0));

    // Verify LANDING_VERIFIER prompts include Project: <projectId> right above Candidate and full tool-call args.
    for (const step of [smokeStep, visualStep]) {
      const spawned = double.created.find((s) => s.id === step.verifierSessionId);
      assert.ok(spawned, `expected spawned LANDING_VERIFIER session for ${step.name}`);
      assert.ok(
        spawned.prompt.includes(`Project: ${projectId}\nCandidate: ${cand.candidateId}`),
        `verifier prompt for ${step.name} must render Project: ${projectId} right above Candidate: ${cand.candidateId}`,
      );
      assert.ok(
        spawned.prompt.includes(
          '{ projectId, candidateId, stepId, result: "PASS" | "FAIL" | "NEEDS_OWNER", summary, evidenceFileIds }',
        ),
        `verifier prompt for ${step.name} must document full verifier_report_step_result payload`,
      );
    }

    // Create a SANDBOX_SMOKE sandbox via SandboxControl on behalf of the smokeStep's LANDING_VERIFIER session!
    const createdSandbox = await sandboxControl.create(
      { accountId: ownerId, runnerId: runner.id, sessionHeader: uuidToBase62(smokeStep.verifierSessionId!) },
      { purpose: 'Boot apiserver for smoke test' },
    );
    assert.equal(createdSandbox.landingStepId, smokeStep.id, 'SANDBOX_SMOKE sandbox must be tagged with landingStepId');
    assert.equal(extractLandingStepIdFromPurpose(createdSandbox.purpose), smokeStep.id);

    // Advance sandbox to RUNNING so stopping transitions it cleanly to STOPPING with stopReason = SESSION_ENDED.
    await world.drive(createdSandbox.id, 'UNPACKING');
    await world.lifecycle.advance(createdSandbox.id);
    world.cluster.stopPod(sandboxUnpackPodName(createdSandbox.id), 0);
    await world.drive(createdSandbox.id, 'RUNNING');

    // Honesty check on smokeStep: PASS without evidenceFileIds -> REJECTED -> INCONCLUSIVE + retry once + auto-stops sandbox!
    const honesty1 = await candidates.reportVerifierStepResult({
      ownerId,
      projectId,
      candidateId: cand.candidateId,
      stepId: smokeStep.id,
      actingSessionId: smokeStep.verifierSessionId!,
      rawReport: { result: 'PASS', summary: 'Looks good to me!', evidenceFileIds: [] },
    });
    assert.equal(honesty1.accepted, false);
    assert.equal(honesty1.rejectedReason, 'EVIDENCE_REQUIRED');
    assert.equal(honesty1.stepStatus, 'INCONCLUSIVE');
    assert.equal(honesty1.retrying, true);
    const retrySmokeSessionId = deterministicLandingSessionId('LANDING_VERIFIER', smokeStep.id, 1);
    assert.equal(honesty1.nextVerifierSessionId, retrySmokeSessionId);

    // Verify sandbox from attempt 0 was auto-stopped!
    const sbAfterRetry = await world.row(createdSandbox.id);
    assert.equal(sbAfterRetry.state, 'STOPPING');
    assert.equal(sbAfterRetry.stopReason, 'SESSION_ENDED');

    // Second honesty violation on retry -> settles step as terminal INCONCLUSIVE (no 2nd retry!).
    const honesty2 = await candidates.reportVerifierStepResult({
      ownerId,
      projectId,
      candidateId: cand.candidateId,
      stepId: smokeStep.id,
      actingSessionId: retrySmokeSessionId,
      rawReport: { result: 'PASS', summary: 'Still no evidence', evidenceFileIds: [] },
    });
    assert.equal(honesty2.accepted, false);
    assert.equal(honesty2.rejectedReason, 'EVIDENCE_REQUIRED');
    assert.equal(honesty2.stepStatus, 'INCONCLUSIVE');
    assert.equal(honesty2.retrying, false);
    assert.equal(honesty2.stepFinished, true);

    // Complete visualStep WITH valid evidenceFileIds over real HTTP route -> stage finishes -> candidate advances to JUDGING!
    const fakeEvidenceId = randomUUID();
    const verHttpRes = await fetch(
      `http://127.0.0.1:${server!.port}/api/runner/projects/${uuidToBase62(projectId)}/landings/${uuidToBase62(cand.candidateId)}/steps/${uuidToBase62(visualStep.id)}/verifier-result`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${runnerToken}`,
          'Content-Type': 'application/json',
          'X-Orbit-Session-Id': uuidToBase62(visualStep.verifierSessionId!),
          'x-orbit-runner-capabilities': MANAGED_RUNNER_INSTANCE_CAPABILITY,
          [MANAGED_RUNNER_GENERATION_HEADER]: '1',
          [MANAGED_RUNNER_POD_UID_HEADER]: managedPodUid,
        },
        body: JSON.stringify({
          result: 'PASS',
          summary: 'Captured screenshot of Settings page; layout intact.',
          evidenceFileIds: [fakeEvidenceId],
        }),
      },
    );
    assert.equal(verHttpRes.status, 200, await verHttpRes.clone().text());
    const verHttpBody = (await verHttpRes.json()) as { accepted: boolean; stepStatus: string };
    assert.equal(verHttpBody.accepted, true);
    assert.equal(verHttpBody.stepStatus, 'PASSED');

    // Both Stage 0 steps settled (1 PASSED, 1 INCONCLUSIVE) -> candidate advanced to JUDGING!
    const candAfterStage = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: cand.candidateId } });
    assert.equal(candAfterStage.state, 'JUDGING');

    // Settle before next subtest on the same (projectId, serialKey).
    await candidates.cancelCandidateForOwner({
      ownerId,
      projectId,
      candidateId: cand.candidateId,
      actingSessionId: undefined,
      reason: 'cleanup after subtest 3',
    });
  });

  // ── (5) §5.2: only a final FAILED or INCONCLUSIVE skips later stages; NEEDS_OWNER is a question, not a red ──
  await t.test('(5) an agent step that ends NEEDS_OWNER still launches the next stage; a FAIL or a final INCONCLUSIVE skips it', async () => {
    let commit = 0;
    async function twoStageCandidate(): Promise<{ candidateId: string; agent: { id: string; verifierSessionId: string }; shellId: string }> {
      commit += 1;
      const cand = await candidates.createCandidate({ ownerId, projectId, codebaseId, sourceTaskIds: [taskId] });
      const prep = await candidates.onPrepareCompleted({
        ownerId,
        candidateId: cand.candidateId,
        outcome: 'READY',
        baseSha: SHA('a'),
        candidateCommitSha: SHA(String(commit)),
        candidateTreeSha: SHA(String(commit)),
      });
      const submitted = await policyGate.submitPlan({
        ownerId,
        projectId,
        candidateId: cand.candidateId,
        actingSessionId: prep.policySessionId!,
        rawPlan: {
          riskLevel: 'MEDIUM',
          rationale: 'Check the behaviour, then run the suite.',
          staticDiffFindings: [],
          wikiSourcesUsed: [],
          stages: [
            {
              stageIndex: 0,
              steps: [{
                kind: 'AGENT_CHECK',
                id: 'behaviour-0',
                name: 'Behaviour check',
                mode: 'CUSTOM',
                instructions: 'Read the change and decide whether it behaves as described.',
                expectedEvidence: 'A short note',
                why: 'The change alters behaviour',
              }],
            },
            {
              stageIndex: 1,
              steps: [{ kind: 'SHELL', id: 'suite-1', name: 'Unit suite', command: 'npm test', why: 'after the behaviour check' }],
            },
          ],
          explicitlySkipped: [],
        },
      });
      assert.equal(submitted.candidateState, 'VERIFYING');
      const steps = await prisma.projectLandingPlanStep.findMany({ where: { candidateId: cand.candidateId } });
      const agent = steps.find((s) => s.kind === 'AGENT_CHECK')!;
      const shell = steps.find((s) => s.kind === 'SHELL')!;
      assert.equal(shell.status, 'PENDING');
      return { candidateId: cand.candidateId, agent: { id: agent.id, verifierSessionId: agent.verifierSessionId! }, shellId: shell.id };
    }
    const report = (c: { candidateId: string }, stepId: string, sessionId: string, rawReport: unknown) =>
      candidates.reportVerifierStepResult({ ownerId, projectId, candidateId: c.candidateId, stepId, actingSessionId: sessionId, rawReport });
    const statusOf = async (id: string) => (await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id } })).status;
    const stateOf = async (id: string) => (await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } })).state;
    const cancel = (candidateId: string, reason: string) =>
      candidates.cancelCandidateForOwner({ ownerId, projectId, candidateId, actingSessionId: undefined, reason });

    // A: NEEDS_OWNER -> stage 1 launches, nothing is skipped, the candidate keeps verifying.
    const a = await twoStageCandidate();
    const askA = await report(a, a.agent.id, a.agent.verifierSessionId, {
      result: 'NEEDS_OWNER', summary: 'Whether the new default suits the owner is theirs to say.', evidenceFileIds: [randomUUID()],
    });
    assert.equal(askA.accepted, true);
    assert.equal(await statusOf(a.agent.id), 'NEEDS_OWNER');
    assert.equal(await statusOf(a.shellId), 'RUNNING', 'a NEEDS_OWNER stage still launches the next stage');
    const skippedA = await prisma.projectLandingPlanStep.count({ where: { candidateId: a.candidateId, status: 'SKIPPED_UPSTREAM_FAIL' } });
    assert.equal(skippedA, 0, 'no step becomes SKIPPED_UPSTREAM_FAIL after NEEDS_OWNER');
    assert.equal(await stateOf(a.candidateId), 'VERIFYING');
    await cancel(a.candidateId, 'cleanup after subtest 5a');

    // B: FAIL -> stage 1 is skipped and the candidate goes to judging.
    const b = await twoStageCandidate();
    const failB = await report(b, b.agent.id, b.agent.verifierSessionId, {
      result: 'FAIL', summary: 'The change breaks the described behaviour.', evidenceFileIds: [randomUUID()],
    });
    assert.equal(failB.accepted, true);
    assert.equal(await statusOf(b.agent.id), 'FAILED');
    assert.equal(await statusOf(b.shellId), 'SKIPPED_UPSTREAM_FAIL', 'a final FAILED skips later stages');
    assert.equal(await stateOf(b.candidateId), 'JUDGING');
    await cancel(b.candidateId, 'cleanup after subtest 5b');

    // C: a PASS with no evidence twice -> final INCONCLUSIVE -> stage 1 is skipped. The first INCONCLUSIVE is a retry,
    // not final: stage 1 stays PENDING while it runs.
    const c = await twoStageCandidate();
    const first = await report(c, c.agent.id, c.agent.verifierSessionId, { result: 'PASS', summary: 'Fine.', evidenceFileIds: [] });
    assert.equal(first.retrying, true);
    assert.equal(await statusOf(c.shellId), 'PENDING', 'a retrying INCONCLUSIVE is not final and skips nothing yet');
    const second = await report(c, c.agent.id, first.nextVerifierSessionId!, { result: 'PASS', summary: 'Still fine.', evidenceFileIds: [] });
    assert.equal(second.stepFinished, true);
    assert.equal(await statusOf(c.agent.id), 'INCONCLUSIVE');
    assert.equal(await statusOf(c.shellId), 'SKIPPED_UPSTREAM_FAIL', 'a final INCONCLUSIVE skips later stages');
    assert.equal(await stateOf(c.candidateId), 'JUDGING');
    await cancel(c.candidateId, 'cleanup after subtest 5c');
  });

  // ── (6) §7.2: a turn that ends on a wait is not a turn that ended without a report ─────────────────
  await t.test('(6) a verifier that ends its turn while a background job runs keeps its step, until nothing will wake it or its 40 minutes are up', async () => {
    const MINUTE = 60_000;
    let commit = 10;
    async function oneCheck(): Promise<{ candidateId: string; stepId: string; sessionId: string; startedAt: Date }> {
      commit += 1;
      const cand = await candidates.createCandidate({ ownerId, projectId, codebaseId, sourceTaskIds: [taskId] });
      const prep = await candidates.onPrepareCompleted({
        ownerId, candidateId: cand.candidateId, outcome: 'READY',
        baseSha: SHA('a'), candidateCommitSha: SHA(commit.toString(16)), candidateTreeSha: SHA(commit.toString(16)),
      });
      await policyGate.submitPlan({
        ownerId, projectId, candidateId: cand.candidateId, actingSessionId: prep.policySessionId!,
        rawPlan: {
          riskLevel: 'MEDIUM', rationale: 'Run the suite.', staticDiffFindings: [], wikiSourcesUsed: [],
          stages: [{
            stageIndex: 0,
            steps: [{
              kind: 'AGENT_CHECK', id: 'suite-0', name: 'Whole suite', mode: 'SANDBOX_SMOKE',
              instructions: 'Run the whole suite in a sandbox.', expectedEvidence: 'The log', why: 'The change is wide',
            }],
          }],
          explicitlySkipped: [],
        },
      });
      const step = await prisma.projectLandingPlanStep.findFirstOrThrow({ where: { candidateId: cand.candidateId } });
      const startedAt = new Date();
      // Between turns, with the suite it started still running.
      await prisma.session.update({
        where: { id: step.verifierSessionId! },
        data: { startedAt, turnState: null, runningBgJobs: ['bgj_suite'], runningBgShells: ['bgj_suite'] },
      });
      return { candidateId: cand.candidateId, stepId: step.id, sessionId: step.verifierSessionId!, startedAt };
    }
    const stepOf = (c: { stepId: string }) => prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: c.stepId } });
    const jobEnds = (c: { sessionId: string }) => prisma.session.update({
      where: { id: c.sessionId }, data: { runningBgJobs: [], runningBgShells: [] },
    });
    const keeps = async (c: { stepId: string; sessionId: string }, why: string) => {
      const step = await stepOf(c);
      assert.deepEqual([step.status, step.verifierSessionId, step.verifierRetryCount], ['RUNNING', c.sessionId, 0], why);
    };
    const replaced = async (c: { stepId: string }, why: string) => {
      const step = await stepOf(c);
      assert.deepEqual(
        [step.verifierSessionId, step.verifierRetryCount],
        [deterministicLandingSessionId('LANDING_VERIFIER', c.stepId, 1), 1], why,
      );
    };
    const after = (c: { startedAt: Date }, minutes: number) => new Date(c.startedAt.getTime() + minutes * MINUTE);
    const cancel = (c: { candidateId: string }) => candidates.cancelCandidateForOwner({
      ownerId, projectId, candidateId: c.candidateId, actingSessionId: undefined, reason: 'cleanup after subtest 6',
    });

    // A: the job is running, then its wake is queued, and the verifier reports in the turn it opens.
    const a = await oneCheck();
    const prompt = double.created.find((s) => s.id === a.sessionId)!.prompt;
    assert.match(prompt, /maxWallClockMs=2400000\b/, 'the verifier is told it has 40 minutes');
    const box = await sandboxControl.create(
      { accountId: ownerId, runnerId: runner.id, sessionHeader: uuidToBase62(a.sessionId) },
      { purpose: 'Whole suite' },
    );
    await world.drive(box.id, 'UNPACKING');
    await world.lifecycle.advance(box.id);
    world.cluster.stopPod(sandboxUnpackPodName(box.id), 0);
    await world.drive(box.id, 'RUNNING');
    await candidates.handleSessionEnded(a.sessionId, 'NO_TOOL_CALL');
    await keeps(a, 'a turn that ends on a running job is a wait');
    assert.equal((await world.row(box.id)).state, 'RUNNING', 'its sandbox goes on running the job');
    await candidates.endStalledVerifierWaits(after(a, 39));
    await keeps(a, 'the minute pass leaves a wait inside the budget alone');
    await jobEnds(a);
    await prisma.conversationTurn.create({
      data: { sessionId: a.sessionId, seq: 2, clientTurnId: 'bg-wake:bgj_suite:exit', kind: 'message', content: '', status: 'PENDING' },
    });
    await candidates.handleSessionEnded(a.sessionId, 'NO_TOOL_CALL');
    await keeps(a, 'a wake already queued is a turn to come');
    const reported = await candidates.reportVerifierStepResult({
      ownerId, projectId, candidateId: a.candidateId, stepId: a.stepId, actingSessionId: a.sessionId,
      rawReport: { result: 'PASS', summary: 'All green.', evidenceFileIds: [randomUUID()] },
    });
    assert.equal(reported.accepted, true);
    assert.equal((await stepOf(a)).status, 'PASSED');
    await cancel(a);

    // B: the job ended and woke nobody. The pass waits a minute for a late wake, then retries the check.
    const b = await oneCheck();
    await candidates.handleSessionEnded(b.sessionId, 'NO_TOOL_CALL');
    await jobEnds(b);
    await candidates.endStalledVerifierWaits();
    await keeps(b, 'a job that has just ended may still wake it');
    await candidates.endStalledVerifierWaits(after(b, 2));
    await replaced(b, 'nothing will wake it: the check is retried');
    await cancel(b);

    // C: the job never ends. At 40 minutes the check is retried.
    const c = await oneCheck();
    await candidates.handleSessionEnded(c.sessionId, 'NO_TOOL_CALL');
    await candidates.endStalledVerifierWaits(after(c, 41));
    await replaced(c, 'a job that never ends holds the check for its budget and no longer');
    await cancel(c);

    // D: nothing is running, and E: the session crashed with its job running. Both end at once, as before.
    const d = await oneCheck();
    await jobEnds(d);
    await candidates.handleSessionEnded(d.sessionId, 'NO_TOOL_CALL');
    await replaced(d, 'a turn that ends on nothing is a check without a report');
    await cancel(d);
    const e = await oneCheck();
    await candidates.handleSessionEnded(e.sessionId, 'CRASH');
    await replaced(e, 'a crash is an end whatever was running');
    await cancel(e);
  });

  // ── (4) Cancellation / Supersession (J-T8, M-T6, M-T10) teardown + post-PUSH refusal ──────────────
  await t.test('(4) Cancellation/supersession from pre-PUSH state tears down sessions, jobs, sandboxes, and holding refs; post-PUSH refused', async () => {
    const cCancel = await candidates.createCandidate({
      ownerId,
      projectId,
      codebaseId,
      sourceTaskIds: [taskId],
    });
    const prepCancel = await candidates.onPrepareCompleted({
      ownerId,
      candidateId: cCancel.candidateId,
      outcome: 'READY',
      baseSha: SHA('a'),
      candidateCommitSha: SHA('4'),
      candidateTreeSha: SHA('5'),
    });

    await policyGate.submitPlan({
      ownerId,
      projectId,
      candidateId: cCancel.candidateId,
      actingSessionId: prepCancel.policySessionId!,
      rawPlan: {
        riskLevel: 'HIGH',
        rationale: 'Two-stage plan to test full cancellation teardown.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        stages: [
          {
            stageIndex: 0,
            steps: [
              { kind: 'SHELL', id: 'sh-0', name: 'Fast check', command: 'npm test', why: 'stage 0' },
              {
                kind: 'AGENT_CHECK',
                id: 'sb-0',
                name: 'Sandbox smoke',
                mode: 'SANDBOX_SMOKE',
                instructions: 'Run smoke test in sandbox',
                expectedEvidence: 'Transcript',
                why: 'stage 0 smoke',
              },
            ],
          },
          {
            stageIndex: 1,
            steps: [
              { kind: 'SHELL', id: 'sh-1', name: 'Stage 1 check', command: 'npm run e2e', why: 'stage 1' },
            ],
          },
        ],
        explicitlySkipped: [],
      },
    });

    const cancelSteps = await prisma.projectLandingPlanStep.findMany({
      where: { candidateId: cCancel.candidateId },
      orderBy: [{ stageIndex: 'asc' }, { kind: 'asc' }],
    });
    const shellStep0 = cancelSteps.find((s) => s.kind === 'SHELL' && s.stageIndex === 0)!;
    const smokeStep0 = cancelSteps.find((s) => s.kind === 'AGENT_CHECK')!;

    // Simulate one RUNNING integration job (by moving shellStep0's job to RUNNING) and also create a RUNNING SANDBOX_SMOKE sandbox.
    await prisma.projectIntegrationJob.update({
      where: { id: shellStep0.integrationJobId! },
      data: { state: 'RUNNING', claimGeneration: 1n, claimLeaseOwner: 'lease-cancel', runnerId: runner.id, claimedAt: new Date(), heartbeatAt: new Date() },
    });
    const activeSandbox = await world.running(ownerId, smokeStep0.verifierSessionId!, {
      purpose: 'Smoke test before cancel',
      landingStepId: smokeStep0.id,
    });

    // Cancel from VERIFYING -> tears down sessions, jobs, sandboxes, holding ref, and settles ProjectLanding!
    const tornDown = await candidates.cancelOrSupersedeCandidate({
      ownerId,
      candidateId: cCancel.candidateId,
      targetState: 'SUPERSEDED',
      reason: 'Superseded by newer candidate (M-T6)',
    });
    assert.equal(tornDown.state, 'SUPERSEDED');
    assert.equal(tornDown.alreadyTerminal, false);
    assert.ok(tornDown.cancelledSessionIds.includes(prepCancel.policySessionId!));
    assert.ok(tornDown.cancelledSessionIds.includes(smokeStep0.verifierSessionId!));
    assert.ok(tornDown.cancelRequestedRunningJobIds.includes(shellStep0.integrationJobId!));
    assert.ok(tornDown.stoppedSandboxIds.includes(activeSandbox.id));
    assert.equal(tornDown.cleanedHoldingRef, cCancel.candidateRef);
    assert.equal(tornDown.landingSettled, true);
    assert.ok(cleanedHoldingRefs.includes(cCancel.candidateRef));

    // Verify DB state of job, sandbox, sessions, steps, and ProjectLanding!
    const runningJobRow = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: shellStep0.integrationJobId! } });
    assert.ok(runningJobRow.cancelRequestedAt !== null, 'RUNNING job must receive cancelRequestedAt (J-T8)');
    const prepJobRow = await prisma.projectIntegrationJob.findUniqueOrThrow({ where: { id: cCancel.prepareJobId } });
    assert.equal(prepJobRow.state, 'CANCELLED', 'QUEUED job must be cancelled immediately without cancelRequestedAt (0433)');
    assert.equal(prepJobRow.cancelRequestedAt, null);

    const sbCancelled = await world.row(activeSandbox.id);
    assert.equal(sbCancelled.state, 'STOPPING');
    assert.equal(sbCancelled.stopReason, 'SESSION_ENDED');

    const verifierSessRow = await prisma.session.findUniqueOrThrow({ where: { id: smokeStep0.verifierSessionId! } });
    assert.ok(verifierSessRow.finishedAt !== null);

    const landingSettledRow = await prisma.projectLanding.findUniqueOrThrow({ where: { id: cCancel.landingId } });
    assert.equal(landingSettledRow.settledAs, 'CANCELLED');
    assert.ok(landingSettledRow.settledAt !== null);

    // Post-PUSH boundary guard: in LANDING after synchronous PUSH boundary, cancellation MUST be refused 409!
    const cLand = await candidates.createCandidate({
      ownerId,
      projectId,
      codebaseId,
      sourceTaskIds: [taskId],
    });
    const prepLand = await candidates.onPrepareCompleted({
      ownerId,
      candidateId: cLand.candidateId,
      outcome: 'READY',
      baseSha: SHA('a'),
      candidateCommitSha: SHA('6'),
      candidateTreeSha: SHA('7'),
    });
    await policyGate.submitPlan({
      ownerId,
      projectId,
      candidateId: cLand.candidateId,
      actingSessionId: prepLand.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Empty plan to test post-PUSH boundary guard.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        stages: [],
        explicitlySkipped: [],
      },
    });
    const verdictPass = await policyGate.recordVerdict({
      ownerId,
      projectId,
      candidateId: cLand.candidateId,
      actingSessionId: prepLand.policySessionId!,
      rawVerdict: { verdict: 'PASS', summary: 'All clear.' },
    });
    assert.equal(verdictPass.candidateState, 'LANDING');
    assert.ok(verdictPass.landJobId, 'P1d recordVerdict atomically enqueues LAND_CANDIDATE on AUTOMATIC PASS');

    // Advance the queued LAND_CANDIDATE job past the synchronous PUSH boundary!
    await prisma.projectIntegrationJob.update({
      where: { id: verdictPass.landJobId },
      data: {
        state: 'RUNNING',
        phase: 'PUSH',
        claimGeneration: 2n,
        pushReportedGeneration: 2n,
        claimLeaseOwner: 'lease-push',
        runnerId: runner.id,
        claimedAt: new Date(),
        heartbeatAt: new Date(),
      },
    });

    await assert.rejects(
      () => candidates.cancelOrSupersedeCandidate({
        ownerId,
        candidateId: cLand.candidateId,
        targetState: 'CANCELLED',
        reason: 'Too late — already past PUSH',
      }),
      (err: unknown) => JSON.stringify(err).includes('CANDIDATE_PAST_PUSH_BOUNDARY'),
    );
  });
});
