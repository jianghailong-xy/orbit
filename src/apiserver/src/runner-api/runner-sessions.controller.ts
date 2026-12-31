import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PublicIdPipe } from '../common/public-id';
import { randomUUID } from 'crypto';
import { Prisma, Runner } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { ProjectsService } from '../projects/projects.service';
import { RunnerSessionScope, SessionsService } from '../sessions/sessions.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { MoveSessionDto, RecordMergeReceiptDto } from '../sessions/dto';
import { assertClientTurnIdNotReserved } from '../sessions/watch-turn-key';
import { chargeSessionMessage } from '../sessions/session-message';
import {
  chargeOpenRequest,
  HEADLESS_REQUEST_REFUSAL,
  readRequestAsk,
  recordSessionRequest,
  selfRequestRefusal,
  type SessionReplyInput,
  type SessionRequestParams,
} from '../sessions/session-request';
import { SessionRequestService } from '../sessions/session-request.service';
import { ProjectFuseService } from '../projects/project-fuse.service';
import { SessionAttemptService } from '../projects/session-attempt.service';
import { SessionLifecycleActor } from '../projects/attempt-budget';
import { CreateRequestReceipts, readRequestId, REQUEST_ID_HEADER } from './create-request-receipts';
import { CurrentRunner } from './current-runner.decorator';
import { CurrentServiceGrant, RunnerSessionAuthGuard } from './runner-session-auth.guard';
import { RunnerOrchestrationAuthorizer } from './runner-orchestration-authorizer';
import { ServiceTokenGrant, ServiceTokenScope } from './service-token.authorizer';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { AgentViewer } from '../auth/agent-viewer';
import type { WorkReader } from '../auth/work-visibility';
import { MakesWork } from '../auth/work-visibility.interceptor';

/** No calling session => the request comes from a headless process, not from a workspace. */
function isHeadlessCaller(callingSessionId: string | undefined): boolean {
  return !callingSessionId?.trim();
}

/**
 * What the machine's own runner credential grants a headless caller: observe and message the
 * sessions this runner already hosts. Not creation — starting new work is the one headless verb
 * that must come from a credential someone minted on purpose and can revoke on its own.
 */
const RUNNER_CREDENTIAL_SCOPES: readonly ServiceTokenScope[] = [
  'session:get',
  'session:list',
  'session:send',
];

/**
 * Session orchestration (L3) for in-session workspaces, reached by the `orbit mcp` server with the
 * machine's runner token. Tenant scope is the runner's owner; a spawn is attributed to the
 * PARENT session (X-Orbit-Session-Id, injected by the runner) whose workspace must have
 * orchestration enabled — SessionsService enforces that plus the depth/child-count guards.
 *
 * A caller with no X-Orbit-Session-Id at all is HEADLESS: a launchd/cron bridge that belongs to
 * no session and outlives every session, so it can hold no session-bound credential. What it may
 * do depends on which credential it presents:
 *   - the machine's runner token   → get / list / send over the sessions this runner hosts
 *   - a minted service token       → exactly its scopes (which may include create), further
 *                                    narrowed to one workspace when the token is pinned
 * Either way the destructive verbs — interrupt, merge, end, complete, move — and the owner-wide search
 * stay out of reach: those still require a live calling session with orchestration enabled.
 *
 * Registered AFTER RunnerApiController (see runner-api.module.ts) so its static
 * GET sessions/claim | sessions/reclaim routes win over this controller's GET sessions/:id.
 */
