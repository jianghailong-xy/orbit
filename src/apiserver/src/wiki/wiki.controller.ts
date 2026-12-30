import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Optional, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { viewerOf } from '../auth/work-visibility';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import {
  BindWikiWorkspaceDto,
  CreateWikiSpaceDto,
  UpdateWikiSpaceDto,
  WikiDecideDto,
  WikiRevertDto,
  WikiEntryRejectDto,
  WikiProposeDto,
} from './dto';
import { WikiChatDrafts } from './wiki-chat-drafts';
import { flagParam, listParam, WikiRetrieval } from './wiki-retrieval';
import { WikiRolloutGuard } from './wiki-rollout';
import { answerFor, WikiService, type WikiPrincipal } from './wiki.service';
import { Reads } from '../auth/owner-actor-reads.decorator';

/**
 * The user door: `/api/wiki/*`, the account owner and nobody else (design §5.1, contract
 * `agentSurface.doors.user`).
 *
 * DECIDING LIVES HERE AND NOWHERE ELSE. `POST /wiki/changesets/:id/decide` refuses every request that
 * carries a session header, whatever that session's role, and the runner door has no decide route at
 * all — the two locks are on the same door on purpose (contract `agentSurface.decide`; the precedent
 * is `refuseSessionAuthoredConfirmation` in `projects/coordinator-authority.ts`).
 *
 * The owner is taken from the credential, never from a body or a query: every id below is an address
 * of one of this account's own rows, and another account's is a plain 404.
 *
 * The topic view and the timeline are here (the two contract routes the pages read); pin/unpin is
 * still not, and it is the one wiki write this door will have whose outcome is not a decision: an
 * entry's `pinned` flag is the owner arranging their own home page, and it is read by no push rule.
 *
 * An account the wiki is not switched on for (ORBIT_WIKI, `wiki-rollout.ts`) is answered 404
 * WIKI_DISABLED on every route here, before anything is read.
 */
@UseGuards(JwtAuthGuard, WikiRolloutGuard)
@Controller('wiki')
export class WikiController {
  constructor(
    private readonly wiki: WikiService,
    private readonly retrieval: WikiRetrieval,
    // The wiki chat's cards (contract `chat.drafts`): the spaces list's `chatWaiting`, and the revert route's one path to
    // a chat Apply's Undo. Optional, so the specs that stand this controller up with the wiki's two services still do.
    @Optional() private readonly drafts?: WikiChatDrafts,
  ) {}

  /**
   * What ⌘K calls (design §6, contract `agentSurface.doors.user`): entries only, each saying which
   * legs found it.
   *
   * A STATIC ROUTE, and it sits above every `:id` route in this class deliberately: Nest matches in
   * declaration order, so a `search` that came after `entries/:id` would be read as an entry whose
   * id is the word "search".
   *
   * The reader is the owner, which is what decides what is visible: the statuses asked for, active
   * by default. `space` is the space in scope and is checked as the owner's own before it is used —
   * another account's space is the same 404 every other route here answers with; leave it out and
   * the search spans every space this owner has.
   *
   * `include=docs` asks for the documents too, answered as `docs` beside `hits`; the filters are the entries' own.
   */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('search')
  @Reads('actorId', 'ownerId')
  async search(
    @CurrentUser() user: AuthUser,
    @Query('q') q?: string,
    @Query('space', PublicIdPipe) space?: string,
    @Query('kind') kind?: string | string[],
    @Query('topic') topic?: string,
    @Query('trust') trust?: string | string[],
    @Query('status') status?: string | string[],
    @Query('paths') paths?: string | string[],
    @Query('limit') limit?: string,
    @Query('semantic') semantic?: string,
    @Query('include') include?: string,
    @Query('includeChallenged') includeChallenged?: string,
  ) {
    if (space) await this.wiki.requireSpace(user.ownerId, space);
    const included = listParam(include);
    const entries = this.retrieval.search({
      ownerId: user.ownerId,
      spaceId: space ?? null,
      q,
      kinds: listParam(kind),
      topic: topic?.trim() || undefined,
      trust: listParam(trust),
      statuses: listParam(status),
      viewer: viewerOf(user),
      paths: listParam(paths),
      limit: limit === undefined ? undefined : Number(limit),
      semantic: flagParam(semantic),
      include: included,
      includeChallenged: flagParam(includeChallenged),
    });
    if (!included?.includes('docs')) return entries;
    const [found, docs] = await Promise.all([entries, this.retrieval.searchDocs(user.ownerId, space ?? null, q)]);
    return { ...found, docs };
  }

