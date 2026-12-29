import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import { ReportTaskProgressDto } from './dto';
import { TaskProgressService } from './task-progress.service';
import { Reads } from '../auth/owner-actor-reads.decorator';

/** A Task's structured progress: read it, or report a change to it (docs/watch-contract.md §12). */
@UseGuards(JwtAuthGuard)
@Controller('tasks')
export class TaskProgressController {
  constructor(private readonly progress: TaskProgressService) {}

  @PatScope('tasks:read', { workspaceConfinable: { params: { id: 'task' } } })
  @Get(':id/progress')
  @Reads('ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.progress.get(user.ownerId, id);
  }

  /** Each field named replaces that field and `null` clears it; `expectedRevision` makes the report a compare-and-set. */
  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' } } })
  @Post(':id/progress')
  @HttpCode(HttpStatus.OK)
  @Reads('ownerId')
  report(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: ReportTaskProgressDto) {
    return this.progress.report(user.ownerId, id, dto);
  }
}
