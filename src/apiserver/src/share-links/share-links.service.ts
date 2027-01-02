import { randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RunEventType } from '@orbit/shared';
import { seenAmong } from '../auth/work-places';
import { viewerFrom, type WorkReader } from '../auth/work-visibility';
import { accountPreviewHost, PREVIEW_ACCOUNT_SITE, previewSignupSite } from '../preview/preview-domain';
import { NOT_PUBLIC, publicRouteWhere } from '../managed-runners/sandbox-preview';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { LEGACY_STATUS_SELECT } from '../sessions/session-legacy-words';
import { withSessionState } from '../sessions/session-state';
import { assertEngineSession } from '../sessions/engine-session';
import { WikiDocs } from '../wiki/wiki-docs';
import { currentWikiRollout, wikiDisabledError, wikiOnFor } from '../wiki/wiki-rollout';
import { documentsDisabledError, documentsEnabled } from '../drive/drive-switch';
import type { PutShareLinkDto } from './dto';
import { askShareCounts, type AskShareCounts, publicAskAttachmentWhere, type PublicAsk, readPublicAsk } from './public-ask';
import {
  effectiveProjectInclude,
  projectShareCounts,
  type ProjectConversation,
  type ProjectScope,
  type ProjectShareCounts,
  type PublicProject,
  readProjectScope,
  readPublicProject,
  publicProjectAttachmentWhere,
  readPublicProjectConversation,
  readPublicProjectTask,
} from './public-project';
import {
  type PublicTask,
  readPublicTask,
  publicTaskAttachmentWhere,
  readPublicTaskRun,
  taskShareCounts,
  type TaskShareCounts,
} from './public-task';
import {
  type PublicWiki,
  type PublicWikiDoc,
  readPublicWiki,
  readPublicWikiDoc,
  wikiShareCounts,
  type WikiShareCounts,
  wikiSpaceName,
} from './public-wiki';
import {
  linkNotFound,
  linkState,
  mergeInclude,
  resolveInclude,
  SHARE_ROOT_KINDS,
  type ShareInclude,
  type ShareLinkState,
  type ShareLinkStateReason,
  type ShareRootKind,
} from './share-link';

/** The column each kind of root is in. */
const ROOT_COLUMN = {
  SESSION: 'sessionId',
  TASK: 'taskId',
  PROJECT: 'projectId',
  WIKI: 'wikiSpaceId',
  DRIVE_FILE: 'driveEntryId',
  ASK: 'helpAskId',
} as const satisfies Record<ShareRootKind, keyof Prisma.ShareLinkUncheckedCreateInput>;

/** The column a root of each kind is named by, as a `where`/`data` fragment. */
function rootColumn(kind: ShareRootKind, id: string): Partial<Record<(typeof ROOT_COLUMN)[ShareRootKind], string>> {
  return { [ROOT_COLUMN[kind]]: id };
}

/**
 * The kinds `GET /share-links` answers when the request names none: the three every client had
 * before wiki links. A shipped app decodes a link's kind into a closed set and fails the whole list
 * on one it does not know, so a kind added later reaches a client only once it asks for it by name.
 */
const LISTED_BY_DEFAULT: readonly ShareRootKind[] = ['SESSION', 'TASK', 'PROJECT'];

/** Every read of a link takes the row and its root's minimal projection, in one query. */
const LINK_SELECT = {
  id: true,
  // Read to scope what a link opens to its owner's rows, never written out.
  ownerId: true,
  token: true,
  sessionId: true,
  taskId: true,
  projectId: true,
  wikiSpaceId: true,
  driveEntryId: true,
  driveVersionId: true,
  helpAskId: true,
  include: true,
  expiresAt: true,
  revokedAt: true,
  revokedReason: true,
  viewCount: true,
  lastViewedAt: true,
  createdAt: true,
  updatedAt: true,
  session: {
    select: {
      ...LEGACY_STATUS_SELECT,
      id: true, title: true, completedAt: true, archivedAt: true, deletedAt: true,
    },
  },
  task: { select: { id: true, title: true, status: true } },
  project: { select: { id: true, title: true, status: true } },
  // The address is read to name the space by its repository's last part, never written out.
  // `deletedAt`: a wiki in Trash pauses its link, as a session in Trash does (contract `space.trash`).
  wikiSpace: { select: { id: true, slug: true, title: true, repoUrlNorm: true, deletedAt: true } },
  // A drive file in Trash pauses its link. `currentVersionId` says whether the version it is pinned to is still the file's.
  driveEntry: { select: { id: true, name: true, trashedAt: true, currentVersionId: true } },
  helpAsk: { select: { id: true, title: true } },
} satisfies Prisma.ShareLinkSelect;

type LinkRow = Prisma.ShareLinkGetPayload<{ select: typeof LINK_SELECT }>;

