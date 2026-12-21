import type { OwnerItemKind, OwnerItemPushKind, UiLanguage } from '@orbit/shared';
import { OWNER_ITEM_PUSH_KINDS } from '@orbit/shared';
import { serverTranslator } from '../common/server-locale';
import { CoordinatorQuestion, ownerItemKind } from '../projects/project-open-item';
import { coordinatorHealthAlertTitle, deadMansSwitchOf } from '../projects/coordinator-health';
import { FusePausedPayload, fusePausedWhy } from '../projects/project-fuse';

/** The item as the push reads it — the row's own columns, plus what a promotion adds. */
export interface OwnerItemAlertInput {
  kind: string;
  assignee: string;
  assigneeReason: string;
  /** The item's own title, written when it was opened. */
  title: string;
  payload: unknown;
  waitingSince: Date;
  escalatedAt: Date | null;
  /** What the project is called, for the "which project" half of every body. */
  projectTitle: string | null;
  /** The candidate a `PROMOTION_APPROVAL` is about; null for every other kind. */
  promotion: { sourceRef: string; upstreamRef: string; taskCount: number } | null;
  /** Whether the project's coordinator can be neither asked again nor messaged as the push is sent
   *  (`coordinatorUnreachable`, the project page's own reading). Absent reads as false. */
  coordinatorUnreachable?: boolean;
}

/** What an owner item says on a lock screen, or null for "this is nobody's phone's business". */
export interface OwnerItemAlert {
  /** Which of the five this is, in the words the chips and the clients route by (§7.6 V12). */
  kind: OwnerItemPushKind;
  title: string;
  body: string;
}

/**
 * Longest body worth pushing. A notification is a glance: the card carries the whole question, the
 * whole reason a fuse blew and the whole list of tasks a merge would land, and all three are longer
 * than a lock screen shows. Same bound as `agentAlert`, for the same reason.
 */
const MAX_BODY_CHARS = 200;

/**
 * What to say about an owner item, and whether to say anything at all
 * (`docs/project-integration-line-contract.md` §7.6 V12).
 *
 * Pure, so every wording below is testable without Prisma or APNs, and separate from the delivery
 * decision (registered devices, the provider token, collapsing) which `PushService` owns.
 *
 * THE NEGATIVE CASE IS THE POINT. Five kinds ring a phone, and only five (owner decision 10): the
 * merge the owner has to confirm, the question their coordinator asked them, the exception that
 * became theirs, the pause they are the only one who can lift, and work that reached main without
 * their confirmation (owner 2026-10-28, §10.7). An exception the coordinator is
 * still working on is not one of them — it has an assignee who is not the owner, it is on the
 * project page under "With the coordinator", and pushing it would be interrupting somebody about
 * work that is already being done. So this answers null for it, and the caller sends nothing.
 *
 * THE WORDS ARE THE WEB'S. Each title is the heading its own card carries — `ProjectProgressStatus`
 * for the four escalation headings, `CoordinatorQuestionCard` for the question, `project-fuse` for
 * the pause — because a person who reads a banner and then opens the card must find the same
 * sentence, not a second paraphrase of it.
 */
export function ownerItemAlert(item: OwnerItemAlertInput, locale: UiLanguage = 'en'): OwnerItemAlert | null {
  const kind = ownerItemKind(item);
  if (kind === null) return null;
  const title = alertTitle(kind, item, locale);
  const body = oneLine(withProject(alertBody(kind, item, locale), item.projectTitle));
  if (!title || !body) return null;
  return { kind: OWNER_ITEM_PUSH_KINDS[kind], title, body };
}

function alertTitle(kind: OwnerItemKind, item: OwnerItemAlertInput, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  switch (kind) {
    case 'PROMOTION_APPROVAL':
      // "Merge orbit/project-x into main?" — the branches, because that is what is being decided.
      // The item's own title counts the tasks instead, and is the fallback while the candidate is
      // unreadable: a merge approval with no wording at all would ring a phone about nothing.
      return item.promotion
        ? t('server.pushOwnerItemMergeTitle', {
            source: shortRef(item.promotion.sourceRef),
            upstream: shortRef(item.promotion.upstreamRef),
          })
        : item.title;
    case 'COORDINATOR_QUESTION':
      return t('server.pushOwnerItemCoordinatorQuestionTitle');
    case 'FUSE_PAUSED':
      return t('server.pushOwnerItemFusePausedTitle');
    case 'ESCALATED':
      return escalationTitle(item, locale);
    case 'LANDED_WITHOUT_CONFIRMATION':
      return t('server.pushOwnerItemLandedWithoutConfirmationTitle');
  }
}

function alertBody(kind: OwnerItemKind, item: OwnerItemAlertInput, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  switch (kind) {
    case 'PROMOTION_APPROVAL': {
      const count = item.promotion?.taskCount ?? 0;
      return t('server.pushOwnerItemMergeBody', { count });
    }
    case 'COORDINATOR_QUESTION':
      // The question itself, not the item title: the title is the question with `Coordinator asks:`
      // in front of it, and the alert's own title already says who is asking.
      return (item.payload as CoordinatorQuestion | null)?.question?.trim() || item.title;
    case 'FUSE_PAUSED':
      // Which spend crossed and against which limit — the first clause of the card's own line.
      return fusePausedWhy(item.payload as FusePausedPayload, locale);
    case 'ESCALATED':
    case 'LANDED_WITHOUT_CONFIRMATION':
      // §7.6 V12: the item's own title, `Reached <branch> without your confirmation: <task>` — or, for
      // the deploy-time pass's one item per project, the number of tasks it names.
      return item.title;
  }
}

