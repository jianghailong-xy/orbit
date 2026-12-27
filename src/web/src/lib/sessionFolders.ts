// Session folders and the Move dialog on the web (docs/session-folders-move-design.md §3–§5, §7).
// The rules are the native clients' — OrbitKit's `SessionFolderGrouping`, `SessionFolderCopy`,
// `SessionMoveCopy` and `SessionWorkspaceMove` — and the words are theirs verbatim, so a folder or a
// move reads the same on every client. Pure, so each rule is tested without mounting the console.
import {
  t as englishT,
  type createTranslator,
  type SessionMoveFolder,
  type SessionMoveTarget,
  type SessionMoveTargets,
} from '@orbit/shared';
import { ApiError, type SessionFolder } from '../api';
import { routeId } from './idCodec';
import type { SessionListView } from './queries';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// ── The list ──

/** One folder's row at the top of a workspace's session list. The sessions filed in it don't
 *  appear outside it, so the row reports for them, by the rule the sidebar's Workspace row reports
 *  for a workspace (`WorkspaceRow`): how many wait on you at the far end, and on the folder itself a
 *  still dot while one runs or has a background job in flight. */
export interface SessionFolderRow {
  folder: SessionFolder;
  /** How many of the list's sessions are filed in it — 0 for an empty folder in Open. */
  sessionCount: number;
  needsYou: number;
  running: boolean;
  /** A session in it waits for a free slot on a full runner: the icon's clock while nothing in it runs
   *  (board docs/mocks/queue-on-folder-and-workspace). */
  waiting: boolean;
  /** A session in it has a queued turn (any reason, plain Queued included): the icon's clock while nothing in it runs. */
  queued: boolean;
  /** The session a phone's row names on its second line; null for an empty folder. Absent from a server before the field. */
  preview?: { title: string; timestamp: string | null; needsYou: boolean } | null;
}

/** A workspace's list as it is drawn: the folder rows on top, then the sessions in no folder, which
 *  go on to the Pinned and time sections as the whole list did. */
export interface SessionFolderListing<T> {
  folders: SessionFolderRow[];
  sessions: T[];
}

/** What a folder row needs to know about one of its sessions, read off the same row glyph the list
 *  draws for it so a folder and its sessions can't disagree. `motion` is the glyph's: the spinner
 *  of a running session, the breathing terminal of a background job, or neither. */
export interface FolderSessionReadings<T> {
  needsYou: (session: T) => boolean;
  motion: (session: T) => 'spinner' | 'pulse' | null;
  /** Whether a full runner holds it (`heldByFullRunner`); absent, none waits. */
  waiting?: (session: T) => boolean;
  /** Whether it has a queued turn (`isSessionQueued`); absent, none is queued. */
  queued?: (session: T) => boolean;
}

/** Whether this list shows folders at all. Trash is flat, and so is a list narrowed to or grouped by
 *  a tag: two groupings stacked on one list would leave a session with two places to be. */
export const listShowsFolders = (view: SessionListView, byTag: boolean): boolean =>
  view !== 'trash' && !byTag;

/** Folders by name as Finder orders names: case-insensitive, and digits by value, so "Sprint 2"
 *  comes before "Sprint 10". The id settles a tie, so two reads of the same folders agree. */
export const compareFolders = (a: { id: string; name: string }, b: { id: string; name: string }): number =>
  a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const foldersByName = <F extends { id: string; name: string }>(folders: readonly F[]): F[] =>
  [...folders].sort(compareFolders);

/** Folders in the workspace list's order: pinned folders first, then unpinned, each group sorted
 *  by name as Finder orders names. */
export const orderedFolders = <F extends { id: string; name: string; pinnedAt?: string | null }>(folders: readonly F[]): F[] =>
  [...folders].sort((a, b) => {
    const ap = a.pinnedAt != null;
    const bp = b.pinnedAt != null;
    if (ap !== bp) return ap ? -1 : 1;
    return compareFolders(a, b);
  });

/**
 * Split one workspace's list for one view into folder rows and the sessions in no folder.
 *
 * Open shows every folder, the empty ones too; Completed only the folders a completed session is
 * in. A session whose folder isn't among `folders` — deleted since the list was fetched, or not
 * loaded yet — stays in the list rather than vanishing into a folder nobody can open. With the
 * Runner offline a folder draws no activity, as the workspace's own row draws none.
 */
