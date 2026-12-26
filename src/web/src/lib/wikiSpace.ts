/**
 * The spaces as a reader knows them (design §12.3.3–§12.3.4): what each is called, which one `/wiki`
 * opens when its URL names none, and how much waits on the owner across all of them.
 *
 * RULES OVER THE SPACES LIST (`GET /wiki/spaces`), not over a page, because OrbitKit draws the same
 * three and the two clients are held to one set of cases: `src/shared/src/wiki-space.fixture.json`,
 * which `wikiSpace.test.ts` reads here and OrbitKit's tests read there.
 */
import { currentTranslator, englishTranslator, type Translator } from './localeState';
import {
  wikiProposalsToReview,
  wikiSpaceWaiting,
  type WikiSpaceRow,
} from './wiki';
import { wikiCount } from './wikiArticles';
import { wikiDocumentCount } from './wikiDocs';

type WikiT = Translator['t'];
const enT: WikiT = englishTranslator.t;
const activeT = (): WikiT => currentTranslator().t;

// ── The name ────────────────────────────────────────────────────────────────────────────────────

type Named = Pick<WikiSpaceRow, 'id' | 'title' | 'repoUrlNorm'>;

/**
 * What each space is called, by id: the last segment of its repository (`github.com/jianghailong-xy/orbit`
 * is `orbit`), its title when it has no repository, and — when two spaces would be called the same —
 * the segments before it until the two differ (`jianghailong-xy/orbit`).
 */
export function wikiSpaceNames(spaces: readonly Named[]): Map<string, string> {
  const segments = new Map(spaces.map((space) => [space.id, (space.repoUrlNorm ?? '').split('/').filter(Boolean)]));
  const depth = new Map(spaces.map((space) => [space.id, 1]));
  const nameOf = (space: Named): string => {
    const parts = segments.get(space.id) ?? [];
    return parts.length === 0 ? space.title : parts.slice(-(depth.get(space.id) ?? 1)).join('/');
  };
  for (;;) {
    const named = new Map<string, Named[]>();
    for (const space of spaces) named.set(nameOf(space), [...(named.get(nameOf(space)) ?? []), space]);
    const longer = [...named.values()]
      .filter((same) => same.length > 1)
      .flat()
      .filter((space) => (depth.get(space.id) ?? 1) < (segments.get(space.id)?.length ?? 0));
    if (longer.length === 0) break;
    for (const space of longer) depth.set(space.id, (depth.get(space.id) ?? 1) + 1);
  }
  return new Map(spaces.map((space) => [space.id, nameOf(space)]));
}

// ── Which space `/wiki` opens ───────────────────────────────────────────────────────────────────

/**
 * The space `/wiki` opens: the one bound to the workspace the reader is in (`workspaceIds`), else the
 * one they last looked at, else the one with the most documents written — the first of the server's
 * list when that is a tie. `/wiki/:space` names its own and never asks.
 */
export function wikiDefaultSpace<T extends Pick<WikiSpaceRow, 'slug' | 'workspaceIds' | 'docs'>>(
  spaces: readonly T[],
  context: { workspaceId: string | null; lastSlug: string | null },
): T | null {
  const { workspaceId, lastSlug } = context;
  const bound = workspaceId ? spaces.find((space) => (space.workspaceIds ?? []).includes(workspaceId)) : undefined;
  if (bound) return bound;
  const last = lastSlug ? spaces.find((space) => space.slug === lastSlug) : undefined;
  if (last) return last;
  return spaces.reduce<T | null>(
    (most, space) => (most === null || (space.docs?.written ?? 0) > (most.docs?.written ?? 0) ? space : most),
    null,
  );
}

/** Where the reader's last look and the workspace they came from are kept. */
export const WIKI_LAST_SPACE_KEY = 'orbit:wiki:space';
export const WIKI_FROM_WORKSPACE_KEY = 'orbit:wiki:workspace';

/** The slug of the space the reader last looked at, kept in the browser. */
export function readWikiLastSpace(): string | null {
  try {
    return localStorage.getItem(WIKI_LAST_SPACE_KEY);
  } catch {
    return null;
  }
}

export function writeWikiLastSpace(slug: string): void {
  try {
    localStorage.setItem(WIKI_LAST_SPACE_KEY, slug);
  } catch {
    // Storage turned off: `/wiki` falls through to the space with the most documents.
  }
}

/**
 * The workspace the reader was in before they opened the Wiki: the sidebar's active workspace, or a
 * project's coordinator workspace on a project's page — and nothing after a page that is neither (the
 * Projects or Tasks list), which leaves the choice to the last look. Kept for this tab alone, because
 * it says where THIS tab came from.
 */
export function readWikiFromWorkspace(): string | null {
  try {
    return sessionStorage.getItem(WIKI_FROM_WORKSPACE_KEY);
  } catch {
    return null;
  }
}

export function writeWikiFromWorkspace(workspaceId: string | null): void {
  try {
    if (workspaceId) sessionStorage.setItem(WIKI_FROM_WORKSPACE_KEY, workspaceId);
    else sessionStorage.removeItem(WIKI_FROM_WORKSPACE_KEY);
  } catch {
    // Storage turned off: `/wiki` falls through to the last look.
  }
}

// ── What waits on the owner ─────────────────────────────────────────────────────────────────────

type Counted = Pick<WikiSpaceRow, 'pendingOps' | 'planWaiting' | 'chatWaiting'>;

/**
 * What waits on the owner in one space (contract `space.list`): its proposals in Review, the things its plan waits on
 * them for, and its applied chat cards whose rewrite waits (`chatWaiting`: held up, or read the same or failed and not
 * seen). Open cards and approvals are not in it (contract `chat.waiting.notCounted`).
 */
