import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsBoolean,
  IsDateString,
  IsDefined,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  LANDING_AUTHORITIES,
  MAX_LANDING_POLICY_REASON,
  MAX_LANDING_POLICY_TEXT,
  PROJECT_RULING_LIMITS,
  ProjectStatus,
  type AcceptedGap,
  type CoordinatorHandoffSuccessor,
  type DeliveryMode,
  type DoneRequestGap,
  type HardGuardrailSpec,
  type LandingAuthority,
  type LandingPolicyChangeFiling,
  type MoveCriterionRequestBody,
  type ProjectDoneRequestDeclineBody,
  type ProjectDoneRequestBody,
  type ProjectLandingPolicyInput,
  type ProjectStartRequestBody,
  type RequestProjectDoneBody,
  type StartProjectRequestBody,
  type UpdateProjectLandingPolicyBody,
} from '@orbit/shared';
import { IsPublicId } from '../common/public-id';
import { MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS } from '../tasks/task-criterion-shape-advice';
import { CRITERION_SATISFIED_BY, type CriterionSatisfiedByValue } from './project-criterion-confirmation';
import { MAX_BLOCKER_RESOLUTION_REASON_CHARS } from './project-blocker-resolution';
import { MAX_OPEN_ITEM_RESOLUTION_NOTE, MAX_QUESTION_CHARS } from './project-open-item';
import { MAX_INTEGRATION_ABANDON_REASON } from './project-integration-abandon';
import { MAX_INTEGRATION_RETRY_REASON } from './project-integration-retry';
import { MAX_INTEGRATION_SKIP_REASON } from './project-integration-skip-check';
import { MAX_START_REQUEST_WHY } from './project-start-request';
import {
  MAX_DONE_REQUEST_EVIDENCE_REF,
  MAX_DONE_REQUEST_EVIDENCE_REFS,
  MAX_DONE_REQUEST_DECLINE_NOTE,
  MAX_DONE_REQUEST_GAPS,
  MAX_DONE_REQUEST_GAP_TEXT,
  MAX_DONE_REQUEST_GAP_TITLE,
  MAX_DONE_REQUEST_JUDGMENT,
} from './project-done-request';
import type { IntegrationLine, IntegrationSettings } from './project-integration-line';

const PROJECT_STATUSES = Object.values(ProjectStatus);

/**
 * Bounds on a project's prose fields.
 *
 * Same reasoning as `MAX_TASK_LIST_INSTRUCTIONS_CHARS`, and the same number for `instructions`:
 * these are meant to be spliced into a prompt eventually, and an oversized value accepted here
 * would fail far from the edit that caused it. `goal` and `acceptanceCriteria` are capped lower
 * because a goal that needs four thousand characters is not a goal — it is the project.
 */
export const MAX_PROJECT_INSTRUCTIONS_CHARS = 10_000;
export const MAX_PROJECT_BRIEF_CHARS = 10_000;
export const MAX_PROJECT_GOAL_CHARS = 4_000;
export const MAX_PROJECT_ACCEPTANCE_CRITERIA_CHARS = 4_000;
export const MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS = 100;
export const MAX_PROJECT_ACCEPTANCE_VERIFICATION_METHOD_CHARS = 4_000;

/**
 * Bounds on the two budgets.
 *
 * Both are the owner's own numbers, so the bounds are generous rather than opinionated — they are
 * here to catch the value nobody meant (a pasted timestamp, an extra zero) at the edit that made
 * it, instead of letting it be stored as a limit that never limits anything. A cap of one is the
 * lowest that still admits work; zero would spell "run nothing", which is what pausing the project
 * already spells, with a state a reader can tell apart.
 */
export const MAX_PROJECT_CONCURRENT_TASKS = 100;
export const MAX_PROJECT_SESSION_BUDGET_PER_DAY = 10_000;

/**
 * A `configRevision` as it travels: decimal digits, no sign, no separators.
 *
 * It is a `bigint` column and it is served as a STRING for that reason, so the validator has to be
 * a string one. `@IsInt()` would silently cap the value a caller can express at 2^53 and reject
 * the exact spelling the read endpoint hands them.
 */
export const CONFIG_REVISION_PATTERN = /^\d{1,20}$/;

export const SHA256_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Validate this field when the caller SENT it — including when what they sent was `null`.
 *
 * `@IsOptional()` skips `undefined` and `null` alike, which is right for a field whose `null`
 * means "clear it" and wrong for one whose column is NOT NULL: the value sails past every
 * validator on the property and reaches Prisma, which rejects it as a client validation error
 * with no status and no code — a 500 for a request that was simply invalid (validation 04, P1-05).
 *
 * Omission stays optional, which is the distinction being drawn: not sending a field means "leave
 * it alone", sending `null` means "make it null", and only the second is a claim about the value.
 * A field that CAN be nulled (`sessionBudgetPerDay`, the prose fields) keeps `@IsOptional()`.
 */
function IsSent(): PropertyDecorator {
  return ValidateIf((_object, value) => value !== undefined);
}

/** The four names a project criterion no longer accepts, in the order the model declared them. */
export const REMOVED_CRITERION_WIRING_FIELDS = [
  'completionCriterion',
  'acceptanceCommand',
  'acceptanceExpectedExitCode',
  'evidenceTaskId',
] as const;

/**
 * Why a project criterion refuses one of the four fields migration 0233 dropped.
 *
 * One sentence, and it has to carry two things: that the field is GONE rather than optional, and
 * where the relation it expressed lives now. A criterion no longer points at the work that serves
 * it — the work points at the criterion (`Task.criterionDefinitionId`, migration 0232), and
 * whether a criterion is satisfied is derived from that side.
 */
export function removedCriterionWiring(field: string): string {
  return `acceptance criterion ${field} was removed by migration 0233: a criterion states text `
    + 'and verificationMethod, and the work that serves it declares the criterion '
    + '(task.criterionDefinitionId) rather than the criterion naming the work';
}

/** One structurally bounded project-level criterion. A criterion is deliberately one physical
 * line in this compatibility phase: the legacy text projection can round-trip it without turning
 * a continuation line into a second criterion. Inline Markdown remains valid. */
export class CreateProjectAcceptanceCriterionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PROJECT_ACCEPTANCE_CRITERIA_CHARS)
  @Matches(/^[^\r\n]+$/u, { message: 'criterion text must be one line' })
  text!: string;

  /** How a reader can decide whether this assertion holds. Required independently of the
   * assertion so a code comment, rationale or introductory sentence cannot masquerade as the
   * evidence needed to judge it. */
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_PROJECT_ACCEPTANCE_VERIFICATION_METHOD_CHARS)
  @Matches(/\S/u, { message: 'criterion verificationMethod must not be blank' })
  verificationMethod!: string;

  /** The advisory override audit a Task declaration also carries. Since migration 0233 removed
   * `completionCriterion` from a project criterion, nothing on this shape evaluates the N23
   * advisory any more; the field is still accepted and stored, and whether an audit for a
   * declaration that no longer exists should be kept is the account owner's call, not this DTO's. */
  @IsOptional() @IsString() @MaxLength(MAX_TASK_CRITERION_OVERRIDE_REASON_CHARS)
  completionCriterionOverrideReason?: string;

  /** How this criterion is met (migration 0545): `TASKS`, by the work filed under it (the
   * default), or `CONFIRMATION`, by the owner, the coordinator or an Agent check saying it holds.
   * Omitted on an update keeps the criterion's current mode. A change of mode is a change of
   * meaning: it is held for the owner like a rewording, and bumps the criterion's revision. */
  @IsOptional() @IsIn(CRITERION_SATISFIED_BY)
  satisfiedBy?: CriterionSatisfiedByValue;

  // ── The four wiring fields migration 0233 removed ────────────────────────────────────────────
  // Declared, rather than simply deleted, and that difference is the whole point of declaring
  // them. The global pipe runs `whitelist: true` with `forbidNonWhitelisted: false`, so a property
  // with no validation metadata is silently STRIPPED: a caller who kept sending `evidenceTaskId`
  // would get 200 back and never learn that the wiring it names is gone. `@Equals(undefined)`
  // keeps the property visible to the pipe and fails the moment it carries anything at all,
  // including an explicit `null`, so "we no longer store this" is answered as a refusal rather
  // than as a shrug.
  @Equals(undefined, { message: removedCriterionWiring('completionCriterion') })
  completionCriterion?: never;

  @Equals(undefined, { message: removedCriterionWiring('acceptanceCommand') })
  acceptanceCommand?: never;

  @Equals(undefined, { message: removedCriterionWiring('acceptanceExpectedExitCode') })
  acceptanceExpectedExitCode?: never;

  @Equals(undefined, { message: removedCriterionWiring('evidenceTaskId') })
  evidenceTaskId?: never;
}

/** Stable ids are accepted only on update. Omit one to add a new criterion; retain one returned by
 * project_get to edit or reorder that definition without replacing its identity. */
export class UpdateProjectAcceptanceCriterionDto extends CreateProjectAcceptanceCriterionDto {
  @IsOptional() @IsPublicId() id?: string;
}

const INTEGRATION_LINES: readonly IntegrationLine[] = ['MAIN', 'PROJECT_BRANCH'];
const DELIVERY_MODES: readonly DeliveryMode[] = ['PLATFORM', 'AGENT_PUSH'];
/** A full branch ref: PSC SR9's rule, narrowed to branches, which are all a line can be. */
const BRANCH_REF = /^refs\/heads\/\S+$/;

/**
 * `PATCH /projects/:id/integration`, and `integration` on a project update: the account owner's
 * choice of where this project's finished tasks land and what is checked before they do
 * (`docs/project-integration-line-contract.md` L5). Each field is written only when sent, and on
 * the update route they are not all the owner's in the same way: the line is, whole, while the
 * merge check is a session's to propose and the owner's to allow on a card
 * (`project-integration-approval.ts`). `PATCH /projects/:id/integration` is the owner's own door
 * and is unaffected — it carries no acting session, so no card is asked for.
 */
export class UpdateProjectIntegrationDto implements IntegrationSettings {
  /** `MAIN` lands finished tasks straight on the upstream; `PROJECT_BRANCH` on the project's own
   *  branch first. */
  @IsOptional() @IsIn(INTEGRATION_LINES) line?: IntegrationLine;
  /** The project branch as a full ref, `refs/heads/project/<title slug>-<8 characters of the
   *  project id>` unless named (`projectBranchRef`). Naming one chooses `PROJECT_BRANCH`. */
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: projectBranchName must be a full branch ref such as refs/heads/project/next',
  })
  projectBranchName?: string;
  /** What "main" is for this project, as a full ref: `refs/heads/main` unless changed. */
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: upstreamRef must be a full branch ref such as refs/heads/main',
  })
  upstreamRef?: string;
  /**
   * How long one of this project's exception items may wait on its coordinator before it becomes
   * yours (§4.6). Five minutes to a week, the same range the column's CHECK holds; two hours unless
   * changed. It takes effect on items opened after it — an item already waiting carries the window
   * it was opened under (X-E2), so shortening this does not reach back and escalate a queue.
   */
  @IsOptional() @IsInt() @Min(300) @Max(604_800) exceptionEscalationSeconds?: number;
  /** How finished work reaches the upstream (§10.5 O-L1): `PLATFORM` lands it for the agents,
   *  `AGENT_PUSH` has them push it themselves, on a MAIN line only. Not locked once integration
   *  starts. */
  @IsOptional() @IsIn(DELIVERY_MODES) deliveryMode?: DeliveryMode;
}

export class CreateProjectDto {
  @IsString()
  @MinLength(1)
  title!: string;

  /** What this project is trying to achieve. */
  @IsOptional() @IsString() @MaxLength(MAX_PROJECT_GOAL_CHARS) goal?: string;
  /** What would settle that the goal was reached, one authored criterion per item. Migration 0229
   * removed the legacy text shape and the parser that split it, so this is the only one. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => CreateProjectAcceptanceCriterionDto)
  acceptanceCriteriaItems?: CreateProjectAcceptanceCriterionDto[];
  /** How this project's work is to be done. Recorded only — nothing assembles it into a run
   *  prompt in this phase (see the Project model). */
  @IsOptional() @IsString() @MaxLength(MAX_PROJECT_INSTRUCTIONS_CHARS) instructions?: string;

  /**
   * Where this project's finished tasks land, chosen in the same request that records the project
   * (contract L1, L5). The same object `PATCH /projects/:id/integration` takes, and the same door
   * rule: the account owner's to set, so a request carrying an acting session is refused whole
   * rather than having the field dropped.
   *
   * Set at creation because that is the one moment the choice is free. It locks at the first
   * integration (L4), and a project nobody chose for takes the default rule then — so a project
   * whose owner already knows it wants a branch has exactly one cheap place to say so.
   */
  @IsOptional() @ValidateNested() @Type(() => UpdateProjectIntegrationDto)
  integration?: UpdateProjectIntegrationDto;

  /** The retired Automatic switch, as a client that still has it sends it. Every project is
   * Automatic: `false` is refused 409 `PROJECT_ALWAYS_AUTOMATIC`, `true` is accepted and writes
   * nothing (`project-always-automatic.ts`). Declared so that it is answered by name rather than
   * stripped by the whitelist; runner callers and personal access tokens are refused it whatever
   * its value. */
  @IsSent() @IsBoolean() coordinatorEnabled?: boolean;
  /** Owner-selected governance, settable in the same request that creates the project. Runner
   * callers are refused this field at their boundary. */
  @IsSent() @IsInt() @Min(1) @Max(MAX_PROJECT_CONCURRENT_TASKS) maxConcurrentTasks?: number;
  /**
   * Where this project's coordinator conversation opens — and, because naming one OPENS it, the
   * request that carries this field creates a project that already has a coordinator.
   *
   * It cannot mean anything narrower. A landing is only ever written beside the conversation that
   * runs in it: `coordinator/rebind` refuses to record one on its own, because a project naming a
   * workspace no coordinator has opened in is read back as a conversation that went to Trash. So
   * "coordinated in W" and "has a coordinator" are one fact, and this field states it.
   *
   * Omitted is unchanged and still the common case: the project is coordinated by nothing, and the
   * first `POST :id/coordinator` decides the landing — from this field's value, or from the
   * workspace the project's own work is assigned to.
   */
  @IsOptional() @IsPublicId() workspaceId?: string;

