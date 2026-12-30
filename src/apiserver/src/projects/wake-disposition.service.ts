import { createHash, randomUUID } from 'node:crypto';

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import {
  NO_COMPARABLE_EXIT_CODE,
  TASK_ACCEPTANCE_CLIENT_TURN_PREFIX,
  readExecutableAcceptanceOutcome,
} from '../tasks/executable-acceptance-round';
import { readTaskCriterionChange } from '../tasks/task-completion-criterion-change-guard';
import {
  BLOCKER_KIND_FOR,
  BLOCKER_REASONS,
  type BlockerDisposition,
  type BlockerReason,
  type BlockerRoute,
  type DeliveryObservations,
  blockerDisposition,
  blockerRoute,
  declaredPaths,
} from './blocker-disposition';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import {
  WakeFact,
  criterionSubjectId,
  projectBlockerRaisedFact,
} from './coordinator-wake';
import type { WakeAuthorizer } from './coordinator-wake.service';
import { probeMainTip, type MainTipAnswer } from './main-tip-probe';
import {
  type MechanicalAction,
  type RoundOutcome,
  mechanicalAction,
} from './mechanical-disposition';
import { criterionKeyOf } from './project-acceptance';
import { IN_FLIGHT_JOB_STATES, LIVE_CANDIDATE_STATES } from './in-flight-job-states';
import { openFuseEpisodeId, refusingWhileFusePaused } from './project-fuse';
import {
  DELIVERY_REVIEW_KIND,
  PROJECT_OPEN_ITEM_DELIVERY,
  type ProjectOpenItemDelivery,
  type DeliveryReviewReason,
  deliveryReviewKey,
  recordDeliveryReview,
} from './project-open-item';
import {
  LANDED_RESULTS,
  LANDING_SERVING_WORK_SELECT,
  LIVE_BINDING_WHERE,
  type CriterionWithLandingFacts,
  type LandingBranches,
  criterionLanding,
  deliveredNothingOfItsOwnSql,
  landingBranchesFor,
  readLandingBranches,
  readLandingJobsByTask,
  receiptIsLandingEvidence,
  taskHasNothingToLand,
  taskLanding,
} from './project-criterion-landing';
import { CriterionState, criterionCoverage, wakeDisposition } from './wake-disposition';

/** The blocker one delivery raised, for a caller that has to report that it stopped. */
export interface RaisedBlocker extends BlockerDisposition {
  /** The work the question is about. */
  taskId: string;
  route: BlockerRoute;
  /** The blocker row, or null when the question went to an exception item. */
  blockerId: string | null;
  /** The exception item, or null when this went to a blocker or was already open. */
  itemId: string | null;
}

/** How long a HUMAN-recovery blocker waits before it reads as overdue (BL5's escalation alarm). */
const HUMAN_BLOCKER_ALARM_MS = 30 * 60 * 1_000;

/**
 * What a fact that DID change the decision was spent on, for a caller that has to report it.
 *
 * Two ways to be spent and therefore two ways to have already been: `OPENED`/`ALREADY_OPEN` came
 * back from the unit that opens a judgment session, `DELIVERED`/`ALREADY_DELIVERED` from the one
 * that hands the fact to the conversation the project already has. They are kept apart rather than
 * folded into one word because they name different things having happened — a conversation that
 * now exists, against a message on one that already did.
 */
export interface WakeSpend {
  outcome:
    | 'OPENED'
    | 'ALREADY_OPEN'
    | 'DELIVERED'
    | 'ALREADY_DELIVERED'
    | 'ALREADY_AWAKE'
    | 'REFUSED';
  refusalCode?: string;
}

/**
 * The durable half of `wake-disposition.ts`: read the criteria the fact bears on, decide, and open
 * only when the answer is yes.
 *
 * WHY THE READ COMES BEFORE THE CLAIM, AND WHY THAT IS SAFE
 * ========================================================
 * `coordinator-wake.ts` §1 forbids letting an authorization decision run before the idempotency
 * key is claimed, because a key computed after a permission branch makes the winner of a race
 * depend on a question about permission. This read is not that. It cannot change the key — the key
 * is a total function of the fact — and it cannot refuse the wake: both of its answers end in a
 * status inside 0174's partial unique index, so whichever branch a delivery takes it claims the
 * same key and loses the same races. Two concurrent deliveries that read different coverage still
 * produce exactly one terminal, because only one of them wins the INSERT.
 *
 * WHY THIS IS NOT ON THE ROUTER
 * =============================
 * `CompletionInputRouter` records facts against named consumers and deliberately opens no session
 * of its own — a claim `completion-input.spec.ts` holds it to over its source. Opening one is
 * `CoordinatorJudgmentService`'s, writing to the one this project already has is
 * `CoordinatorDeliveryService`'s, and choosing between the three terminals is this unit's, which is
 * why the router asks and does not decide.
 *
 * THE SECOND HALF OF "SPENT ON"
 * =============================
 * `chooseAction` answers the other half of the same question: not which terminal this fact is
 * worth, but which action the round it is about already settles without one. It is here rather
 * than in a unit of its own because the two answers are about one fact at one moment, and a second
 * service would be a second reader of the same rows with its own idea of when to ask them.
 * Neither method authorizes anything, and both are called only for a fact its producer's own
 * authorizer already allowed.
 *
 * AND THE HALF THAT IS NOBODY'S TO SPEND
 * ======================================
 * `raiseBlockerIfNeeded` answers the third: whether this fact is one a machine may settle at all.
 * `blocker-disposition.ts` §0 names the four deliveries it may not, and this method is where their
 * observations are read — the same rows, at the same moment, for the same fact. It runs BEFORE
 * `chooseAction` in the router, because a delivery a person has to look at is not a delivery whose
 * merge is worth computing.
 */
@Injectable()
export class WakeDispositionService {
  private readonly logger = new Logger(WakeDispositionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly judgments: CoordinatorJudgmentService,
    private readonly deliveries: CoordinatorDeliveryService,
    @Optional()
    @Inject(PROJECT_OPEN_ITEM_DELIVERY)
    private readonly openItems?: ProjectOpenItemDelivery,
  ) {}

