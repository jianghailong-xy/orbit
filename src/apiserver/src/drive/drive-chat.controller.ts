import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { senderClientOfHeaders } from '../sessions/turn-sender-client';
import { DRIVE_CHAT_RULES, type DriveChatListPage } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { actingSession } from '../wiki/wiki.controller';
import { DRIVE_PAT } from './drive.controller';
import { DriveChat } from './drive-chat';
import { DriveSyncFix, type DriveSyncFixAnswer } from './drive-sync-fix';
import { DRIVE_ROUTE_PREFIXES } from './drive-routes';
import { DriveEnabledGuard } from './drive-switch';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { viewerOf } from '../auth/work-visibility';

/**
 * The owner's Drive chats (drive-chat.ts): making one, and reading them with where a new one runs. Both refuse a request
 * with a session header DRIVE_CHAT_OWNER_CHANNEL_ONLY before anything is read. Making a chat is the owner's interactive
 * credential's alone — a personal access token is refused at the guard, as the wiki chat's create is — and the read
 * takes a token with the drive scope.
 *
 * A chat's later messages are the session's own message door's (`POST /api/sessions/:id/turns`), which takes a Drive
 * chat's `driveContext: { folderId, entryIds }`.
 *
 * Handing a failed sync to an agent (drive-sync-fix.ts) sends a turn or starts a chat, so it is here and held to the
 * same rules as making a chat.
 */
@UseGuards(JwtAuthGuard, DriveEnabledGuard)
@Controller(DRIVE_ROUTE_PREFIXES)
export class DriveChatController {
  constructor(
    private readonly chats: DriveChat,
    private readonly syncFix: DriveSyncFix,
  ) {}

  /** "Have the agent fix it" / "Fix in a new chat", and Retry failed with `{ mode: 'retry' }`. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('syncs/:id/fix')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  fixSync(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: { mode?: string } | undefined,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ): Promise<DriveSyncFixAnswer> {
    return this.syncFix.fix(user.ownerId, id, body, actingSession(request.headers), user.credential, user.actorId);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post('chats')
  @Reads('actorId', 'ownerId')
  create(
    @CurrentUser() user: AuthUser,
    @Body(PublicIdPipe.forFields('workspaceId', 'attachmentIds')) body: unknown,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
  ) {
    // The pipe hands a blank id through as it came; refused here, it never reaches a uuid column as "". A well-formed
    // one is accepted and ignored: every new Drive chat runs on Orbit Cloud (drive-chat.ts).
    const workspaceId = (body as { workspaceId?: unknown } | null)?.workspaceId;
    if (typeof workspaceId === 'string' && workspaceId.trim() === '') {
      throw new BadRequestException('workspaceId names one of your workspaces, or is left out; a new Drive chat runs on Orbit Cloud either way');
    }
    const attachmentIds = (body as { attachmentIds?: unknown } | null)?.attachmentIds;
    if (typeof attachmentIds === 'string' && attachmentIds.trim() === '') {
      throw new BadRequestException('attachmentIds is a list of the ids of files the owner uploaded, and a blank one names none');
    }
    return this.chats.create(user.ownerId, body, actingSession(request.headers), user.credential, { requestedById: user.actorId },
      senderClientOfHeaders(user.credential, request.headers));
  }

  @DRIVE_PAT()
  @Get('chats')
  @Reads('actorId', 'ownerId')
  list(
    @CurrentUser() user: AuthUser,
    @Req() request: { headers: Record<string, string | string[] | undefined> },
    @Query('q') q?: unknown,
    @Query('offset') offset?: unknown,
    @Query('status') status?: unknown,
  ) {
    return this.chats.list(viewerOf(user), actingSession(request.headers), chatListPage(q, offset, status));
  }
}

/** `?q=`, `?offset=` and `?status=` of a chats read, or a 400 that says what they take. */
function chatListPage(q: unknown, offset: unknown, status: unknown): DriveChatListPage {
  if (q !== undefined && (typeof q !== 'string' || q.length > DRIVE_CHAT_RULES.queryMax)) {
    throw new BadRequestException(`q is words a chat's title holds, at most ${DRIVE_CHAT_RULES.queryMax} characters`);
  }
  if (offset !== undefined && (typeof offset !== 'string' || !/^(?:0|[1-9]\d{0,5})$/u.test(offset))) {
    throw new BadRequestException('offset is how many chats to pass over, a whole number from 0');
  }
  if (status !== undefined && status !== 'open' && status !== 'completed') {
    throw new BadRequestException('status is open or completed, or is left out for both');
  }
  return {
    q: q as string | undefined,
    offset: offset === undefined ? undefined : Number(offset),
    status: status as DriveChatListPage['status'],
  };
}
