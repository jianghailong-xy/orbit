/**
 * The Drive chat on the web (project "Drive chat: manage files by talking to an agent", board
 * docs/mocks/drive-chat/01-board.html ② ⑤, owner Q1 A and Q3 A): the Wiki's chat host docked on Drive, configured by
 * what is Drive's — its words, its chats (`GET /api/drive/chats`, `POST /api/drive/chats`), the folder open as the
 * composer's first chip, and its own keys on the device for ✕ and the tab's chat, per account.
 *
 * The panel, the composer, the history and the round button are the Wiki's (WikiChatPanel, WikiChatFab, useChatHost);
 * only what differs is here.
 */
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import {
  DRIVE_CHAT_CLOUD_COPY,
  type DriveChatCloud,
  type DriveChatCreateAnswer,
  type DriveChatCreateBody,
  type DriveChatList,
  type DriveChatRow,
} from '@orbit/shared';
import { api } from '../api';
import { englishTranslator, type Translator } from './locale';
import { compatibleUuid } from './uuid';
import { routeId } from './idCodec';
import {
  WIKI_CHAT_NEW_PARAM,
  wikiChatFab,
  wikiChatShown,
  wikiChatShownFiles,
  type ChatHostList,
  type ChatHostStore,
  type WikiChatAttachments,
  type WikiChatCreate,
  type WikiChatFabCounts,
  type WikiChatRow,
} from './wikiChat';

// ── The words ───────────────────────────────────────────────────────────────────────────────────

export const DRIVE_CHAT_PLACEHOLDER = englishTranslator.t('drive.chatPlaceholder');
/** Shown under the empty state of a new chat while its box is empty; a press fills the box and sends nothing (board ②). */
export const DRIVE_CHAT_EXAMPLES = [
  englishTranslator.t('drive.chatExample1'),
  englishTranslator.t('drive.chatExample2'),
  englishTranslator.t('drive.chatExample3'),
] as const;
export const driveChatExamples = (t: Translator['t'] = englishTranslator.t): readonly string[] => [
  t('drive.chatExample1'),
  t('drive.chatExample2'),
  t('drive.chatExample3'),
];
export const DRIVE_CHAT_HISTORY = englishTranslator.t('drive.chatHistory');
export const DRIVE_CHAT_NO_HISTORY = englishTranslator.t('drive.chatNoHistory');
export const DRIVE_CHAT_UPDATED = englishTranslator.t('drive.chatUpdated');
/**
 * The grey line under the box (board drive-chat 03 ② ④, owner Q3 A): what a message carries — the folder open and the
 * rows selected — as `In Scans`, `In Scans · 3 files selected`; the top level names no folder. Null when there is nothing to say.
 */
export function driveChatScope(attachments: WikiChatAttachments, t: Translator['t'] = englishTranslator.t): string | null {
  const { page } = wikiChatShown(attachments);
  const n = wikiChatShownFiles(attachments)?.ids.length ?? 0;
  const selected = n === 0 ? null : t('drive.chatScopeFilesSelected', { count: n });
  if (page?.kind !== 'folder' || page.folderId === null) return selected;
  const where = t('drive.chatScopeInFolder', { folder: page.label });
  return selected ? `${where} · ${selected}` : where;
}

// ── Where it is kept ────────────────────────────────────────────────────────────────────────────

/** Drive's keys on the device, scoped by the account's id (✕ is remembered per account on this device). */
export const DRIVE_CHAT_STORE: ChatHostStore = {
  closed: 'orbit.driveChat.closed',
  open: 'orbit.driveChat.open',
  width: 'orbit.driveChat.width',
};

/** The panel's width on Drive until it is dragged (board ① table: 400, dragged 320 to half the window). */
export const DRIVE_CHAT_PANEL_WIDTH = 400;

// ── The chats read ──────────────────────────────────────────────────────────────────────────────

/** A Drive chat's row as the host's history and button read it: no cards, so no drafts. */
const hostRow = (row: DriveChatRow): WikiChatRow => ({
  sessionId: row.sessionId,
  title: row.title,
  status: row.status,
  open: row.open,
  completed: row.completed,
  working: row.working,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  lastActiveAt: row.lastActiveAt,
  drafts: 0,
  needsYou: row.needsYou,
});

