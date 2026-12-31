import { Module } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { PushModule } from '../push/push.module';
import { SessionsModule } from '../sessions/sessions.module';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { DingTalkAdminController } from './dingtalk-admin.controller';
import { DingTalkAgentSetupService } from './dingtalk-agent-setup.service';
import { DingTalkAlerts } from './dingtalk-alerts';
import { DingTalkAppService } from './dingtalk-app.service';
import { DingTalkCardActions } from './dingtalk-card-actions';
import { DingTalkChatRouteService } from './dingtalk-chat-route.service';
import { DingTalkClient } from './dingtalk-client';
import { DingTalkController } from './dingtalk.controller';
import { DingTalkDirectService } from './dingtalk-direct.service';
import { DingTalkFailures } from './dingtalk-failures';
import { DingTalkGroupService } from './dingtalk-group.service';
import { DingTalkImages } from './dingtalk-images';
import { DingTalkInboxService } from './dingtalk-inbox.service';
import { DingTalkLimiter } from './dingtalk-limiter';
import { DingTalkLinkService } from './dingtalk-link.service';
import { DingTalkOutboxService } from './dingtalk-outbox';
import { DingTalkOwnerService } from './dingtalk-owner.service';
import { DingTalkProgress } from './dingtalk-progress';
import { DingTalkRouter } from './dingtalk-router';
import { DingTalkSetupSessionsController } from './dingtalk-setup-sessions.controller';
import { DingTalkSetupSessionsService } from './dingtalk-setup-sessions.service';

/**
 * The DingTalk bot integration (docs/design/dingtalk-bot.md): each account's own DingTalk app and the administrators'
 * switch for them, the leader's one Stream connection of each app (DingTalkLinkService), the inbound inbox
 * (DingTalkInboxService), and every call to DingTalk (DingTalkClient) behind one limiter and breaker for the deployment
 * (DingTalkLimiter).
 *
 * What the inbox holds goes through DingTalkRouter: a code binds the owner (DingTalkOwnerService), the owner's direct
 * messages start and continue sessions (DingTalkDirectService), and what the sessions answer goes back through the outbox
 * (DingTalkOutboxService). So does a group's work, once the owner connected the group (DingTalkGroupService,
 * DingTalkChatRouteService). Alerts go out the same way (DingTalkAlerts), as does why a session
 * failed (DingTalkFailures), and the owner's click on an approval's card decides it
 * (DingTalkCardActions). While a reply to the owner's direct message is written, a card can show it (DingTalkProgress).
 *
 * An agent can prepare an app for the owner to approve (DingTalkSetupSessionsService, DingTalkAgentSetupService).
 */
@Module({
  imports: [FilesModule, SessionsModule, PushModule],
  controllers: [DingTalkController, DingTalkAdminController, DingTalkSetupSessionsController],
  // AdminRoleGuard depends only on the global PrismaService, so it is provided here too (UsersModule does not export it).
  providers: [
    DingTalkAppService, AdminRoleGuard, DingTalkLimiter, DingTalkClient, DingTalkRouter, DingTalkInboxService, DingTalkLinkService,
    DingTalkOwnerService, DingTalkImages, DingTalkProgress, DingTalkDirectService, DingTalkGroupService, DingTalkChatRouteService, DingTalkOutboxService,
    DingTalkAlerts, DingTalkFailures, DingTalkCardActions, DingTalkSetupSessionsService, DingTalkAgentSetupService,
  ],
  // For a session's agent asked for a group (runner-api/session-chat-group.service.ts).
  exports: [DingTalkGroupService],
})
export class DingTalkModule {}
