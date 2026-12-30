import assert from 'node:assert/strict';
import { test } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import type { ProjectLandingPlanStep } from '@prisma/client';
import type { LandingFastCarryAttestRequest } from '@orbit/shared';

import { candidateHoldingRef, fastCarriedCandidateId } from './landing-candidate';
import { carriedPlanSteps, fastCarryAttestOf, fastCarryOffer } from './landing-fast-carry';

const [BASE, COMMIT, TREE] = ['a', 'b', 'c'].map((digit) => digit.repeat(40));
const ID = '019f0000-0000-7000-8000-000000000001';

test('a carry is offered for a checked candidate, and for none that has to be looked at again', () => {
  const candidate = { id: ID, baseSha: BASE, needsOwnerReason: null, fastCarried: false };
  const plan = { scopeWidenedToAll: false };
  assert.deepEqual(fastCarryOffer(candidate, plan), {
    baseSha: BASE, candidateRef: candidateHoldingRef(fastCarriedCandidateId(ID)),
  });
  assert.ok(fastCarryOffer({ ...candidate, needsOwnerReason: 'OWNER_JUDGMENT' }, plan), 'the owner has judged it');

  assert.equal(fastCarryOffer(candidate, { scopeWidenedToAll: true }), null, 'its reviewer widened the scope to everything');
  assert.equal(fastCarryOffer({ ...candidate, needsOwnerReason: 'PROMPT_INJECTION' }, plan), null);
  assert.equal(fastCarryOffer({ ...candidate, fastCarried: true }, plan), null, 'a carried candidate is not carried again');
  assert.equal(fastCarryOffer({ ...candidate, baseSha: null }, plan), null);
  assert.equal(fastCarryOffer(candidate, null), null);

  // Durable approval binding for OWNER / INHERITED_OWNER_APPROVAL fast-carry (§1.3).
  const digest = 'a'.repeat(64);
  const owned = {
    ...candidate,
    queuedBy: 'OWNER',
    policyRevision: 2,
    candidatePatchDigest: digest,
    approvedPatchDigest: digest,
    approvedPolicyRevision: 2,
    approvedAt: new Date(),
    approvedNeedsOwnerReason: null as string | null,
  };
  assert.ok(fastCarryOffer(owned, plan));
  assert.ok(fastCarryOffer({ ...owned, queuedBy: 'INHERITED_OWNER_APPROVAL', approvedNeedsOwnerReason: 'OWNER_JUDGMENT' }, plan));
  assert.equal(fastCarryOffer({ ...owned, approvedAt: null }, plan), null);
  assert.equal(fastCarryOffer({ ...owned, approvedPatchDigest: 'b'.repeat(64) }, plan), null);
  assert.equal(fastCarryOffer({ ...owned, approvedPolicyRevision: 1 }, plan), null);
  assert.equal(fastCarryOffer({ ...owned, approvedNeedsOwnerReason: 'PROMPT_INJECTION' }, plan), null);
});

