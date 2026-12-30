import { BadRequestException } from '@nestjs/common';
import { base62ToUuid, SESSION_PHASES, uuidToBase62 } from '@orbit/shared';

/**
 * `GET /sessions/listing` (docs/session-list-scale-design.md §3.2): one workspace's session list as
 * top-level entries, one page at a time, with its folder rows' tallies. The rules are the web's —
 * `sessionProjectListing` (src/web/src/lib/sessionProjects.ts) and `sessionFolderListing`
 * (lib/sessionFolders.ts) — moved here so a client no longer reads the whole list to group it, and
 * contracts/session-listing.fixtures.json holds both sides to the same answers.
 *
 * Pure: SessionsService.sessionListing reads the inputs and builds the rows of the page it cuts.
 */

/** All is Open and Completed together, drawn as Open is: in sections, with every folder. */
export type ListingView = 'open' | 'completed' | 'all';

/** One session in the list's scope, as narrow as the rules need. */
export interface ListingSession {
  id: string;
  folderId: string | null;
  pinnedAt: Date | null;
  listedAt: Date | null;
  createdAt: Date;
  lastTurnAt: Date | null;
  /** COALESCE(completed_at, archived_at): what GET /sessions?view=completed orders by. */
  completedAt: Date | null;
  /** The project its membership names (any role), or null. */
  projectId: string | null;
  /** Its title and last update, which a folder's preview line reads. */
  title?: string | null;
  updatedAt?: Date | null;
  /** What its list row says, which places it in the Open view's attention sections (`listingRowNeedsOwner`,
   *  `listingRowIsWorking`); absent, it is in neither. */
  row?: ListingRowFacts | null;
}

/**
 * The fields of a session's list row (GET /sessions) that the web's attention sections read: `sessionNeedsOwner`
 * and `sessionIsWorking` in src/web/src/lib/sessionGrouping.ts, whose rules are ported here as they stand.
 */
export interface ListingRowFacts {
  pendingApprovals?: number | null;
  /** The row's status word (legacySessionStatus). */
  status?: string | null;
  retryAt?: Date | string | null;
  phase?: string | null;
  released?: boolean | null;
  lastTurnOutcome?: string | null;
  endReason?: string | null;
  sandboxQueued?: boolean | null;
}

const knownPhase = (phase: string | null | undefined): string | null =>
  typeof phase === 'string' && (SESSION_PHASES as readonly string[]).includes(phase) ? phase : null;

/** `sessionNeedsOwner`: an approval, question or owner decision is waiting on this row. */
export const listingRowNeedsOwner = (row: ListingRowFacts): boolean =>
  (row.pendingApprovals ?? 0) > 0;

/** `sessionIsWorking`: phase RUNNING or PENDING (the status word without the phase fields), phase IDLE with
 *  `sandboxQueued` (all of its sandboxes waiting for room), or a failure the server is retrying. */
export const listingRowIsWorking = (row: ListingRowFacts): boolean => {
  const phase = knownPhase(row.phase);
  const inFlight = phase ? phase === 'RUNNING' || phase === 'PENDING' : row.status === 'RUNNING' || row.status === 'PENDING';
  return inFlight || (phase === 'IDLE' && row.sandboxQueued === true) || (row.status === 'FAILED' && !!row.retryAt);
};

/** `sessionIsRunning`: executing now (phase RUNNING, or status RUNNING without phase), rather than queued or
 *  waiting to retry. Leads the Working section ahead of queued rows. */
export const listingRowIsRunning = (row: ListingRowFacts): boolean => {
  const phase = knownPhase(row.phase);
  return phase ? phase === 'RUNNING' : row.status === 'RUNNING';
};

/** `isSessionQueued`: a turn waiting to be claimed (`phase` PENDING, not an armed retry's); from an older control plane,
 *  the word PENDING/QUEUED. The word holds under the phase facts too: an armed retry is PENDING in phase but reads
 *  AWAITING_INPUT or FAILED, while a queued turn reads PENDING (session-turn-state). */
export const listingRowIsQueued = (row: ListingRowFacts): boolean => {
  const word = row.status === 'PENDING' || row.status === 'QUEUED';
  const phase = knownPhase(row.phase);
  return word && (!phase || phase === 'PENDING');
};

