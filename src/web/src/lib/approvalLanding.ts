import type { SessionProjectEntry } from './sessionProjects';

/**
 * Entering a workspace opens an approval that came in since the owner last left it (owner 2026-12-16):
 * the first such one in the list's order, a project's member with its project's column beside it. One
 * already waiting when they left does not take them away from the conversation they had open.
 *
 * A tool approval carries no instant, so "came in since" is read off what the list showed: every
 * approval seen while the workspace was open is kept as a key, and one whose key is not among them is new.
 */

export interface WaitingSession {
  id: string;
  pendingApprovals?: number | null;
  ownerItems?: ReadonlyArray<{ itemId?: string }>;
}

/** The waiting sessions the list holds, in its order: a project row gives its waiting members, oldest first. */
export function waitingSessions<T extends WaitingSession>(
  entries: readonly SessionProjectEntry<T>[],
  needsYou: (session: T) => boolean,
): Array<{ session: T; projectId: string | null }> {
  return entries.flatMap((entry): Array<{ session: T; projectId: string | null }> => entry.kind === 'project'
    ? entry.waiting.filter(needsYou).map((session) => ({ session, projectId: entry.projectId }))
    : needsYou(entry as T) ? [{ session: entry as T, projectId: null }] : []);
}

/** The keys a waiting session's approvals are known by: each owner item, and its count of approvals. */
export function approvalKeys(session: WaitingSession): string[] {
  return [
    `${session.id}@${session.pendingApprovals ?? 0}`,
    ...(session.ownerItems ?? []).flatMap((item) => item.itemId ? [`${session.id}#${item.itemId}`] : []),
  ];
}

/** The first waiting session with an approval not among `seen`; with nothing seen (a first visit), the first one. */
export function newApprovalLanding<T extends WaitingSession>(
  waiting: ReadonlyArray<{ session: T; projectId: string | null }>,
  seen: ReadonlySet<string> | undefined,
): { session: T; projectId: string | null } | null {
  return waiting.find(({ session }) => !seen || approvalKeys(session).some((key) => !seen.has(key))) ?? null;
}
