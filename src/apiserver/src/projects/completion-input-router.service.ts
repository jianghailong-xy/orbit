import { Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';

import type { CoordinatorWakeEvent, WakeFact } from './coordinator-wake';
import {
  CoordinatorWakeService,
  type WakeAuthorizer,
} from './coordinator-wake.service';
import type { CompletionInputConsumer } from './completion-input';
import { CompletionEvidenceProducer } from './completion-evidence.producer';
import type { CoordinatorDeliveryOutcome } from './coordinator-delivery.service';
import {
  CRITERION_READY_CONSUMER,
  CriterionReadyProducer,
  type CriterionReadyDelivery,
} from './criterion-ready.producer';
import {
  CRITERION_UNLANDED_CONSUMER,
  CriterionUnlandedProducer,
  type CriterionUnlandedDelivery,
} from './criterion-unlanded.producer';
import {
  DependentReadyProducer,
  type DependentReadyDelivery,
} from './dependent-ready.producer';
import type { MechanicalAction } from './mechanical-disposition';
import {
  ProjectSettledUnmergedProducer,
  type SettledUnmergedDelivery,
} from './project-settled-unmerged.producer';
import {
  ProjectTasksSettledProducer,
  type SettledProjectDelivery,
} from './project-tasks-settled.producer';
import {
  type DispatchRefusalDelivery,
  TaskDispatchRefusalProducer,
} from './task-dispatch-refusal.producer';
import {
  TASK_EXCEPTION_CONSUMER,
  TaskExceptionInputProducer,
} from './task-exception-input.producer';
import { ProjectMergedProducer } from './project-merged.producer';
import {
  LandingWorkReadyProducer,
  type LandingWorkReadyDelivery,
} from './landing-work-ready.producer';
import { TaskRunStoppedProducer, type RunStop } from './task-run-stopped.producer';
import { WakeDispositionService, type WakeSpend } from './wake-disposition.service';

export const COMPLETION_INPUT_DELIVERY_FAILED = 'COMPLETION_INPUT_DELIVERY_FAILED';

/**
 * One spent fact: where it ended, and either the action it settles or the blocker it raised.
 *
 * Both ride beside the outcome rather than replacing it, because they answer different questions —
 * "is this fact recorded", "what does the round it is about call for", "does somebody have to look
 * at it first" — and a caller that only wants the first must not have to know the others exist.
 *
 * Never both at once, and `spend` is where that is enforced rather than here: a delivery a person
 * has to decide about is not a delivery whose merge anybody may compute.
 */
export type SpentFact = (CompletionInputRouteOutcome | WakeSpend) & {
  action?: MechanicalAction;
  blockerKind?: string;
  review?: { reason: string; itemId: string | null };
};

export type CompletionInputRouteOutcome =
  | { outcome: 'CONSUMED'; wakeId: string; idempotencyKey: string; consumer: CompletionInputConsumer }
  | { outcome: 'ALREADY_AWAKE'; idempotencyKey: string }
  | { outcome: 'REFUSED'; wakeId: string; idempotencyKey: string; refusalCode: string };

/**
 * `route`'s default: a committed input may wake its coordinator.
 *
 * Right for the one fact that eats it — an evidence revision an agent chose to submit, when it is
 * only RECORDED (`routeCompletionEvidence`): nothing is delivered, so there is no switch to obey.
 * Wrong for every fact DERIVED from the project's rows, and for an evidence revision that is
 * delivered: those answer to the project's coordinator switch and are recorded in its convergence
 * ledger, which is why `routeTaskExceptions`, `routeReadyCriteria` and `routeUnlandedCriteria`
 * below, and `CompletionEvidenceProducer`, all pass their producer's authorizer rather than letting
 * this stand in for one.
 */
const ALLOW_COMMITTED_INPUT: WakeAuthorizer = async () => ({ allowed: true });

/**
 * Delivers one committed completion-input fact to one named consumer.
 *
 * The wake row is claimed before authorization, and a refusal or failed delivery releases its
 * partial-unique key. A successful consumer CASes the row to CONSUMED. There is no retry clock:
 * the producer retries only when the same committed fact is delivered again.
 */
@Injectable()
export class CompletionInputRouter {
  private readonly logger = new Logger(CompletionInputRouter.name);

  constructor(
    private readonly wakes: CoordinatorWakeService,
    private readonly settled: ProjectTasksSettledProducer,
    private readonly exceptions: TaskExceptionInputProducer,
    private readonly criteria: CriterionReadyProducer,
    private readonly disposition: WakeDispositionService,
    private readonly unlanded: CriterionUnlandedProducer,
    /**
     * The sixth door's producer. Optional only for the fixtures that build this router by hand
     * with the six arguments before it; CoordinatorJudgmentModule provides it, so production
     * always has it.
     */
    private readonly refusals?: TaskDispatchRefusalProducer,
    /**
     * The seventh door's producer, `DEPENDENT_READY`'s. `@Optional()` and last, for the reason
     * `MergeReceiptService` gives about its own router: the fixtures that build this class by hand
     * are about the doors before it, and for them this one delivers nothing rather than being a
     * constructor argument every one of them has to be taught about. The module provides it.
     */
    @Optional() private readonly dependents?: DependentReadyProducer,
    /**
     * The eighth door's producer, and optional for the same reason: the fixtures that construct
     * this router by hand pass the six before it. CoordinatorJudgmentModule provides it.
     */
    private readonly unmerged?: ProjectSettledUnmergedProducer,
    /**
     * What the evidence door delivers through in an Automatic project. `@Optional()` and last, for
     * the reason the seventh gives: a router built by hand without it records every revision, which
     * is what the evidence door did for every project before it. The module provides it.
     */
    @Optional() private readonly evidence?: CompletionEvidenceProducer,
    /**
     * The ninth door's producer. `@Optional()` and last, for the reason the seventh gives: for a
     * router built by hand without it, a run that stops tells nobody, as it always did.
     */
    @Optional() private readonly stoppedRuns?: TaskRunStoppedProducer,
    /**
     * Finds the service that offers a project branch's tip to its owner (M-F1), asked again after a
     * finish that decided a deferred landing (§12.15 P-M1). Found at the call and imported there, as
     * the session end's `routeSettledFacts` finds this router: a value import of that service's file
     * closes a ring back to this one (through `MergeReceiptService` and `ProjectFuseService`), and
     * ProjectsModule, which provides it, imports this module. `@Optional()` and last, for the reason
     * the seventh gives: a router built by hand without it logs an error naming the projects it
     * could not ask about (`considerPromotionAfterSettledWork`).
     */
    @Optional() private readonly moduleRef?: ModuleRef,
    /**
     * The tenth door's producer, `PROJECT_MERGED_INTO_UPSTREAM`'s. `@Optional()` and last, for the
     * reason the seventh gives: for a router built by hand without it, a merge tells nobody, as it
     * did before. The module provides it.
     */
    @Optional() private readonly merges?: ProjectMergedProducer,
    /**
     * Agent-First Landing §5.1 (`LANDING_WORK_READY`): wakes the standing Coordinator when staged
     * code tasks have settled with unlanded commits and no covering live `ProjectLandingCandidate`.
     */
    @Optional() private readonly landingWorkReady?: LandingWorkReadyProducer,
  ) {}

  /**
   * Spend one derived fact: record it always, reach a coordinator only when it changes what that
   * coordinator would decide, and say what the round it is about already settles.
   *
   * The order is the whole claim. `openIfDecisive` answers first and `null` means "record it" —
   * so a fact that changes nothing still reaches the ledger through `route` below and still ends
   * CONSUMED against its named consumer. Which of the decisive terminals a fact gets — a judgment
   * session opened for it, or a message to the conversation the project already has — is that
   * unit's question too, and this door does not learn the answer beyond reporting it. No branch is
   * a refusal: an unauthorized wake is refused inside whichever one it took, by the producer's own
   * authorizer, which is handed to all of them unchanged.
   *
   * The action comes LAST and only for a fact that was allowed. A refusal — the coordinator's
   * switch, a deleted project, no conversation to deliver to — means nobody may act on this fact
   * at all, and choosing an action anyway would compute a
   * decision the refusal exists to prevent (and, for the reds, spend a real check finding out). So
   * `REFUSED` and `ALREADY_AWAKE` carry no action: the first was not permitted, and the second
   * belongs to whoever won the key.
   *
   * And a blocker comes before the action, which is the whole of how the two tables stay apart. A
   * delivery whose ruler is in dispute, whose files nobody asked for, or whose branch will not
   * merge is a delivery somebody has to look at; computing what it would otherwise settle would be
   * offering an answer to a question this fact just established nobody may answer. So a fact that
   * raised a blocker returns with no action at all, and nothing downstream can find one on it.
   */
  private async spend(
    fact: WakeFact,
    consumer: CompletionInputConsumer,
    authorize: WakeAuthorizer,
  ): Promise<SpentFact> {
    const opened = await this.disposition.openIfDecisive(fact, authorize);
    const outcome = opened ?? await this.route(
      fact,
      consumer,
      // No side effect beyond the ledger row, so `route`'s own no-op delivery is taken. The
      // argument is named rather than dropped because the one after it may not be defaulted.
      undefined,
      authorize,
    );
    if (outcome.outcome === 'REFUSED' || outcome.outcome === 'ALREADY_AWAKE') return outcome;
    const blocker = await this.disposition.raiseBlockerIfNeeded(fact);
    if (blocker) {
      if (blocker.route === 'EXCEPTION_ITEM') {
        return { ...outcome, review: { reason: blocker.reason, itemId: blocker.itemId } };
      }
      // The blocker row is the durable human handoff. Automatic also gets a separate wake keyed
      // to that episode, so the coordinator can explain it and use its existing owner-approval
      // door instead of treating the landing fact as an ordinary merge instruction.
      await this.disposition.notifyCoordinatorOfBlocker(fact, blocker);
      return { ...outcome, blockerKind: blocker.kind };
    }
    const action = await this.disposition.chooseAction(fact);
    return action ? { ...outcome, action } : outcome;
  }

  async route(
    fact: WakeFact,
    consumer: CompletionInputConsumer,
    deliver: () => void | Promise<void> = async () => undefined,
    authorize: WakeAuthorizer = ALLOW_COMMITTED_INPUT,
  ): Promise<CompletionInputRouteOutcome> {
    const claimed = await this.wakes.claim(fact, authorize);
    if (claimed.outcome !== 'WOKEN') return claimed;

    try {
      await deliver();
      const consumed = await this.wakes.consume(claimed.wakeId, consumer);
      if (!consumed) {
        throw new Error(`completion input wake ${claimed.wakeId} lost its CLAIMED state`);
      }
      return { ...claimed, outcome: 'CONSUMED', consumer };
    } catch (error) {
      await this.wakes.release(claimed.wakeId, COMPLETION_INPUT_DELIVERY_FAILED);
      throw error;
    }
  }

  /**
   * The evidence ledger's own door: one committed completion-evidence revision — delivered to the
   * standing coordinator conversation to DECIDE when that conversation can decide it, and otherwise
   * recorded against its named consumer and said to nobody.
   *
   * WHY THE CONSUMER IS STILL `JUDGMENT_REQUEST_DERIVER`
   * ===================================================
   * Unchanged, and deliberately: `completion-input.ts` says the label is what these rows have
   * always said and what the CHECK still accepts, and how a question reaches a person is not a
   * reason to rewrite the vocabulary of rows already written.
   *
   * WHY A REVISION NO COORDINATOR CAN DECIDE IS TOLD TO NOBODY
   * ==========================================================
   * Until 2026-09-10 this door also put every revision on the conversation coordinating the
   * project, as a turn telling the model to ask the account owner through `AskUserQuestion` and
   * record the answer. Only the owner's answer settled the question, so that turn could do nothing
   * but relay it, and the relay was the slow part: measured that day, a median of 161s from
   * submission to card and 15s from a click to the decision it stood for, and a card that died
   * with its turn. The question is drawn straight from the read that derives it from the rows —
   * `readPendingEvidenceJudgments`, behind `GET /api/tasks/evidence-decisions/pending` — and
   * answered at `POST /tasks/:taskId/evidence/decision`, the same decision door the runner's tool
   * reaches. That is still the whole story for a revision no coordinator conversation can decide:
   * it is the owner's card, and no conversation is sent a turn to relay it.
   *
   * WHY AN AUTOMATIC PROJECT'S COORDINATOR IS TOLD, AND TOLD TO DECIDE (2026-09-29)
   * ==============================================================================
   * The premise of 09-10 — only the owner can answer — is not the product's rule: concluding a
   * verdict from evidence is COORDINATOR_BOUNDED in `coordinator-authority.ts`, and from 09-14 to
   * 09-29 the owner pressed 96 of the 100 evidence cards in Automatic projects. So
   * `CompletionEvidenceProducer` queues the revision on the standing conversation — in every project,
   * since every project is Automatic (2026-12-04) — for the coordinator itself to decide with `task_evidence_decide` — not to relay — and the owner's
   * read holds that revision back while the coordinator holds it (`coordinatorHolds`, no deadline).
   * A revision it cannot deliver (a fuse, no conversation or an ended one) or one that
   * conversation cannot decide is the owner's card at once, exactly as before;
   * `automatic-evidence-to-coordinator.pg.spec.ts` holds both halves. One recorded here is handed to
   * the project's coordinator conversation later, once that conversation can decide it
   * (`coordinator-evidence-queue.ts`, A REVISION ONLY RECORDED).
   */
  async routeCompletionEvidence(
    fact: WakeFact,
  ): Promise<CompletionInputRouteOutcome | CoordinatorDeliveryOutcome> {
    const delivered = await this.evidence?.deliver(fact);
    return delivered ?? this.route(fact, 'JUDGMENT_REQUEST_DERIVER');
  }

  /** Retry finished-looking notifications after recovery and on the leader's tick. */
  async deliverLooksFinishedOwedTo(sessionId?: string): Promise<void> {
    await this.settled.deliverOwedTo(sessionId);
  }

  /**
   * The second door: the projects whose task set one committed task write may have closed.
   *
   * `route` above ends a fact CONSUMED against a NAMED durable consumer. A fact that has to be
   * JUDGED cannot end there — its ledger row must name the session that judges it, and one fact
   * has exactly one terminal — so this hands the ids to unit T7 instead, which re-reads the
   * committed rows, derives `PROJECT_TASKS_SETTLED` and spends it on the judgment path. Its
   * guards (project gone, coordinator disabled, convergence) are its own and are not restated by
   * any caller.
   *
   * Both doors live on this one router rather than at two call sites in the task write path,
   * because a write knows what it committed and not which wake that turns into — and the fact
   * kinds still to be wired are derived from those same committed rows.
   *
   * There is deliberately no transaction client in the signature: a caller that has not committed
   * has nothing to deliver.
   */
  routeSettledProjects(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<SettledProjectDelivery[]> {
    return this.settled.afterCommit(projectIds);
  }

  /**
   * §12.15 P-M1, for a finish that cannot reach `TasksService` (the reaper, the session end): the
   * project facts a DONE task's settled work re-derives once its landing is decided — the settled
   * fact the deferred landing held (`landingDeferred`), then the two criterion facts. Each step
   * reads committed rows and is idempotent on the wake ledger; failures are logged, since the
   * finish is already committed and the next delivery derives the same facts.
   */
  async routeSettledWork(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    await this.considerPromotionAfterSettledWork(projectIds);
    for (const [name, door] of [
      ['settled-project', () => this.routeSettledProjects(projectIds)],
      ['ready-criteria', () => this.routeReadyCriteria(projectIds)],
      ['unlanded-criteria', () => this.routeUnlandedCriteria(projectIds)],
      ['landing-work-ready', () => this.routeLandingWorkReady(projectIds)],
    ] as const) {
      await door().catch((e) =>
        this.logger.warn(`${name} delivery after settled work failed: ${e?.message ?? e}`));
    }
  }

  /**
   * §12.15 P-M1, M-F1: a deferred landing held the project's promotion candidate back
   * (`landingDeferred`), and the finish that decided it may have queued nothing — an empty branch — so
   * no landing result would ever ask again. Asked here, after that finish commits and before the
   * settled facts, which must read the check this may queue as work still in flight (the order
   * `afterIntegrationResult` keeps). A finish that queued a landing makes no candidate here: its
   * landing's result asks once it lands. The service logs and swallows its own failures; a service
   * this router cannot find is logged as an error naming the projects.
   */
  async considerPromotionAfterSettledWork(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<void> {
    const ids = [...new Set(projectIds.filter((id): id is string => !!id))];
    if (ids.length === 0) return;
    // A lookup that does not resolve leaves the project with no candidate and nothing that would ask
    // again, so it is an error naming the projects, never a quiet return.
    let promotions: { considerCandidate(projectId: string): Promise<unknown> };
    try {
      if (!this.moduleRef) throw new Error('this router was built without a module graph');
      const { ProjectPromotionService } = await import('./project-promotion.service.js');
      promotions = this.moduleRef.get(ProjectPromotionService, { strict: false });
    } catch (e) {
      this.logger.error(`promotion candidate not considered after settled work for project ${ids.join(', ')}: `
        + `ProjectPromotionService not found (${(e as Error)?.message ?? e})`);
      return;
    }
    for (const projectId of ids) await promotions.considerCandidate(projectId);
  }

  /**
   * The third door: the exception facts one committed task write leaves behind.
   *
   * Same post-commit position and same generosity as `routeSettledProjects` — ids in, the producer
   * re-reads the committed rows and decides what they justify — and one difference that is the
   * whole reason this door exists rather than a fourth `route` call site somewhere else: the
   * fourth argument is passed. `ALLOW_COMMITTED_INPUT` is a defensible default for an input an
   * agent submitted on purpose; a failure answers to the project's coordinator switch and is
   * recorded in its convergence ledger, so the producer's authorizer — not this file's default —
   * decides whether the coordinator may be woken. What bounds "failed → open a successor → fail
   * again" is the coordinator fuse on the retries themselves, not a refusal of the facts about them.
   *
   * What an authorized exception is then SPENT on is `spend`'s question rather than this door's: a
   * failure whose criterion still has other work outstanding changes nothing and is recorded, and
   * one that leaves its criterion with nothing to deliver it opens the session.
   */
  async routeTaskExceptions(
    taskIds: ReadonlyArray<string | null | undefined>,
  ): Promise<TaskExceptionDelivery[]> {
    const facts = await this.exceptions.factsFor(taskIds);
    const deliveries: TaskExceptionDelivery[] = [];
    for (const fact of facts) {
      const routed = await this.spend(fact, TASK_EXCEPTION_CONSUMER, this.exceptions.authorize);
      deliveries.push({
        taskId: fact.subjectId,
        event: fact.event,
        outcome: routed.outcome,
        ...(routed.outcome === 'REFUSED' ? { refusalCode: routed.refusalCode } : {}),
        ...(routed.action ? { action: routed.action } : {}),
      });
    }
    return deliveries;
  }

  /**
   * The fourth door: the acceptance criteria one committed task write may have finished the work
   * for.
   *
   * Project ids in, for the reason `routeSettledProjects` takes them: what a write closed is not
   * something the write knows. The producer re-reads every criterion those projects state, and
   * derives at most one fact per criterion — which is the unit a coordinator reasons in. A door
   * that took the settled TASK instead could never see the criterion nobody filed any work
   * against, and that criterion is precisely the reason a project with every task settled can
   * still be nowhere near done.
   *
   * The fourth argument is passed here too. Readiness is not an exception, but it is not an input
   * an agent submitted either: it answers to the same switch, and is recorded in the same ledger.
   *
   * And `spend` decides the terminal here on the same terms as the door above. It answers
   * RECORD_ONLY for every criterion this producer derives a fact for — a criterion whose serving
   * work is all DONE is backed, and `wake-disposition.ts` §2 says a backed claim owes nobody a
   * JUDGMENT — which is the answer this door used to hard-code while waiting for a rule to state
   * it. What such a criterion may still owe is a merge, and §2.1 there says why that is answered
   * on the fact that reports its landing rather than a second time on this one.
   */
  async routeReadyCriteria(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<CriterionReadyDelivery[]> {
    const facts = await this.criteria.factsFor(projectIds);
    const deliveries: CriterionReadyDelivery[] = [];
    for (const fact of facts) {
      const routed = await this.spend(fact, CRITERION_READY_CONSUMER, this.criteria.authorize);
      deliveries.push({
        criterionSubjectId: fact.subjectId,
        outcome: routed.outcome,
        ...(routed.outcome === 'REFUSED' ? { refusalCode: routed.refusalCode } : {}),
        ...(routed.action ? { action: routed.action } : {}),
      });
    }
    return deliveries;
  }

  /**
   * The fifth door: the acceptance criteria whose finished work is on nobody's default branch.
   *
   * Project ids in, the same generosity, and the same producer-owned authorizer as the door above
   * — and one thing that is genuinely different about this fact, which is why it is a door rather
   * than a flag on the readiness one. "The work is done" and "the work is on `main`" are answered
   * from DIFFERENT rows written by DIFFERENT paths: a task settles through the write path this
   * router hangs off, and a merge is recorded by a runner, an agent or a person long afterwards.
   * Folding the second into the first event would key one fact on two independently moving
   * projections, and the first of them to move would spend the idempotency key the second needed.
   *
   * So the two are two facts about one criterion, and a criterion that is ready and landed simply
   * produces the first. `spend` decides the terminal on the same terms as every door here, and it
   * is deliberately not overridden: which authorized wakes are worth a coordinator's attention is
   * one rule, stated once, in the one unit every door asks. That rule reads this event's landing
   * half and no other door's — §2.1 there, because a merge is owed once — and answers it with the
   * standing conversation rather than a new session — §2.2 there, because a merge owed once must
   * not be asked of two. Both are that unit's readings and neither is a decision taken here.
   */
  async routeUnlandedCriteria(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<CriterionUnlandedDelivery[]> {
    const facts = await this.unlanded.factsFor(projectIds);
    const deliveries: CriterionUnlandedDelivery[] = [];
    for (const fact of facts) {
      const routed = await this.spend(fact, CRITERION_UNLANDED_CONSUMER, this.unlanded.authorize);
      deliveries.push({
        criterionSubjectId: fact.subjectId,
        outcome: routed.outcome,
        ...(routed.outcome === 'REFUSED' ? { refusalCode: routed.refusalCode } : {}),
        ...(routed.action ? { action: routed.action } : {}),
        ...(routed.blockerKind ? { blockerKind: routed.blockerKind } : {}),
        ...(routed.review ? { review: routed.review } : {}),
      });
    }
    // Last, and for every project named rather than only those with a fact left: a criterion whose
    // work just landed derives no unlanded fact at all, and that is exactly when its blockers end.
    await this.disposition.resolveLandedBlockers(projectIds);
    return deliveries;
  }

  /**
   * The sixth door: the starts one committed finalize recorded as refused before their run began.
   *
   * Task ids in, like the exception door, and the same post-commit position — and one difference
   * that is why it does not go through `spend`: what a refused start is worth does not turn on the
   * criteria. Nothing else will run the task until its line changes, so it is always one action
   * owed by the conversation coordinating the project, and the producer hands it straight to that
   * conversation under its own authorizer (`task-dispatch-refusal.producer.ts` says why).
   */
  async routeDispatchRefusals(
    taskIds: ReadonlyArray<string | null | undefined>,
  ): Promise<DispatchRefusalDelivery[]> {
    return this.refusals ? this.refusals.deliver(taskIds) : [];
  }

  /**
   * The seventh door: the dependents a committed landing or completion released and did not
   * start, because they do not start by themselves.
   *
   * Task ids in, like the door above: what a landing released is already known — the dependency
   * dispatch that starts auto-run dependents on the same edge found them READY and left them alone
   * — so the question is asked about those tasks, not about a whole project. The producer re-reads
   * them after the commit through the execute gate's own predicate and derives one fact per
   * dependent.
   *
   * Not through `spend` either, for a reason of its own. `spend` asks `WakeDispositionService`
   * which terminal a fact is worth by the coverage of the criterion its TASK serves, and read that
   * way a dependent that has not started is either work still on its way (recorded, told to nobody)
   * or, when it is the only work serving its criterion, a stranded criterion (a judgment session
   * opened for it). Neither is what this fact says: a decision is waiting and only the coordinator
   * can make it, so the producer hands it to the standing conversation itself.
   */
  async routeReadyDependents(
    taskIds: ReadonlyArray<string | null | undefined>,
  ): Promise<DependentReadyDelivery[]> {
    if (!this.dependents) return [];
    return this.dependents.afterCommit(taskIds);
  }

  /**
   * The ninth door: a task's run that has stopped working with its task still owed something.
   *
   * Not through `spend`, for the seventh door's reason: read by the coverage of the criterion its
   * task serves, this is either work still on its way (recorded, told to nobody) or a stranded
   * criterion (a judgment session opened beside a run that can still be spoken to). Neither is what
   * this fact says: the one conversation that can move the task has to be told, so the producer
   * hands it there itself.
   */
  async routeStoppedRun(sessionId: string, stop: RunStop): Promise<CoordinatorDeliveryOutcome | null> {
    return this.stoppedRuns ? this.stoppedRuns.afterStop(sessionId, stop) : null;
  }

  /**
   * The eighth door: the work a project that has settled left sitting on its integration line.
   *
   * Project ids in, like the settled door — and unlike every door above it, this one is called
   * AFTER the status re-projection on its edges rather than beside them, because what it reads is
   * the settled state itself: a project that is not DONE justifies nothing here (its line being
   * ahead is the ordinary state of work in flight, and the landing that put it there is what makes
   * the next promotion candidate).
   *
   * It does not go through `spend`, and the reason is the one the sixth door gives in the other
   * direction: what this fact is worth does not turn on the criteria. A project cannot settle while
   * one of its criteria reads unlanded, so the rule `spend` asks — the coverage of the criterion a
   * fact bears on — has no criterion to be about here. It is one action owed by the conversation
   * coordinating the project, and the producer hands it straight there under its own authorizer.
   */
  async routeSettledUnmerged(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<SettledUnmergedDelivery[]> {
    return this.unmerged ? this.unmerged.afterCommit(projectIds) : [];
  }

  /**
   * The tenth door: one of the project's promotions reached MERGED.
   *
   * Not through `spend`, for the eighth door's reason: whether the coordinator hears of a merge does
   * not turn on any one criterion's coverage. Every merge is told, and the producer hands it to the
   * conversation coordinating the project under its own authorizer.
   */
  async routeMergedPromotion(promotionId: string): Promise<CoordinatorDeliveryOutcome | null> {
    return this.merges ? this.merges.afterMerge(promotionId) : null;
  }

  /**
   * Agent-First Landing §7.1 (rev 47): tell the project's coordinator when a
   * `ProjectLandingCandidate` reaches `LANDED` on `upstreamRef`.
   */
  async routeMergedCandidate(candidateId: string): Promise<CoordinatorDeliveryOutcome | null> {
    return this.merges ? this.merges.afterCandidateLanded(candidateId) : null;
  }

  /**
   * Agent-First Landing §5.1: emit deduped `LANDING_WORK_READY` wakes when staged code tasks have
   * settled with unlanded commits and no live `ProjectLandingCandidate` covers them.
   */
  async routeLandingWorkReady(
    projectIds: ReadonlyArray<string | null | undefined>,
  ): Promise<LandingWorkReadyDelivery[]> {
    return this.landingWorkReady ? this.landingWorkReady.afterCommit(projectIds) : [];
  }
}

/** What one exception fact's delivery answered, for a caller that has to say what happened. */
export interface TaskExceptionDelivery {
  taskId: string;
  event: CoordinatorWakeEvent;
  /** Both terminals: `CONSUMED` for a fact that was recorded, `OPENED` for one that was judged. */
  outcome: CompletionInputRouteOutcome['outcome'] | WakeSpend['outcome'];
  refusalCode?: string;
  /** What the round this fact is about settles without a judgement, when anything does. */
  action?: MechanicalAction;
}