  /** The owner's spaces, each with the pending count the sidebar shows. */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('spaces')
  @Reads('actorId', 'ownerId')
  async listSpaces(@CurrentUser() user: AuthUser) {
    const spaces = await this.wiki.listSpaces(viewerOf(user));
    if (!this.drafts) return spaces;
    // What the chats add to the Wiki's waiting count (contract `space.list.chatWaiting`): applied cards whose rewrite waits.
    const waiting = await this.drafts.chatWaitingOf(viewerOf(user), spaces.map((space) => String(space.id)));
    return spaces.map((space) => ({ ...space, chatWaiting: waiting.get(String(space.id)) ?? 0 }));
  }

  /** A space the owner creates outright: a codebase, or a wiki with no repository behind it. */
  @PatScope('wiki:write', { workspaceConfinable: false })
  @Post('spaces')
  @Reads('actorId', 'ownerId')
  createSpace(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateWikiSpaceDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.createSpace(user.ownerId, dto, actingSession(request.headers), user.credential, user.actorId);
  }

  /**
   * One space. `?include=usage` adds the rolling window the home page's "Agents used the wiki" block
   * reads — the four aggregates over `wiki_exposure` that no other read of the document pays for
   * (see `WikiService.getSpaceView`).
   */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('spaces/:id')
  @Reads('actorId', 'ownerId')
  getSpace(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('include') include?: string,
  ) {
    return this.wiki.getSpaceView(viewerOf(user), id, {
      usage: askedFor(include).has('usage'),
    });
  }

  /**
   * What the space does on its own: whether it pushes, whether a reinforce applies at once, and its
   * review mode — the last the owner channel's alone, refused WIKI_OWNER_CHANNEL_ONLY to a request
   * that carries a session header, as a decide is, and refused to a personal access token with
   * maintenance and spot checks (see `WikiService.updateSpace`).
   */
  @PatScope('wiki:write', { workspaceConfinable: false })
  @Patch('spaces/:id')
  @Reads('ownerId')
  updateSpace(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: UpdateWikiSpaceDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.updateSpace(user.ownerId, id, dto, actingSession(request.headers), user.credential);
  }

  /**
   * Move this space to Trash (contract `space.trash`): it leaves every list and door at once, and what it holds is kept
   * for 365 days. The owner's alone, as who is in a space is: a session header is refused WIKI_OWNER_CHANNEL_ONLY and a
   * personal access token at the guard. So are the restore, the permanent delete and the Trash's list below.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Delete('spaces/:id')
  @Reads('ownerId')
  moveSpaceToTrash(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.moveSpaceToTrash(user.ownerId, id, actingSession(request.headers));
  }

  /** Bring this space back from Trash (contract `space.trash.restore`). Answers the space, as GET /spaces/:id does. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('spaces/:id/restore')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  restoreSpace(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.restoreSpace(user.ownerId, id, actingSession(request.headers));
  }

  /** Delete this space in Trash for good (contract `space.trash.purge`): at once from Trash, in the background from the database. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Delete('spaces/:id/purge')
  @Reads('ownerId')
  purgeSpace(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.purgeSpace(user.ownerId, id, actingSession(request.headers));
  }

  /** The owner's wikis in Trash, the newest move first (contract `space.trash.list`). */
  @PatForbidden('OWNER_INTERACTIVE')
  @Get('trash')
  @Reads('ownerId')
  listTrash(@CurrentUser() user: AuthUser) {
    return this.wiki.listTrash(user.ownerId);
  }

