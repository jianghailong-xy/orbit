import { Type } from 'class-transformer';
import type { EvidenceCheckKind } from './task-evidence-envelope';
import { EVIDENCE_DECISIONS, type EvidenceDecisionValue } from './task-evidence-decision';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Matches,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CONDITION_COMPARE_OPS, TaskStatus, type ConditionCompareOp } from '@orbit/shared';
import type { CreatorType } from '@prisma/client';
import { IsPublicId } from '../common/public-id';
import {
  MAX_OWNER_DECISION_NOTE_CHARS,
  OWNER_DECISIONS,
  type OwnerDecisionValue,
} from './task-owner-confirmation';
import { TASK_FORK_CHANGED_FILES_MAX } from './task-fork';
import { TASK_TERMINAL_REASONS, type TaskTerminalReason } from './task-supersession';
import {
  TASK_COMPLETION_POLICIES,
  TASK_VERDICTS,
  TaskCompletionPolicyValue,
  TaskVerdictValue,
} from '../projects/task-aggregation';
import {
  TASK_COMPLETION_CRITERIA,
  type TaskCompletionCriterionValue,
} from './task-completion-criterion';
import { MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS } from './task-criterion-shape-advice';
import { MAX_TASK_CODELESS_REASON_CHARS } from './task-codeless';
import {
  MAX_OWNER_CONFIRMATION_REASON_NOTE_CHARS,
  OWNER_CONFIRMATION_REASONS,
  type OwnerConfirmationReasonValue,
} from './owner-confirmation-reason';

const TASK_STATUSES = Object.values(TaskStatus);
const TASK_COMPLETION_POLICY_VALUES = [...TASK_COMPLETION_POLICIES];
const TASK_VERDICT_VALUES = [...TASK_VERDICTS];
const TASK_COMPLETION_CRITERION_VALUES = [...TASK_COMPLETION_CRITERIA];
const TASK_TERMINAL_REASON_VALUES = [...TASK_TERMINAL_REASONS];
const OWNER_CONFIRMATION_REASON_VALUES = [...OWNER_CONFIRMATION_REASONS];

/**
 * Bounds on one task's labels. Not a taxonomy — a stop on a caller that has confused the label
 * set with the description. Both are mirrored in the runner's MCP tool schema.
 */
export const TASK_LABEL_MAX_COUNT = 16;
export const TASK_LABEL_MAX_LENGTH = 64;

/** Same cap and same reasoning as the project's own criteria (see projects/dto.ts). */
export const MAX_TASK_ACCEPTANCE_CRITERIA_CHARS = 4_000;

export const TASK_MODEL_HINTS = ['S', 'M', 'L', 'XL'] as const;
export type TaskModelHint = (typeof TASK_MODEL_HINTS)[number];
export const MAX_TASK_MODEL_HINT_REASON_CHARS = 500;

/**
 * A day, matching 0236's `task_acceptance_timeout_shape_check`. Not a policy about how long work
 * may take — it is the point past which "this is a wall-clock budget for one command" stops being
 * a plausible reading of the number, and the runner holds the session's turn loop the whole time.
 */
export const MAX_TASK_ACCEPTANCE_TIMEOUT_SECONDS = 86_400;

/**
 * `task.priority`'s bounds: the INTEGER column's own. Not a scale anybody chose — a value past them
 * is one PostgreSQL would refuse as a 500, so it is refused here as a 400 instead.
 */
export const TASK_PRIORITY_MIN = -2_147_483_648;
export const TASK_PRIORITY_MAX = 2_147_483_647;

/** One explicit completion-evidence submission. The source is caller identity, never payload prose. */
export class SubmitTaskCompletionEvidenceDto {
  @IsPublicId()
  sourceSessionId!: string;

  @IsObject()
  evidence!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

/** Runner/MCP submissions take their source Session from the authenticated execution header. */
export class SubmitRunnerTaskCompletionEvidenceDto {
  @IsObject()
  evidence!: Record<string, unknown>;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey?: string;
}

/** A human-reviewed, explicit conversion of one historical comment into structured evidence. */
export class ImportLegacyTaskCommentEvidenceDto {
  @IsPublicId()
  sourceCommentId!: string;

  @IsPublicId()
  sourceSessionId!: string;

  @IsObject()
  evidence!: Record<string, unknown>;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  idempotencyKey!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4_000)
  reviewNote!: string;

  /** Default false. Only an explicit true puts this one import on the APNs due ledger. */
  @IsOptional()
  @IsBoolean()
  devicePush?: boolean;
}

export class TaskLegacyEvidenceImportDto {
  @IsPublicId()
  id!: string;
  @IsPublicId()
  sourceCommentId!: string;
  @IsPublicId()
  sourceSessionId!: string;
  sourceAuthorType!: CreatorType;
  @IsPublicId()
  sourceAuthorId!: string;
  sourceCreatedAt!: Date;
  sourceDigest!: string;
  structuredEvidenceDigest!: string;
  @IsPublicId()
  importedById!: string;
  importedAt!: Date;
  idempotencyKey!: string;
  reviewNote!: string;
  devicePolicy!: 'IMMEDIATE' | 'IN_APP_ONLY';
}

/**
 * One check's citation, as the server resolved it.
 *
 * Echoed back so a submitter learns whether the handle they gave actually held. Without it the
 * only signal a submission carries is "no error", and "my citation resolved" and "my citation was
 * tolerated because a sibling one resolved" would look identical from the outside.
 */
export class TaskEvidenceCitationDto {
  kind!: EvidenceCheckKind;
  ref!: string;
  resolved!: boolean;
  reason!: string | null;
  /** The cited row in words — the tool's name and the command it ran — or null when the ref is
   *  already the readable thing, which is every kind but TOOL_CALL and every citation that did
   *  not resolve. */
  label!: string | null;
  /** A resolved FILE citation only: the bytes it is bound to. */
  sha256?: string;
  /** A resolved FILE citation of an image only: its size in pixels. */
  width?: number;
  height?: number;
}

/** The stated criterion the envelope named, and whether it still reads that way. */
export class TaskEvidenceCriterionMatchDto {
  key!: string;
  text!: string;
  matchesLive!: boolean;
}