export function wikiWaitingIn(space: Counted): number {
  return (space.pendingOps ?? 0) + (space.planWaiting ?? 0) + (space.chatWaiting ?? 0);
}

/**
 * What waits on the owner across every space (§12.3.3): the app sidebar's Wiki count. Activity's badge
 * inside a wiki uses `wikiWaitingIn` for the space on screen alone.
 */
export function wikiWaiting(spaces: readonly Counted[]): number {
  return spaces.reduce((sum, space) => sum + wikiWaitingIn(space), 0);
}

/**
 * Activity's first banner (mock 31 ⑤): the current space's proposals — `3 proposals to review` — and nothing of
 * another space's, which is reviewed in its own wiki (owner, 2026-12-17). Null with none waiting here.
 */
export function wikiProposalsBanner(
  spaces: readonly (Counted & { id: string })[],
  currentId: string,
  t: WikiT = activeT(),
): string | null {
  const waiting = spaces.find((space) => space.id === currentId)?.pendingOps ?? 0;
  return waiting > 0 ? wikiProposalsToReview(waiting, t) : null;
}

/** A space as the picker lists it (mock 31 ④): its name, and what waits in it when anything does. */
export function wikiSpaceOption(name: string, space: Counted, t: WikiT = activeT()): string {
  const waiting = wikiWaitingIn(space);
  return waiting > 0 ? `${name} ${wikiSpaceWaiting(waiting, t)}` : name;
}

// ── The /wiki directory (board docs/mocks/wiki-index, Option A + Variant 1) ────────────────────

export const WIKI_ALL_WIKIS = enT('wiki.allWikis');
export const WIKI_VIEW_ALL = enT('wiki.viewAllWikis');
export const WIKI_SEARCH_ALL_PLACEHOLDER = enT('wiki.searchAllPlaceholder');
export const WIKI_NEW_BUTTON = enT('wiki.newWikiButton');
export const WIKI_WAITING_SECTION = enT('wiki.waitingSection');
export const WIKI_MAINTENANCE_OFF = enT('wiki.maintenanceOff');

export interface WikiDirectorySections<T> {
  waiting: T[];
  rest: T[];
  names: Map<string, string>;
  totalWaiting: number;
}

/**
 * Group and order wikis for the `/wiki` directory: wikis waiting on the owner first (highest waiting
 * count first, then most recently updated, then name), followed by the remaining wikis (most recently
 * updated first, then name).
 */
export function wikiDirectorySections<
  T extends Pick<WikiSpaceRow, 'id' | 'title' | 'repoUrlNorm' | 'pendingOps' | 'planWaiting' | 'chatWaiting' | 'updatedAt'>,
>(spaces: readonly T[]): WikiDirectorySections<T> {
  const names = wikiSpaceNames(spaces);
  const byRecencyAndName = (a: T, b: T): number => {
    const timeDiff = (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
    if (timeDiff !== 0) return timeDiff;
    return (names.get(a.id) ?? a.title).localeCompare(names.get(b.id) ?? b.title);
  };
  const waiting: T[] = [];
  const rest: T[] = [];
  let totalWaiting = 0;
  for (const space of spaces) {
    const count = wikiWaitingIn(space);
    if (count > 0) {
      waiting.push(space);
      totalWaiting += count;
    } else {
      rest.push(space);
    }
  }
  waiting.sort((a, b) => {
    const countDiff = wikiWaitingIn(b) - wikiWaitingIn(a);
    return countDiff !== 0 ? countDiff : byRecencyAndName(a, b);
  });
  rest.sort(byRecencyAndName);
  return { waiting, rest, names, totalWaiting };
}

/** Per-wiki waiting breakdown for a directory row: `4 proposals · 1 plan · 1 chat`, or null at zero. */
export function wikiWaitingBreakdown(space: Counted, t: WikiT = activeT()): string | null {
  const parts: string[] = [];
  const proposals = space.pendingOps ?? 0;
  const plan = space.planWaiting ?? 0;
  const chat = space.chatWaiting ?? 0;
  if (proposals > 0) parts.push(t('wiki.waitingBreakdownProposals', { count: proposals, formatted: wikiCount(proposals) }));
  if (plan > 0) parts.push(t('wiki.waitingBreakdownPlan', { count: wikiCount(plan) }));
  if (chat > 0) parts.push(t('wiki.waitingBreakdownChat', { count: wikiCount(chat) }));
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** One wiki's document progress line on the `/wiki` directory. */
export function wikiSpaceDocsSummary(docs: WikiSpaceRow['docs'], t: WikiT = activeT()): string {
  if (!docs || docs.total === 0) return t('wiki.noDocuments');
  if (docs.written >= docs.total) return wikiDocumentCount(docs.total, t);
  if (docs.written === 0) return t('wiki.docsNotWrittenYet', { docs: wikiDocumentCount(docs.total, t) });
  return t('wiki.spaceDocsProgress', { written: wikiCount(docs.written), total: wikiCount(docs.total) });
}

/** Footer summary on the `/wiki` directory: `5 wikis · 95 documents written`. */
export function wikiDirectorySummary(spaces: readonly Pick<WikiSpaceRow, 'docs'>[], t: WikiT = activeT()): string {
  const wikis = t('wiki.directorySummary', { count: spaces.length, formatted: wikiCount(spaces.length) });
  const written = spaces.reduce((sum, space) => sum + (space.docs?.written ?? 0), 0);
  if (written === 0) return wikis;
  return t('wiki.directorySummaryWritten', { wikis, written, writtenFormatted: wikiCount(written) });
}