  @IsOptional() @IsInt() @Min(1) @Max(MAX_PROJECT_SESSION_BUDGET_PER_DAY)
  sessionBudgetPerDay?: number | null;

  /**
   * Not this door's fields, and nothing here writes them: `automatic` is the other name of the
   * retired switch above, under the same rule, and a new project's coordinator is whoever opens
   * where `workspaceId` says. Declared all the same, and validated as `PATCH /projects/:id` validates
   * them, so that a request carrying one is refused it by name with the rest of the authorization
   * set rather than having it stripped by the whitelist and a project made without it: a personal
   * access token at the user door (docs/personal-access-token-design.md §5.1), an agent at the
   * runner door. A login is not refused `coordinatorAgentId`, and it stays unwritten.
   */
  @IsSent() @IsBoolean() automatic?: boolean;
  @IsOptional() @IsPublicId() coordinatorAgentId?: string | null;

  /**
   * Spin off a new project with a fresh coordinator session instead of promoting the calling
   * session (`project_create` new-coordinator mode). Requires a live acting session on the runner
   * door and a server-verified, human-decided `orbit_project_create` confirmation card (`approvalId`).
   */
  @IsOptional() @IsBoolean() newCoordinator?: boolean;
  /** Optional context handed to the new coordinator's opening prompt (up to 10,000 chars). Not
   *  stored on the `project` table. */
  @IsOptional() @IsString() @MaxLength(MAX_PROJECT_BRIEF_CHARS) brief?: string;
  /** The human-decided `orbit_project_create` approval card authorising a `newCoordinator: true`
   *  spin-off. Normalized from public base62 or raw UUID. */
  @IsOptional() @IsPublicId() approvalId?: string;
}

export class UpdateProjectDto {
  @IsOptional() @IsString() @MinLength(1) title?: string;
  /** null clears the field, as on the task list's `instructions`: blank and absent must not be
   *  two different stored states. */
  @IsOptional() @IsString() @MaxLength(MAX_PROJECT_GOAL_CHARS) goal?: string | null;
  /** Whole-collection structured replacement: the array states the whole set, and omission leaves
   * the collection untouched. Existing item ids preserve identity and revision history.
   *
   * Sending this field is not by itself a write of the standard. `classifyCriteriaEdit` reads the
   * set first, and only an edit that plainly tightens the ruler replaces the criteria where the
   * request is made: adding a criterion, reordering, or stepping a criterion's `verificationMethod`
   * UP the HUMAN → VERIFICATION → EXECUTABLE ladder. Every other edit — dropping a criterion,
   * rewriting `text`, any other `verificationMethod` rewrite — is `WEAKENING`, and
   * `holdWeakeningAcceptanceEdit` holds it for the account owner to decide: it never reaches the
   * definitions, which do not move a byte. So `[]` drops every criterion rather than clearing the
   * collection, and is held whenever there is one to drop.
   *
   * `acceptanceCriteriaHold` on the response is what tells the two outcomes apart — when it is
   * there the edit was held, and the criteria returned beside it are the unchanged ones the
   * project is still judged by. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => UpdateProjectAcceptanceCriterionDto)
  acceptanceCriteriaItems?: UpdateProjectAcceptanceCriterionDto[];
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PROJECT_INSTRUCTIONS_CHARS)
  instructions?: string | null;
  /** Where the work stands. All three values are ordinary request values: migration 0229 removed
   * both the database gate and the application-layer refusal that used to make DONE
   * automatic-only, so a project is settled by whoever writes this column and by nothing else. */
  @IsOptional() @IsIn(PROJECT_STATUSES) status?: ProjectStatus;

  /** This project's integration line and merge check (`UpdateProjectIntegrationDto`). The line is
   *  the account owner's alone, refused whole to a request carrying an acting session. The merge
   *  check may be changed from a session, but only on a confirmation card the owner has answered
   *  for this project and exactly this change (`project-integration-approval.ts`). */
  @IsOptional() @ValidateNested() @Type(() => UpdateProjectIntegrationDto)
  integration?: UpdateProjectIntegrationDto;

  // ── What the project's coordinator is allowed to do ────────────────────────────────────────
  // `maxConcurrentTasks` and `sessionBudgetPerDay` below are the authorization set: they are the
  // only fields whose value decides whether an action the coordinator wants to take may happen.
  // Writing either bumps `configRevision` by one (see ProjectsService.update), which is what makes a
  // revoke that races an action readable afterwards. Everything else on this DTO is prose or filing.

  /** The retired Automatic switch, as the oldest clients send it. Every project is Automatic:
   *  `false` is refused 409 `PROJECT_ALWAYS_AUTOMATIC` and nothing is paused; `true` is accepted and
   *  writes nothing, bumps no revision and lifts no pause (`project-always-automatic.ts`). To stop
   *  a project, `POST /projects/:id/pause`. */
  @IsSent() @IsBoolean() coordinatorEnabled?: boolean;
  /** The same retired switch, as later clients send it, under the same rule. Not in the same
   *  request as `coordinatorEnabled`: that is a 400. */
  @IsSent() @IsBoolean() automatic?: boolean;
  /** How many of this project's tasks may be in flight at once. An admission limit: lowering it
   *  never stops anything already running. */
  @IsSent() @IsInt() @Min(1) @Max(MAX_PROJECT_CONCURRENT_TASKS) maxConcurrentTasks?: number;
  /** How many sessions the coordinator itself may start in a rolling 24h. `null` clears the limit;
   *  sessions a person starts are never counted by it. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_PROJECT_SESSION_BUDGET_PER_DAY)
  sessionBudgetPerDay?: number | null;

  /** Which agent coordinates this project — the identity that outlives every coordinator SESSION.
   *  `null` removes it. Not part of the authorization set above: it says WHO decides, not what a
   *  decider is permitted to do, and the two are revoked and audited separately. */
  @IsOptional() @IsPublicId() coordinatorAgentId?: string | null;

  /**
   * The `configRevision` this edit was composed against. Sent, it is a compare-and-swap: the write
   * commits only if the project is still at that revision, and a 409 `STALE_CONFIG_REVISION`
   * otherwise, with nothing written.
   *
   * It exists because the authorization set is edited from several places at once — the web app,
   * the user API, a coordinator's own session — and last-write-wins on those four fields is not a
   * merge, it is one person silently undoing another's revoke. The revision is bumped by every
   * write of that set, so stating the one you read turns "I did not see your change" from an
   * outcome into a refusal.
   *
   * OPTIONAL, and that is the compatibility rule: a client that does not send it keeps the
   * behaviour it has always had (last write wins). Nothing existing breaks by adding it, and
   * nothing new has to guess a revision it has no way to know.
   */
  @IsOptional() @IsString() @Matches(CONFIG_REVISION_PATTERN, {
    message: 'expectedConfigRevision must be the decimal configRevision you read from the project',
  })
  expectedConfigRevision?: string;
}

/**
 * `POST /projects/:id/coordinator/trigger` — "look at this project now".
 *
 * Both fields are optional, and both are about being able to press a button twice safely: the
 * revision fences the request against a policy change the caller has not seen, and `triggerId`
 * makes a retry the SAME request rather than a second one.
 */
