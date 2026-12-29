import { MiddlewareConsumer, Module, NestModule, RequestMethod } from '@nestjs/common';
import { SessionsModule } from '../sessions/sessions.module';
import { TasksModule } from '../tasks/tasks.module';
import { HelpAsk } from './help-ask';
import { HelpAskActions } from './help-ask-actions';
import { HelpAskFeedbacks } from './help-ask-feedback';
import { HelpAskController } from './help-ask.controller';
import { HelpAskProbes } from './help-ask-probes';
import { HelpAskRunnerFence, HelpAskSessions, RunnerHelpAskController } from './help-ask-reads';
import { HelpModule } from './help.module';

/**
 * The help center's Ask (help-ask.ts), answered on the server's DeepSeek key from the article library (HelpModule) and
 * the account reads; Ask your admin and Send feedback each make a task (TasksModule). The runner doors and the fence serve the session-based
 * Asks made before migration 1668: the fence holds such an Ask's tools to its four reads on every runner door.
 * SessionsModule gives the re-send card the session's own Retry (help-ask-actions.ts).
 */
@Module({
  imports: [HelpModule, TasksModule, SessionsModule],
  controllers: [HelpAskController, RunnerHelpAskController],
  providers: [HelpAsk, HelpAskProbes, HelpAskActions, HelpAskFeedbacks, HelpAskSessions, HelpAskRunnerFence],
  exports: [HelpAskProbes],
})
export class HelpAskModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(HelpAskRunnerFence).forRoutes({ path: 'runner/*path', method: RequestMethod.ALL });
  }
}
