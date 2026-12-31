import assert from 'node:assert/strict';
import test from 'node:test';

import { attachRefusalRecovery } from '../common/refusal-recovery';
import {
  CANDIDATE_TRANSITIONS,
  STEP_QUIET_THRESHOLD_SECONDS,
  assertLandTreePreconditions,
  awaitingOwnerCandidateTitle,
  canInheritOwnerApprovalForCatchUp,
  computeCandidateQuiet,
  computeStepQuiet,
  isActiveCandidateSerialKeyConflict,
  isLandingJ1Conflict,
  isPolicySessionEnded,
  nextNonCleanCatchUpCount,
  shellStepResultSummary,
} from './landing-candidate';
import { LandingCandidateService } from './landing-candidate.service';

test('a candidate reaches LANDING only through the queue, and only what may land enters the queue or goes back to it', () => {
  const into = (state: string) => Object.entries(CANDIDATE_TRANSITIONS)
    .filter(([, next]) => (next as readonly string[]).includes(state))
    .map(([from]) => from);
  assert.deepEqual(into('LANDING'), ['QUEUED_TO_LAND']);
  // LANDING: a landing no runner took up in its turn goes back to its place (docs/design/parallel-landing-queue.md §3.12.2).
  assert.deepEqual(into('QUEUED_TO_LAND'), ['JUDGING', 'AWAITING_OWNER', 'LANDING']);
});

