import {
  CONDITION_STILL_WAITING_KIND,
  CONDITION_WAITING_KIND,
  SCHEDULE_COPY,
  SCHEDULE_WAITING_KINDS,
  t as englishT,
  type createTranslator,
  type Decider,
  type OwnerCardTranslation,
  type OwnerRequestChangeSpec,
} from '@orbit/shared';
import { CONDITION_COPY } from './conditions';
import { useEffect, useSyncExternalStore } from 'react';
import { sameResourceId } from './watches';
import { routeId } from './idCodec';
import { DECIDED_BY_READER, type DecidedBy } from './teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Owner requests: what a session has asked the account owner to do (apiserver `owner-requests`).
 * The rules with no component in them: what a request says about itself, and the one thing the
 * server does not hold — a reminder for later.
 */

export type OwnerRequestKind =
  | 'DECISION' | 'SECRET' | 'MANUAL_STEP' | 'CONFIRM' | 'WIKI_CREATE'
  // A change to a project's sealed landing policy, proposed by its coordinator (agent-first-landing.md §9.3).
  | 'LANDING_POLICY_CHANGE'
  // A change to the owner's own Settings, proposed by a session (docs/settings-from-conversation-design.md §5.1).
  | 'SETTINGS_CHANGE'
  // A session asking the owner to reopen a DONE or CANCELLED project (docs/project-reopen-request-design.md).
  | 'PROJECT_REOPEN'
  // An agent on the Orbit Cloud runner asking the owner to sign in to a site in its browser (browser_request_sign_in).
  | 'BROWSER_SIGN_IN'
  // An agent proposing one setting of a runner, which the owner applies with one press (docs/design/owner-request-change.md).
  | 'CHANGE'
  // A runner paused an unattended git write because git has no name or email for the repository (filed by the server).
  | 'GIT_IDENTITY'
  // A session asking the owner to make one sandbox preview public for a bounded lifetime.
  | 'PUBLIC_PREVIEW'
  // A scheduled task's items, which no session can file (apiserver schedules/schedule-attention.ts).
  | 'SCHEDULE_FAILED' | 'SCHEDULE_HELD' | 'SCHEDULE_APPROVAL' | 'SCHEDULE_WIDEN'
  // A condition's items (apiserver conditions/condition-attention.ts): it cannot be read, or a task's condition has
  // not held in 30 days.
  | 'CONDITION_UNKNOWN' | 'CONDITION_STILL_WAITING';
/** The kinds a session files, answered on the request's own doors. */
export type AgentRequestKind = Exclude<OwnerRequestKind, `SCHEDULE_${string}` | `CONDITION_${string}`>;
export type OwnerRequestState = 'PENDING' | 'DONE' | 'DECLINED' | 'EXPIRED' | 'WITHDRAWN';
export type OwnerRequestListFilter = 'open' | 'done' | 'declined' | 'all';

export interface OwnerRequestOption {
  label: string;
  description?: string;
}

export interface OwnerRequestStep {
  text: string;
  command?: string;
  link?: string;
}

export interface OwnerRequestSecretSpec {
  name: string;
  runnerId: string;
  envVar?: string;
  filePath?: string;
}

/** One key of a SECRET request: its label and where it goes. A request asking for several lists them in `secretSpecs`. */
export interface OwnerRequestSecretKey {
  name: string;
  envVar?: string;
  filePath?: string;
}

export type OwnerRequestSecretGrantState = 'PENDING_DELIVERY' | 'ACTIVE' | 'REMOVING' | 'REMOVED';

/** The request's latest secret grant: where the key it delivered stands. Never the value or anything derived from it. */
export interface OwnerRequestSecretGrant {
  state: OwnerRequestSecretGrantState;
  endReason: string | null;
  exposure: 'ENV' | 'FILE';
  expiresAt: string;
  deliveredAt: string | null;
  removedAt: string | null;
  removalNote: string | null;
  runnerOnline: boolean;
  runnerLastSeenAt: string | null;
  /** How many keys the owner entered: one grant per key, moving together. Absent from an older server. */
  keyCount?: number;
  /** A multi-key request whose delivery failed: the env var or path of the key that did not reach the runner. */
  failedKey?: string | null;
}

