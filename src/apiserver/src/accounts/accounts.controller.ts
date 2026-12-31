import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { Runner } from '@prisma/client';
import { Reads, ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { TeamRole } from '../auth/team-role';
import { type AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import type { WorkKind } from '../auth/work-visibility';
import { CurrentRunner } from '../runner-api/current-runner.decorator';
import { RunnerAuthGuard } from '../runner-api/runner-auth.guard';
import { orbitModelsOwnerOnly } from '../providers/orbit-models-credit.controller';
import { SharedRateLimiter, visitorAddress } from '../shared/public-surface.guard';
import { AccountsService } from './accounts.service';
import { BillingEnabledGuard } from './billing-switch';
import { BillingService } from './billing.service';
import { TeamJoinService } from './team-join.service';
import { AcceptInviteDto, ChangeRoleDto, ConfirmPoolMoveDto, CreateTeamDto, DeleteTeamDto, HandOverDto, InviteMemberDto, LetInDto, MakeJoinLinkDto, PushAsMeAnswerDto, SetMemberCapDto, SetOrbitModelsDto, SetSpendCapDto, SetTeamSeatsDto, TeamNameDto, WorkVisibilityDto } from './dto';

/** How often one address may ask what an invitation is for: a person asks once or twice. */
const INVITE_VIEW_RATE_LIMIT = { max: 60, windowMs: 60_000 };

/** What an invitation or a team's link is for, read by whoever holds it: the page says it before asking anybody to sign in. */
@Controller('accounts')
export class AccountInviteViewController {
  private readonly limiter = new SharedRateLimiter(INVITE_VIEW_RATE_LIMIT, 'too many invitations opened from this address, slow down');

  constructor(
    private readonly accounts: AccountsService,
    private readonly joins: TeamJoinService,
  ) {}

  /** A POST, so that the token is in no address and no access log. */
  @Post('invites/view')
  @HttpCode(HttpStatus.OK)
  @ReadsNeither()
  view(@Req() req: Request, @Body() dto: AcceptInviteDto) {
    this.limiter.take(visitorAddress(req));
    return this.accounts.inviteView(dto.token);
  }

  @Post('join/view')
  @HttpCode(HttpStatus.OK)
  @ReadsNeither()
  viewLink(@Req() req: Request, @Body() dto: AcceptInviteDto) {
    this.limiter.take(visitorAddress(req));
    return this.joins.view(dto.token);
  }
}

/** The person's own side: which accounts they are in, a team of their making, and an invitation they were sent. */
@PatForbidden('ACCOUNT')
@UseGuards(JwtAuthGuard)
@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly joins: TeamJoinService,
  ) {}

  /** Every account the caller is in, their own first, with their role, its size and what waits on them there. */
  @Get()
  @Reads('actorId')
  list(@CurrentUser() user: AuthUser) {
    return this.accounts.list(user.actorId);
  }

  /** A new team, with the caller as its OWNER. */
  @Post()
  @Reads('actorId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTeamDto) {
    return this.accounts.create(user.actorId, dto.name, dto.key);
  }

  /** Joins the team an emailed invitation is for. Only the account with the invited address can. */
  @Post('invites/accept')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  accept(@CurrentUser() user: AuthUser, @Body() dto: AcceptInviteDto) {
    return this.accounts.accept(user.actorId, { token: dto.token });
  }

  /** The open invitations sent to the caller's own address. */
  @Get('invites')
  @Reads('actorId')
  invites(@CurrentUser() user: AuthUser) {
    return this.accounts.invitesFor(user.actorId);
  }

  /** Joins the team one of them is for. */
  @Post('invites/:id/accept')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  acceptMine(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.accept(user.actorId, { id });
  }

  /** Where the caller stands with the team of a link: in it, or what came of asking. */
  @Post('join/mine')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  myRequest(@CurrentUser() user: AuthUser, @Body() dto: AcceptInviteDto) {
    return this.joins.mine(user.actorId, dto.token);
  }

  /** Asks to join the team of a link. Nobody is in by it: an owner or admin answers. */
  @Post('join')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  ask(@CurrentUser() user: AuthUser, @Body() dto: AcceptInviteDto) {
    return this.joins.ask(user.actorId, dto.token);
  }

  @Delete('join/:id')
  @Reads('actorId')
  withdraw(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.joins.withdraw(user.actorId, id);
  }
}