  /** Who is in this space and who can be added: the Workspaces card of Wiki settings (contract `space.workspaces`). */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('spaces/:id/workspaces')
  @Reads('ownerId')
  spaceWorkspaces(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.wiki.spaceWorkspaces(user.ownerId, id);
  }

  /**
   * Bring a workspace into this space, or back into it. The owner's to say, as a review mode is: who is in a space is
   * who reads its entries, so a session header is refused WIKI_OWNER_CHANNEL_ONLY and a personal access token at the guard.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('spaces/:id/workspaces')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  bindWorkspace(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: BindWikiWorkspaceDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.bindWorkspace(user.ownerId, id, dto.workspaceId, actingSession(request.headers));
  }

  /** Leave a workspace out of this space: the owner's to say, as bringing one in is. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Delete('spaces/:id/workspaces/:workspaceId')
  @Reads('ownerId')
  leaveWorkspaceOut(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('workspaceId', PublicIdPipe) workspaceId: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.leaveWorkspaceOut(user.ownerId, id, workspaceId, actingSession(request.headers));
  }

  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('spaces/:id/entries')
  @Reads('actorId', 'ownerId')
  listEntries(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('kind') kind?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wiki.listEntries(viewerOf(user), id, { kind, status, limit: limit ? Number(limit) : undefined });
  }

  /**
   * One topic's page: the entries that carry the topic's slug, newest change first. See
   * `WikiService.getTopicView` for why the name is derived from the slug.
   *
   * A `:slug`, not a `PublicIdPipe`: a topic is named by the same slug pattern a space is
   * (`WIKI_SLUG_PATTERN`), and it is not a row this door could hand back an id for.
   */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('spaces/:id/topics/:slug')
  @Reads('actorId', 'ownerId')
  getTopic(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('slug') slug: string,
  ) {
    return this.wiki.getTopicView(viewerOf(user), id, slug);
  }

  /** What changed in this space lately, newest first — the home page's timeline. */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('spaces/:id/timeline')
  @Reads('ownerId')
  timeline(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('limit') limit?: string,
  ) {
    const asked = Number(limit);
    return this.wiki.getTimeline(user.ownerId, id, Number.isFinite(asked) && asked >= 1 ? asked : undefined);
  }

  /**
   * One entry, with the sources of its current revision, its history, and who was shown it — and, on
   * this door always, where its current revision came from: the changeset, the review mode that
   * applied it and the verdict it was applied on (contract `reviewModes.run.entry`).
   */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('entries/:id')
  @Reads('actorId', 'ownerId')
  getEntry(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Query('include') include?: string) {
    const asked = askedFor(include);
    return this.wiki.getEntry(viewerOf(user), id, {
      sources: asked.has('sources'),
      history: asked.has('history'),
      exposure: asked.has('exposure'),
      appliedBy: true,
    });
  }

  /**
   * The owner's Reject of an entry a review mode applied and nobody has confirmed (contract
   * `reviewModes.entryReject`). The owner channel's alone, like a decide.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('entries/:id/reject')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  rejectEntry(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: WikiEntryRejectDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.rejectEntry(user.ownerId, user.actorId, id, dto, actingSession(request.headers));
  }

  /**
   * The owner's Confirm of an entry a review mode applied and nobody has vouched for, tainted or not
   * (contract `reviewModes.entryConfirm`): trust confirmed, a revision the owner authored, and pushed
   * from then on. The owner channel's alone, like a decide — no agent confirms anything.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('entries/:id/confirm')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  confirmEntry(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.confirmEntry(user.ownerId, user.actorId, id, actingSession(request.headers));
  }

  /**
   * What waits for the owner, newest first, across every space or one of them. Supports cursor/offset pagination.
   * `handled=true` answers the open challenges that are maintenance's instead, which the list without it leaves out.
   */
  @PatScope('wiki:read', { workspaceConfinable: false })
  @Get('review')
  @Reads('actorId', 'ownerId')
  review(
    @CurrentUser() user: AuthUser,
    @Query('space', PublicIdPipe) space?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
    @Query('cursor') cursor?: string,
    @Query('handled') handled?: string,
  ) {
    const parsedLimit = limit !== undefined && limit.trim() !== '' ? Number(limit) : undefined;
    const parsedOffset = offset !== undefined && offset.trim() !== '' ? Number(offset) : undefined;
    return this.wiki.listReview(viewerOf(user), space, {
      limit: parsedLimit !== undefined && Number.isFinite(parsedLimit) ? Math.trunc(parsedLimit) : undefined,
      offset: parsedOffset !== undefined && Number.isFinite(parsedOffset) ? Math.trunc(parsedOffset) : undefined,
      cursor,
      handled: handled === 'true',
    });
  }

