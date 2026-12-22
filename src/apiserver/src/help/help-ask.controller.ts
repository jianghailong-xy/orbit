import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import type {
  GuideCheck, GuideCheckCollectBody, HelpAskAdminResult, HelpAskConversation, HelpAskCreateBody, HelpAskFollowUpBody, HelpAskList, HelpAskStuck, HelpAskStuckBody,
} from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthCredential, AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { ownerRequestClient } from '../owner-requests/owner-requests.service';
import { actingSession } from '../wiki/wiki.controller';
import { HelpAsk } from './help-ask';
import { TeamRole } from '../auth/team-role';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { HelpAskActions } from './help-ask-actions';
import { HelpAskProbes } from './help-ask-probes';

type Headers = Record<string, string | string[] | undefined>;

/** A guide door only the account owner, signed in, may use was reached on a session's behalf. */
export const GUIDE_OWNER_CHANNEL_ONLY = 'GUIDE_OWNER_CHANNEL_ONLY';

/**
 * Whether an answer to this request's question may carry a card (docs/guide-in-ask-design.md §8 Q3): only for the
 * person signed in. A personal access token, an administrator viewing as the user, and a request made on a session's
 * behalf get links and explanations only.
 */
function mayGetCards(credential: AuthCredential | undefined, headers: Headers): boolean {
  return credential?.kind === 'LOGIN' && actingSession(headers) === null;
}

/**
 * The guide's owner doors refuse a request made on a session's behalf: collecting from a machine, sending what it
 * collected to the model, and approving an action are the person's own presses. A personal access token is refused
 * before this, by @PatForbidden('OWNER_INTERACTIVE').
 */
function refuseActingSession(headers: Headers): void {
  if (actingSession(headers) !== null) {
    throw new ForbiddenException({
      code: GUIDE_OWNER_CHANNEL_ONLY,
      message: 'Only the account owner, signed in, can do this; a request on a session\'s behalf cannot.',
    });
  }
}

/**
 * The help center's Ask, on the user door (docs/mocks/help-center board 02): asking, following up, reading an Ask, and
 * /help → Your questions. Answered by the server on its DeepSeek key (help-ask.ts). A personal access token asks with
 * sessions:write and reads with sessions:read, as it did when an Ask was a session; one confined to workspaces is
 * refused, as an Ask is in none.
 */
@UseGuards(JwtAuthGuard)
@Controller('help/ask')
export class HelpAskController {
  constructor(private readonly ask: HelpAsk, private readonly probes: HelpAskProbes, private readonly actions: HelpAskActions) {}

  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post()
  // Typed, and carrying no id: HelpAsk reads it by hand all the same, as a client may send anything.
  @Reads('ownerId')
  create(@CurrentUser() user: AuthUser, @Body() body: HelpAskCreateBody, @Req() request: { headers: Headers }): Promise<{ id: string }> {
    return this.ask.create(user.ownerId, body, mayGetCards(user.credential, request.headers));
  }

  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('conversations')
  @Reads('ownerId')
  list(@CurrentUser() user: AuthUser): Promise<HelpAskList> {
    return this.ask.list(user.ownerId);
  }

  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id')
  @Reads('ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskConversation> {
    return this.ask.get(user.ownerId, id);
  }

  /** A follow-up question in the same Ask. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/messages')
  @Reads('ownerId')
  followUp(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: HelpAskFollowUpBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    return this.ask.followUp(user.ownerId, id, body, mayGetCards(user.credential, request.headers));
  }

  // ── Machine checks (docs/guide-in-ask-design.md §4.4, board 02 ②) ───────────────────────────────────────────────
  // Three presses, each the person's own: no access token (OWNER_INTERACTIVE) and no session acting for them.

  /**
   * Collect: asks one of the person's machines to run the named checks and hold the redacted result for them to read.
   * Anything that is not a named check on that machine is refused whole, GUIDE_CHECK_REFUSED, and nothing is asked.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks')
  @Reads('ownerId')
  collectChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: GuideCheckCollectBody,
    @Req() request: { headers: Headers },
  ): Promise<GuideCheck> {
    refuseActingSession(request.headers);
    return this.probes.collect(user.ownerId, id, body);
  }

  /** Send to the guide: from here the model reads what the machine collected. Answers the Ask, working on it. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks/:checkId/send')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  sendChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('checkId', PublicIdPipe) checkId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    return this.ask.sendCheck(user.ownerId, id, checkId);
  }

  /** Discard: what the machine collected is deleted, unsent. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks/:checkId/discard')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  discardChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('checkId', PublicIdPipe) checkId: string,
    @Req() request: { headers: Headers },
  ): Promise<GuideCheck> {
    refuseActingSession(request.headers);
    return this.probes.discard(user.ownerId, id, checkId);
  }

  // ── Action cards (docs/guide-in-ask-design.md §4.3, board 02 ①) ─────────────────────────────────────────────────
  // The only doors that carry out what the guide proposed, and each is the owner's own press: no access token
  // (OWNER_INTERACTIVE) and no session acting for them. Proposing a card carries nothing out.

  /**
   * Approve: writes the card's setting, or re-sends its message, once. 409 GUIDE_ACTION_NOT_PENDING for a card already
   * decided, 409 GUIDE_ACTION_STALE when what it would change has moved; nothing is written either way.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('ADMIN')
  @Post(':id/actions/:actionId/approve')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId', 'actorId')
  async approveAction(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('actionId', PublicIdPipe) actionId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.actions.approve(user.ownerId, id, actionId, ownerRequestClient(request.headers['x-orbit-client']), user.actorId);
    return this.ask.get(user.ownerId, id);
  }

  /** Dismiss: the card is declined and nothing is carried out. The guide does not propose it again in this Ask. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/actions/:actionId/dismiss')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId', 'actorId')
  async dismissAction(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('actionId', PublicIdPipe) actionId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.actions.dismiss(user.ownerId, id, actionId, ownerRequestClient(request.headers['x-orbit-client']), user.actorId);
    return this.ask.get(user.ownerId, id);
  }

  /** Still stuck (board 02 ② right frame): who Ask your admin sends to, and what a GitHub report carries. */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id/stuck')
  @Reads('ownerId')
  stuck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskStuck> {
    return this.ask.stuck(user.ownerId, id);
  }

  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/stuck')
  // Typed, and carrying no id: the choice is checked by hand all the same, as a client may send anything.
  @Reads('ownerId')
  recordStuck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() body: HelpAskStuckBody): Promise<void> {
    const choice = (body as Partial<HelpAskStuckBody> | null)?.choice;
    if (choice !== 'github' && choice !== 'retry') throw new BadRequestException('Choose github or retry.');
    return this.ask.recordStuck(user.ownerId, id, choice);
  }

  /** Still stuck → Ask your admin: the conversation, as a task in an admin's own list. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/admin')
  @Reads('ownerId')
  askAdmin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskAdminResult> {
    return this.ask.askAdmin(user.ownerId, id);
  }
}