  /**
   * Spend the one decisive terminal this fact justifies, or `null` when it justifies none.
   *
   * `null` is the caller's instruction to record the fact and stop — NOT a refusal, and not a
   * failure. The authorizer is handed straight through rather than consulted here, so a wake the
   * coordinator's switch would refuse is refused on the same terms in every branch: this unit decides what an allowed wake is spent on and never whether it is
   * allowed.
   *
   * The name is older than the second decisive answer and is kept: what the caller asks is still
   * "is this one worth acting on, and if so act on it", and WHICH action is exactly the thing this
   * unit exists to keep out of the caller. `wake-disposition.ts` §2.2 is where the two differ.
   */
  async openIfDecisive(fact: WakeFact, authorize: WakeAuthorizer): Promise<WakeSpend | null> {
    const criteria = await this.statesOf(fact);
    const decided = wakeDisposition(fact.event, criteria);
    if (decided === 'RECORD_ONLY') return null;

    if (decided === 'DELIVER_TO_COORDINATOR') {
      // ...unless a person has to answer first. What the standing conversation is sent is an
      // instruction to MERGE, in that order, and that conversation is the thing that performs
      // merges — so telling it to merge a delivery whose ruler is in dispute, whose files nobody
      // asked for, or whose branch git already refused would be routing the merge around the
      // blocker rather than stopping it. RECORD_ONLY is the existing answer for "this fact is not
      // worth waking anybody for", and it is the right one here: the fact stays in the ledger, and
      // `raiseBlockerIfNeeded` puts the question to the person on the way back through `spend`.
      //
      // A read, not a decision about permission: it takes the same branch either way, both
      // branches end in a status inside 0174's partial unique index, and nothing is WRITTEN here.
      // The blocker itself is raised only after this fact's own authorizer allowed it, which is
      // what keeps a switched-off coordinator from being handed a question it never asked.
      if (await this.blockerFor(fact)) return null;
      if (await this.coveredBySealedStaging(fact)) return null;
      const delivered = await this.deliveries.deliver(fact, authorize);
      return delivered.outcome === 'REFUSED'
        ? { outcome: 'REFUSED', refusalCode: delivered.refusalCode }
        : { outcome: delivered.outcome };
    }

    // The one thing a paused fuse refuses (`project-fuse.ts` §6.3 F-T3): a judgment session is the
    // most expensive thing an authorized fact can be spent on, and a coordinator over its budget is
    // exactly the conversation that must not be handed another. Composed in FRONT of the fact's own
    // authorizer, so the refusal leaves no judgment recorded against the fact's key — that is what
    // lets the same fact be asked again after the owner resumes. Every other terminal above is
    // reached without asking: an external fact is delivered or recorded during a pause as it would
    // be outside one.
    const judged = await this.judgments.wake(
      fact,
      refusingWhileFusePaused(authorize, () => openFuseEpisodeId(this.prisma, fact.projectId)),
    );
    return judged.outcome === 'REFUSED'
      ? { outcome: 'REFUSED', refusalCode: judged.refusalCode }
      : { outcome: judged.outcome };
  }

