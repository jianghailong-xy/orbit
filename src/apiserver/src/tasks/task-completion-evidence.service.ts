import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PushService } from '../push/push.service';
import { answerersOf } from '../push/work-recipient';
import { CreatorType, Prisma, TaskStatus } from '@prisma/client';
import { RunEventType, type EvidenceTranslation } from '@orbit/shared';
import { assertInCharge } from '../auth/work-decisions';
import { settleCitedFileExpiry } from '../files/file-retention';
import { FilesService, type EvidenceFileList } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { RealtimeService } from '../realtime/realtime.service';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import {
  ImportLegacyTaskCommentEvidenceDto,
  TaskCompletionEvidenceDto,
  TaskEvidenceDecisionDto,
  TaskLegacyEvidenceImportDto,
} from './dto';
import {
  EVIDENCE_DECISIONS,
  EvidenceDecisionValue,
  assertConfirmGapsFollowedUp,
  assertCriterionUnmoved,
  assertGapFollowUpsValid,
  assertCurrentEvidenceRevision,
  assertDecidingSessionInTaskProject,
  assertDecisionMayReachRuns,
  assertIndependentDecidingSession,
  assertRunMayDecide,
  decisionNote,
} from './task-evidence-decision';
import {
  deriveTaskCompletionStatus,
  type TaskCompletionCriterionValue,
} from './task-completion-criterion';
import { readPendingEvidenceJudgments } from './pending-evidence-judgments';
import { EVIDENCE_FIELDS, queueOwnerCardTranslation, translatedInto, translationInto } from '../sessions/card-translation';
import { translationLanguages, type TranslationLanguages } from '../sessions/turn-translation';
import { ownerWordsForAgent } from '../sessions/reply-translation';
import {
  RESTART_TASK_ACTION,
  unansweredUndecidableRevision,
  undecidableAddressees,
} from './undecidable-evidence';
import {
  EvidenceCitation,
  EvidenceCriterionMatch,
  bindCitedFiles,
  citedFileIds,
  describeEvidenceCitations,
  evidenceCriterionMatch,
  parseEvidenceEnvelope,
  resolveEvidenceCitations,
  statesAStandard,
  storedEvidenceEnvelope,
  taskStandard,
} from './task-evidence-envelope';
import { TasksService } from './tasks.service';
import { EvidenceReviewService } from './evidence-review.service';
import { ownerDecidesInTheRun, ownerEvidenceCard } from './evidence-review';
import { ownerConfirmationPrincipalRefusal, type OwnerConfirmationPrincipal } from './task-owner-confirmation';
import { CompletionInputRouter } from '../projects/completion-input-router.service';
import {
  resolveUndecidedEvidenceOnDecision,
  resolveUndecidedEvidenceOnRevision,
} from '../projects/evidence-undecided';
import { completionEvidenceRevisedFact } from '../projects/completion-input';
import { refreshProjectDone } from '../projects/project-done-request';
import { deliveredIdentityAtDone, enqueueForDoneTask } from '../projects/project-integration-job';
import { SessionsService } from '../sessions/sessions.service';
import { readerOf, viewerFrom, type WorkReader } from '../auth/work-visibility';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type JsonObject = Record<string, unknown>;

export interface CompletionEvidenceActor {
  type: CreatorType;
  id: string;
}

export interface SubmitCompletionEvidence {
  sourceSessionId: string;
  evidence: JsonObject;
  idempotencyKey?: string;
}

export interface DecideCompletionEvidence {
  /** The run making the call. It is checked against this task's work, never trusted as authority. */
  decidingSessionId: string;
  /** Which version is being answered, as the decimal string `revision` is returned in. */
  evidenceRevision: string;
  decision: EvidenceDecisionValue;
  note?: string;
  /** The account owner's press only: deliver a SEND_BACK's note untranslated, the "Send as written" of a note
   *  refused 422 TRANSLATION_FAILED. */
  sendAsWritten?: boolean;
  /** The account owner's press only: CONFIRM knowing a clause of the standard stays unproven and no
   *  follow-up task will prove it. Ignored from anybody else. */
  acceptUnproven?: boolean;
}

export interface CompletionCriterionSnapshotInput {
  title: string;
  projectId: string | null;
  status: TaskStatus;
  completionCriterion: TaskCompletionCriterionValue;
  acceptanceCriteria: string | null;
  acceptanceCommand: string | null;
  acceptanceExpectedExitCode: number | null;
  completionPolicy: string;
  verifiesTaskId: string | null;
}

interface LockedCriterionTask extends CompletionCriterionSnapshotInput {}

/** What `submit` reads off the locked Task: the snapshot it digests, and the criterion declaration
 * that says which standard the receipt's `criterionMatch` compares the quote against. */
interface LockedSubmissionTask extends LockedCriterionTask {
  criterionDefinitionId: string | null;
  criterionRevision: number | null;
}

/**
 * What `decide` has to read off the locked Task: the project it quotes, its own criterion, the
 * project criterion it declares, and the acceptance criteria it states for itself.
 *
 * The last two are here because check 2 holds the evidence against a LIVE stated standard, and a
 * task that declares no project criterion has one of those all the same: its own
 * `acceptanceCriteria`. Selecting them here rather than reading them inside the check keeps that
 * read under the Task mutex this transaction already holds.
 */
interface LockedDecisionTask {
  projectId: string | null;
  status: TaskStatus;
  completionCriterion: TaskCompletionCriterionValue;
  criterionDefinitionId: string | null;
  criterionRevision: number | null;
  acceptanceCriteria: string | null;
}

interface BackfillCandidate extends LockedCriterionTask {
  id: string;
  evidenceId: string;
}

/** Normalize only representations JSON treats as the same fact; array order and whitespace stay evidence. */
export function normalizeCompletionEvidence(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/\r\n?/g, '\n').normalize('NFC');
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new BadRequestException('evidence must contain finite JSON numbers');
    return Object.is(value, -0) ? 0 : value;
  }
  if (value === null || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(normalizeCompletionEvidence);
  if (typeof value === 'object') {
    const input = value as JsonObject;
    const output: JsonObject = {};
    for (const key of Object.keys(input).sort()) {
      if (input[key] === undefined) throw new BadRequestException('evidence must be JSON');
      output[key] = normalizeCompletionEvidence(input[key]);
    }
    return output;
  }
  throw new BadRequestException('evidence must be JSON');
}

