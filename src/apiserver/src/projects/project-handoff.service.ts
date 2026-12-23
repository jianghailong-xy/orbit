/**
 * Unit L4: the one place a cross-project crossing is asked about, answered and spent.
 *
 * `project-handoff.ts` decides the rules; this is the only code that reads or writes the row they
 * are about. Everything here is fail-closed and owner-scoped: a project the caller does not own is
 * not "not open", it is not there, and a crossing naming it is refused before any world is read.
 *
 * THE ROW IS THE AUTHORITY, SO EVERY PATH RE-DERIVES IT
 * ----------------------------------------------------
 * A lookup by key is not a proof of authority. `crossing_key` is unique per owner, and a row can
 * arrive under one from somewhere this code did not write it — a repair script, a mixed-version
 * binary, a restored backup, a raw INSERT. So every path that is about to TREAT a row as authority
 * checks the whole canonical tuple against what the caller is actually doing (`assertAuthority`),
 * and checks the row against ITSELF: a row whose columns do not reproduce the key it is filed under
 * was not written by this contract, and it is refused rather than obeyed. That is the same
 * discipline `TasksService.idempotencyWinner` applies to an idempotency key, for the same reason —
 * the paths a fault or an attacker can reach on purpose are exactly the ones a happy path skips.
 *
 * THE THREE MOMENTS
 * -----------------
 *   - **declare** files the question, in ONE transaction that takes the owner row, then both
 *     project rows sorted, then reads and writes the approval. The policy that decides WHO may
 *     accept is re-derived under those locks and the coordinator generation is re-checked there,
 *     so a project switched to GUARDED_AUTO, accepted, or rotated between the read and the insert
 *     cannot be auto-accepted by a decision made against the world before it moved.
 *   - **decide** is the user's, and only the user's (§7 RB2 — the target project's coordinator is
 *     not the approver). A compare-and-set on the state it was read in, so two clicks produce one
 *     answer and one 409 rather than an answer that depends on timing. Re-approving a live yes
 *     writes nothing at all: it is a stable read-back, not a second decision, so nobody can extend
 *     their own deadline by clicking approve again. A yes to a MOVE_TASK is the exception, because
 *     it is not a permission somebody spends later: confirming a move IS the move (account owner,
 *     2026-10-06), so it is answered, applied and spent in one transaction by `HandoffMoveApplier`.
 *   - **spend** runs INSIDE the caller's transaction as one compare-and-set that pins every column
 *     of the authority tuple. A second application updates no row and throws, which aborts the
 *     caller's transaction and takes the task it was about to write with it. That is exactly-once
 *     expressed as a property of the row rather than as a sequence somebody has to get right.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';
import { uuidToBase62, type OwnerCardTranslation } from '@orbit/shared';

import { assertInCharge } from '../auth/work-decisions';
import type { AuthCredential } from '../common/current-user.decorator';
import { orderedIds } from '../common/lock-order';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { PrismaService } from '../prisma/prisma.service';
import { assertEngineSession } from '../sessions/engine-session';
import { returnSessionsToOpen } from '../sessions/return-to-open';
import { CROSSING_FIELDS, queueOwnerCardTranslation, translatedInto, translationInto } from '../sessions/card-translation';
import { workTranslation, type TranslationLanguages } from '../sessions/turn-translation';
import { IN_FLIGHT_JOB_STATES, LANDING_JOB_KINDS } from './criterion-landing-reason';
import { REQUEST_REOPEN_NEXT_STEP, criterionKeyOf } from './project-acceptance';
import {
  HANDOFF_APPROVAL_TTL_MS,
  decideHandoffAcceptance,
  handoffApprovalOf,
  handoffDependentDigest,
  handoffCrossingKey,
  handoffMoveDigest,
  handoffPayloadDigest,
  nextHandoffState,
  sessionTriggerEvent,
  type HandoffAcceptanceDecision,
  type HandoffKind,
  type HandoffRequestIdentity,
  type HandoffStoredState,
} from './project-handoff';
import { SCOPE_RULES } from './project-scope-contract';
import type { HandoffApproval } from './project-scope-decision';

/** The columns every read below needs. Spelled once so no caller invents a narrower read. */
const HANDOFF_SELECT = {
  id: true,
  ownerId: true,
  fromProjectId: true,
  toProjectId: true,
  kind: true,
  subjectTaskId: true,
  payloadDigest: true,
  crossingKey: true,
  state: true,
  title: true,
  reason: true,
  requestedBySessionId: true,
  requestedAt: true,
  decidedBy: true,
  decidedByUserId: true,
  decidedAt: true,
  expiresAt: true,
  appliedTaskId: true,
  appliedAt: true,
  requestedCriterionDefinitionId: true,
} as const;

export interface HandoffRow {
  id: string;
  ownerId: string;
  fromProjectId: string;
  /** null only for a MOVE_TASK that takes the task out of every project (0610). */
  toProjectId: string | null;
  kind: string;
  subjectTaskId: string | null;
  payloadDigest: string;
  crossingKey: string;
  state: string;
  title: string;
  reason: string | null;
  requestedBySessionId: string;
  requestedAt: Date;
  decidedBy: string | null;
  decidedByUserId: string | null;
  decidedAt: Date | null;
  expiresAt: Date | null;
  appliedTaskId: string | null;
  appliedAt: Date | null;
  /** MOVE_TASK only: the target project's criterion the moved task will declare (0386). */
  requestedCriterionDefinitionId: string | null;
}

/**
 * A row as `GET /projects/:id/handoffs` serves it: the stored answer, both ends by name, and what a
 * person needs in front of them to answer a MOVE_TASK — which task, what it will count towards over
 * there, and which of the source project's criteria it stops serving.
 */
export interface HandoffListRow extends HandoffRow {
  /** `coordinatorSessionId` as on `toProject`, for the source end: it draws a move out of every
   *  project (`toProject` null) as a decision card, since that move has no target to be drawn in. */
  fromProject: { title: string; status: string; coordinatorSessionId: string | null };
  /** null for a move out of every project. `coordinatorSessionId` is the conversation that draws
   *  this row as a decision card, null when the target has none or its coordinator is in Trash:
   *  a row with one is answered there, and the project pages leave it out
   *  (docs/mocks/crossings-page-only-uncovered). */
  toProject: { title: string; status: string; coordinatorSessionId: string | null } | null;
  /** The task a MOVE_TASK moves, or a DEPEND_ON_TASK waits on, as it reads now. Null for a filing,
   *  and for a subject that has since been deleted. */
  subjectTask: { id: string; title: string } | null;
  /** The session that asked, by title. Null once it is gone: the row keeps its id regardless. */
  requestedBySession: { id: string; title: string } | null;
  /** MOVE_TASK: the target project's criterion the request names, with its words now. `text` is
   *  null when that criterion has since been deleted. Null when the request names none.
   *  `ordinal` is its 1-based position in that project's `acceptanceCriteriaItems` as they read
   *  now — what a card calls it ("Criterion 4"), since the key is an opaque id. Null when the
   *  criterion is gone. */
  requestedCriterion: { key: string; text: string | null; ordinal: number | null } | null;
  /** MOVE_TASK: the source project's criterion the task declares today, which the move takes
   *  back. Null when it declares none, or none of the source project's. `ordinal` as above, in
   *  the source project's list. */
  withdrawnCriterion: { key: string; text: string; ordinal: number | null } | null;
  /** `title` and `reason` in the owner's language (Settings › Translation, migration 1080); absent
   *  until translated and on every crossing translation is off for. */
  translation?: OwnerCardTranslation;
}

/**
 * Everything that has to be true of a row before it may authorise anything.
 *
 * Not a subset and not a convenience: `crossing_key` alone is a lookup, and a lookup that returned
 * a row with another `from`, another `kind` or another asker would be an authorization derived from
 * a hash collision, a legacy row or a forgery.
 */
export interface HandoffAuthority {
  ownerId: string;
  fromProjectId: string;
  toProjectId: string | null;
  kind: HandoffKind;
  subjectTaskId: string | null;
  payloadDigest: string;
  crossingKey: string;
  /** The session that asked — the same session the source evidence in the digest names. */
  requestedBySessionId: string;
}

/** What a crossing IS, before it is looked up or filed. */
export interface HandoffDeclaration {
  fromProjectId: string;
  /** null only for a MOVE_TASK out of every project: the confirmation files the task under none. */
  toProjectId: string | null;
  kind: HandoffKind;
  subjectTaskId: string | null;
  /**
   * DEPEND_ON_TASK only: the task being made to WAIT, when it already exists. Null when this plan
   * is about to create it — then `identity` is what names it, which is why the digest binds the
   * dependent's whole plan rather than a row id that does not exist yet.
   */
  dependentTaskId?: string | null;
  /**
   * MOVE_TASK only: the target project's criterion the moved task will declare once it is there,
   * or null for none. Bound into the payload, and stored, so the person answering sees it.
   */
  requestedCriterionDefinitionId?: string | null;
  /**
   * Every field of the write this answer would authorise, plus where the work was noticed. A move
   * files no plan, so for MOVE_TASK only `source` is read.
   */
  identity: HandoffRequestIdentity;
  /** Display only. */
  title: string;
  reason?: string | null;
  requestedBySessionId: string;
}

/**
 * The coordination scope the declaring session held when the caller admitted this write.
 *
 * Presented, not trusted — exactly as §2 SC3 says a scope token is. It is re-derived under the
 * project lock inside `declare`, so a rotation that commits between the caller's admission and the
 * insert refuses the declaration instead of filing a question in the name of a scope that has moved.
 */
export interface HandoffScopeClaim {
  projectId: string;
  generation: string;
}

export interface HandoffAnswer {
  row: HandoffRow;
  /** The same row, in the shape L1's decision function reads. */
  approval: HandoffApproval;
  /** True when this call is what filed the question. */
  filed: boolean;
}

/** A read client: the plain Prisma service, or the caller's transaction. */
type HandoffReadClient = Pick<Prisma.TransactionClient, 'projectHandoffApproval'>;

