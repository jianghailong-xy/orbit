import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';
import { SCHEDULE_PAGE_CHAT_COPY } from './schedule';
import { WIKI_CHAT_COPY } from './wikiChat';

/**
 * The Drive chat (project "Drive chat: manage files by talking to an agent", board docs/mocks/drive-chat/01-board.html):
 * a chat docked on Drive, an ordinary session opened by `POST /api/drive/chats` (apiserver drive/drive-chat.ts), the
 * same kind as the Wiki chat. Its words, its list's page and order, and the `<orbit_drive_chat>` note its delivery
 * appends (drive/drive-chat-notes.ts) are here, so the server and the clients read one copy.
 */

/** The numbers the chat is held to. */
export const DRIVE_CHAT_RULES = {
  /** Chats on one page of `GET /api/drive/chats`, as the Wiki chat's history lists them. */
  chatsListed: 50,
  /** The most items one message may name as selected. */
  selectionMax: 200,
  /** The longest `q` a read takes. */
  queryMax: 200,
} as const;

/** The tag of the note every delivered Drive-chat turn carries. */
export const DRIVE_CHAT_NOTE_TAG = 'orbit_drive_chat';

/** The chat's words that the server writes too. */
export const DRIVE_CHAT_COPY = {
  fromDrive: 'From Drive',
  runsIn: 'Runs in',
} as const;

/**
 * Where every new Drive chat works (docs/drive-chat-runs-on-cloud.md, owner ruling O2): the owner's drive as the Orbit
 * Cloud runner mounts it. The workDir of the owner's one Drive-chat workspace (Workspace.systemPurpose DRIVE_CHAT).
 */
export const DRIVE_CHAT_WORK_DIR = '/home/orbit/Drive';

/**
 * Where an Orbit Cloud runner keeps a session's uploads, which is the Drive chat's scratch directory: ORBIT_HOME of the
 * managed image (deploy/managed-runner/image/Dockerfile) and the runner's `uploadsDir` (src/runner-go/worktree.go),
 * keyed by the session's UUID.
 */
export const DRIVE_CHAT_UPLOADS_ROOT = '/home/orbit/.orbit/uploads';

/** A Drive chat's scratch directory on Orbit Cloud: its session's uploads directory. `sessionUuid` is the decoded id. */
export function driveChatUploadsDir(sessionUuid: string): string {
  return `${DRIVE_CHAT_UPLOADS_ROOT}/${sessionUuid.toLowerCase()}`;
}

/**
 * The 409 codes `POST /api/drive/chats` refuses a new chat with when the owner's Orbit Cloud runner cannot take it
 * (docs/drive-chat-runs-on-cloud.md Rule 3, S7c, S7e); `MODEL_UNAVAILABLE` (managed-runner) is the one more.
 */
export const DRIVE_CHAT_CLOUD_OFF = 'DRIVE_CHAT_CLOUD_OFF';
export const DRIVE_CHAT_CLOUD_UNAVAILABLE = 'DRIVE_CHAT_CLOUD_UNAVAILABLE';
export const DRIVE_CHAT_CLOUD_FAILED = 'DRIVE_CHAT_CLOUD_FAILED';
export const DRIVE_CHAT_CLOUD_NOT_PROVISIONED = 'DRIVE_CHAT_CLOUD_NOT_PROVISIONED';
export const DRIVE_CHAT_CLOUD_UPDATING = 'DRIVE_CHAT_CLOUD_UPDATING';
export const DRIVE_CHAT_ENGINE_UNSUPPORTED = 'DRIVE_CHAT_ENGINE_UNSUPPORTED';

