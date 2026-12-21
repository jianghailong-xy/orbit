import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { WIKI_JOB } from '@orbit/shared';
import { PrismaService } from '../prisma/prisma.service';
import { WIKI_MODEL_CALL_BUDGET_ERROR, WIKI_MODEL_REPETITION_ERROR } from './wiki-model-client';
import {
  claimWikiJobs,
  endWikiJobAtRetryLimit,
  endWikiJobsPastRetryLimit,
  failWikiJobAsContent,
  reclaimExpiredWikiJobs,
  releaseWikiJobLease,
  requeueWikiJobForInfra,
  succeedWikiJob,
  renewWikiJobLease,
  wikiJobRetryLimitError,
  type ClaimedWikiJob,
} from './wiki-jobs';
import {
  enqueueWikiModelRequest,
  wikiModelRequestAttempt,
  wikiModelRequestFailedOnWaitLimit,
  wikiModelRequestSha256,
  type WikiModelRequestCall,
  type WikiModelRequestRead,
} from './wiki-model-queue';
import { WIKI_MODEL_QUEUE_OPTIONS, WikiModelRequestQueue, WikiModelWaitCancelled, type WikiModelQueueOptions } from './wiki-model-queue.service';
import { failAbandonedWikiRepoOps, WikiRepoOpWaitCancelled } from './wiki-repo-ops';
import { runWikiSmokeJob } from './wiki-smoke-job';

/**
 * A job's failure whose fault is the work's: the job ends failed (§5.5 content). A runner that got part of
 * its work done says what in `report`, which the failed row keeps.
 */
export class WikiJobContentError extends Error {
  constructor(message: string, readonly report?: Record<string, unknown>) {
    super(message);
    this.name = 'WikiJobContentError';
  }
}

/** A job's failure whose fault is the platform's: the job goes back to the queue (§5.5 infra). */
export class WikiJobInfraError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WikiJobInfraError';
  }
}

/**
 * A model request the server kept failing (it ended failed with error_kind `retryable`, its bounded tries spent): the
 * platform's, so it stops a job as infra, unless the job can end just that request's piece of work — the maintain run's
 * challenge triage marks that challenge's research failed and goes on.
 */
export class WikiModelRequestServerFailed extends WikiJobInfraError {
  constructor(message: string) {
    super(message);
    this.name = 'WikiModelRequestServerFailed';
  }
}

/**
 * A model request whose answer fell into a repetition loop (contract `systemModel.request.repetition`): the work's, and
 * never asked again by its job. A step that can end just that request's piece of work does, and its run goes on.
 */
export class WikiModelAnswerLooped extends WikiJobContentError {
  constructor(message: string) {
    super(message);
    this.name = 'WikiModelAnswerLooped';
  }
}

/**
 * Not a failure: the job parked itself on a repository operation (contract `repoOps.waiting`) —
 * `waitForWikiRepoOpAsJob` gave its lease up, waited, and put the row back in the queue — so this run of it
 * is over and there is nothing left to settle. The next claim replays it, the operation's answer in hand.
 */
export class WikiJobParked extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WikiJobParked';
  }
}

/**
 * Whether an error is the worker stopping (design §5.4): a model call's or a repository operation's wait the
 * shutdown cut short, or whatever a step ends with once the job's signal is aborted — the work's own verdict
 * (WikiJobContentError) excepted. A loop that asks again, or rewords what went wrong, lets it through as it is:
 * it is no failure to retry or to report, and the executor hands the job back to the queue for the next process.
 */
export function isWikiJobCancellation(error: unknown, signal?: AbortSignal): boolean {
  if (error instanceof WikiModelWaitCancelled || error instanceof WikiRepoOpWaitCancelled) return true;
  return signal?.aborted === true && !(error instanceof WikiJobContentError);
}