/**
 * What applies the account owner's yes to a MOVE_TASK: `TasksService.applyMoveApproval`.
 *
 * A move writes a task, and every rule about writing one — the hierarchy it must not split, the
 * criterion it declares, what the projects hear afterwards — lives in `TasksService`, which already
 * depends on this service. So the dependency is handed over rather than injected back: the
 * `TasksService` built over this instance binds itself here (one of each in the server; a fixture
 * that builds both gets the same pair). Typed by the one method, so this module imports nothing
 * from the tasks module.
 */
export interface HandoffMoveApplier {
  applyMoveApproval(
    ownerId: string,
    userId: string,
    handoffId: string,
    now: Date,
    credential?: AuthCredential,
  ): Promise<void>;
  /** A whole batch, in one transaction: see `ProjectHandoffService.decideBatch`. */
  applyMoveApprovals(
    ownerId: string,
    userId: string,
    answers: readonly TaskMoveAnswer[],
    now: Date,
    credential?: AuthCredential,
  ): Promise<void>;
}

/** One crossing of a batch answer: the row, and the crossing key the person's card was drawn from. */
export interface TaskMoveAnswer {
  handoffId: string;
  crossingKey: string;
}

/**
 * The task moves one session draws as one card: the same asker, out of the same project, into the
 * same project — the grouping the needs-you signal counts (`owner-decision-signal.ts`), so the row's
 * "Approve 8 task moves" and the card's eight are the same eight. While waiting, that is every
 * PENDING move of the three; once answered, the moves answered by the same answer (one state, one
 * moment), which is what a batch answer writes.
 */
export interface TaskMoveBatch {
  /** Stable for the life of the batch: the three it is grouped by, and for an answered batch its
   *  answer and moment. */
  batchKey: string;
  requestedBySessionId: string;
  fromProjectId: string;
  /** null: the moves take their tasks out of every project (0610). */
  toProjectId: string | null;
  /** PENDING while waiting; APPLIED, DENIED (or APPROVED, a yes an earlier build recorded without
   *  moving) once answered. */
  state: string;
  /** Oldest request first. */
  since: Date;
  decidedAt: Date | null;
  /** Whether this session asked for these moves, coordinates the project that answers them — the
   *  one they go into, or for a move out of every project the one they leave — or both. */
  drawnAs: Array<'REQUESTER' | 'TARGET_COORDINATOR'>;
  moves: HandoffListRow[];
}

/**
 * What tells the session rows that a task move started or stopped waiting on the owner — the
 * realtime service, handed over by the same `TasksService` for the reason the applier is: this
 * module imports nothing it does not have to.
 */
export interface HandoffSignalAnnouncer {
  ownerSignalChanged(ownerId: string, sessionIds: string[]): void;
  /** These sessions were brought back to Open (`returnSessionsToOpen`). */
  sessionsReturnedToOpen?(sessionIds: string[]): void;
}

/** What `crossingCardSessionId` reads of a crossing. */
export const CARD_SESSION_SELECT = {
  toProjectId: true,
  toProject: { select: { coordinatorSessionId: true, coordinatorSession: { select: { deletedAt: true } } } },
  fromProject: { select: { coordinatorSessionId: true, coordinatorSession: { select: { deletedAt: true } } } },
} as const;

type CardEnd = { coordinatorSessionId: string | null; coordinatorSession: { deletedAt: Date | null } | null };

/**
 * The conversation that draws a crossing as a decision card (`CrossingDecisionCard`): the target
 * project's coordinator, or — for a task asked to be taken out of every project, which has no
 * target — the source project's. Null when that project has no coordinator or it is in Trash, the
 * same rule `list` applies to the `coordinatorSessionId` the project pages read.
 */
export function crossingCardSessionId(row: {
  toProjectId: string | null;
  toProject: CardEnd | null;
  fromProject: CardEnd;
}): string | null {
  const end = row.toProjectId ? row.toProject : row.fromProject;
  if (!end || end.coordinatorSession?.deletedAt) return null;
  return end.coordinatorSessionId;
}

@Injectable()
export class ProjectHandoffService {
  private readonly log = new Logger(ProjectHandoffService.name);
  private moveApplier?: HandoffMoveApplier;
  private announcer?: HandoffSignalAnnouncer;

  private changeListener?: (change: { id: string; ownerId: string; filed: boolean }) => void;

  constructor(private readonly prisma: PrismaService) {}

  /** Called by the `TasksService` that shares this instance; see `HandoffMoveApplier`. */
  bindMoveApplier(applier: HandoffMoveApplier): void {
    this.moveApplier = applier;
  }

  /** Called by the same `TasksService`; see `HandoffSignalAnnouncer`. */
  bindSignalAnnouncer(announcer: HandoffSignalAnnouncer): void {
    this.announcer = announcer;
  }

  /**
   * A MOVE_TASK question was filed or answered: the two rows that count it — the session that asked
   * and the coordinator that draws its card (`owner-decision-signal.ts`, `MOVE_REQUEST`) — re-read
   * what waits on the owner. After the commit, and never a reason for the write to fail.
   */
  private async announceMove(
    ownerId: string,
    row: Pick<HandoffRow, 'kind' | 'requestedBySessionId' | 'fromProjectId' | 'toProjectId'>,
  ): Promise<void> {
    const announcer = this.announcer;
    if (!announcer || row.kind !== 'MOVE_TASK') return;
    try {
      // The conversation that draws the card: the target's coordinator, or for a move out of every
      // project (no target) the source's (`crossingCardSessionId`).
      const target = await this.prisma.project.findFirst({
        where: { id: row.toProjectId ?? row.fromProjectId, ownerId },
        select: { coordinatorSessionId: true },
      });
      announcer.ownerSignalChanged(ownerId, [
        row.requestedBySessionId,
        ...(target?.coordinatorSessionId ? [target.coordinatorSessionId] : []),
      ]);
    } catch (error) {
      this.log.warn(`could not announce a task move's change: ${(error as Error).message}`);
    }
  }

  /**
   * A MOVE_TASK question was just filed: the session that asked and the target project's coordinator
   * draw its card, so each of them that is in Completed or Trash comes back to Open
   * (`returnSessionsToOpen`). After the commit, and never a reason for the filing to fail.
   */
  private async returnMoveSessionsToOpen(
    ownerId: string,
    row: Pick<HandoffRow, 'kind' | 'requestedBySessionId' | 'fromProjectId' | 'toProjectId'>,
  ): Promise<void> {
    if (row.kind !== 'MOVE_TASK') return;
    try {
      // The conversation that draws the card: the target's coordinator, or for a move out of every
      // project (no target) the source's (`crossingCardSessionId`).
      const target = await this.prisma.project.findFirst({
        where: { id: row.toProjectId ?? row.fromProjectId, ownerId },
        select: { coordinatorSessionId: true },
      });
      const moved = await returnSessionsToOpen(
        this.prisma, ownerId, [row.requestedBySessionId, target?.coordinatorSessionId], this.log,
      );
      if (moved.length) this.announcer?.sessionsReturnedToOpen?.(moved);
    } catch (error) {
      this.log.warn(`could not bring a task move's sessions back to Open: ${(error as Error).message}`);
    }
  }

  /**
   * Told of every question this service files (`filed`, after its transaction commits) and every
   * answer it records: the `TasksService` over this instance binds itself here to push a new
   * question to the owner and to redraw the conversation that shows its card. Bound rather than injected for the reason the move applier
   * is: this module imports nothing it does not have to.
   */
  bindChangeListener(listener: (change: { id: string; ownerId: string; filed: boolean }) => void): void {
    this.changeListener = listener;
  }

  /**
   * The open conversation that draws this crossing as a decision card, or null when none does
   * (see `crossingCardSessionId`).
   */
  async cardSessionOf(ownerId: string, handoffId: string): Promise<string | null> {
    const row = await this.prisma.projectHandoffApproval.findFirst({
      where: { id: handoffId, ownerId },
      select: CARD_SESSION_SELECT,
    });
    return row ? crossingCardSessionId(row) : null;
  }

  /** The canonical authority tuple of a declaration, as everything below spells it. */
  authorityOf(ownerId: string, declaration: HandoffDeclaration): HandoffAuthority {
    // A dependency's payload is WHO is being made to wait — by id when that task exists, by its
    // whole plan when this batch is about to create it. A move's is what the moved task will
    // declare over there, and who asked. A filing's is the plan itself. Three digests because they
    // answer three different questions, one function because each has to be recomputed identically
    // at the moment the yes is spent.
    const payloadDigest = declaration.kind === 'DEPEND_ON_TASK'
      ? handoffDependentDigest({
          taskId: declaration.dependentTaskId ?? null,
          identity: declaration.identity,
        })
      : declaration.kind === 'MOVE_TASK'
        ? handoffMoveDigest({
            criterionDefinitionId: declaration.requestedCriterionDefinitionId ?? null,
            source: declaration.identity.source,
          })
        : handoffPayloadDigest(declaration.identity);
    return {
      ownerId,
      fromProjectId: declaration.fromProjectId,
      toProjectId: declaration.toProjectId,
      kind: declaration.kind,
      subjectTaskId: declaration.subjectTaskId,
      payloadDigest,
      crossingKey: handoffCrossingKey({
        ownerId,
        fromProjectId: declaration.fromProjectId,
        toProjectId: declaration.toProjectId,
        kind: declaration.kind,
        subjectTaskId: declaration.subjectTaskId,
        payloadDigest,
      }),
      requestedBySessionId: declaration.requestedBySessionId,
    };
  }

  /**
   * A row is refused unless it reproduces the key it is filed under.
   *
   * Says nothing about the row it refused beyond the SHAPE of the disagreement: the caller has not
   * been shown to be entitled to it, and naming its ends or its asker would leak exactly what this
   * branch exists to protect (the same rule `idempotencyWinner` follows).
   */
  private assertSelfConsistent(row: HandoffRow): void {
    const rebuilt = handoffCrossingKey({
      ownerId: row.ownerId,
      fromProjectId: row.fromProjectId,
      toProjectId: row.toProjectId,
      kind: row.kind as HandoffKind,
      subjectTaskId: row.subjectTaskId,
      payloadDigest: row.payloadDigest,
    });
    if (rebuilt !== row.crossingKey) {
      throw new ConflictException(
        `handoff approval ${uuidToBase62(row.id)} does not describe the crossing it is filed under `
        + '— it was not written by this contract and authorises nothing; nothing was written',
      );
    }
  }

