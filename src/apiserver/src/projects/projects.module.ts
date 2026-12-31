import { Module } from '@nestjs/common';
import { ManagedRunnerBrowserModule } from '../managed-runners/browser-state';
import { PushAsMeModule } from '../github/push-as-me.module';
import { PushModule } from '../push/push.module';
import { SessionsModule } from '../sessions/sessions.module';
import { ProjectsController } from './projects.controller';
import { CoordinatorHandoffController } from './coordinator-handoff.controller';
import { CoordinatorHandoffService } from './coordinator-handoff.service';
import { LandingCandidateController } from './landing-candidate.controller';
import { LandingCandidateService } from './landing-candidate.service';
import { LandingHoldLineService } from './landing-hold-line.service';
import { LandingHoldController } from './landing-hold.controller';
import { LandingHoldService } from './landing-hold.service';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { ProjectDoneNotYetController } from './project-done-not-yet.controller';
import { ProjectPromotionController } from './project-promotion.controller';
import { ProjectIntegrationRetryController } from './project-integration-retry.controller';
import { SessionTaskMovesController } from './session-task-moves.controller';
import { ProjectPromotionService } from './project-promotion.service';
import { AttemptBudgetMeterService } from './attempt-budget-meter.service';
import { ConvergenceLedgerService } from './convergence-ledger.service';
import { CoordinatorJudgmentModule } from './coordinator-judgment.module';
import { ProjectOpenItemEscalationService } from './open-item-escalation.service';
import { ProjectRollupCandidateService } from './project-rollup-candidate';
import { SessionAttemptService } from './session-attempt.service';
import { ProjectAcceptanceModule } from './project-acceptance.module';
import { ProjectAttributionModule } from './project-attribution.module';
import { ProjectHandoffModule } from './project-handoff.module';
import { TaskCheckpointService } from './task-checkpoint.service';
import { ProjectsService } from './projects.service';
import { IntegrationAbandonAftermath } from '../runner-api/integration-abandon-aftermath';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';

// PrismaModule is @Global. SessionsModule is imported for Project reads that join Sessions and is
// never re-provided: SessionsService is a singleton with its own state, and a second instance from
// a duplicate `providers` entry is how the auto-run reconciler once ended up running twice a
// minute.
@Module({
  imports: [
    SessionsModule,
    ManagedRunnerBrowserModule,
    // For the open items that are the owner's from birth: their phone is told about them (§7.6 V12).
    PushModule,
    // An abandoned landing's owner token is retired by the one instance that handed it out.
    PushAsMeModule,
    ProjectHandoffModule,
    ProjectAttributionModule,
    CoordinatorJudgmentModule,
    ProjectAcceptanceModule,
  ],
  controllers: [
    ProjectsController,
    ProjectPromotionController,
    LandingCandidateController,
    LandingHoldController,
    ProjectDoneNotYetController,
    ProjectIntegrationRetryController,
    SessionTaskMovesController,
    // "Start a new coordinator" with a handoff note (board 02); its own controller, see there.
    CoordinatorHandoffController,
  ],
  providers: [
    ProjectsService,
    // The handoff note in front of the coordinator replacement; exported so the runner's
    // turn-complete settles a note turn's end through the same instance.
    CoordinatorHandoffService,
    ConvergenceLedgerService,
    SessionAttemptService,
    AttemptBudgetMeterService,
    TaskCheckpointService,
    // The escalation clock (§4.6). Here rather than in TasksService, whose one interval is pinned by
    // its own census, and rather than in PushModule, whose providers are pinned by another: a clock
    // that only ever writes an item's assignee belongs beside the items, not beside the sweeps that
    // start work.
    ProjectOpenItemEscalationService,
    // Tightens the candidate set `GET /projects` classifies (0441) back to the exact one, on a timer
    // of its own: the read never pays for it.
    ProjectRollupCandidateService,
    // Merging a project branch into main (§3). Provided here and exported, so the runner door that
    // notices a landing and the owner door that answers the card are the same instance.
    ProjectPromotionService,
    // The owner's abandon door (J-T10) writes through the same result transaction the runner's
    // result route does. The relay is stateless (a logger and Prisma), so the instance here and the
    // runner module's own are interchangeable; providing it here avoids a module cycle.
    IntegrationJobRelay,
    // What follows an abandon, for the owner's door here and the coordinator's in the runner module.
    IntegrationAbandonAftermath,
    // Agent-First Landing Phase 1 (§6, §7.2, §9.1–9.2): candidate state machine, independent
    // two-turn POLICY_GATE orchestrator, and isolated LANDING_VERIFIER runtime.
    LandingVerifierService,
    PolicyGateService,
    LandingCandidateService,
    // Lets in what waited for a held branch (docs/landing-hold-design.md R7).
    LandingHoldLineService,
    LandingHoldService,
  ],
  exports: [
    ProjectHandoffModule,
    CoordinatorHandoffService,
    ProjectAttributionModule,
    ProjectsService,
    ConvergenceLedgerService,
    // Re-export the one shared fact → judgment slice. TasksModule imports the slice directly; this
    // keeps the pre-T7 public surface for any project consumer without providing a second instance.
    CoordinatorJudgmentModule,
    // Exported so the RUNNER door guards attempts through the same instance the user door reads
    // them from. `[K3]` §3's refusals only mean anything at the door an agent actually knocks on.
    SessionAttemptService,
    // Exported for the same reason: unit T5 charges the budget where the spend is COMMITTED, which
    // is the runner's turn-complete, and that door is in another module.
    AttemptBudgetMeterService,
    ProjectAcceptanceModule,
    TaskCheckpointService,
    ProjectPromotionService,
    IntegrationAbandonAftermath,
    LandingVerifierService,
    PolicyGateService,
    LandingCandidateService,
    LandingHoldLineService,
    LandingHoldService,
  ],
})
export class ProjectsModule {}
