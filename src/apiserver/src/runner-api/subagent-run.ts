import {
  PermissionMode,
  RunFailureKind,
  runFailureKind,
  SUBAGENT_RUN_STATUSES,
  type SubagentAttempt,
  type SubagentAttemptOutcome,
  type SubagentCandidateTarget,
  type SubagentFallbackRequest,
  type RunnerModelCatalog,
  type SubagentDecision,
  type SubagentRunStatus,
  type SubagentRunView,
  type SubagentRunCreateRequest,
  type SubagentRunUpdateRequest,
  type SubagentSize,
  type SubagentSlotWait,
  type RunFailure,
  uuidToBase62,
} from '@orbit/shared';
import {
  ArrayMaxSize,
  IsBoolean,
  IsIn,
  IsInt,
  Max,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { IsPublicId } from '../common/public-id';
import { type AccountHealthSubject, subjectKey } from '../providers/account-health';
import { subagentBelowLine, subagentFitLine, type SubagentRoutingDecision } from '../tasks/model-routing';
import { stripNul } from './strip-nul';

/**
 * SubAgent runs (docs/subagent-design.md §5.1, §6.1): what the runner reports when a parent session's
 * `mcp__orbit__delegate` call opens one and when it ends, validated.
 */

const SIZES: SubagentSize[] = ['S', 'M', 'L', 'XL'];

export class SubagentRunCreateDto implements SubagentRunCreateRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  toolUseId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  type!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4_096)
  definitionSource!: string;

  @IsOptional()
  @IsBoolean()
  background?: boolean;

  @IsOptional()
  @IsIn(SIZES)
  size?: SubagentSize;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  sizeReason?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  model?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  definitionModel?: string;

  @IsOptional()
  @IsIn(SIZES)
  definitionSize?: SubagentSize;

  @IsOptional()
  @IsBoolean()
  readonly?: boolean;

  @IsOptional()
  @IsIn(Object.values(PermissionMode))
  permissionMode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1_000)
  description?: string;

  /** A workspace to run on, by name (docs/subagent-design.md §10.1). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  workspace?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  machine?: string;

  /** Runner capabilities the work needs, e.g. `os:darwin` (§10.1). */
  @IsOptional()
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  @ArrayMaxSize(32)
  needs?: string[];

  /** The brief, which a remote run's target runner needs (§10.2). */
  @IsOptional()
  @IsString()
  @MaxLength(400_000)
  prompt?: string;

  /** A finished remote run of this session to continue (§10.2). */
  @IsOptional()
  @IsPublicId()
  resumeOf?: string;

  @IsOptional()
  @IsPublicId()
  workflowRunId?: string;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  callIndex?: number;

  @IsOptional()
  @IsString()
  label?: string;

  @IsOptional()
  @IsString()
  phase?: string;
}

/** The parent's stop of a remote run. `wake: false`: its end owes the parent no wake. */
export class SubagentRunStopDto {
  @IsOptional()
  @IsBoolean()
  wake?: boolean;
}

export class SubagentRunUpdateDto implements SubagentRunUpdateRequest {
  @IsOptional()
  @Matches(/^[0-9a-f]{40}$/)
  syncBaseSha?: string;

  @IsOptional()
  @Matches(/^[0-9a-f]{40}$/)
  syncResultSha?: string;

  @IsOptional()
  @Matches(/^[0-9a-f]{40}$/)
  syncReceivedSha?: string;

  @IsOptional()
  @IsBoolean()
  syncFinished?: boolean;

  /** `RUNNING` only with `wake: true` (the controller refuses it otherwise): the call stopped waiting. */
  @IsIn([...SUBAGENT_RUN_STATUSES])
  status!: SubagentRunUpdateRequest['status'];

  @IsOptional()
  @IsBoolean()
  wake?: boolean;

  @IsOptional()
  @IsBoolean()
  started?: boolean;

  /** Truncated to SUBAGENT_RESULT_SUMMARY_MAX on write, so a long result is not refused. */
  @IsOptional()
  @IsString()
  resultSummary?: string;

  @IsOptional()
  @IsString({ each: true })
  @MaxLength(4_096, { each: true })
  @ArrayMaxSize(10_000)
  changedFiles?: string[];

  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  costUsd?: number;

