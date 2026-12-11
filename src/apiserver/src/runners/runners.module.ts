import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RunnerReleaseFeed } from '../runner-api/runner-release-feed';
import { CodexRateLimitResetController } from './codex-rate-limit-reset.controller';
import { CodexRateLimitResetRepository } from './codex-rate-limit-reset.repository';
import { CodexRateLimitResetService } from './codex-rate-limit-reset.service';
import { RunnersController } from './runners.controller';
import { RunnersService } from './runners.service';

@Module({
  controllers: [RunnersController, CodexRateLimitResetController],
  providers: [
    RunnersService,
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
