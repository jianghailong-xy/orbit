/**
 * Agent-First Landing Phase 1: HUMAN_ONLY ProjectLandingPolicy doors, legacy merge-check
 * compatibility, schema J1/J4 invariants, and POLICY_GATE / LANDING_VERIFIER session visibility
 * (docs/design/agent-first-landing.md §9.3, §10.1–10.3, §12 Phase 1).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/project-landing-policy.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { JwtService } from '@nestjs/jwt';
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
  LANDING_POLICY_CHANGE_KIND,
  LANDING_POLICY_CHANGE_STALE,
  LANDING_POLICY_OWNER_CHANNEL_ONLY,
  LANDING_POLICY_PROPOSAL_COORDINATOR_ONLY,
  uuidToBase62,
  type ProjectLandingPolicyDto,
  type ProjectLandingPolicySummary,
} from '@orbit/shared';
import { Client } from 'pg';

import { PatService, PAT_SCOPES } from '../auth/pat.service';
import { startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { readSessionProjectMembership, sessionInProjectSql } from '../sessions/session-project-membership';
import { SessionsService } from '../sessions/sessions.service';
import { TerminalCredentials } from '../auth/terminal-credentials';
import { wikiPlanMaterials } from '../wiki/wiki-plan-job';
import { normalizeRepoUrl } from '../wiki/wiki.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { criteriaFromDefinitions, standardSetVersion } from './project-acceptance';
import { effectiveHardGuardrails } from './project-landing-policy';
import { candidateCommitSourceColumns } from './session-source';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);

test('Agent-First Landing Phase 1: HUMAN_ONLY policy doors, legacy compat, J1/J4 & session visibility', {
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

  // ── real production apiserver over HTTP ──────────────────────────────────────────────────────

  const jwtSecret = `landing-policy-spec-${randomUUID()}`;
  const jwt = new JwtService({ secret: jwtSecret });
  server = await startApiserver(url, jwtSecret);

  const ownerId = randomUUID();
  const email = `landing-policy-${ownerId}@landing-policy.invalid`;
  await prisma.user.create({
    data: { id: ownerId, email, name: 'Landing Policy Owner', passwordHash: 'x' },
  });
  const login = await jwt.signAsync({ sub: ownerId, email });

  // Full-scope PAT for the same owner.
  const pats = new PatService(db);
  const { token: pat } = await pats.issue(ownerId, {
    name: 'all-scopes',
    scopes: [...PAT_SCOPES],
    expiresInDays: 90,
    createdVia: 'WEB',
  });

  // Runner + workspace + terminal credential for the same owner.
  const runnerId = randomUUID();
  const runnerToken = `runner-tok-${randomUUID()}`;
  const { createHash } = await import('node:crypto');
  const runnerTokenHash = createHash('sha256').update(runnerToken).digest('hex');
  const runner: Runner = await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `lp-runner-${runnerId.slice(0, 8)}`,
      tokenHash: runnerTokenHash,
      status: RunnerStatus.ONLINE,
      capabilities: [],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });

  const { token: terminal, tokenHash: terminalHash } = TerminalCredentials.newSecret();
  const approvedAt = new Date();
  await prisma.terminalCredential.create({
    data: {
      tokenHash: terminalHash,
      ownerId,
      runnerId: runner.id,
      machineName: 'lp-terminal',
      approvedAt,
      expiresAt: TerminalCredentials.expiryOf(approvedAt),
    },
  });

  const repoUrl = `https://github.com/acme/landing-policy-${ownerId.slice(0, 8)}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId: runner.id,
      name: `lp-ws-${ownerId.slice(0, 8)}`,
      workDir: `/tmp/lp-${ownerId.slice(0, 8)}`,
      repoUrl,
      enabled: true,
    },
  });

  // Standing USER coordinator session (dispatch_origin = USER) AND one-shot PROJECT_COORDINATOR session
  // AND an unrelated non-coordinator session.
  const standingCoordinatorId = randomUUID();
  await prisma.session.create({
    data: {
      id: standingCoordinatorId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      title: 'Standing USER Coordinator',
      prompt: 'Coordinate project',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'COORDINATOR',
    },
  });

  const judgmentCoordinatorId = randomUUID();
  await prisma.session.create({
    data: {
      id: judgmentCoordinatorId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      title: 'One-shot Judgment Session',
      prompt: 'Judge wake',
      provider: AgentProvider.KIMI,
      engine: AgentProvider.KIMI,
      dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
      openedBy: 'COORDINATOR_JUDGMENT',
    },
  });

  const nonCoordinatorSessionId = randomUUID();
  await prisma.session.create({
    data: {
      id: nonCoordinatorSessionId,
      ownerId,
      creatorId: ownerId,
      workspaceId,
      assignedRunnerId: runner.id,
      title: 'Ordinary Task Session',
      prompt: 'Implement task',
      provider: AgentProvider.CODEX,
      engine: AgentProvider.CODEX,
      dispatchOrigin: SessionDispatchOrigin.USER,
      openedBy: 'PERSON',
    },
  });

  // Workspace standing grants (simulating CODEX/KIMI standing-allow rules on generic Approvals).
  for (const toolName of ['landing_policy_propose_change', 'orbit_project_update_integration', 'Bash']) {
    await prisma.workspacePermissionRule.create({
      data: {
        workspaceId,
        toolName,
        ruleContent: '',
        createdById: ownerId,
      },
    });
  }

  // Helper to call HTTP routes with optional custom headers.
  const http = async (
    method: string,
    path: string,
    opts: { bearer?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const res = await fetch(`http://127.0.0.1:${server!.port}/api${path}`, {
      method,
      headers: {
        ...(opts.bearer ? { authorization: `Bearer ${opts.bearer}` } : {}),
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(opts.headers ?? {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-json */ }
    return { status: res.status, text, json: json as Record<string, unknown> };
  };

  // ── Case 1: Unmigrated v1 project synthesizes read-only legacy guardrail from mergeCheckCommand ──

  const legacyProjectId = randomUUID();
  const legacyCodebaseId = randomUUID();
  await prisma.project.create({
    data: {
      id: legacyProjectId,
      ownerId,
      title: 'Legacy v1 Project',
      status: ProjectStatus.OPEN,
    },
  });
  await prisma.projectCodebase.create({
    data: {
      id: legacyCodebaseId,
      projectId: legacyProjectId,
      ownerId,
      canonicalRepoUrl: repoUrl,
      upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/main',
      refAuthority: 'REMOTE',
      remoteName: 'origin',
    },
  });
  // Unsealed policy row with backfilled hard guardrail (as migration 2255 leaves unmigrated v1 projects).
  await prisma.projectLandingPolicy.create({
    data: {
      projectId: legacyProjectId,
      ownerId,
      authority: 'ASK_OWNER',
      policyText: '',
      hardGuardrails: [{ kind: 'SHELL', name: 'Legacy merge check', command: 'npm run test:legacy-merge-check' }],
    },
  });

  await t.test('(1) unsealed project defaults authority to ASK_OWNER and serves backfilled hardGuardrails', async () => {
    const res = await http('GET', `/projects/${uuidToBase62(legacyProjectId)}/landing-policy`, { bearer: login });
    assert.equal(res.status, 200, res.text);
    const policy = res.json as unknown as ProjectLandingPolicyDto;
    assert.ok(policy.id);
    assert.equal(policy.authority, 'ASK_OWNER');
    assert.equal(policy.confirmedAt, null);
    assert.equal(policy.upstreamRef, 'refs/heads/main');
    assert.deepEqual(policy.hardGuardrails, [{
      kind: 'SHELL',
      name: 'Legacy merge check',
      command: 'npm run test:legacy-merge-check',
    }]);
    assert.equal(policy.legacyMergeCheckGuardrail, null);
    assert.equal(effectiveHardGuardrails(policy).length, 1);
  });

  // ── Case 2: project_request_start with landingPolicy + POST /projects/:id/start seals policy ──

  const startProjectId = randomUUID();
  const startCodebaseId = randomUUID();
  await prisma.project.create({
    data: {
      id: startProjectId,
      ownerId,
      title: 'Agent-First Project',
      status: ProjectStatus.OPEN,
      coordinatorSessionId: standingCoordinatorId,
    },
  });
  await prisma.projectCodebase.create({
    data: {
      id: startCodebaseId,
      projectId: startProjectId,
      ownerId,
      canonicalRepoUrl: repoUrl,
      upstreamRef: 'refs/heads/main',
      integrationRef: 'refs/heads/main',
      refAuthority: 'REMOTE',
      remoteName: 'origin',
    },
  });
  const criterion = await prisma.projectAcceptanceCriterionDefinition.create({
    data: {
      projectId: startProjectId,
      ordinal: 1,
      text: 'All landing policy tests pass',
      verificationMethod: 'EXECUTABLE',
      contentHash: 'hash-1',
      revision: 1,
    },
  });
  await prisma.task.create({
    data: {
      ownerId,
      projectId: startProjectId,
      criterionDefinitionId: criterion.id,
      assigneeId: workspaceId,
      creatorType: CreatorType.USER,
      creatorId: ownerId,
      completionCriterion: TaskCompletionCriterion.EXECUTABLE,
      acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0,
      title: 'Implement landing policy',
      description: 'Phase 1a',
    },
  });
  const criteriaDigest = standardSetVersion(
    criteriaFromDefinitions([{
      id: criterion.id,
      ordinal: criterion.ordinal,
      text: criterion.text,
      verificationMethod: criterion.verificationMethod,
      completionCriterionOverrideReason: criterion.completionCriterionOverrideReason,
      revision: criterion.revision,
      contentHash: criterion.contentHash,
    }]),
  ).digest;

  await t.test('(2) project_request_start accepts landingPolicy and POST /projects/:id/start seals it with hardGuardrails=[]', async () => {
    const startReq = await http('POST', `/runner/projects/${uuidToBase62(startProjectId)}/start-requests`, {
      bearer: runnerToken,
      headers: { 'x-orbit-session-id': uuidToBase62(standingCoordinatorId) },
      body: {
        line: 'MAIN',
        maxConcurrentTasks: 2,
        why: 'Plan and verification policy are ready.',
        landingPolicy: {
          authority: 'AUTOMATIC',
          policyText: 'Run targeted unit tests and copy check; escalate DB migrations to full Postgres suite.',
        },
      },
    });
    assert.equal(startReq.status, 201, startReq.text);
    const requestId = startReq.json.itemId as string;
    assert.ok(requestId);
    assert.deepEqual(startReq.json.warnings, [], 'a start with a landing policy carries no missing-check warning');

    // The card's line names the landing policy rather than "no merge check".
    const items = await http('GET', `/projects/${uuidToBase62(startProjectId)}/open-items`, { bearer: login });
    assert.equal(items.status, 200, items.text);
    const startRequest = (items.json as { startRequest?: { detailLine?: string } }).startRequest;
    assert.equal(startRequest?.detailLine, 'Directly into main · 2 tasks at a time · landing policy (Automatic)');

    // Before Start, policy is still unsealed (authority defaults to ASK_OWNER).
    const before = await http('GET', `/projects/${uuidToBase62(startProjectId)}/landing-policy`, { bearer: login });
    assert.equal(before.status, 200, before.text);
    assert.equal((before.json as unknown as ProjectLandingPolicyDto).authority, 'ASK_OWNER');
    assert.equal((before.json as unknown as ProjectLandingPolicyDto).confirmedAt, null);
    assert.equal((before.json as unknown as ProjectLandingPolicyDto).legacyMergeCheckGuardrail, null);

    // Owner presses Start answering the start request.
    const started = await http('POST', `/projects/${uuidToBase62(startProjectId)}/start`, {
      bearer: login,
      body: {
        criteriaDigest,
        requestId,
        line: 'MAIN',
        maxConcurrentTasks: 2,
        mergeCheckCommand: null,
      },
    });
    assert.equal(started.status, 201, started.text);

    // After Start, ProjectLandingPolicy is sealed with confirmedAt/confirmedByUserId,
    // hardGuardrails defaults to [] (D1), and legacyMergeCheckGuardrail is null.
    const after = await http('GET', `/projects/${uuidToBase62(startProjectId)}/landing-policy`, { bearer: login });
    assert.equal(after.status, 200, after.text);
    const sealed = after.json as unknown as ProjectLandingPolicyDto;
    assert.ok(sealed.id);
    assert.equal(sealed.authority, 'AUTOMATIC');
    assert.equal(
      sealed.policyText,
      'Run targeted unit tests and copy check; escalate DB migrations to full Postgres suite.',
    );
    assert.deepEqual(sealed.hardGuardrails, []);
    assert.equal(sealed.legacyMergeCheckGuardrail, null);
    assert.equal(sealed.policyRevision, 1);
    assert.ok(sealed.confirmedAt);
    assert.equal(sealed.confirmedByUserId, uuidToBase62(ownerId));
  });

  // ── Case 3: PATCH /projects/:id/landing-policy HUMAN_ONLY refusals & revision bump ───────────

  await t.test('(3) PATCH /projects/:id/landing-policy refuses standing USER coordinator, one-shot session, PAT, and terminal; owner bumps policyRevision', async () => {
    const path = `/projects/${uuidToBase62(startProjectId)}/landing-policy`;
    const attemptBody = { authority: 'ASK_OWNER', policyText: 'Weakened policy' };

    // Standing USER Coordinator (dispatch_origin = USER + X-Orbit-Session-Id): MUST be refused 403!
    const standingRefusal = await http('PATCH', path, {
      bearer: login,
      headers: { 'x-orbit-session-id': uuidToBase62(standingCoordinatorId) },
      body: attemptBody,
    });
    assert.equal(standingRefusal.status, 403, standingRefusal.text);
    assert.equal(standingRefusal.json.code, LANDING_POLICY_OWNER_CHANNEL_ONLY);

    // One-shot PROJECT_COORDINATOR session: MUST be refused 403!
    const judgmentRefusal = await http('PATCH', path, {
      bearer: login,
      headers: { 'x-orbit-session-id': uuidToBase62(judgmentCoordinatorId) },
      body: attemptBody,
    });
    assert.equal(judgmentRefusal.status, 403, judgmentRefusal.text);
    assert.equal(judgmentRefusal.json.code, LANDING_POLICY_OWNER_CHANNEL_ONLY);

    // Full-scope PAT: MUST be refused 403 OWNER_INTERACTIVE_CREDENTIAL_REQUIRED!
    const patRefusal = await http('PATCH', path, {
      bearer: pat,
      body: attemptBody,
    });
    assert.equal(patRefusal.status, 403, patRefusal.text);
    assert.equal(patRefusal.json.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');

    // Terminal credential: MUST be refused 403 TERMINAL_ROUTE_NOT_ALLOWED!
    const termRefusal = await http('PATCH', path, {
      bearer: terminal,
      body: attemptBody,
    });
    assert.equal(termRefusal.status, 403, termRefusal.text);
    assert.equal(termRefusal.json.code, 'TERMINAL_ROUTE_NOT_ALLOWED');

    // Verify zero mutation happened across all four refusals.
    const unchanged = await prisma.projectLandingPolicy.findUniqueOrThrow({ where: { projectId: startProjectId } });
    assert.equal(unchanged.policyRevision, 1);
    assert.equal(unchanged.authority, 'AUTOMATIC');

    // Owner interactive login (no X-Orbit-Session-Id) succeeds and bumps policyRevision 1 -> 2.
    const updated = await http('PATCH', path, {
      bearer: login,
      body: {
        authority: 'ASK_OWNER',
        policyText: 'Require browser smoke check for UI changes.',
        hardGuardrails: [{ kind: 'SHELL', name: 'Fast gate', command: 'bash scripts/outcome-reconciler-fast-gate.sh' }],
      },
    });
    assert.equal(updated.status, 200, updated.text);
    const dto = updated.json as unknown as ProjectLandingPolicyDto;
    assert.equal(dto.policyRevision, 2);
    assert.equal(dto.authority, 'ASK_OWNER');
    assert.equal(dto.policyText, 'Require browser smoke check for UI changes.');
    assert.deepEqual(dto.hardGuardrails, [
      { kind: 'SHELL', name: 'Fast gate', command: 'bash scripts/outcome-reconciler-fast-gate.sh' },
    ]);
  });

  // ── Case 3b: project_get serves the landingPolicy summary on both doors ──────────────────────

  await t.test('(3b) project_get serves landingPolicy on /projects/:id and /runner/projects/:id, null with no policy row', async () => {
    const expected = {
      policyRevision: 2,
      authority: 'ASK_OWNER',
      policyText: 'Require browser smoke check for UI changes.',
      hardGuardrails: [
        { kind: 'SHELL', name: 'Fast gate', command: 'bash scripts/outcome-reconciler-fast-gate.sh' },
      ],
      upstreamRef: 'refs/heads/main',
    };
    const row = await prisma.projectLandingPolicy.findUniqueOrThrow({ where: { projectId: startProjectId } });
    for (const [path, bearer] of [
      [`/projects/${uuidToBase62(startProjectId)}`, login],
      [`/runner/projects/${uuidToBase62(startProjectId)}`, runnerToken],
    ] as const) {
      const res = await http('GET', path, { bearer });
      assert.equal(res.status, 200, res.text);
      const summary = res.json.landingPolicy as ProjectLandingPolicySummary;
      assert.deepEqual(
        { ...summary, confirmedAt: undefined, updatedAt: undefined },
        { ...expected, confirmedAt: undefined, updatedAt: undefined },
        path,
      );
      assert.equal(summary.confirmedAt, row.confirmedAt?.toISOString(), path);
      assert.equal(summary.updatedAt, row.updatedAt.toISOString(), path);
    }

    // An unsealed draft row is served with confirmedAt null, not hidden.
    const draft = await http('GET', `/projects/${uuidToBase62(legacyProjectId)}`, { bearer: login });
    assert.equal(draft.status, 200, draft.text);
    assert.equal((draft.json.landingPolicy as ProjectLandingPolicySummary).confirmedAt, null);

    const bareProjectId = randomUUID();
    await prisma.project.create({
      data: { id: bareProjectId, ownerId, title: 'No policy yet', status: ProjectStatus.OPEN },
    });
    for (const [path, bearer] of [
      [`/projects/${uuidToBase62(bareProjectId)}`, login],
      [`/runner/projects/${uuidToBase62(bareProjectId)}`, runnerToken],
    ] as const) {
      const res = await http('GET', path, { bearer });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.json.landingPolicy, null, path);
    }
  });

  // ── Case 4: landing_policy_propose_change (dedicated LANDING_POLICY_CHANGE OwnerRequest) ─────

  await t.test('(4) landing_policy_propose_change files LANDING_POLICY_CHANGE (never Approval, never auto-approved by CODEX/KIMI standing grants) and requires interactive owner confirmation', async () => {
    const proposePath = `/runner/projects/${uuidToBase62(startProjectId)}/landing-policy/propose-change`;

    // Non-coordinator session refused 403.
    const nonCoord = await http('POST', proposePath, {
      bearer: runnerToken,
      headers: { 'x-orbit-session-id': uuidToBase62(nonCoordinatorSessionId) },
      body: {
        policyText: 'Skip everything',
        reason: 'Unauthorized edit attempt',
      },
    });
    assert.equal(nonCoord.status, 403, nonCoord.text);
    assert.equal(nonCoord.json.code, LANDING_POLICY_PROPOSAL_COORDINATOR_ONLY);

    // Standing CODEX Coordinator (with workspace standing grants present!) proposes an edit.
    const approvalsBefore = await prisma.approval.count({ where: { sessionId: standingCoordinatorId } });
    const filed = await http('POST', proposePath, {
      bearer: runnerToken,
      headers: { 'x-orbit-session-id': uuidToBase62(standingCoordinatorId) },
      body: {
        policyText: 'Run targeted vitest + fast gate; escalate schema changes to full PG suite.',
        authority: 'AUTOMATIC',
        reason: 'Fast gate covers non-migration changes in under a minute.',
      },
    });
    assert.equal(filed.status, 201, filed.text);
    assert.equal(filed.json.kind, LANDING_POLICY_CHANGE_KIND);
    assert.equal(filed.json.state, 'PENDING');
    assert.equal(filed.json.created, true);
    const requestPublicId = filed.json.id as string;

    // ZERO generic Approval rows were created, and CODEX/KIMI standing grants did NOT auto-approve!
    const approvalsAfter = await prisma.approval.count({ where: { sessionId: standingCoordinatorId } });
    assert.equal(approvalsAfter, approvalsBefore, 'must never file a generic Approval row');
    const stillUnchanged = await prisma.projectLandingPolicy.findUniqueOrThrow({ where: { projectId: startProjectId } });
    assert.equal(stillUnchanged.policyRevision, 2);
    assert.equal(stillUnchanged.authority, 'ASK_OWNER');

    // Generic /done refuses LANDING_POLICY_CHANGE.
    const genericDone = await http('POST', `/owner-requests/${requestPublicId}/done`, {
      bearer: login,
      body: {},
    });
    assert.equal(genericDone.status, 400, genericDone.text);

    // Standing USER coordinator, PAT, and terminal are ALL refused on /apply-landing-policy.
    const applyPath = `/owner-requests/${requestPublicId}/apply-landing-policy`;
    const applyByCoord = await http('POST', applyPath, {
      bearer: login,
      headers: { 'x-orbit-session-id': uuidToBase62(standingCoordinatorId) },
    });
    assert.equal(applyByCoord.status, 403, applyByCoord.text);
    assert.equal(applyByCoord.json.code, LANDING_POLICY_OWNER_CHANNEL_ONLY);

    const applyByPat = await http('POST', applyPath, { bearer: pat });
    assert.equal(applyByPat.status, 403, applyByPat.text);
    assert.equal(applyByPat.json.code, 'OWNER_INTERACTIVE_CREDENTIAL_REQUIRED');

    const applyByTerminal = await http('POST', applyPath, { bearer: terminal });
    assert.equal(applyByTerminal.status, 403, applyByTerminal.text);
    assert.equal(applyByTerminal.json.code, 'TERMINAL_ROUTE_NOT_ALLOWED');

    // Decline with acting session is also refused for LANDING_POLICY_CHANGE.
    const declineByCoord = await http('POST', `/owner-requests/${requestPublicId}/decline`, {
      bearer: login,
      headers: { 'x-orbit-session-id': uuidToBase62(standingCoordinatorId) },
      body: { reason: 'Agent trying to decline' },
    });
    assert.equal(declineByCoord.status, 403, declineByCoord.text);
    assert.equal(declineByCoord.json.code, LANDING_POLICY_OWNER_CHANNEL_ONLY);

    // Interactive owner confirms and applies the proposal -> bumps revision 2 -> 3 and marks DONE.
    const applied = await http('POST', applyPath, { bearer: login });
    assert.equal(applied.status, 200, applied.text);
    assert.equal(applied.json.state, 'DONE');

    const afterApply = await prisma.projectLandingPolicy.findUniqueOrThrow({ where: { projectId: startProjectId } });
    assert.equal(afterApply.policyRevision, 3);
    assert.equal(afterApply.authority, 'AUTOMATIC');
    assert.equal(
      afterApply.policyText,
      'Run targeted vitest + fast gate; escalate schema changes to full PG suite.',
    );

    // Stale proposal check: file a proposal at rev 3, bump policy directly, then attempt apply ->
    // direct PATCH withdraws pending proposal; verify explicit stale check too by filing at rev 3,
    // advancing revision directly in DB, and confirming 409 LANDING_POLICY_CHANGE_STALE.
    const proposal2 = await http('POST', proposePath, {
      bearer: runnerToken,
      headers: { 'x-orbit-session-id': uuidToBase62(standingCoordinatorId) },
      body: {
        policyText: 'Proposal that becomes stale',
        reason: 'Testing stale CAS',
      },
    });
    assert.equal(proposal2.status, 201, proposal2.text);
    const staleId = proposal2.json.id as string;
    await prisma.projectLandingPolicy.update({
      where: { projectId: startProjectId },
      data: { policyRevision: { increment: 1 } },
    });
    const staleApply = await http('POST', `/owner-requests/${staleId}/apply-landing-policy`, { bearer: login });
    assert.equal(staleApply.status, 409, staleApply.text);
    assert.equal(staleApply.json.code, LANDING_POLICY_CHANGE_STALE);

    // Owner declines the stale proposal cleanly without mutating policy.
    const declined = await http('POST', `/owner-requests/${staleId}/decline`, {
      bearer: login,
      body: { reason: 'Superseded by manual revision' },
    });
    assert.equal(declined.status, 200, declined.text);
    assert.equal(declined.json.state, 'DECLINED');
  });

  // ── Case 5: Schema J1 partial unique index, J4 terminal guard, and session visibility ────────

  await t.test('(5) J1 partial unique index, J4 terminal guard, CANDIDATE_COMMIT source, and POLICY_GATE/LANDING_VERIFIER visibility exclusions', async () => {
    const serialKey = `${repoUrl}#refs/heads/main`;
    const landingId1 = randomUUID();
    const landingId2 = randomUUID();
    const cand1Id = randomUUID();
    const cand2Id = randomUUID();
    const policySessionId = randomUUID();
    const verifierSessionId = randomUUID();

    // Widen project_landing for subject = 'CANDIDATE'.
    await prisma.projectLanding.create({
      data: {
        id: landingId1,
        projectId: startProjectId,
        ownerId,
        codebaseId: startCodebaseId,
        subject: 'CANDIDATE',
        episode: 1,
        sessionId: randomUUID(),
      },
    });

    // Two candidates in PREPARING on the same serialKey are allowed; moving both to LANDING violates J1.
    await prisma.projectLandingCandidate.create({
      data: {
        id: cand1Id,
        projectId: startProjectId,
        ownerId,
        codebaseId: startCodebaseId,
        landingId: landingId1,
        serialKey,
        policyRevision: 4,
        upstreamRef: 'refs/heads/main',
        state: 'LANDING',
        candidateCommitSha: SHA('a'),
        candidateTreeSha: SHA('b'),
        candidateRef: `refs/heads/orbit/candidate/${cand1Id}`,
        policySessionId,
      },
    });

    await assert.rejects(
      prisma.projectLandingCandidate.create({
        data: {
          id: cand2Id,
          projectId: startProjectId,
          ownerId,
          codebaseId: startCodebaseId,
          landingId: landingId2,
          serialKey,
          policyRevision: 4,
          upstreamRef: 'refs/heads/main',
          state: 'LANDING',
        },
      }),
      /project_landing_candidate_landing_serial_key/,
    );

    // Move cand1 to LANDED -> J4 terminal guard rejects any subsequent UPDATE.
    await prisma.projectLandingCandidate.update({
      where: { id: cand1Id },
      data: { state: 'LANDED', landedSha: SHA('a'), settledAt: new Date() },
    });
    await assert.rejects(
      prisma.projectLandingCandidate.update({
        where: { id: cand1Id },
        data: { gateSummary: 'attempted post-terminal tamper' },
      }),
      /PROJECT_LANDING_CANDIDATE_TERMINAL/,
    );

    // Create plan + step pointing to verifierSessionId, and create POLICY_GATE + LANDING_VERIFIER
    // sessions with kind = 'CONVERSATION' and sourceKind = 'CANDIDATE_COMMIT'.
    const plan = await prisma.projectLandingPlan.create({
      data: {
        candidateId: cand1Id,
        ownerId,
        candidateCommitSha: SHA('a'),
        candidateTreeSha: SHA('b'),
        riskLevel: 'LOW',
        rationale: 'Docs-only change',
      },
    });
    await prisma.projectLandingPlanStep.create({
      data: {
        planId: plan.id,
        candidateId: cand1Id,
        ownerId,
        stageIndex: 0,
        kind: 'AGENT_CHECK',
        name: 'Browser smoke',
        why: 'Verify rendered view',
        spec: { kind: 'AGENT_CHECK', mode: 'BROWSER_VISUAL' },
        verifierSessionId,
      },
    });

    const sourceCols = candidateCommitSourceColumns({
      codebase: {
        id: startCodebaseId,
        canonicalRepoUrl: repoUrl,
        rootCommitSha: SHA('1'),
        upstreamRef: 'refs/heads/main',
        integrationRef: 'refs/heads/main',
        refAuthority: 'REMOTE',
        remoteName: 'origin',
        authorityRunnerId: null,
        configRevision: 1n,
      },
      candidateId: cand1Id,
      candidateCommitSha: SHA('a'),
    });

    await prisma.session.create({
      data: {
        id: policySessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        title: 'Policy Gate Turn 1',
        prompt: 'Plan inspection',
        sessionKind: 'CONVERSATION',
        openedBy: 'POLICY_GATE',
        ...sourceCols,
      },
    });
    await prisma.session.create({
      data: {
        id: verifierSessionId,
        ownerId,
        creatorId: ownerId,
        workspaceId,
        assignedRunnerId: runner.id,
        title: 'Landing Verifier',
        prompt: 'Check UI',
        sessionKind: 'CONVERSATION',
        openedBy: 'LANDING_VERIFIER',
        ...sourceCols,
      },
    });

    // Both sessions classify under startProjectId with role 'LANDING'.
    const gateMembership = await readSessionProjectMembership(db, policySessionId);
    const verifierMembership = await readSessionProjectMembership(db, verifierSessionId);
    assert.equal(gateMembership?.projectId, startProjectId);
    assert.equal(gateMembership?.role, 'LANDING');
    assert.equal(verifierMembership?.projectId, startProjectId);
    assert.equal(verifierMembership?.role, 'LANDING');

    const projectMatches = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM session s
       WHERE s.owner_id = ${ownerId}::uuid AND ${sessionInProjectSql('s', startProjectId)}`;
    const matchedIds = new Set(projectMatches.map((r) => r.id));
    assert.ok(matchedIds.has(policySessionId));
    assert.ok(matchedIds.has(verifierSessionId));

    // Excluded from flat GET /sessions list, but visible on project landing read (includeLanding=true).
    const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
    const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
    const sessionsService = new SessionsService(db, queue, realtime);

    const flatOpen = await sessionsService.list(ownerId, { view: 'open' });
    const flatIds = new Set(flatOpen.map((s) => s.id));
    assert.equal(flatIds.has(policySessionId), false, 'POLICY_GATE must not leak into flat GET /sessions');
    assert.equal(flatIds.has(verifierSessionId), false, 'LANDING_VERIFIER must not leak into flat GET /sessions');
    assert.equal(flatIds.has(standingCoordinatorId), true, 'normal sessions remain in flat GET /sessions');

    const projectWithLanding = await sessionsService.list(ownerId, {
      view: 'open',
      projectId: startProjectId,
      includeLanding: true,
    });
    const projectLandingIds = new Set(projectWithLanding.map((s) => s.id));
    assert.ok(projectLandingIds.has(policySessionId), 'POLICY_GATE appears in project landing read');
    assert.ok(projectLandingIds.has(verifierSessionId), 'LANDING_VERIFIER appears in project landing read');

    // Excluded from Wiki plan materials ingestion (wiki-plan-job.ts).
    const space = await prisma.wikiSpace.create({
      data: {
        ownerId,
        slug: `lp-wiki-${ownerId.slice(0, 8)}`,
        title: 'Landing Policy Wiki',
        repoUrlNorm: normalizeRepoUrl(repoUrl),
        settings: { maintenance: { workspaceId } },
      },
    });
    await prisma.wikiSpaceWorkspace.create({
      data: { spaceId: space.id, workspaceId, ownerId },
    });
    const materials = await wikiPlanMaterials(db, ownerId, space.id);
    const titles = new Set(materials.sessions.items.map((s) => s.title));
    assert.equal(titles.has('Policy Gate Turn 1'), false, 'POLICY_GATE excluded from wikiPlanMaterials');
    assert.equal(titles.has('Landing Verifier'), false, 'LANDING_VERIFIER excluded from wikiPlanMaterials');
    assert.equal(titles.has('Standing USER Coordinator'), true, 'normal sessions included in wikiPlanMaterials');
  });
});
