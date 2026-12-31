import type { OrbitModelCredit, Prisma } from '@prisma/client';
import {
  ORBIT_MODELS_CREDIT_DAYS,
  ORBIT_MODELS_CREDIT_USD,
  ORBIT_MODEL_PRICES,
  ORBIT_MODELS,
  ORBIT_MODELS_FREE_REFUSALS,
  ORBIT_MODELS_STOP_MESSAGES,
  type OrbitModelsCredit,
  type OrbitModelsCurrency,
  type OrbitModelsStopCode,
} from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import {
  availableForOrbitModels,
  ORBIT_MODELS_MIN_MAX_TOKENS,
  PAID_FROM_CREDIT,
  tokensCostMicros,
  toStoredPrice,
  type OrbitModelsFundsReader,
} from './orbit-models-usage';

/**
 * The free credit for Orbit models, and the server's daily limit on free use (docs/orbit-models-design.md §6.1).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The most all free use of the server may cost Orbit at DeepSeek in a UTC day, in dollars. Read at each request. */
export const ORBIT_MODELS_FREE_DAILY_LIMIT_ENV = 'ORBIT_MODELS_FREE_DAILY_LIMIT_USD';

const FREE_DAILY_LIMIT_DEFAULT = 50_000_000n;

/** The daily limit in whole millionths of a dollar: $50 when it is not set, or is not a plain amount such as `20` or `12.5`. */
export function orbitModelsFreeDailyLimit(): bigint {
  const set = /^(\d+)(?:\.(\d{1,6}))?$/.exec(process.env[ORBIT_MODELS_FREE_DAILY_LIMIT_ENV]?.trim() ?? '');
  return set ? BigInt(set[1]) * 1_000_000n + BigInt((set[2] ?? '').padEnd(6, '0')) : FREE_DAILY_LIMIT_DEFAULT;
}

/** The transaction advisory lock under which the day's free use is added up, one for the server. */
const FREE_USE_LOCK = 4002524;

export async function lockFreeUse(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${FREE_USE_LOCK}, 0)`;
}

/**
 * What free use sent on `now`'s UTC day costs Orbit at DeepSeek, in whole millionths of a dollar: settled requests at
 * their cost, and open holds at the most they can cost. A request counts on the day it was sent, as administrators see it.
 */
export async function freeUseOnDay(tx: Prisma.TransactionClient, now: Date): Promise<bigint> {
  const day = new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
  const sentAt = { gte: day, lt: new Date(day.getTime() + DAY_MS) };
  // One statement, so one snapshot: settling does not take the lock, and a request that settled between two reads would be
  // in neither.
  const byState = await tx.orbitModelUsage.groupBy({
    by: ['state'],
    where: { paidFrom: PAID_FROM_CREDIT, sentAt, OR: [{ state: 'SETTLED' }, { state: 'HELD', holdExpiresAt: { gt: now } }] },
    _sum: { deepseekCost: true, heldDeepseekCost: true },
  });
  return byState.reduce((sum, { state, _sum }) => sum + ((state === 'SETTLED' ? _sum.deepseekCost : _sum.heldDeepseekCost) ?? 0n), 0n);
}

/**
 * Gives a person the free credit, or answers the one they have: a second acceptance gives nothing more. In US dollars
 * until an account has a currency of its own.
 */
export async function acceptOrbitModelsCredit(prisma: PrismaService, userId: string, now: Date): Promise<OrbitModelsCredit> {
  await prisma.orbitModelCredit.createMany({
    data: [{
      userId,
      currency: 'USD',
      amount: BigInt(ORBIT_MODELS_CREDIT_USD),
      acceptedAt: now,
      endsAt: new Date(now.getTime() + ORBIT_MODELS_CREDIT_DAYS * DAY_MS),
    }],
    skipDuplicates: true,
  });
  return answer(await prisma.orbitModelCredit.findUniqueOrThrow({ where: { userId } }));
}

function answer(credit: OrbitModelCredit): OrbitModelsCredit {
  return {
    currency: credit.currency as OrbitModelsCurrency,
    amount: credit.amount.toString(),
    acceptedAt: credit.acceptedAt.toISOString(),
    endsAt: credit.endsAt.toISOString(),
  };
}

/** Whether the account's person has accepted the free credit, spent or not. A team's account never has. */
export async function hasOrbitModelsCredit(db: Pick<Prisma.TransactionClient, 'orbitModelCredit'>, accountId: string): Promise<boolean> {
  return (await db.orbitModelCredit.findUnique({ where: { userId: accountId }, select: { userId: true } })) !== null;
}

/**
 * What an account has for Orbit models: its person's free credit and nothing else, whatever money it has. A personal
 * account's id is its person's, so a team's account finds none.
 */
export const freeCreditFunds: OrbitModelsFundsReader = async (tx, caller, now) => {
  const credit = await tx.orbitModelCredit.findUnique({ where: { userId: caller.accountId } });
  if (!credit) {
    return {
      currency: 'USD', gross: 0n, paying: false,
      refusalCode: ORBIT_MODELS_FREE_REFUSALS.NONE, refusalMessage: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_NONE,
    };
  }
  const currency = credit.currency as OrbitModelsCurrency;
  if (credit.endsAt <= now) {
    return {
      currency, gross: 0n, paying: false,
      refusalCode: ORBIT_MODELS_FREE_REFUSALS.ENDED, refusalMessage: ORBIT_MODELS_STOP_MESSAGES.ORBIT_MODELS_CREDIT_ENDED,
    };
  }
  return { currency, gross: credit.amount, paying: false, refusalCode: ORBIT_MODELS_FREE_REFUSALS.USED_UP };
};

/**
 * Why no request of the account's could be answered on the free credit now, whatever it asked, or null when one could be. Read
 * without the gateway's locks, so it only says whether starting work is worth it; the gateway decides each request.
 */
export async function orbitModelsStanding(db: Prisma.TransactionClient, accountId: string, now: Date): Promise<OrbitModelsStopCode | null> {
  const funds = await availableForOrbitModels(db, { accountId, userId: accountId, sessionId: '' }, now, freeCreditFunds);
  if (funds.refusalCode && funds.refusalCode !== ORBIT_MODELS_FREE_REFUSALS.USED_UP) return funds.refusalCode as OrbitModelsStopCode;
  const price = ORBIT_MODEL_PRICES[funds.currency]?.[ORBIT_MODELS[0].value];
  const least = price
    ? tokensCostMicros({ cachedInput: 0n, input: 0n, output: BigInt(ORBIT_MODELS_MIN_MAX_TOKENS) }, toStoredPrice(price))
    : 0n;
  if (funds.unheld < least) return ORBIT_MODELS_FREE_REFUSALS.USED_UP;
  if (funds.available < least) return ORBIT_MODELS_FREE_REFUSALS.HELD;
  return await freeUseOnDay(db, now) >= orbitModelsFreeDailyLimit() ? ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT : null;
}
