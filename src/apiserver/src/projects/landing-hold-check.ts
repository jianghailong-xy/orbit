import { Prisma, type LandingHold } from '@prisma/client';

import { holdUnreadable, landingHoldEnabled, orWithoutHolds, readLandingHoldSwitch } from './landing-hold';
import { branchName, landingRepositoryIdentity } from './project-criterion-landing';

/**
 * "May this write move this branch now?" (docs/design/parallel-landing-queue.md §3.12.2): the one place that answers it,
 * for every route by which Orbit writes a target branch. First match wins:
 *
 *   the repository is not switched on, or its address or the hold cannot be read → go
 *   no branch named, and any hold is active in that repository                   → wait until it is named
 *   no active hold on the branch                                                 → go
 *   it is the write whose turn it is                                             → go
 *   TAKING or HELD, and it is the holder's landing                               → go, unless another turn is running
 *   anything else                                                                → wait
 */

export type BranchWriteKind = 'SESSION_MERGE' | 'PROJECT_LANDING' | 'PULL_REQUEST' | 'LAND_PROMOTION' | 'PUSH';

export interface BranchWrite {
  ownerId: string;
  /** The repository as whoever asks has it written; matched by `landingRepositoryIdentity`. */
  repoUrl: string | null | undefined;
  /** The branch it moves, `main` or `refs/heads/main`; null while nobody has named it. */
  branch: string | null;
  kind: BranchWriteKind;
  /** The session, landing candidate or request it is. */
  id: string;
}

const ACTIVE = Prisma.sql`"state" IN ('TAKING', 'HELD', 'DRAINING')`;

/** Whether any repository is switched on. While none is, no route asks anything of the database. */
export const landingHoldsInUse = (): boolean => readLandingHoldSwitch().repoKeys.size > 0;

/** The hold this write waits for, or null when it may go. */
export function waitsFor(hold: LandingHold | null, write: Pick<BranchWrite, 'kind' | 'id' | 'branch'>): LandingHold | null {
  if (!hold) return null;
  if (hold.turnKind === write.kind && hold.turnId === write.id) return null;
  if (write.branch === null) return hold;
  const holders = write.kind === 'PROJECT_LANDING' && write.id === hold.candidateId;
  if (holders && hold.state !== 'DRAINING' && hold.turnKind === null) return null;
  return hold;
}

/** The active hold on a branch, or with no branch the oldest active one in the repository. */
async function activeHold(
  db: Prisma.TransactionClient, line: { ownerId: string; repoKey: string; branchRef: string | null }, lock: boolean,
): Promise<LandingHold | null> {
  const [found] = await db.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "landing_hold"
     WHERE "owner_id" = ${line.ownerId}::uuid AND "repo_key" = ${line.repoKey} AND ${ACTIVE}
       ${line.branchRef === null ? Prisma.empty : Prisma.sql`AND "branch_ref" = ${line.branchRef}`}
     ORDER BY "taking_at", "id" LIMIT 1
     ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
  return found ? db.landingHold.findUnique({ where: { id: found.id } }) : null;
}

/**
 * The active hold on the branch this write moves; null when there is none, or when nothing can be told. `lock` keeps the
 * hold's line from being declared empty until the caller's transaction ends: what it then queues is seen. A caller inside a
 * transaction that locks nothing says so with `inTransaction`: a transaction client looks like any other.
 */
export async function holdOnBranch(
  db: Prisma.TransactionClient, write: Pick<BranchWrite, 'ownerId' | 'repoUrl' | 'branch'>,
  options: { lock?: boolean; inTransaction?: boolean } = {},
): Promise<LandingHold | null> {
  if (!landingHoldsInUse()) return null;
  const repoKey = landingRepositoryIdentity(write.repoUrl);
  if (!repoKey || !landingHoldEnabled(repoKey)) return null;
  const line = { ownerId: write.ownerId, repoKey, branchRef: write.branch === null ? null : `refs/heads/${branchName(write.branch)}` };
  if (!options.lock && !options.inTransaction) return activeHold(db, line, false).catch(holdUnreadable);
  return orWithoutHolds(db, null, () => activeHold(db, line, options.lock === true));
}

/**
 * Every held branch of the repository this write would have to wait for: asked for a writer that learns only on its machine
 * which branch it moves.
 */
export async function holdsToWaitFor(db: Prisma.TransactionClient, write: Omit<BranchWrite, 'branch'>): Promise<LandingHold[]> {
  if (!landingHoldsInUse()) return [];
  const repoKey = landingRepositoryIdentity(write.repoUrl);
  if (!repoKey || !landingHoldEnabled(repoKey)) return [];
  try {
    const holds = await db.landingHold.findMany({
      where: { ownerId: write.ownerId, repoKey, state: { in: ['TAKING', 'HELD', 'DRAINING'] } }, orderBy: [{ takingAt: 'asc' }, { id: 'asc' }],
    });
    return holds.filter((hold) => waitsFor(hold, { ...write, branch: hold.branchRef }) !== null);
  } catch (error) {
    return holdUnreadable(error) ?? [];
  }
}

/** The hold this write has to wait for now, or null when it may move the branch. */
export async function mustWaitFor(
  db: Prisma.TransactionClient, write: BranchWrite, options: { lock?: boolean } = {},
): Promise<LandingHold | null> {
  return waitsFor(await holdOnBranch(db, write, options), write);
}
