import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CreatorType } from '@prisma/client';
import { PublicIdPipe } from '../common/public-id';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatScope, workspaceConfinement } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import {
  AddDependencyDto,
  BatchAssignDto,
  BatchDeleteDto,
  BatchExecuteDto,
  RunTaskDto,
  BatchStopDto,
  CreateTaskCommentDto,
  CreateTaskDto,
  CreateTasksBatchDto,
  ExpandDependencyGraphDto,
  RefreshDependencyGraphNodesDto,
  UpdateTaskDto,
} from './dto';
import { ProjectAttributionService } from '../projects/project-attribution.service';
import { requireExplicitCompletionCriterion } from './task-completion-criterion-gate';
import { TasksService } from './tasks.service';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { TeamRole, teamRoleRefusal } from '../auth/team-role';
import { listViewerOf, viewerOf } from '../auth/work-visibility';

@UseGuards(JwtAuthGuard)
@Controller('tasks')
export class TasksController {
  constructor(
    private readonly tasks: TasksService,
    private readonly attribution: ProjectAttributionService,
  ) {}

  /**
   * A task this door creates declares how it will be proved complete, or it is refused — the same
   * function, the same code and the same requiredAction the runner door has always answered with.
   *
   * This door used to read an omitted `completionCriterion` as the compatibility spelling of
   * EVIDENCE_JUDGMENT while the runner door refused it outright, so one required field had two
   * opposite contracts depending on which credential the caller held. The lenient reading was the
   * more expensive half of that: EVIDENCE_JUDGMENT is settled by one CONFIRM decision made by an
   * independent session about the evidence revision it references, so a forgotten field did not
   * produce a lax task, it produced one waiting on a decision nobody had been asked for.
   */
  @PatScope('tasks:write', {
    workspaceConfinable: {
      body: { assigneeId: 'workspace', dependsOnTaskIds: 'task', supersedesTaskId: 'task' },
      // The task, and the check `verification` files beside it, are made in the workspace they name.
      requires: ['assigneeId', 'verification.assigneeId'],
    },
  })
  @Post()
  @Reads('actorId', 'ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTaskDto) {
    requireExplicitCompletionCriterion(dto);
    return this.tasks.create(user.ownerId, dto, { type: CreatorType.USER, id: user.actorId }, undefined, user.credential);
  }

  @PatScope('tasks:read', { workspaceConfinable: 'LIST' })
  @Get()
  @Reads('ownerId', 'actorId')
  list(
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: string,
    @Query('creatorSessionId', PublicIdPipe) creatorSessionId?: string,
  ) {
    return this.tasks.list(listViewerOf(user, scope), { creatorSessionId }, workspaceConfinement(user));
  }

  // Kept above :id so Nest never interprets the literal "page" as a task UUID.
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get('page')
  @Reads('ownerId', 'actorId')
  listPage(
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    // `none` is this filter's sentinel for "tasks in no list", not an id — and it is also valid
    // base62, so without the exemption it decodes to a uuid no list has.
    @Query('listId', PublicIdPipe.allowing('none')) listId?: string,
    // `none` is "filed under no project" — the Tasks page's scope — for the same reason as listId's.
    @Query('projectId', PublicIdPipe.allowing('none')) projectId?: string,
    @Query('assigneeId', PublicIdPipe) assigneeId?: string,
    // Free text, never an id: no PublicIdPipe, and a label that happens to look like a public id
    // must survive as the string it is.
    @Query('labels') labels?: string | string[],
    @Query('q') q?: string,
    @Query('counts') counts?: string,
    @Query('creatorSessionId', PublicIdPipe) creatorSessionId?: string,
    // A number, never an id: no PublicIdPipe.
    @Query('minPriority') minPriority?: string,
  ) {
    return this.tasks.listPage(listViewerOf(user, scope), {
      cursor,
      limit,
      status,
      listId,
      projectId,
      assigneeId,
      labels,
      q,
      counts,
      creatorSessionId,
      minPriority,
    });
  }

