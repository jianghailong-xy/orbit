import type { OwnerItemAlert } from './owner-item-alert';

/**
 * The seam between PushService and the chat bots that carry its alerts to an account's owner
 * (docs/design/dingtalk-bot.md §3.1): Feishu (feishu-chat-transport.ts) and DingTalk (dingtalk/dingtalk-alerts.ts).
 * PushService decides whether and when to alert, as it does for a phone; what it hands over here says what happened, in
 * words already in the owner's language, and nothing of how a bot shows it. Each transport finds its own target.
 */
export interface ChatTransport {
  readonly name: 'feishu' | 'dingtalk';
  /** The way to the account's owner, or null while alerts do not go to them this way. Never throws. */
  channel(ownerId: string): Promise<ChatChannel | null>;
  /**
   * Something the owner had to answer may have been answered elsewhere: settle what still asks for it. `needsYou` are the
   * sessions still waiting on them. `busy` when something could not be settled yet, so it is worth another look soon.
   */
  reconcile(ownerId: string, needsYou: ReadonlySet<string>): Promise<{ busy: boolean }>;
}

/** One owner's alerts in one bot. Neither method throws. */
export interface ChatChannel {
  readonly transport: ChatTransport['name'];
  approvalRaised(approval: ApprovalRaised): Promise<void>;
  /** True when the bot has it. */
  alert(alert: ChatAlert): Promise<boolean>;
}

/** An approval that waits on the owner. */
export interface ApprovalRaised {
  sessionId: string;
  approvalId: string;
  /** False when another approval of the same stretch has alerted the owner already (PushService.claimApprovalAlert). */
  opensStretch: boolean;
  /** Its coordinator did not answer it in time. */
  coordinatorFallback: boolean;
  /** Resolves once its translation is stored, or is not coming in time: for a bot that shows the agent's words. */
  translated(): Promise<void>;
}

export type ChatAlert =
  /** A session's turn finished, or failed for good. `seq` is that turn's, so one settlement is one alert. */
  | { kind: 'finished' | 'failed'; sessionId: string; sessionTitle: string; seq: number; body: string }
  /** What an agent wrote itself. `sessionTitle` is the runner's name when there is no session. */
  | { kind: 'agent-message'; sessionId: string | null; sessionTitle: string; message: string }
  /** One of the things of a project that only its owner can answer. */
  | { kind: 'owner-item'; itemId: string; sessionId: string | null; projectId: string; projectTitle: string | null; alert: OwnerItemAlert }
  /** Everything else. */
  | {
    kind: 'other';
    /** The push's `kind`, and the same in words. */
    event: string;
    eventLabel: string;
    title: string;
    body: string;
    /** Alerts with the same one are about the same thing. */
    collapseId?: string;
    sessionId?: string | null;
    projectId?: string | null;
    taskId?: string | null;
    /** About Orbit's own upkeep: nobody has to act on it now, so no device is told and a bot may leave it out. */
    housekeeping?: true;
  };
