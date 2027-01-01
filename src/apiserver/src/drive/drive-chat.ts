import type { TurnSenderClient } from '../sessions/turn-sender-client';
import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Prisma, type ManagedRunner } from '@prisma/client';
import {
  DRIVE_CHAT_CLOUD_COPY,
  DRIVE_CHAT_CLOUD_FAILED,
  DRIVE_CHAT_CLOUD_NOT_PROVISIONED,
  DRIVE_CHAT_CLOUD_OFF,
  DRIVE_CHAT_CLOUD_UNAVAILABLE,
  DRIVE_CHAT_CLOUD_UPDATING,
  DRIVE_CHAT_CWD_V1,
  DRIVE_CHAT_ENGINE_UNSUPPORTED,
  DRIVE_CHAT_ENGINES,
  DRIVE_CHAT_WORK_DIR,
  ENGINE_CLI_NAMES,
  MODEL_UNAVAILABLE,
  driveChatEngineSupported,
  driveChatListPage,
  type DriveChatCloud,
  type DriveChatCloudState,
  type DriveChatCreateAnswer,
  type DriveChatList,
  type DriveChatListPage,
  type DriveChatRow,
  type DriveChatSeed,
  type DriveChatWorkspace,
} from '@orbit/shared';
import { readerOf, seenWhere, viewerFrom, type WorkReader } from '../auth/work-visibility';
import type { AuthCredential } from '../common/current-user.decorator';
import { isSessionGenerating } from '../common/session-generating';
import { isHeld } from '../common/session-release';
import { demandAnswer } from '../managed-runners/managed-runner-demand';
import {
  EVERY_ACCOUNT,
  MANAGED_RUNNER_ELIGIBILITY,
  enabledAccountsOnly,
  ownerAccountDisabled,
  type ManagedRunnerEligibility,
} from '../managed-runners/managed-runner-eligibility';
import { MANAGED_RUNNER_GATE, MANAGED_RUNNERS_OFF, type ManagedRunnerGate } from '../managed-runners/managed-runner-gate';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { assertManagedFirstSessionRuntime } from '../managed-runners/managed-runner-supply';
import { canEnsureOwnCloudMachine, defaultCloudMachine, noMachineReason } from '../managed-runners/team-machines';
import { PrismaService } from '../prisma/prisma.service';
import { loginsFor, RUNNER_LOGINS } from '../providers/runner-logins';
import { RUNNER_BEATS, runnerIsOnline } from '../runners/runner-presence';
import type { CreateSessionDto } from '../sessions/dto';
import { legacySessionStatus, LEGACY_STATUS_SELECT } from '../sessions/session-legacy-words';
import { turnStateOf } from '../sessions/session-turn-state';
import { SessionsService } from '../sessions/sessions.service';
import { DRIVE_CHAT_PURPOSE, VISIBLE_WORKSPACE } from '../workspaces/visible-workspace';
import { managedRunnerSeed } from '../workspaces/workspace-provider';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { readDriveChatContext } from './drive-chat-context';

const logger = new Logger('DriveChat');

