import { wikiRepoReasonNeedsAttention, type WikiJobCallView, type WikiJobKind, type WikiJobView, type WikiRepoTier, type WikiSystemModelReadState } from '@orbit/shared';
import { currentTranslator, englishTranslator, type Translator } from './localeState';
import { wikiActivityPath } from './wiki';
import { wikiCount } from './wikiArticles';
import { wikiAgo } from './wikiHealth';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;

/**
 * The server's runs on Activity (design §2.2, mock 35 ④⑤; contract `jobs.read`, P9): the Runs card's rows — what
 * kind of run, where it stands, how far it got and where it waits — and a run's call log, one model call a row.
 *
 * ONE SENTENCE ON BOTH CLIENTS. OrbitKit's `WikiRunsLogic` builds the same rows from the same read, and both are
 * held to `src/shared/src/wiki-server-execution.fixture.json` (`lib/wikiRuns.test.ts` here,
 * `WikiServerExecutionCopyParityTests` there), which also looks every constant below up by its declaration.
 */

export const WIKI_RUNS = enT('wiki.runsTitle');

/** What each kind of run is called (contract `jobs.kinds`). */
export const WIKI_RUN_KINDS: Record<WikiJobKind, string> = {
  verify: enT('wiki.runKindVerify'),
  articles: enT('wiki.runKindArticles'),
  import: enT('wiki.runKindImport'),
  plan_draft: enT('wiki.runKindPlanDraft'),
  plan_revise: enT('wiki.runKindPlanRevise'),
  docs_build: enT('wiki.runKindDocsBuild'),
  maintain: enT('wiki.runKindMaintain'),
  smoke: enT('wiki.runKindSmoke'),
  docs_follow: enT('wiki.runKindDocsFollow'),
};

export function wikiRunKindLabel(kind: WikiJobKind, t: WikiT = activeT()): string {
  switch (kind) {
    case 'verify': return t('wiki.runKindVerify');
    case 'articles': return t('wiki.runKindArticles');
    case 'import': return t('wiki.runKindImport');
    case 'plan_draft': return t('wiki.runKindPlanDraft');
    case 'plan_revise': return t('wiki.runKindPlanRevise');
    case 'docs_build': return t('wiki.runKindDocsBuild');
    case 'maintain': return t('wiki.runKindMaintain');
    case 'smoke': return t('wiki.runKindSmoke');
    case 'docs_follow': return t('wiki.runKindDocsFollow');
    default: return kind;
  }
}

export const WIKI_RUN_QUEUED = enT('wiki.runQueued');
export const WIKI_RUN_RUNNING = enT('wiki.runRunning');
export const WIKI_RUN_WAITING_RUNNER = enT('wiki.runWaitingRunner');
export const WIKI_RUN_WAITING_MODEL = enT('wiki.runWaitingModel');
export const WIKI_RUN_DONE = enT('wiki.runDone');
export const WIKI_RUN_FAILED = enT('wiki.runFailed');
export const WIKI_RUN_CANCELLED = enT('wiki.runCancelled');
export const WIKI_RUN_NEXT_IN_LINE = enT('wiki.runNextInLine');
export const WIKI_RUN_STARTING = enT('wiki.runStarting');
export const WIKI_RUN_NO_RESULT = enT('wiki.runNoResult');
export const wikiRunsAhead = (count: number, t: WikiT = activeT()): string => t('wiki.runsAhead', { count });
export const wikiWaited = (duration: string, t: WikiT = activeT()): string => t('wiki.runWaited', { duration });
export const wikiRetryingIn = (duration: string, t: WikiT = activeT()): string => t('wiki.runRetryingIn', { duration });
export const wikiCallsEnded = (ended: number, total: number, t: WikiT = activeT()): string =>
  t('wiki.runCallsEnded', { ended: String(ended), total: String(total) });
export const wikiNextCall = (ahead: number, duration: string, t: WikiT = activeT()): string =>
  ahead === 0
    ? t('wiki.runNextCallFirst', { duration })
    : t('wiki.runNextCallAhead', { ahead: String(ahead), duration });
