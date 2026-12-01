import { Module } from '@nestjs/common';
import { AccountClosure } from './account-closure';
import { AccountPurge } from './account-purge';
import { AdminRoleGuard } from './admin-role.guard';
import { AdminController } from './admin.controller';
import { TranslationStatusAnnouncer } from './translation-status-announcer';
import { UsersController } from './users.controller';

@Module({
  controllers: [UsersController, AdminController],
  providers: [AdminRoleGuard, TranslationStatusAnnouncer, AccountClosure, AccountPurge],
})
export class UsersModule {}