/**
 * The team a request acts in (X-Orbit-Account): its name and its members. JwtAuthGuard holds each route to its role
 * (auth/team-role.ts); what an ADMIN may not do to an OWNER depends on the member, and is AccountsService's.
 */
@PatForbidden('ACCOUNT')
@UseGuards(JwtAuthGuard)
@TeamRole('ADMIN')
@Controller('account')
export class AccountController {
  constructor(
    private readonly accounts: AccountsService,
    private readonly joins: TeamJoinService,
    private readonly billingRecords: BillingService,
  ) {}

  @Patch()
  @Reads('actorId', 'ownerId')
  rename(@CurrentUser() user: AuthUser, @Body() dto: TeamNameDto) {
    return this.accounts.rename(user.ownerId, user.actorId, dto.name);
  }

  /** Deletes the team (OWNER only, docs/team-design.md §4.1): closed at once, erased by `purgeBy`. Repeats its name. */
  @Delete()
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  deleteTeam(@CurrentUser() user: AuthUser, @Body() dto: DeleteTeamDto) {
    return this.accounts.deleteTeam(user.ownerId, user.actorId, dto.name);
  }

  /** Who is in the account, and the invitations nobody has answered. */
  @Get('members')
  @Reads('ownerId')
  members(@CurrentUser() user: AuthUser) {
    return this.accounts.members(user.ownerId);
  }

  /** Computed pooled allowances, spend cap and per-member usage totals for an OWNER (docs/team-design.md §8.1). */
  @Get('usage')
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  usage(@CurrentUser() user: AuthUser, @Query('month') month?: string) {
    return this.accounts.usage(user.ownerId, user.actorId, month);
  }

  /** The plan, the period's core-hours and what stops them, for every member; the balance and every amount for an OWNER alone. */
  @Get('billing')
  @UseGuards(BillingEnabledGuard)
  @Reads('actorId', 'ownerId')
  billing(@CurrentUser() user: AuthUser) {
    return this.accounts.billing(user.ownerId, user.actorId);
  }

  /** What changed the balance, newest first, a page at a time. */
  @Get('billing/entries')
  @UseGuards(BillingEnabledGuard)
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  billingEntries(@CurrentUser() user: AuthUser, @Query('before', PublicIdPipe) before?: string) {
    return this.accounts.billingEntries(user.ownerId, user.actorId, before);
  }

  /** Set the team's paid seats (OWNER only, docs/team-design.md §8.1). */
  @Put('seats')
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  setSeats(@CurrentUser() user: AuthUser, @Body() dto: SetTeamSeatsDto) {
    return this.accounts.setSeats(user.ownerId, user.actorId, dto.seats);
  }

  /** Set the account's monthly overage spend cap in USD (OWNER only, docs/team-design.md §8.1). */
  @Put('spend-cap')
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  setSpendCap(@CurrentUser() user: AuthUser, @Body() dto: SetSpendCapDto) {
    return this.accounts.setSpendCap(user.ownerId, user.actorId, dto.spendCapUsd);
  }

  /** Whether the balance pays for Orbit models, up to how much a month, and what they have cost (docs/orbit-models-design.md §6.2). */
  @Get('orbit-models')
  @UseGuards(BillingEnabledGuard)
  @TeamRole('OWNER')
  @Reads('ownerId')
  orbitModels(@CurrentUser() user: AuthUser, @Req() req: Request) {
    orbitModelsOwnerOnly(req);
    return this.billingRecords.orbitModels(user.ownerId);
  }

