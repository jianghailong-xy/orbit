import type { Prisma } from '@prisma/client';

import {
  criterionStandingRefusal,
  decidingSessionDisqualification,
} from '../tasks/task-evidence-decision';
import type { CriterionStandingTask } from '../tasks/task-evidence-envelope';
import { completionEvidenceRecordedWakeKey, completionEvidenceWakeKey } from './completion-input';
import {
  SESSION_ENDING_SELECT,
  type SessionEnding,
  conversationIsDown,
  conversationIsOver,
} from './project-open-item';

/**
 * A project's evidence revision while its coordinator is PAUSED: it waits for the
 * coordinator instead of becoming the account owner's card
 * (`docs/evidence-waits-for-coordinator-design.md`, owner's decision of 2026-10-09).
 *
 * WHAT CHANGED
 * ============
 * Until then a coordinator that could not take a turn was a coordinator that had ended:
 * `sessionHasEnded` says yes to a FAILED run, so a delivery to a coordinator that had hit its usage
 * limit was refused and the revision was on the owner's card at once, and a revision delivered
 * before it stopped stopped being held the moment it did. Nothing handed it over once the
 * conversation was back. Exception items have drawn this line since 2026-10-02
 * (`conversationIsDown` / `conversationIsOver`); evidence draws the same one now, and one more:
 * a conversation parked with a retry armed (`retryAt`) is paused too, because a turn written to it
 * disarms that retry (`createTurn` writes `retryAt: null`) and runs into the same limit again.
 *
 * WHERE A REVISION IS
 * ===================
 * Nothing new is stored. Where an unanswered revision is, is read off the rows that already exist —
 * the project, its coordinator conversation, the revision's wake rows and the turn each delivery
 * wrote — every time it is asked, exactly as the hold it extends always was:
 *
 *  - WAITING: owed to the project's coordinator. No fuse holds it, the coordinator conversation
 *    has not ended, took no part in the work, and the evidence quotes a live
 *    standard — and the coordinator is paused, or nothing has reached it yet (no delivery to it, the
 *    last attempt was refused because it was paused or had ended, or the revision was only recorded:
 *    A REVISION ONLY RECORDED, below), or the turn that carried it
 *    was taken off its queue unread (answered with nothing delivered: the drain a failed run does, or
 *    a turn removed from the queue). Nobody else is asked about it; the coordinator gets it when it is
 *    back (`CoordinatorEvidenceQueueService`). A STARTED project's revision waits for a coordinator
 *    conversation that has ended too (WHEN THE COORDINATOR HAS ENDED, below).
 *  - HELD: the coordinator holds the delivery — `coordinatorHolds` as it always read, with an ended
 *    conversation in place of a stopped one — for as long as the conversation that was handed it is
 *    not over, with NO DEADLINE: paused, live with the turn still queued, or live and read. Until
 *    2026-12-03 a live coordinator that had read it held it only for the project's
 *    `exceptionEscalationSeconds` after the turn was taken up, and the revision then fell to the
 *    owner's card by that timer alone; the owner's decision D2 of that day
 *    (`docs/evidence-undecided-to-coordinator-design.md` §3, §4 item 4) removed the timer. What the
 *    window does now is pace reminders: the orphan sweep writes the holder a plain-text turn once the
 *    revision has waited the window, twice it, four times it and so on since the turn was taken up
 *    (`HELD.takenAt`; `project-orphan-sweep.service.ts`, REMINDERS), never to a paused conversation
 *    and never once the revision is decided or replaced. A delivery that WAITED first says so
 *    (`WakeDeliveryRecord.waited`), which is what the owner's "Sent to the coordinator" line is drawn from.
 *  - otherwise: the owner's card, as it is today — a project with no coordinator conversation, a
 *    fuse, a coordinator that did the work, one that ended in a project nobody started or that its owner
 *    resumed without it, a revision only recorded that no coordinator conversation can take now (A
 *    REVISION ONLY RECORDED, below), or a delivery refused for any reason but a pause or an ended
 *    coordinator.
 *
 * WHEN THE COORDINATOR HAS ENDED (2026-12-03)
 * ===========================================
 * Until then a coordinator conversation that was over — ended by a person, completed, filed — put
 * every unanswered revision of its project on the owner's card at once. The owner's decision D1
 * (`docs/evidence-undecided-to-coordinator-design.md` §3) is that a started project is paused instead,
 * the owner is told once, and the revision waits for the coordinator to be back. The orphan sweep
 * writes that pause, under a ledger row it writes once per coordinator conversation
 * (`project_orphan_notice`, key `coordinatorEndedKey`), and where the revision is, is read from that
 * row and the pause:
 *
 *  - no ledger row for this conversation: WAITING. The sweep has not passed yet, and the minutes
 *    before it does are not the owner's card either;
 *  - a ledger row, and the project is paused `COORDINATOR_ENDED`: WAITING;
 *  - a ledger row, and the project is not paused so — its owner pressed Resume project, or made the
 *    pause their own — : the owner's card. They chose to go on without a coordinator.
 *
 * Only for a revision the coordinator would have been handed: the same questions as for a live one
 * (no fuse, a live standard, a conversation that took no part), and a last attempt that
 * was not turned away for another reason. A delivery the conversation was handed before it ended holds
 * nothing (HELD asks for a conversation that is not over), so it waits as well, and is held again by
 * that conversation once it is revived, or re-sent to the one that replaces it. A project nobody
 * started cannot be paused (0334's CHECK), so there the revision stays the owner's card.
 *
 * A REVISION ONLY RECORDED (2026-12-05)
 * =====================================
 * A revision the producer hands to nobody is recorded against its consumer and told to nobody
 * (`CompletionInputRouter.routeCompletionEvidence`): every revision of a project while it was
 * Manual, and one the coordinator conversation of the day could not decide (a run of the task, say).
 * Until every project was Automatic such a revision was the owner's card for good. Now it is handed
 * to the project's coordinator conversation as soon as that conversation can take it, live or only
 * paused, with the same questions asked as of a fresh delivery: it WAITS, and the next tick delivers
 * it (`CoordinatorEvidenceQueueService`; docs/all-projects-automatic-design.md §2.4). The row that
 * recorded it still holds the revision's key (CONSUMED is inside 0174's index), so the delivery is
 * claimed under a key of its own (`completionEvidenceRevisedFact`'s `recordedOnly`), which this read
 * looks up beside the other two. A conversation that is over takes none: there, as in a project
 * with no conversation, the revision stays the owner's card.
 *
 * A pure read over a transaction client and nothing else: the pending read and the "Needs you" count
 * (`tasks/pending-evidence-judgments.ts`), which `sessions.service.ts` reaches, ask it, so it may not
 * import a service.
 */

