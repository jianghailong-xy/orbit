import {
  Body, Controller, Get, Headers, HttpCode, HttpStatus, Optional, Param, Post, Query, Req, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { actingSession } from '../wiki/wiki.controller';
import { AnswerGitIdentityDto, ApplyOwnerRequestChangeDto, CompleteOwnerRequestDto, DeclineOwnerRequestDto, SubmitOwnerSecretDto } from './dto';
import { GitIdentityRequestsService } from './git-identity-requests.service';
import { OwnerRequestsService, ownerRequestClient } from './owner-requests.service';
import { OwnerSecretsService, refuseActingSession } from './owner-secrets.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole } from '../auth/team-role';
import { listViewerOf } from '../auth/work-visibility';
import { HiddenWork } from '../auth/work-visibility.interceptor';

/**
 * The account owner's side of owner requests: read them, and end them as done or declined.
 * Sessions file and withdraw them through `RunnerOwnerRequestsController`.
 */
@UseGuards(JwtAuthGuard)
@PatForbidden('NO_SCOPE')
@Controller('owner-requests')
export class OwnerRequestsController {
  constructor(
    private readonly requests: OwnerRequestsService,
    private readonly secrets: OwnerSecretsService,
    /** Optional so the specs that build this controller by hand need not build the sessions it resumes through. */
    @Optional() private readonly gitIdentity?: GitIdentityRequestsService,
  ) {}

  /** `?state=open` (the default), `done`, `declined`, `expired`, `withdrawn` or `all`; newest first. */
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser, @Query('state') state?: string, @Query('scope') scope?: string) {
    return this.requests.list(listViewerOf(user, scope), state);
  }

  @Get('account-settings')
  @TeamRole('ADMIN')
  @Reads('ownerId')
  accountSettings(@CurrentUser() user: AuthUser) {
    return this.requests.accountSettingsProposals(user.ownerId);
  }

  @Post(':id/apply-account-settings')
  @HttpCode(HttpStatus.OK)
  @TeamRole('ADMIN')
  @HiddenWork('OPEN', 'An account settings decision has its own account and role check and returns no asking session')
  @Reads('ownerId', 'actorId')
  applyAccountSettings(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.applyAccountSettings(user.ownerId, user.actorId, id, actingSession(request.headers), ownerRequestClient(client));
  }

  @Get(':id')
  @Reads('actorId', 'ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.requests.get(user.ownerId, id, user.actorId);
  }

  @Post(':id/done')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  complete(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: CompleteOwnerRequestDto,
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.complete(user.ownerId, id, dto, ownerRequestClient(client), user.actorId);
  }

  @Post(':id/decline')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  decline(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: DeclineOwnerRequestDto,
    @Headers('x-orbit-client') client?: string,
    @Headers('x-orbit-session-id') actingSessionHeader?: string,
  ) {
    return this.requests.decline(
      user.ownerId,
      id,
      dto.reason,
      ownerRequestClient(client),
      dto.sendAsWritten,
      actingSessionHeader?.trim() || null,
      user.actorId,
      user.credential,
    );
  }

  @Post(':id/confirm-public-preview')
  @PatForbidden('OWNER_INTERACTIVE')
  @Reads('actorId', 'ownerId')
  @HttpCode(HttpStatus.OK)
  confirmPublicPreview(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.confirmPublicPreview(
      user.ownerId, id, actingSession(request.headers), user.credential, ownerRequestClient(client), user.actorId,
    );
  }

  /**
   * The owner's Create wiki on a WIKI_CREATE card (docs/wiki-explicit-creation-design.md §3.6): makes the wiki with
   * maintenance on and its plan's first draft asked for, and settles the card DONE. Answers with the card. Refused
   * WIKI_OWNER_CHANNEL_ONLY to a request carrying an acting session.
   */
  @Post(':id/create-wiki')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  createWiki(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.createWiki(user.ownerId, id, actingSession(request.headers), ownerRequestClient(client), user.credential, user.actorId);
  }

  /**
   * The owner's Save changes on a SETTINGS_CHANGE card (docs/settings-from-conversation-design.md §5.2): writes the
   * card's settings, marks each as changed from the asking conversation, and settles the card DONE. Answers with the
   * card. 409 SETTINGS_STALE, writing nothing, when a setting changed since it was proposed; refused
   * SETTINGS_OWNER_CHANNEL_ONLY to a request carrying an acting session.
   */
  @Post(':id/apply-settings')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @TeamRole('MEMBER')
  @Reads('ownerId', 'actorId')
  applySettings(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.applySettings(user.ownerId, id, actingSession(request.headers), ownerRequestClient(client), user.actorId);
  }

  /**
   * The owner's Reopen on a PROJECT_REOPEN card (docs/project-reopen-request-design.md §4.2): reopens the project
   * exactly as the project page's Reopen press does and settles every pending PROJECT_REOPEN of the project DONE, in one
   * transaction. Answers with the card. Refused REOPEN_OWNER_CHANNEL_ONLY to a request carrying an acting session, and
   * to a personal access token (OWNER_INTERACTIVE): a session never answers its own card.
   */
  @Post(':id/reopen-project')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  reopenProject(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.reopenProject(user.ownerId, id, actingSession(request.headers), ownerRequestClient(client), user.actorId);
  }

  /**
   * The owner's Confirm on a LANDING_POLICY_CHANGE card (docs/design/agent-first-landing.md §9.3, §10.3):
   * applies the coordinator's proposed landing policy edit, bumps policyRevision, and settles the card DONE.
   * Refused LANDING_POLICY_OWNER_CHANNEL_ONLY to any request carrying an acting session, and refused to
   * personal access tokens (`@PatForbidden('OWNER_INTERACTIVE')`).
   */
  @Post(':id/apply-landing-policy')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  applyLandingPolicy(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.applyLandingPolicyChange(
      user.ownerId,
      id,
      actingSession(request.headers),
      ownerRequestClient(client),
      user.actorId,
    );
  }

  /**
   * The owner's Apply on a CHANGE card (docs/design/owner-request-change.md §4): writes the runner's Max Concurrent — the
   * requested value or the one the owner typed — and settles the card DONE with `{ applied, actualBefore }`, in one
   * transaction. Answers with the card, and with `notice` when a managed runner's ceiling lowered the value, as
   * `PATCH /runners/:id` answers. Guarded as `PATCH /runners/:id` is: no access token changes a runner, so none
   * applies a change either, the asking agent's own included.
   */
  @Post(':id/apply')
  @PatForbidden('RUNNER_CONTROL')
  @HttpCode(HttpStatus.OK)
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  applyChange(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ApplyOwnerRequestChangeDto,
    @Headers('x-orbit-client') client?: string,
  ) {
    return this.requests.applyChange(user.ownerId, id, dto.maxConcurrent, ownerRequestClient(client), user.actorId);
  }

  /**
   * The owner's answer on a GIT_IDENTITY card: the git name and email for the request's repository on its runner. Sent to
   * that runner as the main-checkout set_identity action, which writes them to the repository's .git/config only; once
   * saved, the card is settled DONE and every write paused on it is asked for again. 400 GIT_IDENTITY_INVALID for a blank
   * or multi-line value, with nothing sent. Guarded as Apply is: no access token writes to a runner's repository.
   */
  @Post(':id/git-identity')
  @PatForbidden('RUNNER_CONTROL')
  @HttpCode(HttpStatus.OK)
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  answerGitIdentity(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: AnswerGitIdentityDto,
    @Headers('x-orbit-client') client?: string,
  ) {
    if (!this.gitIdentity) throw new ServiceUnavailableException('answering a git identity request is not available here');
    return this.gitIdentity.answer(user.ownerId, id, dto, ownerRequestClient(client), user.actorId);
  }

  /**
   * The owner enters a SECRET request's key (design §4.2 step 1). Answers with the request as the card shows it, which
   * never carries the value. The request becomes DONE only when the runner acknowledges delivery.
   */
  @Post(':id/secret')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  async submitSecret(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SubmitOwnerSecretDto,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    refuseActingSession(request.headers);
    await this.secrets.submit(user.ownerId, id, dto, user.actorId);
    return this.requests.get(user.ownerId, id, user.actorId);
  }

  /** The owner takes back a key that has not reached the runner yet. */
  @Post(':id/secret/cancel')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  async cancelSecret(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    refuseActingSession(request.headers);
    await this.secrets.cancel(user.ownerId, id, user.actorId);
    return this.requests.get(user.ownerId, id, user.actorId);
  }

  /** The owner's Revoke: the runner removes the key on its next heartbeat. */
  @Post(':id/secret/revoke')
  @PatForbidden('OWNER_INTERACTIVE')
  @HttpCode(HttpStatus.OK)
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  async revokeSecret(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    refuseActingSession(request.headers);
    await this.secrets.revoke(user.ownerId, id, user.actorId);
    return this.requests.get(user.ownerId, id, user.actorId);
  }
}