/** A saved account secret, by label only: no route returns a value. */
export interface AccountSecret {
  id: string;
  label: string;
  createdAt: string;
  updatedAt: string;
}

export interface OwnerRequest {
  id: string;
  /** In a team, whose answer it waits for, and the member whose conversation asks. */
  decider?: Decider;
  requestedById?: string | null;
  kind: OwnerRequestKind;
  state: OwnerRequestState;
  title: string;
  why: string;
  blocksTaskIds: string[];
  ifUnanswered: string | null;
  options: OwnerRequestOption[] | null;
  recommendedOption: number | null;
  steps: OwnerRequestStep[] | null;
  secretSpec: OwnerRequestSecretSpec | null;
  /** SECRET: every key the request asks for, the first being `secretSpec`. More than one draws the multi-key card. */
  secretSpecs?: OwnerRequestSecretKey[] | null;
  /** SECRET: what ends the key (design §6.1) — its task, or, for a session with no task, the session. */
  secretScope?: 'TASK' | 'SESSION';
  secretGrant: OwnerRequestSecretGrant | null;
  /** CHANGE: the runner setting asked for, and its value when it was asked (the server reads `before`). */
  changeSpec?: OwnerRequestChangeSpec | null;
  verifyHint: string | null;
  /** WIKI_CREATE: the repository the wiki is asked for, and the asking session's workspace it would read it from. */
  repoUrlNorm?: string | null;
  workspaceId?: string | null;
  /** BROWSER_SIGN_IN: the site to sign in to, the Orbit Cloud runner whose browser it is, and the asking session's title. */
  browserSite?: string | null;
  browserRunnerId?: string | null;
  askedBySessionTitle?: string | null;
  /** SCHEDULE_*: the schedule, run, approval card and change request the item is about. */
  scheduleId?: string | null;
  scheduleRunId?: string | null;
  approvalId?: string | null;
  scheduleChangeRequestId?: string | null;
  /** CONDITION_*: the condition the item is about, which names its schedule or task. */
  conditionId?: string | null;
  /** SETTINGS_CHANGE: `{ changes: [{ key, from, to, tier }] }`, which the card draws (lib/settingsChange). */
  payload?: unknown;
  expiresAt: string | null;
  askedBySessionId: string;
  projectId: string | null;
  resolvedAt: string | null;
  resolvedByUserId: string | null;
  resolvedBySessionId: string | null;
  resolutionNote: string | null;
  /** DECISION: the option and text; WIKI_CREATE once DONE: the wiki made. */
  /** GIT_IDENTITY once DONE: `name` and `email`, the git identity saved to the repository. */
  answer: { option?: number; text?: string; spaceId?: string; name?: string; email?: string; applied?: number; actualBefore?: number } | null;
  /** The client that ended it, from `X-Orbit-Client`. Not served yet: without it the summary names no device. */
  resolvedClient?: string | null;
  /** The agent-written fields in the owner's language (Settings › Translation); null or absent until translated. */
  translation?: OwnerCardTranslation | null;
  createdAt: string;
}

/** The keys of a SECRET request that asks for several; null for a single-key one, which keeps its own card. */
export function multiSecretKeys(request: Pick<OwnerRequest, 'kind' | 'secretSpecs'>): OwnerRequestSecretKey[] | null {
  return request.kind === 'SECRET' && request.secretSpecs && request.secretSpecs.length > 1 ? request.secretSpecs : null;
}

export const WAITING_ON_YOU = englishT('sessions.ownerRequestWaitingOnYou');