  /** The row, checked against what the caller is actually about to do. */
  private assertAuthority(row: HandoffRow, expected: HandoffAuthority): void {
    this.assertSelfConsistent(row);
    const mismatch = (why: string): never => {
      throw new ConflictException(
        `handoff approval ${uuidToBase62(row.id)} is an answer about a different crossing (${why}) `
        + '— nothing was written; declare this crossing and ask for it',
      );
    };
    if (row.ownerId !== expected.ownerId) mismatch('different account');
    if (row.fromProjectId !== expected.fromProjectId) mismatch('different source project');
    if (row.toProjectId !== expected.toProjectId) mismatch('different target project');
    if (row.kind !== expected.kind) mismatch('different kind of crossing');
    if ((row.subjectTaskId ?? null) !== (expected.subjectTaskId ?? null)) mismatch('different subject');
    if (row.payloadDigest !== expected.payloadDigest) mismatch('different plan or source');
    if (row.crossingKey !== expected.crossingKey) mismatch('different crossing');
    if (row.requestedBySessionId !== expected.requestedBySessionId) mismatch('different asker');
  }

  private answerOf(row: HandoffRow, now: Date, filed = false): HandoffAnswer {
    return {
      row,
      approval: handoffApprovalOf(
        {
          fromProjectId: row.fromProjectId,
          toProjectId: row.toProjectId,
          kind: row.kind as HandoffKind,
          subjectTaskId: row.subjectTaskId,
          state: row.state as HandoffStoredState,
          expiresAt: row.expiresAt,
          appliedTaskId: row.appliedTaskId,
        },
        now,
      ),
      filed,
    };
  }

  /**
   * The answer that exists for a crossing, or null — verified against the full authority tuple.
   *
   * `db` so a caller can ask inside its own transaction, where the answer has to be the one its
   * writes will see.
   */
  async answerFor(
    db: HandoffReadClient,
    authority: HandoffAuthority,
    now: Date,
  ): Promise<HandoffAnswer | null> {
    const row = (await db.projectHandoffApproval.findFirst({
      where: { ownerId: authority.ownerId, crossingKey: authority.crossingKey },
      select: HANDOFF_SELECT,
    })) as HandoffRow | null;
    if (!row) return null;
    this.assertAuthority(row, authority);
    return this.answerOf(row, now);
  }

  /**
   * The question already standing for one move — this task, out of this project, into that one —
   * or null.
   *
   * Looked up by the move rather than by the crossing key, on purpose. The key binds who asked and
   * what the task would declare over there, and the account owner's decision (2026-10-06) is that a
   * second request for a move that is already waiting — from any session, with any reason or
   * criterion — is answered with the one that waits, not filed beside it or written over it.
   * Migration 0386's partial unique index says the same thing at the database.
   *
   * Checked against itself, not against the caller: nothing is spent here, the row is only the
   * question the caller is told has been asked, so it may have been asked by somebody else.
   */
  async pendingMove(
    db: HandoffReadClient,
    ownerId: string,
    move: { fromProjectId: string; toProjectId: string | null; subjectTaskId: string },
    now: Date,
  ): Promise<HandoffAnswer | null> {
    const row = (await db.projectHandoffApproval.findFirst({
      where: {
        ownerId,
        kind: 'MOVE_TASK',
        state: 'PENDING',
        subjectTaskId: move.subjectTaskId,
        fromProjectId: move.fromProjectId,
        toProjectId: move.toProjectId,
      },
      select: HANDOFF_SELECT,
    })) as HandoffRow | null;
    if (!row) return null;
    this.assertSelfConsistent(row);
    return this.answerOf(row, now);
  }

  /**
   * Whether a task serves one of the acceptance criteria `projectId` states — its criterion
   * declaration names one of them. The fact R8 and HP1 read about a move out of a settled project
   * (`settledEndRule`), read from the rows by each door that decides one: the request, the question
   * filed under `declare`'s locks, and the confirmation under its own.
   */
  async servesCriterionOf(
    db: Pick<Prisma.TransactionClient, 'task'>,
    ownerId: string,
    taskId: string,
    projectId: string,
  ): Promise<boolean> {
    const serving = await db.task.findFirst({
      where: { id: taskId, ownerId, criterionDefinition: { projectId } },
      select: { id: true },
    });
    return serving !== null;
  }

  /**
   * A task is not moved while its own landing is queued or running — refused when the move is
   * asked for, and again by whatever applies it.
   *
   * The landing was enqueued for the project the task is in: its line, its receipts and the
   * criterion it lands for are all that project's, and a task that changed goals in the middle would
   * leave a job landing work for a project that no longer owns it. Nothing about the request is
   * wrong, so nothing has to change in it: once the job has ended the same request can be made, or
   * answered, again. `confirming` is the request being answered, when that is who is asking.
   */
  async assertMoveNotLanding(
    db: Pick<Prisma.TransactionClient, 'projectIntegrationJob'>,
    ownerId: string,
    taskId: string,
    confirming?: { handoffId: string; handoffState: string },
  ): Promise<void> {
    const job = await db.projectIntegrationJob.findFirst({
      where: {
        ownerId,
        taskId,
        kind: { in: [...LANDING_JOB_KINDS] },
        state: { in: [...IN_FLIGHT_JOB_STATES] },
      },
      select: { id: true, kind: true, state: true },
      orderBy: { createdAt: 'asc' },
    });
    if (!job) return;
    throw new ConflictException({
      code: 'MOVE_TASK_LANDING_IN_FLIGHT',
      requiredAction: 'WAIT_FOR_THE_LANDING',
      taskId,
      jobId: job.id,
      ...(confirming ?? {}),
      message:
        `task ${uuidToBase62(taskId)} is being landed (${job.kind} ${uuidToBase62(job.id)} is `
        + `${job.state}), and a landing belongs to the project the task is in — nothing was `
        + (confirming
          ? 'written and the request is still waiting. Confirm it again once that job has ended, '
            + 'or deny it.'
          : 'written. Ask for the move again once that job has ended.'),
    });
  }

  /**
   * File the question, or find the one already standing.
   *
   * ONE transaction, and every fact it decides on is DERIVED inside it from rows this server owns.
   * That is the correction that matters: a declaration arrives as a claim about who is asking, which
   * project the work is leaving, which task it was noticed on and which event filed it — and a claim
   * is exactly what the incident behind this whole unit was made of. Binding those four into the
   * payload digest makes them tamper-evident BETWEEN the question and the answer; it does not make
   * them true. So none of them is believed here. Each is re-derived from the session row, the
   * project rows and the task rows read under the locks below, and the submitted value is only ever
   * COMPARED — a mismatch is a refusal with nothing written, not a correction.
   *
   * Concretely, this is what stops the coordinator of a third project C — which the same owner
   * owns, so every ownership check passes — from declaring "A hands work to B, noticed on A's task
   * T, filed by A's session S". Its derived scope is C, and C is not A.
   *
   * The lock order is the canonical one (`common/lock-order.ts`), non-decreasing and sorted where
   * there is more than one row: owner (12, the mode the insert's own foreign key would take
   * anyway), the declaring session (30, KEY SHARE — enough that it cannot be deleted underneath the
   * derivation, weak enough that it never blocks a reader), both projects (40, NO KEY UPDATE — the
   * mode a status or policy write takes, which is the point), the tasks the declaration names (50),
   * and the approval row itself (60). Session before project because that is the order the
   * canonical table states, and this transaction is not the place to invent a second one.
   *
   * The insert is `ON CONFLICT DO NOTHING` plus a verified read-back rather than create-and-catch:
   * the answer to "did somebody else just file this" has to be the row, not an error class, and the
   * P2002 shape a driver adapter reports is not something to build an identity on.
   */
  async declare(
    ownerId: string,
    declaration: HandoffDeclaration,
    scope: HandoffScopeClaim,
    now: Date,
  ): Promise<HandoffAnswer> {
    const authority = this.authorityOf(ownerId, declaration);
    const answer = await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "account" WHERE "id" = ${ownerId}::uuid FOR KEY SHARE`;
      // FOR SHARE, not FOR KEY SHARE. What is derived from this row is `task_id` — which project
      // a worker session is acting for — and that is not a key column, so an ordinary
      // `UPDATE session SET task_id = …` takes FOR NO KEY UPDATE, which KEY SHARE does not
      // conflict with. A lock that does not conflict with the write it is protecting against is a
      // comment, not a lock: the binding could move between the derivation below and the INSERT,
      // and the row would be filed under a scope that had already changed hands.
      await tx.$queryRaw`
        SELECT "id" FROM "session"
        WHERE "id" = ${declaration.requestedBySessionId}::uuid
        FOR SHARE`;
      const projectIds = orderedIds([declaration.fromProjectId, declaration.toProjectId]);
      await tx.$queryRaw`
        SELECT "id" FROM "project"
        WHERE "id" = ANY(${projectIds}::uuid[])
        ORDER BY "id"
        FOR NO KEY UPDATE`;
      const taskIds = orderedIds([
        declaration.subjectTaskId,
        declaration.dependentTaskId,
        declaration.identity.source.taskId,
      ]);
      if (taskIds.length) {
        // FOR SHARE for the same reason as the session above: every question asked of these rows is
        // about `project_id`, a non-key column, and a concurrent move takes FOR NO KEY UPDATE. This
        // is also the mode every live reader of these rows takes on `task` at this rank —
        // `SessionsService.resume`'s `FOR SHARE OF t NOWAIT`, `taskWorkRefusalFor`'s `FOR SHARE OF
        // t`, and 0130's `session_admission_lock_order` from a Session write — so it introduces no
        // new edge, only ordering the acquisition, sorted, in one statement. (The pre-lock that
        // first declared this rank's order was `ProjectAuthorizationService`'s, deleted with the
        // coordinator loop in `6418a1e5`, 2026-08-23.)
        await tx.$queryRaw`
          SELECT "id" FROM "task"
          WHERE "id" = ANY(${taskIds}::uuid[])
          ORDER BY "id"
          FOR SHARE`;
      }

