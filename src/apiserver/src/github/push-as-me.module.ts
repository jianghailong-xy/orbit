import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { GithubModule } from './github.module';
import { PushAsMeService } from './push-as-me.service';

/**
 * Push as me's credential door and the retirement of the tokens it hands out (docs/design/protected-branch-landing.md
 * §5). A module of its own because the service remembers those tokens in memory, so there is one instance, and both the
 * runner door and the project doors that abandon a landing need it; `PullRequestLandingModule` imports ProjectsModule.
 */
@Module({
  imports: [GithubModule, PushModule],
  providers: [PushAsMeService],
  exports: [PushAsMeService],
})
export class PushAsMeModule {}
