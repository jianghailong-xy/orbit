import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import type {
  GuideCheck, GuideCheckCollectBody, GuideFeedbackSendBody, HelpAskAdminResult, HelpAskConversation, HelpAskCreateBody, HelpAskFollowUpBody, HelpAskList, HelpAskStuck, HelpAskStuckBody, UiLanguage,
} from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { humanErrorBody, resolveRequestLocale, withErrorKey } from '../common/human-error';
import { PublicIdPipe } from '../common/public-id';
import { ownerRequestClient } from '../owner-requests/owner-requests.service';
import { actingSession } from '../wiki/wiki.controller';
import { HelpAsk } from './help-ask';
import { HelpAskActions } from './help-ask-actions';
import { HelpAskFeedbacks } from './help-ask-feedback';
import { HelpAskProbes } from './help-ask-probes';

type Headers = Record<string, string | string[] | undefined>;

/** A guide door only the account owner, signed in, may use was reached on a session's behalf. */
export const GUIDE_OWNER_CHANNEL_ONLY = 'GUIDE_OWNER_CHANNEL_ONLY';

/**
 * Whether an answer to this request's question may carry a card (docs/guide-in-ask-design.md §8 Q3): only for the
 * person signed in. A personal access token, an administrator viewing as the user, and a request made on a session's
 * behalf get links and explanations only.
 */
function mayGetCards(user: AuthUser, headers: Headers): boolean {
  return user.credential?.kind === 'LOGIN' && actingSession(headers) === null;
}

/**
 * The guide's owner doors refuse a request made on a session's behalf: collecting from a machine, sending what it
 * collected to the model, and approving an action are the person's own presses. A personal access token is refused
 * before this, by @PatForbidden('OWNER_INTERACTIVE').
 */
function refuseActingSession(headers: Headers): void {
  if (actingSession(headers) !== null) {
    throw new ForbiddenException(withErrorKey({
      code: GUIDE_OWNER_CHANNEL_ONLY,
      message: 'Only the account owner, signed in, can do this; a request on a session\'s behalf cannot.',
    }, 'server.errGuideOwnerChannel'));
  }
}

type RequestWithHeaders = { headers?: Record<string, unknown> };

