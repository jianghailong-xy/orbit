import { ORBIT_MODELS_FREE_REFUSALS, ORBIT_MODELS_STOP_MESSAGES, type OrbitModelsStopCode } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import { orbitModelsStanding } from '../providers/orbit-models-credit';
import { isOrbitModelsStopCode } from '../runner-api/orbit-models-stop';
import type { ModelRoutingHold } from './model-routing';

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a task waits after the rest of the credit was held for other requests: about what a request takes. */
const HELD_WAIT_MS = 5 * 60 * 1000;

const OWN_MODEL = ' The task goes on once a model of your own is connected.';

const REASONS: Readonly<Record<OrbitModelsStopCode, string>> = {
  ORBIT_MODELS_CREDIT_NONE: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_NONE + OWN_MODEL,
  ORBIT_MODELS_CREDIT_USED_UP: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_USED_UP + OWN_MODEL,
  ORBIT_MODELS_CREDIT_ENDED: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_ENDED + OWN_MODEL,
  ORBIT_MODELS_CREDIT_HELD: 'What is left of your free use is held for requests that are still running. The task starts again when they finish.',
  ORBIT_MODELS_FREE_DAILY_LIMIT: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_FREE_DAILY_LIMIT,
};

const holdOf = (code: OrbitModelsStopCode, until: Date | null): ModelRoutingHold =>
  ({ kind: 'ORBIT_MODELS_STOPPED', code, reason: REASONS[code], until: until?.toISOString() ?? null, accounts: [] });

const nextUtcDay = (at: Date) => new Date((Math.floor(at.getTime() / DAY_MS) + 1) * DAY_MS);

/**
 * Why a task whose next run would start on Orbit's own models waits instead (docs/orbit-models-design.md §7), or null. What the
 * account has now decides, then how the task's newest run was stopped: a request too big for what is left is refused while
 * something is left, and the next run would only spend that and stop again. Asked of the run that would start, so it lifts by
 * itself once new runs start on another model.
 */
export async function orbitModelsTaskHold(
  db: Prisma.TransactionClient, ownerId: string, taskId: string | undefined, now: Date,
): Promise<ModelRoutingHold | null> {
  const standing = await orbitModelsStanding(db, ownerId, now);
  if (standing) return holdOf(standing, standing === ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT ? nextUtcDay(now) : null);
  const stopped = taskId ? await newestStop(db, taskId) : null;
  if (stopped?.code === ORBIT_MODELS_FREE_REFUSALS.USED_UP) return holdOf(stopped.code, null);
  const until = stopped?.code === ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT ? nextUtcDay(stopped.at)
    : stopped?.code === ORBIT_MODELS_FREE_REFUSALS.HELD ? new Date(stopped.at.getTime() + HELD_WAIT_MS) : null;
  return stopped && until && until > now ? holdOf(stopped.code, until) : null;
}

/** The code the task's newest run was stopped with by Orbit models, and when; null when it ended any other way. */
export async function newestStop(db: Prisma.TransactionClient, taskId: string): Promise<{ code: OrbitModelsStopCode; at: Date } | null> {
  const run = await db.session.findFirst({
    where: { taskId }, orderBy: { createdAt: 'desc' }, select: { failureCode: true, finishedAt: true, createdAt: true },
  });
  return run && isOrbitModelsStopCode(run.failureCode) ? { code: run.failureCode, at: run.finishedAt ?? run.createdAt } : null;
}
