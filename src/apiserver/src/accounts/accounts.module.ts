import { Module } from '@nestjs/common';
import { DriveModule } from '../drive/drive.module';
import { PushModule } from '../push/push.module';
import { AccountController, AccountsController } from './accounts.controller';
import { AccountsService } from './accounts.service';

/** A person's accounts, and the teams among them: who is in one and as what (docs/team-design.md §3, §4). */
@Module({
  // PushService.needsYouSessions: what waits on the person in each account. DriveQuotaService: pooled Drive quota and usage.
  imports: [PushModule, DriveModule],
  controllers: [AccountsController, AccountController],
  providers: [AccountsService],
})
export class AccountsModule {}