export const wikiCalls = (count: number, t: WikiT = activeT()): string =>
  t('wiki.runCalls', { count, formatted: wikiCount(count) });
export const wikiTokens = (count: number, t: WikiT = activeT()): string =>
  t('wiki.runTokens', { count: wikiCount(count) });
export const wikiTook = (duration: string, t: WikiT = activeT()): string => t('wiki.runTook', { duration });
export const wikiStarted = (ago: string, t: WikiT = activeT()): string => t('wiki.runStartedAgo', { ago });

/** The call log's columns, and the words of a call's state. `Calls` names the log itself (iOS heads its run page's section with it). */
export const WIKI_CALLS = enT('wiki.callsTitle');
export const WIKI_CALL = enT('wiki.callCol');
export const WIKI_CALL_STATE = enT('wiki.callStateCol');
export const WIKI_CALL_WAITED = enT('wiki.callWaitedCol');
export const WIKI_CALL_RAN = enT('wiki.callRanCol');
export const WIKI_CALL_TOKENS = enT('wiki.callTokensCol');
export const WIKI_CALL_QUEUED = enT('wiki.runQueued');
export const WIKI_CALL_RUNNING = enT('wiki.runRunning');
export const WIKI_CALL_DONE = enT('wiki.runDone');
export const WIKI_CALL_FAILED = enT('wiki.runFailed');
export const WIKI_CALL_CANCELLED = enT('wiki.runCancelled');
export const WIKI_NO_VALUE = '—';
export const wikiCallAhead = (ahead: number, t: WikiT = activeT()): string =>
  ahead === 0 ? t('wiki.callAheadNext') : t('wiki.callAheadCount', { ahead: String(ahead) });
export const wikiRetries = (count: number, t: WikiT = activeT()): string => t('wiki.callRetries', { count });
export const wikiCallTokens = (input: number, output: number): string => `${wikiCount(input)} → ${wikiCount(output)}`;
export const wikiRan = (duration: string, t: WikiT = activeT()): string => t('wiki.callRan', { duration });
export const wikiRunFoot = (calls: number, input: number, output: number, t: WikiT = activeT()): string =>
  t('wiki.runFoot', { calls: wikiCalls(calls, t), input: wikiCount(input), output: wikiCount(output) });
export const WIKI_RUN_SO_FAR = enT('wiki.runSoFar');
export const wikiShowingLast = (shown: number, t: WikiT = activeT()): string =>
  t('wiki.runShowingLast', { shown: String(shown) });
export const WIKI_RUNS_NONE = enT('wiki.runsNone');

/** How a model's state reads on the Runs card's head, the settings page and Set up (mock 35 ③). */
export const WIKI_MODEL_STATE_WORDS: Record<WikiSystemModelReadState, string> = {
  up: enT('wiki.modelStateUp'),
  down: enT('wiki.modelStateDown'),
  auth_failed: enT('wiki.modelStateAuthFailed'),
  unconfigured: enT('wiki.modelStateUnconfigured'),
  worker_not_running: enT('wiki.modelStateWorkerNotRunning'),
};
export function wikiModelStateWord(state: WikiSystemModelReadState, t: WikiT = activeT()): string {
  switch (state) {
    case 'up': return t('wiki.modelStateUp');
    case 'down': return t('wiki.modelStateDown');
    case 'auth_failed': return t('wiki.modelStateAuthFailed');
    case 'unconfigured': return t('wiki.modelStateUnconfigured');
    case 'worker_not_running': return t('wiki.modelStateWorkerNotRunning');
  }
}
/** up: green; warn: amber — it comes back by itself; error: red — somebody has to act. */
export type WikiModelTone = 'up' | 'warn' | 'error';
export const wikiModelTone = (state: WikiSystemModelReadState): WikiModelTone =>
  state === 'up' ? 'up' : state === 'down' ? 'warn' : 'error';
