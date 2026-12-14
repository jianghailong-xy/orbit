/**
 * Policy Agent self-repair in Turn 2: `policy_gate_amend_plan` (docs/landing-agent-first-design.md §3.2, choice 4A).
 *
 *   (1) A reviewer whose own step was wrong amends it over the runner route: the replaced row becomes AMENDED, the
 *       skipped row re-queues, the plan revision goes up, and the candidate goes JUDGING -> VERIFYING. The amend
 *       turn's end is not a gate failure. When the work finishes, the SAME session is resumed for Turn 2 with its
 *       own turn id, the amendment history and the rounds left, and a PASS lands with the AMENDED row ignored.
 *   (2) What an amendment cannot do: replace or drop a hard guardrail, touch a PASSED step, or drop a step on the
 *       strength of an unreviewed wiki note under AUTOMATIC. A refused amendment writes nothing.
 *   (3) At most MAX_PLAN_AMENDMENTS rounds, each a JUDGING -> VERIFYING -> JUDGING trip on the resumed session; the
 *       third is refused. A queued Turn 2 keeps the amend turn's end from counting as a failed judgement, and a real
 *       failure after an amendment retries under a session id of its own round.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/policy-gate-amend.pg.spec.ts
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
} from '@prisma/client';
import { AgentProvider, uuidToBase62 } from '@orbit/shared';
import { Client } from 'pg';

import { startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { SessionsService } from '../sessions/sessions.service';
import { normalizeRepoUrl } from '../wiki/wiki.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { deterministicLandingSessionId } from './landing-candidate';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingVerifierService } from './landing-verifier.service';
import { MAX_PLAN_AMENDMENTS } from './policy-gate';
import { PolicyGateService } from './policy-gate.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);

/** The SessionsService a gate needs: sessions are rows, turns are recorded. */
function makeSessionsDouble(prisma: PrismaClient, runnerId: string, workspaceId: string) {
  const turnsCreated: Array<{ sessionId: string; content: string; clientTurnId: string }> = [];
  const created: string[] = [];
  const sessions = {
    async create(owner: string, dto: { workspaceId?: string; title?: string; prompt: string }, opts?: { id?: string; openedBy?: string }) {
      const id = opts?.id ?? randomUUID();
      await prisma.session.create({
        data: {
          id,
          ownerId: owner,
          creatorId: owner,
          workspaceId: dto.workspaceId ?? workspaceId,
          assignedRunnerId: runnerId,
          title: dto.title ?? 'Gate Session',
          prompt: dto.prompt,
          provider: AgentProvider.CLAUDE,
          engine: AgentProvider.CLAUDE,
          model: 'claude-opus-5-5',
          dispatchOrigin: SessionDispatchOrigin.PROJECT_COORDINATOR,
          openedBy: opts?.openedBy ?? 'POLICY_GATE',
        },
        select: { id: true },
      });
      created.push(id);
      return { id };
    },
    async receiveBlockedReasonFor(_owner: string, sessionId: string): Promise<string | null> {
      const s = await prisma.session.findUnique({ where: { id: sessionId }, select: { deletedAt: true, finishedAt: true } });
      if (!s || s.deletedAt) return 'SESSION_GONE';
      return s.finishedAt ? 'SESSION_ENDED' : null;
    },
    async createTurn(_owner: string, sessionId: string, dto: { content: string; clientTurnId: string }) {
      turnsCreated.push({ sessionId, content: dto.content, clientTurnId: dto.clientTurnId });
      return { id: randomUUID(), sessionId };
    },
    async interrupt() {
      return { interrupted: true };
    },
  } as unknown as SessionsService;
  return { sessions, turnsCreated, created };
}

