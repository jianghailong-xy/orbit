import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Optional,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Prisma, Runner } from '@prisma/client';
import { PublicIdPipe } from '../common/public-id';
import { RequestProjectReopenDto } from '../owner-requests/dto';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { type SessionLifecycleActor } from '../projects/attempt-budget';
import {
  AbandonIntegrationJobDto,
  AskOwnerDto,
  CreateProjectDto,
  HandOverOpenItemDto,
  ObserveIntegrationDto,
  ProposeLandingPolicyChangeDto,
  RecordProjectRulingDto,
  RecordMergeEvidenceDto,
  RequestProjectDoneDto,
  RequestPromotionDto,
  RequestProjectStartDto,
  ResolveOpenItemDto,
  ResolveProjectBlockerDto,
  RetryIntegrationDto,
  SendToCoordinatorDto,
  SkipMergeCheckDto,
  UpdateProjectDto,
} from '../projects/dto';
import { ProjectPromotionService } from '../projects/project-promotion.service';
import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { PolicyGateService } from '../projects/policy-gate.service';
import { HANDOFF_STORED_STATES, type HandoffStoredState } from '../projects/project-handoff';
import { ProjectHandoffService } from '../projects/project-handoff.service';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { SessionAttemptService } from '../projects/session-attempt.service';
import { ProjectsService } from '../projects/projects.service';
import { projectSpinoffSessionRequiredBody } from '../projects/project-spinoff-approval';
import { readRequestAsk } from '../sessions/session-request';
import { assertClientTurnIdNotReserved } from '../sessions/watch-turn-key';
import { CreateRequestReceipts, readRequestId, REQUEST_ID_HEADER } from './create-request-receipts';
import { CurrentRunner } from './current-runner.decorator';
import { RunnerAuthGuard } from './runner-auth.guard';
import { RunnerOrchestrationAuthorizer } from './runner-orchestration-authorizer';
import { IntegrationAbandonAftermath } from './integration-abandon-aftermath';
import {
  IntegrationJobRelay,
  integrationAbandonHttpError,
} from './integration-job-relay';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { MakesWork } from '../auth/work-visibility.interceptor';

/**
 * A project's durable context, read and written by `orbit project` and the `project_*` MCP tools
 * with the machine's runner token. Tenant scope is the runner's owner, exactly as the task routes
 * have it.
 *
 * It exists because `/projects` is behind JwtAuthGuard and a runner holds no user JWT — its
 * credential is an opaque token hashed in the runner row — so a coordinator session had no way to
 * read the goal, acceptance criteria and instructions it is supposed to be working from, nor to
 * record one it was asked to set up. Same service, same DTOs, same owner scoping, second door:
 * these routes hold no query, ownership rule or DTO of their own — the bodies they take are the
 * canonical ones, forwarded untouched — so the two can never disagree about what a project is,
 * who may see it, or what a valid write looks like.
 *
 * An agent may state what a body of work is for and cancel/reopen it, which is why create and
 * update are here: a coordinator handed "plan this out" had nowhere to put the goal it worked out,
 * and the headless CLI is also an intentional owner-operated path. A missing acting-session header
 * therefore means NON_JUDGMENT, not "the server proved this is a person". The HUMAN_ONLY labels add
 * judgment-role separation and action-specific traceability; they are not a hard human boundary
 * when the credential can be borrowed or minted. DONE is evaluator-derived; criteria,
 * confirmations, conclusions, and automatic settlement retain different provenance fields. See
 * `docs/human-only-authority.md` for the exact matrix.
 *
 * Listing and opening a coordinator are still not here. Deletion mirrors the user door and keeps
 * its destructive guard: `ProjectsService.remove` only removes an empty project. The project's
 * tasks are not returned here either — `ProjectsService.get` returns tallies rather than rows, and
 * the runner already reaches the work through the task routes.
 */
