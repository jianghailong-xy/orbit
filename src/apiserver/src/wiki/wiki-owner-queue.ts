import { WIKI_MACHINE_TRUST, wikiSpaceSettings, type WikiChallengeQuestion, type WikiTrust } from '@orbit/shared';
import { Prisma } from '@prisma/client';

/** What the floors need to know of an entry (contract `reviewModes.floors.ownerVouchedWaits`). */
export interface WikiReviewTarget {
  /** The owner wrote or confirmed it: its trust, or any revision of it the owner authored. */
  ownerVouched: boolean;
  /** It is live with the machine's trust, which is all Manual and Tiered ever change. */
  machineWritten: boolean;
  /** It is live at all: active and not a principle, which is what Automatic may change (`floors.ownerVouchedWaits`). */
  live: boolean;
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
    live: entry.kind !== 'principle' && entry.status === 'active',
  }]));
}

/** Whether maintenance may settle a challenge of this entry by itself: the machine wrote it, and nobody vouched for it since. */
export const wikiMachineTier = (target: WikiReviewTarget): boolean => target.machineWritten && !target.ownerVouched;

/**
 * The pending challenges that are maintenance's and not the owner's to-do (contract `reviewModes.challenge.ownerQueue`),
 * by op id. One whose question waits for the owner (`wikiQuestionOpen`) is the owner's in any space. Otherwise, in a space
 * whose runs take challenges up — maintenance on in Automatic — every challenge of a live entry is maintenance's: waiting
 * to be investigated, being investigated, answered and waiting to be continued, or retried after research that could not
 * be done. In any other space, one of a Machine-Tier entry that was researched already, with a finding or without an
 * answer. Each stays
 * `pending`. Every list and number of what waits for the owner leaves these out through this one read; a limit or a gate
 * does not read it.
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
      changeset: { select: { space: { select: { settings: true } } } },
      entry: { select: { id: true, kind: true, status: true, trust: true, currentRevision: true } },
    },
  });
  const targets = await wikiReviewTargets(db, ownerId, open.flatMap((op) => op.entry ?? []));
  return new Set(open.filter((op) => {
    // A question waits for the owner wherever it was asked.
    if (!op.entry || wikiQuestionOpen(op.payload, op.entry.currentRevision)) return false;
    const settings = wikiSpaceSettings(op.changeset.space.settings);
    if (settings.reviewMode === 'automatic' && settings.maintenance.enabled) return op.entry.status === 'active';
    return wikiMachineTier(targets.get(op.entry.id)!);
  }).map((op) => op.id));
}

/**
 * Pending spot checks belonging to an Automatic space (contract `reviewModes.spotChecks.automatic`):
 * Automatic handles spot checks on its own via maintenance (`settleSpotChecks`), so they never appear
 * in the owner's Review queue, `pendingOps` badge, or run `toReview` count — and unlike
 * `wikiMaintenanceChallenges`, they are not counted as maintenance challenges either.
 */
export async function wikiAutomaticSpotChecks(
  db: Pick<Prisma.TransactionClient, 'wikiChangesetOp'>,
  ownerId: string,
  within: { spaceId?: string; changesetId?: string } = {},
): Promise<Set<string>> {
  const rows = await db.wikiChangesetOp.findMany({
    where: {
      ownerId,
      spotCheck: true,
      decision: 'pending',
      ...(within.changesetId ? { changesetId: within.changesetId } : {}),
      changeset: {
        ...(within.spaceId ? { spaceId: within.spaceId } : {}),
        space: { settings: { path: ['reviewMode'], equals: 'automatic' } },
      },
    },
    select: { id: true },
  });
  return new Set(rows.map((row) => row.id));
}

/** Whether a challenge's question waits for the owner (contract `reviewModes.challenge.question`): asked about the entry as it is, and not answered. */
export function wikiQuestionOpen(payload: Prisma.JsonValue, currentRevision: number): boolean {
  const question = (payload as { question?: Partial<WikiChallengeQuestion> } | null)?.question;
  return question !== undefined && question !== null && !question.reply && question.revision === currentRevision;
}

/**
 * Whether the owner answered a challenge's question and maintenance has yet to take the answer up: the last finding is still
 * the question (`research.asked`), which a finding made from the answer replaces.
 */
export function wikiQuestionAnswered(payload: Prisma.JsonValue, currentRevision: number): boolean {
  const held = payload as { question?: Partial<WikiChallengeQuestion>; research?: { asked?: unknown } } | null;
  return Boolean(held?.question?.reply) && held!.question!.revision === currentRevision && held!.research?.asked === true;
}