export const WIKI_SYSTEM_MODEL = enT('wiki.systemModel');
/** `System model · qwen3.8-27b-fp8`, or the bare words while no model is named (unconfigured, or no worker yet). */
export const wikiSystemModelLabel = (model: string | null | undefined, t: WikiT = activeT()): string =>
  model ? `${t('wiki.systemModel')} · ${model}` : t('wiki.systemModel');

// ── durations ───────────────────────────────────────────────────────────────────────────────────

/** `41s`, `1m 12s`, `6m`, `1h 3m`, `2d 4h`: how long something took or has waited, to the second up to an hour. */
export function wikiDuration(seconds: number, t: WikiT = activeT()): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  if (s < 60) return t('wiki.durSeconds', { s: String(s) });
  if (s < 3600) {
    const m = Math.floor(s / 60);
    return s % 60 === 0 ? t('wiki.durMinutes', { m: String(m) }) : t('wiki.durMinutesSeconds', { m: String(m), s: String(s % 60) });
  }
  if (s < 86_400) {
    const h = Math.floor(s / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    return minutes === 0 ? t('wiki.durHours', { h: String(h) }) : t('wiki.durHoursMinutes', { h: String(h), m: String(minutes) });
  }
  const d = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3600);
  return hours === 0 ? t('wiki.durDays', { d: String(d) }) : t('wiki.durDaysHours', { d: String(d), h: String(hours) });
}

/** Seconds from `from` to `to` (an ISO time, or `now`), or null when either is not a time. */
function between(from: string | null | undefined, to: string | number | null | undefined): number | null {
  if (!from || to === null || to === undefined) return null;
  const start = Date.parse(from);
  const end = typeof to === 'number' ? to : Date.parse(to);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, (end - start) / 1000);
}

// ── a run ───────────────────────────────────────────────────────────────────────────────────────

/** A run's row on the Runs card: its kind, its state word and the sentence after it, and when. */
export interface WikiRunRow {
  kind: string;
  /** ok: a green dot; warn: amber, it waits; error: red, it broke; spin: a spinner, it runs; none: grey. */
  mark: 'ok' | 'warn' | 'error' | 'spin' | 'none';
  /** plain: the state in the text colour; warn: amber; error: red; muted: grey. */
  tone: 'plain' | 'warn' | 'error' | 'muted';
  state: string;
  /** What follows the state: ` · ` between its parts; empty when there is nothing to add. */
  text: string;
  when: string;
}