/**
 * The refusal a delivery gives when the project's coordinator is paused, and the one refusal that
 * leaves the revision waiting for it rather than in front of the owner. Spelled beside the reader
 * that tells it apart from the others; `coordinator-delivery.service.ts` re-exports it beside the
 * codes it shares a column with.
 */
export const DELIVERY_COORDINATOR_PAUSED = 'DELIVERY_COORDINATOR_PAUSED';

/**
 * The refusal a delivery gives when a started project's coordinator conversation is over, and the
 * other refusal that leaves the revision waiting for the coordinator (the header, WHEN THE
 * COORDINATOR HAS ENDED). `CompletionEvidenceProducer` writes it before the conversation is asked;
 * a delivery turned away by the conversation itself keeps DELIVERY_COORDINATOR_SESSION_UNAVAILABLE,
 * which is the owner's card, as it is for a project nobody started.
 */
export const DELIVERY_COORDINATOR_ENDED = 'DELIVERY_COORDINATOR_ENDED';

/**
 * The ledger key (`project_orphan_notice.orphan_key`) the orphan sweep pauses a project under when
 * evidence waits for a coordinator conversation that is over: one row per conversation, so the
 * project is paused and its owner told once for it, and not again after the owner's Resume.
 */
export function coordinatorEndedKey(sessionId: string): string {
  return `COORDINATOR_ENDED:${sessionId}`;
}

