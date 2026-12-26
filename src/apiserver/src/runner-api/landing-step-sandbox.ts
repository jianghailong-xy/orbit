import { BadRequestException, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import type { ManagedSandbox } from '@prisma/client';
import type { LandingStepSandboxRequest, LandingStepSandboxResponse, ShellStepSandboxSpec } from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { landingShellAttemptMark, type SandboxControl } from '../managed-runners/sandbox-control';
import { progressRefusal } from './integration-job-relay';

/**
 * The sandbox a sandboxed `SHELL` step's claim runs in (docs/design/agent-first-landing.md §6.4.1), at
 * `POST /runner/integration-jobs/:jobId/sandbox`.
 *
 * THE RUNNER ASKS, THE SERVER DECIDES. The claim is fenced as a progress report is: this runner, `RUNNING`, the exact
 * (leaseOwner, claimGeneration). The kind, the image and the size are read from the step row, never from the request, so the
 * runner cannot widen what the sealed plan asked for. The sandbox is made by no session and runs for none.
 *
 * ONE SANDBOX PER CLAIM. A takeover (J-T3), a re-hand-out (J-T3a) or a drain release (J-T11) is a new claim generation
 * on the same step; this claim's first call deletes every sandbox an earlier claim made, so a second attempt never
 * finds `/work` dirty or meets the first attempt's command still running. Later calls of the same claim answer the
 * same sandbox, which is how the runner waits for it to be RUNNING; `fresh` deletes it and makes another, the one
 * retry a sandbox that failed to start is given.
 *
 * Not made in the stage's launch transaction: a create takes the account's sandbox lock in a transaction of its own,
 * which may not nest under the candidate's rank-60 row lock, and a launch-time sandbox would outlive the claim it was
 * made for.
 */

/** A step's TTL: the 3 h wall-clock ceiling (integrate_candidate.go) and room for provisioning and the seed. */
export const LANDING_STEP_SANDBOX_TTL_MINUTES = 210;

/** States a sandbox no command can run in again: a claim's sandbox in one is replaced, not answered. */
const GONE_STATES = new Set(['STOPPING', 'STOPPED', 'CANCELLED', 'PURGED']);

export async function landingStepSandboxForClaim(
  prisma: PrismaService,
  sandboxes: SandboxControl | undefined,
  input: { jobId: string; runnerId: string; ownerId: string; body: LandingStepSandboxRequest },
): Promise<LandingStepSandboxResponse> {
  const leaseOwner = typeof input.body?.leaseOwner === 'string' ? input.body.leaseOwner : '';
  const generation = typeof input.body?.claimGeneration === 'string' && /^[0-9]{1,19}$/.test(input.body.claimGeneration)
    ? input.body.claimGeneration
    : null;
  if (!leaseOwner || generation === null) {
    throw new BadRequestException('leaseOwner and claimGeneration (a decimal string) name the claim');
  }
  const job = await prisma.projectIntegrationJob.findFirst({
    where: {
      id: input.jobId,
      runnerId: input.runnerId,
      ownerId: input.ownerId,
      kind: 'LANDING_STEP_SHELL',
      state: 'RUNNING',
      claimLeaseOwner: leaseOwner,
      claimGeneration: BigInt(generation),
    },
    select: { id: true },
  });
  if (!job) throw await progressRefusal(prisma, { jobId: input.jobId, ownerId: input.ownerId });

  const step = await prisma.projectLandingPlanStep.findFirst({
    where: { integrationJobId: job.id, ownerId: input.ownerId },
    select: { id: true, name: true, spec: true },
  });
  const spec = (step?.spec ?? null) as { sandbox?: ShellStepSandboxSpec | null } | null;
  if (!step || !spec?.sandbox || typeof spec.sandbox !== 'object') {
    throw new ConflictException({ code: 'NOT_A_SANDBOX_STEP', message: 'This job\'s step runs on the runner host, not in a sandbox.' });
  }
  if (!sandboxes) {
    throw new ServiceUnavailableException({ code: 'SANDBOXES_UNAVAILABLE', message: 'This Orbit server has no sandboxes.' });
  }

  const mark = landingShellAttemptMark(generation);
  const rows = await sandboxes.landingShellStepSandboxes(input.ownerId, step.id);
  const ours = [...rows].reverse().find((row) => row.purpose?.includes(mark) ?? false) ?? null;
  // A FAILED one is answered as it is, so the runner sees the failure and asks `fresh` for its one retry.
  const keep = ours && !input.body.fresh && !GONE_STATES.has(ours.state) ? ours : null;
  await sandboxes.deleteLandingShellStepSandboxes(input.ownerId, step.id, keep?.id ?? null);
  if (keep) return answer(keep);

  const refusal = await sandboxes.landingStepSandboxRefusal(input.ownerId);
  if (refusal) throw new ConflictException(refusal);
  const created = await sandboxes.createLandingShellStepSandbox({
    accountId: input.ownerId,
    runnerId: input.runnerId,
    stepId: step.id,
    stepName: step.name,
    claimGeneration: generation,
    ...(spec.sandbox.kind ? { kind: spec.sandbox.kind } : {}),
    ...(spec.sandbox.image ? { image: spec.sandbox.image } : {}),
    ...(typeof spec.sandbox.cpu === 'number' ? { cpu: spec.sandbox.cpu } : {}),
    ttlMinutes: LANDING_STEP_SANDBOX_TTL_MINUTES,
  });
  return answer(created);
}

function answer(row: ManagedSandbox): LandingStepSandboxResponse {
  return {
    sandboxId: row.id,
    state: row.state,
    failure: row.state === 'FAILED' ? (row.failure ?? 'The sandbox failed to start.') : null,
  };
}
