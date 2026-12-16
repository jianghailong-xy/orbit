import { WIKI_CHALLENGE_TRIAGE, WIKI_MACHINE_TRUST, wikiSpaceSettings, type WikiTrust } from '@orbit/shared';
import { Prisma } from '@prisma/client';
import { storedAnchors } from './wiki-anchors';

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

type RepairRow = {
  id: string;
  payload: Prisma.JsonValue;
  changeset: { origin: string; sessionId: string | null; jobId: string | null };
  entry: (TargetRow & { anchors: Prisma.JsonValue }) | null;
};

/**
 * The challenges a keep repairs the file reference of (contract `reviewModes.challenge.triage.repair`), by op id: filed
 * by the anchor check, about anchors that are all missing and none changed, of a live entry the owner confirmed — not a
 * principle, and no revision of it the owner wrote.
 */
export async function wikiAnchorRepairs(
  db: Pick<Prisma.TransactionClient, 'wikiEntryRevision'>,
  ownerId: string,
  rows: readonly RepairRow[],
): Promise<Set<string>> {
  const candidates = rows.filter(({ payload, changeset, entry }) => {
    if (!entry || entry.kind === 'principle' || entry.trust !== 'confirmed' || entry.status !== 'active') return false;
    if (changeset.origin !== 'maintenance' || changeset.sessionId !== null || changeset.jobId !== null) return false;
    if (!String((payload as Prisma.JsonObject | null)?.reason ?? '').startsWith('Anchor re-verification on ')) return false;
    const broken = storedAnchors(entry.anchors).filter((anchor) => anchor.check?.state === 'changed' || anchor.check?.state === 'missing');
    return broken.length > 0 && broken.every((anchor) => anchor.check!.state === 'missing');
  });
  if (candidates.length === 0) return new Set();
  const revised = new Set((await db.wikiEntryRevision.findMany({
    where: { entryId: { in: [...new Set(candidates.map((row) => row.entry!.id))] }, ownerId, authorKind: 'owner' },
    distinct: ['entryId'],
    select: { entryId: true },
  })).map((revision) => revision.entryId));
  return new Set(candidates.filter((row) => !revised.has(row.entry!.id)).map((row) => row.id));
}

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
    select: {
      id: true, payload: true,
      changeset: { select: { origin: true, sessionId: true, jobId: true, space: { select: { settings: true } } } },
      entry: { select: { id: true, kind: true, status: true, trust: true, anchors: true } },
    },
  });
  const targets = await wikiReviewTargets(db, ownerId, open.flatMap((op) => op.entry ?? []));
  const repairs = await wikiAnchorRepairs(db, ownerId, open);
  // One a keep would repair is maintenance's only while a run will take it up: not researched yet, or its keep held back
  // for want of room. Any other verdict, the last failed question, or a space whose runs take up none leaves it the owner's.
  const awaitsRepair = (op: (typeof open)[number]) => {
    const settings = wikiSpaceSettings(op.changeset.space.settings);
    if (settings.reviewMode !== 'automatic' || !settings.maintenance.enabled) return false;
    const { research, researchFailure } = op.payload as { research?: { verdict?: string; deferred?: boolean }; researchFailure?: { count?: number } };
    if (research) return research.verdict === 'keep' && research.deferred === true;
    return Number(researchFailure?.count ?? 0) < WIKI_CHALLENGE_TRIAGE.failuresMax;
  };
  return new Set(open.filter((op) => op.entry && (wikiMachineTier(targets.get(op.entry.id)!) || (repairs.has(op.id) && awaitsRepair(op))))
    .map((op) => op.id));
}