/** A project's coordinator, in either lifecycle but never in Trash, as `GET /sessions/project-placement` finds it. */
export interface ListingCoordinator {
  id: string;
  workspaceId: string | null;
  folderId: string | null;
  pinnedAt: Date | null;
  createdAt: Date;
  /** The coordinator's own row facts when carried separately from open `members`. */
  row?: ListingRowFacts | null;
}

export interface ListingFolder {
  id: string;
  name: string;
}

/** What `workspaceSessionCounts` counts a session as; a session it counts nowhere is absent. */
export interface ListingActivity {
  needsYou: ReadonlySet<string>;
  running: ReadonlySet<string>;
  /** Background jobs in flight, quiet or not: the tally's `jobs` and `stalledJobs` together. */
  jobs: ReadonlySet<string>;
  /** Queued sessions a full runner holds (queuedReason runner_at_capacity): a folder's waiting clock. Absent, none is. */
  capacityHeld?: ReadonlySet<string>;
  /** Sessions with a task they created running now (`readCreatedTasksActive`): a folder holding one is doing
   *  something, though the session itself is idle. Read for folder rows only; absent, none is. */
  tasks?: ReadonlySet<string>;
}

export interface ListingFolderTally {
  folderId: string;
  /** The rows its page lists: a project is one row however many members it holds. */
  rowCount: number;
  needsYou: number;
  running: boolean;
  jobs: boolean;
  /** A session in it waits for a free slot on a full runner (board docs/mocks/queue-on-folder-and-workspace). */
  waiting: boolean;
  /** A session in it has a queued turn (any reason, plain Queued included): the folder's queued clock. */
  queued: boolean;
  /** How many sessions in it a full runner holds, 0 while one in it runs or has a job in flight: the Mac's waiting
   *  clock count (OrbitKit `SessionFolderGrouping.waiting`). */
  waitingCount: number;
  /** The projects whose row its page lists. A landing is no session, so nothing above counts one: a client lights the
   *  folder from these projects' landing lines, which it reads with the projects. */
  projectIds: string[];
  /** The session a folder row's second line names (OrbitKit `SessionFolderGrouping.preview`); null when it is empty. */
  preview: ListingFolderPreview | null;
}

export interface ListingFolderPreview {
  /** Its title, trimmed, or 'Untitled session'. */
  title: string;
  /** listedAt ?? lastTurnAt ?? updatedAt ?? createdAt, ISO; null when it needs you. */
  timestamp: string | null;
  needsYou: boolean;
}

const previewAt = (session: ListingSession): Date | null =>
  session.listedAt ?? session.lastTurnAt ?? session.updatedAt ?? session.createdAt ?? null;

/** The most recent session by `previewAt`, the first of equals (Swift's `max(by:)`). */
const mostRecent = (sessions: readonly ListingSession[]): ListingSession | null =>
  sessions.reduce<ListingSession | null>((best, s) => (!best || time(previewAt(s)) > time(previewAt(best)) ? s : best), null);

/**
 * A folder's preview, as OrbitKit `SessionFolderGrouping.preview` picks it: the most recent session waiting on you,
 * else the most recent running (or with a job in flight), else the most recent of all.
 */
export function folderPreview(filed: readonly ListingSession[], activity: ListingActivity | null): ListingFolderPreview | null {
  const of = (session: ListingSession, needsYou: boolean): ListingFolderPreview => ({
    title: session.title?.trim() || 'Untitled session',
    timestamp: needsYou ? null : (previewAt(session)?.toISOString() ?? null),
    needsYou,
  });
  const waiting = activity ? mostRecent(filed.filter((s) => activity.needsYou.has(s.id))) : null;
  if (waiting) return of(waiting, true);
  const running = activity ? mostRecent(filed.filter((s) => activity.running.has(s.id) || activity.jobs.has(s.id))) : null;
  if (running) return of(running, false);
  const any = mostRecent(filed);
  return any ? of(any, false) : null;
}

/**
 * Which order the entries are in: `sectioned` (Open: by section, then listedAt ?? createdAt, as the web's
 * `sessionTimeSections` sorts each section with `compareListed`), `placed` (Completed with a project held:
 * listedAt ?? createdAt, a session before a project at the same place) or `completed` (Completed with none held,
 * GET /sessions?view=completed's: COALESCE(completed_at, archived_at), NULLS LAST). See buildSessionListing.
 */
export type ListingOrder = 'sectioned' | 'placed' | 'completed';