function explicitRequestLocale(req: RequestWithHeaders): UiLanguage | undefined {
  const raw = req?.headers?.['x-orbit-locale'];
  if (typeof raw === 'string' && raw.trim().length > 0) return resolveRequestLocale(req);
  if (Array.isArray(raw) && raw.some((v) => typeof v === 'string' && v.trim().length > 0)) return resolveRequestLocale(req);
  return undefined;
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
  constructor(private readonly ask: HelpAsk, private readonly probes: HelpAskProbes, private readonly actions: HelpAskActions, private readonly feedback: HelpAskFeedbacks) {}

  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post()
  // Typed, and carrying no id: HelpAsk reads it by hand all the same, as a client may send anything.
  create(@CurrentUser() user: AuthUser, @Body() body: HelpAskCreateBody, @Req() request: { headers: Headers }): Promise<{ id: string }> {
    return this.ask.create(user.userId, body, mayGetCards(user, request.headers), explicitRequestLocale(request));
  }

  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('conversations')
  list(@CurrentUser() user: AuthUser, @Req() req: RequestWithHeaders): Promise<HelpAskList> {
    return this.ask.list(user.userId, explicitRequestLocale(req));
  }

  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Req() req: RequestWithHeaders): Promise<HelpAskConversation> {
    return this.ask.get(user.userId, id, explicitRequestLocale(req));
  }

  /** A follow-up question in the same Ask. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/messages')
  followUp(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: HelpAskFollowUpBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    return this.ask.followUp(user.userId, id, body, mayGetCards(user, request.headers), explicitRequestLocale(request));
  }

  // ── Machine checks (docs/guide-in-ask-design.md §4.4, board 02 ②) ───────────────────────────────────────────────
  // Three presses, each the person's own: no access token (OWNER_INTERACTIVE) and no session acting for them.

  /**
   * Collect: asks one of the person's machines to run the named checks and hold the redacted result for them to read.
   * Anything that is not a named check on that machine is refused whole, GUIDE_CHECK_REFUSED, and nothing is asked.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks')
  collectChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: GuideCheckCollectBody,
    @Req() request: { headers: Headers },
  ): Promise<GuideCheck> {
    refuseActingSession(request.headers);
    return this.probes.collect(user.userId, id, body);
  }

  /** Send to the assistant: from here the model reads what the machine collected. Answers the Ask, working on it. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks/:checkId/send')
  @HttpCode(HttpStatus.OK)
  sendChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('checkId', PublicIdPipe) checkId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    return this.ask.sendCheck(user.userId, id, checkId, explicitRequestLocale(request));
  }

  /** Discard: what the machine collected is deleted, unsent. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks/:checkId/discard')
  @HttpCode(HttpStatus.OK)
  discardChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('checkId', PublicIdPipe) checkId: string,
    @Req() request: { headers: Headers },
  ): Promise<GuideCheck> {
    refuseActingSession(request.headers);
    return this.probes.discard(user.userId, id, checkId);
  }

  // ── Action cards (docs/guide-in-ask-design.md §4.3, board 02 ①) ─────────────────────────────────────────────────
  // The only doors that carry out what the guide proposed, and each is the owner's own press: no access token
  // (OWNER_INTERACTIVE) and no session acting for them. Proposing a card carries nothing out.

  /**
   * Approve: writes the card's setting, or re-sends its message, once. 409 GUIDE_ACTION_NOT_PENDING for a card already
   * decided, 409 GUIDE_ACTION_STALE when what it would change has moved; nothing is written either way.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/actions/:actionId/approve')
  @HttpCode(HttpStatus.OK)
  async approveAction(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('actionId', PublicIdPipe) actionId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.actions.approve(user.userId, id, actionId, ownerRequestClient(request.headers['x-orbit-client']));
    return this.ask.get(user.userId, id, explicitRequestLocale(request));
  }

  /** Dismiss: the card is declined and nothing is carried out. The guide does not propose it again in this Ask. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/actions/:actionId/dismiss')
  @HttpCode(HttpStatus.OK)
  async dismissAction(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('actionId', PublicIdPipe) actionId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.actions.dismiss(user.userId, id, actionId, ownerRequestClient(request.headers['x-orbit-client']));
    return this.ask.get(user.userId, id, explicitRequestLocale(request));
  }

  // ── The Send feedback card (docs/guide-in-ask-design.md §4.9, board 08) ─────────────────────────────────────────

  /** Send: the report, as the person edited it, becomes a task of an admin's, once. Their own press, as above. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/feedback/:feedbackId')
  @HttpCode(HttpStatus.OK)
  async sendFeedback(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('feedbackId', PublicIdPipe) feedbackId: string,
    @Body() body: GuideFeedbackSendBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.feedback.send(user.userId, id, feedbackId, body, request.headers['x-orbit-client']);
    return this.ask.get(user.userId, id, explicitRequestLocale(request));
  }

  /** Still stuck (board 02 ② right frame): who Ask your admin sends to. */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id/stuck')
  stuck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskStuck> {
    return this.ask.stuck(user.userId, id);
  }

  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/stuck')
  // Typed, and carrying no id: the choice is checked by hand all the same, as a client may send anything.
  recordStuck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() body: HelpAskStuckBody): Promise<void> {
    const choice = (body as Partial<HelpAskStuckBody> | null)?.choice;
    if (choice !== 'retry') throw new BadRequestException(humanErrorBody('Choose retry.', 'server.errHelpAskStuckChoice'));
    return this.ask.recordStuck(user.userId, id, choice);
  }

  /** Still stuck → Ask your admin: the conversation, as a task in an admin's own list. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/admin')
  askAdmin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskAdminResult> {
    return this.ask.askAdmin(user.userId, id);
  }
}
