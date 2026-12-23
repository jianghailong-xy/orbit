import {
  Body, Controller, Delete, Get, HttpCode, MessageEvent, Param, Post, Query, Res, Sse, StreamableFile, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Observable } from 'rxjs';
import type { Response } from 'express';
import type { GuestPromptOptimizationRequest } from '@orbit/shared';
import { MAX_UPLOAD_BYTES } from '../attachments/attachments.media';
import { AllowQueryToken } from '../auth/allow-query-token.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden } from '../auth/pat-scope.decorator';
import { PublicIdPipe } from '../common/public-id';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { FileUploadCleanupInterceptor } from '../files/file-upload-cleanup.interceptor';
import { FILE_UPLOAD_STORAGE, type FileUpload } from '../files/file-upload-storage';
import { streamable } from '../files/files.service';
import { parseMaxPayload } from '../sessions/truncate-payload';
import { ViewerStreamService } from '../sessions/viewer-stream.service';
import { assertClientTurnIdNotReserved } from '../sessions/watch-turn-key';
import { GuestInvitationGuard } from './guest-invitation.guard';
import { type GuestTurnBody, SessionGuestsService } from './session-guests.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { HiddenWork } from '../auth/work-visibility.interceptor';

/** `POST /sessions/:id/guests`. */
interface InviteGuestBody {
  email?: unknown;
}

/**
 * The owner's People who can reply (docs/session-guests-design.md §3, §7). Inviting lets someone else drive an agent
 * on the owner's machine with the owner's accounts, so all four are the owner channel: no access token reaches them
 * (auth/pat-owner-channel-routes.ts).
 */
@UseGuards(JwtAuthGuard)
@Controller('sessions/:id/guests')
export class SessionGuestsController {
  constructor(private readonly guests: SessionGuestsService) {}

