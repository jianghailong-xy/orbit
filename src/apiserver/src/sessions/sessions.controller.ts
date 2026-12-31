import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  MessageEvent,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  Sse,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { ModuleRef } from '@nestjs/core';
import { ProjectsService } from '../projects/projects.service';
import { PublicIdPipe } from '../common/public-id';
import { Prisma } from '@prisma/client';
import { concatMap, defer, from, interval, map, merge, Observable, switchMap, throwError } from 'rxjs';
import { ApprovalDecisionRequest, RunEventType, RunStatus, SessionSettingsPatch, toUuid } from '@orbit/shared';
import { replayableEventSql } from '../common/system-noise';
import { AllowQueryToken } from '../auth/allow-query-token.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope, workspaceConfinement } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { untilStopping } from '../common/graceful-stop';
import { AccountMemberships, untilMembershipEnds } from '../auth/account-memberships';
import { personSenderClient, senderClientOfRequest } from './turn-sender-client';
import { actingSession } from '../wiki/wiki.controller';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SetSessionTagsDto } from '../session-tags/dto';
import { SessionTagsService } from '../session-tags/session-tags.service';
import {
  CreateSessionDto,
  MergeRepairDto,
  MergeToMainDto,
  MoveSessionDto,
  RetryIdentityDto,
  SessionArmRetryDto,
  SessionCompleteDto,
  SessionConfigDto,
  SessionAccountDto,
  SessionRenameDto,
  SessionResumeDto,
  SessionInterruptDto,
  SessionTurnDto,
  RecordMergeReceiptDto,
} from './dto';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionOwnerGuard } from './session-owner.guard';
import { SessionsService } from './sessions.service';
import { ifNoneMatchHits, isOpenListView, openListEtag } from './open-list-version';
import { decodeListingCursor } from './session-listing';
import { assertClientTurnIdNotReserved } from './watch-turn-key';
import { parseMaxPayload, truncatePayload } from './truncate-payload';
import { coalesceDeltas, isStreamingDelta } from './coalesce-deltas';
import { parseTailLines } from './background-job-tail';
import { translationEventOf, repliesForReader, hasAgentTranslation } from './reply-translation';
import { TOOL_USE_ID_RE } from './transcript-around';
import { AROUND_VALUE_RE } from './transcript-around';
import {
  KEEPALIVE_MS,
  replayThenLive,
  resyncEvent,
  SSE_GAP_CAP,
  SSE_REPLAY_CAP,
  type StreamedEvent,
} from './session-stream';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { chosenVisibility, listViewerOf, viewerOf } from '../auth/work-visibility';
import { HiddenWork } from '../auth/work-visibility.interceptor';
import { TeamRole } from '../auth/team-role';

/**
 * Settings › Translation (reply-translation.ts): how far back a cursor'd connect looks for replies
 * translated at or before its cursor, and how many of their translations it sends again.
 *
 * A reply's translation reaches a client once, as a live-only `translation` event, and lands in the
 * reply's stored payload some seconds after the reply itself. A client whose stream was down at that
 * moment (an iPhone suspends its socket in the background) resumes after the reply's seq, so neither
 * the replay nor the live hub ever told it, and the reply kept its "Translates when the reply is
 * done" chip for good. So the connect sends the newest ones again; every client folds a repeat into
 * the event it already holds. The window bounds the scan behind the cursor; a translation lands
 * within seconds of its reply, so it is never far behind.
 */
/** The view a listing or placement read names: Open when it names none, or null for one it cannot list. */
const listingLifecycle = (view: string | undefined): 'open' | 'completed' | 'all' | null =>
  view === undefined || view === 'open' ? 'open' : view === 'completed' || view === 'all' ? view : null;

const SSE_TRANSLATION_WINDOW = 500;
const SSE_TRANSLATION_RESEND = 10;

/** The session an `X-Orbit-Session-Id` header names; undefined for one that is no id. */
function sessionIdOf(header: string): string | undefined {
  try {
    return toUuid(header.trim());
  } catch {
    return undefined;
  }
}