/**
 * The Drive chat's user door (project "Drive chat: manage files by talking to an agent", board
 * docs/mocks/drive-chat/01-board.html), modelled on the wiki chat's (wiki/wiki-chat.ts): making a chat, and reading the
 * owner's chats with where a new one runs.
 *
 * A Drive chat is an ordinary session (`SessionsService.create`) opened by DRIVE_CHAT (`session.opened_by`), whose first
 * turn — the owner's words under the client's UUID, with the folder they had open and the items they selected as ids —
 * is filed in the transaction that makes it (`SessionsService.writeChat`), as a wiki chat's is. Each of its messages is
 * delivered with an `<orbit_drive_chat>` note (drive-chat-notes.ts). Everything else — title, list, approvals,
 * permission mode, the session page — is a session's.
 *
 * Where it runs (docs/drive-chat-runs-on-cloud.md, owner rulings O1 and O2): every new chat runs on the owner's Orbit
 * Cloud runner, in that runner's one Drive-chat workspace (Workspace.systemPurpose DRIVE_CHAT, workDir /home/orbit/Drive,
 * the mounted drive), which the first chat makes (`cloudWorkspace`). In a team that is the runner of the member whose chat
 * it is (managed-runners/team-machines.ts). A `workspaceId` in the body is accepted and ignored:
 * every shipped client sends its picker's choice. When the Cloud runner cannot take the chat, the create is a 409 that
 * says why (Rule 3, `readCloud`), never a fallback to another machine; asleep or on its way up, the chat is made and its
 * first message waits for the runner and wakes it (Rule 4). Chats made before keep their workspaces (Rule 5).
 *
 * Both routes are the owner's alone: a request with a session header is refused DRIVE_CHAT_OWNER_CHANNEL_ONLY.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** The name the owner's Drive-chat workspace is made with. It is listed nowhere the owner picks a workspace. */
export const DRIVE_CHAT_WORKSPACE_NAME = 'Drive';

/** The session columns a chat row and the round button's counts are read from. */
const CHAT_SELECT = {
  id: true,
  title: true,
  workspaceId: true,
  ...LEGACY_STATUS_SELECT,
  engineTurnActive: true,
  createdAt: true,
  updatedAt: true,
  lastTurnAt: true,
  completedAt: true,
} satisfies Prisma.SessionSelect;

type ChatSession = Prisma.SessionGetPayload<{ select: typeof CHAT_SELECT }>;

const WORKSPACE_SELECT = {
  id: true,
  name: true,
  runner: { select: { name: true, displayName: true, status: true, ...RUNNER_BEATS } },
} satisfies Prisma.WorkspaceSelect;

type WorkspaceRow = Prisma.WorkspaceGetPayload<{ select: typeof WORKSPACE_SELECT }>;

/** What the Rule 3 states read of the Cloud runner: its presence, and what it last reported of itself. */
const CLOUD_RUNNER_SELECT = {
  id: true,
  name: true,
  displayName: true,
  status: true,
  ...RUNNER_BEATS,
  capabilities: true,
  capabilitiesReportedAt: true,
  engines: true,
  defaultRemoved: true,
  ...RUNNER_LOGINS,
} satisfies Prisma.RunnerSelect;

type CloudRunner = Prisma.RunnerGetPayload<{ select: typeof CLOUD_RUNNER_SELECT }>;

/** The owner's Orbit Cloud runner as a new chat finds it (Rule 3): a state, and the refusal for one that cannot take it. */
interface CloudReading {
  state: DriveChatCloudState;
  reason?: { code: string; message: string };
  mapping: ManagedRunner | null;
  runner: CloudRunner | null;
}

/** The states a new chat is made in: up, or coming back by itself (Rule 4). */
const TAKES_A_CHAT: ReadonlySet<DriveChatCloudState> = new Set(['READY', 'ASLEEP']);

function refuseActingSession(actingSessionId: string | null, what: string): void {
  if (!actingSessionId) return;
  throw new ForbiddenException({
    code: 'DRIVE_CHAT_OWNER_CHANNEL_ONLY',
    message: `${what} is the account owner's, through an owner channel with no acting session: a session neither makes a `
      + 'Drive chat nor reads the Drive chats.',
  });
}

/** How the internal doors call `create`, never the HTTP body. */
export interface DriveChatCreateOptions {
  /**
   * A failed sync handed to a new chat (drive-sync-fix.ts) runs on the machine that ran the sync, the only one that can
   * read its source folder: on this workspace of the owner's, as a Drive chat made before Drive chats had a workspace of
   * their own does (Rule 5). Never the Drive-chat workspace, which is read as not there.
   */
  onWorkspace?: string;
  /** The member whose chat it is. */
  requestedById?: string;
}

