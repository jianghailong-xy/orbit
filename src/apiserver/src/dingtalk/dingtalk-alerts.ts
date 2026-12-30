import { randomUUID } from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { ApprovalRaised, ChatAlert, ChatChannel, ChatTransport } from '../push/chat-transport';
import { orbitUrl } from '../push/feishu-transport';
import { PushService } from '../push/push.service';
import { visibleQuestions } from '../sessions/run-question';
import { DingTalkAppService, readableSecret } from './dingtalk-app.service';
import { DingTalkOutboxService } from './dingtalk-outbox';

/** Two announcements of one thing this close together are one: two apiservers, or two triggers of one settlement. */
const SAME_ALERT_MS = 2 * 60_000;

interface Target {
  appId: string;
  ownerId: string;
  staffId: string;
  conversationId: string | null;
}

/**
 * Alerts to the owner in DingTalk (docs/design/dingtalk-bot.md §3.1, §6): PushService decides whether and when to alert, and
 * each alert is a row of `dingtalk_outbox`, which its worker sends as it sends a reply (dingtalk-outbox.ts). They go to the
 * account whose staff id the app was bound to and to nobody else, and only while its "Send alerts to DingTalk" is on, which
 * it is not until the account turns it on. A message in DingTalk is not edited, and each one may count against the
 * organization's quota, so an alert goes out once, and Orbit's own housekeeping not at all.
 */
@Injectable()
export class DingTalkAlerts implements ChatTransport, OnModuleInit {
  readonly name = 'dingtalk';
  private readonly logger = new Logger(DingTalkAlerts.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly push: PushService,
    private readonly apps: DingTalkAppService,
    private readonly outbox: DingTalkOutboxService,
  ) {}

  onModuleInit(): void {
    this.push.useChat(this);
  }

  async channel(ownerId: string): Promise<ChatChannel | null> {
    const target = await this.target(ownerId).catch((error: Error) => {
      this.logger.warn(`the DingTalk app of account ${ownerId} could not be read: ${error.message}`);
      return null;
    });
    return target && {
      transport: 'dingtalk',
      approvalRaised: (approval) => this.approvalRaised(target, approval),
      alert: (alert) => this.alert(target, alert),
    };
  }

  /** What a settled approval changes is read from the approval itself, so there is only the worker to wake. */
  async reconcile(): Promise<{ busy: boolean }> {
    this.outbox.kick();
    return { busy: false };
  }

  private async target(ownerId: string): Promise<Target | null> {
    const app = await this.prisma.dingTalkApp.findUnique({
      where: { ownerId },
      select: { id: true, clientSecretEnc: true, enabled: true, alertsInDingTalk: true, ownerStaffId: true, ownerConversationId: true },
    });
    if (!app?.enabled || !app.alertsInDingTalk || !app.ownerStaffId || readableSecret(app.clientSecretEnc) === null) return null;
    if (!(await this.apps.allowed())) return null;
    return { appId: app.id, ownerId, staffId: app.ownerStaffId, conversationId: app.ownerConversationId };
  }

  /** One card per approval, so a click on it can mean no other: what a stretch of them shares in Feishu does not matter here. */
  private async approvalRaised(target: Target, { sessionId, approvalId }: ApprovalRaised): Promise<void> {
    try {
      const approval = await this.prisma.approval.findFirst({
        where: { id: approvalId, sessionId, status: 'PENDING', session: { ownerId: target.ownerId } }, select: { id: true, toolName: true },
      });
      // Not a question its project's coordinator is still to answer: it is announced again if it comes to the owner.
      if (!approval || (await visibleQuestions(this.prisma, [approval])).length === 0) return;
      await this.prisma.$executeRaw`
        INSERT INTO "dingtalk_outbox" ("id", "app_id", "session_id", "approval_id", "conversation_id", "staff_id", "text")
        VALUES (${randomUUID()}::uuid, ${target.appId}::uuid, ${sessionId}::uuid, ${approvalId}::uuid, ${target.conversationId}, ${target.staffId}, '')
        ON CONFLICT ("app_id", "approval_id") DO NOTHING`;
      this.outbox.kick();
    } catch (error) {
      this.logger.warn(`approval ${approvalId} was not sent to DingTalk: ${(error as Error).message}`);
    }
  }

  /** True when it is on its way. */
  private async alert(target: Target, alert: ChatAlert): Promise<boolean> {
    if (alert.kind === 'other' && alert.housekeeping) return false;
    try {
      // The reply of the turn that finished or failed is in the owner's chat already: one message per turn (§6). A group's is not.
      if ((alert.kind === 'finished' || alert.kind === 'failed')
        && (await this.prisma.dingTalkThread.count({ where: { appId: target.appId, sessionId: alert.sessionId, isGroup: false } })) > 0) return false;
      const { key, title, text, sessionId, url } = messageOf(alert);
      if (key !== null) {
        await this.prisma.$executeRaw`
          UPDATE "dingtalk_outbox" SET "alert_key" = NULL
          WHERE "app_id" = ${target.appId}::uuid AND "alert_key" = ${key} AND "created_at" < now() - ${SAME_ALERT_MS}::int * interval '1 millisecond'`;
      }
      await this.prisma.$executeRaw`
        INSERT INTO "dingtalk_outbox" ("id", "app_id", "session_id", "conversation_id", "staff_id", "alert_key", "title", "url", "text")
        VALUES (${randomUUID()}::uuid, ${target.appId}::uuid, ${sessionId}::uuid, ${target.conversationId}, ${target.staffId}, ${key}, ${title}, ${url}, ${text})
        ON CONFLICT ("app_id", "alert_key") DO NOTHING`;
      this.outbox.kick();
      return true;
    } catch (error) {
      this.logger.warn(`an alert (${alert.kind}) was not sent to DingTalk: ${(error as Error).message}`);
      return false;
    }
  }
}

/** An alert's words, the session it is about, and what makes it the same as another; null when nothing does. */
function messageOf(alert: ChatAlert): { key: string | null; title: string; text: string; sessionId: string | null; url: string } {
  switch (alert.kind) {
    case 'finished':
    case 'failed':
      return {
        key: `settled-${alert.sessionId}-${alert.seq}`, title: alert.sessionTitle, text: alert.body,
        sessionId: alert.sessionId, url: orbitUrl({ sessionId: alert.sessionId }),
      };
    case 'agent-message':
      return { key: null, title: alert.sessionTitle, text: alert.message, sessionId: alert.sessionId, url: orbitUrl({ sessionId: alert.sessionId }) };
    case 'owner-item':
      return {
        key: `owner-item-${alert.itemId}`, title: alert.alert.title, text: alert.alert.body,
        sessionId: alert.sessionId, url: orbitUrl({ sessionId: alert.sessionId, projectId: alert.projectId }),
      };
    case 'other':
      return {
        // With its kind: a runner back online is not the one that went offline.
        key: alert.collapseId ? `${alert.event}-${alert.collapseId}` : null, title: alert.title, text: alert.body,
        sessionId: alert.sessionId ?? null, url: orbitUrl(alert),
      };
  }
}