  /**
   * The owner's own write, which applies at once (contract `effectPolicy.origins.owner`) — what Add to
   * Wiki and the Review page's Edit both call, and the same entry point an agent's proposal takes.
   */
  @PatScope('wiki:write', { workspaceConfinable: false })
  @Post('spaces/:id/changesets')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  async propose(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: WikiProposeDto) {
    const principal: WikiPrincipal = {
      origin: 'owner',
      ownerId: user.ownerId,
      userId: user.actorId,
      sessionId: null,
    };
    return answerFor(await this.wiki.submitChangeset(principal, id, dto));
  }

  /**
   * The owner's answer to one or more pending ops: accept, edit or reject — and, for a challenge,
   * Re-confirm, Amend or Retire the entry it names (contract `anchorRules.verify.answers`).
   *
   * `assertOwnerChannel` runs before anything is read: a request that carries a session header is
   * refused WIKI_OWNER_CHANNEL_ONLY however it authenticated, because an agent reporting a person's
   * answer is not a person answering.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('changesets/:id/decide')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  decide(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: WikiDecideDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    return this.wiki.decide(user.ownerId, user.actorId, id, dto.decisions, actingSession(request.headers));
  }

  /**
   * Take back a run: every op of the changeset its space's review mode applied at once and the owner
   * has not answered (contract `reviewModes.revert`). The owner channel's alone, like a decide.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('changesets/:id/revert')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  async revert(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Body() dto?: WikiRevertDto,
  ) {
    // A chat Apply's changeset is taken back by the card's Undo, which restores its sections too (contract
    // `reviewModes.chat.revert`: one path). Every other changeset is reverted as ever.
    const acting = actingSession(request.headers);
    if (!acting && this.drafts && !dto?.opId) {
      const undone = await this.drafts.undoForChangeset(user.ownerId, user.actorId, id, acting);
      if (undone) return undone;
    }
    return this.wiki.revertChangeset(user.ownerId, user.actorId, id, acting, dto?.opId);
  }

  /**
   * Send back to their verification the ops of one space that a verdict decided without being able
   * to read any of their sources, and — in an automatic space — the tainted ops that wait for the
   * owner (contract `reviewModes.verification.reopen`). The owner channel's alone; the one-off import
   * calls the service method itself.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('spaces/:id/verifications/reopen')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  reopenVerifications(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    const principal: WikiPrincipal = { origin: 'owner', ownerId: user.ownerId, userId: user.actorId, sessionId: null };
    return this.wiki.reopenVerifications(principal, id, actingSession(request.headers));
  }
}

/** `?include=a,b` as a set, the way both routes that take one read it. */
function askedFor(include: string | undefined): Set<string> {
  return new Set((include ?? '').split(',').map((part) => part.trim()).filter(Boolean));
}

/**
 * The calling session a decide arrived with, if any. Scanned by PREFIX rather than by the two header
 * names in use today: `X-Orbit-Session-Id`, `X-Orbit-Session-Token` and whatever a later credential
 * adds are one family, and a decide that carried any of them is a session's.
 */
export function actingSession(headers: Record<string, string | string[] | undefined>): string | null {
  const name = Object.keys(headers).find((header) => header.toLowerCase().startsWith('x-orbit-session-'));
  if (!name) return null;
  const value = headers[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}