@Injectable()
export class DriveChat {
  private readonly eligibility: ManagedRunnerEligibility;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    @Optional() @Inject(MANAGED_RUNNER_GATE) private readonly gate: ManagedRunnerGate = MANAGED_RUNNERS_OFF,
    @Optional() @Inject(MANAGED_RUNNER_RUNTIME) private readonly runtime: ManagedRunnerRuntime | null = null,
    @Optional() @Inject(MANAGED_RUNNER_ELIGIBILITY) rule?: ManagedRunnerEligibility,
  ) {
    this.eligibility = enabledAccountsOnly(rule ?? EVERY_ACCOUNT, prisma);
  }

  /**
   * `POST /api/drive/chats`: `{ text, clientTurnId, workspaceId?, folderId?, noFolder?, entryIds?, attachmentIds?, engine?,
   * model?, permissionMode?, effort?, fastMode? }`. `workspaceId` is accepted and ignored. `folderId` is the folder the
   * owner has open (null or absent for the top level), `entryIds` the items they selected; both are ids, read at
   * delivery. `noFolder: true` says the owner removed the folder chip: the first turn carries no folder and no
   * selection, as a later message without a driveContext does. The model, effort, speed and mode are the composer's;
   * an engine left out is the one the list's `cloud.seed` names, and one Drive chats do not run on (DRIVE_CHAT_ENGINES)
   * is refused DRIVE_CHAT_ENGINE_UNSUPPORTED.
   */
  async create(
    ownerId: string,
    body: unknown,
    actingSessionId: string | null,
    credential?: AuthCredential,
    options: DriveChatCreateOptions = {},
    /** The app the person opened it from (Session.openingSenderClient): first in the runner's queue. */
    senderClient?: TurnSenderClient,
  ): Promise<DriveChatCreateAnswer> {
    refuseActingSession(actingSessionId, 'Making a Drive chat');
    const input = (body !== null && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    if (typeof input.text !== 'string' || input.text.trim() === '') {
      throw new BadRequestException("text is the owner's first message, and it has to say something");
    }
    if (typeof input.clientTurnId !== 'string' || !UUID.test(input.clientTurnId)) {
      throw new BadRequestException('clientTurnId must be a UUID the client made for this message');
    }
    for (const field of ['workspaceId', 'engine', 'model', 'permissionMode', 'effort'] as const) {
      if (input[field] !== undefined && input[field] !== null && typeof input[field] !== 'string') {
        throw new BadRequestException(`${field} must be a string`);
      }
    }
    if (input.fastMode !== undefined && input.fastMode !== null && typeof input.fastMode !== 'boolean') {
      throw new BadRequestException('fastMode must be true or false');
    }
    if (input.noFolder !== undefined && typeof input.noFolder !== 'boolean') {
      throw new BadRequestException('noFolder must be true or false');
    }
    const noFolder = input.noFolder === true;
    if (noFolder && ((input.folderId !== undefined && input.folderId !== null) || input.entryIds !== undefined)) {
      throw new BadRequestException('noFolder sends no folder and no selection: leave folderId and entryIds out with it');
    }
    const attachmentIds = input.attachmentIds ?? [];
    if (!Array.isArray(attachmentIds) || attachmentIds.some((id) => typeof id !== 'string' || id === '')) {
      throw new BadRequestException('attachmentIds must be a list of the ids of files the owner uploaded');
    }
    const driveContext = noFolder
      ? null
      : readDriveChatContext({
          folderId: input.folderId ?? null,
          ...(input.entryIds !== undefined ? { entryIds: input.entryIds } : {}),
        });
    const named = typeof input.engine === 'string' && input.engine !== '' ? input.engine : null;
    let workspace: WorkspaceRow;
    let engine: Pick<CreateSessionDto, 'engine' | 'provider'> = named ? { engine: named } : {};
    if (options.onWorkspace) {
      // The machine a failed sync ran on (drive-sync-fix.ts): the chat runs there as a Drive chat on another workspace
      // does, outside every rule of the Drive-chat workspace.
      workspace = await this.ownedWorkspace(ownerId, options.onWorkspace);
    } else {
      const cloud = await this.readCloud(ownerId, options.requestedById ?? ownerId);
      if (!TAKES_A_CHAT.has(cloud.state) || !cloud.mapping) throw cloudRefusal(cloud);
      const seed = await this.seedOf(cloud.mapping);
      // An engine left out starts as the composer shows it: the seed's, which is always one Drive chats run on.
      if (!named) engine = { engine: seed.engine ?? undefined, provider: seed.provider };
      if (!driveChatEngineSupported(engine.engine)) throw engineUnsupported(engine.engine ?? null);
      workspace = await this.cloudWorkspace(ownerId, cloud.mapping.runnerId);
    }
    const dto: CreateSessionDto = {
      prompt: input.text,
      workspaceId: workspace.id,
      ...engine,
      ...(typeof input.model === 'string' ? { model: input.model } : {}),
      ...(typeof input.permissionMode === 'string' ? { permissionMode: input.permissionMode } : {}),
      ...(typeof input.effort === 'string' ? { effort: input.effort } : {}),
      ...(typeof input.fastMode === 'boolean' ? { fastMode: input.fastMode } : {}),
      ...(attachmentIds.length > 0 ? { attachmentIds: attachmentIds as string[] } : {}),
    } as CreateSessionDto;
    const session = await this.sessions.create(ownerId, dto, {
      credential,
      requestedById: options.requestedById,
      openedBy: 'DRIVE_CHAT',
      openingSenderClient: senderClient,
      // DriveSyncFix opens a chat with Orbit's own English diagnostic prompt via `onWorkspace`; never translate it.
      translate: !options.onWorkspace,
      driveChat: { clientTurnId: input.clientTurnId, driveContext },
    });
    const created = await this.prisma.session.findUniqueOrThrow({ where: { id: session.id }, select: CHAT_SELECT });
    return { sessionId: created.id, chat: chatRow(created, 0, chatTurnActive(created)), workspace: workspaceView(workspace) };
  }

  /**
   * `GET /api/drive/chats?q=&offset=&status=`: the owner's Drive-chat workspace and whether a new chat can start on
   * Orbit Cloud now (`cloud`, with what the composer starts from), the round button's counts over every open chat not
   * in Trash, and one page of the owner's Drive chats — Open first (the ones that need the owner, then the ones working,
   * then the one last spoken in), then Completed — 50 to a page. Never writes: the workspace is made by the first create.
   * `workspace` is null while the Cloud runner cannot take a chat, so a shipped client shows its old picker, sends its
   * pick and reads the refusal in the server's words.
   */
  async list(reader: WorkReader, actingSessionId: string | null, page: DriveChatListPage = {}): Promise<DriveChatList> {
    refuseActingSession(actingSessionId, 'Reading the Drive chats');
    const viewer = viewerFrom(reader);
    const { ownerId } = viewer;
    const chats = await this.prisma.session.findMany({
      where: { ...seenWhere(reader, 'session'), openedBy: 'DRIVE_CHAT', deletedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: CHAT_SELECT,
    });
    const open = chats.filter((chat) => isHeld(chat));
    // What an open chat waits on the owner for, as the session list counts it — the same rows, read by the same reader.
    const listed = await this.sessions.listRowsByIds(reader, open.map((chat) => chat.id));
    const approvals = new Map(listed.map((row) => [row.id, row.pendingApprovals ?? 0]));
    const rows = chats.map((chat) => chatRow(chat, isHeld(chat) ? (approvals.get(chat.id) ?? 0) : 0, chatTurnActive(chat)));
    const counted = rows.filter((row) => row.open);
    const cloud = await this.cloudView(ownerId, readerOf(viewer));
    const workspace = cloud.runnerId && TAKES_A_CHAT.has(cloud.state) ? await this.driveChatWorkspace(ownerId, cloud.runnerId) : null;
    return {
      workspace: workspace ? workspaceView(workspace) : null,
      workspaceFrom: workspace ? 'ORBIT_CLOUD' : null,
      cloud,
      fab: { needsYou: counted.reduce((sum, row) => sum + row.needsYou, 0), working: counted.some((row) => row.working) },
      ...driveChatListPage(rows, page),
    };
  }

  /**
   * The owner's Orbit Cloud runner as a new chat finds it (docs/drive-chat-runs-on-cloud.md Rule 3, S7e), read without
   * writing anything:
   *
   *   - OFF: managed runners are switched off on this server (managed-runner-gate.ts);
   *   - UNAVAILABLE: the account disabled, the server's managed environment unusable (the demand hook would answer
   *     `managed: false`), no mapping for an account the eligibility rule does not give one or for a member of a team no
   *     seat is left for (noMachineReason), or the mapping deleted, which ensure does not recreate;
   *   - NOT_PROVISIONED: no mapping yet for an account that can have one (the mapping is made at sign-in);
   *   - FAILED: exactly `managed && !comingBack` of the demand hook (FAILED with no next try, fencing, being deleted);
   *   - UPDATING: the runner is online, has reported its capabilities, and does not declare DRIVE_CHAT_CWD_V1;
   *   - READY when it is online, else ASLEEP: asleep, waking, waiting for capacity, or FAILED with a retry scheduled,
   *     which come back by themselves.
   */
  private async readCloud(ownerId: string, personId: string): Promise<CloudReading> {
    if (!this.gate.enabled) return { state: 'OFF', reason: { code: DRIVE_CHAT_CLOUD_OFF, message: DRIVE_CHAT_CLOUD_COPY.off }, mapping: null, runner: null };
    const mapping = await defaultCloudMachine(this.prisma, ownerId, personId);
    const runner = mapping
      ? await this.prisma.runner.findFirst({ where: { id: mapping.runnerId, ownerId }, select: CLOUD_RUNNER_SELECT })
      : null;
    const unavailable: CloudReading = {
      state: 'UNAVAILABLE',
      reason: { code: DRIVE_CHAT_CLOUD_UNAVAILABLE, message: DRIVE_CHAT_CLOUD_COPY.unavailable },
      mapping,
      runner,
    };
    if (!this.runtime?.available || (await ownerAccountDisabled(this.prisma, ownerId))) return unavailable;
    if (!mapping) {
      if (!(await this.eligibility.eligible(ownerId))) return unavailable;
      const none = await noMachineReason(this.prisma, ownerId, personId);
      if (none) return { ...unavailable, reason: { code: DRIVE_CHAT_CLOUD_UNAVAILABLE, message: none.message } };
      return {
        state: 'NOT_PROVISIONED',
        reason: { code: DRIVE_CHAT_CLOUD_NOT_PROVISIONED, message: DRIVE_CHAT_CLOUD_COPY.notProvisioned },
        mapping,
        runner,
      };
    }
    if (mapping.desiredState === 'DELETED' || mapping.managementState === 'DELETING' || mapping.managementState === 'DELETED' || !runner) {
      return unavailable;
    }
    const answer = demandAnswer(mapping);
    if (!answer.comingBack) {
      const why = answer.reason ? ` (${answer.reason.code}: ${answer.reason.message})` : '';
      return {
        state: 'FAILED',
        reason: { code: DRIVE_CHAT_CLOUD_FAILED, message: `${DRIVE_CHAT_CLOUD_COPY.failed}. Orbit Cloud is ${mapping.managementState}${why}.` },
        mapping,
        runner,
      };
    }
    const online = runnerIsOnline(runner);
    if (online && runner.capabilitiesReportedAt && !runner.capabilities.includes(DRIVE_CHAT_CWD_V1)) {
      return { state: 'UPDATING', reason: { code: DRIVE_CHAT_CLOUD_UPDATING, message: DRIVE_CHAT_CLOUD_COPY.updating }, mapping, runner };
    }
    return { state: online ? 'READY' : 'ASLEEP', mapping, runner };
  }

  /**
   * The list's `cloud`: the Rule 3 state, and for a runner that takes a chat, NO_MODEL when a chat on the seed would be
   * refused MODEL_UNAVAILABLE by the managed runner's first-session check (managed-runner-supply.ts), read the same way.
   */
  private async cloudView(ownerId: string, personId: string): Promise<DriveChatCloud> {
    const cloud = await this.readCloud(ownerId, personId);
    const seed = cloud.mapping && cloud.state !== 'UNAVAILABLE' ? await this.seedOf(cloud.mapping) : null;
    let { state, reason } = cloud;
    if (TAKES_A_CHAT.has(state) && seed && cloud.runner) {
      try {
        await assertManagedFirstSessionRuntime(this.prisma, {
          runnerId: cloud.runner.id,
          runtime: seed.engine ?? 'claude',
          bringsOwnCredentials: !seed.providerBuiltin,
          runner: loginsFor(cloud.runner, { ownerId, requestedById: personId }),
        });
      } catch (error) {
        const refusal = error instanceof ConflictException ? (error.getResponse() as { code?: unknown; message?: unknown }) : null;
        if (refusal?.code !== MODEL_UNAVAILABLE) throw error;
        state = 'NO_MODEL';
        reason = { code: MODEL_UNAVAILABLE, message: String(refusal.message) };
      }
    }
    const teamShared = cloud.mapping?.teamShared === true;
    const canEnsureOwnMachine = teamShared
      ? await canEnsureOwnCloudMachine(this.prisma, ownerId, personId, this.gate.enabled && !!this.runtime?.available)
      : undefined;
    return {
      state,
      runner: cloud.runner ? (cloud.runner.displayName || cloud.runner.name || null) : null,
      online: runnerIsOnline(cloud.runner),
      runnerId: cloud.mapping?.runnerId ?? null,
      ...(reason ? { reason } : {}),
      seed,
      ...(teamShared ? { teamShared: true, canEnsureOwnMachine } : {}),
    };
  }

  /**
   * What a new chat starts on unless the owner picks otherwise (docs/drive-chat-runs-on-cloud.md S4): the seed of a
   * workspace with no history on the managed runner (managedRunnerSeed), which the Drive-chat workspace always is — it
   * takes only Drive chats, and no seed counts those — so the first chat has it too. An engine Drive chats do not run on
   * is never offered: the floor (Claude Code) stands in for it.
   */
  private async seedOf(mapping: ManagedRunner): Promise<DriveChatSeed> {
    const seed = await managedRunnerSeed(this.prisma, mapping);
    const usable = driveChatEngineSupported(seed.engine)
      ? seed
      : { engine: DRIVE_CHAT_ENGINES[0], provider: DRIVE_CHAT_ENGINES[0], providerBuiltin: true, model: null };
    return { engine: usable.engine, provider: usable.provider, providerBuiltin: usable.providerBuiltin, model: usable.model ?? null, effort: null };
  }

  /** The live Drive-chat workspace of a Cloud runner, or null before the first chat made it. */
  private driveChatWorkspace(ownerId: string, runnerId: string): Promise<WorkspaceRow | null> {
    return this.prisma.workspace.findFirst({
      where: { ownerId, systemPurpose: DRIVE_CHAT_PURPOSE, runnerId, deletedAt: null },
      select: WORKSPACE_SELECT,
    });
  }

  /**
   * The runner's Drive-chat workspace, made on the first chat (docs/drive-chat-runs-on-cloud.md S2): on the managed
   * runner's runner, workDir the mounted drive, made by nothing on the machine (no autoCreateWorkDir, no git init, no
   * worktree). Made outside any transaction: a second create at the same moment meets the partial unique index (P2002)
   * and reads the row the first made, and a row left by a create that then failed is the one the next chat uses.
   */
  private async cloudWorkspace(ownerId: string, runnerId: string): Promise<WorkspaceRow> {
    const found = await this.driveChatWorkspace(ownerId, runnerId);
    if (found) return found;
    try {
      // With its machine row, which the legacy runner and workDir columns mirror (docs/workspace-machines-design.md
      // §3.3), in one transaction: no directory probe ever reaches this workspace to make one later.
      return await withTransactionRetry(this.prisma, async (tx) => {
        const made = await tx.workspace.create({
          data: {
            ownerId,
            name: DRIVE_CHAT_WORKSPACE_NAME,
            runnerId,
            workDir: DRIVE_CHAT_WORK_DIR,
            systemPurpose: DRIVE_CHAT_PURPOSE,
            autoCreateWorkDir: false,
            enableWorktree: false,
            autoInitGit: false,
          },
          select: WORKSPACE_SELECT,
        });
        await reconcileMachineFromWorkspace(tx, made.id);
        return made;
      }, loggedRetry(logger, 'driveChat.cloudWorkspace'));
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
      const raced = await this.driveChatWorkspace(ownerId, runnerId);
      if (!raced) throw error;
      return raced;
    }
  }

  /** A workspace an internal door named: the owner's, not deleted and not the Drive-chat workspace, or the plain 404. */
  private async ownedWorkspace(ownerId: string, workspaceId: string): Promise<WorkspaceRow> {
    const row = UUID.test(workspaceId)
      ? await this.prisma.workspace.findFirst({
          where: { id: workspaceId, ownerId, ...VISIBLE_WORKSPACE },
          select: WORKSPACE_SELECT,
        })
      : null;
    if (!row) throw new NotFoundException('no such workspace');
    return row;
  }
}

/** The 409 a Cloud runner that cannot take a new chat answers (Rule 3), in the server's words. */
function cloudRefusal(cloud: CloudReading): ConflictException {
  const reason = cloud.reason ?? { code: DRIVE_CHAT_CLOUD_UNAVAILABLE, message: DRIVE_CHAT_CLOUD_COPY.unavailable };
  return new ConflictException({ ...reason, cloudState: cloud.state });
}

/** An engine Drive chats do not run on (docs/drive-chat-runs-on-cloud.md S7c), refused before anything is made. */
export function engineUnsupported(engine: string | null): ConflictException {
  const name = (engine && (ENGINE_CLI_NAMES as Record<string, string>)[engine]) || engine || 'This engine';
  const offered = DRIVE_CHAT_ENGINES.map((each) => (ENGINE_CLI_NAMES as Record<string, string>)[each] ?? each).join(' or ');
  return new ConflictException({
    code: DRIVE_CHAT_ENGINE_UNSUPPORTED,
    message: `${name} cannot run a Drive chat: a Drive chat works in your Drive, and ${name} would load instructions and tools from files in it. Start it on ${offered}.`,
  });
}

function workspaceView(row: WorkspaceRow): DriveChatWorkspace {
  return {
    id: row.id,
    name: row.name,
    runner: row.runner?.displayName || row.runner?.name || null,
    online: runnerIsOnline(row.runner),
  };
}

/** A turn of the chat waits for a claim, or the engine is producing output for it. */
function chatTurnActive(chat: ChatSession): boolean {
  return turnStateOf(chat) === 'QUEUED' || isSessionGenerating(chat);
}

function chatRow(chat: ChatSession, needsYou: number, working: boolean): DriveChatRow {
  return {
    sessionId: chat.id,
    title: chat.title,
    status: legacySessionStatus(chat),
    open: isHeld(chat),
    completed: chat.completedAt !== null,
    working,
    needsYou,
    workspaceId: chat.workspaceId,
    createdAt: chat.createdAt.toISOString(),
    updatedAt: chat.updatedAt.toISOString(),
    lastActiveAt: (chat.lastTurnAt ?? chat.createdAt).toISOString(),
  };
}