/** The run's row (mock 35 ④): state first, then how far it got or why it waits, then when. */
export function wikiRunRow(job: WikiJobView, now: number, t: WikiT = activeT()): WikiRunRow {
  const kind = wikiRunKindLabel(job.kind, t);
  const join = (parts: Array<string | null | false>) => parts.filter((part): part is string => !!part).join(' · ');
  switch (job.state) {
    case 'queued': {
      const retry = job.attempts > 0 && job.nextAttemptAt ? between(new Date(now).toISOString(), job.nextAttemptAt) : null;
      const place = retry !== null && retry > 0
        ? wikiRetryingIn(wikiDuration(retry, t), t)
        : job.ahead === null ? null : job.ahead === 0 ? t('wiki.runNextInLine') : wikiRunsAhead(job.ahead, t);
      return {
        kind, mark: 'warn', tone: 'warn', state: t('wiki.runQueued'),
        text: join([place, wikiWaited(wikiDuration(between(job.createdAt, now) ?? 0, t), t)]),
        when: wikiAgo(job.createdAt, now, t),
      };
    }
    case 'running': {
      const progress = job.progress && job.progress.done !== null && job.progress.total !== null
        ? (job.progress.step
          ? t('wiki.runProgressStep', { step: job.progress.step, done: String(job.progress.done), total: String(job.progress.total) })
          : t('wiki.runProgressCount', { done: String(job.progress.done), total: String(job.progress.total) }))
        : job.calls.total > 0
          ? wikiCallsEnded(job.calls.succeeded + job.calls.failed + job.calls.cancelled, job.calls.total, t)
          : t('wiki.runStarting');
      const next = job.nextCall ? wikiNextCall(job.nextCall.ahead, wikiDuration(between(job.nextCall.enqueuedAt, now) ?? 0, t), t) : null;
      return {
        kind, mark: 'spin', tone: 'plain', state: t('wiki.runRunning'), text: join([progress, next]),
        when: wikiStarted(wikiAgo(job.startedAt ?? job.createdAt, now, t), t),
      };
    }
    case 'waiting':
      return {
        kind, mark: 'warn', tone: 'warn',
        state: job.waitingFor === 'model' ? t('wiki.runWaitingModel') : t('wiki.runWaitingRunner'),
        text: wikiDuration(between(job.updatedAt, now) ?? 0, t),
        when: wikiStarted(wikiAgo(job.startedAt ?? job.createdAt, now, t), t),
      };
    case 'succeeded': {
      const tokens = job.calls.inputTokens + job.calls.outputTokens;
      const took = between(job.startedAt ?? job.createdAt, job.endedAt);
      return {
        kind, mark: 'ok', tone: 'plain', state: t('wiki.runDone'),
        text: join([wikiCalls(job.calls.total, t), tokens > 0 && wikiTokens(tokens, t), took !== null && wikiTook(wikiDuration(took, t), t)]),
        when: wikiAgo(job.endedAt ?? job.updatedAt, now, t),
      };
    }
    case 'failed':
      return {
        kind, mark: 'error', tone: 'error', state: t('wiki.runFailed'),
        text: join([firstLine(job.error) ?? t('wiki.runNoResult'), job.calls.total > 0 && wikiCalls(job.calls.total, t)]),
        when: wikiAgo(job.endedAt ?? job.updatedAt, now, t),
      };
    case 'cancelled':
    default:
      return { kind, mark: 'none', tone: 'muted', state: t('wiki.runCancelled'), text: '', when: wikiAgo(job.endedAt ?? job.updatedAt, now, t) };
  }
}

export const WIKI_RUN_TIER_WORDS: Record<WikiRepoTier, string> = {
  git: enT('wiki.runTierGit'),
  folder: enT('wiki.runTierFolder'),
  sessions: enT('wiki.runTierSessions'),
  wrong_repository: enT('wiki.runTierSessions'),
};

export interface WikiRunTier {
  tier: string;
  tone: 'plain' | 'muted' | 'warn' | 'error';
  reason: string | null;
}

export function wikiRunTier(job: Pick<WikiJobView, 'repo'>, t: WikiT = activeT()): WikiRunTier | null {
  const repo = job.repo;
  if (!repo) return null;
  const tier = repo.tier === 'git' ? t('wiki.runTierGit') : repo.tier === 'folder' ? t('wiki.runTierFolder') : repo.tier === 'sessions' || repo.tier === 'wrong_repository' ? t('wiki.runTierSessions') : '';
  if (!tier) return null;
  if (repo.tier === 'git') return { tier, tone: 'plain', reason: null };
  if (repo.tier === 'folder') return { tier, tone: 'muted', reason: null };
  const red = repo.tier === 'wrong_repository' || wikiRepoReasonNeedsAttention(repo.reason);
  return { tier, tone: red ? 'error' : 'warn', reason: repo.detail ?? null };
}

/** The line under a run's call log: its calls and their tokens, `so far` while it is not over, and how many are listed. */
export function wikiRunFootText(job: WikiJobView, t: WikiT = activeT()): string {
  const over = job.state === 'succeeded' || job.state === 'failed' || job.state === 'cancelled';
  let text = wikiRunFoot(job.calls.total, job.calls.inputTokens, job.calls.outputTokens, t);
  if (!over) text = `${text} ${t('wiki.runSoFar')}`;
  // The read lists a run's newest calls (contract `jobs.read.limits.callsPerJob`): say so when it left some out.
  if (job.requests.length > 0 && job.requests.length < job.calls.total) text = `${text} · ${wikiShowingLast(job.requests.length, t)}`;
  return text;
}