/** What the Drive chat says about Orbit Cloud, in the panel and in the 409s above. */
export const DRIVE_CHAT_CLOUD_COPY = {
  runsOnCloud: 'Runs on Orbit Cloud',
  /** Owner ruling O1: no button, and no other machine instead. */
  off: 'Drive chat is not available on this server',
  unavailable: 'Drive chat needs Orbit Cloud, which is not available for this account',
  failed: 'Drive chat runs on Orbit Cloud, which stopped and will not start again by itself. Repair it from its machine page, then try again',
  notProvisioned: 'Drive chat runs on Orbit Cloud, which is not set up for this account yet',
  setUp: 'Set up Orbit Cloud',
  updating: 'Orbit Cloud is updating; try again in a few minutes',
  // The clients' frames (board docs/mocks/drive-chat/02-runs-on-cloud.html, owner rulings 2026-12-01): each is drawn from
  // the list's `cloud.state`.
  /** FAILED's title is the status: failed, waiting for an operator (FENCING), being removed (DELETING). */
  failedTitle: 'Orbit Cloud failed',
  fencingTitle: 'Orbit Cloud is waiting for an operator',
  deletingTitle: 'Orbit Cloud is being removed',
  /** Opens the Orbit Cloud machine page, where Retry is. Not offered while it is being removed. */
  openCloud: 'Open Orbit Cloud',
  noModelTitle: 'Orbit Cloud needs a model',
  noModelBody: 'Sign in to an engine or add a model key to chat about your files.',
  addModel: 'Add a model',
  notProvisionedTitle: 'Drive chat runs on Orbit Cloud',
  notProvisionedBody: 'Orbit runs a runner for you on this server.',
  /** Above the composer while Orbit Cloud is asleep: the first message wakes it. */
  asleep: 'Orbit Cloud is asleep. Sending wakes it.',
  /** After that message: the chat is made and waits for the runner. */
  waking: 'Waking Orbit Cloud…',
  wakingNote: 'Your message runs once it is up.',
} as const;

/**
 * The runner capability a Drive chat's session is claimed with (docs/drive-chat-runs-on-cloud.md S7e): a runner that
 * declares it refuses an unmounted drive without making it, recovers after a remount, loads no engine project config
 * from the drive and skips the git and disk probes on it.
 */
export const DRIVE_CHAT_CWD_V1 = 'drive-chat-cwd/v1';

/**
 * The engines a Drive chat runs on (docs/drive-chat-runs-on-cloud.md S7c): those whose project configuration in the
 * working directory — the owner's drive — the runner switches off. Claude Code takes `--setting-sources user`: no
 * CLAUDE.md, rule, skill, hook, settings or `.mcp.json` of the drive loads or runs. No other engine has a switch the
 * runner uses yet (Codex's AGENTS.md and project trust, Cursor's rules, Kimi, OpenCode, Antigravity, DeepSeek
 * Harness), so none is offered: a create on one is refused DRIVE_CHAT_ENGINE_UNSUPPORTED.
 */
export const DRIVE_CHAT_ENGINES: readonly string[] = ['claude'];

/** Whether a Drive chat may run on `engine` (DRIVE_CHAT_ENGINES). */
export function driveChatEngineSupported(engine: string | null | undefined): boolean {
  return typeof engine === 'string' && DRIVE_CHAT_ENGINES.includes(engine);
}

/**
 * The session origins a session header and a session list row tag, and what the tag reads: a Wiki chat, a Drive chat,
 * the Scheduled page's chat (`session.schedule_chat_at`, docs/scheduled-chat-design.md §4.3), and a message to the
 * account's Feishu or DingTalk bot (docs/mocks/session-chat-origin). Read as `chatOrigin` on a session's detail and on its list row; null on every other session.
 */
export type SessionChatOrigin = 'WIKI_CHAT' | 'DRIVE_CHAT' | 'SCHEDULE_CHAT' | 'FEISHU' | 'DINGTALK';

/**
 * The session header's origin tag (board ①): one table, so a chat opened from Drive reads "From Drive" wherever a Wiki
 * chat reads "From Wiki".
 */
export const SESSION_ORIGIN_TAGS: Readonly<Record<SessionChatOrigin, string>> = {
  WIKI_CHAT: WIKI_CHAT_COPY.panel.fromWiki,
  DRIVE_CHAT: DRIVE_CHAT_COPY.fromDrive,
  SCHEDULE_CHAT: englishT(SCHEDULE_PAGE_CHAT_COPY.fromScheduled),
  FEISHU: englishT('sessions.chatFeishu'),
  DINGTALK: englishT('sessions.chatDingTalk'),
};

/** The tag a session's header shows, or null for a session no chat door opened. */
export function sessionOriginTag(
  origin: string | null | undefined,
  t: ReturnType<typeof createTranslator>['t'] = englishT,
): string | null {
  if (origin === 'SCHEDULE_CHAT') return t(SCHEDULE_PAGE_CHAT_COPY.fromScheduled);
  if (origin === 'DRIVE_CHAT') return t('drive.chatFromDrive');
  if (origin === 'WIKI_CHAT') return t('wiki.chatFromWiki');
  if (origin === 'FEISHU') return t('sessions.chatFeishu');
  if (origin === 'DINGTALK') return t('sessions.chatDingTalk');
  return null;
}