/** What running one job is handed: its own row, its cancel, and the queue. */
export interface WikiJobContext {
  job: ClaimedWikiJob;
  /** Aborted when the worker is stopping: a step that can stop early should. */
  signal: AbortSignal;
  /**
   * Make one model call for this job and wait for it. The pair `(step, unit)` is the call's identity inside
   * the job, so a replayed job reuses the answer the queue already holds for it or waits for the call still
   * in flight — a restart re-issues no call that answered. Resolves with the row of a succeeded call;
   * throws WikiJobInfraError for a failure that is the platform's to retry and WikiJobContentError for the
   * rest, so the runner never has to decide which the job is. `material` is what the call was made from, kept
   * with a row this call makes, for a replay to ask the same again (contract `modelQueue.material`).
   */
  ask(step: string, unit: string, call: WikiModelRequestCall, material?: Record<string, unknown>): Promise<WikiModelRequestRead>;
  log(message: string): void;
}

/** What a kind's runner returns: the report its row ends with. */
export type WikiJobRunner = (context: WikiJobContext) => Promise<Record<string, unknown> | void>;

/**
 * The kinds a build runs with nothing but the job's own context, and what each is (contract `jobs.kinds`). A
 * job of a kind that is not here — a pipeline whose phase (P3–P8) has not landed — stays queued: the claim
 * only takes what it can finish, so an older worker is never handed work it would have to fail.
 */
export const WIKI_JOB_RUNNERS: Record<string, WikiJobRunner> = {
  smoke: runWikiSmokeJob,
};

/**
 * Where a worker puts the map its pipelines need: a kind that reaches the wiki's services and the System
 * model's name (verify, and the phases after it) is built where those are, in the worker's own module, and
 * given to the executor at this token. A worker started without it runs {@link WIKI_JOB_RUNNERS} alone —
 * the specs' case, and the one every deployment has until a pipeline asks for more.
 */
export const WIKI_JOB_RUNNERS_TOKEN = Symbol('WIKI_JOB_RUNNERS');

/**
 * The wiki job worker (design §5.1): claims jobs of the kinds this build runs and runs each in this process,
 * one job per space at a time, up to WIKI_JOB.maxConcurrentPerWorker at once. A job's model calls go through
 * the queue (wiki-model-queue.service.ts), which is also in this process: the job waits on its request, the
 * scheduler claims it when the model has room, and the answer wakes the job.
 *
 * ONE PASS: reclaim, claim, start.
 *   - first: repository operations no runner will settle — their job ended without
 *     them, or their claim went quiet long ago — are settled failed with the reason (`failAbandonedWikiRepoOps`).
 *   - reclaim: running jobs whose lease ran out go back to queued with the lost attempt counted — the
 *     worker that had them died. Their requests were let go the same way (their own sweep), so the job is
 *     re-run from the start and its pipeline re-uses the requests that already answered. A job put back
 *     at the retry limit (contract `jobs.retry.limit`) is ended here instead of claimed again.
 *   - claim: `claimWikiJobs` (wiki-jobs.ts) — priority first, a new lease generation, one job per space.
 *   - start: each claimed job runs concurrently; its lease is renewed while it runs.
 * Bootstrap runs a pass at once, so a worker that starts after a restart picks the queue up where it stands.
 *
 * It claims every account's jobs. WHAT STOPS IT CLAIMING: SIGTERM — the loop stops, the jobs in flight are
 * cancelled, each is handed back to the queue with nothing counted, and the next process's first pass claims them
 * (design §5.4, plan A).
 */
