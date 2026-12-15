import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uuidToBase62 } from '@orbit/shared';
import { SessionDispatchOrigin } from '@prisma/client';

import {
  authorityPrincipal,
  PROJECT_SPINOFF_JUDGMENT_FORBIDDEN,
  refuseJudgmentProjectSpinoff,
} from './coordinator-authority';
import {
  cardCoversProjectCreate,
  PROJECT_CREATE_APPROVAL_TOOL_NAME,
  PROJECT_SPINOFF_APPROVAL_MISMATCHED,
  PROJECT_SPINOFF_APPROVAL_REQUIRED,
  projectCreateCanonicalKey,
  projectSpinoffApprovalRefusal,
} from './project-spinoff-approval';

const SESSION_A = '00000000-0000-7000-8000-0000000000a1';
const SESSION_B = '00000000-0000-7000-8000-0000000000a2';
const APPROVAL_ID = '00000000-0000-7000-8000-0000000000b1';
const OWNER_ID = '00000000-0000-7000-8000-0000000000c1';
const WORKSPACE_UUID = '00000000-0000-7000-8000-0000000000d1';

test('projectCreateCanonicalKey drops card-only keys, ignores undefined, normalizes ids, and sorts keys', () => {
  const cardInput = {
    brief: 'Hand off the release cleanup.',
    newCoordinator: true,
    title: 'Release cleanup',
    goal: 'Remove deprecated endpoints',
    workspaceId: uuidToBase62(WORKSPACE_UUID),
    acceptanceCriteriaItems: [{ text: 'All tests pass', verificationMethod: 'Run npm test' }],
    // Server/card-only metadata keys must never break canonical matching.
    preview: { summary: '1 project' },
    acceptsNewCoordinator: true,
    mode: 'newCoordinator',
    currentProject: { id: 'proj-1', title: 'Old' },
    workspace: { id: WORKSPACE_UUID, name: 'ws' },
    engine: 'codex',
  };
  const dto = {
    title: 'Release cleanup',
    goal: 'Remove deprecated endpoints',
    instructions: undefined,
    newCoordinator: true,
    brief: 'Hand off the release cleanup.',
    workspaceId: WORKSPACE_UUID,
    acceptanceCriteriaItems: [{
      text: 'All tests pass',
      verificationMethod: 'Run npm test',
      satisfiedBy: undefined,
      completionCriterionOverrideReason: undefined,
    }],
    approvalId: APPROVAL_ID,
  };

  assert.equal(projectCreateCanonicalKey(cardInput), projectCreateCanonicalKey(dto));
  assert.equal(cardCoversProjectCreate(cardInput, dto), true);
});

test('cardCoversProjectCreate rejects any payload change including title, brief, or newCoordinator', () => {
  const base = { title: 'Spin-off', goal: 'Ship it', newCoordinator: true, brief: 'Context A' };
  assert.equal(cardCoversProjectCreate(base, { ...base, approvalId: APPROVAL_ID }), true);
  assert.equal(cardCoversProjectCreate(base, { ...base, title: 'Different' }), false);
  assert.equal(cardCoversProjectCreate(base, { ...base, brief: 'Context B' }), false);
  assert.equal(cardCoversProjectCreate(base, { ...base, brief: undefined }), false);
  assert.equal(cardCoversProjectCreate({ title: 'Spin-off', goal: 'Ship it', brief: 'Context A' }, base), false);
  assert.equal(cardCoversProjectCreate(null, base), false);
});

test('projectSpinoffApprovalRefusal enforces toolName, ALLOWED, decidedById != null, sessionId, and payload', () => {
  const dto = { title: 'Spin-off', newCoordinator: true, brief: 'Context', approvalId: APPROVAL_ID };
  const validApproval = {
    id: APPROVAL_ID,
    sessionId: SESSION_A,
    toolName: PROJECT_CREATE_APPROVAL_TOOL_NAME,
    status: 'ALLOWED',
    decidedById: OWNER_ID,
    input: { title: 'Spin-off', newCoordinator: true, brief: 'Context' },
  };

  assert.equal(projectSpinoffApprovalRefusal(validApproval, SESSION_A, dto), null);
  assert.equal(projectSpinoffApprovalRefusal(null, SESSION_A, dto)?.code, PROJECT_SPINOFF_APPROVAL_REQUIRED);
  assert.equal(
    projectSpinoffApprovalRefusal({ ...validApproval, toolName: 'orbit_task_create' }, SESSION_A, dto)?.code,
    PROJECT_SPINOFF_APPROVAL_MISMATCHED,
  );
  for (const status of ['PENDING', 'DENIED', 'ABANDONED']) {
    assert.equal(
      projectSpinoffApprovalRefusal({ ...validApproval, status }, SESSION_A, dto)?.code,
      PROJECT_SPINOFF_APPROVAL_REQUIRED,
    );
  }
  assert.equal(
    projectSpinoffApprovalRefusal({ ...validApproval, decidedById: null }, SESSION_A, dto)?.code,
    PROJECT_SPINOFF_APPROVAL_REQUIRED,
  );
  assert.equal(
    projectSpinoffApprovalRefusal({ ...validApproval, sessionId: SESSION_B }, SESSION_A, dto)?.code,
    PROJECT_SPINOFF_APPROVAL_MISMATCHED,
  );
  assert.equal(
    projectSpinoffApprovalRefusal(
      { ...validApproval, input: { title: 'Other', newCoordinator: true, brief: 'Context' } },
      SESSION_A,
      dto,
    )?.code,
    PROJECT_SPINOFF_APPROVAL_MISMATCHED,
  );
});

test('refuseJudgmentProjectSpinoff blocks one-shot judgment sessions and allows all other principals', () => {
  const judgment = refuseJudgmentProjectSpinoff(authorityPrincipal(SessionDispatchOrigin.PROJECT_COORDINATOR));
  assert.equal(judgment?.code, PROJECT_SPINOFF_JUDGMENT_FORBIDDEN);
  assert.equal(refuseJudgmentProjectSpinoff(authorityPrincipal(SessionDispatchOrigin.USER)), null);
  assert.equal(refuseJudgmentProjectSpinoff(authorityPrincipal(undefined)), null);
});