export function sessionFolderListing<T extends { folderId?: string | null }>(
  sessions: readonly T[],
  folders: readonly SessionFolder[],
  opts: { view: SessionListView; byTag: boolean; runnerOffline?: boolean } & FolderSessionReadings<T>,
): SessionFolderListing<T> {
  if (!listShowsFolders(opts.view, opts.byTag)) return { folders: [], sessions: [...sessions] };
  const known = new Set(folders.map((f) => f.id));
  const filed = new Map<string, T[]>();
  const loose: T[] = [];
  for (const session of sessions) {
    const id = session.folderId;
    if (id && known.has(id)) {
      const inside = filed.get(id);
      if (inside) inside.push(session);
      else filed.set(id, [session]);
    } else {
      loose.push(session);
    }
  }
  const rows: SessionFolderRow[] = [];
  for (const folder of orderedFolders(folders)) {
    const inside = filed.get(folder.id) ?? [];
    if (opts.view === 'completed' && inside.length === 0) continue;
    const motions = opts.runnerOffline ? [] : inside.map(opts.motion);
    rows.push({
      folder,
      sessionCount: inside.length,
      needsYou: inside.filter(opts.needsYou).length,
      // An older server's row breathes for a background job rather than spinning: running here all the same.
      running: motions.some((motion) => motion !== null),
      waiting: !opts.runnerOffline && !!opts.waiting && inside.some(opts.waiting),
      queued: !opts.runnerOffline && !!opts.queued && inside.some(opts.queued),
    });
  }
  return { folders: rows, sessions: loose };
}

/** What a folder's page lists: the sessions filed in it, in the order the list keeps them, so the
 *  page draws the same Pinned and time sections the list does. */
export const sessionsInFolder = <T extends { folderId?: string | null }>(
  sessions: readonly T[],
  folderId: string,
): T[] => sessions.filter((s) => s.folderId === folderId);

/** The name a new or renamed folder is asked for, as the server will store it: without the space
 *  around it. Null for a name of spaces alone, which the editor ignores. */
export const folderNameDraft = (draft: string): string | null => {
  const name = draft.trim();
  return name ? name : null;
};

// ── Words (OrbitKit's SessionFolderCopy / SessionMoveCopy, verbatim) ──

export const folderCopy = (t: TranslateFn = englishT) => ({
  newFolder: t('sessions.folderNewFolder'),
  newSession: t('sessions.folderNewSession'),
  pin: t('sessions.listPin'),
  unpin: t('sessions.listUnpin'),
  rename: t('sessions.listRename'),
  delete: t('sessions.folderDelete'),
  deleteTitle: (name: string) => t('sessions.folderDeleteTitle', { name }),
  /** Names no number: the list that asks counts only the sessions in its own view (Open or
   *  Completed), while every session filed in the folder goes back to the list. */
  deleteMessage: t('sessions.folderDeleteMessage'),
  deleteConfirm: t('common.delete'),
  namePlaceholder: t('sessions.folderNamePlaceholder'),
  editHint: t('sessions.folderEditHint'),
  back: (workspace: string) => t('sessions.folderBack', { workspace }),
  more: t('sessions.folderActions'),
  /** The column's search field on a folder's page, which opens the palette scoped to the folder. */
  searchIn: (folder: string) => t('sessions.folderSearchIn', { folder }),
  /** The tag chip under it, and the empty page's way out of the filter. */
  clearTag: (tag: string) => t('sessions.folderClearTag', { tag }),
  clearFilter: t('sessions.listClearFilter'),
});
/** The English words, for code that runs outside a rendered tree (and tests that read them). */
export const FOLDER_COPY = folderCopy();

/** A folder's page with nothing to list, naming what narrowed it: the view when it is Completed, and
 *  the tag when one filters it. */
export const folderPageEmpty = (
  view: SessionListView,
  tag: string | null,
  place?: string,
  t: TranslateFn = englishT,
): string => {
  const where = place ?? t('sessions.folderThisFolder');
  if (tag) {
    return t(view === 'completed' ? 'sessions.folderEmptyCompletedTaggedIn' : 'sessions.folderEmptyTaggedIn', { tag, place: where });
  }
  return t(view === 'completed' ? 'sessions.folderEmptyCompletedIn' : 'sessions.folderEmptyIn', { place: where });
};

/**
 * The page of its workspace's list a session is filed on: its folder's page, or null for the
 * workspace's own list. A conversation's address names no page, so this is where the console puts
 * the list for one it opens; the splash warms that page's read on a reload (BootGate). A project member is placed
 * by its coordinator instead, which the caller decides. Never throws: an id in neither spelling is kept as it is
 * (routeId), and the splash reads this while it renders.
 */
export const filedListPage = (session: { runSource?: string | null; folderId?: string | null }): string | null =>
  session.runSource === 'SCHEDULE' ? null : routeId(session.folderId);

