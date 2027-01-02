import { ORBIT_MODELS_BALANCE_REFUSALS, ORBIT_MODELS_FREE_REFUSALS, ORBIT_MODELS_STOP_MESSAGES, type OrbitModelsStopCode } from '@orbit/shared';
import type { Prisma } from '@prisma/client';

import { availableForModels } from '../accounts/billing-ledger';
import { billingEnabled } from '../accounts/billing-switch';
import { nextUtcDay, orbitModelsStanding } from '../providers/orbit-models-credit';
import { isOrbitModelsStopCode } from '../runner-api/orbit-models-stop';
import type { ModelRoutingHold } from './model-routing';

/** How long a task waits after the rest of the credit was held for other requests: about what a request takes. */
const HELD_WAIT_MS = 5 * 60 * 1000;

/** A run is recorded as stopped a little after the request that stopped it was refused: what an owner did in between counts. */
const STOP_RECORDED_WITHIN_MS = 60 * 1000;

const OWN_MODEL = ' The task goes on once a model of your own is connected.';

const REASONS: Readonly<Record<OrbitModelsStopCode, string>> = {
  ORBIT_MODELS_CREDIT_NONE: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_NONE + OWN_MODEL,
  ORBIT_MODELS_CREDIT_USED_UP: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_USED_UP + OWN_MODEL,
  ORBIT_MODELS_CREDIT_ENDED: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_ENDED + OWN_MODEL,
  ORBIT_MODELS_CREDIT_HELD: 'What is left of your free use is held for requests that are still running. The task starts again when they finish.',
  ORBIT_MODELS_FREE_DAILY_LIMIT: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_FREE_DAILY_LIMIT,
  ORBIT_MODELS_BALANCE_EMPTY: `${ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_BALANCE_EMPTY} The task goes on once money is added, or a model of your own is connected.`,
  ORBIT_MODELS_MONTHLY_LIMIT: `${ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_MONTHLY_LIMIT} The task goes on once an owner raises the limit or a new month starts, or a model of your own is connected.`,
};

/** The same while the balance pays, and the rest of that is what is held. */
const BALANCE_HELD = 'What is left for Orbit models is held for requests that are still running. The task starts again when they finish.';

const holdOf = (code: OrbitModelsStopCode, until: Date | null): ModelRoutingHold =>
  ({ kind: 'ORBIT_MODELS_STOPPED', code, reason: REASONS[code], until: until?.toISOString() ?? null, accounts: [] });

/**
 * Why a task whose next run would start on Orbit's own models waits instead (docs/orbit-models-design.md §7), or null. What the
 * account has now decides, then how the task's newest run was stopped: a request too big for what is left is refused while
 * something is left, and the next run would only spend that and stop again. Once the balance pays, what the free credit
 * stopped goes on, and what the balance stopped waits for money, a higher limit or a new period. Asked of the run that would
 * start, so it lifts by itself once new runs start on another model.
 */
export async function orbitModelsTaskHold(
  db: Prisma.TransactionClient, ownerId: string, taskId: string | undefined, now: Date,
): Promise<ModelRoutingHold | null> {
  const standing = await orbitModelsStanding(db, ownerId, now);
  const has = billingEnabled() ? await availableForModels(db, ownerId, now) : null;
  const paying = has?.paying ? has : null;
  const held = (until: Date | null): ModelRoutingHold => {
    const hold = holdOf(ORBIT_MODELS_FREE_REFUSALS.HELD, until);
    return paying ? { ...hold, reason: BALANCE_HELD } : hold;
  };
  if (standing) return standing.code === ORBIT_MODELS_FREE_REFUSALS.HELD ? held(null) : holdOf(standing.code, standing.until);
  const stopped = taskId ? await newestStop(db, taskId) : null;
  if (stopped?.code === ORBIT_MODELS_FREE_REFUSALS.HELD) {
    const until = new Date(stopped.at.getTime() + HELD_WAIT_MS);
    return until > now ? held(until) : null;
  }
  if (stopped?.code === ORBIT_MODELS_BALANCE_REFUSALS.EMPTY || stopped?.code === ORBIT_MODELS_BALANCE_REFUSALS.LIMIT) {
    if (!paying) return null;
    const since = new Date(stopped.at.getTime() - STOP_RECORDED_WITHIN_MS);
    if (paying.periodStartsAt > stopped.at || (paying.raisedAt && paying.raisedAt > since)) return null;
    const added = await db.billingEntry.findFirst({
      where: { billingAccount: { accountId: ownerId }, amountMicros: { gt: 0n }, createdAt: { gt: since } }, select: { id: true },
    });
    return added ? null : holdOf(stopped.code, stopped.code === ORBIT_MODELS_BALANCE_REFUSALS.LIMIT ? paying.periodEndsAt : null);
  }
  if (paying) return null;
  if (stopped?.code === ORBIT_MODELS_FREE_REFUSALS.USED_UP) return holdOf(stopped.code, null);
  const until = stopped?.code === ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT ? nextUtcDay(stopped.at) : null;
  return stopped && until && until > now ? holdOf(stopped.code, until) : null;
}

/** The code the task's newest run was stopped with by Orbit models, and when; null when it ended any other way. */
export async function newestStop(db: Prisma.TransactionClient, taskId: string): Promise<{ code: OrbitModelsStopCode; at: Date } | null> {
  const run = await db.session.findFirst({
    where: { taskId }, orderBy: { createdAt: 'desc' }, select: { failureCode: true, finishedAt: true, createdAt: true },
  });
  return run && isOrbitModelsStopCode(run.failureCode) ? { code: run.failureCode, at: run.finishedAt ?? run.createdAt } : null;
}