  @IsOptional()
  @IsObject()
  usage?: Record<string, unknown>;

  /** A remote run's failed end: what account health reads of it (docs/subagent-design.md §10.3). */
  @IsOptional()
  @IsString()
  @MaxLength(20_000)
  error?: string;

  @IsOptional()
  @IsObject()
  failure?: RunFailure;

  @IsOptional()
  @IsBoolean()
  admission?: boolean;
}

export class SubagentFallbackDto implements SubagentFallbackRequest {
  @IsString()
  @MinLength(1)
  @MaxLength(20_000)
  error!: string;

  /** The child's failure as its engine adapter classified it (§5.1); read by movableFailure, kinds it does not know
   *  fall back to the text. */
  @IsOptional()
  @IsObject()
  failure?: RunFailure;

  @IsOptional()
  @IsBoolean()
  admission?: boolean;

  @IsOptional()
  @IsBoolean()
  readonly?: boolean;

  @IsOptional()
  @IsIn(Object.values(PermissionMode))
  permissionMode?: string;
}

/** How many times one delegate call may move to another candidate after a failure that moves it (§4.3); a move off
 *  a refused trial is not counted (docs/routing-account-health-design.md §6.5). */
export const SUBAGENT_MAX_MOVES = 2;

/** How much of a failed attempt's error `subagent_run.attempts` keeps. */
export const SUBAGENT_ATTEMPT_ERROR_MAX = 500;

/** The attempt outcomes a run moves to another candidate on (§4.3, docs/routing-account-health-design.md §7.3). */
export type MovableOutcome = Extract<SubagentAttemptOutcome,
  'USAGE_LIMIT' | 'AT_CAPACITY' | 'AUTH_FAILED' | 'ACCOUNT_ACTION_REQUIRED' | 'ACCESS_DENIED' | 'ADMISSION_FAILED'>;

/** The movable outcomes that are about the account itself rather than its allowance: not moved off a named model. */
export const ACCOUNT_REFUSAL_OUTCOMES: ReadonlySet<MovableOutcome> =
  new Set(['AUTH_FAILED', 'ACCOUNT_ACTION_REQUIRED', 'ACCESS_DENIED', 'ADMISSION_FAILED']);

/**
 * A child's failure as §4.3 moves it, read through runFailureKind: the kind its engine adapter sent, else the legacy
 * markers of its words (docs/routing-account-health-design.md §7.3). A spent quota, a model at capacity, a refused
 * credential, an account that needs a person's action or denies the use moves; so does an unclassified failure the
 * runner measured as refused at admission (`admission: true`), unless its words read as a dropped connection. Null for
 * every other failure, which goes back to the parent as is.
 */
export function movableFailure(
  error: string,
  failure?: { kind?: string } | null,
  admission?: boolean | null,
): MovableOutcome | null {
  switch (runFailureKind({ failureKind: failure?.kind ?? null, error })) {
    case RunFailureKind.USAGE_LIMIT: return 'USAGE_LIMIT';
    case RunFailureKind.CAPACITY: return 'AT_CAPACITY';
    case RunFailureKind.CREDENTIAL_REFUSED: return 'AUTH_FAILED';
    case RunFailureKind.ACCOUNT_ACTION_REQUIRED: return 'ACCOUNT_ACTION_REQUIRED';
    case RunFailureKind.ACCESS_DENIED: return 'ACCESS_DENIED';
    case null: return admission === true ? 'ADMISSION_FAILED' : null;
    default: return null;
  }
}

/** What a move's Why line and NO_SUBAGENT_PROVIDER's message say each movable outcome was. */
const MOVABLE_OUTCOME_TEXT: Record<MovableOutcome, { moved: string; reason: string }> = {
  USAGE_LIMIT: { moved: "'s account hit its limit", reason: 'the account hit its limit' },
  AT_CAPACITY: { moved: ' was at capacity', reason: 'the model was at capacity' },
  AUTH_FAILED: { moved: "'s login failed", reason: 'its login failed' },
  ACCOUNT_ACTION_REQUIRED: { moved: "'s account needed action", reason: 'the account needed action' },
  ACCESS_DENIED: { moved: "'s account needed action", reason: 'the account did not allow this use' },
  ADMISSION_FAILED: { moved: ' could not start', reason: 'it could not start' },
};