/** Whether a session is placed by its own filing: anything but a project member, which goes where its coordinator is. */
export const placedByOwnFiling = (session: { projectMembership?: { role?: string | null } | null }): boolean => {
  const role = session.projectMembership?.role;
  return !role || role === 'COORDINATOR' || role === 'LANDING';
};

export const moveCopy = (t: TranslateFn = englishT) => ({
  title: t('sessions.folderMove'),
  action: t('sessions.folderMoveEllipsis'),
  noFolder: t('sessions.folderNoFolder'),
  newFolder: t('sessions.folderNewFolder'),
  folderGroup: (workspace: string) => t('sessions.folderFolderIn', { workspace }),
  anotherWorkspaceGroup: t('sessions.folderAnotherWorkspace'),
  runnerOffline: t('common.runnerOffline'),
  loadingWorkspaces: t('sessions.folderLoadingWorkspaces'),
  moving: t('sessions.folderMoving'),
  /** After the session's title when it is a project's coordinator. */
  coordinatorOf: (project: string) => t('sessions.folderCoordinatorOf', { project }),
  /** Under Move to Another Workspace for a project's coordinator. */
  coordinatorMoves: t('sessions.folderCoordinatorMoves'),
});
export const MOVE_COPY = moveCopy();

/** Why a request failed, in a clause: the server's own sentence when it gave one. */
const failureReason = (error: unknown, t: TranslateFn): string => {
  const text = error instanceof Error ? error.message.trim().replace(/\.$/, '') : '';
  return text || t('sessions.folderSomethingWrong');
};

const isConflict = (error: unknown): boolean => error instanceof ApiError && error.status === 409;

/** A folder that wasn't created or renamed. A name the workspace already has is refused with a 409
 *  (the server's `UNIQUE (workspace_id, name)`) and said in so many words. */
export const folderNameFailure = (
  error: unknown,
  name: string,
  workspace: string,
  doing: 'created' | 'renamed',
  t: TranslateFn = englishT,
): string =>
  isConflict(error)
    ? t('sessions.folderNameTaken', { name, workspace })
    : t(doing === 'created' ? 'sessions.folderCreateFailure' : 'sessions.folderRenameFailure', { reason: failureReason(error, t) });

export const folderDeleteFailure = (error: unknown, t: TranslateFn = englishT): string =>
  t('sessions.folderDeleteFailure', { reason: failureReason(error, t) });

/** The toast once a session has gone into a folder — or, moved to No Folder, out of the one it
 *  was in. */
export const movedToFolderToast = (
  destination: { name: string } | null,
  origin: { name: string } | null,
  t: TranslateFn = englishT,
): string =>
  destination
    ? t('sessions.folderMovedTo', { folder: destination.name })
    : origin
      ? t('sessions.folderMovedOut', { folder: origin.name })
      : t('sessions.folderMovedOutOfFolder');

export const movedToWorkspaceToast = (workspace: string, t: TranslateFn = englishT): string =>
  t('sessions.folderMovedToWorkspace', { workspace });

// ── Move to Another Workspace (OrbitKit's SessionWorkspaceMoveLogic) ──

/** One row of the Move to Another Workspace group. */
export interface MoveTargetRow {
  target: SessionMoveTarget;
  /** The row opens the workspace's step: the session can leave its workspace, and go to this one. */
  enabled: boolean;
  /** The grey line under the name: `<Provider> · <runner>`, or why the session can't go there, in
   *  the server's words. An offline runner keeps the row open and carries its own pill. */
  detail: string;
}

/** The group's rows, in the order the server lists the workspaces. A workspace the server gives a
 *  reason for is greyed with that reason; when the session itself can't move (`reason` on the whole
 *  answer) every row is greyed and the group says why under it. */
export const moveTargetRows = (
  answer: SessionMoveTargets,
  providerName: (slug: string) => string,
): MoveTargetRow[] =>
  answer.targets.map((target) => ({
    target,
    enabled: answer.reason == null && target.reason == null,
    detail:
      target.reason ?? [providerName(target.provider), target.runnerName].filter(Boolean).join(' · '),
  }));

/** The folders a session can be filed in on a workspace's step: the ones the server listed, and any
 *  made from the step since (New Folder…), by name. */
export const moveTargetFolders = (
  target: SessionMoveTarget,
  made: readonly SessionMoveFolder[],
): SessionMoveFolder[] => {
  const listed = new Set(target.folders.map((f) => f.id));
  return foldersByName([...target.folders, ...made.filter((f) => !listed.has(f.id))]);
};