@UseGuards(RunnerSessionAuthGuard)
@Controller('runner')
@ReadsNeither()
export class RunnerSessionsController {
  constructor(
    private readonly sessions: SessionsService,
    private readonly orchestration: RunnerOrchestrationAuthorizer,
    private readonly mergeReceipts: MergeReceiptService,
    private readonly attempts: SessionAttemptService,
    /**
     * The spend fuse, for the one thing this door starts (contract §6.4 F7).
     *
     * `@Optional()` and not merely `?`: the question mark is TypeScript's and Nest cannot see it,
     * so without the decorator a module that stands this controller up without the provider fails
     * to construct it — which is how `session-send-startup-removal.pg.spec.ts`, a spec about
     * something else entirely, would have been killed at its timeout. A spawn nothing held is a
     * spawn, which is what that spec and every other one here is about.
     */
    @Optional() private readonly fuse?: ProjectFuseService,
    /**
     * Session requests (sessions/session-request.service.ts): the receipt a send that asked for a
     * reply answers with, and the reply door. `@Optional()` for the reason `fuse` is: the specs that
     * build this controller by hand pass what their case is about, and a send that asks for no reply
     * goes exactly as it did before without it.
     */
    @Optional() private readonly requests?: SessionRequestService,
    /**
     * The create door's receipts (create-request-receipts.ts). `@Optional()` for the reason `fuse` is:
     * absent, a create is answered as one with no request id.
     */
    @Optional() private readonly receipts?: CreateRequestReceipts,
    /** Opens the next coordinator when this door trashes one (`reopenTrashedCoordinator`).
     *  `@Optional()` for the reason `fuse` is. */
    @Optional() private readonly projects?: ProjectsService,
  ) {}

  /**
   * `[K3]` §3: who is knocking.
   *
   * This is the door an agent uses, so it is the only place the difference between "a person
   * stopped this run" and "another agent stopped somebody else's run" is still visible — by the
   * time the request reaches SessionsService both look identical, which is how a coordinator's
   * `session complete` used to land on a live worker as an ordinary cancellation.
   */
  private static actor(callingSessionId: string | undefined): SessionLifecycleActor {
    return callingSessionId && !isHeadlessCaller(callingSessionId)
      ? { kind: 'AGENT_SESSION', sessionId: callingSessionId }
      : { kind: 'USER' };
  }

  /**
   * Resolve one headless request's reach, then assert it covers what the route needs.
   *
   * A service token authenticates a process, never a session, so presenting one alongside a
   * calling session is refused outright rather than silently resolved one way or the other.
   */
  private headlessScope(
    runner: Runner,
    grant: ServiceTokenGrant | undefined,
    scope: ServiceTokenScope,
  ): RunnerSessionScope {
    const granted = grant ? grant.scopes : RUNNER_CREDENTIAL_SCOPES;
    if (!granted.includes(scope)) {
      throw new ForbiddenException(
        grant
          ? `this service token does not have the ${scope} scope`
          : `${scope} requires a service token; mint one with \`orbit token mint\``,
      );
    }
    return { assignedRunnerId: runner.id, workspaceId: grant?.workspaceId ?? null };
  }

  private assertNoServiceToken(grant: ServiceTokenGrant | undefined): void {
    if (grant) {
      throw new ForbiddenException('a service token cannot act on behalf of a session');
    }
  }

