/**
 * What a Drive chat changed and asked, on the web (board docs/mocks/drive-chat/01-board.html ③ ④, owner Q2 A and Q4 A):
 * the change groups and overwrite questions the server keeps per chat, the words of their cards, the marks they leave on
 * the list, the round button's count and the rule for where file details stand while the chat is open.
 */
import { queryOptions } from '@tanstack/react-query';
import type {
  DriveChatChangeGroup,
  DriveChatChangeItem,
  DriveChatHeldItem,
  DriveChatQuestion,
  DriveChatQuestionFile,
  UiLanguage,
} from '@orbit/shared';
import { formatUiNumber } from '@orbit/shared';
import { api } from '../api';
import { formatSize, formatWhen } from './drive';
import { englishTranslator, type Translator } from './locale';

// ── The words ───────────────────────────────────────────────────────────────────────────────────

export const DRIVE_CHANGES_TITLE = englishTranslator.t('drive.changesTitle');
export const DRIVE_CHANGES_NEEDS_YOU = englishTranslator.t('drive.changesNeedsYou');
export const DRIVE_CHANGES_UNDONE = englishTranslator.t('drive.changesUndone');
export const DRIVE_CHANGES_APPLYING = englishTranslator.t('drive.changesApplying');
export const DRIVE_CHANGES_UNDOING = englishTranslator.t('drive.changesUndoing');
export const DRIVE_CHANGES_SHOW_ALL = englishTranslator.t('drive.changesShowAll');
export const DRIVE_CHANGES_SHOW_LESS = englishTranslator.t('drive.changesShowLess');
export const DRIVE_CHANGES_UNDO = englishTranslator.t('drive.changesUndo');
export const DRIVE_CHANGES_APPLY = englishTranslator.t('drive.changesApply');
export const DRIVE_REPLACE_TITLE = englishTranslator.t('drive.replaceTitle');
export const DRIVE_REPLACE_KEEP_BOTH = englishTranslator.t('drive.replaceKeepBoth');
export const DRIVE_REPLACE_REPLACE = englishTranslator.t('drive.replaceReplace');

/** How many items a card lists before "and N more". */
export const DRIVE_CHANGES_PREVIEW = 4;

export const driveChangesDone = (n: number, t: Translator['t'] = englishTranslator.t): string =>
  t('drive.changesDone', { count: n });
export const driveChangesPending = (n: number, t: Translator['t'] = englishTranslator.t): string =>
  t('drive.changesPending', { count: n });
export const driveChangesMore = (n: number, t: Translator['t'] = englishTranslator.t): string =>
  t('drive.changesMore', { count: String(n) });
export const driveChangesSkipped = (n: number, t: Translator['t'] = englishTranslator.t): string =>
  t('drive.changesSkipped', { count: n });

/** The chip of a selection in the composer: `12 files`; one name when there is one. */
export const driveSelectionLabel = (
  names: readonly string[],
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): string => (names.length === 1 ? names[0]! : t('drive.fileCount', { count: names.length, formatted: formatUiNumber(names.length, locale) }));

// ── The reads ───────────────────────────────────────────────────────────────────────────────────

export const driveChatGroupsQuery = (sessionId: string, working = false) =>
  queryOptions({
    queryKey: ['drive', 'chats', sessionId, 'groups'] as const,
    meta: { entities: ['drive'] },
    queryFn: async () => (await api<{ groups: DriveChatChangeGroup[] }>(`/drive/chats/${sessionId}/groups`)).groups,
    staleTime: 5_000,
    refetchInterval: working ? 5_000 : false,
  });

export const driveChatQuestionsQuery = (sessionId: string, working = false) =>
  queryOptions({
    queryKey: ['drive', 'chats', sessionId, 'questions'] as const,
    meta: { entities: ['drive'] },
    queryFn: async () => (await api<{ questions: DriveChatQuestion[] }>(`/drive/chats/${sessionId}/questions`)).questions,
    staleTime: 5_000,
    refetchInterval: working ? 5_000 : false,
  });

export const undoDriveChatGroup = (sessionId: string, groupId: string) =>
  api<DriveChatChangeGroup>(`/drive/chats/${sessionId}/groups/${groupId}/undo`, { method: 'POST' });

export const applyDriveChatGroup = (sessionId: string, groupId: string) =>
  api<DriveChatChangeGroup>(`/drive/chats/${sessionId}/groups/${groupId}/apply`, { method: 'POST' });

export const answerDriveChatQuestion = (sessionId: string, questionId: string, choice: 'KEEP_BOTH' | 'REPLACE') =>
  api<DriveChatQuestion>(`/drive/chats/${sessionId}/questions/${questionId}`, { method: 'POST', body: { choice } });

// ── The cards ───────────────────────────────────────────────────────────────────────────────────

const KIND_LABEL_KEY = {
  NEW_FOLDER: 'drive.kindNewFolder',
  NEW_FILE: 'drive.kindNewFile',
  MOVE: 'drive.kindMoved',
  RENAME: 'drive.kindRenamed',
  TRASH: 'drive.kindToTrash',
  EDIT: 'drive.kindEdited',
} as const;

const kindLabel = (kind: string, t: Translator['t']): string => {
  const key = KIND_LABEL_KEY[kind as keyof typeof KIND_LABEL_KEY];
  return key ? t(key) : kind;
};

export interface DriveChangeLine {
  id: string;
  /** New folder, Moved, Renamed, To Trash. */
  kind: string;
  /** What it was done to: a name, or `old → new`, or `name → folder`. */
  detail: string;
}