/** Whether an attempt's outcome is one a run moved on from. */
export function isMovableOutcome(outcome: SubagentAttemptOutcome): outcome is MovableOutcome {
  return outcome in MOVABLE_OUTCOME_TEXT;
}

/** A move's Why line: `Moved to <model> on <provider> after <model>'s account needed action`, and the like. */
export function moveReason(next: Pick<SubagentCandidateTarget, 'model' | 'provider'>, from: string, outcome: MovableOutcome): string {
  return `Moved to ${next.model} on ${next.provider} after ${from}${MOVABLE_OUTCOME_TEXT[outcome].moved}`;
}

/** A move to another Claude account for the same model (§4.3): the Why line names the account, as the router does. */
export function accountMoveReason(account: string, from: string, outcome: MovableOutcome): string {
  return `Moved to account ${account} after ${from}${MOVABLE_OUTCOME_TEXT[outcome].moved}`;
}

/**
 * How many of a run's moves count toward SUBAGENT_MAX_MOVES, the one about to be made off its last attempt included:
 * each attempt moved off counts, except one that was its account's trial (docs/routing-account-health-design.md
 * §6.5): the run did not choose to be the test, and one moved off to another account of the same model, which has its
 * own bound: each account is tried once.
 */
export function countedMoves(attempts: readonly SubagentAttempt[]): number {
  return attempts.filter((a, i) => !(a as TrialAttempt).trialOf && !(attempts[i + 1] as TrialAttempt | undefined)?.accountMove).length;
}

/** An attempt that claimed its account's due trial (§6.5): the health subject key it claimed it by. `accountMove`: it
 *  is the same model on another Claude account, after the attempt before it failed. */
export type TrialAttempt = SubagentAttempt & { trialOf?: string; accountMove?: boolean };

/** Why a candidate whose due trial another run claimed first is passed over (§6.5), as the router says it. */
export const TRIAL_HELD_REASON = 'The account is being tried now by another run';

/**
 * The subject key of the trial an account is due (§6.5), as the router left it on a candidate: the routing decision
 * for its pick, or a fallback. Null when none is due.
 */