@Injectable()
export class WikiJobExecutor implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('WikiJobExecutor');
  private readonly workerId = randomUUID();
  private readonly running = new Map<string, Promise<void>>();
  private readonly controllers = new Map<string, AbortController>();
  /** The claims running here in which a model call ran out of its budget, by lease generation, and that call's error (WIKI_JOB.timedOutMaxAttempts). */
  private readonly timedOut = new Map<string, string>();
  private loop: 'STOPPED' | 'RUNNING' | 'STOPPING' = 'STOPPED';
  /** Set by the shutdown: from then on every pass claims nothing. */
  private stopped = false;
  private timer?: NodeJS.Timeout;
  private passing: Promise<number> | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: WikiModelRequestQueue,
    @Optional() @Inject(WIKI_MODEL_QUEUE_OPTIONS) private readonly options: WikiModelQueueOptions = {},
    @Optional() @Inject(WIKI_JOB_RUNNERS_TOKEN) private readonly runners: Record<string, WikiJobRunner> = WIKI_JOB_RUNNERS,
  ) {}

  onApplicationBootstrap(): void {
    this.loop = 'RUNNING';
    void this.kick();
    this.arm();
  }

  /** SIGTERM (design §5.4, plan A): claim nothing more, cancel what runs, hand it back to the queue. */
  async onModuleDestroy(): Promise<void> {
    this.loop = 'STOPPING';
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const controller of this.controllers.values()) controller.abort();
    await this.passing?.catch(() => undefined);
    await Promise.allSettled([...this.running.values()]);
    this.loop = 'STOPPED';
  }

  /** Waits until no job of this worker is running (the specs' handle on a pass that starts jobs). */
  async whenIdle(): Promise<void> {
    for (;;) {
      await Promise.allSettled([...this.running.values()]);
      if (this.running.size === 0) return;
    }
  }

  private arm(): void {
    if (this.loop !== 'RUNNING') return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.kick();
    }, (this.options.pollMs ?? WIKI_JOB.pollSeconds * 1000));
    this.timer.unref();
  }

  /** One pass, at most one at a time. Used by the loop, by bootstrap, and by the specs directly. */
  async kick(): Promise<number> {
    if (this.passing) return this.passing;
    this.passing = this.runOnce().finally(() => {
      this.passing = undefined;
      this.arm();
    });
    return this.passing;
  }

  /** Reclaim, claim, start — returns how many jobs this pass started. */
  async runOnce(): Promise<number> {
    // Repository operations no runner will ever settle — their job ended without them, or their claim went quiet
    // long ago — are ended first: they are the server's own leftovers (repoOps.abandoned).
    await failAbandonedWikiRepoOps(this.prisma)
      .then((ended) => {
        if (ended > 0) this.log.warn(`${ended} abandoned repository operation(s) settled failed`);
      })
      .catch((error: unknown) => this.log.warn(`the repository operations' sweep failed: ${this.message(error)}`));
    await reclaimExpiredWikiJobs(this.prisma, WIKI_JOB.maxConcurrentPerWorker).catch((error: unknown) =>
      this.log.warn(`the job sweep failed: ${this.message(error)}`));
    // A job the sweep, or a repository wait, put back at the retry limit is ended rather than claimed.
    await endWikiJobsPastRetryLimit(this.prisma, null)
      .then((ended) => ended.forEach((id) => this.log.warn(`job ${id} reached the retry limit and is ended`)))
      .catch((error: unknown) => this.log.warn(`the retry limit's pass failed: ${this.message(error)}`));
    if (this.stopped) return 0;
    const room = WIKI_JOB.maxConcurrentPerWorker - this.running.size;
    if (room <= 0) return 0;
    const claimed = await claimWikiJobs(this.prisma, {
      workerId: this.workerId,
      kinds: Object.keys(this.runners),
      owners: null,
      limit: room,
      leaseMs: this.options.leaseMs ?? WIKI_JOB.leaseSeconds * 1000,
    });
    if (this.stopped) {
      // The stop came while the claim was on its way, and may have handed back a job this very claim then took. What it
      // took is handed back unstarted: a job started now would get a cancel the stop has already gone past.
      for (const job of claimed) await releaseWikiJobLease(this.prisma, { id: job.id, generation: job.leaseGeneration });
      return 0;
    }
    for (const job of claimed) this.start(job);
    return claimed.length;
  }

  /** Run one claimed job to its end, fire-and-forget: the pass does not wait for a model call. */
  private start(job: ClaimedWikiJob): void {
    const controller = new AbortController();
    this.controllers.set(job.id, controller);
    const running = this.run(job, controller)
      .catch((error: unknown) => this.log.error(`job ${job.id} could not be settled: ${this.message(error)}`))
      .finally(() => {
        this.controllers.delete(job.id);
        this.running.delete(job.id);
      });
    this.running.set(job.id, running);
  }

  /** One job: its kind's runner, its lease renewed while it runs, and what its end leaves on the row. */
  private async run(job: ClaimedWikiJob, controller: AbortController): Promise<void> {
    const renewMs = this.options.renewMs ?? WIKI_JOB.renewSeconds * 1000;
    let renewing: Promise<void> = Promise.resolve();
    const renew = setInterval(() => {
      renewing = renewWikiJobLease(this.prisma, {
        id: job.id, generation: job.leaseGeneration, leaseMs: this.options.leaseMs ?? WIKI_JOB.leaseSeconds * 1000,
      }).then((held) => {
        if (held) return;
        // Gone for good: another worker took the job over, or its runner parked it on a repository
        // operation (WikiJobParked). Either way there is nothing left of this lease to renew.
        clearInterval(renew);
        this.log.warn(`job ${job.id} is no longer running under this worker's lease: it was taken over or parked`);
      }).catch((error: unknown) => this.log.warn(`the lease renewal failed: ${this.message(error)}`));
    }, renewMs);
    renew.unref();
    try {
      const runner = this.runners[job.kind];
      if (!runner) throw new WikiJobInfraError(`this build runs no '${job.kind}' jobs`);
      const report = await runner(this.context(job, controller));
      const settled = await succeedWikiJob(this.prisma, { id: job.id, generation: job.leaseGeneration, report: report ?? {} });
      if (settled) this.log.log(`job ${job.id} (${job.kind}) succeeded`);
      else this.log.warn(`job ${job.id} finished after its lease was taken over: its end is dropped`);
    } catch (error) {
      // No renewal may land after the end is written. Every end clears the generation a renewal matches, so a late one
      // would match nothing; the one in flight is still waited for, and then this attempt writes nothing more.
      clearInterval(renew);
      await renewing;
      await this.settleFailure(job, error, controller.signal);
    } finally {
      clearInterval(renew);
      this.timedOut.delete(job.leaseGeneration);
    }
  }

  /** What a failed job leaves: a requeue (the platform's), an end (the work's), or a hand-back (the stop's). */
  private async settleFailure(job: ClaimedWikiJob, error: unknown, signal: AbortSignal): Promise<void> {
    if (error instanceof WikiJobParked) {
      // Its row already says where it is (waiting, or queued again): this run settles nothing.
      this.log.log(`job ${job.id} (${job.kind}): ${error.message}`);
      return;
    }
    if (isWikiJobCancellation(error, signal)) {
      // SIGTERM: the job was cancelled with us — a wait cut short, or what its pipeline ended with once stopped. Hand
      // it back (design §5.4): queued at once with its attempts as they were, so the next process's first claim takes
      // it in its space's order rather than after a backoff, and a deploy costs it no attempt (the owner's decision of
      // 2026-10-09). Its requests were let go by the queue's own shutdown, and its replay meets them again.
      await releaseWikiJobLease(this.prisma, { id: job.id, generation: job.leaseGeneration });
      return;
    }
    const message = this.message(error);
    if (error instanceof WikiJobContentError) {
      await failWikiJobAsContent(this.prisma, { id: job.id, generation: job.leaseGeneration, error: message, report: error.report });
      this.log.warn(`job ${job.id} (${job.kind}) failed: ${message}`);
      return;
    }
    // Everything else — a WikiJobInfraError, or an error this build did not expect — is the platform's:
    // the job is tried again rather than counted against the space's streak, up to the retry limit
    // (contract `jobs.retry.limit`). An unexpected error, a failed assertion or a TypeError, gets the
    // smaller limit: another attempt would only meet it again. So does an attempt in which a model call ran out of
    // its budget, for what each such attempt takes from the shared model.
    const unexpected = !(error instanceof WikiJobInfraError);
    const attempts = job.attempts + 1;
    const maxAttempts = unexpected ? WIKI_JOB.unexpectedMaxAttempts
      : this.timedOut.has(job.leaseGeneration) ? WIKI_JOB.timedOutMaxAttempts : WIKI_JOB.maxAttempts;
    if (attempts >= maxAttempts) {
      const ended = await endWikiJobAtRetryLimit(this.prisma, {
        id: job.id,
        from: { state: 'running', generation: job.leaseGeneration },
        error: wikiJobRetryLimitError(attempts, message, unexpected),
      });
      if (ended) this.log.warn(`job ${job.id} (${job.kind}) failed ${attempts} times and is ended: ${message}`);
      return;
    }
    await requeueWikiJobForInfra(this.prisma, { id: job.id, generation: job.leaseGeneration, error: message });
    this.log.warn(`job ${job.id} (${job.kind}) will be tried again: ${message}`);
  }

  /** What the runner sees: its row, its cancel, and `ask` — the queue, per call. */
  private context(job: ClaimedWikiJob, controller: AbortController): WikiJobContext {
    return {
      job,
      signal: controller.signal,
      log: (message: string) => this.log.log(`job ${job.id}: ${message}`),
      ask: (step: string, unit: string, call: WikiModelRequestCall, material?: Record<string, unknown>) =>
        this.ask(job, step, unit, call, controller.signal, material),
    };
  }

  /**
   * One call: enqueue it (the row is the breakpoint, so the same unit of a re-run meets its own row), wait
   * for it, and hand back what it settled as. A wait-limit failure, a call that ran out of its budget and one the
   * server kept failing (error_kind `retryable`) are the platform's — the job is tried again later — and every
   * other way a call can end is the work's.
   */
  private async ask(
    job: ClaimedWikiJob,
    step: string,
    unit: string,
    call: WikiModelRequestCall,
    signal: AbortSignal,
    material?: Record<string, unknown>,
  ): Promise<WikiModelRequestRead> {
    // A stopping worker asks the model nothing new (design §5.4): the call is the replay's to make, in the next process.
    if (signal.aborted) throw new WikiModelWaitCancelled();
    // Nor does an attempt in which a call ran out of its budget: a step that goes on with its other units, as the articles'
    // does, would spend a budget on each. What is in flight settles, and the replay asks the rest.
    const timedOut = this.timedOut.get(job.leaseGeneration);
    if (timedOut !== undefined) throw new WikiJobInfraError(timedOut);
    const enqueued = await enqueueWikiModelRequest(this.prisma, {
      id: randomUUID(),
      jobId: job.id,
      ownerId: job.ownerId,
      spaceId: job.spaceId,
      step,
      unit,
      attempt: await wikiModelRequestAttempt(this.prisma, { jobId: job.id, step, unit }),
      priority: job.priority,
      request: call,
      ...(material !== undefined ? { material } : {}),
    });
    const row = await this.queue.whenSettled(enqueued.id, { signal });
    if (!enqueued.inserted && row.requestSha256 !== wikiModelRequestSha256(call)) {
      // The same unit of the same job was already asked with a different call: replaying the stored answer
      // would be answering a question this run did not ask.
      throw new WikiJobContentError(`the model request '${step}/${unit}' already exists with a different call`);
    }
    if (row.state === 'succeeded') return row;
    if (row.state === 'failed' && wikiModelRequestFailedOnWaitLimit(row.error)) {
      throw new WikiJobInfraError(row.error ?? 'the request waited past its step\'s limit');
    }
    if (row.state === 'failed' && row.error?.startsWith(WIKI_MODEL_CALL_BUDGET_ERROR)) {
      // Not WikiModelRequestServerFailed: a step that ended one piece of work for it would go on to spend a budget on each.
      this.timedOut.set(job.leaseGeneration, row.error);
      throw new WikiJobInfraError(row.error);
    }
    if (row.state === 'failed' && row.error?.startsWith(WIKI_MODEL_REPETITION_ERROR)) throw new WikiModelAnswerLooped(row.error);
    if (row.state === 'failed' && row.errorKind === 'retryable') {
      throw new WikiModelRequestServerFailed(row.error ?? `the model request '${step}/${unit}' kept failing on the server`);
    }
    throw new WikiJobContentError(row.error ?? `the model request '${step}/${unit}' ended ${row.state}`);
  }

  private message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
