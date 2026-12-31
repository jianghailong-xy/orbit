import type { Prisma } from '@prisma/client';
import { assertDecides, type assertAdmin, type DecidedBy } from '../auth/work-decisions';
import { answerersOf } from '../push/work-recipient';
import type { Envelope } from './schedule-envelope';

/**
 * Who answers a schedule's card in a team (docs/team-design.md §5): the member in charge of the schedule, or of the
 * conversation that asks for a new one. One whose runs may land is the admins' to allow (§4).
 */

/** A schedule's card, as far as who answers it goes. */
export const ASKED_SCHEDULE_CARD = {
  id: true, scheduleId: true, askedBySessionId: true, envelopeAsked: true,
} as const satisfies Prisma.ScheduleChangeRequestSelect;

type AskedScheduleCard = Prisma.ScheduleChangeRequestGetPayload<{ select: typeof ASKED_SCHEDULE_CARD }>;
type Db = Parameters<typeof answerersOf>[0];

/** Who answers each of these cards, all of them in one team. */
export async function scheduleCardDeciders(db: Db, ownerId: string, cards: readonly AskedScheduleCard[]): Promise<Map<string, DecidedBy>> {
  const people = await answerersOf(db, ownerId, cards.map(({ scheduleId, askedBySessionId }) => ({ scheduleId, sessionId: askedBySessionId })));
  return new Map(cards.map(({ id, envelopeAsked }, i) => [
    id, (envelopeAsked as unknown as Envelope).accessLevel === 'LAND' ? 'ADMINS' : { personId: people[i] },
  ]));
}

/** Refuses everybody but the one who answers this card. */
export async function assertAnswersScheduleCard(
  db: Db & Parameters<typeof assertAdmin>[0], ownerId: string, actorId: string, card: AskedScheduleCard,
): Promise<void> {
  if (actorId === ownerId) return;
  await assertDecides(
    db, ownerId, actorId, (await scheduleCardDeciders(db, ownerId, [card])).get(card.id)!,
    'A scheduled task that may land needs an admin of this team to allow it',
  );
}
