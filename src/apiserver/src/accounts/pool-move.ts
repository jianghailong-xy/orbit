import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { sha256 } from '../common/crypto.util';

/**
 * A shared pool's move into a team (docs/team-design.md §6.2, §9 phase 4). Its people stop being a list its owner keeps
 * and become the team's members, by the triggers of migration 2400. That takes the pool from everybody outside the
 * team and gives their colleagues' keys to all of it, so the owner reads what changes first and confirms that very
 * reading: a member or a key that came or went since is a new card.
 */

type Tx = Prisma.TransactionClient;

export const POOL_MOVE_CHANGED = 'POOL_MOVE_CHANGED';

export interface PoolMoveCard {
  poolId: string;
  accountId: string;
  title: string;
  lines: string[];
  /** Sent back to confirm: it names the people, keys and sign-ins this card was read from. */
  confirm: string;
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The pool, locked, and the card for its move. Only a shared pool moves, and only its own maker moves it. Called under the team's lock. */
async function readMove(tx: Tx, actorId: string, accountId: string, poolId: string) {
  const [held] = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "provider_pool" WHERE "id" = ${poolId}::uuid AND "owner_id" = ${actorId}::uuid AND "shared" FOR UPDATE`;
  if (!held) throw new NotFoundException('pool not found');
  const pool = await tx.providerPool.findUniqueOrThrow({
    where: { id: poolId },
    select: {
      label: true,
      people: { orderBy: { userId: 'asc' }, select: { userId: true, user: { select: { name: true } }, keys: { orderBy: { id: 'asc' }, select: { id: true } } } },
    },
  });
  const logins = await tx.poolCodexLogin.findMany({ where: { poolId }, orderBy: { accountId: 'asc' }, select: { accountId: true } });
  const team = await tx.account.findUniqueOrThrow({
    where: { id: accountId },
    select: { name: true, members: { where: { removedAt: null }, orderBy: { userId: 'asc' }, select: { userId: true } } },
  });
  const members = new Set(team.members.map((member) => member.userId));
  const leaving = pool.people.filter((person) => !members.has(person.userId));
  const lost = leaving.flatMap((person) => person.keys);
  const kept = pool.people.filter((person) => members.has(person.userId)).flatMap((person) => person.keys);
  const lines = [
    `Its people become the ${count(members.size, 'member')} of ${team.name}. Anyone who joins the team later is added, and the team's admins are the pool's admins.`,
    ...(leaving.length
      ? [`${leaving.map((person) => person.user.name).join(', ')} ${leaving.length === 1 ? 'is' : 'are'} not in ${team.name} and will lose the pool${
        lost.length ? `, and ${count(lost.length, 'key')} they put in will be removed` : ''}.`]
      : []),
    ...(kept.length ? [`${count(kept.length, 'key')} already in it will run the work of everyone in ${team.name}. Limits set on a key stay.`] : []),
    ...(logins.length
      ? [`${count(logins.length, 'ChatGPT account')} will be signed out of it. Orbit never moves a subscription sign-in into a team; members can sign in again there.`]
      : []),
    `Only work in ${team.name} can use it from then on. Conversations in a personal account that use it stop until they are given another provider.`,
    'It cannot be moved back.',
  ];
  const confirm = sha256(JSON.stringify([
    accountId, poolId, [...members], pool.people.map((person) => [person.userId, person.keys.map((key) => key.id)]),
    logins.map((login) => login.accountId),
  ]));
  return {
    card: { poolId, accountId, title: `Move "${pool.label}" to ${team.name}?`, lines, confirm } satisfies PoolMoveCard,
    people: pool.people.map((person) => person.userId),
  };
}

export async function poolMoveCard(tx: Tx, actorId: string, accountId: string, poolId: string): Promise<PoolMoveCard> {
  return (await readMove(tx, actorId, accountId, poolId)).card;
}

/** Moves it, if `confirm` is still what the card would say. Answers the people it had. */
export async function movePool(tx: Tx, actorId: string, accountId: string, poolId: string, confirm: string): Promise<string[]> {
  const { card, people } = await readMove(tx, actorId, accountId, poolId);
  if (card.confirm !== confirm) {
    throw new ConflictException({
      code: POOL_MOVE_CHANGED,
      message: "The pool or the team changed since you read this. Check what moving it does now, and confirm again.",
    });
  }
  await tx.poolCodexLogin.deleteMany({ where: { poolId } });
  // The sessions that hold these are in personal accounts, which the pool no longer serves.
  await tx.poolGatewayToken.deleteMany({ where: { poolId } });
  await tx.providerPool.update({ where: { id: poolId }, data: { ownerId: accountId } });
  return people;
}