@UseGuards(JwtAuthGuard)
@Controller('sessions')
export class SessionsController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly tags: SessionTagsService,
    private readonly mergeReceipts: MergeReceiptService,
    private readonly autoRetry: AutoRetryService,
    /** Resolves ProjectsService at call time: SessionsModule does not import ProjectsModule, which
     *  imports it (the reason MergeReceiptService resolves its dispatcher the same way). */
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() private readonly memberships?: AccountMemberships,
  ) {}

  // CreateSessionDto is an interface, so the global ValidationPipe never sees it and its ids
  // reach Prisma raw. These three are the ones a caller types or pastes — a workspace or runner
  // copied out of a client URL, a task id from a tool result — so they arrive base62 as often
  // as not.
  //
  // A personal access token reaches this with `sessions:write`, but never chooses the new
  // session's permission mode — see SessionsService.create.
  @PatScope('sessions:write', {
    workspaceConfinable: {
      body: { workspaceId: 'workspace', agentId: 'workspace', taskId: 'task' },
      // The session is made in the workspace it names; a confined token names it, not a runner.
      requires: ['workspaceId'],
    },
  })
  @Post()
  @Reads('actorId', 'ownerId')
  create(
    @CurrentUser() user: AuthUser,
    @Body(PublicIdPipe.forFields('workspaceId', 'agentId', 'assignedRunnerId', 'machineId', 'taskId', 'attachmentIds', 'folderId'))
    dto: CreateSessionDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
  ) {
    const actingSessionId = actingSession(request.headers);
    const visibility = chosenVisibility(dto.visibility, user.ownerId, user.actorId);
    // `agentId` is the pre-rename name every shipped client still sends.
    return this.sessions.create(
      user.ownerId,
      { ...dto, workspaceId: dto.workspaceId ?? dto.agentId },
      // The owner's own words: Settings › Translation applies (sessions/turn-translation.ts), and the opening is
      // their send (session-owner-last-sent.ts). A person in the app, not a token or a session on their behalf, goes
      // first in the runner's queue, and over a full runner's limit, as Run now would (run-now.ts).
      {
        requestedById: user.actorId,
        ...(visibility && !dto.taskId && actingSessionId === null ? { visibility } : {}),
        credential: user.credential,
        translate: true,
        ownerSent: true,
        openingSenderClient: personSenderClient(user.credential, actingSessionId, client, device),
      },
    );
  }

  /** Start (or return) the repair session attached to this merge recovery. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/merge-repair')
  @Reads('ownerId')
  mergeRepair(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto?: MergeRepairDto,
  ) {
    return this.sessions.startMergeRepair(user.ownerId, id, dto?.preparePR === true);
  }

  /**
   * The workspace-settings door for `orbit session import`: create a session from a local Claude
   * transcript. The web caller never has the transcript's cwd in hand, so no `sourceCwd` rides
   * along — the runner locates the file by the Claude session id and verifies the recorded cwd
   * against the workspace itself (the server check happens there instead of here).
   */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post('import')
  @Reads('actorId', 'ownerId')
  importSession(
    @CurrentUser() user: AuthUser,
    @Body(PublicIdPipe.forFields('workspaceId'))
    dto: { claudeSessionId: string; workspaceId?: string; title?: string },
  ) {
    return this.sessions.importSession(user.ownerId, {
      claudeSessionId: dto.claudeSessionId,
      workspaceId: dto.workspaceId,
      title: dto.title,
    }, { requestedById: user.actorId });
  }

  /**
   * Import a directory's local Claude Code history in one go — what the new-workspace form's
   * "import this directory's conversations" answer posts once the workspace exists.
   *
   * The transcripts were named by the runner's own scan of that directory, so the caller passes
   * ids it was given rather than ids it invented. Each one is created as a pending import and
   * replayed by the runner on its own; this answers as soon as the rows exist.
   */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post('import-batch')
  @Reads('actorId', 'ownerId')
  importBatch(
    @CurrentUser() user: AuthUser,
    @Body(PublicIdPipe.forFields('workspaceId'))
    dto: { workspaceId: string; transcripts: Array<{ claudeSessionId: string; title?: string }> },
  ) {
    return this.sessions.importBatch(user.ownerId, dto, { requestedById: user.actorId });
  }

  /** How many of a workspace's sessions arrived as imported transcripts. Declared before the
   *  `:id` routes so "imported" is never read as a session id. */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('imported')
  @Reads('actorId', 'ownerId')
  importedCount(
    @CurrentUser() user: AuthUser,
    @Query('workspaceId', PublicIdPipe) workspaceId: string,
  ) {
    return this.sessions.countImported(viewerOf(user), workspaceId);
  }

  /** Remove them all again — the promise the import offer's warning line makes. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post('remove-imported')
  @Reads('actorId', 'ownerId')
  removeImported(
    @CurrentUser() user: AuthUser,
    @Body(PublicIdPipe.forFields('workspaceId')) dto: { workspaceId: string },
  ) {
    return this.sessions.removeImported(viewerOf(user), dto.workspaceId);
  }

  @PatScope('sessions:read', { workspaceConfinable: 'LIST' })
  @Get()
  @Reads('actorId', 'ownerId')
  async list(
    @CurrentUser() user: AuthUser,
    @Query('runnerId', PublicIdPipe) runnerId?: string,
    @Query('workspaceId', PublicIdPipe) workspaceId?: string,
    /** @deprecated Pre-rename name of `workspaceId`; still sent by every shipped client. */
    @Query('agentId', PublicIdPipe) agentId?: string,
    @Query('tagId', PublicIdPipe) tagId?: string,
    // Keep accepting the removed `system` scope for installed older clients. The service
    // answers it with an empty list rather than accidentally falling through to Open.
    @Query('view')
    view?: 'open' | 'completed' | 'all' | 'trash' | 'active' | 'archived' | 'deleted' | 'system',
    // Page size. Omitted (every native client) means the whole list, as before.
    @Query('limit') limit?: string,
    @Query('projectId', PublicIdPipe) projectId?: string,
    // Contract §2.9 LS6: the project sessions page asks for its LANDING sessions too, through
    // `includeLanding=1`. Honoured only beside `projectId`; every flat list stays conversations.
    @Query('includeLanding') includeLanding?: string,
    // The Open list as a delta against the cursor of the copy already held (see
    // SessionsService.listOpenSince). Present at all — even empty — asks for the delta shape, which
    // is how a client gets its first cursor; absent keeps the plain array every older client reads.
    @Query('since') since?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Res({ passthrough: true }) res?: Response,
    // `scheduled=1`: a workspace's Scheduled runs folder, the sessions its scheduled runs opened and no other.
    // Always a plain array: no delta and no version, since a run's start is not on the Open list's version.
    @Query('scheduled') scheduledParam?: string,
    @Query('scope') scope?: string,
  ) {
    const confinedTo = workspaceConfinement(user);
    const withLanding = includeLanding === '1' && projectId !== undefined;
    const scheduled = scheduledParam === '1';
    if (!scheduled && since !== undefined && (view === undefined || view === 'open' || view === 'active')) {
      return this.sessions.listOpenSince(
        listViewerOf(user, scope),
        { runnerId, workspaceId: workspaceId ?? agentId, tagId, projectId, includeLanding: withLanding, confinedTo },
        since,
      );
    }
    const parsed = Number(limit);
    const filters = {
      runnerId,
      workspaceId: workspaceId ?? agentId,
      tagId,
      projectId,
      includeLanding: withLanding,
      confinedTo,
      view,
      limit: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined,
      scheduled,
    };
    // The Open list is polled every few seconds with the last ETag. Answer that from the data
    // version (open-list-version.ts) before building anything: on a hit nothing is read or
    // serialized. The 304 is decided here rather than left to Express's `req.fresh`, which refuses
    // any request carrying `Cache-Control: no-cache` (as fetch() adds to every conditional one).
    // It is only set, not ended: Nest calls `res.send()` once this handler returns, and that call
    // sends the 304. Had the response already ended, that call would throw ERR_HTTP_HEADERS_SENT
    // (`send` removes headers from every 304), and ExceptionsHandler would log it on each poll.
    // Other views keep Express's body-hash ETag.
    // A project read is built every time instead, landing-aware or not: a workspace list sends one
    // for each project it shows, every 4 s while its stream is down, and the version reads the whole
    // account (~230 ms on 6.7k sessions) to spare a few rows that take milliseconds — one such tab
    // was most of production's database time on 2026-10-20. The landing-aware read (the project
    // page's own) is a few rows too: the account-wide version answered only ~5% of its polls with
    // 304, so it now keeps Express's body-hash ETag like the plain one, and pays no version at all.
    let version: string | undefined;
    if (res && isOpenListView(view) && projectId === undefined && !scheduled) {
      version = await this.sessions.openListVersion(listViewerOf(user, scope));
      const etag = openListEtag(version, {
        runnerId: filters.runnerId,
        workspaceId: filters.workspaceId,
        tagId,
        confinedTo: confinedTo?.join(','),
        limit: filters.limit,
      });
      res.setHeader('ETag', etag);
      if (ifNoneMatchHits(ifNoneMatch, etag)) {
        res.status(304);
        return undefined;
      }
    }
    // Built once per version for every read that asks at it (SessionsService.sharedOpenList).
    return this.sessions.list(listViewerOf(user, scope), filters, version);
  }

  // Per-workspace Open-session tallies for the nav sidebar's attention badges. Also above
  // `@Get(':id')`, for the same declaration-order reason as `search` below.
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('counts')
  @Reads('actorId', 'ownerId')
  counts(@CurrentUser() user: AuthUser) {
    return this.sessions.workspaceSessionCounts(listViewerOf(user));
  }

  /**
   * Where a workspace list's project rows go, for every project it names at once
   * (SessionsService.projectPlacement): each one's coordinator, Open or Completed, the sessions in
   * `view` waiting on the owner, and how many sessions in `view` it has. `projectIds` is a
   * comma-separated list of public ids. One read for the whole list, where it used to make one or two
   * `GET /sessions?projectId=` a project (docs/list-freshness-design.md W4); that read stays, and its
   * shape, for every client that still sends it.
   *
   * Conditional: the answer carries an ETag of its own bytes and a read that names it is answered 304,
   * decided here for the reason the Open list's is (Express's own check refuses `Cache-Control:
   * no-cache`). Above `@Get(':id')` for the reason `search` is.
   */
  @PatScope('sessions:read', { workspaceConfinable: 'LIST' })
  @HiddenWork('LEFT_OUT', 'one read for every project of a sidebar, and one that names nothing is left out of it already')
  @Get('project-placement')
  @Reads('actorId', 'ownerId')
  async projectPlacement(
    @CurrentUser() user: AuthUser,
    @Query('projectIds') projectIdsParam?: string,
    @Query('view') view?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    const lifecycle = listingLifecycle(view);
    if (!lifecycle) throw new BadRequestException('view must be open, completed or all');
    const parts = (projectIdsParam ?? '').split(',').map((part) => part.trim()).filter(Boolean);
    if (parts.length > SessionsController.PLACEMENT_MAX_PROJECTS) {
      throw new BadRequestException(`at most ${SessionsController.PLACEMENT_MAX_PROJECTS} projectIds`);
    }
    const pipe = new PublicIdPipe();
    const projectIds = parts.map((part) => pipe.transform(part, { type: 'query', data: 'projectIds' }) as string);
    const projects = await this.sessions.projectPlacement(viewerOf(user), {
      projectIds, view: lifecycle, confinedTo: workspaceConfinement(user),
    });
    const body = { projects };
    if (res) {
      const etag = `W/"pp1-${createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 27)}"`;
      res.setHeader('ETag', etag);
      if (ifNoneMatchHits(ifNoneMatch, etag)) {
        res.status(304);
        return undefined;
      }
    }
    return body;
  }

  /** More project ids than any workspace list shows; a longer list is refused rather than read. */
  private static readonly PLACEMENT_MAX_PROJECTS = 500;

  /**
   * One page of a workspace's session list as top-level entries (docs/session-list-scale-design.md §3.2,
   * SessionsService.sessionListing): `{ folders, entries, next }`, `folders` on the first page of the
   * workspace's own list only. Pass `next` back as `after` for the page that follows. When the list's order
   * switched since `after` was written (the Completed view's does, on whether anything is held), the answer is
   * the first page again, with `restarted: true` and the first page's `folders`.
   *
   * Conditional on the Open list's data version (open-list-version.ts), scoped by every parameter and by
   * which folders the workspace has: a read that names the ETag it holds is answered 304 before anything
   * is built, for the reason the flat list's is decided here. Above `@Get(':id')` for the reason `search` is.
   */
  @PatScope('sessions:read', { workspaceConfinable: 'LIST' })
  @Get('listing')
  @Reads('actorId', 'ownerId')
  async listing(
    @CurrentUser() user: AuthUser,
    @Query('workspaceId', PublicIdPipe) workspaceId?: string,
    @Query('view') view?: string,
    @Query('folderId', PublicIdPipe) folderId?: string,
    @Query('limit') limitParam?: string,
    @Query('after') after?: string,
    @Query('scope') scope?: string,
    @Headers('if-none-match') ifNoneMatch?: string,
    @Res({ passthrough: true }) res?: Response,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    const lifecycle = listingLifecycle(view);
    if (!lifecycle) throw new BadRequestException('view must be open, completed or all');
    const parsed = limitParam === undefined ? SessionsController.LISTING_PAGE : Number(limitParam);
    if (!Number.isInteger(parsed) || parsed < 1) throw new BadRequestException('limit must be a positive whole number');
    const limit = Math.min(parsed, SessionsController.LISTING_MAX_PAGE);
    const cursor = after ? decodeListingCursor(after) : null;
    const confinedTo = workspaceConfinement(user);
    let state: Awaited<ReturnType<SessionsService['sessionListingState']>> | undefined;
    if (res) {
      state = await this.sessions.sessionListingState(listViewerOf(user, scope), workspaceId, confinedTo);
      const etag = openListEtag(state.version, {
        read: 'listing',
        workspaceId,
        view: lifecycle,
        folderId,
        limit,
        after,
        confinedTo: confinedTo?.join(','),
        folders: state.folderMark,
      });
      res.setHeader('ETag', etag);
      if (ifNoneMatchHits(ifNoneMatch, etag)) {
        res.status(304);
        return undefined;
      }
    }
    return this.sessions.sessionListing(listViewerOf(user, scope), {
      workspaceId, view: lifecycle, folderId: folderId || null, limit, after: cursor, confinedTo,
    }, state);
  }

  /** A page of the listing when the read names none, and the most one may ask for. */
  private static readonly LISTING_PAGE = 40;
  private static readonly LISTING_MAX_PAGE = 200;

  // Cross-scope search for the clients' ⌘K palette. MUST stay above `@Get(':id')` — Nest matches
  // routes in declaration order, so below it the literal path would be swallowed as an id.
  // An empty `q` returns recents, which is what makes the palette a session switcher too.
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('search')
  @Reads('actorId', 'ownerId')
  search(
    @CurrentUser() user: AuthUser,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
    @Query('folderId', PublicIdPipe) folderId?: string,
  ) {
    return this.sessions.search(viewerOf(user), q, Number(limit) || 20, folderId || null);
  }

  /**
   * The compact rows `orbit session list` prints when it acts as the person
   * (docs/personal-access-token-design.md §7.3): SessionsService.listForOrchestration, the answer the
   * runner door gives the same command, so a script reads one shape whichever credential runs it.
   * `status`, `parentSessionId` and `folderId` narrow it as they do there — every session but Trash, latest turn
   * first, at most 100 — where the list above is the browser's, one view at a time and with previews.
   * Above `:id` for the reason `search` is.
   */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('compact')
  @Reads('actorId', 'ownerId')
  listCompact(
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: string,
    @Query('status') status?: string,
    @Query('parentSessionId', PublicIdPipe) parentSessionId?: string,
    @Query('folderId', PublicIdPipe) folderId?: string,
  ) {
    // An unknown status is ignored, as on the runner door, rather than handed to Prisma as an enum value
    // it would answer with a 500.
    const known = status && (Object.values(RunStatus) as string[]).includes(status) ? (status as RunStatus) : undefined;
    return this.sessions.listForOrchestration(listViewerOf(user, scope), { status: known, parentSessionId, folderId });
  }

  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id')
  @Reads('ownerId', 'actorId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.get(user.ownerId, id, user.actorId);
  }

  /** One session as `orbit session get` prints it when it acts as the person: the narrow detail the
   *  runner door answers that command with (SessionsService.getForOrchestration), not the browser's above. */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/compact')
  @Reads('ownerId')
  getCompact(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.getForOrchestration(user.ownerId, id);
  }

  /**
   * One page of a landing session's check output (contract §2.9 LS2): the landing page's read of
   * what a check printed while the landing ran. The user gate is the session's owner, and another
   * account's session — or one that is not a landing session — is 404.
   *
   * `jobId` names an attempt from the landing view's generations (the newest when absent); `claim`,
   * `round` and `check` narrow within it, and `cursor` continues the page a previous answer named.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/landing/log')
  @Reads('ownerId')
  landingLog(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('jobId', PublicIdPipe) jobId?: string,
    @Query('claim') claim?: string,
    @Query('round') round?: string,
    @Query('check') check?: string,
    @Query('cursor') cursor?: string,
  ) {
    return this.sessions.landingLog(user.ownerId, id, {
      ...(jobId ? { jobId } : {}),
      ...(claim !== undefined ? { claim: SessionsController.landingPageNumber('claim', claim) } : {}),
      ...(round !== undefined ? { round: SessionsController.landingPageNumber('round', round) } : {}),
      ...(check !== undefined ? { check: SessionsController.landingPageNumber('check', check) } : {}),
      ...(cursor?.trim() ? { cursor: cursor.trim() } : {}),
    });
  }

  /** One paging selector a landing-log read may omit but not send malformed. */
  private static landingPageNumber(field: string, raw: string): number {
    const value = raw.trim();
    if (!/^\d+$/.test(value)) {
      throw new BadRequestException(`${field} must be a non-negative integer`);
    }
    return Number(value);
  }

  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/artifacts')
  @Reads('ownerId', 'actorId')
  async artifact(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('path') artifactPath?: string,
  ): Promise<StreamableFile> {
    const { data, mimeType, disposition } = await this.sessions.getLegacyArtifactForOwner(user.ownerId, id, artifactPath, user.actorId);
    return new StreamableFile(data, { type: mimeType, disposition, length: data.length });
  }

  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/worktree-file')
  @Header('Cache-Control', 'no-store')
  @Reads('ownerId', 'actorId')
  async worktreeFile(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('path') filePath?: string,
  ): Promise<StreamableFile> {
    const { data, mimeType, disposition } = await this.sessions.getWorktreeFileForOwner(user.ownerId, id, filePath, user.actorId);
    return new StreamableFile(data, { type: mimeType, disposition, length: data.length });
  }

  // Per-file unified diffs for this session's worktree changes, fetched on demand when a
  // file's diff is opened (kept off the session payload — see SessionsService.getDiff).
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/diff')
  @Reads('ownerId')
  diff(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.getDiff(user.ownerId, id);
  }

  // Ask the live runner to recompute the worktree diff now, so an opened file whose stored
  // patch lagged the live worktree (the heartbeat refreshes the file list but not the patch
  // text) gets its diff. No-op for a non-live session — see requestDiffRefresh.
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/diff/refresh')
  @TeamRole('MEMBER')
  @Reads('ownerId')
  refreshDiff(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.requestDiffRefresh(user.ownerId, id);
  }

  /** Rewrite this session's recap now, ignoring the settle hooks' two-minute window. Answers with
   *  the pass's outcome: the new text and the event seq it covers, or the reason there is none
   *  (no key configured, too little to recap). */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/recap')
  @Reads('ownerId')
  refreshRecap(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.refreshRecap(user.ownerId, id);
  }

  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/turns')
  @Reads('actorId', 'ownerId')
  turn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('attachmentIds')) dto: SessionTurnDto,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
  ) {
    assertClientTurnIdNotReserved(dto.clientTurnId);
    // Which client sent it, from the credential and the app's own headers (turn-sender-client.ts), never the body.
    return this.sessions.createTurn(user.ownerId, id, dto, {
      translate: true,
      sentById: user.actorId,
      senderClient: senderClientOfRequest(user.credential, client, device),
      // The owner's own message: the session moves to the top of their list (session.listed_at).
      listed: true,
    });
  }

  /** Versioned mutation door for Web. An N-1 API returns 404 before touching a turn, so a new
   * explicit NEXT_TURN can never be silently interpreted by an old server as auto-steer. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/turns/current-work-routing')
  @Reads('actorId', 'ownerId')
  routedTurn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('attachmentIds')) dto: SessionTurnDto,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
  ) {
    assertClientTurnIdNotReserved(dto.clientTurnId);
    // Which client sent it, from the credential and the app's own headers (turn-sender-client.ts), never the body.
    return this.sessions.createTurn(user.ownerId, id, dto, {
      translate: true,
      sentById: user.actorId,
      senderClient: senderClientOfRequest(user.credential, client, device),
      // The owner's own message: the session moves to the top of their list (session.listed_at).
      listed: true,
    });
  }

  // Default stays the installed native client's queue-only contract. Web opts into `active` to
  // bridge the dequeue → first-event window and receive authoritative placement metadata.
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/turns')
  @Reads('ownerId')
  queuedTurns(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('view') view?: string,
  ) {
    if (view === 'active') return this.sessions.listQueuedTurns(user.ownerId, id, 'active');
    return this.sessions.listQueuedTurns(user.ownerId, id);
  }

  // Withdraw a still-queued message (turnId is the raw conversation_turn id returned
  // by POST /turns, not a base62 public id).
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Delete(':id/turns/:turnId')
  @Reads('ownerId')
  cancelTurn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.sessions.cancelQueuedTurn(user.ownerId, id, turnId);
  }

  // Settings › Translation (@orbit/shared translation.ts): translate a held message again — one whose
  // translation failed or timed out, so it was not sent. The same raw turnId as the DELETE beside it.
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/turns/:turnId/translation/retry')
  @Reads('ownerId')
  retryTurnTranslation(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.sessions.retryTurnTranslation(user.ownerId, id, turnId);
  }

  // ...or deliver it as the owner wrote it, untranslated.
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/turns/:turnId/translation/send-as-written')
  @Reads('ownerId')
  sendTurnAsWritten(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.sessions.sendTurnAsWritten(user.ownerId, id, turnId);
  }

  // Settings › Translation (@orbit/shared translation.ts, reply-translation.ts): translate an agent reply
  // (or a suggestion) again, one whose translation failed. Answers at once; the result is a live
  // `translation` event and the event's own payload.
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/events/:seq/translation/retry')
  @Reads('ownerId')
  retryReplyTranslation(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('seq') seq: string,
  ) {
    const n = Number(seq);
    if (!Number.isInteger(n) || n < 1) throw new BadRequestException('seq must be a positive integer');
    return this.sessions.retryReplyTranslation(user.ownerId, id, n);
  }

  // Send a message queued for the next turn into the one running now (the tray's Steer). The same
  // turnId as the DELETE beside it.
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/turns/:turnId/steer')
  @Reads('ownerId')
  steerTurn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.sessions.steerQueuedTurn(user.ownerId, id, turnId);
  }

  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' }, body: { stopSessionId: 'session' } } })
  @Post(':id/resume')
  @Reads('actorId', 'ownerId')
  resume(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('attachmentIds', 'stopSessionId')) dto: SessionResumeDto,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
  ) {
    assertClientTurnIdNotReserved(dto.clientTurnId);
    // The person's door, and the only one that routes a message onto the run that holds this
    // session's task — see SessionsService.resume's `routeToCurrentRun` for why the sweeps and the
    // dispatchers keep the refusal instead.
    return this.sessions.resume(user.ownerId, id, dto, {
      routeToCurrentRun: true,
      credential: user.credential,
      translate: true,
      sentById: user.actorId,
      senderClient: senderClientOfRequest(user.credential, client, device),
      listed: true,
    });
  }

  /** A personal access token reaches this with `sessions:write`, but never changes the permission
   *  mode — see SessionsService.updateConfig. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Patch(':id/config')
  @Reads('ownerId')
  updateConfig(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SessionConfigDto,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
    @Headers('x-orbit-session-id') senderSessionId?: string,
  ) {
    // The owner's pick, and the app it came from (turn-sender-client.ts), which the mode change it causes names.
    return this.sessions.updateConfig(user.ownerId, id, dto, user.credential, {
      origin: 'OWNER',
      senderClient: senderClientOfRequest(user.credential, client, device),
      senderSessionId,
    });
  }

  /** The session's Settings panel: its own env vars and notification overrides — see
   *  SessionsService.updateSettings. Validated there, field by field. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Patch(':id/settings')
  @Reads('ownerId')
  updateSettings(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: SessionSettingsPatch,
  ) {
    return this.sessions.updateSettings(user.ownerId, id, body);
  }

  /** The Settings panel's Restart: reload the live engine with the session's env, after the turn
   *  in flight if there is one — see SessionsService.restart. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/restart')
  @HttpCode(202)
  @Reads('ownerId', 'actorId')
  restart(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
  ) {
    return this.sessions.restart(user.ownerId, id, senderClientOfRequest(user.credential, client, device), user.actorId);
  }

  /** Which of its runner's Codex or Claude accounts the session runs on — see switchAccount. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Patch(':id/account')
  @Reads('ownerId')
  switchAccount(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SessionAccountDto,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-device') device?: string,
  ) {
    return this.sessions.switchAccount(user.ownerId, id, dto?.account, senderClientOfRequest(user.credential, client, device));
  }

  /** Rename a session's display title. Works on any session (live or ended) and never
   *  touches the runner — purely a metadata update. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Patch(':id')
  @Reads('ownerId')
  rename(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SessionRenameDto,
  ) {
    return this.sessions.rename(user.ownerId, id, dto.title);
  }

  /** Stop the running turn. With a body carrying `content`, the follow-up is queued in
   *  the same transaction — see SessionsService.interrupt for why the two cannot be two
   *  requests. A bodyless POST stays exactly what it was. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/interrupt')
  @Reads('actorId', 'ownerId')
  interrupt(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('attachmentIds')) dto?: SessionInterruptDto,
  ) {
    assertClientTurnIdNotReserved(dto?.clientTurnId);
    return this.sessions.interrupt(user.ownerId, id, dto, { translate: true, listed: true, sentById: user.actorId });
  }

  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/end')
  @Reads('ownerId')
  end(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.end(user.ownerId, id);
  }

  /** Ask the runner that ran this session to merge its worktree branch into a target branch
   *  (body.targetBranch; omitted → the runner auto-detects main, else master). With
   *  body.waitSeconds the response waits for the outcome and carries it; without it, the reply is
   *  the queued acknowledgement the Merge button has always read. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/merge')
  @Reads('actorId', 'ownerId')
  mergeToMain(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: MergeToMainDto,
    @Headers('x-orbit-session-id') actingSessionId?: string,
  ) {
    // The owner's own Merge menu: the one door whose explicit pick becomes the workspace default.
    // Who pressed is recorded with the operation (§10.6 O-R3): the owner's credential with no acting
    // session is the owner; a request made from a session is not, whatever credential it carries.
    return this.sessions.mergeToMain(user.ownerId, id, dto?.targetBranch, dto?.waitSeconds, {
      rememberTarget: true, recoveryAction: dto?.recoveryAction, previewId: dto?.previewId,
      ...(actingSessionId?.trim()
        ? { requestedBy: 'AGENT', requestedBySessionId: sessionIdOf(actingSessionId) } : { requestedBy: 'USER', requestedById: user.actorId }),
    });
  }

  /** Take a merge that waits for a held branch out of the line (docs/landing-hold-design.md R6). */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/queued-merge/cancel')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  cancelQueuedMerge(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.cancelQueuedMerge(user.ownerId, id, { personId: user.actorId });
  }

  /** Let a merge that waits take in the commits made since it was queued. It keeps its place. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/queued-merge/include-newer')
  @HttpCode(200)
  @Reads('actorId', 'ownerId')
  includeNewerCommits(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.includeNewerCommits(user.ownerId, id, { personId: user.actorId });
  }

  /**
   * Record that this session's branch was merged (contract §13.7).
   *
   * The door for a merge Orbit did not perform — the ff-only an agent runs in its own worktree,
   * which is how these branches actually land. Idempotent: the same merge posted twice returns the
   * first receipt with `created: false`.
   */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/merge-receipts')
  @Reads('ownerId')
  recordMergeReceipt(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RecordMergeReceiptDto,
  ) {
    return this.mergeReceipts.record(user.ownerId, id, dto, 'USER');
  }

  /** Every merge recorded against this session's branch, newest first. */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/merge-receipts')
  @Reads('ownerId')
  listMergeReceipts(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('limit') limit?: string,
  ) {
    return this.mergeReceipts.list(user.ownerId, id, limit ? Number(limit) : undefined);
  }

  /** Ask the runner to commit this live session's uncommitted worktree changes onto its branch. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/commit')
  @Reads('ownerId', 'actorId')
  commitWorktree(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.commitWorktree(user.ownerId, id, user.actorId);
  }

  /** Adopt the worktree's actual HEAD branch (after an in-worktree `git checkout -b`) as the
   *  session's tracked branch, so Merge/diff act on the real work instead of a stale "In main". */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/adopt-branch')
  @Reads('ownerId')
  adoptWorktreeBranch(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.adoptWorktreeBranch(user.ownerId, id);
  }

  /** Close a failed merge's strip: clear the stored conflict or error so the bar shows Merge (or
   *  "✓ In main") again. Changes nothing in git; the next failed merge shows a new strip. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/merge-failure/dismiss')
  @Reads('ownerId')
  dismissMergeFailure(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.dismissMergeFailure(user.ownerId, id);
  }

  // A session's public link — `GET | PUT | POST | DELETE /sessions/:id/share` — is served by
  // ShareLinksController, beside the task's and the project's.

  /** What this session's Retry button would re-send, chosen by the sweep's own chooser — so the
   *  card can offer the button on a run whose message is thousands of events behind the loaded
   *  window. `{ text: '' }` when there is nothing to re-send. */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/retry-message')
  @Reads('ownerId')
  retryMessage(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.autoRetry.retryMessage(user.ownerId, id);
  }

  /** Re-send that message now, the way the auto-retry does: the Retry button's door when the message
   *  is another session's (`sessionMessage` on the answer above), so it goes out with that session as
   *  its sender and the request it was, charged to nobody's hourly limit (contract §2.1) — not through
   *  the owner's own door, which would say it again in the owner's name.
   *
   *  The turn key is the server's own, derived from the failed message (contract §2.1, §8 criterion
   *  19): the caller names nothing, so no click can queue a second turn for the same failure. A body
   *  carrying `clientTurnId` from a client that predates that is ignored, not refused — the key it
   *  chose is simply not the one the re-send goes out under. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/retry-message')
  @Reads('ownerId')
  resendRetryMessage(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    // The composer's pending pick, when the person pressed Retry after choosing one: the re-send is
    // a resume, and what they chose has to travel with it. Absent, the retry runs where it did.
    @Body() dto: RetryIdentityDto,
  ) {
    return this.autoRetry.resendRetryMessage(user.ownerId, id, dto);
  }

  /** Turn off the pending auto-retry on this session. Arming happens by itself when a quota or a
   *  transient provider error kills a turn; the POST below is only for putting back what this
   *  took away, so the card's switch is a switch and not a one-way trapdoor. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Delete(':id/auto-retry')
  @Reads('ownerId')
  cancelAutoRetry(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.cancelAutoRetry(user.ownerId, id);
  }

  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/auto-retry')
  @Reads('ownerId')
  armAutoRetry(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SessionArmRetryDto,
  ) {
    return this.sessions.armAutoRetry(user.ownerId, id, dto.retryAt);
  }

  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/complete')
  @Reads('ownerId')
  complete(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto?: SessionCompleteDto,
  ) {
    return this.sessions.complete(user.ownerId, id, { withdrawPendingQuestions: dto?.withdrawPendingQuestions === true });
  }

  /** @deprecated Compatibility route for clients deployed before Complete was canonical. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/archive')
  @Reads('ownerId')
  archiveCompatibility(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.complete(user.ownerId, id);
  }

  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/restore')
  @Reads('ownerId')
  restore(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.restore(user.ownerId, id);
  }

  /** Pin this session to the top of the list (personal ordering). */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/pin')
  @Reads('ownerId')
  pin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.pin(user.ownerId, id);
  }

  /**
   * Run now (docs/mocks/queued-run-now): start this session's queued message at once, over its runner's limit, for that
   * one turn. A person's own act (decision E): a token is refused here, and a
   * request carrying an acting session RUN_NOW_OWNER_CHANNEL_ONLY. 409 RUN_NOW_REFUSED with the English reason when
   * a free slot would not start it, or the runner cannot take one more (run-now.ts).
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/run-now')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  runNow(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.sessions.runNow(user.ownerId, id, actingSession(request.headers));
  }

  /**
   * Start anyway: let this session's first run start although its runner is below its Keep Free floor. A person's own
   * act, as Run now is: a token is refused here, and a request carrying an acting
   * session START_ANYWAY_OWNER_CHANNEL_ONLY. 409 START_ANYWAY_REFUSED when Keep Free is not what holds it
   * (start-anyway.ts).
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/start-anyway')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  startAnyway(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.sessions.startAnyway(user.ownerId, id, actingSession(request.headers));
  }

  /** Remove this session's pin. */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Delete(':id/pin')
  @Reads('ownerId')
  unpin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.unpin(user.ownerId, id);
  }

  /** What the Move panel shows: this workspace's folders, the other workspaces the session can or
   *  cannot move to and why, and whether the move releases it first. See SessionsService.moveTargets. */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id/move-targets')
  @Reads('actorId', 'ownerId')
  moveTargets(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.moveTargets(viewerOf(user), id);
  }

  /** File this session in one of its workspace's folders, or in none (`folderId` null or omitted);
   *  with a `workspaceId` other than its own, move the session to that workspace (and folder), releasing an idle one first.
   *  A move the rules refuse is a 409 with the reason. See SessionsService.move. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/move')
  @Reads('ownerId', 'actorId')
  move(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: MoveSessionDto,
  ) {
    return this.sessions.move(user.ownerId, id, dto, user.actorId);
  }

  /** Replace the set of personal colored tags applied to this session (picker sends the full
   *  selection). Returns the session's new tag set. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Put(':id/tags')
  @Reads('ownerId')
  setTags(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SetSessionTagsDto,
  ) {
    return this.tags.setForSession(user.ownerId, id, dto.tagIds);
  }

  // Empty Trash: permanently remove every session one workspace's Trash lists (irreversible). Above
  // `@Delete(':id')`, which would otherwise take `trash` for an id.
  @PatScope('sessions:write', { workspaceConfinable: { body: { workspaceId: 'workspace' }, requires: ['workspaceId'] } })
  @Delete('trash')
  @Reads('actorId', 'ownerId')
  emptyTrash(
    @CurrentUser() user: AuthUser,
    @Query('workspaceId', PublicIdPipe) workspaceId: string,
  ) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    return this.sessions.emptyTrash(viewerOf(user), workspaceId);
  }

  // Soft-delete: moves the session to the trash (deletedAt), retaining all data.
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Delete(':id')
  @Reads('ownerId')
  async remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    const removed = await this.sessions.remove(user.ownerId, id);
    // A trashed coordinator of an OPEN project is replaced at once (`reopenTrashedCoordinator`).
    const projects = this.moduleRef?.get(ProjectsService, { strict: false });
    await projects?.reopenTrashedCoordinator(user.ownerId, id);
    return removed;
  }

  // Hard-delete: permanently remove a trashed session and all its data (irreversible).
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Delete(':id/purge')
  @Reads('ownerId')
  purge(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.purge(user.ownerId, id);
  }

  /** Tool-permission approvals for this session (optionally filtered by status and tool name). */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/approvals')
  @Reads('actorId', 'ownerId')
  approvals(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('status') status?: string,
    @Query('toolName') toolName?: string,
  ) {
    return this.sessions.listApprovals(user.ownerId, id, status, toolName, user.credential, user.actorId);
  }

  /** Allow or deny a pending tool-permission approval; in a team, by the one it waits for (card-deciders.ts). */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/approvals/:approvalId/decision')
  @Reads('actorId', 'ownerId')
  decideApproval(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('approvalId', PublicIdPipe) approvalId: string,
    @Body() dto: ApprovalDecisionRequest,
  ) {
    return this.sessions.decideApproval(user.ownerId, id, approvalId, dto, user.credential, user.actorId);
  }

  /**
   * The session's SubAgent runs (docs/subagent-design.md §6.1, §6.4), oldest first, each keyed by its
   * `delegate` call: what the transcript's SubAgent block shows beside the call — tier, model, Why, time, cost.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/subagents')
  @Reads('ownerId')
  subagentRuns(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.listSubagentRuns(user.ownerId, id);
  }

  /**
   * The owner's stop of one running or queued SubAgent run (`POST /sessions/:id/subagents/:runId/stop`).
   * An unclaimed remote run stops immediately (`STOPPED`); a claimed remote or local run is marked for stop
   * and its runner is woken via heartbeat (`stopSubagentRunIds`).
   */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/subagents/:runId/stop')
  @HttpCode(200)
  @Reads('ownerId')
  stopSubagentRun(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('runId', PublicIdPipe) runId: string,
  ) {
    return this.sessions.stopSubagentRun(user.ownerId, id, runId);
  }

  /**
   * The session's Orbit workflows (docs/subagent-workflow-design.md §5.1), oldest first, each keyed by its
   * `mcp__orbit__workflow` call: name, phases, status, calls done and failed, cost and limit. Its calls are the
   * SubAgent runs above whose `workflowRunId` is its id.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/workflows')
  @Reads('ownerId')
  workflowRuns(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.listWorkflowRuns(user.ownerId, id);
  }

  /**
   * The authoritative, complete list of background shells the session ever launched (every
   * Bash(run_in_background), with output recovered from the workspace's Read polls). Derived over ALL
   * persisted events, so the "Background processes" tray shows the same complete list on every
   * client regardless of how much transcript is loaded. Clients merge this with a live-derived
   * overlay for the freshest tail of anything still running.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/background')
  @Reads('ownerId')
  backgroundShells(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.sessions.getBackgroundShells(user.ownerId, id);
  }

  /**
   * The newest lines of one bg_run job's output (`?lines=N`, at most and by default 40; at most 8 KB in all), without
   * terminal colour codes, read just now from the job's file by the runner hosting the session, over the runner link.
   * Lines in a row that differ only in their numbers (a progress count) take one of the N where there is not room for
   * them all: `lineCounts` then says how many lines each of `lines` stands for.
   * A running job answers what it has written so far; one that ended answers from its file while its runner still
   * holds it, else 404 BACKGROUND_JOB_OUTPUT_GONE, and the client shows the end of the output the job's wake carried.
   * 404 BACKGROUND_JOB_NOT_FOUND for a job the session never ran; 409 RUNNER_CANNOT_READ_JOB_OUTPUT for a runner
   * that predates the read; 503 RUNNER_OFFLINE, 503 RUNNER_LINK_UNAVAILABLE and 504 RUNNER_DID_NOT_ANSWER when it
   * cannot be asked now (SessionsService.readBackgroundJobTail).
   *
   * Pacing, which every client keeps: ask only while the job's card is on screen (opened, or folded showing its newest
   * line) with the app in the foreground, and the job is running — the first time when the card appears, then 5 s
   * after the previous answer, one request at a time. Stop when the card leaves the screen, the app goes to the
   * background, or the job ends (an answer's `status` is no longer `running`, or the job's end arrives in the
   * transcript); read once more then for the final lines. Nothing is asked for a card that is not visible. A 404 or 409
   * stops asking for that job; a 503 or 504 waits 30 s before the next try.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/background/jobs/:jobId/tail')
  @Reads('ownerId')
  backgroundJobTail(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('jobId') jobId: string,
    @Query('lines') lines?: string,
  ) {
    return this.sessions.readBackgroundJobTail(user.ownerId, id, jobId, parseTailLines(lines));
  }

  /**
   * The owner's stop of one running bg_run job (`bgj_…`) of the session: the runner hosting it kills it as bg_kill
   * does, under the reason `stopped_by_owner`. 202 `stopping` once asked; a repeat answers the same, or 200 `killed`
   * once it ended that way. 404 for an unknown job, 409 BACKGROUND_JOB_ENDED for one that ended otherwise, 409
   * RUNNER_CANNOT_STOP_JOB for a runner that predates the stop (GET /background lists its jobs not `stoppable`).
   */
  @PatScope('sessions:write', { workspaceConfinable: { params: { id: 'session' } } })
  @Post(':id/background/jobs/:jobId/stop')
  @Reads('ownerId')
  async stopBackgroundJob(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('jobId') jobId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const answer = await this.sessions.stopBackgroundJob(user.ownerId, id, jobId);
    res.status(answer.status === 'stopping' ? 202 : 200);
    return answer;
  }

  /**
   * A page of a session's persisted events for tail-first lazy loading. `tail=N` returns the
   * newest N (initial paint, so a long transcript opens straight at the latest message instead
   * of replaying its whole history); `before=<seq>&limit=N` returns the N events just older
   * than a seq (scroll-up). `hasMore` signals older events remain. `maxPayload=N` opts into
   * preview-sized tool bodies (see truncate-payload); omitting it returns them whole, which is
   * what a client built before this endpoint learned to refetch expects.
   *
   * Two reads from the middle, for a link that names one record (see transcript-around.ts):
   * `around=<turn id | event id | tool_use id>&limit=N` returns the page that record sits in, with the
   * `anchor` it resolved to and a `before` / `after` cursor; `after=<seq>&limit=N` returns the N
   * events just newer than a seq, paging from there back down to the tail.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/events/page')
  @Reads('actorId', 'ownerId')
  async eventPage(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('tail') tail?: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
    @Query('maxPayload') maxPayload?: string,
    @Query('after') after?: string,
    // A turn or an event in either id spelling, a tool_use id, a TimelineMarker id, or an ISO timestamp.
    @Query('around', PublicIdPipe.orMatching(AROUND_VALUE_RE)) around?: string,
  ) {
    const num = (s?: string): number | undefined => {
      const n = Number(s);
      return s !== undefined && s !== '' && Number.isFinite(n) ? n : undefined;
    };
    if (around !== undefined) {
      return repliesForReader(this.prisma, id, user.actorId, user.ownerId, await this.sessions.getEventPageAround(user.ownerId, id, {
        around,
        limit: num(limit),
        maxPayload: parseMaxPayload(maxPayload),
      }));
    }
    const newerThan = num(after);
    if (newerThan !== undefined) {
      return repliesForReader(this.prisma, id, user.actorId, user.ownerId, await this.sessions.getEventPageAfter(user.ownerId, id, {
        after: newerThan,
        limit: num(limit),
        maxPayload: parseMaxPayload(maxPayload),
      }));
    }
    return repliesForReader(this.prisma, id, user.actorId, user.ownerId, await this.sessions.getEventPage(user.ownerId, id, {
      tail: num(tail),
      before: num(before),
      limit: num(limit),
      maxPayload: parseMaxPayload(maxPayload),
    }));
  }

  /**
   * A page of the session's permission-mode changes, for a transcript that pages back past the newest ones its detail
   * carries (`permissionModeChanges`, `permissionModeChangesHasMore`): `before=<seq>&limit=N` returns the N recorded
   * just before that change, oldest first, and whether older ones remain; without `before`, the newest N. N is at
   * most SESSION_PERMISSION_MODE_CHANGES_LIMIT, the default.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/permission-mode-changes')
  @Reads('ownerId')
  permissionModeChangePage(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('before') before?: string,
    @Query('limit') limit?: string,
  ) {
    const num = (s?: string): number | undefined => {
      const n = Number(s);
      return s !== undefined && s !== '' && Number.isFinite(n) ? n : undefined;
    };
    return this.sessions.getPermissionModeChangePage(user.ownerId, id, { before: num(before), limit: num(limit) });
  }

  /**
   * Find within one session (the clients' ⌘F). Returns the matching events newest-first with a
   * snippet each, plus the true total, so the client can walk back to a hit older than the
   * transcript window it has loaded. Sibling of `:id/events/page`; same segment count, distinct
   * literal, so neither shadows the other.
   */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/events/search')
  @Reads('ownerId')
  eventSearch(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ) {
    const n = Number(limit);
    return this.sessions.searchEvents(user.ownerId, id, q, Number.isFinite(n) ? n : undefined);
  }

  /** One event's untrimmed payload — what a client fetches when the user expands a card that
   *  arrived `truncated`. Declared after `:id/events/page`, which it can't shadow (different
   *  segment count), and below the SSE `:id/events` for the same reason. */
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @Get(':id/events/:seq/full')
  @Reads('actorId', 'ownerId')
  async eventFull(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('seq') seq: string,
  ) {
    const n = Number(seq);
    if (!Number.isFinite(n)) throw new BadRequestException('seq must be a number');
    const event = await this.sessions.getEventFull(user.ownerId, id, Math.trunc(n));
    return (await repliesForReader(this.prisma, id, user.actorId, user.ownerId, { events: [event] })).events[0];
  }

  /** The live `translation` events of the newest replies translated at or before `since`, oldest
   *  first, sent again on a cursor'd connect (SSE_TRANSLATION_WINDOW). Best-effort: a failed read
   *  sends none rather than failing the stream. */
  private async translationsBehind(id: string, since: number): Promise<StreamedEvent[]> {
    const rows = await this.prisma.$queryRaw<{ seq: number; translation: unknown; turnId: string | null }[]>`
      SELECT seq, payload->'translation' AS translation, turn_id AS "turnId"
      FROM run_event
      WHERE session_id = ${id}::uuid
        AND seq <= ${since} AND seq > ${since - SSE_TRANSLATION_WINDOW}
        AND type IN (${RunEventType.ASSISTANT}, ${RunEventType.PROMPT_SUGGESTION})
        AND payload->'translation' IS NOT NULL
      ORDER BY seq DESC
      LIMIT ${SSE_TRANSLATION_RESEND}
    `.catch(() => []);
    return rows
      .flatMap((row) => translationEventOf({ seq: row.seq, payload: { translation: row.translation }, turnId: row.turnId }) ?? [])
      .reverse();
  }

  /** Replays a session's persisted events, then streams live ones over SSE. `maxPayload` trims
   *  bulky tool bodies on both halves alike (see truncate-payload), so a card looks the same
   *  whether it arrived by replay or live. */
  @AllowQueryToken()
  @PatScope('sessions:read', { workspaceConfinable: { params: { id: 'session' } } })
  @UseGuards(SessionOwnerGuard)
  @Sse(':id/events')
  @Reads('ownerId', 'actorId')
  events(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('sinceSeq') sinceSeq?: string,
    @Query('maxPayload') maxPayload?: string,
  ): Observable<MessageEvent> {
    const cap = parseMaxPayload(maxPayload);
    // On reconnect, replay only events after sinceSeq (the client also dedups by
    // seq, but this avoids re-sending a long transcript every time).
    const since = Number(sinceSeq);
    const seqFilter = Number.isFinite(since) && since > 0 ? { gt: since } : undefined;
    // Gate the stream on ownership BEFORE any event is read or the live hub is
    // subscribed, so a non-owner can never see another user's transcript.
    const events$ = from(
      this.prisma.session.findFirst({
        where: { id, ownerId: user.ownerId },
        select: { id: true },
      }),
    ).pipe(
      switchMap((session) => {
        if (!session) return throwError(() => new ForbiddenException('session not found'));
        // With a cursor: replay the gap after it (seq asc), up to SSE_GAP_CAP. Without one: replay
        // only the newest SSE_REPLAY_CAP, fetched seq desc so the LIMIT keeps the newest rows, then
        // reversed back to seq asc below — see SSE_REPLAY_CAP.
        // `replayableEventSql` skips the `system` progress pings no client renders and any
        // live-only events an older API accidentally persisted (whatever of them is still in the
        // table; this is the wire). It matches what the live broadcast/modern ingress already drops, so replay
        // carries only durable history — and makes SSE_REPLAY_CAP count renderable events rather
        // than being spent on pings or foreground-shell snapshots.
        const capped = !seqFilter;
        const gap = seqFilter ? Prisma.sql`AND seq > ${seqFilter.gt}` : Prisma.empty;
        const order = capped ? Prisma.sql`DESC` : Prisma.sql`ASC`;
        // One row past the cap, so "is the gap too big" is answered by the same query that would
        // have served it — no count round-trip on the path every reconnect takes.
        const limit = capped
          ? Prisma.sql`LIMIT ${SSE_REPLAY_CAP}`
          : Prisma.sql`LIMIT ${SSE_GAP_CAP + 1}`;
        // Deferred, not eager: `replayThenLive` subscribes the hub before it subscribes this, and
        // that ordering is the whole point — a query issued here instead would reopen the window.
        const forReader = (events: StreamedEvent[]) =>
          from(repliesForReader(this.prisma, id, user.actorId, user.ownerId, { events })).pipe(concatMap((page) => page.events));
        const history$ = defer(
          () =>
            this.prisma.$queryRaw<
              { seq: number; type: string; payload: unknown; turnId: string | null; createdAt: Date }[]
            >`
            SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
            FROM run_event
            WHERE session_id = ${id}::uuid
              ${gap}
              AND ${replayableEventSql}
            ORDER BY seq ${order}
            ${limit}
          `,
        ).pipe(
          concatMap((rows) => {
            if (capped) return forReader([...rows].reverse());
            // Too far behind to catch up in place. Replaying a truncated gap would leave a hole the
            // client cannot see (it would go on believing its window is contiguous, and "load
            // earlier" would page from the wrong boundary), so send nothing but the order to
            // re-seed: drop the cached window, refetch a tail page, resume from its max seq. Rides
            // seq 0 like the other live-only control events, and lands before the dedup that would
            // otherwise swallow the second one.
            if (rows.length > SSE_GAP_CAP) return from([resyncEvent()]);
            return from(this.translationsBehind(id, seqFilter.gt)).pipe(
              concatMap((resent) => forReader([...rows, ...resent])),
            );
          }),
        );
        // Only the live half can contain deltas — they are broadcast-only and never persisted, so
        // a replay never carries them and the history stream is left exactly as it was.
        const live$ = this.realtime.streamForRun(id, { owner: true }).pipe(
          coalesceDeltas(),
          concatMap((event) => user.actorId !== user.ownerId && hasAgentTranslation(event)
            ? forReader([event])
            : [event]),
        );
        return replayThenLive(history$, live$, () => this.realtime.turnPrefix(id));
      }),
      map((e: StreamedEvent) => {
        const cut = cap
          ? truncatePayload(e.type, e.payload, cap)
          : { payload: e.payload, truncated: false };
        // Streaming deltas ship a reduced envelope. They are pure animation — every client reads
        // only `payload.text` and returns before the seq dedup — so `turnId` (a 36-char UUID) and
        // `ts` (24 chars) were ~78 of the ~142 bytes on a token-sized message, repeated per
        // message. Both are optional on the native decoders, so dropping them is safe for already
        // shipped builds; `seq` stays, because it is 8 bytes and older strict decoders would drop
        // the whole event without it.
        if (isStreamingDelta(e.type)) {
          return { data: { seq: e.seq, type: e.type, payload: cut.payload } } as MessageEvent;
        }
        return {
          data: {
            seq: e.seq,
            type: e.type,
            payload: cut.payload,
            turnId: e.turnId ?? null,
            ts: e.ts ?? e.createdAt,
            ...(cut.truncated ? { truncated: true } : {}),
          },
        } as MessageEvent;
      }),
    );
    // Keep the stream from going byte-idle (see KEEPALIVE_MS): merge a `ping` every ~20s alongside
    // the events. The ownership check above rejects a non-owner within a single DB round-trip —
    // long before the first ping fires — and merge propagates that error, so no ping ever leaks to
    // an unauthorized caller.
    // As this apiserver stops, the stream ends cleanly and the client opens it again on another, from the last
    // stored event it had (`sinceSeq`, above; common/graceful-stop.ts). It ends too when the caller is no longer in the
    // account the session belongs to (docs/team-design.md §8.2), and opening it again is then a 404.
    return merge(
      events$,
      interval(KEEPALIVE_MS).pipe(map(() => ({ data: { type: 'ping' } }) as MessageEvent)),
    ).pipe(untilMembershipEnds(this.memberships, user), untilStopping());
  }
}