/** The shared REST/runner/CLI/MCP read shape; every provenance and version field is required. */
export class TaskCompletionEvidenceDto {
  @IsPublicId()
  id!: string;
  @IsPublicId()
  taskId!: string;
  actorType!: CreatorType;
  @IsPublicId()
  actorId!: string;
  submittedAt!: Date;
  @IsPublicId()
  sourceSessionId!: string;
  @IsOptional()
  @IsPublicId()
  sourceAttemptId!: string | null;
  criterionRevision!: string;
  criterion!: Record<string, unknown>;
  evidence!: Record<string, unknown>;
  evidenceDigest!: string;
  revision!: string;
  idempotencyKeys!: string[];
  legacyImport!: TaskLegacyEvidenceImportDto | null;
  /** The revision's one decision once it has been answered, note included; null before that. */
  decision!: TaskEvidenceRevisionDecisionDto | null;
  /**
   * What this submission's citations resolved to, one per `evidence.checks` entry and in that
   * order. On a submit receipt — including a replayed one — as of the submission. On a list read,
   * for every revision with a checks envelope, as of the read: the judge has to see which handles
   * still hold (a TOOL_CALL's `bgj_…` included, which it cannot read with bg_output), and a row
   * deleted since submission reads as unresolved with its reason. A file's citation also says what
   * the file is (docs/drive-design.md §2.4). Null only for a stored evidence object that is
   * not a checks envelope (a legacy import).
   */
  citations!: TaskEvidenceCitationDto[] | null;
  criterionMatch!: TaskEvidenceCriterionMatchDto | null;
}

/**
 * One independent session's decision about one evidence revision, over runner/CLI/MCP.
 *
 * The deciding Session comes from the authenticated execution header, exactly as the source
 * Session does on a submission: a decision whose author is a caller-editable field would be a
 * decision anybody could attribute to a session that never made it, and the independence check is
 * the whole value of this door.
 */
export class DecideRunnerTaskEvidenceDto {
  @IsIn([...EVIDENCE_DECISIONS])
  decision!: EvidenceDecisionValue;

  /**
   * Which revision is being answered. Required, and compared against the task's latest — this is
   * the compare-and-set, so there is deliberately no "the current one" spelling for it.
   */
  @IsString()
  @Matches(/^\d{1,19}$/)
  evidenceRevision!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4_000)
  note?: string;
}

/**
 * The same decision, over the user-authenticated REST door the app's rail presses.
 *
 * The one added field is the whole reason this class exists separately: over the runner protocol
 * the deciding Session is the authenticated execution header, and a browser has no such header. So
 * it is NAMED here — and it is checked, not trusted. The service asks the same question of it that
 * it asks of the runner's: a session of this owner that did not run this task and did not submit
 * this evidence. The account owner therefore gets no shorter path than a coordinator does; they
 * both press one button that reaches one door, and a person with no session to answer FROM cannot
 * answer at all.
 */
export class DecideTaskEvidenceDto extends DecideRunnerTaskEvidenceDto {
  @IsPublicId()
  decidingSessionId!: string;
  /** Deliver the owner's words untranslated: the "Send as written" of an answer refused 422 TRANSLATION_FAILED. */
  @IsOptional() @IsBoolean() sendAsWritten?: boolean;
}

/**
 * The account owner's decision about an OWNER_CONFIRMED task: Confirm done, or Send back with the
 * reason that is delivered to the run's session as their next message. The same body reaches the
 * runner protocol's route only to be refused there (`task-owner-confirmation.ts`).
 */
export class DecideOwnerConfirmationDto {
  @IsIn([...OWNER_DECISIONS])
  decision!: OwnerDecisionValue;

  /**
   * The confirmation request the card was drawn for, exactly as `GET .../owner-confirmation`
   * returned it; omitted or null for a press that answers no run. Compared at the door with the
   * request waiting now. A raw UUID, as every `requestId` on this API is.
   */
  @IsOptional()
  @IsUUID('all')
  requestId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_OWNER_DECISION_NOTE_CHARS)
  note?: string;

  /**
   * The REVIEW record the card drew as the request's current review, or null when it drew none
   * (docs/owner-confirmation-review-contract.md §7 Q3). A client that knows about reviews always sends
   * this key; one that leaves it out predates them, and is never refused on a review's account.
   */
  @IsOptional()
  @IsPublicId()
  reviewRecordId?: string | null;

  /**
   * The owner's answers to that review's questions: `{ key, option?, text? }` each, checked against
   * the review by the service (Q3), which is also what refuses a malformed one with 400.
   */
  @IsOptional()
  @IsArray()
  answers?: Array<{ key: string; option?: number | null; text?: string | null }>;
  /** Deliver the owner's words untranslated: the "Send as written" of an answer refused 422 TRANSLATION_FAILED. */
  @IsOptional() @IsBoolean() sendAsWritten?: boolean;
}

/**
 * The one decision a revision carries, as the ledger read returns it: at most one per revision
 * (`task_evidence_decision_evidence_key`), with the note a SEND_BACK was required to record — the
 * reason read back by any session, where until 2026-10-09 only the deciding session could see it.
 */
export class TaskEvidenceRevisionDecisionDto {
  decision!: EvidenceDecisionValue;
  note!: string | null;
  decidedAt!: Date;
  decidedByType!: CreatorType;
}

/** The shared read shape of one recorded decision. */
export class TaskEvidenceDecisionDto {
  @IsPublicId()
  id!: string;
  @IsPublicId()
  taskId!: string;
  @IsPublicId()
  evidenceId!: string;
  /** The revision this decision is bound to, in the spelling `task_evidence_list` returns. */
  evidenceRevision!: string;
  criterionRevision!: string;
  evidenceDigest!: string;
  decision!: EvidenceDecisionValue;
  note!: string | null;
  decidedAt!: Date;
  decidedByType!: CreatorType;
  @IsPublicId()
  decidedById!: string;
  @IsPublicId()
  decidingSessionId!: string;
}

/**
 * Unit L4: this write DECLARES that it crosses into another project.
 *
 * Presence is the declaration — §4 SC5 turns on exactly that, and it is why `HANDOFF_TASK` is an
 * operation rather than something the server infers: an inferred crossing would be satisfied by
 * accident, and "I did not realise it was another project" and "I am asking to move work between
 * two goals" would become the same request.
 *
 * It carries no authority. What it does is make the crossing askable: the server derives both ends,
 * files the question against the crossing (never against the session that asked, so it survives a
 * takeover), and refuses this write until somebody answers. The answer is the user's — or, when the
 * owner has put BOTH projects on AUTO, their own standing policy.
 */
export class TaskHandoffDto {
  /** Why this work belongs over there. Shown to whoever answers; never read by any gate. */
  @IsOptional() @IsString() @MaxLength(1_000) reason?: string;
}

/**
 * The verifier to write in the SAME call as the subject it settles.
 *
 * A task declaring the VERIFICATION-subject shape — settled by a verdict, and with no work of its
 * own to run (the two axes are `verificationSubjectShape`'s) — is settled only by a PASS another
 * task records against it. Nothing on the server files that task, so filed alone the subject is the
 * dead row this deployment has eleven of: it cannot start, and it waits for a check nobody is going
 * to write.
 *
 * Naming the check here is the whole of the repair, and it is deliberately not a second request:
 * both rows are written in one transaction, so there is no window in which the subject exists and
 * the check that settles it does not. What this object carries is what a check needs to BE one —
 * a title, and optionally the description it runs from and the workspace that runs it. Everything
 * else about the check (its criterion, its project, its link to the subject) is the relation's,
 * not the caller's.
 */
