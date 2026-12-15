import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ManagedSandbox } from '@prisma/client';

import type { PrismaService } from '../prisma/prisma.service';
import { landingShellAttemptMark, type SandboxControl } from '../managed-runners/sandbox-control';
import { landingStepSandboxForClaim } from './landing-step-sandbox';

describe('landing-step-sandbox', () => {
  it('treats a CANCELLED claim sandbox as gone, deletes it, and creates a replacement', async () => {
    const jobId = '00000000-0000-7000-8000-000000000101';
    const stepId = '00000000-0000-7000-8000-000000000102';
    const runnerId = '00000000-0000-7000-8000-000000000103';
    const ownerId = '00000000-0000-7000-8000-000000000104';
    const cancelledId = '00000000-0000-7000-8000-000000000105';
    const freshId = '00000000-0000-7000-8000-000000000106';
    const generation = '7';

    const cancelledRow = {
      id: cancelledId,
      state: 'CANCELLED',
      failure: null,
      purpose: `${landingShellAttemptMark(generation)} Smoke [landingStep:${stepId}]`,
    } as unknown as ManagedSandbox;
    const createdRow = {
      id: freshId,
      state: 'RESOLVING',
      failure: null,
      purpose: `${landingShellAttemptMark(generation)} Smoke [landingStep:${stepId}]`,
    } as unknown as ManagedSandbox;

    const prisma = {
      projectIntegrationJob: {
        findFirst: async () => ({ id: jobId }),
      },
      projectLandingPlanStep: {
        findFirst: async () => ({
          id: stepId,
          name: 'Smoke',
          spec: { sandbox: { image: 'ubuntu:24.04', cpu: 2 } },
        }),
      },
    } as unknown as PrismaService;

    const deletedKeepIds: Array<string | null> = [];
    const createdCalls: number[] = [];
    const sandboxes = {
      landingShellStepSandboxes: async () => [cancelledRow],
      deleteLandingShellStepSandboxes: async (_ownerId: string, _stepId: string, keepId: string | null) => {
        deletedKeepIds.push(keepId);
      },
      landingStepSandboxRefusal: async () => null,
      createLandingShellStepSandbox: async () => {
        createdCalls.push(1);
        return createdRow;
      },
    } as unknown as SandboxControl;

    const reply = await landingStepSandboxForClaim(prisma, sandboxes, {
      jobId,
      runnerId,
      ownerId,
      body: { leaseOwner: 'lease-1', claimGeneration: generation },
    });

    assert.deepEqual(deletedKeepIds, [null]);
    assert.equal(createdCalls.length, 1);
    assert.deepEqual(reply, { sandboxId: freshId, state: 'RESOLVING', failure: null });
  });
});
