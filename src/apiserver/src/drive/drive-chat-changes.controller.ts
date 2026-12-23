import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { actingSession } from '../wiki/wiki.controller';
import { DriveChatChanges } from './drive-chat-changes';
import { DRIVE_PAT } from './drive.controller';
import { DRIVE_ROUTE_PREFIXES } from './drive-routes';
import { AnswerDriveChatQuestionDto } from './dto';
import { DriveEnabledGuard } from './drive-switch';
import { Reads } from '../auth/owner-actor-reads.decorator';

type Headers = { headers: Record<string, string | string[] | undefined> };

/**
 * A Drive chat's changes and overwrite questions, the owner's (drive-chat-changes.ts): the reads take a token with the
 * drive scope; Undo, Apply and an answer are presses of the owner's interactive credential alone, as a wiki chat card's
 * are. Every route refuses a request with a session header DRIVE_CHAT_OWNER_CHANNEL_ONLY.
 */
@UseGuards(JwtAuthGuard, DriveEnabledGuard)
@Controller(DRIVE_ROUTE_PREFIXES)
export class DriveChatChangesController {
  constructor(private readonly changes: DriveChatChanges) {}

  @DRIVE_PAT()
  @Get('chats/:sessionId/groups')
  @Reads('ownerId')
  groups(@CurrentUser() user: AuthUser, @Param('sessionId', PublicIdPipe) sessionId: string, @Req() request: Headers) {
    return this.changes.groups(user.ownerId, sessionId, actingSession(request.headers));
  }

  @DRIVE_PAT()
  @Get('chats/:sessionId/groups/:groupId')
  @Reads('ownerId')
  group(
    @CurrentUser() user: AuthUser,
    @Param('sessionId', PublicIdPipe) sessionId: string,
    @Param('groupId', PublicIdPipe) groupId: string,
    @Req() request: Headers,
  ) {
    return this.changes.group(user.ownerId, sessionId, groupId, actingSession(request.headers));
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post('chats/:sessionId/groups/:groupId/undo')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  undo(
    @CurrentUser() user: AuthUser,
    @Param('sessionId', PublicIdPipe) sessionId: string,
    @Param('groupId', PublicIdPipe) groupId: string,
    @Req() request: Headers,
  ) {
    return this.changes.undo(user.ownerId, sessionId, groupId, actingSession(request.headers), user.actorId);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post('chats/:sessionId/groups/:groupId/apply')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  apply(
    @CurrentUser() user: AuthUser,
    @Param('sessionId', PublicIdPipe) sessionId: string,
    @Param('groupId', PublicIdPipe) groupId: string,
    @Req() request: Headers,
  ) {
    return this.changes.apply(user.ownerId, sessionId, groupId, actingSession(request.headers), user.actorId);
  }

  @DRIVE_PAT()
  @Get('chats/:sessionId/questions')
  @Reads('ownerId')
  questions(@CurrentUser() user: AuthUser, @Param('sessionId', PublicIdPipe) sessionId: string, @Req() request: Headers) {
    return this.changes.questions(user.ownerId, sessionId, actingSession(request.headers));
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post('chats/:sessionId/questions/:questionId')
  @HttpCode(HttpStatus.OK)
  @Reads('actorId', 'ownerId')
  answer(
    @CurrentUser() user: AuthUser,
    @Param('sessionId', PublicIdPipe) sessionId: string,
    @Param('questionId', PublicIdPipe) questionId: string,
    @Body() dto: AnswerDriveChatQuestionDto,
    @Req() request: Headers,
  ) {
    return this.changes.answer(user.ownerId, sessionId, questionId, dto.choice, actingSession(request.headers), user.actorId);
  }
}
