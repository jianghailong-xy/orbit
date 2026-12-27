import { Injectable, Logger } from '@nestjs/common';
import { approvalClass } from '../feishu/cards/feishu-cards';
import { PrismaService } from '../prisma/prisma.service';
import { SessionsService } from '../sessions/sessions.service';
import { ANSWER_IN_ORBIT, DINGTALK_CARD_ACTIONS, NOT_WAITING } from './dingtalk-cards';
import { DingTalkOutboxService } from './dingtalk-outbox';
import type { CardClick } from './dingtalk-protocol';

/** The app as a click is judged with. */
export interface DingTalkClickApp {
  /** The dingtalk_app row's id. */
  id: string;
  ownerId: string;
  clientId: string;
  ownerStaffId: string | null;
  ownerCorpId: string | null;
  alertsInDingTalk: boolean;
  approvalsInDingTalk: boolean;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Whether what a button sent asks, anywhere in it, for more than this one answer. */
function asksToRemember(sent: unknown): boolean {
  if (!sent || typeof sent !== 'object') return false;
  return Object.entries(sent).some(([key, value]) => /^remember(Rules?)?$/i.test(key) || asksToRemember(value));
}

/**
 * The owner's clicks on approval cards (docs/design/dingtalk-bot.md §4). A click decides, with Allow once or Deny and nothing
 * more, only when DingTalk itself says the bound owner made it, in the organization they were bound in, and the card is this
 * app's, its approval this account's tool call and still asked. Anything else writes nothing. The card names the approval: what
 * the click says of one is not read. The same click handled twice decides once, since `decideApproval` takes only an approval
 * that still waits. How it ended is then drawn on the card by the outbox, as for one answered in Orbit.
 */
@Injectable()
export class DingTalkCardActions {
  private readonly logger = new Logger(DingTalkCardActions.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
    private readonly outbox: DingTalkOutboxService,
  ) {}

  async decide(app: DingTalkClickApp, click: CardClick): Promise<void> {
    const refused = (why: string) => this.logger.log(`dingtalk app ${app.clientId}: a click on a card was not taken: ${why}`);
    const { staffId, corpId, outTrackId, action } = click;
    if (!staffId || !corpId || staffId !== app.ownerStaffId || corpId !== app.ownerCorpId) return refused('it is not the owner’s');
    if (asksToRemember(click.sent)) return refused('it asks to always allow, which stays in Orbit');
    const behavior = action === DINGTALK_CARD_ACTIONS.allow ? 'allow' : action === DINGTALK_CARD_ACTIONS.deny ? 'deny' : null;
    if (!behavior) return refused('it is neither Allow once nor Deny');

    const card = outTrackId && UUID.test(outTrackId)
      ? await this.prisma.dingTalkOutbox.findFirst({ where: { id: outTrackId, appId: app.id, approvalId: { not: null } }, select: { id: true, approvalId: true } })
      : null;
    const approval = card && (await this.prisma.approval.findFirst({
      where: { id: card.approvalId!, session: { ownerId: app.ownerId } }, select: { id: true, sessionId: true, toolName: true, status: true },
    }));
    if (!card || !approval || approvalClass(approval.toolName) !== 'tool') return refused('its card is for no tool call of this account');
    if (approval.status !== 'PENDING') {
      this.outbox.kick();
      return refused('the approval was answered already');
    }
    if (!app.alertsInDingTalk || !app.approvalsInDingTalk) {
      await this.outbox.drawNote(card.id, ANSWER_IN_ORBIT);
      return refused('approvals are not answered in DingTalk');
    }
    // Nobody asks any more, though nothing has closed the approval yet: its turn ended.
    const asked = await this.sessions.listApprovals(app.ownerId, approval.sessionId, 'PENDING');
    if (!asked.some((a) => a.id === approval.id)) {
      await this.outbox.drawNote(card.id, NOT_WAITING);
      return refused('the approval is no longer asked');
    }
    await this.sessions.decideApproval(
      app.ownerId, approval.sessionId, approval.id, { behavior }, { kind: 'DINGTALK', appId: app.id, staffId, messageId: card.id },
    );
    this.logger.log(`dingtalk app ${app.clientId}: the owner's ${behavior} of approval ${approval.id} was handed on`);
    this.outbox.kick();
  }
}
