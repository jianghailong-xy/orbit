import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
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
import { SessionsService } from '../sessions/sessions.service';
import { gitIdentityPausedWrites } from './git-identity';
import { OWNER_REQUEST_NOT_PENDING } from './owner-request';
import { OwnerRequestsService, type OwnerRequestClient, type OwnerRequestView } from './owner-requests.service';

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
 *    through its own door — a commit through Commit, a merge through Merge, a landing as a rerun of its stopped
 *    generation — each going through that door's checks exactly as a press would. What each door said is kept on the
 *    request (`payload.paused[].resumed`).
 *
 * Refused by the runner, or not answered in time: the request stays PENDING, the writes stay paused, and the owner can
 * answer again. Declining it, or leaving it, leaves them paused too: nothing here fails a session, a task or a landing.
 */
@Injectable()
export class GitIdentityRequestsService {
  private readonly logger = new Logger(GitIdentityRequestsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly requests: OwnerRequestsService,
    private readonly sessions: SessionsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /** For specs: how long to wait for the runner's result. */
  timeoutMs = SET_IDENTITY_TIMEOUT_MS;

  async answer(
    ownerId: string,
    id: string,
    given: { name?: unknown; email?: unknown },
    client: OwnerRequestClient | null = null,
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
      where: { id: payload.runnerId, ownerId },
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

    await this.saveOnRunner(ownerId, payload, runnerName, name, email);

    const now = new Date();
    const settled = await withTransactionRetry(this.prisma, (tx) => tx.ownerRequest.updateMany({
      where: { id, ownerId, kind: GIT_IDENTITY_KIND, state: 'PENDING' },
      data: {
        state: 'DONE',
        resolvedAt: now,
        resolvedByUserId: ownerId,
        resolvedClient: client,
        answer: { name, email } as Prisma.InputJsonValue,
      },
    }), loggedRetry(this.logger, 'gitIdentity.settle'));
    // Answered twice at once: the identity is saved either way, and the first answer resumes the writes.
    if (settled.count === 1) await this.resume(ownerId, id, now);
    this.realtime?.publishOwnerSignalChanged(ownerId, [request.askedBySessionId]);
    return this.requests.get(ownerId, id);
  }

  /** Send set_identity to the runner and wait for its result. Throws, with nothing settled, unless it was saved. */
  private async saveOnRunner(ownerId: string, payload: GitIdentityPayload, runnerName: string, name: string, email: string) {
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

  /** Ask for every paused write again through its own door, and keep what each door said on the request. */
  private async resume(ownerId: string, id: string, now: Date): Promise<void> {
    const row = await this.prisma.ownerRequest.findFirstOrThrow({ where: { id, ownerId }, select: { payload: true } });
    const paused = gitIdentityPausedWrites(row.payload);
    const outcomes: GitIdentityPausedWrite[] = [];
    for (const write of paused) {
      if (write.resumed) {
        outcomes.push(write);
        continue;
      }
      let resumed: GitIdentityResumed;
      try {
        await this.resumeOne(ownerId, write);
        resumed = { at: now.toISOString(), outcome: 'QUEUED' };
      } catch (error) {
        resumed = { at: now.toISOString(), outcome: 'REFUSED', message: refusalText(error) };
        this.logger.log(`paused ${write.kind} of ${write.sessionId ?? write.taskId} not resumed: ${resumed.message}`);
      }
      outcomes.push({ ...write, resumed });
    }
    await this.prisma.ownerRequest.update({
      where: { id },
      data: { payload: { ...(row.payload as object), paused: outcomes } as unknown as Prisma.InputJsonValue },
      select: { id: true },
    });
  }

  private async resumeOne(ownerId: string, write: GitIdentityPausedWrite): Promise<void> {
    switch (write.kind) {
      case 'COMMIT':
        await this.sessions.commitWorktree(ownerId, write.sessionId!);
        return;
      case 'MERGE':
        await this.sessions.mergeToMain(ownerId, write.sessionId!, write.mergeTarget ?? undefined, undefined, {
          ...(write.requestedBy ? { requestedBy: write.requestedBy } : {}),
        });
        return;
      case 'LANDING':
        await this.relandTask(ownerId, write);
        return;
    }
  }

  /**
   * A landing paused on the identity is its task's newest LAND_TASK, ended ERROR · GIT_IDENTITY_MISSING with no item
   * filed about it. Its rerun is the next generation, queued under the task row lock as `integration_retry` queues one,
   * recording the stopped one it reruns and why. A landing that has moved on since — run again, or the task reopened —
   * is not rerun.
   */
  private async relandTask(ownerId: string, write: GitIdentityPausedWrite): Promise<void> {
    if (!write.taskId || !write.projectId || !write.jobId) throw new Error('the paused landing names no task');
    await withTransactionRetry(this.prisma, async (tx) => {
      const [task] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status"::text AS "status" FROM "task"
         WHERE "id" = ${write.taskId}::uuid AND "owner_id" = ${ownerId}::uuid AND "project_id" = ${write.projectId}::uuid
         FOR NO KEY UPDATE`;
      if (task?.status !== 'DONE') throw new Error(`the task is ${task?.status ?? 'gone'}, so there is no finished work to land`);
      const newest = await tx.projectIntegrationJob.findFirst({
        where: { taskId: write.taskId!, kind: 'LAND_TASK' },
        orderBy: [{ generation: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        select: { id: true, state: true, errorCode: true },
      });
      if (!newest || newest.id !== write.jobId || newest.state !== 'ERROR' || newest.errorCode !== GIT_IDENTITY_MISSING_CODE) {
        throw new Error('this landing has moved on since it was paused: another generation is its newest');
      }
      const queued = await queueLandingRetry(tx, {
        ownerId,
        projectId: write.projectId!,
        taskId: write.taskId!,
        retry: { ofJobId: write.jobId!, failureClass: 'ERROR', reason: LANDING_RETRY_REASON, requestedByUserId: ownerId },
      });
      if (!queued) throw new Error('the landing could not be queued: the task has no work branch to hand the line');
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
