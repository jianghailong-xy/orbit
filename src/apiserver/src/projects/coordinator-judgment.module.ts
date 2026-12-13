import { Module, forwardRef } from '@nestjs/common';

import { PushModule } from '../push/push.module';
import { SessionsModule } from '../sessions/sessions.module';
import { CompletionEvidenceProducer } from './completion-evidence.producer';
import { CompletionInputRouter } from './completion-input-router.service';
import { CoordinatorConvergenceService } from './coordinator-convergence.service';
import { CoordinatorDeliveryService } from './coordinator-delivery.service';
import { CoordinatorFactQueueService } from './coordinator-fact-queue.service';
import { CoordinatorEvidenceQueueService } from './coordinator-evidence-queue.service';
import { CoordinatorJudgmentService } from './coordinator-judgment.service';
import { CoordinatorWakeService } from './coordinator-wake.service';
import { CriterionReadyProducer } from './criterion-ready.producer';
import { CriterionUnlandedProducer } from './criterion-unlanded.producer';
import { DependentReadyProducer } from './dependent-ready.producer';
import { ProjectFuseService } from './project-fuse.service';
import { ProjectOpenItemService } from './project-open-item.service';
import { PROJECT_OPEN_ITEM_DELIVERY } from './project-open-item';
import { ProjectMergedProducer } from './project-merged.producer';
import { LandingWorkReadyProducer } from './landing-work-ready.producer';
import { LandingCandidateCoordinatorProducer } from './landing-candidate-coordinator.producer';
import { ProjectSettledUnmergedProducer } from './project-settled-unmerged.producer';
import { ProjectTasksSettledProducer } from './project-tasks-settled.producer';
import { TaskDispatchRefusalProducer } from './task-dispatch-refusal.producer';
import { TaskRunIdleService } from './task-run-idle.service';
import { ProjectLineBlockedService } from './project-line-blocked.service';
import { TaskRunStoppedProducer } from './task-run-stopped.producer';
import { TaskExceptionInputProducer } from './task-exception-input.producer';
import { WakeDispositionService } from './wake-disposition.service';

/**
 * The clock-independent fact → judgment reducer, shared by synchronous producers and the
 * separately supervised persistent delivery worker. Time may schedule a retry; it cannot become
 * the fact, the judgment or the resolution.
 *
 * Keeping this slice in its own module avoids importing every project service into TasksModule and
 * also guarantees that both doors use one wake/judgment instance rather than re-providing either.
 *
 * Unit T7 is registered here rather than in TasksModule for the same reason: its two collaborators
 * (`CoordinatorJudgmentService`, `CoordinatorConvergenceService`) are this module's own providers,
 * and a producer provided where they are not visible is a producer nobody can construct. Exported
 * so the task write paths that must deliver AFTER their commit — TasksModule directly, the runner
 * door through ProjectsModule's re-export — reach the one instance rather than making a second.
 *
 * `TaskExceptionInputProducer` joins them for exactly that reason: it composes this module's
 * `CoordinatorConvergenceService` into the authorizer its facts may not be delivered without, and
 * the router the task write path already holds is what reaches it. `CriterionReadyProducer` is the
 * third of the same shape, and the third to be constructed nowhere else. `CriterionUnlandedProducer`
 * is the fourth: it answers a question about MERGE receipts rather than about task statuses, and it
 * is here for the same one reason all of them are — the convergence service its authorizer composes
 * is this module's provider, and merging is the one coordinator action that cannot be undone, so an
 * unbounded version of this fact is the most expensive one to have wired anywhere else.
 * `DependentReadyProducer` is here for the same one reason, and it also holds
 * `CoordinatorDeliveryService`: its fact is handed to the standing conversation by the producer
 * itself, as `ProjectTasksSettledProducer` hands over the acceptance card. And
 * `CompletionEvidenceProducer` is that shape again, for the evidence revisions an Automatic
 * project's coordinator decides.
 *
 * `WakeDispositionService` is here for the other half of that argument: it decides which of the
 * three terminals an authorized wake gets, and two of them are performed by this module's own
 * providers — `CoordinatorJudgmentService` opens a session, `CoordinatorDeliveryService` writes to
 * the conversation the project already has. That is the reason the router can ask the question
 * without holding the answer.
 *
 * `ProjectFuseService` is here for the third variant of the same reason: what it turns into an owner
 * card is `CoordinatorConvergenceService`'s reading, and what it puts back when the owner resumes
 * goes through `CompletionInputRouter` and `SessionsService` — all three this module's already. The
 * unit that decides what an authorized wake is spent on does NOT hold it: it asks whether the
 * project is paused with `project-fuse.ts`'s own reader, so the router can keep pointing one way.
 *
 * `CoordinatorDeliveryService` is registered beside the judgment one rather than in SessionsModule
 * even though `SessionsService` is what it ultimately calls: what it decides is which wake reaches
 * a coordinator, which is this module's subject, and SessionsModule is imported here already.
 *
 * `CoordinatorEvidenceQueueService` hands a coordinator the evidence that waited for it while it was
 * paused, through `CompletionEvidenceProducer` — this module's provider — so it is provided here and
 * exported to the three doors that call it: the runner's turn end, the coordinator's replacement and
 * the task service's tick.
 */
@Module({
  // `forwardRef` because SessionsModule now imports this one back: `MergeReceiptService` delivers
  // through `CompletionInputRouter` after a receipt commits, which is the other half of the edge
  // this module's producers are derived on. Both sides declare it; neither can be resolved first.
  // PushModule provides the one sender; it has no imports of its own, so there is no cycle to
  // forward-declare. Two of this module's providers announce the items that become the owner's.
  imports: [forwardRef(() => SessionsModule), PushModule],
  providers: [
    CoordinatorWakeService,
    CompletionInputRouter,
    ProjectOpenItemService,
    { provide: PROJECT_OPEN_ITEM_DELIVERY, useExisting: ProjectOpenItemService },
    CoordinatorConvergenceService,
    ProjectFuseService,
    CoordinatorJudgmentService,
    CoordinatorDeliveryService,
    ProjectTasksSettledProducer,
    ProjectSettledUnmergedProducer,
    ProjectMergedProducer,
    LandingWorkReadyProducer,
    LandingCandidateCoordinatorProducer,
    TaskExceptionInputProducer,
    CriterionReadyProducer,
    CriterionUnlandedProducer,
    TaskDispatchRefusalProducer,
    DependentReadyProducer,
    TaskRunStoppedProducer,
    TaskRunIdleService,
    ProjectLineBlockedService,
    CompletionEvidenceProducer,
    CoordinatorEvidenceQueueService,
    CoordinatorFactQueueService,
    WakeDispositionService,
  ],
  exports: [
    CoordinatorWakeService,
    CompletionInputRouter,
    ProjectOpenItemService,
    CoordinatorConvergenceService,
    ProjectFuseService,
    CoordinatorJudgmentService,
    CoordinatorDeliveryService,
    ProjectTasksSettledProducer,
    ProjectSettledUnmergedProducer,
    ProjectMergedProducer,
    LandingWorkReadyProducer,
    LandingCandidateCoordinatorProducer,
    TaskExceptionInputProducer,
    CriterionReadyProducer,
    CriterionUnlandedProducer,
    TaskDispatchRefusalProducer,
    DependentReadyProducer,
    TaskRunStoppedProducer,
    TaskRunIdleService,
    ProjectLineBlockedService,
    CompletionEvidenceProducer,
    CoordinatorEvidenceQueueService,
    CoordinatorFactQueueService,
    WakeDispositionService,
  ],
})
export class CoordinatorJudgmentModule {}