/** Whether a link's root is in Trash: a session, or a wiki (contract `space.trash`). Its link is paused until it is restored. */
const rootInTrash = (row: LinkRow): boolean =>
  row.session?.deletedAt != null || row.wikiSpace?.deletedAt != null || row.driveEntry?.trashedAt != null;

/** A token is 32 characters; anything much longer is not one, and is not worth an index probe. */
const MAX_TOKEN_LENGTH = 256;
/** How many times opening a link re-reads after losing a race for the root's one open slot. */
const OPEN_ATTEMPTS = 3;

/** A root as the owner's list and the dialog show it — enough to name it and say where it stands. A
 *  wiki space has no status; its slug is the owner's address for it (`/wiki/<slug>`). */
export type ShareRootSummary =
  | { id: string; title: string; status: string; lifecycleState: string; completedAt: Date | string | null }
  | { id: string; title: string; status: string }
  /** A conversation with the assistant. */
  | { id: string; title: string }
  | { id: string; title: string; slug: string }
  /** A drive file: its name, and whether the version the link is pinned to is the file's current one. */
  | { id: string; title: string; pinnedIsCurrent: boolean }
  /** A public sandbox preview route: its sandbox, port, and HTTPS URL. */
  | { id: string; title: string; port: number; url: string };

/** How much a session link's two layers hold: Messages, and Tool calls and output. */
export interface SessionShareCounts {
  messages: number;
  toolCalls: number;
}

/** One link as its owner sees it (contract §5). */
export interface ShareLinkView {
  id: string;
  kind: ShareRootKind | 'PREVIEW' | 'SERVICE';
  token: string;
  include: Required<ShareInclude>;
  expiresAt: Date | null;
  revokedAt: Date | null;
  viewCount: number;
  lastViewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  state: ShareLinkState;
  stateReason: ShareLinkStateReason | null;
  root: ShareRootSummary;
}

/** What a token opens, once the public door has decided it opens anything. */
export interface OpenLink {
  id: string;
  /** Whose link it is — what the reads behind it are scoped to. Never part of an answer. */
  ownerId: string;
  kind: ShareRootKind;
  /** The layers in effect: on a project link, Comments & files and Conversations only under Task
   *  pages (public-project.ts effectiveProjectInclude). */
  include: Required<ShareInclude>;
  sharedAt: Date;
  /** When the link stops opening anything by itself, if ever: what a viewer stream rechecks at (§5 of
   *  docs/session-viewer-stream-design.md). */
  expiresAt: Date | null;
  /** Set for a session root: the transcript the link serves. */
  sessionId: string | null;
  /** Set for a drive file root: the version the link serves, whatever the file holds now. */
  driveVersionId: string | null;
  /** Set for a task, a project or a wiki root (public-task.ts / public-project.ts / public-wiki.ts
   *  project it further). A wiki's title is its name (`wikiSpaceName`), and it has no status. */
  root: { id: string; title: string; status?: string } | null;
}

/** What a conversation's page carries besides its transcript: under a task link, the task it is a
 *  run of (T6); under a project link, the project, the task (null for the coordinator) and the
 *  link's scope, for the page's breadcrumb and links. */
export type ConversationContext =
  | { task: { id: string; title: string; runs: { sessionId: string }[] } }
  | (ProjectConversation & { scope: ProjectScope });

function kindOf(row: { sessionId: string | null; taskId: string | null; wikiSpaceId: string | null; driveEntryId: string | null; helpAskId: string | null }): ShareRootKind {
  if (row.sessionId) return 'SESSION';
  if (row.driveEntryId) return 'DRIVE_FILE';
  if (row.helpAskId) return 'ASK';
  if (row.taskId) return 'TASK';
  if (row.wikiSpaceId) return 'WIKI';
  return 'PROJECT';
}