/** §7.5's heading for an item that BECAME the owner's, one per way it happened. The same five
 *  sentences `escalationHeading` draws on the project page (`ProjectProgressStatus.tsx`). */
function escalationTitle(item: OwnerItemAlertInput, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  // §4.6 X-E5's item is escalated at birth, so `waitedBeforeEscalation` would only ever say `1s`.
  // Its heading says what the item is about instead: how long the claim has been silent, counted
  // from the last report the runner made (the lease it outlived plus X-E5's fifteen minutes).
  if (item.kind === 'LANDING_LEASE_EXPIRED') {
    return t('server.pushOwnerItemEscalatedLeaseExpired', { minutes: String(silentMinutes(item)) });
  }
  switch (item.assigneeReason) {
    case 'COORDINATOR_ENDED':
      return t('server.pushOwnerItemEscalatedCoordinatorEnded');
    case 'CHAIN_LIMIT':
      return t('server.pushOwnerItemEscalatedChainLimit');
    case 'HANDED_OVER':
      return t('server.pushOwnerItemEscalatedHandedOver');
    case 'NO_COORDINATOR':
      return t('server.pushOwnerItemEscalatedNoCoordinator');
    default: {
      // G3 Platform Dead-Man's Switch (§8.2): explicitly name the coordinator health reason that
      // triggered escalation (crashed/failed, ended, deleted, runner offline >15m, or idle).
      const dms = deadMansSwitchOf(item.payload);
      if (dms) return coordinatorHealthAlertTitle(dms, locale);
      // Legacy fallback: with no coordinator to ask or message, "no one acted" would point at
      // somebody who cannot.
      if (item.coordinatorUnreachable) return t('server.pushOwnerItemEscalatedUnreachable');
      return t('server.pushOwnerItemEscalatedNoOneActed', { span: waitedBeforeEscalation(item, locale) });
    }
  }
}

/**
 * How long the claim had been silent when the item was opened, off the two instants the row
 * carries: the last report written into the payload, and the opening moment (`escalated_at`). A
 * payload that names no report (nothing writes one today) falls back to the wait the row shows,
 * so the sentence is never a division by a missing fact.
 */
function silentMinutes(item: OwnerItemAlertInput): number {
  const lastReportAt = (item.payload as { lastReportAt?: unknown } | null)?.lastReportAt;
  const reported = typeof lastReportAt === 'string' ? Date.parse(lastReportAt) : Number.NaN;
  const openedAt = (item.escalatedAt ?? item.waitingSince).getTime();
  const silentMs = Number.isFinite(reported)
    ? openedAt - reported
    : openedAt - item.waitingSince.getTime();
  return Math.max(1, Math.floor(silentMs / MINUTE));
}

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long the coordinator had it before the clock took it away, read off the two instants rather
 * than off the project's window — a window changed afterwards cannot make this sentence lie.
 * Web's `waitedBeforeEscalation`, including its answer for an item with no escalation moment.
 */
function waitedBeforeEscalation(item: OwnerItemAlertInput, locale: UiLanguage): string {
  if (item.escalatedAt == null) return serverTranslator(locale).t('server.pushOwnerItemWaitedAWhile');
  return formatSpan(item.escalatedAt.getTime() - item.waitingSince.getTime(), locale);
}

/** A span short enough for a lock screen: "45s", "12m", "3h 20m", "23h", "2d 4h", "12d".
 *  The web's `formatSpan` (`src/web/src/lib/watches.ts`), so the banner and the card agree. */
function formatSpan(ms: number, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  const abs = Math.max(0, ms);
  if (abs < MINUTE) return t('server.pushSpanSeconds', { count: String(Math.max(1, Math.floor(abs / SECOND))) });
  if (abs < HOUR) return t('server.pushSpanMinutes', { count: String(Math.floor(abs / MINUTE)) });
  if (abs < DAY) {
    const h = Math.floor(abs / HOUR);
    const m = Math.floor((abs % HOUR) / MINUTE);
    return h < 6 && m > 0
      ? t('server.pushSpanHoursMinutes', { hours: String(h), minutes: String(m) })
      : t('server.pushSpanHours', { count: String(h) });
  }
  const d = Math.floor(abs / DAY);
  const h = Math.floor((abs % DAY) / HOUR);
  return d < 3 && h > 0
    ? t('server.pushSpanDaysHours', { days: String(d), hours: String(h) })
    : t('server.pushSpanDays', { count: String(d) });
}

/** Which project this is about, on the end of every body: a phone shows alerts from every project
 *  at once, and four of these read identically without it. */
function withProject(body: string, projectTitle: string | null): string {
  const project = projectTitle?.trim();
  return project ? `${body} · ${project}` : body;
}

/** One line, cut at the point a lock screen stops reading. */
function oneLine(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_BODY_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_BODY_CHARS - 1).trimEnd()}…`;
}

/** `refs/heads/x` → `x`; anything else unchanged (`shortBranchName`, without the import cycle). */
function shortRef(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}
