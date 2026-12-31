import { visibleQuestions } from '../sessions/run-question';
import { hiddenWork } from '../auth/work-visibility';
import { answeredBy } from '../owner-requests/request-deciders';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Injectable, Logger } from '@nestjs/common';
import { uuidToBase62, type FeishuMessageDetail, type FeishuPlatform, type UiLanguage } from '@orbit/shared';
import { uiTranslator } from '../common/ui-language';
import {
  approvalClass,
  renderFeishuCard,
  renderFeishuTerminalCard,
  renderFeishuWithheldCard,
  startedByLine,
  type FeishuAlert,
  type FeishuApprovalItem,
  type FeishuCard,
  type FeishuCardContext,
} from '../feishu/cards/feishu-cards';
import { feishuAnsweredChain } from '../feishu/feishu-answered-chain';
import { FeishuAppService } from '../feishu/feishu-app.service';
import { feishuOpenIdOf } from '../feishu/feishu-member';
import { resolveFeishuLocale } from '../feishu/feishu-locale';
import type { FeishuAppCredentials } from '../feishu/feishu-open-platform';
import { FeishuOutbound, feishuDedupeUuid, type FeishuSendResult } from '../feishu/feishu-outbound';
import { feishuTiming, type FeishuTiming } from '../feishu/feishu-timing';
import { translationInto } from '../sessions/card-translation';
import { translationLanguages } from '../sessions/turn-translation';
import { PrismaService } from '../prisma/prisma.service';
import { decryptSecret } from '../providers/provider-crypto';

/** The account's app, when alerts can go to its owner: switched on, allowed, an owner bound, its secret readable. */
export interface FeishuTarget {
  ownerId: string;
  appId: string;
  credentials: FeishuAppCredentials;
  openId: string;
  /** In a team, the member `openId` is: their cards are theirs alone. */
  personId?: string;
  detail: FeishuMessageDetail;
  approvalsInFeishu: boolean;
  /** "Show Orbit in Feishu" (§15.2): off, no card carries Open in Orbit or an Orbit link. */
  showOrbit: boolean;
  /** "Send alerts to Feishu": off, PushService sends this owner no alert card (PushService.channels). */
  alertsInFeishu: boolean;
  /** Resolved UI locale for card chrome and buttons (owner uiLanguage -> ClientVersion.locale -> platform); defaults to `'en'`. */
  locale?: UiLanguage;
}

/** The kind column of `feishu_message` (§6.1). */
export type FeishuMessageKind = FeishuAlert['kind'];

/** One card to send, or to update when a card with its collapse key was sent already. */
export interface FeishuCardSpec {
  /** What the card is merged on (§6.2), unique per app. */
  collapseKey: string;
  kind: FeishuMessageKind;
  sessionId?: string | null;
  approvalId?: string | null;
  openItemId?: string | null;
  /** Where Open in Orbit goes. */
  openUrl: string;
  /** The alert, drawn when the card is sent or updated; null when there is nothing left to show. */
  render: () => Promise<FeishuAlert | null>;
}

/** Attempts of one send or update before it is given up on (§6.3: "a bounded number of retries"). */
export const FEISHU_ALERT_ATTEMPTS = 3;
/** Rounds one caller sends or updates a card in, picking up what other callers announced meanwhile. */
const MAX_ROUNDS = 5;
/** Feishu updates a message only this long after it was sent (§6.2): an older card is left as it is. */
export const FEISHU_CARD_UPDATE_DAYS = 14;

/** `10:32 UTC`: when a card's matter was settled. Orbit does not know the owner's time zone, so it says which it uses. */
function clock(at: Date): string {
  return `${String(at.getUTCHours()).padStart(2, '0')}:${String(at.getUTCMinutes()).padStart(2, '0')} UTC`;
}

/**
 * What an approval card says once nothing on it waits any more (§6.2): every approval it lists answered the same way,
 * answered some of each, or no longer waited on (the turn that asked ended, the session stopped). Where it was answered
 * is the decision's own credential: `in Feishu` when every answer was a click on a Feishu card (`FEISHU`, recorded on
 * every such click since 0500), `in Orbit` when none was (any other credential, or none recorded); answers from both
 * name no place.
 */