/** Whether two sets of stored choices say the same thing, whatever order their keys are in. */
function sameChoices(left: ShareInclude, right: ShareInclude): boolean {
  const keys = new Set([...Object.keys(left), ...Object.keys(right)] as (keyof ShareInclude)[]);
  return [...keys].every((key) => left[key] === right[key]);
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * Public links: one row per link in `share_link` (migration 0306), one root per row — a session, a
 * task, a project or a wiki space (0403). The owner's half opens, changes, lists and ends them; the
 * public half turns a token into what it opens, or into the one 404 a dead link answers with.
 * docs/share-links-design.md §3–§5 and §10 are the contract.
 *
 * Every write is its own statement (db-write-inventory STATEMENT_UNITS). What would otherwise need a
 * transaction — two requests opening the same root at once — is settled by the partial unique index
 * over each root's open link: the INSERT that loses it re-reads and finds the winner.
 */
@Injectable()
export class ShareLinksService {
  constructor(
    private readonly prisma: PrismaService,
    // A wiki link's pages are the owner's own document reads (public-wiki.ts). Defaulted so a spec
    // that builds this by hand for another kind of root need not stand the wiki up.
    private readonly wikiDocs: WikiDocs = undefined as unknown as WikiDocs,
    // Tells the viewer streams a link was turned off or changed (docs/session-viewer-stream-design.md §5). Absent in
    // the specs that build this by hand, whose streams' ping recheck is the only one there is.
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  // ── the owner's half ───────────────────────────────────────────────────────────────────────

  /** The root's link that has not ended — ACTIVE, PAUSED, or past its expiry and not yet settled —
   *  or null when it has none, with how much each of the root's layers holds, so the dialog can show
   *  what a link exposes before anyone opens it (contract §1). */
  async current(
    ownerId: string,
    kind: ShareRootKind,
    rootId: string,
  ): Promise<{ link: ShareLinkView | null; counts: SessionShareCounts | TaskShareCounts | ProjectShareCounts | WikiShareCounts | AskShareCounts }> {
    await this.ownedRoot(ownerId, kind, rootId);
    const row = await this.openRow(ownerId, kind, rootId);
    const link = row ? this.view(row, new Date()) : null;
    if (kind === 'SESSION') return { link, counts: await this.sessionCounts(rootId) };
    if (kind === 'TASK') return { link, counts: await taskShareCounts(this.prisma, rootId) };
    if (kind === 'WIKI') return { link, counts: await wikiShareCounts(this.prisma, this.wikiDocs, ownerId, rootId) };
    if (kind === 'ASK') return { link, counts: await askShareCounts(this.prisma, ownerId, rootId) };
    return { link, counts: await projectShareCounts(this.prisma, rootId) };
  }

  /** The session's Messages layer is what you and the agent wrote (its `user` and `assistant`
   *  events), and its Tool output layer is one call per `tool_use` — counted in the database, over
   *  the whole transcript, not over whatever page a client happens to hold. */
  private async sessionCounts(sessionId: string): Promise<SessionShareCounts> {
    const groups = await this.prisma.runEvent.groupBy({
      by: ['type'],
      where: { sessionId, type: { in: [RunEventType.USER, RunEventType.ASSISTANT, RunEventType.TOOL_USE] } },
      _count: { _all: true },
    });
    const of = (type: RunEventType) => groups.find((group) => group.type === type)?._count._all ?? 0;
    return { messages: of(RunEventType.USER) + of(RunEventType.ASSISTANT), toolCalls: of(RunEventType.TOOL_USE) };
  }

  /**
   * Open the root's link, or change the one that is open: `include` and `expiresAt` as given, each
   * left alone when left out. Idempotent — the same PUT twice changes nothing the second time and
   * answers the same link. A link that has ended does not come back: past its expiry, it is settled
   * EXPIRED and a new link, with a new token, is opened in its place. A session in the trash cannot
   * be shared (its link, if it has one, stays paused as it is).
   */
  async put(ownerId: string, kind: ShareRootKind, rootId: string, dto: PutShareLinkDto): Promise<ShareLinkView> {
    if (kind === 'DRIVE_FILE') throw new BadRequestException('a drive file is shared with POST /share-links');
    const root = await this.ownedRoot(ownerId, kind, rootId);
    // A landing session is not a conversation anyone can share (§2.9 LS6). Reading the link it has
    // (GET) is left alone; opening, changing or turning one off is an engine door's act.
    if (kind === 'SESSION') assertEngineSession(root);
    if (root.inTrash) {
      throw new ConflictException('this session is in the trash — restore it before sharing it');
    }
    const expiresAt = this.expiryFrom(dto.expiresAt);
    mergeInclude(kind, {}, dto.include); // refuses a layer the root does not have, before anything is read
    for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt++) {
      const now = new Date();
      const open = await this.openRow(ownerId, kind, rootId);
      if (open && linkState(open, false, now).state !== 'ENDED') {
        const include = mergeInclude(kind, open.include, dto.include);
        const nextExpiry = expiresAt === undefined ? open.expiresAt : expiresAt;
        const unchanged = sameChoices(include, mergeInclude(kind, open.include, undefined))
          && (nextExpiry?.getTime() ?? null) === (open.expiresAt?.getTime() ?? null);
        if (unchanged) return this.view(open, now);
        if (await this.change(open.id, include, nextExpiry, now)) {
          return this.view(await this.rowById(open.id), now);
        }
        continue; // it ended between the read and the write: read again
      }
      if (open) await this.end({ id: open.id }, now); // past its expiry: settle it EXPIRED first
      const created = await this.insert(ownerId, kind, rootId, mergeInclude(kind, {}, dto.include), expiresAt ?? null);
      if (created) return this.view(await this.rowById(created), now);
    }
    throw new ConflictException('this link changed while it was being opened — nothing was changed; try again');
  }

  /**
   * Share one drive file, pinned to `versionId` (the version the owner's share check just read): open its link, or move the
   * link it has to that version (docs/drive-technical-design.md §9). Only the owner's routes call this. The same
   * version twice changes nothing. A file in Trash cannot be shared.
   */
  async putDriveFile(ownerId: string, entryId: string, versionId: string, expiresAtRaw?: string | null): Promise<ShareLinkView> {
    const root = await this.ownedRoot(ownerId, 'DRIVE_FILE', entryId);
    if (root.inTrash) throw new ConflictException('this file is in Trash — restore it before sharing it');
    const version = await this.prisma.driveVersion.findFirst({ where: { id: versionId, ownerId, entryId }, select: { id: true } });
    if (!version) throw new NotFoundException('version not found');
    const expiresAt = this.expiryFrom(expiresAtRaw);
    for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt++) {
      const now = new Date();
      const open = await this.openRow(ownerId, 'DRIVE_FILE', entryId);
      if (open && linkState(open, false, now).state !== 'ENDED') {
        const nextExpiry = expiresAt === undefined ? open.expiresAt : expiresAt;
        if (open.driveVersionId === versionId && (nextExpiry?.getTime() ?? null) === (open.expiresAt?.getTime() ?? null)) {
          return this.view(open, now);
        }
        const moved = await this.prisma.shareLink.updateMany({
          where: { id: open.id, revokedAt: null },
          data: { driveVersionId: versionId, expiresAt: nextExpiry, updatedAt: now },
        });
        if (moved.count === 1) return this.view(await this.rowById(open.id), now);
        continue; // it ended between the read and the write: read again
      }
      if (open) await this.end({ id: open.id }, now); // past its expiry: settle it EXPIRED first
      try {
        const row = await this.prisma.shareLink.create({
          data: {
            ownerId,
            token: randomBytes(24).toString('base64url'),
            driveEntryId: entryId,
            driveVersionId: versionId,
            include: {},
            expiresAt: expiresAt ?? null,
          },
          select: { id: true },
        });
        return this.view(await this.rowById(row.id), now);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new ConflictException('this link changed while it was being opened — nothing was changed; try again');
  }

  /**
   * `POST /sessions/:id/share`, for the clients that still send it: open the session's link with
   * the defaults if it has none, change nothing if it has one, and answer in the old shape.
   */
  async enableLegacy(ownerId: string, sessionId: string): Promise<{ shareToken: string; sharedAt: Date }> {
    const link = await this.put(ownerId, 'SESSION', sessionId, {});
    return { shareToken: link.token, sharedAt: link.createdAt };
  }

  /** Access → Only you: end the root's link. Nothing to end is not an error. */
  async turnOff(ownerId: string, kind: ShareRootKind, rootId: string): Promise<void> {
    const root = await this.ownedRoot(ownerId, kind, rootId);
    if (kind === 'SESSION') assertEngineSession(root);
    await this.end({ ownerId, ...rootColumn(kind, rootId) }, new Date());
  }

  /**
   * Every link the caller has made, ended ones included, newest first (Settings → Shared links) — of
   * the kinds asked for, or of LISTED_BY_DEFAULT when none are. A kind this server does not know is
   * passed over, so a newer client asking for one gets what there is. In a team, every link to work
   * the reader sees, whoever made it.
   */
  async list(reader: WorkReader, kinds?: readonly string[], actorId?: string): Promise<{ links: ShareLinkView[] }> {
    const { ownerId } = viewerFrom(reader);
    const listed = kinds === undefined
      ? LISTED_BY_DEFAULT
      : SHARE_ROOT_KINDS.filter((kind) => kinds.includes(kind));
    const includePreviews = kinds !== undefined && kinds.includes('PREVIEW');
    const includeServices = kinds !== undefined && kinds.includes('SERVICE');
    if (listed.length === 0 && !includePreviews && !includeServices) return { links: [] };
    const now = new Date();
    const [rows, previewRoutes, serviceRoutes] = await Promise.all([
      listed.length > 0
        ? this.prisma.shareLink.findMany({
            where: {
              ownerId,
              OR: listed.map((kind) => ({ [ROOT_COLUMN[kind]]: { not: null } })),
              ...await seenAmong(this.prisma, reader, 'share_link', Prisma.sql`c.owner_id = ${ownerId}::uuid`),
            },
            select: LINK_SELECT,
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          })
        : Promise.resolve([]),
      includePreviews
        ? this.prisma.managedSandboxRoute.findMany({
            where: { sandbox: { accountId: ownerId }, visibility: 'PUBLIC', publicUntil: { gt: now }, revokedAt: null },
            include: { sandbox: { select: { account: { select: PREVIEW_ACCOUNT_SITE }, id: true, purpose: true } } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          })
        : Promise.resolve([]),
      includeServices
        ? this.prisma.managedSandboxRoute.findMany({
            where: {
              serviceId: { not: null },
              service: { accountId: ownerId, deletedAt: null },
              ...publicRouteWhere(now),
            },
            include: {
              service: {
                select: {
                  account: { select: PREVIEW_ACCOUNT_SITE },
                  id: true,
                  name: true,
                  domain: { select: { host: true, verified: true, state: true } },
                },
              },
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          })
        : Promise.resolve([]),
    ]);
    const account = previewRoutes[0]?.sandbox?.account ?? serviceRoutes[0]?.service?.account;
    const signupSite = account ? await previewSignupSite(this.prisma, account, actorId) : null;
    const links: ShareLinkView[] = [
      ...rows.map((row) => this.view(row, now)),
      ...previewRoutes.filter((route) => route.sandbox !== null).map((route): ShareLinkView => ({
        id: route.id,
        kind: 'PREVIEW',
        token: route.host,
        include: {} as Required<ShareInclude>,
        expiresAt: route.publicUntil,
        revokedAt: null,
        viewCount: 0,
        lastViewedAt: null,
        createdAt: route.createdAt,
        updatedAt: route.createdAt,
        state: 'ACTIVE',
        stateReason: null,
        root: {
          id: route.sandbox!.id,
          title: route.sandbox!.purpose?.trim() || `Port ${route.port} preview`,
          port: route.port,
          url: `https://${accountPreviewHost(route.host, signupSite)}`,
        },
      })),
      ...serviceRoutes.filter((route) => route.service !== null).map((route): ShareLinkView => ({
        id: route.id,
        kind: 'SERVICE',
        token: route.host,
        include: {} as Required<ShareInclude>,
        expiresAt: route.publicUntil,
        revokedAt: null,
        viewCount: 0,
        lastViewedAt: null,
        createdAt: route.createdAt,
        updatedAt: route.createdAt,
        state: 'ACTIVE',
        stateReason: null,
        root: {
          id: route.service!.id,
          title: route.service!.name,
          port: route.port,
          url: route.service!.domain?.verified && route.service!.domain.state === 'LIVE' && route.service!.domain.host
            ? `https://${route.service!.domain.host}`
            : `https://${accountPreviewHost(route.host, signupSite)}`,
        },
      })),
    ];
    if (previewRoutes.length > 0 || serviceRoutes.length > 0) {
      links.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    }
    return { links };
  }

  /** End one link by its own id. Another account's link is not found; an ended one stays as it is. */
  async turnOffById(ownerId: string, id: string): Promise<void> {
    const row = await this.prisma.shareLink.findFirst({ where: { id, ownerId }, select: { id: true } });
    if (row) {
      await this.end({ id, ownerId }, new Date());
      return;
    }
    const route = await this.prisma.managedSandboxRoute.updateMany({
      where: {
        id,
        visibility: 'PUBLIC',
        revokedAt: null,
        OR: [{ sandbox: { accountId: ownerId } }, { service: { accountId: ownerId } }],
      },
      data: NOT_PUBLIC,
    });
    if (route.count === 0) throw new NotFoundException('share link not found');
  }

  /** End every listed link that is the caller's and still open; `count` is how many were turned off. */
  async turnOffMany(ownerId: string, ids: string[]): Promise<{ count: number }> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return { count: 0 };
    const [shareCount, routeResult] = await Promise.all([
      this.end({ id: { in: unique }, ownerId }, new Date()),
      this.prisma.managedSandboxRoute.updateMany({
        where: {
          id: { in: unique },
          visibility: 'PUBLIC',
          revokedAt: null,
          OR: [{ sandbox: { accountId: ownerId } }, { service: { accountId: ownerId } }],
        },
        data: NOT_PUBLIC,
      }),
    ]);
    return { count: shareCount + routeResult.count };
  }

  // ── the public half ────────────────────────────────────────────────────────────────────────

  /**
   * What `token` opens, or the one 404 (share-link.ts LINK_NOT_FOUND) — for a token never issued, a
   * link turned off or past its expiry, and a session root in the trash alike. No owner: the token
   * is the capability.
   */
  async resolve(token: string): Promise<OpenLink> {
    if (!token || token.length > MAX_TOKEN_LENGTH) throw linkNotFound();
    const row = await this.prisma.shareLink.findUnique({ where: { token }, select: LINK_SELECT });
    if (!row) throw linkNotFound();
    if (linkState(row, rootInTrash(row), new Date()).state !== 'ACTIVE') throw linkNotFound();
    const kind = kindOf(row);
    // A wiki its owner does not have on this server (ORBIT_WIKI) is read by nobody, a visitor included.
    if (kind === 'WIKI' && !wikiOnFor(currentWikiRollout(), row.ownerId)) throw linkNotFound();
    const root = row.wikiSpace
      ? { id: row.wikiSpace.id, title: wikiSpaceName(row.wikiSpace) }
      : row.driveEntry
        ? { id: row.driveEntry.id, title: row.driveEntry.name }
        : (row.helpAsk ?? row.task ?? row.project);
    const include = resolveInclude(kind, row.include);
    return {
      id: row.id,
      ownerId: row.ownerId,
      kind,
      include: kind === 'PROJECT' ? effectiveProjectInclude(include) : include,
      sharedAt: row.createdAt,
      expiresAt: row.expiresAt,
      sessionId: row.sessionId,
      driveVersionId: row.driveVersionId,
      root: kind === 'SESSION' || !root ? null : root,
    };
  }

  /**
   * Whether `token` still opens session `sessionId` to a viewer stream, as SharedStreamGuard decided when the stream
   * opened: the link's root on `:token/stream`, a conversation it opens besides its root on
   * `:token/sessions/:sessionId/stream`. Null for the one 404; otherwise when the link expires, if ever
   * (ViewerStreamService rechecks then), and whether it includes tool output now.
   */
  async streamAccess(
    token: string,
    sessionId: string,
    conversation: boolean,
  ): Promise<{ until: Date | null; toolOutput: boolean } | null> {
    try {
      const link = await this.resolve(token);
      if (conversation) await this.openConversation(link, sessionId);
      else if (link.sessionId !== sessionId) return null;
      return { until: link.expiresAt, toolOutput: link.include.toolOutput === true };
    } catch (error) {
      if (error instanceof NotFoundException) return null;
      throw error;
    }
  }

  /** What a link's card in a chat app names (shared/share-card.ts): its kind and its root's title.
   *  The same 404 as `resolve` for a link that opens nothing. Not a view. */
  async cardOf(token: string): Promise<{ kind: ShareRootKind; title: string }> {
    const link = await this.resolve(token);
    const title = link.sessionId
      ? (await this.prisma.session.findUnique({ where: { id: link.sessionId }, select: { title: true } }))?.title
      : link.root?.title;
    return { kind: link.kind, title: title ?? '' };
  }

  /** A task link's root page: the task, with the layers the link includes (public-task.ts). The
   *  link shares the task itself and nothing else a task can name. */
  taskPage(link: OpenLink): Promise<PublicTask> {
    const taskId = this.rootOf(link, 'TASK');
    return readPublicTask(this.prisma, taskId, link.include, (other) => other.id === taskId);
  }

  /** A project link's root page: the project's seven blocks (public-project.ts), and what the link
   *  opens besides it. */
  async projectPage(link: OpenLink): Promise<{ root: PublicProject; scope: ProjectScope }> {
    const projectId = this.rootOf(link, 'PROJECT');
    const [root, scope] = await Promise.all([
      readPublicProject(this.prisma, link.ownerId, projectId, link.include),
      readProjectScope(this.prisma, projectId, link.include),
    ]);
    return { root, scope };
  }

  /** A drive file link's root page: the file's name and the size of the version the link is pinned to. Its bytes are the
   *  public door's `content` route; nothing the file has since been given reaches here. */
  async driveFilePage(link: OpenLink): Promise<{ name: string; sizeBytes: number; versionId: string }> {
    const entryId = this.rootOf(link, 'DRIVE_FILE');
    // A link made while Drive was on reads, while it is off, as one naming nothing (drive-switch.ts).
    if (!documentsEnabled()) throw linkNotFound();
    const version = link.driveVersionId
      ? await this.prisma.driveVersion.findFirst({
          where: { id: link.driveVersionId, ownerId: link.ownerId, entryId },
          select: { id: true, sizeBytes: true },
        })
      : null;
    if (!version) throw linkNotFound();
    return { name: link.root!.title, sizeBytes: Number(version.sizeBytes), versionId: version.id };
  }

  /** An assistant link's root page: its questions and answers (public-ask.ts). */
  askPage(link: OpenLink): Promise<PublicAsk> {
    return readPublicAsk(this.prisma, link.ownerId, this.rootOf(link, 'ASK'));
  }

  /** A wiki link's root page: the space's written documents by category (public-wiki.ts). */
  wikiPage(link: OpenLink): Promise<PublicWiki> {
    const spaceId = this.rootOf(link, 'WIKI');
    return readPublicWiki(this.wikiDocs, link.ownerId, { id: spaceId, name: link.root!.title });
  }

  /** One of a wiki link's written documents, with the link's layers and the wiki's name for the
   *  page's breadcrumb — or the one 404, for a document the plan does not have or nobody has written. */
  async wikiDoc(
    link: OpenLink,
    slug: string,
  ): Promise<{ include: Required<ShareInclude>; wiki: { name: string }; doc: PublicWikiDoc }> {
    const spaceId = this.rootOf(link, 'WIKI');
    const doc = await readPublicWikiDoc(this.wikiDocs, link.ownerId, spaceId, link.include, slug);
    return { include: link.include, wiki: { name: link.root!.title }, doc };
  }

  /** One of a project link's tasks, as a task link shows its task — with Task pages, and only a task
   *  filed under the project — or the one 404. */
  async projectTask(
    link: OpenLink,
    taskId: string,
  ): Promise<{ include: Required<ShareInclude>; root: PublicTask; scope: ProjectScope }> {
    const projectId = this.rootOf(link, 'PROJECT');
    const root = await readPublicProjectTask(this.prisma, projectId, link.include, taskId);
    return { include: link.include, root, scope: await readProjectScope(this.prisma, projectId, link.include) };
  }

  /**
   * A conversation the link opens besides its root, when it includes Conversations — under a task
   * link one of the task's runs, under a project link one of its tasks' runs or its coordinator —
   * with what its page needs around the transcript; anything else is the one 404.
   */
  async conversation(link: OpenLink, sessionId: string): Promise<ConversationContext> {
    const context = await this.openConversation(link, sessionId);
    if ('project' in context) {
      return { ...context, scope: await readProjectScope(this.prisma, this.rootOf(link, 'PROJECT'), link.include) };
    }
    return context;
  }

  /** Whether the link opens conversation `sessionId` (the one 404 if not), and what it is a part
   *  of — without the scope a page of its events has no use for. */
  async openConversation(
    link: OpenLink,
    sessionId: string,
  ): Promise<{ task: { id: string; title: string; runs: { sessionId: string }[] } } | ProjectConversation> {
    if (link.kind === 'TASK') {
      const taskId = this.rootOf(link, 'TASK');
      if (!link.include.conversations) throw linkNotFound();
      return { task: await readPublicTaskRun(this.prisma, taskId, sessionId) };
    }
    return readPublicProjectConversation(this.prisma, this.rootOf(link, 'PROJECT'), link.include, sessionId);
  }

  /** Which attachment a task, project or assistant link includes as `id` (input files, their runs'
   *  images, a question's images): the scope its bytes are read within (SharedController), or the one 404. */
  async rootAttachment(link: OpenLink, id: string): Promise<Prisma.AttachmentWhereInput> {
    if (link.kind === 'PROJECT') {
      return publicProjectAttachmentWhere(this.prisma, this.rootOf(link, 'PROJECT'), link.include, id);
    }
    if (link.kind === 'ASK') return publicAskAttachmentWhere(this.prisma, link.ownerId, this.rootOf(link, 'ASK'), id);
    return publicTaskAttachmentWhere(this.rootOf(link, 'TASK'), link.include, id);
  }

  private rootOf(link: OpenLink, kind: 'TASK' | 'PROJECT' | 'WIKI' | 'DRIVE_FILE' | 'ASK'): string {
    if (link.kind !== kind || !link.root) throw linkNotFound();
    return link.root.id;
  }

  /** One more open of the link's root page, and when. Pages, attachments and nested pages do not
   *  call this (contract §4). */
  async recordView(id: string): Promise<void> {
    await this.prisma.shareLink.updateMany({
      where: { id },
      data: { viewCount: { increment: 1 }, lastViewedAt: new Date() },
    });
  }

  // ── rows ───────────────────────────────────────────────────────────────────────────────────

  /** The caller's root, or its kind's 404 — another account's root is not found, exactly as a
   *  missing one is. Says whether a session root is in the trash. A wiki space is the wiki's own 404
   *  (WIKI_DISABLED) first when the wiki is not on for the account, as every route of the wiki is. */
  private async ownedRoot(ownerId: string, kind: ShareRootKind, id: string): Promise<{ inTrash: boolean; sessionKind?: string | null }> {
    if (kind === 'SESSION') {
      const session = await this.prisma.session.findFirst({ where: { id, ownerId }, select: { deletedAt: true, sessionKind: true } });
      if (!session) throw new NotFoundException('session not found');
      return { inTrash: session.deletedAt != null, sessionKind: session.sessionKind };
    }
    if (kind === 'TASK') {
      const task = await this.prisma.task.findFirst({ where: { id, ownerId }, select: { id: true } });
      if (!task) throw new NotFoundException('task not found');
      return { inTrash: false };
    }
    if (kind === 'WIKI') {
      const rollout = currentWikiRollout();
      if (!wikiOnFor(rollout, ownerId)) throw wikiDisabledError(rollout);
      const space = await this.prisma.wikiSpace.findFirst({ where: { id, ownerId, deletedAt: null }, select: { id: true } });
      if (!space) throw new NotFoundException('no such wiki space');
      return { inTrash: false };
    }
    if (kind === 'DRIVE_FILE') {
      if (!documentsEnabled()) throw documentsDisabledError();
      const entry = await this.prisma.driveEntry.findFirst({ where: { id, ownerId, kind: 'FILE' }, select: { trashedAt: true } });
      if (!entry) throw new NotFoundException('file not found');
      return { inTrash: entry.trashedAt != null };
    }
    if (kind === 'ASK') {
      const ask = await this.prisma.helpAskConversation.findFirst({ where: { id, ownerId }, select: { id: true } });
      if (!ask) throw new NotFoundException('conversation not found');
      return { inTrash: false };
    }
    const project = await this.prisma.project.findFirst({ where: { id, ownerId }, select: { id: true } });
    if (!project) throw new NotFoundException('project not found');
    return { inTrash: false };
  }

  private openRow(ownerId: string, kind: ShareRootKind, rootId: string): Promise<LinkRow | null> {
    return this.prisma.shareLink.findFirst({
      where: { ownerId, ...rootColumn(kind, rootId), revokedAt: null },
      select: LINK_SELECT,
    });
  }

  private rowById(id: string): Promise<LinkRow> {
    return this.prisma.shareLink.findUniqueOrThrow({ where: { id }, select: LINK_SELECT });
  }

  /** `undefined` leaves the expiry as it is, `null` is Never; anything else must be a future instant. */
  private expiryFrom(raw: string | null | undefined): Date | null | undefined {
    if (raw === undefined || raw === null) return raw;
    const at = new Date(raw);
    if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) {
      throw new BadRequestException('expiresAt must be a future instant');
    }
    return at;
  }

  /** A new link with a fresh token, or null when another request opened this root's link first
   *  (the partial unique index over its open link) — the caller reads again and finds it. */
  private async insert(
    ownerId: string,
    kind: ShareRootKind,
    rootId: string,
    include: ShareInclude,
    expiresAt: Date | null,
  ): Promise<string | null> {
    try {
      const row = await this.prisma.shareLink.create({
        data: {
          ownerId,
          token: randomBytes(24).toString('base64url'),
          ...rootColumn(kind, rootId),
          include: include as Prisma.InputJsonObject,
          expiresAt,
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  /** New layers and expiry on a link that is still open; false when it ended in the meantime. */
  private async change(id: string, include: ShareInclude, expiresAt: Date | null, now: Date): Promise<boolean> {
    const written = await this.prisma.shareLink.updateMany({
      where: { id, revokedAt: null },
      data: { include: include as Prisma.InputJsonObject, expiresAt, updatedAt: now },
    });
    // It may no longer include a conversation a stream shows, or tool output a stream sends: those streams recheck.
    if (written.count === 1) this.realtime?.publishViewerRevoked({ linkId: id });
    return written.count === 1;
  }

  /**
   * End the open links `where` names. One already past its expiry ended by expiring, and is
   * recorded EXPIRED; the rest are TURNED_OFF. Answers how many were turned off.
   */
  private async end(where: Prisma.ShareLinkWhereInput, now: Date): Promise<number> {
    // Which links these are, for the viewer streams opened through them. One opened between this read and the
    // writes below has no stream worth a signal yet; the streams' ping recheck covers it all the same.
    const ending = this.realtime
      ? await this.prisma.shareLink.findMany({ where: { ...where, revokedAt: null }, select: { id: true } })
      : [];
    await this.prisma.shareLink.updateMany({
      where: { ...where, revokedAt: null, expiresAt: { lte: now } },
      data: { revokedAt: now, revokedReason: 'EXPIRED', updatedAt: now },
    });
    const turnedOff = await this.prisma.shareLink.updateMany({
      where: { ...where, revokedAt: null },
      data: { revokedAt: now, revokedReason: 'TURNED_OFF', updatedAt: now },
    });
    for (const link of ending) this.realtime?.publishViewerRevoked({ linkId: link.id });
    return turnedOff.count;
  }

  private view(row: LinkRow, now: Date): ShareLinkView {
    const kind = kindOf(row);
    const { state, reason } = linkState(row, rootInTrash(row), now);
    return {
      id: row.id,
      kind,
      token: row.token,
      include: resolveInclude(kind, row.include),
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      viewCount: row.viewCount,
      lastViewedAt: row.lastViewedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      state,
      stateReason: reason,
      root: this.rootSummary(row),
    };
  }

  private rootSummary(row: LinkRow): ShareRootSummary {
    if (row.session) {
      const session = withSessionState(row.session);
      return {
        id: session.id,
        title: session.title,
        status: session.runStatus,
        lifecycleState: session.lifecycleState,
        completedAt: session.completedAt,
      };
    }
    if (row.wikiSpace) return { id: row.wikiSpace.id, title: wikiSpaceName(row.wikiSpace), slug: row.wikiSpace.slug };
    if (row.driveEntry) {
      return { id: row.driveEntry.id, title: row.driveEntry.name, pinnedIsCurrent: row.driveEntry.currentVersionId === row.driveVersionId };
    }
    if (row.helpAsk) return { id: row.helpAsk.id, title: row.helpAsk.title };
    const root = (row.task ?? row.project)!;
    return { id: root.id, title: root.title, status: root.status };
  }
}