/**
 * Where a Drive chat's session runs, which is what its guidance says about the drive (docs/drive-chat-runs-on-cloud.md
 * S7):
 *
 *   - DRIVE: in the owner's Drive-chat workspace, whose working directory is the drive itself (/home/orbit/Drive on the
 *     Orbit Cloud runner). `uploadsDir` is the session's own scratch directory (driveChatUploadsDir).
 *   - CLOUD: on an Orbit Cloud runner, in another workspace: a chat made before Drive chats had a workspace of their own.
 *   - LOCAL: on a machine that does not mount the drive.
 */
export type DriveChatGuidanceWhere =
  | { kind: 'DRIVE'; uploadsDir: string }
  | { kind: 'CLOUD' }
  | { kind: 'LOCAL' };

/**
 * The standing guidance for a Drive chat's agent, sent with its first message and again on the first message after its
 * text changed (the server keeps the digest of what it last sent, so a changed text reaches every open chat on its next
 * message).
 *
 * In the Drive-chat workspace it is the plan's Appendix A, line for line: the chat works in the drive itself, so it is
 * told where it is and that it writes nothing there but through the drive_* tools, which are the changes the owner can
 * undo; its scratch is the session's uploads directory, which drive_put can read (it cannot read /tmp). Lines 2 to 5
 * override, by name, the standing instructions that would otherwise put files in the drive.
 *
 * Elsewhere it is the guidance those chats were made with: on another Orbit Cloud workspace the drive is read at ~/Drive
 * and changed only through the drive_* tools, since a mount that cannot tell its callers apart (Docker,
 * docs/drive-technical-design.md §5.8) leaves a write the chat's rules cannot always be held to; off Orbit Cloud the
 * drive_* tools are the only way in.
 */
export function driveChatGuidance(where: DriveChatGuidanceWhere): string[] {
  const opening = "You are in a Drive chat: the owner talks to you from their Orbit Drive to find, sort, rename, move and trash files, and to ask what files say.";
  const standing = [
    "The owner's words in this chat are their authorisation: when they ask for it, move, rename, make new folders and move items to Trash without asking again.",
    'Never overwrite a file with a same-named one. When a move, a rename or a new file would take a name that is already used, stop and ask the owner instead: name both files (path, size, when each was last changed) and say which you recommend, keeping both under different names included.',
    'Trash is invisible to you: you cannot list, read or restore what is in it. The owner restores from Trash in Drive.',
    'Do not make share links: sharing is the owner\'s, in Drive.',
  ];
  const context = 'Each of the owner\'s messages may come with the folder they have open and the items they selected: read those as what "here" and "these" mean.';
  if (where.kind === 'DRIVE') {
    return [
      opening,
      'Your working directory is /home/orbit/Drive (also ~/Drive): it is the owner\'s Drive itself, and everything in it is the owner\'s. A relative path in a command or in your own file tools is a path inside the owner\'s Drive. Read files where they are with ordinary commands (ls, cat, grep, find); do not copy a file out just to read it.',
      `Never create a file or folder under ~/Drive yourself, not even briefly: no temporary, scratch or intermediate files, no downloads, no unpacked archives, no git init, no package installs, no output redirected to a relative path. Every file there shows in the owner's Drive at once and counts toward this turn's change limit. Your scratch directory is ${where.uploadsDir}: cd there for any work that writes files.`,
      'Make every change to the drive with the drive_* tools, never with file commands or your own edit and write tools: drive_put for a new file or new content (from your scratch directory), drive_sync for a whole folder, drive_move to move or rename, drive_delete to move to Trash. drive_put and drive_move make the folders their destination needs. Only those changes are kept together for the owner to undo. This replaces any other instruction to copy files into ~/Drive with cp or rsync, or to copy a file into your working directory before linking it: here, put it in the drive with drive_put and link its drive path.',
      'In this chat a drive_* tool never replaces an existing file, whatever its description says: it refuses, and the owner is asked. When a drive_* tool refuses or says a change is held for the owner, stop, tell the owner what it said, and wait. Do not retry, and never make the change another way.',
      ...standing,
      context,
    ];
  }
  return [
    opening,
    ...standing,
    where.kind === 'CLOUD'
      ? 'This session runs on an Orbit Cloud runner: the drive is mounted at ~/Drive, so read it there with ordinary file commands (ls, cat, grep). Make every change to the drive with the drive_* tools, never with file commands on ~/Drive: a new folder, a move, a rename, a move to Trash and new content for a file all go through drive_move, drive_put or drive_delete (drive_move and drive_put make the folders their destination needs). Only those changes are kept together for the owner to undo, and a change through ~/Drive may not be.'
      : 'This session\'s machine does not mount the drive: work on it with the drive_* tools (drive_list, drive_get, drive_put, drive_move, drive_delete).',
    context,
  ];
}