export class TaskVerificationDto {
  @IsString()
  @MinLength(1)
  title!: string;

  @IsOptional() @IsString() description?: string;

  /** The workspace that runs the check. Must be owned by the caller, like any other assignee. */
  @IsOptional() @IsPublicId() assigneeId?: string;
}

/** A condition's comparison: the operator and, except under EXIT_ZERO, the line. */
export class StartWhenCompareDto {
  @IsIn([...CONDITION_COMPARE_OPS]) op!: ConditionCompareOp;
  @IsOptional() @Type(() => Number) value?: number | null;
}

/** What the probe read when the agent ran it before filing (docs/condition-triggers-design.md §4.1, §8). */
export class StartWhenBaselineDto {
  @IsOptional() @Type(() => Number) value?: number | null;
  @IsOptional() @IsInt() exitCode?: number | null;
}

/**
 * A task's startWhen (docs/condition-triggers-design.md §6.2): the condition that starts it, in place of `runAt`.
 * The checks the decorators cannot state (one of runAt and startWhen, a line unless EXIT_ZERO, a baseline that
 * reads, an assignee) are `task-start-when.ts`'s.
 */
export class TaskStartWhenDto {
  /** The condition in words, written by the agent: "3 or more OSDs are in". */
  @IsString() @MinLength(1) @MaxLength(200) text!: string;
  /** The probe: one read-only shell command, shown verbatim on the card. */
  @IsString() @MinLength(1) @MaxLength(4000) command!: string;
  @ValidateNested() @Type(() => StartWhenCompareDto) compare!: StartWhenCompareDto;
  @IsOptional() @IsInt() @Min(0) @Max(30 * 86_400) holdSeconds?: number;
  @IsOptional() @IsInt() @Min(60) @Max(86_400) intervalSeconds?: number;
  @IsOptional() @IsInt() @Min(1) @Max(60) timeoutSeconds?: number;
  @IsOptional() @IsString() @MaxLength(16) unit?: string | null;
  /** Required: the agent ran the command and passes what it read. */
  @ValidateNested() @Type(() => StartWhenBaselineDto) baseline!: StartWhenBaselineDto;
}

/**
 * A task forked from the session making the call (SR55, docs/task-fork-from-session-design.md §2.2):
 * the snapshot `orbit mcp` took of that session's checkout. The checks are `task-fork.ts`'s.
 */
export class TaskForkDto {
  /** The session making this call — never another one (D6). */
  @IsPublicId() sessionId!: string;
  /** The snapshot commit S: the session's HEAD, or a commit over it carrying its uncommitted edits. */
  @IsString() @Matches(/^[0-9a-fA-F]{40}$/) sha!: string;
  /** The session's HEAD when the snapshot was taken. */
  @IsString() @Matches(/^[0-9a-fA-F]{40}$/) baseHead!: string;
  /** True exactly when `sha` is not `baseHead`. */
  @IsBoolean() includesUncommitted!: boolean;
  /**
   * The paths `sha` changed relative to `baseHead` (`git diff --name-only`), which the task_await
   * payload names (design §2.7 F4). Optional: a runner from before P3 sends none.
   */
  @IsOptional() @IsArray() @ArrayMaxSize(TASK_FORK_CHANGED_FILES_MAX) @IsString({ each: true })
  @MaxLength(4096, { each: true })
  changedFiles?: string[];
}

export class CreateTaskDto {
  @IsString()
  @MinLength(1)
  title!: string;

