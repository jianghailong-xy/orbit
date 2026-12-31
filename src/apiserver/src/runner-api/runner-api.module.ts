import { ProjectCriterionConfirmationModule } from '../projects/project-criterion-confirmation.module';
import { RunnerCriterionConfirmationController } from './runner-criterion-confirmation.controller';
import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { ProjectsModule } from '../projects/projects.module';
import { SessionsModule } from '../sessions/sessions.module';
import { TaskListsModule } from '../task-lists/task-lists.module';
import { TasksModule } from '../tasks/tasks.module';
import { RunnerApiController } from './runner-api.controller';
import { RunnerAuthGuard } from './runner-auth.guard';
import { RunnerFilesController } from './runner-files.controller';
import { RunnerProjectsController } from './runner-projects.controller';
import { CreateRequestReceipts } from './create-request-receipts';
import { RunnerTasksController } from './runner-tasks.controller';
import { RunnerTaskCompletionEvidenceController } from './runner-task-completion-evidence.controller';
import { RunnerTaskOwnerConfirmationController } from './runner-task-owner-confirmation.controller';
import { RunnerTaskProgressController } from './runner-task-progress.controller';
import { RunnerSubagentsController } from './runner-subagents.controller';
import { RunnerSessionsController } from './runner-sessions.controller';
import { RunnerAgentsController } from './runner-agents.controller';
import { RunnerRunnersController } from './runner-runners.controller';
import { RunnerEngineInstallController } from './runner-engine-install.controller';
import { RunnerLandingHoldsController } from './runner-landing-holds.controller';
import { RunnerWorktreeReclaimController } from './runner-worktree-reclaim.controller';
import { RunnerDeleteController } from './runner-delete.controller';
import { RunnerProvidersController } from './runner-providers.controller';
import { RunnerNotifyController } from './runner-notify.controller';
import { RunnerChatGroupController } from './runner-chat-group.controller';
import { SessionChatGroupService } from './session-chat-group.service';
import { DingTalkModule } from '../dingtalk/dingtalk.module';
import { FeishuModule } from '../feishu/feishu.module';
import { RunnerModelTiersController } from './runner-model-tiers.controller';
import { RunnerServiceTokensController } from './runner-service-tokens.controller';
import { RunnerWatchesController } from './runner-watches.controller';
import { RunnerOwnerRequestsController } from './runner-owner-requests.controller';
import { RunnerBrowserController } from './runner-browser.controller';
import { ManagedRunnerBrowserModule } from '../managed-runners/browser-state';
import { RunnerConditionsController } from './runner-conditions.controller';
import { RunnerSchedulesController } from './runner-schedules.controller';
import { SchedulesModule } from '../schedules/schedules.module';
import { ScheduleRunsModule } from '../schedules/schedule-runs.module';
import { ConditionsModule } from '../conditions/conditions.module';
import { HelpAskModule } from '../help/help-ask.module';
import { RunnerSecretGrantsController } from './runner-secret-grants.controller';
import { RunnerGitCredentialController } from './runner-git-credential.controller';
import { GithubModule } from '../github/github.module';
import { RunnerReleaseController } from './runner-release.controller';
import { RunnerLinkGatewayGuard, RunnerLinkTokenController } from './runner-link-token.controller';
import { RunnerLinkWelcomeController } from './runner-link-welcome.controller';
import { RunnerLinkEventsController, RunnerLinkGatewayCallGuard } from './runner-link-events.controller';
import { RunnerLinkModeController } from './runner-link-required.controller';
import { RunnerLinkRequiredInterceptor } from './runner-link-required';
import { RUNNER_LINK, runnerLinkFrom } from './runner-link-token';
import { RunnerSessionAuthGuard } from './runner-session-auth.guard';
import {
  createServiceTokenJwt,
  SERVICE_TOKEN_JWT,
  ServiceTokenAuthorizer,
} from './service-token.authorizer';
import {
  createRunnerOrchestrationJwt,
  RUNNER_ORCHESTRATION_JWT,
  RunnerOrchestrationAuthorizer,
} from './runner-orchestration-authorizer';
import { WorkspaceMachinesService } from '../workspaces/workspace-machines.service';
import { WorkspacesService } from '../workspaces/workspaces.service';
import { PushModule } from '../push/push.module';
import { ProvidersModule } from '../providers/providers.module';
import { RunnersModule } from '../runners/runners.module';
import { RunnerWriteProtocolInterceptor } from './runner-write-protocol';
import { PullRequestLandingModule } from '../github/pull-request-landing.module';
import { IntegrationJobRelay } from './integration-job-relay';
import { WikiRepoOps } from '../wiki-worker/wiki-repo-ops';
import { MainCheckoutService } from '../workspaces/main-checkout.service';
import { OutcomeReconcilerModule } from '../outcome-reconciler/outcome-reconciler.module';
import { WatchesModule } from '../watches/watches.module';
import { OwnerRequestsModule } from '../owner-requests/owner-requests.module';
import { WikiModule } from '../wiki/wiki.module';
import { RunnerWikiController } from './runner-wiki.controller';
import { LandingMcpAllowlistGuard, LandingMcpAllowlistInterceptor } from './landing-mcp-allowlist.guard';
import { AdminRoleGuard } from '../users/admin-role.guard';

