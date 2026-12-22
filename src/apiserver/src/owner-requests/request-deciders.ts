import { Prisma } from '@prisma/client';
import { GIT_IDENTITY_KIND } from '@orbit/shared';
import { assertDecides, decidersFor, type assertAdmin, type DecidedBy } from '../auth/work-decisions';
import { seenAmong } from '../auth/work-places';
import { viewerFrom, type WorkReader } from '../auth/work-visibility';
import { answerersOf } from '../push/work-recipient';
import { ASKED_SCHEDULE_CARD, scheduleCardDeciders } from '../schedules/schedule-card-deciders';
import { ASKED_CARD, cardDeciders } from '../sessions/card-deciders';
import { BROWSER_SIGN_IN_KIND, SETTINGS_CHANGE } from './owner-request';

/**
 * Who answers an owner request in a team (docs/team-design.md §5). One about what the whole team shares is its admins',
 * and every other one is the member's that what it asks about answers to. The guide's own cards are decided at their Ask
 * (help/help-ask-actions.ts).
 */

/** A request, as far as who answers it goes. */
export const ASKED_REQUEST = {
  id: true, kind: true, projectId: true, scheduleId: true, conditionId: true, approvalId: true,
  scheduleChangeRequestId: true, askedBySessionId: true,
} as const satisfies Prisma.OwnerRequestSelect;

type AskedRequest = Prisma.OwnerRequestGetPayload<{ select: typeof ASKED_REQUEST }>;

/** A key for a runner, a runner's own setting or git identity, the account's Settings, and a sign-in in its browser. */
export const RESOURCE_REQUESTS: ReadonlySet<string> = new Set([
  'SECRET', 'CHANGE', GIT_IDENTITY_KIND, SETTINGS_CHANGE, BROWSER_SIGN_IN_KIND,
]);

type Db = Parameters<typeof cardDeciders>[0] & Pick<Prisma.TransactionClient, 'approval' | 'condition' | 'ownerRequest' | 'scheduleChangeRequest'>;

/** Who answers each of these requests, all of them in one team. */
export async function requestDeciders(db: Db, ownerId: string, requests: readonly AskedRequest[]): Promise<Map<string, DecidedBy>> {
  const ids = (key: 'conditionId' | 'approvalId' | 'scheduleChangeRequestId') => requests.flatMap((request) => request[key] ?? []);
  const [conditions, cards, people] = await Promise.all([
    ids('conditionId').length === 0 ? [] : db.condition.findMany({
      where: { ownerId, id: { in: ids('conditionId') } }, select: { id: true, taskId: true, scheduleId: true },
    }),
    // A card a schedule's run stopped at has an item of its own, which is answered on the card.
    decidersOf(db, ownerId, [...ids('approvalId'), ...ids('scheduleChangeRequestId')]),
    answerersOf(db, ownerId, requests.map(({ askedBySessionId }) => ({ sessionId: askedBySessionId }))),
  ]);
  // An item about a condition is about what the condition starts.
  const starts = new Map(conditions.map(({ id, ...work }) => [id, work]));
  const about = await answerersOf(db, ownerId, requests.map(({ projectId, scheduleId, conditionId }) => ({
    projectId, scheduleId, ...starts.get(conditionId ?? ''),
  })));
  return new Map(requests.map(({ id, kind, approvalId, scheduleChangeRequestId }, i) => [
    id, RESOURCE_REQUESTS.has(kind) ? 'ADMINS'
      : cards.get(approvalId ?? scheduleChangeRequestId ?? '') ?? { personId: about[i] ?? people[i] },
  ]));
}

/** Who answers each card of the team these ids name: an approval, a schedule's card or an owner request. */
export async function decidersOf(db: Db, ownerId: string, ids: readonly string[]): Promise<Map<string, DecidedBy>> {
  if (ids.length === 0) return new Map();
  const id = { in: [...ids] };
  const [approvals, scheduleCards, requests] = await Promise.all([
    db.approval.findMany({ where: { id, session: { ownerId } }, select: ASKED_CARD }),
    db.scheduleChangeRequest.findMany({ where: { id, ownerId }, select: ASKED_SCHEDULE_CARD }),
    db.ownerRequest.findMany({ where: { id, ownerId }, select: ASKED_REQUEST }),
  ]);
  const decided = await Promise.all([
    cardDeciders(db, ownerId, approvals), scheduleCardDeciders(db, ownerId, scheduleCards), requestDeciders(db, ownerId, requests),
  ]);
  return new Map(decided.flatMap((each) => [...each]));
}

type Reading = Db & Parameters<typeof decidersFor>[0];

/**
 * Of the cards these ids name, those this reader answers. Whoever answers a card sees it whatever work it was asked in:
 * an admin the ones about the team's own resources, a member the ones about what they are in charge of. They are shown
 * what is asked and by whom, and nothing of a conversation that is private to somebody else (§7.3).
 */
export async function answeredBy(db: Reading, reader: WorkReader, ids: readonly string[]): Promise<Set<string>> {
  const { ownerId, people: [readerId] } = viewerFrom(reader);
  const deciders = await decidersFor(db, ownerId, readerId, await decidersOf(db, ownerId, ids));
  return new Set([...deciders].filter(([, { you }]) => you).map(([id]) => id));
}

/** `seenAmong` for a list of cards: those under work this reader sees, and those they answer. */
export async function seenOrAnswered(
  db: Reading & Pick<Prisma.TransactionClient, '$queryRaw'>, reader: WorkReader, table: 'owner_request' | 'schedule_change_request', among: Prisma.Sql,
): Promise<{ id?: { in: string[] } }> {
  const seen = await seenAmong(db, reader, table, among);
  if (!seen.id) return seen;
  const listed = new Set(seen.id.in);
  const rows = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`SELECT c.id FROM ${Prisma.raw(`"${table}"`)} c WHERE ${among}`);
  return { id: { in: [...listed, ...await answeredBy(db, reader, rows.map(({ id }) => id).filter((id) => !listed.has(id)))] } };
}

/** Refuses everybody but the one who answers this request. */
export async function assertAnswersRequest(
  db: Db & Parameters<typeof assertAdmin>[0], ownerId: string, actorId: string, request: AskedRequest,
): Promise<void> {
  if (actorId === ownerId) return;
  await assertDecides(
    db, ownerId, actorId, (await requestDeciders(db, ownerId, [request])).get(request.id)!,
    'This is about what the whole team shares, so an admin answers it.',
  );
}