  // The tab badges and the progress bar, on their own. They are identical for every tab, so a
  // client holds them across tab changes instead of asking for them with each tab's first page.
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get('counts')
  @Reads('ownerId', 'actorId')
  taskCounts(
    @CurrentUser() user: AuthUser,
    @Query('listId', PublicIdPipe.allowing('none')) listId?: string,
    @Query('projectId', PublicIdPipe.allowing('none')) projectId?: string,
    @Query('assigneeId', PublicIdPipe) assigneeId?: string,
    @Query('labels') labels?: string | string[],
    @Query('creatorSessionId', PublicIdPipe) creatorSessionId?: string,
  ) {
    return this.tasks.taskCounts(listViewerOf(user), { listId, projectId, assigneeId, labels, creatorSessionId });
  }

  // Above :id, like "page" and "labels" — none of these literals is a task uuid.
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get('active')
  @Reads('ownerId', 'actorId')
  activeTasks(
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: string,
    @Query('listId', PublicIdPipe.allowing('none')) listId?: string,
    @Query('projectId', PublicIdPipe.allowing('none')) projectId?: string,
  ) {
    return this.tasks.activeTasks(listViewerOf(user, scope), { listId, projectId });
  }

  // Above :id for the same reason as "page" — "labels" is not a task uuid.
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get('labels')
  @Reads('ownerId', 'actorId')
  labelSummary(
    @CurrentUser() user: AuthUser,
    @Query('scope') scope?: string,
    @Query('listId', PublicIdPipe.allowing('none')) listId?: string,
    @Query('projectId', PublicIdPipe.allowing('none')) projectId?: string,
    @Query('assigneeId', PublicIdPipe) assigneeId?: string,
  ) {
    return this.tasks.labelSummary(listViewerOf(user, scope), { listId, projectId, assigneeId });
  }

  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get(':id/dependency-graph')
  @Reads('ownerId', 'actorId')
  dependencyGraph(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('direction') direction?: string,
    @Query('maxDepth') maxDepth?: string,
    @Query('maxNodes') maxNodes?: string,
    @Query('pairUnary') pairUnary?: string,
  ) {
    return this.tasks.dependencyGraph(viewerOf(user), id, {
      direction,
      maxDepth,
      maxNodes,
      pairUnary,
    });
  }

  @PatScope('tasks:read', { workspaceConfinable: false })
  @Post(':id/dependency-graph/expand')
  @Reads('ownerId', 'actorId')
  expandDependencyGraph(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ExpandDependencyGraphDto,
  ) {
    return this.tasks.expandDependencyGraph(viewerOf(user), id, dto);
  }

  @PatScope('tasks:read', { workspaceConfinable: false })
  @Post(':id/dependency-graph/nodes')
  @Reads('ownerId', 'actorId')
  dependencyGraphNodes(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RefreshDependencyGraphNodesDto,
  ) {
    return this.tasks.dependencyGraphNodes(viewerOf(user), id, dto.taskIds);
  }

  /**
   * Unit L7: where this work counts, who noticed it, which acceptance reads it, and what is being
   * asked or refused about it.
   *
   * A read of its own rather than more fields on `GET :id`, and not because the task page is large:
   * this one joins the project, its acceptance criteria, the crossing table and the open blockers,
   * and the task page is fetched on every navigation. A screen that only wants the title should not
   * pay for the boundary.
   *
   * Lives on the task and not under `/projects/:id/...`, unlike the other per-task project reads,
   * for the case it exists to make visible: a task filed under NO project has an attribution
   * boundary too, and it is the one most worth looking at.
   */
  @PatScope('tasks:read', { workspaceConfinable: false })
  @Get(':id/attribution')
  @Reads('ownerId')
  attributionOf(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.attribution.read(user.ownerId, id);
  }

  /** Lightweight list-row hydration for incremental `task.changed` events. Kept separate from
   * `GET :id`, whose comments/runs/dependency detail is intentionally much heavier. */
  @PatScope('tasks:read', { workspaceConfinable: { params: { id: 'task' } } })
  @Get(':id/row')
  @Reads('ownerId')
  listRow(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tasks.listRow(user.ownerId, id);
  }

  @PatScope('tasks:read', { workspaceConfinable: { params: { id: 'task' } } })
  @Get(':id')
  @Reads('ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tasks.get(user.ownerId, id);
  }

  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' }, body: { assigneeId: 'workspace' } } })
  @Patch(':id')
  @Reads('ownerId')
  update(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Body() dto: UpdateTaskDto) {
    return this.tasks.update(user.ownerId, id, dto);
  }

  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' } } })
  @Delete(':id')
  @Reads('ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.tasks.remove(user.ownerId, id);
  }