/**
 * `GET /api/drive/chats` as the host reads a chats list: every new chat runs on Orbit Cloud, whose state (`cloud`) the
 * panel draws, and whose workspace (null before the first chat) it never picks from.
 */
export function driveChatHostList(list: DriveChatList): ChatHostList {
  return {
    workspace: list.workspace ? { ...list.workspace, eligible: true } : null,
    choices: [],
    cloud: list.cloud,
    fab: { needsYou: list.fab.needsYou, working: list.fab.working, updated: 0 },
    chats: list.chats.map(hostRow),
    more: list.more,
  };
}

export async function getDriveChats(page: { q?: string; offset?: number } = {}): Promise<ChatHostList> {
  const params = new URLSearchParams();
  const q = page.q?.trim();
  if (q) params.set('q', q);
  if (page.offset) params.set('offset', String(page.offset));
  const query = params.toString();
  return driveChatHostList(await api<DriveChatList>(`/drive/chats${query ? `?${query}` : ''}`));
}

export const driveChatsQuery = () =>
  queryOptions({
    queryKey: ['drive', 'chats'] as const,
    meta: { entities: ['drive'] },
    queryFn: () => getDriveChats(),
    staleTime: 15_000,
    refetchInterval: (query) => (query.state.data?.fab.working ? 10_000 : false),
  });

/** The history the title opens (Drive chats only, board ④ note 3): one page at a time, searched by title. */
export const driveChatHistoryQuery = (q: string) =>
  infiniteQueryOptions({
    queryKey: ['drive', 'chats', 'history', q] as const,
    meta: { entities: ['drive'] },
    initialPageParam: 0,
    queryFn: ({ pageParam }) => getDriveChats({ q, offset: pageParam }),
    getNextPageParam: (page, pages) => (page.more ? pages.reduce((n, one) => n + one.chats.length, 0) : undefined),
    staleTime: 15_000,
  });

/**
 * Which chat the panel opens on (board ②): the one that needs the owner, else the most recent open one, else a new chat.
 * A completed chat is not continued.
 */
export function driveChatToOpen(chats: readonly WikiChatRow[] | null | undefined): string {
  const rows = (chats ?? []).filter((chat) => chat.open && !chat.completed);
  return rows.find((chat) => chat.needsYou > 0)?.sessionId ?? rows[0]?.sessionId ?? WIKI_CHAT_NEW_PARAM;
}

/** The round button (board ⑤): the Wiki's four looks, its green check read as the drive's. */
export function driveChatFab(
  counts: WikiChatFabCounts | null | undefined,
  t: Translator['t'] = englishTranslator.t,
): ReturnType<typeof wikiChatFab> {
  const fab = wikiChatFab(counts);
  return fab.state === 'updated' ? { ...fab, label: t('drive.chatUpdated') } : fab;
}

// ── Sending ─────────────────────────────────────────────────────────────────────────────────────

/** The folder a message carries (board ② note 3): the chip's, unless it was crossed out; what is not shown is not sent. */
export function driveChatContext(attachments: WikiChatAttachments): { folderId: string | null; entryIds: string[] } | undefined {
  const { page } = wikiChatShown(attachments);
  const files = wikiChatShownFiles(attachments);
  const folder = page?.kind === 'folder' ? page : null;
  if (!folder && !files) return undefined;
  return { folderId: folder ? folder.folderId : null, entryIds: files ? [...files.ids] : [] };
}

/**
 * `POST /api/drive/chats`: the chat's session, its first turn filed under a UUID of ours. The folder chip shown goes as
 * `folderId` (null at the top level); none shown — crossed out, or not read yet — goes as `noFolder`, so the agent is
 * told of no folder rather than of the top level.
 */