export class TriggerProjectCoordinatorDto {
  /** As on UpdateProjectDto: the revision this request was composed against, or nothing. */
  @IsOptional() @IsString() @Matches(CONFIG_REVISION_PATTERN, {
    message: 'expectedConfigRevision must be the decimal configRevision you read from the project',
  })
  expectedConfigRevision?: string;

  /**
   * This request's identity, in the id spelling everything else on this API uses (Base62, or the
   * raw UUID). Two calls carrying the same one are one request — the durable signal coalesces on
   * it — so a client that retries a timed-out POST does not queue a second coordination run.
   *
   * Omitted, the server allocates one and returns it, which is the honest default: a caller that
   * did not name its request cannot have meant "the same one as last time".
   */
  @IsOptional() @IsPublicId() triggerId?: string;
}

export class OpenProjectCoordinatorDto {
  /**
   * Where to run the conversation. Optional: it falls back to the workspace most of this project's
   * tasks already run in.
   *
   * On a project that already HAS a coordinator this is not a request to move it — a value that
   * differs from where the binding was made is a 409, so passing one is a way of stating which
   * workspace you believed you were opening, not of changing it.
   */
  @IsOptional() @IsPublicId() workspaceId?: string;
}

export class ReplaceProjectCoordinatorDto {
  /** Where the replacement opens. Optional: without it, where the last coordinator ran. Naming
   *  another workspace moves the project's coordination there with the new conversation. */
  @IsOptional() @IsPublicId() workspaceId?: string;
  /** What the replacement runs on: engine, provider and model, as a handoff's successor is named.
   *  Left out (or null), it starts on what the last coordinator ran on. Checked before the outgoing
   *  conversation is completed, so a pick that cannot start refuses without ending anything. */
  @IsOptional() @IsObject() successor?: CoordinatorHandoffSuccessor | null;
  /** The owner's first instruction, from the New Session page's draft (board coordinator-replace-model ⑦): queued in
   *  the new coordinator as the owner's own next turn, after the opening. */
  @IsOptional() @IsString() @MaxLength(100_000) message?: string;
}

export class RebindProjectCoordinatorDto {
  /**
   * Where this project's coordinator belongs from now on.
   *
   * Required, and with no `null` spelling. Clearing a landing is not the other half of moving one:
   * it is how a project reaches `COORDINATOR_UNAVAILABLE` — the state this endpoint exists to
   * resolve — and offering it here would be offering the owner a way to break the thing they came
   * to fix. A project that should stop moving is paused (`POST /projects/:id/pause`), which says so
   * where every reader already looks.
   */
  @IsPublicId() workspaceId!: string;
}

// ── Project acceptance (contract §13.4 / §13.5) ──────────────────────────────────────────────

export const MAX_ACCEPTANCE_SUMMARY_CHARS = 4_000;
export const MAX_MERGE_REQUIREMENT_CHARS = 200;
/** A sha256 hex digest of the observed CONTENT of a target branch — never a commit SHA, and never
 *  a `git branch --contains` boolean (§13.4 clause 6: both are false negatives after a squash). */
export const CONTENT_HASH_PATTERN = /^[0-9a-fA-F]{64}$/;

/**
 * `CONFIRM_ACCEPTANCE_CRITERIA`: the account owner confirming that ONE version of a project's
 * stated acceptance criteria expresses its goal.
 *
 * One field, and it is required. Naming the version is what makes the act a confirmation OF
 * something rather than a confirmation of whatever the criteria happen to say when the request
 * lands: an edit that arrives between reading the set and confirming it is a 409, not a signature
 * on wording the person never read. The value is the digest `project_get` reports for the set —
 * `criteriaSemanticRevision` over each criterion's `definitionId:revision:contentHash`.
 */
export class ConfirmAcceptanceCriteriaDto {
  @Matches(SHA256_DIGEST_PATTERN, {
    message: 'criteriaDigest must be the 64-character sha256 digest of the criteria set being confirmed',
  })
  criteriaDigest!: string;
}

/**
 * `POST /projects/:id/done` (`@orbit/shared` `ProjectDoneRequestBody`): the account owner recording
 * the project done — the version of the criteria they read, the request the card was drawn from if
 * there was one, and the gaps they accepted.
 */
export class DoneProjectDto implements ProjectDoneRequestBody {
  /** The coordinator's `DONE_REQUEST` this press answers; absent or null when the owner records it
   *  done without being asked. */
  @IsOptional() @IsPublicId() requestId?: string | null;

  @Matches(SHA256_DIGEST_PATTERN, {
    message: 'criteriaDigest must be the 64-character sha256 digest of the criteria set being recorded done',
  })
  criteriaDigest!: string;

  /** One per criterion Orbit could not prove, each kept as it was sent. */
  @IsArray() @ArrayMaxSize(MAX_PROJECT_ACCEPTANCE_CRITERIA_ITEMS) @IsObject({ each: true })
  acceptedGaps!: AcceptedGap[];
}

/**
 * `POST /projects/:id/done-requests/:itemId/decline`: the account owner's Not yet… note.
 *
 * The service trims and validates again because this DTO is only the HTTP boundary; direct callers
 * and retries must meet the same rule.
 */
export class DeclineDoneRequestDto implements ProjectDoneRequestDeclineBody {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @MinLength(1) @MaxLength(MAX_DONE_REQUEST_DECLINE_NOTE) note!: string;
  /** Deliver the owner's words untranslated: the "Send as written" of an answer refused 422 TRANSLATION_FAILED. */
  @IsOptional() @IsBoolean() sendAsWritten?: boolean;
}

/**
 * `POST /projects/:id/done/decline`: unified owner Not yet… door for both an open `DONE_REQUEST`
 * (`requestId` named, note required) and an escalated `RECORD_AS_DONE` card (`requestId` null/omitted,
 * note optional).
 */
export class DeclineProjectDoneDto {
  @IsOptional() @IsPublicId() requestId?: string | null;
  @IsOptional()
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString() @MaxLength(MAX_DONE_REQUEST_DECLINE_NOTE) note?: string;
  @IsOptional() @IsBoolean() sendAsWritten?: boolean;
}

/**
 * `POST /projects/:id/start` (`@orbit/shared` `StartProjectRequestBody`): the version of the
 * criteria the owner read, and every setting the project is to run with — each one required,
 * because a start writes the whole set and a field left out would be a setting nobody chose.
 *
 * `automatic` is not a setting any more: every project is Automatic. A client that still has the
 * switch may send it; `false` is refused 409 `PROJECT_ALWAYS_AUTOMATIC` and the project is not
 * started, `true` starts it as leaving the field out does (`project-always-automatic.ts`).
 *
 * `mergeCheckTimeoutSeconds` is the other exception, and deliberately: a client that predates it sends
 * no such field, and reading that as "no budget" would clear a setting its owner never saw. Left
 * out it is not named and the binding keeps the budget it has; `null` is the naming that says the
 * check runs on its default.
 */