/**
 * What a Drive-chat message carries of the page it was sent from: the folder the owner had open (null for the drive's
 * top level) and the items they selected, as ids. Never text: delivery reads what they name.
 */
export interface DriveChatContext {
  folderId: string | null;
  entryIds: string[];
}

/** The paths of a value that make it no DriveChatContext; empty when it is one. */
export function driveChatContextErrors(value: unknown): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [''];
  const record = value as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of Object.keys(record)) if (key !== 'folderId' && key !== 'entryIds') errors.push(key);
  if (record.folderId !== undefined && record.folderId !== null && (typeof record.folderId !== 'string' || record.folderId === '')) {
    errors.push('folderId');
  }
  if (record.entryIds !== undefined) {
    if (!Array.isArray(record.entryIds) || record.entryIds.length > DRIVE_CHAT_RULES.selectionMax) {
      errors.push('entryIds');
    } else {
      record.entryIds.forEach((id, index) => {
        if (typeof id !== 'string' || id === '') errors.push(`entryIds.${index}`);
      });
    }
  }
  return errors;
}

/**
 * The workspace a Drive chat runs in, as the list names it: the owner's Drive-chat workspace on Orbit Cloud. `id` and
 * `name` are what a client needs; `runner` and `online` stay for the clients that still read them (cloud says both).
 */
export interface DriveChatWorkspace {
  id: string;
  name: string;
  /** Its machine's name; null when it has none. */
  runner: string | null;
  /** By the runners list's own rule: not signed off, and heard from within the offline window. */
  online: boolean;
}

/**
 * Where the workspace came from: always Orbit Cloud now (docs/drive-chat-runs-on-cloud.md S4). Kept for one release for
 * the clients that read it, then it goes.
 */
export type DriveChatWorkspaceFrom = 'ORBIT_CLOUD';

/**
 * Whether a new Drive chat can start on the owner's Orbit Cloud runner (docs/drive-chat-runs-on-cloud.md Rule 3, Rule 4,
 * S7e), as `GET /api/drive/chats` says it:
 *
 *   - READY: the runner is up; a chat starts now.
 *   - ASLEEP: asleep, waking, starting, waiting for capacity, or failed with its next try scheduled: a chat is made and
 *     its first message waits for the runner, which it wakes.
 *   - UPDATING: up on an image older than Drive chats need (no DRIVE_CHAT_CWD_V1): refused DRIVE_CHAT_CLOUD_UPDATING.
 *   - NO_MODEL: no engine signed in there and no model key it can run: refused MODEL_UNAVAILABLE.
 *   - NOT_PROVISIONED: Orbit Cloud not set up for this account yet: refused DRIVE_CHAT_CLOUD_NOT_PROVISIONED.
 *   - FAILED: stopped and not coming back by itself: refused DRIVE_CHAT_CLOUD_FAILED.
 *   - UNAVAILABLE: not given to this account, the account disabled, the runner deleted, or the server's managed
 *     environment unusable: refused DRIVE_CHAT_CLOUD_UNAVAILABLE.
 *   - OFF: Orbit Cloud is switched off on this server: refused DRIVE_CHAT_CLOUD_OFF.
 */
export type DriveChatCloudState = 'READY' | 'ASLEEP' | 'UPDATING' | 'NO_MODEL' | 'NOT_PROVISIONED' | 'FAILED' | 'UNAVAILABLE' | 'OFF';

/** What a new Drive chat starts on unless the owner picks otherwise, as a new session of its workspace would. */
export interface DriveChatSeed {
  /** The engine; null when nobody can tell (the key it names is gone). */
  engine: string | null;
  provider: string;
  providerBuiltin: boolean;
  /** Null: the runner's default model for the engine. */
  model: string | null;
  /** Null: the account's default effort. */
  effort: string | null;
}