export function approvalOutcome(
  listed: { toolName: string; status: string | null; decidedAt: Date | null; decidedCredentialKind: string | null }[],
  now: Date,
  locale: UiLanguage = 'en',
): string {
  const { t } = uiTranslator(locale);
  const decided = listed.filter((a) => a.status === 'ALLOWED' || a.status === 'DENIED');
  const at = decided.reduce<Date | null>((latest, a) => (a.decidedAt && (!latest || a.decidedAt > latest) ? a.decidedAt : latest), null) ?? now;
  const time = clock(at);
  if (listed.length === 0 || decided.length < listed.length) return t('server.feishuOutcomeNoLongerWaiting', { time: clock(now) });
  const inFeishu = decided.filter((a) => a.decidedCredentialKind === 'FEISHU').length;
  const where = inFeishu === decided.length ? 'feishu' : inFeishu === 0 ? 'orbit' : 'mixed';
  const questions = listed.some((a) => approvalClass(a.toolName) !== 'tool');
  if (!questions && decided.every((a) => a.status === 'ALLOWED')) {
    return where === 'feishu'
      ? t('server.feishuOutcomeAllowedInFeishu', { time })
      : where === 'orbit'
        ? t('server.feishuOutcomeAllowedInOrbit', { time })
        : t('server.feishuOutcomeAllowed', { time });
  }
  if (decided.every((a) => a.status === 'DENIED')) {
    return where === 'feishu'
      ? t('server.feishuOutcomeDeniedInFeishu', { time })
      : where === 'orbit'
        ? t('server.feishuOutcomeDeniedInOrbit', { time })
        : t('server.feishuOutcomeDenied', { time });
  }
  return where === 'feishu'
    ? t('server.feishuOutcomeAnsweredInFeishu', { time })
    : where === 'orbit'
      ? t('server.feishuOutcomeAnsweredInOrbit', { time })
      : t('server.feishuOutcomeAnswered', { time });
}

/** What an owner item's card says once the item is no longer open. */
export function ownerItemOutcome(
  item: { resolution: string | null; resolvedAt: Date | null } | null,
  now: Date,
  locale: UiLanguage = 'en',
): string {
  const { t } = uiTranslator(locale);
  if (!item) return t('server.feishuOutcomeNoLongerWaiting', { time: clock(now) });
  const time = clock(item.resolvedAt ?? now);
  return item.resolution === 'ANSWERED'
    ? t('server.feishuOutcomeAnsweredInOrbit', { time })
    : t('server.feishuOutcomeResolvedInOrbit', { time });
}

/**
 * Who started the session, when it was not the owner (§6.1): the outside sender of its first turn (migration 0502), and
 * where — the connected group its first Feishu chain is in, by the group's name, or else a direct message. Null for the
 * owner's own session. The line is stored with the card's alert, so the card keeps it once it is closed. A lookup that
 * fails costs the card this line, not the card.
 */