test('an attestation keeps what it has to say and nothing else, and is refused when any of it is missing', () => {
  const body: LandingFastCarryAttestRequest = {
    leaseOwner: 'lease', claimGeneration: '3',
    fromBaseSha: BASE, toBaseSha: 'd'.repeat(40),
    fromCandidateCommitSha: COMMIT, fromCandidateTreeSha: TREE, candidateCommitSha: 'e'.repeat(40), candidateTreeSha: 'f'.repeat(40),
    proof: {
      scopesBlobSha: '1'.repeat(40),
      candidateScopes: ['web'], candidateFilesChanged: 2, candidateDeltaDigest: '2'.repeat(64),
      upstreamScopes: ['runner-go'], upstreamFilesChanged: 1, upstreamDeltaDigest: '3'.repeat(64),
      upstreamPaths: ['src/runner-go/main.go'],
    },
  };
  assert.deepEqual(fastCarryAttestOf(body), body);
  assert.deepEqual(fastCarryAttestOf({ ...body, candidatePatchDigest: 'a'.repeat(64) }), { ...body, candidatePatchDigest: 'a'.repeat(64) });
  const extra = { ...body, verdict: 'PASS', proof: { ...body.proof, verifiedTreeSha: TREE } };
  assert.deepEqual(fastCarryAttestOf(extra), body);

  const refuse = (broken: unknown, named: string) => assert.throws(
    () => fastCarryAttestOf(broken as LandingFastCarryAttestRequest),
    (error: unknown) => error instanceof BadRequestException
      && (error.getResponse() as { code?: string }).code === 'INVALID_FAST_CARRY' && error.message.includes(named),
    named,
  );
  refuse({ ...body, candidatePatchDigest: 'not-a-digest' }, 'candidatePatchDigest');
  for (const field of Object.keys(body).filter((name) => name !== 'proof')) refuse({ ...body, [field]: undefined }, field);
  for (const field of Object.keys(body.proof)) refuse({ ...body, proof: { ...body.proof, [field]: undefined } }, field);
  refuse(undefined, 'leaseOwner');
  refuse({ ...body, toBaseSha: 'main' }, 'toBaseSha');
  refuse({ ...body, claimGeneration: '-1' }, 'claimGeneration');
  refuse({ ...body, proof: { ...body.proof, upstreamPaths: Array(201).fill('a') } }, 'at most 200 proof.upstreamPaths');
  refuse({ ...body, proof: { ...body.proof, candidateScopes: [{ $ne: 1 }] } }, 'proof.candidateScopes');
});

test('a carried step cites the receipt it stands on, and a carry turns no excused step into a pass', () => {
  const step = (id: string, status: string, more: Partial<ProjectLandingPlanStep> = {}) => ({
    id, status, planId: 'plan', candidateId: ID, ownerId: 'owner', stageIndex: 0, kind: 'SHELL', name: id, why: 'why', spec: { command: 'npm test' },
    fromHardGuardrail: false, integrationJobId: 'job', reusedStepId: null, originalReceiptBaseSha: null, exitCode: 0, summary: 'ok',
    evidenceFileIds: [], baselineOutcome: null, baselineExitCode: null, baselineSummary: null, ...more,
  }) as unknown as ProjectLandingPlanStep;
  const finishedAt = new Date();
  const carried = carriedPlanSteps({
    baseSha: BASE,
    steps: [
      step('ran', 'PASSED', { fromHardGuardrail: true }),
      step('reused', 'REUSED', { reusedStepId: 'original', originalReceiptBaseSha: 'd'.repeat(40) }),
      step('red on the base too', 'PREEXISTING', { exitCode: 1, baselineOutcome: 'SAME', baselineExitCode: 1, baselineSummary: 'same' }),
      step('the owner decides', 'NEEDS_OWNER'),
      step('replaced', 'AMENDED'),
    ],
  }, { planId: 'child-plan', candidateId: 'child', ownerId: 'owner', finishedAt });

  assert.deepEqual(carried.map((row) => [row.name, row.status, row.reusedStepId, row.originalReceiptBaseSha]), [
    ['ran', 'FAST_CARRIED', 'ran', BASE],
    ['reused', 'FAST_CARRIED', 'original', 'd'.repeat(40)],
    ['red on the base too', 'PREEXISTING', 'red on the base too', BASE],
    ['the owner decides', 'NEEDS_OWNER', 'the owner decides', BASE],
  ]);
  assert.ok(carried.every((row) => row.planId === 'child-plan' && row.candidateId === 'child' && row.finishedAt === finishedAt));
  assert.ok(carried.every((row) => !('integrationJobId' in row) && !('id' in row)), 'nothing ran for it');
  assert.equal(carried[0].fromHardGuardrail, true);
  assert.deepEqual([carried[2].exitCode, carried[2].baselineOutcome, carried[2].baselineSummary], [1, 'SAME', 'same']);
});