/** The sentence under a workspace step's folders: the runner the session goes to and how the
 *  conversation comes along, the directory the agent works in, and an away runner. */
export const moveTargetFooter = (target: SessionMoveTarget, t: TranslateFn = englishT): string => {
  const runner = target.runnerName;
  const sentences: string[] = [];
  if (target.conversation === 'continues') {
    sentences.push(runner ? t('sessions.folderSameRunnerNamed', { runner }) : t('sessions.folderSameRunner'));
  } else if (target.conversation === 'rebuilt') {
    sentences.push(runner ? t('sessions.folderOtherRunnerNamed', { runner }) : t('sessions.folderOtherRunner'));
  } else if (target.conversation === 'handedOver') {
    if (runner) sentences.push(t('sessions.folderRunsOn', { runner }));
    sentences.push(t('sessions.folderHandedOver'));
  } else if (runner) {
    sentences.push(t('sessions.folderRunsOn', { runner }));
  }
  if (target.workDir) sentences.push(t('sessions.folderWorksIn', { folder: target.workDir }));
  if (!target.runnerOnline) {
    sentences.push(runner ? t('sessions.folderRunnerOffline', { runner }) : t('sessions.folderTheRunnerOffline'));
  }
  return sentences.join(' ');
};

export const moveConfirmTitle = (
  target: SessionMoveTarget,
  answer?: SessionMoveTargets,
  t: TranslateFn = englishT,
): string =>
  t(answer?.coordinates ? 'sessions.folderConfirmCoordinatorTitle' : 'sessions.folderConfirmTitle', { workspace: target.name });

/** What the agent keeps when another runner rebuilds Claude's own conversation (§5.3), word for word on iOS and Android. */
export const MOVE_REBUILT = englishT('sessions.folderConfirmSummarized');
/** What the agent keeps when its engine starts a new conversation led by Orbit's handoff (§5.3), likewise. */
export const MOVE_HANDED_OVER = englishT('sessions.folderConfirmHandedOver');

/** The confirmation's paragraphs (§5.3): the conversation goes, what the agent keeps of it when it is
 *  rebuilt or handed over, the changes stay on their branch in the old
 *  workspace — with how many aren't merged yet when some aren't — and, for a project's coordinator that is still
 *  held, where Orbit's updates wait once the move has let it go. The server releasing a held session before it
 *  moves it (SessionsService.releaseForMove) is not something the person is asked about. */
export const moveConfirmParagraphs = (
  answer: SessionMoveTargets,
  target: SessionMoveTarget,
  fromWorkspace: string,
  t: TranslateFn = englishT,
): string[] => {
  const paragraphs = [t('sessions.folderConfirmConversation', { workspace: target.name })];
  if (target.conversation === 'rebuilt') {
    paragraphs.push(t('sessions.folderConfirmSummarized'));
  } else if (target.conversation === 'handedOver') {
    paragraphs.push(t('sessions.folderConfirmHandedOver'));
  }
  // A project's coordinator takes its project along (the server writes both in one transaction).
  if (answer.coordinates) {
    paragraphs.push(
      t('sessions.folderConfirmCoordinates', { project: answer.coordinates.title, workspace: target.name }),
    );
  }
  const files = moveFilesSentence(answer, fromWorkspace, t);
  if (files) paragraphs.push(files);
  if (answer.needsEnd && answer.coordinates) {
    // A released coordinator is not handed Orbit's updates (it is never revived for them): they wait
    // on the project page until someone messages it again.
    paragraphs.push(t('sessions.folderConfirmUpdatesWait'));
  }
  return paragraphs;
};

/** What becomes of the changes the session made: how many aren't merged yet, on which branch, in
 *  which workspace. Null when the session changed nothing on a branch. */
export const moveFilesSentence = (
  answer: SessionMoveTargets,
  fromWorkspace: string,
  t: TranslateFn = englishT,
): string | null => {
  if (!answer.branch || answer.changedFiles <= 0) return null;
  const unmerged = answer.unmergedFiles;
  if (unmerged <= 0) return t('sessions.folderFilesStay', { branch: answer.branch, workspace: fromWorkspace });
  return t('sessions.folderFilesUnmerged', {
    count: unmerged,
    target: answer.mergeTarget ?? 'main',
    branch: answer.branch,
    workspace: fromWorkspace,
  });
};

/** The move's reason goes below the failed-action title. A refusal (409) is the server's own
 *  sentence, shown as it is; other failures also show only their reason. */
export const moveFailureText = (error: unknown, t: TranslateFn = englishT): string =>
  (error instanceof Error && error.message.trim()) || t('sessions.folderSomethingWrong');