/** JSON.stringify does not sort object keys, so the digest uses its own canonical encoder. */
export function canonicalCompletionJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalCompletionJson).join(',')}]`;
  const object = value as JsonObject;
  return `{${Object.keys(object).sort().map((key) => (
    `${JSON.stringify(key)}:${canonicalCompletionJson(object[key])}`
  )).join(',')}}`;
}

export function completionDigest(value: unknown): string {
  return createHash('sha256').update(canonicalCompletionJson(value)).digest('hex');
}

export function completionCriterionSnapshot(task: CompletionCriterionSnapshotInput): JsonObject {
  return normalizeCompletionEvidence({
    schemaVersion: 1,
    completionCriterion: task.completionCriterion,
    acceptanceCriteria: task.acceptanceCriteria,
    executableAcceptance: task.acceptanceCommand === null
      ? null
      : {
          command: task.acceptanceCommand,
          expectedExitCode: task.acceptanceExpectedExitCode,
        },
    completionPolicy: task.completionPolicy,
    verifiesTaskId: task.verifiesTaskId,
  }) as JsonObject;
}

const evidenceInclude = {
  idempotencyKeys: {
    orderBy: { idempotencyKey: 'asc' as const },
    select: { idempotencyKey: true },
  },
  legacyImport: true,
  // One per revision by `task_evidence_decision_evidence_key`, with the SEND_BACK note on it: the
  // reason a revision was sent back is every session's to read, not only the deciding session's.
  decisions: {
    take: 1,
    select: { decision: true, note: true, decidedAt: true, decidedByType: true, decidedById: true },
  },
} satisfies Prisma.TaskCompletionEvidenceInclude;

type EvidenceRow = Prisma.TaskCompletionEvidenceGetPayload<{ include: typeof evidenceInclude }>;

/** A failed landing of this task is in its work session's hands (§12.4, W5): offered and not handed back. */
async function landingFixInProgress(tx: Prisma.TransactionClient, taskId: string): Promise<boolean> {
  const held = await tx.projectOpenItem.count({
    where: { taskId, state: 'OPEN', workSessionOfferedAt: { not: null }, workSessionReturnedAt: null },
  });
  return held > 0;
}

function legacyImportResponse(row: EvidenceRow['legacyImport']): TaskLegacyEvidenceImportDto | null {
  if (!row) return null;
  return {
    id: row.id,
    sourceCommentId: row.sourceCommentId,
    sourceSessionId: row.sourceSessionId,
    sourceAuthorType: row.sourceAuthorType,
    sourceAuthorId: row.sourceAuthorId,
    sourceCreatedAt: row.sourceCreatedAt,
    sourceDigest: row.sourceDigest,
    structuredEvidenceDigest: row.structuredEvidenceDigest,
    importedById: row.importedById,
    importedAt: row.importedAt,
    idempotencyKey: row.idempotencyKey,
    reviewNote: row.reviewNote,
    devicePolicy: row.devicePolicy,
  };
}

interface EvidenceReceipt {
  citations: EvidenceCitation[];
  criterionMatch: EvidenceCriterionMatch | null;
}

function response(row: EvidenceRow, receipt?: EvidenceReceipt): TaskCompletionEvidenceDto {
  return {
    id: row.id,
    taskId: row.taskId,
    actorType: row.actorType,
    actorId: row.actorId,
    submittedAt: row.submittedAt,
    sourceSessionId: row.sourceSessionId,
    sourceAttemptId: row.sourceAttemptId,
    criterionRevision: row.criterionRevision,
    criterion: row.criterion as JsonObject,
    evidence: row.evidence as JsonObject,
    evidenceDigest: row.evidenceDigest,
    revision: row.revision.toString(),
    idempotencyKeys: row.idempotencyKeys.map(({ idempotencyKey }) => idempotencyKey),
    legacyImport: legacyImportResponse(row.legacyImport),
    decision: row.decisions[0] ?? null,
    citations: receipt?.citations ?? null,
    criterionMatch: receipt?.criterionMatch ?? null,
  };
}

const decisionInclude = {
  evidence: { select: { revision: true } },
} satisfies Prisma.TaskEvidenceDecisionInclude;

type DecisionRow = Prisma.TaskEvidenceDecisionGetPayload<{ include: typeof decisionInclude }>;

function decisionResponse(row: DecisionRow): TaskEvidenceDecisionDto {
  return {
    id: row.id,
    taskId: row.taskId,
    evidenceId: row.evidenceId,
    evidenceRevision: row.evidence.revision.toString(),
    criterionRevision: row.criterionRevision,
    evidenceDigest: row.evidenceDigest,
    decision: row.decision,
    note: row.note,
    decidedAt: row.decidedAt,
    decidedByType: row.decidedByType,
    decidedById: row.decidedById,
    decidingSessionId: row.decidingSessionId,
  };
}

/**
 * N10's append-only completion-evidence ledger.
 *
 * The delivery machinery removed on 2026-09-02 is not back: no judgment request, no inbox item,
 * no device outbox, no worker. What came back is the ANSWER — `decide` records one independent
 * session's CONFIRM or SEND_BACK as one row, and a CONFIRM of the current revision is the fact the
 * shared evaluator projects onto DONE. Submitting is still only a claim: `submit` derives no
 * task status, reads no Task status to decide whether to accept one, and the rows it appends stay
 * immutable. After their commits both re-project the status of the task's project, because a
 * revision and its decision are inputs to it (`reprojectProjectStatus`).
 */
/** A Restart press on a row that no longer offers it. */
export const EVIDENCE_RESTART_NOT_OFFERED_CODE = 'EVIDENCE_RESTART_NOT_OFFERED';

@Injectable()
export class TaskCompletionEvidenceService {
  private readonly logger = new Logger(TaskCompletionEvidenceService.name);
  private readonly files: FilesService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly tasks?: TasksService,
    @Optional() private readonly completionInputs?: CompletionInputRouter,
    @Optional() private readonly realtime?: RealtimeService,
    @Optional() private readonly evidenceReviews?: EvidenceReviewService,
    @Optional() files?: FilesService,
    /** Where the coordinator is told when this edge reopens an owner's DONE. Last and optional for
     *  the reason the router above is: the fixtures that build this service by hand are about the
     *  ledger. The module provides it. */
    @Optional() private readonly sessions?: SessionsService,
    @Optional() private readonly push?: PushService,
  ) {
    this.files = files ?? new FilesService(prisma);
  }

  async submit(ownerId: string, taskId: string, actor: CompletionEvidenceActor, input: SubmitCompletionEvidence) {
    if (!UUID_RE.test(actor.id) || !Object.values(CreatorType).includes(actor.type)) {
      throw new BadRequestException('evidence actor is invalid');
    }
    if (!UUID_RE.test(input.sourceSessionId)) throw new BadRequestException('sourceSessionId is invalid');
    if (!input.evidence || typeof input.evidence !== 'object' || Array.isArray(input.evidence)) {
      throw new BadRequestException('evidence must be a JSON object');
    }

    const normalizedEvidence = normalizeCompletionEvidence(input.evidence) as JsonObject;
    // Layer 1, outside the transaction: a shape refusal reads no row, so it need not hold the
    // Task mutex to be decided. Parsed from the NORMALIZED object because that is what gets
    // stored and digested, so the command layer 3 compares is the one a later reader will find.
    const envelope = parseEvidenceEnvelope(normalizedEvidence);
    const idempotencyKey = input.idempotencyKey?.trim().normalize('NFC');
    if (input.idempotencyKey !== undefined && (!idempotencyKey || idempotencyKey.length > 200)) {
      throw new BadRequestException('idempotencyKey must contain 1 to 200 characters');
    }
    // Out here because it may read the file store, and nothing else of this task should wait on a bucket.
    const fileIds = citedFileIds(envelope.checks);
    const images = await this.files.prepareCitedFiles(ownerId, fileIds);

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      // One Task mutex serialises revision allocation, stable-fact dedupe and retry-key binding.
      const [task] = await tx.$queryRaw<LockedSubmissionTask[]>(Prisma.sql`
        SELECT "title", "project_id" AS "projectId", "status",
               "completion_criterion"::text AS "completionCriterion",
               "acceptance_criteria" AS "acceptanceCriteria",
               "acceptance_command" AS "acceptanceCommand",
               "acceptance_expected_exit_code" AS "acceptanceExpectedExitCode",
               "completion_policy"::text AS "completionPolicy",
               "verifies_task_id" AS "verifiesTaskId",
               "criterion_definition_id" AS "criterionDefinitionId",
               "criterion_revision" AS "criterionRevision"
          FROM "task"
         WHERE "id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR UPDATE
      `);
      if (!task) throw new NotFoundException('task not found');
      // Known at submit time, so refused to the caller here, before anything is written: evidence
      // for a task that states no standard would sit undecidable with nobody able to move it.
      // A verifier is settled by its verdict on the task it checks, not by a judgment of its
      // evidence against a standard of its own, so it is not held to stating one.
      if (task.verifiesTaskId === null && !statesAStandard(task)) {
        throw new ConflictException({
          code: 'TASK_STATES_NO_STANDARD',
          message: 'this task states no standard to judge evidence against: it declares no criterionKey and its '
            + 'acceptanceCriteria are empty. Write the task\'s acceptanceCriteria (task_update) or declare a '
            + 'criterionKey, then submit again.',
          requiredAction: 'WRITE_ACCEPTANCE_CRITERIA_OR_DECLARE_CRITERION_KEY',
        });
      }

      // Source Session status never gates the fact: RUNNING, AWAITING_INPUT and terminal source
      // Sessions submit the same evidence. Task.status is read only to decide whether the evidence
      // still raises an actionable question; a DONE Task keeps the evidence and closes the request
      // under an audited rule in this same transaction.
      const sourceSession = await tx.session.findFirst({
        where: { id: input.sourceSessionId, ownerId, taskId },
        select: { id: true },
      });
      if (!sourceSession) throw new NotFoundException('source session for task not found');
      // §12.5 W6 (revision 42): while a failed landing of this DONE task is in its work session's hands,
      // the session is fixing the landing, not the work — the work was judged already, and the task stays
      // DONE through the fix. A revision submitted now would answer a question nobody is asking.
      if (task.status === TaskStatus.DONE && await landingFixInProgress(tx, taskId)) {
        throw new ConflictException({
          code: 'TASK_DONE_LANDING_FIX',
          message: 'this task is DONE and Orbit handed its failed landing to its work session to fix; no evidence is '
            + 'asked for. Fix the landing on the branch, commit, and end the turn: Orbit lands the new commit and '
            + 'runs the checks again by itself. Nothing was written.',
          requiredAction: 'FIX_THE_LANDING_AND_END_THE_TURN',
        });
      }
      const sourceAttempt = await tx.taskAttempt.findUnique({
        where: { sessionId: sourceSession.id },
        select: { id: true },
      });

      // Layers 2 and 3, ahead of the retry-key lookup so a replayed submission is answered with
      // the same receipt a first one gets. Both read only rows already inside this transaction's
      // scope, and both refuse by throwing, so nothing below runs for a refused envelope.
      const citations = await resolveEvidenceCitations(tx, { ownerId, taskId }, envelope, images);
      // Known at submit time too: a follow-up a gap names has to be a task of this project now.
      await assertGapFollowUpsValid(tx, { ownerId, taskId, projectId: task.projectId }, envelope.gapClauses);
      // The server binds the standard this revision is judged against: the one the task is held to
      // now, read under the Task mutex. Whatever `criterion` the submitter sent is dropped, never
      // checked (docs/evidence-always-has-an-addressee-design.md §2.2, D1). The decision door holds
      // this snapshot against the live standard, so it stays decidable until that is reworded.
      const standard = await taskStandard(tx, task, taskId);
      const unquoted: JsonObject = { ...normalizedEvidence };
      delete unquoted.criterion;
      const standardEvidence: JsonObject = standard
        ? { ...unquoted, criterion: normalizeCompletionEvidence(standard) as JsonObject }
        : unquoted;
      // Reported so the submitter reads the standard its evidence is held to; true here by
      // construction, it turns false only when that standard is reworded after this submission.
      const criterionMatch = standard ? await evidenceCriterionMatch(tx, task, standard) : null;
      const receipt: EvidenceReceipt = { citations, criterionMatch };
      // In here because a cited file's sha256 is read with its citation, and is digested with the rest.
      const boundEvidence = bindCitedFiles(standardEvidence, citations);
      const evidenceDigest = completionDigest(boundEvidence);

      if (idempotencyKey) {
        const replay = await tx.taskCompletionEvidenceIdempotency.findFirst({
          where: { taskId, idempotencyKey },
          include: { evidence: { include: evidenceInclude } },
        });
        if (replay) {
          const sameRequest = replay.evidence.actorType === actor.type
            && replay.evidence.actorId === actor.id
            && replay.evidence.sourceSessionId === sourceSession.id
            && replay.evidence.evidenceDigest === evidenceDigest;
          if (!sameRequest) {
            throw new ConflictException('idempotencyKey is already bound to different completion evidence');
          }
          return {
            evidence: response(replay.evidence, receipt),
            evidenceRow: replay.evidence,
            projectId: task.projectId,
          };
        }
      }

      const criterion = completionCriterionSnapshot(task);
      const criterionRevision = completionDigest(criterion);
      let evidence = await tx.taskCompletionEvidence.findFirst({
        where: {
          taskId,
          actorType: actor.type,
          actorId: actor.id,
          sourceSessionId: sourceSession.id,
          criterionRevision,
          evidenceDigest,
        },
        include: evidenceInclude,
      });

      if (!evidence) {
        const latest = await tx.taskCompletionEvidence.aggregate({
          where: { taskId },
          _max: { revision: true },
        });
        evidence = await tx.taskCompletionEvidence.create({
          data: {
            id: randomUUID(),
            taskId,
            ownerId,
            actorType: actor.type,
            actorId: actor.id,
            sourceSessionId: sourceSession.id,
            sourceAttemptId: sourceAttempt?.id,
            criterionRevision,
            criterion: criterion as Prisma.InputJsonObject,
            evidence: boundEvidence as Prisma.InputJsonObject,
            evidenceDigest,
            revision: (latest._max.revision ?? 0n) + 1n,
          },
          include: evidenceInclude,
        });
        // A newer revision supersedes the owner's item about an older one that waited undecided (1110).
        await resolveUndecidedEvidenceOnRevision(tx, taskId, evidence.id);
        // Each cited file, and each file of a cited bundle, names the newest revision citing it. That is what says it
        // is evidence at all (`FilesService.readableInSession`) and which revision's fate is its own (§2.8). A file with a
        // tombstone is no longer one a version can hold, so it is refused whole, with these rows locked: the sweep waits
        // for this commit or has already written the tombstone this finds.
        if (fileIds.length > 0) {
          const cited = { ownerId, OR: [{ id: { in: fileIds } }, { fileBundleId: { in: fileIds } }] };
          await tx.attachment.updateMany({ where: { ...cited, expiredAt: null }, data: { evidenceId: evidence.id } });
          const expired = await tx.attachment.findMany({
            where: { ...cited, expiredAt: { not: null } },
            select: { fileName: true },
            take: 5,
          });
          if (expired.length > 0) {
            throw new ConflictException({
              code: 'EVIDENCE_FILE_EXPIRED',
              message:
                `evidence.checks cites a file that has expired (${expired.map(({ fileName }) => fileName ?? 'a pasted image').join(', ')}); `
                + 'nothing was written. Upload it again and cite the new id, or pin the file first if its bytes are still kept',
              requiredAction: 'UPLOAD_THE_FILE_AGAIN',
            });
          }
        }
        // This version holds what it cites, and the one before it no longer does.
        await settleCitedFileExpiry(tx, { ownerId, taskId });
      }

      if (idempotencyKey) {
        await tx.taskCompletionEvidenceIdempotency.create({
          data: { id: randomUUID(), taskId, idempotencyKey, evidenceId: evidence.id },
        });
        evidence = await tx.taskCompletionEvidence.findUniqueOrThrow({
          where: { id: evidence.id },
          include: evidenceInclude,
        });
      }
      return {
        evidence: response(evidence, receipt),
        evidenceRow: evidence,
        projectId: task.projectId,
      };
    }, loggedRetry(this.logger, 'taskCompletionEvidence.submit'));

    await this.reprojectProjectStatus(ownerId, committed.projectId);
    // Translated in the background for the person the work answers to, when their translation is on (decision 1A).
    void this.translateSubmitted(ownerId, taskId, committed.evidenceRow.revision.toString())
      .catch((error: Error) => this.logger.warn(`translating evidence of task ${taskId} failed to queue: ${error.message}`));

    try {
      // The revision itself is the trigger. A source Session may still be RUNNING or
      // AWAITING_INPUT and sibling Tasks may still be OPEN: none of those lifecycle/collection
      // facts appears in this route or its key.
      //
      // A task in NO project does not go down the wake route: a wake row names a project, and this
      // work is filed under none. Such a row stays a question on the derived read (`pending` below),
      // held against its OWN `acceptanceCriteria`, until a session that took no part in the work
      // answers it. When a session dispatched the task, that session is handed the revision to
      // decide (`evidence-review.ts`); when none did, nobody is — the population
      // `coordinator-evidence-no-addressee.pg.spec.ts` covers, which the write doors no longer let be
      // declared.
      if (committed.projectId && this.completionInputs) {
        // In an Automatic project, handed to its coordinator to decide; otherwise recorded against
        // the consumer these rows have always named and told to nobody, the question being the
        // derived read's to find. Which, and why, is that door's to say.
        await this.completionInputs.routeCompletionEvidence(
          completionEvidenceRevisedFact({
            projectId: committed.projectId,
            taskId,
            revision: committed.evidenceRow.revision.toString(),
            criterionRevision: committed.evidenceRow.criterionRevision,
            evidenceDigest: committed.evidenceRow.evidenceDigest,
          }),
        );
      } else if (!committed.projectId) {
        // A delivery that does not happen leaves the revision in front of the owner instead, so a
        // fault in it is logged and never reported as a failed submission: the revision committed.
        await this.evidenceReviews?.deliver(ownerId, taskId, committed.evidenceRow.id)
          .catch((error) => this.logger.warn(`evidence of task ${taskId} was not handed to its `
            + `dispatching session: ${error instanceof Error ? error.message : error}`));
      }
    } finally {
      // A new revision changes what the pending-decisions read answers, and so does handing it to
      // an Automatic project's coordinator, which holds it off the owner's card. Nudged after both,
      // so an open page re-reads it now instead of on its next poll — and never draws, for that
      // poll, a card its coordinator has just been handed. After a delivery that failed as well.
      // The event names the task and carries none of the evidence.
      this.realtime?.publishForUser(ownerId, RunEventType.TASK_CHANGED, {
        taskIds: [taskId],
        resync: false,
      });
      await this.nudgeCoordinatorRow(ownerId, taskId);
    }
    return committed.evidence;
  }

  /**
   * Convert one user-reviewed historical comment into a structured evidence revision.
   *
   * Nothing calls this method while listing or creating comments. The caller has to identify one
   * immutable source, supply the structured fact they found in it, and leave an audit note. The
   * source body itself is never parsed or treated as an instruction by this path.
   *
   * The completion-evidence envelope deliberately does NOT apply here. This path converts a
   * historical comment, and a comment written in 2026-08 cites no `tool_call` id — demanding one
   * would make every legacy fact unimportable, which is the opposite of what this door is for.
   * What stands in for the citation is the receipt: the reviewed source, its digest, and the
   * account owner's name on it.
   */
  async importLegacyComment(
    ownerId: string,
    taskId: string,
    actor: CompletionEvidenceActor,
    input: ImportLegacyTaskCommentEvidenceDto,
  ) {
    if (actor.type !== CreatorType.USER || !UUID_RE.test(actor.id)) {
      throw new BadRequestException('legacy evidence import requires a person');
    }
    if (!UUID_RE.test(input.sourceCommentId)) throw new BadRequestException('sourceCommentId is invalid');
    if (!UUID_RE.test(input.sourceSessionId)) throw new BadRequestException('sourceSessionId is invalid');
    if (!input.evidence || typeof input.evidence !== 'object' || Array.isArray(input.evidence)) {
      throw new BadRequestException('evidence must be a JSON object');
    }
    const idempotencyKey = input.idempotencyKey?.trim().normalize('NFC');
    if (!idempotencyKey || idempotencyKey.length > 200) {
      throw new BadRequestException('idempotencyKey must contain 1 to 200 characters');
    }
    const reviewNote = input.reviewNote?.trim().normalize('NFC');
    if (!reviewNote || reviewNote.length > 4_000) {
      throw new BadRequestException('reviewNote must contain 1 to 4000 characters');
    }
    const structuredEvidence = normalizeCompletionEvidence(input.evidence) as JsonObject;
    const structuredEvidenceDigest = completionDigest(structuredEvidence);
    const devicePolicy = input.devicePush === true ? 'IMMEDIATE' : 'IN_APP_ONLY';

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      // Rank 10, before the Task mutex. The immutable import receipt later references this User;
      // taking the FK-equivalent lock now prevents that child INSERT from acquiring owner late.
      await tx.$queryRaw`
        SELECT "id" FROM "user"
         WHERE "id" = ${actor.id}::uuid
         FOR KEY SHARE`;
      const [task] = await tx.$queryRaw<LockedCriterionTask[]>(Prisma.sql`
        SELECT "title", "project_id" AS "projectId", "status",
               "completion_criterion"::text AS "completionCriterion",
               "acceptance_criteria" AS "acceptanceCriteria",
               "acceptance_command" AS "acceptanceCommand",
               "acceptance_expected_exit_code" AS "acceptanceExpectedExitCode",
               "completion_policy"::text AS "completionPolicy",
               "verifies_task_id" AS "verifiesTaskId"
          FROM "task"
         WHERE "id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR UPDATE
      `);
      if (!task) throw new NotFoundException('task not found');

      const sourceComment = await tx.taskComment.findFirst({
        where: { id: input.sourceCommentId, taskId },
        select: {
          id: true,
          authorType: true,
          authorId: true,
          body: true,
          createdAt: true,
        },
      });
      if (!sourceComment) throw new NotFoundException('source comment for task not found');
      const sourceSession = await tx.session.findFirst({
        where: { id: input.sourceSessionId, ownerId, taskId },
        select: { id: true },
      });
      if (!sourceSession) throw new NotFoundException('source session for task not found');
      const sourceAttempt = await tx.taskAttempt.findUnique({
        where: { sessionId: sourceSession.id },
        select: { id: true },
      });

      // Hash the exact stored UTF-8 bytes. Normalization belongs to the reviewed structure, never
      // to the historical source whose identity the receipt must preserve.
      const sourceDigest = createHash('sha256').update(sourceComment.body, 'utf8').digest('hex');
      const evidenceDocument = normalizeCompletionEvidence({
        schemaVersion: 1,
        source: {
          type: 'TASK_COMMENT',
          sourceCommentId: sourceComment.id,
          sourceSessionId: sourceSession.id,
          sourceAuthorType: sourceComment.authorType,
          sourceAuthorId: sourceComment.authorId,
          sourceCreatedAt: sourceComment.createdAt.toISOString(),
          sourceDigest,
        },
        reviewedEvidence: structuredEvidence,
      }) as JsonObject;
      const evidenceDigest = completionDigest(evidenceDocument);

      const existingImports = await tx.taskLegacyEvidenceImport.findMany({
        where: {
          taskId,
          OR: [
            { sourceCommentId: sourceComment.id },
            { idempotencyKey },
          ],
        },
        include: { evidence: { include: evidenceInclude } },
      });
      if (existingImports.length > 1) {
        throw new ConflictException('legacy source and idempotencyKey are bound to different imports');
      }
      const existing = existingImports[0];
      if (existing) {
        const exactReplay = existing.sourceCommentId === sourceComment.id
          && existing.sourceSessionId === sourceSession.id
          && existing.sourceAuthorType === sourceComment.authorType
          && existing.sourceAuthorId === sourceComment.authorId
          && existing.sourceCreatedAt.getTime() === sourceComment.createdAt.getTime()
          && existing.sourceDigest === sourceDigest
          && existing.structuredEvidenceDigest === structuredEvidenceDigest
          && existing.importedById === actor.id
          && existing.idempotencyKey === idempotencyKey
          && existing.reviewNote === reviewNote
          && existing.devicePolicy === devicePolicy
          && existing.evidence.evidenceDigest === evidenceDigest;
        if (!exactReplay) {
          throw new ConflictException('legacy source or idempotencyKey is already bound to a different import');
        }
        return { evidence: response(existing.evidence) };
      }

      const occupiedKey = await tx.taskCompletionEvidenceIdempotency.findFirst({
        where: { taskId, idempotencyKey },
        select: { id: true },
      });
      if (occupiedKey) {
        throw new ConflictException('idempotencyKey is already bound to different completion evidence');
      }

      const criterion = completionCriterionSnapshot(task);
      const criterionRevision = completionDigest(criterion);
      const duplicateFact = await tx.taskCompletionEvidence.findFirst({
        where: {
          taskId,
          actorType: CreatorType.USER,
          actorId: actor.id,
          sourceSessionId: sourceSession.id,
          criterionRevision,
          evidenceDigest,
        },
        select: { id: true },
      });
      if (duplicateFact) {
        throw new ConflictException('legacy structured evidence already exists without this import receipt');
      }
      const latest = await tx.taskCompletionEvidence.aggregate({
        where: { taskId },
        _max: { revision: true },
      });
      let evidence = await tx.taskCompletionEvidence.create({
        data: {
          id: randomUUID(),
          taskId,
          ownerId,
          actorType: CreatorType.USER,
          actorId: actor.id,
          sourceSessionId: sourceSession.id,
          sourceAttemptId: sourceAttempt?.id,
          criterionRevision,
          criterion: criterion as Prisma.InputJsonObject,
          evidence: evidenceDocument as Prisma.InputJsonObject,
          evidenceDigest,
          revision: (latest._max.revision ?? 0n) + 1n,
        },
        include: evidenceInclude,
      });
      await resolveUndecidedEvidenceOnRevision(tx, taskId, evidence.id);
      await settleCitedFileExpiry(tx, { ownerId, taskId });
      await tx.taskCompletionEvidenceIdempotency.create({
        data: { id: randomUUID(), taskId, idempotencyKey, evidenceId: evidence.id },
      });
      await tx.taskLegacyEvidenceImport.create({
        data: {
          id: randomUUID(),
          taskId,
          ownerId,
          evidenceId: evidence.id,
          sourceCommentId: sourceComment.id,
          sourceSessionId: sourceSession.id,
          sourceAuthorType: sourceComment.authorType,
          sourceAuthorId: sourceComment.authorId,
          sourceCreatedAt: sourceComment.createdAt,
          sourceDigest,
          structuredEvidenceDigest,
          importedById: actor.id,
          idempotencyKey,
          reviewNote,
          devicePolicy,
        },
      });
      evidence = await tx.taskCompletionEvidence.findUniqueOrThrow({
        where: { id: evidence.id },
        include: evidenceInclude,
      });
      return { evidence: response(evidence) };
    }, loggedRetry(this.logger, 'taskCompletionEvidence.importLegacyComment'));

    return committed.evidence;
  }

  /**
   * Record one independent session's decision about one version of this task's evidence.
   *
   * It writes its own row, and the status that row derives. A CONFIRM is the durable fact that an
   * independent run read this exact evidence against the criterion it quotes and found it
   * sufficient; DONE follows from it through the same evaluator the other two criteria use, under
   * the Task mutex this unit already holds, and past 0193's fence, which goes and finds the same
   * CONFIRM for itself before admitting the write. Nothing else moves: no Session state, no
   * comment, and none of the delivery machinery migration 0228 removed.
   * SEND_BACK writes its row and its note, and the task is untouched, so it stays OPEN waiting for
   * the next revision — and after commit the note is handed to the run that submitted the revision
   * (`EvidenceReviewService.deliverSendBack`), because a "keep going" nobody is told about keeps
   * nothing going: until 2026-10-09 the note went nowhere, and a send-back read as a stall to the
   * run and to a project's coordinator alike. The decision rides the revision in `list`, so any
   * session can read why.
   *
   * The four checks run in the order authority, subject, standard: may this caller answer at all
   * (independent of the work, acting for the project the task is in, and no run the evidence is
   * not addressed to), is it answering the
   * version that is actually open, and is the standard it is answering still the one stated. A
   * refusal at any of them writes nothing. A version already answered answers next, as it did. Last
   * of all, of a decision about to be written, what it would do to a run
   * (`assertDecisionMayReachRuns`), which a press in the app is not asked.
   */
  async decide(
    ownerId: string,
    taskId: string,
    actor: CompletionEvidenceActor,
    input: DecideCompletionEvidence,
    /** Who is asking, as the app's door sees it. Read for two things: a person's decision is made by
     *  the one the work answers to (`assertInCharge`), and whether this is the account
     *  owner in the app, which is who may decide the owner card of a task in no project that has no
     *  dispatching session from the run it is drawn in (`ownerDecidesInTheRun`). Absent on the
     *  runner's door, which is never the owner in the app. */
    principal?: OwnerConfirmationPrincipal,
  ) {
    if (principal) await assertInCharge(this.prisma, ownerId, actor.id, { taskId });
    if (!UUID_RE.test(actor.id) || !Object.values(CreatorType).includes(actor.type)) {
      throw new BadRequestException('evidence actor is invalid');
    }
    if (!UUID_RE.test(input.decidingSessionId)) throw new BadRequestException('decidingSessionId is invalid');
    if (!EVIDENCE_DECISIONS.includes(input.decision)) {
      throw new BadRequestException(`decision must be one of ${EVIDENCE_DECISIONS.join(', ')}`);
    }
    if (!/^\d{1,19}$/.test(input.evidenceRevision)) {
      throw new BadRequestException('evidenceRevision must be the decimal revision being answered');
    }
    const answered = BigInt(input.evidenceRevision);
    // Outside the transaction: a missing note reads no row, so it need not hold the Task mutex.
    const note = decisionNote(input.decision, input.note);
    const ownerInTheApp = principal !== undefined
      && ownerConfirmationPrincipalRefusal(ownerId, principal) === null;
    // Settings › Translation, before anything is written: a SEND_BACK the account owner typed in the app reaches the
    // run in the agent language, or the decision is refused whole (422 TRANSLATION_FAILED). A session's note is an
    // agent's own words and goes as written. The row keeps the owner's words; the translation rides the turn.
    const langs = input.decision === 'SEND_BACK' && actor.type === CreatorType.USER && ownerInTheApp
      ? await translationLanguages(this.prisma, actor.id)
      : null;
    const noteForAgent = await ownerWordsForAgent(note, langs, input.sendAsWritten);

    const committed = await withTransactionRetry(this.prisma, async (tx) => {
      // The same Task mutex submission takes. It is what makes check 1 a compare-and-set: a
      // concurrent submission cannot allocate a new revision between the read below and the write,
      // and it is the lock the derived status below is written under.
      const [task] = await tx.$queryRaw<LockedDecisionTask[]>(Prisma.sql`
        SELECT "project_id" AS "projectId",
               "status",
               "completion_criterion"::text AS "completionCriterion",
               "criterion_definition_id" AS "criterionDefinitionId",
               "criterion_revision" AS "criterionRevision",
               "acceptance_criteria" AS "acceptanceCriteria"
          FROM "task"
         WHERE "id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR UPDATE
      `);
      if (!task) throw new NotFoundException('task not found');

      const decidingSession = await tx.session.findFirst({
        where: { id: input.decidingSessionId, ownerId },
        select: { id: true, taskId: true },
      });
      if (!decidingSession) throw new NotFoundException('deciding session not found');
      // The independence rule, with the one press it does not refuse: the account owner in the app
      // deciding the owner card of a task in no project that has no dispatching session, in the run
      // that card is drawn in — the only conversation left to draw it in. The owner decides there,
      // not the run; every other session that did the work is refused exactly as before.
      if (!(await ownerDecidesInTheRun(tx, { ownerId, taskId }, decidingSession.id, ownerInTheApp))) {
        await assertIndependentDecidingSession(tx, { ownerId, taskId }, decidingSession);
      }
      // And it acts for the project the task is in NOW: a confirmed move takes the undecided
      // evidence with the task, and the project it left decides it no more.
      await assertDecidingSessionInTaskProject(tx, { ownerId, projectId: task.projectId }, decidingSession);
      // And a run decides only what is addressed to it. The owner in the app decides whichever
      // session the press names, so this is not asked of a press.
      if (!ownerInTheApp) await assertRunMayDecide(tx, { ownerId, taskId }, decidingSession);

      const latest = await tx.taskCompletionEvidence.findFirst({
        where: { taskId },
        orderBy: { revision: 'desc' },
        select: { id: true, revision: true, criterionRevision: true, evidenceDigest: true, evidence: true, sourceSessionId: true },
      });
      if (!latest) throw new NotFoundException('this task has no completion evidence to decide');
      assertCurrentEvidenceRevision(answered, latest.revision);
      await assertCriterionUnmoved(tx, task, latest.evidence);

      // One decision per version. A second answer to the same one is a replay when it says the
      // same thing and a refusal when it does not — never a second row.
      const existing = await tx.taskEvidenceDecision.findFirst({
        where: { taskId, evidenceId: latest.id },
        include: decisionInclude,
      });
      if (existing) {
        const sameDecision = existing.decision === input.decision
          && existing.note === note
          && existing.decidedByType === actor.type
          && existing.decidedById === actor.id
          && existing.decidingSessionId === decidingSession.id;
        if (!sameDecision) {
          throw new ConflictException({
            code: 'EVIDENCE_JUDGMENT_ALREADY_DECIDED',
            message:
              `revision ${latest.revision} of this task's evidence was already decided ` +
              `${existing.decision}; nothing was written. A version is answered once, and the way ` +
              'to raise a different answer is to decide the next revision',
            requiredAction: 'DECIDE_THE_NEXT_EVIDENCE_REVISION',
          });
        }
        // A replay answers with the receipt the first attempt got. Whatever that decision derived
        // was derived then, under this same lock, so nothing is re-derived here.
        return { decision: decisionResponse(existing), completed: false, projectId: task.projectId };
      }
      // A gap that names a clause of the standard is accepted only with a follow-up that proves it.
      // After the replay above, so a CONFIRM recorded before this rule is still answered as it was.
      // The owner in the app may accept one that has no follow-up, by saying so. No column records it:
      // a USER's CONFIRM of a revision with such a gap cannot have been written any other way.
      if (input.decision === 'CONFIRM') {
        await assertConfirmGapsFollowedUp(
          tx,
          { ownerId, taskId, projectId: task.projectId },
          latest.evidence,
          ownerInTheApp && input.acceptUnproven === true,
        );
      }

      // The derivation, and the only thing this door writes outside its own row. It asks the
      // task's OWN declared criterion: evidence submitted against an EXECUTABLE or VERIFICATION
      // task is recorded and answered like any other, and completes nothing, because those two are
      // settled by facts of their own.
      const completed = deriveTaskCompletionStatus({
        completionCriterion: task.completionCriterion,
        latestEvidenceRevision: latest.revision,
        confirmedEvidenceRevision: input.decision === 'CONFIRM' ? latest.revision : null,
      });
      if (!ownerInTheApp) {
        await assertDecisionMayReachRuns(tx, { ownerId, taskId }, decidingSession.id, {
          decision: input.decision,
          settlesTheTask: completed != null && (task.status === TaskStatus.OPEN || task.status === TaskStatus.IN_PROGRESS),
          submittedBy: latest.sourceSessionId,
        });
      }

      const written = await tx.taskEvidenceDecision.create({
        data: {
          id: randomUUID(),
          taskId,
          ownerId,
          evidenceId: latest.id,
          // The binding, and the reason no column had to be added anywhere: these two travel with
          // the evidence id into one composite foreign key, so the row cannot outlive the exact
          // content it claims to have judged.
          criterionRevision: latest.criterionRevision,
          evidenceDigest: latest.evidenceDigest,
          decision: input.decision,
          note,
          ...(noteForAgent && langs ? { translatedNote: noteForAgent.text, translationLang: langs.owner } : {}),
          decidedByType: actor.type,
          decidedById: actor.id,
          decidingSessionId: decidingSession.id,
        },
        include: decisionInclude,
      });
      // The owner's item about this revision waiting undecided ends with the decision (1110).
      await resolveUndecidedEvidenceOnDecision(tx, taskId, latest.id, actor.type === CreatorType.USER
        ? { resolvedBy: 'USER', resolvedByUserId: actor.id }
        : { resolvedBy: 'COORDINATOR', resolvedBySessionId: decidingSession.id });
      // A send-back starts the 30 days of what this version cites, and a CONFIRM holds it until the task goes (§2.8).
      await settleCitedFileExpiry(tx, { ownerId, taskId });

      let settled = false;
      if (completed != null) {
        // The criterion and the pending statuses are repeated in the write even though the row is
        // locked: they make the compare-and-set visible in SQL, and they keep a task that was
        // cancelled or failed from being completed by a decision that arrives afterwards.
        const changed = await tx.task.updateMany({
          where: {
            id: taskId,
            ownerId,
            completionCriterion: 'EVIDENCE_JUDGMENT',
            status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS] },
          },
          // The DONE states the delivered identity it freezes in its own statement (§10.5 O-L4).
          data: {
            status: completed,
            ...(completed === TaskStatus.DONE ? await deliveredIdentityAtDone(tx, ownerId, taskId) : {}),
          },
        });
        settled = changed.count > 0;
      }
      // A code task the owner just confirmed is work the platform integrates. Queued in the
      // transaction that wrote the DONE, so the fact and the queueing commit together
      // (docs/project-integration-line-contract.md §2.3 J-T1a).
      if (settled && completed === TaskStatus.DONE) {
        await enqueueForDoneTask(tx, ownerId, taskId,
          actor.type === CreatorType.USER
            ? { userId: actor.id }
            : { sessionId: decidingSession.id });
      }
      return { decision: decisionResponse(written), completed: settled, projectId: task.projectId };
    }, loggedRetry(this.logger, 'taskCompletionEvidence.decide'));

    await this.reprojectProjectStatus(ownerId, committed.projectId);

    // A decided revision leaves the pending-decisions read, and a CONFIRM may have settled the task
    // besides: the same nudge a submission sends, after the same commit.
    this.realtime?.publishForUser(ownerId, RunEventType.TASK_CHANGED, {
      taskIds: [taskId],
      resync: false,
    });
    await this.nudgeCoordinatorRow(ownerId, taskId);
    this.push?.scheduleBadgeSync(ownerId);

    // A SEND_BACK's note is the next attempt's only brief, and the run that submitted the revision
    // is the one who must see it. After the same commit, exactly where the revision's own delivery
    // goes on submit; a fault is logged and never reported as a failed decision, the note staying
    // readable on the revision in `list`.
    if (committed.decision.decision === 'SEND_BACK') {
      await this.evidenceReviews?.deliverSendBack(ownerId, taskId, committed.decision.id, ownerInTheApp ? null : input.decidingSessionId)
        .catch((error) => this.logger.warn(`send-back of task ${taskId} was not handed to its run: `
          + `${error instanceof Error ? error.message : error}`));
    }

    // The immediate successor edge for the task this decision settled, after commit and outside
    // the retried closure, exactly where the EXECUTABLE comparison puts its own. Losing it costs
    // latency rather than work: the periodic READY sweep reads the same dependency watermark.
    if (committed.completed) {
      await this.tasks?.dispatchDependentsAfterCompletion(ownerId, taskId).catch((error) => {
        this.logger.warn(`successor dispatch after evidence confirmation ${taskId} failed: `
          + `${error instanceof Error ? error.message : error}`);
      });
    }
    return committed.decision;
  }

  /**
   * Re-project `project.status`, because a revision and its decision are both inputs to it: a new
   * revision leaves the CONFIRM a criterion stood on answering a version that was replaced, and a
   * CONFIRM of a task already DONE settles the criterion again with no task write anywhere. Until
   * 2026-11-03 neither re-projected, so a project stored DONE stayed DONE until a merge receipt or
   * a task write happened along, and R8 refuses every session's task writes while it is DONE.
   *
   * Before anything is told about the write, so that whoever is handed this revision next reads the
   * project it is now about. After the commit and outside the transaction, for the reason
   * `storeDerivedProjectStatus` gives. Logged, never raised: the evidence is recorded either way, and
   * the next edge re-derives the same answer from the same rows.
   *
   * Behind the router check, as the projection's edges on the task and merge-receipt writers are: a
   * fixture that wires no router is about the ledger, and did not ask for its project's column to
   * be re-decided.
   */
  private async reprojectProjectStatus(ownerId: string, projectId: string | null): Promise<void> {
    if (!projectId || !this.completionInputs) return;
    await refreshProjectDone(this.prisma, ownerId, projectId, {
      sessions: this.sessions,
      push: this.push,
    }).catch((error) =>
      this.logger.warn(`derived project status not re-projected after completion evidence: ${
        error instanceof Error ? error.message : error}`),
    );
  }

  /**
   * Re-draw the list row of the conversation this task's evidence is decided in. That row counts
   * the revisions waiting on its evidence card (`owner-decision-signal.ts`), and `task.changed`
   * refreshes no session row, so without this a coordinator lit, or went dark, only on its next
   * unrelated update. After the commit, and never a reason to report a recorded write as failed.
   *
   * For a task in a project that conversation is the project's coordinator. For one a session
   * dispatched outside any project it is the dispatching session, or — once that one is in Trash —
   * the run that submitted the revision (`ownerEvidenceCard`).
   */
  private async nudgeCoordinatorRow(ownerId: string, taskId: string): Promise<void> {
    if (!this.realtime) return;
    try {
      const task = await this.prisma.task.findFirst({
        where: { id: taskId, ownerId },
        select: {
          project: { select: { coordinatorSessionId: true } },
          creatorSession: { select: { id: true, deletedAt: true } },
          completionEvidence: {
            orderBy: { revision: 'desc' },
            take: 1,
            select: { sourceSessionId: true },
          },
        },
      });
      const run = task?.completionEvidence[0]?.sourceSessionId;
      const rowSessionId = task?.project
        ? task.project.coordinatorSessionId
        : ownerEvidenceCard(task?.creatorSession ?? null, run ? { id: run, deletedAt: null } : null)
          ?.sessionId;
      if (rowSessionId) this.realtime.publishSessionUpdated(rowSessionId);
    } catch (error) {
      this.logger.warn(`coordinator row refresh after evidence on ${taskId} failed: `
        + `${error instanceof Error ? error.message : error}`);
    }
  }

  /**
   * What one session is being ASKED to decide, recomputed from the ledger on every call.
   *
   * Nothing is delivered, nothing is claimed and nothing is marked read: the answer is a function
   * of rows this account already has, so two readers see the same questions and a reader that goes
   * away and comes back sees whichever of them are still open. `readPendingEvidenceJudgments`
   * holds the derivation and the reasoning behind it.
   */
  async pending(reader: WorkReader, decidingSessionId: string) {
    const viewer = viewerFrom(reader);
    const { ownerId } = viewer;
    const readerId = readerOf(viewer);
    if (!UUID_RE.test(decidingSessionId)) {
      throw new BadRequestException('decidingSessionId is invalid');
    }
    const session = await this.prisma.session.findFirst({
      where: { id: decidingSessionId, ownerId },
      select: { id: true, taskId: true },
    });
    if (!session) throw new NotFoundException('deciding session not found');
    const queue = await readPendingEvidenceJudgments(this.prisma, reader, session);
    const rows = [...queue.pending, ...queue.waitingOnYou];
    if (rows.length === 0) return queue;
    const langs = await translationLanguages(this.prisma, readerId).catch((error: Error) => {
      this.logger.warn(`queueing evidence translations failed: ${error.message}`);
      return null;
    });
    if (langs) this.translateUntranslated(ownerId, rows, langs, readerId !== ownerId);
    if (readerId === ownerId) return queue;
    // In a team several people read one revision: each is given it in their own language, or as it was written.
    const inTheirs = <Row extends { translation?: EvidenceTranslation }>({ translation, ...row }: Row) => {
      const theirs = translationInto(translation, langs?.owner) as EvidenceTranslation | undefined;
      return { ...row, ...(theirs ? { translation: theirs } : {}) };
    };
    return { ...queue, pending: queue.pending.map(inTheirs), waitingOnYou: queue.waitingOnYou.map(inTheirs) };
  }

  /** The translation of a revision just submitted, by the settings of the person the work answers to. */
  private async translateSubmitted(ownerId: string, taskId: string, revision: string): Promise<void> {
    const personId = (await answerersOf(this.prisma, ownerId, [{ taskId }]))[0] ?? ownerId;
    const langs = await translationLanguages(this.prisma, personId);
    if (langs) this.queueTranslation(ownerId, taskId, revision, langs, personId !== ownerId);
  }

  /**
   * Queue the translation of one evidence revision's claim and gaps into the owner's language
   * (sessions/card-translation.ts): stored in `translation` while no decision answers the revision, then the task
   * and the conversation its card is drawn in are announced, as a new revision is. Returns at once.
   */
  queueTranslation(ownerId: string, taskId: string, revision: string, langs: TranslationLanguages, inTeam: boolean): boolean {
    const where = { taskId, ownerId, revision: BigInt(revision), decisions: { none: {} } };
    return queueOwnerCardTranslation({
      key: `evidence:${taskId}:${revision}`,
      keepsEachLanguage: inTeam,
      read: async () => {
        const row = await this.prisma.taskCompletionEvidence.findFirst({
          where,
          select: { evidence: true, translation: true },
        });
        return row ? { source: row.evidence, fields: EVIDENCE_FIELDS, translation: row.translation } : null;
      },
      write: async (translation) => (await this.prisma.taskCompletionEvidence.updateMany({
        where,
        data: { translation: translation as unknown as Prisma.InputJsonValue },
      })).count > 0,
      published: () => {
        this.realtime?.publishForUser(ownerId, RunEventType.TASK_CHANGED, { taskIds: [taskId], resync: false });
        void this.nudgeCoordinatorRow(ownerId, taskId);
      },
    }, langs);
  }

  /**
   * Decision 1A: an unanswered revision on this reader's card with no translation in the reader's current language
   * gets one queued as it is read; one already tried in this language, failed or not, is left.
   */
  private translateUntranslated(
    ownerId: string,
    rows: ReadonlyArray<{ taskId: string; evidenceRevision: string; translation?: unknown }>,
    langs: TranslationLanguages,
    inTeam: boolean,
  ): void {
    for (const row of rows) {
      if (!translatedInto(row.translation, langs)) this.queueTranslation(ownerId, row.taskId, row.evidenceRevision, langs, inTeam);
    }
  }

  /**
   * Restart the task, pressed on the owner's pending row that offers it (`ownerAction:
   * RESTART_TASK`): the task's latest revision is unanswered and undecidable, it has no live run,
   * and no Automatic coordinator was told to act on it. Asked again here, at the press, by the same
   * predicates the read placed the row with, so a press that is no longer the owner's to make is
   * refused 409 with nothing started. Then it is the owner's own Run (`TasksService.execute`), so a
   * repeat of one press (`triggerId`) is the same run, and every rule that press already has holds.
   */
  async restartFromEvidence(ownerId: string, taskId: string, revision: string, triggerId?: string, actorId = ownerId) {
    if (!this.tasks) throw new Error('restartFromEvidence needs the tasks service');
    await assertInCharge(this.prisma, ownerId, actorId, { taskId });
    const task = await this.prisma.task.findFirst({ where: { id: taskId, ownerId }, select: { id: true } });
    if (!task) throw new NotFoundException('task not found');
    const found = await unansweredUndecidableRevision(this.prisma, ownerId, taskId);
    const notOffered = (why: string, extra: Record<string, unknown> = {}) => new ConflictException({
      code: EVIDENCE_RESTART_NOT_OFFERED_CODE,
      requiredAction: 'READ_THE_PENDING_EVIDENCE_AGAIN',
      taskId,
      evidenceRevision: revision,
      ...extra,
      message: `${why}; nothing was started`,
    });
    if (!found) {
      throw notOffered('this task has no unanswered evidence revision that cannot be decided, so there is nothing to restart it for');
    }
    const latest = found.latest.revision.toString();
    if (latest !== revision) {
      throw notOffered(`this task's latest evidence revision is ${latest}, not ${revision}`, { currentRevision: latest });
    }
    const placed = (await undecidableAddressees(this.prisma, ownerId, [found.task])).get(taskId)!;
    if (placed.addressee !== 'OWNER') {
      throw notOffered(placed.addressee === 'RUN'
        ? 'a run of this task is live and has been told to submit the revision again'
        : 'this project\'s coordinator has been told to act on this revision', { addressee: placed.addressee });
    }
    const started = await this.tasks.execute(ownerId, taskId, undefined, triggerId);
    return { taskId, evidenceRevision: revision, action: RESTART_TASK_ACTION, started };
  }

  async list(ownerId: string, taskId: string) {
    const task = await this.prisma.task.findFirst({ where: { id: taskId, ownerId }, select: { id: true } });
    if (!task) throw new NotFoundException('task not found');
    const rows = await this.prisma.taskCompletionEvidence.findMany({
      where: { taskId },
      orderBy: { revision: 'asc' },
      include: evidenceInclude,
    });
    const revisions: TaskCompletionEvidenceDto[] = [];
    for (const row of rows) {
      const checks = storedEvidenceEnvelope(row.evidence)?.checks;
      revisions.push(response(row, checks
        ? { citations: await describeEvidenceCitations(this.prisma, { ownerId, taskId }, checks), criterionMatch: null }
        : undefined));
    }
    return revisions;
  }

  /** What one version cites, read from rows: `FilesService.evidenceFiles` says how. */
  citedFiles(ownerId: string, taskId: string, revision: string, offset = '0'): Promise<EvidenceFileList> {
    const start = /^\d{1,9}$/.test(offset) ? Number(offset) : null;
    if (start === null) throw new BadRequestException('offset must be a whole number of files');
    return this.files.evidenceFiles(ownerId, taskId, revision, start);
  }
}