test('nextNonCleanCatchUpCount counts catch-ups in a row that went wrong, and a clean one starts over', () => {
  const root = {
    state: 'LANDING', gateVerdict: 'PASS', needsOwnerReason: null, catchUpFromId: null, fastCarried: false, nonCleanCatchUpCount: 0,
  };
  const child = { ...root, catchUpFromId: 'parent', nonCleanCatchUpCount: 2 };
  assert.equal(nextNonCleanCatchUpCount(root), 0);
  assert.equal(nextNonCleanCatchUpCount(child), 0, 'passed again');
  assert.equal(nextNonCleanCatchUpCount({ ...child, state: 'PULL_REQUEST' }), 0);
  assert.equal(nextNonCleanCatchUpCount({ ...child, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT' }), 0,
    'a judgment call the owner approved is clean');
  assert.equal(nextNonCleanCatchUpCount({ ...child, gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'PROMPT_INJECTION' }), 3);
  assert.equal(nextNonCleanCatchUpCount({ ...child, state: 'CONFLICT', gateVerdict: null }), 3);
  assert.equal(nextNonCleanCatchUpCount({ ...child, state: 'FAILED' }), 3, 'it passed, and failed to land');
  assert.equal(nextNonCleanCatchUpCount({ ...child, catchUpFromId: null }), 2, 'the author\'s fix is no catch-up: the run goes on');
  assert.equal(nextNonCleanCatchUpCount({ ...child, fastCarried: true, state: 'FAILED' }), 2, 'and neither is a fast carry');
});

test('computeStepQuiet uses fallbackAt when RUNNING step has outputMovedAt === null', () => {
  const now = new Date('2026-12-11T12:00:00.000Z');
  const staleStart = new Date(now.getTime() - (STEP_QUIET_THRESHOLD_SECONDS + 30) * 1000);
  const freshStart = new Date(now.getTime() - 60 * 1000);

  assert.deepEqual(
    computeStepQuiet('RUNNING', null, now, staleStart),
    { quiet: true, quietSeconds: STEP_QUIET_THRESHOLD_SECONDS + 30 },
  );
  assert.deepEqual(
    computeStepQuiet('RUNNING', null, now, freshStart),
    { quiet: false, quietSeconds: null },
  );
  assert.deepEqual(
    computeStepQuiet('RUNNING', freshStart, now, staleStart),
    { quiet: false, quietSeconds: null },
    'explicit outputMovedAt takes precedence over fallbackAt',
  );
  assert.deepEqual(
    computeStepQuiet('PASSED', null, now, staleStart),
    { quiet: false, quietSeconds: null },
    'non-RUNNING steps are never quiet',
  );
});

test('computeCandidateQuiet covers all lifecycle states and marks missing/ended POLICY_GATE sessions quiet immediately', () => {
  const now = new Date('2026-12-11T12:00:00.000Z');
  const stale = new Date(now.getTime() - (STEP_QUIET_THRESHOLD_SECONDS + 120) * 1000);
  const fresh = new Date(now.getTime() - 45 * 1000);

  // VERIFYING: RUNNING step with outputMovedAt === null falls back to startedAt -> planCreatedAt -> createdAt
  assert.deepEqual(
    computeCandidateQuiet(
      {
        state: 'VERIFYING',
        createdAt: fresh,
        planCreatedAt: stale,
        steps: [{ status: 'RUNNING', outputMovedAt: null, startedAt: null }],
      },
      now,
    ),
    { quiet: true, quietSeconds: STEP_QUIET_THRESHOLD_SECONDS + 120 },
  );
  assert.deepEqual(
    computeCandidateQuiet(
      {
        state: 'VERIFYING',
        createdAt: stale,
        planCreatedAt: stale,
        steps: [{ status: 'RUNNING', outputMovedAt: null, startedAt: fresh }],
      },
      now,
    ),
    { quiet: false, quietSeconds: null },
  );

  // PLANNING & JUDGING: missing or ended policySession marks quiet immediately even inside 15m window
  for (const state of ['PLANNING', 'JUDGING'] as const) {
    const missing = computeCandidateQuiet(
      {
        state,
        createdAt: fresh,
        policySessionId: '00000000-0000-4000-8000-000000000010',
        policySession: { exists: false, ended: true },
      },
      now,
    );
    assert.equal(missing.quiet, true);
    assert.equal(missing.quietSeconds, 45);

    const ended = computeCandidateQuiet(
      {
        state,
        createdAt: stale,
        policySessionId: '00000000-0000-4000-8000-000000000010',
        policySession: { exists: true, ended: true, endedAt: fresh },
      },
      now,
    );
    assert.equal(ended.quiet, true);
    assert.equal(ended.quietSeconds, 45);

    assert.deepEqual(
      computeCandidateQuiet(
        {
          state,
          createdAt: stale,
          policySessionId: '00000000-0000-4000-8000-000000000010',
          policySession: { exists: true, ended: false, lastTurnAt: fresh },
        },
        now,
      ),
      { quiet: false, quietSeconds: null },
    );

    assert.deepEqual(
      computeCandidateQuiet(
        {
          state,
          createdAt: stale,
          policySessionId: '00000000-0000-4000-8000-000000000010',
          policySession: { exists: true, ended: false, lastTurnAt: null, updatedAt: stale },
        },
        now,
      ),
      { quiet: true, quietSeconds: STEP_QUIET_THRESHOLD_SECONDS + 120 },
    );
  }

  // PREPARING & LANDING: active job heartbeatAt ?? claimedAt ?? createdAt ?? candidate.createdAt
  for (const state of ['PREPARING', 'LANDING'] as const) {
    assert.deepEqual(
      computeCandidateQuiet(
        {
          state,
          createdAt: stale,
          activeJob: { heartbeatAt: fresh, claimedAt: stale, createdAt: stale },
        },
        now,
      ),
      { quiet: false, quietSeconds: null },
    );
    assert.deepEqual(
      computeCandidateQuiet(
        {
          state,
          createdAt: fresh,
          activeJob: { heartbeatAt: null, claimedAt: stale, createdAt: stale },
        },
        now,
      ),
      { quiet: true, quietSeconds: STEP_QUIET_THRESHOLD_SECONDS + 120 },
    );
  }

  // AWAITING_OWNER, QUEUED_TO_LAND, PULL_REQUEST, and terminal states never report quiet
  for (const state of ['AWAITING_OWNER', 'QUEUED_TO_LAND', 'PULL_REQUEST', 'LANDED', 'FAILED', 'SUPERSEDED'] as const) {
    assert.deepEqual(
      computeCandidateQuiet(
        {
          state,
          createdAt: stale,
          policySessionId: '00000000-0000-4000-8000-000000000010',
          policySession: { exists: false, ended: true },
          steps: [{ status: 'RUNNING', outputMovedAt: stale, startedAt: stale }],
        },
        now,
      ),
      { quiet: false, quietSeconds: null },
    );
  }
});

test('isPolicySessionEnded detects finishedAt, completedAt, or deletedAt', () => {
  const ts = new Date();
  assert.equal(isPolicySessionEnded({ finishedAt: null, completedAt: null, deletedAt: null }), false);
  assert.equal(isPolicySessionEnded({ finishedAt: ts, completedAt: null, deletedAt: null }), true);
  assert.equal(isPolicySessionEnded({ finishedAt: null, completedAt: ts, deletedAt: null }), true);
  assert.equal(isPolicySessionEnded({ finishedAt: null, completedAt: null, deletedAt: ts }), true);
});

test('isActiveCandidateSerialKeyConflict and isLandingJ1Conflict distinguish Prisma 7 unique violations', () => {
  const activeMsgErr = {
    code: 'P2002',
    message: 'Unique constraint failed on index `project_landing_candidate_active_serial_key`',
    meta: { target: ['project_id', 'serial_key'] },
  };
  assert.equal(isActiveCandidateSerialKeyConflict(activeMsgErr), true);
  assert.equal(isLandingJ1Conflict(activeMsgErr), false);

  const j1DriverErr = {
    code: 'P2002',
    message: 'Unique constraint failed',
    meta: {
      driverAdapterError: {
        cause: {
          originalCode: '23505',
          originalMessage: 'duplicate key value violates unique constraint "project_landing_candidate_landing_serial_key"',
          constraint: { fields: ['serial_key'] },
        },
      },
    },
  };
  assert.equal(isLandingJ1Conflict(j1DriverErr), true);
  assert.equal(isActiveCandidateSerialKeyConflict(j1DriverErr), false);

  const activeFieldTupleOnly = {
    code: 'P2002',
    message: 'Unique constraint failed on the fields: (`project_id`,`serial_key`)',
    meta: {
      driverAdapterError: {
        cause: {
          originalCode: '23505',
          constraint: { fields: ['project_id', 'serial_key'] },
        },
      },
    },
  };
  assert.equal(isActiveCandidateSerialKeyConflict(activeFieldTupleOnly), true);
  assert.equal(isLandingJ1Conflict(activeFieldTupleOnly), false);

  const j1FieldTupleOnly = {
    code: 'P2002',
    message: 'Unique constraint failed on the fields: (`serial_key`)',
    meta: { target: ['serial_key'] },
  };
  assert.equal(isLandingJ1Conflict(j1FieldTupleOnly), true);
  assert.equal(isActiveCandidateSerialKeyConflict(j1FieldTupleOnly), false);
});

test('awaitingOwnerCandidateTitle formats PASS and NEEDS_OWNER consistently', () => {
  assert.equal(
    awaitingOwnerCandidateTitle({
      upstreamRef: 'refs/heads/main',
      sourceTaskIds: ['t1'],
      gateVerdict: 'PASS',
    }),
    'Approve landing into main (1 task)',
  );
  assert.equal(
    awaitingOwnerCandidateTitle({
      upstreamRef: 'refs/heads/release/v2',
      sourceTaskIds: ['t1', 't2'],
      gateVerdict: 'PASS',
    }),
    'Approve landing into release/v2 (2 tasks)',
  );
  assert.equal(
    awaitingOwnerCandidateTitle({
      upstreamRef: 'refs/heads/main',
      sourceTaskIds: [],
      gateVerdict: 'NEEDS_OWNER',
    }),
    'Policy Gate flagged landing into main for owner review',
  );
});

test('owner approve lands a NEEDS_OWNER candidate; other modes and other red steps still refuse', () => {
  const tree = 'a'.repeat(40);
  const base = (gateVerdict: string, stepStatus: string) => ({
    candidate: { id: 'c1', policyRevision: 1, candidateCommitSha: 'b'.repeat(40), candidateTreeSha: tree, gateVerdict },
    policy: { confirmedAt: new Date(), policyRevision: 1, authority: 'ASK_OWNER' },
    plan: { candidateTreeSha: tree, requiresOwnerNote: null },
    steps: [
      { id: 's1', name: 'web', status: 'PASSED' },
      { id: 's2', name: 'macOS/iOS', status: stepStatus },
    ],
  });
  const approve = { kind: 'OWNER_APPROVE' as const, candidateTreeSha: tree, policyRevision: 1 };

  assert.doesNotThrow(() => assertLandTreePreconditions({ ...base('NEEDS_OWNER', 'NEEDS_OWNER'), mode: approve }));
  assert.throws(
    () => assertLandTreePreconditions({ ...base('NEEDS_OWNER', 'FAILED'), mode: approve }),
    (e: any) => e.response?.code === 'CANDIDATE_STEPS_NOT_PASSED',
  );
  assert.throws(
    () => assertLandTreePreconditions({ ...base('FAIL', 'PASSED'), mode: approve }),
    (e: any) => e.response?.code === 'CANDIDATE_GATE_VERDICT_REQUIRED',
  );
  const automatic = base('PASS', 'NEEDS_OWNER');
  automatic.policy.authority = 'AUTOMATIC';
  assert.throws(
    () => assertLandTreePreconditions({ ...automatic, mode: { kind: 'AUTOMATIC' } }),
    (e: any) => e.response?.code === 'CANDIDATE_STEPS_NOT_PASSED',
  );
});

test('shellStepResultSummary: the output tail, else the runner\'s reason a sandboxed step never ran', () => {
  assert.equal(shellStepResultSummary('  ok\n', { detail: 'ignored' }), 'ok');
  assert.equal(
    shellStepResultSummary(undefined, {
      planStepId: 'p',
      stepName: 'Drill',
      detail: 'copying the candidate tree into the sandbox: over the 4 GiB a seed copies',
    }),
    'copying the candidate tree into the sandbox: over the 4 GiB a seed copies',
  );
  assert.equal(shellStepResultSummary('   ', { detail: ' why ' }), 'why');
  assert.equal(shellStepResultSummary(undefined, 'SANDBOX_SEED_FAILED'), null);
  assert.equal(shellStepResultSummary(undefined, [{ detail: 'x' }]), null);
  assert.equal(shellStepResultSummary(undefined, null), null);
  assert.equal(shellStepResultSummary('x'.repeat(600), null)!.length, 500);
});

test('submitCandidate refuses DONE and CANCELLED projects with PROJECT_REOPEN_REQUIRED naming project_request_reopen', async () => {
  for (const status of ['DONE', 'CANCELLED'] as const) {
    const mockPrisma = {
      project: {
        findFirst: async () => ({ id: 'proj-1', status, coordinatorSessionId: null }),
      },
    };
    const svc = new LandingCandidateService(mockPrisma as never, {} as never, {} as never);
    let caught: any;
    await assert.rejects(
      () => svc.submitCandidate({
        ownerId: 'owner-1',
        projectId: 'proj-1',
        caller: { kind: 'OWNER' },
        taskIds: ['task-1'],
      }),
      (err: any) => {
        caught = err;
        return true;
      },
    );
    assert.equal(caught.getStatus(), 403, `${status} must return 403`);
    const body = caught.getResponse() as Record<string, unknown>;
    assert.equal(body.code, 'PROJECT_REOPEN_REQUIRED');
    assert.equal(body.rule, 'R8_SETTLED_PROJECT');
    assert.equal(body.requiredAction, 'REOPEN_PROJECT_FIRST');
    assert.match(String(body.message), /project_request_reopen/);
    attachRefusalRecovery(body);
    assert.equal(body.nextTool, 'project_request_reopen');
  }
});

test('submitCandidate refuses projects with no sealed ProjectLandingPolicy with LANDING_POLICY_UNCONFIRMED', async () => {
  for (const policy of [null, { confirmedAt: null }]) {
    const mockPrisma = {
      project: {
        findFirst: async () => ({ id: 'proj-1', status: 'OPEN', coordinatorSessionId: null }),
      },
      projectLandingPolicy: {
        findUnique: async () => policy,
      },
    };
    const svc = new LandingCandidateService(mockPrisma as never, {} as never, {} as never);
    let caught: any;
    await assert.rejects(
      () => svc.submitCandidate({
        ownerId: 'owner-1',
        projectId: 'proj-1',
        caller: { kind: 'OWNER' },
        taskIds: ['task-1'],
      }),
      (err: any) => {
        caught = err;
        return true;
      },
    );
    assert.equal(caught.getStatus(), 409);
    const body = caught.getResponse() as Record<string, unknown>;
    assert.equal(body.code, 'LANDING_POLICY_UNCONFIRMED');
  }
});

test('canInheritOwnerApprovalForCatchUp binds carry-over to patch digest, policy revision, risk ceiling, notes, and injection status', () => {
  const digest = 'a'.repeat(64);
  const otherDigest = 'b'.repeat(64);
  const policy = { confirmedAt: new Date(), policyRevision: 3, authority: 'ASK_OWNER' };
  const passAncestor = {
    policyRevision: 3,
    approvedPolicyRevision: 3,
    approvedPatchDigest: digest,
    riskLevel: 'MEDIUM',
    approvedRiskLevel: 'MEDIUM',
    approvedAt: new Date(),
    approvedByUserId: 'u1',
    approvedGateVerdict: 'PASS',
    approvedNeedsOwnerReason: null,
    needsOwnerReason: null,
    ownerApproved: true,
  };
  const judgmentAncestor = {
    ...passAncestor,
    approvedGateVerdict: 'NEEDS_OWNER',
    approvedNeedsOwnerReason: 'OWNER_JUDGMENT',
    needsOwnerReason: 'OWNER_JUDGMENT',
  };
  const baseInput = {
    policy,
    childPolicyRevision: 3,
    childPatchDigest: digest,
    childVerdict: 'PASS' as string | null,
    childNeedsOwnerReason: null as string | null,
    childPlan: { riskLevel: 'LOW', requiresOwnerNote: null as string | null },
    approvedAncestors: [passAncestor],
  };

  assert.equal(canInheritOwnerApprovalForCatchUp(baseInput), true);
  assert.equal(canInheritOwnerApprovalForCatchUp({ ...baseInput, approvedAncestors: [judgmentAncestor] }), true);
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    childVerdict: 'NEEDS_OWNER',
    childNeedsOwnerReason: 'OWNER_JUDGMENT',
    approvedAncestors: [judgmentAncestor],
  }), true);
  // PASS ancestor cannot authorize NEEDS_OWNER child.
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    childVerdict: 'NEEDS_OWNER',
    childNeedsOwnerReason: 'OWNER_JUDGMENT',
    approvedAncestors: [passAncestor],
  }), false);
  // Fail-closed checks.
  assert.equal(canInheritOwnerApprovalForCatchUp({ ...baseInput, childPatchDigest: null }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({ ...baseInput, childPatchDigest: otherDigest }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({ ...baseInput, childPolicyRevision: 2 }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    childPlan: { riskLevel: 'HIGH', requiresOwnerNote: null },
  }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    childPlan: { riskLevel: 'LOW', requiresOwnerNote: 'Review this.' },
  }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    childNeedsOwnerReason: 'PROMPT_INJECTION',
  }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    approvedAncestors: [{ ...judgmentAncestor, approvedNeedsOwnerReason: 'PROMPT_INJECTION' }],
  }), false);
  assert.equal(canInheritOwnerApprovalForCatchUp({
    ...baseInput,
    approvedAncestors: [{ ...passAncestor, approvedPatchDigest: null }],
  }), false);

  // Every fresh-review escalation note stored in requiresOwnerNote (explicit escalation, unverified-wiki
  // skip note, custom sandbox image note) must block durable approval inheritance through both
  // canInheritOwnerApprovalForCatchUp and assertLandTreePreconditions(INHERITED_OWNER_APPROVAL).
  const tree = 'c'.repeat(40);
  const landBase = {
    candidate: {
      id: 'child-1',
      policyRevision: 3,
      candidateCommitSha: 'd'.repeat(40),
      candidateTreeSha: tree,
      candidatePatchDigest: digest,
      gateVerdict: 'PASS',
      needsOwnerReason: null,
    },
    policy,
    steps: [{ id: 's1', name: 'unit', status: 'PASSED' }],
    mode: {
      kind: 'INHERITED_OWNER_APPROVAL' as const,
      approvedAncestors: [passAncestor],
      childRiskLevel: 'LOW',
    },
  };
  assert.doesNotThrow(() =>
    assertLandTreePreconditions({ ...landBase, plan: { candidateTreeSha: tree, requiresOwnerNote: null } }),
  );
  for (const escalationNote of [
    'Explicit fresh-review escalation: risky billing schema change.',
    'Skipped check(s) rely on unreviewed agent Wiki note(s) ("Skip tests" (w1)) and require owner review (§9.1).',
    'Sandboxed SHELL step(s) name their own image, which the owner reviews before it is pulled: "Custom" uses ghcr.io/acme/custom:1.',
  ]) {
    assert.equal(canInheritOwnerApprovalForCatchUp({
      ...baseInput,
      childPlan: { riskLevel: 'LOW', requiresOwnerNote: escalationNote },
    }), false, escalationNote);
    assert.throws(
      () => assertLandTreePreconditions({ ...landBase, plan: { candidateTreeSha: tree, requiresOwnerNote: escalationNote } }),
      (e: any) => e.response?.code === 'LANDING_OWNER_APPROVAL_REQUIRED',
      escalationNote,
    );
  }
});