/** The columns "is this conversation paused" is decided from: how it ended, and the retry it waits on. */
export const COORDINATOR_PAUSE_SELECT = { ...SESSION_ENDING_SELECT, retryAt: true } as const;

export interface CoordinatorConversationState extends SessionEnding {
  retryAt: Date | null;
}

/**
 * Whether a coordinator conversation is PAUSED: it will read what it is handed, but not now.
 *
 * Down (`conversationIsDown`: its run FAILED — a usage limit, a 429, an expired sign-in, a runner
 * that went away — and nobody ended it), or waiting on a retry it has armed (`retryAt`), which is
 * how a usage limit that did not fail the run parks it. A conversation that has ended is not paused:
 * it is over (`conversationIsOver`), and nothing is written to it; what it was owed waits for the
 * project's coordinator to be back in a started project, and is the owner's in one nobody started.
 */
export function conversationIsPaused(session: CoordinatorConversationState): boolean {
  if (conversationIsOver(session)) return false;
  return conversationIsDown(session) || session.retryAt !== null;
}

/** What a delivered wake row records about the message it carried (`project_coordinator_wake.delivery`). */
export type WakeDeliveryRecord = {
  /** The `conversation_turn` this delivery wrote, by the key it wrote it under. */
  clientTurnId: string;
  /** Set when the revision waited for its coordinator before this delivery reached it. */
  waited?: true;
  /** The turn a re-sent delivery replaces: the one that was taken off the queue unread. */
  replaces?: string;
};

/** The record a delivery writes. `waited` is written only when true, so an ordinary one stays `{ clientTurnId }`. */
export function wakeDeliveryRecord(
  clientTurnId: string,
  options: { waited?: boolean; replaces?: string } = {},
): WakeDeliveryRecord {
  return {
    clientTurnId,
    ...(options.waited ? { waited: true as const } : {}),
    ...(options.replaces ? { replaces: options.replaces } : {}),
  };
}

/** The record a DELIVERED wake row holds, or null when it holds none this reader can read. */
export function deliveryRecordOf(json: unknown): WakeDeliveryRecord | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const { clientTurnId, waited, replaces } = json as Record<string, unknown>;
  if (typeof clientTurnId !== 'string') return null;
  return wakeDeliveryRecord(clientTurnId, {
    waited: waited === true,
    ...(typeof replaces === 'string' ? { replaces } : {}),
  });
}

/** One task whose latest evidence revision has no decision yet, as the pending read finds it. */
export interface UnansweredEvidenceRevision {
  task: CriterionStandingTask & { id: string };
  latest: {
    revision: bigint;
    criterionRevision: string;
    evidenceDigest: string;
    evidence: unknown;
  };
}

/** Where one unanswered revision of a project's task is, when it is not simply the owner's. */
export type CoordinatorEvidencePlace =
  | {
      place: 'WAITING';
      /**
       * The conversation it waits for: the one the project is coordinated from now. In a started
       * project that conversation may be over; the revision then waits for it to be revived or replaced.
       */
      coordinatorSessionId: string;
      /**
       * The delivery to make again, when one was made and did not reach this conversation — its turn
       * was taken off the queue unread, or it went to a conversation the project has since replaced.
       * Its key stays held (DELIVERED is inside 0174's index), so it is re-sent under a turn key of
       * its own rather than claimed again. Null when nothing reached any conversation.
       */
      resend: { wakeId: string; idempotencyKey: string; clientTurnId: string } | null;
      /** The project a confirmed move brought the revision from, when it is that hand-over's to deliver. */
      movedFromProjectId: string | null;
      /**
       * It was only recorded, and told to nobody: the row that recorded it holds its key, so it is
       * delivered under a key of its own (the header, A REVISION ONLY RECORDED).
       */
      recordedOnly: boolean;
    }
  | {
      place: 'HELD';
      /** The project's coordinator conversation now; null when it has none. */
      coordinatorSessionId: string | null;
      /** The conversation the delivery was made to. */
      sessionId: string;
      /** When the delivery was recorded, for the receipt; not when it was read. */
      deliveredAt: Date;
      /**
       * When that conversation took the delivery's turn up (its `deliveredAt`): what the sweep's
       * reminders count from. Null while the turn is still queued unread.
       */
      takenAt: Date | null;
      /** It was made after the revision had waited for its coordinator. */
      waited: boolean;
    };