  @IsOptional() @IsString() description?: string;
  // The caller's name for THIS create (docs/orbit-agent-contract.md §5.2, gap G5): sending the same
  // key again — after a timeout, a dropped answer, or in a later turn — answers with the task the
  // first send wrote instead of writing a second one, and the same key with a different title or
  // description is refused 409. Scoped to the calling session (to the account for a person's own
  // create), so two conversations never share a key. Without it a create is deduplicated only when
  // the turn that made it is redelivered. On a batch it belongs to the batch, not to an item.
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) idempotencyKey?: string;
  // Existing owner-owned attachments to copy as task inputs, preserving their original scope.
  @IsOptional() @IsArray() @IsPublicId({ each: true }) attachmentIds?: string[];
  // The workspace assigned to execute the task. Must be owned by the caller.
  @IsOptional() @IsPublicId() assigneeId?: string;
  // The list this task belongs to. Must be owned by the caller.
  @IsOptional() @IsPublicId() listId?: string;
  // The project this task is work towards. Must be owned by the caller. Orthogonal to listId:
  // a list decides how the task runs, a project states what it is for.
  @IsOptional() @IsPublicId() projectId?: string;
  // The OPEN integration/TASK_FAILED item this task is intended to fix. The service checks the
  // item, project and responsible writer under the same transaction as the task write.
  @IsOptional() @IsPublicId() fixesOpenItemId?: string;
  // Unit L3: the coordination scope this write claims to be made under, as one opaque field
  // (`psc:v1:<projectId>:<generation>`).
  //
  // NOT a credential and not `@IsPublicId`: it contains no secret, any client can compute it, and
  // the server derives the real scope from the session row and only COMPARES. What it buys is that
  // a projectId which disagrees with the generation beside it is not representable, and that every
  // write records which coordination scope authored it. A client that sends none is scoped exactly
  // the same way (§8 CM1 — a missing token is not authorization); all it loses is the ability to
  // be told WHICH half moved when a rotation refuses it.
  @IsOptional() @IsString() @MaxLength(128) scopeToken?: string;
  // Unit L4: declare that this write crosses into another project (see TaskHandoffDto). Only
  // meaningful together with an explicit `projectId` — a crossing has to name where it is going.
  @IsOptional() @ValidateNested() @Type(() => TaskHandoffDto) handoff?: TaskHandoffDto;
  // The task this one is a part of. Must be owned by the caller and belong to the same project —
  // a subtask of work in another project is a statement no reader could act on.
  @IsOptional() @IsPublicId() parentTaskId?: string;
  // What would settle that this task is actually done.
  @IsOptional()
  @IsString()
  @MaxLength(MAX_TASK_ACCEPTANCE_CRITERIA_CHARS)
  acceptanceCriteria?: string;
  // Unit T6: which of the PROJECT's stated acceptance criteria this new work serves, as one of the
  // `key` values `project_get` returns.
  //
  // Required of a judgment session and of nobody else (`refuseTaskOpening`), which is why it is
  // optional here: a person filing work has never had to justify it to a gate, and making the
  // field mandatory at the DTO would refuse every task the product creates today.
  //
  // Migration 0232 gave it a landing place. The key itself is still not stored — it is content
  // addressed, so it changes every time somebody edits the criterion's words — but what it
  // RESOLVES to is: `Task.criterionDefinitionId` (the criterion's stable id, a live relation) and
  // `Task.criterionRevision` (what that criterion's revision was at this moment). The resolution
  // happens against the project the write lands in, so a key that named a criterion when the
  // criteria said one thing is refused, not silently dropped, after a person rewrites them.
  @IsOptional() @IsString() @MaxLength(64) criterionKey?: string;
  // SR5's escape hatch (migration 0231): this work produces no code — a rollout, a verification, a
  // piece of research — so it resolves no source and its run gets a checkout with no branch
  // (§1.1 isCodeTask); it does not decide landing, which is measured from commits. Omitted is false, which is every task there has been.
  // Declaring it here is the first statement of what the task is and needs no reason; turning an
  // existing task codeless does (UpdateTaskDto.codelessReason, `task-codeless.ts`).
  @IsOptional() @IsBoolean() codeless?: boolean;
  // §12.15 P-C2 (`task-landing-check-exempt.ts`): when this task lands on its project's branch, skip the
  // project's landing check; its own acceptance still runs. Only on a PROJECT_BRANCH line, only from the
  // project's coordinator or the owner, and only with `landingCheckExemptReason` (at most 280 characters,
  // checked by the service so the refusal carries its code).
  @IsOptional() @IsBoolean() landingCheckExempt?: boolean;
  @IsOptional() @IsString() landingCheckExemptReason?: string;
  // SR55: start this task from a snapshot of the session making the call (the runner door posts it;
  // the MCP tool calls it `forkFromSession`). Create-time only: the five columns it becomes are never
  // written again (migration 0615).
  @IsOptional() @ValidateNested() @Type(() => TaskForkDto) fork?: TaskForkDto;
  // EXECUTABLE is intentionally only this pair: one command, one expected exit code.
  @IsOptional() @IsString() acceptanceCommand?: string;
  @IsOptional() @IsInt() acceptanceExpectedExitCode?: number;
  // How long that command may run. Omitted is the runner's one-hour default, which is the only
  // budget this replaces — it buys wall-clock and decides nothing about the outcome.
  @IsOptional() @IsInt() @Min(1) @Max(MAX_TASK_ACCEPTANCE_TIMEOUT_SECONDS)
  acceptanceTimeoutSeconds?: number;
  // One ordinary completion criterion. Optional to VALIDATION only: both write doors run
  // `requireExplicitCompletionCriterion` before the service, and an omission they cannot translate
  // from an unambiguous legacy shape (the executable pair, or a VERIFICATION_PASSED policy /
  // verifier relation) is refused there rather than read as EVIDENCE_JUDGMENT. Class-validator has
  // no way to express "required unless another field implies it", which is why the requirement is
  // stated at the door and not with a decorator here.
  @IsOptional() @IsIn(TASK_COMPLETION_CRITERION_VALUES)
  completionCriterion?: TaskCompletionCriterionValue;
  // Audit material for deliberately keeping a criterion that the acceptance prose makes the
  // server question. Optional on the first attempt; a mismatch without it returns an ADVISORY.
  @IsOptional() @IsString() @MaxLength(MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS)
  completionCriterionOverrideReason?: string;
  // Why only the account owner can settle this task, for an OWNER_CONFIRMED declaration
  // (`owner-confirmation-reason.ts`). Required of a session declaring OWNER_CONFIRMED outside an
  // Automatic project — the write is refused 409 without it — and stored on the task either way.
  @IsOptional() @IsIn(OWNER_CONFIRMATION_REASON_VALUES)
  ownerConfirmationReason?: OwnerConfirmationReasonValue;
  // The one sentence that may go with that reason. Never on its own.
  @IsOptional() @IsString() @MaxLength(MAX_OWNER_CONFIRMATION_REASON_NOTE_CHARS)
  ownerConfirmationReasonNote?: string;
  // How this task's own completion is decided once it has subtasks. Omitted is MANUAL, which is
  // what every task has always been: nothing completes it but a status write. See §13.1.
  @IsOptional() @IsIn(TASK_COMPLETION_POLICY_VALUES) completionPolicy?: TaskCompletionPolicyValue;
  // The task this one exists to check (§13.2). Naming it here is what makes a verification
  // filable on purpose rather than only by the automatic verifyOnDone path — and it is the
  // precondition for everything the verdict does, since `verdict` is refused on a task that
  // verifies nothing and `VERIFICATION_PASSED` counts only checks pointed at the subject.
  //
  // The subject must be owned by the caller, must not be this task, must not itself be a
  // verification, and must be in the same project — aggregation reads one project's tasks, so a
  // check filed across that line would be one nothing can ever count.
  @IsOptional() @IsPublicId() verifiesTaskId?: string;
  // The verifier to write in the SAME call as the subject it settles, so the two rows are one
  // transaction (see TaskVerificationDto). Refused together with `verifiesTaskId`: a task that IS a
  // check cannot also be the subject to be checked — one of the two, never both.
  //
  // `POST /tasks` spells it this way; the batch door pairs its own items with `verifiesRef`, which
  // is the same link between two rows the same call writes. A batch item carrying this field is
  // refused rather than silently dropped, since dropping it would file the dead row this exists to
  // prevent.
  @IsOptional() @ValidateNested() @Type(() => TaskVerificationDto)
  verification?: TaskVerificationDto;
  // §13.6 SU7: the attempt this new task REPLACES. The successor and the link are written in one
  // transaction — the point of the field is that there is no window in which the replacement
  // exists and the thing it replaced does not know.
  //
  // Without it, recording a supersession takes two calls, and this deployment has already paid for
  // the gap between them: a fresh review was created saying "replacement for the earlier attempt"
  // in its description, the second call was never made, and the abandoned attempt was re-dispatched
  // by the control loop weeks later because nothing structured said it had been replaced.
  //
  // The predecessor must be CANCELLED or FAILED, owned by the caller, in the same project as this
  // new task, and not already replaced (SU2–SU5, plus a compare-and-set so two concurrent
  // replacements produce one winner and one 409 rather than a pointer that depends on timing).
  //
  // There is deliberately no `supersedesRef` for a task created by this same batch: SU4 refuses a
  // predecessor that has not stopped, batch-created tasks are OPEN, and a parameter that is
  // refused every time it is used is worse than one that does not exist.
  @IsOptional() @IsPublicId() supersedesTaskId?: string;
  @IsOptional() @IsDateString() dueDate?: string;
  // The earliest time this task may start automatically (ISO 8601, stored and returned UTC).
  // Omitted means unscheduled, which is what every task has always been. Distinct from dueDate on
  // purpose: that is a deadline nothing dispatches on, this is a trigger — see Task.runAt.
  //
  // One-shot. The first run actually accepted consumes it, so there is no recurrence to express
  // and no cron expression to accept.
  @IsOptional() @IsDateString() runAt?: string;
  // The condition that starts this task, in place of runAt (docs/condition-triggers-design.md §6.2): it starts once
  // when the condition fires, and the condition then ends. Refused beside runAt.
  @IsOptional() @ValidateNested() @Type(() => TaskStartWhenDto) startWhen?: TaskStartWhenDto;
  // Engine/provider/model this task's runs use, overriding the assignee workspace's own
  // (docs/provider-engine-contract.md §1.2, §3.5). The engine is the CLI that runs it (`claude`,
  // `codex`, `kimi`, `antigravity`, `opencode`, `dsh`); the provider is where its credential comes
  // from — an engine's own sign-in, OpenCode's own config, an account pool, or one of the caller's
  // enabled keys — and has to be one the engine can run. A provider alone pins the engine it runs on
  // by default (a key on its protocol's own CLI), which is what every older caller meant; an engine
  // alone leaves the credential to the run. Omitted (or null) inherits from the assignee, which is
  // the historical behaviour. The engine is checked by the service (ENGINE_UNKNOWN), not here.
  @IsOptional() @IsString() engine?: string | null;
  @IsOptional() @IsString() @MaxLength(64) provider?: string | null;
  @IsOptional() @IsString() @MaxLength(200) model?: string | null;
  // Suggested difficulty, distinct from the model pin and the engine pin.
  @IsOptional() @IsIn(TASK_MODEL_HINTS) modelHint?: TaskModelHint | null;
  @IsOptional() @IsString() @MaxLength(MAX_TASK_MODEL_HINT_REASON_CHARS)
  modelHintReason?: string | null;
  // Prerequisite task ids this new task should wait on (each must be owned by the
  // caller). The task only runs once they're all DONE.  //
  // Name the SUBJECT, not its verification task. "B waits for A to be verified" is spelled
  // `dependsOn: A`: once anything checks A, §13.3 DEP holds that edge until A's latest check has
  // actually PASSED — a check that finished DONE with a FAIL verdict does not release it, and
  // neither does re-opening the question with a new check. An edge naming the CHECK resolves to
  // the same epoch, so old plans keep working, but it reads as being about one particular run
  // when what the author meant was the work.
  @IsOptional() @IsArray() @IsPublicId({ each: true }) dependsOnTaskIds?: string[];
  // When true, every dependency edge created with this task holds dispatch until the prerequisite
  // has a merge receipt on `upstream_ref` (`main`), not merely `integration_ref` (agent-first-landing.md §5.1).
  @IsOptional() @IsBoolean() waitForUpstream?: boolean;
  // Start without a manual start once ready (default true): once all prerequisites are DONE, and —
  // for a task in a project — once the project has started, even with no prerequisites at all. A
  // task in no project that has no prerequisites is never started by this flag, however ready it
  // looks: start it with task_start, or give it a runAt.
  @IsOptional() @IsBoolean() autoRunWhenReady?: boolean;
  // Free-text grouping labels, orthogonal to listId (see Task.labels). Stored trimmed and
  // deduplicated, case as given, since filtering matches exactly.
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(TASK_LABEL_MAX_COUNT)
  @IsString({ each: true })
  @MaxLength(TASK_LABEL_MAX_LENGTH, { each: true })
  labels?: string[];
}