const placeName = (place: { name: string | null }): string => place.name ?? '';

function itemLine(item: DriveChatChangeItem, t: Translator['t']): DriveChangeLine {
  const kind = kindLabel(item.kind, t);
  if (item.kind === 'RENAME') return { id: item.id, kind, detail: `${placeName(item.before)} → ${placeName(item.after)}` };
  if (item.kind === 'MOVE') {
    return { id: item.id, kind, detail: `${placeName(item.after)} → ${item.after.parentPath ?? t('drive.title')}` };
  }
  if (item.kind === 'TRASH') return { id: item.id, kind, detail: placeName(item.before) };
  return { id: item.id, kind, detail: placeName(item.after) };
}

function heldLine(item: DriveChatHeldItem, t: Translator['t']): DriveChangeLine {
  const kind = kindLabel(item.kind, t);
  if (item.kind === 'MOVE' || item.kind === 'RENAME') return { id: item.id, kind, detail: `${item.fromPath ?? item.name} → ${item.toPath ?? ''}` };
  return { id: item.id, kind, detail: item.name };
}

/** What a group's card lists: what was made, or for a group held for Apply what is held. */
export function driveGroupLines(group: DriveChatChangeGroup, t: Translator['t'] = englishTranslator.t): DriveChangeLine[] {
  return group.status === 'PENDING' ? group.heldItems.map((item) => heldLine(item, t)) : group.items.map((item) => itemLine(item, t));
}

/** A group that waits for the owner's Apply. */
export const driveGroupNeedsYou = (group: DriveChatChangeGroup): boolean => group.status === 'PENDING';

/** A question the owner has yet to answer. */
export const driveQuestionNeedsYou = (question: DriveChatQuestion): boolean =>
  question.status === 'OPEN' || question.status === 'ANSWERING';

/** One side of an overwrite card: `/Receipts/may.pdf`, `1.2 MB`, who last wrote it, when. */
export function driveQuestionFacts(
  file: DriveChatQuestionFile,
  t: Translator['t'] = englishTranslator.t,
  locale: UiLanguage = 'en',
): { path: string; size: string; writer: string; when: string } {
  const { kind, sessionTitle } = file.lastWriter;
  const writer =
    kind === 'OWNER'
      ? t('drive.you')
      : sessionTitle
        ? t('drive.agentInSession', { title: sessionTitle })
        : kind === 'AGENT'
          ? t('drive.anAgent')
          : t('drive.anotherMachine');
  return { path: file.path, size: formatSize(file.sizeBytes), writer, when: formatWhen(file.modifiedAt, new Date(), t, locale) };
}

// ── The round button ────────────────────────────────────────────────────────────────────────────

/** What waits on the owner beyond the approvals the chats list counts: held groups and open questions. */
export function driveChangesNeedYou(groups: readonly DriveChatChangeGroup[], questions: readonly DriveChatQuestion[]): number {
  return groups.filter(driveGroupNeedsYou).length + questions.filter(driveQuestionNeedsYou).length;
}

// ── The marks ───────────────────────────────────────────────────────────────────────────────────

export type DriveMark = 'New' | 'Moved' | 'Renamed';

export function driveMarkLabel(mark: DriveMark, t: Translator['t'] = englishTranslator.t): string {
  switch (mark) {
    case 'New':
      return t('drive.markNew');
    case 'Moved':
      return t('drive.markMoved');
    case 'Renamed':
      return t('drive.markRenamed');
  }
}

const MARK_OF: Partial<Record<string, DriveMark>> = { NEW_FOLDER: 'New', NEW_FILE: 'New', MOVE: 'Moved', RENAME: 'Renamed' };

/**
 * The rows a Drive chat's groups left marked, entry id → mark: created, moved in or renamed by a group that is made
 * (not held, not undone), by an item that stood. A row a later item of the same entry changed again shows the latest.
 */
export function driveMarks(groups: readonly DriveChatChangeGroup[]): Map<string, { mark: DriveMark; key: string }> {
  const marks = new Map<string, { mark: DriveMark; key: string }>();
  const ordered = [...groups].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  for (const group of ordered) {
    if (group.status !== 'DONE') continue;
    for (const item of group.items) {
      const mark = MARK_OF[item.kind];
      if (mark && item.state === 'DONE') marks.set(item.entryId, { mark, key: `${item.id}` });
    }
  }
  return marks;
}

const SEEN_KEY = 'orbit.driveChat.seen';

/** The marks the owner has seen, kept on the device per account: an item id each. */
export function readSeenMarks(scope: string | null): ReadonlySet<string> {
  if (!scope || typeof localStorage === 'undefined') return new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(`${SEEN_KEY}.${scope}`) ?? '[]') as unknown;
    return new Set(Array.isArray(raw) ? raw.filter((id): id is string => typeof id === 'string') : []);
  } catch {
    return new Set();
  }
}

export function writeSeenMarks(scope: string | null, keys: readonly string[]): void {
  if (!scope || keys.length === 0 || typeof localStorage === 'undefined') return;
  const seen = new Set(readSeenMarks(scope));
  let added = false;
  for (const key of keys) {
    if (!seen.has(key)) {
      seen.add(key);
      added = true;
    }
  }
  if (!added) return;
  localStorage.setItem(`${SEEN_KEY}.${scope}`, JSON.stringify([...seen].slice(-500)));
}

export function writeSeenMark(scope: string | null, key: string): void {
  writeSeenMarks(scope, [key]);
}