const ATTEMPT_SELECT = {
  id: true,
  idempotencyKey: true,
  projectId: true,
  status: true,
  refusalCode: true,
  sessionId: true,
  delivery: true,
  detail: true,
  createdAt: true,
  updatedAt: true,
  session: { select: COORDINATOR_PAUSE_SELECT },
} as const;

/**
 * Where each of these unanswered revisions is with respect to its project's coordinator, by task id:
 * HELD by it, WAITING for it, or absent — the owner's card, exactly as it was before the coordinator
 * was handed anything (`docs/completion-input-routing.md` §A2 D1). The one reading both the pending
 * read and the "Needs you" count take (`tasks/pending-evidence-judgments.ts`), so the two cannot come
 * to disagree about it, and the one the catch-up delivery hands the waiting ones over from.
 *
 * A revision is HELD while ALL of these are true when it is read:
 *
 *   * its wake was DELIVERED — the revision the task's latest evidence row names, by the fact's own
 *     key or by the key a confirmed move handed it over under (`completionEvidenceRevisedFact`'s
 *     `movedFromProjectId`), under the project the task is filed under now (a delivery to the
 *     project it was moved out of holds nothing);
 *   * the conversation it was delivered to has not ended (`conversationIsOver`): a conversation that
 *     is over will not decide anything, and one that is only paused will once it is back (until
 *     2026-10-09 a FAILED run counted as over, `sessionHasEnded`);
 *   * and the turn that carried it was not taken off the queue unread: such a delivery reached nobody.
 *
 * No clock ends a hold (the header, HELD): a live coordinator that read the delivery keeps it until
 * it is decided or replaced, however long that takes. The wake timestamp remains the delivery receipt.
 *
 * It WAITS for the coordinator under the rule the header states.
 */