export async function feishuStartedBy(prisma: PrismaService, target: FeishuTarget, sessionId: string): Promise<string | null> {
  try {
    const first = await prisma.conversationTurn.findFirst({
      where: { sessionId, session: { ownerId: target.ownerId } },
      orderBy: [{ seq: 'asc' }],
      select: { externalSenderSource: true, externalSenderName: true },
    });
    if (first?.externalSenderSource !== 'FEISHU') return null;
    const thread = await prisma.feishuThread.findFirst({
      where: { sessionId, ownerId: target.ownerId, appId: target.appId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { chatId: true },
    });
    const route = thread
      ? await prisma.feishuChatRoute.findFirst({
        where: { appId: target.appId, ownerId: target.ownerId, chatId: thread.chatId },
        select: { chatName: true },
      })
      : null;
    return startedByLine(first.externalSenderName, route ? { group: route.chatName } : 'direct-message', target.locale ?? 'en');
  } catch {
    return null;
  }
}

interface OpenCard {
  id: string;
  kind: string;
  session_id: string | null;
  approval_id: string | null;
  open_item_id: string | null;
  alert: FeishuAlert | null;
}

/** Of these approvals, those a card to this target carries: in a team, the ones its member answers. */
async function answeredHere<Row extends { id: string }>(prisma: PrismaService, { ownerId, personId }: FeishuTarget, approvals: Row[]): Promise<Row[]> {
  if (!personId) return approvals;
  const answered = await answeredBy(prisma, { ownerId, people: [personId] }, approvals.map(({ id }) => id));
  return approvals.filter(({ id }) => answered.has(id));
}

/** The deployment's own address, as the other links it hands out are built (sign-in-providers.service.ts). */
function publicOrigin(): string {
  return (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
}

/** Open in Orbit: a session, a project, a task, or the app. */
export function orbitUrl(to: { sessionId?: string | null; projectId?: string | null; taskId?: string | null } = {}): string {
  if (to.sessionId) return `${publicOrigin()}/sessions/${uuidToBase62(to.sessionId)}`;
  if (to.projectId) return `${publicOrigin()}/projects/${uuidToBase62(to.projectId)}`;
  if (to.taskId) return `${publicOrigin()}/tasks/${uuidToBase62(to.taskId)}`;
  return `${publicOrigin()}/`;
}

/** The app's settings a card is drawn with, and where its Open in Orbit goes when it has one. */
function cardContext(target: FeishuTarget, openUrl: string): FeishuCardContext {
  return { detail: target.detail, approvalsInFeishu: target.approvalsInFeishu, showOrbit: target.showOrbit, openUrl, locale: target.locale ?? 'en' };
}

/** The card drawn in place of one whose session its reader no longer sees: what a card that no longer waits says, and nothing else. */
function withheldCard(target: FeishuTarget): FeishuCard {
  return renderFeishuWithheldCard(cardContext(target, orbitUrl()), approvalOutcome([], new Date(), target.locale ?? 'en'));
}

/** Worth trying again: Feishu was not reached, or failed on its side. A refusal (a 4xx, a Feishu code) is the answer. */
function retryable(result: FeishuSendResult): boolean {
  return !result.ok && (result.status === null || result.status >= 500);
}

function failure(result: FeishuSendResult): string {
  return result.ok ? '' : `Feishu error ${result.feishuCode ?? result.status ?? 'unknown'}: ${result.feishuMsg || 'no reason given'}`;
}

/**
 * The third channel of PushService (docs/feishu-bot-design.md §6.1–§6.3): alerts as cards in the owner's direct messages
 * with the account's own Feishu app. PushService decides whether and when to alert, as it does for APNs and FCM — the
 * same call sites, eligibility and cross-process claims — and hands the card here.
 *
 * EVERY CARD IS A ROW (`feishu_message`, migration 0495), merged at the grain of the APNs collapse id (§6.2): the row is
 * inserted with its collapse key, or, when the key has a row already, its `revision` is bumped. Whoever then takes the
 * row's lease draws the card from what the database says now and sends it (no message_id yet) or updates it (PATCH),
 * records the revision it drew as `rendered_revision`, lets go, and looks again: a bump made while it held the lease is
 * drawn by it before it returns, and a bump made after it let go is drawn by whoever bumped. So a card announced on two
 * apiservers at once is sent once, and shows what both announced.
 *
 * Failures are hints, not facts (§6.3): a send or update is tried FEISHU_ALERT_ATTEMPTS times when Feishu was not
 * reached or failed on its side, then given up on; the reason goes to the row's and the app's `last_error`. Nothing here
 * throws, so a Feishu failure never costs an APNs or FCM delivery.
 */
@Injectable()
export class FeishuTransport {
  private readonly log = new Logger(FeishuTransport.name);
  /** The clocks, and how a retry's wait is waited: a spec replaces either. */
  timing: FeishuTiming = feishuTiming();
  wait: (ms: number) => Promise<unknown> = sleep;

  constructor(
    private readonly prisma: PrismaService,
    private readonly apps: FeishuAppService,
    private readonly outbound: FeishuOutbound,
  ) {}

  /**
   * Where the alerts of `personId` in the account go in Feishu, or null when they go nowhere there: the app's owner, and
   * in a team the open_id that member connected (docs/team-design.md §8.2). Never throws.
   */
  async target(ownerId: string, personId = ownerId): Promise<FeishuTarget | null> {
    try {
      const app = await this.prisma.feishuApp.findUnique({
        where: { ownerId },
        select: { appId: true, platform: true, appSecretEnc: true, enabled: true, ownerOpenId: true, messageDetail: true, approvalsInFeishu: true, showOrbit: true, alertsInFeishu: true },
      });
      if (!app || !app.enabled) return null;
      const openId = personId === ownerId
        ? app.ownerOpenId
        : (await feishuOpenIdOf(this.prisma, { appId: app.appId, ownerId }, personId))?.openId;
      if (!openId) return null;
      if (!(await this.apps.allowed())) return null;
      let appSecret: string;
      try {
        appSecret = decryptSecret(app.appSecretEnc);
      } catch {
        return null; // secretUnreadable (§4.1): the settings page says so.
      }
      const locale = await resolveFeishuLocale(this.prisma, ownerId, app.platform);
      return {
        ownerId,
        appId: app.appId,
        credentials: { platform: app.platform as FeishuPlatform, appId: app.appId, appSecret },
        openId,
        ...(personId === ownerId ? {} : { personId }),
        detail: app.messageDetail === 'FULL' ? 'FULL' : 'TITLES_ONLY',
        approvalsInFeishu: app.approvalsInFeishu,
        showOrbit: app.showOrbit,
        alertsInFeishu: app.alertsInFeishu,
        locale,
      };
    } catch (err) {
      this.log.warn(`feishu target lookup failed: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Send the card, or update the one already sent under its collapse key. True when Feishu holds the card as drawn now
   * (or as another apiserver is drawing it). Never throws.
   */
  async post(target: FeishuTarget, spec: FeishuCardSpec): Promise<boolean> {
    try {
      // One card per person in a team: work handed to another member is a new card for them, not the first one's.
      const collapseKey = target.personId ? `${spec.collapseKey}:${target.personId}` : spec.collapseKey;
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        INSERT INTO "feishu_message" ("id", "owner_id", "app_id", "collapse_key", "kind", "receive_id", "session_id", "approval_id", "open_item_id")
        VALUES (${randomUUID()}::uuid, ${target.ownerId}::uuid, ${target.appId}, ${collapseKey}, ${spec.kind}, ${target.openId},
                ${spec.sessionId ?? null}::uuid, ${spec.approvalId ?? null}::uuid, ${spec.openItemId ?? null}::uuid)
        ON CONFLICT ("app_id", "collapse_key") DO UPDATE
          SET "revision" = "feishu_message"."revision" + 1, "updated_at" = now()
        RETURNING "id"`;
      return await this.pump(rows[0]!.id, target, spec);
    } catch (err) {
      this.log.warn(`feishu ${spec.kind} card failed: ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * Whether this person reads why the session failed in their direct chat already (feishu-failures.ts), so a card would
   * say it twice. In a team that chat is whoever's wrote to the session from Feishu last. Never throws.
   */
  async failureToldInChat(target: FeishuTarget, sessionId: string): Promise<boolean> {
    try {
      if (!(await feishuAnsweredChain(this.prisma, target.ownerId, sessionId))?.own) return false;
      if (!target.personId) return true;
      const spoke = await this.prisma.conversationTurn.findFirst({
        where: { sessionId, OR: [{ clientTurnId: { startsWith: 'feishu:' } }, { clientTurnId: `initial-${sessionId}` }] },
        orderBy: { seq: 'desc' }, select: { sentById: true },
      });
      return spoke?.sentById === target.personId;
    } catch (err) {
      this.log.warn(`feishu failure card check failed: ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * One more approval of a stretch whose alert another call claimed (PushService.claimApprovalAlert answered false):
   * bump the stretch's card so it lists this approval too, and draw it unless its holder will. The card is the session's
   * approval card whose first approval opens this approval's stretch — the latest approval at or before it that no
   * earlier approval was pending at — or, for an approval that committed after a later one claimed the alert, the card
   * of the stretch that rang last, when that stretch began after this approval was asked. No card yet: the call that
   * claimed the stretch has not inserted it, and draws this approval when it does. `elsewhere` are the session's
   * approvals another member answers, which are no part of this one's stretch.
   */
  async joinApprovalStretch(target: FeishuTarget, sessionId: string, approvalId: string, elsewhere: readonly string[] = []): Promise<void> {
    try {
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        UPDATE "feishu_message" AS m SET "revision" = m."revision" + 1, "updated_at" = now()
         WHERE m."id" = (
           SELECT c."id" FROM "feishu_message" AS c
             JOIN "approval" AS y ON y."id" = c."approval_id" AND y."session_id" = c."session_id"
             JOIN "approval" AS b ON b."id" = ${approvalId}::uuid AND b."session_id" = c."session_id"
             JOIN "session" AS s ON s."id" = b."session_id"
            WHERE c."app_id" = ${target.appId} AND c."session_id" = ${sessionId}::uuid AND c."kind" = 'approval'
              AND (${target.personId === undefined} OR c."receive_id" = ${target.openId})
              AND ((y."created_at", y."id") = (
                     SELECT o."created_at", o."id" FROM "approval" AS o
                      WHERE o."session_id" = b."session_id" AND (o."created_at", o."id") <= (b."created_at", b."id")
                        AND NOT (o."id" = ANY(${[...elsewhere]}::uuid[]))
                        AND NOT EXISTS (
                          SELECT 1 FROM "approval" AS p
                           WHERE p."session_id" = o."session_id" AND (p."created_at", p."id") < (o."created_at", o."id")
                             AND NOT (p."id" = ANY(${[...elsewhere]}::uuid[]))
                             AND (p."status" = 'PENDING' OR p."decided_at" > o."created_at"))
                      ORDER BY o."created_at" DESC, o."id" DESC LIMIT 1)
                OR (y."created_at" = s."alerted_approval_at" AND (y."created_at", y."id") > (b."created_at", b."id")))
            ORDER BY c."created_at" DESC LIMIT 1)
        RETURNING m."id"`;
      if (rows.length === 0) return;
      await this.pump(rows[0]!.id, target, this.approvalCard(target, sessionId, null));
    } catch (err) {
      this.log.warn(`feishu approval card update failed: ${(err as Error).message}`);
    }
  }

  /**
   * A stretch's approval card: the session's title and every approval of it still pending, each with its buttons; in a
   * team, those this member answers.
   */
  approvalCard(target: FeishuTarget, sessionId: string, firstApprovalId: string | null, coordinatorFallback = false): FeishuCardSpec {
    return {
      collapseKey: `approval-${firstApprovalId ?? ''}`,
      kind: 'approval',
      sessionId,
      approvalId: firstApprovalId,
      openUrl: orbitUrl({ sessionId }),
      render: async () => {
        const [session, approvals, startedBy] = await Promise.all([
          this.prisma.session.findFirst({ where: { id: sessionId, ownerId: target.ownerId }, select: { title: true } }),
          this.prisma.approval.findMany({
            where: { sessionId, status: 'PENDING', session: { ownerId: target.ownerId } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { id: true, toolName: true, input: true, coordinatorFallback: true, translation: true },
          }),
          feishuStartedBy(this.prisma, target, sessionId),
        ]);
        const visible = await visibleQuestions(this.prisma, await answeredHere(this.prisma, target, approvals));
        if (!session || visible.length === 0) return null;
        if (target.personId) {
          const langs = await translationLanguages(this.prisma, target.personId);
          for (const card of visible) card.translation = (translationInto(card.translation, langs?.owner) ?? null) as typeof card.translation;
        }
        const fallbackPrefix = coordinatorFallback || visible.some((a) => a.coordinatorFallback)
          ? uiTranslator(target.locale ?? 'en').t('server.feishuCoordinatorFallbackPrefix')
          : '';
        return { kind: 'approval', sessionTitle: `${fallbackPrefix}${session.title ?? ''}`, approvals: visible as FeishuApprovalItem[], ...(startedBy ? { startedBy } : {}) };
      },
    };
  }

  /**
   * The step the badge reconcile adds (§6.2): the account's cards whose matter was settled elsewhere — an approval
   * answered in the web app or on a phone, a session that no longer waits on its owner, an owner item resolved — drawn
   * once more in place as their outcome (`Allowed in Orbit · 10:32 UTC`, `Denied in Feishu · 10:32 UTC`) with no buttons, and marked CLOSED.
   *
   * Only cards Feishu has (SENT, with a message_id) sent within FEISHU_CARD_UPDATE_DAYS: Feishu refuses to update an
   * older message, so those are left as they are. `needsYou` is the reconcile's own set (PushService.needsYouSessions):
   * an approval card holds while its session is in it and an approval it lists is still pending, or, for a member who
   * does not see that session, while an approval it lists is in it by its own id. One that holds with
   * fewer pending than it lists is drawn again (the same pump as an announcement), so an answered approval loses its
   * buttons while the rest keep theirs. In a team, a card whose session its member no longer sees is closed with nothing
   * of the session on it (`withheldFrom`).
   *
   * A card is closed under its lease, and only when every announcement was drawn (`rendered_revision = revision`): an
   * approval that joined the stretch is the pump's to draw first. Answers `busy` when a card that may need closing was
   * held by another call, so the caller looks again once that lets go. Never throws.
   */
  async closeSettled(target: FeishuTarget, needsYou: ReadonlySet<string>): Promise<{ closed: number; busy: boolean }> {
    let closed = 0;
    let busy = false;
    try {
      const cards = await this.prisma.$queryRaw<OpenCard[]>`
        SELECT "id", "kind", "session_id", "approval_id", "open_item_id", "alert"
          FROM "feishu_message"
         WHERE "app_id" = ${target.appId} AND "owner_id" = ${target.ownerId}::uuid
           AND (${target.personId === undefined} OR "receive_id" = ${target.openId})
           AND "status" = 'SENT' AND "message_id" IS NOT NULL AND "kind" IN ('approval', 'owner-item')
           AND "sent_at" > now() - make_interval(days => ${FEISHU_CARD_UPDATE_DAYS}::int)`;
      if (cards.length === 0) return { closed, busy };
      const listed = (card: OpenCard): FeishuApprovalItem[] => (card.alert?.kind === 'approval' ? card.alert.approvals : []);
      const approvalIds = cards.flatMap((card) => listed(card).map((a) => a.id));
      const itemIds = cards.flatMap((card) => (card.kind === 'owner-item' && card.open_item_id ? [card.open_item_id] : []));
      const [approvals, items] = await Promise.all([
        approvalIds.length === 0 ? [] : this.prisma.approval.findMany({
          where: { id: { in: approvalIds }, session: { ownerId: target.ownerId } },
          select: { id: true, status: true, decidedAt: true, decidedCredentialKind: true },
        }),
        itemIds.length === 0 ? [] : this.prisma.projectOpenItem.findMany({
          where: { id: { in: itemIds }, ownerId: target.ownerId },
          select: { id: true, state: true, resolution: true, resolvedAt: true, projectId: true },
        }),
      ]);
      const approvalById = new Map(approvals.map((a) => [a.id, a]));
      const itemById = new Map(items.map((i) => [i.id, i]));
      const withheld = await this.withheldFrom(target, cards);
      const now = new Date();

      for (const card of cards) {
        let outcome: string | null;
        let openUrl = orbitUrl({ sessionId: card.session_id });
        if (withheld.has(card.id)) {
          outcome = null;
        } else if (card.kind === 'approval') {
          const rows = listed(card).map((a) => ({
            toolName: a.toolName,
            status: approvalById.get(a.id)?.status ?? null,
            decidedAt: approvalById.get(a.id)?.decidedAt ?? null,
            decidedCredentialKind: approvalById.get(a.id)?.decidedCredentialKind ?? null,
          }));
          const seen = card.session_id !== null && needsYou.has(card.session_id);
          const waiting = listed(card).filter((a) => approvalById.get(a.id)?.status === 'PENDING' && (seen || needsYou.has(a.id)));
          if (waiting.length > 0) {
            if (waiting.length < rows.length) await this.redraw(card, target, seen ? null : waiting);
            continue;
          }
          outcome = approvalOutcome(rows, now, target.locale ?? 'en');
        } else {
          const item = card.open_item_id ? itemById.get(card.open_item_id) ?? null : null;
          if (item?.state === 'OPEN') continue;
          outcome = ownerItemOutcome(item, now, target.locale ?? 'en');
          openUrl = orbitUrl({ sessionId: card.session_id, projectId: item?.projectId });
        }
        const result = await this.close(card.id, target, outcome, openUrl);
        if (result === 'closed') closed++;
        if (result === 'busy') busy = true;
      }
    } catch (err) {
      this.log.warn(`feishu cards could not be closed: ${(err as Error).message}`);
    }
    return { closed, busy };
  }

  /**
   * The approval card a click on it in Feishu answers with (docs/feishu-bot-design.md §7.1, §7.4): drawn as it stands
   * now, for the callback to return, rather than PATCHed. `answerable` is what may still be answered on it — the
   * session's PENDING approvals an answer could still reach (SessionsService.listApprovals): while one the card lists is
   * among them, the card is drawn again with what is pending (an answered approval loses its buttons, the rest keep
   * theirs); otherwise it is drawn as its outcome, with no buttons, and the row is CLOSED, as `closeSettled` would close
   * it. Taken under the row's lease and only when every announcement was drawn, so it never races the pump or the
   * reconcile: null when the row is held, already closed, not an approval card of this app, or there is nothing to draw
   * — the click is then answered with its toast alone, and the reconcile draws the card. Never throws.
   */
  async answerCard(target: FeishuTarget, messageId: string, answerable: ReadonlySet<string>): Promise<{ card: FeishuCard; closed: boolean } | null> {
    try {
      const token = randomUUID();
      const leaseUntil = new Date(Date.now() + this.timing.alertLeaseMs);
      const [held] = await this.prisma.$queryRaw<{ id: string; alert: FeishuAlert | null; session_id: string | null; approval_id: string | null }[]>`
        UPDATE "feishu_message" SET "lease_token" = ${token}::uuid, "lease_until" = ${leaseUntil}::timestamptz
         WHERE "app_id" = ${target.appId} AND "owner_id" = ${target.ownerId}::uuid AND "message_id" = ${messageId}
           AND "kind" = 'approval' AND "status" = 'SENT' AND "rendered_revision" = "revision"
           AND ("lease_until" IS NULL OR "lease_until" < now())
        RETURNING "id", "alert", "session_id", "approval_id"`;
      if (!held) return null;
      let drawn: { card: FeishuCard; alert: FeishuAlert; closed: boolean } | null = null;
      try {
        const listed = held.alert?.kind === 'approval' ? held.alert.approvals : [];
        const openUrl = orbitUrl({ sessionId: held.session_id });
        const ctx = cardContext(target, openUrl);
        if (held.session_id && listed.some((a) => answerable.has(a.id))) {
          const alert = await this.approvalCard(target, held.session_id, held.approval_id).render();
          if (alert) drawn = { card: renderFeishuCard(alert, ctx), alert, closed: false };
        }
        if (!drawn && held.alert) {
          const rows = await this.prisma.approval.findMany({
            where: { id: { in: listed.map((a) => a.id) }, session: { ownerId: target.ownerId } },
            select: { id: true, status: true, decidedAt: true, decidedCredentialKind: true },
          });
          const byId = new Map(rows.map((r) => [r.id, r]));
          const outcome = approvalOutcome(
            listed.map((a) => {
              const row = byId.get(a.id);
              return { toolName: a.toolName, status: row?.status ?? null, decidedAt: row?.decidedAt ?? null, decidedCredentialKind: row?.decidedCredentialKind ?? null };
            }),
            new Date(),
            target.locale ?? 'en',
          );
          drawn = { card: renderFeishuTerminalCard(held.alert, ctx, outcome), alert: held.alert, closed: true };
        }
      } finally {
        // What the card now shows is what the row says it shows; a CLOSED row is not drawn again by anyone.
        await this.prisma.$executeRaw`
          UPDATE "feishu_message"
             SET "lease_token" = NULL, "lease_until" = NULL, "updated_at" = now(),
                 "status" = ${drawn?.closed ? 'CLOSED' : 'SENT'},
                 "alert" = CASE WHEN ${drawn !== null && !drawn.closed}::boolean THEN ${JSON.stringify(drawn?.alert ?? null)}::jsonb ELSE "alert" END
           WHERE "id" = ${held.id}::uuid AND "lease_token" = ${token}::uuid`;
      }
      return drawn ? { card: drawn.card, closed: drawn.closed } : null;
    } catch (err) {
      this.log.warn(`feishu approval card could not be drawn for a click: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * Of these cards, the approval cards whose session this member no longer sees. One that lists only Orbit's own cards
   * they answer is theirs to read whatever conversation asked (docs/team-design.md §7.3).
   */
  private async withheldFrom(target: FeishuTarget, cards: OpenCard[]): Promise<Set<string>> {
    if (!target.personId) return new Set();
    const approvalCards = cards.filter((card) => card.kind === 'approval');
    const hidden = await hiddenWork(this.prisma, { ownerId: target.ownerId, people: [target.personId] }, approvalCards.flatMap((card) => card.session_id ?? []));
    const lost = approvalCards.filter((card) => card.session_id && hidden.has(card.session_id));
    if (lost.length === 0) return new Set();
    const listed = (card: OpenCard) => (card.alert?.kind === 'approval' ? card.alert.approvals : []);
    const theirs = new Set((await answeredHere(this.prisma, target, lost.flatMap(listed).filter((a) => approvalClass(a.toolName) === 'orbit'))).map((a) => a.id));
    return new Set(lost.filter((card) => listed(card).length === 0 || listed(card).some((a) => !theirs.has(a.id))).map((card) => card.id));
  }

  /**
   * The card a click answers with when its session is no longer the clicker's to see: nothing of the session on it, and
   * CLOSED. Whatever the row's state, since what is drawn depends on nothing in it: a holder of its lease that draws over
   * this one leaves the row SENT, and the reconcile draws it so again. Null when it is not a card of this app. Never throws.
   */
  async withholdCard(target: FeishuTarget, messageId: string): Promise<FeishuCard | null> {
    try {
      const { count } = await this.prisma.feishuMessage.updateMany({
        where: { appId: target.appId, ownerId: target.ownerId, messageId, kind: 'approval' },
        data: { status: 'CLOSED' },
      });
      return count > 0 ? withheldCard(target) : null;
    } catch (err) {
      this.log.warn(`feishu approval card could not be withheld for a click: ${(err as Error).message}`);
      return null;
    }
  }

  /**
   * An approval card that still holds, drawn again with what is pending now; or, for a member who does not see its
   * session, with `waiting` of what it lists, and nothing read from the session since.
   */
  private async redraw(card: OpenCard, target: FeishuTarget, waiting: FeishuApprovalItem[] | null): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "feishu_message" SET "revision" = "revision" + 1, "updated_at" = now()
       WHERE "id" = ${card.id}::uuid AND "status" = 'SENT'`;
    const spec = this.approvalCard(target, card.session_id!, card.approval_id);
    const { alert } = card;
    if (waiting && alert?.kind === 'approval') spec.render = async () => ({ ...alert, approvals: waiting });
    await this.pump(card.id, target, spec);
  }

  /**
   * One card to its outcome, under its lease: drawn from the alert it last showed, with the outcome on top and no
   * buttons, or with nothing of its session when `outcome` is null, then CLOSED. Feishu not reached, or failing on its side, after FEISHU_ALERT_ATTEMPTS leaves it SENT for
   * the next reconcile; a refusal closes it all the same, with Feishu's reason, since asking again would be refused too.
   */
  private async close(id: string, target: FeishuTarget, outcome: string | null, openUrl: string): Promise<'closed' | 'busy' | 'skipped'> {
    const token = randomUUID();
    const leaseUntil = new Date(Date.now() + this.timing.alertLeaseMs);
    const [held] = await this.prisma.$queryRaw<{ message_id: string; alert: FeishuAlert | null; kind: string; session_id: string | null }[]>`
      UPDATE "feishu_message" SET "lease_token" = ${token}::uuid, "lease_until" = ${leaseUntil}::timestamptz
       WHERE "id" = ${id}::uuid AND "status" = 'SENT' AND "message_id" IS NOT NULL AND "rendered_revision" = "revision"
         AND ("lease_until" IS NULL OR "lease_until" < now())
      RETURNING "message_id", "alert", "kind", "session_id"`;
    if (!held) {
      const row = await this.prisma.feishuMessage.findUnique({ where: { id }, select: { status: true, leaseUntil: true } });
      return row?.status === 'SENT' && row.leaseUntil && row.leaseUntil > new Date() ? 'busy' : 'skipped';
    }
    // A SENT card always has the alert it was drawn from; without one there is nothing to draw it as, and nothing to do.
    let result: FeishuSendResult = { ok: true, messageId: held.message_id };
    let attempts = 0;
    if (held.alert) {
      const card = outcome === null ? withheldCard(target) : renderFeishuTerminalCard(held.alert, cardContext(target, openUrl), outcome);
      ({ result, attempts } = await this.attempt(() => this.outbound.updateCard(target.credentials, held.message_id, card)));
    }
    const lastError = result.ok ? null : failure(result);
    const status = result.ok || !retryable(result) ? 'CLOSED' : 'SENT';
    await this.prisma.$executeRaw`
      UPDATE "feishu_message"
         SET "status" = ${status}, "lease_token" = NULL, "lease_until" = NULL,
             "attempts" = "attempts" + ${attempts}, "last_error" = ${lastError}, "updated_at" = now()
       WHERE "id" = ${id}::uuid AND "lease_token" = ${token}::uuid`;
    if (!result.ok) this.log.warn(`feishu app ${target.appId}: a ${held.kind} card could not be closed (${lastError})`);
    return status === 'CLOSED' && result.ok ? 'closed' : 'skipped';
  }

  /**
   * Take the row's lease while it has a revision nobody drew, draw it, send or update, record it, let go; again, until
   * nothing is left to draw or another holder has it.
   */
  private async pump(id: string, target: FeishuTarget, spec: FeishuCardSpec): Promise<boolean> {
    let delivered = false;
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const token = randomUUID();
      const leaseUntil = new Date(Date.now() + this.timing.alertLeaseMs);
      const [held] = await this.prisma.$queryRaw<{ revision: number; message_id: string | null }[]>`
        UPDATE "feishu_message" SET "lease_token" = ${token}::uuid, "lease_until" = ${leaseUntil}::timestamptz
         WHERE "id" = ${id}::uuid AND "rendered_revision" <> "revision" AND "status" <> 'CLOSED'
           AND ("lease_until" IS NULL OR "lease_until" < now())
        RETURNING "revision", "message_id"`;
      if (!held) {
        // Drawn already, or another apiserver holds it and draws what is new before it lets go.
        const row = await this.prisma.feishuMessage.findUnique({ where: { id }, select: { messageId: true, leaseUntil: true } });
        return delivered || Boolean(row?.messageId) || Boolean(row?.leaseUntil && row.leaseUntil > new Date());
      }
      let alert: FeishuAlert | null = null;
      try {
        alert = await spec.render();
      } catch (err) {
        this.log.warn(`feishu ${spec.kind} card could not be drawn: ${(err as Error).message}`);
      }
      if (!alert) {
        await this.prisma.$executeRaw`
          UPDATE "feishu_message" SET "rendered_revision" = ${held.revision}, "lease_token" = NULL, "lease_until" = NULL, "updated_at" = now()
           WHERE "id" = ${id}::uuid AND "lease_token" = ${token}::uuid`;
        return delivered || held.message_id !== null;
      }
      const card = renderFeishuCard(alert, cardContext(target, spec.openUrl));
      const { result, attempts } = await this.attempt(() =>
        held.message_id
          ? this.outbound.updateCard(target.credentials, held.message_id, card)
          : this.outbound.send(target.credentials, { receiveIdType: 'open_id', receiveId: target.openId }, { msgType: 'interactive', content: card }, {
            // The card's own reason to exist: a re-send after a lost answer, or by an apiserver that took over an expired
            // lease, is the same card to Feishu (project instruction 15). An update needs none.
            uuid: feishuDedupeUuid('alert-card', target.appId, spec.collapseKey),
          }));
      const lastError = result.ok ? null : failure(result);
      const messageId = result.ok ? (held.message_id ?? result.messageId) : held.message_id;
      // Sent, sent before, or given up on before Feishu ever had it.
      const status = messageId ? 'SENT' : 'FAILED';
      await this.prisma.$executeRaw`
        UPDATE "feishu_message"
           SET "rendered_revision" = ${held.revision}, "lease_token" = NULL, "lease_until" = NULL,
               "message_id" = ${messageId}, "status" = ${status}, "alert" = ${JSON.stringify(alert)}::jsonb,
               "attempts" = "attempts" + ${attempts}, "last_error" = ${lastError},
               "sent_at" = CASE WHEN "sent_at" IS NULL AND ${result.ok}::boolean THEN now() ELSE "sent_at" END,
               "updated_at" = now()
         WHERE "id" = ${id}::uuid AND "lease_token" = ${token}::uuid`;
      if (result.ok) {
        delivered = true;
      } else {
        this.log.warn(`feishu app ${target.appId}: a ${spec.kind} card was given up on after ${attempts} attempt(s) (${lastError})`);
        await this.prisma.feishuApp.updateMany({ where: { appId: target.appId }, data: { lastError } }).catch(() => undefined);
      }
    }
    return delivered;
  }

  /** One send or update, tried again after Feishu was not reached or failed on its side, up to FEISHU_ALERT_ATTEMPTS. */
  private async attempt(once: () => Promise<FeishuSendResult>): Promise<{ result: FeishuSendResult; attempts: number }> {
    for (let attempts = 1; ; attempts++) {
      let result: FeishuSendResult;
      try {
        result = await once();
      } catch (err) {
        result = { ok: false, status: null, feishuCode: null, feishuMsg: (err as Error).message.slice(0, 200) };
      }
      if (result.ok || attempts >= FEISHU_ALERT_ATTEMPTS || !retryable(result)) return { result, attempts };
      await this.wait(this.timing.alertRetryMs * 2 ** (attempts - 1));
    }
  }
}
