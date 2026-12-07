import { Prisma } from '@prisma/client';

/**
 * The owner's item about evidence its coordinator had not decided (`EVIDENCE_UNDECIDED`, migration
 * 1110): RETIRED. Nothing opens one any more, and one that is OPEN is closed.
 *
 * WHY IT IS GONE
 * ==============
 * From 2026-11-18 the escalation clock opened one owner item per evidence revision that had waited
 * out the project's window while its coordinator could not take a turn, and from 2026-11-24 the orphan
 * sweep opened the same item for a revision nobody could decide or nobody was handed. The owner's
 * decisions of 2026-12-03 reverse both (docs/evidence-undecided-to-coordinator-design.md §3): in an
 * Automatic project undecided evidence is the coordinator's to handle, not the owner's, so no timer
 * hands it to the owner as an "Escalated to you" card. Both writers and their pushes are removed.
 *
 * WHAT IS LEFT, AND WHY
 * =====================
 *  - The kind and its detail line (`evidenceUndecidedDetailLine`): rows written before the change
 *    are still read as history.
 *  - `evidenceUndecidedOwed` answers false for every item, so every reader of `openItemOwed` leaves
 *    an OPEN one out (Needs you, the badge, the project list, the escalation sweep), and the
 *    escalation tick's backstop (`ProjectOpenItemEscalationService.reconcile`) closes it RESOLVED /
 *    `RETIRED` (`evidenceUndecidedEnding`, migration 2195) and recounts its owner's badge. That runs
 *    every tick rather than once, so an item a replica not yet upgraded opens during a rolling deploy
 *    is closed a tick later.
 *  - The two edges. Until the backstop reaches an OPEN item, the decision door still ends it `DECIDED`
 *    in the transaction that records a CONFIRM or a SEND_BACK, and the submission door `REVISED` when
 *    a newer revision is recorded: the same endings the rows closed before the change carry.
 */
export const EVIDENCE_UNDECIDED_KIND = 'EVIDENCE_UNDECIDED';

/** One item per evidence revision. */
export function evidenceUndecidedDedupeKey(evidenceId: string): string {
  return `EV:${evidenceId}`;
}

/**
 * Why a historical item was opened. Absent (the escalation tick's own): the coordinator could not take
 * the revision and the window ran out. The orphan sweep opened the other two, the window after a notice
 * about the revision was written and nothing moved it:
 *  - `UNDECIDABLE`: the decision door refuses every answer to it (`reason`), so only a new revision
 *    clears it, and no live coordinator holding it changes that;
 *  - `UNDELIVERED`: it was never handed to anyone to decide.
 */
export type EvidenceUndecidedRoute = 'UNDECIDABLE' | 'UNDELIVERED';

/** How a historical item's `payload` reads (written by the escalation tick, or by the orphan sweep). */
export interface EvidenceUndecidedPayload {
  evidenceId: string;
  revision: string;
  submittedAt: string;
  windowSeconds: number;
  coordinatorSessionId: string | null;
  route: EvidenceUndecidedRoute | null;
  /** For UNDECIDABLE: the decision door's reason. */
  reason: string | null;
  /** For the sweep's routes: when the first notice about the revision was written. */
  noticeAt: string | null;
}

export function evidenceUndecidedPayloadOf(payload: unknown): EvidenceUndecidedPayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const value = payload as Record<string, unknown>;
  if (typeof value.evidenceId !== 'string' || typeof value.submittedAt !== 'string') return null;
  return {
    evidenceId: value.evidenceId,
    revision: typeof value.revision === 'string' ? value.revision : String(value.revision ?? ''),
    submittedAt: value.submittedAt,
    windowSeconds: typeof value.windowSeconds === 'number' ? value.windowSeconds : 0,
    coordinatorSessionId: typeof value.coordinatorSessionId === 'string' ? value.coordinatorSessionId : null,
    route: value.route === 'UNDECIDABLE' || value.route === 'UNDELIVERED' ? value.route : null,
    reason: typeof value.reason === 'string' ? value.reason : null,
    noticeAt: typeof value.noticeAt === 'string' ? value.noticeAt : null,
  };
}

