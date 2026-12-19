import { Prisma } from '@prisma/client';
import {
  MODEL_AT_CAPACITY_ERROR_MARKER,
  NOT_COUNTED_FAILURE_CODES,
  type NotCountedFailureClass,
  notCountedFailureClass,
  parseRunFailureKind,
  RunFailureKind,
  USAGE_LIMIT_ERROR_MARKERS,
} from '@orbit/shared';
import type { ModelRoutingNotCounted } from '../tasks/model-routing';
import { failureKindIsSql } from './run-failure-kind-filter';
import { releaseWasFailureSql } from './session-release';

/**
 * Whether a failed run is held against its task (docs/routing-account-health-design.md §7.4): one definition, read by
 * tier escalation (task-route-decision.ts readRunHistory) and by the auto-run failure budget (autoRunHoldOff, through
 * notCountedFilter, its SQL twin), so the two cannot disagree (model-routing-design.md §3.3).
 *
 * A check that could not run leaves a parked session. Skip it even in reports that also count
 * successful runs. The next answered turn replaces the flag, so a retry that exits counts normally.
 * Not counted, in this order:
 * - the runner's kind says the failure was the account's or the provider's: a usage limit, a model at capacity, an
 *   account that needs action, a refused credential, an access denial, a lost connection;
 * - with no kind, the legacy markers that already exempted a run before the kinds: a usage limit or a model at
 *   capacity anywhere in its error (the SQL `contains` reading);
 * - with neither, account health acted on it (session.account_health_effect): the breaker struck or blocked the
 *   account, or the run was a refused trial. An unclassified admission failure counts again once health no longer
 *   acts on it, because then the evidence points at the task;
 * - with none of those, the code the failure was recorded with (`failure_code`, NOT_COUNTED_FAILURE_CODES in
 *   @orbit/shared) is classed HARNESS (Orbit, its runner or the engine process broke; owner decision, 2026-12-17),
 *   SETUP (the machine or workspace cannot run it: an engine not installed, a runner too old, a source it cannot
 *   reach) or POLICY_GATE (a project rule refused the start). None of those says anything of the task or its model.
 *   Read off the code alone, never off the error's words. What keeps such a task from being started forever is its
 *   own brake, three in a row (tasks/harness-fault-hold.ts).
 * A kind health has no word for (REQUEST_REFUSED), a failed task check (CHECK_MISMATCH) and an ordinary failure count.
 */
export function runNotCounted(run: {
  checkUnavailable?: boolean;
  failureKind: string | null;
  failureCode: string | null;
  error: string | null;
  accountHealthEffect: string | null;
}): ModelRoutingNotCounted | null {
  if (run.checkUnavailable) return 'check';
  const kind = parseRunFailureKind(run.failureKind);
  if (kind) {
    const byKind = KIND_NOT_COUNTED[kind];
    if (byKind) return byKind;
  } else {
    const error = run.error?.toLowerCase() ?? '';
    if (LEGACY_USAGE.some((marker) => error.includes(marker))) return 'usage-limit';
    if (LEGACY_CAPACITY.some((marker) => error.includes(marker))) return 'capacity';
  }
  if (run.accountHealthEffect) return kind ? 'account' : 'admission';
  const byCode = notCountedFailureClass(run.failureCode);
  if (byCode) return CODE_CLASS_NOT_COUNTED[byCode];
  return null;
}

const CODE_CLASS_NOT_COUNTED: Record<NotCountedFailureClass, ModelRoutingNotCounted> = {
  HARNESS: 'harness',
  SETUP: 'setup',
  POLICY_GATE: 'policy-gate',
};

