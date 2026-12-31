import { Module } from '@nestjs/common';
import { CoordinatorJudgmentModule } from '../projects/coordinator-judgment.module';
import { ProjectAttributionModule } from '../projects/project-attribution.module';
import { ProjectHandoffModule } from '../projects/project-handoff.module';
import { ProjectsModule } from '../projects/projects.module';
import { SessionsModule } from '../sessions/sessions.module';
import { PushModule } from '../push/push.module';
import { ConditionsModule } from '../conditions/conditions.module';
import { ProjectOrphanSweepService } from '../projects/project-orphan-sweep.service';
import { TaskListsModule } from '../task-lists/task-lists.module';
import { TasksController } from './tasks.controller';
import { FeedbackUpdateLinks } from '../help/feedback-update-links';
import { ReferenceExpansionService } from './reference-expansion';
import { TasksService } from './tasks.service';
import { TaskCompletionEvidenceController } from './task-completion-evidence.controller';
import { TaskCompletionEvidenceService } from './task-completion-evidence.service';
import { PendingEvidenceJudgmentsController } from './pending-evidence-judgments.controller';
import { TaskOwnerConfirmationController } from './task-owner-confirmation.controller';
import { TaskOwnerConfirmationService } from './task-owner-confirmation.service';
import { OwnerConfirmationReviewService } from './owner-confirmation-review.service';
import { EvidenceReviewService } from './evidence-review.service';
import { TaskProgressController } from './task-progress.controller';
import { TaskProgressService } from './task-progress.service';
import { SessionCreatedTasksController } from './session-created-tasks.controller';
import { SessionCreatedTasksService } from './session-created-tasks.service';
import { TaskModelRoutingReportController } from './task-model-routing-report.controller';
import { TaskModelRoutingReportService } from './task-model-routing-report.service';
import { TaskRerunCheckController } from './task-rerun-check.controller';
import { TaskRerunCheckService } from './task-rerun-check.service';
import { SubagentRoutingReportService } from './subagent-routing-report.service';

@Module({
  imports: [
    SessionsModule,
    ProjectHandoffModule,
    ProjectAttributionModule,
    CoordinatorJudgmentModule,
    PushModule,
    // A task's startWhen is a condition (docs/condition-triggers-design.md §6.2): written through ConditionsService,
    // whose fire hook TasksService registers.
    ConditionsModule,
    // For the pause projector's catch-up sweep, which rides this module's existing reconcile
    // timer: a paused list's tasks become dispatchable work, and the sweep that dispatches them
    // is this one. Imported, never re-provided — a second instance would be a second in-flight
    // claim map, and this module already carries the warning about what a duplicated provider
    // does to a sweep (see the `exports` note below).
    TaskListsModule,
    // For the one LandingCandidateService, which cancels the candidates carrying a task that was reopened, cancelled,
    // deleted or moved. ProjectsModule does not import this module.
    ProjectsModule,
  ],
  controllers: [
    TasksController,
    PendingEvidenceJudgmentsController,
    TaskCompletionEvidenceController,
    TaskOwnerConfirmationController,
    TaskProgressController,
    SessionCreatedTasksController,
    TaskModelRoutingReportController,
    TaskRerunCheckController,
  ],
  providers: [
    TasksService,
    ReferenceExpansionService,
    FeedbackUpdateLinks,
    TaskCompletionEvidenceService,
    TaskOwnerConfirmationService,
    OwnerConfirmationReviewService,
    EvidenceReviewService,
    TaskProgressService,
    SessionCreatedTasksService,
    TaskModelRoutingReportService,
    SubagentRoutingReportService,
    TaskRerunCheckService,
    // Rides TasksService's reconcile timer; provided here, once, for the reason the `exports` note gives.
    ProjectOrphanSweepService,
  ],
  // Exported so RunnerApiModule can reuse this single instance. Providing TasksService
  // in a second module would construct a second one, and its onModuleInit would start a
  // second auto-run reconcile timer (every sweep, and every dispatch, would run twice).
  exports: [
    EvidenceReviewService,
    TasksService,
    ReferenceExpansionService,
    // What HelpAskModule opens an agent's update with.
    FeedbackUpdateLinks,
    TaskCompletionEvidenceService,
    TaskOwnerConfirmationService,
    OwnerConfirmationReviewService,
    TaskProgressService,
  ],
})
export class TasksModule {}
