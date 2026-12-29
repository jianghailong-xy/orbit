import { GithubModule } from '../github/github.module';
import { Module, forwardRef } from '@nestjs/common';
import { CoordinatorJudgmentModule } from '../projects/coordinator-judgment.module';
import { SessionTagsModule } from '../session-tags/session-tags.module';
import { AcceptanceAfterWaitSweep } from '../tasks/acceptance-after-wait';
import { AutoRetryService } from './auto-retry.service';
import { MergeReceiptService } from './merge-receipt.service';
import { SessionOwnerGuard } from './session-owner.guard';
import { SessionRequestService } from './session-request.service';
import { SessionRequestsController } from './session-requests.controller';
import { SessionsController } from './sessions.controller';
import { SessionsService } from './sessions.service';
import { ViewerStreamCaps } from './viewer-stream-caps';
import { ViewerStreamService } from './viewer-stream.service';
import { WaitingApprovalsController } from './waiting-approvals.controller';

@Module({
  // AutoRetryService announces the failure it just gave up retrying through RealtimeService,
  // which is @Global (RealtimeModule) and needs no import here.
  //
  // CoordinatorJudgmentModule is a RING and says so: it imports this module, because opening a
  // judgment session and writing to a project's standing conversation are both SessionsService.
  // MergeReceiptService closes the ring on purpose — a committed merge receipt is the last missing
  // input of PROJECT_ACCEPTANCE_LANDED and the whole subject of CRITERION_UNLANDED, and until this
  // import existed no receipt writer knocked on any delivery door. `forwardRef` on BOTH sides is
  // what lets Nest resolve the pair; the argument for choosing this over the shapes that avoid the
  // ring is in `merge-receipt.service.ts`'s constructor.
  //
  // TasksModule is deliberately NOT imported, though `MergeReceiptService` dispatches through
  // `TasksService` (contract §2.5 J10). Importing it would put this module inside a second ring —
  // CoordinatorJudgmentModule -> SessionsModule -> TasksModule -> CoordinatorJudgmentModule — and
  // the cost is not the ring itself but what it drags: every consumer of SessionsModule would
  // instantiate TasksModule and PushModule too, so a hand-built harness that wanted the judgment
  // wiring fails on a ConfigService that only AppModule's global ConfigModule provides. The
  // dispatcher is resolved lazily instead; see `MergeReceiptService`'s constructor.
  imports: [
    SessionTagsModule,
    forwardRef(() => CoordinatorJudgmentModule),
    // A `newWorkspace.github` asks the caller's GitHub connection whether it can see the repository
    // (docs/github-workspace-design.md §5.3). GithubModule imports nothing of this one.
    GithubModule,
  ],
  controllers: [SessionsController, SessionRequestsController, WaitingApprovalsController],
  // AutoRetryService lives here rather than beside the reaper so it can depend on
  // SessionsService directly — re-sending a message is exactly resume(), and reimplementing
  // that (capability checks, the row lock, inbox fencing) is how the two would drift.
  // SessionRequestService hands a session request's outcome back to the session that asked, which is
  // a turn of that session: SessionsService again, so it lives beside it.
  // AcceptanceAfterWaitSweep queues the EXECUTABLE acceptance round a completion held back while the run waited,
  // once the last wait ended without opening a turn (tasks/acceptance-after-wait.ts): a turn of the session again.
  providers: [SessionsService, AutoRetryService, AcceptanceAfterWaitSweep, MergeReceiptService, SessionRequestService, SessionOwnerGuard, ViewerStreamService,
    { provide: ViewerStreamCaps, useValue: new ViewerStreamCaps() }],
  // Exported so the runner door and the user door write receipts through ONE instance — a second
  // provider entry would be a second object, which is how the auto-run sweep once ran twice. The
  // request service for the same reason: the runner's reply door and turn completion hand off through
  // the one the worker uses. The viewer streams' body for the guest door and the public link, so their
  // per-session head reads are gathered in one place (viewer-stream.service.ts), and the caps both doors' guards count
  // their streams against, so the per-apiserver total is one count (viewer-stream-caps.ts).
  // AutoRetryService for the guide's re-send card (help/help-ask-actions.ts), which re-sends through this one chooser.
  exports: [SessionsService, AutoRetryService, MergeReceiptService, SessionRequestService, ViewerStreamService, ViewerStreamCaps],
})
export class SessionsModule {}
