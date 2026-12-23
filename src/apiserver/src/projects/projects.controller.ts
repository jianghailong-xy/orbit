import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Headers,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ProjectStatus } from '@prisma/client';
import type { StartProjectResponse } from '@orbit/shared';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { PatForbidden, PatScope } from '../auth/pat-scope.decorator';
import { AuthUser, CurrentUser } from '../common/current-user.decorator';
import { PublicIdPipe } from '../common/public-id';
import {
  AnswerOpenItemDto,
  ResolveOpenItemDto,
  ConfirmAcceptanceCriteriaDto,
  CreateProjectDto,
  DoneProjectDto,
  DecideCriteriaChangeDto,
  DecideProjectHandoffDto,
  MoveCriterionDto,
  OpenProjectCoordinatorDto,
  RebindProjectCoordinatorDto,
  ReplaceProjectCoordinatorDto,
  RecordMergeEvidenceDto,
  RecordTaskCheckpointDto,
  ResolveProjectBlockerDto,
  ResumeProjectFuseDto,
  StartProjectDto,
  UpdateProjectDto,
  UpdateProjectIntegrationDto,
  UpdateProjectLandingPolicyDto,
} from './dto';
import { SessionAttemptService } from './session-attempt.service';
import { TaskCheckpointService } from './task-checkpoint.service';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { ProjectHandoffService } from './project-handoff.service';
import { ProjectFuseService } from './project-fuse.service';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectsService } from './projects.service';
import { HANDOFF_STORED_STATES, type HandoffStoredState } from './project-handoff';
import { Reads } from '../auth/owner-actor-reads.decorator';
import { listViewerOf } from '../auth/work-visibility';

const PROJECT_STATUSES = Object.values(ProjectStatus);

