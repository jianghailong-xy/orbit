import type { WikiSpaceHealth } from '@orbit/shared';
import { currentTranslator, englishTranslator, type Translator } from './localeState';
import { wikiAgo } from './wikiHealth';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;

/**
 * The repository's part of the Settings maintenance card (docs/wiki-repo-tiers-design.md §7.3, mock 44 ⑤ right column,
 * contract `maintenance.run.card`): what the last run read, when it was checked, and the ways to set it right —
 * `Check again and run now`, `Change workspace…`, and on a folder that shared too few files with the last snapshot,
 * `Use this folder`. The same words on iOS (`WikiRepoCardLogic`) and Android (`WikiRepoCardLogic`), all three held to
 * `src/shared/src/wiki-repo-card.fixture.json`.
 */
export const WIKI_CHECK_AND_RUN = enT('wiki.checkAndRun');
export const WIKI_RUN_NOW = enT('wiki.runNow');
export const WIKI_CHANGE_WORKSPACE = enT('wiki.changeWorkspace');
export const WIKI_USE_FOLDER = enT('wiki.useFolder');
export const WIKI_DAILY_LIMIT_HIT = enT('wiki.dailyLimitHit');
export const WIKI_RUN_UNDER_WAY = enT('wiki.runUnderWay');
export const WIKI_LAST_RUN_FAILED = enT('wiki.lastRunFailed');
export const WIKI_LAST_RUN_FAILED_LINE = enT('wiki.lastRunFailedLine');
export const WIKI_USE_FOLDER_TITLE = enT('wiki.useFolderTitle');
export const WIKI_USE_FOLDER_NOTE = enT('wiki.useFolderNote');
export const WIKI_RUN_STARTED = enT('wiki.runStarted');
export const WIKI_RUN_REFUSED = enT('wiki.runRefused');
export const WIKI_PROBE_CHECKING = enT('wiki.probeChecking');
export const WIKI_PROBE_FAILED = enT('wiki.probeFailed');
export const WIKI_FOLDER_READING = enT('wiki.folderReading');

export type WikiRepoCardTone = 'muted' | 'warn' | 'error';

export interface WikiRepoCard {
  /** The tag beside the card's title. */
  tag: { text: string; tone: WikiRepoCardTone };
  /** What was read and when: `~/work/app was not found on MacBook · checked 2h ago`. */
  line: string;
  /** Check again and run now may be pressed; when it may not, `blocked` says why under it. */
  canRun: boolean;
  blocked: string | null;
  /** Use this folder is offered: the last read was refused for path_overlap. */
  useFolder: boolean;
}

/**
 * The card's repository part, or null when there is nothing to set right: maintenance on, and either the repository read
 * less than git (a tier other than git), or the last run failed.
 */
export function wikiRepoCard(
  health: Pick<WikiSpaceHealth, 'repo' | 'maintenance'>,
  now: number,
  t: WikiT = activeT(),
): WikiRepoCard | null {
  const { repo, maintenance } = health;
  if (!maintenance?.enabled) return null;
  const tier = repo?.tier ?? null;
  const failed = maintenance.lastRun?.outcome === 'failed';
  if ((tier === null || tier === 'git') && !failed) return null;
  const tag: WikiRepoCard['tag'] = tier === 'folder'
    ? { text: t('wiki.repoFolderShort'), tone: 'muted' }
    : tier === 'sessions'
      ? { text: t('wiki.repoPaused'), tone: repo?.reason === 'fetch_refused' ? 'error' : 'warn' }
      : tier === 'wrong_repository'
        ? { text: t('wiki.repoWrongShort'), tone: 'error' }
        : { text: t('wiki.lastRunFailed'), tone: 'error' };
  const said = tier === 'folder'
    ? t('wiki.folderReading')
    : tier === 'sessions' || tier === 'wrong_repository'
      ? (repo?.detail ?? tag.text)
      : t('wiki.lastRunFailedLine');
  const when = repo?.checkedAt ?? maintenance.lastRun?.endedAt ?? null;
  const line = when ? t('wiki.checkedAgo', { said, ago: wikiAgo(when, now, t) }) : said;
  const blocked = runBlocked(maintenance, t);
  return { tag, line, canRun: blocked === null, blocked, useFolder: repo?.reason === 'path_overlap' };
}

function runBlocked(
  maintenance: Pick<WikiSpaceHealth['maintenance'], 'running' | 'dailyLimitReached'>,
  t: WikiT = activeT(),
): string | null {
  return maintenance.running ? t('wiki.runUnderWay') : maintenance.dailyLimitReached ? t('wiki.dailyLimitHit') : null;
}

/**
 * `Run now` at the card's foot, for a space with nothing to set right: the owner asks for a run without waiting for the
 * next fact (the same `maintenance.run`, counted against the day). Null while maintenance is off, or while the
 * repository part is drawn and its `Check again and run now` is the button.
 */
export function wikiRunNow(
  health: Pick<WikiSpaceHealth, 'repo' | 'maintenance'>,
  now: number,
  t: WikiT = activeT(),
): Pick<WikiRepoCard, 'canRun' | 'blocked'> | null {
  if (!health.maintenance?.enabled || wikiRepoCard(health, now, t)) return null;
  const blocked = runBlocked(health.maintenance, t);
  return { canRun: blocked === null, blocked };
}

/**
 * `Run now` on the Wiki page's status row, beside where maintenance stands: offered whenever maintenance is on, whatever
 * the last run read, and off with its reason while a run is under way or the day is used up. Null while maintenance is off.
 */
export function wikiPageRunNow(
  health: Pick<WikiSpaceHealth, 'maintenance'>,
  t: WikiT = activeT(),
): Pick<WikiRepoCard, 'canRun' | 'blocked'> | null {
  // A wiki with nothing kept yet answers no maintenance at all (`maintenance: null`): nothing to run.
  if (!health.maintenance?.enabled) return null;
  const blocked = runBlocked(health.maintenance, t);
  return { canRun: blocked === null, blocked };
}
