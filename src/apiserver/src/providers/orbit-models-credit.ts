import type { OrbitModelCredit, Prisma } from '@prisma/client';
import {
  ORBIT_MODELS_BALANCE_REFUSALS,
  ORBIT_MODELS_CREDIT_CNY,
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
import { availableForModels, type AvailableForModels } from '../accounts/billing-ledger';
import { billingEnabled } from '../accounts/billing-switch';
import type { PrismaService } from '../prisma/prisma.service';
import { orbitModelsEnabled } from './orbit-models';
import {
  availableForOrbitModels,
  ORBIT_MODELS_MIN_MAX_TOKENS,
  PAID_FROM_CREDIT,
  tokensCostMicros,
  toStoredPrice,
  type OrbitModelsFunds,
  type OrbitModelsFundsReader,
} from './orbit-models-usage';

/**
 * What pays for Orbit models: the free credit, with the server's daily limit on free use (docs/orbit-models-design.md §6.1),
 * and then the balance, once an owner has turned that on (§6.2).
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
 * Gives a person the free credit, or answers the one they have: a second acceptance gives nothing more. In the currency their
 * account is billed in, and in US dollars until it has one.
 */
export async function acceptOrbitModelsCredit(prisma: PrismaService, userId: string, now: Date): Promise<OrbitModelsCredit> {
  const billing = billingEnabled() ? await prisma.billingAccount.findUnique({ where: { accountId: userId }, select: { currency: true } }) : null;
  const currency: OrbitModelsCurrency = billing?.currency ?? 'USD';
  await prisma.orbitModelCredit.createMany({
    data: [{
      userId,
      currency,
      amount: BigInt(currency === 'CNY' ? ORBIT_MODELS_CREDIT_CNY : ORBIT_MODELS_CREDIT_USD),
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

/** Whether an owner has the account's balance pay for Orbit models. Never while billing is off. */
export async function paysForOrbitModels(db: Pick<Prisma.TransactionClient, 'billingAccount'>, accountId: string): Promise<boolean> {
  return billingEnabled()
    && (await db.billingAccount.findUnique({ where: { accountId }, select: { modelsPaid: true } }))?.modelsPaid === true;
}

/** Whether the account may name Orbit models at all: its person accepted the free credit, or its balance pays for them. */
export const hasOrbitModels = async (
  db: Pick<Prisma.TransactionClient, 'orbitModelCredit' | 'billingAccount'>, accountId: string,
): Promise<boolean> => (await hasOrbitModelsCredit(db, accountId)) || paysForOrbitModels(db, accountId);

/**
 * Whether an owner lets work go on on Orbit models once the account's own quota has run out (docs/orbit-models-design.md §7).
 * What pays is asked apart from it: the free credit, or the balance.
 */
export async function continuesOnOrbitModels(db: Pick<Prisma.TransactionClient, 'billingAccount'>, accountId: string): Promise<boolean> {
  return orbitModelsEnabled() && billingEnabled()
    && (await db.billingAccount.findUnique({ where: { accountId }, select: { modelsContinue: true } }))?.modelsContinue === true;
}

/** What the balance has for Orbit models, or null while it does not pay for them. */
export async function balanceFunds(tx: Prisma.TransactionClient, accountId: string, now: Date): Promise<OrbitModelsFunds | null> {
  const has = billingEnabled() ? await availableForModels(tx, accountId, now) : null;
  return has?.paying ? fundsOf(has) : null;
}

function fundsOf(has: AvailableForModels): OrbitModelsFunds {
  const refusalCode = has.stopsAt === 'LIMIT' ? ORBIT_MODELS_BALANCE_REFUSALS.LIMIT : ORBIT_MODELS_BALANCE_REFUSALS.EMPTY;
  return {
    currency: has.currency, gross: has.unheldMicros, paying: true, left: { available: has.availableMicros, unheld: has.unheldMicros },
    refusalCode, refusalMessage: ORBIT_MODELS_STOP_MESSAGES[refusalCode],
  };
}

/**
 * An account's free credit, which pays first and is all there is until an owner has the balance pay too (balanceFunds). A
 * personal account's id is its person's, so a team's account finds none.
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

/** Why Orbit models answer no request of an account's now, and when that ends by itself, where it does. */
export interface OrbitModelsStanding {
  code: OrbitModelsStopCode;
  until: Date | null;
}

/**
 * Why no request of the account's could be answered now, whatever it asked, or null when one could be: on the free credit, or
 * from the balance where an owner has turned that on. Read without the gateway's locks, so it only says whether starting work
 * is worth it; the gateway decides each request.
 */
export async function orbitModelsStanding(db: Prisma.TransactionClient, accountId: string, now: Date): Promise<OrbitModelsStanding | null> {
  const free = await freeStanding(db, accountId, now);
  if (!free) return null;
  const has = billingEnabled() ? await availableForModels(db, accountId, now) : null;
  if (!has?.paying) return { code: free, until: free === ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT ? nextUtcDay(now) : null };
  const code = tooLittle(has.currency, has.unheldMicros, has.availableMicros, fundsOf(has).refusalCode as OrbitModelsStopCode);
  return code && { code, until: code === ORBIT_MODELS_BALANCE_REFUSALS.LIMIT ? has.periodEndsAt : null };
}

async function freeStanding(db: Prisma.TransactionClient, accountId: string, now: Date): Promise<OrbitModelsStopCode | null> {
  const funds = await availableForOrbitModels(db, { accountId, userId: accountId, sessionId: '' }, now, freeCreditFunds);
  if (funds.refusalCode && funds.refusalCode !== ORBIT_MODELS_FREE_REFUSALS.USED_UP) return funds.refusalCode as OrbitModelsStopCode;
  return tooLittle(funds.currency, funds.unheld, funds.available, ORBIT_MODELS_FREE_REFUSALS.USED_UP)
    ?? (await freeUseOnDay(db, now) >= orbitModelsFreeDailyLimit() ? ORBIT_MODELS_FREE_REFUSALS.DAILY_LIMIT : null);
}

/** Whether what is left covers not even the smallest request: `spent`, or HELD where it would once those running have ended. */
function tooLittle(currency: OrbitModelsCurrency, unheld: bigint, available: bigint, spent: OrbitModelsStopCode): OrbitModelsStopCode | null {
  const price = ORBIT_MODEL_PRICES[currency][ORBIT_MODELS[0].value];
  const least = tokensCostMicros({ cachedInput: 0n, input: 0n, output: BigInt(ORBIT_MODELS_MIN_MAX_TOKENS) }, toStoredPrice(price));
  if (unheld < least) return spent;
  return available < least ? ORBIT_MODELS_FREE_REFUSALS.HELD : null;
}

export const nextUtcDay = (at: Date): Date => new Date((Math.floor(at.getTime() / DAY_MS) + 1) * DAY_MS);