/** The tag beside a card's title, in the UI language of `t` (English when omitted). */
export function kindTags(t: TranslateFn = englishT): Readonly<Record<OwnerRequestKind, string>> {
  return {
    DECISION: t('sessions.ownerRequestTagDecision'),
    SECRET: t('sessions.ownerRequestTagSecret'),
    MANUAL_STEP: t('sessions.ownerRequestTagSteps'),
    CONFIRM: t('sessions.ownerRequestTagConfirm'),
    WIKI_CREATE: t('sessions.ownerRequestTagWiki'),
    LANDING_POLICY_CHANGE: t('sessions.ownerRequestTagLandingPolicy'),
    SETTINGS_CHANGE: t('sessions.ownerRequestTagSettings'),
    PROJECT_REOPEN: t('sessions.ownerRequestTagReopen'),
    BROWSER_SIGN_IN: t('sessions.ownerRequestTagSignIn'),
    CHANGE: t('sessions.ownerRequestTagSetting'),
    GIT_IDENTITY: t('sessions.ownerRequestTagGit'),
    PUBLIC_PREVIEW: t('sessions.ownerRequestTagPublicPreview'),
    SCHEDULE_FAILED: t(SCHEDULE_COPY.waiting.kinds.schedule),
    SCHEDULE_HELD: t(SCHEDULE_COPY.waiting.kinds.schedule),
    SCHEDULE_APPROVAL: t(SCHEDULE_COPY.waiting.kinds.run),
    SCHEDULE_WIDEN: t(SCHEDULE_COPY.waiting.kinds.schedule),
    CONDITION_UNKNOWN: t(CONDITION_COPY.waitingKind),
    CONDITION_STILL_WAITING: t(CONDITION_COPY.waitingKind),
  };
}

export const KIND_TAGS = kindTags();

/**
 * The BROWSER_SIGN_IN card's words (Orbit Cloud browser board). I'm signed in answers the card from the card itself or
 * from the browser tab's banner: a command-line login ends on a page that says to close the window, and the owner comes
 * back to the card.
 */
export function browserSignInCopy(t: TranslateFn = englishT) {
  return {
    eyebrow: t('sessions.ownerRequestSignInEyebrow'),
    fromSession: (title: string) => t('sessions.ownerRequestSignInFrom', { title }),
    note: t('sessions.ownerRequestSignInNote'),
    openBrowser: t('sessions.ownerRequestOpenBrowser'),
    imSignedIn: t('sessions.ownerRequestImSignedIn'),
    notNow: t('sessions.ownerRequestNotNow'),
    signedIn: (site: string) => t('sessions.ownerRequestSignedInTo', { site }),
    action: t('sessions.ownerRequestSignIn'),
  };
}

/** In English: its `notNow` is also the reason a press of Not now sends the agent, whatever language the card is in. */
export const BROWSER_SIGN_IN_COPY = browserSignInCopy();

/** The CHANGE card's words; OrbitKit's and Android's cards say the same ones. */
export function changeCopy(t: TranslateFn = englishT) {
  return {
    tag: t('sessions.ownerRequestTagSetting'),
    primary: t('sessions.ownerRequestApply'),
    setting: (runner: string) => t('sessions.ownerRequestChangeSetting', { runner }),
    runningNow: (n: number) => t('sessions.ownerRequestChangeRunning', { count: String(n) }),
    wasWhenAsked: (before: number) => t('sessions.ownerRequestChangeWas', { before: String(before) }),
    lowering: (n: number) => t('sessions.ownerRequestChangeLowering', { count: String(n) }),
    raising: (n: number) => t('sessions.ownerRequestChangeRaising', { count: String(n) }),
    numberLabel: t('sessions.ownerRequestMaxConcurrent'),
    applied: (runner: string, from: number, to: number, requested: number) => {
      const said = { runner, from: String(from), to: String(to) };
      return to !== requested
        ? t('sessions.ownerRequestChangeAppliedOther', { ...said, requested: String(requested) })
        : t('sessions.ownerRequestChangeApplied', said);
    },
  };
}

export const CHANGE_COPY = changeCopy();

/**
 * The GIT_IDENTITY card's words in the UI language: `GIT_IDENTITY_COPY` (@orbit/shared) says the same ones in English,
 * and what the server refuses a value with stays there (`gitIdentityValueError`).
 */