export class StartProjectDto implements StartProjectRequestBody {
  @Matches(SHA256_DIGEST_PATTERN, {
    message: 'criteriaDigest must be the 64-character sha256 digest of the criteria set being confirmed',
  })
  criteriaDigest!: string;
  /** Where finished tasks land: the project's own branch first, or directly into main. */
  @IsOptional() @IsIn(INTEGRATION_LINES) line?: IntegrationLine;
  /** The project branch as a full ref, with `PROJECT_BRANCH` only; `refs/heads/project/<title
   *  slug>-<8 characters of the project id>` unless named (`projectBranchRef`). */
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: projectBranchName must be a full branch ref such as refs/heads/project/next',
  })
  projectBranchName?: string;
  /** The project's main branch as a full ref, recorded as the owner's choice (L6). Left out, the
   *  project keeps the one it stands on: for a new binding, the owner's last for its repository. */
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: upstreamRef must be a full branch ref such as refs/heads/main',
  })
  upstreamRef?: string;
  /** The retired Automatic switch; see above. */
  @IsSent() @IsBoolean() automatic?: boolean;
  @IsInt() @Min(1) @Max(MAX_PROJECT_CONCURRENT_TASKS) maxConcurrentTasks!: number;
  /** Legacy wire field kept optional for backward compatibility with older clients; retired in Phase 3e. */
  @IsOptional() @ValidateIf((_object, value) => value !== null) @IsString() mergeCheckCommand?: string | null;
  /** Legacy wire field kept optional for backward compatibility with older clients; retired in Phase 3e. */
  @IsOptional() @IsInt() @Min(1) mergeCheckTimeoutSeconds?: number | null;
  /** Legacy wire field kept optional for backward compatibility with older clients; retired in Phase 3e. */
  @IsOptional() @IsString() landingCheckCommand?: string | null;
  @IsOptional() @IsInt() @Min(1) landingCheckTimeoutSeconds?: number | null;
  /** The coordinator's start request this start answers, when the card was drawn from one. */
  @IsOptional() @IsPublicId() requestId?: string | null;
  /** How finished work reaches the upstream (§10.5 O-L1), the owner's choice; left out, the
   *  project keeps the one it has. Written on a started line too, and `AGENT_PUSH` needs MAIN. */
  @IsOptional() @IsIn(DELIVERY_MODES) deliveryMode?: DeliveryMode;
  /** Optional landing policy sealed at Start (docs/design/agent-first-landing.md §10.3). */
  @IsOptional() @IsObject() landingPolicy?: ProjectLandingPolicyInput;
}

/**
 * `POST /runner/projects/:id/start-requests` (`@orbit/shared` `ProjectStartRequestBody`): the
 * settings a project's coordinator suggests it start with — the ones `StartProjectDto` writes, under
 * the same rules — and why the plan is ready. The merge check may be left out, which suggests none.
 * `automatic` is left out; a runner that still sends it is answered as the start is: `false` is
 * refused 409 `PROJECT_ALWAYS_AUTOMATIC` and nothing is filed, `true` files the request.
 */
export class RequestProjectStartDto implements ProjectStartRequestBody {
  /** Left out, the project starts with no line: it is decided when the first task with commits is done. */
  @IsOptional() @IsIn(INTEGRATION_LINES) line?: IntegrationLine;
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: projectBranchName must be a full branch ref such as refs/heads/project/next',
  })
  projectBranchName?: string;
  /** The main branch the coordinator suggests, as a full ref — read from the repository when this
   *  account has no last choice for it (`integration.lastMainBranch`). Left out suggests none. */
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: upstreamRef must be a full branch ref such as refs/heads/main',
  })
  upstreamRef?: string;
  /** The retired Automatic switch; see above. */
  @IsOptional() @IsBoolean() automatic?: boolean;
  @IsInt() @Min(1) @Max(MAX_PROJECT_CONCURRENT_TASKS) maxConcurrentTasks!: number;
  @IsOptional() @ValidateIf((_object, value) => value !== null) @IsString()
  mergeCheckCommand?: string | null;
  /** That check's budget in seconds, suggested; null suggests the one-hour default. Left out it is
   *  not named, and the owner's card opens on an empty box — which is that same default. */
  @IsOptional() @IsInt() @Min(1) mergeCheckTimeoutSeconds?: number | null;
  /** Landing check overrides; null falls back to the merge check setting. */
  @IsOptional() @IsString() landingCheckCommand?: string | null;
  @IsOptional() @IsInt() @Min(1) landingCheckTimeoutSeconds?: number | null;
  /** Shown to the owner on the card, as written. */
  @IsString() @MinLength(1) @MaxLength(MAX_START_REQUEST_WHY) why!: string;
  /** Optional landing policy proposed by the coordinator at Start (docs/design/agent-first-landing.md §10.3). */
  @IsOptional() @IsObject() landingPolicy?: ProjectLandingPolicyInput;
}

/**
 * `PATCH /projects/:id/landing-policy` (`@orbit/shared` `UpdateProjectLandingPolicyBody`,
 * docs/design/agent-first-landing.md §9.3, §10.3): owner-interactive edits to a project's landing policy.
 */
export class UpdateProjectLandingPolicyDto implements UpdateProjectLandingPolicyBody {
  @IsOptional()
  @Matches(BRANCH_REF, {
    message: 'CODEBASE_AUTHORITY_INVALID: upstreamRef must be a full branch ref such as refs/heads/main',
  })
  upstreamRef?: string;
  @IsOptional() @IsIn(LANDING_AUTHORITIES) authority?: LandingAuthority;
  @IsOptional() @IsString() @MaxLength(MAX_LANDING_POLICY_TEXT) policyText?: string;
  @IsOptional() @IsArray() hardGuardrails?: HardGuardrailSpec[];
}

/**
 * `POST /runner/projects/:id/landing-policy/propose-change` (`@orbit/shared` `LandingPolicyChangeFiling`,
 * docs/design/agent-first-landing.md §9.3, §10.3): coordinator proposal for a dedicated LANDING_POLICY_CHANGE card.
 */
export class ProposeLandingPolicyChangeDto implements LandingPolicyChangeFiling {
  @IsString() @MinLength(1) @MaxLength(MAX_LANDING_POLICY_TEXT) policyText!: string;
  @IsString() @MinLength(1) @MaxLength(MAX_LANDING_POLICY_REASON) reason!: string;
  @IsOptional() @IsIn(LANDING_AUTHORITIES) authority?: LandingAuthority;
  @IsOptional() @IsArray() hardGuardrails?: HardGuardrailSpec[];
}

/**
 * One gap a project's coordinator names when it asks for the project to be recorded done
 * (`@orbit/shared` `DoneRequestGap`): the criterion by the key `project_get` gives it, why Orbit
 * cannot prove it, what the coordinator checked instead and where that evidence is, and optionally a
 * few words naming it. The service restates every rule, which is where both doors meet.
 */
export class DoneRequestGapDto implements DoneRequestGap {
  [key: string]: unknown;
  @IsString() @MinLength(1) @MaxLength(64) criterionKey!: string;
  @IsOptional() @IsString() @MaxLength(MAX_DONE_REQUEST_GAP_TITLE) title?: string;
  @IsString() @MinLength(1) @MaxLength(MAX_DONE_REQUEST_GAP_TEXT) whyNotProven!: string;
  @IsString() @MinLength(1) @MaxLength(MAX_DONE_REQUEST_GAP_TEXT) coordinatorChecked!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_DONE_REQUEST_EVIDENCE_REFS)
  @IsString({ each: true }) @MaxLength(MAX_DONE_REQUEST_EVIDENCE_REF, { each: true })
  evidenceRefs!: string[];
}

