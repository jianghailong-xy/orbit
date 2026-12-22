import { wikiRepoReasonNeedsAttention, type WikiMaintenanceHealth, type WikiSpaceHealth } from '@orbit/shared';
import { currentTranslator, englishTranslator, type Translator } from './localeState';
import { wikiCount } from './wikiArticles';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;

/**
 * The maintenance part of the Wiki home's status line (criterion 5, mocks 11 ② and 12 ④): where the
 * space's maintenance run stands, in one of its looks — off, maintained, maintaining now, behind, failing
 * (contracts/wiki.contract.json `maintenance.health`). The server decides the look; this says it.
 *
 * ONE SENTENCE ON BOTH CLIENTS. OrbitKit's `WikiHealthLogic` builds the same parts from the same read, and
 * both are held to `src/shared/src/wiki-health.fixture.json` (`lib/wikiHealth.test.ts` here,
 * `WikiHealthCopyParityTests` there), which also looks every constant below up by its declaration.
 */

export const WIKI_MAINTENANCE_OFF = enT('wiki.maintenanceOff');
export const WIKI_MAINTENANCE_SET_UP = enT('wiki.maintenanceSetUp');
export const WIKI_MAINTENANCE_ON = enT('wiki.maintenanceOn');
export const WIKI_MAINTENANCE_BEHIND = enT('wiki.maintenanceBehind');
export const WIKI_DAILY_LIMIT_REACHED = enT('wiki.dailyLimitReached');
export const WIKI_REVIEW_QUEUE_FULL = enT('wiki.reviewQueueFull');
export const wikiMaintained = (ago: string, t: WikiT = activeT()): string => t('wiki.maintained', { ago });
export const wikiMaintainingNow = (ago: string, t: WikiT = activeT()): string => t('wiki.maintainingNow', { ago });
export const wikiToCatchUp = (count: number, t: WikiT = activeT()): string =>
  t('wiki.toCatchUp', { count: wikiCount(count) });
export const wikiBehindBy = (count: number, lag: string, t: WikiT = activeT()): string =>
  t('wiki.behindBy', { count: wikiCount(count), lag });
export const wikiLastRun = (ago: string, t: WikiT = activeT()): string => t('wiki.lastRun', { ago });
export const wikiLastSuccess = (ago: string, t: WikiT = activeT()): string => t('wiki.lastSuccess', { ago });
export const wikiMaintenanceFailed = (count: number, t: WikiT = activeT()): string =>
  t('wiki.maintenanceFailed', { count });

export const WIKI_REASON_WORKER = enT('wiki.reasonWorker');
export const WIKI_REASON_UNCONFIGURED = enT('wiki.reasonUnconfigured');
export const WIKI_REASON_KEY_REFUSED = enT('wiki.reasonKeyRefused');
export const WIKI_REASON_UNREACHABLE = enT('wiki.reasonUnreachable');
export const WIKI_REASON_RUNNER_OFFLINE = enT('wiki.reasonRunnerOffline');
export const WIKI_REASON_RUNNER_UPGRADE = enT('wiki.reasonRunnerUpgrade');

export const WIKI_REPO_FOLDER = enT('wiki.repoFolder');
export const WIKI_REPO_FOLDER_SHORT = enT('wiki.repoFolderShort');
export const WIKI_REPO_PAUSED = enT('wiki.repoPaused');
export const WIKI_REPO_WRONG_SHORT = enT('wiki.repoWrongShort');
export const WIKI_REPO_FIX = enT('wiki.repoFix');
export const WIKI_REPO_COMMIT_ANCHORS = enT('wiki.repoCommitAnchors');
export const wikiRepoPaused = (detail: string, t: WikiT = activeT()): string => t('wiki.repoPausedDetail', { detail });
export const wikiRepoFolderHint = (detail: string | null | undefined, t: WikiT = activeT()): string =>
  detail ? t('wiki.repoFolderHintDetail', { detail }) : t('wiki.repoFolderHint');