export function trialSubject(candidate: object): string | null {
  const subject = (candidate as { trial?: { subject?: unknown } | null }).trial?.subject;
  return typeof subject === 'string' && subject ? subject : null;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const RUNNER_KEY = new RegExp(`^runner:(${UUID}):([^:]+):(.+)$`, 'i');
const PROVIDER_KEY = new RegExp(`^provider:(${UUID})$`, 'i');
const POOL_LOGIN_KEY = new RegExp(`^pool-login:(${UUID}):(.+)$`, 'i');

/**
 * The health subject a subject key (account-health.ts subjectKey) names, so that a SubAgent's trial claim, made by
 * key, is released through AccountHealthService.releaseTrial. Null for a key that does not read back as itself.
 */
export function subjectOfKey(key: string): AccountHealthSubject | null {
  let subject: AccountHealthSubject | null = null;
  const runner = RUNNER_KEY.exec(key);
  const provider = PROVIDER_KEY.exec(key);
  const pool = POOL_LOGIN_KEY.exec(key);
  if (runner) subject = { type: 'runner', runnerId: runner[1], engine: runner[2], account: runner[3] };
  else if (provider) subject = { type: 'provider', providerId: provider[1] };
  else if (pool) subject = { type: 'pool-login', poolId: pool[1], accountId: pool[2] };
  return subject && subjectKey(subject) === key ? subject : null;
}

/** The first entry of a run's attempts: where it was opened to run. */
export function firstAttempt(target: SubagentCandidateTarget, at = new Date()): SubagentAttempt {
  return { ...target, attempt: 1, outcome: 'RUNNING', startedAt: at.toISOString() };
}

/** `subagent_run.attempts` as written; [] on a row from before attempts were kept. */
export function attemptsOf(value: unknown): SubagentAttempt[] {
  return Array.isArray(value) ? (value as SubagentAttempt[]).map((a) => ({ ...a })) : [];
}

/** The candidates a run may move to, in rank order, from the decision it opened with: the pick, then the rest of its tier. */
export function fallbackCandidates(
  decision: Pick<SubagentDecision, 'engine' | 'provider' | 'model' | 'effort' | 'fallbacks' | 'note' | 'account'>,
): SubagentCandidateTarget[] {
  const pick = decision.engine && decision.provider && decision.model
    ? [{
      engine: decision.engine, provider: decision.provider, model: decision.model, effort: decision.effort,
      ...(decision.account ? { account: decision.account } : {}),
      ...(decision.note ? { note: decision.note } : {}),
    }]
    : [];
  return [...pick, ...(decision.fallbacks ?? [])];
}

/** What a resumed run on this machine was opened under: its last attempt's target, never routed (resumeInPlace). */
export const SUBAGENT_RESUME_POLICY_VERSION = 'subagent-resume-v1';

/**
 * Whether a SubAgent may go on on Orbit models once nothing of the account's own can run it (continuedOnOrbitModels): never one
 * whose call or definition named its model, nor one that continues a conversation, which is another engine's.
 */
export const mayContinueOnOrbitModels = (decision: Pick<SubagentDecision, 'tierSource' | 'policyVersion'>): boolean =>
  decision.tierSource !== 'named-model' && decision.tierSource !== 'definition-model' && decision.policyVersion !== SUBAGENT_RESUME_POLICY_VERSION;

/** A failed run's candidates, and after them Orbit models where `orbitModels` finds them: only after a quota or capacity error. */
export async function* withOrbitModelsLast(
  candidates: readonly SubagentCandidateTarget[],
  decision: Pick<SubagentDecision, 'tierSource' | 'policyVersion'>,
  failure: MovableOutcome,
  orbitModels: () => Promise<SubagentCandidateTarget | null>,
): AsyncGenerator<SubagentCandidateTarget> {
  yield* candidates;
  if ((failure !== 'USAGE_LIMIT' && failure !== 'AT_CAPACITY') || !mayContinueOnOrbitModels(decision)) return;
  const last = await orbitModels();
  if (last) yield last;
}

/**
 * NO_SUBAGENT_PROVIDER's message: no candidate left to move to, with each provider's reason — the ones an attempt
 * failed on and moved off (a limit, capacity, a failed login, an account that needed action or denied the use, a
 * refusal before it started), the ones the router removed, and the ones that could not be started. When the only
 * models that can run are more than one tier below the asked tier, it names the nearest tier that can (§4.2).
 */
export function noProviderMessage(
  decision: Pick<SubagentDecision, 'level' | 'candidates'>,
  attempts: readonly SubagentAttempt[],
  skipped: readonly string[] = [],
): string {
  const tier = decision.level ? ` in tier ${decision.level}` : '';
  const lines = [
    ...attempts.flatMap((a) => isMovableOutcome(a.outcome)
      ? [`${a.provider} (${a.engine}), ${a.model}: ${MOVABLE_OUTCOME_TEXT[a.outcome].reason}`]
      : []),
    ...(decision.candidates ?? []).map((c) =>
      `${c.provider}${c.engine ? ` (${c.engine})` : ''}${c.model ? `, ${c.model}${c.effort ? ` · ${c.effort}` : ''}` : ''}: ${c.reason}`),
    ...skipped,
  ];
  const below = decision.level ? subagentBelowLine(decision.level, decision.candidates ?? []) : null;
  return `No provider is left to run this SubAgent${tier}.` + (below ? ` ${below}.` : '')
    + (lines.length ? ` Each provider's reason:\n- ${lines.join('\n- ')}` : '');
}

/** How much of a SubAgent's result `subagent_run.result_summary` keeps. */
export const SUBAGENT_RESULT_SUMMARY_MAX = 40_960;

/**
 * The router's decision as `subagent_run.decision` stores it now routing applies (§8 P3): the SubAgent runs on
 * the candidate it opened on — the pick, or, when the pick could not be started on this runner, the first of
 * the tier's next candidates that could. Each candidate passed over is recorded as removed with its reason and
 * leaves the fallbacks, which keep only what ranks after the one it runs on.
 */
export function appliedDecision(
  route: SubagentRoutingDecision,
  runsOn: SubagentCandidateTarget,
  passedOver: ReadonlyArray<{ target: SubagentCandidateTarget; reason: string }> = [],
): SubagentDecision {
  const ranked = fallbackCandidates(route);
  const at = ranked.findIndex((c) => c.engine === runsOn.engine && c.provider === runsOn.provider && c.model === runsOn.model
    && c.account === runsOn.account);
  const fallbacks = at >= 0 ? ranked.slice(at + 1) : route.fallbacks;
  // A candidate further down that runs because the ones before it could not start: say when it is not of the asked tier.
  const ran = at > 0 ? ranked[at] : null;
  const fit = ran && route.level && ran.level !== undefined
    ? subagentFitLine(route.level, { level: ran.level, model: ran.model, provider: ran.provider, engine: ran.engine })
    : null;
  const { account: _account, ...decided } = route;
  return {
    ...decided,
    engine: runsOn.engine,
    provider: runsOn.provider,
    model: runsOn.model,
    effort: runsOn.effort,
    ...(runsOn.account ? { account: runsOn.account } : {}),
    ...(at > 0 ? { note: runsOn.note } : {}),
    reasons: [
      ...route.reasons,
      ...passedOver.map((p) => `Passed over ${p.target.model} on ${p.target.provider}: ${p.reason}`),
      ...(fit ? [fit] : []),
    ],
    candidates: [
      ...route.candidates,
      ...passedOver.map((p) => ({
        provider: p.target.provider, engine: p.target.engine, model: p.target.model, effort: p.target.effort, reason: p.reason,
      })),
    ],
    fallbacks,
    applied: true,
  };
}

const OPTIMIZE_LABEL: Record<string, string> = { cost: 'Cost', balance: 'Balance', intelligence: 'Intelligence' };

/**
 * The Why line of a SubAgent block: where the tier or model came from, the model it runs on with its provider
 * named once and why it, each move after a limit, and how many candidates were removed — e.g.
 * `Tier S, set by the caller · Cost: claude-sonnet-5-5 · low on claude, subscription with 64% quota left · 11
 * others removed`. The full reasons and every removed candidate stay in the decision. Null for a row from before
 * the decision kept its notes.
 */
export function subagentWhyLine(decision: Partial<SubagentDecision>): string | null {
  if (typeof decision.tierNote !== 'string') return null;
  const parts = [decision.tierNote];
  if (decision.model) {
    const engine = decision.engine && decision.engine !== decision.provider ? ` (${decision.engine})` : '';
    const where = `${decision.model}${decision.effort ? ` · ${decision.effort}` : ''} on ${decision.provider}${engine}`;
    const routed = decision.tierSource !== 'named-model' && decision.tierSource !== 'definition-model'
      && decision.tierSource !== 'not-routed';
    const mode = routed && decision.optimizeFor ? OPTIMIZE_LABEL[decision.optimizeFor] : undefined;
    const lead = mode ? `${mode}: ${where}` : where;
    parts.push(decision.note ? `${lead}, ${decision.note}` : lead);
  }
  parts.push(...(Array.isArray(decision.moves) ? decision.moves : []));
  const removed = Array.isArray(decision.candidates) ? decision.candidates.length : 0;
  if (removed > 0) parts.push(`${removed} other${removed === 1 ? '' : 's'} removed`);
  return parts.join(' · ');
}

/**
 * How the owner's tables name each model id: the provider rows' tables as the API serves them (`withPreset`), then
 * the runner's catalogue. The first name found for an id wins.
 */
export function modelLabels(
  providers: Array<{ models?: unknown }>,
  catalog?: RunnerModelCatalog | null,
): Map<string, string> {
  const labels = new Map<string, string>();
  const add = (rows: unknown) => {
    for (const row of Array.isArray(rows) ? rows : []) {
      const { value, label } = (row ?? {}) as { value?: unknown; label?: unknown };
      if (typeof value === 'string' && typeof label === 'string' && label && !labels.has(value)) labels.set(value, label);
    }
  };
  for (const provider of providers) add(provider.models);
  for (const rows of Object.values(catalog ?? {})) add(rows);
  return labels;
}

/**
 * A `subagent_run` row as `GET /sessions/:id/subagents` answers it. The model is the one the SubAgent runs
 * on: the router's pick, else what it runs on instead (`runModel`: the candidate a limit moved it to, or the
 * parent's on a shadow row), named by `modelLabels`.
 */
export function subagentRunView(
  row: {
    /** The run's UUID, exposed as its base62 `runId` for matching against transcript receipts. */
    id?: string;
    toolUseId: string;
    type: string;
    background: boolean;
    status: string;
    decision: unknown;
    costUsd: number;
    resultSummary: string | null;
    createdAt: Date;
    startedAt?: Date | null;
    claimedAt?: Date | null;
    endedAt: Date | null;
    /** The workspace a remote run went to (§10), read beside the row; absent for one on the parent's machine. */
    workspace?: { name: string } | null;
    targetMachineName?: string;
    /** The machine a remote run went to, when its workspace has several (see `SubagentRunView.machineName`). */
    machineName?: string;
    syncBaseSha?: string | null;
    syncReceivedSha?: string | null;
    attempts?: unknown;
    changedFiles?: string[];
    description?: string | null;
    /** A workflow call's (docs/subagent-workflow-design.md §5.2); absent or null on a delegate call's run. */
    workflowRunId?: string | null;
    callIndex?: number | null;
    label?: string | null;
    phase?: string | null;
  },
  labels?: ReadonlyMap<string, string>,
  slotWait?: SubagentSlotWait | null,
): SubagentRunView {
  const decision = (row.decision ?? {}) as Partial<SubagentDecision>;
  const instead = decision.runModel !== undefined;
  const model = (instead ? decision.runModel : decision.model) ?? null;
  const effort = (instead ? decision.runEffort : decision.effort) ?? null;
  // A shadow row runs on the parent's engine, whatever it picked; a moved run on its last attempt's.
  const engine = decision.applied === false ? null : attemptsOf(row.attempts).at(-1)?.engine ?? decision.engine ?? null;
  const started = row.startedAt ?? row.claimedAt ?? null;
  return {
    ...(row.id ? { runId: uuidToBase62(row.id) } : {}),
    toolUseId: row.toolUseId,
    type: row.type,
    background: row.background,
    status: row.status as SubagentRunStatus,
    level: decision.level ?? null,
    model,
    modelLabel: model ? labels?.get(model) ?? model : null,
    effort,
    reasons: Array.isArray(decision.reasons) ? decision.reasons.filter((r) => typeof r === 'string') : [],
    why: subagentWhyLine(decision),
    removed: Array.isArray(decision.candidates) ? decision.candidates : [],
    costUsd: row.costUsd,
    resultSummary: row.resultSummary,
    // The workspace's name now, else the one the decision recorded (a workspace deleted since leaves the column null).
    workspaceName: row.workspace?.name ?? decision.workspace?.name ?? null,
    ...(row.machineName && { machineName: row.machineName }),
    ...(row.syncBaseSha && {
      targetMachineName: row.targetMachineName,
      syncBaseSha: row.syncBaseSha,
      ...(row.status === 'DONE' && !decision.readonly && row.syncReceivedSha && { syncResultSha: row.syncReceivedSha }),
    }),
    description: row.description ?? null,
    engine,
    readonly: decision.readonly === true,
    changedFiles: row.changedFiles ?? [],
    workflowRunId: row.workflowRunId ?? null,
    callIndex: row.callIndex ?? null,
    // The runner sends a call's label and phase as it has them, "" for none.
    label: row.label || null,
    phase: row.phase || null,
    createdAt: row.createdAt.toISOString(),
    ...(started ? { startedAt: started.toISOString() } : {}),
    endedAt: row.endedAt ? row.endedAt.toISOString() : null,
    ...(slotWait ? { slotWait } : {}),
  };
}

export function truncateResultSummary(summary: string | undefined): string | undefined {
  if (summary === undefined) return undefined;
  return clipResult(stripNul(summary), SUBAGENT_RESULT_SUMMARY_MAX);
}

/**
 * `text` cut to at most `max` characters. A cut one ends in a line giving the full length, so whoever reads it
 * knows how much is missing and can ask the SubAgent for the rest by resuming it.
 */
export function clipResult(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = (kept: number) =>
    `…\n\n[Result cut: the first ${kept.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters are shown.]`;
  const kept = max - note(max).length;
  return text.slice(0, kept) + note(kept);
}
