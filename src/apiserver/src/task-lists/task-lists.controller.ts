import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CreatorType } from '@prisma/client';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import {
  CreateTaskListDto,
  OpenTaskListConsoleDto,
  RestoreTaskListRevisionDto,
  UpdateTaskListDto,
} from './dto';
import { TaskListsService } from './task-lists.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { viewerOf } from '../auth/work-visibility';

@UseGuards(JwtAuthGuard)
@Controller('task-lists')
export class TaskListsController {
  constructor(private readonly taskLists: TaskListsService) {}

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post()
  @Reads('ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTaskListDto) {
    return this.taskLists.create(user.ownerId, dto);
  }

  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get()
  @Reads('ownerId', 'actorId')
  list(@CurrentUser() user: AuthUser) {
    return this.taskLists.list(viewerOf(user));
  }

  /**
   * One list. `?tasks=none` drops the embedded tasks — see `getHeader`, and use
   * `GET /tasks/page?listId=…` to read the contents a page at a time.
   */
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get(':id')
  @Reads('ownerId', 'actorId')
  get(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('tasks') tasks?: string,
  ) {
    const mode = tasks?.trim().toLowerCase();
    if (mode !== undefined && mode !== 'none') {
      throw new BadRequestException("tasks must be 'none' when set");
    }
    return mode === 'none'
      ? this.taskLists.getHeader(viewerOf(user), id)
      : this.taskLists.get(viewerOf(user), id);
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Patch(':id')
  @Reads('actorId', 'ownerId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateTaskListDto) {
    return this.taskLists.update(user.ownerId, id, dto, { type: CreatorType.USER, id: user.actorId });
  }

  /**
   * Open (or return) the conversation this list is steered from.
   *
   * POST because it may create a session, and idempotent in the way that matters: calling it
   * twice returns the same conversation rather than opening a second one.
   */
  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post(':id/console')
  @Reads('actorId', 'ownerId')
  openConsole(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: OpenTaskListConsoleDto,
  ) {
    return this.taskLists.console(user.ownerId, id, dto?.workspaceId, user.actorId);
  }

  /** This list's dispatch-policy history, newest first. */
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get(':id/revisions')
  @Reads('ownerId')
  revisions(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.taskLists.revisions(user.ownerId, id);
  }

  /**
   * Put the policy back to a recorded revision. POST rather than PUT because the restore is
   * itself recorded as a new revision — it appends to the history, it does not rewind it.
   */
  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post(':id/revisions/:version/restore')
  @Reads('actorId', 'ownerId')
  restoreRevision(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() dto: RestoreTaskListRevisionDto,
  ) {
    return this.taskLists.restoreRevision(user.ownerId, id, version, dto?.note, { type: CreatorType.USER, id: user.actorId });
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Delete(':id')
  @Reads('ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.taskLists.remove(user.ownerId, id);
  }
}
