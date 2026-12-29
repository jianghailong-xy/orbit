import { ConflictException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { toUuid } from '@orbit/shared';
import { assertDecides, type assertAdmin, type DecidedBy } from '../auth/work-decisions';
import { personOf, WORK_PEOPLE } from '../auth/work-people';
import { ANOTHERS_BROWSER, machinesPeople } from '../managed-runners/team-machines';
import { answerersOf } from '../push/work-recipient';
import { BROWSER_CLEAR_APPROVAL_TOOL_NAME } from '../runner-api/runner-browser-clear-approval';
import { DELETE_APPROVAL_TOOL_NAMES } from '../runner-api/runner-delete-approval';
import { WORKSPACE_WRITE_APPROVAL_TOOL_NAMES } from './workspace-write-card-values';

/**
 * Who answers a card in a team (docs/team-design.md §5, §5.1). There are four kinds, told apart by the tool name:
 *
 *   - about what the whole team shares, an agent, a runner or a provider: its admins;
 *   - about the saved logins of a Cloud Machine's browser: the member whose machine it is (team-machines.ts);
 *   - about a piece of work, one of Orbit's own cards (a create, a blocker, a landing check): the member it answers to,
 *     which is the one in charge of what it lands in, and otherwise of the conversation that asks;
 *   - everything else, an engine asking to run a tool or asking a question: the member whose turn it is.
 */

/** A card, as far as who answers it goes. */
export interface AskedCard {
  id: string;
  sessionId: string;
  toolName: string;
  input: unknown;
  /** The turn it was asked in; for a card of a SubAgent or a background job, the turn that started it. */
  turnId: string | null;
}

export const ASKED_CARD = { id: true, sessionId: true, toolName: true, input: true, turnId: true } as const satisfies Prisma.ApprovalSelect;

/** The cards about the team's own resources. */
export const RESOURCE_CARDS: ReadonlySet<string> = new Set([
  ...WORKSPACE_WRITE_APPROVAL_TOOL_NAMES, ...DELETE_APPROVAL_TOOL_NAMES,
  'orbit_provider_create', 'orbit_provider_update', 'orbit_provider_delete',
]);

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const rows = (value: unknown): Fields[] => (Array.isArray(value) ? value.filter(isFields) : []);
const inProject = ({ projectId }: Fields) => [{ projectId }];
const created = ({ projectId, parentTaskId }: Fields) => ({ projectId, taskId: parentTaskId });

/** What each card about a piece of work says it lands in, by its tool name. */
const LANDS_IN: Readonly<Record<string, (input: Fields) => Array<{ projectId?: unknown; taskId?: unknown }>>> = {
  orbit_task_create: (input) => [created(input)],
  // A subtask of another item goes where that one does.
  orbit_task_batch: (input) => rows(input.tasks).filter((task) => !task.parentRef).map(created),
  orbit_project_create: () => [{}],
  orbit_dag_change: (input) => rows(input.ops).map(({ taskId }) => ({ taskId })),
  orbit_blocker_resolve: inProject,
  orbit_integration_skip_merge_check: inProject,
  orbit_project_update_integration: inProject,
};

/** An id as a runner spells it; undefined for what is not one. */
function idIn(value: unknown): string | undefined {
  try {
    return typeof value === 'string' ? toUuid(value) : undefined;
  } catch {
    return undefined;
  }
}

type Db = Parameters<typeof answerersOf>[0] & Pick<Prisma.TransactionClient, 'conversationTurn' | 'managedRunner'>;
type WorkCard = Pick<AskedCard, 'toolName' | 'input' | 'sessionId'>;

/** Everybody the work this card lands in answers to, and the one the asking conversation does. */
async function peopleOf(db: Db, ownerId: string, { toolName, input, sessionId }: WorkCard): Promise<{ people: Array<string | null | undefined>; own: string | null | undefined }> {
  const lands = LANDS_IN[toolName](isFields(input) ? input : {});
  const [own, ...people] = await answerersOf(db, ownerId, [
    { sessionId }, ...lands.map(({ projectId, taskId }) => ({ projectId: idIn(projectId), taskId: idIn(taskId) })),
  ]);
  return { people: [...new Set(people.map((person) => person ?? own))], own };
}

export const CARD_ANSWERS_TO_SEVERAL = 'CARD_ANSWERS_TO_SEVERAL';

/** One card is one person's to answer, so one whose tasks answer to several is not filed: the agent asks once for each. */
export async function assertOneDecider(db: Db, ownerId: string, card: WorkCard): Promise<void> {
  if (!(card.toolName in LANDS_IN) || (await peopleOf(db, ownerId, card)).people.length <= 1) return;
  throw new ConflictException({
    code: CARD_ANSWERS_TO_SEVERAL,
    message: 'These tasks answer to different people in this team, and one person answers a card. Send one request for each project.',
  });
}

/** Whether what this card lands in answers to the same member as the conversation asking. */
export async function answersToAsker(db: Db, ownerId: string, card: WorkCard): Promise<boolean> {
  if (!(card.toolName in LANDS_IN)) return true;
  const { people, own } = await peopleOf(db, ownerId, card);
  return people.every((person) => person === own);
}

/** Who each of these cards was asked for: the member whose turn it was asked in, or the conversation's own person. */
export async function askersOf(
  db: Db, ownerId: string, cards: ReadonlyArray<Pick<AskedCard, 'id' | 'sessionId' | 'turnId'>>,
): Promise<Map<string, string | undefined>> {
  const turnIds = cards.flatMap(({ turnId }) => turnId ?? []);
  const [turns, sessions] = await Promise.all([
    turnIds.length === 0 ? [] : db.conversationTurn.findMany({
      where: { id: { in: turnIds } }, select: { id: true, sentById: true, targetTurn: { select: { sentById: true } } },
    }),
    cards.length === 0 ? [] : db.session.findMany({
      where: { ownerId, id: { in: cards.map(({ sessionId }) => sessionId) } }, select: { id: true, ...WORK_PEOPLE },
    }),
  ]);
  // What joined a turn while it ran is on that turn: a wake-up, which nobody sent, asks the member it interrupted.
  const senders = new Map(turns.map((turn) => [turn.id, turn.sentById ?? turn.targetTurn?.sentById]));
  const own = new Map(sessions.map((session) => [session.id, personOf(session)]));
  return new Map(cards.map(({ id, sessionId, turnId }) => [id, (turnId && senders.get(turnId)) || own.get(sessionId)]));
}

/** The runner whose browser this card is about; undefined for every other card. */
const browserOf = ({ toolName, input }: AskedCard): string | undefined =>
  (toolName === BROWSER_CLEAR_APPROVAL_TOOL_NAME && isFields(input) ? idIn(input.runnerId) : undefined);

/** Who answers each of these cards, all of them in one team. */
export async function cardDeciders(db: Db, ownerId: string, cards: readonly AskedCard[]): Promise<Map<string, DecidedBy>> {
  const [askers, browsers] = await Promise.all([
    askersOf(db, ownerId, cards.filter(({ toolName }) => !RESOURCE_CARDS.has(toolName) && !(toolName in LANDS_IN))),
    machinesPeople(db, cards.flatMap((card) => browserOf(card) ?? [])),
  ]);
  return new Map(await Promise.all(cards.map(async (card): Promise<[string, DecidedBy]> => {
    if (RESOURCE_CARDS.has(card.toolName)) return [card.id, 'ADMINS'];
    if (card.toolName === BROWSER_CLEAR_APPROVAL_TOOL_NAME) return [card.id, { personId: browsers.get(browserOf(card) ?? '') }];
    if (!(card.toolName in LANDS_IN)) return [card.id, { personId: askers.get(card.id) }];
    const { people } = await peopleOf(db, ownerId, card);
    return [card.id, { personId: people.length === 1 ? people[0] : undefined }];
  })));
}

/** Refuses everybody but the one who answers this card. */
export async function assertAnswersCard(
  db: Db & Parameters<typeof assertAdmin>[0], ownerId: string, actorId: string, card: AskedCard,
): Promise<void> {
  if (actorId === ownerId) return;
  await assertDecides(
    db, ownerId, actorId, (await cardDeciders(db, ownerId, [card])).get(card.id)!,
    'This changes what the whole team shares, so an admin answers it.',
    card.toolName === BROWSER_CLEAR_APPROVAL_TOOL_NAME ? ANOTHERS_BROWSER
      : card.toolName in LANDS_IN ? undefined : 'Only the member whose turn is running can answer this.',
  );
}