export function gitIdentityCopy(t: TranslateFn = englishT) {
  return {
    primary: t('sessions.ownerRequestSaveAndContinue'),
    nameLabel: t('sessions.ownerRequestGitName'),
    emailLabel: t('sessions.ownerRequestGitEmail'),
    where: (runner: string, root: string) => t('sessions.ownerRequestGitWhere', { runner, root }),
    pausedCount: (count: number) => t('sessions.ownerRequestGitPaused', { count }),
    saved: (name: string, email: string) => t('sessions.ownerRequestGitSaved', { identity: `${name} <${email}>` }),
  };
}

/** The number typed on a CHANGE card: an integer of at least 1, or null. */
export function changeNumber(text: string): number | null {
  const n = /^\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

const DEVICES: Readonly<Record<string, string>> = {
  ios: 'iPhone',
  macos: 'Mac',
  android: 'Android',
};

/** The device a request was ended from, or null when the server did not say. */
export function deviceLabel(client: string | null | undefined, t: TranslateFn = englishT): string | null {
  if (client === 'web') return t('sessions.ownerRequestDeviceWeb');
  return client ? (DEVICES[client] ?? null) : null;
}

/** A pending request whose deadline has passed. The door refuses it; the sweep writes EXPIRED within a minute. */
export function pastDeadline(request: Pick<OwnerRequest, 'expiresAt'>, now: number): boolean {
  return request.expiresAt !== null && Date.parse(request.expiresAt) <= now;
}

/** A span on the card's header, rounded as `formatSpan` (lib/watches) rounds it: "12m", "3h 20m", "2d 4h". */
function spanText(ms: number, t: TranslateFn): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  if (seconds < 60) return t('sessions.ownerRequestSpanSeconds', { count: String(Math.max(1, seconds)) });
  if (seconds < 3600) return t('sessions.ownerRequestSpanMinutes', { count: String(Math.floor(seconds / 60)) });
  if (seconds < 86_400) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours < 6 && minutes > 0
      ? t('sessions.ownerRequestSpanHoursMinutes', { hours: String(hours), minutes: String(minutes) })
      : t('sessions.ownerRequestSpanHours', { count: String(hours) });
  }
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  return days < 3 && hours > 0
    ? t('sessions.ownerRequestSpanDaysHours', { days: String(days), hours: String(hours) })
    : t('sessions.ownerRequestSpanDays', { count: String(days) });
}

/** The header's right half: "Asked 2m ago". */
export function askedText(request: Pick<OwnerRequest, 'createdAt'>, now: number, t: TranslateFn = englishT): string {
  const since = now - Date.parse(request.createdAt);
  const ago = Number.isNaN(since)
    ? t('common.unknown')
    : since < 10_000 ? t('sessions.ownerRequestJustNow') : t('sessions.ownerRequestAgo', { span: spanText(since, t) });
  return t('sessions.ownerRequestAsked', { ago });
}

/** The header's right half after "Asked …": how long is left, or nothing when there is no deadline. */
export function expiryText(request: Pick<OwnerRequest, 'expiresAt'>, now: number, t: TranslateFn = englishT): string | null {
  if (request.expiresAt === null) return null;
  const left = Date.parse(request.expiresAt) - now;
  return left <= 0 ? t('sessions.ownerRequestExpired') : t('sessions.ownerRequestExpiresIn', { span: spanText(left, t) });
}

/** A link the card may open: only a web page, because the address is an agent's words. */
export function openableLink(link: string): string | null {
  try {
    const { protocol } = new URL(link);
    return protocol === 'http:' || protocol === 'https:' ? link : null;
  } catch {
    return null;
  }
}

/**
 * The questions this session still has waiting on the owner that a Complete would end (`POST /sessions/:id/complete`
 * with `withdrawPendingQuestions`): every PENDING one it asked and not past its deadline, but a schedule's or a
 * condition's card, which the server leaves to its own flow. Without them, a Complete keeps the session in Completed.
 */
