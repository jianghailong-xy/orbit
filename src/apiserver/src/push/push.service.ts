import { readByLiveBackgroundJob, runningSubagentCards } from '../sessions/abandoned-approvals';
import { isSessionGenerating } from '../common/session-generating';
import { ENGINE_TURN } from '../common/session-working';
import { RELEASE_FACTS_SELECT } from '../common/session-release';
import { SESSION_FAILURE_COPY_SELECT, sessionFailureCopyInput } from '../common/session-failure-copy';
import { visibleQuestions, questionHolds } from '../sessions/run-question';
import http2 from 'node:http2';
import { randomUUID } from 'node:crypto';
import { TURN_STATE_SELECT, turnStateFilter } from '../sessions/session-turn-state';
import { fitCollapseId } from './collapse-id';
import { ConflictException, Injectable, Logger, Optional } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { recordRunNotify } from '../sessions/run-notify';
import { runItemHold } from '../projects/run-item-hold';
import { COORDINATOR_PAUSE_SELECT, conversationIsPaused } from '../projects/coordinator-evidence-queue';
import { openFuseEpisodeId } from '../projects/project-fuse';
import { ConfigService } from '@nestjs/config';
import * as jwt from 'jsonwebtoken';
import { Prisma, type DeviceToken, type LandingHold } from '@prisma/client';
import { accountSubjectNames } from '../providers/account-health-subject';
import { accountNeedsActionBody } from '../providers/account-health-copy';
import type { AccountNeedsAction } from '../providers/account-health.service';
import { AgentProvider, ENGINE_CLI_NAMES, RUN_NOTICE_MESSAGE_MAX, TRANSLATION_TIMEOUT_MS, uuidToBase62, type LoginEngine, type UiLanguage } from '@orbit/shared';
import { resolveAccountLocale, resolveDevicePushLocale, serverTranslator } from '../common/server-locale';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { returnedToolCalls, toolCallKey } from '../common/run-event-tool-calls';
import { readOwnerItemSessionIds, readOwnerRequestWaits } from '../projects/owner-decision-signal';
import {
  SESSION_ENDING_SELECT,
  conversationIsOver,
  openItemsBeingRedone,
  openItemsNoLongerOwed,
  type SessionEnding,
} from '../projects/project-open-item';
import { agentAlert } from './agent-alert';
import { badgeDiff, BadgeState } from './badge-diff';
import { ownerItemAlert } from './owner-item-alert';
import { ownerRequestAlert, ownerRequestPushCategory, type FiledOwnerRequestKind } from '../owner-requests/owner-request';
import { ownerStarted, settleAlert } from './settle-alert';
import { crossingRequestAlert } from './crossing-request-alert';
import { landingHoldAlert, type LandingHoldNotice } from './landing-hold-alert';
import { holdSubjects, personReading, waitingBehind } from '../projects/landing-hold-view';
import { DECISION_CARD_PUSH_KIND, ownerCardBodyForLocale, ownerCardTitleForLocale, ownerConfirmationCardKey, ownersWithPossibleCards, readOwnerCards, type OwnerCard } from './owner-cards';
import { CARD_SESSION_SELECT, crossingCardSessionId } from '../projects/project-handoff.service';
import { FcmTransport } from './fcm-transport';
import { WebPushTransport, webPushMessage, type WebPushKeys } from './web-push-transport';
import type { ChatChannel, ChatTransport } from './chat-transport';
import { FeishuChannel, FeishuChatTransport } from './feishu-chat-transport';
import { FeishuTransport } from './feishu-transport';
import { publicOrigin } from '../email/email-settings.service';
import { fcmData } from './fcm-payload';
import { namingAccount, type PushAccount } from './push-account';
import { claudeRegionPushBody, regionMachineName } from '../runners/runner-region';
import { HELD_TURN_STATUS, translationLanguages } from '../sessions/turn-translation';
import { translationInto } from '../sessions/card-translation';
import { waitForCardTranslation } from '../sessions/card-translation-wait';
import { cardHasText } from '../sessions/reply-translation';
import { isScheduleItemKind } from '../schedules/schedule-attention';
import type { NotifyPriority } from './dto';
import { hiddenWork, seesAll, viewerFrom, type WorkReader } from '../auth/work-visibility';
import { adminsOf } from '../auth/work-decisions';
import { decidersOf } from '../owner-requests/request-deciders';
import { answerersOf, type WorkRef } from './work-recipient';

const APNS_HOST_PROD = 'api.push.apple.com';
const APNS_HOST_SANDBOX = 'api.sandbox.push.apple.com';
type ApnsEnvironment = 'production' | 'sandbox';
type ApnsCredentials = { keyId: string; p8: string; cached?: { token: string; iat: number } };
const SYNC_DEBOUNCE_MS = 300; // coalesce a burst of resolutions into one silent badge sync
/** How soon a reconcile looks again at a chat bot's card another call was drawing (ChatTransport.reconcile). */
const CHAT_BUSY_RETRY_MS = 5_000;
/**
 * Shortest gap between two agent-sent notifications about the same session. Every other push here
 * is edge-triggered by something that happens at most a few times per run; this one fires whenever
 * a model decides to, and a model in a loop decides to a lot. One a minute is far above the rate a
 * milestone actually occurs at and far below the rate that turns a phone into an alarm.
 */
const AGENT_NOTIFY_MIN_INTERVAL_MS = 60_000;

/** A registration, and the account an alert to it names (`channels`). */
type PushToken = DeviceToken & { account?: PushAccount };

type TeamChatChannel = ChatChannel & {
  joinTeamStretch?: (sessionId: string, approvalId: string, elsewhere: readonly string[]) => Promise<void>;
};

/** What `badgeState` is kept by: a person has one count in each account they are in. */
const badgeKey = (ownerId: string, personId: string): string => `${ownerId}:${personId}`;

/** Whole seconds until a session that last rang at `rang` may ring again; null when it may now. */
function agentNotifyWait(rang: Date | null, now: Date): number | null {
  if (rang === null) return null;
  const left = AGENT_NOTIFY_MIN_INTERVAL_MS - (now.getTime() - rang.getTime());
  return left > 0 ? Math.ceil(left / 1000) : null;
}

/** A runner that went offline without signing off or draining, and one of those that is back (notifyRunnerPresence). */
export const RUNNER_OFFLINE_PUSH_KIND = 'runner-offline';
export const RUNNER_ONLINE_PUSH_KIND = 'runner-online';

/** What a runner presence push says. */
export function runnerPresencePushBody(
  runner: { name: string | null; displayName: string | null },
  presence: 'offline' | 'online',
  locale: UiLanguage = 'en',
): string {
  const { t } = serverTranslator(locale);
  const machine = runner.displayName || runner.name || t('server.pushRunnerDefaultName');
  return presence === 'offline'
    ? t('server.pushRunnerOffline', { machine })
    : t('server.pushRunnerOnline', { machine });
}

/** The held-message push's body (frame 4B of docs/ux/translation-failure-policy.html). */
export const HELD_MESSAGE_PUSH_BODY = serverTranslator('en').t('server.pushHeldMessage');

export function heldMessagePushBody(locale: UiLanguage = 'en'): string {
  return serverTranslator(locale).t('server.pushHeldMessage');
}

/** Engine names as the user sees them elsewhere in Orbit (matches the web's RunnerSignIn). */
const ENGINE_LABELS: Record<LoginEngine, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  kimi: 'Kimi Code',
  antigravity: 'Antigravity',
  grok: ENGINE_CLI_NAMES[AgentProvider.GROK],
  cursor: ENGINE_CLI_NAMES[AgentProvider.CURSOR],
};

/**
 * Why a wakeup the session asked for is not running (docs/long-running-loop-contract.md §4): its runner is
 * offline, its session FAILED, or the turn it was filed onto is waiting in the queue.
 */
export type WakeupMissedReason = 'RUNNER_OFFLINE' | 'SESSION_FAILED' | 'TURN_QUEUED';

const WAKEUP_MISSED_REASON_KEYS = {
  RUNNER_OFFLINE: 'server.pushWakeupReasonRunnerOffline',
  SESSION_FAILED: 'server.pushWakeupReasonSessionFailed',
  TURN_QUEUED: 'server.pushWakeupReasonTurnQueued',
} as const satisfies Record<WakeupMissedReason, string>;

/** What became of an agent's own `notify` call — the answer handed straight back to the agent. */
export interface AgentNotifyResult {
  delivered: boolean;
  recipient?: 'coordinator' | 'owner';
  recipientSessionId?: string;
  placement?: string;
  fallback?: string;
  /** Devices the configured transports accepted it for. Present only when delivered. */
  devices?: number;
  /** The owner's Feishu app took it as a card (docs/feishu-bot-design.md §6.1). Present only when it did. */
  feishu?: boolean;
  /** It is on its way to the owner in DingTalk (docs/design/dingtalk-bot.md §6). Present only when it is. */
  dingtalk?: boolean;
  /** The message was longer than a notification carries and was cut. */
  truncated?: boolean;
  /** Why nothing was sent. Present only when not delivered, and written to be read by an agent. */
  reason?: string;
}

/**
 * What became of a POST /notify call, as its caller is answered. `reason` is present only when nothing was delivered:
 * PUSH_NOT_CONFIGURED — this server has no APNs or FCM credentials, so it pushes to nobody (not an error); NO_DEVICES —
 * the token's owner has no Orbit app signed in that this server can reach; NOT_ACCEPTED — APNs and FCM took it for none.
 */
export type OwnerNotificationResult =
  | { delivered: true; devices: number }
  | { delivered: false; reason: 'PUSH_NOT_CONFIGURED' | 'NO_DEVICES' | 'NOT_ACCEPTED' };

/**
 * What the chat alert of a push that is neither an approval, a settlement, an agent's message nor an owner item says
 * its kind is (docs/feishu-bot-design.md §6.1, last row), by the push's `kind`.
 */
const CHAT_EVENT_KIND_KEYS = {
  'engine-signed-out': 'server.pushFeishuEventEngineSignedOut',
  'account-needs-action': 'server.pushFeishuEventAccountNeedsAction',
  'claude-region-blocked': 'server.pushFeishuEventClaudeRegionBlocked',
  'runner-updating': 'server.pushFeishuEventRunnerUpdating',
  [RUNNER_OFFLINE_PUSH_KIND]: 'server.pushFeishuEventRunnerOffline',
  [RUNNER_ONLINE_PUSH_KIND]: 'server.pushFeishuEventRunnerOnline',
  'confirmation-raised': 'server.pushFeishuEventConfirmationRaised',
  'confirmation-problems': 'server.pushFeishuEventConfirmationProblems',
  'owner-request': 'server.pushFeishuEventOwnerRequest',
  'crossing-request': 'server.pushFeishuEventCrossingRequest',
  [DECISION_CARD_PUSH_KIND]: 'server.pushFeishuEventDecisionCard',
  'watch-matched': 'server.pushFeishuEventWatchMatched',
  'loop-missed': 'server.pushFeishuEventLoopMissed',
  'wakeup-dropped': 'server.pushFeishuEventWakeupDropped',
  'wiki-review-mode-manual': 'server.pushFeishuEventWikiReviewModeManual',
  'wiki-review-mode-tiered': 'server.pushFeishuEventWikiReviewModeTiered',
  'wiki-maintenance-failing': 'server.pushFeishuEventWikiMaintenanceFailing',
  'project-orphan': 'server.pushFeishuEventProjectOrphan',
  'held-message': 'server.pushFeishuEventHeldMessage',
  'landing-awaiting-owner': 'server.pushFeishuEventLandingAwaitingOwner',
  'landing-hold': 'server.pushFeishuEventLandingHold',
  schedule: 'server.pushFeishuEventSchedule',
  condition: 'server.pushFeishuEventCondition',
} as const;

const TEAM_CHAT_EVENT_KINDS: Readonly<Record<string, string>> = {
  approval: 'Approval for you',
  'work-passed-on': 'Work passed to you',
  'join-asked': 'Request to join',
  'join-answered': 'Answer to your request to join',
};

/** The alerts about Orbit's own upkeep, which no device is told of (ChatAlert's `housekeeping`). */
const HOUSEKEEPING_KINDS: ReadonlySet<string> = new Set([
  'loop-missed', 'wakeup-dropped', 'wiki-review-mode-manual', 'wiki-review-mode-tiered', 'wiki-maintenance-failing',
]);

type ChatEventKindKey = (typeof CHAT_EVENT_KIND_KEYS)[keyof typeof CHAT_EVENT_KIND_KEYS];

function chatEventLabel(kind: string, locale: UiLanguage = 'en'): string {
  const key = (CHAT_EVENT_KIND_KEYS as Record<string, ChatEventKindKey | undefined>)[kind];
  if (key) return serverTranslator(locale).t(key);
  return TEAM_CHAT_EVENT_KINDS[kind] ?? serverTranslator(locale).t('server.pushFeishuEventDefault');
}

/** What a schedule card's alert says: the schedule's title, its own or the one proposed for it, and what is asked. */
function scheduleCardWords(request: { kind: string; proposed: unknown; schedule: { title: string } | null }) {
  const proposedTitle = (request.proposed as { title?: unknown } | null)?.title;
  const explicitTitle = request.schedule?.title ?? (typeof proposedTitle === 'string' ? proposedTitle : null);
  return {
    explicitTitle,
    renderTitle: explicitTitle
      ? undefined
      : (locale: UiLanguage) => serverTranslator(locale).t('server.pushOwnerCardScheduleDefaultTitle'),
    renderBody: (locale: UiLanguage) =>
      serverTranslator(locale).t(request.kind === 'CREATE' ? 'server.pushOwnerCardScheduleCreate' : 'server.pushOwnerCardScheduleUpdate'),
  };
}

/** A push payload string, or a builder called once per distinct resolved device `UiLanguage`. */
export type PushPayloadBuilder = string | ((locale: UiLanguage) => string);

/**
 * The sessions that can hold a card raised outside a dispatched turn, which that work leaves parked
 * (docs/session-three-state-design.md §11.3 item 2): the engine's own turn, or a runner-hosted process still up. The
 * process is read off `runningBgShells`, the set `abandoned-approvals.ts` collects a job's card on, not
 * `runningBgJobs`: a card is answerable exactly while the reap would leave it, and the badge rings for no other.
 */
const OUTSIDE_TURN_CARD_SESSIONS: Prisma.SessionWhereInput = {
  OR: [{ AND: [turnStateFilter([null]), ENGINE_TURN.where] }, { runningBgShells: { isEmpty: false } }],
};

/**
 * The cards of such a session somebody still has to answer, on the readers `SessionsService.stillBeingAsked` names: a
 * card that names a background job while that job is in the session's set (`readByLiveBackgroundJob`), and one that
 * names none while the engine's own turn is generating. A job's card whose job has ended is the reap's, never counted.
 * SubAgent cards are the subagent half's and are not selected here.
 */
function outsideTurnCards<T extends { backgroundJobId?: string | null; toolUseId?: string | null }>(
  session: Parameters<typeof isSessionGenerating>[0] & {
    runningBgShells?: readonly string[] | null;
    approvals?: readonly T[] | null;
  },
): T[] {
  const generating = isSessionGenerating(session);
  return (session.approvals ?? []).filter((card) =>
    card.backgroundJobId == null
      ? generating
      : readByLiveBackgroundJob({ backgroundJobId: card.backgroundJobId }, session.runningBgShells ?? []));
}