/**
 * `POST /runner/projects/:id/done-requests` (`@orbit/shared` `RequestProjectDoneBody`): the
 * coordinator's call on whether its project is done, and every criterion Orbit cannot prove.
 */
export class RequestProjectDoneDto implements RequestProjectDoneBody {
  /** Shown to the owner first on the card, as written. */
  @IsString() @MinLength(1) @MaxLength(MAX_DONE_REQUEST_JUDGMENT) judgment!: string;
  @IsArray() @ArrayMaxSize(MAX_DONE_REQUEST_GAPS)
  @ValidateNested({ each: true }) @Type(() => DoneRequestGapDto)
  gaps!: DoneRequestGapDto[];
}

/** The two spellings a criteria decision can have. `REJECT` settles the proposal and applies
 *  nothing; there is deliberately no third answer that leaves it pending. */
export const CRITERIA_DECISIONS = ['APPROVE', 'REJECT'] as const;
export type CriteriaDecision = (typeof CRITERIA_DECISIONS)[number];

/**
 * The account owner answering ONE held criteria proposal.
 *
 * Three bindings, and they are not the same kind of thing. `commitToken` is a KEY: the proposal's
 * one-time secret, which the proposer never receives, binding the answer to WHAT is being decided.
 * The owner credential the controller authenticates is the other key, binding it to WHO decided.
 * `baseSeal` is not a key at all — it is FRESHNESS, binding the answer to the version of the
 * standard set that was on the table when it was given, which is why its refusal is its own code
 * rather than the token's.
 *
 * The validators here are the ordinary DTO ones and they are not where the rules live: the service
 * restates every one of them, so a direct call and a controller call meet the same door. See
 * `ProjectsService.decideCriteriaChange`.
 */
export class DecideCriteriaChangeDto {
  /** The proposal's one-time key. A uuid, and compared byte for byte — never a public id. */
  @Matches(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, {
    message: 'commitToken must be the proposal’s one-time commit token',
  })
  commitToken!: string;

  @IsIn(CRITERIA_DECISIONS, { message: `decision must be one of ${CRITERIA_DECISIONS.join(', ')}` })
  decision!: CriteriaDecision;

  /** The seal that was on the table when this answer was composed. */
  @Matches(SHA256_DIGEST_PATTERN, {
    message: 'baseSeal must be the 64-character sha256 digest of the standard set being decided',
  })
  baseSeal!: string;

  @IsOptional() @IsString() @MinLength(1) @MaxLength(4_000) note?: string;
}

/**
 * The account owner ending one project blocker. The reason is required — a blank one is refused by
 * the service, which restates this rule — and it is recorded beside who gave it.
 */
export class ResolveProjectBlockerDto {
  @IsString() @MaxLength(MAX_BLOCKER_RESOLUTION_REASON_CHARS) reason!: string;
}

/**
 * The account owner resuming a paused coordinator, optionally raising what it may spend on its own
 * today (`docs/project-integration-line-contract.md` §6.3 F-T4). Every field is optional: resuming
 * without raising anything is the ordinary answer, and §6.5 F11 says what happens then — the window
 * did not move, so the next crossing fact pauses it again with a card of its own.
 */
export class ResumeProjectFuseDto {
  @IsOptional() @IsInt() @Min(0) maxSelfStartedTurnsPerDay?: number;
  @IsOptional() @IsInt() @Min(0) maxSessionsOpenedPerDay?: number;
  @IsOptional() @IsInt() @Min(0) maxRetriesPerSuccessorChain?: number;
}

/** One thing the owner can pick, as the coordinator worded it (contract §5.2 R7). */
export class AskOwnerOptionDto {
  @IsString() @MinLength(1) @MaxLength(200) label!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}

/**
 * A coordinator's question to the account owner.
 *
 * Every field beyond the question itself is optional, and each absence means something the card
 * shows: no options is a free answer, no recommendation is "the coordinator has no preference", no
 * blocked tasks is "nothing is waiting on this". The 0-or-2-to-4 rule on `options` is restated by the
 * service, which is where both doors meet.
 */
export class AskOwnerDto {
  @IsOptional() @IsPublicId() forRunQuestion?: string;
  @IsString() @MinLength(1) @MaxLength(MAX_QUESTION_CHARS) question!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(4)
  @ValidateNested({ each: true }) @Type(() => AskOwnerOptionDto)
  options?: AskOwnerOptionDto[];
  @IsOptional() @IsInt() @Min(0) @Max(3) recommendedOption?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(50) @IsPublicId({ each: true }) blocksTaskIds?: string[];
  @IsOptional() @IsString() @MaxLength(500) ifUnanswered?: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) clientQuestionId?: string;
  /**
   * Bind the question to one NEEDS_OWNER landing candidate this coordinator holds: the owner's pick of
   * `approveOption` is then their approval of exactly that candidate (`landing-owner-review.ts`).
   */
  @IsOptional() @IsPublicId() landingCandidateId?: string;
  @IsOptional() @IsInt() @Min(0) @Max(3) approveOption?: number;
}

/**
 * One message an agent hands to the conversation that coordinates a project.
 *
 * The project is the ADDRESS (`:id` on the route), never a session id in this body, and that is the
 * whole point of the field below: a caller that resolved a coordinator and then sent to it holds an
 * id that a rotation invalidates, and it has no way to see that happen. Naming the project instead
 * makes the server resolve the conversation at the moment of delivery — see
 * `ProjectsService.sendToCoordinator`.
 *
 * `clientTurnId` is the same idempotency key `POST /runner/sessions/:id/turns` takes, with the same
 * meaning: a retry that repeats it gets the turn it already filed back rather than a second copy of
 * the message. Omitted, one is minted here for a caller that does not care.
 *
 * No length bound is declared here, deliberately. The bound that matters is on the turn itself
 * (`assertPromptSize`, whose limit is a client-rendering one), and a second, different bound at this
 * door would refuse a message the conversation it is addressed to would accept.
 */
export class SendToCoordinatorDto {
  @IsString() @MinLength(1) message!: string;
  @IsOptional() @IsString() @MinLength(1) @MaxLength(200) clientTurnId?: string;
  /**
   * Ask the coordinator for a reply (docs/session-request-reply-contract.md §3.1), and the two things
   * only a request may carry. Declared here so the global whitelist keeps them; what they may hold is
   * `readRequestAsk`'s to judge, the same reading `session_send`'s body gets.
   */
  @IsOptional() @IsBoolean() expectReply?: boolean;
  @IsOptional() @IsArray() replyOptions?: unknown[];
  @IsOptional() @IsInt() replyWithinSeconds?: number;
}

/**
 * The owner confirming a merge into main (contract §3.4 M-F3).
 *
 * `sourceSha` is FRESHNESS, not a key: it says which candidate the card the owner pressed was drawn
 * from, so a press against a card that a newer landing has already superseded is refused instead of
 * merging whatever is on the branch now. Optional, because a client that re-read the promotion
 * immediately before pressing has already established the same thing.
 */
export class ConfirmPromotionDto {
  @IsOptional() @Matches(/^[0-9a-f]{40}$/, {
    message: 'sourceSha must be the 40-character SHA of the candidate being confirmed',
  }) sourceSha?: string;
}