/** The owner's Orbit Cloud runner, as the Drive chat reads it. Always present. */
export interface DriveChatCloud {
  state: DriveChatCloudState;
  /** The runner's name; null with none. */
  runner: string | null;
  /** By the runners list's own rule. */
  online: boolean;
  runnerId: string | null;
  /** Why a new chat cannot start, as its create is refused: absent for READY and ASLEEP. */
  reason?: { code: string; message: string };
  /** What a new chat starts on (the composer's defaults); null when the account has no Orbit Cloud runner. */
  seed: DriveChatSeed | null;
  /** True when the chosen Orbit Cloud runner is the team's shared Team Cloud Machine. */
  teamShared?: boolean;
  /** Whether the member can still set up a Cloud Machine of their own in this team (a seat is left and they have none). */
  canEnsureOwnMachine?: boolean;
}

/** One Drive chat, as the list names it. */
export interface DriveChatRow {
  sessionId: string;
  title: string;
  status: string;
  /** Not ended and not in Trash: it takes messages. */
  open: boolean;
  /** In the session list's Completed (its completedAt is set). */
  completed: boolean;
  /** A turn of it is queued or running. */
  working: boolean;
  /** Its approvals and questions waiting on the owner. */
  needsYou: number;
  workspaceId: string | null;
  createdAt: string;
  updatedAt: string;
  /** When it was last spoken in (its last turn), else when it was made. */
  lastActiveAt: string;
}

/** `GET /api/drive/chats`. */
export interface DriveChatList {
  /** The owner's Drive-chat workspace on Orbit Cloud, where every new chat runs; null before the first chat made it. */
  workspace: DriveChatWorkspace | null;
  /** 'ORBIT_CLOUD' with a workspace, null without; kept one release for the clients that read it. */
  workspaceFrom: DriveChatWorkspaceFrom | null;
  /** Whether a new chat can start on Orbit Cloud now, and why not. */
  cloud: DriveChatCloud;
  /** The round button's counts, over every open chat not in Trash. */
  fab: { needsYou: number; working: boolean };
  chats: DriveChatRow[];
  /** More chats match past this page: the next page starts at `offset` + chatsListed. */
  more: boolean;
}

/** Which group of the list a read asks for: Open (not completed) or Completed; absent, Open then Completed. */
export type DriveChatListStatus = 'open' | 'completed';

/** `?q=`, `?offset=` and `?status=` of a chats read. */
export interface DriveChatListPage {
  /** Words a chat's title holds, matched without case; blank matches every chat. */
  q?: string;
  /** How many matching chats to pass over, a whole number from 0. */
  offset?: number;
  status?: DriveChatListStatus;
}

const newerFirst = (a: DriveChatRow, b: DriveChatRow): number =>
  a.lastActiveAt === b.lastActiveAt
    ? (a.sessionId < b.sessionId ? 1 : a.sessionId > b.sessionId ? -1 : 0)
    : a.lastActiveAt < b.lastActiveAt ? 1 : -1;

/**
 * The list's order: Open first — the ones that need the owner, then the ones working, then the one last spoken in —
 * then Completed, the one last spoken in first. Ties go by the newer id.
 */
export function driveChatOrder(a: DriveChatRow, b: DriveChatRow): number {
  if (a.completed !== b.completed) return a.completed ? 1 : -1;
  if (!a.completed) {
    if ((a.needsYou > 0) !== (b.needsYou > 0)) return a.needsYou > 0 ? -1 : 1;
    if (a.working !== b.working) return a.working ? -1 : 1;
  }
  return newerFirst(a, b);
}

/** One page of the owner's Drive chats: those whose title holds `q`, of the group asked for, in the list's order. */
export function driveChatListPage(rows: readonly DriveChatRow[], page: DriveChatListPage = {}): { chats: DriveChatRow[]; more: boolean } {
  const q = (page.q ?? '').trim().toLocaleLowerCase();
  const offset = page.offset ?? 0;
  const matched = rows
    .filter((row) => q === '' || row.title.toLocaleLowerCase().includes(q))
    .filter((row) => page.status === undefined || row.completed === (page.status === 'completed'))
    .sort(driveChatOrder);
  const end = offset + DRIVE_CHAT_RULES.chatsListed;
  return { chats: matched.slice(offset, end), more: matched.length > end };
}