/** One part of the line: its words, how it is coloured and marked, and where it leads when it is a link. */
export interface WikiStatusPart {
  text: string;
  /** muted: grey; warn: amber, a run that waits; error: red, a run that broke (the session list's dots). */
  tone: 'plain' | 'muted' | 'warn' | 'error';
  /** check: a green ✓ after it; dot: a coloured dot before it; spin: a spinner before it. */
  mark: 'none' | 'check' | 'dot' | 'spin';
  /** settings: the space's Wiki settings; run: the run that ended last — its session, or its row on Activity. */
  link: 'none' | 'settings' | 'run';
  strong: boolean;
  /** What a pointer resting on it is told (the folder tier's cost); absent when there is nothing more to say. */
  hint?: string;
}

const part = (text: string, shape: Partial<Omit<WikiStatusPart, 'text'>> = {}): WikiStatusPart => ({
  text,
  tone: 'plain',
  mark: 'none',
  link: 'none',
  strong: false,
  ...shape,
});

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "just now", "4m ago", "2h ago", "1d ago", "3w ago": when a run did something, as the line says it. */
export function wikiAgo(iso: string, now: number, t: WikiT = activeT()): string {
  const diff = now - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < MINUTE) return t('wiki.agoJustNow');
  if (diff < HOUR) return t('wiki.agoMinutes', { n: String(Math.floor(diff / MINUTE)) });
  if (diff < DAY) return t('wiki.agoHours', { n: String(Math.floor(diff / HOUR)) });
  if (diff < 7 * DAY) return t('wiki.agoDays', { n: String(Math.floor(diff / DAY)) });
  return t('wiki.agoWeeks', { n: String(Math.floor(diff / (7 * DAY))) });
}

/**
 * How old the oldest fact waiting is: hours up to three days — the line turns amber past 24 of them, so
 * "26h" reads against that — and days after that.
 */
export function wikiLag(seconds: number, t: WikiT = activeT()): string {
  const ms = Math.max(0, seconds) * 1000;
  if (ms < HOUR) return t('wiki.lagMinutes', { n: String(Math.floor(ms / MINUTE)) });
  if (ms < 3 * DAY) return t('wiki.lagHours', { n: String(Math.floor(ms / HOUR)) });
  return t('wiki.lagDays', { n: String(Math.floor(ms / DAY)) });
}

/** The maintenance part of the line, in the space's look (contract `maintenance.health.look`). */
export function wikiMaintenanceParts(health: WikiMaintenanceHealth, now: number, t: WikiT = activeT()): WikiStatusPart[] {
  const catchUp = part(wikiToCatchUp(health.backlog, t));
  switch (health.look) {
    case 'off':
      return [part(t('wiki.maintenanceOff'), { tone: 'muted' }), part(t('wiki.maintenanceSetUp'), { link: 'settings' })];
    case 'running':
      return [
        part(wikiMaintainingNow(wikiAgo(health.running?.startedAt ?? '', now, t), t), { mark: 'spin' }),
        catchUp,
      ];
    case 'behind': {
      const parts = [
        part(t('wiki.maintenanceBehind'), { tone: 'warn', mark: 'dot', strong: true }),
        part(wikiBehindBy(health.backlog, wikiLag(health.lagSeconds, t), t), { tone: 'warn' }),
      ];
      if (health.lastRunAt) parts.push(part(wikiLastRun(wikiAgo(health.lastRunAt, now, t), t)));
      if (health.dailyLimitReached) parts.push(part(t('wiki.dailyLimitReached')));
      else if (health.held?.reason === 'review_queue_full') parts.push(part(t('wiki.reviewQueueFull')));
      return parts;
    }
    case 'failing': {
      const parts = [part(wikiMaintenanceFailed(health.consecutiveFailures, t), { tone: 'error', mark: 'dot', strong: true })];
      if (health.lastOkAt) parts.push(part(wikiLastSuccess(wikiAgo(health.lastOkAt, now, t), t)));
      parts.push(catchUp);
      if (health.lastRun?.sessionId || health.lastRun?.jobId) parts.push(part(t('wiki.viewRun'), { link: 'run' }));
      return parts;
    }
    case 'ok':
    default:
      return [
        health.lastOkAt ? part(wikiMaintained(wikiAgo(health.lastOkAt, now, t), t), { mark: 'check' }) : part(t('wiki.maintenanceOn')),
        catchUp,
      ];
  }
}

/**
 * The server's reason, when there is one to say (see `WIKI_REASON_*`); null while nothing holds, and for a read that
 * does not say the server executes the account's wiki.
 */
