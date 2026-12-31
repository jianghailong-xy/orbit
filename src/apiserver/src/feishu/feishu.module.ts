import { Module, forwardRef } from '@nestjs/common';
import { FilesModule } from '../files/files.module';
import { PushModule } from '../push/push.module';
import { SessionsModule } from '../sessions/sessions.module';
import { AdminRoleGuard } from '../users/admin-role.guard';
import { FeishuAdminController } from './feishu-admin.controller';
import { FeishuAgentSetupService } from './feishu-agent-setup.service';
import { FeishuAppService } from './feishu-app.service';
import { FeishuAttachments } from './feishu-attachments';
import { FeishuChatRouteService } from './feishu-chat-route.service';
import { FeishuController } from './feishu.controller';
import { FeishuDirectService } from './feishu-direct.service';
import { FeishuGroupService } from './feishu-group.service';
import { FeishuInboxService } from './feishu-inbox.service';
import { FeishuLinkService } from './feishu-link.service';
import { FeishuOutbound } from './feishu-outbound';
import { FeishuOutboxService } from './feishu-outbox';
import { FeishuOwnerService } from './feishu-owner.service';
import { FeishuRouter } from './feishu-router';
import { FeishuSetupSessionsController } from './feishu-setup-sessions.controller';
import { FeishuSetupSessionsService } from './feishu-setup-sessions.service';

/**
 * The Feishu bot integration (docs/feishu-bot-design.md): each account's own Feishu (Lark) app, and the
 * administrators' switch for them; every replica's long connection of every app (FeishuLinkService), the inbound inbox
 * (FeishuInboxService), the router its events go through (FeishuRouter), the outbound client (FeishuOutbound), and the
 * outbox a session's replies go back to Feishu through (FeishuOutboxService).
 *
 * The owner's direct messages, and requests in connected groups, open sessions and send turns (FeishuDirectService,
 * FeishuGroupService), so this module imports SessionsModule
 * and PushModule; both reach back here (PushModule imports this one for FeishuTransport, SessionsModule through
 * CoordinatorJudgmentModule → PushModule), so the imports are forwardRef, as are the two injections.
 */
@Module({
  imports: [FilesModule, forwardRef(() => SessionsModule), forwardRef(() => PushModule)],
  controllers: [FeishuController, FeishuAdminController, FeishuSetupSessionsController],
  // AdminRoleGuard depends only on the global PrismaService, so it is provided here too (UsersModule does not export it).
  providers: [
    FeishuAppService,
    FeishuAgentSetupService,
    FeishuSetupSessionsService,
    AdminRoleGuard,
    FeishuRouter,
    FeishuInboxService,
    FeishuLinkService,
    FeishuOutbound,
    FeishuAttachments,
    FeishuOwnerService,
    FeishuChatRouteService,
    FeishuDirectService,
    FeishuGroupService,
    FeishuOutboxService,
  ],
  // FeishuRouter for the card actions (feishu-actions.module.ts), which register with it; FeishuChatRouteService for a
  // session's agent asked for a group (runner-api/session-chat-group.service.ts).
  exports: [FeishuAppService, FeishuOutbound, FeishuRouter, FeishuChatRouteService],
})
export class FeishuModule {}
