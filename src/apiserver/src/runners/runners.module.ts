import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunnerReleaseFeed } from '../runner-api/runner-release-feed';
import { AddedRunnersController } from './added-runners.controller';
import { AddedRunnersService } from './added-runners.service';
import { CodexRateLimitResetController } from './codex-rate-limit-reset.controller';
import { CodexRateLimitResetRepository } from './codex-rate-limit-reset.repository';
import { CodexRateLimitResetService } from './codex-rate-limit-reset.service';
import { RunnersController } from './runners.controller';
import { RunnersService } from './runners.service';

@Module({
  // AddedRunnersController before RunnersController: its `added` is a name where the other reads a runner's id.
  controllers: [AddedRunnersController, RunnersController, CodexRateLimitResetController],
  providers: [
    RunnersService,
    AddedRunnersService,
    CodexRateLimitResetService,
    CodexRateLimitResetRepository,
    // What /dl publishes, shared by RunnersService (`betaHeld` on GET /runners) and RunnerApiModule (the release
    // the runner link states), so the apiserver keeps one /dl cache instead of polling twice.
    {
      provide: RunnerReleaseFeed,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => new RunnerReleaseFeed(config.get<string>('RUNNER_RELEASE_DL_URL')),
    },
  ],
  // The engine relay an in-session agent drives (runner-api/runner-engine-install.controller.ts) is
  // this one service's, so the web's Install and the agent's start and read the same relay.
  exports: [RunnersService, RunnerReleaseFeed],
})
export class RunnersModule {}
