import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { CoordinatorJudgmentModule } from '../projects/coordinator-judgment.module';
import { PushModule } from '../push/push.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { SessionsModule } from '../sessions/sessions.module';
import { WatchDeliveryModule } from '../watches/watch-delivery.module';
import { WikiModule } from '../wiki/wiki.module';
import { AccountSecretsController } from './account-secrets.controller';
import { GitIdentityRequestsService } from './git-identity-requests.service';
import { OwnerRequestsController } from './owner-requests.controller';
import { OwnerRequestsService } from './owner-requests.service';
import { OwnerSecretsService } from './owner-secrets.service';
import { SecretWriteDoorInterceptor } from './secret-write-door.interceptor';

@Module({
  // SessionsModule & CoordinatorJudgmentModule: a PROJECT_REOPEN answered tells the project's
  // coordinator and re-wakes LANDING_WORK_READY for uncovered staged work (OwnerRequestsService.reopenProject).
  imports: [PushModule, WatchDeliveryModule, RealtimeModule, WikiModule, SessionsModule, CoordinatorJudgmentModule],
  controllers: [OwnerRequestsController, AccountSecretsController],
  // The write door is global: every runner-authenticated write is checked, a new route included.
  providers: [OwnerRequestsService, OwnerSecretsService, GitIdentityRequestsService, { provide: APP_INTERCEPTOR, useClass: SecretWriteDoorInterceptor }],
  exports: [OwnerRequestsService, OwnerSecretsService, GitIdentityRequestsService],
})
export class OwnerRequestsModule {}