export function wikiServerReason(
  health: Pick<WikiSpaceHealth, 'executor' | 'systemModel' | 'repo' | 'maintenance'>,
  t: WikiT = activeT(),
): WikiStatusPart | null {
  if (!health.executor?.serverExecutes) return null;
  const reason = (text: string, tone: 'warn' | 'error') => part(text, { tone, mark: 'dot', strong: true });
  switch (health.systemModel?.state) {
    case 'worker_not_running':
      return reason(t('wiki.reasonWorker'), 'error');
    case 'unconfigured':
      return reason(t('wiki.reasonUnconfigured'), 'error');
    case 'auth_failed':
      return reason(t('wiki.reasonKeyRefused'), 'error');
    case 'down':
      return reason(t('wiki.reasonUnreachable'), 'warn');
    default:
      break;
  }
  // The runner matters to a space whose maintenance reads the repository, or that has a read of it waiting.
  const repo = health.repo;
  if (!repo || !(health.maintenance.enabled || repo.pending > 0)) return null;
  // The repository part says it already: the latest run read nothing for this very reason (`wikiRepoParts`).
  if (wikiRepoParts(health, false, t).length > 0 && repo.reason === repo.look) return null;
  if (repo.look === 'runner_offline') return reason(t('wiki.reasonRunnerOffline'), 'warn');
  if (repo.look === 'runner_upgrade') return reason(t('wiki.reasonRunnerUpgrade'), 'warn');
  return null;
}

/**
 * The repository's part of the line (see `WIKI_REPO_FOLDER`): its words first, and on a wide screen `Fix in Settings`
 * after them when somebody has to act. Nothing while maintenance is off, on git, and from a read that names no tier.
 */
export function wikiRepoParts(
  health: Pick<WikiSpaceHealth, 'repo' | 'maintenance'>,
  narrow: boolean,
  t: WikiT = activeT(),
): WikiStatusPart[] {
  const repo = health.repo;
  if (!health.maintenance.enabled || !repo?.tier || repo.tier === 'git') return [];
  if (repo.tier === 'folder') {
    return narrow
      ? [part(t('wiki.repoFolderShort'), { tone: 'muted', link: 'settings' })]
      : [part(t('wiki.repoFolder'), { tone: 'muted', link: 'settings', hint: wikiRepoFolderHint(repo.detail, t) })];
  }
  const wrong = repo.tier === 'wrong_repository';
  const tone = wrong || wikiRepoReasonNeedsAttention(repo.reason) ? 'error' : 'warn';
  const said = narrow
    ? (wrong ? t('wiki.repoWrongShort') : t('wiki.repoPaused'))
    : wrong ? (repo.detail || t('wiki.repoWrongShort')) : repo.detail ? wikiRepoPaused(repo.detail, t) : t('wiki.repoPaused');
  const words = part(said, { tone, mark: 'dot', strong: true });
  return narrow ? [words] : [words, part(t('wiki.repoFix'), { link: 'settings' })];
}

/**
 * The status line's whole maintenance part: the look's parts, then the server's reason and the repository's words
 * before their links, and `Fix in Settings` last. `narrow` is a phone's line, which says the repository's short words.
 */
export function wikiStatusParts(health: WikiSpaceHealth, now: number, narrow = false, t: WikiT = activeT()): WikiStatusPart[] {
  const parts = wikiMaintenanceParts(health.maintenance, now, t);
  const reason = wikiServerReason(health, t);
  const repo = wikiRepoParts(health, narrow, t);
  const fixLabel = t('wiki.repoFix');
  const said = [...(reason ? [reason] : []), ...repo.filter((one) => one.link === 'none' || one.text !== fixLabel)];
  const fix = repo.filter((one) => one.text === fixLabel);
  const link = parts.findIndex((one) => one.link !== 'none');
  const placed = link < 0 ? [...parts, ...said] : [...parts.slice(0, link), ...said, ...parts.slice(link)];
  return [...placed, ...fix];
}

/** The parts as one line of text: `●` before a dot, `✓` after a check, ` · ` between. */
export function wikiStatusText(parts: readonly WikiStatusPart[]): string {
  return parts
    .map((one) => `${one.mark === 'dot' ? '● ' : ''}${one.text}${one.mark === 'check' ? ' ✓' : ''}`)
    .join(' · ');
}
