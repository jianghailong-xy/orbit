import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module';
import { DriveModule } from '../drive/drive.module';
import { PushModule } from '../push/push.module';
import { AccountClosure } from './account-closure';
import { AccountPurge } from './account-purge';
import { AdminRoleGuard } from './admin-role.guard';
import { AdminBillingController } from './admin-billing.controller';
import { AdminController } from './admin.controller';
import { TranslationStatusAnnouncer } from './translation-status-announcer';
import { UsersController } from './users.controller';

@Module({
  // DriveQuotaService: each account's Drive quota and usage on the admin list, and the route that sets the quota.
  // PushService: who a closed account's team work passed to is told.
  // ClosedTeamWork: what a deleted team still has running is stopped until the purge erases it.
  // BillingService: what an administrator does to an account's plan.
  imports: [AccountsModule, DriveModule, PushModule],
  controllers: [UsersController, AdminController, AdminBillingController],
  providers: [AdminRoleGuard, TranslationStatusAnnouncer, AccountClosure, AccountPurge],
})
export class UsersModule {}
