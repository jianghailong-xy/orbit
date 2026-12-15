import assert from 'node:assert/strict';
import test from 'node:test';

import { BadRequestException, ConflictException } from '@nestjs/common';

import {
  CANDIDATE_STATES,
  type CandidateFacts,
  assertLandTreePreconditions,
  landTreePreconditionFailure,
  mayReachOwner,
  ownerActionsFor,
  verificationOf,
} from './landing-candidate';

/**
 * docs/landing-agent-first-design.md §12, "Equivalence test": for every combination of candidate state,
 * step statuses, verdict, reason, policy confirmation and revision, and plan/tree preparation,
 * `ownerActions.merge` is true exactly when the approve door — `CANDIDATE_NOT_AWAITING_OWNER`, then
 * `assertLandTreePreconditions(OWNER_APPROVE)` for the CAS the client sends back — would not refuse.
 */

const TREE = 'a'.repeat(40);
const OTHER_TREE = 'c'.repeat(40);
const COMMIT = 'b'.repeat(40);

/** Each step token: a status, and for INCONCLUSIVE whether its verifier has finished with it. */
type StepToken = { status: string; finished: boolean };
const t = (status: string, finished = true): StepToken => ({ status, finished });

/** The statuses the acceptance criterion names. */
const REQUIRED_TOKENS: readonly StepToken[] = [
  t('PASSED'),
  t('REUSED'),
  t('PREEXISTING'),
  t('NEEDS_OWNER'),
  t('FAILED'),
  t('SKIPPED_UPSTREAM_FAIL'),
  t('PENDING', false),
  t('INCONCLUSIVE'),
];
/** Every other status a step row can hold, plus an INCONCLUSIVE agent check still being retried. */
const ALL_TOKENS: readonly StepToken[] = [
  ...REQUIRED_TOKENS,
  t('INCONCLUSIVE', false),
  t('RUNNING', false),
  t('CANCELLED'),
  t('AMENDED'),
];

function sequences(alphabet: readonly StepToken[], maxLength: number): StepToken[][] {
  const out: StepToken[][] = [[]];
  let frontier: StepToken[][] = [[]];
  for (let len = 1; len <= maxLength; len += 1) {
    frontier = frontier.flatMap((seq) => alphabet.map((token) => [...seq, token]));
    out.push(...frontier);
  }
  return out;
}

/** Every ordered list of up to two steps over all statuses, and of exactly three over the named ones. */
const STEP_LISTS: readonly StepToken[][] = [
  ...sequences(ALL_TOKENS, 2),
  ...sequences(REQUIRED_TOKENS, 3).filter((seq) => seq.length === 3),
];

const VERDICTS = ['PASS', 'FAIL', 'NEEDS_OWNER', null] as const;
const REASONS = [null, 'PROMPT_INJECTION', 'OWNER_JUDGMENT'] as const;
const POLICIES = ['NONE', 'UNCONFIRMED', 'CONFIRMED_SAME_REVISION', 'CONFIRMED_REVISION_MOVED'] as const;
const PREPARATIONS = ['PREPARED', 'PLAN_OTHER_TREE', 'NO_PLAN', 'NOT_PREPARED'] as const;
const AUTHORITIES = ['ASK_OWNER', 'AUTOMATIC'] as const;
const OWNER_NOTES = [null, 'Widens what runs without a card.'] as const;

interface Combination {
  candidate: CandidateFacts;
  policy: { confirmedAt: Date | null; policyRevision: number; authority: string } | null;
  plan: { candidateTreeSha: string; requiresOwnerNote: string | null } | null;
  steps: Array<{ id: string; name: string; status: string; finishedAt: Date | null }>;
}

function combination(
  state: string,
  stepList: readonly StepToken[],
  verdict: (typeof VERDICTS)[number],
  reason: (typeof REASONS)[number],
  policyKind: (typeof POLICIES)[number],
  preparation: (typeof PREPARATIONS)[number],
  authority: (typeof AUTHORITIES)[number],
  ownerNote: (typeof OWNER_NOTES)[number],
): Combination {
  const prepared = preparation !== 'NOT_PREPARED';
  return {
    candidate: {
      id: 'cand',
      state,
      policyRevision: 3,
      candidateCommitSha: prepared ? COMMIT : null,
      candidateTreeSha: prepared ? TREE : null,
      gateVerdict: verdict,
      needsOwnerReason: reason,
    },
    policy: policyKind === 'NONE'
      ? null
      : {
          confirmedAt: policyKind === 'UNCONFIRMED' ? null : new Date('2026-12-13T00:00:00Z'),
          policyRevision: policyKind === 'CONFIRMED_REVISION_MOVED' ? 4 : 3,
          authority,
        },
    plan: preparation === 'NO_PLAN'
      ? null
      : { candidateTreeSha: preparation === 'PLAN_OTHER_TREE' ? OTHER_TREE : TREE, requiresOwnerNote: ownerNote },
    steps: stepList.map((token, i) => ({
      id: `s${i}`,
      name: `step ${i}`,
      status: token.status,
      finishedAt: token.finished ? new Date('2026-12-13T01:00:00Z') : null,
    })),
  };
}

