import { Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import { CreatorType } from '@prisma/client';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import {
  DecideTaskEvidenceDto,
  ImportLegacyTaskCommentEvidenceDto,
  RunTaskDto,
  SubmitTaskCompletionEvidenceDto,
} from './dto';
import { TaskCompletionEvidenceService } from './task-completion-evidence.service';
import { Reads } from '../auth/owner-actor-reads.decorator';

/** The user REST face of N10's evidence fact. It shares the service and response with runner/MCP. */
@UseGuards(JwtAuthGuard)
@Controller('tasks/:taskId/evidence')
export class TaskCompletionEvidenceController {
  constructor(private readonly evidence: TaskCompletionEvidenceService) {}

  @PatScope('tasks:write', { workspaceConfinable: { params: { taskId: 'task' }, body: { sourceSessionId: 'session' } } })
  @Post()
  @Reads('actorId', 'ownerId')
  submit(
    @CurrentUser() user: AuthUser,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Body() dto: SubmitTaskCompletionEvidenceDto,
  ) {
    return this.evidence.submit(
      user.ownerId,
      taskId,
      { type: CreatorType.USER, id: user.actorId },
      dto,
    );
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post('legacy-import')
  @Reads('actorId', 'ownerId')
  importLegacyComment(
    @CurrentUser() user: AuthUser,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Body() dto: ImportLegacyTaskCommentEvidenceDto,
  ) {
    return this.evidence.importLegacyComment(user.ownerId, taskId, {
      type: CreatorType.USER,
      id: user.actorId,
    }, dto);
  }

  /**
   * The same decision door the runner protocol exposes, reached from the app.
   *
   * Not a second path, and deliberately not an owner's own: the caller has to NAME a deciding
   * session, and that session goes through the identical independence check, the identical
   * compare-and-set on the evidence revision and the identical criterion-text comparison. What the
   * browser supplies in the body, a runner supplies in a header; nothing else differs, which is
   * what makes the row an owner presses and the row a coordinator presses the same row.
   *
   * The one difference is who is asking, read the way the OWNER_CONFIRMED door reads it (this door,
   * and no session header): the account owner in the app may decide the owner card of a task in no
   * project that has no dispatching session from the run it is drawn in, the only conversation left
   * to draw it in (`evidence-review.ts#ownerDecidesInTheRun`).
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post('decision')
  @Reads('actorId', 'ownerId')
  decide(
    @CurrentUser() user: AuthUser,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Body() dto: DecideTaskEvidenceDto,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.evidence.decide(
      user.ownerId,
      taskId,
      { type: CreatorType.USER, id: user.actorId },
      dto,
      { door: 'USER', userId: user.ownerId, actingSessionId },
    );
  }

  /**
   * Restart the task, the action the owner's pending row names (`ownerAction: RESTART_TASK`) for an
   * undecidable revision nobody else can move: no live run, no Automatic coordinator. The owner's own
   * press, so no PAT reaches it; the body is the Run press's (`triggerId`).
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':revision/restart')
  @Reads('actorId', 'ownerId')
  restart(
    @CurrentUser() user: AuthUser,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Param('revision') revision: string,
    @Body() dto: RunTaskDto,
  ) {
    return this.evidence.restartFromEvidence(user.ownerId, taskId, revision, dto?.triggerId, user.actorId);
  }

  @PatScope('tasks:read', { workspaceConfinable: { params: { taskId: 'task' } } })
  @Get()
  @Reads('ownerId')
  list(@CurrentUser() user: AuthUser, @Param('taskId', PublicIdPipe) taskId: string) {
    return this.evidence.list(user.ownerId, taskId);
  }

  /** What one version cites, a page at a time, for the card that shows it (`FilesService.evidenceFiles`). */
  @PatScope('tasks:read', { workspaceConfinable: { params: { taskId: 'task' } } })
  @Get(':revision/files')
  @Reads('ownerId')
  files(
    @CurrentUser() user: AuthUser,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Param('revision') revision: string,
    @Query('offset') offset?: string,
  ) {
    return this.evidence.citedFiles(user.ownerId, taskId, revision, offset);
  }
}