export function questionsCompleteEnds(
  requests: readonly OwnerRequest[],
  sessionId: string,
  now: number,
): OwnerRequest[] {
  return requests.filter((request) => sameResourceId(request.askedBySessionId, sessionId)
    && request.state === 'PENDING'
    && !pastDeadline(request, now)
    && !(SCHEDULE_WAITING_KINDS as readonly string[]).includes(request.kind)
    && request.kind !== CONDITION_WAITING_KIND
    && request.kind !== CONDITION_STILL_WAITING_KIND);
}

/** The confirmation Complete asks for when the session still has questions waiting on the owner. */
export function completeWithQuestionsCopy(t: TranslateFn = englishT) {
  return {
    title: (count: number) => t('sessions.ownerRequestCompleteTitle', { count }),
    description: (count: number) => t('sessions.ownerRequestCompleteDescription', { count }),
    confirm: t('sessions.ownerRequestCompleteConfirm'),
    cancel: t('sessions.ownerRequestCompleteCancel'),
  };
}

export const COMPLETE_WITH_QUESTIONS_COPY = completeWithQuestionsCopy();

/** Whether one of these pending requests holds this task up. */
export function isTaskHeld(requests: readonly Pick<OwnerRequest, 'blocksTaskIds'>[], taskId: string): boolean {
  return requests.some((request) => request.blocksTaskIds.some((id) => sameResourceId(id, taskId)));
}

/* ── Chat about this ───────────────────────────────────────────────────────────────────────────────
   A request talked about rather than answered: the next send is an ordinary turn to the session that
   asked, with the request named in front of the typed words. Nothing is resolved — the card stays, and
   its own buttons stay the ways out. OrbitKit's `OwnerRequests` and Android's say the same words. */

/** What the armed composer's bar says, ahead of the request's title. */
export const OWNER_REQUEST_CHAT_PREFIX = 'About your request: ';
/** What the empty composer asks for while armed. */
export const OWNER_REQUEST_CHAT_PLACEHOLDER = englishT('sessions.ownerRequestChatPlaceholder');

/** What rides in front of the owner's words: which request, and that it is still open. */
export function ownerRequestChatContext(request: Pick<OwnerRequest, 'id' | 'title'>): string {
  return `The owner pressed Chat about this on your request “${request.title}” (owner request ${request.id}). `
    + 'It is still open: not marked done and not declined. Their message:';
}

/* ── How a resolution turn reads ──────────────────────────────────────────────────────────────── */

const RESOLUTION_HEAD = /^Orbit owner request (\S+) \([A-Z_]+\) ended (DONE|DECLINED|EXPIRED|WITHDRAWN)[:.] /;
const RESOLUTION_MARK = 'This turn was queued by Orbit when the request ended, not typed by a person.';

const RESOLUTION_LABELS = {
  DONE: 'sessions.ownerRequestTurnDone',
  DECLINED: 'sessions.ownerRequestTurnDeclined',
  EXPIRED: 'sessions.ownerRequestTurnExpired',
  WITHDRAWN: 'sessions.ownerRequestTurnWithdrawn',
} as const;

/** The divider drawn for the turn Orbit starts when a request ends, or null for any other turn. */
export function resolutionTurnLabel(text: string, t: TranslateFn = englishT): string | null {
  if (!text.includes(RESOLUTION_MARK)) return null;
  const head = RESOLUTION_HEAD.exec(text);
  return head ? t(RESOLUTION_LABELS[head[2] as keyof typeof RESOLUTION_LABELS]) : null;
}

/**
 * The request a resolution turn tells its session about, or null for any other turn. Nobody typed it, so it never
 * waits in the reader's tray: the request's own card says where it stands (docs/mocks/owner-request-ended-turn, A).
 */
export function resolutionTurnRequestId(text: string): string | null {
  if (!text.includes(RESOLUTION_MARK)) return null;
  const id = RESOLUTION_HEAD.exec(text)?.[1];
  // The server writes the row's UUID into the turn; every id the web holds is the public one.
  return id ? routeId(id) : null;
}

/** Where the turn telling the agent a request ended stands, as the request's card says it. */
export type ResolutionTurnProgress =
  | { stage: 'queued'; sendNow?: () => void; sending?: boolean }
  | { stage: 'steered' }
  | { stage: 'read'; at?: string };