/**
 * Shared reminder eligibility and reconciliation, with independent transports: APNs, FCM, and the account's own chat
 * bots (chat-transport.ts): its Feishu app (docs/feishu-bot-design.md §6.1) and its DingTalk app
 * (docs/design/dingtalk-bot.md §6). Every alert below decides once whether and when to ring, with the same claims for all
 * of them; a channel that fails never costs another one its delivery.
 */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  private readonly teamId?: string;
  private readonly bundleId: string;
  private readonly apnsCredentials: Partial<Record<ApnsEnvironment, ApnsCredentials>> = {};
  private readonly blockedApnsEnvironments = new Set<ApnsEnvironment>();
  private readonly fcm: FcmTransport;
  private readonly web: WebPushTransport;
  // Per account and person (`badgeKey`), the "needs you" state last pushed to that person's devices, so a reconcile pushes only on a
  // real change and can tell iOS which sessions' banners to clear. In-memory/per-replica; pushes are
  // idempotent so a rare cross-replica double-send is harmless. See docs/cross-platform-badge-sync.md.
  private readonly badgeState = new Map<string, BadgeState>();
  /** Whether an account is a team, which never changes. */
  private readonly teams = new Map<string, boolean>();
  private readonly syncTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly chatTransports: ChatTransport[] = [];
  /** Chat alerts started in the background and not settled yet (`background`). */
  private readonly chatInFlight = new Set<Promise<unknown>>();
  /** How long an alert quoting an agent's words waits for its card's translation (decision 3A of 'Translate every
   *  owner card'): the translation timeout. A field so specs can shorten it. */
  translationWaitMs = TRANSLATION_TIMEOUT_MS;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
    @Optional() private readonly feishu?: FeishuTransport,
    @Optional() private readonly moduleRef?: ModuleRef,
  ) {
    if (feishu) this.useChat(new FeishuChatTransport(feishu));
    this.teamId = config.get<string>('APNS_TEAM_ID');
    this.bundleId = config.get<string>('APNS_BUNDLE_ID') ?? 'io.orbitd.app';
    for (const environment of ['production', 'sandbox'] as const) {
      const prefix = `APNS_${environment.toUpperCase()}`;
      const specificKey = config.get<string>(`${prefix}_KEY`);
      const specificKeyId = config.get<string>(`${prefix}_KEY_ID`);
      // A partial override must not pair one key's contents with another key's identifier.
      const overridden = Boolean(specificKey || specificKeyId);
      const b64 = overridden ? specificKey : config.get<string>('APNS_KEY');
      const keyId = overridden ? specificKeyId : config.get<string>('APNS_KEY_ID');
      if (this.teamId && b64 && keyId) {
        this.apnsCredentials[environment] = { keyId, p8: Buffer.from(b64, 'base64').toString('utf8') };
      }
    }
    this.fcm = new FcmTransport(config);
    this.web = new WebPushTransport(config);
    if (!this.apnsEnabled) this.log.warn('APNs not configured — iOS pushes disabled');
    if (!this.fcm.enabled) this.log.warn('FCM not configured — Android pushes disabled');
    if (!this.web.enabled) this.log.warn('Web Push not configured — browser pushes disabled');
  }

  /** Alerts go to this bot too from now on. The DingTalk module, which PushModule cannot import, registers itself so. */
  useChat(transport: ChatTransport): void {
    this.chatTransports.push(transport);
  }

  private get apnsEnabled(): boolean {
    return Object.keys(this.apnsCredentials).length > 0;
  }

  /** Some device transport (APNs, FCM or Web Push) is configured. */
  private get devicePushEnabled(): boolean {
    return this.apnsEnabled || this.fcm.enabled || this.web.enabled;
  }

  /**
   * Start a chat alert without waiting for it. A transport never throws, and with a Feishu outage one card can take
   * its three attempts and their waits (§6.3): a caller that awaits an alert — the watch delivery drain, a request — must
   * not be held by that, nor see APNs/FCM wait on it. Only notifyAgentMessage, which reports whether a bot took it, awaits.
   */
  private background(work: Promise<unknown>): void {
    const tracked = work.catch(() => undefined).finally(() => this.chatInFlight.delete(tracked));
    this.chatInFlight.add(tracked);
  }

  /** Resolves once every chat alert started so far has been sent, updated or given up on (specs; a drain at shutdown). */
  async feishuIdle(): Promise<void> {
    while (this.chatInFlight.size > 0) await Promise.allSettled([...this.chatInFlight]);
  }

  /** APNs, FCM or a chat bot can carry an alert (§6.1). Whether this account has a device or a bound app is `channels`'. */
  private get enabled(): boolean {
    return this.devicePushEnabled || this.chatTransports.length > 0;
  }

  /** Read the account's preferences JSON, or null when unavailable in a minimal test stub. */
  private async readUserPreferences(ownerId: string): Promise<unknown> {
    if (!this.prisma?.user?.findUnique) return null;
    const user = await this.prisma.user.findUnique({ where: { id: ownerId }, select: { preferences: true } });
    return user?.preferences ?? null;
  }

  /** Account-level locale for channel-less / Feishu alerts (explicit uiLanguage, else latest ClientVersion.locale, else 'en'). */
  private async accountLocale(ownerId: string, knownPreferences?: unknown): Promise<UiLanguage> {
    return resolveAccountLocale(this.prisma, ownerId, knownPreferences);
  }

  /**
   * Where an alert about `ownerId`'s work reaches `personId`: their own devices, and the chat bots that carry alerts to
   * them ("Send alerts to Feishu" / "Send alerts to DingTalk" on). A personal account's person is its owner. In a team it
   * is whoever the work waits on (docs/team-design.md §8.2): somebody who left, or who only looks on (unless `viewers`),
   * is told nothing.
   */
  private async channels(
    ownerId: string,
    personId = ownerId,
    viewers = false,
    knownPreferences?: unknown,
  ): Promise<{ tokens: PushToken[]; chats: TeamChatChannel[]; preferences?: unknown }> {
    const accounts = await this.accountsOf(personId, viewers);
    const account = accounts.find((a) => a.id === ownerId);
    if (personId !== ownerId && !account) return { tokens: [], chats: [] };
    const personal = personId === ownerId && !(await this.isTeam(ownerId));
    const [tokens, chats, preferences] = await Promise.all([
      this.targets(personId),
      personal
        ? Promise.all<TeamChatChannel | null>(this.chatTransports.map((transport) => transport.channel(ownerId)))
        : personId !== ownerId
          ? [await this.teamFeishuChannel(ownerId, personId)]
          : ([] as Array<TeamChatChannel | null>),
      knownPreferences !== undefined ? knownPreferences : this.readUserPreferences(personId),
    ]);
    return {
      tokens: account && accounts.length > 1 ? tokens.map((token) => ({ ...token, account })) : tokens,
      chats: chats.filter((chat): chat is TeamChatChannel => chat !== null),
      preferences,
    };
  }

  private async teamFeishuChannel(ownerId: string, personId: string): Promise<TeamChatChannel | null> {
    if (!this.feishu) return null;
    const target = await this.feishu.target(ownerId, personId);
    if (!target?.alertsInFeishu) return null;
    const channel = new FeishuChannel(this.feishu, target);
    const feishu = this.feishu;
    return {
      transport: 'feishu',
      approvalRaised: (approval) => channel.approvalRaised(approval),
      joinTeamStretch: (sessionId, approvalId, elsewhere) => feishu.joinApprovalStretch(target, sessionId, approvalId, elsewhere),
      alert: (alert) => channel.alert(alert),
    };
  }

  /**
   * The accounts something can wait on this person in: every one they are in and, unless `viewers`, not a VIEWER of. None on a failed read,
   * so an alert is sent without an account's name, and a badge without the other accounts, rather than not at all.
   */
  private async accountsOf(personId: string, viewers = false): Promise<PushAccount[]> {
    if (!this.prisma?.accountMember?.findMany) return [];
    try {
      const rows = await this.prisma.accountMember.findMany({
        where: { userId: personId, removedAt: null, ...(viewers ? {} : { role: { not: 'VIEWER' } }) },
        select: { account: { select: { id: true, name: true } } },
      });
      return rows.map((row) => row.account);
    } catch (err) {
      this.log.warn(`reading a person's accounts failed: ${(err as Error).message}`);
      return [];
    }
  }

  private async isTeam(ownerId: string): Promise<boolean> {
    const known = this.teams.get(ownerId);
    if (known !== undefined) return known;
    if (!this.prisma?.account?.findUnique) return false;
    try {
      const account = await this.prisma.account.findUnique({ where: { id: ownerId }, select: { kind: true } });
      if (account) this.teams.set(ownerId, account.kind === 'TEAM');
      return account?.kind === 'TEAM';
    } catch (err) {
      // Read as a person's own: in a team that is an id no device is registered to, so nobody is told by mistake.
      this.log.warn(`reading an account's kind failed: ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * Who an alert about this work goes to: a personal account's owner, and in a team the one the work answers to
   * (docs/team-design.md §5), never the whole team. The account's own id, which reaches nobody, where nobody is named.
   */
  private async answersFor(ownerId: string, work: WorkRef): Promise<string> {
    if (!(await this.isTeam(ownerId))) return ownerId;
    return (await answerersOf(this.prisma, ownerId, [work]))[0] ?? ownerId;
  }

  /**
   * Whom an alert about a card reaches, by the card's id (docs/team-design.md §5): a personal account's owner, and in a
   * team whoever answers it, who for one about the team's own resources is each admin (owner-requests/request-deciders.ts).
   * With no card, the one `work` answers to. `asker` is for somebody who does not see that work: they are told who asks,
   * and nothing that leads there (§7.3).
   */
  private async cardReaches(ownerId: string, cardId: string | null, work: WorkRef): Promise<Array<{ person: string; asker: string | null; tokens: PushToken[]; chats: TeamChatChannel[]; preferences?: unknown }>> {
    const reached = await Promise.all((await this.answering(ownerId, cardId, work)).map(async (person) => ({
      person, asker: await this.unseenAsker(ownerId, person, work), ...await this.channels(ownerId, person),
    })));
    return reached.filter(({ tokens, chats }) => tokens.length > 0 || chats.length > 0);
  }

  private async answering(ownerId: string, cardId: string | null, work: WorkRef): Promise<string[]> {
    if (!(await this.isTeam(ownerId))) return [ownerId];
    const by = cardId ? (await decidersOf(this.prisma, ownerId, [cardId])).get(cardId) : undefined;
    if (by === 'ADMINS') return adminsOf(this.prisma, ownerId);
    return [by ? by.personId : (await answerersOf(this.prisma, ownerId, [work]))[0]].flatMap((person) => person ?? []);
  }

  /** The name of the member this work answers to, for somebody who does not see it; null for one who does. */
  private async unseenAsker(ownerId: string, personId: string, work: WorkRef): Promise<string | null> {
    const ids = Object.values(work).flatMap((id: string | null | undefined) => id ?? []);
    if (personId === ownerId || (await hiddenWork(this.prisma, { ownerId, people: [personId] }, ids)).size === 0) return null;
    const [asker] = await answerersOf(this.prisma, ownerId, [work]);
    return (asker && (await this.prisma.user.findUnique({ where: { id: asker }, select: { name: true } }))?.name) || 'A member';
  }

  /**
   * The badge an alert carries, recorded so a follow-up reconcile does not send it again. In a team, the ids a member's
   * earlier alerts carry stay recorded: whether one still waits under another id is the reconcile's to read.
   */
  private async alertBadge(ownerId: string, personId: string, ids: string[]): Promise<number> {
    const key = badgeKey(ownerId, personId);
    const earlier = personId === ownerId ? [] : this.badgeState.get(key)?.sessions ?? [];
    this.badgeState.set(key, { badge: ids.length, sessions: new Set([...ids, ...earlier]) });
    return this.appBadge(ownerId, personId, ids.length);
  }

  /** The app's badge: the `here` conversations waiting on the person in this account, and those in their other accounts. */
  private async appBadge(ownerId: string, personId: string, here: number): Promise<number> {
    const others = (await this.accountsOf(personId)).filter((account) => account.id !== ownerId);
    const counts = await Promise.all(others.map((account) => this.needsYouSessions({ ownerId: account.id, people: [personId] }).then((ids) => ids.length)));
    return counts.reduce((sum, count) => sum + count, here);
  }

  /** An alert in §6.1's last row, to every bot: its kind in words, the push's title, and its body. */
  private async chatOther(
    chats: ChatChannel[],
    input: {
      kind: string; title: string; body: string; collapseId?: string;
      sessionId?: string | null; projectId?: string | null; taskId?: string | null;
    },
    locale: UiLanguage = 'en',
  ): Promise<void> {
    const { kind, ...alert } = input;
    const housekeeping = HOUSEKEEPING_KINDS.has(kind) ? { housekeeping: true as const } : {};
    await Promise.all(chats.map((chat) => chat.alert({ kind: 'other', event: kind, eventLabel: chatEventLabel(kind, locale), ...alert, ...housekeeping })));
  }

  /** `chatOther` with the title, body and kind an APNs payload built above already carries. */
  private chatOfPush(chats: ChatChannel[], body: string, locale: UiLanguage = 'en'): Promise<void> {
    const payload = JSON.parse(body) as { aps: { alert: { title: string; body: string } }; kind: string };
    return this.chatOther(chats, { kind: payload.kind, title: payload.aps.alert.title, body: payload.aps.alert.body }, locale);
  }

  /**
   * A card's translation into the owner's language, for an alert that quotes it (decision 3A of 'Translate every
   * owner card'): with the owner's translation on, waited for up to `translationWaitMs` — the card's translation job
   * on this process wakes the wait when it has tried (card-translation-wait.ts) — and null when it failed or was not
   * ready in time, so the alert goes out in the original. With translation off, null at once: nothing waits.
   * `read` answers the card's stored `translation`, or null when there is nothing to wait for (gone, no text).
   */
  private async cardTranslation<T>(
    person: string,
    card: string,
    read: () => Promise<{ translation: unknown } | null>,
  ): Promise<T | null> {
    const langs = await translationLanguages(this.prisma, person).catch(() => null);
    if (!langs) return null;
    const ready = (row: { translation: unknown } | null): boolean =>
      !!translationInto(row?.translation, langs.owner);
    // Waiting starts before the read, so a translation stored in between still wakes it.
    const wait = waitForCardTranslation(card, langs.owner, this.translationWaitMs);
    try {
      let row = await read();
      if (row && !ready(row)) {
        await wait.settled;
        row = await read();
      }
      const translation = translationInto(row?.translation, langs.owner);
      return translation && !translation.failed ? (translation as T) : null;
    } finally {
      wait.cancel();
    }
  }

  private async targets(ownerId: string): Promise<DeviceToken[]> {
    if (!this.devicePushEnabled) return [];
    return this.withLiveSession(await this.prisma.deviceToken.findMany({ where: { userId: ownerId, OR: [
      ...(this.apnsEnabled ? [{ platform: 'ios', bundleId: this.bundleId,
        environment: { in: ['production', 'sandbox'] } }] : []),
      ...(this.fcm.enabled ? [{ platform: 'android', bundleId: this.fcm.packageName,
        environment: 'production' }] : []),
      ...(this.web.enabled ? [{ platform: 'web', bundleId: 'web', environment: 'production' }] : []),
    ] } }));
  }

  /**
   * The registrations whose login session has not ended (docs/push-login-session-design.md): one of
   * its refresh tokens is unrevoked and unexpired. A sign-out, reuse detection or 30 days without a
   * refresh ends it, whether or not the device got its unregister through. A row that names no
   * session predates them and stays.
   */
  private async withLiveSession(rows: DeviceToken[]): Promise<DeviceToken[]> {
    const named = [...new Set(rows.flatMap((row) => (row.loginSessionId ? [row.loginSessionId] : [])))];
    if (named.length === 0) return rows;
    const live = new Set((await this.prisma.refreshToken.findMany({
      where: { loginSessionId: { in: named }, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { loginSessionId: true },
    })).map((token) => token.loginSessionId));
    return rows.filter((row) => !row.loginSessionId || live.has(row.loginSessionId));
  }

  /**
   * Tell the session's owner a tool approval is pending. Fire-and-forget: callers `void` this so a
   * slow/failed APNs round-trip never blocks the runner request that created the approval.
   */
  async notifyApprovalRequest(sessionId: string, approvalId: string, toolName: string, coordinatorFallback = false): Promise<void> {
    if (!this.enabled) return;
    try {
      const gates = { completedAt: null, archivedAt: null, deletedAt: null, cancelRequestedAt: null };
      const select = { title: true, ownerId: true, notificationsMuted: true, notifyNeedsYou: true, runSource: true };
      const session = await this.prisma.session.findFirst({
        where: {
          id: sessionId,
          // A running turn asks, and so does a SubAgent still running after its parent's turn ended
          // (docs/subagent-design.md §5.3); the "needs you" set below decides whether this card is one.
          OR: [turnStateFilter(['IN_FLIGHT']), { runningSubagents: { isEmpty: false } }],
          ...gates,
        },
        select,
      }) ?? await this.prisma.session.findFirst({
        // And so does work outside a dispatched turn, on a session still at AWAITING_INPUT: a background job, or a turn
        // the engine started itself (docs/session-three-state-design.md §11.3 item 2). Asked second, and only when the
        // first finds nothing, so the ordinary RUNNING approval still costs one read.
        where: { id: sessionId, ...OUTSIDE_TURN_CARD_SESSIONS, ...gates },
        select,
      });
      if (!session) return;
      // A scheduled task's run rings through its Waiting on you item instead (schedules/schedule-attention.ts).
      if (session.runSource === 'SCHEDULE') return;
      // The session's own switches (Settings → Notifications): muted silences it, and 'off' turns this alert off. There
      // is no account preference for it, so inherit keeps it on. Decided before the stretch is claimed, so a silenced
      // approval leaves `alerted_approval_at` where it was, and the next stretch still rings once the switch is back.
      // They are the switches of those who see the session, so one who does not is told of its card all the same.
      const silenced = session.notificationsMuted || session.notifyNeedsYou === 'off';
      if (silenced && !(await this.isTeam(session.ownerId))) return;

      // App-icon badge = the owner's sessions that need a reply (the authoritative count, shared
      // with the in-app "needs you" list and the silent sync below). Record it so a follow-up
      // reconcile won't re-push this same value. See docs/cross-platform-badge-sync.md.
      // In a team, whoever answers it (docs/team-design.md §5, sessions/card-deciders.ts), and nobody else.
      const { people, elsewhere } = await this.approvalGoesTo(session.ownerId, sessionId, approvalId);
      const told: Array<{ person: string; tokens: PushToken[]; chats: TeamChatChannel[]; badge: number; asker: string | null; preferences?: unknown }> = [];
      for (const person of people) {
        const ids = await this.needsYouSessions({ ownerId: session.ownerId, people: [person] });
        // Completion can race this fire-and-forget path after the approval is created. Requiring the
        // target to remain in the authoritative set prevents a stale alert from being delivered.
        const sees = ids.includes(sessionId);
        if (sees ? silenced : !ids.includes(approvalId)) continue;
        const { tokens, chats, preferences } = await this.channels(session.ownerId, person);
        if (tokens.length === 0 && chats.length === 0) continue;
        told.push({
          person, tokens, chats, badge: await this.alertBadge(session.ownerId, person, ids),
          asker: sees ? null : await this.unseenAsker(session.ownerId, person, { sessionId }), preferences,
        });
      }
      if (told.length === 0) return;
      // A turn asking permission for several tools at once creates an approval apiece, and each one
      // lands here. The badge counts sessions, so it hasn't moved, and the app coalesces them into a
      // single "N pending" row — only the alerts didn't coalesce, so a parallel tool call rang the
      // phone once per tool. Alert on the session's 0 → pending edge, which is the transition the
      // clients notify on too (SessionDelta.diff). Decided on the session row, not in this process's
      // memory: the approvals of one turn can reach different apiservers, and each used to ring once.
      const opensStretch = coordinatorFallback || (await this.claimApprovalAlert(sessionId, approvalId, elsewhere));
      if (!opensStretch) {
        // A bot shows each approval of the stretch (Feishu adds it to the stretch's card, DingTalk sends a card per approval).
        for (const { person, chats, asker } of told) {
          if (asker) continue;
          for (const chat of chats) {
            this.background(chat.joinTeamStretch && elsewhere.length > 0
              ? chat.joinTeamStretch(sessionId, approvalId, elsewhere)
              : chat.approvalRaised({
                sessionId, approvalId, opensStretch: false, coordinatorFallback,
                translated: () => this.approvalTranslation(person, approvalId),
              }));
          }
        }
        return;
      }
      for (const { person, tokens, chats, badge, asker, preferences } of told) {
        if (asker) {
          const alert = { title: `${asker} asks`, body: `Needs your reply · ${toolName}` };
          const collapseId = `approval-${approvalId}`;
          if (chats.length > 0) {
            const locale = await this.accountLocale(person, preferences);
            this.background(this.chatOther(chats, { kind: 'approval', ...alert, collapseId }, locale));
          }
          await this.deliver(tokens, JSON.stringify({ aps: { alert, sound: 'default', badge }, approvalID: approvalId, kind: 'approval' }), 'alert', '10', collapseId);
          continue;
        }
      const buildPayload = (locale: UiLanguage) => {
        const { t } = serverTranslator(locale);
        const bodyText = coordinatorFallback
          ? t('server.pushApprovalBodyFallback', { toolName })
          : t('server.pushApprovalBody', { toolName });
        return JSON.stringify({
          aps: {
            alert: { title: session.title || 'Orbit', body: bodyText },
            sound: 'default',
            badge,
            category: 'ORBIT_APPROVAL', // matches OrbitKit Notifications.approvalCategory
            'thread-id': sessionId,
          },
          sessionID: sessionId, // OrbitKit Notifications.keySession — routes the tap to this session
          kind: 'approval',
        });
      };

      for (const chat of chats) {
        this.background(chat.approvalRaised({
          sessionId, approvalId, opensStretch: true, coordinatorFallback,
          translated: () => this.approvalTranslation(person, approvalId),
        }));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', undefined, preferences);
      }
    } catch (err) {
      this.log.warn(`push notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Who an approval is announced to: a personal account's owner, and in a team the one who answers it, or every admin for
   * one about the team's own resources. `elsewhere` are the session's other approvals that somebody else answers: each
   * member's are a stretch of their own (claimApprovalAlert).
   */
  private async approvalGoesTo(ownerId: string, sessionId: string, approvalId: string): Promise<{ people: string[]; elsewhere: string[] }> {
    if (!(await this.isTeam(ownerId))) return { people: [ownerId], elsewhere: [] };
    const asked = await this.prisma.approval.findUnique({ where: { id: approvalId }, select: { createdAt: true } });
    if (!asked) return { people: [], elsewhere: [] };
    const near = await this.prisma.approval.findMany({
      where: { sessionId, OR: [{ id: approvalId }, { status: 'PENDING' }, { decidedAt: { gt: asked.createdAt } }] }, select: { id: true },
    });
    const deciders = await decidersOf(this.prisma, ownerId, near.map(({ id }) => id));
    const answers = (id: string) => {
      const by = deciders.get(id);
      return by === 'ADMINS' ? 'ADMINS' : by?.personId ?? '';
    };
    const to = answers(approvalId);
    return {
      people: to === 'ADMINS' ? await adminsOf(this.prisma, ownerId) : to ? [to] : [],
      elsewhere: near.map(({ id }) => id).filter((id) => answers(id) !== to),
    };
  }

  /** Waits (cardTranslation) for an approval card's translation, when it has words to translate. */
  private async approvalTranslation(person: string, approvalId: string): Promise<void> {
    await this.cardTranslation(person, `approval:${approvalId}`, async () => {
      const approval = await this.prisma.approval.findFirst({
        where: { id: approvalId, status: 'PENDING' },
        select: { input: true, toolName: true, translation: true },
      });
      return approval && cardHasText(approval.input, approval.toolName) ? { translation: approval.translation } : null;
    });
  }

  /**
   * Whether this approval is the session's 0 → pending edge and nobody has rung for it yet; true
   * claims the alert. Decided on the session row, so one turn's approvals ring once between every
   * apiserver that took them:
   *
   *   - The approval opens a stretch of pending approvals when no other approval of the session was
   *     pending as it was asked: none asked before it (by created_at, then id) is still pending, or
   *     was answered after it was asked.
   *   - `alerted_approval_at` is the created_at of the approval the last alert was for, and only
   *     moves forward. A stretch's first approval is asked after every earlier stretch's, so it is
   *     past that mark unless its own stretch has rung already. That is what stops a second alert
   *     when two approvals of one stretch both look like its first: the one asked first had not
   *     committed yet when the other was decided.
   *
   * The row lock comes first and the decision after it, in a statement of its own, so each decision
   * reads every approval committed before it held the lock: of two approvals asked together,
   * whichever is decided second sees the other.
   *
   * In a team, the approvals another member answers (`elsewhere`) are none of this one's stretch, and neither is a mark
   * one of theirs left.
   */
  private async claimApprovalAlert(sessionId: string, approvalId: string, elsewhere: readonly string[] = []): Promise<boolean> {
    return withTransactionRetry(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT 1 FROM "session" WHERE "id" = ${sessionId}::uuid FOR NO KEY UPDATE`;
      const candidates = await tx.approval.findMany({ where: { sessionId, toolName: 'AskUserQuestion', status: 'PENDING' }, select: { id: true, toolName: true } });
      const holds = await questionHolds(tx, candidates.map(a => a.id));
      const held = [...[...holds].filter(([, h]) => h?.place === 'HELD').map(([id]) => id), ...elsewhere];
      const claimed = await tx.$executeRaw`
        UPDATE "session" AS s SET "alerted_approval_at" = GREATEST(s."alerted_approval_at", x."created_at")
          FROM "approval" AS x
         WHERE s."id" = ${sessionId}::uuid AND x."id" = ${approvalId}::uuid AND x."session_id" = s."id"
           AND (s."alerted_approval_at" IS NULL OR s."alerted_approval_at" < x."created_at"
             OR EXISTS (SELECT 1 FROM "approval" AS o
                         WHERE o."id" = ANY(${[...elsewhere]}::uuid[]) AND o."created_at" = s."alerted_approval_at"))
           AND NOT EXISTS (
             SELECT 1 FROM "approval" AS a
              WHERE a."session_id" = s."id" AND a."id" <> x."id"
                AND (a."created_at", a."id") < (x."created_at", x."id")
                AND NOT (a."id" = ANY(${held}::uuid[]))
                AND a."decided_credential_kind" IS DISTINCT FROM 'COORDINATOR'
                AND (a."status" = 'PENDING' OR a."decided_at" > x."created_at"))`;
      return claimed === 1;
    }, loggedRetry(this.log, 'push.claimApprovalAlert'));
  }

  /**
   * Tell a runner's owner that one of its engines just lost its sign-in. Edge-triggered by the
   * heartbeat (the engine reported `yes` and now reports `no`), so one sign-out is one alert
   * rather than one per beat for as long as it lasts.
   *
   * Worth its own push because nothing else tells them: the engine's stored credential can be
   * cleared while no session is running (a failed OAuth refresh does exactly this), and the
   * runner keeps heartbeating perfectly well without it. Today the first sign is a session
   * refusing to start, which can be hours later.
   *
   * No badge: that count means "sessions needing your reply" and this isn't one. Fire-and-forget,
   * like notifyApprovalRequest — a slow APNs round-trip must never hold up a heartbeat.
   */
  async notifyEngineSignedOut(runnerId: string, engine: LoginEngine): Promise<void> {
    if (!this.enabled) return;
    try {
      const runner = await this.prisma.runner.findUnique({
        where: { id: runnerId },
        select: { name: true, displayName: true, ownerId: true },
      });
      if (!runner) return;
      const { tokens, chats, preferences } = await this.channels(runner.ownerId);
      if (tokens.length === 0 && chats.length === 0) return;
      const alertFor = (locale: UiLanguage) => ({
        title: runner.displayName || runner.name || 'Orbit',
        body: serverTranslator(locale).t('server.pushEngineSignedOut', { engine: ENGINE_LABELS[engine] }),
      });
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: {
          alert: alertFor(locale),
          sound: 'default',
          'thread-id': `runner-${runnerId}`,
        },
        // No sessionID: the clients route a tap by that key and correctly ignore payloads
        // without one (see OrbitKit Notifications), which is what we want — this alert is
        // about the machine, not any one session.
        runnerID: runnerId,
        engine,
        kind: 'engine-signed-out',
      });

      if (chats.length > 0) {
        const locale = await this.accountLocale(runner.ownerId, preferences);
        this.background(this.chatOther(chats, { kind: 'engine-signed-out', ...alertFor(locale) }, locale));
      }

      await this.deliver(tokens, buildPayload, 'alert', '10', undefined, preferences);
    } catch (err) {
      this.log.warn(`engine sign-out notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * An account refused runs and needs the owner (docs/routing-account-health-design.md §8). Sent once per state change
   * by AccountHealthService.recordFailure, which decides when; this only says it. Title: the runner's name (or a key's
   * provider label). Same shape as notifyEngineSignedOut: no badge, no session id, thread `runner-<id>`; a key has no
   * runner, so its thread is `account-<subjectKey>`. The payload carries what a client needs to open the account row and
   * to call `POST /account-health/:id/check` from it: `accountHealthID`, `subjectKey`, `failureKind`, `blockedUntil`.
   */
  async notifyAccountNeedsAction(ownerId: string, alert: AccountNeedsAction): Promise<void> {
    if (!this.enabled) return;
    try {
      const subject = await accountSubjectNames(this.prisma, ownerId, alert.subjectKey);
      const { tokens, chats, preferences } = await this.channels(ownerId);
      if (tokens.length === 0 && chats.length === 0) return;
      const textFor = (locale: UiLanguage) => ({
        title: subject.title,
        body: accountNeedsActionBody({ product: subject.product, kind: alert.kind, said: alert.said, trips: alert.trips }, locale),
      });
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: { alert: textFor(locale), sound: 'default', 'thread-id': subject.runnerId ? `runner-${subject.runnerId}` : `account-${alert.subjectKey}` },
        kind: 'account-needs-action',
        ...(subject.runnerId ? { runnerID: subject.runnerId } : {}),
        accountHealthID: alert.rowId,
        subjectKey: alert.subjectKey,
        failureKind: alert.kind,
        ...(alert.blockedUntil ? { blockedUntil: alert.blockedUntil.toISOString() } : {}),
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(ownerId, preferences);
        this.background(this.chatOther(chats, { kind: 'account-needs-action', ...textFor(locale) }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', undefined, preferences);
    } catch (err) {
      this.log.warn(`account needs action notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell a runner's owner that Claude Code can no longer use Anthropic there: a confirmed flip put the machine's Claude
   * connection to Anthropic in `region`, where Anthropic does not offer Claude (docs/claude-region-check-contract.md
   * §10, board 04 "push (flip)"). Edge-triggered by the check route on the blocked check that takes blockedChecks to 2,
   * so one flip is one alert, never one per check, and a machine is told of at most one flip in 24 hours. From then on its Anthropic-bound Claude sessions wait in the queue
   * and its running ones stop, and this is the only thing that says so before somebody finds one waiting.
   *
   * About the machine, as notifyEngineSignedOut is: no badge and no sessionID, and a tap opens the runner.
   * Fire-and-forget: the check route `void`s it.
   */
  async notifyClaudeRegionBlocked(runnerId: string, region: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const runner = await this.prisma.runner.findUnique({
        where: { id: runnerId },
        select: { name: true, displayName: true, ownerId: true },
      });
      if (!runner) return;
      const { tokens, chats, preferences } = await this.channels(runner.ownerId);
      if (tokens.length === 0 && chats.length === 0) return;
      const alertFor = (locale: UiLanguage) => ({
        title: runner.displayName || runner.name || 'Orbit',
        body: claudeRegionPushBody(regionMachineName(runner), region, locale),
      });
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: {
          alert: alertFor(locale),
          sound: 'default',
          'thread-id': `runner-${runnerId}`,
        },
        runnerID: runnerId,
        engine: AgentProvider.CLAUDE,
        kind: 'claude-region-blocked',
      });

      if (chats.length > 0) {
        const locale = await this.accountLocale(runner.ownerId, preferences);
        this.background(this.chatOther(chats, { kind: 'claude-region-blocked', ...alertFor(locale) }, locale));
      }

      await this.deliver(tokens, buildPayload, 'alert', '10', undefined, preferences);
    } catch (err) {
      this.log.warn(`Claude region notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell a runner's owner that it went offline without signing off, or that a runner they were told so about is back
   * (ReaperService.alertRunnerPresence decides when, once each). About the machine, as notifyEngineSignedOut is: no
   * badge and no sessionID, and a tap opens the runner. Both carry one collapse id, so "back online" takes the place of
   * "offline" on a device that still shows it.
   */
  async notifyRunnerPresence(runnerId: string, presence: 'offline' | 'online'): Promise<void> {
    if (!this.enabled) return;
    try {
      const runner = await this.prisma.runner.findUnique({
        where: { id: runnerId },
        select: { name: true, displayName: true, ownerId: true },
      });
      if (!runner) return;
      const { tokens, chats, preferences } = await this.channels(runner.ownerId);
      if (tokens.length === 0 && chats.length === 0) return;
      const alertFor = (locale: UiLanguage) => ({
        title: runner.displayName || runner.name || 'Orbit',
        body: runnerPresencePushBody(runner, presence, locale),
      });
      const kind = presence === 'offline' ? RUNNER_OFFLINE_PUSH_KIND : RUNNER_ONLINE_PUSH_KIND;
      const collapseId = `runner-presence-${runnerId}`;
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: { alert: alertFor(locale), sound: 'default', 'thread-id': `runner-${runnerId}` },
        runnerID: runnerId,
        kind,
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(runner.ownerId, preferences);
        this.background(this.chatOther(chats, { kind, ...alertFor(locale), collapseId }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', collapseId, preferences);
    } catch (err) {
      this.log.warn(`runner ${presence} notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell a session's owner that it just settled — the run finished, or failed for good.
   *
   * The approval push covers the one case where an agent is blocked on you; this covers the
   * other reason you'd want your phone to ring, which until now only the macOS shell had (it
   * derives the same event locally from its Open-list polling — see OrbitKit `SessionDelta`).
   * On iOS nothing arrived at all: a task that ran for forty minutes finished in silence, and
   * a run that died to a provider error was invisible until you next opened the app.
   *
   * Deliberately narrow, because the interrupt budget is per-person while the number of agents
   * running is not: `settleAlert` announces only what happened on its own and is really over.
   * The alert says what the session's recap says whenever one has been written — read at this
   * moment, off the row, so it reflects whichever pass had landed by the time the settlement
   * fired; that decision is `settleAlert`'s, not this method's.
   * Called on the STATUS event the runner/reaper mark `final` — the one signal that fires
   * exactly once per finalization — and again when auto-retry gives up, which settles a
   * failure without moving the row's status.
   *
   * Fire-and-forget, like the others: callers `void` this.
   */
  async notifySessionSettled(sessionId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const session = await this.prisma.session.findUnique({
        where: { id: sessionId },
        select: {
          title: true,
          ownerId: true,
          ...RELEASE_FACTS_SELECT,
          retryAt: true,
          completedAt: true,
          deletedAt: true,
          ...SESSION_FAILURE_COPY_SELECT,
          // The rolling recap, when one has been written: `settleAlert` prefers it over the
          // rules line, and falls back to that line when it is null.
          recapText: true,
          notificationsMuted: true,
          notifyTurnFinished: true,
          owner: { select: { user: { select: { preferences: true } } } },
          runSource: true,
          parentSessionId: true,
          coordinatorForProject: { select: { id: true } },
          task: { select: { projectId: true } },
        },
      });
      if (!session) return;
      // A scheduled task's run is not a conversation anybody waits on: what it found or how it failed is told by
      // §7.3's rules (notifySchedule), and a run with nothing new rings nobody.
      if (session.runSource === 'SCHEDULE') return;
      const failure = session.lastTurnOutcome === 'FAILED' ? await sessionFailureCopyInput(this.prisma, session) : null;
      const alert = settleAlert({ ...session, failure });
      if (!alert) return;
      // Muted silences the session; its own 'on' or 'off' wins over the account's switch; inherit (null) reads that.
      if (session.notificationsMuted || session.notifyTurnFinished === 'off') return;
      // Only a session its owner started rings by default: one an agent or a coordinator started is read by
      // whoever started it, and a project's end is told by its own push (notifyProjectDone). The session's
      // own 'on' is the owner asking for this one anyway.
      if (session.notifyTurnFinished !== 'on' && !ownerStarted(session)) return;
      const person = await this.repliesTo(session.ownerId, sessionId);
      const preferences = person === session.ownerId
        ? session.owner.user?.preferences
        : (await this.prisma.user.findUnique({ where: { id: person }, select: { preferences: true } }))?.preferences;
      const prefs = (preferences ?? {}) as { notifySessionFinished?: boolean };
      if (session.notifyTurnFinished !== 'on' && prefs.notifySessionFinished === false) return;
      const { tokens, chats } = await this.channels(session.ownerId, person, false, preferences ?? null);
      if (tokens.length === 0 && chats.length === 0) return;

      const buildPayload = (locale: UiLanguage) => {
        const localized = settleAlert({ ...session, failure }, locale) ?? alert;
        return JSON.stringify({
          aps: {
            alert: { title: session.title || 'Orbit', body: localized.body },
            sound: 'default',
            // Registered by the clients with a Reply action (OrbitKit Notifications), so a
            // finished run can be answered from the banner. No badge: that count means
            // "sessions needing your reply", and a settled session is not one.
            category: 'ORBIT_SESSION',
            'thread-id': sessionId,
          },
          sessionID: sessionId, // OrbitKit Notifications.keySession — routes the tap to this session
          kind: localized.kind,
        });
      };

      // Collapse on the session: the two triggers can both fire for one settlement (a runner
      // finalize the reaper also force-finalizes), and APNs replaces a same-id banner instead
      // of stacking a second one. Cheaper and more robust than remembering what we've sent.
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences ?? null);
        this.background(this.chatSettled(chats, sessionId, session.title, settleAlert({ ...session, failure }, locale) ?? alert));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', `settled-${sessionId}`, preferences);
    } catch (err) {
      this.log.warn(`settle notify failed: ${(err as Error).message}`);
    }
  }

  /** Whose turn a conversation answered last, the one its end is told to (docs/team-design.md §5.1): the member who sent
   *  it, and the conversation's own person when nobody did. */
  private async repliesTo(ownerId: string, sessionId: string): Promise<string> {
    if (!(await this.isTeam(ownerId))) return ownerId;
    const turn = await this.prisma.conversationTurn.findFirst({
      where: { sessionId, status: { notIn: ['PENDING', HELD_TURN_STATUS] } }, orderBy: { seq: 'desc' }, select: { sentById: true },
    });
    return turn?.sentById ?? this.answersFor(ownerId, { sessionId });
  }

  /**
   * The owner's message — or a new session's opening message — has been held 60 s after its translation failed, and
   * the owner is not viewing the session (RealtimeService.heldMessageUnseen): one push titled with the session, which
   * opens it. Nothing when the turn is no longer held and FAILED by now (retried, sent as written, withdrawn or
   * translated), or the session is muted. Collapsed on the turn, so a second ring of one turn replaces the first.
   * Fire-and-forget, like the others.
   */
  async notifyHeldMessage(sessionId: string, turnId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const turn = await this.prisma.conversationTurn.findFirst({
        where: { id: turnId, sessionId, status: HELD_TURN_STATUS, translationState: 'FAILED' },
        select: { id: true, sentById: true },
      });
      if (!turn) return;
      const session = await this.prisma.session.findFirst({
        where: { id: sessionId, deletedAt: null },
        select: { title: true, ownerId: true, notificationsMuted: true },
      });
      if (!session || session.notificationsMuted) return;
      const person = turn.sentById ?? await this.answersFor(session.ownerId, { sessionId });
      const { tokens, chats, preferences } = await this.channels(session.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      const title = session.title || 'Orbit';
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: { alert: { title, body: heldMessagePushBody(locale) }, sound: 'default', 'thread-id': sessionId },
        sessionID: sessionId, // OrbitKit Notifications.keySession — routes the tap to this session
        kind: 'held-message',
      });
      const collapseId = `held-${turnId}`;
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        this.background(this.chatOther(chats, { kind: 'held-message', title, body: heldMessagePushBody(locale), collapseId, sessionId }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', collapseId, preferences);
    } catch (err) {
      this.log.warn(`held message notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * A settlement in the chat bots: the session's latest turn names it, so the two triggers of one settlement (a runner
   * finalize the reaper also force-finalizes, or a give-up after it) are one alert, and a session settled again after
   * another turn is another.
   */
  private async chatSettled(
    chats: ChatChannel[],
    sessionId: string,
    title: string | null,
    { kind, body }: { kind: 'finished' | 'failed'; body: string },
  ): Promise<void> {
    try {
      const turn = await this.prisma.conversationTurn.findFirst({ where: { sessionId }, orderBy: { seq: 'desc' }, select: { seq: true } });
      await Promise.all(chats.map((chat) => chat.alert({ kind, sessionId, sessionTitle: title ?? '', seq: turn?.seq ?? 0, body })));
    } catch (err) {
      this.log.warn(`settle alert to the chat bots failed: ${(err as Error).message}`);
    }
  }

  /**
   * Deliver a line an agent wrote itself, to the devices of the account it is running for.
   *
   * The other three pushes announce things Orbit noticed. This one announces something only the
   * agent knows — it hit a decision it can't make, it finished the part you were waiting on, it
   * found the thing you asked it to look for — which until now had nowhere to go but a transcript
   * nobody is reading. That is also why it is not fire-and-forget like the others: the agent gets
   * the outcome back, so it can say "I've pinged you" only when somebody was actually pinged, and
   * knows to keep working rather than wait when nobody was.
   *
   * Four things can refuse it, and each is reported rather than swallowed: the session is muted,
   * the account turned agent notifications off, no device is registered, or this session already
   * rang within `AGENT_NOTIFY_MIN_INTERVAL_MS`. The rate limit exists because the interrupt budget
   * is per-person while the number of agents running is not — the same reason `settleAlert` is as
   * narrow as it is — and a dropped message is not lost, only unannounced: it stays in the
   * session's transcript, where the user reads it when they arrive. The limit is kept on the
   * session row (on the account's, headless), so it holds whichever door the call came through and
   * whichever apiserver took it (claimAgentNotify).
   *
   * No badge: that count means "sessions needing your reply", and an agent talking is not one.
   */
  async notifyAgentMessage(input: {
    ownerId: string;
    /** The session the agent is running in; absent for a headless `orbit notify`. */
    sessionId?: string;
    /** Alert title when there is no session to take it from (the runner's name). */
    fallbackTitle: string;
    message: string;
  }, alreadyClaimed = false, coordinatorFallback = false): Promise<AgentNotifyResult> {
    const alert = agentAlert(input.message, { coordinatorFallback, locale: 'en' });
    if (!alert) return { delivered: false, reason: 'message is empty' };
    try {
      let title = input.fallbackTitle;
      // When this session (headless, this account) last rang the owner's devices.
      let rang: Date | null = null;
      if (input.sessionId) {
        // Scoped to the owner the runner token authenticated: a session id from another account
        // reads as absent rather than as a session whose title we would then leak.
        const session = await this.prisma.session.findFirst({
          where: { id: input.sessionId, ownerId: input.ownerId },
          select: { title: true, agentNotifiedAt: true, notificationsMuted: true, task: { select: { id: true, title: true, project: true } } },
        });
        if (!session) return { delivered: false, reason: 'session not found' };
        const project = session.task?.project;
        if (!alreadyClaimed && project && project.coordinatorSessionId !== input.sessionId) {
          const now = new Date();
          const wait = agentNotifyWait(session.agentNotifiedAt ?? null, now);
          if (wait !== null) return { delivered: false, reason: `rate limited — try again in ${wait}s` };
          const taken = await this.claimAgentNotify(input, now);
          if (taken !== null) return { delivered: false, reason: `rate limited — try again in ${agentNotifyWait(taken, now) ?? 1}s` };
          const coordinator = project.coordinatorSessionId ? await this.prisma.session.findFirst({
            where: { id: project.coordinatorSessionId, ownerId: input.ownerId }, select: COORDINATOR_PAUSE_SELECT,
          }) : null;
          const dueAt = new Date(now.getTime() + project.exceptionEscalationSeconds * 1000);
          const fused = await openFuseEpisodeId(this.prisma, project.id);
          const hold = runItemHold({
            kind: 'NOTIFY',
            coordinatorSessionId: project.coordinatorSessionId, coordinatorSession: coordinator,
            answered: false, delivery: fused ? 'REFUSED' : 'PENDING', deliveryRefusal: fused ? 'COORDINATOR_PAUSED' : null,
            deliveredTurn: null, stoppedWithoutAnswer: false, dueAt,
          }, now);
          let fallback = hold?.place === 'FALLBACK' ? hold.reason : 'UNREACHABLE';
          if (hold?.place === 'HELD') {
            try {
              const requestId = randomUUID();
              const clientTurnId = `run-notify:v1:${requestId}`;
              const { SessionsService } = await import('../sessions/sessions.service.js');
              const sent = await this.moduleRef!.get(SessionsService, { strict: false }).createTurn(
                input.ownerId, hold.coordinatorSessionId, { clientTurnId, content: '', intent: 'NEXT_TURN' },
                { coalesce: async (tx) => {
                  // createTurn holds the recipient lock: a pause that won the race must not be disarmed.
                  const current = await tx.session.findFirst({
                    where: { id: hold.coordinatorSessionId, ownerId: input.ownerId }, select: COORDINATOR_PAUSE_SELECT,
                  });
                  if (!current || conversationIsOver(current) || conversationIsPaused(current)
                    || await openFuseEpisodeId(tx, project.id)) {
                    throw new ConflictException('The coordinator is unavailable');
                  }
                  return null;
                }, onTurnWritten: async (tx, turn) => {
                  await recordRunNotify(tx, {
                    id: requestId, kind: 'RUN_NOTIFY', ownerId: input.ownerId, fromSessionId: input.sessionId!,
                    toSessionId: hold.coordinatorSessionId, turnId: turn.id, clientTurnId,
                    requestPreview: input.message.trim().slice(0, RUN_NOTICE_MESSAGE_MAX), replyBy: dueAt,
                  });
                } },
              );
              return { delivered: true, recipient: 'coordinator', recipientSessionId: uuidToBase62(hold.coordinatorSessionId), placement: sent.placement };
            } catch (error) {
              this.log.warn(`coordinator notify failed: ${(error as Error).message}`);
              fallback = 'UNREACHABLE';
            }
          }
          const result = await this.notifyAgentMessage(input, true, true);
          return { ...result, recipient: 'owner', fallback };
        }
        // Before the claim, so a muted session spends none of its once-a-minute turn.
        if (session.notificationsMuted) return { delivered: false, reason: 'notifications are muted for this session' };
        title = session.title || input.fallbackTitle;
        rang = session.agentNotifiedAt ?? null;
      }
      if (!this.enabled) return { delivered: false, reason: 'push is not configured on this server' };
      // An agent's own words go to the one its session answers to; a call that names no session reaches nobody in a team.
      const person = input.sessionId ? await this.answersFor(input.ownerId, { sessionId: input.sessionId }) : input.ownerId;
      const user = await this.prisma.user.findUnique({
        where: { id: person },
        select: { preferences: true, agentNotifiedAt: true },
      });
      const prefs = (user?.preferences ?? {}) as { notifyAgentMessage?: boolean };
      if (prefs.notifyAgentMessage === false) {
        return { delivered: false, reason: 'this account has turned agent notifications off' };
      }
      if (!input.sessionId) rang = user?.agentNotifiedAt ?? null;

      const now = new Date();
      const wait = agentNotifyWait(rang, now);
      if (!alreadyClaimed && wait !== null) return { delivered: false, reason: `rate limited — try again in ${wait}s` };

      const { tokens, chats, preferences } = await this.channels(input.ownerId, person, false, user?.preferences ?? null);
      if (tokens.length === 0 && chats.length === 0) {
        // Nothing to reach this account through. Without device push on this server that is the
        // server's answer, not the account's: registering a device would change nothing.
        return this.devicePushEnabled
          ? { delivered: false, reason: 'no devices are registered for this account' }
          : { delivered: false, reason: 'push is not configured on this server' };
      }

      const buildPayload = (locale: UiLanguage) => {
        const localized = agentAlert(input.message, { coordinatorFallback, locale }) ?? alert;
        return JSON.stringify({
          aps: {
            alert: { title, body: localized.body },
            sound: 'default',
            // The category the clients register with a Reply action, so an agent's question can be
            // answered from the banner without opening the app — which is the whole point of asking.
            // Only with a session: without one there is nothing to reply into.
            ...(input.sessionId
              ? { category: 'ORBIT_SESSION', 'thread-id': input.sessionId }
              : { 'thread-id': `owner-${input.ownerId}` }),
          },
          // OrbitKit Notifications.keySession — routes the tap to this session. Omitted headless,
          // where the clients correctly ignore a payload that names no session.
          ...(input.sessionId ? { sessionID: input.sessionId } : {}),
          kind: 'agent-message',
        });
      };

      // Recorded before the round-trip: an APNs call that is slow or fails still consumed this
      // session's turn to interrupt, and retrying it in a tight loop is exactly what the limit is for.
      // A call another apiserver recorded since the read above wins, and this one is refused.
      const taken = alreadyClaimed ? null : await this.claimAgentNotify(input, now);
      if (taken !== null) {
        return { delivered: false, reason: `rate limited — try again in ${agentNotifyWait(taken, now) ?? 1}s` };
      }
      const effectivePrefs = preferences ?? user?.preferences ?? null;
      const chatMessage = async () => {
        const raw = input.message.trim();
        if (!coordinatorFallback) return raw;
        const locale = await this.accountLocale(person, effectivePrefs);
        return serverTranslator(locale).t('server.pushAgentMessageFallback', { body: raw });
      };
      const [devices, ...took] = await Promise.all([
        this.deliver(tokens, buildPayload, 'alert', '10', undefined, effectivePrefs),
        ...chats.map(async (chat) => ({
          transport: chat.transport,
          took: await chat.alert({ kind: 'agent-message', sessionId: input.sessionId ?? null, sessionTitle: title, message: await chatMessage() }),
        })),
      ]);
      const by = (name: ChatChannel['transport']) => took.some((chat) => chat.transport === name && chat.took);
      if (devices === 0 && !by('feishu') && !by('dingtalk')) return { delivered: false, reason: 'no device accepted the notification' };
      return {
        delivered: true, devices, ...(by('feishu') ? { feishu: true } : {}), ...(by('dingtalk') ? { dingtalk: true } : {}),
        ...(alert.truncated ? { truncated: true } : {}),
      };
    } catch (err) {
      const message = (err as Error).message;
      this.log.warn(`agent notify failed: ${message}`);
      return { delivered: false, reason: `push failed: ${message}` };
    }
  }

  /**
   * POST /notify (push/notify.controller.ts): a notification someone holding the owner's `notify` token sent, pushed to
   * that owner's own iOS and Android apps and no one else's; in a team, `personId`'s. Only APNs and FCM: the account's Feishu app is not a device.
   * No badge, no session: the tap opens Orbit. The caller's rate limit is the controller's. A transport failure is a
   * device that did not accept it, so this answers rather than throws.
   */
  async notifyOwner(
    ownerId: string,
    input: { title: string; message: string; priority: NotifyPriority; url?: string },
    personId = ownerId,
  ): Promise<OwnerNotificationResult> {
    if (!this.devicePushEnabled) return { delivered: false, reason: 'PUSH_NOT_CONFIGURED' };
    const { tokens } = await this.channels(ownerId, personId, true);
    if (tokens.length === 0) return { delivered: false, reason: 'NO_DEVICES' };
    const body = JSON.stringify({
      aps: {
        alert: { title: input.title, body: input.message },
        ...(input.priority === 'low' ? {} : { sound: 'default' }),
        ...(input.priority === 'high' ? { 'interruption-level': 'time-sensitive' } : {}),
        'thread-id': 'orbit-notify',
      },
      kind: 'notify',
      ...(input.url ? { url: input.url } : {}),
    });
    const devices = await this.deliver(tokens, body, 'alert', input.priority === 'low' ? '5' : '10');
    return devices > 0 ? { delivered: true, devices } : { delivered: false, reason: 'NOT_ACCEPTED' };
  }

  /**
   * Take this session's (headless, this account's) once-a-minute turn to ring the owner: one
   * compare-and-set that records `now` only while the last ring is at least the interval old.
   * Null when it is taken; otherwise the ring that holds it, recorded by another call since the
   * caller read the row — on another apiserver, or through the other door (POST /runner/notify,
   * POST /runner/sessions/:id/notify), all of which reach this one row.
   */
  private async claimAgentNotify(input: { ownerId: string; sessionId?: string }, now: Date): Promise<Date | null> {
    const due = new Date(now.getTime() - AGENT_NOTIFY_MIN_INTERVAL_MS);
    const free = { OR: [{ agentNotifiedAt: null }, { agentNotifiedAt: { lte: due } }] };
    const claimed = input.sessionId
      ? await this.prisma.session.updateMany({
          where: { id: input.sessionId, ownerId: input.ownerId, ...free },
          data: { agentNotifiedAt: now },
        })
      : await this.prisma.user.updateMany({ where: { id: input.ownerId, ...free }, data: { agentNotifiedAt: now } });
    if (claimed.count === 1) return null;
    const holder = input.sessionId
      ? await this.prisma.session.findFirst({ where: { id: input.sessionId }, select: { agentNotifiedAt: true } })
      : await this.prisma.user.findUnique({ where: { id: input.ownerId }, select: { agentNotifiedAt: true } });
    return holder?.agentNotifiedAt ?? now;
  }

  /**
   * Somebody left a team and their work passed on (auth/work-people.ts, handoverMemberWork), once that has committed: one
   * alert to each person who received some, saying how much, and to nobody else. It names none of the work, which may be
   * private. Best-effort: a failure is logged, never thrown.
   */
  async notifyWorkPassedOn(input: { accountId: string; leaver: string; received: ReadonlyMap<string, number> }): Promise<void> {
    if (!this.enabled || input.received.size === 0) return;
    try {
      const team = await this.prisma.account.findUniqueOrThrow({ where: { id: input.accountId }, select: { name: true } });
      for (const [person, count] of input.received) {
        const { tokens, chats, preferences } = await this.channels(input.accountId, person);
        if (tokens.length === 0 && chats.length === 0) continue;
        const alert = {
          title: 'Work passed to you',
          body: `${input.leaver} left ${team.name}. ${count === 1 ? '1 piece of their work' : `${count} pieces of their work`} passed to you.`,
        };
        const body = JSON.stringify({
          aps: { alert, sound: 'default', 'thread-id': `account-${input.accountId}` },
          // An alert that leads nowhere, as an agent's without a session is: the Android app drops a kind it does not know.
          kind: 'agent-message',
        });
        if (chats.length > 0) {
          const locale = await this.accountLocale(person, preferences);
          this.background(this.chatOther(chats, { kind: 'work-passed-on', ...alert }, locale));
        }
        await this.deliver(tokens, body, 'alert', '10');
      }
    } catch (err) {
      this.log.warn(`work passed on notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Somebody asked to join a team by its link: news to each of its owners and admins, by the address, since anybody can choose
   * their name. The tap opens the request in Waiting on you: the apps by `joinRequestID`, a browser by `url`.
   */
  async notifyJoinAsked(input: { accountId: string; userId: string; requestId: string }): Promise<void> {
    if (!this.enabled) return;
    try {
      const [team, person, managers] = await Promise.all([
        this.prisma.account.findUniqueOrThrow({ where: { id: input.accountId }, select: { name: true, slug: true } }),
        this.prisma.user.findUniqueOrThrow({ where: { id: input.userId }, select: { email: true } }),
        this.prisma.accountMember.findMany({
          where: { accountId: input.accountId, removedAt: null, role: { in: ['OWNER', 'ADMIN'] } }, select: { userId: true },
        }),
      ]);
      const alert = { title: `${person.email} asks to join ${team.name}`, body: 'Let them in or decline in Waiting on you.' };
      const opens = {
        joinRequestID: input.requestId,
        url: `${publicOrigin()}/a/${team.slug}/account/waiting#join-${uuidToBase62(input.requestId)}`,
      };
      for (const { userId } of managers) await this.tellPerson(input.accountId, userId, input.accountId, 'join-asked', alert, opens);
    } catch (err) {
      this.log.warn(`join request notify failed: ${(err as Error).message}`);
    }
  }

  /** The answer to that, to the person who asked, on their own account's channels: declined, they are in no other. */
  async notifyJoinAnswered(input: { accountId: string; userId: string; joined: boolean }): Promise<void> {
    if (!this.enabled) return;
    try {
      const { name } = await this.prisma.account.findUniqueOrThrow({ where: { id: input.accountId }, select: { name: true } });
      const alert = input.joined
        ? { title: `You are in ${name}`, body: 'Your request to join was accepted.' }
        : { title: `${name} declined your request to join`, body: 'Ask the person who sent you the link if you think this is a mistake.' };
      await this.tellPerson(input.userId, input.userId, input.accountId, 'join-answered', alert);
    } catch (err) {
      this.log.warn(`join answer notify failed: ${(err as Error).message}`);
    }
  }

  /** One alert of a team, sent as an agent's, since the Android app drops a kind it does not know. It leads nowhere but where `opens` says. */
  private async tellPerson(
    ownerId: string, person: string, teamId: string, kind: string, alert: { title: string; body: string }, opens: Record<string, string> = {},
  ): Promise<void> {
    const { tokens, chats, preferences } = await this.channels(ownerId, person);
    if (chats.length > 0) this.background(this.chatOther(chats, { kind, ...alert }, await this.accountLocale(person, preferences)));
    if (tokens.length === 0) return;
    await this.deliver(tokens, JSON.stringify({ aps: { alert, sound: 'default', 'thread-id': `account-${teamId}` }, kind: 'agent-message', ...opens }), 'alert', '10');
  }

  /** The projection's successful OPEN → DONE edge, after its compare-and-set commits. */
  async notifyProjectDone(input: {
    ownerId: string; projectId: string; title: string;
    criteriaCount: number;
  }): Promise<void> {
    if (!this.enabled) return;
    const person = await this.answersFor(input.ownerId, { projectId: input.projectId });
    const { tokens, preferences } = await this.channels(input.ownerId, person);
    const buildPayload = (locale: UiLanguage) => {
      const { t } = serverTranslator(locale);
      return JSON.stringify({
        aps: {
          alert: {
            title: t('server.pushProjectDoneTitle', { title: input.title }),
            body: t('server.pushProjectDoneBody', { count: String(input.criteriaCount) }),
          },
          sound: 'default',
          'thread-id': input.projectId,
        },
        kind: 'project-done',
        projectID: input.projectId,
      });
    };
    await this.deliver(tokens, buildPayload, 'alert', '10', undefined, preferences);
  }

  /**
   * Tell the account owner that one of the four things only they can answer is waiting
   * (`docs/project-integration-line-contract.md` §7.6 V12).
   *
   * WHY THESE FOUR AND NOTHING ELSE. A project files an item for every exception it hits, and most
   * of them are the coordinator's to work through — a merge conflict, a failed check, a task that
   * died. Pushing those would be ringing a person about work already being done, which is how a
   * notification channel becomes one people turn off. So the owner's phone carries only what stops
   * without them: the merge they confirm, the question their coordinator asked, the exception that
   * became theirs, and the pause they are the only one who can lift (owner decision 10).
   * `ownerItemAlert` is where that rule lives, and an item still with the coordinator answers null.
   *
   * CALLED AFTER THE COMMIT, AND ONLY ON THE EDGE. Every caller has already written the row — the
   * item being opened, or its assignee becoming OWNER — so this re-reads it rather than being told
   * what it says, and an item that was resolved in between simply is not pushed. Fire-and-forget
   * like the others: callers `void` it, and a push that fails never costs the fact that caused it.
   *
   * The badge is left alone on purpose. It counts conversations needing a reply, and these ARE
   * counted there — the coordinator's conversation carries them (`owner-decision-signal.ts`), which
   * is the same number the silent sync reconciles. Setting it here from an item's own read would be
   * a second opinion about a count that has one source.
   */
  async notifyOwnerItem(itemId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const item = await this.prisma.projectOpenItem.findUnique({
        where: { id: itemId },
        select: {
          kind: true,
          state: true,
          assignee: true,
          assigneeReason: true,
          title: true,
          payload: true,
          waitingSince: true,
          escalatedAt: true,
          ownerId: true,
          projectId: true,
          promotionId: true,
          project: {
            select: {
              title: true,
              coordinatorSessionId: true,
            },
          },
        },
      });
      // A resolved item is not waiting on anybody: the owner answered it in another window, or the
      // fact it was about moved on while this call was on its way here. Nor is an open one whose
      // candidate or task has moved on, which nothing closed yet (`openItemOwed`).
      if (!item || item.state !== 'OPEN') return;
      if ((await openItemsNoLongerOwed(this.prisma, [itemId])).size > 0) return;
      if ((await openItemsBeingRedone(this.prisma, [itemId])).size > 0) return;
      const input = {
        ...item,
        projectTitle: item.project?.title ?? null,
        promotion: await this.promotionFor(item.promotionId),
      };
      const baseAlert = ownerItemAlert(input, 'en');
      if (!baseAlert) return;
      const person = await this.answersFor(item.ownerId, { projectId: item.projectId });
      const { tokens, chats, preferences } = await this.channels(item.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      let alertInput = input;
      if (item.kind === 'COORDINATOR_QUESTION') {
        // The body quotes the coordinator's question: in the owner's language when its translation is ready in time.
        const translation = await this.cardTranslation<{ question?: string }>(person, `open-item:${itemId}`, async () => {
          const row = await this.prisma.projectOpenItem.findUnique({ where: { id: itemId }, select: { translation: true } });
          return row ? { translation: row.translation } : null;
        });
        if (translation?.question) {
          alertInput = { ...input, payload: { ...(item.payload as object), question: translation.question } };
        }
      }
      const alertFor = (locale: UiLanguage) => ownerItemAlert(alertInput, locale) ?? baseAlert;

      const buildPayload = (locale: UiLanguage) => {
        const localized = alertFor(locale);
        return JSON.stringify({
          aps: {
            alert: { title: localized.title, body: localized.body },
            sound: 'default',
            // Its own category: the clients open the card this item is, which is not what the
            // approval and session categories do with their taps.
            category: 'ORBIT_OWNER_ITEM',
            // One thread per project, so a project that asks twice reads as one conversation.
            'thread-id': item.projectId,
          },
          kind: localized.kind,
          // Where the card is drawn: the project's own coordinator conversation. Omitted when the
          // project has none — the clients ignore a payload naming no session, and an item whose
          // project is not coordinated has no conversation to open (the project page still has it).
          //
          // The BINDING, not the switch, for the reason `readOwnerItemSignals` gives at length: a
          // switched-off coordinator still draws this project's owner items in the conversation bound
          // to it, and this notification is sent exactly when nobody else will take the item, so the
          // tap has to land on the card — the switch decides whether the coordinator may act, never
          // where the card is.
          ...(item.project?.coordinatorSessionId ? { sessionID: item.project.coordinatorSessionId } : {}),
          projectID: item.projectId,
          openItemID: itemId,
        });
      };

      // Collapse on the item: an item can be pushed twice, re-announced by a replica that raced, and
      // APNs replaces the delivered banner instead of stacking a second one about the same waiting
      // thing.
      if (chats.length > 0) {
        const localized = alertFor(await this.accountLocale(person, preferences));
        for (const chat of chats) {
          this.background(chat.alert({
            kind: 'owner-item', itemId, sessionId: item.project?.coordinatorSessionId ?? null, projectId: item.projectId,
            projectTitle: item.project?.title ?? null, alert: localized,
          }));
        }
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', `owner-item-${itemId}`, preferences);
    } catch (err) {
      this.log.warn(`owner item notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Agent-First Landing §7.2, §12 Phase 1: notify the owner when a `ProjectLandingCandidate`
   * enters `AWAITING_OWNER` (`ASK_OWNER`, `requiresOwnerReview`, or `gateVerdict === 'NEEDS_OWNER'`),
   * carrying the authoritative `needsYouSessions` badge count.
   */
  async notifyLandingCandidateAwaitingOwner(candidateId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const candidate = await this.prisma.projectLandingCandidate.findUnique({
        where: { id: candidateId },
        select: {
          id: true,
          ownerId: true,
          projectId: true,
          state: true,
          upstreamRef: true,
          gateVerdict: true,
          gateSummary: true,
          sourceTaskIds: true,
          ownerReviewHolder: true,
        },
      });
      if (!candidate || candidate.state !== 'AWAITING_OWNER') return;
      // Held by its coordinator (NEEDS_OWNER, coordinator first): the owner is told when it surfaces.
      if (candidate.ownerReviewHolder === 'COORDINATOR') return;
      const project = await this.prisma.project.findFirst({
        where: { id: candidate.projectId, ownerId: candidate.ownerId },
        select: { title: true, coordinatorSessionId: true },
      });
      if (!project) return;
      const person = await this.answersFor(candidate.ownerId, { projectId: candidate.projectId });
      const { tokens, chats, preferences } = await this.channels(candidate.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;

      const ids = await this.needsYouSessions({ ownerId: candidate.ownerId, people: [person] });
      const badge = await this.alertBadge(candidate.ownerId, person, ids);
      const targetBranch = candidate.upstreamRef.startsWith('refs/heads/')
        ? candidate.upstreamRef.slice('refs/heads/'.length)
        : candidate.upstreamRef;
      const title = project.title || 'Orbit';
      const bodyTextFor = (locale: UiLanguage) => {
        const { t } = serverTranslator(locale);
        return candidate.gateVerdict === 'NEEDS_OWNER'
          ? t('server.pushLandingGateFlagged', { branch: targetBranch })
          : t('server.pushLandingReadyToApprove', { branch: targetBranch, count: candidate.sourceTaskIds.length });
      };
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: {
          alert: { title, body: bodyTextFor(locale) },
          sound: 'default',
          badge,
          category: 'ORBIT_OWNER_ITEM',
          'thread-id': candidate.projectId,
        },
        kind: 'landing-awaiting-owner',
        ...(project.coordinatorSessionId ? { sessionID: project.coordinatorSessionId } : {}),
        projectID: candidate.projectId,
        candidateID: candidate.id,
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        const bodyText = bodyTextFor(locale);
        this.background(this.chatOther(chats, {
          kind: 'landing-awaiting-owner',
          title,
          body: candidate.gateSummary ? `${bodyText}\n\n${candidate.gateSummary}` : bodyText,
          collapseId: `landing-candidate-${candidate.id}`,
          sessionId: project.coordinatorSessionId ?? null,
          projectId: candidate.projectId,
        }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', `landing-candidate-${candidate.id}`, preferences);
    } catch (err) {
      this.log.warn(`landing candidate notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * What people are told about a hold (docs/landing-hold-design.md §6 A, F): that one is asked for, to everybody who may
   * approve it; that it ends soon, to whoever approved it, or to everybody who may extend it once that person no longer
   * can; and how it ended, to whoever approved it. Its caller hands each out once (`claimHoldReminders`,
   * `claimHoldResults`). Another member's private work is not named.
   */
  async notifyLandingHold(notice: LandingHoldNotice, hold: LandingHold, now = new Date()): Promise<void> {
    if (!this.enabled) return;
    try {
      const approvers = (await this.isTeam(hold.ownerId)) ? await adminsOf(this.prisma, hold.ownerId) : [hold.ownerId];
      const approver = hold.approvedById;
      const people = notice === 'RESULT' ? (approver ? [approver] : [])
        : notice === 'REMINDER' && approver && approvers.includes(approver) ? [approver] : approvers;
      const waiting = notice === 'RESULT' ? await waitingBehind(this.prisma, hold) : 0;
      const project = await this.prisma.project.findFirst({
        where: { id: hold.projectId, ownerId: hold.ownerId }, select: { coordinatorSessionId: true },
      });
      for (const person of people) {
        const { tokens, chats, preferences } = await this.channels(hold.ownerId, person);
        if (tokens.length === 0 && chats.length === 0) continue;
        const { viewer } = await personReading(this.prisma, hold.ownerId, person);
        const subject = (await holdSubjects(this.prisma, viewer, [hold])).get(hold.candidateId)!;
        const sessionId = subject.private ? null : project?.coordinatorSessionId ?? null;
        const collapseId = `landing-hold-${hold.id}-${notice.toLowerCase()}`;
        const alertIn = (locale: UiLanguage) => landingHoldAlert(notice, hold, { subject, waiting, now }, locale);
        if (chats.length > 0) {
          const locale = await this.accountLocale(person, preferences);
          this.background(this.chatOther(chats, {
            kind: 'landing-hold', ...alertIn(locale), collapseId, sessionId, projectId: subject.projectId,
          }, locale));
        }
        await this.deliver(tokens, (locale) => JSON.stringify({
          aps: { alert: alertIn(locale), sound: 'default', 'thread-id': subject.projectId ?? `account-${hold.ownerId}` },
          // The Android app drops a kind it does not know. This one opens the session it names, or nothing.
          kind: 'agent-message',
          ...(sessionId ? { sessionID: sessionId } : {}),
          ...(subject.projectId ? { projectID: subject.projectId } : {}),
          holdID: hold.id,
        }), 'alert', '10', collapseId, preferences);
      }
    } catch (err) {
      this.log.warn(`landing hold notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * A session filed an owner request (`OwnerRequestsService.file`). Sent once, after the row commits,
   * and only while it is still PENDING. The banner is the kind ("Decision needed") over the request's
   * own title, cut to a lock-screen line; collapsed on the request, so a replay never stacks a second
   * one. The tap opens the session that asked; the category's actions open the card itself. Best-effort: a failure is logged, never thrown.
   */
  async notifyOwnerRequest(requestId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const request = await this.prisma.ownerRequest.findUnique({
        where: { id: requestId },
        select: { kind: true, state: true, title: true, ownerId: true, askedBySessionId: true, projectId: true },
      });
      if (!request || request.state !== 'PENDING') return;
      const told = await this.cardReaches(request.ownerId, requestId, { sessionId: request.askedBySessionId });
      if (told.length === 0) return;
      const collapseId = `owner-request-${requestId}`;
      for (const { person, tokens, chats, asker, preferences } of told) {
        // The title is the agent's: in the owner's language when its translation is ready in time. A schedule's item is
        // never translated (OwnerRequestsService.queueTranslation), so nothing waits for one.
        const translation = isScheduleItemKind(request.kind) ? null : await this.cardTranslation<{ title?: string }>(
          person,
          `owner-request:${requestId}`,
          async () => {
            const row = await this.prisma.ownerRequest.findUnique({ where: { id: requestId }, select: { translation: true } });
            return row ? { translation: row.translation } : null;
          },
        );
        const alertTitleText = translation?.title || request.title;
        const alertFor = (locale: UiLanguage) => {
          const alert = ownerRequestAlert(request.kind as FiledOwnerRequestKind, alertTitleText, locale);
          return { ...alert, title: asker ? `${alert.title} · ${asker}` : alert.title };
        };
        const from = asker ? null : { sessionId: request.askedBySessionId, projectId: request.projectId };
        const buildPayload = (locale: UiLanguage) => JSON.stringify({
          aps: {
            alert: alertFor(locale),
            sound: 'default',
            // Per kind: the clients' actions open the card on its input, or put it off ("Later").
            category: ownerRequestPushCategory(request.kind as FiledOwnerRequestKind),
            'thread-id': from ? `owner-request-${from.sessionId}` : collapseId,
          },
          kind: 'owner-request',
          ...(from ? { sessionID: from.sessionId } : {}),
          ...(from?.projectId ? { projectID: from.projectId } : {}),
          ownerRequestID: requestId,
          ownerRequestKind: request.kind,
        });
        if (chats.length > 0) {
          const locale = await this.accountLocale(person, preferences);
          this.background(this.chatOther(chats, { kind: 'owner-request', ...alertFor(locale), collapseId, ...from }, locale));
        }
        await this.deliver(tokens, buildPayload, 'alert', '10', collapseId, preferences);
      }
    } catch (err) {
      this.log.warn(`owner request notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * A scheduled task's alert (docs/scheduled-tasks-design.md §7.3, schedules/schedule-attention.ts): a new finding,
   * a failure, a hold, a run's card, a run's widen, a run ending its schedule, a missed one-off. Decided and written by
   * the schedule's code; this only rings. The tap opens the run's session (`sessionID`) or the schedule
   * (`scheduleID`); `ownerRequestID` names the Waiting on you item when there is one. Collapsed on the alert's own id,
   * so a replay never stacks. Best-effort: a failure is logged, never thrown.
   */
  async notifySchedule(alert: {
    kind: string;
    ownerId: string;
    scheduleId: string;
    opens: { sessionId: string } | { scheduleId: string };
    ownerRequestId: string | null;
    title: string;
    body: string;
    render?: (locale: UiLanguage) => { title: string; body: string };
    collapseId: string;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      for (const { person, tokens, chats, asker, preferences } of await this.cardReaches(alert.ownerId, alert.ownerRequestId, { scheduleId: alert.scheduleId })) {
        const sessionId = !asker && 'sessionId' in alert.opens ? alert.opens.sessionId : null;
        const alertFor = (locale: UiLanguage) => {
          const said = alert.render ? alert.render(locale) : { title: alert.title, body: alert.body };
          return { ...said, title: asker ? `${said.title} · ${asker}` : said.title };
        };
        const buildPayload = (locale: UiLanguage) => JSON.stringify({
          aps: { alert: alertFor(locale), sound: 'default', 'thread-id': `schedule-${alert.scheduleId}` },
          kind: 'schedule',
          scheduleKind: alert.kind,
          ...(asker ? {} : { scheduleID: alert.scheduleId }),
          ...(sessionId ? { sessionID: sessionId } : {}),
          ...(alert.ownerRequestId ? { ownerRequestID: alert.ownerRequestId } : {}),
        });
        if (chats.length > 0) {
          const locale = await this.accountLocale(person, preferences);
          this.background(this.chatOther(chats, { kind: 'schedule', ...alertFor(locale), collapseId: alert.collapseId, sessionId }, locale));
        }
        await this.deliver(tokens, buildPayload, 'alert', '10', alert.collapseId, preferences);
      }
    } catch (err) {
      this.log.warn(`schedule notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * A cross-project request an agent just filed, waiting on the account owner (`ProjectHandoffService
   * .declare`, once, after the commit). The tap opens the conversation that draws its decision card
   * (`crossingCardSessionId`) — the target's coordinator, or the source's for a task asked to be
   * taken out of every project — else the project page that lists it. Every word is Orbit's: the
   * projects' titles and the request's own title, never the agent's reason.
   */
  async notifyCrossingRequest(handoffId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const row = await this.prisma.projectHandoffApproval.findUnique({
        where: { id: handoffId },
        select: {
          ...CARD_SESSION_SELECT,
          ownerId: true,
          state: true,
          kind: true,
          title: true,
          fromProjectId: true,
          fromProject: { select: { title: true, coordinatorSessionId: true, coordinatorSession: { select: { deletedAt: true } } } },
          toProject: { select: { title: true, coordinatorSessionId: true, coordinatorSession: { select: { deletedAt: true } } } },
        },
      });
      if (!row || row.state !== 'PENDING') return;
      const person = await this.answersFor(row.ownerId, { projectId: row.toProjectId ?? row.fromProjectId });
      const { tokens, chats, preferences } = await this.channels(row.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      // The request's title is the agent's: in the owner's language when its translation is ready in time.
      const translation = await this.cardTranslation<{ title?: string }>(person, `crossing:${handoffId}`, async () => {
        const stored = await this.prisma.projectHandoffApproval.findUnique({ where: { id: handoffId }, select: { translation: true } });
        return stored ? { translation: stored.translation } : null;
      });
      const translatedRow = { ...row, title: translation?.title || row.title };
      const alertFor = (locale: UiLanguage) => crossingRequestAlert(translatedRow, locale);
      const sessionId = crossingCardSessionId(row);
      const projectId = row.toProjectId ?? row.fromProjectId;
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: { alert: alertFor(locale), sound: 'default', 'thread-id': `crossing-request-${sessionId ?? projectId}` },
        kind: 'crossing-request',
        ...(sessionId ? { sessionID: sessionId } : {}),
        projectID: projectId,
        handoffID: handoffId,
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        this.background(this.chatOther(chats, {
          kind: 'crossing-request', ...alertFor(locale), collapseId: `crossing-request-${handoffId}`, sessionId, projectId,
        }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', `crossing-request-${handoffId}`, preferences);
    } catch (err) {
      this.log.warn(`crossing request notify failed: ${(err as Error).message}`);
    }
  }

  /** The candidate a merge approval is about: which branches, and how many tasks it carries.
   *  Read only for that one kind — every other item names no promotion. */
  private async promotionFor(
    promotionId: string | null,
  ): Promise<{ sourceRef: string; upstreamRef: string; taskCount: number } | null> {
    if (!promotionId) return null;
    const row = await this.prisma.projectPromotion.findUnique({
      where: { id: promotionId },
      select: { sourceRef: true, upstreamRef: true, includedTaskIds: true },
    });
    if (!row) return null;
    return {
      sourceRef: row.sourceRef,
      upstreamRef: row.upstreamRef,
      taskCount: row.includedTaskIds.length,
    };
  }

  /**
   * A task's reviewer found problems after its owner had confirmed it
   * (docs/owner-confirmation-review-contract.md §9 L5). The caller sends it once, after the PROBLEMS
   * record commits and only while the task is DONE; a request carries at most one such record, and
   * the banner collapses on it all the same. Every word is Orbit's — the task's title and how many
   * problems — and none is the reviewer's. No badge: a settled task is not waiting on anybody.
   * The tap opens the run's session, where the receipt the problems hang under is drawn.
   */
  /** §13 A6: only the first REVIEW ending a coordinator hold calls this, after commit. */
  async notifyConfirmationRaised(recordId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const record = await this.prisma.taskOwnerConfirmationReviewRecord.findUnique({
        where: { id: recordId },
        select: { kind: true, ownerId: true, taskId: true, body: true,
          task: { select: { title: true } },
          review: { select: { request: { select: { id: true, sessionId: true } } } } },
      });
      if (!record || record.kind !== 'REVIEW') return;
      // The raise is the moment this request's confirmation card becomes the owner's: it takes the card's one push, so
      // the decision-card sweep (`notifyDecisionCards`) does not ring a second time for the same request.
      if (!(await this.claimDecisionCard(record.ownerId, {
        key: ownerConfirmationCardKey(record.review.request.id),
        kind: 'OWNER_CONFIRMATION',
        sessionId: record.review.request.sessionId,
      }))) return;
      const count = ((record.body ?? {}) as { needsYou?: unknown[] }).needsYou?.length ?? 0;
      const person = await this.answersFor(record.ownerId, { taskId: record.taskId });
      const { tokens, chats, preferences } = await this.channels(record.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      const alertFor = (locale: UiLanguage) => {
        const { t } = serverTranslator(locale);
        return {
          title: record.task.title,
          body: count
            ? t('server.pushConfirmationRaisedWithCount', { count: String(count) })
            : t('server.pushConfirmationRaised'),
        };
      };
      const collapseId = `confirmation-raised-${recordId}`;
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: { alert: alertFor(locale), sound: 'default', 'thread-id': `task-${record.taskId}` },
        kind: 'confirmation-raised', sessionID: record.review.request.sessionId,
        taskID: record.taskId, recordID: recordId,
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        this.background(this.chatOther(chats, { kind: 'confirmation-raised', ...alertFor(locale),
          collapseId, sessionId: record.review.request.sessionId }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', collapseId, preferences);
    } catch (err) {
      this.log.warn(`confirmation raised notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * The decision cards that became the account owner's since the last pass, pushed once each (task
   * 354adqnR5U6CZFIfyR5df, `owner-cards.ts`). On the reconcile timer (`TasksService.reconcileTick`), because several
   * of them become the owner's with no write to hang a push on: an evidence revision whose dispatching session's 30
   * minutes ran out or that ended, a review that timed out, a project past its window. A minute is the resolution.
   *
   * Once is the ledger (`owner_card_push`): a card's key is claimed before its push is sent, so a second pass, a
   * second apiserver or a restart finds it claimed and sends nothing. A card nobody holds any more — decided,
   * superseded, held again by a reviewer — is not read at all, so it is never pushed late. Returns the cards claimed
   * by this pass (a muted conversation's included: muted means this card does not ring, not that it rings later).
   */
  async notifyDecisionCards(readAt: Date = new Date()): Promise<OwnerCard[]> {
    if (!this.enabled) return [];
    const claimed: OwnerCard[] = [];
    let owners: string[];
    try {
      owners = await ownersWithPossibleCards(this.prisma);
    } catch (err) {
      this.log.warn(`decision card sweep failed: ${(err as Error).message}`);
      return claimed;
    }
    for (const ownerId of owners) {
      try {
        const cards = await readOwnerCards(this.prisma, ownerId, readAt);
        if (cards.length === 0) continue;
        const pushed = new Set((await this.prisma.ownerCardPush.findMany({
          where: { ownerId, cardKey: { in: cards.map((card) => card.key) } },
          select: { cardKey: true },
        })).map((row) => row.cardKey));
        for (const card of cards) {
          if (pushed.has(card.key) || !(await this.claimDecisionCard(ownerId, card))) continue;
          claimed.push(card);
          await this.sendDecisionCard(ownerId, card);
        }
      } catch (err) {
        this.log.warn(`decision card sweep of an owner failed: ${(err as Error).message}`);
      }
    }
    return claimed;
  }

  /** True when this call claimed the card's one push (`owner_card_push`, ON CONFLICT DO NOTHING). */
  private async claimDecisionCard(ownerId: string, card: Pick<OwnerCard, 'key' | 'kind' | 'sessionId'>): Promise<boolean> {
    const written = await this.prisma.ownerCardPush.createMany({
      data: [{ ownerId, cardKey: card.key, kind: card.kind, sessionId: card.sessionId }],
      skipDuplicates: true,
    });
    return written.count === 1;
  }

  /**
   * One card's push: the card's own words over the title of what it is about, opening the conversation it is drawn in.
   * The session's own switches (Settings → Notifications) decide it as they decide an approval's: muted, or "needs you"
   * off, and it does not ring. Carries the badge, which counts the conversation it names (`needsYouSessions`).
   */
  private async sendDecisionCard(ownerId: string, card: OwnerCard): Promise<void> {
    try {
      const session = await this.prisma.session.findFirst({
        where: { id: card.sessionId, ownerId, deletedAt: null },
        select: { notificationsMuted: true, notifyNeedsYou: true },
      });
      if (!session) return;
      // As an approval's: whoever does not see the session does not have its switches.
      const silenced = session.notificationsMuted || session.notifyNeedsYou === 'off';
      if (silenced && !(await this.isTeam(ownerId))) return;
      const { sessionId, projectId, taskId } = card;
      const collapseId = `decision-card-${card.key}`;
      const told = card.kind === 'SCHEDULE_CARD'
        ? await this.cardReaches(ownerId, card.subjectId, { sessionId })
        : await this.cardReaches(ownerId, null, { projectId, taskId, sessionId });
      for (const { person, tokens, chats, asker, preferences } of told) {
        if (silenced && !asker) continue;
        const badge = await this.alertBadge(ownerId, person, await this.needsYouSessions({ ownerId, people: [person] }));
        const alertFor = (locale: UiLanguage) => {
          const alert = { title: ownerCardTitleForLocale(card, locale), body: ownerCardBodyForLocale(card, locale) };
          return { ...alert, title: asker ? `${alert.title} · ${asker}` : alert.title };
        };
        const buildPayload = (locale: UiLanguage) => JSON.stringify({
          aps: {
            alert: alertFor(locale),
            sound: 'default',
            badge,
            'thread-id': asker ? card.key : taskId ? `task-${taskId}` : projectId ?? sessionId,
          },
          kind: DECISION_CARD_PUSH_KIND,
          cardKind: card.kind,
          ...(asker ? { scheduleRequestID: card.subjectId } : {
            sessionID: sessionId, // OrbitKit Notifications.keySession — the tap opens the conversation the card is drawn in
            ...(projectId ? { projectID: projectId } : {}),
            ...(taskId ? { taskID: taskId } : {}),
          }),
        });
        if (chats.length > 0) {
          const locale = await this.accountLocale(person, preferences);
          this.background(this.chatOther(chats, {
            kind: DECISION_CARD_PUSH_KIND, ...alertFor(locale), collapseId, ...(asker ? {} : { sessionId, projectId }),
          }, locale));
        }
        await this.deliver(tokens, buildPayload, 'alert', '10', collapseId, preferences);
      }
    } catch (err) {
      this.log.warn(`decision card notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * A schedule card a conversation just raised (`schedule_create`, or a `schedule_update` outside the envelope): it
   * writes nothing until the owner presses Create or Allow, so the owner is told at once, as for an asked question.
   * Sent once, after the commit (`SchedulesService`), as a decision card (`cardKind` SCHEDULE_CARD) whose tap opens the
   * conversation that draws it; the session's own notification switches decide it as they decide any card's. A
   * scheduled run's own request is not pushed here: its SCHEDULE_WIDEN item already was (`notifySchedule`).
   */
  async notifyScheduleCard(requestId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const request = await this.prisma.scheduleChangeRequest.findUnique({
        where: { id: requestId },
        select: {
          ownerId: true, kind: true, state: true, askedBy: true, askedBySessionId: true, proposed: true,
          schedule: { select: { title: true } },
        },
      });
      if (!request || request.state !== 'PENDING' || request.askedBy === 'RUN' || !request.askedBySessionId) return;
      const { explicitTitle, renderTitle, renderBody } = scheduleCardWords(request);
      await this.sendDecisionCard(request.ownerId, {
        key: `schedule-card:${requestId}`,
        kind: 'SCHEDULE_CARD',
        sessionId: request.askedBySessionId,
        projectId: null,
        taskId: null,
        subjectId: requestId,
        title: explicitTitle ?? serverTranslator('en').t('server.pushOwnerCardScheduleDefaultTitle'),
        body: renderBody('en'),
        renderTitle,
        renderBody,
        open: true,
      });
    } catch (err) {
      this.log.warn(`schedule card notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * The orphan sweep found a pending item of a project with no coordinator to tell: nobody can move it,
   * or the one who can was never told (docs/evidence-always-has-an-addressee-design.md §4). Called once
   * per orphan, after the sweep's ledger row committed (`ProjectOrphanSweepService`), so a push that
   * fails is not tried again: the item stays on `GET /projects/:id/pending-addressees`.
   * It names the task the item is about and, for a quiet run, that run's session, so a tap opens what the
   * alert is about (the session, else the task) rather than a project page that does not show it.
   * The sweep's other push to the owner goes out here too: the project it paused over an ended
   * coordinator, naming that conversation, where writing to it is what brings the coordinator back.
   */
  async notifyProjectOrphan(input: {
    ownerId: string; projectId: string; noticeId: string; title: string; body: string;
    render?: (locale: UiLanguage) => { title: string; body: string };
    taskId: string; sessionId: string | null;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      const person = await this.answersFor(input.ownerId, { projectId: input.projectId });
      const { tokens, chats, preferences } = await this.channels(input.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      const alertFor = (locale: UiLanguage) => (input.render ? input.render(locale) : { title: input.title, body: input.body });
      const collapseId = `project-orphan-${input.noticeId}`;
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: { alert: alertFor(locale), sound: 'default', 'thread-id': input.projectId },
        kind: 'project-orphan', projectID: input.projectId, taskID: input.taskId,
        ...(input.sessionId ? { sessionID: input.sessionId } : {}),
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        this.background(this.chatOther(chats, { kind: 'project-orphan', ...alertFor(locale), collapseId, projectId: input.projectId }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', collapseId, preferences);
    } catch (err) {
      this.log.warn(`project orphan notify failed: ${(err as Error).message}`);
    }
  }

  async notifyConfirmationProblems(recordId: string): Promise<void> {
    if (!this.enabled) return;
    try {
      const record = await this.prisma.taskOwnerConfirmationReviewRecord.findUnique({
        where: { id: recordId },
        select: {
          kind: true,
          ownerId: true,
          taskId: true,
          body: true,
          task: { select: { title: true } },
          review: { select: { request: { select: { sessionId: true } } } },
        },
      });
      if (!record || record.kind !== 'PROBLEMS') return;
      const count = ((record.body ?? {}) as { problems?: unknown[] }).problems?.length ?? 0;
      const person = await this.answersFor(record.ownerId, { taskId: record.taskId });
      const { tokens, chats, preferences } = await this.channels(record.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      const alertFor = (locale: UiLanguage) => ({
        title: record.task.title,
        body: serverTranslator(locale).t('server.pushConfirmationProblems', { count }),
      });
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: {
          alert: alertFor(locale),
          sound: 'default',
          'thread-id': `task-${record.taskId}`,
        },
        kind: 'confirmation-problems',
        sessionID: record.review.request.sessionId,
        taskID: record.taskId,
        recordID: recordId,
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        this.background(this.chatOther(chats, {
          kind: 'confirmation-problems', ...alertFor(locale), collapseId: `confirmation-problems-${recordId}`,
          sessionId: record.review.request.sessionId,
        }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', `confirmation-problems-${recordId}`, preferences);
    } catch (err) {
      this.log.warn(`confirmation problems notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * A condition that cannot be read (docs/condition-triggers-design.md §5.3, conditions/condition-attention.ts): sent
   * once, when it enters UNKNOWN, and never for RUNNER_ASLEEP. The tap opens the conversation it came from;
   * `ownerRequestID` names its Waiting on you item. Best-effort: a failure is logged, never thrown.
   */
  async notifyCondition(alert: {
    ownerId: string;
    conditionId: string;
    /** The conversation the condition was created from, which the tap opens; null for none. */
    sessionId: string | null;
    ownerRequestId: string | null;
    title: string;
    body: string;
    render?: (locale: UiLanguage) => { title: string; body: string };
    collapseId: string;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      for (const { person, tokens, chats, asker, preferences } of await this.cardReaches(alert.ownerId, alert.ownerRequestId, { sessionId: alert.sessionId })) {
        const sessionId = asker ? null : alert.sessionId;
        const alertFor = (locale: UiLanguage) => (alert.render ? alert.render(locale) : { title: alert.title, body: alert.body });
        const buildPayload = (locale: UiLanguage) => JSON.stringify({
          aps: { alert: alertFor(locale), sound: 'default', 'thread-id': `condition-${alert.conditionId}` },
          kind: 'condition',
          conditionID: alert.conditionId,
          ...(sessionId ? { sessionID: sessionId } : {}),
          ...(alert.ownerRequestId ? { ownerRequestID: alert.ownerRequestId } : {}),
        });
        if (chats.length > 0) {
          const locale = await this.accountLocale(person, preferences);
          this.background(this.chatOther(chats, {
            kind: 'condition', ...alertFor(locale), collapseId: alert.collapseId, sessionId,
          }, locale));
        }
        await this.deliver(tokens, buildPayload, 'alert', '10', alert.collapseId, preferences);
      }
    } catch (err) {
      this.log.warn(`condition notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * The alert a NOTIFY_USER watch's Match causes (docs/watch-contract.md §6). The delivery worker
   * calls it only after it has acknowledged the delivery, so it runs at most once per generation;
   * collapsed on the watch and generation all the same, so nothing could ever stack a second banner
   * for one. Best-effort like the other pushes: a failure is logged, never thrown.
   *
   * No badge: that count means "sessions needing your reply", and a watch that fired is not one.
   */
  async notifyWatchMatched(input: {
    ownerId: string;
    watchId: string;
    generation: number;
    /** The Match's reason, in the contract's vocabulary. */
    reason: string;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      const watch = await this.isTeam(input.ownerId)
        ? await this.prisma.watch.findUnique({ where: { id: input.watchId }, select: { observerSessionId: true } })
        : null;
      const person = await this.answersFor(input.ownerId, { sessionId: watch?.observerSessionId });
      const { tokens, chats, preferences } = await this.channels(input.ownerId, person);
      if (tokens.length === 0 && chats.length === 0) return;
      const titleFor = (locale: UiLanguage) => serverTranslator(locale).t('server.pushWatchMatchedTitle');
      const buildPayload = (locale: UiLanguage) => JSON.stringify({
        aps: {
          alert: { title: titleFor(locale), body: input.reason },
          sound: 'default',
          'thread-id': `watch-${input.watchId}`,
        },
        watchID: input.watchId,
        generation: input.generation,
        kind: 'watch-matched',
      });
      if (chats.length > 0) {
        const locale = await this.accountLocale(person, preferences);
        this.background(this.chatOther(chats, {
          kind: 'watch-matched', title: titleFor(locale), body: input.reason, collapseId: `watch-${input.watchId}-${input.generation}`,
        }, locale));
      }
      await this.deliver(tokens, buildPayload, 'alert', '10', `watch-${input.watchId}-${input.generation}`, preferences);
    } catch (err) {
      this.log.warn(`watch notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell the owner a wakeup their session asked for is not running (docs/long-running-loop-contract.md §4):
   * a loop none of whose ticks has reached the engine for max(2 × every, 15 minutes) — the dead-man signal —
   * or a one-shot wakeup dropped because its session had FAILED.
   *
   * Once per failure, and that is the caller's to guarantee: for a loop, the scheduled-wakeup worker's
   * compare-and-set on `session_wakeup_loop.alerted_at`, which only a later run of the loop lets fire again;
   * for a one-shot wakeup, the compare-and-set that dropped it. Collapsed on that failure all the same. The
   * tap opens the session. No badge: nothing here is waiting for a reply. Best-effort like the others: a
   * failure is logged, never thrown.
   */
  async notifyLoopMissed(input: {
    ownerId: string;
    sessionId: string;
    /** The session's title, which the alert is titled with as the session's other alerts are. */
    title: string | null;
    /** A loop: how many of its due times have not run since its last run, and when this failure was
     *  alerted. Or a one-shot wakeup, dropped. */
    missed: { loopId: string; ticks: number; alertedAt: Date } | { wakeupId: string };
    reason: WakeupMissedReason;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      // Feishu only, never a device: nobody has to act on it now, and the session or the space shows it
      // when its owner next looks (a phone banner here was a lock-screen line about Orbit's own housekeeping).
      const person = await this.answersFor(input.ownerId, { sessionId: input.sessionId });
      const { chats, preferences } = await this.channels(input.ownerId, person);
      if (chats.length === 0) return;
      const locale = await this.accountLocale(person, preferences);
      const { t } = serverTranslator(locale);
      const { missed } = input;
      const reason = t(WAKEUP_MISSED_REASON_KEYS[input.reason]);
      const alert = {
        title: input.title || 'Orbit',
        body: 'loopId' in missed
          ? t('server.pushLoopMissedBody', { ticks: missed.ticks, reason })
          : t('server.pushWakeupDroppedBody', { reason }),
      };
      const collapseId = 'loopId' in missed ? `loop-${missed.loopId}-${missed.alertedAt.getTime()}` : `wakeup-${missed.wakeupId}`;
      this.background(this.chatOther(chats, {
        kind: 'loopId' in missed ? 'loop-missed' : 'wakeup-dropped', ...alert, collapseId, sessionId: input.sessionId,
      }, locale));
    } catch (err) {
      this.log.warn(`wakeup missed notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell the owner a wiki space's spot checks sent it back to Manual (wiki contract
   * `reviewModes.spotChecks.trip`): too many of what its review mode applied at once were rejected.
   *
   * Once per trip, and that is the caller's to guarantee, not this method's: the switch to Manual is a
   * compare-and-set on the space, and only the transaction that won it calls here, after it commits.
   * No badge — nothing here is waiting for a reply. Best-effort like the others: a failure is logged,
   * never thrown, and the space is Manual whether or not the phone rang.
   */
  async notifyWikiReviewModeTripped(input: {
    ownerId: string;
    spaceId: string;
    title: string;
    rejected: number;
    window: number;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      // Feishu only, never a device: nobody has to act on it now, and the session or the space shows it
      // when its owner next looks (a phone banner here was a lock-screen line about Orbit's own housekeeping).
      const { chats, preferences } = await this.channels(input.ownerId);
      if (chats.length === 0) return;
      const locale = await this.accountLocale(input.ownerId, preferences);
      const { t } = serverTranslator(locale);
      const body = JSON.stringify({
        aps: {
          alert: {
            title: t('server.pushWikiReviewModeManualTitle'),
            body: t('server.pushWikiReviewModeManualBody', {
              title: input.title,
              rejected: String(input.rejected),
              window: String(input.window),
            }),
          },
          sound: 'default',
          'thread-id': `wiki-${input.spaceId}`,
        },
        wikiSpaceID: input.spaceId,
        kind: 'wiki-review-mode-manual',
      });
      this.background(this.chatOfPush(chats, body, locale));
    } catch (err) {
      this.log.warn(`wiki review-mode notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell the owner an Automatic wiki space's maintenance extraction entered a timed cooldown (wiki
   * contract `reviewModes.verification.fallback`): too many of the latest maintenance add/amend
   * proposals had no support in their own sources. The space stays in Automatic so verification
   * and challenge triage remain active, and auto-probes recovery after the cooldown elapses.
   */
  async notifyWikiVerificationTripped(input: {
    ownerId: string;
    spaceId: string;
    title: string;
    unsupported: number;
    window: number;
    cooldownUntil?: string;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      // Feishu only, never a device: nobody has to act on it now, and the session or the space shows it
      // when its owner next looks (a phone banner here was a lock-screen line about Orbit's own housekeeping).
      const { chats, preferences } = await this.channels(input.ownerId);
      if (chats.length === 0) return;
      const locale = await this.accountLocale(input.ownerId, preferences);
      const { t } = serverTranslator(locale);
      const body = JSON.stringify({
        aps: {
          alert: {
            title: t('server.pushWikiVerificationTrippedTitle'),
            body: t('server.pushWikiVerificationTrippedBody', {
              title: input.title,
              unsupported: String(input.unsupported),
              window: String(input.window),
            }),
          },
          sound: 'default',
          'thread-id': `wiki-${input.spaceId}`,
        },
        wikiSpaceID: input.spaceId,
        kind: 'wiki-review-mode-tiered',
      });
      this.background(this.chatOfPush(chats, body, locale));
    } catch (err) {
      this.log.warn(`wiki verification notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * Tell the owner a wiki space's maintenance run has failed `failures` times in a row (wiki contract
   * `maintenance.health.notify`): nothing new reaches the wiki until a run succeeds.
   *
   * Once per streak, and that is the caller's to guarantee: only the failure report whose increment
   * made the cursor's count exactly the threshold calls here. No badge — nothing is waiting for a
   * reply. Best-effort like the others: the failure is recorded whether or not the phone rang.
   */
  /**
   * The owner's one alert that runs keep reading Claude sessions and find no memory write in them (contract
   * `maintenance.health.notifyNoNotes`). The failing alert's kind and thread: it opens the same space.
   */
  async notifyWikiMemoryWritesQuiet(input: { ownerId: string; spaceId: string; title: string; runs: number }): Promise<void> {
    if (!this.enabled) return;
    try {
      // Feishu only, never a device: nobody has to act on it now, and the session or the space shows it
      // when its owner next looks (a phone banner here was a lock-screen line about Orbit's own housekeeping).
      const { chats, preferences } = await this.channels(input.ownerId);
      if (chats.length === 0) return;
      const locale = await this.accountLocale(input.ownerId, preferences);
      const { t } = serverTranslator(locale);
      const body = JSON.stringify({
        aps: {
          alert: {
            title: t('server.pushWikiMemoryWritesQuietTitle', { runs: String(input.runs) }),
            body: t('server.pushWikiMemoryWritesQuietBody', { title: input.title }),
          },
          sound: 'default',
          'thread-id': `wiki-${input.spaceId}`,
        },
        wikiSpaceID: input.spaceId,
        kind: 'wiki-maintenance-failing',
      });
      this.background(this.chatOfPush(chats, body, locale));
    } catch (err) {
      this.log.warn(`wiki memory writes notify failed: ${(err as Error).message}`);
    }
  }

  /**
   * The owner's one alert that maintenance runs keep finding a repository somebody has to set right — another
   * repository's folder, or a credential the remote refused (wiki contract `maintenance.health.notifyRepository`): the
   * failing alert's kind and thread, so it opens the same space, in the reason's own words.
   */
  async notifyWikiRepositoryAttention(input: { ownerId: string; spaceId: string; title: string; runs: number; detail: string }): Promise<void> {
    if (!this.enabled) return;
    try {
      // Feishu only, never a device: nobody has to act on it now, and the session or the space shows it
      // when its owner next looks (a phone banner here was a lock-screen line about Orbit's own housekeeping).
      const { chats, preferences } = await this.channels(input.ownerId);
      if (chats.length === 0) return;
      const locale = await this.accountLocale(input.ownerId, preferences);
      const { t } = serverTranslator(locale);
      const rawDetail = input.detail.split('\n', 1)[0]!.trim();
      const detail = rawDetail.length > 160 ? `${rawDetail.slice(0, 159)}…` : rawDetail;
      const body = JSON.stringify({
        aps: {
          alert: {
            title: t('server.pushWikiRepositoryAttentionTitle', { runs: String(input.runs) }),
            body: t('server.pushWikiRepositoryAttentionBody', { title: input.title, detail }),
          },
          sound: 'default',
          'thread-id': `wiki-${input.spaceId}`,
        },
        wikiSpaceID: input.spaceId,
        kind: 'wiki-maintenance-failing',
      });
      this.background(this.chatOfPush(chats, body, locale));
    } catch (err) {
      this.log.warn(`wiki repository notify failed: ${(err as Error).message}`);
    }
  }

  async notifyWikiMaintenanceFailing(input: {
    ownerId: string;
    spaceId: string;
    title: string;
    failures: number;
    lastError: string | null;
  }): Promise<void> {
    if (!this.enabled) return;
    try {
      // Feishu only, never a device: nobody has to act on it now, and the session or the space shows it
      // when its owner next looks (a phone banner here was a lock-screen line about Orbit's own housekeeping).
      const { chats, preferences } = await this.channels(input.ownerId);
      if (chats.length === 0) return;
      const locale = await this.accountLocale(input.ownerId, preferences);
      const { t } = serverTranslator(locale);
      const said = (input.lastError ?? '').split('\n', 1)[0]!.trim();
      const error = said.length > 160 ? `${said.slice(0, 159)}…` : said;
      const body = JSON.stringify({
        aps: {
          alert: {
            title: t('server.pushWikiMaintenanceFailingTitle', { failures: String(input.failures) }),
            body: error
              ? t('server.pushWikiMaintenanceFailingBodyWithError', { title: input.title, error })
              : t('server.pushWikiMaintenanceFailingBody', { title: input.title }),
          },
          sound: 'default',
          'thread-id': `wiki-${input.spaceId}`,
        },
        wikiSpaceID: input.spaceId,
        kind: 'wiki-maintenance-failing',
      });
      this.background(this.chatOfPush(chats, body, locale));
    } catch (err) {
      this.log.warn(`wiki maintenance notify failed: ${(err as Error).message}`);
    }
  }

  /** Session IDs that currently "need your reply" for this owner — the badge is this set's size.
   *  Mirrors the client's SessionGrouping.needsYou: an Open, non-ending RUNNING session with at
   *  least one PENDING approval, plus the coordinator conversations carrying one of the four owner
   *  items (§7.6 V13). Counting sessions (not approval rows) keeps the badge equal to what the app
   *  shows, and excludes approvals on completed, trashed, or ending sessions.
   *
   *  THE FOUR ARE IN THE SAME COUNT, and that is not a second opinion about them: the session list,
   *  the menu bar and the needs-you banner all read them off the same rows, and a phone whose badge
   *  says 0 above a banner saying "Approve merge to main" is one fact told two ways. Only the four
   *  — an exception the coordinator is still working through is not the owner's and is not counted
   *  (owner decision 10) — which is what `ownerItemKind` decides, in one place.
   *
   *  The owner-item half does not carry the RUNNING gate: a coordinator conversation sits at
   *  AWAITING_INPUT precisely while it is waiting for the answer, which is the state this exists to
   *  make visible. It does carry the same gate a card does — a project with no coordinator bound,
   *  or one whose conversation was filed away, is counted by neither (`readOwnerItemSessionIds`).
   *
   *  The open owner requests (`request_owner_action`) and the waiting task moves are counted the
   *  same way and for the same reason: a card only the owner can answer, on the conversation that
   *  asked (and, for a move, the target project's coordinator) — `readOwnerRequestWaits`.
   *
   *  In a team, only what waits on the reader (docs/team-design.md §5): a permission prompt on the member whose turn is
   *  running, a card about the team's own resources on each admin, everything else on the one the work answers to.
   *  Another member's is theirs to answer, shared or not. A card asked in a conversation the reader does not see is
   *  named by its own id instead. */
  async needsYouSessions(reader: WorkReader): Promise<string[]> {
    const viewer = viewerFrom(reader);
    const waits = await this.waits(viewer.ownerId);
    if (seesAll(viewer)) return [...new Set(waits.map((wait) => wait.sessionId))];
    const waiting = await this.waitsByPerson(viewer.ownerId, waits);
    const [first, ...others] = await Promise.all(viewer.people.map((person) => this.waitingOn(viewer.ownerId, person, waiting.get(person)).then(({ ids }) => ids)));
    return first.filter((id) => others.every((ids) => ids.includes(id)));
  }

  /**
   * Of `ids` that `needsYouSessions` gave for this member, the cards asked in a conversation they do not see, each as
   * its alert names it: what is asked and by whom, and nothing of the conversation (docs/team-design.md §7.3).
   */
  async unseenCards(ownerId: string, personId: string, ids: readonly string[], locale: UiLanguage): Promise<Array<{ title: string; body: string }>> {
    if (personId === ownerId || ids.length === 0) return [];
    const id = { in: [...ids] };
    const orderBy = { createdAt: 'asc' } as const;
    const [approvals, requests, schedules] = await Promise.all([
      this.prisma.approval.findMany({ where: { id, session: { ownerId } }, orderBy, select: { sessionId: true, toolName: true } }),
      this.prisma.ownerRequest.findMany({ where: { id, ownerId }, orderBy, select: { askedBySessionId: true, kind: true, title: true } }),
      this.prisma.scheduleChangeRequest.findMany({
        where: { id, ownerId }, orderBy, select: { askedBySessionId: true, kind: true, proposed: true, schedule: { select: { title: true } } },
      }),
    ]);
    const { t } = serverTranslator(locale);
    const cards = [
      ...approvals.map(({ sessionId, toolName }) => ({ sessionId, title: t('server.feishuWithheldCardTitle'), body: t('server.pushApprovalBody', { toolName }) })),
      ...requests.map(({ askedBySessionId, kind, title }) => ({ sessionId: askedBySessionId, ...ownerRequestAlert(kind as FiledOwnerRequestKind, title, locale) })),
      ...schedules.map((request) => {
        const { explicitTitle, renderTitle, renderBody } = scheduleCardWords(request);
        return { sessionId: request.askedBySessionId, title: explicitTitle ?? renderTitle!(locale), body: renderBody(locale) };
      }),
    ];
    // One they can see by now is left out: its conversation is what waits on them.
    const named = await Promise.all(cards.map(async ({ sessionId, title, body }) => {
      const asker = await this.unseenAsker(ownerId, personId, { sessionId });
      return asker ? [{ title: `${title} · ${asker}`, body }] : [];
    }));
    return named.flat();
  }

  /** The conversations of the account's that need somebody, and about what: the `cards` asked in one, or the work an item is about. */
  private async waits(ownerId: string): Promise<Array<WorkRef & { sessionId: string; cards?: string[] }>> {
    const [rows, blockedOnOwner, withSubagents, outsideTurn, askedOfOwner, decisionCards] = await Promise.all([
      this.prisma.session.findMany({
        where: {
          ownerId,
          ...turnStateFilter(['IN_FLIGHT']),
          // A LANDING row never has a turn in flight; named anyway, so no scan can ever count one.
          sessionKind: 'CONVERSATION',
          completedAt: null,
          archivedAt: null,
          deletedAt: null,
          cancelRequestedAt: null,
          approvals: { some: { status: 'PENDING' } },
        },
        select: { id: true, taskId: true, approvals: { where: { status: 'PENDING' }, select: { id: true, toolName: true } } },
      }),
      readOwnerItemSessionIds(this.prisma, ownerId),
      // The conversations, at any status, whose running SubAgent asked a card (docs/subagent-design.md §5.3).
      this.prisma.session.findMany({
        where: {
          ownerId,
          sessionKind: 'CONVERSATION',
          completedAt: null,
          archivedAt: null,
          deletedAt: null,
          cancelRequestedAt: null,
          runningSubagents: { isEmpty: false },
          approvals: { some: { status: 'PENDING', subagentRunId: { not: null } } },
        },
        select: {
          id: true,
          approvals: { where: { status: 'PENDING', subagentRunId: { not: null } }, select: { id: true, toolName: true, subagentRunId: true } },
        },
      }),
      // The conversations whose card was raised outside a dispatched turn, which leaves the status at AWAITING_INPUT
      // (docs/session-three-state-design.md §11.3 item 2): which of their cards count is `outsideTurnCards` below.
      this.prisma.session.findMany({
        where: {
          ownerId,
          sessionKind: 'CONVERSATION',
          completedAt: null,
          archivedAt: null,
          deletedAt: null,
          cancelRequestedAt: null,
          ...OUTSIDE_TURN_CARD_SESSIONS,
          approvals: { some: { status: 'PENDING', subagentRunId: null } },
        },
        select: {
          id: true,
          taskId: true,
          // isSessionGenerating's (common/session-generating.ts).
          ...TURN_STATE_SELECT,
          engineTurnActive: true,
          runningBgShells: true,
          approvals: {
            where: { status: 'PENDING', subagentRunId: null },
            select: { id: true, toolName: true, backgroundJobId: true, toolUseId: true },
          },
        },
      }),
      // The conversations an open owner request or a waiting task move is counted on (MOVE_REQUEST).
      readOwnerRequestWaits(this.prisma, ownerId),
      // The conversations a decision card of the owner's is drawn in (`owner-cards.ts`): what `notifyDecisionCards`
      // pushes about, so the badge its push carries counts the conversation it opens.
      readOwnerCards(this.prisma, ownerId),
    ]);
    const visible = new Set((await visibleQuestions(this.prisma, rows.filter(r => r.taskId).flatMap(r => r.approvals))).map(a => a.id));
    // A running SubAgent's card is a question whatever its parent is doing (docs/subagent-design.md §5.3): a
    // background SubAgent waiting on a person while its parent sits idle needs them as much as a blocked turn.
    const subagentCards = await visibleQuestions(this.prisma, await runningSubagentCards(this.prisma, withSubagents.flatMap(
      (r) => (r.approvals ?? []).map((card: { id: string; toolName: string; subagentRunId?: string | null }) => ({ ...card, sessionId: r.id })),
    )));
    // A turn's card whose call has returned is over (the reap's finished-call rule, `reapApprovalsOfEndedTurns`).
    const turnCalls = (outsideTurn ?? []).flatMap((r) => outsideTurnCards(r)
      .filter((card) => card.backgroundJobId == null && card.toolUseId)
      .map((card) => ({ sessionId: r.id, toolUseId: card.toolUseId as string })));
    const returned = await returnedToolCalls(this.prisma, turnCalls);
    const ids = (cards: Array<{ id: string }> | undefined) => (cards ?? []).map((card) => card.id);
    const askedOutsideTurn: Array<{ sessionId: string; cards: string[] }> = [];
    for (const r of outsideTurn ?? []) {
      const cards = outsideTurnCards(r).filter((card) => !card.toolUseId || !returned.has(toolCallKey(r.id, card.toolUseId)));
      const shown = cards.length > 0 && r.taskId ? await visibleQuestions(this.prisma, cards) : cards;
      if (shown.length > 0) askedOutsideTurn.push({ sessionId: r.id, cards: ids(shown) });
    }
    return [
      ...rows.filter(r => !r.taskId || r.approvals.some(a => visible.has(a.id)))
        .map(r => ({ sessionId: r.id, cards: ids(r.taskId ? r.approvals.filter(a => visible.has(a.id)) : r.approvals) })),
      ...subagentCards.map(card => ({ sessionId: card.sessionId, cards: [card.id] })),
      ...askedOutsideTurn,
      ...blockedOnOwner.map((sessionId) => ({ sessionId })),
      ...askedOfOwner,
      ...decisionCards.filter((card) => card.open).map(({ sessionId, projectId, taskId }) => ({ sessionId, projectId, taskId })),
    ];
  }

  /** Of a team's `waits`, the conversations waiting on each member, each with the cards in it they answer. */
  private async waitsByPerson(ownerId: string, waits: Awaited<ReturnType<PushService['waits']>>): Promise<Map<string, Map<string, Set<string>>>> {
    const deciders = await decidersOf(this.prisma, ownerId, waits.flatMap((wait) => wait.cards ?? []));
    const admins = [...deciders.values()].includes('ADMINS') ? await adminsOf(this.prisma, ownerId) : [];
    const answerers = await answerersOf(this.prisma, ownerId, waits);
    const waiting = new Map<string, Map<string, Set<string>>>();
    const add = (person: string | null | undefined, sessionId: string, card?: string) => {
      if (!person) return;
      const theirs = waiting.get(person) ?? new Map<string, Set<string>>();
      const cards = theirs.get(sessionId) ?? new Set<string>();
      waiting.set(person, theirs.set(sessionId, card ? cards.add(card) : cards));
    };
    waits.forEach(({ sessionId, cards }, i) => {
      if (!cards) return add(answerers[i], sessionId);
      for (const id of cards) {
        const by = deciders.get(id);
        for (const person of by === 'ADMINS' ? admins : [by?.personId]) add(person, sessionId, id);
      }
    });
    return waiting;
  }

  /**
   * What waits on one member, of what `waitsByPerson` found: a conversation they see, and out of one they do not see each
   * card they answer, by its own id (docs/team-design.md §7.3). `alerted` adds the other ids an alert about the same may
   * carry, sent while they did see the conversation, or while they did not.
   */
  private async waitingOn(ownerId: string, personId: string, waiting: ReadonlyMap<string, ReadonlySet<string>> = new Map()): Promise<{ ids: string[]; alerted: string[] }> {
    const hidden = await hiddenWork(this.prisma, { ownerId, people: [personId] }, [...waiting.keys()]);
    return {
      ids: [...waiting].flatMap(([sessionId, cards]) => (hidden.has(sessionId) ? [...cards] : [sessionId])),
      alerted: [...waiting].flatMap(([sessionId, cards]) => (hidden.has(sessionId) && cards.size === 0 ? [] : [sessionId, ...cards])),
    };
  }

  /**
   * Everybody whose badge or Feishu cards a reconcile of this account may move, and what waits on them in it. In a team:
   * the members something waits on, those a card may still be open for, and whoever this process last sent a count that
   * has since left or only looks on, for whom nothing waits any more.
   */
  private async waitingPerPerson(ownerId: string): Promise<Array<{ personId: string; ids: string[]; alerted?: string[] }>> {
    if (!(await this.isTeam(ownerId))) return [{ personId: ownerId, ids: await this.needsYouSessions(ownerId) }];
    const waiting = await this.waitsByPerson(ownerId, await this.waits(ownerId));
    const [members, carded] = await Promise.all([
      this.prisma.accountMember.findMany({ where: { accountId: ownerId, removedAt: null, role: { not: 'VIEWER' } }, select: { userId: true } }),
      this.feishu ? this.prisma.feishuMember.findMany({ where: { app: { ownerId } }, select: { userId: true } }) : [],
    ]);
    const live = new Set(members.map((member) => member.userId));
    const told = [...this.badgeState.keys()].filter((key) => key.startsWith(badgeKey(ownerId, ''))).map((key) => key.slice(ownerId.length + 1));
    const people = new Set([...[...waiting.keys()].filter((id) => live.has(id)), ...carded.map((member) => member.userId), ...told]);
    return Promise.all([...people].map(async (personId) =>
      ({ personId, ...(live.has(personId) ? await this.waitingOn(ownerId, personId, waiting.get(personId)) : { ids: [] }) })));
  }

  /** Debounced: something that could lower `ownerId`'s "needs you" count happened (an approval
   *  resolved, a session left RUNNING, a session ended — possibly on another device). Coalesce a
   *  burst into one silent sync. Called from RealtimeService.publish() on the event's origin replica. */
  scheduleBadgeSync(ownerId: string): void {
    // The same reconcile closes the owner's chat cards that no longer hold (§6.2), so it runs with a chat bot alone too.
    if (!this.enabled) return;
    clearTimeout(this.syncTimers.get(ownerId));
    this.syncTimers.set(
      ownerId,
      setTimeout(() => {
        this.syncTimers.delete(ownerId);
        void this.reconcileBadge(ownerId);
      }, SYNC_DEBOUNCE_MS),
    );
  }

  /** Recompute the owner's badge; if it moved or a session dropped out of "needs you", push a
   *  silent badge update to their devices and name the sessions whose banners should be cleared.
   *  Then, from the same "needs you", close the owner's cards in the chat bots whose matter was settled
   *  elsewhere (docs/feishu-bot-design.md §6.2) — whether or not the badge moved: an approval
   *  answered beside another still pending leaves the count where it was. */
  private async reconcileBadge(ownerId: string): Promise<void> {
    try {
      for (const { personId, ids, alerted } of await this.waitingPerPerson(ownerId)) {
        const key = badgeKey(ownerId, personId);
        const delta = badgeDiff(this.badgeState.get(key), ids, alerted);
        if (delta.badge === 0) this.badgeState.delete(key);
        else this.badgeState.set(key, { badge: delta.badge, sessions: delta.sessions });
        // What the chat cards go by is what waits under the id it has now: a hidden session's own id would draw its words.
        const needsYou = new Set(ids);
        if (personId === ownerId) {
          for (const transport of this.chatTransports) this.background(this.reconcileChat(transport, ownerId, needsYou));
        } else if (this.feishu) {
          this.background(this.closeFeishuCards(ownerId, personId, needsYou));
        }
        if (delta.changed) await this.syncBadge(ownerId, personId, delta.badge, delta.clearSessions);
      }
    } catch (err) {
      this.log.warn(`badge sync failed: ${(err as Error).message}`);
    }
  }

  /** A chat bot's half of the reconcile. A card another call held is looked at again once that call can have let go. */
  private async reconcileChat(transport: ChatTransport, ownerId: string, needsYou: ReadonlySet<string>): Promise<void> {
    const { busy } = await transport.reconcile(ownerId, needsYou);
    if (busy) setTimeout(() => this.scheduleBadgeSync(ownerId), CHAT_BUSY_RETRY_MS).unref?.();
  }

  /** The Feishu half of a team member's reconcile. A card another call held is looked at again once that call can have let go. */
  private async closeFeishuCards(ownerId: string, personId: string, needsYou: ReadonlySet<string>): Promise<void> {
    const target = this.feishu ? await this.feishu.target(ownerId, personId) : null;
    if (!target || !this.feishu) return;
    const { busy } = await this.feishu.closeSettled(target, needsYou);
    if (busy) setTimeout(() => this.scheduleBadgeSync(ownerId), CHAT_BUSY_RETRY_MS).unref?.();
  }

  /** Silent (content-available) push: updates the icon badge with no banner/sound, and carries
   *  `clearSessions` so a backgrounded app can remove the now-stale delivered approval banners. */
  private async syncBadge(ownerId: string, personId: string, badge: number, clearSessions: string[]): Promise<void> {
    const tokens = await this.targets(personId);
    if (tokens.length === 0) return;
    const body = JSON.stringify({
      aps: { 'content-available': 1, badge: await this.appBadge(ownerId, personId, badge) },
      ...(clearSessions.length ? { clearSessions } : {}),
    });
    await this.deliver(tokens, body, 'background', '5');
  }

  /**
   * Route only eligible registrations; stale failures cannot prune a newer token/account binding.
   * When `buildPayload` is a locale-parameterized builder, target `DeviceToken[]` are grouped by
   * resolved `UiLanguage` (`user.preferences.uiLanguage !== 'system' ? user.preferences.uiLanguage : (token.locale ?? 'en')`)
   * before fanning out so each locale is built once per group.
   * Each send (and FCM retry) first checks the row is unchanged and its login session still live.
   */
  private async deliver(
    tokens: PushToken[],
    buildPayload: PushPayloadBuilder,
    pushType: 'alert' | 'background',
    priority: '10' | '5',
    rawCollapseId?: string,
    ownerPreferences?: unknown,
  ): Promise<number> {
    if (tokens.length === 0) return 0;
    const collapseId = rawCollapseId === undefined ? undefined : fitCollapseId(rawCollapseId);
    const sendGroup = async (group: PushToken[], unnamed: string): Promise<number> => {
      // Every registration here is one person's, and the alert about one account.
      const account = pushType === 'alert' ? group[0]?.account : undefined;
      const body = account ? namingAccount(unnamed, account) : unnamed;
      const data = fcmData(body, pushType, randomUUID(), new Date().toISOString(), collapseId);
      const results = await Promise.all(group.map(async (t) => {
        const where = { id: t.id, token: t.token, userId: t.userId, updatedAt: t.updatedAt,
          platform: t.platform, bundleId: t.bundleId, environment: t.environment };
        const isCurrent = async () => Boolean(await this.prisma.deviceToken.findFirst({ where, select: { id: true } }))
          && (await this.withLiveSession([t])).length === 1;
        try {
          if (t.platform === 'android' && this.fcm.enabled && t.bundleId === this.fcm.packageName
            && t.environment === 'production') {
            const res = await this.fcm.send(t.token, { ...data, registrationKey: t.id }, isCurrent);
            if (res.invalidToken) await this.prisma.deviceToken.deleteMany({ where });
            else if (!res.accepted) this.log.warn(`FCM ${res.reason}`);
            return res.accepted;
          }
          if (t.platform === 'web' && this.web.enabled && t.bundleId === 'web' && t.environment === 'production') {
            const message = webPushMessage(body, pushType, collapseId);
            if (!message) return false;
            const res = await this.web.send(t.token, t.webKeys as unknown as WebPushKeys, message, isCurrent);
            if (res.invalidToken) await this.prisma.deviceToken.deleteMany({ where });
            else if (!res.accepted) this.log.warn(`Web Push ${res.reason}`);
            return res.accepted;
          }
          if (t.platform !== 'ios' || !this.apnsEnabled || t.bundleId !== this.bundleId
            || !['sandbox', 'production'].includes(t.environment)) return false;
          const environment = t.environment === 'sandbox' ? 'sandbox' : 'production';
          const host = environment === 'sandbox' ? APNS_HOST_SANDBOX : APNS_HOST_PROD;
          if (this.blockedApnsEnvironments.has(environment)) return false;
          if (!this.apnsCredentials[environment]) {
            this.blockedApnsEnvironments.add(environment);
            this.log.warn(`APNs ${environment} (${host}) skipped: no complete credentials configured; configure APNS_${environment.toUpperCase()}_KEY and APNS_${environment.toUpperCase()}_KEY_ID`);
            return false;
          }
          const auth = this.authToken(environment);
          if (!auth || !await isCurrent() || this.blockedApnsEnvironments.has(environment)) return false;
          const res = await this.send(host, t.token, body, auth, pushType, priority, collapseId);
          if (res.status === 403 && res.reason === 'BadEnvironmentKeyInToken') {
            // This rejects the signing key for the host, not the device token. Keep the registration.
            if (!this.blockedApnsEnvironments.has(environment)) {
              this.blockedApnsEnvironments.add(environment);
              this.log.warn(`APNs 403 BadEnvironmentKeyInToken for ${environment} (${host}); further sends skipped until API restart. Configure a key authorized for this environment with APNS_${environment.toUpperCase()}_KEY and APNS_${environment.toUpperCase()}_KEY_ID`);
            }
          } else if (res.status === 410 || res.reason === 'BadDeviceToken' || res.reason === 'Unregistered') {
            await this.prisma.deviceToken.deleteMany({ where });
          } else if (res.status >= 400) {
            this.log.warn(`APNs ${res.status} ${res.reason ?? ''} for ${environment} (${host})`);
          } else if (res.status === 0) {
            // send() folds a connection error and its 10 s timeout into status 0: without this line a
            // push that never reached Apple left no trace, indistinguishable from one Apple accepted.
            this.log.warn(`APNs no response (connection error or timeout) for ${environment} (${host})`);
          }
          return res.status >= 200 && res.status < 300;
        } catch {
          this.log.warn(`Push transport failed for ${t.platform}`);
          return false;
        }
      }));
      return results.filter(Boolean).length;
    };
    if (typeof buildPayload === 'string') return sendGroup(tokens, buildPayload);
    const prefs = ownerPreferences !== undefined
      ? ownerPreferences
      : await this.readUserPreferences(tokens[0].userId);
    const groups = new Map<UiLanguage, PushToken[]>();
    for (const token of tokens) {
      const locale = resolveDevicePushLocale(prefs, token.locale);
      const bucket = groups.get(locale);
      if (bucket) bucket.push(token);
      else groups.set(locale, [token]);
    }
    const counts = await Promise.all(
      [...groups.entries()].map(([locale, group]) => sendGroup(group, buildPayload(locale))),
    );
    return counts.reduce((sum, n) => sum + n, 0);
  }

  /** Cached provider JWT (ES256, kid=keyId, iss=teamId). Refreshed well before APNs's 1h limit. */
  private authToken(environment: ApnsEnvironment): string | null {
    const credentials = this.apnsCredentials[environment];
    if (!credentials) return null;
    const now = Math.floor(Date.now() / 1000);
    if (credentials.cached && now - credentials.cached.iat < 3000) return credentials.cached.token;
    const token = jwt.sign({ iss: this.teamId, iat: now }, credentials.p8, {
      algorithm: 'ES256',
      keyid: credentials.keyId,
    });
    credentials.cached = { token, iat: now };
    return token;
  }

  /** One APNs POST over a fresh HTTP/2 connection (approval events are infrequent — no pool). */
  private send(
    host: string,
    deviceToken: string,
    body: string,
    auth: string,
    pushType: 'alert' | 'background' = 'alert',
    priority: '10' | '5' = '10',
    collapseId?: string,
  ): Promise<{ status: number; reason?: string }> {
    return new Promise((resolve) => {
      const client = http2.connect(`https://${host}`);
      const done = (r: { status: number; reason?: string }) => {
        try {
          client.close();
        } catch {
          /* already closed */
        }
        resolve(r);
      };
      client.on('error', () => done({ status: 0 }));
      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${auth}`,
        'apns-topic': this.bundleId,
        'apns-push-type': pushType,
        'apns-priority': priority,
        // APNs caps this at 64 bytes; deliver() has already fitted it (fitCollapseId).
        ...(collapseId ? { 'apns-collapse-id': collapseId } : {}),
        'content-type': 'application/json',
      });
      let status = 0;
      let data = '';
      req.on('response', (h) => {
        status = Number(h[':status']) || 0;
      });
      req.on('data', (d) => {
        data += d;
      });
      req.on('end', () => {
        let reason: string | undefined;
        try {
          reason = data ? (JSON.parse(data).reason as string) : undefined;
        } catch {
          /* no JSON body */
        }
        done({ status, reason });
      });
      req.on('error', () => done({ status: 0 }));
      req.setTimeout(10_000, () => {
        try {
          req.close();
        } catch {
          /* ignore */
        }
        done({ status: 0 });
      });
      req.end(body);
    });
  }
}
