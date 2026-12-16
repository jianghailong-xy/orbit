import { WIKI_MACHINE_TRUST, type WikiTrust } from '@orbit/shared';
import { Prisma } from '@prisma/client';

/** What the floors need to know of an entry (contract `reviewModes.floors.ownerVouchedWaits`). */
export interface WikiReviewTarget {
  /** The owner wrote or confirmed it: its trust, or any revision of it the owner authored. */
  ownerVouched: boolean;
  /** It is live with the machine's trust, which is all a mode ever changes. */
  machineWritten: boolean;
}

type TargetRow = { id: string; kind: string; status: string; trust: string };

/** {@link WikiReviewTarget} of each of these entries, by its id. */
export async function wikiReviewTargets(
  db: Pick<Prisma.TransactionClient, 'wikiEntryRevision'>,
  ownerId: string,
  entries: readonly TargetRow[],
): Promise<Map<string, WikiReviewTarget>> {
  const trusted = (entry: TargetRow) => entry.kind === 'principle' || entry.trust === 'owner' || entry.trust === 'confirmed';
  const asked = [...new Set(entries.filter((entry) => !trusted(entry)).map((entry) => entry.id))];
  const revised = new Set(asked.length === 0 ? [] : (await db.wikiEntryRevision.findMany({
    where: { entryId: { in: asked }, ownerId, authorKind: 'owner' },
    distinct: ['entryId'],
    select: { entryId: true },
  })).map((revision) => revision.entryId));
  return new Map(entries.map((entry) => [entry.id, {
    ownerVouched: trusted(entry) || revised.has(entry.id),
    machineWritten: entry.kind !== 'principle' && entry.status === 'active' && WIKI_MACHINE_TRUST.includes(entry.trust as WikiTrust),
  }]));
}

/** Whether maintenance may settle a challenge of this entry by itself: the machine wrote it, and nobody vouched for it since. */
export const wikiMachineTier = (target: WikiReviewTarget): boolean => target.machineWritten && !target.ownerVouched;

/**
 * The pending challenges that are maintenance's and not the owner's to-do (contract `reviewModes.challenge.ownerQueue`),
 * by op id: of a Machine-Tier entry, and researched already — with a finding or without an answer — or in a space whose
 * runs take challenges up, which is maintenance on in Automatic. Each stays `pending`. Every list and number of what waits
 * for the owner leaves these out through this one read; a limit or a gate does not read it.
 */
export async function wikiMaintenanceChallenges(
  db: Pick<Prisma.TransactionClient, 'wikiChangesetOp' | 'wikiEntryRevision'>,
  ownerId: string,
  within: { spaceId?: string; changesetId?: string } = {},
): Promise<Set<string>> {
  const open = await db.wikiChangesetOp.findMany({
    where: {
      ownerId,
      op: 'challenge',
      decision: 'pending',
      ...(within.changesetId ? { changesetId: within.changesetId } : {}),
      ...(within.spaceId ? { changeset: { spaceId: within.spaceId } } : {}),
      OR: [
        { payload: { path: ['research'], not: Prisma.AnyNull } },
        { payload: { path: ['researchFailure'], not: Prisma.AnyNull } },
        { changeset: { space: { AND: [
          { settings: { path: ['maintenance', 'enabled'], equals: true } },
          { settings: { path: ['reviewMode'], equals: 'automatic' } },
        ] } } },
      ],
    },
    select: { id: true, entry: { select: { id: true, kind: true, status: true, trust: true } } },
  });
  const targets = await wikiReviewTargets(db, ownerId, open.flatMap((op) => op.entry ?? []));
  return new Set(open.filter((op) => op.entry && wikiMachineTier(targets.get(op.entry.id)!)).map((op) => op.id));
}
