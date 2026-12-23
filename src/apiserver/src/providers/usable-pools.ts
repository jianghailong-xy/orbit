import { Prisma } from '@prisma/client';
import { AgentProvider } from '@orbit/shared';

/**
 * Which pools an account's work may run on, written once for every reader. A pool runs the account it is in, and a
 * Codex pool in somebody's personal account also runs the people its owner added (migrations 0321, 0358). A pool in a
 * team (docs/team-design.md §6.2, migration 2400) runs that team's work alone: its members are its people, and none of
 * them reaches it from a personal account, whose work the team neither sees nor pays for.
 */

/** The Codex pools `ownerId` uses as one of their people, and a team's own. A Codex pool of one's own is not among them. */
export function sharedPoolScope(ownerId: string) {
  return {
    engine: AgentProvider.CODEX,
    OR: [
      { ownerId, shared: true },
      { ownerId: { not: ownerId }, owner: { kind: 'PERSONAL' }, people: { some: { userId: ownerId } } },
    ],
  } satisfies Prisma.ProviderPoolWhereInput;
}

/** Every pool `ownerId`'s work may name. */
export function usablePoolScope(ownerId: string) {
  return { OR: [{ ownerId, shared: false }, sharedPoolScope(ownerId)] } satisfies Prisma.ProviderPoolWhereInput;
}

/** usablePoolScope in SQL: `row` names a provider_pool row, `ownerId` the id of the account asking. */
export function usablePoolSql(row: string, ownerId: Prisma.Sql): Prisma.Sql {
  const pool = Prisma.raw(row);
  return Prisma.sql`(${pool}."owner_id" = ${ownerId} OR (${pool}."engine" = 'codex'
    AND EXISTS (SELECT 1 FROM "account" pool_owner WHERE pool_owner."id" = ${pool}."owner_id" AND pool_owner."kind" = 'PERSONAL')
    AND EXISTS (SELECT 1 FROM "provider_pool_person" person WHERE person."pool_id" = ${pool}."id" AND person."user_id" = ${ownerId})))`;
}

/**
 * The pools whose page a person opens while acting in `accountId`: in their own account, the ones they are in outside
 * every team; in a team, the team's. Read together with their row among the pool's people.
 */
export function poolPageScope(personId: string, accountId: string) {
  return (accountId === personId
    ? { engine: AgentProvider.CODEX, owner: { kind: 'PERSONAL' } }
    : { engine: AgentProvider.CODEX, ownerId: accountId }) satisfies Prisma.ProviderPoolWhereInput;
}

/** Whose clients read a pool's change: a team's all together, by the team; any other pool's, person by person. */
export async function poolReaders(db: Pick<Prisma.TransactionClient, 'providerPool'>, poolId: string): Promise<string[]> {
  const pool = await db.providerPool.findUnique({
    where: { id: poolId },
    select: { ownerId: true, owner: { select: { kind: true } }, people: { select: { userId: true } } },
  });
  if (!pool) return [];
  return pool.owner.kind === 'TEAM' ? [pool.ownerId] : pool.people.map((person) => person.userId);
}