/** The approve door as `LandingCandidateService.approveCandidate` runs it, for the CAS the server handed the client. */
function approveDoorAccepts(c: Combination): boolean {
  if (c.candidate.state !== 'AWAITING_OWNER') return false; // CANDIDATE_NOT_AWAITING_OWNER
  try {
    assertLandTreePreconditions({
      candidate: c.candidate,
      policy: c.policy,
      plan: c.plan,
      steps: c.steps,
      mode: {
        kind: 'OWNER_APPROVE',
        candidateTreeSha: c.candidate.candidateTreeSha ?? '',
        policyRevision: c.candidate.policyRevision,
      },
    });
    return true;
  } catch (error) {
    assert.ok(
      error instanceof ConflictException || error instanceof BadRequestException,
      `the door refuses with an HTTP exception, got ${String(error)}`,
    );
    return false;
  }
}

test('ownerActions.merge === the approve door accepts, over every state × steps × verdict × reason × policy × preparation', () => {
  let combinations = 0;
  let mergeable = 0;
  let mergeableWithPreexisting = 0;
  let clearable = 0;
  for (const state of CANDIDATE_STATES) {
    const awaiting = state === 'AWAITING_OWNER';
    // Outside AWAITING_OWNER the door refuses on state alone; authority and the owner note cannot matter there.
    const authorities = awaiting ? AUTHORITIES : (['ASK_OWNER'] as const);
    const notes = awaiting ? OWNER_NOTES : ([null] as const);
    for (const stepList of STEP_LISTS) {
      for (const verdict of VERDICTS) {
        for (const reason of REASONS) {
          for (const policyKind of POLICIES) {
            for (const preparation of PREPARATIONS) {
              for (const authority of authorities) {
                for (const note of notes) {
                  const c = combination(state, stepList, verdict, reason, policyKind, preparation, authority, note);
                  const actions = ownerActionsFor(c.candidate, c.policy, c.plan, c.steps);
                  const door = approveDoorAccepts(c);
                  combinations += 1;
                  if (!awaiting) {
                    assert.equal(actions, null, `${state}: ownerActions is null outside AWAITING_OWNER`);
                    assert.equal(door, false);
                    continue;
                  }
                  assert.ok(actions, 'AWAITING_OWNER always carries ownerActions');
                  if (actions.merge !== door) {
                    assert.fail(
                      `merge ${actions.merge} but door ${door}: ${JSON.stringify({ stepList, verdict, reason, policyKind, preparation, authority, note })}`,
                    );
                  }
                  assert.equal(actions.decline, true);
                  const injection = verdict === 'NEEDS_OWNER' && reason === 'PROMPT_INJECTION';
                  assert.equal(actions.clearInjection, injection && verificationOf(c.steps) === 'INCOMPLETE');
                  assert.equal(mayReachOwner(c.candidate, c.policy, c.plan, c.steps), door || injection);
                  if (door) {
                    mergeable += 1;
                    assert.equal(actions.clearInjection, false, 'a mergeable candidate never offers clear-injection');
                    if (stepList.some((s) => s.status === 'PREEXISTING')) mergeableWithPreexisting += 1;
                  }
                  if (actions.clearInjection) clearable += 1;
                }
              }
            }
          }
        }
      }
    }
  }
  // The enumeration is only worth something if both sides of every equivalence were reached.
  assert.ok(combinations > 500_000, `enumerated ${combinations}`);
  assert.ok(mergeable > 0 && mergeableWithPreexisting > 0 && clearable > 0, JSON.stringify({ mergeable, mergeableWithPreexisting, clearable }));
});

test('mayReachOwner does not require AWAITING_OWNER: recordVerdict asks it while the candidate is JUDGING', () => {
  const landable = combination('JUDGING', [t('PASSED'), t('PREEXISTING')], 'NEEDS_OWNER', 'OWNER_JUDGMENT',
    'CONFIRMED_SAME_REVISION', 'PREPARED', 'ASK_OWNER', null);
  assert.equal(mayReachOwner(landable.candidate, landable.policy, landable.plan, landable.steps), true);

  const incomplete = combination('JUDGING', [t('FAILED'), t('SKIPPED_UPSTREAM_FAIL')], 'NEEDS_OWNER', 'OWNER_JUDGMENT',
    'CONFIRMED_SAME_REVISION', 'PREPARED', 'ASK_OWNER', null);
  assert.equal(mayReachOwner(incomplete.candidate, incomplete.policy, incomplete.plan, incomplete.steps), false);
  const noReason = { ...incomplete.candidate, needsOwnerReason: null };
  assert.equal(mayReachOwner(noReason, incomplete.policy, incomplete.plan, incomplete.steps), false, 'silence is not injection');
  const injection = { ...incomplete.candidate, needsOwnerReason: 'PROMPT_INJECTION' };
  assert.equal(mayReachOwner(injection, incomplete.policy, incomplete.plan, incomplete.steps), true, 'R3');
});