/** `3 days`, `5 hours`, `12 minutes`: how long ago, in the words the detail line uses. */
export function spanInWords(ms: number): string {
  const minutes = Math.max(1, Math.floor(ms / 60_000));
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (minutes < 60) return unit(minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return unit(hours, 'hour');
  return unit(Math.floor(hours / 24), 'day');
}

/**
 * The line under the item's title: which revision, how long ago it was submitted, and that the
 * coordinator has not decided it. Counted at read time, so the age is the age now.
 */
export function evidenceUndecidedDetailLine(payload: unknown, now: Date = new Date()): string {
  const facts = evidenceUndecidedPayloadOf(payload);
  if (!facts) return 'This evidence is waiting for a decision, and the coordinator has not decided it.';
  const submitted = Date.parse(facts.submittedAt);
  const ago = Number.isFinite(submitted) ? `${spanInWords(now.getTime() - submitted)} ago` : 'a while ago';
  const revision = facts.revision ? `Revision ${facts.revision}` : 'This evidence';
  const noticed = facts.noticeAt ? Date.parse(facts.noticeAt) : Number.NaN;
  const reported = Number.isFinite(noticed) ? `It was reported ${spanInWords(now.getTime() - noticed)} ago` : 'It was reported';
  if (facts.route === 'UNDECIDABLE') {
    return `${revision} was submitted ${ago} and cannot be decided`
      + (facts.reason ? `: ${facts.reason}` : '')
      + `. ${reported} and nobody has submitted it again; restart the task so a run submits a new revision.`;
  }
  if (facts.route === 'UNDELIVERED') {
    return `${revision} was submitted ${ago} and was never handed to anyone to decide. ${reported} and nobody has decided it.`;
  }
  return `${revision} was submitted ${ago}, and the coordinator has not decided it.`;
}

/**
 * Whether an `EVIDENCE_UNDECIDED` item is still owed, as SQL: never. The owner is no longer asked
 * about undecided evidence (header), so every reader leaves the item out and the backstop closes it.
 * Parameter-free, like the rest of `openItemOwed`.
 */
export function evidenceUndecidedOwed(): Prisma.Sql {
  return Prisma.sql`false`;
}

/**
 * The backstop's ending for an OPEN item, as SQL: `RETIRED` (migration 2195), whatever became of the
 * revision. One that was decided or replaced first was ended by its edge, below.
 */
export function evidenceUndecidedEnding(): Prisma.Sql {
  return Prisma.sql`'RETIRED'`;
}

/** Who wrote an edge's ending, as every hand-ended row records it. */
export interface EvidenceUndecidedEndedBy {
  resolvedBy: 'USER' | 'COORDINATOR' | 'PLATFORM';
  resolvedByUserId?: string | null;
  resolvedBySessionId?: string | null;
}

/**
 * The decision door's edge: the revision was decided (CONFIRM or SEND_BACK), so the owner's item about
 * it ends `DECIDED`. Called in the transaction that wrote the decision.
 */
export async function resolveUndecidedEvidenceOnDecision(
  tx: Pick<Prisma.TransactionClient, 'projectOpenItem'>,
  taskId: string,
  evidenceId: string,
  by: EvidenceUndecidedEndedBy,
): Promise<number> {
  const closed = await tx.projectOpenItem.updateMany({
    where: {
      taskId,
      kind: EVIDENCE_UNDECIDED_KIND,
      state: 'OPEN',
      dedupeKey: evidenceUndecidedDedupeKey(evidenceId),
    },
    data: {
      state: 'RESOLVED',
      resolution: 'DECIDED',
      resolvedBy: by.resolvedBy,
      resolvedByUserId: by.resolvedByUserId ?? null,
      resolvedBySessionId: by.resolvedBySessionId ?? null,
      resolvedAt: new Date(),
    },
  });
  return closed.count;
}

/**
 * The submission door's edge: a newer revision was recorded, so every open item about an older one
 * of this task ends `REVISED` (SUPERSEDED: the new revision is what the coordinator is asked about
 * now). Called in the transaction that wrote the new revision.
 */
export async function resolveUndecidedEvidenceOnRevision(
  tx: Pick<Prisma.TransactionClient, 'projectOpenItem'>,
  taskId: string,
  newEvidenceId: string,
): Promise<number> {
  const closed = await tx.projectOpenItem.updateMany({
    where: {
      taskId,
      kind: EVIDENCE_UNDECIDED_KIND,
      state: 'OPEN',
      dedupeKey: { not: evidenceUndecidedDedupeKey(newEvidenceId) },
    },
    data: { state: 'SUPERSEDED', resolution: 'REVISED', resolvedBy: 'PLATFORM', resolvedAt: new Date() },
  });
  return closed.count;
}
