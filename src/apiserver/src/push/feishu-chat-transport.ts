import { randomUUID } from 'node:crypto';
import type { ApprovalRaised, ChatAlert, ChatChannel, ChatTransport } from './chat-transport';
import { fitCollapseId } from './collapse-id';
import { orbitUrl, type FeishuCardSpec, type FeishuTarget, type FeishuTransport } from './feishu-transport';

/** Feishu behind PushService's seam (chat-transport.ts): each alert as the card FeishuTransport sends (docs/feishu-bot-design.md §6.1). */
export class FeishuChatTransport implements ChatTransport {
  readonly name = 'feishu';

  constructor(private readonly feishu: FeishuTransport) {}

  /** The owner's Feishu app, while "Send alerts to Feishu" is on. */
  async channel(ownerId: string): Promise<FeishuChannel | null> {
    const target = await this.feishu.target(ownerId);
    return target?.alertsInFeishu ? new FeishuChannel(this.feishu, target) : null;
  }

  /** Whether or not alerts go to Feishu now: cards sent while they did are still settled. */
  async reconcile(ownerId: string, needsYou: ReadonlySet<string>): Promise<{ busy: boolean }> {
    const target = await this.feishu.target(ownerId);
    if (!target) return { busy: false };
    const { busy } = await this.feishu.closeSettled(target, needsYou);
    return { busy };
  }
}

export class FeishuChannel implements ChatChannel {
  readonly transport = 'feishu';

  constructor(private readonly feishu: FeishuTransport, private readonly target: FeishuTarget) {}

  async approvalRaised({ sessionId, approvalId, opensStretch, coordinatorFallback, translated }: ApprovalRaised): Promise<void> {
    // Feishu shows the stretch on one card, each approval with its own buttons (§6.2): one that did not open the
    // stretch is added to the card the opening one sent, rather than sending a second.
    if (!opensStretch) return this.feishu.joinApprovalStretch(this.target, sessionId, approvalId);
    // A FULL card quotes the agent's words: it waits for the approval's translation as the owner cards do (3A),
    // and draws approval.translation when there is one. The phone's banner names only the tool, and never waits.
    if (this.target.detail === 'FULL') await translated();
    await this.feishu.post(this.target, this.feishu.approvalCard(this.target, sessionId, approvalId, coordinatorFallback));
  }

  async alert(alert: ChatAlert): Promise<boolean> {
    if (alert.kind === 'failed' && (await this.feishu.failureToldInChat(this.target, alert.sessionId))) return false;
    return this.feishu.post(this.target, cardOf(alert));
  }
}

/** An alert's card, and what it is merged on (§6.2). */
function cardOf(alert: ChatAlert): FeishuCardSpec {
  switch (alert.kind) {
    case 'finished':
    case 'failed':
      // One per settlement: a session settled again after another turn gets a card of its own.
      return {
        collapseKey: `settled-${alert.sessionId}-${alert.seq}`,
        kind: alert.kind,
        sessionId: alert.sessionId,
        openUrl: orbitUrl({ sessionId: alert.sessionId }),
        render: async () => ({ kind: alert.kind, sessionTitle: alert.sessionTitle, body: alert.body }),
      };
    case 'agent-message':
      return {
        collapseKey: `agent-message-${randomUUID()}`,
        kind: 'agent-message',
        sessionId: alert.sessionId,
        openUrl: orbitUrl({ sessionId: alert.sessionId }),
        // The whole message: a card has room for more than a banner (FULL only, §6.4).
        render: async () => ({ kind: 'agent-message', sessionTitle: alert.sessionTitle, message: alert.message, ...(alert.sessionId ? {} : { sessionless: true }) }),
      };
    case 'owner-item':
      return {
        // The same grain as the banner: an item announced again updates its card (§6.2).
        collapseKey: `owner-item-${alert.itemId}`,
        kind: 'owner-item',
        sessionId: alert.sessionId,
        openItemId: alert.itemId,
        openUrl: orbitUrl({ sessionId: alert.sessionId, projectId: alert.projectId }),
        render: async () => ({ kind: 'owner-item', projectTitle: alert.projectTitle, alert: alert.alert }),
      };
    case 'other':
      // §6.1's last row: its kind in words, the push's title, and its body (FULL only).
      return {
        collapseKey: alert.collapseId ? fitCollapseId(alert.collapseId) : `${alert.event}-${randomUUID()}`,
        kind: 'other',
        sessionId: alert.sessionId ?? null,
        openUrl: orbitUrl(alert),
        render: async () => ({ kind: 'other', eventKind: alert.eventLabel, title: alert.title, body: alert.body }),
      };
  }
}