  // Declared before ':id/execute' so the literal path isn't shadowed by the param route.
  //
  // `dryRun` (unit L7) judges the plan and writes none of it — not even the question a declared
  // crossing would otherwise file — and returns where every item would land, every finding
  // including the warnings a refusal body drops, and how many rows the real call would add. Same
  // endpoint rather than a second one, because a preview served by a different route is a preview
  // that can disagree with the write.
  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post('batch-create')
  @Reads('actorId', 'ownerId')
  batchCreate(@CurrentUser() user: AuthUser, @Body() dto: CreateTasksBatchDto) {
    // Before the dryRun branch, so the preview a person decides on is judged by the rule the write
    // will apply: a plan the writer would refuse must not be previewed as one it would accept.
    dto.tasks?.forEach((item, index) => requireExplicitCompletionCriterion(item, index));
    return dto.dryRun
      ? this.tasks.previewPlan(user.ownerId, dto)
      : this.tasks.createMany(user.ownerId, dto, { type: CreatorType.USER, id: user.actorId }, undefined, user.credential);
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post('batch-execute')
  @Reads('ownerId')
  batchExecute(@CurrentUser() user: AuthUser, @Body() dto: BatchExecuteDto) {
    return this.tasks.batchExecute(user.ownerId, dto.taskIds, dto.maxConcurrent, dto.triggerId);
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post('batch-stop')
  @Reads('ownerId')
  batchStop(@CurrentUser() user: AuthUser, @Body() dto: BatchStopDto) {
    return this.tasks.batchStop(user.ownerId, dto.taskIds);
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post('batch-delete')
  @Reads('ownerId')
  batchDelete(@CurrentUser() user: AuthUser, @Body() dto: BatchDeleteDto) {
    return this.tasks.batchDelete(user.ownerId, dto.taskIds);
  }

  @PatScope('tasks:write', { workspaceConfinable: false })
  @Post('batch-assign')
  @Reads('ownerId')
  batchAssign(@CurrentUser() user: AuthUser, @Body() dto: BatchAssignDto) {
    return this.tasks.batchAssign(user.ownerId, dto.taskIds, dto.assigneeId);
  }

  /**
   * Run Now. The body is optional and carries one field: `triggerId`, this press's identity, which
   * is what makes a retry of it the same request rather than a second run. A client that sends no
   * body at all — every build predating the field — behaves exactly as it did.
   */
  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' } } })
  @Post(':id/execute')
  @Reads('ownerId')
  execute(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RunTaskDto,
  ) {
    return this.tasks.execute(user.ownerId, id, undefined, dto?.triggerId);
  }

  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' }, body: { mentions: 'workspace' } } })
  @Post(':id/comments')
  @TeamRole('VIEWER')
  @Reads('actorId', 'ownerId')
  addComment(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: CreateTaskCommentDto,
  ) {
    // A viewer comments and starts nothing (docs/team-design.md §4), and a mention hands the agent it names a message.
    if (user.role === 'VIEWER' && dto.mentions?.length) {
      throw teamRoleRefusal(user.role, 'MEMBER', 'A viewer can comment but cannot mention an agent: a mention starts its work');
    }
    return this.tasks.addComment(user.ownerId, id, dto, { type: CreatorType.USER, id: user.actorId });
  }

  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' } } })
  @Delete(':id/comments/:commentId')
  @Reads('ownerId')
  removeComment(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('commentId', PublicIdPipe) commentId: string,
  ) {
    return this.tasks.removeComment(user.ownerId, id, commentId);
  }

  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task' }, body: { dependsOnTaskId: 'task' } } })
  @Post(':id/dependencies')
  @Reads('ownerId')
  addDependency(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: AddDependencyDto,
  ) {
    if (dto.waitForUpstream !== undefined) {
      return this.tasks.addDependency(user.ownerId, id, dto.dependsOnTaskId, undefined, dto.waitForUpstream);
    }
    return this.tasks.addDependency(user.ownerId, id, dto.dependsOnTaskId);
  }

  @PatScope('tasks:write', { workspaceConfinable: { params: { id: 'task', dependsOnTaskId: 'task' } } })
  @Delete(':id/dependencies/:dependsOnTaskId')
  @Reads('ownerId')
  removeDependency(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('dependsOnTaskId', PublicIdPipe) dependsOnTaskId: string,
  ) {
    return this.tasks.removeDependency(user.ownerId, id, dependsOnTaskId);
  }
}