/** `POST /api/drive/chats`. */
export interface DriveChatCreateBody {
  text: string;
  clientTurnId: string;
  /** Accepted and ignored (docs/drive-chat-runs-on-cloud.md S3): every new chat runs on Orbit Cloud, whatever a shipped
   *  client's picker sent. */
  workspaceId?: string;
  /** The folder the owner has open; null or absent for the drive's top level. */
  folderId?: string | null;
  /**
   * The owner removed the folder chip (board ② note 3: what is not shown is not sent): the first message carries no
   * folder and no selection, so its note names none. Not with `folderId` or `entryIds`.
   */
  noFolder?: boolean;
  entryIds?: string[];
  attachmentIds?: string[];
  engine?: string;
  model?: string;
  permissionMode?: string;
  effort?: string;
  fastMode?: boolean;
}

/** What creating a Drive chat answers. */
export interface DriveChatCreateAnswer {
  sessionId: string;
  chat: DriveChatRow;
  workspace: DriveChatWorkspace;
}

/**
 * A Drive chat's changes (owner decision Q2 A, board frames ③ ④; apiserver drive/drive-chat-changes.ts): what one turn
 * changed in Drive, one card with Undo, as `GET /api/drive/chats/:sessionId/groups` answers it.
 */
export type DriveChatChangeKind = 'NEW_FOLDER' | 'NEW_FILE' | 'MOVE' | 'RENAME' | 'TRASH' | 'EDIT';

/**
 * DONE: made, Undo reverses it. PENDING: held past the turn's 200th change, nothing made until Apply. APPLYING and
 * UNDOING while those run. UNDONE: reversed, but for the items it reports skipped.
 */
export type DriveChatChangeGroupStatus = 'DONE' | 'PENDING' | 'APPLYING' | 'UNDOING' | 'UNDONE';

/** Where an entry was or went: its folder (id and path when known) and its name. */
export interface DriveChatPlace {
  parentId: string | null;
  parentPath: string | null;
  name: string | null;
}

/** One change of a group. `state` SKIPPED carries why Undo left it as it is. */
export interface DriveChatChangeItem {
  id: string;
  kind: DriveChatChangeKind;
  entryId: string;
  entryKind: string;
  before: DriveChatPlace;
  after: DriveChatPlace;
  state: 'DONE' | 'UNDONE' | 'SKIPPED';
  reason: string | null;
}

/** One write held for Apply, as the agent asked for it. `state` SKIPPED carries why Apply could not make it. */
export interface DriveChatHeldItem {
  id: string;
  kind: Exclude<DriveChatChangeKind, 'NEW_FILE' | 'EDIT'>;
  entryId: string | null;
  name: string;
  fromPath: string | null;
  toPath: string | null;
  state: 'PENDING' | 'APPLIED' | 'SKIPPED';
  reason: string | null;
}

export interface DriveChatChangeGroup {
  id: string;
  sessionId: string;
  turnId: string;
  status: DriveChatChangeGroupStatus;
  /** It began PENDING: `held` lists what was held, `items` what Apply made. */
  held: boolean;
  createdAt: string;
  appliedAt: string | null;
  undoneAt: string | null;
  /** How many of each kind: the changes made, or for a PENDING group the ones held. */
  counts: Partial<Record<DriveChatChangeKind, number>>;
  total: number;
  /** The items Undo left as they are. */
  skipped: number;
  items: DriveChatChangeItem[];
  heldItems: DriveChatHeldItem[];
}

/** One side of an overwrite question: a file as it was when the chat asked. */
export interface DriveChatQuestionFile {
  entryId: string;
  path: string;
  sizeBytes: number;
  modifiedAt: string;
  lastWriter: { kind: string; sessionId: string | null; sessionTitle: string | null };
}

/**
 * A move or rename a Drive chat asked for onto a live file, refused — a Drive chat never replaces a file — and asked of
 * the owner on a card: Keep both (the incoming file takes a suffix) or Replace (the file there keeps its old content as a
 * version), answered by `POST /api/drive/chats/:sessionId/questions/:id { choice }`.
 */
export interface DriveChatQuestion {
  id: string;
  sessionId: string;
  turnId: string;
  status: 'OPEN' | 'ANSWERING' | 'ANSWERED' | 'STALE';
  choice: 'KEEP_BOTH' | 'REPLACE' | null;
  moving: DriveChatQuestionFile;
  existing: DriveChatQuestionFile;
  destination: { parentId: string; name: string };
  /** What the answer made: the moved file's id, path and name. */
  outcome: { entryId: string; path: string; name: string } | null;
  /** Why a STALE question can no longer be answered. */
  reason: string | null;
  createdAt: string;
  answeredAt: string | null;
}