export function resolutionProgressCopy(t: TranslateFn = englishT) {
  return {
    queued: t('sessions.ownerRequestProgressQueued'),
    sendNow: t('sessions.ownerRequestProgressSendNow'),
    sendNowTip: t('sessions.ownerRequestProgressSendNowTip'),
    sending: t('sessions.ownerRequestProgressSending'),
    steered: t('sessions.ownerRequestProgressSteered'),
    read: t('sessions.ownerRequestProgressRead'),
  };
}

export const RESOLUTION_PROGRESS_COPY = resolutionProgressCopy();

/* ── Remind me later ──────────────────────────────────────────────────────────────────────────────
   The server has no snooze, so a reminder belongs to this browser: it folds the card here, and
   changes nothing about the request itself. */

const SNOOZE_KEY = 'orbit:owner-request-snoozes';
const HOUR = 3_600_000;

const SNOOZE_CHOICES = [
  { key: '1h', label: 'sessions.ownerRequestInOneHour', ms: HOUR },
  { key: '4h', label: 'sessions.ownerRequestInFourHours', ms: 4 * HOUR },
  { key: '1d', label: 'sessions.ownerRequestTomorrow', ms: 24 * HOUR },
] as const;

/** The choices that come back before the deadline: a reminder after it would remind nobody. */
export function snoozeChoices(request: Pick<OwnerRequest, 'expiresAt'>, now: number, t: TranslateFn = englishT) {
  const deadline = request.expiresAt === null ? Infinity : Date.parse(request.expiresAt);
  return SNOOZE_CHOICES.filter((choice) => now + choice.ms < deadline).map((choice) => ({ ...choice, label: t(choice.label) }));
}

const EMPTY: Record<string, number> = {};
let snoozes: Record<string, number> | null = null;
const listeners = new Set<() => void>();

function readSnoozes(): Record<string, number> {
  if (snoozes) return snoozes;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(SNOOZE_KEY) ?? '{}');
    snoozes = parsed && typeof parsed === 'object' ? (parsed as Record<string, number>) : EMPTY;
  } catch {
    snoozes = EMPTY;
  }
  return snoozes;
}

function writeSnoozes(next: Record<string, number>): void {
  snoozes = next;
  try {
    localStorage.setItem(SNOOZE_KEY, JSON.stringify(next));
  } catch {
    // A browser refusing storage still folds the card for as long as this page lives.
  }
  listeners.forEach((listener) => listener());
}

export function snoozeRequest(id: string, until: number): void {
  writeSnoozes({ ...readSnoozes(), [id]: until });
}

export function wakeRequest(id: string): void {
  const { [id]: _gone, ...rest } = readSnoozes();
  writeSnoozes(rest);
}

/** Tests start from an empty browser. */
export function resetSnoozesForTest(): void {
  snoozes = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every reminder this browser holds, and a redraw when the soonest one falls due. */
export function useSnoozes(): Readonly<Record<string, number>> {
  const current = useSyncExternalStore(subscribe, readSnoozes, readSnoozes);
  useEffect(() => {
    const now = Date.now();
    const due = Object.entries(current).filter(([, until]) => until > now).map(([, until]) => until);
    if (due.length === 0) return;
    const timer = setTimeout(() => writeSnoozes({ ...readSnoozes() }), Math.min(...due) - now);
    return () => clearTimeout(timer);
  }, [current]);
  return current;
}

/** Who ended it, as the last words of its line. */
export function endedBy(request: Pick<OwnerRequest, 'state' | 'resolvedByUserId'>, t: TranslateFn, decidedBy: DecidedBy = DECIDED_BY_READER): string | null {
  if (request.state === 'EXPIRED') return null;
  if (!request.resolvedByUserId) return t('sessions.ownerRequestBySession');
  const name = decidedBy(request.resolvedByUserId);
  return name ? t('sessions.ownerRequestByMember', { name }) : t('sessions.ownerRequestByYou');
}