  /**
   * Whether a `CRITERION_UNLANDED` fact on a sealed `PLATFORM` project is already covered by
   * staging, staged work, or a live landing candidate — in which case `LANDING_WORK_READY` (or the
   * in-flight staging/candidate job) handles it, and this fact is recorded as `CONSUMED` rather
   * than delivering a redundant steer to the coordinator conversation.
   */
  private async coveredBySealedStaging(fact: WakeFact): Promise<boolean> {
    if (fact.event !== 'CRITERION_UNLANDED' || fact.subjectType !== 'CRITERION') return false;
    const [policy, codebase] = await Promise.all([
      this.prisma.projectLandingPolicy.findUnique({
        where: { projectId: fact.projectId },
        select: { confirmedAt: true },
      }),
      this.prisma.projectCodebase.findFirst({
        where: { projectId: fact.projectId, ...LIVE_BINDING_WHERE },
        select: { upstreamRef: true, integrationRef: true, deliveryMode: true },
      }),
    ]);
    if (!policy?.confirmedAt || !codebase || codebase.deliveryMode !== 'PLATFORM') return false;

    const stated = await this.prisma.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId: fact.projectId },
      select: {
        id: true,
        servingTasks: {
          select: {
            id: true,
            progress: { select: { epochStartedAt: true } },
            ...LANDING_SERVING_WORK_SELECT,
          },
        },
      },
    });
    const serving = stated
      .filter((row) => criterionSubjectId(fact.projectId, criterionKeyOf(row.id)) === fact.subjectId)
      .flatMap((row) => row.servingTasks);
    if (serving.length === 0) return false;

    const taskIds = serving.map((task) => task.id);
    const branches = landingBranchesFor(codebase);
    const [landingJobFacts, taskJobs, liveCandidates] = await Promise.all([
      readLandingJobsByTask(this.prisma, taskIds),
      this.prisma.projectIntegrationJob.findMany({
        where: { taskId: { in: taskIds }, kind: { in: ['STAGE_TASK', 'LAND_TASK'] } },
        select: {
          taskId: true,
          kind: true,
          state: true,
          sourceSha: true,
          landedSha: true,
          createdAt: true,
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.projectLandingCandidate.findMany({
        where: {
          projectId: fact.projectId,
          state: { in: [...LIVE_CANDIDATE_STATES] },
        },
        select: { sourceTaskIds: true, sourceCommits: true },
      }),
    ]);

    const unlanded = serving.filter((task) =>
      !taskHasNothingToLand({ ...task, integrationJobs: landingJobFacts.get(task.id) ?? [] })
      && taskLanding(task.mergeReceipts, branches) !== 'ON_UPSTREAM');
    if (unlanded.length === 0) return false;

    const coveredTaskIds = new Set<string>();
    const coveredShas = new Set<string>();
    for (const candidate of liveCandidates) {
      for (const id of candidate.sourceTaskIds) coveredTaskIds.add(id);
      if (Array.isArray(candidate.sourceCommits)) {
        for (const entry of candidate.sourceCommits) {
          if (!entry || typeof entry !== 'object') continue;
          const obj = entry as { taskId?: unknown; sha?: unknown };
          if (typeof obj.taskId === 'string' && obj.taskId) coveredTaskIds.add(obj.taskId);
          if (typeof obj.sha === 'string' && obj.sha) coveredShas.add(obj.sha.toLowerCase());
        }
      }
    }

    const jobsByTask = new Map<string, typeof taskJobs>();
    for (const job of taskJobs) {
      if (!job.taskId) continue;
      const list = jobsByTask.get(job.taskId) ?? [];
      list.push(job);
      jobsByTask.set(job.taskId, list);
    }

    const inFlightStates = new Set<string>(IN_FLIGHT_JOB_STATES);
    return unlanded.every((task) => {
      const thisDelivery = thisDeliverySince(task.progress?.epochStartedAt ?? null);
      const jobs = (jobsByTask.get(task.id) ?? []).filter((job) => thisDelivery(job.createdAt));
      if (jobs.some((job) => inFlightStates.has(job.state))) return true;
      const deliveredSha = task.deliveredSha?.toLowerCase() ?? null;
      if (coveredTaskIds.has(task.id) || (deliveredSha !== null && coveredShas.has(deliveredSha))) {
        return true;
      }
      if (jobs.some((job) =>
        job.kind === 'STAGE_TASK'
        && (job.state === 'LANDED' || job.state === 'ALREADY_LANDED')
        && (
          deliveredSha === null
          || job.sourceSha?.toLowerCase() === deliveredSha
          || job.landedSha?.toLowerCase() === deliveredSha
          || job.sourceSha === null
        ))) {
        return true;
      }
      return taskLanding(task.mergeReceipts, branches) === 'ON_INTEGRATION_LINE'
        && task.mergeReceipts.some((receipt) =>
          (!receipt.createdAt || thisDelivery(receipt.createdAt))
          && LANDED_RESULTS.includes(receipt.result)
          && branches.integration.includes(receipt.targetBranch));
    });
  }

  /**
   * The mechanical action this authorized fact calls for, or `null` when nothing about it is
   * mechanical.
   *
   * WHY THIS QUESTION LIVES BESIDE `openIfDecisive`
   * ===============================================
   * "What is an allowed wake spent on" is one question with two halves, and both are answered
   * here so that neither can be answered twice. `openIfDecisive` decides which terminal the fact is
   * worth — a judgment session, a message to the standing conversation, or the ledger row alone;
   * this decides what the round it is about already settles without any of them. Neither is an
   * authorization: a caller asks this only for a fact its producer's own authorizer already
   * allowed, which is what makes "the switch is off, so no action is chosen" true by construction
   * rather than by a second check of the same column.
   *
   * WHY THE OBSERVATIONS ARE READ HERE AND FOLDED THERE
   * ===================================================
   * `mechanical-disposition.ts` is a fold over three observations and cannot go and get them.
   * Getting them is this method's whole body, and it is deliberately visible: a row, a count, and
   * a check that is really run. Nothing is passed in but the fact, so no caller can hand this unit
   * the answer it is supposed to find out.
   *
   * The probe is reached only from the branch that needs it — a round that came back with a code
   * of its own and disagreed. A pass merges, and a round that did not come back is decided by
   * concurrency, so neither spends a subprocess.
   */
  async chooseAction(fact: WakeFact): Promise<MechanicalAction | null> {
    // A criterion whose finished work is off `main`. Every serving task reached DONE, and for
    // EXECUTABLE work there is exactly one way to reach it: the declared command exited the
    // declared code under the task's own row lock. That IS the round, so it is read as one rather
    // than re-derived from a session that has long since ended.
    if (fact.event === 'CRITERION_UNLANDED') {
      return (await this.servingWorkPassed(fact))
        ? mechanicalAction({ round: 'PASSED', concurrentRounds: 0, mainTip: 'UNKNOWN' })
        : null;
    }

    if (fact.event !== 'ATTEMPT_ENDED_UNSETTLED') return null;

    // The attempt's session id is this fact's subject version — `coordinator-wake.ts` §2 chose it
    // precisely because it names one attempt and cannot move — and the session's `error` is the
    // one place the round's two numbers survive the request that compared them.
    const attempt = await this.prisma.session.findUnique({
      where: { id: fact.subjectVersion },
      select: { id: true, error: true, assignedRunnerId: true },
    });
    const reported = readExecutableAcceptanceOutcome(attempt?.error);
    if (!attempt || !reported) return null;

    const round: RoundOutcome = reported.actualExitCode === NO_COMPARABLE_EXIT_CODE
      ? 'NO_COMPARABLE_RESULT'
      : 'RAN_AND_DISAGREED';

    return mechanicalAction({
      round,
      concurrentRounds: round === 'NO_COMPARABLE_RESULT'
        ? await this.roundsAlongside(attempt.id, attempt.assignedRunnerId)
        : 0,
      mainTip: round === 'RAN_AND_DISAGREED'
        ? await this.checkAtMainTip(fact.projectId, fact.subjectId)
        : 'UNKNOWN',
    });
  }

  /**
   * The state of every acceptance criterion this fact bears on, re-read after the commit.
   *
   * Which criteria a fact bears on is decided by its SUBJECT and not by its event: work names the
   * one criterion it was filed against, and a criterion fact names itself. Every other subject
   * bears on none, which §3 records and does not judge — the project-scoped fact has its own door
   * and is not delivered through this one.
   *
   * Both dimensions are read here, for every fact, and neither is taken from the fact itself. A
   * fact's `detail` is display and diagnosis (`coordinator-wake.ts` says so in as many words), so
   * a landing answer copied out of it would be this unit deciding on what was true when the fact
   * was DERIVED rather than on what is true now — and "the merge landed in between" is precisely
   * the case where those differ and where nobody should be woken. The receipts arrive on the
   * criterion's serving work, which is the same nested read `project-criterion-landing.ts` makes
   * for the person looking at the same question.
   */
  private async statesOf(fact: WakeFact): Promise<CriterionState[]> {
    if (fact.subjectType === 'TASK') {
      const [served, branches] = await Promise.all([
        this.prisma.projectAcceptanceCriterionDefinition.findFirst({
          where: { projectId: fact.projectId, servingTasks: { some: { id: fact.subjectId } } },
          select: { id: true, servingTasks: { select: SERVING_WORK } },
        }),
        readLandingBranches(this.prisma, fact.projectId),
      ]);
      if (!served) return [];
      const jobs = await readLandingJobsByTask(this.prisma, served.servingTasks.map((task) => task.id));
      return [state(
        { ...served, servingTasks: served.servingTasks.map((task) => ({
          ...task, integrationJobs: jobs.get(task.id) ?? [],
        })) },
        criterionCoverage(settlements(served.servingTasks), fact.subjectId),
        branches,
      )];
    }

    if (fact.subjectType === 'CRITERION') {
      const [stated, branches] = await Promise.all([
        this.prisma.projectAcceptanceCriterionDefinition.findMany({
          where: { projectId: fact.projectId },
          select: { id: true, servingTasks: { select: SERVING_WORK } },
        }),
        readLandingBranches(this.prisma, fact.projectId),
      ]);
      // The line's answers about these branches, beside the tasks rather than below them: 0423 made
      // `task_id` a history reference, so there is no relation for Prisma to nest.
      const jobs = await readLandingJobsByTask(
        this.prisma, stated.flatMap((row) => row.servingTasks.map((task) => task.id)),
      );
      const withJobs = (row: (typeof stated)[number]) => ({
        ...row,
        servingTasks: row.servingTasks.map((task) => ({
          ...task, integrationJobs: jobs.get(task.id) ?? [],
        })),
      });
      // Matched by re-deriving the subject rather than by parsing it: the spelling of a criterion's
      // wake subject belongs to the function that writes it, and a second parser of it here would
      // be a second definition of what a criterion is called.
      return stated
        .filter((row) => criterionSubjectId(fact.projectId, criterionKeyOf(row.id)) === fact.subjectId)
        .map((row) => state(withJobs(row), criterionCoverage(settlements(row.servingTasks)), branches));
    }

    return [];
  }

  /**
   * Whether this criterion's serving work is finished work whose finishing was a comparison.
   *
   * The fact's own predicate already says every serving task is DONE. This adds the half the fact
   * does not carry: that each of them declared a command and a code, so "the round exited what it
   * was asked to" is something that HAPPENED rather than something assumed. A criterion served by
   * work that reached DONE another way is not a round, and this unit has nothing to say about it.
   */
  private async servingWorkPassed(fact: WakeFact): Promise<boolean> {
    const stated = await this.prisma.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId: fact.projectId },
      select: {
        id: true,
        servingTasks: { select: { status: true, completionCriterion: true } },
      },
    });
    const serving = stated
      .filter((row) => criterionSubjectId(fact.projectId, criterionKeyOf(row.id)) === fact.subjectId)
      .flatMap((row) => row.servingTasks);
    return serving.length > 0
      && serving.every((task) => task.status === 'DONE' && task.completionCriterion === 'EXECUTABLE');
  }

  /**
   * How many other acceptance rounds were in flight while this one ran.
   *
   * COUNTED, NOT DECLARED
   * =====================
   * A round is a reserved shell turn: the server queues exactly one per attempt and marks it with
   * `TASK_ACCEPTANCE_CLIENT_TURN_PREFIX`, which is how the door that compares exit codes knows a
   * turn is one. So "was anything else running" is a question about rows — delivered before this
   * round ended, and either still unanswered or answered after it started — and the answer moves
   * when the world does, which is the whole reason `-1` is allowed to mean anything here.
   *
   * Bounded to the same runner on purpose. Two rounds on two machines do not contend for anything,
   * and counting them would turn a busy account into a permanent excuse for every `-1`. A session
   * with no runner cannot say what it shared a machine with, so it counts nothing.
   */
  private async roundsAlongside(
    sessionId: string,
    assignedRunnerId: string | null,
  ): Promise<number> {
    if (!assignedRunnerId) return 0;
    const round = await this.prisma.conversationTurn.findFirst({
      where: {
        sessionId,
        kind: 'shell',
        clientTurnId: { startsWith: TASK_ACCEPTANCE_CLIENT_TURN_PREFIX },
      },
      orderBy: { seq: 'desc' },
      select: { deliveredAt: true, answeredAt: true },
    });
    // Never delivered is not a round that ran, and a round with no start has no window for
    // anything to overlap. Neither is an observation of concurrency, so neither is reported as one.
    if (!round?.deliveredAt) return 0;
    const ended = round.answeredAt ?? new Date();

    return this.prisma.conversationTurn.count({
      where: {
        sessionId: { not: sessionId },
        kind: 'shell',
        clientTurnId: { startsWith: TASK_ACCEPTANCE_CLIENT_TURN_PREFIX },
        session: { assignedRunnerId },
        deliveredAt: { lte: ended },
        OR: [{ answeredAt: null }, { answeredAt: { gte: round.deliveredAt } }],
      },
    });
  }

  /**
   * Run this task's own declared check at the tip of the project's integration ref.
   *
   * The two inputs are rows: the task says what the check IS, and the project's primary codebase
   * binding says which repository and which ref the tip is OF. `project_codebase` is the row that
   * owns both — a second opinion about where a project's `main` lives is the ambiguity that
   * contract exists to remove — so a project with no binding gets no answer rather than a guess
   * about a repository nobody named.
   */
  private async checkAtMainTip(projectId: string, taskId: string): Promise<MainTipAnswer> {
    const [task, codebase] = await Promise.all([
      this.prisma.task.findUnique({
        where: { id: taskId },
        select: { acceptanceCommand: true, acceptanceExpectedExitCode: true },
      }),
      this.prisma.projectCodebase.findFirst({
        where: { projectId, slot: 'primary' },
        select: { canonicalRepoUrl: true, integrationRef: true },
      }),
    ]);
    if (!task?.acceptanceCommand || task.acceptanceExpectedExitCode == null) return 'UNKNOWN';
    if (!codebase) return 'UNKNOWN';

    return probeMainTip({
      repoUrl: codebase.canonicalRepoUrl,
      ref: codebase.integrationRef,
      command: task.acceptanceCommand,
      expectedExitCode: task.acceptanceExpectedExitCode,
    });
  }

  /**
   * Raise the one blocker this authorized fact calls for, or `null` when nothing about it does.
   *
   * WHY ONLY THIS EVENT
   * ===================
   * `CRITERION_UNLANDED` is the fact that means "the work is finished and it is not on `main`" —
   * the one moment a coordinator would otherwise merge and release the next task. That is exactly
   * the moment these four deliveries have to stop it, and stopping a fact that was never going to
   * merge anything would be raising a blocker about nothing.
   *
   * WHY THE FIRST TASK WINS
   * =======================
   * A criterion can be served by several tasks, and the fact is about all of them at once. This
   * walks them in id order and stops at the first that needs a person, because a blocker is a
   * question addressed to somebody: two of them raised in one pass would be two notifications
   * about one delivery, and the second question is not askable until the first is answered
   * anyway. The order is fixed so that two readings of the same world ask the same question.
   *
   * Which deliveries still need a person is `blockerFor`'s to say, and since 2026-10-15 it is not
   * every one with a reading: one already asked about is not asked again.
   */
  async raiseBlockerIfNeeded(fact: WakeFact): Promise<RaisedBlocker | null> {
    const stopped = await this.blockerFor(fact);
    if (!stopped) return null;
    const reason = stopped.disposition.reason;
    if (filedAsReview(reason)) {
      return {
        ...stopped.disposition,
        taskId: stopped.taskId,
        route: 'EXCEPTION_ITEM',
        blockerId: null,
        itemId: await this.fileDeliveryReview(fact.projectId, stopped, reason),
      };
    }
    return {
      ...stopped.disposition,
      taskId: stopped.taskId,
      route: 'OWNER_BLOCKER',
      blockerId: await this.raiseBlocker(fact.projectId, stopped.taskId, stopped.disposition),
      itemId: null,
    };
  }

  private async fileDeliveryReview(
    projectId: string,
    stopped: StoppedDelivery,
    reason: DeliveryReviewReason,
  ): Promise<string | null> {
    const filed = await withTransactionRetry(this.prisma, (tx) => recordDeliveryReview(tx, {
      projectId,
      taskId: stopped.taskId,
      sessionId: stopped.sessionId,
      reason,
      paths: stopped.disposition.paths,
      declaredPaths: stopped.observed.declaredPaths,
      criterionKey: stopped.criterionKey,
      argument: reason === 'CRITERION_EXEMPTION_ARGUED' ? stopped.argument : null,
    }), loggedRetry(this.logger, 'wakeDisposition.fileDeliveryReview'));
    await this.openItems?.deliverForTasks([stopped.taskId]);
    return filed?.itemId ?? null;
  }

  /** Deliver the human-owned episode to Automatic's standing coordinator after it is committed. */
  async notifyCoordinatorOfBlocker(fact: WakeFact, blocker: RaisedBlocker): Promise<void> {
    if (blocker.route !== 'OWNER_BLOCKER' || !blocker.blockerId) return;
    const task = await this.prisma.task.findUnique({
      where: { id: blocker.taskId },
      select: {
        title: true,
        criterionDefinition: { select: { ordinal: true, revision: true, text: true } },
      },
    });
    if (!task) return;
    await this.deliveries.deliverBlocker(projectBlockerRaisedFact({
      projectId: fact.projectId,
      blockerId: blocker.blockerId,
      taskId: blocker.taskId,
      detail: {
        blockerId: blocker.blockerId,
        blockerKind: blocker.kind,
        reason: blocker.reason,
        requiredAction: REQUIRED_ACTION[blocker.reason],
        taskTitle: task.title,
        criterionOrdinal: task.criterionDefinition?.ordinal ?? null,
        criterionRevision: task.criterionDefinition?.revision ?? null,
        criterionText: task.criterionDefinition?.text ?? null,
        paths: blocker.paths,
        sourceEvent: fact.event,
      },
    }));
  }

  /**
   * The same question, asked without writing anything.
   *
   * Two callers and one answer: `openIfDecisive` needs it BEFORE the fact is handed to whoever
   * would act on it, and `raiseBlockerIfNeeded` needs it after the fact was allowed, because that
   * is the only moment a blocker may be written. Asking twice costs one repeated read and buys the
   * property that matters — nothing is written on the strength of a fact nobody authorized.
   *
   * ONE QUESTION PER DELIVERY
   * =========================
   * The fact is derived again whenever the criterion's work is all DONE in a new way — a sibling
   * finishing is enough — and a delivery's reading does not change because somebody answered it.
   * Until 2026-10-15 every one of those facts asked the first delivery's question again — 106 scope
   * reviews over 76 tasks in production, one task six times, 52 after the work had merged, and owner
   * blockers re-raised to their eighth generation — while the sibling behind it was never read at
   * all. So two kinds of delivery are passed over: one whose work has landed, because what its
   * question would hold back has happened; and one whose question for this reading was answered
   * during this delivery, by whoever answered it.
   *
   * A question still open is not asked twice either — its row is the question — and it still holds
   * the criterion's merge. What it no longer does is hide a later delivery nobody has asked about:
   * that one is asked first, and the first open question is the answer only when there is none.
   */
  private async blockerFor(fact: WakeFact): Promise<StoppedDelivery | null> {
    if (fact.event !== 'CRITERION_UNLANDED') return null;

    let open: StoppedDelivery | null = null;
    for (const delivery of await this.deliveriesUnder(fact)) {
      if (delivery.landed) continue;
      const disposition = blockerDisposition(delivery.observed);
      if (!disposition) continue;
      const asked = askedAbout(delivery, disposition.reason);
      if (asked === 'ANSWERED') continue;
      if (asked === null) return { ...delivery, disposition };
      open ??= { ...delivery, disposition };
    }
    return open;
  }

  /**
   * The work serving this criterion, each with the five observations the fold is a function of,
   * and what has already become of its delivery: whether it landed, and what it was already asked.
   *
   * One query for the work. The nested selects carry the receipts and the delivering session with
   * the task, because the alternative is a query per task and the criterion this fact is about can
   * be served by several. Nothing here decides anything: `blocker-disposition.ts` §2 says which row
   * each observation is, and this is that reading, spelled once.
   *
   * "This delivery" is what the task delivered since it was last sent back: 0271's lifecycle epoch,
   * which a trigger starts whenever a task leaves DONE for OPEN or IN_PROGRESS, whoever reopened it.
   * A landing, a refused merge or an answer from before then belonged to the delivery it was sent
   * back from, and the one it made since is read as new. A task never sent back has no epoch row,
   * and everything it was ever asked, ever landed or was ever refused is this delivery's.
   */
  private async deliveriesUnder(fact: WakeFact): Promise<ObservedDelivery[]> {
    const stated = await this.prisma.projectAcceptanceCriterionDefinition.findMany({
      where: { projectId: fact.projectId },
      select: {
        id: true,
        revision: true,
        servingTasks: {
          orderBy: { id: 'asc' },
          select: {
            id: true,
            title: true,
            description: true,
            acceptanceCriteria: true,
            completionCriterionOverrideReason: true,
            criterionRevision: true,
            mergeReceipts: {
              orderBy: { createdAt: 'desc' },
              select: { result: true, targetBranch: true, conflicts: true, createdAt: true },
            },
            // The attempt that produced the branch. Its snapshot is what the runner computed
            // against this session's own base, so a task that ran twice is described by its
            // latest delivery and not by a diff of a tree nobody has any more — and its own branch's
            // tip and base, which say whether that snapshot can describe commits of its own at all.
            sessions: {
              where: { startsTaskWork: true, deletedAt: null },
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: { id: true, changedFiles: true, branchSha: true, baseSha: true },
            },
            progress: { select: { epochStartedAt: true } },
          },
        },
      },
    });

    const serving = stated
      .filter((row) => criterionSubjectId(fact.projectId, criterionKeyOf(row.id)) === fact.subjectId)
      .flatMap((row) => row.servingTasks.map((task) => ({ row, task })));
    const [branches, asked, nothingOfItsOwn] = await Promise.all([
      readLandingBranches(this.prisma, fact.projectId),
      this.questionsAbout(fact.projectId, serving.map(({ task }) => task.id)),
      this.deliveredNothingOfItsOwn(serving.map(({ task }) => task.id)),
    ]);

    return serving.map(({ row, task }) => {
      const thisDelivery = thisDeliverySince(task.progress?.epochStartedAt ?? null);
      return {
        taskId: task.id,
        sessionId: task.sessions[0]?.id ?? null,
        criterionKey: criterionKeyOf(row.id),
        argument: task.completionCriterionOverrideReason?.trim() || null,
        // The landing test `resolveLandedBlockers` ends a question by, on this delivery's receipts.
        landed: task.mergeReceipts.some((receipt) => thisDelivery(receipt.createdAt)
          && receiptIsLandingEvidence(receipt, branches)),
        // An open question whenever it was put, since its row is still the question; an answered
        // one only if it was answered about this delivery.
        questions: (asked.get(task.id) ?? [])
          .filter((question) => question.open || thisDelivery(question.raisedAt)),
        observed: {
          // Written prose only: the record the criterion-change door keeps in the same column says
          // the criterion moved, not that one does not apply (`blocker-disposition.ts` §2).
          criterionExemptionArgued: (task.completionCriterionOverrideReason ?? '').trim() !== ''
            && readTaskCriterionChange(task.completionCriterionOverrideReason) === null,
          // A snapshot that disagrees with the criterion it names. A task filed against no
          // criterion has no snapshot to disagree, and says nothing about the standard moving.
          statedCriterionMoved:
            task.criterionRevision != null && task.criterionRevision !== row.revision,
          changedPaths: ownChangedPaths(task.sessions[0], nothingOfItsOwn.has(task.id)),
          declaredPaths: declaredPaths(task),
          // The branch test is the landing fold's own, asked without its result: a conflict on
          // some other branch is a conflict about somewhere else, exactly as a merge into one is.
          // And only this delivery's, like the landing: a merge git refused before the task was
          // sent back refused the delivery it was sent back from, not one nobody has tried to merge.
          conflictedPaths: task.mergeReceipts.find((receipt) => receipt.result === 'CONFLICT'
            && thisDelivery(receipt.createdAt)
            && receiptIsLandingEvidence({ result: 'MERGED', targetBranch: receipt.targetBranch }, branches),
          )?.conflicts ?? [],
        },
      };
    });
  }

  /**
   * The tasks among these that delivered nothing of their own (§12.15 P-M1, `deliveredNothingOfItsOwn`):
   * their delivery changed no file anybody could find outside a declaration, so no scope question is
   * asked about them. One statement for all of them, in the spelling every set reader uses.
   */
  private async deliveredNothingOfItsOwn(taskIds: readonly string[]): Promise<Set<string>> {
    if (taskIds.length === 0) return new Set();
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT t."id" FROM "task" t
       WHERE t."id" = ANY(${[...taskIds]}::uuid[])
         AND ${Prisma.raw(deliveredNothingOfItsOwnSql('t'))}`);
    return new Set(rows.map((row) => row.id));
  }

  /**
   * Every question already put about these tasks, by task, in both places one is put: the
   * coordinator's delivery review, and the owner's blocker — which is also where the three readings
   * that are reviews now were put before they were. Chosen by the keys their two writers use, never
   * by `kind` or `detail`, for the reason `resolveLandedBlockers` gives.
   */
  private async questionsAbout(
    projectId: string,
    taskIds: readonly string[],
  ): Promise<Map<string, PutQuestion[]>> {
    const asked = new Map<string, PutQuestion[]>();
    if (taskIds.length === 0) return asked;
    const [reviews, blockers] = await Promise.all([
      this.prisma.projectOpenItem.findMany({
        where: { projectId, kind: DELIVERY_REVIEW_KIND, taskId: { in: [...taskIds] } },
        select: { taskId: true, dedupeKey: true, state: true, createdAt: true },
      }),
      this.prisma.projectBlocker.findMany({
        where: {
          projectId,
          subjectType: 'TASK',
          dedupeKey: {
            in: taskIds.flatMap((taskId) =>
              BLOCKER_REASONS.map((reason) => dispositionKey(reason, taskId))),
          },
        },
        select: { subjectId: true, dedupeKey: true, resolvedAt: true, firstSeenAt: true },
      }),
    ]);
    const put = (taskId: string, question: PutQuestion) =>
      asked.set(taskId, [...(asked.get(taskId) ?? []), question]);
    for (const review of reviews) {
      if (!review.taskId) continue;
      put(review.taskId, {
        key: review.dedupeKey, open: review.state === 'OPEN', raisedAt: review.createdAt,
      });
    }
    for (const blocker of blockers) {
      put(blocker.subjectId, {
        key: blocker.dedupeKey, open: blocker.resolvedAt === null, raisedAt: blocker.firstSeenAt,
      });
    }
    return asked;
  }

  /**
   * Put the question on the project's needs-human surface, once per episode.
   *
   * The shape is the one the missing-judgment-path signal already uses, for the same reasons:
   * USER owns it, only a HUMAN clears it, and the partial unique index over open rows is what
   * makes a redelivery of the same condition find the question already asked instead of asking it
   * again. `lifecycleGeneration` advances only when a resolved episode genuinely comes back.
   *
   * Nothing else is written. This method does not touch the task, its status, the wake row or any
   * merge: what it produces is a question, and the answer is somebody else's.
   */
  private async raiseBlocker(
    projectId: string,
    taskId: string,
    disposition: BlockerDisposition,
  ): Promise<string | null> {
    const dedupeKey = dispositionKey(disposition.reason, taskId);
    const detail = {
      reason: disposition.reason,
      source: 'CRITERION_UNLANDED',
      taskId,
      paths: disposition.paths,
    };
    const conditionVersion = createHash('sha256').update(JSON.stringify(detail)).digest('hex');

    return withTransactionRetry(this.prisma, async (tx) => {
      // The project row is the only thing this write has to be serialised against — a second
      // delivery of the same fact — and it is taken before the blocker rows below it.
      await tx.$queryRaw(Prisma.sql`
        SELECT "id" FROM "project" WHERE "id" = ${projectId}::uuid FOR NO KEY UPDATE
      `);
      const now = new Date();
      const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        INSERT INTO "project_blocker" (
          "id", "project_id", "kind", "owner", "recovery", "severity", "required_action",
          "next_check_at", "subject_type", "subject_id", "detail", "dedupe_key",
          "lifecycle_generation", "condition_version", "first_seen_at", "last_seen_at",
          "updated_at"
        )
        SELECT ${randomUUID()}::uuid, ${projectId}::uuid, ${disposition.kind},
               'USER'::"project_blocker_owner", 'HUMAN'::"project_blocker_recovery",
               'CRITICAL'::"project_blocker_severity", ${REQUIRED_ACTION[disposition.reason]},
               ${new Date(now.getTime() + HUMAN_BLOCKER_ALARM_MS)}, 'TASK', ${taskId},
               ${JSON.stringify(detail)}::jsonb, ${dedupeKey},
               coalesce(max(blocker."lifecycle_generation"), 0) + 1,
               ${conditionVersion}, ${now}, ${now}, ${now}
          FROM "project_blocker" blocker
         WHERE blocker."project_id" = ${projectId}::uuid
           AND blocker."dedupe_key" = ${dedupeKey}
        ON CONFLICT ("project_id", "dedupe_key") WHERE "resolved_at" IS NULL DO NOTHING
        RETURNING "id"
      `);
      if (rows[0]?.id) return rows[0].id;
      const existing = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT blocker."id"
          FROM "project_blocker" blocker
         WHERE blocker."project_id" = ${projectId}::uuid
           AND blocker."dedupe_key" = ${dedupeKey}
           AND blocker."resolved_at" IS NULL
         LIMIT 1
      `);
      return existing[0]?.id ?? null;
    }, loggedRetry(this.logger, 'wakeDisposition.raiseBlocker'));
  }

  /**
   * Resolve the blockers `raiseBlocker` opened whose work has since landed.
   *
   * Three of the four reasons are questions about whether a delivery may be merged: an argued
   * exemption, a moved standard, files nobody asked for. Once a receipt puts the work on the branch
   * it lands on, the merge they were holding back has happened and they no longer block anything.
   * A branch git refused is not among them: that ends when a person has untangled the tree.
   *
   * The delivery reviews that end the same way are `LANDED_REVIEW_REASONS`: a refused branch once
   * somebody merged it after all, and an argued exemption, which holds back the merge exactly as its
   * blocker did. Files outside the declaration stay open: a merge decides nothing about them.
   *
   * "Landed" is `receiptIsLandingEvidence`, the definition every other reader of landing uses, so
   * this follows it when that definition changes. Rows are chosen by the key `raiseBlocker` writes —
   * never by `kind`, which the missing-judgment-path signal shares, and never by `detail`, which is
   * display only. Each is a compare-and-set on the row still being open, so a redelivery, a second
   * receipt or an owner resolving it first writes nothing twice.
   *
   * Only a landing of this delivery counts, by the boundary `deliveriesUnder` draws: a receipt from
   * before the task was last sent back landed the delivery it was sent back from, and an open
   * question is about the one made since — the one `blockerFor` asks about. Until 2026-10-16 the old
   * receipt closed that question in the very request that put it. A task never sent back has no
   * boundary, and any of its landings counts, as before.
   */
  async resolveLandedBlockers(projectIds: ReadonlyArray<string | null | undefined>): Promise<number> {
    const ids = [...new Set(projectIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return 0;
    const [open, reviews] = await Promise.all([
      this.prisma.projectBlocker.findMany({
        where: {
          projectId: { in: ids },
          resolvedAt: null,
          subjectType: 'TASK',
          OR: LANDED_WORK_REASONS.map((reason) => ({ dedupeKey: { startsWith: dispositionKey(reason) } })),
        },
        select: { id: true, projectId: true, subjectId: true },
      }),
      this.prisma.projectOpenItem.findMany({
        where: {
          projectId: { in: ids },
          kind: DELIVERY_REVIEW_KIND,
          state: 'OPEN',
          OR: LANDED_REVIEW_REASONS.map((reason) => ({ dedupeKey: { startsWith: deliveryReviewKey(reason, '') } })),
          taskId: { not: null },
        },
        select: { id: true, projectId: true, taskId: true },
      }),
    ]);
    if (open.length === 0 && reviews.length === 0) return 0;
    const taskIds = [...new Set([
      ...open.map((blocker) => blocker.subjectId),
      ...reviews.map((review) => review.taskId!).filter(Boolean),
    ])];
    const [receipts, epochs] = await Promise.all([
      this.prisma.sessionMergeReceipt.findMany({
        where: { taskId: { in: taskIds } },
        orderBy: { createdAt: 'asc' },
        select: { taskId: true, result: true, targetBranch: true, createdAt: true },
      }),
      this.prisma.taskProgress.findMany({
        where: { taskId: { in: taskIds } },
        select: { taskId: true, epochStartedAt: true },
      }),
    ]);
    const codebases = await this.prisma.projectCodebase.findMany({
      where: { projectId: { in: ids }, ...LIVE_BINDING_WHERE },
      select: { projectId: true, upstreamRef: true, integrationRef: true },
    });

    const landingOf = (projectId: string, taskId: string) => {
      const branches = landingBranchesFor(
        codebases.find((codebase) => codebase.projectId === projectId) ?? null,
      );
      const thisDelivery = thisDeliverySince(
        epochs.find((epoch) => epoch.taskId === taskId)?.epochStartedAt ?? null,
      );
      return receipts.find((receipt) => receipt.taskId === taskId
        && thisDelivery(receipt.createdAt)
        && receiptIsLandingEvidence(receipt, branches));
    };

    let resolved = 0;
    for (const blocker of open) {
      const landed = landingOf(blocker.projectId, blocker.subjectId);
      if (!landed) continue;
      const now = new Date();
      const { count } = await this.prisma.projectBlocker.updateMany({
        where: { id: blocker.id, resolvedAt: null },
        data: {
          resolvedAt: now,
          resolvedBy: 'AUTO',
          resolutionNote: `the work landed on ${landed.targetBranch}`,
          updatedAt: now,
        },
      });
      resolved += count;
    }
    for (const review of reviews) {
      if (!review.taskId) continue;
      const landed = landingOf(review.projectId, review.taskId);
      if (!landed) continue;
      const { count } = await this.prisma.projectOpenItem.updateMany({
        where: { id: review.id, state: 'OPEN' },
        data: {
          state: 'RESOLVED',
          resolution: 'LANDED',
          resolvedAt: new Date(),
          resolvedBy: 'PLATFORM',
          resolutionNote: `the work landed on ${landed.targetBranch}`,
        },
      });
      resolved += count;
    }
    return resolved;
  }
}

interface ObservedDelivery {
  taskId: string;
  sessionId: string | null;
  criterionKey: string;
  /** The override reason as written, for the review that shows it; the fold reads only `observed`. */
  argument: string | null;
  /** Whether a receipt from this delivery puts its work on a branch it lands on. */
  landed: boolean;
  /** The questions already put about it: every one still open, and those answered during it. */
  questions: readonly PutQuestion[];
  observed: DeliveryObservations;
}

/** One question already put about a task's delivery, under the key its writer gave it. */
interface PutQuestion {
  key: string;
  open: boolean;
  raisedAt: Date;
}

interface StoppedDelivery extends ObservedDelivery {
  disposition: BlockerDisposition;
}

function isDeliveryReviewReason(reason: BlockerDisposition['reason']): reason is DeliveryReviewReason {
  return reason === 'CRITERION_EXEMPTION_ARGUED' || reason === 'OUTSIDE_DECLARED_SCOPE'
    || reason === 'MERGE_REFUSED_BY_GIT';
}

/** Whether a reading is put to the coordinator as a delivery review today, not as a blocker. */
function filedAsReview(reason: BlockerReason): reason is DeliveryReviewReason {
  return blockerRoute(reason) === 'EXCEPTION_ITEM' && isDeliveryReviewReason(reason);
}

/**
 * Where the question a reading raises stands for one delivery: `OPEN` while the row it is filed as
 * today is open, `ANSWERED` once one put during this delivery was closed, `null` while nobody has.
 *
 * Open is read on today's route only, so that a delivery held by an open question writes nothing
 * new when it is filed again. An answer counts under either key: a reading that is a review now was
 * a blocker before, and the owner's ruling on that blocker answered the same question.
 */
function askedAbout(delivery: ObservedDelivery, reason: BlockerReason): 'OPEN' | 'ANSWERED' | null {
  const blocker = dispositionKey(reason, delivery.taskId);
  const review = isDeliveryReviewReason(reason) ? deliveryReviewKey(reason, delivery.taskId) : null;
  const filed = filedAsReview(reason) ? review : blocker;
  if (delivery.questions.some((question) => question.open && question.key === filed)) return 'OPEN';
  return delivery.questions.some((question) => !question.open
    && (question.key === blocker || question.key === review)) ? 'ANSWERED' : null;
}

/**
 * Whether a moment belongs to a task's current delivery: what it delivered since it was last sent
 * back, 0271's lifecycle epoch (`deliveriesUnder` says why). A task never sent back has no epoch
 * start, and everything it ever did is this delivery's.
 */
function thisDeliverySince(epochStartedAt: Date | null): (at: Date) => boolean {
  return (at) => epochStartedAt === null || at >= epochStartedAt;
}

/** The reasons whose blocker a landing ends — see `resolveLandedBlockers`. */
const LANDED_WORK_REASONS: ReadonlyArray<BlockerDisposition['reason']> = [
  'CRITERION_EXEMPTION_ARGUED',
  'ACCEPTANCE_STANDARD_MOVED',
  'OUTSIDE_DECLARED_SCOPE',
];

/** The reasons whose delivery review a landing ends — see `resolveLandedBlockers`. */
const LANDED_REVIEW_REASONS: ReadonlyArray<DeliveryReviewReason> = [
  'CRITERION_EXEMPTION_ARGUED',
  'MERGE_REFUSED_BY_GIT',
];

/** The open-episode key a reason's blocker is raised under for one task, or the prefix of all of them. */
function dispositionKey(reason: BlockerDisposition['reason'], taskId = ''): string {
  return `${BLOCKER_KIND_FOR[reason]}:${reason}:${taskId}`;
}

/** One executable sentence per reason, addressed to the person the blocker hands the delivery to. */
export const REQUIRED_ACTION: Readonly<Record<BlockerDisposition['reason'], string>> = {
  CRITERION_EXEMPTION_ARGUED:
    'This task keeps the completion criterion it declared although Orbit questioned it, and whoever filed it wrote '
    + 'down why. Read that reason against the acceptance criterion it serves and rule on whether it holds before it '
    + 'merges.',
  ACCEPTANCE_STANDARD_MOVED:
    'The acceptance criterion this work declared was changed after it started. Confirm whether it passes under '
    + 'today’s wording. Rewording a criterion is the account owner’s decision: a session files the edit with '
    + 'project_update, and they answer it on a card.',
  OUTSIDE_DECLARED_SCOPE:
    'This delivery changed files its own declaration never mentioned. Look at the changes detail.paths lists, '
    + 'and decide whether to accept it, send it back or have it split up; do not merge before you have decided.',
  MERGE_REFUSED_BY_GIT:
    'git refused this merge. Resolve the conflicting files detail.paths lists by hand, then merge it again; '
    + 'retrying will not help.',
};

/**
 * The paths in a session's reported worktree snapshot.
 *
 * The column is JSON because that is what the runner sends, and this reads it defensively for the
 * same reason every reader of it does: a session that never ran has none, an older runner may omit
 * the field, and neither is a delivery that changed nothing outside its scope — it is a delivery
 * about which nothing can be said.
 */
/**
 * The files a delivery changed of its own, for the scope question (`blocker-disposition.ts`): none for a
 * task that delivered nothing of its own (§12.15 P-M1), and none for a session whose own branch never
 * moved past its base (`branch_sha` = `base_sha`, both reported) — the runner computes `changed_files`
 * as `git diff <base>..HEAD` wherever HEAD is, so a run that checked out another commit and committed
 * nothing reports that commit's whole diff, which is nobody's delivery (2026-11-20: nine scope reviews
 * about 59 files a verification run had only checked out). Otherwise the runner's list, as before.
 */
function ownChangedPaths(
  session: { changedFiles: unknown; branchSha: string | null; baseSha: string | null } | undefined,
  nothingOfItsOwn: boolean,
): string[] {
  if (nothingOfItsOwn || !session) return [];
  if (typeof session.branchSha === 'string' && typeof session.baseSha === 'string'
    && session.branchSha === session.baseSha) {
    return [];
  }
  return changedPathsOf(session.changedFiles);
}

function changedPathsOf(reported: unknown): string[] {
  if (!Array.isArray(reported)) return [];
  return reported
    .map((file) => (file && typeof file === 'object' ? (file as { path?: unknown }).path : null))
    .filter((path): path is string => typeof path === 'string' && path.length > 0);
}

/** What one criterion's serving work has to carry for both halves of the rule to be answerable. */
const SERVING_WORK = {
  id: true,
  // Everything the landing fold reads, from the module that decides what "landed" means: the
  // task's status and work sessions, the merges recorded against the task, and the answers the line gave about its
  // branches. Spread rather than spelled, so this lane cannot come to read a fact the fold no
  // longer reads — a wake raised for a criterion the fold calls LANDED is a person woken for
  // nothing.
  ...LANDING_SERVING_WORK_SELECT,
} as const;

function settlements(tasks: ReadonlyArray<{ id: string; status: string }>) {
  return tasks.map((task) => ({ taskId: task.id, status: task.status }));
}

/**
 * One criterion's row, folded into the pair the rule reads.
 *
 * The landing half goes through `criterionLanding` — one row at a time, because that is the unit
 * this fact is decided in — rather than through a receipt test written here. The fold is where
 * "landed" is defined, and calling it is how this unit stays a reader of that definition instead
 * of becoming a second author of it.
 */
function state(
  criterion: CriterionWithLandingFacts,
  coverage: CriterionState['coverage'],
  branches: LandingBranches,
) {
  return { coverage, landing: criterionLanding([criterion], branches)[0]!.landing };
}