/**
 * The Open view's section an entry is drawn in, as the web's `sessionTimeSections` (attention on) files it:
 * 0 Pinned, 1 Needs you, 2 Working (running), 3 Working (queued / retrying), 4 the rest (by day).
 * Every entry of the Completed view is 3 (unchanged across cursor versions).
 */
export type ListingSection = 0 | 1 | 2 | 3 | 4;

/** Cursor order tag: `'sectioned-v1'` is the pre-split `'s.'` cursor (sections 0..3), accepted by
 *  `decodeListingCursor` so rolling upgrades restart cleanly from page 1 instead of 400ing. */
type CursorOrder = ListingOrder | 'sectioned-v1';

interface EntryKey {
  order: CursorOrder;
  section: ListingSection;
  /** The entry's place in its order: placement under `placed`, completion under `completed` (-Infinity for none). */
  placedAt: number;
  /** 0 a session, 1 a project: under `placed`, at the same place a session comes first, as the web's stable sort
   *  leaves it. `sectioned` does not read it: `compareListed` goes on to createdAt and id. */
  rank: 0 | 1;
  createdAt: number;
  id: string;
}

export type ListingEntryKey =
  | (EntryKey & { kind: 'session'; rank: 0 })
  | (EntryKey & {
      kind: 'project';
      rank: 1;
      placedAtDate: Date;
      spokeAtDate: Date;
      memberCount: number;
      coordinatorId: string | null;
      /** Whether a member it holds runs / has a background job moving: workspaceSessionCounts' predicates, as a
       *  folder row's. False without `activity`. */
      running: boolean;
      jobs: boolean;
    });

const time = (at: Date | null | undefined): number => {
  const ms = at ? at.getTime() : Number.NaN;
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
};

/** The section (Open only), then the place DESC, a session before a project (not under `sectioned`), created_at
 *  DESC, id ASC. Both keys must be of one order. */