@UseGuards(RunnerAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly acceptance: ProjectAcceptanceService,
    private readonly handoffs: ProjectHandoffService,
    private readonly orchestration: RunnerOrchestrationAuthorizer,
    // Only `askOwner`, `requestStart`, `requestDone`, `resolveOpenItem`, `retryIntegration` and
    // `retryPromotionCheck` need it. Defaulted for the reason
    // `ProjectsService`'s own late parameters are: Nest injects by type rather than by position,
    // while the specs that build this controller by hand to exercise one route would each have to
    // stub a service they never reach.
    private readonly openItems: ProjectOpenItemService = undefined as unknown as ProjectOpenItemService,
    /**
     * The attempt charge the coordinator-message door spends, exactly as `RunnerSessionsController`
     * spends it on `POST sessions/:id/turns`. `@Optional()` and not merely a default, for the reason
     * that controller's fuse records: the question mark is TypeScript's and Nest cannot see it, so
     * without the decorator a module that stands this controller up without the provider fails to
     * construct it — `runner-project-edit-attribution.pg.spec.ts`, a spec about something else,
     * which lists this controller and provides only the collaborators its routes reach. Absent, this
     * one route sends without charging, which is what every hand-built controller in the specs does.
     */
    @Optional() private readonly attempts?: SessionAttemptService,
    /**
     * The integration queue's own service, for the coordinator's abandon door (J-T10). Provided by
     * RunnerApiModule; `@Optional()` for the hand-built specs that exercise other routes here and
     * provide only the collaborators those routes reach. Absent, that one route answers 503.
     */
    @Optional() private readonly integrationJobs?: IntegrationJobRelay,
    @Optional() private readonly promotions?: ProjectPromotionService,
    /**
     * The create door's receipts (create-request-receipts.ts). `@Optional()` for the hand-built specs
     * that exercise other routes here; absent, a create is answered as one with no request id.
     */
    @Optional() private readonly receipts?: CreateRequestReceipts,
    /**
     * Files a session's PROJECT_REOPEN (`requestReopen`). `@Optional()` for the hand-built specs that exercise other
     * routes here; absent, that one route answers 503.
     */
    @Optional() private readonly ownerRequests?: OwnerRequestsService,
    /** Agent-First Landing Phase 1 (§6, §10.3): Turn 1/Turn 2 POLICY_GATE endpoints. */
    @Optional() private readonly policyGate?: PolicyGateService,
    /** Agent-First Landing Phase 1 (§6.4, §7.2): LANDING_VERIFIER step result endpoint. */
    @Optional() private readonly landingCandidates?: LandingCandidateService,
    /** What follows the abandon's commit. `@Optional()` for the hand-built specs: absent, only its items are delivered. */
    @Optional() private readonly abandonAftermath?: IntegrationAbandonAftermath,
  ) {}

  /**
   * Record a new project. The body is the same CreateProjectDto the user-facing POST /projects
   * takes, forwarded untouched, so the length bounds and the blank-is-null rule are decided in one
   * place rather than twice.
   *
   * X-Orbit-Session-Id is the one thing this door adds, and it is CONTEXT rather than a field:
   * a project created from inside a session is bound, in the insert that creates it, to that
   * session as its coordinator and to that session's workspace. So opening the coordinator comes
   * back to the conversation the project was planned in, rather than starting a second one that
   * knows none of it. `sessionId` is deliberately not a body field — it is a fact about where the
   * request came from that only the server can establish (`createInSession` resolves it under this
   * runner and this owner, and refuses anything else).
   *
   * No orchestration credential is asked for BY THAT PATH. Writing a project is authority
   * `project_create` already has; the header settles which conversation the project's own
   * coordinator IS, and grants nothing — the session it names is the caller's own. The
   * empty-string check is not cosmetic: a headless caller must reach `create`, and `''` would
   * otherwise be looked up as a session and refused.
   *
   * `workspaceId` IS a body field, and it is the exception the paragraph above describes rather
   * than a hole in it. It names a workspace the caller chose, so it is exactly the authority
   * `session_create` asks for — a live acting session whose workspace has orchestration enabled —
   * and it is refused without one, because the alternative is a machine credential that can open a
   * conversation in any workspace this account owns. The acting session proves who is asking; the
   * field says where, and the two are different questions. There is no service token to refuse
   * here: `RunnerAuthGuard` takes the machine's own credential and nothing else — a minted token
   * reaches the session routes and only those.
   */
  @MakesWork()
  @Post('projects')
  async createProject(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Body() dto: CreateProjectDto,
    @Headers(REQUEST_ID_HEADER) requestIdHeader?: string,
  ) {
    RunnerProjectsController.refuseGovernance(dto);
    const inSession = sessionId?.trim();
    // A named request is created at most once (create-request-receipts.ts): a repeat under the same
    // X-Orbit-Request-Id — the answer to the first was lost, or both are in flight — is answered with
    // the Project the first created, never a second one, so one session still coordinates one Project.
    const requestId = readRequestId(requestIdHeader);
    if (!requestId || !this.receipts) {
      return this.createProjectOnce(runner, inSession, orchestrationToken, dto);
    }
    return this.receipts.run(runner.ownerId, 'PROJECT_CREATE', requestId, { sessionId: inSession ?? null, dto }, () =>
      this.createProjectOnce(runner, inSession, orchestrationToken, dto),
      { independentlyIdempotent: !!(inSession && dto.newCoordinator && dto.approvalId && !dto.workspaceId) },
    );
  }

  // An instance property, not a method: the prototype is the route surface its spec pins.
  private readonly createProjectOnce = async (
    runner: Runner,
    inSession: string | undefined,
    orchestrationToken: string | undefined,
    dto: CreateProjectDto,
  ) => {
    if (dto.workspaceId) {
      if (!inSession) {
        // Nothing to check the choice against. A headless caller IS the owner operating this
        // machine, and the door that lets them name a workspace without borrowing a session's
        // authority is the user API's own POST /projects.
        throw new ForbiddenException(
          'naming a workspaceId here needs an acting session — send X-Orbit-Session-Id with an ' +
            'orchestration credential, or create the project through the user API',
        );
      }
      await this.orchestration.assert(runner, inSession, orchestrationToken);
      // The named workspace WINS over the acting session's own, which is the whole point of
      // sending it: the caller is saying this project is coordinated somewhere else. The session
      // is spent proving the caller may say so, not deciding where.
      return this.projects.createInWorkspace(
        runner.ownerId,
        dto,
        dto.workspaceId,
        { type: 'RUNNER', id: runner.id },
        inSession,
      );
    }
    if (dto.newCoordinator) {
      if (!inSession) {
        throw new ForbiddenException(projectSpinoffSessionRequiredBody());
      }
      return this.projects.createWithNewCoordinator(runner.ownerId, runner.id, inSession, dto);
    }
    return inSession
      ? this.createInSessionOrReplay(runner, inSession, dto)
      : this.projects.create(
          runner.ownerId,
          dto,
          undefined,
          { type: 'RUNNER', id: runner.id },
        );
  };

  /**
   * A create from inside a session, where ALREADY_COORDINATING is first reconciled against the
   * receipts: when the project the session coordinates is the one an identical earlier
   * `project_create` from this session created, the first answer was lost and this is its replay,
   * so it is answered with that answer (`replayOf` names the request) rather than refused. Only a
   * project the receipts cannot account for reaches the caller as the refusal, and its recovery
   * chain asks the user before anything else is opened.
   */
  private readonly createInSessionOrReplay = async (runner: Runner, inSession: string, dto: CreateProjectDto) => {
    try {
      return await this.projects.createInSession(runner.ownerId, runner.id, inSession, dto);
    } catch (error) {
      const coordinating = RunnerProjectsController.coordinatingProjectOf(error);
      if (!coordinating || !this.receipts) throw error;
      const replay = await this.receipts.completedAnswerFor(
        runner.ownerId,
        'PROJECT_CREATE',
        { sessionId: inSession, dto },
        coordinating,
      );
      if (!replay) throw error;
      return replay;
    }
  };

  /** The public id ALREADY_COORDINATING names as the session's current project, or null for any other error. */
  private static coordinatingProjectOf(error: unknown): string | null {
    if (!(error instanceof ConflictException)) return null;
    const body = error.getResponse() as { code?: unknown; coordinatingProject?: { id?: unknown } | null };
    if (body?.code !== 'ALREADY_COORDINATING') return null;
    return typeof body.coordinatingProject?.id === 'string' ? body.coordinatingProject.id : null;
  }

  /**
   * Open a coordinator for a project whose own conversation cannot take a message — the agent
   * side of `POST /projects/:id/coordinator/replace`, and the only door here that may rotate one.
   *
   * The owner's `replace` ends a conversation; this one opens a replacement ONLY when the
   * conversation the project points at can no longer be handed a message, which the service
   * decides through the one authority for that question (`SessionsService`,
   * `receiveBlockedReasonFor`). A conversation that is alive, or ended and still revivable, is
   * handed straight back and nothing is written. So the asymmetry is the point: an agent cannot
   * end a conversation somebody is still in — that press stays on the owner's card — but it does
   * not have to ask a person to open the next one when the last one is unreachable, which is the
   * state it cannot leave by retrying.
   *
   * `X-Orbit-Session-Id` plus a live orchestration credential is what makes this askable, exactly
   * as it is for naming a workspace at the create door: the caller has to be a session this runner
   * is running, for this owner, in a workspace that still has orchestration on. The header is not
   * a field and grants nothing — `RunnerAuthGuard` already says which tenant the write lands in,
   * and the service spends the acting session only on the one case where rotating would end the
   * caller itself.
   *
   * No body. §7.5 freezes a rotation as "the SESSION is replaced; the agent and the workspace are
   * not", so there is nothing to name here that the delegation does not already decide.
   */
  @Post('projects/:id/coordinator/ensure')
  async ensureCoordinator(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
  ) {
    // The gate BEFORE the write, as at the create door: a refusal that arrived with a replacement
    // already opened would be a conversation this session was never allowed to open.
    const actingSessionId = await this.orchestration.assert(
      runner,
      sessionId?.trim(),
      orchestrationToken,
    );
    return this.projects.ensureCoordinator(runner.ownerId, id, actingSessionId);
  }

  /**
   * Hand one message to this project's coordinator, addressing the PROJECT rather than a session.
   *
   * The other door an agent knocks on, and the one that does not go stale. `ensure` above answers
   * with a session id, and between that answer and a `session send` there is a window a rotation
   * fits through: the id the caller is holding names a conversation that no longer coordinates
   * anything, and the message reaches a reader instead of the project. So this resolves the
   * conversation at the moment of DELIVERY — inside this same request, the way the server's own
   * deliveries already do (`coordinator-delivery.service.ts`) — and reports what it resolved.
   *
   * It is also the reason this door may rotate where `ensure` may not be asked to: the caller is not
   * choosing a replacement, it is asking for a delivery, and a coordinator that cannot take the
   * message is not a coordinator this request can use. The replacement is `ensure`'s own rotation,
   * under the same conditions and with the same compare-and-swap, so nothing about §7.5 moves here.
   * A conversation that can still be handed a message — alive, or ended with a revival that would
   * work — is never displaced: for an ended one the message REVIVES it, which is what "only replace
   * the unusable" means.
   *
   * `X-Orbit-Session-Id` plus a live orchestration credential gates it, exactly as it gates the two
   * routes above: the caller has to be a session this runner is running, for this owner, in a
   * workspace that still has orchestration on. There is no headless path and no service token — this
   * is an agent spending orchestration to talk to its project's coordinator, and the credential is
   * what proves it has one.
   *
   * The response says what happened rather than what was asked for: `created` and `sessionId` name
   * the conversation the message is on, and `replacedSessionId`/`replaceReason` are present only when
   * this call rotated to get there. `turn.clientTurnId` is the key the message was written under, so
   * a caller that never saw this body can repeat the request with the same key and get that same turn
   * back instead of a second copy.
   */
  @Post('projects/:id/coordinator/messages')
  async sendToCoordinator(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Body() dto: SendToCoordinatorDto,
  ) {
    // The gate BEFORE the write, as at the create and ensure doors: a refusal that arrived with a
    // replacement already opened — or a message already on a conversation — would be work this
    // session was never allowed to ask for.
    const actingSessionId = await this.orchestration.assert(
      runner,
      sessionId?.trim(),
      orchestrationToken,
    );
    const provided = dto.clientTurnId?.trim();
    assertClientTurnIdNotReserved(provided);
    // The send door's own charge, in the same place and with the same reading: a NEW turn that has
    // already passed idempotency and placement spends one coordinator steer against the attempt the
    // target conversation runs, and a retry that finds its committed key spends nothing. The service
    // invokes it under the Session lock, inside the transaction that writes the turn.
    //
    // The actor is always the agent: `orchestration.assert` above admits no headless caller, so there
    // is no "USER" arm to fall back to here — a session this runner is running IS the caller, and
    // naming it is what makes `chargeSteer`'s own exemption ("a session steering the attempt it runs
    // is not steering somebody else's") apply where it should.
    const actor: SessionLifecycleActor = { kind: 'AGENT_SESSION', sessionId: actingSessionId };
    // A request to the coordinator (contract §3.1), read the way `session_send`'s body is. Recorded
    // against the conversation the message is DELIVERED to, which the service resolves.
    const ask = readRequestAsk(dto);
    return this.projects.sendToCoordinator(
      runner.ownerId,
      id,
      actingSessionId,
      dto.message,
      provided || randomUUID(),
      {
        ...(this.attempts
          ? {
              chargeSteer: (sessionId: string, tx: Prisma.TransactionClient) =>
                this.attempts!.chargeSteer(runner.ownerId, sessionId, actor, tx),
            }
          : {}),
        ...(ask ? { ask } : {}),
      },
    );
  }

  @Get('projects/:id')
  getProject(@CurrentRunner() runner: Runner, @Param('id', PublicIdPipe) id: string) {
    return this.projects.get(runner.ownerId, id);
  }

  /**
   * An agent's read of a project's integration line (`project_integration_get`, contract §2.2 J-T4,
   * §2.9 LS6): the queue, all three job kinds, why each waits or where it stopped, every current
   * generation with its rounds and check, each task's newest landing, and each merge candidate's
   * newest check and merge.
   *
   * READ ONLY, and it exists because the alternative was a coordinator querying the production
   * database: `project_get` carries the project's durable context and says nothing about the queue,
   * so a session that needed to know why a landing was stuck had no interface to ask.
   *
   * The runner credential says which account; `X-Orbit-Session-Id` says which conversation, and it
   * must be a session of THIS project (its coordinator, a session of one of its tasks, or a child of
   * one of those — the same membership rule the session list uses). A missing header and a session
   * of another project are refused alike. `jobId`, `claim`, `round`, `check` and `cursor` are the
   * slots the timeline and check-log reads page by; revision 12 reserves them before those reads
   * land, and this response echoes them under `pagination`.
   */
  @Get('projects/:id/integration')
  async getProjectIntegration(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Query('jobId', PublicIdPipe) jobId?: string,
    @Query('claim') claim?: string,
    @Query('round') round?: string,
    @Query('check') check?: string,
    @Query('cursor') cursor?: string,
    @Query('timelineCursor') timelineCursor?: string,
  ) {
    const selectors = {
      ...(jobId ? { jobId } : {}),
      ...(claim === undefined ? {} : { claim: RunnerProjectsController.pageNumber('claim', claim) }),
      ...(round === undefined ? {} : { round: RunnerProjectsController.pageNumber('round', round) }),
      ...(check === undefined ? {} : { check: RunnerProjectsController.pageNumber('check', check) }),
      ...(cursor?.trim() ? { cursor: cursor.trim() } : {}),
      ...(timelineCursor?.trim() ? { timelineCursor: timelineCursor.trim() } : {}),
    };
    return this.projects.integrationForAgent(runner.ownerId, id, sessionId?.trim(), selectors);
  }

  /** One of the read's page selectors, which a caller may omit but not send malformed. */
  private static pageNumber(field: string, raw: string): number {
    const value = raw.trim();
    if (!/^\d+$/.test(value)) {
      throw new BadRequestException(`${field} must be a non-negative integer`);
    }
    return Number(value);
  }

  /**
   * Record what a target branch was observed to contain.
   *
   * The runner is the side that can actually look: it has the checkout. `contentHash` is a digest
   * of the CONTENT, never `git branch --contains` — a squash makes that a guaranteed false
   * negative. Since 0229 nothing reads these rows to decide anything.
   */
  @Post('projects/:id/acceptance/merge-evidence')
  recordMergeEvidence(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RecordMergeEvidenceDto,
  ) {
    return this.acceptance.recordMergeEvidence(runner.ownerId, id, dto);
  }

  /**
   * Change a project's title, goal, acceptance criteria, instructions or status.
   *
   * Partial by construction: `ProjectsService.update` writes only the fields the body carries, so
   * an agent settling a project's status cannot blank the prose that says what it was for. `null`
   * on one of the prose fields clears it — the DTO's own rule, and the reason the runner door must
   * not reshape the body on its way through.
   *
   * A project belonging to somebody else is the service's 404, decided by the same `assertOwned`
   * the user door goes through; nothing here checks ownership separately.
   */
  /**
   * Unit L7: what has been asked and answered about work crossing into or out of this project,
   * both directions, with each end named as well as identified.
   *
   * READ ONLY, and the omission is the point. §7 RB2 is explicit that the approver of a
   * cross-project crossing is the USER — the target project's coordinator is not, because an agent
   * signing for another agent is the original incident with one more actor in it. So this door
   * carries the question and never the answer: a coordinator can see that it is waiting on a
   * person, and can say so, and cannot resolve it for them (PCC §9.3, never act on their behalf).
   */
  @Get('projects/:id/handoffs')
  listProjectHandoffs(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    @Query('state') state?: string,
    @Query('limit') limit?: string,
  ) {
    if (state !== undefined && !HANDOFF_STORED_STATES.includes(state as HandoffStoredState)) {
      throw new BadRequestException(`state must be one of ${HANDOFF_STORED_STATES.join(', ')}`);
    }
    return this.handoffs.listForProject(runner.ownerId, id, {
      state: state as HandoffStoredState | undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  /**
   * The one write acceptance criteria reach — and the one write that may decline to perform
   * itself, which nothing about a 200 on this route would tell a caller that had not been told.
   *
   * `acceptanceCriteriaItems` is classified before it is written. An edit that plainly tightens
   * the ruler replaces the criteria where the call is made. An edit that drops a criterion, or
   * whose direction cannot be read at all, is NOT written: it is held for the account owner to
   * decide, and the criteria this route returns are the ones that were already there — the
   * standard the caller is still judged against.
   *
   * `acceptanceCriteriaHold` on the response body is the field that says which of the two
   * happened. Present is held, and carries the intentId, actionDigest and baselineSeal the
   * owner's decision is answered with; absent is applied. The header below does not decide the
   * fork — it decides whether a hold is attributed to an AGENT or to the OWNER, and an owner
   * writing their own project is held on the same terms — so a caller that reads its criteria
   * back and finds them unmoved is looking at a hold rather than at a lost write.
   */
  @Patch('projects/:id')
  updateProject(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    // The session this edit is being made from, read for the acceptance-criteria HUMAN_ONLY
    // decision. A header rather than a body field makes the ordinary session-aware path
    // attributable; omitting it preserves the intentional headless path and does not establish
    // that the caller is human.
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Body() dto: UpdateProjectDto,
  ) {
    RunnerProjectsController.refuseGovernance(dto);
    return this.projects.update(runner.ownerId, id, dto, sessionId, undefined, undefined, runner);
  }

  /**
   * End one of this project's blockers, saying why it no longer blocks.
   *
   * The read half has always been here — `GET projects/:id` carries the open blockers — and until
   * this route the write half existed only behind a user JWT, so an agent could see what had stopped
   * its project and had no door to act through: the only way out was to tell the owner to go and
   * click it. That is not a boundary being enforced, it is a boundary with nothing behind it; the
   * work still stops, and it stops on a person who was told about it in prose.
   *
   * The boundary that IS enforced sits one layer up, in the runner: `project_blocker_resolve` puts
   * the blocker and the reason on a confirmation card and blocks until the account owner answers, so
   * nothing here is written without their yes. This is the same shape as `task_create` — the agent
   * proposes, the owner decides, the runner performs — and the reason it is not ALSO checked here is
   * the reason it is not checked there: this door takes the machine's own credential, which is the
   * owner's, so a server-side check would be the owner asking themselves for permission. What the
   * server does keep is the provenance: an agent's resolution records `resolved_by = COORDINATOR`
   * and names no user, because the sentence on the row is the agent's own.
   *
   * Contrast `GET projects/:id/handoffs` above, which is read-only on purpose. A cross-project
   * crossing is one PROJECT signing for another, and no card makes an agent the other project's
   * owner. A blocker is this project's own wait, and its owner is the person this card reaches.
   */
  @Post('projects/:id/blockers/:blockerId/resolve')
  resolveBlocker(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) id: string,
    @Param('blockerId', PublicIdPipe) blockerId: string,
    @Body() dto: ResolveProjectBlockerDto,
  ) {
    return this.projects.resolveBlocker(runner.ownerId, id, blockerId, dto.reason, 'COORDINATOR');
  }

  /**
   * A coordinator putting a question to the account owner (contract §5.2 R7–R9).
   *
   * The question is filed and the call returns: it does not block the turn, and the answer comes
   * back later as a turn of its own, addressed to whichever conversation coordinates the project
   * then. So a coordinator that hits something it may not decide — which task goes first, whether a
   * branch is worth keeping — neither stalls nor decides it anyway.
   *
   * X-Orbit-Session-Id is what makes this askable at all, and it is checked by the service against
   * the project's own coordinator pointer: the question goes to the owner in the project's name, so
   * the session asking has to be the one the project points at. No orchestration credential: asking
   * a question grants nothing and starts nothing, and the refusal for the wrong session is the whole
   * authority check.
   */
  @Post('projects/:id/owner-questions')
  askOwner(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: AskOwnerDto,
  ) {
    return this.openItems.askOwner(runner.ownerId, id, sessionId?.trim(), dto);
  }

  /**
   * A coordinator recording an owner ruling given in its conversation (`project_ruling_record`,
   * coordinator handoff v2 §2). X-Orbit-Session-Id is the authority, checked by the service against
   * the project's own coordinator pointer, exactly as for `askOwner`; the quote must be found in the
   * named turn's owner text. Records a fact and grants nothing, so no orchestration credential.
   */
  @Post('projects/:id/rulings')
  recordRuling(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RecordProjectRulingDto,
  ) {
    return this.openItems.recordRuling(runner.ownerId, id, sessionId?.trim(), dto);
  }

  /**
   * A coordinator asking the account owner to start its project (`project_request_start`).
   *
   * Filed and returned, like a question: the owner answers on the "Start this project?" card, and
   * the coordinator is told when the project starts. The plan is checked first — a plan that is not
   * ready is 409 `START_REQUEST_NOT_READY` with every finding and nothing filed, and one that is
   * comes back with the warnings the owner will read beside it.
   *
   * X-Orbit-Session-Id is the authority, checked by the service against the project's own
   * coordinator pointer, exactly as for `askOwner` — and, like it, not against the Automatic switch,
   * which is one of the settings being asked for. No orchestration credential: the request starts
   * nothing; the owner's press does.
   */
  @Post('projects/:id/start-requests')
  requestStart(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RequestProjectStartDto,
  ) {
    return this.openItems.requestStart(runner.ownerId, id, sessionId?.trim(), dto);
  }

  /**
   * A coordinator asking the account owner to record its project done (`project_request_done`).
   *
   * Filed and returned, like a start request: the owner answers on the "Is this project done?" card.
   * The project is checked first — one that is not ready is 409 `DONE_REQUEST_NOT_READY` with every
   * finding and nothing filed, and one that is comes back with the warnings the owner reads beside it.
   *
   * X-Orbit-Session-Id is the authority, checked by the service against the project's own
   * coordinator pointer, exactly as for `requestStart`. No orchestration credential: the request
   * records nothing — the owner's press on the card does.
   */
  @Post('projects/:id/done-requests')
  requestDone(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RequestProjectDoneDto,
  ) {
    return this.openItems.requestDone(runner.ownerId, id, sessionId?.trim(), dto);
  }

  /**
   * Any session asking the account owner to reopen a DONE or CANCELLED project (`project_request_reopen`,
   * docs/project-reopen-request-design.md §4.1), after a write of its was refused PROJECT_REOPEN_REQUIRED.
   *
   * Filed and returned at once: the owner answers Reopen or declines on the card, and the ending reaches every session
   * that asked as a turn. Not only a coordinator's — any session of the account may ask (D1), so X-Orbit-Session-Id names
   * the asker and is required (400 without it), checked to be one this runner hosts. 409 PROJECT_ALREADY_OPEN on an OPEN
   * project and 409 REOPEN_REQUEST_DECLINED after the owner declined this session's ask, both filing nothing; a session
   * asking while a card waits joins it (`alreadyOpen: true`). No orchestration credential: the request reopens nothing;
   * the owner's press does.
   */
  @Post('projects/:id/reopen-requests')
  requestReopen(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RequestProjectReopenDto,
  ) {
    if (!this.ownerRequests) throw new HttpException('owner requests are not available on this server', 503);
    return this.ownerRequests.fileProjectReopen(runner.ownerId, { runnerId: runner.id, sessionHeader }, id, dto);
  }

  /**
   * A project coordinator proposing an edit to its project's sealed landing policy
   * (`landing_policy_propose_change`, docs/design/agent-first-landing.md §9.3, §10.3).
   *
   * Files a dedicated `LANDING_POLICY_CHANGE` OwnerRequest (never a generic Approval card).
   * Only the project's current coordinator session may file it; nothing is written to
   * `project_landing_policy` until the account owner confirms interactively via
   * `POST /owner-requests/:id/apply-landing-policy`.
   */
  @Post('projects/:id/landing-policy/propose-change')
  proposeLandingPolicyChange(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionHeader: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ProposeLandingPolicyChangeDto,
  ) {
    if (!this.ownerRequests) throw new HttpException('owner requests are not available on this server', 503);
    return this.ownerRequests.fileLandingPolicyChange(runner.ownerId, { runnerId: runner.id, sessionHeader }, id, dto);
  }

  /**
   * A coordinator closing an item it has carried (contract §4.7's "标记已处理").
   *
   * The item is the coordinator's because a landing of its project did not go through, and the one
   * ending the platform cannot produce for itself is work that landed by hand: the branch tip stops
   * being an ancestor of anything once the replay is pushed, so no job will ever report a landing for
   * it and the item would stay open for ever. Its assignee is the only one who knows, so the
   * conversation the project is coordinated from is given the press — and the reason is required,
   * because a hand-closed item is one the platform could not verify.
   *
   * The acting session is the authority here, exactly as it is for a question: the service checks it
   * against the project's own coordinator pointer. A header that is missing or blank is NOT read as
   * the account owner — the owner's press is the user API's, and a machine credential reaching it by
   * omitting a header is the one confusion this route must not have.
   */
  @Post('projects/:id/open-items/:itemId/resolve')
  resolveOpenItem(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('itemId', PublicIdPipe) itemId: string,
    @Body() dto: ResolveOpenItemDto,
  ) {
    return this.openItems.resolveOpenItem(runner.ownerId, id, itemId, dto, {
      kind: 'SESSION',
      sessionId: sessionId?.trim() ?? '',
    });
  }

  /**
   * A coordinator deliberately handing an open item to the account owner (§4.7).
   *
   * The acting session is the authority, checked against the project's coordinator pointer.  The
   * service performs the capability-table check and the assignment CAS, then notifies the owner
   * only after the OWNER row is committed.
   */
  @Post('projects/:id/open-items/:itemId/hand-over')
  handOverOpenItem(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('itemId', PublicIdPipe) itemId: string,
    @Body() dto: HandOverOpenItemDto,
  ) {
    return this.openItems.handOver(runner.ownerId, id, itemId, dto, {
      kind: 'SESSION',
      sessionId: sessionId?.trim() ?? '',
    });
  }

  /** K7: the current coordinator requests a candidate; normal merge authorization still applies. */
  @Post('projects/:id/promotions/request')
  @HttpCode(200)
  requestPromotion(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RequestPromotionDto,
  ) {
    if (!this.promotions) throw new HttpException(
      { code: 'INTEGRATION_QUEUE_UNAVAILABLE', message: 'this control plane runs no integration queue' }, 503,
    );
    return this.promotions.requestPromotion(runner.ownerId, id, sessionId, dto?.reason);
  }

  /**
   * A coordinator running one of its project's failed landings again (`integration_retry`, contract
   * §2.3 J-T1b): the next LAND_TASK generation of a DONE task whose newest landing ended
   * CHECK_FAILED (a red check, or one that ran out of time) or ERROR.
   *
   * The platform reruns nothing by itself (J5), so this is the door a rerun takes, and it takes a
   * reason. The acting session is the authority, checked by the service against the project's own
   * coordinator pointer exactly as for the hand-close above — and, like it, a missing or blank header
   * is NOT read as the account owner. No orchestration credential: it starts no session, and the
   * landing it queues is the line's own work.
   */
  @Post('projects/:id/tasks/:taskId/integration/retry')
  retryIntegration(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Body() dto: RetryIntegrationDto,
  ) {
    return this.openItems.retryIntegration(runner.ownerId, id, taskId, dto, sessionId?.trim());
  }

  /**
   * A coordinator queueing one of its project's failed landings again with the merge check NOT RUN
   * (`integration_skip_merge_check`, contract §2.4 J-S5) — for the red that is about the check rather
   * than the delivery: a command that cannot pass on the machine the runner is on.
   *
   * Held to the route above's rules — the acting session is the authority and a missing or blank
   * header is NOT read as the account owner — and to one more of its own: the call must name the
   * confirmation card the account owner answered, raised by this same conversation about this same
   * task. Without one the service refuses with `INTEGRATION_SKIP_CHECK_APPROVAL_REQUIRED` and queues
   * nothing, so no coordinator can skip a check by saying so. The check is skipped, never passed: the
   * generation records the reason and who approved it, the project's own check command is untouched,
   * and the next landing runs it as before.
   */
  @Post('projects/:id/tasks/:taskId/integration/skip-merge-check')
  skipIntegrationMergeCheck(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('taskId', PublicIdPipe) taskId: string,
    @Body() dto: SkipMergeCheckDto,
  ) {
    return this.openItems.skipIntegrationMergeCheck(runner.ownerId, id, taskId, dto, sessionId?.trim());
  }

  /**
   * The same door for an item that names no task (contract §4.7 H1): a coordinator running a blocked
   * candidate's check again — the merge of its project branch into main stopped at a red MERGE_CHECK,
   * a check that ran out of time, or an integration error.
   *
   * Held to the route above's rules, by the same service: a reason, the acting session checked against
   * the project's coordinator pointer (a missing or blank header is NOT read as the account owner),
   * refused for a conflict, while anything about the candidate is in flight, and when an item about it
   * is the owner's. What it queues is the candidate's next check and nothing past it: the merge stays
   * the owner's card or the platform's own rule.
   */
  @Post('projects/:id/promotions/:promotionId/integration/retry')
  retryPromotionCheck(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('promotionId', PublicIdPipe) promotionId: string,
    @Body() dto: RetryIntegrationDto,
  ) {
    return this.openItems.retryPromotionCheck(runner.ownerId, id, promotionId, dto, sessionId?.trim());
  }

  /**
   * A coordinator abandoning one of its project's running jobs whose runner has stopped reporting
   * (`integration_abandon`, contract §2.2 J-T10).
   *
   * The acting session is the authority: it must be the project's CURRENT coordinator, checked by
   * the relay under the transaction that ends the job, and a missing or blank header is never read
   * as the account owner — the owner's abandon door is the user API's. The reason is required and
   * kept on `error_detail`: an abandonment ends work nobody will report, so why it was safe is the
   * whole of what the record gains. The gate is §7.2 V6's lease expiry, read the same way the job
   * list's `timedOut` is; no retry door's item ownership, Automatic switch or owner-blocker rule
   * applies. It never queues the next generation.
   */
  @Post('projects/:id/integration/jobs/:jobId/abandon')
  @HttpCode(200)
  async abandonIntegrationJob(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() dto: AbandonIntegrationJobDto,
  ) {
    const reason = typeof dto?.reason === 'string' ? dto.reason.trim() : '';
    if (!reason) {
      throw new BadRequestException({
        code: 'INTEGRATION_ABANDON_REASON_REQUIRED',
        message: 'a reason is required: say why this job\'s runner is not coming back. It stays on '
          + 'the job as the record of why the work was given up.',
      });
    }
    if (!this.integrationJobs) {
      throw new HttpException(
        { code: 'INTEGRATION_QUEUE_UNAVAILABLE', message: 'this control plane runs no integration queue' },
        503,
      );
    }
    try {
      const applied = await this.integrationJobs.abandon({
        jobId,
        projectId: id,
        ownerId: runner.ownerId,
        by: 'coordinator',
        sessionId: sessionId?.trim(),
        reason,
      });
      if (this.abandonAftermath) {
        await this.abandonAftermath.deliver(applied);
      } else if (applied.after && this.openItems) {
        await this.openItems.deliverForItems(applied.after.openItemIds);
      }
      return applied.abandoned;
    } catch (error) {
      throw integrationAbandonHttpError(error);
    }
  }

  /**
   * A coordinator asking for its project's line to be looked at again (`integration_observe`,
   * contract §10.8, §10.6 O-T5): one OBSERVE_LANDING queued, or the one already queued joined, and the
   * coordinator's OPEN `LANDING_UNOBSERVED` items that observation can answer marked as being handled
   * by it (§4.7 H1).
   *
   * Held to the retry doors' rules, by the service: a reason, and the acting session checked against
   * the project's coordinator pointer — a missing or blank header is NOT read as the account owner,
   * whose own press is the user API's. No orchestration credential: it starts no session, and the
   * observation only reads.
   */
  @Post('projects/:id/integration/observe')
  @HttpCode(200)
  observeIntegration(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: ObserveIntegrationDto,
  ) {
    return this.openItems.observeIntegration(runner.ownerId, id, dto, {
      kind: 'SESSION',
      sessionId: sessionId?.trim() ?? '',
    });
  }

  /**
   * MCP `landing_submit_candidate` (agent-first-landing.md §5.1, §9.4, §10.3): submit 1 task or a
   * batch of N staged tasks (`taskIds[]` / `commits[]`) as a `ProjectLandingCandidate` targeting
   * `ProjectCodebase.upstreamRef`. Scoped strictly to the project's active coordinator session.
   */
  @Post('projects/:id/landings/candidates')
  @HttpCode(201)
  submitLandingCandidate(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    if (!this.landingCandidates) {
      throw new HttpException('landing candidates are not available on this server', 503);
    }
    return this.landingCandidates.submitCandidate({
      ownerId: runner.ownerId,
      projectId: id,
      caller: { kind: 'COORDINATOR', sessionId: sessionId?.trim() },
      taskIds: body?.taskIds,
      commits: body?.commits,
      note: body?.note,
    });
  }

  /**
   * MCP `project_landing_get` (agent-first-landing.md §7.3, §10.3): observe landing candidates,
   * Inspection Plans, step liveness (`quiet`/`quietSeconds`), and Policy Agent sign-offs for a
   * project. Scoped strictly to a session belonging to this project and owner.
   */
  @Get('projects/:id/landings')
  getProjectLandings(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Query('candidateId', PublicIdPipe) candidateId?: string,
    @Query('state') state?: string,
    @Query('followLineage') followLineage?: string,
  ) {
    if (!this.landingCandidates) {
      throw new HttpException('landing candidates are not available on this server', 503);
    }
    return this.landingCandidates.listLandingsForAgent({
      ownerId: runner.ownerId,
      projectId: id,
      sessionId: sessionId?.trim(),
      candidateId,
      state: state?.trim() || undefined,
      followLineage: followLineage === 'true' || followLineage === '1',
    });
  }

  /**
   * Policy Agent Turn 1 (`PLANNING` -> `policy_gate_submit_plan`, §6.3, §10.3).
   * Only the candidate's active `POLICY_GATE` session may submit a guardrail-validated `InspectionPlan`.
   */
  @Post('projects/:id/landings/:candidateId/policy-gate/plan')
  @HttpCode(200)
  submitPolicyGatePlan(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Body() body: Record<string, unknown>,
  ) {
    if (!this.policyGate) {
      throw new HttpException('policy gate is not available on this server', 503);
    }
    return this.policyGate.submitPlan({
      ownerId: runner.ownerId,
      projectId: id,
      candidateId,
      actingSessionId: sessionId?.trim() ?? '',
      rawPlan: body,
    });
  }

  /**
   * Policy Agent Turn 2 (`JUDGING` -> `policy_gate_record_verdict`, mandatory per D2, §10.3).
   * Only the candidate's active `POLICY_GATE` session may sign `PASS | FAIL | NEEDS_OWNER`.
   */
  @Post('projects/:id/landings/:candidateId/policy-gate/verdict')
  @HttpCode(200)
  recordPolicyGateVerdict(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Body() body: Record<string, unknown>,
  ) {
    if (!this.policyGate) {
      throw new HttpException('policy gate is not available on this server', 503);
    }
    return this.policyGate.recordVerdict({
      ownerId: runner.ownerId,
      projectId: id,
      candidateId,
      actingSessionId: sessionId?.trim() ?? '',
      rawVerdict: body,
    });
  }

  /**
   * Policy Agent Turn 2 self-repair (`JUDGING` -> `policy_gate_amend_plan`, docs/landing-agent-first-design.md §3.2).
   * Only the candidate's active `POLICY_GATE` session may replace, drop or add steps of its own plan, at most
   * MAX_PLAN_AMENDMENTS times per candidate; the amended steps run and the same session judges again.
   */
  @Post('projects/:id/landings/:candidateId/policy-gate/amend')
  @HttpCode(200)
  amendPolicyGatePlan(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Body() body: Record<string, unknown>,
  ) {
    if (!this.policyGate) {
      throw new HttpException('policy gate is not available on this server', 503);
    }
    return this.policyGate.amendPlan({
      ownerId: runner.ownerId,
      projectId: id,
      candidateId,
      actingSessionId: sessionId?.trim() ?? '',
      rawAmendment: body,
    });
  }

  /**
   * Isolated `LANDING_VERIFIER` result submission (`verifier_report_step_result`, §6.4, §10.3).
   * Enforces honesty (`PASS` without `evidenceFileIds` when `expectedEvidence` is declared ->
   * `INCONCLUSIVE` + retry once) and auto-stops `SANDBOX_SMOKE` sandboxes on settle.
   */
  @Post('projects/:id/landings/:candidateId/steps/:stepId/verifier-result')
  @HttpCode(200)
  reportLandingVerifierResult(
    @CurrentRunner() runner: Runner,
    @Headers('x-orbit-session-id') sessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Param('candidateId', PublicIdPipe) candidateId: string,
    @Param('stepId', PublicIdPipe) stepId: string,
    @Body() body: Record<string, unknown>,
  ) {
    if (!this.landingCandidates) {
      throw new HttpException('landing verifier is not available on this server', 503);
    }
    return this.landingCandidates.reportVerifierStepResult({
      ownerId: runner.ownerId,
      projectId: id,
      candidateId,
      stepId,
      actingSessionId: sessionId?.trim() ?? '',
      rawReport: body,
    });
  }

  /**
   * Permanently remove an empty project through the same guarded service as the user door.
   * ProjectsService owns both tenant scoping and the atomic no-tasks check, so this route cannot
   * turn deletion into an implicit task delete or detach.
   */
  @Delete('projects/:id')
  removeProject(@CurrentRunner() runner: Runner, @Param('id', PublicIdPipe) id: string) {
    return this.projects.remove(runner.ownerId, id);
  }

  /**
   * The five fields this door does not carry: what the coordinator is allowed to do, and who the
   * coordinator IS.
   *
   * Everything else on this DTO is a statement about the work, which an agent may make. These are
   * statements about the agent's own authority — how far it may act, how much it may spend, and
   * which identity gets to decide — and an agent that could write them would be granting itself
   * whatever it was refused. Those stay with the account-owner channel. That channel is a tenancy
   * and audit boundary, not a human-presence attestation when its credential is accessible to an
   * agent.
   *
   * Refused rather than dropped. A silently ignored field reads to the caller as a write that
   * happened, and the caller here is a model that will go on to act as though it did.
   */
  private static refuseGovernance(dto: CreateProjectDto | UpdateProjectDto): void {
    // `expectedConfigRevision` is NOT one of them, and deliberately: it grants nothing, it only
    // refuses. An agent stating the revision it read is an agent that will be told when the owner
    // changed something underneath it, which is the opposite of widening its own authority.
    // The two retired names of the Automatic switch are still among them, whatever the value: an
    // agent that sends either is told so rather than answered as if it had written something.
    const named = ProjectsService.GOVERNANCE_FIELDS
      .filter((field) => (dto as unknown as Record<string, unknown>)[field] !== undefined);
    if (named.length === 0) return;
    throw new ForbiddenException(
      `${named.join(', ')} ${named.length === 1 ? 'is' : 'are'} the account owner’s to set, not ` +
        'this session’s — change it from the Orbit web app or the user API',
    );
  }
}
