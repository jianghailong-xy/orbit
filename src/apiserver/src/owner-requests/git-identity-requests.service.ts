import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  GIT_IDENTITY_CAPABILITY,
  GIT_IDENTITY_KIND,
  GIT_IDENTITY_MISSING_CODE,
  GIT_IDENTITY_SET_ACTION,
  MAIN_CHECKOUT_GIT_CAPABILITY,
  gitIdentityValueError,
  type GitIdentityPausedWrite,
  type GitIdentityPayload,
  type GitIdentityResumed,
} from '@orbit/shared';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { queueLandingRetry } from '../projects/project-integration-job';
import { RealtimeService } from '../realtime/realtime.service';
import { runnerRefusal, runnersIn } from '../runners/added-runner';
import { SessionsService } from '../sessions/sessions.service';
import { gitIdentityPausedWrites, gitIdentityResumeSettled } from './git-identity';
import { resumePromotionAfterGitIdentity } from '../projects/project-promotion.service';
import { OWNER_REQUEST_NOT_PENDING } from './owner-request';
import { OwnerRequestsService, type OwnerRequestClient, type OwnerRequestView } from './owner-requests.service';
import { recordForTeam } from '../accounts/team-audit';

/** The answer was refused before anything was sent: a blank or multi-line name or email. 400. */
export const GIT_IDENTITY_INVALID = 'GIT_IDENTITY_INVALID';
/** The runner is too old to save an identity, or another action on that checkout is running. 409. */
export const GIT_IDENTITY_RUNNER_UNSUPPORTED = 'GIT_IDENTITY_RUNNER_UNSUPPORTED';
export const GIT_IDENTITY_IN_FLIGHT = 'GIT_IDENTITY_IN_FLIGHT';
/** The runner refused to write it (it said why). 422. */
export const GIT_IDENTITY_NOT_SAVED = 'GIT_IDENTITY_NOT_SAVED';

/** How long the runner has to save the answer. Short: the owner is waiting on the card, and saving is two config writes. */
const SET_IDENTITY_TIMEOUT_MS = 60_000;
const POLL_MS = 250;
/** How often the writes still WAITING after an answer are asked for again, and for how long after it. */
const SWEEP_MS = 30_000;
const RESUME_FOR_DAYS = 30;

/** The reason a rerun of a paused landing is recorded with (J5: no landing is run again without one). */
const LANDING_RETRY_REASON = 'The git name and email this landing needed were saved to the repository; landing it again.';

/**
 * The account owner's answer to a GIT_IDENTITY request (`POST /owner-requests/:id/git-identity`).
 *
 * 1. The name and email are checked here first, as the runner checks them: a blank or multi-line value is refused with a
 *    plain sentence and nothing is sent or written.
 * 2. The runner that asked is sent the main-checkout `set_identity` action for the request's repository — the same relay
 *    the main-checkout card's actions take (`main_checkout_request`), so it is handed out once on a heartbeat and ended by
 *    the runner's result or its deadline. It writes user.name and user.email to that repository's .git/config and nothing
 *    else. This waits for that result.
 * 3. Saved: the request is settled DONE with the identity as its answer, and every write paused on it is asked for again
 *    through its own door — a commit through Commit, a merge through Merge, a task's landing as a rerun of its stopped
 *    generation, a promotion's check or confirmed landing through the candidate's own requeue — each going through that
 *    door's checks exactly as a press would. A door that cannot take it yet (a turn running, say) leaves the write
 *    WAITING, still paused, and the sweep asks again every SWEEP_MS until it can; the owner is not asked twice. What each
 *    door said is kept on the request (`payload.paused[].resumed`).
 *
 * Refused by the runner, or not answered in time: the request stays PENDING, the writes stay paused, and the owner can
 * answer again. Declining it, or leaving it, leaves them paused too: nothing here fails a session, a task or a landing.
 */