/** The owner answering one: an option, free text, or both. The service refuses neither. */
export class AnswerOpenItemDto {
  @IsOptional() @IsInt() @Min(0) @Max(3) option?: number;
  @IsOptional() @IsString() @MaxLength(4_000) text?: string;
  /** Deliver the owner's words untranslated: the "Send as written" of an answer refused 422 TRANSLATION_FAILED. */
  @IsOptional() @IsBoolean() sendAsWritten?: boolean;
}

/**
 * The assignee closing an item it has handled (§4.7's "标记已处理").
 *
 * One field, and it is required: a hand-closed item is one the platform could not verify — the
 * reason is the whole of what the record gains. The service restates both the requirement and the
 * length, so a caller that reaches it another way is held to the same rule.
 */
export class ResolveOpenItemDto {
  @IsString() @MinLength(1) @MaxLength(MAX_OPEN_ITEM_RESOLUTION_NOTE) note!: string;
}

/** The coordinator's explanation when it deliberately hands an open item to the account owner. */
export class HandOverOpenItemDto {
  @IsString() @MinLength(1) @MaxLength(MAX_OPEN_ITEM_RESOLUTION_NOTE) note!: string;
}

/**
 * The project's coordinator running one of its failed landings again (`integration_retry`, contract
 * §2.3 J-T1b). One field, required for the reason the hand-close's note is: a rerun is a decision
 * that the red was not the delivery's, and the sentence saying why is what the record keeps. The
 * service restates the requirement — a blank reason is refused there too — and the length.
 */
export class RetryIntegrationDto {
  @IsString() @MinLength(1) @MaxLength(MAX_INTEGRATION_RETRY_REASON) reason!: string;
}

/**
 * One landing queued again with its merge check NOT RUN (`integration_skip_merge_check`, contract
 * §2.4 J-S5). The reason is the rerun's — the sentence that says why this check was not the
 * delivery's to fail — and the card is the account owner's answer to it: the id of the confirmation
 * the runner filed before calling here, required on the coordinator channel and refused by the
 * service when it names nothing, names a card nobody has answered, or names one raised about another
 * landing. The account owner's own door needs no card (they are the person it would ask) and reads
 * none.
 */
/**
 * A coordinator abandoning one of its project's running jobs (`integration_abandon`, contract §2.2
 * J-T10). The reason is required: the job ends as an error nobody will report, and the sentence is
 * the record of why it was safe to end. The owner's own door carries none — the account owner's
 * press is the decision.
 */
export class AbandonIntegrationJobDto {
  @IsString() @MinLength(1) @MaxLength(MAX_INTEGRATION_ABANDON_REASON) reason!: string;
}

/**
 * Why the line may have moved, for `integration_observe` (§10.8). `@Allow()` only keeps the whitelist
 * from stripping it: a reason that is missing, blank, not a string or over its limit is refused by
 * the service with the door's own code (INTEGRATION_OBSERVE_REASON_REQUIRED), which a class-validator
 * message cannot carry.
 */
export class ObserveIntegrationDto {
  @Allow()
  reason?: unknown;
}

/** K7 reason validation belongs to the service so refusals carry the door's stable code. */
export class RequestPromotionDto {
  @Allow()
  reason?: string;
}

export class SkipMergeCheckDto {
  @IsString() @MinLength(1) @MaxLength(MAX_INTEGRATION_SKIP_REASON) reason!: string;
  /** The card's own id, in either spelling: the runner hands back the uuid its own create answered
   *  with, and a client that read the card off a public list may paste the short form. */
  @IsOptional() @IsPublicId() approvalId?: string;
}

/**
 * The account owner's own skip: the reason alone. Deliberately not the DTO above with its card field
 * omitted — the owner needs no card because they are the person one would ask, and a body that could
 * name one would suggest a confirmation had been checked that this door never reads.
 */
export class SkipMergeCheckAsOwnerDto {
  @IsString() @MinLength(1) @MaxLength(MAX_INTEGRATION_SKIP_REASON) reason!: string;
}

export class RecordMergeEvidenceDto {
  /** What was required, in the words whoever wrote the acceptance criteria used. */
  @IsString() @MinLength(1) @MaxLength(MAX_MERGE_REQUIREMENT_CHARS) requirementId!: string;
  /** Where it had to land. */
  @IsString() @MinLength(1) @MaxLength(MAX_MERGE_REQUIREMENT_CHARS) targetBranch!: string;
  /** The normalized content observation (§13.4 AE9-b). */
  @Matches(CONTENT_HASH_PATTERN, {
    message: 'contentHash must be a 64-character sha256 hex digest of the observed content',
  })
  contentHash!: string;
  @IsOptional() @IsString() @MaxLength(200) source?: string;
  /** The raw observation behind the hash: the command, its output, the blob ids it read. */
  @IsOptional() detail?: Record<string, unknown>;
}

/**
 * `[K5]` §6: the only shape a verification Session may submit.
 *
 * The DTO IS the ownership rule. There is no field here for the subject's acceptance criteria, its
 * title, its description or its scope revision content — §1 OW1 forbids a verifier from touching
 * any of them, and OW2 forbids a worker from approving its own new criterion. What a reporter that
 * wants the scope changed does instead is submit this with `scopeClassification: 'SCOPE_EXPANSION'`
 * and let CL3 answer, which is a freeze and a request rather than a change.
 *
 * `scopeRevision` is required and is not defaulted to "whatever it is now" on purpose (FD4): a
 * finding measured against a revision the task has moved past is an answer to a question nobody is
 * asking, and defaulting it would silently re-address the conclusion to the new question.
 */
/** A full, lowercase, 40-hex object name. An abbreviation resolves against a repository that has
 *  since gained objects, so a value that verified today can name a different commit later. */
const SHA_40 = /^[0-9a-f]{40}$/;

export class SubmitVerificationFindingDto {
  @IsIn(['P0', 'P1', 'P2', 'P3']) severity!: 'P0' | 'P1' | 'P2' | 'P3';
  @IsString() @MinLength(1) @MaxLength(200) violatedInvariant!: string;
  @IsString() @MinLength(1) @MaxLength(4000) minimalRepro!: string;
  @Matches(/^[0-9a-f]{64}$/, {
    message: 'failureFingerprint must be the 64-character sha256 digest §5 defines',
  })
  failureFingerprint!: string;
  @IsIn([
    'TRANSIENT', 'IN_SCOPE_DEFECT', 'PREREQUISITE', 'SCOPE_EXPANSION', 'ENVIRONMENT',
    'HUMAN_REQUIRED',
  ])
  scopeClassification!: string;
  /** Commands, key output, SHAs, environment — as JSON rather than prose, in Base62 ids. */
  evidence!: Record<string, unknown>;
  /** §6 has two values: a check that passed has nothing to report and no consequence to produce. */
  @IsIn(['FAIL', 'INCONCLUSIVE']) verdict!: 'FAIL' | 'INCONCLUSIVE';
  @IsInt() @Min(1) scopeRevision!: number;
  /** Which check is reporting. Recorded for the audit, never dereferenced. */
  @IsOptional() @IsPublicId() reporterTaskId?: string | null;
}