@Module({
  // TasksService and TaskListsService are imported from their own modules rather than
  // re-provided here: a second provider entry gives this module its own instance, and that is
  // how the auto-run reconcile sweep once ran twice per interval and dispatched every ready
  // task twice. TaskListsService used to need nothing but the global PrismaService, which is
  // why it was listed as a provider — it now injects SessionsService for the list console, so
  // a duplicate would be two objects disagreeing about which session a list is steered from.
  // PushModule provides PushService so the approval-create handler can notify the session
  // owner's iOS devices, and RunnerNotifyController can send the agent's own.
  // ProjectsModule for the same single-instance reason as the rest: RunnerProjectsController reads
  // through the exported ProjectsService rather than re-providing it, so the runner door and the
  // user door answer from one object.
  imports: [
    SessionsModule,
    PushModule,
    TasksModule,
    TaskListsModule,
    ProvidersModule,
    ProjectsModule,
    ProjectCriterionConfirmationModule,
    OutcomeReconcilerModule,
    // RunnerWatchesController reads and writes through the one WatchesService the user door uses.
    WatchesModule,
    // RunnerOwnerRequestsController files through the one OwnerRequestsService the owner's door reads.
    OwnerRequestsModule,
    // RunnerBrowserController (browser_status) reads through the service behind GET /runners/:id/browser.
    ManagedRunnerBrowserModule,
    // And RunnerWikiController through the one WikiService the user door writes with: one entry point
    // underneath both doors is what makes "there is one write path" true rather than intended.
    WikiModule,
    // RunnerEngineInstallController starts and reads the engine relay through the RunnersService the
    // web's Install uses.
    RunnersModule,
    // RunnerGitCredentialController mints a GitHub workspace's token, and the heartbeat reconciles its clone, through
    // the one GithubWorkspaceService, whose in-memory token cache is the only place a token is kept.
    GithubModule,
    // A landing that waits on its pull request (docs/design/protected-branch-landing.md §4.2 J-T14) and a session's
    // Merge through one (§4.6) are handed to the one pull request door after their results commit.
    PullRequestLandingModule,
    // RunnerSchedulesController: a session's schedule_* tools, through the services the REST doors use.
    SchedulesModule,
    ScheduleRunsModule,
    // The heartbeat hands out conditionProbes and takes conditionSamples through the one ConditionsService.
    ConditionsModule,
    // The heartbeat hands out the guide's machine checks and stores their answers through the one HelpAskProbes.
    HelpAskModule,
    // RunnerChatGroupController makes a group with the bots' own services.
    FeishuModule,
    DingTalkModule,
  ],
  // RunnerSessionsController is listed last so its GET sessions/:id can't shadow
  // RunnerApiController's static sessions/claim | sessions/reclaim routes.
  controllers: [
    RunnerApiController,
    RunnerCriterionConfirmationController,
    RunnerTasksController,
    RunnerTaskCompletionEvidenceController,
    RunnerTaskOwnerConfirmationController,
    RunnerTaskProgressController,
    // A session's schedule_* tools (docs/scheduled-tasks-design.md §9.1).
    RunnerSchedulesController,
    // A session's condition_get (docs/condition-triggers-design.md §8).
    RunnerConditionsController,
    // SubAgent runs a session's `delegate` opens and ends (runner-subagents.controller.ts).
    RunnerSubagentsController,
    RunnerServiceTokensController,
    RunnerSessionsController,
    RunnerAgentsController,
    // The account's runners, for the runnerId the agent routes above take (runner-runners.controller.ts).
    RunnerRunnersController,
    // An engine CLI installed or updated on one of them (runner-engine-install.controller.ts).
    RunnerEngineInstallController,
    RunnerWorktreeReclaimController,
    // A coordinator's two doors to a hold on a branch (runner-landing-holds.controller.ts).
    RunnerLandingHoldsController,
    // One of them, or one of the account's workspaces, deleted on the owner's card (runner-delete.controller.ts).
    RunnerDeleteController,
    RunnerProvidersController,
    RunnerNotifyController,
    // A session's chat_group_create (runner-chat-group.controller.ts).
    RunnerChatGroupController,
    // A session's model_tier_add (runner-model-tiers.controller.ts).
    RunnerModelTiersController,
    // What `file_list`, `file_fetch` and a folder's `file_upload` call (runner-files.controller.ts).
    RunnerFilesController,
    RunnerProjectsController,
    RunnerWatchesController,
    RunnerOwnerRequestsController,
    RunnerBrowserController,
    RunnerSecretGrantsController,
    // A GitHub workspace's installation token, for the runner's own git commands (docs/github-workspace-design.md §5.4).
    RunnerGitCredentialController,
    // Which runner release each runner is to run (runner-release.ts).
    RunnerReleaseController,
    RunnerWikiController,
    // The runner link's connection tokens and the gateway's revocation list (runner-link-token.ts).
    RunnerLinkTokenController,
    // What the link gateway's Welcome says of a connecting process's sessions and release (runner-link-welcome.ts).
    RunnerLinkWelcomeController,
    // The link gateway's merged call: several sessions' event batches in one transaction (link-events.ts).
    RunnerLinkEventsController,
    // What the link gateway tells runners (runner-link-required.controller.ts).
    RunnerLinkModeController,
  ],
  providers: [
    RunnerAuthGuard,
    RunnerSessionAuthGuard,
    RunnerLinkGatewayGuard,
    RunnerLinkGatewayCallGuard,
    RunnerWriteProtocolInterceptor,
    // RunnerApiController's refusal of an HTTPS call (runner-link-required.ts).
    RunnerLinkRequiredInterceptor,
    // AdminRoleGuard depends only on the global PrismaService; UsersModule does not export it.
    AdminRoleGuard,
    {
      provide: RUNNER_LINK,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => runnerLinkFrom(config),
    },
    // RunnerReleaseFeed is provided and exported by RunnersModule (imported above), so the runner link and
    // GET /runners share one /dl cache.
    {
      provide: RUNNER_ORCHESTRATION_JWT,
      inject: [ConfigService],
      useFactory: createRunnerOrchestrationJwt,
    },
    RunnerOrchestrationAuthorizer,
    {
      provide: SERVICE_TOKEN_JWT,
      inject: [ConfigService],
      useFactory: createServiceTokenJwt,
    },
    ServiceTokenAuthorizer,
    WorkspacesService,
    WorkspaceMachinesService,
    IntegrationJobRelay,
    WikiRepoOps,
    MainCheckoutService,
    // The project_create / session_create receipts (create-request-receipts.ts).
    CreateRequestReceipts,
    SessionChatGroupService,
    // Agent-First Landing §9.2: server-side MCP allowlist for POLICY_GATE and LANDING_VERIFIER sessions.
    LandingMcpAllowlistGuard,
    { provide: APP_INTERCEPTOR, useClass: LandingMcpAllowlistInterceptor },
  ],
})
export class RunnerApiModule {}
