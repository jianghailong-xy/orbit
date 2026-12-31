import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import type {
  FeedbackReplyBody, FeedbackUnreadList, GuideCheck, GuideCheckCollectBody, GuideFeedbackSendBody, GuideReplySendBody, HelpAskAdminResult, HelpAskConversation, HelpAskCreateBody, HelpAskFollowUpBody, HelpAskList, HelpAskStuck, HelpAskStuckBody, UiLanguage,
} from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthCredential, AuthUser, CurrentUser } from '../common/current-user.decorator';
import { humanErrorBody, resolveRequestLocale } from '../common/human-error';
import { PublicIdPipe } from '../common/public-id';
import { ownerRequestClient } from '../owner-requests/owner-requests.service';
import { actingSession } from '../wiki/wiki.controller';
import { HelpAsk } from './help-ask';
import { TeamRole } from '../auth/team-role';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { viewerOf } from '../auth/work-visibility';
import { FeedbackUpdates, noFeedback } from './feedback-updates';
import { HelpAskActions } from './help-ask-actions';
import { HelpAskFeedbacks } from './help-ask-feedback';
import { refuseActingSession } from './help-ask-owner-door';
import { HelpAskProbes } from './help-ask-probes';

type Headers = Record<string, string | string[] | undefined>;

/**
 * Whether an answer to this request's question may carry a card (docs/guide-in-ask-design.md §8 Q3): only for the
 * person signed in. A personal access token, an administrator viewing as the user, and a request made on a session's
 * behalf get links and explanations only.
 */
function mayGetCards(credential: AuthCredential | undefined, headers: Headers): boolean {
  return credential?.kind === 'LOGIN' && actingSession(headers) === null;
}

type RequestWithHeaders = { headers?: Record<string, unknown> };

function explicitRequestLocale(headers: Record<string, unknown> | undefined): UiLanguage | undefined {
  const raw = headers?.['x-orbit-locale'];
  if (typeof raw === 'string' && raw.trim().length > 0) return resolveRequestLocale({ headers });
  if (Array.isArray(raw) && raw.some((v) => typeof v === 'string' && v.trim().length > 0)) return resolveRequestLocale({ headers });
  return undefined;
}

/**
 * The help center's Ask, on the user door (docs/mocks/help-center board 02): asking, following up, reading an Ask, and
 * /help → Your questions. Answered by the server on its DeepSeek key (help-ask.ts). A personal access token asks with
 * sessions:write and reads with sessions:read, as it did when an Ask was a session; one confined to workspaces is
 * refused, as an Ask is in none. An Ask is the person's own, in whichever account they ask it (help-ask.ts).
 */
@UseGuards(JwtAuthGuard)
@Controller('help/ask')
export class HelpAskController {
  constructor(private readonly ask: HelpAsk, private readonly probes: HelpAskProbes, private readonly actions: HelpAskActions, private readonly feedback: HelpAskFeedbacks, private readonly updates: FeedbackUpdates) {}

  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post()
  // Typed, and carrying no id: HelpAsk reads it by hand all the same, as a client may send anything.
  @Reads('actorId', 'ownerId')
  create(@CurrentUser() user: AuthUser, @Body() body: HelpAskCreateBody, @Req() request: { headers: Headers }): Promise<{ id: string }> {
    return this.ask.create(user.actorId, body, viewerOf(user), mayGetCards(user.credential, request.headers), explicitRequestLocale(request?.headers));
  }

  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('conversations')
  @Reads('actorId')
  list(@CurrentUser() user: AuthUser, @Req() req: RequestWithHeaders): Promise<HelpAskList> {
    return this.ask.list(user.actorId, explicitRequestLocale(req?.headers));
  }

  /** The person's reports with updates they have not read: the red dot on the assistant, and the lines in its panel (board 11). */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get('updates')
  @Reads('actorId')
  unread(@CurrentUser() user: AuthUser): Promise<FeedbackUnreadList> {
    return this.updates.unread(user.actorId);
  }

  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id')
  @Reads('actorId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Req() req: RequestWithHeaders): Promise<HelpAskConversation> {
    return this.ask.get(user.actorId, id, explicitRequestLocale(req?.headers));
  }