export const createDriveChat = (
  body: Omit<WikiChatCreate, 'wikiContext'>,
  attachments: WikiChatAttachments,
  clientTurnId: string = compatibleUuid(),
): Promise<DriveChatCreateAnswer> => {
  const context = driveChatContext(attachments);
  const sent: DriveChatCreateBody = {
    text: body.content,
    clientTurnId,
    ...(context ? { folderId: context.folderId, ...(context.entryIds.length ? { entryIds: context.entryIds } : {}) } : { noFolder: true }),
    ...(body.attachmentIds?.length ? { attachmentIds: body.attachmentIds } : {}),
    ...(body.model !== undefined ? { model: body.model } : {}),
    ...(body.permissionMode !== undefined ? { permissionMode: body.permissionMode } : {}),
    ...(body.effort !== undefined ? { effort: body.effort } : {}),
    ...(body.fastMode !== undefined ? { fastMode: body.fastMode } : {}),
  };
  return api<DriveChatCreateAnswer>('/drive/chats', { method: 'POST', body: sent });
};

// ── Where it runs: the frames of cloud.state ────────────────────────────────────────────────────

/** Where a frame's link or button goes: an Orbit Cloud page, whose own flow does the work. */
export interface DriveChatFrameAction {
  label: string;
  /** The route it opens. */
  to: string;
  /** A button (setting Orbit Cloud up) rather than a link. */
  button: boolean;
}

/**
 * What a new Drive chat's panel draws for the list's `cloud` (board docs/mocks/drive-chat/02-runs-on-cloud.html b1–b6, c1):
 * the composer under the read-only "Runs on Orbit Cloud" line (READY, and ASLEEP with its note), or one message with
 * the one action that can solve it, and no composer. Nothing is offered where nothing helps: OFF, UNAVAILABLE and
 * UPDATING have no button.
 */
export type DriveChatFrame =
  | { kind: 'composer'; asleep: boolean }
  | { kind: 'message'; title: string; body: string | null; action: DriveChatFrameAction | null };

/** The sentence the server gave for a FAILED state, which names the cause last: `(CODE: message)`. */
const failedReason = (message: string): string => /\([A-Z0-9_]+: (.+)\)\.?$/su.exec(message)?.[1] ?? message;

export function driveChatFrame(
  cloud: Pick<DriveChatCloud, 'state' | 'runnerId' | 'reason'>,
  t: Translator['t'] = englishTranslator.t,
): DriveChatFrame {
  // The Orbit Cloud machine page, where Retry and the engines' sign-in are.
  const machine = cloud.runnerId ? `/settings/machines/${routeId(cloud.runnerId)}` : null;
  const open = (label: string): DriveChatFrameAction | null => (machine ? { label, to: machine, button: false } : null);
  switch (cloud.state) {
    case 'READY':
      return { kind: 'composer', asleep: false };
    case 'ASLEEP':
      return { kind: 'composer', asleep: true };
    case 'OFF':
      return { kind: 'message', title: t('drive.chatCloudOff'), body: null, action: null };
    case 'UNAVAILABLE':
      return { kind: 'message', title: t('drive.chatCloudUnavailable'), body: null, action: null };
    case 'UPDATING':
      return { kind: 'message', title: t('drive.chatCloudUpdating'), body: null, action: null };
    case 'NO_MODEL':
      return {
        kind: 'message',
        title: t('drive.chatCloudNoModelTitle'),
        body: t('drive.chatCloudNoModelBody'),
        action: open(t('drive.chatCloudAddModel')),
      };
    case 'NOT_PROVISIONED':
      return {
        kind: 'message',
        title: t('drive.chatCloudNotProvisionedTitle'),
        body: t('drive.chatCloudNotProvisionedBody'),
        action: { label: t('drive.chatCloudSetUp'), to: '/settings/machines/managed', button: true },
      };
    case 'FAILED': {
      const message = cloud.reason?.message ?? '';
      const removed = /Orbit Cloud is DELETING/u.test(message);
      const title = removed
        ? t('drive.chatCloudDeleting')
        : /Orbit Cloud is FENCING/u.test(message)
          ? t('drive.chatCloudFencing')
          : t('drive.chatCloudFailed');
      return { kind: 'message', title, body: message ? failedReason(message) : null, action: removed ? null : open(t('drive.chatCloudOpen')) };
    }
  }
}