      await this.assertDeclarationIsDerivable(tx, ownerId, declaration, scope);

      // One question per move at a time, whoever asks it (0386). Read under both project locks,
      // which every declaration of the same move takes first, so two requests for it arrive here one
      // after the other and the second is handed the first's row.
      const move = declaration.kind === 'MOVE_TASK' && declaration.subjectTaskId
        ? {
            fromProjectId: declaration.fromProjectId,
            toProjectId: declaration.toProjectId,
            subjectTaskId: declaration.subjectTaskId,
          }
        : null;
      const standing = move ? await this.pendingMove(tx, ownerId, move, now) : null;
      if (standing) return standing;

      const existing = await this.answerFor(tx, authority, now);
      if (existing) return existing;

      const acceptance = await this.acceptanceUnderLock(tx, ownerId, declaration);
      // A move nobody's answer could make is not asked about: confirming it would be refused, so a
      // question filed for it would only be a card nobody can say yes to. HP1 under these locks is
      // R8 as the caller's admission read it — a settled end, or a task its settled source counts —
      // re-read here in case either moved since.
      if (acceptance.acceptedBy === null) {
        const rule = SCOPE_RULES.find((candidate) => candidate.code === acceptance.refusal);
        throw new ForbiddenException({
          code: acceptance.refusal,
          rule: rule?.id ?? null,
          requiredAction: rule?.requiredAction ?? null,
          taskId: declaration.subjectTaskId,
          message:
            (acceptance.refusal === 'MOVE_TASK_SERVES_SETTLED_CRITERION'
              ? 'this task serves an acceptance criterion of the settled project it would leave'
              : 'a settled project takes no work until the account owner reopens it')
            + ' — nothing was written and no question was filed. ' + REQUEST_REOPEN_NEXT_STEP,
        });
      }
      // Asked rather than assumed, and it can only come back a person's answer: the one row that
      // used to say `POLICY` was the automatic acceptance, and the column it was read from is gone.
      // So a declaration its author is allowed to make files a QUESTION, and nothing here writes a
      // `decided_by` of its own.
      const decided = acceptance.acceptedBy === 'POLICY';
      const state: HandoffStoredState = decided ? 'APPROVED' : 'PENDING';
      // No conflict target: the crossing key is one unique index this insert can lose on, and
      // 0386's one-pending-move index is the other. Losing on either leaves the row that won.
      const inserted = await tx.$executeRaw(Prisma.sql`
        INSERT INTO "project_handoff_approval" (
          "id", "owner_id", "from_project_id", "to_project_id", "kind", "subject_task_id",
          "payload_digest", "crossing_key", "state", "title", "reason",
          "requested_by_session_id", "requested_at",
          "decided_by", "decided_by_user_id", "decided_at", "expires_at",
          "applied_task_id", "applied_at", "created_at", "updated_at",
          "requested_criterion_definition_id"
        ) VALUES (
          ${randomUUID()}::uuid, ${ownerId}::uuid, ${declaration.fromProjectId}::uuid,
          ${declaration.toProjectId ?? null}::uuid, ${declaration.kind},
          ${declaration.subjectTaskId}::uuid,
          ${authority.payloadDigest}, ${authority.crossingKey}, ${state}, ${declaration.title},
          ${declaration.reason ?? null}, ${declaration.requestedBySessionId}::uuid, ${now},
          ${decided ? 'POLICY' : null}, NULL, ${decided ? now : null},
          ${decided ? new Date(now.getTime() + HANDOFF_APPROVAL_TTL_MS) : null},
          NULL, NULL, ${now}, ${now},
          ${declaration.requestedCriterionDefinitionId ?? null}::uuid
        )
        ON CONFLICT DO NOTHING
      `);
      // Read back unconditionally, whether this statement inserted or lost: what the caller needs
      // is the answer that now stands, and a loser reporting its own intended state would announce
      // a PENDING question the user may already have answered. Verified like any other read — the
      // row this transaction is handed is authority for the write that follows. A move that lost
      // to another asker's question for the same move is handed that question instead.
      const filed = (await this.answerFor(tx, authority, now))
        ?? (move ? await this.pendingMove(tx, ownerId, move, now) : null);
      if (!filed) {
        throw new Error(`failed to file handoff approval for crossing ${authority.crossingKey}`);
      }
      return { ...filed, filed: inserted === 1 };
    }, loggedRetry(this.log, 'projectHandoff.declare'));
    // A question somebody has to answer, filed by this call: tell them, once. One already standing
    // was told when it was filed, and one a policy answered asks nobody.
    if (answer.filed && answer.row.state === 'PENDING') {
      this.changeListener?.({ id: answer.row.id, ownerId: answer.row.ownerId, filed: true });
      await this.returnMoveSessionsToOpen(ownerId, answer.row);
      await this.announceMove(ownerId, answer.row);
      // And translated for the owner in the background, when their translation is on (decision 1A).
      this.translateFiled(ownerId, answer.row.id);
    }
    return answer;
  }

  /**
   * Everything the declaration CLAIMS, re-derived from the rows and compared.
   *
   * Order matters here the way §4's order does: the scope answer comes first, because a declaration
   * made from outside the source project's scope is not a declaration with a bad field — it is
   * somebody else asking, and telling them about the subject task would be answering a question
   * they were not entitled to ask.
   */
  private async assertDeclarationIsDerivable(
    tx: Prisma.TransactionClient,
    ownerId: string,
    declaration: HandoffDeclaration,
    scope: HandoffScopeClaim,
  ): Promise<void> {
    const isMove = declaration.kind === 'MOVE_TASK';
    const refuseScope = (why: string): never => {
      throw new ForbiddenException({
        code: 'PROJECT_SCOPE_MISMATCH',
        message:
          `this crossing cannot be declared from here (${why}) — nothing was written; `
          + (isMove
            ? 'ask for a move from the project the task is in or the project it would go to'
            : 'declare it from the project the work is leaving'),
        requiredAction: 'FILE_IN_OWN_PROJECT_OR_REQUEST_HANDOFF',
      });
    };

    const session = await tx.session.findFirst({
      where: { id: declaration.requestedBySessionId, ownerId },
      select: {
        id: true,
        taskId: true,
        task: { select: { id: true, projectId: true } },
        coordinatorForProject: { select: { id: true } },
      },
    });
    // A session id that does not resolve under this owner is an agent with no scope at all (§4 R5),
    // never an absent one: reading it as "no session" would make this a USER write, which is the one
    // principal this contract exempts.
    if (!session) refuseScope('the declaring session is not this account\'s');
    const coordinatesProject = !!session!.coordinatorForProject;
    const derivedSourceProjectId =
      session!.coordinatorForProject?.id ?? session!.task?.projectId ?? null;
    // §4 R3 BEFORE R6, and the order is the whole difference between two answers that mean opposite
    // things. A session that was ADMITTED under a scope and now derives a different one — or none
    // at all — was rotated away, and R3's answer is "yield, do not retry". Reading that as a scope
    // mismatch would tell a session that has lost its authority to try again, which is the one
    // instruction a takeover must never produce.
    if (derivedSourceProjectId !== scope.projectId) {
      throw new ConflictException({
        code: 'COORDINATOR_GENERATION_MOVED',
        message:
          'this session no longer holds the coordination scope it was admitted under; nothing was '
          + 'written and the scope that holds it now will decide again',
        requiredAction: 'YIELD_TO_CURRENT_SCOPE',
      });
    }
    // Which end the asker must hold is the kind's. Work filed or made to wait is declared from the
    // project it leaves. A move may be asked for from either end — the project losing the task or
    // the one that would take it (account owner, 2026-10-06: the request that started this was the
    // target's coordinator pulling a task out of a settled project) — but never by a bystander.
    if (isMove
      ? derivedSourceProjectId !== declaration.fromProjectId
        && derivedSourceProjectId !== declaration.toProjectId
      : derivedSourceProjectId !== declaration.fromProjectId) {
      refuseScope(isMove
        ? 'this session holds neither end of the move'
        : 'it names a source project this session does not hold');
    }

    // The four provenance columns the target task will carry, derived exactly as
    // `TasksService.resolveOwnedSession` derives them — one rule, one spelling, no drift.
    const source = declaration.identity.source;
    if ((source.projectId ?? null) !== derivedSourceProjectId) {
      refuseScope('its source evidence names another project');
    }
    if ((source.sessionId ?? null) !== session!.id) {
      refuseScope('its source evidence names another session');
    }
    if ((source.taskId ?? null) !== (session!.taskId ?? null)) {
      refuseScope('its source evidence names a task this session is not executing');
    }
    const derivedTriggerEvent = sessionTriggerEvent({
      coordinatesProject,
      executesTask: !!session!.taskId,
    });
    if ((source.triggerEvent ?? null) !== derivedTriggerEvent) {
      refuseScope('its source evidence names an event this session did not produce');
    }

    // The generation the caller was admitted under, re-read under the project lock. A rotation
    // advances it (0113's `project_coordinator_rotation_count`), so this is the takeover answer for
    // the declaration itself: the session that asked is no longer the one holding the scope.
    const scopeProject = await tx.project.findFirst({
      where: { id: derivedSourceProjectId!, ownerId },
      select: {
        id: true,
        coordinatorSessionId: true,
        runtime: { select: { coordinatorGeneration: true } },
      },
    });
    if (!scopeProject) refuseScope('the source project is not this account\'s');
    if (String(scopeProject!.runtime?.coordinatorGeneration ?? 0n) !== scope.generation) {
      throw new ConflictException({
        code: 'COORDINATOR_GENERATION_MOVED',
        message:
          'the coordination scope this crossing was declared under has moved; nothing was written '
          + 'and the scope that holds it now will decide again',
        requiredAction: 'YIELD_TO_CURRENT_SCOPE',
      });
    }
    if (coordinatesProject && scopeProject!.coordinatorSessionId !== session!.id) {
      throw new ConflictException({
        code: 'COORDINATOR_GENERATION_MOVED',
        message:
          'this session no longer coordinates the project it is declaring from; nothing was written',
        requiredAction: 'YIELD_TO_CURRENT_SCOPE',
      });
    }
    // A worker session declares from the project of the task it is executing, and only while that
    // is still where the task is filed.
    if (!coordinatesProject && (session!.task?.projectId ?? null) !== derivedSourceProjectId) {
      refuseScope('the task this session executes is no longer filed under that project');
    }

    // The subject, where the kind has one. WHICH end it must belong to is the kind's whole meaning:
    // a MOVE takes a task OUT of the source, a dependency waits ON work in the target. A declaration
    // that gets this backwards is incoherent rather than unauthorised, so it is a 400 — and nothing
    // is written either way.
    if (declaration.dependentTaskId) {
      const dependent = await tx.task.findFirst({
        where: { id: declaration.dependentTaskId, ownerId },
        select: { id: true, projectId: true },
      });
      if (!dependent || (dependent.projectId ?? null) !== declaration.fromProjectId) {
        throw new BadRequestException(
          'the task that would be made to wait is not filed under the project this crossing leaves',
        );
      }
    }
    if (declaration.subjectTaskId) {
      const subject = await tx.task.findFirst({
        where: { id: declaration.subjectTaskId, ownerId },
        select: { id: true, projectId: true },
      });
      const expected = declaration.kind === 'MOVE_TASK'
        ? declaration.fromProjectId
        : declaration.toProjectId;
      if (!subject || (subject.projectId ?? null) !== expected) {
        throw new BadRequestException(
          declaration.kind === 'MOVE_TASK'
            ? 'the task being handed over is not filed under the project it would be leaving'
            : 'the prerequisite this crossing waits on is not filed under the project it names',
        );
      }
    }
    // The criterion a moved task will declare over there is one the TARGET states — the same rule
    // `TasksService.resolveCriterionDeclarations` applies to any declaration, asked again here
    // because this row is what the answer will be about.
    if (declaration.requestedCriterionDefinitionId) {
      const criterion = isMove && declaration.toProjectId
        ? await tx.projectAcceptanceCriterionDefinition.findFirst({
            where: {
              id: declaration.requestedCriterionDefinitionId,
              projectId: declaration.toProjectId,
              project: { ownerId },
            },
            select: { id: true },
          })
        : null;
      if (!criterion) {
        throw new BadRequestException(
          'the criterion this crossing names is not one the project the task would move into states',
        );
      }
    }
  }

  /**
   * §4 R-p under the locks this transaction already holds: who may accept this work.
   *
   * Read after `assertDeclarationIsDerivable`, so by the time this runs the asker has been shown to
   * be who they say they are. What is left is the two projects' statuses — read from the rows under
   * the rank-40 lock, never from anything the caller said about them, which is what makes the
   * answer a fact about the world at the instant of the insert rather than about the world when the
   * caller started.
   */
  private async acceptanceUnderLock(
    tx: Prisma.TransactionClient,
    ownerId: string,
    declaration: HandoffDeclaration,
  ): Promise<HandoffAcceptanceDecision> {
    const ends = await tx.project.findMany({
      where: { id: { in: orderedIds([declaration.fromProjectId, declaration.toProjectId]) }, ownerId },
      select: { id: true, status: true },
    });
    const from = ends.find((row) => row.id === declaration.fromProjectId);
    // A move out of every project lands nowhere, and nowhere is always open to take it.
    const to = declaration.toProjectId === null
      ? { status: 'OPEN' }
      : ends.find((row) => row.id === declaration.toProjectId);
    if (!from || !to) throw new ForbiddenException('project not found');
    // A move's subject is under this transaction's FOR SHARE, so what it serves cannot change
    // before the insert.
    const move = declaration.kind === 'MOVE_TASK' && declaration.subjectTaskId
      ? {
          servesSourceCriterion: await this.servesCriterionOf(
            tx, ownerId, declaration.subjectTaskId, declaration.fromProjectId,
          ),
        }
      : null;
    return decideHandoffAcceptance(
      { status: from.status as 'OPEN' | 'DONE' | 'CANCELLED' },
      { status: to.status as 'OPEN' | 'DONE' | 'CANCELLED' },
      move,
    );
  }

  /** One recorded answer, by id, under this owner — refused if it does not describe itself. */
  async get(ownerId: string, id: string, now: Date): Promise<HandoffAnswer> {
    const row = (await this.prisma.projectHandoffApproval.findFirst({
      where: { id, ownerId },
      select: HANDOFF_SELECT,
    })) as HandoffRow | null;
    if (!row) throw new NotFoundException('handoff approval not found');
    this.assertSelfConsistent(row);
    return this.answerOf(row, now);
  }

  /**
   * What has been asked and answered about one project, in both directions.
   *
   * Both directions on purpose: the target project's people are the ones being asked to take work,
   * and the source project's are the ones waiting on the answer. A list showing one direction would
   * leave one of them looking at a queue that never mentions what they are blocked on.
   */
  async listForProject(
    ownerId: string,
    projectId: string,
    options: { state?: HandoffStoredState; limit?: number; readerId?: string } = {},
  ): Promise<HandoffListRow[]> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, ownerId },
      select: { id: true },
    });
    if (!project) throw new NotFoundException('project not found');
    const rows = (await this.prisma.projectHandoffApproval.findMany({
      where: {
        ownerId,
        OR: [{ fromProjectId: projectId }, { toProjectId: projectId }],
        ...(options.state ? { state: options.state } : {}),
      },
      // Unit L7: the two ends by NAME as well as by id. A queue of crossings that showed only ids
      // asks a person to approve work moving between two things they cannot read, and "which
      // project is 3CuIHiS" is not a question the page should send them somewhere else to answer.
      // The ids stay — they are what the decision is made against and what the public-id filter
      // renders — and the titles are added beside them. What the crossing is ABOUT is already on
      // the row: `title` is the plan's own title, bound into the digest the approval authorises.
      select: {
        ...HANDOFF_SELECT,
        translation: true,
        fromProject: {
          select: {
            title: true,
            status: true,
            coordinatorSessionId: true,
            coordinatorSession: { select: { deletedAt: true } },
          },
        },
        toProject: {
          select: {
            title: true,
            status: true,
            coordinatorSessionId: true,
            coordinatorSession: { select: { deletedAt: true } },
          },
        },
      },
      orderBy: { requestedAt: 'desc' },
      take: Math.min(Math.max(options.limit ?? 100, 1), 200),
    })) as unknown as Array<Omit<HandoffListRow,
      'subjectTask' | 'requestedBySession' | 'requestedCriterion' | 'withdrawnCriterion' | 'toProject'
      | 'fromProject'> & {
      fromProject: {
        title: string;
        status: string;
        coordinatorSessionId: string | null;
        coordinatorSession: { deletedAt: Date | null } | null;
      };
      toProject: {
        title: string;
        status: string;
        coordinatorSessionId: string | null;
        coordinatorSession: { deletedAt: Date | null } | null;
      } | null;
    }>;
    const target = await workTranslation(this.prisma, ownerId, { projectId }, options.readerId).catch((error: Error) => {
      this.log.warn(`queueing crossing translations failed: ${error.message}`);
      return null;
    });
    if (target) this.translateUntranslated(ownerId, rows, target.langs, target.inTeam);
    if (options.readerId !== ownerId) {
      for (const row of rows) row.translation = translationInto(row.translation, target?.langs.owner) as OwnerCardTranslation | undefined;
    }
    // A coordinator in Trash draws no card (the web skips a trashed conversation's cards), so the
    // row counts as having no conversation to be answered in.
    return this.withRequestDetail(ownerId, rows.map(({ fromProject, toProject, translation, ...row }) => ({
      ...row,
      ...(translation ? { translation } : {}),
      fromProject: {
        title: fromProject.title,
        status: fromProject.status,
        coordinatorSessionId: fromProject.coordinatorSession?.deletedAt
          ? null
          : fromProject.coordinatorSessionId,
      },
      toProject: toProject && {
        title: toProject.title,
        status: toProject.status,
        coordinatorSessionId: toProject.coordinatorSession?.deletedAt
          ? null
          : toProject.coordinatorSessionId,
      },
    })));
  }

  /** After a crossing is filed PENDING: queue its translation when the owner's translation is on. Never awaited and
   *  never a reason the filing fails. */
  translateFiled(ownerId: string, id: string): void {
    void this.prisma.projectHandoffApproval.findFirst({
      where: { id, ownerId }, select: { toProjectId: true, fromProjectId: true },
    })
      .then((row) => row && workTranslation(this.prisma, ownerId, { projectId: row.toProjectId ?? row.fromProjectId }))
      .then((target) => { if (target) this.queueTranslation(ownerId, id, target.langs, target.inTeam); })
      .catch((error: Error) => this.log.warn(`translating crossing ${id} failed to queue: ${error.message}`));
  }

  /**
   * Queue the translation of one crossing's title and reason into the owner's language
   * (sessions/card-translation.ts): stored in `translation` while it is still PENDING — a write the row's guard
   * allows, since neither the state nor any guarded column moves — and the conversation that draws its card
   * redrawn, as when it was filed. Returns at once: true when it queued one.
   */
  queueTranslation(ownerId: string, id: string, langs: TranslationLanguages, keepsEachLanguage = false): boolean {
    const where = { id, ownerId, state: 'PENDING' };
    return queueOwnerCardTranslation({
      keepsEachLanguage,
      key: `crossing:${id}`,
      read: async () => {
        const row = await this.prisma.projectHandoffApproval.findFirst({
          where,
          select: { title: true, reason: true, translation: true },
        });
        return row ? { source: row, fields: CROSSING_FIELDS, translation: row.translation } : null;
      },
      write: async (translation) => (await this.prisma.projectHandoffApproval.updateMany({
        where,
        data: { translation: translation as unknown as Prisma.InputJsonValue },
      })).count > 0,
      published: () => this.changeListener?.({ id, ownerId, filed: false }),
    }, langs);
  }

  /**
   * Decision 1A: a PENDING crossing with no translation in the owner's current language gets one queued as the
   * list is read; one already tried in this language, failed or not, is left.
   */
  private translateUntranslated(
    ownerId: string,
    rows: ReadonlyArray<{ id: string; state: string; translation?: unknown }>,
    langs: TranslationLanguages,
    inTeam: boolean,
  ): void {
    const pending = rows.filter((row) => row.state === 'PENDING');
    for (const row of pending) {
      if (!translatedInto(row.translation, langs)) this.queueTranslation(ownerId, row.id, langs, inTeam);
    }
  }

  /**
   * What a person answering a row has to be able to read without leaving the card: the task it is
   * about and the session that asked, by name, and for a move the two criteria it changes — the
   * target's it will count towards and the source's it stops serving.
   *
   * Read at list time rather than stored: the titles and words are display, and the card should
   * show the task as it is now. What the answer binds is on the row already (the subject, and the
   * requested criterion by id). Three bounded reads for the whole page, never one per row.
   */
  private async withRequestDetail(
    ownerId: string,
    rows: ReadonlyArray<Omit<HandoffListRow,
      'subjectTask' | 'requestedBySession' | 'requestedCriterion' | 'withdrawnCriterion'>>,
  ): Promise<HandoffListRow[]> {
    const ids = (values: Array<string | null>): string[] =>
      [...new Set(values.filter((value): value is string => !!value))];
    const subjectIds = ids(rows.map((row) => row.subjectTaskId));
    const sessionIds = ids(rows.map((row) => row.requestedBySessionId));
    const [subjects, sessions] = await Promise.all([
      subjectIds.length
        ? this.prisma.task.findMany({
            where: { id: { in: subjectIds }, ownerId },
            select: { id: true, title: true, criterionDefinitionId: true },
          })
        : Promise.resolve([]),
      sessionIds.length
        ? this.prisma.session.findMany({
            where: { id: { in: sessionIds }, ownerId },
            select: { id: true, title: true },
          })
        : Promise.resolve([]),
    ]);
    const criterionIds = ids([
      ...rows.map((row) => row.requestedCriterionDefinitionId),
      ...subjects.map((task) => task.criterionDefinitionId),
    ]);
    const criteria = criterionIds.length
      ? await this.prisma.projectAcceptanceCriterionDefinition.findMany({
          where: { id: { in: criterionIds }, project: { ownerId } },
          select: { id: true, projectId: true, text: true },
        })
      : [];
    // The position a criterion holds in its project's list, which is what a person calls it.
    // Counted over the list as it stands rather than read off the stored `ordinal`, so a gap left
    // by an edit can never make the card name a criterion that is not there.
    const criterionProjectIds = ids(criteria.map((criterion) => criterion.projectId));
    const siblings = criterionProjectIds.length
      ? await this.prisma.projectAcceptanceCriterionDefinition.findMany({
          where: { projectId: { in: criterionProjectIds }, project: { ownerId } },
          select: { id: true, projectId: true },
          orderBy: [{ projectId: 'asc' }, { ordinal: 'asc' }],
        })
      : [];
    const positionById = new Map<string, number>();
    const countByProject = new Map<string, number>();
    for (const sibling of siblings) {
      const position = (countByProject.get(sibling.projectId) ?? 0) + 1;
      countByProject.set(sibling.projectId, position);
      positionById.set(sibling.id, position);
    }
    const subjectById = new Map(subjects.map((task) => [task.id, task]));
    const sessionById = new Map(sessions.map((session) => [session.id, session]));
    const criterionById = new Map(criteria.map((criterion) => [criterion.id, criterion]));
    return rows.map((row) => {
      const subject = row.subjectTaskId ? subjectById.get(row.subjectTaskId) ?? null : null;
      const session = sessionById.get(row.requestedBySessionId) ?? null;
      const requested = row.requestedCriterionDefinitionId
        ? criterionById.get(row.requestedCriterionDefinitionId) ?? null
        : null;
      // Only the source's own criterion is the one a move takes back: once the task has gone, what
      // it declares belongs to the project it is in now, and that is nobody's to withdraw.
      const declared = row.kind === 'MOVE_TASK' && subject?.criterionDefinitionId
        ? criterionById.get(subject.criterionDefinitionId) ?? null
        : null;
      return {
        ...row,
        subjectTask: subject ? { id: subject.id, title: subject.title } : null,
        requestedBySession: session ? { id: session.id, title: session.title } : null,
        requestedCriterion: row.requestedCriterionDefinitionId
          ? {
              key: criterionKeyOf(row.requestedCriterionDefinitionId),
              text: requested?.text.trim() ?? null,
              ordinal: requested ? positionById.get(requested.id) ?? null : null,
            }
          : null,
        withdrawnCriterion: declared && declared.projectId === row.fromProjectId
          ? {
              key: criterionKeyOf(declared.id),
              text: declared.text.trim(),
              ordinal: positionById.get(declared.id) ?? null,
            }
          : null,
      };
    });
  }

  /**
   * The user's answer.
   *
   * Three properties, and each of them is a way this could go wrong:
   *
   *   - The transition is checked against `project-handoff.ts` first, so the refusal says WHICH
   *     move was illegal. A denied crossing has no legal move at all: §6 gives `ABANDONED` one exit
   *     and it is the user filing the work themselves under R1, not this row coming back to life
   *     wearing the requester and the moment of a question that was answered no.
   *   - Approving a live yes writes NOTHING. It is the same answer, so it is a stable read-back —
   *     the decider, the moment and the expiry stay byte-identical. Without this, "approve" twice
   *     would be a way to extend an authorization's deadline indefinitely without ever making a
   *     second decision, which is an expiry that can always be outrun.
   *   - The write is a compare-and-set on the state that was read, so two clicks produce one answer
   *     and one 409 rather than an answer that depends on timing.
   *
   * A yes to a MOVE_TASK is not written here. Confirming a move is the move (account owner,
   * 2026-10-06), so the answer, the task write and the spend are one transaction, and that
   * transaction is the `HandoffMoveApplier`'s: if the move can no longer be made, the yes is not
   * recorded either and the request stays as it was. A no to a move, and every answer about the
   * other two kinds, is the compare-and-set below, unchanged. `credential` is the door the person
   * answered through, recorded with the move.
   */
  async decide(
    ownerId: string,
    userId: string,
    id: string,
    decision: 'APPROVE' | 'DENY',
    now: Date,
    credential?: AuthCredential,
  ): Promise<HandoffAnswer> {
    const answer = await this.decideOnce(ownerId, userId, id, decision, now, credential);
    // The conversation that drew the card redraws its row: the question it was waiting on is gone.
    this.changeListener?.({ id: answer.row.id, ownerId, filed: false });
    return answer;
  }

  private async decideOnce(
    ownerId: string,
    userId: string,
    id: string,
    decision: 'APPROVE' | 'DENY',
    now: Date,
    credential?: AuthCredential,
  ): Promise<HandoffAnswer> {
    const { row } = await this.get(ownerId, id, now);
    await assertInCharge(this.prisma, ownerId, userId, { projectId: row.toProjectId ?? row.fromProjectId });
    const state = row.state as HandoffStoredState;
    const next = nextHandoffState(state, decision);
    if (!next) throw this.transitionRefusal(row, decision);
    if (row.kind === 'MOVE_TASK' && next === 'APPROVED') {
      if (!this.moveApplier) {
        // Fail closed: recording the yes without the move would leave exactly the approved-but-not-
        // moved row this path exists to stop producing.
        throw new ServiceUnavailableException(
          'this server cannot apply a move right now — nothing was written; try again',
        );
      }
      await this.moveApplier.applyMoveApproval(ownerId, userId, row.id, now, credential);
      await this.announceMove(ownerId, row);
      return this.get(ownerId, id, now);
    }
    if (next === state) return this.get(ownerId, id, now);
    const approved = next === 'APPROVED';
    const updated = await this.prisma.projectHandoffApproval.updateMany({
      where: { id: row.id, ownerId, state },
      data: {
        state: next,
        decidedBy: 'USER',
        decidedByUserId: userId,
        decidedAt: now,
        expiresAt: approved ? new Date(now.getTime() + HANDOFF_APPROVAL_TTL_MS) : null,
        updatedAt: now,
      },
    });
    if (!updated.count) {
      throw new ConflictException(
        `handoff approval ${uuidToBase62(row.id)} was answered by somebody else while you were `
        + 'deciding; re-read it before answering again',
      );
    }
    await this.announceMove(ownerId, row);
    return this.get(ownerId, id, now);
  }

  /**
   * The task moves a session draws, as batches (`TaskMoveBatch`): those it asked for, and those
   * into a project it coordinates. Every one still waiting, and the latest answered ones (up to
   * `answeredLimit` moves), so a card answered elsewhere can be drawn as answered here too.
   */
  async listMovesForSession(
    ownerId: string,
    sessionId: string,
    answeredLimit = 100,
  ): Promise<TaskMoveBatch[]> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('session not found');
    const coordinated = new Set((await this.prisma.project.findMany({
      where: { ownerId, coordinatorSessionId: sessionId },
      select: { id: true },
    })).map((project) => project.id));
    const where: Prisma.ProjectHandoffApprovalWhereInput = {
      ownerId,
      kind: 'MOVE_TASK',
      OR: [
        { requestedBySessionId: sessionId },
        ...(coordinated.size ? [{ toProjectId: { in: [...coordinated] } }] : []),
        // A move out of every project has no target: its source's coordinator answers it.
        ...(coordinated.size ? [{ toProjectId: null, fromProjectId: { in: [...coordinated] } }] : []),
      ],
    };
    const select = {
      ...HANDOFF_SELECT,
      fromProject: { select: { title: true, status: true } },
      toProject: { select: { title: true, status: true } },
    };
    type Listed = Omit<HandoffListRow,
      'subjectTask' | 'requestedBySession' | 'requestedCriterion' | 'withdrawnCriterion'>;
    const [pending, answered] = await Promise.all([
      this.prisma.projectHandoffApproval.findMany({
        where: { ...where, state: 'PENDING' },
        select,
        orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      }) as unknown as Promise<Listed[]>,
      this.prisma.projectHandoffApproval.findMany({
        where: { ...where, state: { not: 'PENDING' } },
        select,
        orderBy: [{ decidedAt: 'desc' }, { requestedAt: 'asc' }, { id: 'asc' }],
        take: Math.min(Math.max(answeredLimit, 0), 200),
      }) as unknown as Promise<Listed[]>,
    ]);
    const rows = await this.withRequestDetail(ownerId, [...pending, ...answered]);

    const batches = new Map<string, TaskMoveBatch>();
    for (const row of rows) {
      const answer = row.state === 'PENDING' ? 'PENDING' : `${row.state}|${row.decidedAt?.toISOString() ?? ''}`;
      const key = `${row.requestedBySessionId}|${row.fromProjectId}|${row.toProjectId}|${answer}`;
      let batch = batches.get(key);
      if (!batch) {
        batch = {
          batchKey: createHash('sha256').update(key).digest('hex').slice(0, 32),
          requestedBySessionId: row.requestedBySessionId,
          fromProjectId: row.fromProjectId,
          toProjectId: row.toProjectId,
          state: row.state,
          since: row.requestedAt,
          decidedAt: row.state === 'PENDING' ? null : row.decidedAt,
          drawnAs: [
            ...(row.requestedBySessionId === sessionId ? ['REQUESTER' as const] : []),
            ...(coordinated.has(row.toProjectId ?? row.fromProjectId) ? ['TARGET_COORDINATOR' as const] : []),
          ],
          moves: [],
        };
        batches.set(key, batch);
      }
      batch.moves.push(row);
    }
    for (const batch of batches.values()) {
      batch.moves.sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id));
      batch.since = batch.moves[0].requestedAt;
    }
    return [...batches.values()];
  }

  /**
   * The rows of a batch answer, locked (rank 60) in id order in one statement inside the caller's
   * transaction, and read again under that lock — each checked against itself, as every row this
   * service treats as authority is.
   */
  async lockMovesForBatch(
    tx: Prisma.TransactionClient,
    ownerId: string,
    ids: readonly string[],
  ): Promise<HandoffRow[]> {
    const ordered = orderedIds(ids);
    await tx.$queryRaw`
      SELECT "id" FROM "project_handoff_approval"
       WHERE "id" = ANY(${ordered}::uuid[]) AND "owner_id" = ${ownerId}::uuid
       ORDER BY "id"
       FOR UPDATE`;
    const rows = (await tx.projectHandoffApproval.findMany({
      where: { id: { in: ordered }, ownerId },
      select: HANDOFF_SELECT,
    })) as HandoffRow[];
    if (rows.length !== ordered.length) throw new NotFoundException('handoff approval not found');
    for (const row of rows) this.assertSelfConsistent(row);
    return rows;
  }

  /**
   * Every answer of a batch against the row it names, under the lock. One whose crossing key is not
   * the row's, or whose row is no longer PENDING, refuses the whole batch with nothing written, and
   * the refusal names each one: `APPROVAL_TARGET_MISMATCH` (the single answer's code for a key that
   * names another crossing) when any key disagrees, `HANDOFF_ALREADY_ANSWERED` otherwise.
   */
  assertBatchStillAsked(rows: readonly HandoffRow[], answers: readonly TaskMoveAnswer[]): void {
    const byId = new Map(rows.map((row) => [row.id, row]));
    const conflicts: Array<{
      handoffId: string;
      reason: 'KEY_MISMATCH' | 'ALREADY_ANSWERED';
      state: string;
      crossingKey: string;
    }> = [];
    for (const answer of answers) {
      const row = byId.get(answer.handoffId);
      if (!row) throw new NotFoundException('handoff approval not found');
      if (row.crossingKey !== answer.crossingKey) {
        conflicts.push({ handoffId: row.id, reason: 'KEY_MISMATCH', state: row.state, crossingKey: row.crossingKey });
      } else if (row.state !== 'PENDING') {
        conflicts.push({ handoffId: row.id, reason: 'ALREADY_ANSWERED', state: row.state, crossingKey: row.crossingKey });
      }
    }
    if (!conflicts.length) return;
    const mismatched = conflicts.some((conflict) => conflict.reason === 'KEY_MISMATCH');
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      code: mismatched ? 'APPROVAL_TARGET_MISMATCH' : 'HANDOFF_ALREADY_ANSWERED',
      message:
        `${conflicts.length} of the ${answers.length} moves in this answer cannot take it — `
        + conflicts.map((conflict) => `${uuidToBase62(conflict.handoffId)} `
          + (conflict.reason === 'KEY_MISMATCH' ? 'names a different crossing' : `is ${conflict.state}`))
          .join(', ')
        + '. Nothing was written; re-read the moves and answer what they say now',
      owner: 'USER',
      requiredAction: 'AWAIT_HANDOFF_APPROVAL',
      handoffIds: conflicts.map((conflict) => conflict.handoffId),
      conflicts,
    });
  }

  /**
   * The person's answer to a whole batch of task moves, from the card one session draws.
   *
   * The client sends every move of the batch with the crossing key it read. All of them must be
   * task moves drawn on `sessionId` (asked by it, or into a project it coordinates) and one batch
   * (one asker, one source, one target). Then, in ONE transaction, every row is locked and checked
   * (`assertBatchStillAsked`): if any key disagrees or any row is no longer PENDING, nothing is
   * written. A yes applies each move exactly as a single yes does (`HandoffMoveApplier
   * .applyMoveApprovals`), and any move it refuses refuses the batch; a no writes DENIED on every row
   * by the same compare-and-set `decide` uses. Returns the batch's rows as they stand now.
   */
  async decideBatch(
    ownerId: string,
    userId: string,
    sessionId: string,
    decision: 'APPROVE' | 'DENY',
    answers: readonly TaskMoveAnswer[],
    now: Date,
    credential?: AuthCredential,
  ): Promise<HandoffListRow[]> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId },
      select: { sessionKind: true },
    });
    if (!session) throw new NotFoundException('session not found');
    // A move card is drawn in a conversation, never in the platform's landing container (§2.9 LS6).
    assertEngineSession(session);
    const ids = answers.map((answer) => answer.handoffId);
    if (ids.length === 0) throw new BadRequestException('a batch answer names at least one move');
    if (new Set(ids).size !== ids.length) {
      throw new BadRequestException('a batch answer names each move once');
    }
    const rows = await this.prisma.projectHandoffApproval.findMany({
      where: { id: { in: ids }, ownerId },
      select: {
        id: true,
        kind: true,
        requestedBySessionId: true,
        fromProjectId: true,
        toProjectId: true,
        toProject: { select: { coordinatorSessionId: true } },
        fromProject: { select: { coordinatorSessionId: true } },
      },
    });
    if (rows.length !== ids.length) throw new NotFoundException('handoff approval not found');
    const [first] = rows;
    for (const row of rows) {
      if (row.kind !== 'MOVE_TASK') {
        throw new BadRequestException(`handoff approval ${uuidToBase62(row.id)} is not a task move`);
      }
      // The coordinator that draws the card: the target's, or for a move out of every project the
      // source's (`crossingCardSessionId`).
      const card = row.toProjectId ? row.toProject?.coordinatorSessionId : row.fromProject.coordinatorSessionId;
      if (row.requestedBySessionId !== sessionId && card !== sessionId) {
        throw new BadRequestException(
          `the move ${uuidToBase62(row.id)} is not drawn in this session — it neither asked for it `
          + 'nor coordinates the project that answers it',
        );
      }
      if (
        row.requestedBySessionId !== first.requestedBySessionId
        || row.fromProjectId !== first.fromProjectId
        || row.toProjectId !== first.toProjectId
      ) {
        throw new BadRequestException(
          'a batch is the moves one session asked for out of one project into another, and these '
          + 'are not one batch — answer each batch on its own',
        );
      }
    }
    await assertInCharge(this.prisma, ownerId, userId, { projectId: first.toProjectId ?? first.fromProjectId });
    if (decision === 'APPROVE') {
      if (!this.moveApplier) {
        throw new ServiceUnavailableException(
          'this server cannot apply a move right now — nothing was written; try again',
        );
      }
      await this.moveApplier.applyMoveApprovals(ownerId, userId, answers, now, credential);
    } else {
      await withTransactionRetry(this.prisma, async (tx) => {
        const locked = await this.lockMovesForBatch(tx, ownerId, ids);
        this.assertBatchStillAsked(locked, answers);
        const denied = await tx.projectHandoffApproval.updateMany({
          where: { id: { in: ids }, ownerId, state: 'PENDING' },
          data: {
            state: 'DENIED',
            decidedBy: 'USER',
            decidedByUserId: userId,
            decidedAt: now,
            expiresAt: null,
            updatedAt: now,
          },
        });
        if (denied.count !== ids.length) {
          throw new Error(`a batch of ${ids.length} moves changed under the lock this answer holds`);
        }
      }, loggedRetry(this.log, 'projectHandoff.decideBatch'));
    }
    await this.announceMove(ownerId, first);
    const answered = (await this.prisma.projectHandoffApproval.findMany({
      where: { id: { in: ids }, ownerId },
      select: {
        ...HANDOFF_SELECT,
        fromProject: { select: { title: true, status: true } },
        toProject: { select: { title: true, status: true } },
      },
      orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
    })) as unknown as Array<Omit<HandoffListRow,
      'subjectTask' | 'requestedBySession' | 'requestedCriterion' | 'withdrawnCriterion'>>;
    return this.withRequestDetail(ownerId, answered);
  }

  /** The 409 for an answer §6 has no edge for — `decide`'s, and a confirmation's under its lock. */
  private transitionRefusal(row: HandoffRow, decision: 'APPROVE' | 'DENY'): ConflictException {
    return new ConflictException(
      `handoff approval ${uuidToBase62(row.id)} is ${row.state} and cannot be ${decision}D; `
      + (row.state === 'DENIED'
        ? 'a refused crossing stays refused — file the work yourself if you have changed your mind'
        : 'a spent approval authorised one crossing and is finished'),
    );
  }

  /**
   * The MOVE_TASK request a confirmation is answering, locked (rank 60) inside the confirmation's
   * transaction and checked again there: against itself, and against the answer it can still take.
   *
   * PENDING is the request as asked. APPROVED is a yes an earlier build recorded without moving
   * anything, and confirming it again applies it — unless it has expired, which is R13's answer
   * here too (`APPROVAL_EXPIRED`), with nothing written. Anything else was answered while this
   * one was on its way, and is refused exactly as `decide` refuses it.
   */
  async lockMoveForConfirmation(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    now: Date,
  ): Promise<HandoffRow> {
    const [locked] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "project_handoff_approval"
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
       FOR UPDATE`;
    const row = locked
      ? ((await tx.projectHandoffApproval.findFirst({
          where: { id, ownerId },
          select: HANDOFF_SELECT,
        })) as HandoffRow | null)
      : null;
    if (!row) throw new NotFoundException('handoff approval not found');
    this.assertSelfConsistent(row);
    if (row.kind !== 'MOVE_TASK' || !row.subjectTaskId) {
      throw new Error(`handoff approval ${row.id} is a ${row.kind}, not a move`);
    }
    if (row.state !== 'PENDING' && row.state !== 'APPROVED') {
      throw this.transitionRefusal(row, 'APPROVE');
    }
    if (this.answerOf(row, now).approval.state === 'EXPIRED') {
      throw new ConflictException({
        code: 'APPROVAL_EXPIRED',
        requiredAction: 'AWAIT_HANDOFF_APPROVAL',
        handoffId: row.id,
        handoffState: row.state,
        taskId: row.subjectTaskId,
        message:
          `the yes recorded on handoff approval ${uuidToBase62(row.id)} expired before it was `
          + 'applied, and an expired answer moves nothing — nothing was written. The task can be '
          + 'asked for again, or moved by you directly.',
      });
    }
    return row;
  }

  /**
   * The person's yes, written inside the transaction that applies it, and the authority `spend`
   * then spends — the row's own tuple, every column of which it has just been checked to reproduce.
   *
   * The same answer `decide` writes for the other kinds, by the same compare-and-set on the state it
   * was read in, pinned on the whole crossing like `spend`: a row that changed underneath updates
   * nothing and the transaction ends here. A yes already on the row is not given a second time —
   * its decider, moment and expiry are what the spend keeps (0155).
   */
  async approveMoveForConfirmation(
    tx: Prisma.TransactionClient,
    row: HandoffRow,
    userId: string,
    now: Date,
  ): Promise<HandoffAuthority> {
    const authority: HandoffAuthority = {
      ownerId: row.ownerId,
      fromProjectId: row.fromProjectId,
      toProjectId: row.toProjectId,
      kind: row.kind as HandoffKind,
      subjectTaskId: row.subjectTaskId,
      payloadDigest: row.payloadDigest,
      crossingKey: row.crossingKey,
      requestedBySessionId: row.requestedBySessionId,
    };
    if (row.state !== 'PENDING') return authority;
    const approved = await tx.$executeRaw(Prisma.sql`
      UPDATE "project_handoff_approval"
         SET "state" = 'APPROVED',
             "decided_by" = 'USER',
             "decided_by_user_id" = ${userId}::uuid,
             "decided_at" = ${now},
             "expires_at" = ${new Date(now.getTime() + HANDOFF_APPROVAL_TTL_MS)},
             "updated_at" = ${now}
       WHERE "id" = ${row.id}::uuid
         AND "owner_id" = ${authority.ownerId}::uuid
         AND "from_project_id" = ${authority.fromProjectId}::uuid
         AND "to_project_id" IS NOT DISTINCT FROM ${authority.toProjectId}::uuid
         AND "kind" = ${authority.kind}
         AND "subject_task_id" IS NOT DISTINCT FROM ${authority.subjectTaskId}::uuid
         AND "payload_digest" = ${authority.payloadDigest}
         AND "crossing_key" = ${authority.crossingKey}
         AND "requested_by_session_id" = ${authority.requestedBySessionId}::uuid
         AND "state" = 'PENDING'
    `);
    if (approved !== 1) {
      throw new ConflictException(
        `handoff approval ${uuidToBase62(row.id)} was answered by somebody else while you were `
        + 'deciding; re-read it before answering again',
      );
    }
    return authority;
  }

  /**
   * Spend the yes, inside the caller's transaction — the `APPLY` half of §6.
   *
   * One statement, and every condition that makes this row authority is IN it: the owner, both
   * ends, the kind, the subject, the payload, the crossing, the session that asked, the state, the
   * unspent-ness and the expiry. Anything less would be a spend authorised by a lookup.
   *
   * `expiresAt` is re-checked here and not only at admission: a transaction can be open for a long
   * time, and a yes that expired while it was running has expired.
   *
   * WHEN THE COMPARE-AND-SET FINDS NOTHING
   * --------------------------------------
   * Two very different things look identical from here — a second application, and this same
   * application arriving twice because the first response was lost — so the row is re-read and they
   * are told apart by the one fact that distinguishes them: WHICH task the yes was spent on. Spent
   * on the task this call is writing, it is this call, already done; anything else is a second
   * crossing wearing the first one's approval, and it is refused with nothing written. The re-read
   * is verified against the full authority tuple like every other read here, so a row that arrived
   * from somewhere this code did not write it cannot answer "already done".
   */
  async spend(
    tx: Prisma.TransactionClient,
    authority: HandoffAuthority,
    handoffId: string,
    taskId: string,
    now: Date,
  ): Promise<void> {
    await this.assertStandingAtEffect(tx, authority, handoffId);
    const spent = await tx.$executeRaw(Prisma.sql`
      UPDATE "project_handoff_approval"
         SET "state" = 'APPLIED',
             "applied_task_id" = ${taskId}::uuid,
             "applied_at" = ${now},
             "updated_at" = ${now}
       WHERE "id" = ${handoffId}::uuid
         AND "owner_id" = ${authority.ownerId}::uuid
         AND "from_project_id" = ${authority.fromProjectId}::uuid
         AND "to_project_id" IS NOT DISTINCT FROM ${authority.toProjectId}::uuid
         AND "kind" = ${authority.kind}
         AND "subject_task_id" IS NOT DISTINCT FROM ${authority.subjectTaskId}::uuid
         AND "payload_digest" = ${authority.payloadDigest}
         AND "crossing_key" = ${authority.crossingKey}
         AND "requested_by_session_id" = ${authority.requestedBySessionId}::uuid
         AND "state" = 'APPROVED'
         AND "applied_task_id" IS NULL
         AND "expires_at" > ${now}
    `);
    if (spent === 1) return;
    const row = (await tx.projectHandoffApproval.findFirst({
      where: { id: handoffId, ownerId: authority.ownerId },
      select: HANDOFF_SELECT,
    })) as HandoffRow | null;
    if (row && row.state === 'APPLIED' && row.appliedTaskId === taskId) {
      // The same spend, seen twice: a redelivered turn, a retried transaction, a lost response.
      // Verified before it is believed — an APPLIED row pointing at this task but describing
      // another crossing is not this call's earlier attempt.
      this.assertAuthority(row, authority);
      return;
    }
    throw new ConflictException(
      `handoff approval ${uuidToBase62(handoffId)} is no longer a live, unspent yes for this exact `
      + 'crossing — nothing was written; re-read it and ask again',
    );
  }

  /**
   * A yes the POLICY gave, refused at the moment it is spent.
   *
   * A user's yes is a decision about a crossing and stands until it expires or they take it back.
   * An automatic one was not a decision at all — it was the owner's standing instruction that these
   * two projects may hand work to each other unattended — and there is nothing left to re-derive:
   * `decideHandoffAcceptance` is the one place that says who may accept, and it answers `USER` at
   * every pair of projects. So this refusal is what such a row meets instead of the spend, and the
   * only rows that can still carry `POLICY` are ones an older build wrote.
   *
   * Read under the caller's own rank-40 locks — both ends are in the project set its fence takes —
   * so what is read here cannot change before the write it authorises.
   */
  private async assertStandingAtEffect(
    tx: Prisma.TransactionClient,
    authority: HandoffAuthority,
    handoffId: string,
  ): Promise<void> {
    const row = (await tx.projectHandoffApproval.findFirst({
      where: { id: handoffId, ownerId: authority.ownerId },
      select: HANDOFF_SELECT,
    })) as HandoffRow | null;
    // A missing or foreign row is the compare-and-set's answer to give, not this one's: it says
    // "nothing was written" with the shape of the disagreement, and saying it twice differently is
    // how two callers end up with two ideas of what went wrong.
    if (!row || row.decidedBy !== 'POLICY') return;
    this.assertAuthority(row, authority);
    const ends = await tx.project.findMany({
      where: {
        id: { in: orderedIds([authority.fromProjectId, authority.toProjectId]) },
        ownerId: authority.ownerId,
      },
      select: { id: true, status: true },
    });
    const from = ends.find((end) => end.id === authority.fromProjectId);
    const to = ends.find((end) => end.id === authority.toProjectId);
    // Asked the way the declaration asks it, rather than assumed: an automatic yes was a fact about
    // the world RIGHT NOW, and the world no longer has a state that produces one.
    const stillAutomatic = !!from && !!to && decideHandoffAcceptance(
      { status: from.status as 'OPEN' | 'DONE' | 'CANCELLED' },
      { status: to.status as 'OPEN' | 'DONE' | 'CANCELLED' },
    ).acceptedBy === 'POLICY';
    if (!stillAutomatic) {
      throw new ConflictException({
        code: 'CROSS_PROJECT_APPROVAL_REQUIRED',
        message:
          'this crossing was accepted automatically because both projects were on AUTO and open, '
          + 'which no project is any more — nothing was written; ask a person for this one',
        requiredAction: 'AWAIT_HANDOFF_APPROVAL',
      });
    }
  }

  /**
   * Several crossings spent by one transaction, in one order.
   *
   * Sorted by id, exactly as every multi-row acquisition in this codebase is (§8.6 LO2): a batch
   * that files three tasks each waiting on a different project takes three of these rows, and two
   * such batches naming the same approvals in opposite item orders would otherwise be able to
   * deadlock on them. Item order is the caller's; id order is everybody's.
   */
  async spendAll(
    tx: Prisma.TransactionClient,
    spends: ReadonlyArray<{ authority: HandoffAuthority; handoffId: string; taskId: string }>,
    now: Date,
  ): Promise<void> {
    const ordered = [...spends].sort((a, b) => (a.handoffId < b.handoffId ? -1 : a.handoffId > b.handoffId ? 1 : 0));
    for (const spend of ordered) {
      await this.spend(tx, spend.authority, spend.handoffId, spend.taskId, now);
    }
  }
}