@UseGuards(JwtAuthGuard)
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly acceptance: ProjectAcceptanceService,
    private readonly handoffs: ProjectHandoffService,
    private readonly attempts: SessionAttemptService,
    private readonly checkpoints: TaskCheckpointService,
    /** What this project owes somebody a decision about (contract §4.8). */
    private readonly openItems: ProjectOpenItemService,
    /** The owner's door back from a paused coordinator (contract §6.3). */
    private readonly fuse: ProjectFuseService,
  ) {}
  // ADDING A DEPENDENCY HERE IS NOT FREE, AND APPENDING IT DOES NOT MAKE IT SO.
  //
  // Two kinds of spec build this controller themselves, and only one of them is a positional
  // argument list the compiler counts (`coordinator-authority-boundary`,
  // `project-create-in-workspace`). The other five stand a Nest module up around it and resolve BY
  // TOKEN — `criteria-pending-owner-read`, `project-blocker-resolution`, `project-integration-ref`,
  // `project-acceptance-criteria-over-http`, `project-done-unguarded` — so a provider nobody listed
  // is not a shorter argument list, it is a controller Nest cannot construct. Three of those five
  // are `*.pg.spec.ts`, which `npm test` deliberately filters out of its glob, so the failure shows
  // up in neither `tsc` nor the unit suite: the module never comes up, the test file hangs on the
  // leaked handle, and the run is killed at its timeout with rc=124 and no TAP summary at all.
  //
  // That has now happened twice, to the same three files, on the two dependencies above. So: add
  // the provider to all five, in the same call, and run those three pg specs before saying anything
  // about whether this compiles.

  /**
   * Record a project, and — when `workspaceId` names one — open its coordinator there.
   *
   * The owner's own door, so the workspace is simply theirs to name: no session context is
   * involved, and this is the same choice `POST :id/coordinator` has always taken. Without it the
   * project is created exactly as before, coordinated by nothing.
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post()
  @Reads('actorId', 'ownerId')
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateProjectDto) {
    const principal = { type: 'OWNER', id: user.actorId } as const;
    return dto.workspaceId
      ? this.projects.createInWorkspace(user.ownerId, dto, dto.workspaceId, principal, undefined, user.credential)
      : this.projects.create(user.ownerId, dto, undefined, principal, user.credential);
  }

  /** The owner's projects, newest first. `?status=OPEN|DONE|CANCELLED` narrows; absent means all. */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get()
  @Reads('actorId', 'ownerId')
  list(@CurrentUser() user: AuthUser, @Query('status') status?: string, @Query('scope') scope?: string) {
    return this.projects.list(listViewerOf(user, scope), this.parseStatus(status));
  }

  /**
   * The projects the web sidebar's Projects group draws — `running`, what waits on the reader, and
   * the newest activity that orders the rows.
   *
   * A read of its own rather than a filter over `GET /projects`, because the rail asks four
   * questions of a project and the index answers seven task lanes, the integration line and the
   * whole attention summary to reach them. The rail polls every 15 seconds from every open tab,
   * which made that difference the largest single consumer of the database (2026-09-29).
   *
   * Declared before `:id` so the static path is matched as itself: Nest takes routes in
   * declaration order, and `sidebar` fed to the id pipe is a 400, not a project.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get('sidebar')
  @Reads('actorId', 'ownerId')
  sidebar(@CurrentUser() user: AuthUser, @Query('scope') scope?: string) {
    return this.projects.listSidebar(listViewerOf(user, scope));
  }

  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id')
  @Reads('actorId', 'ownerId')
  get(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.get(user.ownerId, id, user.actorId);
  }

  /**
   * Where this project's work stands, and what shape its dependency graph is (one read).
   *
   * `buckets` splits the OPEN tally `GET :id` reports into `ready` (nothing owed to it — it could
   * start now) and `blocked` (waiting on a prerequisite), which is the distinction the page needs
   * and the combined count cannot express. `shape` says whether the graph is worth drawing as a
   * node-link diagram or reads as a chain. No ids, so nothing here needs Base62 rewriting.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/panorama')
  @Reads('ownerId')
  panorama(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.panorama(user.ownerId, id);
  }

  /**
   * Unblocking which task would release the most of this project — most first, `?limit=` rows.
   *
   * Ranked by transitive downstream count, so the head of a chain outranks the links behind it
   * rather than tying with them. `remainingCount` comes back beside the ranking as the project's
   * whole unfinished total: it is the denominator a bar length needs to mean anything, and the
   * one number a client cannot derive from the rows it was sent. `taskId` is an address like any
   * other and is rendered Base62 by the response interceptor.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/panorama/blocking')
  @Reads('ownerId')
  panoramaBlocking(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('limit') limit?: string,
  ) {
    return this.projects.panoramaBlocking(user.ownerId, id, { limit });
  }

  /**
   * Tasks in this project that are running, can start now, or need a paused list resumed first.
   *
   * This is deliberately not a client-side filter over the blocking leaderboard: runnable leaves
   * block zero tasks and therefore do not appear there, while blocked roots must not receive a Run
   * button. Active work stays in the response as QUEUED/RUNNING so a successful Run changes its
   * row instead of removing it. A PAUSED row passes every other Run gate and carries the owning
   * list plus its release scope. IDs are rendered in Base62 by the response interceptor.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/panorama/ready')
  @Reads('ownerId')
  panoramaReady(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('limit') limit?: string,
  ) {
    return this.projects.panoramaReady(user.ownerId, id, { limit });
  }

  /**
   * One level of this project's task tree: its top-level tasks, or — with `?parentId=` — the
   * direct children of one of them. Cursor-paged, newest first.
   *
   * `parentId` is an address like any other, so it goes through PublicIdPipe: clients hold the
   * base62 short form (that is what `parentTaskId` is encoded as on the way out), and a value
   * that decodes to nothing must be a 400 here rather than a 500 from a `::uuid` cast.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/tasks/page')
  @Reads('ownerId')
  taskPage(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('parentId', PublicIdPipe) parentId?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
  ) {
    return this.projects.taskPage(user.ownerId, id, { parentId, cursor, limit, status });
  }

  /**
   * This project's dependency graph, whole and folded: `marks` and the edges between them, where
   * a mark is one task, a folded run of tasks, or one stage of a motif the project repeats.
   *
   * Unpaged and unparameterised on purpose. It is not a page of a tree — a graph served in pieces
   * is not a graph — and it is bounded by folding rather than by cutting: every task in the
   * project is behind exactly one mark, however many tasks the project has. `truncated` is left
   * for the two cases folding cannot save, both far above anything seen here: a project past the
   * read ceiling, and a fold still too large to carry.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/dependency-graph')
  @Reads('ownerId')
  dependencyGraph(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.dependencyGraph(user.ownerId, id);
  }

  /**
   * `[K6]` §7: record a checkpoint on this task — the door the whole unit exists behind.
   *
   * The caller says what it MEASURED and never what kind of point that makes: §7's first row is a
   * fact about the measurement, not a claim about the work, and a caller that could name its own
   * kind could call a red tree `ACCEPTED`. Green evidence on the checkpointed tree makes it
   * `ACCEPTED`; anything else makes it `WIP_RED` and CP2 then requires an artifact another machine
   * can fetch — a stash is refused by name, because "the work is in a stash on runner-7" is the
   * state that costs the most, being neither lost nor reachable.
   *
   * Recording the same content twice returns the original with `duplicate: true` and writes
   * nothing (CP1). Like a repeat finding, that is not an error: a caller that retried a request it
   * never saw the answer to must be able to ask again and learn what happened.
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post(':id/tasks/:taskId/checkpoints')
  @Reads('ownerId')
  async recordCheckpoint(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Body() dto: RecordTaskCheckpointDto,
  ) {
    await this.projects.assertTaskInProject(user.ownerId, id, taskId);
    const result = await this.checkpoints.record({
      ownerId: user.ownerId,
      taskId,
      scopeRevision: dto.scopeRevision,
      commit: {
        branch: dto.branch,
        commitSha: dto.commitSha,
        treeSha: dto.treeSha,
        baseSha: dto.baseSha,
      },
      evidence: dto.evidence ?? null,
      artifact: (dto.artifact as never) ?? null,
      recordedBy: 'USER',
      attemptId: dto.attemptId ?? null,
    });
    // §7's record refusals are answers, not crashes — each one names the mistake rather than a
    // column, which is the difference between "artifact_ref is null" and "a stash is a place".
    if (typeof result === 'string') throw new ConflictException(result);
    return result;
  }

  /** Every checkpoint on this task, newest first, and the one a later task may start from. */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/tasks/:taskId/checkpoints')
  @Reads('ownerId')
  async taskCheckpoints(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('taskId', PublicIdPipe) taskId: string,
  ) {
    await this.projects.assertTaskInProject(user.ownerId, id, taskId);
    const checkpoints = await this.checkpoints.list(user.ownerId, taskId);
    const baseline = checkpoints.find((c) => c.kind === 'ACCEPTED') ?? null;
    return {
      taskId,
      checkpoints,
      // Stated rather than left for a client to re-derive: §7 CP6's rule is "the LATEST accepted
      // one", and a client that filtered this list itself would be re-implementing the ordering
      // that makes the rule mean anything.
      baselineCheckpointId: baseline?.id ?? null,
      baselineAbsentReason: baseline ? null : ('NO_ACCEPTED_CHECKPOINT' as const),
    };
  }

  /**
   * How much of this TASK's current attempt is left, per dimension (`[K3]`, attempt budget §1).
   *
   * `.../convergence` answers "how many more tries does this task get"; this answers the other
   * half — "how much is left of the try that is running". Both are needed and neither implies the
   * other: a task with plenty of attempts left can be one turn from the end of the one in flight.
   *
   * Every dimension reports its own reading rather than a single boolean, because BD3's four states
   * are not interchangeable: `UNMEASURED` (the runner has not reported a context window yet) is not
   * `WITHIN` and is not `UNBOUNDED`, and collapsing them is how a budget silently stops applying.
   * The live attempt is re-measured against the request's clock so the wall clock is current; a
   * closed one reports the spend it was last measured at rather than one that kept running after
   * the work stopped.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/tasks/:taskId/attempts')
  @Reads('ownerId')
  async taskAttempts(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('taskId', PublicIdPipe) taskId: string,
  ) {
    await this.projects.assertTaskInProject(user.ownerId, id, taskId);
    return this.attempts.describe(user.ownerId, taskId, new Date());
  }

  /**
   * Unit L4: what has been asked and answered about work crossing into or out of this project.
   *
   * Both directions. The people on the target project are the ones being asked to take work; the
   * people on the source are the ones waiting on the answer, and a list that showed one direction
   * would leave one of them looking at a queue that never mentions what they are blocked on.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/handoffs')
  @Reads('actorId', 'ownerId')
  listHandoffs(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Query('state') state?: string,
    @Query('limit') limit?: string,
  ) {
    if (state !== undefined && !HANDOFF_STORED_STATES.includes(state as HandoffStoredState)) {
      throw new BadRequestException(
        `state must be one of ${HANDOFF_STORED_STATES.join(', ')}`,
      );
    }
    return this.handoffs.listForProject(user.ownerId, id, {
      readerId: user.actorId,
      state: state as HandoffStoredState | undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /**
   * Unit L4: answer one declared crossing.
   *
   * The person, and only the person — §7 RB2. Approving a live yes writes nothing and returns the
   * same row: it is a stable read-back rather than a second decision, so clicking approve twice
   * cannot extend an authorization's own deadline. Denying is final for that crossing; if you change
   * your mind, file the work yourself, which is an ordinary write under your own authority (R1).
   * Approving a request to MOVE a task moves it, as this person's act, and answers with the request
   * spent on it (APPLIED) — or refuses with nothing written when the move can no longer be made.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/handoffs/:handoffId/decision')
  @Reads('actorId', 'ownerId')
  async decideHandoff(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('handoffId', PublicIdPipe) handoffId: string,
    @Body() dto: DecideProjectHandoffDto,
  ) {
    // The project in the path is not decoration: it is what makes this URL answerable by somebody
    // looking at one project, and it is checked rather than trusted — an answer given from the
    // wrong project's page would be an answer about a crossing this page never showed.
    const answer = await this.handoffs.get(user.ownerId, handoffId, new Date());
    if (answer.row.fromProjectId !== id && answer.row.toProjectId !== id) {
      throw new BadRequestException('that crossing does not touch this project');
    }
    // Unit L7: the second confirmation, when the caller offered one. The id in the path picks the
    // ROW; the crossing key identifies the MOVE — the two ends and the subject — so a client that
    // echoes it is saying which crossing it read, not merely which row it clicked. A queue that
    // reordered between the render and the click is the case this catches, and it is answered with
    // L1's existing code for an approval that names another move rather than a new one.
    if (
      dto.acknowledgedCrossingKey !== undefined
      && dto.acknowledgedCrossingKey !== answer.row.crossingKey
    ) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'APPROVAL_TARGET_MISMATCH',
        message:
          'that answer names a different crossing than the one at this id — re-read the queue and '
          + 'answer what it says now',
        owner: 'USER',
        requiredAction: 'AWAIT_HANDOFF_APPROVAL',
        crossingKey: answer.row.crossingKey,
      });
    }
    return this.handoffs.decide(
      user.ownerId, user.actorId, handoffId, dto.decision, new Date(), user.credential,
    );
  }

  /**
   * Record what a target branch was observed to contain — the only supported way a `contentHash`
   * enters the database.
   *
   * Same content as the newest observation ⇒ only the observation time moves. Different content ⇒ a
   * new row one generation up. Since 0229 nothing reads these rows to decide anything: they are a
   * record of what was seen, kept for a reader.
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post(':id/acceptance/merge-evidence')
  @Reads('ownerId')
  recordMergeEvidence(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RecordMergeEvidenceDto,
  ) {
    return this.acceptance.recordMergeEvidence(user.ownerId, id, dto);
  }

  /**
   * Where this project stands on owner confirmation of its acceptance standard set, and the door
   * that records one.
   *
   * The owner-authenticated channel is the whole of `CONFIRM_ACCEPTANCE_CRITERIA`'s reach — the
   * decision recorded in `docs/human-only-authority.md` §"A2 follow-up (2026-09-08)". This
   * controller carries no acting session, so it is the shape the service asks for; the refusal for
   * a request that DOES carry one is inside the service, reached identically from every door.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/acceptance/confirmation')
  @Reads('ownerId')
  standardSetConfirmation(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.acceptance.standardSetConfirmation(user.ownerId, id);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/acceptance/confirmation')
  @Reads('actorId', 'ownerId')
  confirmStandardSet(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ConfirmAcceptanceCriteriaDto,
  ) {
    return this.acceptance.confirmStandardSet(user.ownerId, id, dto, undefined, user.actorId);
  }

  /**
   * The account owner starts the project: the criteria the card showed, confirmed by their seal,
   * and how it is to run — its integration line, its concurrency limit and its merge check — in
   * one write (`ProjectAcceptanceService.startProject`).
   *
   * The owner's alone, on the same rule as the confirmation above. That rule lives in the service;
   * what this door adds is the header an agent's request carries, `X-Orbit-Session-Id`, handed on
   * so a request made from a session is refused 403 whatever credential came with it.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/start')
  @Reads('actorId', 'ownerId')
  async start(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: StartProjectDto,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ): Promise<StartProjectResponse> {
    // Every project is Automatic, which is its coordinator running it, so a start leaves the
    // project one (the owner, 2026-10-07): whether one can open is checked before the start writes
    // anything, and it is opened once the start has. A request carrying a session, or an Automatic
    // off from a client that still has the switch, is the start's own refusal, so it is not read
    // for anything first.
    if (dto.automatic !== false && !actingSessionId) {
      await this.projects.assertStartCanOpenCoordinator(user.ownerId, id, user.actorId);
    }
    const started = await this.acceptance.startProject(user.ownerId, id, dto, actingSessionId, user.actorId);
    const coordinator = await this.projects.coordinatorAfterStart(user.ownerId, id);
    return { ...started, coordinator };
  }

  /** Read the owner's current project done check. */
  @PatForbidden('OWNER_INTERACTIVE')
  @Get(':id/done-check')
  @Reads('ownerId')
  doneCheck(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.acceptance.readProjectDoneCheck(user.ownerId, id);
  }

  /**
   * Record as done: the account owner records the project DONE in person
   * (`ProjectAcceptanceService.recordProjectDone`). A request carrying an acting session is refused
   * whole, and a seal or a request that has moved is a 409 that writes nothing.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/done')
  @Reads('actorId', 'ownerId')
  done(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: DoneProjectDto,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.acceptance.recordProjectDone(user.ownerId, id, dto, actingSessionId, user.actorId);
  }

  /**
   * Pause project, and Resume project: whether a started project moves by itself
   * (`ProjectsService.pause` / `resume`). While it is paused nothing starts its tasks on its own,
   * an agent's `task_start` is refused, and Automatic merges nothing into main; the owner's own Run
   * still works, and runs already going finish.
   *
   * The owner's alone, on the start door's rule: the header an agent's request carries,
   * `X-Orbit-Session-Id`, is handed on so a request made from a session is refused 403 whatever
   * credential came with it. The runner door has no route to either.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/pause')
  @Reads('actorId', 'ownerId')
  pause(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.projects.pause(user.ownerId, id, actingSessionId, user.actorId);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/resume')
  @Reads('actorId', 'ownerId')
  resume(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.projects.resume(user.ownerId, id, actingSessionId, user.actorId);
  }

  /**
   * The done card's "Move to a follow-up…": one unmet criterion of this project, and its serving
   * tasks that are not DONE or CANCELLED, moved to another open project or to a new one, in one
   * transaction (`ProjectsService.moveCriterion`, `criterion-move.ts`). The owner's alone: a request
   * made from a session is refused 403.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/criteria/:criterionKey/move')
  @Reads('actorId', 'ownerId')
  moveCriterion(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('criterionKey', PublicIdPipe) criterionKey: string,
    @Body() dto: MoveCriterionDto,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.projects.moveCriterion(user.ownerId, id, criterionKey, dto, actingSessionId, user.credential, user.actorId);
  }

  /**
   * Complete on a finished project's row (docs/session-list-projects-design.md §3.6): its coordinator
   * and its members still in Open, in every workspace, moved to Completed together; the answer is
   * `{ completed }`, how many moved (`ProjectsService.completeSessions`). A DONE or CANCELLED project
   * only — an OPEN one is 409 PROJECT_STILL_OPEN — and another owner's project is a 404.
   *
   * The owner's press, on the start door's rule: the header an agent's request carries,
   * `X-Orbit-Session-Id`, is handed on so a request made from a session is refused 403
   * PROJECT_SESSIONS_COMPLETE_OWNER_ONLY whatever credential came with it.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/sessions/complete')
  @Reads('actorId', 'ownerId')
  completeSessions(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.projects.completeSessions(user.ownerId, id, actingSessionId, user.actorId);
  }

  /**
   * Which held criteria proposals this project's owner is being asked to decide — and, on each
   * row, the `commitToken` that answers it.
   *
   * THE READ THE CARD IS MADE OF. `src/web` renders it (`CriteriaDecisionCard`,
   * `pendingCriteriaDecisionsQuery`), and re-reads it to decide whether its own buttons are still
   * live, rather than trusting the frame it was rendered from. That is why this exists beside the
   * message the coordinator conversation already carries: the message is a delivery and can be
   * missed, and this is the standing question.
   *
   * OWNER-AUTHENTICATED AND NOTHING ELSE. Same rail as the confirmation and the door above, for
   * the same reason and with one addition of its own: what comes back is not a description of a
   * proposal but the ability to answer it, so the rule that governs the door governs this too and
   * is applied by the same predicate, in the service, where every caller meets it.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Get(':id/acceptance/criteria-decisions/pending')
  @Reads('actorId', 'ownerId')
  pendingCriteriaDecisions(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.projects.pendingCriteriaDecisions(user.ownerId, id, undefined, user.actorId);
  }

  /**
   * The account owner answering ONE held criteria proposal — the decision door.
   *
   * On the same rail as the confirmation above and for the same reason: this controller carries no
   * acting session, so a request that reaches it is already the shape the service asks for, and
   * the refusal for one that DOES carry a session lives in the service where every door meets it.
   *
   * `intentId` is piped like any other address in a URL. The other key is NOT here — `commitToken`
   * arrives in the body, because it is a capability compared byte for byte rather than an address,
   * and `PublicIdPipe` on it would try to decode a base62 spelling of the very value the database
   * stores verbatim.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/acceptance/criteria-decisions/:intentId')
  @Reads('actorId', 'ownerId')
  decideCriteriaChange(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('intentId', PublicIdPipe) intentId: string,
    @Body() dto: DecideCriteriaChangeDto,
  ) {
    return this.projects.decideCriteriaChange(user.ownerId, id, intentId, dto, undefined, user.actorId);
  }

  /**
   * End one of this project's blockers, saying why it no longer blocks.
   *
   * The owner's, and only with a reason: the row records resolved_by = USER, the reason and who gave
   * it. Any kind can be ended here. A blocker that is already resolved answers 409
   * `BLOCKER_ALREADY_RESOLVED` and keeps the resolution it has — 0125's trigger, widened by 0269,
   * refuses any rewrite of it as well.
   */
  /**
   * What this project owes somebody a decision about (contract §4.8), in the two groups that say who
   * acts: `needsYou` is the account owner's — escalations, and everything no coordinator can take —
   * and `withCoordinator` is what its coordinator conversation is handling. Oldest first in both,
   * each row carrying how long it has waited and, while it is the coordinator's, when it stops being.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/open-items')
  @Reads('ownerId', 'actorId')
  openItemsOf(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string, @Query('scope') scope?: string) {
    return this.openItems.list(user.ownerId, id, listViewerOf(user, scope));
  }

  /**
   * Let this project's coordinator start things again (contract §6.3 F-T4).
   *
   * The owner's alone, and this controller is the reason that holds: it is reached with an account
   * credential and never carries an acting session, while the runner door an agent knocks on does
   * not expose this route at all. The service restates it for anything that reaches it another way.
   *
   * Everything the pause held goes back out in the order it was asked in, and every fact it refused
   * is asked again from the rows it was derived from. A body raises what the coordinator may spend
   * today; an empty one resumes without raising anything, which — since the day's spend has not
   * moved — is how a project pauses again on the next thing its coordinator starts.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/fuse/:episodeId/resume')
  @Reads('actorId', 'ownerId')
  resumeFuse(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('episodeId', PublicIdPipe) episodeId: string,
    @Body() dto: ResumeProjectFuseDto,
  ) {
    return this.fuse.resume(user.ownerId, id, episodeId, { raiseLimits: dto, actorId: user.actorId });
  }

  /**
   * The account owner answering a question their project's coordinator asked (contract §5.2 R10).
   *
   * Only here, on the door that takes the owner's own credential: a question exists because an agent
   * may not decide the thing being asked about, so an agent answering it would be the same session
   * deciding under a different name. The answer ends the question and is told to whichever
   * conversation coordinates the project at this moment — which need not be the one that asked.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/open-items/:itemId/answer')
  @Reads('actorId', 'ownerId')
  answerOpenItem(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('itemId', PublicIdPipe) itemId: string,
    @Body() dto: AnswerOpenItemDto,
  ) {
    return this.openItems.answerOpenItem(user.ownerId, id, itemId, dto, user.actorId);
  }

  /**
   * The owner sending an escalated item back to the project's coordinator (contract §4.7).
   *
   * The same door as the answer above, on the same credential: an item reached the owner because
   * nobody acted on it, so "ask again" is the owner deciding that the coordinator gets another
   * window — which is not a decision an agent's own tool could make on their behalf. Nothing ends
   * here; the item goes back with its clock restarted, and what happens to it is the coordinator's.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/open-items/:itemId/return-to-coordinator')
  @Reads('actorId', 'ownerId')
  returnOpenItemToCoordinator(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('itemId', PublicIdPipe) itemId: string,
  ) {
    return this.openItems.returnToCoordinator(user.ownerId, id, itemId, user.actorId);
  }

  /**
   * The owner closing an item they have handled (contract §4.7's "标记已处理").
   *
   * The same door as the two above, on the same credential, and the owner is not restricted by whose
   * item it is: an integration conflict the coordinator never got to, or one the clock escalated to
   * the owner, is still theirs to end. What is required is the reason — a hand-closed item is one
   * the platform could not verify, so the sentence is the whole of what the record gains — and the
   * item must still be open, because an ending is final (its row is guarded against rewrite).
   */
  /**
   * The owner accepting work that reached the branch without their confirmation (contract §10.8):
   * the one door that ends a `LANDED_WITHOUT_CONFIRMATION`, RESOLVED / ACCEPTED in their name.
   *
   * The owner's alone, on the start door's rule: the header an agent's request carries,
   * `X-Orbit-Session-Id`, is handed on so a request made from a session is refused 403
   * OPEN_ITEM_OWNER_ONLY whatever credential came with it, and the runner door has no route to it.
   * Undoing the work is not a press: the owner asks the coordinator for it in Chat about this.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/open-items/:itemId/accept')
  @Reads('actorId', 'ownerId')
  acceptOpenItem(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('itemId', PublicIdPipe) itemId: string,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.openItems.acceptOpenItem(user.ownerId, id, itemId, actingSessionId, user.actorId);
  }

  @PatForbidden('OWNER_INTERACTIVE')
  @Post(':id/open-items/:itemId/resolve')
  @Reads('actorId', 'ownerId')
  resolveOpenItem(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('itemId', PublicIdPipe) itemId: string,
    @Body() dto: ResolveOpenItemDto,
  ) {
    return this.openItems.resolveOpenItem(user.ownerId, id, itemId, dto, { kind: 'OWNER', userId: user.actorId });
  }

  @PatScope('projects:write', { workspaceConfinable: false })
  @Post(':id/blockers/:blockerId/resolve')
  @Reads('actorId', 'ownerId')
  resolveBlocker(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Param('blockerId', PublicIdPipe) blockerId: string,
    @Body() dto: ResolveProjectBlockerDto,
  ) {
    return this.projects.resolveBlocker(user.ownerId, id, blockerId, dto.reason, undefined, user.actorId);
  }

  /**
   * Where this project's finished tasks land, who decided it, and whether it can still change
   * (`docs/project-integration-line-contract.md` §1.6). A project nobody chose a line for, and that
   * has integrated nothing yet, answers `NOT_DECIDED`.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/integration')
  @Reads('ownerId')
  integration(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.integration(user.ownerId, id);
  }

  /**
   * The account owner choosing this project's integration line — main or a project branch — and the
   * check run before a landing (L5). Once the project started integrating, a change that would move
   * the line is 409 `INTEGRATION_LINE_LOCKED`; the merge check can still change.
   *
   * Closed to tokens whole: every field here is the one `PATCH :id` refuses a token as `integration`
   * (docs/personal-access-token-design.md §5). And to sessions: the header an agent's request
   * carries, `X-Orbit-Session-Id`, is handed on and refused 403 `INTEGRATION_SETTINGS_OWNER_ONLY`
   * whatever credential came with it (L5, O-L1).
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Patch(':id/integration')
  @Reads('actorId', 'ownerId')
  configureIntegration(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: UpdateProjectIntegrationDto,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.projects.configureIntegration(user.ownerId, id, dto, actingSessionId, user.actorId);
  }

  /**
   * Read the project's landing policy (sealed ProjectLandingPolicy or legacy v1 compat view;
   * docs/design/agent-first-landing.md §10.3, §12 D6).
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/landing-policy')
  @Reads('ownerId')
  landingPolicy(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.landingPolicy(user.ownerId, id);
  }

  /**
   * Owner-interactive update to a project's landing policy (docs/design/agent-first-landing.md §9.3, §10.3).
   * Strictly refuses any request carrying `X-Orbit-Session-Id` (`LANDING_POLICY_OWNER_CHANNEL_ONLY`),
   * personal access tokens (`@PatForbidden('OWNER_INTERACTIVE')`), and terminal credentials.
   */
  @PatForbidden('OWNER_INTERACTIVE')
  @Patch(':id/landing-policy')
  @Reads('actorId', 'ownerId')
  updateLandingPolicy(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: UpdateProjectLandingPolicyDto,
    @Headers('x-orbit-session-id') actingSessionId: string | undefined,
  ) {
    return this.projects.updateLandingPolicy(user.ownerId, id, dto, actingSessionId, user.actorId);
  }

  /**
   * Also how a project is settled: `{ "status": "DONE" }` / `{ "status": "CANCELLED" }`. And how its
   * owner reopens one: `{ "status": "OPEN" }` on a project that is DONE or CANCELLED, signed in, is
   * the press the projection leaves standing (`ProjectsService.reopenRecord`).
   *
   * `acceptanceCriteriaItems` is classified before it is written, and this door is no gentler for
   * being the owner's own. An edit that plainly tightens the ruler replaces the criteria where the
   * call is made. An edit that drops a criterion, or whose direction cannot be read at all, is NOT
   * written: it is held for the account owner to decide, and the criteria this route returns are
   * the ones that were already there — the standard the caller is still judged against.
   *
   * `acceptanceCriteriaHold` on the response body is the field that says which of the two
   * happened: present is held and carries the intentId the owner's decision is answered with,
   * absent is applied. This route passes no sessionId, so a hold filed here is attributed to the
   * OWNER rather than to an AGENT — which is a record of who asked, not an exemption from the
   * fork, so a caller that reads its criteria back and finds them unmoved is looking at a hold
   * rather than at a lost write.
   *
   * A personal access token reaches this route with `projects:write`, but `status`, `integration`,
   * `acceptanceCriteriaItems`, the authorization set and `coordinatorAgentId` are refused it whole —
   * see `ProjectsService.update`.
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Patch(':id')
  @Reads('actorId', 'ownerId')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: UpdateProjectDto,
  ) {
    return this.projects.update(user.ownerId, id, dto, undefined, user.credential, user.actorId);
  }

  /** Removes an EMPTY project. One that still holds tasks is a 409 naming how many — a task's
   *  project is what the task is for, so it cannot be taken away as a side effect. */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Delete(':id')
  @Reads('ownerId')
  remove(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.remove(user.ownerId, id);
  }

  /**
   * An unknown status is a 400 that names the accepted values, not a silently ignored filter:
   * a typo that quietly returns everything reads as "this project is still active" to whoever
   * asked which ones were.
   */
  private parseStatus(status?: string): ProjectStatus | undefined {
    if (status === undefined || status.trim() === '') return undefined;
    const value = status.trim().toUpperCase();
    if (!PROJECT_STATUSES.includes(value as ProjectStatus)) {
      throw new BadRequestException(`status must be one of ${PROJECT_STATUSES.join(', ')}`);
    }
    return value as ProjectStatus;
  }

  /**
   * Open (or return) the session this project is coordinated from.
   *
   * POST because it may create one, and idempotent in the way that matters: calling it twice
   * returns the same conversation with `created: false` rather than opening a second one. A body
   * is optional — `workspaceId` decides where a FIRST coordinator opens, and on a project that
   * already has one a different value is a 409 rather than a move.
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post(':id/coordinator')
  @Reads('actorId', 'ownerId')
  openCoordinator(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: OpenProjectCoordinatorDto,
  ) {
    return this.projects.coordinator(user.ownerId, id, dto?.workspaceId, 'open', undefined, undefined, undefined, { actorId: user.actorId });
  }

  /**
   * Leave this project's coordinator conversation behind and open its next one.
   *
   * A route of its own rather than a flag on the POST above, for the reason rebind is one: the
   * press that OPENS a coordinator is behind every link to the conversation, and it has to stay
   * resolve-or-create. A reader who opened a conversation to read it must not be the reason the
   * project has a second one.
   *
   * A conversation that is still open is COMPLETED first, by the same method its own Complete
   * button calls. That is the whole weight of this endpoint: it ends a conversation. The card that
   * presses it says so and asks first; nothing else may reach it by accident, which is why it is
   * not a field on anything.
   *
   * The body may name a workspace: "start a new coordinator there". The outgoing conversation is
   * completed where it is and the replacement opens in that workspace, which becomes the project's
   * coordination workspace. Without one the replacement opens where the last one ran, as §7.5 froze
   * a rotation.
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post(':id/coordinator/replace')
  @Reads('actorId', 'ownerId')
  replaceCoordinator(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto?: ReplaceProjectCoordinatorDto,
  ) {
    return this.projects.coordinator(
      user.ownerId, id, dto?.workspaceId, 'replace', undefined, dto?.successor, dto?.message, { actorId: user.actorId },
    );
  }

  /**
   * What this project's coordination is, and what the button above would do if pressed right now.
   *
   * A GET beside the POST it predicts, and a read in the strict sense: no body, no lock, no write.
   * The card needs to know whether a coordinator exists, whether the conversation is alive, whether
   * it is in Trash and whether the press would refuse — all four BEFORE the press, which is the one
   * thing pressing it can never tell you.
   */
  /**
   * Every unfinished task's pending item, who can move it and when they were told, and whether it is
   * an orphan (docs/evidence-always-has-an-addressee-design.md §4). A read in the strict sense.
   */
  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/pending-addressees')
  @Reads('ownerId')
  pendingAddressees(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.pendingAddressees(user.ownerId, id);
  }

  @PatScope('projects:read', { workspaceConfinable: false })
  @Get(':id/coordinator/status')
  @Reads('ownerId')
  coordinatorStatus(@CurrentUser() user: AuthUser, @Param('id', PublicIdPipe) id: string) {
    return this.projects.coordinatorStatus(user.ownerId, id);
  }

  /**
   * Move this project's coordination workspace — the action the 409 above tells the owner to take.
   *
   * Every `COORDINATOR_UNAVAILABLE` ends in the same instruction ("rebind this project's
   * coordination workspace, then open the coordinator again") and names `USER` as the one who can
   * carry it out. This is what it names. A route of its own rather than a field on `PATCH :id`, on
   * purpose: moving a coordinator is a decision with a conversation attached to it, and it should
   * not be reachable by a request that meant to rename something.
   *
   * `workspaceId` is required and has no `null` spelling — clearing a landing is how a project
   * REACHES the state this endpoint exists to leave (see `RebindProjectCoordinatorDto`).
   */
  @PatScope('projects:write', { workspaceConfinable: false })
  @Post(':id/coordinator/rebind')
  @Reads('ownerId')
  rebindCoordinator(
    @CurrentUser() user: AuthUser,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RebindProjectCoordinatorDto,
  ) {
    return this.projects.rebindCoordinator(user.ownerId, id, dto.workspaceId);
  }
}