  /**
   * Sets them. An owner's own act, signed in: whoever acts for a session is refused, as every access token is by the scope of
   * this controller (rule 6: an agent cannot turn on paying or raise the limit).
   */
  @Put('orbit-models')
  @UseGuards(BillingEnabledGuard)
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  setOrbitModels(@CurrentUser() user: AuthUser, @Body() dto: SetOrbitModelsDto, @Req() req: Request) {
    orbitModelsOwnerOnly(req);
    return this.billingRecords.setOrbitModels(user.ownerId, user.actorId, dto);
  }

  /** Set or clear an optional monthly sandbox core-hours cap for one team member (OWNER only, docs/team-design.md §8.1). */
  @Put('members/:userId/cap')
  @TeamRole('OWNER')
  @Reads('actorId', 'ownerId')
  setMemberCap(@CurrentUser() user: AuthUser, @Param('userId', PublicIdPipe) userId: string, @Body() dto: SetMemberCapDto) {
    return this.accounts.setMemberCap(user.ownerId, user.actorId, userId, dto.sandboxCoreHoursCap);
  }

  /** What changed in the team and who changed it, newest first, a page at a time (docs/team-design.md §8). */
  @Get('audit-log')
  @TeamRole('ADMIN')
  @Reads('ownerId')
  auditLog(@CurrentUser() user: AuthUser, @Query('before', PublicIdPipe) before?: string) {
    return this.accounts.auditLog(user.ownerId, user.role, before);
  }

  @Post('invites')
  @Reads('actorId', 'ownerId')
  invite(@CurrentUser() user: AuthUser, @Body() dto: InviteMemberDto) {
    return this.accounts.invite(user.ownerId, user.actorId, dto.email, dto.role);
  }

  @Delete('invites/:id')
  @Reads('actorId', 'ownerId')
  revokeInvite(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.revokeInvite(user.ownerId, user.actorId, id);
  }

  /** The team's link, by which people ask to join (docs/team-onboarding-design.md §4). */
  @Get('join-link')
  @TeamRole('ADMIN')
  @Reads('ownerId')
  joinLink(@CurrentUser() user: AuthUser) {
    return this.joins.link(user.ownerId);
  }

  @Post('join-link')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  makeJoinLink(@CurrentUser() user: AuthUser, @Body() dto: MakeJoinLinkDto) {
    return this.joins.makeLink(user.ownerId, user.actorId, dto.replace === true);
  }

  @Delete('join-link')
  @Reads('actorId', 'ownerId')
  endJoinLink(@CurrentUser() user: AuthUser) {
    return this.joins.endLink(user.ownerId, user.actorId);
  }

  @Get('join-requests')
  @TeamRole('ADMIN')
  @Reads('ownerId')
  joinRequests(@CurrentUser() user: AuthUser) {
    return this.joins.requests(user.ownerId);
  }

  @Post('join-requests/:id/approve')
  @Reads('actorId', 'ownerId')
  letIn(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: LetInDto) {
    return this.joins.decide(user.ownerId, user.actorId, id, dto.role);
  }