export async function coordinatorHolds(
  tx: Prisma.TransactionClient,
  ownerId: string,
  rows: ReadonlyArray<UnansweredEvidenceRevision>,
): Promise<Map<string, CoordinatorEvidencePlace>> {
  const places = new Map<string, CoordinatorEvidencePlace>();
  const inProjects = rows.filter((row) => row.task.projectId !== null);
  if (inProjects.length === 0) return places;

  const projectIds = [...new Set(inProjects.map((row) => row.task.projectId!))];
  const projects = new Map((await tx.project.findMany({
    where: { id: { in: projectIds }, ownerId },
    select: {
      id: true,
      startedAt: true,
      pausedAt: true,
      pausedReason: true,
      coordinatorSession: { select: { id: true, taskId: true, ...COORDINATOR_PAUSE_SELECT } },
    },
  })).map((project) => [project.id, project]));
  const fused = new Set((await tx.projectFuseEpisode.findMany({
    where: { projectId: { in: projectIds }, resumedAt: null },
    select: { projectId: true },
  })).map((episode) => episode.projectId));
  // The started projects whose coordinator conversation is over, and which of them the
  // sweep has already paused for that conversation (the header, WHEN THE COORDINATOR HAS ENDED).
  const ended = [...projects.values()].filter((project) => (
    project.startedAt !== null
    && project.coordinatorSession !== null && conversationIsOver(project.coordinatorSession)
  ));
  const pausedOnce = new Set(ended.length === 0 ? [] : (await tx.projectOrphanNotice.findMany({
    where: {
      OR: ended.map((project) => ({
        projectId: project.id,
        orphanKey: coordinatorEndedKey(project.coordinatorSession!.id),
      })),
    },
    select: { projectId: true },
  })).map((notice) => notice.projectId));

  const keysOf = (row: UnansweredEvidenceRevision) => {
    const revision = {
      revision: row.latest.revision.toString(),
      criterionRevision: row.latest.criterionRevision,
      evidenceDigest: row.latest.evidenceDigest,
    };
    return {
      own: completionEvidenceWakeKey(row.task.id, revision),
      handedOver: completionEvidenceWakeKey(row.task.id, revision, row.task.projectId!),
      recorded: completionEvidenceRecordedWakeKey(row.task.id, revision, row.task.projectId!),
    };
  };
  const wakes = await tx.projectCoordinatorWake.findMany({
    where: { idempotencyKey: { in: inProjects.flatMap((row) => Object.values(keysOf(row))) } },
    select: ATTEMPT_SELECT,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  // The turn each delivery wrote, to tell one that was read from one taken off the queue unread.
  const delivered = wakes.flatMap((wake) => {
    const record = wake.status === 'DELIVERED' ? deliveryRecordOf(wake.delivery) : null;
    return record && wake.sessionId ? [{ sessionId: wake.sessionId, clientTurnId: record.clientTurnId }] : [];
  });
  const turns = delivered.length === 0 ? [] : await tx.conversationTurn.findMany({
    where: { OR: delivered },
    select: { sessionId: true, clientTurnId: true, status: true, deliveredAt: true },
  });
  const turnOf = (sessionId: string, clientTurnId: string) => turns.find((turn) => (
    turn.sessionId === sessionId && turn.clientTurnId === clientTurnId
  ));
  /**
   * The delivery's turn left the queue without being read: answered with nothing delivered, which is
   * what the drain of a failed run leaves (`runner-api.controller.ts`), or gone — an interrupt or a
   * withdrawal deletes a queued turn. Either way the coordinator never read it.
   */
  const unread = (sessionId: string, record: WakeDeliveryRecord): boolean => {
    const turn = turnOf(sessionId, record.clientTurnId);
    return !turn || (turn.status === 'ANSWERED' && turn.deliveredAt === null);
  };

  for (const row of inProjects) {
    const projectId = row.task.projectId!;
    const project = projects.get(projectId);
    if (!project) continue;
    const keys = keysOf(row);
    const forThisRevision = wakes.filter((wake) => (
      wake.idempotencyKey === keys.own || wake.idempotencyKey === keys.handedOver
      || wake.idempotencyKey === keys.recorded
    ));
    const attempts = forThisRevision.filter((wake) => wake.projectId === projectId);
    // The latest delivery, whichever conversation it reached. One whose conversation was deleted for
    // good names none any more (the FK is SET NULL) and holds nothing, but is still the delivery a
    // conversation the project has now is re-sent.
    const delivery = [...attempts]
      .filter((wake) => wake.status === 'DELIVERED')
      .sort((left, right) => left.updatedAt.getTime() - right.updatedAt.getTime())
      .at(-1);
    const record = delivery ? deliveryRecordOf(delivery.delivery) : null;
    // Recorded and told to nobody, here, under its own key or a move's: what it is delivered under
    // takes a key of its own (the header, A REVISION ONLY RECORDED).
    const recordedOnly = attempts.some((wake) => wake.status === 'CONSUMED');
    const coordinator = project.coordinatorSession;

    // The hold, as `coordinatorHolds` has read it since 2026-09-29, with three changes: a conversation
    // that is only paused still holds what it was handed, a delivery whose turn was taken off the
    // queue unread holds nothing — it was never read — and no clock ends it (2026-12-03).
    const held = (): CoordinatorEvidencePlace | null => {
      if (!delivery || !record || !delivery.session) return null;
      if (conversationIsOver(delivery.session) || unread(delivery.sessionId!, record)) return null;
      return {
        place: 'HELD',
        coordinatorSessionId: coordinator?.id ?? null,
        sessionId: delivery.sessionId!,
        deliveredAt: delivery.updatedAt,
        takenAt: turnOf(delivery.sessionId!, record.clientTurnId)!.deliveredAt,
        waited: record.waited === true,
      };
    };

    // Whether the conversation the project is coordinated from may be handed it at all — the same
    // questions the producer asks before it delivers (`CompletionEvidenceProducer`), and the fuse the
    // producer's authorizer refuses on. The two the door asks of the evidence cost a query each, so
    // they are asked last, and only where the answer can change the place (below).
    const reachable = coordinator !== null && !fused.has(projectId) && !conversationIsOver(coordinator);
    // A started project's coordinator conversation that is over is waited for all the same, until
    // the owner resumes the project the sweep paused over it: the three-way read of the header.
    const awaited = !reachable && ended.includes(project) && !fused.has(projectId) && !(
      pausedOnce.has(projectId)
      && !(project.pausedAt !== null && project.pausedReason === 'COORDINATOR_ENDED')
    );
    const owedTo = async (): Promise<string | null> => {
      if (!reachable && !awaited) return null;
      if ((await criterionStandingRefusal(tx, row.task, row.latest.evidence)) !== null) return null;
      const scope = { ownerId, taskId: row.task.id };
      if ((await decidingSessionDisqualification(tx, scope, coordinator!)) !== null) return null;
      return coordinator!.id;
    };

    const waiting = (coordinatorSessionId: string): CoordinatorEvidencePlace => ({
      place: 'WAITING',
      coordinatorSessionId,
      resend: delivery && record
        ? { wakeId: delivery.id, idempotencyKey: delivery.idempotencyKey, clientTurnId: record.clientTurnId }
        : null,
      movedFromProjectId: movedFrom(forThisRevision, keys, projectId),
      recordedOnly,
    });

    // Delivered to the live coordinator and read: held, whoever else could have been asked — so the
    // questions that cost a query are not asked.
    const readByLiveCoordinator = reachable && !conversationIsPaused(coordinator!)
      && delivery !== undefined && record !== null && delivery.sessionId === coordinator!.id
      && !unread(coordinator!.id, record);
    const coordinatorSessionId = readByLiveCoordinator ? null : await owedTo();
    // The last attempt says the platform could not hand it over for some other reason than a paused
    // or an ended coordinator — recorded only, refused, or still in flight — which is the owner's card
    // it always was, except a revision only recorded, which a conversation that can take it now is
    // handed (the header, A REVISION ONLY RECORDED).
    const last = attempts.at(-1);
    const turnedAwayOtherwise = last !== undefined && last.status !== 'DELIVERED' && !(
      last.status === 'REFUSED' && (
        last.refusalCode === DELIVERY_COORDINATOR_PAUSED || last.refusalCode === DELIVERY_COORDINATOR_ENDED
      )
    );
    let place: CoordinatorEvidencePlace | null;
    if (coordinatorSessionId === null) {
      place = held();
    } else if (awaited) {
      // Over: what it was handed is held by nobody, so delivered there or not, the revision waits for
      // the project's coordinator to be back. A delivery another live conversation holds stays held.
      place = held() ?? (turnedAwayOtherwise ? null : waiting(coordinatorSessionId));
    } else if (conversationIsPaused(coordinator!)) {
      // Paused: whatever it was or was not handed, it is the coordinator's to decide once it is back.
      place = waiting(coordinatorSessionId);
    } else if (delivery && record && delivery.sessionId === coordinatorSessionId) {
      place = unread(coordinatorSessionId, record) ? waiting(coordinatorSessionId) : held();
    } else {
      // Nothing has reached the conversation the project has now. It waits for that conversation
      // unless the last attempt was turned away for another reason. Being only recorded is not one:
      // nobody was asked then, and this conversation can take it now.
      place = turnedAwayOtherwise && last?.status !== 'CONSUMED' ? null : waiting(coordinatorSessionId);
    }
    if (place) places.set(row.task.id, place);
  }
  return places;
}

/**
 * The project a revision was moved in from, when its delivery here is a confirmed move's hand-over:
 * an attempt under the hand-over key says so in its own `detail`, and a delivery of the revision's
 * own key in another project says where it was submitted when no hand-over has been attempted yet.
 */
function movedFrom(
  wakes: ReadonlyArray<{ idempotencyKey: string; projectId: string; detail: unknown }>,
  keys: { own: string; handedOver: string },
  projectId: string,
): string | null {
  for (const wake of wakes) {
    if (wake.idempotencyKey !== keys.handedOver || wake.projectId !== projectId) continue;
    const detail = wake.detail as Record<string, unknown> | null;
    if (typeof detail?.movedFromProjectId === 'string') return detail.movedFromProjectId;
  }
  return wakes.find((wake) => wake.idempotencyKey === keys.own && wake.projectId !== projectId)?.projectId
    ?? null;
}