  @MakesWork()
  @Post('sessions')
  async createSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') parentSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    // Inline type — nothing validates it, and `workspaceId` is exactly what a model copies out of an
    // Orbit URL when told to "run this under that workspace".
    @Body(PublicIdPipe.forFields('workspaceId', 'agentId', 'machineId', 'assignedRunnerId'))
    dto: {
      prompt: string;
      workspaceId?: string;
      machineId?: string;
      assignedRunnerId?: string;
      /** @deprecated Pre-rename name, still sent by `orbit mcp` and every shipped runner. */
      agentId?: string;
      workspaceName?: string;
      title?: string;
      model?: string;
      /** The engine, resolved with `provider` as on POST /sessions (providers/engine-provider.ts). */
      engine?: string;
      provider?: string;
      permissionMode?: string;
      /** `false`: no worktree for this child (SessionsService.spawnFromSession). */
      worktree?: boolean;
    },
    @Headers(REQUEST_ID_HEADER) requestIdHeader?: string,
  ) {
    // A named request is created at most once (create-request-receipts.ts): a repeat under the same
    // X-Orbit-Request-Id is answered with the Session the first delivery created, never a second one.
    const requestId = readRequestId(requestIdHeader);
    if (!requestId || !this.receipts) {
      return this.createSessionOnce(runner, grant, parentSessionId, orchestrationToken, dto);
    }
    const caller = isHeadlessCaller(parentSessionId) ? { tokenId: grant?.tokenId ?? null } : { sessionId: parentSessionId!.trim() };
    return this.receipts.run(runner.ownerId, 'SESSION_CREATE', requestId, { caller, dto }, () =>
      this.createSessionOnce(runner, grant, parentSessionId, orchestrationToken, dto),
    );
  }

  private async createSessionOnce(
    runner: Runner,
    grant: ServiceTokenGrant | undefined,
    parentSessionId: string | undefined,
    orchestrationToken: string | undefined,
    dto: {
      prompt: string;
      workspaceId?: string;
      machineId?: string;
      assignedRunnerId?: string;
      agentId?: string;
      workspaceName?: string;
      title?: string;
      model?: string;
      engine?: string;
      provider?: string;
      permissionMode?: string;
      worktree?: boolean;
    },
  ) {
    if (isHeadlessCaller(parentSessionId)) {
      const scope = this.headlessScope(runner, grant, 'session:create');
      // The pin is the authorization, so it is also the target: a caller cannot redirect the
      // spawn at another workspace by passing one in the body.
      const requested = dto.workspaceId ?? dto.agentId;
      if (requested && requested !== scope.workspaceId) {
        throw new ForbiddenException('this service token may only start its own workspace');
      }
      if (dto.assignedRunnerId && dto.assignedRunnerId !== runner.id) throw new ForbiddenException('this service token may only start its own runner');
      if (!scope.workspaceId) throw new ForbiddenException('this service token has no workspace to start');
      if (dto.worktree === false) {
        throw new BadRequestException('worktree: false is only for a session started by another session');
      }
      return this.sessions.spawnForServiceToken(
        runner.ownerId,
        { assignedRunnerId: runner.id, workspaceId: scope.workspaceId, tokenId: grant!.tokenId },
        {
          prompt: dto.prompt,
          title: dto.title,
          ...(dto.machineId !== undefined ? { machineId: dto.machineId } : {}),
          model: dto.model,
          // Named only when the caller named one: a provider alone keeps the engine it always got.
          ...(dto.engine !== undefined ? { engine: dto.engine } : {}),
          provider: dto.provider,
          permissionMode: dto.permissionMode,
        },
      );
    }
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, parentSessionId, orchestrationToken);
    // A coordinator whose project paused its fuse does not get told no — what it asked for is kept
    // and goes out when the account owner resumes (contract §6.3 F-T2). Asked here, at the door,
    // because this is where "who is asking" is known; a session that coordinates nothing, or whose
    // project is not paused, spawns exactly as it always did.
    const held = await this.fuse?.holdIfPaused(caller, 'SESSION_CREATE', { dto });
    if (held) return held;
    return this.sessions.spawnFromSession(runner.ownerId, caller, dto);
  }

  /**
   * `orbit session import`'s door: create a session by importing a Claude transcript that lives
   * on THIS runner's disk. A person's shell asks with the machine's credential, a bridge with a
   * minted one, and an agent asked to bring a terminal's conversation into Orbit as its session —
   * through the orchestration gate, as create from a session does.
   *
   * The machine's runner credential, and a session, may import into any workspace on this machine;
   * a service token needs the session:create scope, and — that scope is only mintable pinned — may
   * import into exactly its pinned workspace, resolved from the transcript's cwd or given explicitly.
   */
  @MakesWork()
  @Post('sessions/import')
  async importSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    // Inline type, as with create: `workspaceId` is exactly what a model copies out of an Orbit URL.
    @Body(PublicIdPipe.forFields('workspaceId'))
    dto: {
      claudeSessionId: string;
      /** The transcript's recorded cwd; when given it must sit inside the target workspace. */
      sourceCwd?: string;
      workspaceId?: string;
      title?: string;
    },
  ) {
    if (!isHeadlessCaller(callingSessionId)) {
      this.assertNoServiceToken(grant);
      await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    }
    let workspaceId = dto.workspaceId;
    if (grant) {
      const scope = this.headlessScope(runner, grant, 'session:create');
      if (workspaceId && workspaceId !== scope.workspaceId) {
        throw new ForbiddenException('this service token may only import into its own workspace');
      }
      workspaceId = workspaceId ?? scope.workspaceId ?? undefined;
    }
    return this.sessions.importSession(
      runner.ownerId,
      {
        claudeSessionId: dto.claudeSessionId,
        sourceCwd: dto.sourceCwd,
        workspaceId,
        title: dto.title,
      },
      // The transcript lives on this machine, so the import runs here whatever the workspace's
      // own runner binding says.
      { assignedRunnerId: runner.id, ...(isHeadlessCaller(callingSessionId) ? {} : { fromSessionId: callingSessionId }) },
    );
  }

  @Get('sessions')
  async listSessions(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Query('status') status: string | undefined,
    @Query('parentSessionId', PublicIdPipe) parentSessionId: string | undefined,
    @Query('folderId', PublicIdPipe) folderId?: string,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ) {
    // Ignore an unknown status rather than letting Prisma 500 on a bad enum value.
    const s =
      status && (Object.values(RunStatus) as string[]).includes(status) ? (status as RunStatus) : undefined;
    if (isHeadlessCaller(callingSessionId)) {
      return this.sessions.listForOrchestration(viewer, {
        status: s,
        parentSessionId,
        folderId,
        scope: this.headlessScope(runner, grant, 'session:list'),
      });
    }
    this.assertNoServiceToken(grant);
    await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    return this.sessions.listForOrchestration(viewer, { status: s, parentSessionId, folderId });
  }

  // Same cross-scope search the clients' ⌘K palette runs (SessionsService.search), scoped to what
  // the calling session's readers see. MUST stay above `sessions/:id` — Nest matches in declaration order, so below
  // it the literal path would be swallowed as an id.
  @Get('sessions/search')
  async searchSessions(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Query('q') q: string | undefined,
    @Query('limit') limit: string | undefined,
    @AgentViewer() viewer: WorkReader = runner.ownerId,
  ) {
    // Deliberately no headless path: search spans every scope the OWNER has, including
    // conversation text from sessions on other machines, which is exactly what a machine-local
    // credential must not reach.
    this.assertNoServiceToken(grant);
    await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    return this.sessions.search(viewer, q, Number(limit) || 20);
  }

  @Get('sessions/:id')
  async getSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    if (isHeadlessCaller(callingSessionId)) {
      return this.sessions.getForOrchestration(
        runner.ownerId,
        id,
        this.headlessScope(runner, grant, 'session:get'),
      );
    }
    this.assertNoServiceToken(grant);
    await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    return this.sessions.getForOrchestration(runner.ownerId, id);
  }

  /**
   * `session_turns`: a bounded page of one of the owner's sessions' turns — who sent each, its text, the
   * reply, how it ended (sessions/session-turns.ts). `around` is a turn id, or a transcript event's, to
   * centre the page on; `limit` and every text's length are bounded there, whatever is asked.
   *
   * No headless path, for the reason search has none: this is conversation text, from sessions on any of
   * the owner's machines, which a machine-local credential must not reach.
   */
  @Get('sessions/:id/turns')
  async sessionTurns(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Query('around', PublicIdPipe) around: string | undefined,
    @Query('limit') limit: string | undefined,
  ) {
    this.assertNoServiceToken(grant);
    await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    return this.sessions.turnsForOrchestration(runner.ownerId, id, {
      around,
      limit: limit === undefined || limit === '' ? undefined : Number(limit),
    });
  }

  /**
   * Revision 42 (§12.5 W6, §12.7): a task's own work session reading its task's landing — `session_get` on the landing
   * session id its landing-fix turn names — whether or not the account has Session orchestration on. Not one of the
   * orchestration doors: it reads one thing, a landing of the calling session's own task, and answers 404 for any other
   * id, as for a calling session that is not a work session of this runner. The calling session is
   * `X-Orbit-Session-Id`, as `project_integration_get` takes it.
   */
  @Get('landings/:id')
  async getOwnTaskLanding(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    this.assertNoServiceToken(grant);
    const landing = await this.sessions.ownTaskLandingForWorkSession(runner.ownerId, runner.id, callingSessionId, id);
    if (!landing) {
      throw new NotFoundException({
        code: 'LANDING_NOT_THIS_SESSIONS_TASK',
        message: "no landing of this session's own task has that id: a work session reads its own task's landing "
          + 'here, and any other session through session_get with Session orchestration on',
      });
    }
    return landing;
  }

  @Post('sessions/:id/turns')
  async sendMessage(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: { message: string; clientTurnId?: string; resumeIfEnded?: boolean } & SessionRequestParams,
  ) {
    const resumeIfEnded = dto.resumeIfEnded === true;
    // `expectReply` and its two companions (contract §3.1): null when the message asks for no reply,
    // which is every send that does not say so — and then nothing below differs from a plain send.
    const ask = readRequestAsk(dto);
    if (ask && !this.requests) {
      throw new Error('a session request needs SessionRequestService, which this controller was built without');
    }
    // The session this message is FROM, when there is one: the caller the orchestration credential
    // just proved, and nothing a body could say. A headless credential is nobody's session, so its
    // message carries no sender — as the owner's own does not (session-message.ts).
    let senderSessionId: string | undefined;
    if (isHeadlessCaller(callingSessionId)) {
      // Reviving spawns an engine and takes a runner slot, which puts it with the lifecycle verbs
      // below rather than with `send` — and those have no headless path at all. Refused loudly
      // instead of quietly downgraded to a plain send: a bridge that asked to revive and got a
      // 409 back would otherwise have no way to tell the refusal from a session that ended
      // between its own two requests.
      if (resumeIfEnded) {
        throw new ForbiddenException(
          'resumeIfEnded requires a calling session; a headless credential may only send',
        );
      }
      // The same line for a request: its outcome comes back as a turn of the asking session, and a
      // headless credential is nobody's session (§3.1).
      if (ask) throw new ForbiddenException(HEADLESS_REQUEST_REFUSAL);
      await this.sessions.assertHostedByRunner(
        runner.ownerId,
        this.headlessScope(runner, grant, 'session:send'),
        id,
      );
    } else {
      this.assertNoServiceToken(grant);
      senderSessionId = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
      if (ask && senderSessionId === id) throw selfRequestRefusal();
    }
    const actor = RunnerSessionsController.actor(callingSessionId);
    // Same idempotency key every other entry point sends. A caller that retries a request it
    // never saw the answer to (the MCP tool, the CLI, a script) can repeat the key and get the
    // turn it already filed back, instead of a second copy of the message. Minting one here
    // when none is given keeps the historical behaviour for callers that don't care.
    // Judged on the trimmed value, because that is the key this door would file: `watch:` is the
    // delivery worker's own namespace and no caller may reach into it (watch-turn-key.ts).
    const provided = dto.clientTurnId?.trim();
    assertClientTurnIdNotReserved(provided);
    const clientTurnId = provided || randomUUID();
    // Who may write to this session at all (session-reach.ts), before anything is revived or charged. A
    // headless credential has no mode to compare, so it is not asked.
    if (senderSessionId) await this.sessions.assertMayReach(runner.ownerId, senderSessionId, id, 'message', provided);
    // Deliberately NO explicit `intent`: this endpoint sends the same unqualified message every
    // other client sends, and the server decides from the live turn whether it joins the turn now
    // running or queues as the next one. Naming CURRENT_WORK here made the verb useless against
    // the sessions it most needs to reach — a session that is AWAITING_INPUT has no current work,
    // and while the routing protocol was rollout-gated the request was refused outright.
    const turn = { clientTurnId, content: dto.message };
    const charge = {
      senderSessionId,
      // A headless credential is the runner's own: the `orbit` CLI or a script on the machine (turn-sender-client.ts).
      // A session's message is said by its sender column instead.
      ...(senderSessionId ? {} : { senderClient: { client: 'runner' as const } }),
      // AU3/TH3, but only for a NEW turn that has already passed idempotency and placement. The
      // callback runs under createTurn's Session lock and in its transaction: a retry observes the
      // durable clientTurnId first and spends nothing, while a refusal rolls back both charge and
      // receipt. This is the idempotency boundary, not a preflight guess in the controller.
      //
      // Carried onto the resume route unchanged. A steer the budget refuses must not become
      // affordable by reviving the session it was aimed at instead.
      //
      // The session-to-session hourly limit is charged at the same boundary and for the same
      // reason (contract §2.4): a retry of a counted message is not another message.
      participateSendTransaction: async (tx: Prisma.TransactionClient) => {
        if (senderSessionId) await chargeSessionMessage(tx, senderSessionId, id);
        // §3.1's backpressure, at the same boundary: a retry of a request is not another request.
        if (ask) await chargeOpenRequest(tx, senderSessionId!);
        await this.attempts.chargeSteer(runner.ownerId, id, actor, tx);
      },
      // The request beside the turn that carries it, in the transaction that writes the turn and on
      // either branch below — a request is no less one for having revived its recipient.
      ...(ask
        ? {
            onTurnWritten: (tx: Prisma.TransactionClient, written: { id: string; clientTurnId: string; content: string | null }) =>
              recordSessionRequest(tx, {
                ownerId: runner.ownerId,
                fromSessionId: senderSessionId!,
                toSessionId: id,
                turn: written,
                ask,
              }),
          }
        : {}),
    };
    // Opt-in, unlike the browser's composer, which decides this for a person who is watching and
    // can see the session come back up. Here the caller is an agent: reviving burns tokens and
    // holds a runner slot, and the 409 it replaces is load-bearing for callers that re-home a
    // message onto a fresh session instead. `resume` is a superset of `createTurn` — it delegates
    // to it verbatim when the row turns out to still be live — so this is the same send when
    // there is nothing to revive.
    const sent = resumeIfEnded
      ? await this.sessions.resume(runner.ownerId, id, turn, charge)
      : await this.sessions.createTurn(runner.ownerId, id, turn, charge);
    // The send returns at once; a request's answer comes back later as a turn of the caller (§3.1).
    // What it answers now is how to recognise that answer: the request and its deadline.
    const receipt = senderSessionId && this.requests
      ? await this.requests.receipt(id, clientTurnId, ask != null, senderSessionId)
      : null;
    return receipt ? { ...sent, ...receipt } : sent;
  }

  /**
   * `session_reply` (contract §3.2): the session a request was sent to answers it. Only that session
   * may — the orchestration credential proves which session is calling, and any other is refused —
   * so there is no headless path and no service token. The answer goes back to the asker as a turn
   * of its own; a request that already has an outcome is refused 409 REQUEST_CLOSED with it.
   *
   * The parameter is `id`: `requestId` is a name the public-id codec never translates.
   */
  @Post('session-requests/:id/reply')
  async replyToRequest(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: SessionReplyInput,
  ) {
    if (isHeadlessCaller(callingSessionId)) {
      throw new ForbiddenException(
        'session_reply requires a calling session: only the session a request was sent to can answer it',
      );
    }
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    if (!this.requests) {
      throw new Error('session_reply needs SessionRequestService, which this controller was built without');
    }
    return this.requests.reply(runner.ownerId, caller, id, { message: dto?.message, option: dto?.option, answers: dto?.answers });
  }

  // The lifecycle verbs below have NO headless path by design. They are the most damaging
  // thing a machine-local credential could reach and a bridge never needs them, so they are not
  // in the service-token vocabulary at all: every one of them still requires a live calling
  // session whose workspace has orchestration enabled.
  @Post('sessions/:id/interrupt')
  async interruptSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto?: { message?: string; clientTurnId?: string },
  ) {
    this.assertNoServiceToken(grant);
    // The session the message is FROM, as `session_send` takes it: the caller the orchestration
    // credential just proved, and nothing a body could say (session-message.ts, contract §2.1).
    const senderSessionId = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    // With a message, this is the same one-transaction "stop that and do this instead" the
    // browser sends (SessionInterruptDto): the follow-up is filed after the interrupt drops
    // what was queued, so it cannot be its own casualty. Bodyless stays a plain interrupt.
    const followUp = dto?.message?.trim();
    // Only the version that injects a turn is charged. A bodyless interrupt stops what is running
    // and writes no outcome, so it cannot overwrite one; an interrupt CARRYING a message is a steer
    // with more force behind it, and an unbounded loop of those is the same unbounded verb.
    const actor = RunnerSessionsController.actor(callingSessionId);
    const provided = dto?.clientTurnId?.trim();
    assertClientTurnIdNotReserved(provided);
    const clientTurnId = provided || randomUUID();
    // With a message or without, one door and one rule (session-reach.ts): stopping a session's turn is as
    // much what a narrower session may not do as writing it the next one.
    await this.sessions.assertMayReach(runner.ownerId, senderSessionId, id, followUp ? 'interruptWithMessage' : 'interrupt');
    return this.sessions.interrupt(
      runner.ownerId,
      id,
      followUp
        ? { content: followUp, clientTurnId }
        : undefined,
      followUp
        ? {
            // The message is one more this session sent that one, counted with its ordinary
            // messages against the pair's hourly limit (contract §2.4) — inside the transaction that
            // writes it and past the interrupt's own idempotency receipt, so a retry of a counted
            // interrupt is not another message, and a refusal leaves the queue as it found it.
            participateFollowUpTransaction: async (tx) => {
              if (senderSessionId) await chargeSessionMessage(tx, senderSessionId, id);
              await this.attempts.chargeSteer(runner.ownerId, id, actor, tx);
            },
            senderSessionId,
          }
        : undefined,
    );
  }

  @Post('sessions/:id/merge')
  async mergeSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: { targetBranch?: string; waitSeconds?: number },
  ) {
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    await this.sessions.assertMayReach(runner.ownerId, caller, id, 'merge');
    // A Merge pressed from a session (§10.6 O-R3): recorded with the operation, so a landing it makes
    // on a PLATFORM project's main is put in front of the owner. A session merging itself asks from
    // inside its own turn, so its merge waits that turn out instead of being refused for it.
    return this.sessions.mergeToMain(runner.ownerId, id, dto.targetBranch, dto.waitSeconds, {
      requestedBy: 'AGENT', selfRequest: caller === id, requestedBySessionId: caller,
    });
  }

  /** `session_merge_cancel`: take a merge that waits for a held branch out of the line (docs/landing-hold-design.md §5). */
  @Post('sessions/:id/queued-merge/cancel')
  @HttpCode(200)
  async cancelQueuedMerge(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    const caller = await this.queuedMergeCaller(runner, grant, callingSessionId, orchestrationToken, id);
    return this.sessions.cancelQueuedMerge(runner.ownerId, id, { sessionId: caller });
  }

  /** Let a merge that waits take in the commits made since it was queued. It keeps its place. */
  @Post('sessions/:id/queued-merge/include-newer')
  @HttpCode(200)
  async includeNewerCommits(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    const caller = await this.queuedMergeCaller(runner, grant, callingSessionId, orchestrationToken, id);
    return this.sessions.includeNewerCommits(runner.ownerId, id, { sessionId: caller });
  }

  private async queuedMergeCaller(
    runner: Runner, grant: ServiceTokenGrant | undefined, callingSessionId: string | undefined, orchestrationToken: string | undefined,
    id: string,
  ): Promise<string> {
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    await this.sessions.assertMayReach(runner.ownerId, caller, id, 'merge');
    return caller;
  }

  /**
   * Record that a session's branch was merged (contract §13.7), for a merge Orbit did not perform.
   *
   * This is the door the fast-forward case needs. An agent that merges its own worktree branch —
   * which is how these branches actually land — leaves `merge_status` NULL and `branch_merged`
   * false forever, because the only code that ever wrote them is Orbit's own Merge button. One
   * `orbit session merge-receipt` after the merge is what makes the control plane able to answer
   * "did this task's work land" with a SHA instead of a shrug.
   *
   * Deliberately NOT behind the orchestration assert that guards `sessions/:id/merge` above. That
   * one asks another session's runner to mutate a repository; this one records a fact about work
   * that already happened, is append-only, and is scoped to the caller's own tenant. Requiring an
   * orchestration grant to file evidence would mean the deployments that most need the audit — the
   * ones where orchestration is off — are exactly the ones that cannot produce it.
   *
   * The machine's own credential, though, not a service token: a receipt is in no token's
   * vocabulary, and these two read the session by owner alone, so a token — pinned to one workspace,
   * granted only `session:get` — would reach every session of the account through them.
   */
  @Post('sessions/:id/merge-receipts')
  async recordMergeReceipt(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: RecordMergeReceiptDto,
  ) {
    this.assertNoServiceToken(grant);
    return this.mergeReceipts.record(runner.ownerId, id, dto, 'AGENT');
  }

  /** Every merge recorded against this session's branch, newest first. The machine's credential only, as above. */
  @Get('sessions/:id/merge-receipts')
  async listMergeReceipts(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Query('limit') limit?: string,
  ) {
    this.assertNoServiceToken(grant);
    return this.mergeReceipts.list(runner.ownerId, id, limit ? Number(limit) : undefined);
  }

  @Post('sessions/:id/end')
  async endSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    await this.sessions.assertMayReach(runner.ownerId, caller, id, 'end');
    // TH2/AU2: a live attempt's ending is the worker's to write. Another agent ending it here
    // would settle the session with no outcome and no checkpoint, and "what actually failed" would
    // stop having an answer for every generation after this one.
    await this.attempts.assertMayEndSession(
      runner.ownerId, id, RunnerSessionsController.actor(callingSessionId));
    return this.sessions.end(runner.ownerId, id);
  }

  // The runner's own POST sessions/:id/finalize route is reserved for reporting process
  // teardown. Orchestrators use /complete-session for the user-facing Complete action:
  // it ends a live session with reason=completed and moves it out of Open.
  @Post('sessions/:id/complete-session')
  async completeSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    await this.sessions.assertMayReach(runner.ownerId, caller, id, 'complete');
    // The single most expensive action in the incident: a coordinator that disliked a run and
    // completed it. That is not a close — it is a result with no ending written over one that had
    // one, and the session lands as CANCELLED with nothing left to learn from.
    await this.attempts.assertMayEndSession(
      runner.ownerId, id, RunnerSessionsController.actor(callingSessionId));
    return this.sessions.complete(runner.ownerId, id);
  }

  /**
   * File a session in one of its workspace's folders, or in none, or move an ended one to another
   * workspace: the Move panel's door (SessionsService.move), reached from a session. The rules are the
   * service's, refusals and all — only an ended session changes workspace — so an agent meets the same
   * 409 and reason the owner's panel does. Nothing here ends a session, so no attempt is asked about.
   */
  @Post('sessions/:id/move')
  async moveSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
    @Body() dto: MoveSessionDto,
  ) {
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    await this.sessions.assertMayReach(runner.ownerId, caller, id, 'move');
    return this.sessions.move(runner.ownerId, id, dto);
  }

  // Soft-delete only: this moves the session to Trash and retains its transcript and other data.
  // Permanent purge remains a human-only action on the user-authenticated SessionsController.
  @Delete('sessions/:id')
  async deleteSession(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    this.assertNoServiceToken(grant);
    const caller = await this.orchestration.assert(runner, callingSessionId, orchestrationToken);
    await this.sessions.assertMayReach(runner.ownerId, caller, id, 'delete');
    await this.attempts.assertMayEndSession(
      runner.ownerId,
      id,
      RunnerSessionsController.actor(callingSessionId),
    );
    const removed = await this.sessions.remove(runner.ownerId, id);
    await this.projects?.reopenTrashedCoordinator(runner.ownerId, id, callingSessionId);
    return removed;
  }

  /** @deprecated Compatibility route for older runner binaries. */
  @Post('sessions/:id/archive')
  async archiveSessionCompatibility(
    @CurrentRunner() runner: Runner,
    @CurrentServiceGrant() grant: ServiceTokenGrant | undefined,
    @Headers('x-orbit-session-id') callingSessionId: string | undefined,
    @Headers('x-orbit-session-token') orchestrationToken: string | undefined,
    @Param('id', PublicIdPipe) id: string,
  ) {
    return this.completeSession(runner, grant, callingSessionId, orchestrationToken, id);
  }
}