// ── a call ──────────────────────────────────────────────────────────────────────────────────────

/** One row of a run's call log: what it was, where it stands, how long it waited and ran, what it spent, how it failed. */
export interface WikiCallRow {
  /** `verify · 3f2a9c1e`: the step and the unit, a uuid cut to its last eight. */
  call: string;
  state: string;
  /** `1 retry`, beside the state, when the call was tried again. */
  retries: string | null;
  /** ok: green; warn: amber; error: red; run: blue; muted: grey. */
  tone: 'ok' | 'warn' | 'error' | 'run' | 'muted';
  waited: string;
  ran: string;
  tokens: string;
  /** The phone's second line: `waited 1s · ran 14s · 1,204 → 296 tokens`. */
  line: string;
  /** Why it failed, or why it waits again, in the queue's words; null when nothing went wrong. */
  error: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * A unit as the log names it: a uuid cut to its last eight characters, anything else as the pipeline wrote it. The
 * end, not the start: op ids are time-ordered (v7), so every id made the same minute shares its first eight.
 */
export const wikiCallUnit = (unit: string): string => (UUID.test(unit) ? unit.slice(-8) : unit);

export function wikiCallRow(call: WikiJobCallView, now: number, t: WikiT = activeT()): WikiCallRow {
  const waitedFor = call.state === 'queued' ? between(call.enqueuedAt, now) : between(call.enqueuedAt, call.startedAt);
  const ranFor = call.state === 'running' ? between(call.startedAt, now) : call.startedAt && call.endedAt ? between(call.startedAt, call.endedAt) : null;
  const waited = waitedFor === null ? WIKI_NO_VALUE : wikiDuration(waitedFor, t);
  const ran = call.state === 'queued' || ranFor === null ? WIKI_NO_VALUE : wikiDuration(ranFor, t);
  const tokens = call.inputTokens !== null && call.outputTokens !== null ? wikiCallTokens(call.inputTokens, call.outputTokens) : WIKI_NO_VALUE;
  const [state, tone] = ((): [string, WikiCallRow['tone']] => {
    switch (call.state) {
      case 'queued':
        return [call.ahead === null ? t('wiki.runQueued') : wikiCallAhead(call.ahead, t), 'warn'];
      case 'running':
        return [t('wiki.runRunning'), 'run'];
      case 'succeeded':
        return [t('wiki.runDone'), 'ok'];
      case 'failed':
        return [t('wiki.runFailed'), 'error'];
      case 'cancelled':
      default:
        return [t('wiki.runCancelled'), 'muted'];
    }
  })();
  const line = [
    waited !== WIKI_NO_VALUE ? wikiWaited(waited, t) : null,
    ran !== WIKI_NO_VALUE ? wikiRan(ran, t) : null,
    tokens !== WIKI_NO_VALUE ? t('wiki.callTokensLine', { tokens }) : null,
  ].filter((part): part is string => !!part).join(' · ');
  return {
    call: `${call.step} · ${wikiCallUnit(call.unit)}`,
    state,
    retries: call.attempts > 0 ? wikiRetries(call.attempts, t) : null,
    tone,
    waited,
    ran,
    tokens,
    line,
    error: call.state === 'succeeded' || call.state === 'cancelled' ? null : firstLine(call.error),
  };
}

/** A failure's first line: what a row has room for. */
function firstLine(text: string | null | undefined): string | null {
  const line = (text ?? '').split('\n')[0]?.trim() ?? '';
  return line === '' ? null : line;
}

/** Activity with one run's call log open: where View run goes for a run the server's job made (it has no session). */
export const wikiActivityRunPath = (spaceSlug: string, jobId: string): string =>
  `${wikiActivityPath(spaceSlug)}?run=${encodeURIComponent(jobId)}`;