const KIND_NOT_COUNTED: Partial<Record<RunFailureKind, ModelRoutingNotCounted>> = {
  [RunFailureKind.USAGE_LIMIT]: 'usage-limit',
  [RunFailureKind.CAPACITY]: 'capacity',
  [RunFailureKind.ACCOUNT_ACTION_REQUIRED]: 'account',
  [RunFailureKind.CREDENTIAL_REFUSED]: 'account',
  [RunFailureKind.ACCESS_DENIED]: 'account',
  [RunFailureKind.TRANSPORT]: 'transport',
};

/** The kinds runNotCounted exempts outright. */
export const NOT_COUNTED_KINDS = Object.keys(KIND_NOT_COUNTED) as RunFailureKind[];

/** Of those, the two a run with no kind is read for through the legacy markers of its error (failureKindIsSql). */
const MARKED_KINDS = [RunFailureKind.USAGE_LIMIT, RunFailureKind.CAPACITY] as const;

// The legacy markers failureKindIs (run-failure-kind-filter.ts) reads: plain lowercase substrings, for SQL too.
const LEGACY_USAGE: readonly string[] = USAGE_LIMIT_ERROR_MARKERS;
const LEGACY_CAPACITY: readonly string[] = [MODEL_AT_CAPACITY_ERROR_MARKER];

/**
 * A Prisma session filter: the failed run counts against its task (runNotCounted answers null). Written out rather
 * than as a NOT of the exemptions, because a negated match is not true of a NULL (failureKindIsNot).
 */
export function countedFilter(): Prisma.SessionWhereInput {
  const markers = [...LEGACY_USAGE, ...LEGACY_CAPACITY]
    .map((marker) => ({ error: { contains: marker, mode: Prisma.QueryMode.insensitive } }));
  return {
    AND: [
      { accountHealthEffect: null },
      // Not a HARNESS, SETUP or POLICY_GATE code. A run with no code is kept: `notIn` alone is not true of a NULL.
      { OR: [{ failureCode: null }, { failureCode: { notIn: [...NOT_COUNTED_FAILURE_CODES] } }] },
      {
        OR: [
          { AND: [{ NOT: { failureKind: null } }, { failureKind: { notIn: [...NOT_COUNTED_KINDS] } }] },
          { failureKind: null, OR: [{ error: null }, { NOT: { OR: markers } }] },
        ],
      },
      // Not a run whose acceptance check could not run (check_unavailable is NOT NULL).
      { checkUnavailable: false },
    ],
  };
}

/**
 * Raw SQL over the session row aliased `alias` (a constant, never input): the run failed and runNotCounted names the
 * failure, so it is neither a run of its task nor a failure of its model. For the readers that count first runs in
 * SQL: the Model tiers view's first pass and the adaptive tiers' evidence (docs/model-tier-adaptive-design.md §3.1).
 * It reads a kind as countedFilter does, and is never NULL, so a NOT of it keeps exactly the counted runs.
 */
export function notCountedSql(alias: string): Prisma.Sql {
  const s = Prisma.raw(alias);
  const unmarked = NOT_COUNTED_KINDS.filter((kind) => !(MARKED_KINDS as readonly RunFailureKind[]).includes(kind));
  return Prisma.sql`(${s}.check_unavailable OR (${releaseWasFailureSql(alias)} AND (${failureKindIsSql(alias, MARKED_KINDS)} OR (${s}.failure_kind IS NOT NULL AND ${s}.failure_kind IN (${Prisma.join(unmarked)})) OR ${s}.account_health_effect IS NOT NULL OR ${notCountedCodeSql(alias)})))`;
}

/**
 * Raw SQL over the session row aliased `alias` (a constant, never input): its failure was recorded with a HARNESS,
 * SETUP or POLICY_GATE code (notCountedFailureClass). Never NULL, so a NOT of it keeps the runs with no code.
 */
export function notCountedCodeSql(alias: string): Prisma.Sql {
  const s = Prisma.raw(alias);
  return Prisma.sql`(${s}.failure_code IS NOT NULL AND ${s}.failure_code IN (${Prisma.join([...NOT_COUNTED_FAILURE_CODES])}))`;
}