/**
 * `[K6]` §7: what a caller states when it records a checkpoint.
 *
 * The KIND is absent by design. A caller that could name its own kind could call a red tree
 * `ACCEPTED`, and everything §7 grants an accepted point — being the baseline a later task starts
 * from, being mergeable — would rest on that word rather than on a measurement. What a caller
 * states is what it MEASURED; `planCheckpoint` decides what that makes the checkpoint.
 */
export class RecordTaskCheckpointDto {
  @IsString() @MinLength(1) @MaxLength(255) branch!: string;
  @Matches(SHA_40, { message: 'commitSha must be a full 40-character git object name' })
  commitSha!: string;
  /** Not redundant with `commitSha`: two runners replaying one piece of work produce two commits
   *  and one tree, and it is the TREE that answers "is this the same state". */
  @Matches(SHA_40, { message: 'treeSha must be a full 40-character git object name' })
  treeSha!: string;
  @Matches(SHA_40, { message: 'baseSha must be a full 40-character git object name' })
  baseSha!: string;
  @IsInt() @Min(1) scopeRevision!: number;

  /** Absent means known-red: a checkpoint saved so the work is not lost. */
  @IsOptional() evidence?: {
    suite: string;
    treeSha: string;
    passed: number;
    failed: number;
    skipped: number;
  } | null;

  /** CP2. Required for anything not accepted, and never a place on one machine. */
  @IsOptional() artifact?: { kind: string; ref: string; digest: string } | null;

  /** Which run produced it. Recorded for the audit, never dereferenced. */
  @IsOptional() @IsPublicId() attemptId?: string | null;
}

/**
 * Unit L4: the user's answer about one declared cross-project crossing.
 *
 * Only two values, and only from a person. §7 RB2 is explicit that the target project's coordinator
 * is not the approver — an agent signing for another agent is the incident this unit exists for with
 * one more actor in it — so there is no shape of this request an agent can make.
 *
 * A refusal is final for that crossing: §6 gives `ABANDONED` one exit and it is the user filing the
 * work themselves, which is an ordinary write under their own authority. Nothing here revives it.
 */
export class DecideProjectHandoffDto {
  @IsIn(['APPROVE', 'DENY']) decision!: 'APPROVE' | 'DENY';

  /**
   * Unit L7: the crossing this answer is about, echoed back.
   *
   * `crossingKey` is the digest of the two ends and the subject — the identity of the move itself,
   * not of the row that records it — so echoing it says "I am answering the crossing I READ". A
   * different one is refused with `APPROVAL_TARGET_MISMATCH`, which is L1's frozen code for an
   * approval that names another move, rather than with a new fifth way to say the same thing.
   *
   * Optional, because the id in the path already picks the row out and an older client sends
   * nothing. Sent, it is a fence, and the web app and the CLI always send it: a queue of crossings
   * is exactly the screen where a list that reordered under a click turns one considered answer
   * into an answer about somebody else's work.
   */
  @IsOptional() @IsString() @Matches(/^[0-9a-f]{64}$/, {
    message: 'acknowledgedCrossingKey must be the crossingKey you read from the crossing',
  })
  acknowledgedCrossingKey?: string;
}

/** One crossing of a batch answer: the row, and the crossing key the client read from it. */
export class TaskMoveAnswerDto {
  @IsPublicId() handoffId!: string;

  @IsString() @Matches(/^[0-9a-f]{64}$/, {
    message: 'crossingKey must be the crossingKey you read from the crossing',
  })
  crossingKey!: string;
}

/**
 * The answer to a batch of task moves, given from the move card in a session: every crossing of
 * the batch, each with the crossing key the card was drawn from. Every key is checked against its
 * row, and if any one names another crossing or is no longer waiting, nothing is written.
 */
export class DecideTaskMoveBatchDto {
  @IsIn(['APPROVE', 'DENY']) decision!: 'APPROVE' | 'DENY';

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => TaskMoveAnswerDto)
  moves!: TaskMoveAnswerDto[];
}

/** The project a move creates: a title, and a goal when the owner gave one. */
export class MoveCriterionNewProjectDto {
  @IsString() title!: string;
  @IsOptional() @IsString() @MaxLength(MAX_PROJECT_GOAL_CHARS) goal?: string | null;
}

/**
 * `POST /projects/:id/criteria/:criterionKey/move` (`@orbit/shared` `MoveCriterionRequestBody`):
 * exactly one destination. The service says which was missing (CRITERION_MOVE_TARGET_REQUIRED).
 */
export class MoveCriterionDto implements MoveCriterionRequestBody {
  @IsOptional() @IsPublicId() toProjectId?: string;
  @IsOptional() @ValidateNested() @Type(() => MoveCriterionNewProjectDto)
  newProject?: MoveCriterionNewProjectDto;
}

/** The longest note a criterion confirmation or an Agent check's report may carry. */
export const MAX_CRITERION_CONFIRMATION_NOTE_CHARS = 4000;

/**
 * Confirming a CONFIRMATION criterion holds (migration 0545): the owner's
 * `POST /projects/:id/criteria/:criterionId/confirmations`, and the coordinator's
 * `criterion_confirm`. Every field is optional — "what did you check" included.
 */
export class ConfirmCriterionDto {
  /** What was checked. */
  @IsOptional() @IsString() @MaxLength(MAX_CRITERION_CONFIRMATION_NOTE_CHARS)
  note?: string;

  /** Uploads that back it up, already this account's. */
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsPublicId({ each: true })
  attachmentIds?: string[];

  /** The revision the confirmer read. Sent, it must still be the criterion's: a confirmation of
   *  wording that moved underneath the reader is refused rather than recorded against the new one. */
  @IsOptional() @IsInt() @Min(1)
  revision?: number;
}

/** Starting an Agent check of one CONFIRMATION criterion. */
export class StartCriterionCheckDto {
  /** The workspace whose agent runs the check. Defaults to the project's coordinator workspace. */
  @IsOptional() @IsPublicId()
  workspaceId?: string;

  /** Anything the check should know beyond the criterion and its verification method. */
  @IsOptional() @IsString() @MaxLength(MAX_CRITERION_CONFIRMATION_NOTE_CHARS)
  instructions?: string;
}

/** An Agent check's verdict, from the session running it (`criterion_check_report`). */
export class ReportCriterionCheckDto {
  @IsIn(['PASS', 'FAIL'])
  verdict!: 'PASS' | 'FAIL';

  @IsOptional() @IsString() @MaxLength(MAX_CRITERION_CONFIRMATION_NOTE_CHARS)
  note?: string;

  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsPublicId({ each: true })
  attachmentIds?: string[];
}

/**
 * A coordinator recording an owner ruling given in its conversation (`project_ruling_record`,
 * coordinator handoff v2 §2). The service restates the lengths and checks the quote against the
 * turn's owner text.
 */
export class RecordProjectRulingDto {
  @IsString() @MinLength(1) @MaxLength(PROJECT_RULING_LIMITS.rulingMaxChars) ruling!: string;
  @IsString() @MinLength(1) @MaxLength(PROJECT_RULING_LIMITS.quoteMaxChars) quote!: string;
  @IsPublicId() sourceTurnId!: string;
  @IsOptional() @IsPublicId() supersedes?: string;
}
