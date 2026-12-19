import type { Prisma } from '@prisma/client';

/**
 * Where an owner request came from (migration 2321). A session files one (`request_owner_action` and its siblings),
 * and the guide files its own from an Ask (help/help-ask-actions.ts, docs/guide-in-ask-design.md §4.3):
 * `owner_request_origin_chk` holds each row to exactly one of the two.
 *
 * The session cards' doors read with FILED_BY_A_SESSION, so a card the guide filed is not listed, answered,
 * withdrawn, counted on a session's row or pushed by them. It is read, approved and dismissed through the guide's
 * own doors, which name its Ask.
 */
export const FILED_BY_A_SESSION = { askedByHelpAskId: null } satisfies Prisma.OwnerRequestWhereInput;

/** Whether a session filed this request, which is then the session it names. */
export function filedBySession<T extends { askedBySessionId: string | null }>(
  row: T,
): row is T & { askedBySessionId: string } {
  return row.askedBySessionId !== null;
}