test('verificationOf: in progress, complete, incomplete; AMENDED steps are never counted', () => {
  const s = (status: string, finished = true) => ({ status, finishedAt: finished ? new Date() : null });
  assert.equal(verificationOf([]), 'COMPLETE');
  assert.equal(verificationOf([s('PASSED'), s('REUSED'), s('PREEXISTING'), s('NEEDS_OWNER')]), 'COMPLETE');
  assert.equal(verificationOf([s('PASSED'), s('PENDING', false)]), 'IN_PROGRESS');
  assert.equal(verificationOf([s('FAILED'), s('RUNNING', false)]), 'IN_PROGRESS');
  assert.equal(verificationOf([s('PASSED'), s('INCONCLUSIVE', false)]), 'IN_PROGRESS', 'an INCONCLUSIVE its verifier still retries');
  assert.equal(verificationOf([s('PASSED'), s('INCONCLUSIVE')]), 'INCOMPLETE');
  assert.equal(verificationOf([s('FAILED'), s('SKIPPED_UPSTREAM_FAIL')]), 'INCOMPLETE');
  assert.equal(verificationOf([s('PASSED'), s('CANCELLED')]), 'INCOMPLETE');
  assert.equal(verificationOf([s('AMENDED'), s('PASSED')]), 'COMPLETE');
  assert.equal(verificationOf([s('AMENDED', false), s('PREEXISTING')]), 'COMPLETE');
});

test('PREEXISTING lands in every mode, AMENDED is ignored, and NEEDS_OWNER still needs the owner', () => {
  const base = {
    candidate: { id: 'c', policyRevision: 1, candidateCommitSha: COMMIT, candidateTreeSha: TREE, gateVerdict: 'PASS' },
    policy: { confirmedAt: new Date(), policyRevision: 1, authority: 'AUTOMATIC' },
    plan: { candidateTreeSha: TREE, requiresOwnerNote: null },
  };
  const steps = (...statuses: string[]) => statuses.map((status, i) => ({ id: `s${i}`, name: `n${i}`, status }));
  assert.equal(landTreePreconditionFailure({ ...base, steps: steps('PASSED', 'PREEXISTING', 'AMENDED'), mode: { kind: 'AUTOMATIC' } }), null);
  assert.equal(
    landTreePreconditionFailure({
      ...base,
      steps: steps('PREEXISTING', 'AMENDED'),
      mode: { kind: 'OWNER_APPROVE', candidateTreeSha: TREE.toUpperCase(), policyRevision: 1 },
    }),
    null,
  );
  assert.equal(
    landTreePreconditionFailure({ ...base, steps: steps('PREEXISTING', 'NEEDS_OWNER'), mode: { kind: 'AUTOMATIC' } })?.body.code,
    'CANDIDATE_STEPS_NOT_PASSED',
  );
});

test('assertLandTreePreconditions throws exactly the refusal landTreePreconditionFailure returns', () => {
  const input = {
    candidate: { id: 'c', policyRevision: 2, candidateCommitSha: COMMIT, candidateTreeSha: TREE, gateVerdict: 'PASS' },
    policy: { confirmedAt: new Date(), policyRevision: 2, authority: 'ASK_OWNER' },
    plan: { candidateTreeSha: TREE, requiresOwnerNote: null },
    steps: [{ id: 's', name: 'web', status: 'PASSED' }],
  };
  const cases = [
    { mode: { kind: 'AUTOMATIC' as const }, status: 409, code: 'LANDING_OWNER_APPROVAL_REQUIRED' },
    { mode: { kind: 'OWNER_APPROVE' as const, candidateTreeSha: 'nope', policyRevision: 2 }, status: 400, code: 'CANDIDATE_APPROVAL_CAS_INVALID' },
    { mode: { kind: 'OWNER_APPROVE' as const, candidateTreeSha: OTHER_TREE, policyRevision: 2 }, status: 409, code: 'CANDIDATE_APPROVAL_CAS_MISMATCH' },
  ];
  for (const { mode, status, code } of cases) {
    const refusal = landTreePreconditionFailure({ ...input, mode });
    assert.equal(refusal?.httpStatus, status);
    assert.equal(refusal?.body.code, code);
    assert.throws(
      () => assertLandTreePreconditions({ ...input, mode }),
      (e: unknown) => {
        const expected = status === 400 ? BadRequestException : ConflictException;
        assert.ok(e instanceof expected);
        assert.deepEqual((e as ConflictException).getResponse(), refusal!.body);
        return true;
      },
    );
  }
});
