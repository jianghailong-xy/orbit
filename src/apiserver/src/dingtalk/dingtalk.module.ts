import { Module } from '@nestjs/common';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { DingTalkAdminController } from './dingtalk-admin.controller';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkClient } from './dingtalk-client';
import { DingTalkController } from './dingtalk.controller';
import { DingTalkInboxService } from './dingtalk-inbox.service';
import { DingTalkLimiter } from './dingtalk-limiter';
import { DingTalkLinkService } from './dingtalk-link.service';
import { DingTalkRouter } from './dingtalk-router';

/**
 * The DingTalk bot integration (docs/design/dingtalk-bot.md), step S1: each account's own DingTalk app and the administrators'
 * switch for them, the leader's one Stream connection of each app (DingTalkLinkService), the inbound inbox
 * (DingTalkInboxService), and every call to DingTalk (DingTalkClient) behind one limiter and breaker for the deployment
 * (DingTalkLimiter).
 */
@Module({
  controllers: [DingTalkController, DingTalkAdminController],
  // AdminRoleGuard depends only on the global PrismaService, so it is provided here too (UsersModule does not export it).
  providers: [
    DingTalkAppService, AdminRoleGuard, DingTalkLimiter, DingTalkClient, DingTalkRouter, DingTalkInboxService, DingTalkLinkService,
  ],
})
export class DingTalkModule {}