  /** A follow-up question in the same Ask. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/messages')
  @Reads('actorId', 'ownerId')
  followUp(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: HelpAskFollowUpBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    return this.ask.followUp(user.actorId, id, body, viewerOf(user), mayGetCards(user.credential, request.headers), explicitRequestLocale(request?.headers));
  }

  // ── Machine checks (docs/guide-in-ask-design.md §4.4, board 02 ②) ───────────────────────────────────────────────
  // Three presses, each the person's own: no access token (OWNER_INTERACTIVE) and no session acting for them.

  /**
   * Collect: asks one of the person's machines to run the named checks and hold the redacted result for them to read.
   * Anything that is not a named check on that machine is refused whole, GUIDE_CHECK_REFUSED, and nothing is asked.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks')
  @Reads('actorId', 'ownerId')
  collectChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: GuideCheckCollectBody,
    @Req() request: { headers: Headers },
  ): Promise<GuideCheck> {
    refuseActingSession(request.headers);
    return this.probes.collect(user.actorId, id, body, user.ownerId);
  }

  /** Send to the assistant: from here the model reads what the machine collected. Answers the Ask, working on it. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/checks/:checkId/send')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  sendChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('checkId', PublicIdPipe) checkId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    return this.ask.sendCheck(user.actorId, id, checkId, viewerOf(user), explicitRequestLocale(request?.headers));
  }

  /** Discard: what the machine collected is deleted, unsent. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/checks/:checkId/discard')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  discardChecks(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('checkId', PublicIdPipe) checkId: string,
    @Req() request: { headers: Headers },
  ): Promise<GuideCheck> {
    refuseActingSession(request.headers);
    return this.probes.discard(user.actorId, id, checkId);
  }

  // ── Action cards (docs/guide-in-ask-design.md §4.3, board 02 ①) ─────────────────────────────────────────────────
  // The only doors that carry out what the guide proposed, and each is the owner's own press: no access token
  // (OWNER_INTERACTIVE) and no session acting for them. Proposing a card carries nothing out.

  /**
   * Approve: writes the card's setting, or re-sends its message, once. 409 GUIDE_ACTION_NOT_PENDING for a card already
   * decided, 409 GUIDE_ACTION_STALE when what it would change has moved; nothing is written either way.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/actions/:actionId/approve')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  async approveAction(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('actionId', PublicIdPipe) actionId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.actions.approve(user.actorId, id, actionId, ownerRequestClient(request.headers['x-orbit-client']), viewerOf(user));
    return this.ask.get(user.actorId, id, explicitRequestLocale(request?.headers));
  }

  /** Dismiss: the card is declined and nothing is carried out. The guide does not propose it again in this Ask. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/actions/:actionId/dismiss')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  async dismissAction(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('actionId', PublicIdPipe) actionId: string,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.actions.dismiss(user.actorId, id, actionId, ownerRequestClient(request.headers['x-orbit-client']));
    return this.ask.get(user.actorId, id, explicitRequestLocale(request?.headers));
  }

  // ── The Send feedback card (docs/guide-in-ask-design.md §4.9, board 08) ─────────────────────────────────────────

  /** Send: the report, as the person edited it, goes to the admins, once. Their own press, as above. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/feedback/:feedbackId')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  async sendFeedback(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('feedbackId', PublicIdPipe) feedbackId: string,
    @Body() body: GuideFeedbackSendBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    await this.feedback.send(user.actorId, id, feedbackId, body, request.headers['x-orbit-client']);
    return this.ask.get(user.actorId, id, explicitRequestLocale(request?.headers));
  }

  /** The person has the report open: its updates up to this one are read, on every device of theirs. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/feedback/:feedbackId/updates/:updateId/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Reads('actorId')
  readUpdates(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('feedbackId', PublicIdPipe) feedbackId: string,
    @Param('updateId', PublicIdPipe) updateId: string,
    @Req() request: { headers: Headers },
  ): Promise<void> {
    refuseActingSession(request.headers);
    return this.updates.read(user.actorId, id, feedbackId, updateId);
  }

  /** The sender's reply on their own report (board docs/mocks/user-feedback-replies). Their own press, as above. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/feedback/:feedbackId/replies')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  async replyToFeedback(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('feedbackId', PublicIdPipe) feedbackId: string,
    @Body() body: FeedbackReplyBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    const ask = await this.ask.get(user.actorId, id);
    if (!ask.feedback.some((card) => card.id === feedbackId)) throw noFeedback();
    await this.updates.reply(user.actorId, feedbackId, body);
    return this.ask.get(user.actorId, id, explicitRequestLocale(request?.headers));
  }

  /** Send on a reply the assistant drafted, to the report it is about, which may be another Ask's. */
  @PatForbidden('OWNER_INTERACTIVE')
  @TeamRole('MEMBER')
  @Post(':id/replies/:replyId')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId')
  async sendReply(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('replyId', PublicIdPipe) replyId: string,
    @Body() body: GuideReplySendBody,
    @Req() request: { headers: Headers },
  ): Promise<HelpAskConversation> {
    refuseActingSession(request.headers);
    const feedbackId = await this.feedback.replyTarget(user.actorId, id, replyId, body);
    await this.updates.reply(user.actorId, feedbackId, body, replyId);
    return this.ask.get(user.actorId, id, explicitRequestLocale(request?.headers));
  }

  /** Still stuck (board 02 ② right frame): who Ask your admin sends to. */
  @PatScope('sessions:read', { workspaceConfinable: false })
  @Get(':id/stuck')
  @Reads('actorId')
  stuck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskStuck> {
    return this.ask.stuck(user.actorId, id);
  }

  @PatScope('sessions:write', { workspaceConfinable: false })
  @TeamRole('MEMBER')
  @Post(':id/stuck')
  // Typed, and carrying no id: the choice is checked by hand all the same, as a client may send anything.
  @Reads('actorId')
  recordStuck(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() body: HelpAskStuckBody): Promise<void> {
    const choice = (body as Partial<HelpAskStuckBody> | null)?.choice;
    if (choice !== 'retry') throw new BadRequestException(humanErrorBody('Choose retry.', 'server.errHelpAskStuckChoice'));
    return this.ask.recordStuck(user.actorId, id, choice);
  }

  /** Still stuck → Ask your admin: the conversation, as a task in an admin's own list. */
  @PatScope('sessions:write', { workspaceConfinable: false })
  @Post(':id/admin')
  @Reads('actorId')
  @TeamRole('MEMBER')
  askAdmin(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string): Promise<HelpAskAdminResult> {
    return this.ask.askAdmin(user.actorId, id);
  }
}
