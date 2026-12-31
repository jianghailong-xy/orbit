import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AccountRole, Prisma } from '@prisma/client';
import type { Decider } from '@orbit/shared';
import { answerersOf, type WorkRef } from '../push/work-recipient';
import { roleCovers, teamRoleRefusal } from './team-role';

/**
 * Who may decide in a team (docs/team-design.md §5). What Orbit asks about a piece of work is answered by the one member
 * it answers to, and by nobody in their place, an admin included: an admin who wants another answer puts someone else in
 * charge first (accounts/accounts.service.ts, handOver). What is about the team's own resources is its admins' to answer.
 *
 * The services ask here before they write, with the person they then store as having decided, so the rule holds at every
 * door a decision comes in by: the app, a token, a Feishu card. In their own account a person is the one everything
 * answers to, so nothing is read there.
 */

/** Who answers something: the team's admins, or one member (nobody, once nobody is in charge of the work). */
export type DecidedBy = 'ADMINS' | { personId: string | null | undefined };

/** 403: the reader sees the work, and it answers to somebody else (`responsibleId`, null when to nobody). */
export const NOT_IN_CHARGE = 'NOT_IN_CHARGE';

const ONE_PERSON = 'Only the person in charge decides. An admin can put someone else in charge of work shared with the team.';

export function notInCharge(personId: string | null | undefined, message = ONE_PERSON): ForbiddenException {
  return new ForbiddenException({ code: NOT_IN_CHARGE, responsibleId: personId ?? null, message });
}

type Members = Pick<Prisma.TransactionClient, 'accountMember'>;

/** The role of a member of this team now; undefined for anybody else. */
export async function roleIn(db: Members, ownerId: string, userId: string): Promise<AccountRole | undefined> {
  const member = await db.accountMember.findFirst({ where: { accountId: ownerId, userId, removedAt: null }, select: { role: true } });
  return member?.role;
}

/** Everybody who may answer what is about the team's own resources. */
export async function adminsOf(db: Members, ownerId: string): Promise<string[]> {
  const admins = await db.accountMember.findMany({
    where: { accountId: ownerId, removedAt: null, role: { in: ['ADMIN', 'OWNER'] } }, select: { userId: true },
  });
  return admins.map(({ userId }) => userId);
}

/** Refuses everybody but the one this work answers to; 404 for work the team does not have. */
export async function assertInCharge(
  db: Parameters<typeof answerersOf>[0], ownerId: string, actorId: string, work: WorkRef,
): Promise<void> {
  if (actorId === ownerId) return;
  const [personId] = await answerersOf(db, ownerId, [work]);
  if (personId === undefined) {
    throw new NotFoundException(`${work.projectId ? 'project' : work.taskId ? 'task' : work.scheduleId ? 'scheduled task' : 'session'} not found`);
  }
  if (personId !== actorId) throw notInCharge(personId);
}

/** Refuses everybody below ADMIN; `what` says what an admin is needed for. */
export async function assertAdmin(db: Members, ownerId: string, actorId: string, what: string): Promise<void> {
  if (actorId === ownerId) return;
  const role = (await roleIn(db, ownerId, actorId)) ?? 'VIEWER';
  if (!roleCovers(role, 'ADMIN')) throw teamRoleRefusal(role, 'ADMIN', what);
}

/** Refuses everybody but whom `by` names. `admins` says what an admin is needed for, `one` why it is one member's. */
export async function assertDecides(
  db: Members, ownerId: string, actorId: string, by: DecidedBy, admins: string, one?: string,
): Promise<void> {
  if (by === 'ADMINS') return assertAdmin(db, ownerId, actorId, admins);
  if (by.personId !== actorId) throw notInCharge(by.personId, one);
}

/** What a client is told of who answers (@orbit/shared Decider): nothing in a personal account. */
export async function decidersFor(
  db: Members, ownerId: string, readerId: string, decided: ReadonlyMap<string, DecidedBy>,
): Promise<Map<string, Decider>> {
  if (readerId === ownerId || decided.size === 0) return new Map();
  const admin = [...decided.values()].includes('ADMINS') && roleCovers((await roleIn(db, ownerId, readerId)) ?? 'VIEWER', 'ADMIN');
  return new Map([...decided].map(([id, by]) => [id, by === 'ADMINS'
    ? { userId: null, admins: true, you: admin }
    : { userId: by.personId ?? null, admins: false, you: by.personId === readerId }]));
}