@Injectable()
export class GitIdentityRequestsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(GitIdentityRequestsService.name);
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: OwnerRequestsService,
    private readonly sessions: SessionsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /** For specs: how long to wait for the runner's result. */
  timeoutMs = SET_IDENTITY_TIMEOUT_MS;

  onModuleInit(): void {
    // A write whose door could not take it when the owner answered — a turn was running — is asked for again here until
    // it can, so the owner's one answer is enough.
    this.sweepTimer = setInterval(() => {
      void this.resumeWaiting().catch((error) => this.logger.warn(`git identity resume sweep failed: ${(error as Error).message}`));
    }, SWEEP_MS);
    this.sweepTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  async answer(
    ownerId: string,
    id: string,
    given: { name?: unknown; email?: unknown },
    client: OwnerRequestClient | null = null,
    actorId = ownerId,
  ): Promise<OwnerRequestView> {
    const invalid = gitIdentityValueError('name', given?.name) ?? gitIdentityValueError('email', given?.email);
    if (invalid) throw new BadRequestException({ code: GIT_IDENTITY_INVALID, message: `${invalid} Nothing was saved.` });
    const name = (given.name as string).trim();
    const email = (given.email as string).trim();

    const request = await this.requests.get(ownerId, id);
    if (request.kind !== GIT_IDENTITY_KIND) {
      throw new BadRequestException('only a GIT_IDENTITY request is answered with a git name and email');
    }
    if (request.state !== 'PENDING') {
      throw new ConflictException({
        code: OWNER_REQUEST_NOT_PENDING,
        state: request.state,
        message: `this request is already ${request.state}; an ended request is final and nothing was written`,
      });
    }
    const payload = request.payload as unknown as GitIdentityPayload;
    const runner = await this.prisma.runner.findFirst({
      where: { id: payload.runnerId, ...runnersIn(ownerId) },
      select: { id: true, name: true, displayName: true, capabilities: true },
    });
    const runnerName = runner?.displayName ?? runner?.name ?? payload.runnerName;
    if (!runner) throw new NotFoundException(`${runnerName} is no longer one of your runners, so there is nowhere to save the identity.`);
    if (!runner.capabilities.includes(GIT_IDENTITY_CAPABILITY) || !runner.capabilities.includes(MAIN_CHECKOUT_GIT_CAPABILITY)) {
      throw new ConflictException({
        code: GIT_IDENTITY_RUNNER_UNSUPPORTED,
        message: `${runnerName} runs an Orbit runner too old to save a git identity. Update it, then answer again. Nothing was saved.`,
      });
    }

    const refused = await runnerRefusal(this.prisma, runner.id, ownerId, actorId);
    if (refused) throw refused;

    await this.saveOnRunner(ownerId, actorId, payload, runnerName, name, email);

    const now = new Date();
    const settled = await withTransactionRetry(this.prisma, async (tx) => {
      const answered = await tx.ownerRequest.updateMany({
        where: { id, ownerId, kind: GIT_IDENTITY_KIND, state: 'PENDING' },
        data: {
          state: 'DONE',
          resolvedAt: now,
          resolvedByUserId: actorId,
          resolvedClient: client,
          answer: { name, email } as Prisma.InputJsonValue,
        },
      });
      if (answered.count > 0) {
        await recordForTeam(tx, ownerId, actorId, 'team.card_allowed', { card: GIT_IDENTITY_KIND, cardId: id, name: runnerName });
      }
      return answered;
    }, loggedRetry(this.logger, 'gitIdentity.settle'));
    // Answered twice at once: the identity is saved either way, and the first answer resumes the writes; whatever its
    // doors cannot take yet the sweep resumes.
    if (settled.count === 1) await this.resumePausedWrites(ownerId, id, now);
    this.realtime?.publishOwnerSignalChanged(ownerId, [request.askedBySessionId]);
    return this.requests.get(ownerId, id);
  }

  /** Send set_identity to the runner and wait for its result. Throws, with nothing settled, unless it was saved. */
  private async saveOnRunner(
    ownerId: string, actorId: string, payload: GitIdentityPayload, runnerName: string, name: string, email: string,
  ) {
    const requestId = `git-identity:${randomUUID()}`;
    const requestedAt = new Date();
    const expiresAt = new Date(requestedAt.getTime() + this.timeoutMs);
    const command = {
      kind: GIT_IDENTITY_SET_ACTION,
      root: payload.root,
      fingerprint: '',
      name,
      email,
      requestId,
      requestedAt: requestedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
    };
    let rowId: string;
    try {
      rowId = (await this.prisma.mainCheckoutRequest.create({
        data: {
          ownerId,
          workspaceId: payload.workspaceId,
          runnerId: payload.runnerId,
          askedById: actorId,
          root: payload.root,
          op: 'action',
          requestId,
          kind: GIT_IDENTITY_SET_ACTION,
          input: command as unknown as Prisma.InputJsonValue,
          expiresAt,
        },
        select: { id: true },
      })).id;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: GIT_IDENTITY_IN_FLIGHT,
          message: `Another action on ${payload.root} on ${runnerName} is still running. Answer again in a moment. Nothing was saved.`,
        });
      }
      throw error;
    }
    this.realtime?.notifyRunnerWake(payload.runnerId);

    for (;;) {
      const row = await this.prisma.mainCheckoutRequest.findUnique({ where: { id: rowId }, select: { state: true, result: true } });
      if (row?.state === 'finished') {
        const result = (row.result ?? {}) as { status?: string; code?: string; gitMessage?: string };
        if (result.status === 'done') return;
        if (result.code === 'TIMEOUT') break;
        throw new UnprocessableEntityException({
          code: GIT_IDENTITY_NOT_SAVED,
          message: `${runnerName} could not save the git name and email for ${payload.root}`
            + `${result.gitMessage ? `: ${result.gitMessage}` : ` (${result.code ?? 'refused'})`}. Nothing was changed.`,
        });
      }
      if (Date.now() >= expiresAt.getTime()) {
        // Ended here as the main-checkout sweep would: a result after it is kept on the row and changes nothing.
        await this.prisma.mainCheckoutRequest.updateMany({
          where: { id: rowId, state: { not: 'finished' } },
          data: {
            state: 'finished',
            finishedAt: new Date(),
            result: { requestId, kind: GIT_IDENTITY_SET_ACTION, root: payload.root, status: 'refused', code: 'TIMEOUT',
              finishedAt: new Date().toISOString() },
          },
        });
        const again = await this.prisma.mainCheckoutRequest.findUnique({ where: { id: rowId }, select: { result: true } });
        if ((again?.result as { status?: string } | null)?.status === 'done') return;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    throw new GatewayTimeoutException({
      code: 'TIMEOUT',
      message: `${runnerName} did not answer in time, so the git name and email may not be saved yet. Answer again once it is online.`,
    });
  }

  /**
   * Ask for every paused write that is not settled yet again through its own door, and keep what each door said on the
   * request. A door that takes it is QUEUED; a write that no longer needs running (committed, merged or landed meanwhile,
   * or moved on) is SETTLED; a door that refuses for now — a turn is running, a merge is in flight — leaves it WAITING,
   * still paused, and the sweep (`resumeWaiting`) asks again until the door takes it. The owner is never asked twice.
   */
  async resumePausedWrites(ownerId: string, id: string, now: Date = new Date()): Promise<void> {
    const row = await this.prisma.ownerRequest.findFirst({
      where: { id, ownerId, kind: GIT_IDENTITY_KIND, state: 'DONE' },
      select: { payload: true, resolvedByUserId: true },
    });
    if (!row) return;
    const decided = new Map<number, GitIdentityResumed>();
    for (const [index, write] of gitIdentityPausedWrites(row.payload).entries()) {
      if (gitIdentityResumeSettled(write)) continue;
      const attempts = (write.resumed?.attempts ?? 0) + 1;
      let resumed: GitIdentityResumed;
      try {
        const outcome = await this.resumeOne(ownerId, write, row.resolvedByUserId ?? ownerId);
        resumed = { at: now.toISOString(), outcome: outcome.settled ? 'SETTLED' : 'QUEUED', attempts,
          ...(outcome.settled ? { message: outcome.settled } : {}) };
      } catch (error) {
        resumed = { at: now.toISOString(), outcome: 'WAITING', message: refusalText(error), attempts };
        if (attempts === 1) {
          this.logger.log(`paused ${write.kind} of ${write.sessionId ?? write.taskId ?? write.promotionId} waits: ${resumed.message}`);
        }
      }
      decided.set(index, resumed);
    }
    if (decided.size === 0) return;
    // Written under the request's row lock over the payload read again, and only over entries still open there: a
    // second replica's sweep that settled one meanwhile keeps its answer.
    await withTransactionRetry(this.prisma, async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ payload: Prisma.JsonValue }>>`
        SELECT "payload" FROM "owner_request" WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid FOR UPDATE`;
      if (!locked) return;
      const paused = gitIdentityPausedWrites(locked.payload).map((write, index) => {
        const resumed = decided.get(index);
        return resumed && !gitIdentityResumeSettled(write) ? { ...write, resumed } : write;
      });
      await tx.ownerRequest.update({
        where: { id },
        data: { payload: { ...(locked.payload as object), paused } as unknown as Prisma.InputJsonValue },
        select: { id: true },
      });
    }, loggedRetry(this.logger, 'gitIdentity.resume'));
  }

  /**
   * The sweep: every answered GIT_IDENTITY request of the last RESUME_FOR_DAYS days with a write still WAITING, resumed
   * again. Runs every SWEEP_MS on its own; `now` is for the specs.
   */
  async resumeWaiting(now: Date = new Date()): Promise<number> {
    const since = new Date(now.getTime() - RESUME_FOR_DAYS * 86_400_000);
    const waiting = await this.prisma.$queryRaw<Array<{ id: string; ownerId: string }>>`
      SELECT "id", "owner_id" AS "ownerId" FROM "owner_request"
       WHERE "kind" = ${GIT_IDENTITY_KIND} AND "state" = 'DONE' AND "resolved_at" >= ${since}
         AND "payload" -> 'paused' @> '[{"resumed": {"outcome": "WAITING"}}]'::jsonb
       ORDER BY "resolved_at" ASC
       LIMIT 50`;
    for (const row of waiting) {
      await this.resumePausedWrites(row.ownerId, row.id, now)
        .catch((error: Error) => this.logger.warn(`resuming the writes of ${row.id} failed: ${error.message}`));
    }
    return waiting.length;
  }

  /** Ask one paused write's own door again, for whoever answered. `settled` names why there is nothing left to run; a refusal throws. */
  private async resumeOne(ownerId: string, write: GitIdentityPausedWrite, answeredById: string): Promise<{ settled?: string }> {
    switch (write.kind) {
      case 'COMMIT': {
        const session = await this.prisma.session.findFirst({
          where: { id: write.sessionId!, ownerId, deletedAt: null },
          select: { commitStatus: true, finishedAt: true, worktreeDirty: true },
        });
        if (!session) return { settled: 'the session is gone' };
        if (session.commitStatus === 'committed' || session.commitStatus === 'nochange' || session.commitStatus === 'discarded') {
          return { settled: 'the work was committed meanwhile' };
        }
        if (session.finishedAt && session.worktreeDirty !== true) return { settled: 'the checkout has nothing left to commit' };
        await this.sessions.commitWorktree(ownerId, write.sessionId!);
        return {};
      }
      case 'MERGE': {
        const session = await this.prisma.session.findFirst({
          where: { id: write.sessionId!, ownerId, deletedAt: null },
          select: { mergeStatus: true },
        });
        if (!session) return { settled: 'the session is gone' };
        if (session.mergeStatus === 'merged') return { settled: 'the session was merged meanwhile' };
        await this.sessions.mergeToMain(ownerId, write.sessionId!, write.mergeTarget ?? undefined, undefined, {
          ...(write.requestedBy ? { requestedBy: write.requestedBy } : {}),
          ...(write.requestedById ? { requestedById: write.requestedById } : {}),
          ...(write.pinnedSourceSha ? { pinnedSourceSha: write.pinnedSourceSha } : {}),
        });
        return {};
      }
      case 'LANDING':
        return this.relandTask(ownerId, write, answeredById);
      case 'PROMOTION': {
        if (!write.promotionId || !write.jobId) return { settled: 'the paused promotion names no candidate' };
        const outcome = await withTransactionRetry(this.prisma, (tx) => resumePromotionAfterGitIdentity(tx, {
          ownerId, promotionId: write.promotionId!, jobId: write.jobId!, reason: LANDING_RETRY_REASON, requestedByUserId: answeredById,
        }), loggedRetry(this.logger, 'gitIdentity.resumePromotion'));
        return outcome === 'QUEUED' ? {} : { settled: 'the merge candidate has moved on since it was paused' };
      }
    }
  }

  /**
   * A landing paused on the identity is its task's newest LAND_TASK, ended ERROR · GIT_IDENTITY_MISSING with no item
   * filed about it. Its rerun is the next generation, queued under the task row lock as `integration_retry` queues one,
   * recording the stopped one it reruns and why. A landing that has moved on since — run again, or the task reopened —
   * is settled, not rerun.
   */
  private async relandTask(ownerId: string, write: GitIdentityPausedWrite, answeredById: string): Promise<{ settled?: string }> {
    if (!write.taskId || !write.projectId || !write.jobId) return { settled: 'the paused landing names no task' };
    return withTransactionRetry(this.prisma, async (tx) => {
      const [task] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status"::text AS "status" FROM "task"
         WHERE "id" = ${write.taskId}::uuid AND "owner_id" = ${ownerId}::uuid AND "project_id" = ${write.projectId}::uuid
         FOR NO KEY UPDATE`;
      if (task?.status !== 'DONE') return { settled: `the task is ${task?.status ?? 'gone'}, so there is no finished work to land` };
      const newest = await tx.projectIntegrationJob.findFirst({
        where: { taskId: write.taskId!, kind: 'LAND_TASK' },
        orderBy: [{ generation: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, state: true, errorCode: true },
      });
      if (!newest || newest.id !== write.jobId || newest.state !== 'ERROR' || newest.errorCode !== GIT_IDENTITY_MISSING_CODE) {
        return { settled: 'this landing has moved on since it was paused: another generation is its newest' };
      }
      const queued = await queueLandingRetry(tx, {
        ownerId,
        projectId: write.projectId!,
        taskId: write.taskId!,
        retry: { ofJobId: write.jobId!, failureClass: 'ERROR', reason: LANDING_RETRY_REASON, requestedByUserId: answeredById },
      });
      if (!queued) throw new Error('the landing could not be queued yet: the task has no work branch to hand the line');
      return {};
    }, loggedRetry(this.logger, 'gitIdentity.relandTask'));
  }
}

function refusalText(error: unknown): string {
  if (error instanceof HttpException) {
    const body = error.getResponse();
    const message = typeof body === 'string' ? body : (body as { message?: unknown }).message;
    return String(Array.isArray(message) ? message.join('; ') : message ?? error.message).slice(0, 500);
  }
  return String((error as Error)?.message ?? error).slice(0, 500);
}
