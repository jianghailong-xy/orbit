import {
  t as englishT,
  type createTranslator,
  type ProjectReopenAskerView,
  type ProjectReopenPayload,
  type UiLanguage,
} from '@orbit/shared';
import type { OwnerRequest } from './ownerRequests';
import { sameResourceId } from './watches';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * PROJECT_REOPEN on the web (docs/project-reopen-request-design.md §6; board docs/mocks/project-reopen-request): the words
 * the card, its one-line folds and the project page's row are drawn with, and the rules with no component in them.
 */

export function projectReopenCopy(t: TranslateFn = englishT) {
  return {
    heading: (title: string) => t('projects.reopenHeading', { title }),
    doneSince: (date: string) => t('projects.reopenDoneSince', { date }),
    cancelledSince: (date: string) => t('projects.reopenCancelledSince', { date }),
    openProject: t('sessions.consoleOpenProject'),
    agentSays: (why: string) => t('sessions.approvalSettingsAgentSays', { why }),
    plannedWork: t('projects.reopenPlannedWork'),
    foot: t('projects.reopenFoot'),
    askedBy: (title: string) => t('projects.reopenAskedBy', { title }),
    alsoAskedBy: (titles: readonly string[]) => t('projects.reopenAlsoAskedBy', {
      titles: titles.map((title) => `“${title}”`).join(t('sessions.ownerRequestListSeparator')),
    }),
    alsoAskedByOthers: (count: number) => t('projects.reopenAlsoAskedByOthers', { count }),
    reopen: t('sessions.ownerRequestReopen'),
    chat: t('sessions.approvalChatEmoji'),
    declinePlaceholder: t('sessions.approvalSettingsDeclinePlaceholder'),
    decline: t('sessions.ownerRequestDecline'),
    keep: t('sessions.ownerRequestKeepIt'),
    reopened: (title: string, when: string | null) =>
      when ? t('projects.reopenReopenedAt', { title, time: when }) : t('projects.reopenReopened', { title }),
    declined: (reason: string | null) =>
      reason ? t('projects.reopenDeclinedReason', { reason }) : t('sessions.ownerRequestDeclined'),
    rowTitle: t('projects.reopenRowTitle'),
    review: t('projects.mergeReview'),
    reviewTitle: t('projects.reopenReviewTitle'),
  };
}

/** The payload a PROJECT_REOPEN request carries, or null when it is unreadable. */
export function projectReopenPayloadOf(payload: unknown): ProjectReopenPayload | null {
  const p = payload as Partial<ProjectReopenPayload> | null | undefined;
  return p && typeof p === 'object' && typeof p.projectId === 'string' && typeof p.settledAt === 'string'
    ? (p as ProjectReopenPayload)
    : null;
}

/** The project's title, which the server writes into the card's title (`Reopen project “<title>”?`). */
export function projectReopenProjectTitle(request: Pick<OwnerRequest, 'title'>): string {
  return /^Reopen project “([\s\S]*)”\?$/.exec(request.title)?.[1] ?? request.title;
}

/** The waiting PROJECT_REOPEN requests of one project, oldest first. */
export function waitingReopenRequests(requests: readonly OwnerRequest[], projectId: string): OwnerRequest[] {
  return requests
    .filter((r) => r.kind === 'PROJECT_REOPEN' && r.state === 'PENDING'
      && sameResourceId(projectReopenPayloadOf(r.payload)?.projectId ?? '', projectId))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Every session that asked, with its title when the server named it. The first is the request's own asker. */
export function reopenAskers(request: OwnerRequest): ProjectReopenAskerView[] {
  const asked = (request as { askers?: ProjectReopenAskerView[] }).askers;
  if (Array.isArray(asked) && asked.length > 0) return asked;
  return [{ sessionId: request.askedBySessionId, askedAt: request.createdAt, title: request.askedBySessionTitle ?? null }];
}

/** "Asked by “X”" and, when more sessions joined, "Also asked by …": the card outside the asking session, the row anywhere. */
export function askerLine(
  request: OwnerRequest,
  viewedFromSessionId?: string | null,
  t: TranslateFn = englishT,
): string | null {
  const copy = projectReopenCopy(t);
  const askers = reopenAskers(request);
  const first = askers[0];
  const others = askers.slice(1);
  const parts: string[] = [];
  const named = (a: ProjectReopenAskerView) => a.title;
  if (first.sessionId !== viewedFromSessionId && named(first)) parts.push(copy.askedBy(first.title!));
  const otherTitles = others.map(named).filter((title): title is string => Boolean(title));
  if (others.length > 0) {
    parts.push(otherTitles.length === others.length
      ? copy.alsoAskedBy(otherTitles)
      : copy.alsoAskedByOthers(others.length));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** "Nov 18", the date the project was settled. */
export function settledDate(settledAt: string, language: UiLanguage = 'en'): string {
  return new Date(settledAt).toLocaleDateString(language === 'en' ? 'en-US' : language, { month: 'short', day: 'numeric' });
}