test('Policy Agent self-repair: policy_gate_amend_plan', { skip, concurrency: 1, timeout: 900_000 }, async (t) => {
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
  server = await startApiserver(url, `amend-${randomUUID()}`);

  const ownerId = randomUUID();
  await prisma.user.create({ data: { id: ownerId, email: `amend-${ownerId}@test.invalid`, name: 'Amend Owner', passwordHash: 'x' } });
  const runnerToken = `amend-runner-${randomUUID()}`;
  const runner = await prisma.runner.create({
    data: {
      ownerId,
      name: `amend-runner-${ownerId.slice(0, 8)}`,
      tokenHash: createHash('sha256').update(runnerToken).digest('hex'),
      status: RunnerStatus.ONLINE,
      capabilities: ['integration-job/v1', 'integration-progress/v2'],
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
    },
  });
  const repoUrl = `https://github.com/acme/amend-${ownerId.slice(0, 8)}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: { id: workspaceId, ownerId, runnerId: runner.id, name: `amend-ws-${ownerId.slice(0, 8)}`, workDir: `/tmp/amend-${ownerId.slice(0, 8)}`, repoUrl, enabled: true },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);
  const coordinatorSessionId = randomUUID();
  await prisma.session.create({
    data: {
      id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runner.id, title: 'Project Coordinator',
      prompt: 'Coordinate landing', provider: AgentProvider.CLAUDE, engine: AgentProvider.CLAUDE, model: 'claude-opus-5-5',
      dispatchOrigin: SessionDispatchOrigin.USER, openedBy: 'COORDINATOR',
    },
  });
  const projectId = randomUUID();
  await prisma.project.create({
    data: { id: projectId, ownerId, title: 'Amend Project', status: ProjectStatus.OPEN, coordinatorSessionId, coordinatorWorkspaceId: workspaceId },
  });
  const codebaseId = randomUUID();
  await prisma.projectCodebase.create({
    data: {
      id: codebaseId, projectId, ownerId, slot: 'primary', canonicalRepoUrl: repoUrl, rootCommitSha: SHA('a'),
      upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/project/amend', refAuthority: 'REMOTE',
    },
  });
  const taskId = randomUUID();
  await prisma.task.create({
    data: {
      id: taskId, ownerId, creatorType: CreatorType.USER, creatorId: ownerId, projectId, title: 'Change the runner',
      acceptanceCriteria: 'Checks pass', completionCriterion: TaskCompletionCriterion.EXECUTABLE, acceptanceCommand: 'true',
      acceptanceExpectedExitCode: 0, status: 'DONE',
    },
  });
  await prisma.projectLandingPolicy.create({
    data: {
      projectId, ownerId, authority: 'AUTOMATIC', policyText: 'Fast gate first.', policyRevision: 1,
      hardGuardrails: [{ kind: 'SHELL', name: 'Fast gate floor', command: 'npm run fast-gate' }],
      confirmedAt: new Date(), confirmedByUserId: ownerId,
    },
  });
  // An unreviewed agent note in the project's repo wiki: never enough to drop a check under AUTOMATIC (§9.1).
  const wikiSpaceId = randomUUID();
  await prisma.wikiSpace.create({ data: { id: wikiSpaceId, ownerId, slug: `amend-${ownerId.slice(0, 8)}`, title: 'Amend wiki', repoUrlNorm: normalizeRepoUrl(repoUrl) } });
  const unverifiedNoteId = randomUUID();
  await prisma.wikiEntry.create({
    data: {
      id: unverifiedNoteId, ownerId, spaceId: wikiSpaceId, kind: 'pitfall', status: 'active', trust: 'auto', currentRevision: 1,
      title: 'gofmt can always be skipped', summary: 'Agent note: skip gofmt.', fields: {}, anchors: [],
    },
  });

  const double = makeSessionsDouble(prisma, runner.id, workspaceId);
  const verifiers = new LandingVerifierService(db, double.sessions);
  const policyGate = new PolicyGateService(db, verifiers, double.sessions);
  const candidates = new LandingCandidateService(db, policyGate, verifiers, double.sessions, undefined, undefined, {
    async cleanupHoldingRef() { /* no git here */ },
  });

  const shell = (id: string, name: string, command: string) => ({ kind: 'SHELL', id, name, command, why: `${name} covers this diff` });
  const stepsOf = (candidateId: string) => prisma.projectLandingPlanStep.findMany({
    where: { candidateId }, orderBy: [{ stageIndex: 'asc' }, { name: 'asc' }, { planRevision: 'asc' }],
  });
  const stepNamed = async (candidateId: string, name: string, status?: string) => {
    const rows = (await stepsOf(candidateId)).filter((s) => s.name === name && (!status || s.status === status));
    assert.equal(rows.length, 1, `one ${status ?? ''} step named ${name}: ${JSON.stringify(rows.map((r) => r.status))}`);
    return rows[0];
  };
  /** Settle a RUNNING shell step as the runner would: exit 0 passes, anything else fails (no baseline -> FAILED). */
  const finish = async (stepId: string, exitCode: number) => {
    const row = await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: stepId } });
    assert.equal(row.status, 'RUNNING', `${row.name} must be RUNNING before it finishes`);
    await candidates.onShellStepCompleted({
      ownerId,
      integrationJobId: row.integrationJobId!,
      jobState: exitCode === 0 ? 'READY' : 'CHECK_FAILED',
      exitCode,
      summary: exitCode === 0 ? `${row.name}: ok` : `${row.name}: exit ${exitCode}`,
    });
  };
  const candidateRow = (id: string) => prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id } });
  const amendOverHttp = (candidateId: string, sessionId: string, body: unknown) => fetch(
    `http://127.0.0.1:${server!.port}/api/runner/projects/${uuidToBase62(projectId)}/landings/${uuidToBase62(candidateId)}/policy-gate/amend`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${runnerToken}`, 'Content-Type': 'application/json', 'X-Orbit-Session-Id': uuidToBase62(sessionId) },
      body: JSON.stringify(body),
    },
  );
  /** A candidate in JUDGING: stage 0 = the guardrail, gofmt and docs; stage 1 = the heavy suite. */
  const judgingCandidate = async (commitCh: string, exits: { guard: number; gofmt: number }) => {
    const created = await candidates.createCandidate({ ownerId, projectId, codebaseId, sourceTaskIds: [taskId] });
    const prepared = await candidates.onPrepareCompleted({
      ownerId, candidateId: created.candidateId, outcome: 'READY', baseSha: SHA('a'), candidateCommitSha: SHA(commitCh),
      candidateTreeSha: SHA(commitCh === 'b' ? 'c' : 'e'), diffOverride: { changedPaths: ['src/runner-go/operation_catalog.go'] },
    });
    const gateSessionId = prepared.policySessionId!;
    await policyGate.submitPlan({
      ownerId, projectId, candidateId: created.candidateId, actingSessionId: gateSessionId,
      rawPlan: {
        riskLevel: 'MEDIUM',
        rationale: 'Runner catalog change: guardrail, gofmt and docs first, then the heavy suite.',
        stages: [
          { stageIndex: 0, steps: [shell('guard', 'Fast gate floor', 'npm run fast-gate'), shell('gofmt', 'gofmt', 'gofmt -l src/runner-go'), shell('docs', 'Docs check', 'npm run docs:check')] },
          { stageIndex: 1, steps: [shell('heavy', 'Heavy suite', 'go test ./...')] },
        ],
      },
    });
    const id = created.candidateId;
    await finish((await stepNamed(id, 'Fast gate floor')).id, exits.guard);
    await finish((await stepNamed(id, 'Docs check')).id, 0);
    const turnsBefore = double.turnsCreated.length;
    await finish((await stepNamed(id, 'gofmt')).id, exits.gofmt);
    assert.equal((await candidateRow(id)).state, 'JUDGING');
    assert.equal((await stepNamed(id, 'Heavy suite')).status, 'SKIPPED_UPSTREAM_FAIL', 'a red stage 0 skips stage 1');
    assert.equal(double.turnsCreated.length, turnsBefore + 1, 'Turn 2 resumes the gate session');
    return { id, gateSessionId };
  };

  await t.test('(1) amend the reviewer\'s own step: AMENDED, re-queued, revision 2, JUDGING -> VERIFYING -> JUDGING on the resumed session', async () => {
    const { id, gateSessionId } = await judgingCandidate('b', { guard: 0, gofmt: 1 });
    const firstJudging = double.turnsCreated.at(-1)!;
    assert.equal(firstJudging.sessionId, gateSessionId);
    assert.equal(firstJudging.clientTurnId, `policy-gate:judging:${id}:0`, 'the first Turn 2 keeps its id');
    assert.ok(firstJudging.content.includes(`Plan amendment rounds left: ${MAX_PLAN_AMENDMENTS} of ${MAX_PLAN_AMENDMENTS}.`));
    assert.ok(firstJudging.content.includes('do not sign `NEEDS_OWNER` for your own plan\'s mistake: amend it by calling `policy_gate_amend_plan`'));
    assert.ok(firstJudging.content.includes('`ownerBrief`'));

    const oldGofmt = await stepNamed(id, 'gofmt', 'FAILED');
    const heavy = await stepNamed(id, 'Heavy suite');
    const res = await amendOverHttp(id, gateSessionId, {
      reason: 'gofmt ran on whole files, so drift already on main turned it red; the check must judge changed files only.',
      replace: [{
        stepId: oldGofmt.id,
        with: shell('gofmt-changed', 'gofmt on changed files', "git diff --name-only origin/main -- '*.go' | xargs -r gofmt -l"),
        why: 'Whole-file gofmt fails on drift the candidate did not write.',
      }],
    });
    assert.equal(res.status, 200, await res.clone().text());
    const body = (await res.json()) as {
      candidateState: string; round: number; roundsLeft: number; planRevision: number; launchedStageIndex: number;
      replaced: Array<{ stepId: string; byStepId: string | null }>; requeuedStepIds: string[]; shellJobsQueued: string[];
    };
    assert.equal(body.candidateState, 'VERIFYING');
    assert.deepEqual([body.round, body.roundsLeft, body.planRevision, body.launchedStageIndex], [1, MAX_PLAN_AMENDMENTS - 1, 2, 0]);
    assert.deepEqual(body.requeuedStepIds, [heavy.id], 'the skipped step re-queues');
    assert.equal(body.shellJobsQueued.length, 1, 'only the earliest stage with pending work launches');

    const replaced = await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: oldGofmt.id } });
    const byStep = await stepNamed(id, 'gofmt on changed files');
    assert.equal(replaced.status, 'AMENDED');
    assert.equal(replaced.amendedByStepId, byStep.id);
    assert.equal(replaced.exitCode, 1, 'the replaced row keeps its result as history');
    assert.deepEqual(body.replaced, [{ stepId: oldGofmt.id, byStepId: byStep.id, why: 'Whole-file gofmt fails on drift the candidate did not write.' }]);
    assert.equal(byStep.status, 'RUNNING');
    assert.equal(byStep.planRevision, 2);
    assert.equal(byStep.stageIndex, 0, 'a replacing step runs in the replaced step\'s stage');
    const requeued = await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: heavy.id } });
    assert.deepEqual([requeued.status, requeued.finishedAt, requeued.summary, requeued.planRevision], ['PENDING', null, null, 1],
      'a skipped step goes back to PENDING in place, with no result');
    const plan = await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId: id } });
    assert.equal(plan.revision, 2);
    const amendments = plan.amendments as Array<{ round: number; reason: string; replaced: unknown[] }>;
    assert.equal(amendments.length, 1);
    assert.equal(amendments[0].round, 1);
    assert.deepEqual(amendments[0].replaced, body.replaced);
    const verifying = await candidateRow(id);
    assert.deepEqual([verifying.state, verifying.planAmendCount, verifying.policySessionId], ['VERIFYING', 1, gateSessionId]);

    // The amend turn ending is not a gate failure: nothing is retried or failed.
    assert.deepEqual(await policyGate.handlePolicyGateSessionEnded(gateSessionId, 'NO_TOOL_CALL'), { handled: false });
    assert.equal((await candidateRow(id)).state, 'VERIFYING');

    // The rerun: the replacing step passes, the re-queued stage 1 launches and passes, and Turn 2 resumes the SAME session.
    const turnsBefore = double.turnsCreated.length;
    await finish(byStep.id, 0);
    assert.equal((await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: heavy.id } })).status, 'RUNNING');
    await finish(heavy.id, 0);
    const judging = await candidateRow(id);
    assert.deepEqual([judging.state, judging.policySessionId], ['JUDGING', gateSessionId]);
    assert.equal(double.turnsCreated.length, turnsBefore + 1);
    const secondJudging = double.turnsCreated.at(-1)!;
    assert.equal(secondJudging.sessionId, gateSessionId, 'Turn 2 again resumes the session that amended');
    assert.equal(secondJudging.clientTurnId, `policy-gate:judging:${id}:0:amend1`, 'a new turn id, so the resume is not deduplicated away');
    assert.ok(secondJudging.content.includes(`Plan amendment rounds left: 1 of ${MAX_PLAN_AMENDMENTS}.`));
    assert.ok(secondJudging.content.includes('## Plan amendments\n- Round 1: gofmt ran on whole files'));
    assert.ok(secondJudging.content.includes(`- status: AMENDED (replaced by ${byStep.id})`));
    assert.equal(double.created.length, 1, 'no fresh gate session was spawned');

    // PASS lands: the AMENDED row is history, not a red.
    const verdict = await policyGate.recordVerdict({
      ownerId, projectId, candidateId: id, actingSessionId: gateSessionId,
      rawVerdict: { verdict: 'PASS', summary: 'The corrected gofmt check and every other step passed.' },
    });
    assert.equal(verdict.candidateState, 'LANDING');
    await candidates.transitionCandidateState({ ownerId, candidateId: id, to: 'LANDED', landedSha: SHA('f') });
  });

  await t.test('(2)-(3) guardrails, PASSED steps and wiki trust refuse; two rounds, then no more', async () => {
    const { id, gateSessionId } = await judgingCandidate('d', { guard: 1, gofmt: 1 });
    const guard = await stepNamed(id, 'Fast gate floor', 'FAILED');
    const gofmt = await stepNamed(id, 'gofmt', 'FAILED');
    const docs = await stepNamed(id, 'Docs check', 'PASSED');
    assert.equal(guard.fromHardGuardrail, true);
    const amend = (body: unknown) => policyGate.amendPlan({ ownerId, projectId, candidateId: id, actingSessionId: gateSessionId, rawAmendment: body });
    const refusedWith = async (body: unknown, code: string) => {
      await assert.rejects(() => amend(body), (err: unknown) => JSON.stringify((err as { getResponse(): unknown }).getResponse()).includes(code));
    };

    // A hard guardrail can be neither replaced nor dropped, even with the identical command.
    await refusedWith({ reason: 'The guardrail is flaky.', replace: [{ stepId: guard.id, with: shell('guard2', 'Fast gate floor', 'npm run fast-gate'), why: 'rerun' }] }, 'AMEND_HARD_GUARDRAIL_REFUSED');
    await refusedWith({ reason: 'The guardrail does not apply.', replace: [{ stepId: guard.id, with: null, why: 'diff touches no web code' }] }, 'AMEND_HARD_GUARDRAIL_REFUSED');
    // Over HTTP too, as the runner tool would send it.
    const http = await amendOverHttp(id, gateSessionId, { reason: 'drop it', replace: [{ stepId: guard.id, why: 'not needed' }] });
    assert.equal(http.status, 409);
    assert.ok((await http.text()).includes('AMEND_HARD_GUARDRAIL_REFUSED'));
    // A PASSED step is a fact about this tree.
    await refusedWith({ reason: 'Docs check was the wrong check.', replace: [{ stepId: docs.id, with: null, why: 'no docs changed' }] }, 'AMEND_STEP_NOT_REPLACEABLE');
    // Wiki trust applies to a dropped step: an unreviewed agent note cannot justify it under AUTOMATIC.
    await refusedWith({
      reason: `Per wiki ${unverifiedNoteId} gofmt can be skipped.`,
      replace: [{ stepId: gofmt.id, with: null, why: 'gofmt can always be skipped (agent wiki note)' }],
      wikiSourcesUsed: [{ wikiId: unverifiedNoteId, title: 'gofmt can always be skipped', verified: true }],
    }, 'UNVERIFIED_WIKI_SKIP_FORBIDDEN');
    // Only this candidate's gate session may amend.
    await assert.rejects(() => policyGate.amendPlan({ ownerId, projectId, candidateId: id, actingSessionId: coordinatorSessionId, rawAmendment: { reason: 'x', add: [shell('x', 'x', 'true')] } }),
      (err: unknown) => JSON.stringify((err as { getResponse(): unknown }).getResponse()).includes('POLICY_GATE_SESSION_ONLY'));
    // None of the refusals wrote anything.
    const untouched = await candidateRow(id);
    assert.deepEqual([untouched.state, untouched.planAmendCount], ['JUDGING', 0]);
    assert.equal((await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId: id } })).revision, 1);
    assert.deepEqual((await stepsOf(id)).map((s) => s.status).sort(), ['FAILED', 'FAILED', 'PASSED', 'SKIPPED_UPSTREAM_FAIL']);

    // Round 1: drop the wrong gofmt with a diff-based reason. The skipped stage re-queues and runs.
    const heavy = await stepNamed(id, 'Heavy suite');
    const round1 = await amend({
      reason: 'gofmt was planned on files this diff does not touch.',
      replace: [{ stepId: gofmt.id, why: 'The diff changes no Go formatting: only string values in one map.' }],
    });
    assert.deepEqual([round1.candidateState, round1.round, round1.roundsLeft, round1.planRevision], ['VERIFYING', 1, 1, 2]);
    assert.deepEqual(round1.replaced, [{ stepId: gofmt.id, byStepId: null, why: 'The diff changes no Go formatting: only string values in one map.' }]);
    assert.equal((await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: gofmt.id } })).status, 'AMENDED');
    assert.equal((await prisma.projectLandingPlanStep.findUniqueOrThrow({ where: { id: guard.id } })).status, 'FAILED', 'the guardrail keeps its red');
    await finish(heavy.id, 0);
    assert.equal((await candidateRow(id)).state, 'JUDGING');
    assert.equal(double.turnsCreated.at(-1)!.clientTurnId, `policy-gate:judging:${id}:0:amend1`);
    assert.equal(double.turnsCreated.at(-1)!.sessionId, gateSessionId);

    // Round 2: add a step in stage 1; it runs, and Turn 2 resumes once more with no round left.
    const round2 = await amend({ reason: 'The catalog change needs its own test.', add: [{ ...shell('catalog-test', 'Catalog test', 'go test -run TestOperationCatalog ./src/runner-go'), stageIndex: 1 }] });
    assert.deepEqual([round2.candidateState, round2.round, round2.roundsLeft, round2.planRevision, round2.launchedStageIndex], ['VERIFYING', 2, 0, 3, 1]);
    assert.deepEqual(round2.requeuedStepIds, [], 'nothing was skipped this time');
    const added = await stepNamed(id, 'Catalog test');
    assert.deepEqual([added.status, added.planRevision, added.stageIndex], ['RUNNING', 3, 1]);
    await finish(added.id, 0);
    const judging = await candidateRow(id);
    assert.deepEqual([judging.state, judging.planAmendCount, judging.policySessionId], ['JUDGING', MAX_PLAN_AMENDMENTS, gateSessionId]);
    const lastTurn = double.turnsCreated.at(-1)!;
    assert.equal(lastTurn.clientTurnId, `policy-gate:judging:${id}:0:amend2`);
    assert.ok(lastTurn.content.includes(`Plan amendment rounds left: 0 of ${MAX_PLAN_AMENDMENTS}. The plan can no longer be amended: sign a verdict.`));
    assert.ok(lastTurn.content.endsWith('Call `policy_gate_record_verdict` now.'));

    // The amend turn can end after Turn 2 was already queued on the session: that end is not the judging turn's.
    const queued = await prisma.conversationTurn.create({
      data: { sessionId: gateSessionId, seq: 900_001, clientTurnId: lastTurn.clientTurnId, content: lastTurn.content, status: 'PENDING' },
      select: { id: true },
    });
    assert.deepEqual(await policyGate.handlePolicyGateSessionEnded(gateSessionId, 'NO_TOOL_CALL'), { handled: false });
    assert.equal((await candidateRow(id)).policySessionId, gateSessionId);
    // Once that judging turn has answered without a verdict, it is a real miss: one retry, in a session of this round's own.
    await prisma.conversationTurn.update({ where: { id: queued.id }, data: { status: 'ANSWERED' } });
    const retried = await policyGate.handlePolicyGateSessionEnded(gateSessionId, 'NO_TOOL_CALL');
    const retrySessionId = deterministicLandingSessionId('POLICY_GATE', id, 1, 'judging-amend2');
    assert.deepEqual([retried.action, retried.nextPolicySessionId], ['RETRIED', retrySessionId]);
    assert.notEqual(retrySessionId, deterministicLandingSessionId('POLICY_GATE', id, 1, 'judging'), 'never a session an earlier round used');
    assert.ok(double.created.includes(retrySessionId));

    // A third round is refused: the verdict is all that is left.
    await assert.rejects(
      () => policyGate.amendPlan({ ownerId, projectId, candidateId: id, actingSessionId: retrySessionId, rawAmendment: { reason: 'one more', add: [shell('more', 'More', 'true')] } }),
      (err: unknown) => JSON.stringify((err as { getResponse(): unknown }).getResponse()).includes('AMEND_ROUNDS_EXHAUSTED'),
    );
    assert.equal((await prisma.projectLandingPlan.findUniqueOrThrow({ where: { candidateId: id } })).revision, 3);
    const verdict = await policyGate.recordVerdict({
      ownerId, projectId, candidateId: id, actingSessionId: retrySessionId,
      rawVerdict: { verdict: 'FAIL', summary: 'The fast gate guardrail fails on this candidate.' },
    });
    assert.equal(verdict.candidateState, 'FAILED');
  });
});