  @PatForbidden('OWNER_INTERACTIVE')
  @Get()
  @Reads('ownerId')
  list(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.guests.list(user.ownerId, id);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Get('suggestions')
  @Reads('ownerId')
  suggestions(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.guests.suggestions(user.ownerId, id);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post()
  @Reads('actorId', 'ownerId')
  invite(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() body: InviteGuestBody) {
    return this.guests.invite(user.ownerId, id, body?.email, user.actorId);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Delete(':userId')
  @Reads('actorId', 'ownerId')
  remove(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('userId', PublicIdPipe) userId: string,
  ) {
    return this.guests.remove(user.ownerId, id, userId, user.actorId);
  }
}

/**
 * The guest's door (§4, §5, §7): signed in as the guest, with a live invitation to the session, or the one 404
 * (`GUEST_SESSION_NOT_SHARED`) on every route. What it reads is the /shared projection with tool output on; what it
 * writes is a turn of the owner's session — words, and images the guest uploaded here. Closed to access tokens for now: no scope covers acting in someone
 * else's session.
 */
@UseGuards(JwtAuthGuard)
@HiddenWork('OPEN', 'the invitation is what lets a guest read the session, a member of the team invited to a private one included')
@PatForbidden('NO_SCOPE')
@Controller('guest-sessions')
export class GuestSessionsController {
  constructor(
    private readonly guests: SessionGuestsService,
    private readonly viewerStreams: ViewerStreamService,
  ) {}

  @Get()
  @Reads('actorId')
  list(@CurrentUser() user: AuthUser) {
    return this.guests.sharedWithMe(user.actorId);
  }

  @Get(':id')
  @Reads('actorId')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('limit') limit?: string,
    @Query('maxPayload') maxPayload?: string,
  ) {
    return this.guests.get(user.actorId, id, { limit, maxPayload });
  }

  @Get(':id/events')
  @Reads('actorId')
  events(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('before') before?: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
    @Query('maxPayload') maxPayload?: string,
  ) {
    return this.guests.events(user.actorId, id, { before, after, limit, maxPayload });
  }

  @Get(':id/events/:seq')
  @Reads('actorId')
  event(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Param('seq') seq: string) {
    return this.guests.event(user.actorId, id, seq);
  }

  /**
   * The guest page's stream (docs/session-viewer-stream-design.md §3–§4), shaped like the owner's `/sessions/:id/events`:
   * `sinceSeq` replays the gap after it, `maxPayload` trims bulky tool bodies. EventSource cannot send a header, so
   * the sign-in may ride `access_token` as on the owner's stream. The invitation is checked before anything is read
   * (GuestInvitationGuard). The projection is the guest page's: tool output on, and head frames with `waitingOnOwner`
   * and the session's `permissionMode` (D3), as its `events?after=` header says them;
   * and, to this guest alone, `guest_turns_changed` when their own `GET :id/turns` would answer differently.
   */
  @AllowQueryToken()
  @UseGuards(GuestInvitationGuard)
  @Sse(':id/stream')
  @Reads('actorId')
  stream(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('sinceSeq') sinceSeq?: string,
    @Query('maxPayload') maxPayload?: string,
  ): Observable<MessageEvent> {
    return this.viewerStreams.stream(
      id,
      { kind: 'GUEST' },
      {
        // The session gone, or this guest's invitation ended; a link's signals are not the guest's.
        named: (r) => !('linkId' in r) && r.sessionId === id && (r.guestId === undefined || r.guestId === user.actorId),
        check: async () => ((await this.guests.isInvited(user.actorId, id)) ? { until: null } : null),
      },
      // The caller's own messages, re-read on a queue change: a change to them alone is said, as guest_turns_changed.
      // Its head is its `events?after=` header, the session's permission mode included (D3).
      {
        sinceSeq,
        maxPayload: parseMaxPayload(maxPayload),
        guestId: user.actorId,
        ownTurns: () => this.guests.readOwnTurns(user.actorId, id),
        head: () => this.guests.streamHead(id),
      },
    );
  }

  /** An image or file the transcript carries, as the public page's `/shared/:token/attachments/:id` serves it. */
  @Get(':id/attachments/:attachmentId')
  @Reads('actorId')
  async attachment(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('attachmentId', PublicIdPipe) attachmentId: string,
    @Res({ passthrough: true }) res?: Response,
  ): Promise<StreamableFile> {
    return streamable(await this.guests.attachment(user.actorId, id, attachmentId), res);
  }

  /**
   * An image for the guest's next message (`file`, multipart, as `POST /attachments` takes one): a PNG, JPEG, WebP or GIF
   * of at most 5 MB, the owner composer's images (SessionGuestsService.uploadImage). The upload streams to a temporary
   * file bounded by the server's one upload cap, so a larger image is answered with the guest door's own sentence.
   */
  @Post(':id/attachments')
  @UseInterceptors(
    FileUploadCleanupInterceptor,
    FileInterceptor('file', { storage: FILE_UPLOAD_STORAGE, limits: { fileSize: MAX_UPLOAD_BYTES }, defParamCharset: 'utf8' }),
  )
  @Reads('actorId')
  uploadImage(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @UploadedFile() file: FileUpload | undefined,
  ): Promise<{ id: string }> {
    return this.guests.uploadImage(user.actorId, id, file);
  }

  /** The caller's own messages not delivered yet, queued or held for their translation (@orbit/shared GuestQueuedTurn). */
  @Get(':id/turns')
  @Reads('actorId')
  ownTurns(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.guests.ownTurns(user.actorId, id);
  }

  @Post(':id/turns')
  @Reads('actorId')
  turn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body(PublicIdPipe.forFields('attachmentIds')) body: GuestTurnBody,
  ) {
    // A guest names a turn key here, so the server's own reserved prefixes are refused here too.
    assertClientTurnIdNotReserved(typeof body?.clientTurnId === 'string' ? body.clientTurnId : undefined);
    return this.guests.turn(user.actorId, id, body);
  }

  @Delete(':id/turns/:turnId')
  @Reads('actorId')
  cancelTurn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.guests.cancelTurn(user.actorId, id, turnId);
  }

  @Post(':id/turns/:turnId/steer')
  @Reads('actorId')
  steerTurn(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.guests.steerTurn(user.actorId, id, turnId);
  }

  /** ✦ Optimize a draft (SessionGuestsService.optimize). Nothing is sent: the composer shows the answer as a card. */
  @Post(':id/prompt-optimizations')
  @HttpCode(200)
  @Reads('actorId')
  optimize(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() body: GuestPromptOptimizationRequest) {
    return this.guests.optimize(user.actorId, id, body);
  }

  @Post(':id/turns/:turnId/translation/retry')
  @Reads('actorId')
  retryTurnTranslation(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.guests.retryTurnTranslation(user.actorId, id, turnId);
  }

  @Post(':id/turns/:turnId/translation/send-as-written')
  @Reads('actorId')
  sendTurnAsWritten(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ) {
    return this.guests.sendTurnAsWritten(user.actorId, id, turnId);
  }

  @Post(':id/leave')
  @Reads('actorId')
  leave(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.guests.leave(user.actorId, id);
  }
}