  @Post('join-requests/:id/decline')
  @Reads('actorId', 'ownerId')
  declineJoin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.joins.decide(user.ownerId, user.actorId, id, null);
  }

  @Patch('members/:userId')
  @Reads('actorId', 'ownerId')
  changeRole(@CurrentUser() user: AuthUser, @Param('userId', PublicIdPipe) userId: string, @Body() dto: ChangeRoleDto) {
    return this.accounts.changeRole(user.ownerId, user.actorId, userId, dto.role);
  }

  @Get('visibility-default')
  @Reads('actorId', 'ownerId')
  visibilityDefault(@CurrentUser() user: AuthUser) {
    return this.accounts.visibilityDefault(user.ownerId, user.actorId);
  }

  @Patch('members/:userId/visibility-default')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  setVisibilityDefault(@CurrentUser() user: AuthUser, @Param('userId', PublicIdPipe) userId: string, @Body() dto: WorkVisibilityDto) {
    return this.accounts.setVisibilityDefault(user.ownerId, user.actorId, userId, dto.visibility);
  }

  /** The caller's own answer to whether Push as me may use their GitHub connection in this team, and whether to ask now. */
  @Get('push-as-me')
  @Reads('actorId', 'ownerId')
  pushAsMe(@CurrentUser() user: AuthUser) {
    return this.accounts.pushAsMe(user.ownerId, user.actorId);
  }

  @Put('push-as-me')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  answerPushAsMe(@CurrentUser() user: AuthUser, @Body() dto: PushAsMeAnswerDto) {
    return this.accounts.answerPushAsMe(user.ownerId, user.actorId, dto.answer);
  }

  @Patch('work/:kind/:id/visibility')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  setWorkVisibility(@CurrentUser() user: AuthUser, @Param('kind') kind: WorkKind, @Param('id', PublicIdPipe) id: string, @Body() dto: WorkVisibilityDto) {
    return this.accounts.setWorkVisibility(user.ownerId, user.actorId, kind, id, dto.visibility);
  }

  @Post('work/task/:id/move-in')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  moveTaskIn(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.moveTaskIn(user.actorId, user.ownerId, id);
  }

  @Post('work/task/:id/move-out')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  requestTaskMoveOut(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.requestTaskMoveOut(user.ownerId, user.actorId, id);
  }

  /** The card for moving a shared pool of the caller's own into the team; the POST sends its `confirm` back. */
  @Get('pools/:id/move-in')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  poolMoveCard(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.poolMoveCard(user.ownerId, user.actorId, id);
  }

  @Post('pools/:id/move-in')
  @Reads('actorId', 'ownerId')
  movePoolIn(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ConfirmPoolMoveDto) {
    return this.accounts.movePoolIn(user.ownerId, user.actorId, id, dto.confirm);
  }

  @Get('move-requests')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  moveRequests(@CurrentUser() user: AuthUser) {
    return this.accounts.moveRequests(user.ownerId, user.actorId);
  }

  @Post('move-requests/:id/approve')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  approveMove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.decideTaskMoveOut(user.ownerId, user.actorId, id, true);
  }

  @Post('move-requests/:id/decline')
  @TeamRole('ADMIN')
  @Reads('actorId', 'ownerId')
  declineMove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.accounts.decideTaskMoveOut(user.ownerId, user.actorId, id, false);
  }

  @Delete('members/:userId')
  @Reads('actorId', 'ownerId')
  removeMember(@CurrentUser() user: AuthUser, @Param('userId', PublicIdPipe) userId: string) {
    return this.accounts.removeMember(user.ownerId, user.actorId, userId);
  }

  /** Another member in charge of a session, a task, a project or a schedule: by the one in charge of it, or an ADMIN where it is shared. */
  @Patch('work/:kind/:id/responsible')
  @TeamRole('MEMBER')
  @Reads('actorId', 'ownerId')
  handOver(@CurrentUser() user: AuthUser, @Param('kind') kind: WorkKind, @Param('id', PublicIdPipe) id: string, @Body() dto: HandOverDto) {
    return this.accounts.handOver(user.ownerId, user.actorId, kind, id, dto.userId);
  }

  /** Any member leaves, whatever their role; the last OWNER cannot. */
  @Post('leave')
  @HttpCode(HttpStatus.OK)
  @TeamRole('VIEWER')
  @Reads('actorId', 'ownerId')
  leave(@CurrentUser() user: AuthUser) {
    return this.accounts.leave(user.ownerId, user.actorId);
  }
}

/** The same for an agent, by its runner's credential, in the account of the session it runs in: core-hours and no amount. */
@UseGuards(BillingEnabledGuard, RunnerAuthGuard)
@Controller('runner/billing')
@ReadsNeither()
export class RunnerBillingController {
  constructor(private readonly accounts: AccountsService) {}

  @Get()
  read(@CurrentRunner() runner: Runner) {
    return this.accounts.billingForAgent(runner.ownerId);
  }
}