export function compareListingKeys(a: EntryKey, b: EntryKey): number {
  if (a.section !== b.section) return a.section - b.section;
  if (a.placedAt !== b.placedAt) return a.placedAt > b.placedAt ? -1 : 1;
  if (a.order !== 'sectioned' && a.rank !== b.rank) return a.rank - b.rank;
  if (a.createdAt !== b.createdAt) return a.createdAt > b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Folders by name as Finder orders names, the id settling a tie: the web's `compareFolders`. */
const compareFolders = (a: ListingFolder, b: ListingFolder): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Every top-level entry of the list in order, and its folder rows.
 *
 * - A session is held by its project's entry when that project's coordinator runs in this workspace or
 *   it has none; a member whose coordinator runs elsewhere is its own entry.
 * - A project entry is filed in its coordinator's folder, a session in its own; a folder that is not a
 *   live folder of this workspace counts as none.
 * - Without `folderId`, the entries in no live folder; with it, the entries filed in it.
 * - With `activity`, a project entry says whether a member it holds runs or has a job moving, which the
 *   members' own rows said when the client grouped them.
 * - In Open, the entries go by the sections the web draws them in (`ListingSection`), each in the order above:
 *   Pinned; Needs you, a session its row puts there (`listingRowNeedsOwner`) or a project a member it holds
 *   waits on you in (pendingApprovals, the web's project row); Working, a session its row puts there
 *   (`listingRowIsWorking`) or a project whose `running` is set; then the rest. So the first page holds every
 *   row the web draws above the days, however long ago it was listed.
 */
export function buildSessionListing(input: {
  view: ListingView;
  workspaceId: string;
  folderId: string | null;
  sessions: readonly ListingSession[];
  coordinators: ReadonlyMap<string, ListingCoordinator | null>;
  folders: readonly ListingFolder[];
  activity: ListingActivity | null;
  /** Projects paused because their coordinator ended (`pausedAt != null && pausedReason === 'COORDINATOR_ENDED'`). */
  pausedCoordinatorEnded?: ReadonlySet<string>;
}): { order: ListingOrder; entries: ListingEntryKey[]; folders: ListingFolderTally[] } {
  const { view, workspaceId, folderId, coordinators } = input;
  const heldBy = (session: ListingSession): string | null => {
    const id = session.projectId;
    if (!id) return null;
    const home = coordinators.get(id)?.workspaceId;
    return home && home !== workspaceId ? null : id;
  };
  const filedIn = (session: ListingSession): string | null => {
    const held = heldBy(session);
    return held ? (coordinators.get(held)?.folderId ?? null) : session.folderId;
  };
  const known = new Set(input.folders.map((folder) => folder.id));
  const inScope = (id: string | null) => folderId ? id === folderId : !id || !known.has(id);
  const sectionOf = (pinnedAt: Date | null, needsYou: boolean, working: boolean, running: boolean): ListingSection =>
    view === 'completed' ? 3 : pinnedAt != null ? 0 : needsYou ? 1 : working ? (running ? 2 : 3) : 4;
  // The order switches on whether anything is held, as the web's does (src/web/src/lib/sessionProjects.ts
  // `sessionProjectListing`): with no project group anywhere in the view — every folder counted — it keeps the
  // list's own order, which for Completed is GET /sessions?view=completed's; with one, it sorts every entry by
  // listedAt ?? createdAt. Open and All are always drawn in sections.
  const order: ListingOrder = view !== 'completed' ? 'sectioned'
    : input.sessions.some((session) => heldBy(session) !== null) ? 'placed' : 'completed';
  const sessionPlace = (session: ListingSession) =>
    order === 'completed' ? time(session.completedAt) : time(session.listedAt ?? session.createdAt);

  const entries: ListingEntryKey[] = [];
  const groups = new Map<string, ListingSession[]>();
  for (const session of input.sessions) {
    const held = heldBy(session);
    if (held) {
      const members = groups.get(held);
      if (members) members.push(session);
      else groups.set(held, [session]);
    } else if (inScope(session.folderId)) {
      entries.push({
        kind: 'session', order, rank: 0, id: session.id,
        section: sectionOf(session.pinnedAt, !!session.row && listingRowNeedsOwner(session.row),
          !!session.row && listingRowIsWorking(session.row), !!session.row && listingRowIsRunning(session.row)),
        placedAt: sessionPlace(session), createdAt: time(session.createdAt),
      });
    }
  }
  for (const [projectId, members] of groups) {
    const coordinator = coordinators.get(projectId) ?? null;
    if (!inScope(coordinator?.folderId ?? null)) continue;
    // The member listed last places the entry; the one that spoke last dates it (`sessionProjectListing`).
    const latest = members.reduce((newest, s) => time(s.listedAt ?? s.createdAt) > time(newest.listedAt ?? newest.createdAt) ? s : newest);
    const spoke = members.reduce((newest, s) => time(s.lastTurnAt ?? s.createdAt) > time(newest.lastTurnAt ?? newest.createdAt) ? s : newest);
    const placedAtDate = latest.listedAt ?? latest.createdAt;
    const activity = input.activity;
    const running = !!activity && members.some((s) => activity.running.has(s.id));
    const jobs = !!activity && members.some((s) => activity.jobs.has(s.id));
    const coordinatorEnded = !!input.pausedCoordinatorEnded?.has(projectId);
    const coordinatorRow = coordinator
      ? (members.find((s) => s.id === coordinator.id)?.row ?? coordinator.row ?? null)
      : null;
    // Key on `retryAt` alone (never `waitingOn`), matching web `sessionProjects.ts` `coordinatorDown`.
    const coordinatorFailed = !coordinatorEnded && !!coordinatorRow && coordinatorRow.released === true
      && !coordinatorRow.endReason && coordinatorRow.lastTurnOutcome === 'FAILED' && !coordinatorRow.retryAt;
    const projectNeedsYou = members.some((s) => (s.row?.pendingApprovals ?? 0) > 0)
      || coordinatorFailed
      || coordinatorEnded;
    entries.push({
      kind: 'project', order, rank: 1, id: projectId,
      // A member with a background job in flight is working too (its row spins on `phase` RUNNING).
      section: sectionOf(coordinator?.pinnedAt ?? null, projectNeedsYou, running || jobs, true),
      placedAt: time(placedAtDate), createdAt: time(coordinator?.createdAt ?? latest.createdAt),
      placedAtDate, spokeAtDate: spoke.lastTurnAt ?? spoke.createdAt,
      memberCount: members.length, coordinatorId: coordinator?.id ?? null,
      running,
      jobs,
    });
  }
  entries.sort(compareListingKeys);

  const folders: ListingFolderTally[] = [];
  if (!folderId) {
    const inside = new Map<string, ListingSession[]>();
    for (const session of input.sessions) {
      const id = filedIn(session);
      if (!id || !known.has(id)) continue;
      const list = inside.get(id);
      if (list) list.push(session);
      else inside.set(id, [session]);
    }
    for (const folder of [...input.folders].sort(compareFolders)) {
      const filed = inside.get(folder.id) ?? [];
      // Open and All show every folder, the empty ones too; Completed only those a session of it is in.
      if (view === 'completed' && filed.length === 0) continue;
      const rows = new Set(filed.map((session) => {
        const held = heldBy(session);
        return held ? `project:${held}` : session.id;
      }));
      const activity = input.activity;
      folders.push({
        folderId: folder.id,
        rowCount: rows.size,
        needsYou: activity ? filed.filter((session) => activity.needsYou.has(session.id)).length : 0,
        // Its dot: a session in it running, or running a task it created (the owner, 2026-11-30: a folder shows that it
        // is doing something, not how many of its tasks are).
        running: activity
          ? filed.some((session) => activity.running.has(session.id) || !!activity.tasks?.has(session.id))
          : false,
        jobs: activity ? filed.some((session) => activity.jobs.has(session.id)) : false,
        waiting: activity ? filed.some((session) => !!activity.capacityHeld?.has(session.id)) : false,
        queued: filed.some((session) => !!session.row && listingRowIsQueued(session.row)),
        waitingCount: !activity || filed.some((session) => activity.running.has(session.id) || activity.jobs.has(session.id))
          ? 0
          : filed.filter((session) => !!activity.capacityHeld?.has(session.id)).length,
        projectIds: [...new Set(filed.flatMap((session) => heldBy(session) ?? []))],
        preview: folderPreview(filed, activity),
      });
    }
  }
  return { order, entries, folders };
}

/** The `after` of the page that follows `entry`: its sort key, opaque to the client. */
export function encodeListingCursor(entry: EntryKey): string {
  const tag = entry.order === 'completed' ? 'c'
    : entry.order === 'placed' ? 'p'
      : entry.order === 'sectioned-v1' ? 's' : 's2';
  return [tag, entry.section, entry.placedAt, entry.rank, entry.createdAt, uuidToBase62(entry.id)].join('.');
}

/** A cursor this read wrote, or a 400. */
export function decodeListingCursor(after: string): EntryKey {
  const parts = after.split('.');
  const order: CursorOrder | null = parts[0] === 'c' ? 'completed'
    : parts[0] === 'p' ? 'placed'
      : parts[0] === 's2' ? 'sectioned'
        : parts[0] === 's' ? 'sectioned-v1' : null;
  const [section, placedAt, rank, createdAt] = parts.slice(1, 5).map(Number);
  let id: string | undefined;
  try {
    id = parts.length === 6 && /^[0-9A-Za-z]{1,22}$/.test(parts[5]) ? base62ToUuid(parts[5]) : undefined;
  } catch {
    id = undefined;
  }
  const maxSection = order === 'sectioned' ? 4 : 3;
  // Under `completed` a session with neither clock sorts last (NULLS LAST): its place is -Infinity.
  const placeOk = Number.isFinite(placedAt) || (order === 'completed' && placedAt === Number.NEGATIVE_INFINITY);
  if (!id || !order || !Number.isInteger(section) || section < 0 || section > maxSection || (rank !== 0 && rank !== 1)
    || !placeOk || !Number.isFinite(createdAt)) {
    throw new BadRequestException('after is not a cursor this list wrote');
  }
  return { order, section: section as ListingSection, placedAt, rank, createdAt, id };
}

/** The page after `after` (from the top without one): the entries strictly after its key, so a page
 *  neither skips nor repeats an entry however many share a place, and `next` when more follow. A cursor
 *  written under the other order (the list's order switched between two pages) starts again from the
 *  top: its key places nothing in this order, and a page never mixes the two. SessionsService.sessionListing
 *  answers that page `restarted: true`. */
export function listingPage<T extends EntryKey>(
  entries: readonly T[],
  after: EntryKey | null,
  limit: number,
  order: ListingOrder,
): { page: T[]; next: string | null } {
  const from = after && after.order === order ? after : null;
  const start = from ? entries.findIndex((entry) => compareListingKeys(entry, from) > 0) : 0;
  const rest = start < 0 ? [] : entries.slice(start);
  const page = rest.slice(0, limit);
  return { page, next: rest.length > limit ? encodeListingCursor(page[page.length - 1]) : null };
}