/** How many tasks one batch-create call may write. Mirrored in the runner's MCP tool schema. */
export const TASK_BATCH_CREATE_MAX = 50;

/**
 * How many edges one DAG proposal may rewrite.
 *
 * A cap on how much a single approval can be made to mean. Fifty is well past any restructure a
 * person reads and judges in one card; past that the honest description of what they are doing is
 * clicking approve on a number rather than on a change.
 */
export const MAX_DAG_OPS = 50;

/** How many task titles a batch-create approval card shows before it starts counting instead. */
export const DAG_PREVIEW_TITLES = 12;

export class CreateTaskBatchItemDto extends CreateTaskDto {
  // Caller-supplied label for THIS item, used only to wire the batch together internally — its
  // dependencies (dependsOnRefs) and its subtasks (parentRef) — since the real ids don't exist
  // yet. Never stored.
  @IsOptional() @IsString() @MinLength(1) @MaxLength(64) ref?: string;

  // Prerequisites created by this same batch, addressed by their `ref`. Each must belong to an
  // EARLIER item, which keeps the batch acyclic by construction. Adds to dependsOnTaskIds,
  // which stays reserved for tasks that already exist.
  @IsOptional() @IsArray() @IsString({ each: true }) dependsOnRefs?: string[];

  // The parent this item is a part of, created by this same batch and addressed by its `ref` —
  // what lets a decomposition land in one call, since the parent's id does not exist yet. Must
  // name an EARLIER item, which is both what makes the id available by the time this row is
  // written and what keeps the tree acyclic by construction. Mutually exclusive with
  // parentTaskId, which stays reserved for a parent that already exists: naming both is naming
  // two parents.
  @IsOptional() @IsString() @MinLength(1) @MaxLength(64) parentRef?: string;

  // The subject this item verifies, created by this same batch and addressed by its `ref`. Same
  // backward-only rule as the two above, and mutually exclusive with verifiesTaskId for the same
  // reason parentRef is with parentTaskId: naming both names two subjects.
  //
  // It exists so a phase and the check on that phase land in ONE all-or-nothing write. Filed as
  // two calls instead, the window between them is a phase whose completion policy is
  // VERIFICATION_PASSED with nothing pointed at it — a parent that can never complete.
  @IsOptional() @IsString() @MinLength(1) @MaxLength(64) verifiesRef?: string;
}

export class CreateTasksBatchDto {
  // Created in order, all-or-nothing: if any item is invalid, no task is written.
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(TASK_BATCH_CREATE_MAX)
  @ValidateNested({ each: true })
  @Type(() => CreateTaskBatchItemDto)
  tasks!: CreateTaskBatchItemDto[];

  /**
   * Unit L7: judge this plan and write none of it.
   *
   * The same admission, the same preflight, the same order — and then it stops, returning where
   * every item would land (project id, title, status, acceptance epoch), every finding including
   * the warnings a refusal body leaves out, and how many rows the real call would add. A batch
   * create is the most consequential thing an agent does here and the least visible: the request is
   * fifty titles and the result is a graph of work filed against somebody's goals.
   *
   * Writes nothing at all, including the QUESTION a crossing would otherwise file: a dry run that
   * declared a handoff would have a preview leaving a pending approval behind it. A crossing with
   * no answer yet is reported as the refusal it is, which is what a reader wants to know before
   * they submit rather than after.
   */
  @IsOptional() @IsBoolean() dryRun?: boolean;

