import { Module } from '@nestjs/common';
import { PushModule } from '../push/push.module';
import { SessionsModule } from '../sessions/sessions.module';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { DingTalkAdminController } from './dingtalk-admin.controller';
import { DingTalkAlerts } from './dingtalk-alerts';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkCardActions } from './dingtalk-card-actions';
import { DingTalkChatRouteService } from './dingtalk-chat-route.service';
import { DingTalkClient } from './dingtalk-client';
import { DingTalkController } from './dingtalk.controller';
import { DingTalkDirectService } from './dingtalk-direct.service';
import { DingTalkGroupService } from './dingtalk-group.service';
import { DingTalkInboxService } from './dingtalk-inbox.service';
import { DingTalkLimiter } from './dingtalk-limiter';
import { DingTalkLinkService } from './dingtalk-link.service';
import { DingTalkOutboxService } from './dingtalk-outbox';
import { DingTalkOwnerService } from './dingtalk-owner.service';
import { DingTalkRouter } from './dingtalk-router';

/**
 * The DingTalk bot integration (docs/design/dingtalk-bot.md): each account's own DingTalk app and the administrators'
 * switch for them, the leader's one Stream connection of each app (DingTalkLinkService), the inbound inbox
 * (DingTalkInboxService), and every call to DingTalk (DingTalkClient) behind one limiter and breaker for the deployment
 * (DingTalkLimiter).
 *
 * What the inbox holds goes through DingTalkRouter: a code binds the owner (DingTalkOwnerService), the owner's direct
 * messages start and continue sessions (DingTalkDirectService), and what the sessions answer goes back through the outbox
 * (DingTalkOutboxService). So does a group's work, once the owner connected the group (DingTalkGroupService,
 * DingTalkChatRouteService). Alerts go out the same way (DingTalkAlerts), and the owner's click on an approval's card decides it
 * (DingTalkCardActions).
 */
@Module({
  imports: [SessionsModule, PushModule],
  controllers: [DingTalkController, DingTalkAdminController],
  // AdminRoleGuard depends only on the global PrismaService, so it is provided here too (UsersModule does not export it).
  providers: [
    DingTalkAppService, AdminRoleGuard, DingTalkLimiter, DingTalkClient, DingTalkRouter, DingTalkInboxService, DingTalkLinkService,
    DingTalkOwnerService, DingTalkDirectService, DingTalkGroupService, DingTalkChatRouteService, DingTalkOutboxService,
    DingTalkAlerts, DingTalkCardActions,
  ],
})
export class DingTalkModule {}
