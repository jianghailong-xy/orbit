import { normalizeRunFailure, type RecordedFailureCode, runnerFailureCode, UNCLASSIFIED_FAILURE } from '@orbit/shared';

/** The session columns a run's failure classification is stored in (docs/routing-account-health-design.md §5.1), and
 *  the code it was recorded with (the session failure reasons plan, T4, migration 2316). */
export interface RunFailureColumns {
  failureKind: string | null;
  failureCode: RecordedFailureCode | null;
  failureScope: string | null;
  failureSaid: string | null;
  admissionFailure: boolean | null;
}

/** The columns of a session with no failure on record: what a revive writes beside `error: null`. */
export const CLEARED_RUN_FAILURE: RunFailureColumns = {
  failureKind: null,
  failureCode: null,
  failureScope: null,
  failureSaid: null,
  admissionFailure: null,
};

/** What the server decided about a failure's code, beside what the runner sent (`failureCode`). */
export interface FailureCodeDecision {
  /** The server decided the failure itself (a check that disagreed, a message nobody answered): this code wins. */
  decided?: RecordedFailureCode | null;
  /** What the server saw when the runner sent no code it may send (no reason given at all): below the runner's. */
  otherwise?: RecordedFailureCode | null;
}

/**
 * The code a failed run's end records: the server's own decision, else a code the runner may send (an unknown one, or
 * one only the server decides, is ignored: runnerFailureCode), else what the server saw, else the explicit
 * UNCLASSIFIED. Never null: every failed end records a code (failure-code-census.spec.ts).
 */
export function failureCodeOf(body: { failureCode?: unknown }, decision: FailureCodeDecision = {}): RecordedFailureCode {
  return decision.decided ?? runnerFailureCode(body.failureCode) ?? decision.otherwise ?? UNCLASSIFIED_FAILURE;
}

/**
 * The failure columns a run's end writes in the statement that writes its `error`: what the runner's engine adapter
 * classified, the code (failureCodeOf), or nulls. Only a failed end keeps them, as only a failed end keeps `error`'s
 * meaning. An older runner sends none of the fields, so its failures are stored with a null kind, read through the
 * legacy markers (runFailureKind), and the code the server decided or UNCLASSIFIED.
 */
export function runFailureColumns(
  body: { failure?: unknown; admission?: unknown; failureCode?: unknown },
  failed: boolean,
  decision: FailureCodeDecision = {},
): RunFailureColumns {
  if (!failed) return CLEARED_RUN_FAILURE;
  const failure = normalizeRunFailure(body.failure);
  return {
    failureKind: failure?.kind ?? null,
    failureCode: failureCodeOf(body, decision),
    failureScope: failure?.scope ?? null,
    failureSaid: failure?.said ?? null,
    admissionFailure: typeof body.admission === 'boolean' ? body.admission : null,
  };
}