  /**
   * The caller's name for this batch, as `idempotencyKey` is for a single create: the same key sent
   * again answers with the rows the first send wrote, item for item, instead of writing the plan a
   * second time. Each item is keyed by the batch's key and its position, so the same key with a
   * changed item is refused 409. An item may not carry a key of its own.
   */
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) idempotencyKey?: string;
}

export class DagOpDto {
  @IsIn(['add', 'remove']) op!: 'add' | 'remove';
  /** The dependent. Must belong to the list being restructured. */
  @IsPublicId() taskId!: string;
  /** The prerequisite. May live in another list — cross-list waits are an ordinary shape. */
  @IsPublicId() dependsOnTaskId!: string;
  /** When true (on `add`), hold dispatch until the prerequisite lands on `upstream_ref` (`main`). */
  @IsOptional() @IsBoolean() waitForUpstream?: boolean;
}

export class ProposeDagDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_DAG_OPS)
  @ValidateNested({ each: true })
  @Type(() => DagOpDto)
  ops!: DagOpDto[];
  /** Why, carried onto the approval card. The reason a human can judge the change at all. */
  @IsOptional() @IsString() @MaxLength(2000) note?: string;
}

export class UpdateTaskDto {
  @IsOptional() @IsString() @MinLength(1) title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsIn(TASK_STATUSES) status?: TaskStatus;
  // null clears the assignment; a string (re)assigns to that workspace.
  @IsOptional() @IsPublicId() assigneeId?: string | null;
  // null detaches from its list; a string (re)assigns to that list.
  @IsOptional() @IsPublicId() listId?: string | null;
  // null detaches from its project; a string (re)files it under that project. Rejected when it
  // would leave this task in a different project from its parent or its subtasks — see
  // TasksService.assertHierarchyConsistent.
  @IsOptional() @IsPublicId() projectId?: string | null;
  // Omit to preserve the link, pass an id to attach a concrete fix, or null to detach it.
  @IsOptional() @IsPublicId() fixesOpenItemId?: string | null;
  // See CreateTaskDto.scopeToken. Compared, never trusted.
  @IsOptional() @IsString() @MaxLength(128) scopeToken?: string;
  // Unit L4: declare that this write crosses into another project (see TaskHandoffDto). Only
  // meaningful together with an explicit `projectId` — a crossing has to name where it is going.
  @IsOptional() @ValidateNested() @Type(() => TaskHandoffDto) handoff?: TaskHandoffDto;
  // null detaches from its parent; a string makes this task part of that one. Rejected for a
  // self-parent, for a cycle, and across projects.
  @IsOptional() @IsPublicId() parentTaskId?: string | null;
  // null clears the criteria; a string replaces them.
  @IsOptional()
  @IsString()
  @MaxLength(MAX_TASK_ACCEPTANCE_CRITERIA_CHARS)
  acceptanceCriteria?: string | null;
  // Migration 0232's declaration, on the edit door: which of the PROJECT's stated acceptance
  // criteria this work serves, as one of the `key` values `project_get` returns.
  //
  // Three-state like the links below — omit to leave the declaration alone, null to take it back
  // (the work stays, the relation goes), a key to declare or correct one — and nullable unlike
  // CreateTaskDto's, where there is no existing value to clear. Writing a key always stamps the
  // criterion's CURRENT revision: the declaration is being made now, and letting a caller name a
  // revision they never read would turn a stale declaration into a mark that a re-PATCH could
  // switch off without anybody re-reading anything.
  //
  // It exists because a declaration made at create time was frozen there. Work filed before its
  // criterion existed could never be attached to it, work that was re-scoped could never be
  // re-pointed, and the one remedy a stale declaration names — read the criterion again and
  // declare again — was the one thing no caller could perform. The alternative on offer was
  // deleting the task and filing it afresh, which is the detachment 0232 refused to automate.
  @IsOptional() @IsString() @MaxLength(64) criterionKey?: string | null;
  // SR5's declaration on the edit door (`task-codeless.ts`): true declares that it produces no code
  // (it does not decide landing), false takes that back. Omit to leave it. Turning a task codeless
  // needs `codelessReason` in the same request and is refused outright for a task that already has
  // commits of its own; re-sending the value it has, or taking the declaration back, needs nothing.
  @IsOptional() @IsBoolean() codeless?: boolean;
  // Why this edit turns the task codeless. Read only when it does — stored beside the declaration
  // (`task.codeless_reason`), and cleared when the declaration is taken back.
  @IsOptional() @IsString() @MaxLength(MAX_TASK_CODELESS_REASON_CHARS) codelessReason?: string;
  // §12.15 P-C2 on the edit door: true exempts this task from its project's landing check and needs
  // `landingCheckExemptReason` in the same request; false takes it back and clears the reason. A reason
  // alone replaces the one an exempt task carries. Omit both to leave it.
  @IsOptional() @IsBoolean() landingCheckExempt?: boolean;
  @IsOptional() @IsString() landingCheckExemptReason?: string;
  // Null/null clears EXECUTABLE's evidence fields; omission preserves the stored values.
  @IsOptional() @IsString() acceptanceCommand?: string | null;
  @IsOptional() @IsInt() acceptanceExpectedExitCode?: number | null;
  // Three-state: omitted preserves the stored budget, null returns the task to the runner's
  // default, a number replaces it.
  @IsOptional() @IsInt() @Min(1) @Max(MAX_TASK_ACCEPTANCE_TIMEOUT_SECONDS)
  acceptanceTimeoutSeconds?: number | null;
  // Omit to preserve it. A criterion is never nullable: EVIDENCE_JUDGMENT is the explicit normal
  // choice rather than clearing the field or escalating after another criterion failed.
  @IsOptional() @IsIn(TASK_COMPLETION_CRITERION_VALUES)
  completionCriterion?: TaskCompletionCriterionValue;
  // Why this edit CHANGES the criterion. Required exactly when the write lands on a different
  // criterion than the one stored, and read on this door for nothing else: an edit that leaves the
  // criterion where it is has no change to explain, so a reason sent with one is not stored.
  //
  // Rewriting what counts as done is the cheapest way around a completion decision, and until this
  // field reached the edit door it cost nothing and left nothing (`updatedAt` only). It is still
  // allowed — a mis-declared criterion is common, and one that cannot be corrected is a deadlock —
  // but it is now recorded, beside the criterion being left behind.
  @IsOptional() @IsString() @MaxLength(MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS)
  completionCriterionOverrideReason?: string;
  // See CreateTaskDto.ownerConfirmationReason. Three-state: omit to keep the stored reason, null to
  // clear it together with its sentence, a value to (re)state it. Asked of a session's write only
  // when it moves the criterion, the project or the criterion served, as the 09-29 rule is; a write
  // that takes the task off OWNER_CONFIRMED clears both on its own.
  @IsOptional() @IsIn(OWNER_CONFIRMATION_REASON_VALUES)
  ownerConfirmationReason?: OwnerConfirmationReasonValue | null;
  @IsOptional() @IsString() @MaxLength(MAX_OWNER_CONFIRMATION_REASON_NOTE_CHARS)
  ownerConfirmationReasonNote?: string | null;
  @IsOptional() @IsDateString() dueDate?: string | null;
  // Three-state like dueDate above: omit to keep the current schedule, null to cancel it, an ISO
  // instant to (re)schedule. Rescheduling a task whose dispatch is in flight is safe — the
  // consumption is a compare-and-set on the instant it read, so this write wins rather than being
  // cleared by the run it raced.
  @IsOptional() @IsDateString() runAt?: string | null;
  // null goes back to inheriting the assignee workspace's engine/provider/model; a string pins this
  // task's runs to that engine / provider / model id. Omit to leave the current pin alone. A provider
  // named without an engine pins the engine it runs on by default; an engine named alone keeps the
  // provider pin, which then has to be one that engine runs (CreateTaskDto.engine).
  @IsOptional() @IsString() engine?: string | null;
  @IsOptional() @IsString() @MaxLength(64) provider?: string | null;
  @IsOptional() @IsString() @MaxLength(200) model?: string | null;
  // Three-state for each field: omitted preserves it, a value replaces it, null clears it.
  @IsOptional() @IsIn(TASK_MODEL_HINTS) modelHint?: TaskModelHint | null;
  @IsOptional() @IsString() @MaxLength(MAX_TASK_MODEL_HINT_REASON_CHARS)
  modelHintReason?: string | null;
  // Full replacement for this task's prerequisites. Omit to keep them unchanged;
  // pass [] to clear them all.  //
  // Name the SUBJECT, not its verification task. "B waits for A to be verified" is spelled
  // `dependsOn: A`: once anything checks A, §13.3 DEP holds that edge until A's latest check has
  // actually PASSED — a check that finished DONE with a FAIL verdict does not release it, and
  // neither does re-opening the question with a new check. An edge naming the CHECK resolves to
  // the same epoch, so old plans keep working, but it reads as being about one particular run
  // when what the author meant was the work.
  @ValidateIf((_dto, value) => value !== undefined)
  @IsArray()
  @IsPublicId({ each: true })
  dependsOnTaskIds?: string[];
  // When set alongside `dependsOnTaskIds`, stamps `wait_for_upstream` on the replaced edges.
  @IsOptional() @IsBoolean() waitForUpstream?: boolean;
  // Auto-run once all prerequisites are DONE. A task in no project that has no prerequisites is
  // never started by this flag, however ready it looks: start it with task_start, or give it a runAt.
  @IsOptional() @IsBoolean() autoRunWhenReady?: boolean;
  // Which of its list's ready tasks takes the list's next free slot: higher first, equal priorities
  // in the order they already had (see Task.priority). Omit to keep it; null returns it to the
  // default, 0, which is also what an explicit 0 does — the column is never empty.
  @IsOptional() @IsInt() @Min(TASK_PRIORITY_MIN) @Max(TASK_PRIORITY_MAX)
  priority?: number | null;
  // How this task's completion is decided. Switching to MANUAL stops aggregation without undoing
  // whatever it last concluded; switching away from it hands the status to the subtasks.
  @IsOptional() @IsIn(TASK_COMPLETION_POLICY_VALUES) completionPolicy?: TaskCompletionPolicyValue;
  // The task this one exists to check. Three-state: omit to leave the relation alone, null to
  // detach it, an id to point this task at that subject. Refused once this task has concluded
  // anything (§13.2 V7): the consequences already applied are keyed on (verifier, revision) and
  // name the subject they were about, so re-pointing afterwards would leave the ledger asserting
  // a conclusion about a task the verifier no longer checks. File a new verification instead.
  @IsOptional() @IsPublicId() verifiesTaskId?: string | null;
  // The later attempt that replaced this one (§13.6). Three-state like the links above: omit to
  // leave it alone, null to unlink, an id to record that this attempt was superseded. Only a
  // CANCELLED or FAILED task may name one, the successor must be in the same project, and linking
  // writes nothing to `status` — the original outcome is the fact being kept.
  @IsOptional() @IsPublicId() supersededByTaskId?: string | null;
  // Why this task stopped, when its status alone does not say. Setting a successor implies
  // 'SUPERSEDED' and needs no explicit value; 'ABANDONED' is for the other case, a task dropped
  // with nothing replacing it.
  @ValidateIf((_dto, value) => value !== null)
  @IsOptional()
  @IsIn(TASK_TERMINAL_REASON_VALUES)
  terminalReason?: TaskTerminalReason | null;
  // This verification task's conclusion about its subject. Three-state like the pins above: omit
  // to leave it alone, null to revoke it, a value to record it. Only a task that names a subject
  // (verifiesTaskId) can carry one, and a revoked PASS reopens whatever it had completed.
  @ValidateIf((_dto, value) => value !== null)
  @IsOptional()
  @IsIn(TASK_VERDICT_VALUES)
  verdict?: TaskVerdictValue | null;
  // Full replacement for this task's labels, like dependsOnTaskIds above: omit to leave them
  // alone, pass [] to clear them.
  @ValidateIf((_dto, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(TASK_LABEL_MAX_COUNT)
  @IsString({ each: true })
  @MaxLength(TASK_LABEL_MAX_LENGTH, { each: true })
  labels?: string[];
}

export class AddDependencyDto {
  // The prerequisite task this task should wait on. Must be owned by the caller, differ
  // from the task itself, and not introduce a dependency cycle.  //
  // Name the SUBJECT, not its verification task. "B waits for A to be verified" is spelled
  // `dependsOn: A`: once anything checks A, §13.3 DEP holds that edge until A's latest check has
  // actually PASSED — a check that finished DONE with a FAIL verdict does not release it, and
  // neither does re-opening the question with a new check. An edge naming the CHECK resolves to
  // the same epoch, so old plans keep working, but it reads as being about one particular run
  // when what the author meant was the work.
  @IsPublicId() dependsOnTaskId!: string;
  // When true, J9 holds this dependent until the prerequisite lands on `upstream_ref` (`main`)
  // instead of releasing on `integration_ref` (`refs/heads/project/<slug>`). Defaults to false.
  @IsOptional() @IsBoolean() waitForUpstream?: boolean;
}

export class ExpandDependencyGraphDto {
  /** The visible task whose prerequisite or dependent branch should be expanded. */
  @IsPublicId() anchorTaskId!: string;

  @IsIn(['prerequisites', 'dependents'])
  direction!: 'prerequisites' | 'dependents';

  /** Every task node currently present in the client snapshot. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsPublicId({ each: true })
  knownTaskIds!: string[];

  /**
   * Direct neighbors whose anchor-side edge is already present. This is deliberately
   * separate from knownTaskIds: a diamond can make a node visible through another
   * branch before this anchor's edge has been loaded.
   */
  @IsArray()
  @ArrayMaxSize(1000)
  @IsPublicId({ each: true })
  loadedNeighborTaskIds!: string[];

  @IsOptional() @IsInt() @Min(1) @Max(100) limit?: number;

  /** Opaque branch token returned by dependency-graph or the previous expansion. */
  @IsString() @MinLength(1) cursor!: string;
}

export class RefreshDependencyGraphNodesDto {
  /** Current client snapshot ids; duplicates are collapsed by TasksService. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @IsPublicId({ each: true })
  taskIds!: string[];
}

/**
 * The id of one PRESS of a run button, or of one tool invocation — never of the run it starts.
 *
 * Two calls carrying the same one are ONE request: the Session a task run writes is named after
 * this token, so a client that retries a POST it never got an answer to gets back the Session its
 * first attempt created, whatever status that run has reached by then, instead of starting a second
 * one or being refused.
 *
 * Optional, and a caller that sends none is not refused: the server mints one, which still makes
 * two doors racing over one task collapse onto a single run. What it cannot do is make a RETRY the
 * same request — a token the caller never received is one it cannot send again — so a client that
 * wants that property has to name its own press. Same field, same spelling and same reasoning as
 * `TriggerProjectCoordinatorDto.triggerId`.
 */
export class RunTaskDto {
  @IsOptional() @IsPublicId() triggerId?: string;
}

/** How many tasks one press of the bulk Run may name. See the field's own note. */
export const BATCH_EXECUTE_MAX_TASKS = 200;

export class BatchExecuteDto {
  // The tasks to run. Tasks without a responsible workspace / bound runner are skipped
  // server-side rather than failing the batch.
  //
  // Bounded, and the bound is a correctness one rather than a courtesy: one press is evaluated
  // under a LEASE (0137), and a press whose dispatch loop can run for longer than the lease is one
  // a takeover can join halfway through. The cap keeps the work inside a renewable lease's reach —
  // and the loop re-proves its lease before every item, so a press that still outlives it stops
  // instead of applying effects beside its successor.
  @IsArray() @ArrayMaxSize(BATCH_EXECUTE_MAX_TASKS) @IsPublicId({ each: true }) taskIds!: string[];

  // When set, caps how many of THIS batch's tasks run at once. It applies only to this
  // batch (the claim queue gates the batch's live sessions on it) and never touches any
  // runner's persistent max_concurrent — independent of the per-runner cap. Rest queue.
  @IsOptional() @IsInt() @Min(1) maxConcurrent?: number;

  /** This press's identity, exactly as on `RunTaskDto` — one press, one run per task in it. */
  @IsOptional() @IsPublicId() triggerId?: string;
}

export class BatchStopDto {
  // The tasks whose in-flight session (running or queued) should be cancelled. Tasks
  // with no stoppable session are silently no-ops.
  @IsArray() @IsPublicId({ each: true }) taskIds!: string[];
}

export class BatchDeleteDto {
  // Hard-delete the caller's matching tasks. Unknown and cross-tenant ids are ignored;
  // duplicates are collapsed by TasksService before reaching PostgreSQL.
  @IsArray() @IsPublicId({ each: true }) taskIds!: string[];
}

export class BatchAssignDto {
  @IsArray() @IsPublicId({ each: true }) taskIds!: string[];

  // The workspace to set as responsible for every selected task; null clears the assignment.
  @IsOptional() @IsPublicId() assigneeId?: string | null;
}

/**
 * How many rows one batch-pin statement writes before the next statement runs.
 *
 * A cap on how long one statement holds row locks, and nothing else — the write is one statement
 * per chunk, each in its own transaction under the owner mutex, so the whole selection is written
 * while never holding more than this many task rows at once. A single statement over a whole
 * project was measured in the same shape as the incident this door exists to avoid: a fanout
 * `UPDATE task ... WHERE project_id = …` held 109,874 rows for 648 s (2026-09-19 01:36).
 */
export const TASK_BATCH_PIN_CHUNK = 500;

/**
 * Re-pin many tasks at once. The gate for "change the provider/model of every task in this
 * project", which until now could only be spelled as one `PATCH /tasks/:id` per row — 109,875
 * round trips and as many non-HOT heap tuples for one project.
 *
 * `taskIds` and the filter narrow each other rather than excluding each other: a caller that names
 * both gets the intersection. At least one of them is required, and the service refuses a request
 * that names none of them rather than reading it as "every task this owner has".
 *
 * `engine`/`provider`/`model` are three-state exactly as on `UpdateTaskDto`: omitted leaves the
 * current pin alone, null returns the task to inheriting its assignee workspace's, a string pins it.
 * Naming none is refused — the request would write nothing. A provider is checked once, against the
 * engine it is written with; an engine written alone is checked against every provider pin the
 * selection already holds, and the whole batch is refused when one of them cannot run on it.
 */
export class BatchPinTasksDto {
  @IsOptional() @IsArray() @ArrayMinSize(1) @IsPublicId({ each: true }) taskIds?: string[];
  @IsOptional() @IsPublicId() projectId?: string;
  @IsOptional() @IsPublicId() listId?: string;
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(TASK_LABEL_MAX_LENGTH, { each: true })
  labels?: string[];
  @IsOptional() @IsString() engine?: string | null;
  @IsOptional() @IsString() @MaxLength(64) provider?: string | null;
  @IsOptional() @IsString() @MaxLength(200) model?: string | null;
}

/**
 * A structured progress report (`TaskProgressService.report`): each field named replaces that field and
 * `null` clears it. Only the shapes are held here; the ranges, and what the fields add up to, are the
 * service's to refuse, so a caller that is not an HTTP request meets the same rules.
 */
export class ReportTaskProgressDto {
  @IsOptional() @IsString() phase?: string | null;
  @IsOptional() @IsInt() current?: number | null;
  @IsOptional() @IsInt() total?: number | null;
  @IsOptional() @IsString() message?: string | null;
  @IsOptional() @IsInt() expectedRevision?: number;
}

export class CreateTaskCommentDto {
  @IsString()
  @MinLength(1)
  body!: string;

  // Workspace ids @-mentioned in the comment. Each owned workspace is notified and triggered
  // on this task; unknown/non-owned ids are silently dropped (see TasksService).
  @IsOptional() @IsArray() @IsPublicId({ each: true }) mentions?: string[];
}
