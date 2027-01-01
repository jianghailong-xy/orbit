import { Module } from '@nestjs/common';
import { DriveModule } from '../drive/drive.module';
import { PushModule } from '../push/push.module';
import { SchedulesModule } from '../schedules/schedules.module';
import { SessionsModule } from '../sessions/sessions.module';
import { WatchesModule } from '../watches/watches.module';
import { AccountController, AccountInviteViewController, AccountsController, RunnerBillingController } from './accounts.controller';
import { AccountsService } from './accounts.service';
import { BillingService } from './billing.service';
import { ClosedTeamWork } from './closed-team-work';
import { TeamJoinService } from './team-join.service';

/** A person's accounts, and the teams among them: who is in one and as what (docs/team-design.md §3, §4). */
@Module({
  // PushService.needsYouSessions: what waits on the person in each account. DriveQuotaService: pooled Drive quota and usage.
  // Sessions, schedules and watches: what a deleted team has running is stopped through their services.
  imports: [PushModule, DriveModule, SessionsModule, SchedulesModule, WatchesModule],
  controllers: [AccountInviteViewController, AccountsController, AccountController, RunnerBillingController],
  providers: [AccountsService, BillingService, TeamJoinService, ClosedTeamWork],
  // The account purge stops again whatever the closing left. The admin area changes plans.
  exports: [BillingService, ClosedTeamWork],
})
export class AccountsModule {}
