import type { Prisma } from '@prisma/client';
import { sessionMachineCheckout } from '../common/session-workspace-machine';

/**
 * The session a candidate's next job is queued under: a runner claims a job through the checkout of the session it
 * names, so a job that names none is never claimed. The project's coordinator, or, when the project has none or the
 * coordinator has no checkout, the session the candidate's own PREPARE_CANDIDATE ran under (for a Smart Catch-Up child,
 * its parent's landing). Plain reads: nothing is locked.
 */
export async function candidateHostSession(
  tx: Prisma.TransactionClient,
  input: { coordinatorSessionId: string | null | undefined; landingId: string },
): Promise<{ sessionId: string | null; wakeRunnerId: string | null }> {
  const coordinatorSessionId = input.coordinatorSessionId ?? null;
  const coordinator = await sessionMachineCheckout(tx, coordinatorSessionId);
  if (coordinator?.workDir) return { sessionId: coordinatorSessionId, wakeRunnerId: coordinator.runnerId };
  const prepared = await tx.projectIntegrationJob.findFirst({
    where: { landingId: input.landingId, kind: 'PREPARE_CANDIDATE', sessionId: { not: null } },
    orderBy: { createdAt: 'desc' },
    select: { sessionId: true },
  });
  if (!prepared?.sessionId || prepared.sessionId === coordinatorSessionId) {
    return { sessionId: coordinatorSessionId, wakeRunnerId: coordinator?.runnerId ?? null };
  }
  return {
    sessionId: prepared.sessionId,
    wakeRunnerId: (await sessionMachineCheckout(tx, prepared.sessionId))?.runnerId ?? null,
  };
}
