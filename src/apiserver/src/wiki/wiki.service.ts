import type { WikiChallengeResearch, WikiSpotCheckResearch, WikiStalenessResearch } from '../wiki-worker/wiki-challenge-research';
import { writeWikiJobCarry } from '../wiki-worker/wiki-jobs';
import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  KIND_SPECS,
  WIKI_BACKFILL,
  WIKI_CHALLENGE_ANSWERS,
  WIKI_DEFAULT_SPACE_SETTINGS,
  WIKI_KINDS,
  WIKI_LIMITS,
  WIKI_PRIVATE_SOURCE_NOTICE,
  WIKI_MACHINE_TRUST,
  WIKI_MAINTAIN_JOB,
  WIKI_REJECT_REASONS,
  WIKI_RETIRED_COUNTER_EXAMPLE_DAYS,
  WIKI_REVIEW_RULES,
  WIKI_SOURCE_KINDS,
  WIKI_SOURCE_REFS,
  WIKI_VERIFICATION_VERDICTS,
  WIKI_VOUCHED_TRUST,
  validateWikiEntryChanges,
  validateWikiEntryDraft,
  validateWikiSources,
  toUuid,
  uuidToBase62,
  wikiCallReadsWiki,
  wikiEvidenceClass,
  wikiNegativeVerdictApplies,
  wikiReviewEffect,
  wikiSpaceSettings,
  wikiTieredBasis,
  wikiToolTaintsSession,
  wikiVerdictEffect,
  type WikiNegativeGrounding,
  type WikiPromptedBy,
  type WikiAnchor,
  type WikiAnchorInput,
  type WikiAnchorOutcome,
  type WikiAnchorReportResult,
  type WikiAnchorState,
  type WikiAnsweredBy,
  type WikiRepoSnapshotSource,
  type WikiBreakerReading,
  type WikiChallengeAnswer,
  type WikiChangesetOrigin,
  type WikiDecideAction,
  type WikiChallengeQuestion,
  type WikiEntryChanges,
  type WikiEntryKind,
  type WikiEntryStatus,
  type WikiEvidenceClass,
  type WikiFieldError,
  type WikiKind,
  type WikiOp,
  type WikiOpOutcome,
  type WikiOpVerificationHistory,
  type WikiRejectReason,
  type WikiReopenResult,
  type WikiRefusal,
  type WikiRefusalCode,
  type WikiReviewEffect,
  type WikiReviewMode,
  type WikiSearchUnavailable,
  type WikiSimilar,
  type WikiSourceKind,
  type WikiSpaceSettings,
  type WikiTieredBasis,
  type WikiTrash,
  type WikiTrust,
  type WikiVerdictInput,
  type WikiVerificationEvidence,
  type WikiVerificationItem,
  type WikiVerificationOutcome,
  type WikiVerificationTarget,
  type WikiVerificationVerdict,
} from '@orbit/shared';
import { refuseOwnerFieldsToToken } from '../auth/pat-scope.decorator';
import { seenAmong } from '../auth/work-places';
import { privateSessions, viewerFrom, type WorkReader } from '../auth/work-visibility';
import type { AuthCredential } from '../common/current-user.decorator';
import { sha256 } from '../common/crypto.util';
import { redactSecrets } from '../common/secret-redaction';
import { GENERATING_SESSION_FILTER } from '../common/session-generating';
import { sessionsWithToolUse, toolCallInSession, toolCallKeysOfEvents, toolNamesOfSession, type RunEventToolCall } from '../common/run-event-tool-calls';
import {
  anchorChallengeReason,
  anchorIdentityMatches,
  anchorReportEntry,
  anchorReportShape,
  anchorsChecked,
  deferredAnchorsAllMissing,
  WIKI_DEFERRED_NONE_EXIST,
  anchorsWithoutChecks,
  entryAnchorState,
  rebaselinedAnchors,
  repairedAnchors,
  storedAnchors,
  type AnchorReportEntry,
} from './wiki-anchors';
import { docWithdrawReason, withdrawDocSentences } from './wiki-doc-withdrawal';
import { memoryWriteWords, mergeReceiptText, ownerResolutionText } from './wiki-dossier';
import { wikiMaintenanceRunChanges } from './wiki-maintenance-breaker';
import {
  ChangesetNeighbours,
  comparedSql,
  neighbourText,
  similarOf,
  verificationRejections,
  type NeighbourDraft,
  type NeighbourLookups,
  type NeighbourRow,
} from './wiki-neighbours';
import { checkWikiMaintenanceInput, setWikiMaintenance, type WikiMaintenanceInput } from './wiki-maintenance-settings';
import { requestWikiPlanJob, resumeWikiPlanJobs } from './wiki-plan-job';
import { continueWikiAnswers } from './wiki-answers-run';
import { wikiAutomaticSpotChecks, wikiMachineTier, wikiMaintenanceChallenges, wikiQuestionOpen, wikiReviewTargets, type WikiReviewTarget } from './wiki-owner-queue';
import { wikiPlanWaitingOfSpaces } from './wiki-plan-waiting';
import { isOrbitAuthoredTurn } from '../sessions/orbit-authored-turn';
import { resultLanded, type MergeReceiptResult } from '../sessions/merge-receipt';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { canonicalRepoUrl } from '../projects/project-integration-line';
import { PrismaService } from '../prisma/prisma.service';
import { PushService } from '../push/push.service';
import { RealtimeService } from '../realtime/realtime.service';
import {
  approvalText,
  callCommand,
  evidenceOf,
  eventCall,
  hasText,
  noteOriginSessionId,
  promptedEvidenceOf,
  readBeforeRevision4,
  runEventText,
  toolCallText,
  verifierText,
} from './wiki-verify-evidence';
import { enqueueWikiVerifyJob, wikiVerifyJobNeeded } from './wiki-verify-jobs';
import { entryAppliedBy } from './wiki-run-reads';
import { listWikiTrash, moveWikiSpaceToTrash, requestWikiSpacePurge, restoreWikiSpace } from './wiki-trash';
import { wikiChatChoices, wikiSpaceWorkspaces, wikiWorkspacesOfSpaces } from './wiki-workspaces';
import { releasedFilter } from '../common/session-release';

/** `Prisma.TransactionClient`, named once: every write below takes one, never the unmanaged client. */
type Tx = Prisma.TransactionClient;

/**
 * Orbit Wiki's ONE write entry point (design §4.1), and the reads its two doors serve.
 *
 * EVERYTHING THAT WRITES A WIKI ROW COMES THROUGH HERE. `submitChangeset` is what an agent's
 * proposal, the owner's own edit, a maintenance run and an import all reach; `decide` is the owner's
 * answer to what waits in Review; and `revertChangeset` and `rejectEntry` are the owner's answer to
 * what a space's review mode applied without waiting (contract `reviewModes`). No other service
 * writes `wiki_entry`.
 *
 * WHAT APPLIES AT ONCE is the effect policy's answer first and the space's review mode's second
 * (`wikiReviewEffect`): Manual is phase 1 exactly; Tiered applies an add or an amend of what the
 * machine wrote, and Automatic takes the same ops but applies none of them until a verification
 * says so (`recordVerifications`, contract `reviewModes.verification`) — never past the floors: a
 * principle, a tainted op, a change to what the owner wrote or confirmed, the circuit breaker and
 * thirty ops a changeset hold in every mode.
 *
 * THE ENTRY'S STATE HAS EXACTLY TWO WRITERS. `applyOp` and `recomputeFlags` are the only functions
 * that write `wiki_entry.status`, `trust`, `challenged` and `unsupported` — the Wikova lesson
 * (design §3), and `common/db-write-inventory.ts` registers those two writers and no other. What
 * else a write touches is append-only (`wiki_entry_revision`, `wiki_source`), a changeset row, or a
 * column no reader derives a decision from.
 *
 * ACTORS COME FROM CREDENTIALS, NEVER FROM A BODY. The door decides who is asking: the JWT door is
 * the owner (`origin: 'owner'`), the runner door is a session that runner hosts (`origin: 'agent'`),
 * and a headless runner call is an agent with no session — which may still only PROPOSE. No parameter
 * anywhere below could name another owner.
 *
 * WHAT THIS FILE DOES NOT DO YET, and who owns it: the `<orbit_wiki_context>` delivery (T6),
 * the git half of the anchors' re-verification, which runs on a runner (the `anchors` repository operation;
 * what it found is recorded here, `recordAnchorChecks`), and the review queue's 14-day
 * expiry sweep, which the contract gives an `expires_at` and no worker yet. Of the writes the contract has announce a change
 * (`realtime.publishedWhen`), the two below do: a recorded changeset, and a decided one. A space
 * created, a setting changed and a workspace bound announce nothing yet.
 */

// ── The shape of a caller ───────────────────────────────────────────────────────────────────────

/** Who is writing, as their credential proved at the door. */
export interface WikiPrincipal {
  /** The changeset's origin (contract `changesetOrigins`): phase 1 writes `owner` and `agent`. */
  origin: WikiChangesetOrigin;
  ownerId: string;
  /** The authenticated account, on the owner door; null on the runner door. */
  userId: string | null;
  /** The calling session a runner hosts; null headless (and always null on the owner door). */
  sessionId: string | null;
  /**
   * The wiki_job whose pipeline this write is the server's own (P8, migration 0407): a maintenance run the
   * worker executes has no session, and the changesets of one run are one run to the circuit breaker and one
   * proposer to the verification list — this is what names it. Null for every session's write and the owner's.
   */
  jobId?: string | null;
  /**
   * Who authors the revisions the write makes (contract `authorKinds`), when the origin alone does not
   * say: a one-off import the server runs itself is `system`. Left out, the owner's write is the
   * owner's and everything else an agent's.
   */
  authorKind?: WikiAuthor['authorKind'];
  /**
   * A wiki chat's write (contract `agentSurface.chat`, `reviewModes.chat`): `draft` checks a chat's ops for a card
   * (`draftChatOps`), and `apply` records the card the owner pressed as the changeset its acceptance decides in the same
   * transaction (`applyChatOps`). Either way the ops are checked as ever — shape, sources, quotes, redaction,
   * compare-and-set, the taint mark — but not held to the owner-only kinds (the owner's press writes them), the quotas,
   * the review queue or the breaker, which a card takes no place in; and the space's review mode decides nothing of them.
   */
  chat?: 'draft' | 'apply';
  /**
   * The card a chat's `apply` presses: as of its drafting a tool_use_id names another session's call, since what was cited
   * pending then can only be the chat's own (contract `sourceInput.toolUseId`).
   */
  draftId?: string;
}

/**
 * The body of `POST /api/wiki/spaces/:id/changesets` and of the runner door's propose route.
 *
 * `ops` and `rationale` are `unknown` rather than typed: what they must hold is the contract's, and
 * WIKI_SCHEMA is the answer when they do not — a class-validator message cannot carry that code.
 */
export interface WikiProposeInput {
  ops?: unknown;
  rationale?: unknown;
  idempotencyKey?: string;
  dryRun?: boolean;
}

/** What the owner answers, one op at a time. */
export interface WikiDecisionInput {
  opId: string;
  action: WikiDecideAction;
  edited?: unknown;
  reason?: WikiRejectReason;
  note?: string;
  /** `answer`: the place of the answer picked. */
  answer?: number;
  /** `answer`: the id of the question answered. */
  question?: string;
}

/** Who authored the revision an apply writes (contract `authorKinds`). */
export interface WikiAuthor {
  authorKind: 'owner' | 'agent' | 'maintenance' | 'system';
  authorUserId: string | null;
  authorSessionId: string | null;
  changesetOpId: string | null;
}

/**
 * Each refusal code's HTTP status (contracts/wiki.contract.json `refusals`). The service raises the
 * code; the door answers this status, so a caller reading either one is told the same story.
 */
const WIKI_HTTP_STATUS: Readonly<Record<WikiRefusalCode, number>> = {
  WIKI_DISABLED: 404,
  WIKI_SPACE_UNBOUND: 409,
  WIKI_SPACE_MISMATCH: 409,
  WIKI_SCHEMA: 400,
  WIKI_KIND_OWNER_ONLY: 403,
  WIKI_SOURCE_UNRESOLVED: 422,
  WIKI_QUOTE_NOT_FOUND: 422,
  WIKI_REVISION_CONFLICT: 409,
  WIKI_QUOTA: 429,
  WIKI_REVIEW_QUEUE_FULL: 429,
  WIKI_PROBE_REFUSED: 422,
  WIKI_OWNER_CHANNEL_ONLY: 403,
  WIKI_SESSION_EXCLUDED: 403,
  WIKI_IDEMPOTENCY_KEY_REUSED: 409,
  WIKI_CURSOR_BEHIND: 409,
  WIKI_CURSOR_INVALID: 400,
  WIKI_ARTICLE_STALE: 409,
  WIKI_SERVER_EXECUTES: 409,
  WIKI_PLAN_GATE: 422,
  WIKI_PLAN_STALE: 409,
  WIKI_PLAN_UNCONFIRMED: 409,
  WIKI_DOC_INVALID: 422,
  WIKI_MAINTENANCE_RUNNING: 409,
  WIKI_MAINTENANCE_DAILY_LIMIT: 409,
  WIKI_MAINTENANCE_WRONG_REPOSITORY: 409,
  WIKI_SPACE_EXISTS: 409,
};

/** POST /api/wiki/spaces for a repository that already has a wiki in use (docs/wiki-explicit-creation-design.md §3.4). */
const SPACE_EXISTS = 'This repository already has a wiki.';
const WORKSPACE_IN_WIKI = 'This workspace is already in a wiki.';

/** A unique index refused the row (Prisma's P2002, or PostgreSQL's 23505 however it is wrapped). */
function isUniqueViolation(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') return true;
  return /23505|Unique constraint/u.test(String((error as Error | undefined)?.message ?? ''));
}

/** A refusal carrying a contract code, thrown out of the service and answered by the door. */
export class WikiRefusalError extends HttpException {
  /** `status` is the code's own unless a route says otherwise (a read of an entry with no wiki is a 404). */
  constructor(readonly refusal: WikiRefusal, status: number = WIKI_HTTP_STATUS[refusal.code]) {
    super(refusal, status);
  }
}

/** Who is in a space is who reads its entries, so it is the owner's to say, as a review mode is. */
function refuseWorkspaceChange(): never {
  return refuse(
    'WIKI_OWNER_CHANNEL_ONLY',
    'which workspaces are in a wiki is the account owner\'s to say, through an owner channel with no acting session: '
      + 'report what should change, and let a person change it.',
  );
}

/** Moving a wiki to Trash, restoring it and deleting it for good are the owner's, as deleting it was. */
function refuseTrashChange(): never {
  return refuse(
    'WIKI_OWNER_CHANNEL_ONLY',
    'moving a wiki to Trash, restoring it and deleting it for good are the account owner\'s to do, through an owner '
      + 'channel with no acting session: report what should change, and let a person change it.',
  );
}

function refuse(code: WikiRefusalCode, message: string, errors?: WikiFieldError[]): never {
  throw new WikiRefusalError(errors ? { code, message, errors } : { code, message });
}

/**
 * The status a submission's answer is served with (contract `refusalRules.status`).
 *
 * A request that recorded something is a 200. A request none of whose ops was recorded answers with
 * the status of its FIRST failure — a refusal's own code's status, or 409 for a compare-and-set that
 * no longer held — and carries every op's outcome in the body, so a batch whose first op was refused
 * and whose second was recorded is still a 200. A dry run is answered with the status the request
 * would be (contract `refusalRules.dryRun`).
 */
export function answerFor(result: Record<string, unknown>): Record<string, unknown> {
  const status = submissionStatus(result);
  if (status !== 200) throw new HttpException(result, status);
  return result;
}

/** The status behind {@link answerFor}, so a caller that wants the number rather than the answer has it. */
export function submissionStatus(result: { changesetId?: unknown; dryRun?: unknown; ops?: unknown }): number {
  if (result.changesetId !== null && result.changesetId !== undefined) return 200;
  const ops = Array.isArray(result.ops) ? (result.ops as WikiOpOutcome[]) : [];
  // A dry run records nothing BY CONSTRUCTION, so "nothing was recorded" says nothing about it. What it
  // is answered with is what the request would be: 200 when one of its ops would be recorded, and the
  // first failure's status when none would — so a caller that checks before it proposes is told then
  // what the proposal will be told, a ref that names nothing included.
  if (result.dryRun === true && ops.some((op) => op.status !== 'refused' && op.status !== 'conflict')) return 200;
  const first = ops.find((op) => op.status === 'refused' || op.status === 'conflict');
  if (!first) return 200;
  if (first.status === 'conflict') return 409;
  return WIKI_HTTP_STATUS[first.reasons[0]?.code ?? 'WIKI_SCHEMA'];
}

/**
 * An op whose compare-and-set no longer holds. Not a refusal: the answer the contract gives it is the
 * current revision and a diff (`opRules.compareAndSet`), which is what this carries to the caller.
 */
class WikiConflict extends Error {
  constructor(readonly outcome: WikiOpOutcome) {
    super('the base revision this op was written against is no longer current');
  }
}

/**
 * A source as the server resolved it: the record it names, the quote taken from it, and whether that
 * quote could be checked against the record's own text yet. A turn of the calling session may not be
 * stored at the moment it is cited, and a commit's text is not in this database at all, so a quote
 * can be real and still unverified — the review card says so (§4.3).
 */
interface ResolvedSource {
  kind: WikiSourceKind;
  ref: string;
  locator: Prisma.InputJsonValue;
  quote: string | null;
  quoteVerified: boolean;
  tainted: boolean;
  /** The record is the owner's own words: a turn they sent, or an AskUserQuestion they answered. */
  ownerWords: boolean;
  /** The session the record belongs to, where it belongs to one: what "independent sessions" count. */
  sessionId: string | null;
  /**
   * A tool call of the calling session's own that is not stored yet (contract `sourceInput.toolUseId`): the runner
   * delivers a turn's calls in batches, so a call made a moment before can be cited before its row exists. It is kept by
   * the tool_use_id it was cited by, its quote unverified, and stored nowhere until the op settles, which resolves it again.
   * So is one stored without its result yet, whose quote is not in what is stored of it (contract `sourceInput.pending`):
   * the result comes in a later batch, and the settle checks the quote against the whole record.
   */
  pending?: boolean;
}

/** An entry's content, as it is about to be written. */
interface PreparedDraft {
  kind: WikiKind;
  title: string;
  summary: string;
  fields: unknown;
  topics: string[];
  aliases: string[];
  anchors: WikiAnchorInput[];
}

/** One op, after every check that refuses nothing: what to write, and under which effect. */
interface PreparedOp {
  seq: number;
  op: WikiOp;
  /** The entry the op is about; null for an add. */
  entryId: string | null;
  baseRevision: number | null;
  /** The op as submitted, redacted. This is what Review shows and what an accepted op applies. */
  payload: Record<string, unknown>;
  similar: WikiSimilar[];
  tainted: boolean;
  /** The agent's note the op came from: the server's own word (`submitChangeset`), and null for every other op. */
  promptedBy?: WikiPromptedBy | null;
  /** The effect policy's answer (§4.2), under the space's review mode: does this op take effect before the owner sees it? */
  applied: boolean;
  /**
   * Automatic took it: it waits for its verification (contract `reviewModes.verification.waits`) —
   * not applied, not a Review card, and counted by neither the queue nor the quotas. Its verdict
   * decides it later (`recordVerifications`).
   */
  verifying: boolean;
  /** Set when the REVIEW MODE took it (contract `reviewModes.effect`): the mode, and — for Tiered — the trust it leaves. */
  byMode: WikiReviewEffect['byMode'];
  /** Drawn into Review as a spot check (`reviewModes.spotChecks`): applied, and still waiting for the owner. */
  spotCheck: boolean;
  /**
   * Whether the op goes on waiting for the owner's answer after it has taken effect.
   *
   * True for everything the policy holds back, and for a challenge — whose flag takes effect at once
   * while the answer it asks for is the owner's (`challengeRule`: "the owner answers it in Review:
   * Re-confirm, Amend or Retire"). A challenge recorded `auto_applied` would leave Review with nothing
   * to press and the entry out of the push forever.
   */
  waitsForOwner: boolean;
  /**
   * The pending challenge of the same entry this amend answers (`answersChallenge`, contract
   * `reviewModes.challenge`): written on the op's row, and closed when the amend takes effect. Null for
   * every other op, and for an amend that names none.
   */
  answersChallenge: string | null;
  sources: ResolvedSource[];
  draft: PreparedDraft | null;
  changes: WikiEntryChanges | null;
}

/**
 * One thing to apply to an entry. `promote`, `confirm` and `reject` are not wiki ops: they are what
 * the owner's acceptance and refusal do to a proposal, or to what a review mode applied at once, and
 * they go through `applyOp` for the one reason that matters — the entry's status and trust have
 * exactly one writer. `reopen` is the one way back out of a rejection: a lineage a verdict rejected
 * without being able to read its sources, proposed again (`reviewModes.verification.reopen`).
 * `anchor_check` is not a wiki op either: it is what a maintenance run's re-verification found
 * (`recordAnchorChecks`), and it can move an entry's trust, which is why it comes here too. `downgrade` is
 * neither: it is the close of a history backfill (`downgradeNoteEntries`), which moves an entry's trust alone.
 */
interface WikiApplyInstruction {
  op: WikiOp | 'promote' | 'confirm' | 'reject' | 'reopen' | 'unretire' | 'anchor_check' | 'downgrade';
  entryId: string | null;
  draft: PreparedDraft | null;
  changes: WikiEntryChanges | null;
  payload: Record<string, unknown>;
  sources: readonly ResolvedSource[];
  tainted: boolean;
  /**
   * The owner has not accepted this yet: the lineage is born proposed and nothing live changes. An
   * add and a supersede are written either way (the entry IS the proposal), a challenge writes only
   * its flag, and every other op writes nothing until it is decided.
   */
  proposed?: boolean;
  /** What a promotion leaves behind: `owner` for the owner's own write, `confirmed` for everything
   *  else — an agent's proposal the owner accepted, edited or not (contract `trust.onApply`) — and
   *  `auto` or `unreviewed` for an add the space's review mode applied. */
  promotedTrust?: WikiTrust;
  /** An amend's trust afterwards, when it changes it: what a review mode leaves, `confirmed` once the
   *  owner has put their hand to an entry the machine wrote, `unreviewed` for a revision a revert or a
   *  rejected spot check restored. Left out, an amend keeps the trust it found. */
  trustAfter?: WikiTrust;
}

/**
 * What a changeset's ops are held to besides their own checks (contract `limitNotes.quota`,
 * `reviewModes.floors`): the space's mode and settings, the review queue, the ops that wait for the
 * owner, and the circuit breaker's reading. Read once when the changeset begins and advanced as each
 * op is recorded, so every op is judged against the ones before it in the same request.
 */
interface ChangesetBudget {
  mode: WikiReviewMode;
  autoAcceptReinforce: boolean;
  /** The space's pending ops that wait on the owner's decision: the review queue. A spot check does
   *  not count (`reviewModes.spotChecks.card`), and an op waiting for its verification is not pending. */
  pendingInSpace: number;
  /** Ops that wait for the owner: this request's so far, and the calling session's before it. */
  waitingInRequest: number;
  waitingInSession: number;
  /** Session-submitted verifying negative ops (`retire`/`supersede`): capped at `opsPerSession` (15) in `prepareOp`. */
  verifyingNegativeInRequest: number;
  verifyingNegativeInSession: number;
  /** The space's active entries when the changeset began, and the entries the mode changed in it. */
  activeAtStart: number;
  changedByMode: Set<string>;
  /** A maintenance run's changeset counts the breaker over the whole run (wiki-maintenance-breaker.ts). */
  breakerScope: WikiBreakerReading['scope'];
  /** How many ops the space's review mode had applied before this one: what the spot-check draw counts. */
  appliedByModeBefore: number;
}

/**
 * What the close of a history backfill read and did (contract `maintenance.job.server.backfill.downgrade`): the printed
 * report. `examined` is every live `auto` entry with a live note source on its current revision, `firstHand` those it leaves
 * alone, `noFirstHand` those without, with their ids and kinds, whether or not this call was asked to write. `downgraded` is
 * what it wrote, `moved` what it no longer could, because the entry had changed since it was read.
 */
export interface WikiNoteDowngradeReport {
  spaceId: string;
  apply: boolean;
  examined: number;
  firstHand: number;
  noFirstHand: number;
  downgraded: number;
  moved: number;
  batches: number;
  byKind: Record<string, number>;
  entryIds: string[];
}

/**
 * A revert's restorations, by entry: the sources of the revision each amend puts back, and the trust it leaves —
 * `unreviewed` for what a review mode applied (`trust.onApply.undoneByRevertOrSpotCheck`), and for a chat's Apply the
 * trust the entry had before the press (`chat.presses.undo`).
 */
type Restorations = ReadonlyMap<string, { sources: readonly ResolvedSource[]; trust: WikiTrust; topicsOnly?: true; restoration?: true }>;

/** One op of a chat's card, as `draftChatOps` checked it: drafted, or the conflict or refusal it met. */
export interface CheckedChatOp {
  seq: number;
  outcome: WikiOpOutcome;
  /** What the card keeps of a drafted op; null for a conflict or a refusal. */
  drafted: {
    op: WikiOp;
    entryId: string | null;
    baseRevision: number | null;
    payload: Record<string, unknown>;
    similar: WikiSimilar[];
    tainted: boolean;
  } | null;
}

/** A chat's ops as `draftChatOps` hands them to the card's writer, in the drafting call's transaction. */
export interface CheckedChatOps {
  space: { id: string; settings: WikiSpaceSettings };
  ops: CheckedChatOp[];
  /** The request's digest under its key, as a changeset's is: a replay is told apart by it. */
  requestSha256: string | null;
  /** Whether the chat had read the web before this call (contract `effectPolicy.taintedRule`). */
  sessionTainted: boolean;
}

/** What a chat's Apply recorded (`applyChatOps`). */
export interface ChatApplyRecord {
  changesetId: string;
  ops: Array<{ seq: number; op: WikiOp; opId: string; decision: string; entryId: string | null; revision: number | null }>;
  /** Each entry an amend of the card changed, with the trust it had before the press: what Undo puts back. */
  trustBefore: Record<string, WikiTrust>;
  /** The entries the press wrote or flagged: a new lineage's, and every other op's target. */
  entryIds: string[];
}

/**
 * How long a submission's transaction may stay open, and wait for a connection to open in: 15 s and
 * 5 s, where Prisma's defaults are 5 s and 2 s.
 *
 * Thirty adds are some three hundred statements, and on this host at a load of 30 each can take 10–25 ms:
 * that is how the default closed a maintenance run's changeset under it (P2028, 2026-09-29) and threw the
 * run's work away. What grew with the space — the near neighbours — is read before the transaction opens
 * (`ChangesetNeighbours`); this is the margin for what cannot move out, not room for a slow query:
 * wiki-scale.pg.spec.ts holds the transaction well under the old 5 s without it.
 *
 * An anchor check's transaction (`recordAnchorChecks`) has the same budget, for the reason given there.
 */
const CHANGESET_TRANSACTION = { timeout: 15_000, maxWait: 5_000 };

/** What a spot-check rejection did to the space's mode, for the one notification it earns. */
interface ReviewModeTrip {
  spaceId: string;
  title: string;
  rejected: number;
  window: number;
}

/** What an unsupported maintenance verdict did to an Automatic space's extraction cooldown, for the one notification it earns. */
interface VerificationTrip {
  spaceId: string;
  title: string;
  unsupported: number;
  window: number;
  cooldownUntil: string;
}

/** One verdict as the service reads it, from the server's verify and maintain jobs or the import's own call. */
type VerdictInput = Pick<WikiVerdictInput, 'opId' | 'verdict' | 'reason' | 'model' | 'duplicateOf'>;

/** A verdict the service will not record, with the status its outcome carries (the runner door's answer before P11). */
class VerdictRefusal extends Error {
  constructor(
    readonly httpStatus: number,
    message: string,
    readonly code?: WikiRefusalCode,
  ) {
    super(message);
  }
}

// ── Pure helpers ────────────────────────────────────────────────────────────────────────────────

/**
 * A repository URL as a wiki space normalizes it (design §2.1): the remote without its scheme,
 * userinfo, trailing `.git` or trailing `/`, so `git@github.com:a/b.git` and `https://github.com/a/b`
 * are one codebase. The scheme is dropped from `canonicalRepoUrl`'s spelling rather than arrived at
 * by a second parser: repository identity has one normalizer in this tree, and the wiki's CHECK
 * (`repo_url_norm NOT LIKE '%://%'`) is the only thing that differs.
 */
export function normalizeRepoUrl(raw: string): string | null {
  const canonical = canonicalRepoUrl(raw);
  if (canonical === null) return null;
  const bare = canonical.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '');
  const trimmed = bare.replace(/\/+$/u, '').replace(/\.git$/u, '');
  return trimmed === '' ? null : trimmed;
}

/** A space slug from a normalized repository, a title, or a name the owner typed. */
export function slugFromText(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, WIKI_LIMITS.slugMaxChars)
    .replace(/-+$/u, '');
  return slug === '' ? 'wiki' : slug;
}

/** Whitespace-normalized text: what a quote is compared against. */
export function normalizeForQuote(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

/** Is the quote in the record, once both are read the way a person reads them? */
function quoteHolds(sourceText: string, quote: string): boolean {
  return normalizeForQuote(sourceText).includes(normalizeForQuote(quote));
}

/**
 * Is a quote that is not in the record verbatim there as the redactor leaves the record (contract `sourceRules.quote`)?
 * Only a quote the redactor would leave as it is — one in redacted form, as a quote kept after its redaction is — is
 * looked for in the record's text redacted with the same literals. A quote that still carries a value is held to the
 * record's own words, so a value the record does not hold is never found because both would read [redacted].
 */
function quoteHoldsRedacted(sourceText: string, quote: string, literals: readonly string[]): boolean {
  if (redactSecrets(quote, { literals }).redacted) return false;
  return quoteHolds(redactSecrets(sourceText, { literals }).text, quote);
}

/**
 * Does this read as a tool probe rather than as knowledge (`WIKI_PROBE_REFUSED`, Wikova 4db6610f)?
 *
 * Deliberately narrow. An entry whose title CONTAINS the word is knowledge — "Testing strategy" is a
 * convention a project may well have — while a title that IS the word, or that carries the
 * write-check marker anywhere, is a tool test. The refusal tells the agent the tool works and not to
 * retry, because the other reading — "my call failed, let me try again" — is what makes a probe cost
 * a round trip.
 */
export function looksLikeProbe(title: string, texts: readonly string[]): boolean {
  const trimmed = title.trim();
  if (/TEST_WRITE_CHECK/iu.test(trimmed)) return true;
  if (texts.some((text) => /TEST_WRITE_CHECK/iu.test(text))) return true;
  return /^(?:test|testing|probe|ping)[\s:_-]*\d*$/iu.test(trimmed);
}

/**
 * Is this conversation turn the owner's own words (contract `reviewModes.tiered.auto.ownerWords`)?
 *
 * A message or a steer the user door filed with an explicit routing intent, under a key no part of
 * the control plane mints. The runner door — a coordinator's send, an agent's steer, whatever key it
 * was handed — files no intent at all, and every turn Orbit queues on its own account is keyed in a
 * namespace of its own (`isOrbitAuthoredTurn`), so neither can read as the owner. What this leaves
 * out on purpose: a turn from a client that sends no intent (the Apple apps, today) is not
 * recognized, and its entry reads Unreviewed until the owner confirms it — a false negative costs a
 * label, a false positive would push an agent's claim as the owner's.
 */
export function isOwnerTurn(turn: { kind: string; sendIntent: string | null; clientTurnId: string }): boolean {
  if (turn.kind !== 'message' && turn.kind !== 'steer') return false;
  return turn.sendIntent !== null && !isOrbitAuthoredTurn(turn.clientTurnId);
}

/** An AskUserQuestion a person answered: the approval route writes `decided_by_id`, and nothing else does. */
function isOwnerAnswer(approval: { toolName: string; status: string; answers: unknown; decidedById: string | null }): boolean {
  return approval.toolName === 'AskUserQuestion' && approval.status === 'ALLOWED' && approval.answers !== null
    && approval.decidedById !== null;
}

/** Where a conversation turn's words came from (`wikiEvidenceClass`). */
function turnEvidenceClass(turn: {
  kind: string;
  sendIntent: string | null;
  clientTurnId: string;
  senderSessionId: string | null;
  session: { taskId: string | null; parentSessionId: string | null };
}): WikiEvidenceClass {
  return wikiEvidenceClass({
    kind: 'turn',
    ownerWords: isOwnerTurn(turn),
    turnKind: turn.kind,
    clientTurnId: turn.clientTurnId,
    orbitAuthored: isOrbitAuthoredTurn(turn.clientTurnId),
    senderSessionId: turn.senderSessionId,
    sessionTaskId: turn.session.taskId,
    sessionParentId: turn.session.parentSessionId,
  });
}

/**
 * Is the op a review mode applies at 0-based `position` among the space's the one its block of
 * `every` draws (contract `reviewModes.spotChecks.trigger`)? Tiered's block is `spotCheckEvery`, and
 * Automatic's is `automaticSpotCheckEvery`.
 *
 * Exactly one per block, at a place read off a digest of the space and the block's number: the same
 * space and position always answer the same, so a retried transaction or a replay draws the same op,
 * and nothing about the draw depends on when it ran.
 */
export function isSpotCheckDraw(spaceId: string, position: number, every: number = WIKI_REVIEW_RULES.spotCheckEvery): boolean {
  const block = Math.floor(position / every);
  const drawn = parseInt(sha256(`wiki-spot-check:${spaceId}:${block}`).slice(0, 8), 16) % every;
  return position % every === drawn;
}

/** JSON with object keys sorted, so the same content digests the same however a client spelled it. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The digest a revision is keyed by: the entry's content, canonically serialized. */
function contentSha256(content: PreparedDraft): string {
  return sha256(
    canonicalJson({
      title: content.title,
      summary: content.summary,
      fields: content.fields,
      topics: content.topics,
      aliases: content.aliases,
      anchors: content.anchors,
    }),
  );
}

/** A string's characters, counted the way the schema's CHECK counts them. */
const lengthOf = (value: string): number => [...value].length;

/** The kind a draft names, when it names one this phase writes. */
function draftKind(value: unknown): WikiKind | null {
  const kind = (value as { kind?: unknown } | null)?.kind;
  return typeof kind === 'string' && (WIKI_KINDS as readonly string[]).includes(kind) ? (kind as WikiKind) : null;
}

/** Every string a draft carries, for the probe check to read. */
function draftTexts(draft: { title?: unknown; summary?: unknown; fields?: unknown }): string[] {
  return [draft.title, draft.summary, JSON.stringify(draft.fields ?? {})].filter(
    (text): text is string => typeof text === 'string',
  );
}

// ── Views ───────────────────────────────────────────────────────────────────────────────────────

export const ENTRY_SELECT = {
  id: true,
  spaceId: true,
  kind: true,
  status: true,
  trust: true,
  currentRevision: true,
  title: true,
  summary: true,
  fields: true,
  topics: true,
  aliases: true,
  anchors: true,
  anchorState: true,
  anchorCheckedRef: true,
  anchorCheckedAt: true,
  tainted: true,
  challenged: true,
  unsupported: true,
  pinned: true,
  supersedesId: true,
  supersededById: true,
  validFrom: true,
  validTo: true,
  recordedAt: true,
  retiredAt: true,
} satisfies Prisma.WikiEntrySelect;

export type EntryRow = Prisma.WikiEntryGetPayload<{ select: typeof ENTRY_SELECT }>;

export const CHANGESET_SELECT = {
  id: true,
  spaceId: true,
  origin: true,
  sessionId: true,
  rationale: true,
  status: true,
  createdAt: true,
  decidedAt: true,
  expiresAt: true,
  ops: {
    select: {
      id: true,
      changesetId: true,
      seq: true,
      op: true,
      entryId: true,
      baseRevision: true,
      payload: true,
      similar: true,
      tainted: true,
      decision: true,
      decisionReason: true,
      decisionNote: true,
      resultEntryId: true,
      resultRevision: true,
      decidedAt: true,
      appliedByMode: true,
      spotCheck: true,
      verificationVerdict: true,
      verificationReason: true,
      verificationModel: true,
      verifiedAt: true,
      verificationDuplicateOf: true,
      verificationEvidence: true,
      verificationHistory: true,
    },
    orderBy: { seq: 'asc' },
  },
} satisfies Prisma.WikiChangesetSelect;

export type ChangesetRow = Prisma.WikiChangesetGetPayload<{ select: typeof CHANGESET_SELECT }>;

/** An entry as the wire describes it (`WikiEntry` in `src/shared/src/wiki.ts`). */
export function entryView(row: EntryRow): Record<string, unknown> {
  return {
    id: row.id,
    spaceId: row.spaceId,
    kind: row.kind,
    status: row.status,
    trust: row.trust,
    currentRevision: row.currentRevision,
    title: row.title,
    summary: row.summary,
    fields: row.fields,
    topics: row.topics,
    aliases: row.aliases,
    anchors: row.anchors,
    anchorState: row.anchorState,
    anchorCheckedRef: row.anchorCheckedRef,
    anchorCheckedAt: row.anchorCheckedAt?.toISOString() ?? null,
    tainted: row.tainted,
    challenged: row.challenged,
    unsupported: row.unsupported,
    pinned: row.pinned,
    supersedesId: row.supersedesId,
    supersededById: row.supersededById,
    validFrom: row.validFrom.toISOString(),
    validTo: row.validTo?.toISOString() ?? null,
    recordedAt: row.recordedAt.toISOString(),
    retiredAt: row.retiredAt?.toISOString() ?? null,
  };
}

/**
 * A changeset as the wire describes it (`WikiChangeset`). Given `entryTitles`, every op also carries
 * the title of the entry it names (`entryTitle`, null for an op that names none) — Review's read.
 */
export function changesetView(row: ChangesetRow, entryTitles?: ReadonlyMap<string, string>): Record<string, unknown> {
  return {
    id: row.id,
    spaceId: row.spaceId,
    origin: row.origin,
    sessionId: row.sessionId,
    // No door ever knew the call a proposal came from, and the column was dropped (migration 1971): kept on the wire, null.
    toolCallId: null,
    rationale: row.rationale,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    ops: row.ops.map((op) => ({
      id: op.id,
      changesetId: op.changesetId,
      seq: op.seq,
      op: op.op,
      entryId: op.entryId,
      baseRevision: op.baseRevision,
      payload: payloadView(op.payload),
      similar: op.similar,
      tainted: op.tainted,
      decision: op.decision,
      decisionReason: op.decisionReason,
      decisionNote: op.decisionNote,
      resultEntryId: op.resultEntryId,
      resultRevision: op.resultRevision,
      decidedAt: op.decidedAt?.toISOString() ?? null,
      appliedByMode: op.appliedByMode,
      spotCheck: op.spotCheck,
      verification: verificationView(op),
      verificationHistory: op.verificationHistory,
      ...(entryTitles ? { entryTitle: op.entryId ? (entryTitles.get(op.entryId) ?? null) : null } : {}),
    })),
  };
}

/**
 * An op's payload as the wire reads it: all of it but where a paused investigation stood (`investigation`), which is the agent's
 * to continue from and nobody's to read.
 */
function payloadView(payload: Prisma.JsonValue): Prisma.JsonValue {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || !('investigation' in payload)) return payload;
  const { investigation: _investigation, ...shown } = payload;
  return shown;
}

/** An op's verification trail as the wire reads it (`WikiOpVerification`), or null before a verdict. */
export function verificationView(op: {
  verificationVerdict: string | null;
  verificationReason: string | null;
  verificationModel: string | null;
  verifiedAt: Date | null;
  verificationDuplicateOf: string | null;
  verificationEvidence: string | null;
}): Record<string, unknown> | null {
  if (op.verificationVerdict === null || op.verifiedAt === null) return null;
  return {
    verdict: op.verificationVerdict,
    reason: op.verificationReason,
    model: op.verificationModel,
    at: op.verifiedAt.toISOString(),
    duplicateOf: op.verificationDuplicateOf,
    evidence: op.verificationEvidence,
  };
}

/** The window the home page's usage block counts over — the design's "this week" (§12.1). */
const WIKI_USAGE_WINDOW_DAYS = 7;

/**
 * A topic's name when the space has never declared one: the slug read as words.
 *
 * The slug is the only name an entry carries (`topics` is a list of slugs), so a topic's page has to
 * be able to title itself from it — `tasks-dispatch` reads back as "Tasks dispatch". Only the first
 * word is capitalised: a slug cannot say which of its words the owner would have capitalised, and
 * title-casing every one of them invents an emphasis nobody wrote.
 */
export function topicTitleFromSlug(slug: string): string {
  const words = slug.split('-').filter((word) => word.length > 0);
  if (words.length === 0) return slug;
  return [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ');
}

/**
 * A session's call where there is no wiki (docs/wiki-explicit-creation-design.md §3.3): what its search answers with, and
 * the sentence a write is refused with. Agents read these; the owner is the only one who starts a wiki.
 */
const NO_WIKI = {
  unavailable: 'no_wiki',
  message: 'No wiki for this repository yet, so nothing was recorded. Only the owner can start one: if they asked for a '
    + 'wiki here, file request_owner_action with kind WIKI_CREATE; otherwise carry on without it.',
} as const;
const WIKI_IN_TRASH = {
  unavailable: 'wiki_in_trash',
  message: 'The wiki for this repository is in Trash: the owner restores it from Trash.',
} as const;

// ── The service ─────────────────────────────────────────────────────────────────────────────────

@Injectable()
export class WikiService {
  private readonly logger = new Logger(WikiService.name);

  constructor(
    private readonly prisma: PrismaService,
    // The one thing that leaves this service other than a return value: `wiki.changed`, published
    // after a write's transaction commits and only when one recorded something (`publishWikiChanged`
    // carries the argument). An accelerant and nothing more — contract `realtime.correctness` — so
    // it is defaulted, and the specs that construct this service by hand do not each have to stub a
    // hub they never read. `RealtimeModule` is global, so Nest injects the real one by type.
    private readonly realtime: RealtimeService = undefined as unknown as RealtimeService,
    // The one notification the review modes send: a space the spot checks sent back to Manual
    // (contract `reviewModes.spotChecks.trip`). Best-effort and after the commit, like the nudge
    // above, and defaulted for the same reason.
    private readonly push: PushService = undefined as unknown as PushService,
  ) {}

  // ── Spaces (§2.1) ─────────────────────────────────────────────────────────────────────────────

  /**
   * The space a runner call writes into: the calling session's workspace, bound on first use to the wiki already in use
   * for its repository, or a space a headless call named (it has no session, and so no workspace to derive one from).
   * A call with a session reaches its workspace's wiki and no other: a spaceId it names never widens that.
   *
   * Binding a workspace is what the owner agreed to share (contract `readBoundary`), so this is also
   * the read boundary: a session whose workspace is in no wiki is refused WIKI_SPACE_UNBOUND with one sentence
   * saying why. NOTHING HERE MAKES A WIKI (docs/wiki-explicit-creation-design.md §3.1): only the owner does, so a
   * repository with no wiki in use is told so rather than given an empty one.
   */
  async resolveSpaceForCall(ownerId: string, sessionId: string | null, namedSpaceId?: string | null): Promise<string> {
    const found = await this.locateSpaceForCall(ownerId, sessionId, namedSpaceId);
    if ('spaceId' in found) return found.spaceId;
    return refuse('WIKI_SPACE_UNBOUND', found.message);
  }

  /**
   * The space a runner call reads, or why there is none: `unavailable` and the sentence a write is refused with
   * (design §3.3). A workspace the owner left out is still refused here, and a headless call that names no space too.
   */
  async locateSpaceForCall(
    ownerId: string,
    sessionId: string | null,
    namedSpaceId?: string | null,
  ): Promise<{ spaceId: string } | { unavailable: WikiSearchUnavailable; message: string }> {
    if (sessionId) {
      const session = await this.prisma.session.findFirst({
        where: { id: sessionId, ownerId },
        select: { id: true, workspaceId: true },
      });
      if (!session) throw new NotFoundException('no such session');
      if (session.workspaceId) {
        // A row naming a wiki in Trash reads as no row (contract `space.trash.sessions`): a workspace on a repository
        // goes on to the wiki in use for it, and one with no repository is told its wiki is in Trash.
        const bound = await this.prisma.wikiSpaceWorkspace.findFirst({
          where: { workspaceId: session.workspaceId, ownerId },
          select: { spaceId: true, leftOutAt: true, space: { select: { deletedAt: true } } },
        });
        const inUse = bound && bound.space.deletedAt === null ? bound : null;
        if (inUse?.leftOutAt) return refuse('WIKI_SPACE_UNBOUND', 'The owner left this workspace out of its wiki.');
        if (inUse) return { spaceId: inUse.spaceId };
        const workspace = await this.prisma.workspace.findFirst({
          where: { id: session.workspaceId, ownerId },
          select: { id: true, repoUrl: true },
        });
        if (workspace?.repoUrl) {
          const normalized = normalizeRepoUrl(workspace.repoUrl);
          const spaceId = normalized === null ? null : await this.bindOnFirstUse(ownerId, workspace.id, normalized);
          if (spaceId) return { spaceId };
          const trashed = normalized === null
            ? null
            : await this.prisma.wikiSpace.findFirst({
              where: { ownerId, trashedRepoUrlNorm: normalized, deletedAt: { not: null } },
              select: { id: true },
            });
          return trashed ? WIKI_IN_TRASH : NO_WIKI;
        }
        if (bound) {
          return {
            unavailable: 'wiki_in_trash',
            message: 'The wiki this workspace is in was moved to Trash: the owner restores it from Trash, or binds the workspace '
              + 'to another wiki in Wiki settings.',
          };
        }
      }
    }
    // A session's workspace is in no wiki: whatever it named, that is the answer.
    if (sessionId) return NO_WIKI;
    if (namedSpaceId) {
      const space = await this.prisma.wikiSpace.findFirst({
        where: { id: namedSpaceId, ownerId, deletedAt: null },
        select: { id: true },
      });
      if (!space) throw new NotFoundException('no such wiki space');
      return { spaceId: space.id };
    }
    return refuse(
      'WIKI_SPACE_UNBOUND',
      'A call with no session is in no workspace, so it names the wiki space it writes to (spaceId).',
    );
  }

  /**
   * A workspace with a repository joins its owner's wiki in use for that repository: one row, written on first use.
   * Null when the repository has no wiki in use, and then nothing is written — a tool call never makes a wiki
   * (docs/wiki-explicit-creation-design.md §3.1), and so never asks for a plan draft either.
   */
  private async bindOnFirstUse(ownerId: string, workspaceId: string, normalized: string): Promise<string | null> {
    return withTransactionRetry(
      this.prisma,
      async (tx) => {
        const existing = await tx.wikiSpace.findFirst({
          where: { ownerId, repoUrlNorm: normalized, deletedAt: null },
          select: { id: true },
        });
        if (!existing) return null;
        const spaceId = existing.id;
        // The binding is keyed by the workspace alone (`workspace_id` is unique), so a second session
        // of the same workspace finds the row it already has rather than making a second one.
        await tx.wikiSpaceWorkspace.upsert({
          where: { workspaceId },
          create: { spaceId, ownerId, workspaceId },
          update: {},
          select: { id: true },
        });
        // A row naming a wiki in Trash moves to this one, and the workspace with it: it joined another wiki meanwhile,
        // so a restore of that one leaves it here (contract `space.trash.restore`).
        await tx.wikiSpaceWorkspace.updateMany({
          where: { workspaceId, ownerId, space: { deletedAt: { not: null } } },
          data: { spaceId, leftOutAt: null },
        });
        return spaceId;
      },
      loggedRetry(this.logger, 'wiki.bindOnFirstUse'),
    );
  }

  /**
   * A space was created (contract `plan.jobs.trigger`, criterion 11): its plan's first draft is asked
   * for — made at once as the wiki-worker's job, or held with why. After the space's own write committed,
   * and never failing it: a draft not asked for now is asked for by the owner.
   */
  private async spaceCreated(ownerId: string, spaceId: string, requestedByUserId: string | null): Promise<void> {
    await this.planJobFact(() => requestWikiPlanJob(this.prisma, {
      ownerId,
      spaceId,
      kind: 'draft',
      instructions: null,
      trigger: 'space_created',
      requestedByUserId,
    }));
  }

  /** A fact about a space's plan jobs, taken. Logged, never thrown. */
  private async planJobFact(take: () => Promise<unknown>): Promise<void> {
    try {
      await take();
    } catch (error) {
      this.logger.warn(`a plan job of a space was not moved on: ${(error as Error).message}`);
    }
  }

  /** A workspace with no repository put in the space just made for it: refused while another wiki in use has it. */
  private async joinNewSpace(tx: Tx, ownerId: string, spaceId: string, workspaceId: string): Promise<void> {
    // The row is taken or made first, so two creates for one workspace wait here and the second reads the first's.
    await tx.wikiSpaceWorkspace.createMany({ data: [{ spaceId, ownerId, workspaceId }], skipDuplicates: true });
    const [row] = await tx.$queryRaw<Array<{ spaceId: string; taken: boolean }>>`
      SELECT m."space_id"::text AS "spaceId", (m."left_out_at" IS NULL AND s."deleted_at" IS NULL) AS "taken"
        FROM "wiki_space_workspace" m JOIN "wiki_space" s ON s."id" = m."space_id"
       WHERE m."workspace_id" = ${workspaceId}::uuid AND m."owner_id" = ${ownerId}::uuid FOR UPDATE OF m`;
    if (row.spaceId === spaceId) return;
    if (row.taken) return refuse('WIKI_SPACE_EXISTS', WORKSPACE_IN_WIKI);
    await tx.wikiSpaceWorkspace.update({ where: { workspaceId }, data: { spaceId, leftOutAt: null } });
  }

  /** One space row, under a slug and a repository that are unique within its owner. */
  private async createSpaceRow(
    tx: Tx,
    ownerId: string,
    title: string,
    repoUrlNorm: string | null,
    slug?: string,
  ): Promise<string> {
    const taken = await tx.wikiSpace.findMany({ where: { ownerId }, select: { slug: true } });
    const slugs = new Set(taken.map((row) => row.slug));
    const base = slugFromText(slug ?? repoUrlNorm ?? title);
    let candidate = base;
    for (let n = 2; slugs.has(candidate); n += 1) candidate = `${base.slice(0, 60)}-${n}`;
    const created = await tx.wikiSpace.create({
      data: {
        ownerId,
        slug: candidate,
        title: title.trim().slice(0, WIKI_LIMITS.titleMaxChars) || candidate,
        repoUrlNorm,
        // Written out, review mode included: a space made from here on is Automatic (the default).
        // A space made BEFORE review modes has no `reviewMode` key and reads as Manual
        // (`wikiSpaceSettings`) — deliberately not backfilled, because until Wiki settings
        // can show the mode and switch it (criterion 8) a space that started applying its agents'
        // proposals would be a change of behaviour its owner could neither see nor undo.
        // A space made from here on is not Orbit's until it says so: platform rules are off-topic in it
        // (`maintenance.platformKnowledge`). A space made before this has no mark and keeps them.
        settings: { ...WIKI_DEFAULT_SPACE_SETTINGS, maintenance: { ...WIKI_DEFAULT_SPACE_SETTINGS.maintenance, platformKnowledge: 'off_topic' } },
      },
      select: { id: true },
    });
    return created.id;
  }

  /**
   * The owner's spaces, each with what the contract's `space.list` adds to a row: the ops waiting in
   * Review (`pendingOps`) and the things of its plan that wait on the owner (`planWaiting`) — the two the
   * drawer's and the sidebar's number adds up over the spaces (design §12.3.3) — the open challenges that
   * are maintenance's instead (`maintenanceChallenges`, in no count of what waits), the live workspaces in it
   * (`workspaceIds`), and its confirmed plan's documents, written of how many — the directory's
   * `docs`, null while it has no confirmed plan.
   */
  async listSpaces(reader: WorkReader): Promise<Array<Record<string, unknown>>> {
    const { ownerId } = viewerFrom(reader);
    const spaces = await this.prisma.wikiSpace.findMany({
      where: { ownerId, deletedAt: null },
      orderBy: { slug: 'asc' },
      select: {
        id: true,
        slug: true,
        title: true,
        repoUrlNorm: true,
        rootCommitSha: true,
        settings: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    const [pending, handled, autoSpotChecks] = await Promise.all([
      this.prisma.wikiChangesetOp.findMany({
        where: { ownerId, decision: 'pending', ...(await seenAmong(this.prisma, reader, 'wiki_changeset_op', Prisma.sql`c.owner_id = ${ownerId}::uuid AND c.decision = 'pending'`)) },
        select: { id: true, changeset: { select: { spaceId: true } } },
      }),
      wikiMaintenanceChallenges(this.prisma, ownerId),
      wikiAutomaticSpotChecks(this.prisma, ownerId),
    ]);
    const counts = new Map<string, number>();
    const handledCounts = new Map<string, number>();
    for (const op of pending) {
      if (handled.has(op.id)) {
        handledCounts.set(op.changeset.spaceId, (handledCounts.get(op.changeset.spaceId) ?? 0) + 1);
        continue;
      }
      if (autoSpotChecks.has(op.id)) continue;
      counts.set(op.changeset.spaceId, (counts.get(op.changeset.spaceId) ?? 0) + 1);
    }
    const ids = spaces.map((space) => space.id);
    const [waiting, workspaces, plans] = await Promise.all([
      wikiPlanWaitingOfSpaces(this.prisma, ownerId, spaces),
      wikiWorkspacesOfSpaces(this.prisma, ownerId, spaces, { live: true }),
      this.prisma.wikiPlan.findMany({
        where: { ownerId, spaceId: { in: ids }, status: 'confirmed' },
        select: { spaceId: true, docs: { select: { slug: true } } },
      }),
    ]);
    // Written as the directory counts it (WikiDocs.directory): a stored document the confirmed plan names.
    const stored = plans.length === 0
      ? []
      : await this.prisma.wikiDoc.findMany({ where: { ownerId, spaceId: { in: plans.map((plan) => plan.spaceId) } }, select: { spaceId: true, slug: true } });
    const docs = new Map(plans.map((plan) => {
      const slugs = new Set(plan.docs.map((doc) => doc.slug));
      const written = stored.filter((doc) => doc.spaceId === plan.spaceId && slugs.has(doc.slug)).length;
      return [plan.spaceId, { written, total: plan.docs.length }];
    }));
    return spaces.map((space) => ({
      ...space,
      settings: wikiSpaceSettings(space.settings),
      createdAt: space.createdAt.toISOString(),
      updatedAt: space.updatedAt.toISOString(),
      pendingOps: counts.get(space.id) ?? 0,
      maintenanceChallenges: handledCounts.get(space.id) ?? 0,
      planWaiting: waiting.get(space.id) ?? 0,
      workspaceIds: workspaces.get(space.id) ?? [],
      docs: docs.get(space.id) ?? null,
    }));
  }

  /**
   * The owner creating a space outright: a codebase, or a wiki with no repository behind it — with its
   * maintenance from the start when the request names it, which is the owner channel's alone, as the
   * PATCH that sets it later is. The maintenance a request names is checked before the space is made
   * (the workspace is the owner's), so a refused one makes nothing.
   * Making a wiki at all is the owner channel's: a request with a session header is refused
   * WIKI_OWNER_CHANNEL_ONLY, maintenance or not, and a repository with a wiki in use is refused
   * WIKI_SPACE_EXISTS rather than meeting the unique index (docs/wiki-explicit-creation-design.md §3.1, §3.4).
   * A personal access token is refused it the same way, by `credential` (docs/personal-access-token-design.md §5).
   */
  async createSpace(
    ownerId: string,
    input: { title: string; repoUrl?: string; slug?: string; maintenance?: WikiMaintenanceInput },
    actingSessionId: string | null = null,
    credential?: AuthCredential,
    actorId = ownerId,
  ) {
    if (actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        'making a wiki is the account owner\'s to do, through an owner channel with no acting session: '
          + 'file request_owner_action with kind WIKI_CREATE, and let a person create it.',
      );
    }
    refuseOwnerFieldsToToken(credential, { maintenance: input.maintenance });
    const normalized = input.repoUrl ? normalizeRepoUrl(input.repoUrl) : null;
    if (input.repoUrl && normalized === null) {
      return refuse('WIKI_SCHEMA', 'repoUrl says nothing a repository identity can be read from');
    }
    // One wiki in use per repository (unique (owner_id, repo_url_norm); a wiki in Trash has set its repository aside).
    // Asked before anything is written, and the index answers the same refusal for two creates that race past it.
    const repositoryTaken = async () =>
      normalized !== null && (await this.prisma.wikiSpace.count({ where: { ownerId, repoUrlNorm: normalized } })) > 0;
    if (await repositoryTaken()) return refuse('WIKI_SPACE_EXISTS', SPACE_EXISTS);
    if (input.maintenance !== undefined) await checkWikiMaintenanceInput(this.prisma, ownerId, input.maintenance);
    // With no repository to join it by, the workspace the wiki is made from is put in it by a row of its own.
    const folder = normalized === null && input.maintenance?.workspaceId
      ? await this.prisma.workspace.findFirst({ where: { id: input.maintenance.workspaceId, ownerId, deletedAt: null }, select: { id: true, repoUrl: true } })
      : null;
    const joins = folder && !(folder.repoUrl && normalizeRepoUrl(folder.repoUrl)) ? folder.id : null;
    const spaceId = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const id = await this.createSpaceRow(tx, ownerId, input.title, normalized, input.slug);
        if (joins) await this.joinNewSpace(tx, ownerId, id, joins);
        return id;
      },
      loggedRetry(this.logger, 'wiki.createSpace'),
    ).catch(async (error: unknown) => {
      // A create that raced this one may meet the slug's index first (both read the same free slug), so whichever
      // index refused the row, the question is asked again: a repository now taken is the same refusal.
      if (isUniqueViolation(error) && (await repositoryTaken())) return refuse('WIKI_SPACE_EXISTS', SPACE_EXISTS);
      throw error;
    });
    if (input.maintenance !== undefined) await setWikiMaintenance(this.prisma, ownerId, spaceId, input.maintenance);
    await this.spaceCreated(ownerId, spaceId, actorId);
    return this.requireSpace(ownerId, spaceId);
  }

  /** One of the owner's spaces in use, or a plain 404 (§10.1: another owner's is a 404 as well, and one in Trash). */
  async requireSpace(ownerId: string, spaceId: string) {
    const space = await this.prisma.wikiSpace.findFirst({
      where: { id: spaceId, ownerId, deletedAt: null },
      select: {
        id: true,
        slug: true,
        title: true,
        repoUrlNorm: true,
        rootCommitSha: true,
        settings: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!space) throw new NotFoundException('no such wiki space');
    return {
      ...space,
      settings: wikiSpaceSettings(space.settings),
      createdAt: space.createdAt.toISOString(),
      updatedAt: space.updatedAt.toISOString(),
    };
  }

  /**
   * The owner's settings: whether the space pushes, whether a reinforce applies at once, its review
   * mode, and its Wiki maintenance run (the owner channel's alone, like the mode).
   *
   * THE REVIEW MODE IS THE OWNER CHANNEL'S, like a decide (contract `space.settings.reviewMode`): a
   * request that would change it and carries a session header is refused WIKI_OWNER_CHANNEL_ONLY
   * before anything is read, whatever the session's role — which mode applies an agent's writes is
   * never something an agent sets. Setting the mode the space already has changes nothing, so the
   * spot checks' window (which counts from the last change) is not restarted by it.
   *
   * The owner-channel fields are refused to a personal access token as well, by `credential`,
   * and the whole request with them (docs/personal-access-token-design.md §5); the rest are a token's.
   *
   * Where the space's chats run (`chat.workspaceId`, contract `space.settings.chat`) is the owner channel's in
   * the same way, as the chat's create that also writes it is: refused to a session header and to a token. Only
   * a workspace the space's chats may run in is stored (`wikiChatChoices`); null forgets the one remembered.
   */
  async updateSpace(
    ownerId: string,
    spaceId: string,
    input: {
      push?: boolean;
      autoAcceptReinforce?: boolean;
      reviewMode?: WikiReviewMode;
      maintenance?: WikiMaintenanceInput;
      chat?: { workspaceId: string | null };
      title?: string;
    },
    actingSessionId: string | null = null,
    credential?: AuthCredential,
  ) {
    if (input.maintenance !== undefined && actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        "a space's Wiki maintenance is the account owner's to set, through an owner channel with no acting session: "
          + 'report what should change, and let a person change it.',
      );
    }
    if (input.reviewMode !== undefined && actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        "a space's review mode is the account owner's to set, through an owner channel with no acting session: "
          + 'report which mode the space should run in, and let a person switch it.',
      );
    }
    if (input.chat !== undefined && actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        "where a space's wiki chats run is the account owner's to choose, through an owner channel with no acting "
          + 'session: report which workspace they should run in, and let a person choose it.',
      );
    }
    refuseOwnerFieldsToToken(credential, {
      reviewMode: input.reviewMode,
      maintenance: input.maintenance,
      chat: input.chat,
    });
    const current = await this.requireSpace(ownerId, spaceId);
    const chatWorkspaceId = input.chat === undefined ? undefined : (input.chat.workspaceId ?? null);
    if (chatWorkspaceId) {
      const choices = await wikiChatChoices(this.prisma, ownerId, current);
      if (!choices.some((choice) => choice.id === chatWorkspaceId)) {
        throw new BadRequestException(
          "this space's chats can run only in a workspace of the space that runs its sessions in worktrees of their own",
        );
      }
    }
    // Maintenance is written by its own unit, under the space row's lock and with the cursor start it
    // may need (`setWikiMaintenance`); every other key below is merged over the row as it stands, so
    // neither write can put back what the other just changed.
    if (input.maintenance !== undefined) {
      await setWikiMaintenance(this.prisma, ownerId, spaceId, input.maintenance);
      // The settings a held plan job waited for may be here now (contract `plan.jobs.held`).
      await this.planJobFact(() => resumeWikiPlanJobs(this.prisma, ownerId, { spaceId }));
    }
    // `chat` is left out the same way unless the request names it: a chat's create remembers a workspace with a
    // statement of its own (WikiChat.create), which this merge must not put back.
    const { maintenance: _maintenance, chat: _chat, ...settings }: Record<string, unknown> = { ...current.settings };
    if (input.push !== undefined) settings.push = input.push;
    if (input.autoAcceptReinforce !== undefined) settings.autoAcceptReinforce = input.autoAcceptReinforce;
    if (chatWorkspaceId !== undefined) settings.chat = { workspaceId: chatWorkspaceId };
    if (input.reviewMode !== undefined && input.reviewMode !== current.settings.reviewMode) {
      settings.reviewMode = input.reviewMode;
      settings.reviewModeChangedAt = new Date().toISOString();
      settings.reviewModeChangedBy = 'owner' satisfies WikiSpaceSettings['reviewModeChangedBy'];
      settings.extractionCooldownUntil = null;
      settings.extractionCooldownClearedAt = settings.reviewModeChangedAt;
    } else if (input.reviewMode === 'automatic' && current.settings.extractionCooldownUntil) {
      settings.extractionCooldownUntil = null;
      settings.extractionCooldownClearedAt = new Date().toISOString();
    }
    await this.prisma.$executeRaw`
      UPDATE "wiki_space"
         SET "settings" = "settings" || ${JSON.stringify(settings)}::jsonb, "updated_at" = now()
             ${input.title ? Prisma.sql`, "title" = ${input.title}` : Prisma.empty}
       WHERE "id" = ${spaceId}::uuid AND "owner_id" = ${ownerId}::uuid`;
    return this.requireSpace(ownerId, spaceId);
  }

  /** Who is in a space and who can be added: Wiki settings' Workspaces card (contract `space.workspaces`). */
  async spaceWorkspaces(ownerId: string, spaceId: string) {
    return wikiSpaceWorkspaces(this.prisma, ownerId, await this.requireSpace(ownerId, spaceId));
  }

  /**
   * Bring a workspace into a space: one with no repository, or one of the space's own that the owner left out. One on
   * another repository is refused, because that repository has its own space and what its sessions teach would be
   * dropped here as another repository's knowledge (`buildWikiMaintainOps`).
   */
  async bindWorkspace(ownerId: string, spaceId: string, workspaceId: string, actingSessionId: string | null = null) {
    if (actingSessionId) return refuseWorkspaceChange();
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, ownerId },
      select: { id: true, repoUrl: true },
    });
    if (!workspace) throw new NotFoundException('no such workspace');
    const space = await this.requireSpace(ownerId, spaceId);
    const repository = workspace.repoUrl ? normalizeRepoUrl(workspace.repoUrl) : null;
    if (repository !== null && repository !== space.repoUrlNorm) {
      throw new BadRequestException('this workspace is on another repository, which has its own wiki');
    }
    await this.prisma.wikiSpaceWorkspace.upsert({
      where: { workspaceId },
      create: { spaceId, ownerId, workspaceId },
      update: { spaceId, leftOutAt: null },
      select: { id: true },
    });
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    return { spaceId, workspaceId };
  }

  /**
   * Leave a workspace out of its space: its sessions stop feeding the space and reading it, what it already taught
   * stays, and it does not rejoin by itself. The row is what says so, so a workspace that was in by its repository
   * alone gets one. Leaving out one that is out changes nothing.
   */
  async leaveWorkspaceOut(ownerId: string, spaceId: string, workspaceId: string, actingSessionId: string | null = null) {
    if (actingSessionId) return refuseWorkspaceChange();
    const { workspaces } = await this.spaceWorkspaces(ownerId, spaceId);
    const listed = workspaces.find((row) => row.id === workspaceId);
    if (!listed) throw new NotFoundException('no such workspace in this wiki');
    if (listed.inWiki) {
      const leftOutAt = new Date();
      await this.prisma.wikiSpaceWorkspace.upsert({
        where: { workspaceId },
        create: { spaceId, ownerId, workspaceId, leftOutAt },
        update: { leftOutAt },
        select: { id: true },
      });
      this.realtime?.publishWikiChanged(ownerId, spaceId);
    }
    return { spaceId, workspaceId };
  }

  /**
   * Move a space to Trash (contract `space.trash`): one short write under its row lock, which hides it from every door,
   * frees its name and repository for a new wiki, turns its maintenance off and drops the work queued or running for it.
   * What it holds stays for WIKI_TRASH_RETENTION_DAYS, and a restore brings it back. The owner's alone, as who is in a
   * space is: a session header is refused here and a personal access token at the guard.
   */
  async moveSpaceToTrash(ownerId: string, spaceId: string, actingSessionId: string | null = null) {
    if (actingSessionId) return refuseTrashChange();
    const moved = await withTransactionRetry(
      this.prisma,
      (tx) => moveWikiSpaceToTrash(tx, ownerId, spaceId),
      loggedRetry(this.logger, 'wiki.moveSpaceToTrash'),
    );
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    return { spaceId, deletedAt: moved.deletedAt.toISOString(), purgeAt: moved.purgeAt.toISOString() };
  }

  /**
   * Bring a space back from Trash (contract `space.trash.restore`): its name, or the next free one; its repository,
   * unless a wiki in use holds it now, which is refused with what to do; its settings with maintenance still off; and
   * what it holds, its public link and the workspaces that did not join another wiki meanwhile. Answers the space; one
   * in use is answered as it is, so a second press changes nothing.
   */
  async restoreSpace(ownerId: string, spaceId: string, actingSessionId: string | null = null) {
    if (actingSessionId) return refuseTrashChange();
    const { restored } = await withTransactionRetry(
      this.prisma,
      (tx) => restoreWikiSpace(tx, ownerId, spaceId),
      loggedRetry(this.logger, 'wiki.restoreSpace'),
    );
    if (restored) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return this.requireSpace(ownerId, spaceId);
  }

  /**
   * Delete a space in Trash for good (contract `space.trash.purge`): it leaves Trash at once, and the purge takes what it
   * holds in the background, a batch at a time (`WikiTrashPurge`). One not in Trash is the plain 404.
   */
  async purgeSpace(ownerId: string, spaceId: string, actingSessionId: string | null = null) {
    if (actingSessionId) return refuseTrashChange();
    if (!(await requestWikiSpacePurge(this.prisma, ownerId, spaceId))) throw new NotFoundException('no such wiki in Trash');
    this.realtime?.publishWikiChanged(ownerId, spaceId);
    return { spaceId };
  }

  /** What the answer to a session's proposal adds: that an entry it makes leaves the session for the whole team
   *  (docs/team-design.md §6.3). Nothing in a personal account, or from a session the team already sees. */
  async proposalNotice(ownerId: string, sessionId: string | null | undefined): Promise<{ notice?: string }> {
    const hidden = await privateSessions(this.prisma, ownerId, sessionId ? [sessionId] : []);
    return hidden.size > 0 ? { notice: WIKI_PRIVATE_SOURCE_NOTICE } : {};
  }

  /** The owner's wikis in Trash, the newest move first (contract `space.trash.list`). */
  async listTrash(ownerId: string): Promise<WikiTrash> {
    return { spaces: await listWikiTrash(this.prisma, ownerId) };
  }

  // ── The single write entry point (§4.1) ───────────────────────────────────────────────────────

  /**
   * Record one submission: an agent's proposal, the owner's own edit, a maintenance run's batch.
   *
   * Every op is judged on its own, in the order §4.1 states, and the ones that pass are written in
   * ONE transaction. A refused op writes nothing and does not stop the others; the answer carries
   * every op's outcome, and a request that recorded something is a 200.
   */
  async submitChangeset(
    principal: WikiPrincipal,
    spaceId: string,
    input: WikiProposeInput,
    /**
     * What only the server's own maintenance run says of its ops, by their place in `input.ops` (contract
     * `opRules.promptedBy`). Beside the input rather than in it: no door hands it on, so an op that carries the field is
     * refused for its shape whoever sends it.
     */
    serverSays: { promptedBy?: ReadonlyArray<WikiPromptedBy | null> } = {},
  ): Promise<Record<string, unknown>> {
    const space = await this.requireSpace(principal.ownerId, spaceId);
    const ops = input.ops;
    if (!Array.isArray(ops) || ops.length === 0) {
      return refuse('WIKI_SCHEMA', 'ops must hold at least one op', [{ path: 'ops', message: 'is required' }]);
    }
    if (typeof input.rationale !== 'string' || input.rationale.trim() === '') {
      return refuse('WIKI_SCHEMA', 'rationale is required: what this records, and why', [
        { path: 'rationale', message: 'is required' },
      ]);
    }
    if (input.idempotencyKey && lengthOf(input.idempotencyKey) > 200) {
      return refuse('WIKI_SCHEMA', 'idempotencyKey is at most 200 characters', [
        { path: 'idempotencyKey', message: 'must be at most 200 characters' },
      ]);
    }
    // The digest a replay is told apart by: the same request under the same key is the same request
    // however its JSON was spelled, and a different one is a key reused (WIKI_IDEMPOTENCY_KEY_REUSED).
    const requestSha256 = input.idempotencyKey
      ? sha256(canonicalJson({ spaceId, ops, rationale: input.rationale }))
      : null;
    const literals = await this.envLiterals(this.prisma, principal.ownerId);
    // Every draft's near neighbours, read before the transaction opens and re-checked inside it: the one
    // step of an add whose cost grows with the space (wiki-neighbours.ts).
    const neighbours = await ChangesetNeighbours.read(this.prisma, principal.ownerId, space.id, this.neighbourDrafts(ops, literals), principal.sessionId);
    const answer = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        if (input.idempotencyKey) {
          const replay = await this.replayIdempotent(tx, principal.ownerId, input.idempotencyKey, requestSha256!);
          if (replay) return replay;
        }
        return this.recordChangeset(tx, principal, space, ops, input, requestSha256, literals, null, neighbours, serverSays.promptedBy);
      },
      loggedRetry(this.logger, 'wiki.submitChangeset', { transaction: CHANGESET_TRANSACTION }),
    );
    // AFTER the commit, never inside the closure above: a retried transaction would announce the same
    // write once per attempt, and this announcement is what a client's re-read hangs off — it may
    // only be made once the rows it points at are readable (contract `realtime.publishedWhen`).
    //
    // Silent for everything that is not a recorded write (`realtime.notPublishedWhen`): an idempotent
    // replay changed nothing for it to announce, a dry run writes nothing by construction, and a
    // request whose every op was refused left no changeset behind.
    if (answer.replayed !== true && typeof answer.changesetId === 'string') {
      this.realtime?.publishWikiChanged(principal.ownerId, space.id);
    }
    await this.queueVerification(principal, space.id, answer);
    // Who verifies the ops this answer left waiting, told to the caller (contract
    // `reviewModes.verification.servedBy`): the server's worker. A caller that reads it asks no model of its own.
    return this.serverVerifiesOps(principal) ? { ...answer, servedBy: 'server' } : answer;
  }

  /**
   * The verification a submission owes (contract `jobs.kindRuns.verify`, design §2.2): an op an Automatic
   * space recorded `verifying` is verified by the server's own worker, and the session does not ask a model
   * of its own, because the verdict comes to it.
   *
   * WHO IS EXEMPT. Nothing is queued for the server's maintenance run: the job that proposed its ops is the
   * one that verifies them (contract `maintenance.job.server`). A headless call (no session) has no identity
   * to report a verdict under, and the owner's own writes apply at once.
   *
   * AFTER THE COMMIT, never inside it: a job row is a fact about a write that has landed, and a transaction
   * that retried would queue the verification once per attempt. A failure here is logged and swallowed — the
   * ops are recorded either way, and another submission (or P8's pass over what waits) asks again — so a
   * database hiccup cannot turn a recorded changeset into an error the caller would retry.
   */
  private async queueVerification(principal: WikiPrincipal, spaceId: string, answer: Record<string, unknown>): Promise<void> {
    if (principal.sessionId === null) return;
    if (typeof answer.changesetId !== 'string' || !wikiVerifyJobNeeded((answer.ops ?? []) as WikiOpOutcome[])) return;
    if (!this.serverVerifiesOps(principal)) return;
    await this.queueVerificationsFor(principal.ownerId, spaceId, [principal.sessionId]);
  }

  /**
   * Whether the server's own worker verifies the ops this caller leaves waiting (contract
   * `reviewModes.verification.servedBy`): every caller's but the server's maintenance run's, which verifies
   * the ops it proposed in its own job. The one source of the `servedBy` a submission's answer carries, and
   * of whether a submission queues a job.
   */
  private serverVerifiesOps(principal: WikiPrincipal): boolean {
    return principal.origin !== 'maintenance';
  }

  /**
   * One verify job per session whose ops wait for their verdict (contract `jobs.make`): the submission that
   * recorded them, and the owner reopening what a verdict should not have decided.
   */
  private async queueVerificationsFor(ownerId: string, spaceId: string, sessionIds: Iterable<string>): Promise<void> {
    for (const sessionId of sessionIds) {
      try {
        await enqueueWikiVerifyJob(this.prisma, { ownerId, spaceId, sessionId });
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        this.logger.warn(`the verification of ${sessionId}'s waiting ops in space ${spaceId} could not be queued: ${why}`);
      }
    }
  }

  /** The recorded answer to an earlier request under the same key; or the refusal for a key reused. */
  private async replayIdempotent(
    tx: Tx,
    ownerId: string,
    idempotencyKey: string,
    requestSha256: string,
  ): Promise<Record<string, unknown> | null> {
    const existing = await tx.wikiChangeset.findFirst({
      where: { ownerId, idempotencyKey },
      select: { id: true, requestSha256: true },
    });
    if (!existing) return null;
    if (existing.requestSha256 !== requestSha256) {
      return refuse(
        'WIKI_IDEMPOTENCY_KEY_REUSED',
        'this idempotency key was used for a different request: the same request under the same key replays '
          + 'its recorded answer, and another request needs another key',
      );
    }
    const row = await tx.wikiChangeset.findFirstOrThrow({
      where: { id: existing.id, ownerId },
      select: CHANGESET_SELECT,
    });
    return { changesetId: row.id, replayed: true, ops: recordedOutcomes(row) };
  }

  /**
   * The drafts whose neighbours a submission looks up, as `prepareOp` will: every add and supersede
   * within the changeset's size whose shape holds, redacted, with the content its lineage is written
   * with. An op refused later simply never uses what was read for it.
   */
  private neighbourDrafts(ops: unknown[], literals: readonly string[]): NeighbourDraft[] {
    const drafts: NeighbourDraft[] = [];
    for (let seq = 0; seq < Math.min(ops.length, WIKI_LIMITS.opsPerChangeset); seq += 1) {
      const op = (ops[seq] ?? {}) as Record<string, unknown>;
      if ((op.op !== 'add' && op.op !== 'supersede') || shapeErrors(ops[seq], seq).length > 0) continue;
      const draft = (redactOp(op, literals).value.entry ?? {}) as Record<string, unknown>;
      const written = preparedDraft(draft);
      drafts.push({
        seq,
        text: neighbourText(draft),
        // shapeErrors has established that a supersede's entryId decodes.
        exclude: op.op === 'supersede' ? toUuid(op.entryId as string) : null,
        written: { title: written.title, summary: written.summary, aliases: written.aliases, fields: written.fields },
      });
    }
    return drafts;
  }

  /**
   * One submission, inside one transaction: every op processed in the contract's order, the ones that
   * passed written, and the answer assembled from what each one became.
   *
   * A dry run takes the whole path and writes nothing — no changeset, no op, no entry — which is what
   * lets a maintenance run check a batch before it proposes it.
   *
   * `neighbours` is what `submitChangeset` read before the transaction; without it, as for the owner's
   * own changesets a decision or a revert records, every draft is looked up here.
   */
  private async recordChangeset(
    tx: Tx,
    principal: WikiPrincipal,
    space: { id: string; settings: unknown },
    ops: unknown[],
    input: WikiProposeInput,
    requestSha256: string | null,
    literals: readonly string[],
    restorations: Restorations | null = null,
    neighbours: ChangesetNeighbours | null = null,
    promptedBy: ReadonlyArray<WikiPromptedBy | null> = [],
  ): Promise<Record<string, unknown>> {
    const dryRun = input.dryRun === true;
    const lookups = neighbours ? await neighbours.recheck(tx, principal.ownerId) : null;
    const settings = wikiSpaceSettings(space.settings);
    const mode = settings.reviewMode;
    // A Wiki maintenance run's changesets are one run to the circuit breaker: what its earlier ones
    // changed through the mode is spent, and the space is counted as it stood when the run began. The run
    // is its session — or, for a run the server's worker executes, the wiki job that runs it (P8, 0407).
    const run = principal.origin === 'maintenance' && (principal.sessionId || principal.jobId) && mode !== 'manual'
      ? await wikiMaintenanceRunChanges(tx, principal.ownerId, space.id, { sessionId: principal.sessionId, jobId: principal.jobId ?? null })
      : null;
    const budget: ChangesetBudget = {
      mode,
      autoAcceptReinforce: settings.autoAcceptReinforce !== false,
      // The queue is what waits on the owner's DECISION: a spot check does not take one of its places
      // (`reviewModes.spotChecks.card`), an op waiting for its verification is not pending at all, and
      // an open challenge is excluded so anchor/agent challenges cannot 429-starve ordinary proposals.
      pendingInSpace: await tx.wikiChangesetOp.count({
        where: {
          ownerId: principal.ownerId,
          decision: 'pending',
          spotCheck: false,
          op: { not: 'challenge' },
          changeset: { spaceId: space.id },
        },
      }),
      waitingInRequest: 0,
      // What waited for the owner is what the effect policy held back: every op a session recorded
      // that was not applied at once — by the policy (`auto_applied`) or by the mode — and that no
      // verification took: an op that waits for, or was decided by, its verdict never waited on them.
      waitingInSession: principal.sessionId || principal.jobId
        ? await tx.wikiChangesetOp.count({
            where: {
              ownerId: principal.ownerId,
              changeset: principal.sessionId
                ? { sessionId: principal.sessionId }
                : { sessionId: null, jobId: principal.jobId ?? null },
              appliedByMode: null,
              verificationVerdict: null,
              decision: { notIn: ['auto_applied', 'verifying'] },
            },
          })
        : 0,
      verifyingNegativeInRequest: 0,
      verifyingNegativeInSession: principal.sessionId !== null
        ? await tx.wikiChangesetOp.count({
            where: {
              ownerId: principal.ownerId,
              changeset: { sessionId: principal.sessionId },
              op: { in: ['retire', 'supersede'] },
              OR: [
                { decision: 'verifying' },
                { verificationVerdict: { not: null } },
                { appliedByMode: { not: null } },
              ],
            },
          })
        : 0,
      // Only a mode other than Manual takes anything the breaker counts, so a Manual space pays for
      // neither this read nor the draw's below.
      activeAtStart: mode === 'manual'
        ? 0
        : (await tx.wikiEntry.count({ where: { ownerId: principal.ownerId, spaceId: space.id, status: 'active' } }))
          - (run?.activeDelta ?? 0),
      changedByMode: new Set<string>(run?.changed ?? []),
      breakerScope: run ? 'run' : 'changeset',
      // Only Tiered draws a spot check as it records; Automatic's verdicts draw theirs (`applyVerdict`).
      appliedByModeBefore: mode !== 'tiered'
        ? 0
        : await tx.wikiChangesetOp.count({
            where: { ownerId: principal.ownerId, appliedByMode: { not: null }, changeset: { spaceId: space.id } },
          }),
    };
    // What a dry run says of the breaker is its reading before any op of the request is counted: a maintenance
    // run checks every batch before it proposes one, and adds up against it what they would change together.
    const breaker = dryRun ? breakerReading(budget, principal.origin) : null;
    // The changeset is created before its ops: an op's row is what a revision came from, and both must
    // exist before the first entry is written.
    const changesetId = dryRun
      ? ''
      : (
          await tx.wikiChangeset.create({
            data: {
              ownerId: principal.ownerId,
              spaceId: space.id,
              origin: principal.origin,
              sessionId: principal.sessionId,
              jobId: principal.jobId ?? null,
              rationale: input.rationale as string,
              idempotencyKey: input.idempotencyKey ?? null,
              requestSha256,
              // A pending changeset's expiry is not optional (the schema's CHECK), and a changeset every
              // op of which applies at once is settled the moment it is written.
              status: 'pending',
              expiresAt: new Date(Date.now() + WIKI_LIMITS.pendingExpiryDays * 86_400_000),
            },
            select: { id: true },
          })
        ).id;
    const outcomes: WikiOpOutcome[] = [];
    let recorded = 0;
    let pending = 0;
    for (let seq = 0; seq < ops.length; seq += 1) {
      let outcome: WikiOpOutcome;
      try {
        if (seq >= WIKI_LIMITS.opsPerChangeset) {
          return refuse(
            'WIKI_QUOTA',
            `a changeset holds at most ${WIKI_LIMITS.opsPerChangeset} ops: submit the rest in another one`,
          );
        }
        const prepared = await this.prepareOp(tx, principal, space.id, seq, ops[seq], budget, literals, lookups, restorations);
        prepared.promptedBy = promptedBy[seq] ?? null;
        // A note a backfill read again: what was drawn from it is what this op may turn out to repeat, whatever words it says it in.
        if (principal.origin === 'maintenance' && prepared.promptedBy && 'noteId' in prepared.promptedBy) {
          prepared.similar = await this.withEntriesOfNote(tx, principal.ownerId, space.id, prepared, prepared.promptedBy.noteId);
        }
        if (prepared.byMode?.mode === 'tiered') {
          // Tiered's spot check (`reviewModes.spotChecks`): one in every block of the ops it applies at
          // once, drawn by position. Automatic applies nothing here — its verdicts draw theirs, when the
          // owner asked for any — and a full review queue skips nothing: a spot check takes no place in it.
          prepared.spotCheck = isSpotCheckDraw(space.id, budget.appliedByModeBefore);
          budget.appliedByModeBefore += 1;
        }
        outcome = await this.recordOp(tx, principal, space.id, changesetId, seq, prepared, dryRun, restorations);
        if (!dryRun) lookups?.recorded(prepared);
        // What keeps the changeset open is the OP's decision, not its outcome: a challenge takes effect
        // at once and still waits for the owner's answer, and so does a spot check; an op waiting for
        // its verification keeps it open too, without being anybody's queue.
        const waits = prepared.waitsForOwner || prepared.spotCheck;
        if (outcome.status === 'pending' || (outcome.status === 'applied' && waits)) {
          pending += 1;
          if (prepared.waitsForOwner && prepared.op !== 'challenge') budget.pendingInSpace += 1;
        }
        // The quotas count what the POLICY held back; a spot check is the server's own draw.
        if (prepared.waitsForOwner) budget.waitingInRequest += 1;
        if (prepared.verifying && (prepared.op === 'retire' || prepared.op === 'supersede')) {
          budget.verifyingNegativeInRequest += 1;
        }
        if (prepared.byMode) {
          // The distinct entries the mode changes: an amend's, retire's, or supersede's target entry —
          // whether it applied now or waits for its verdict — and an add's new lineage.
          const changed = prepared.op === 'amend' || prepared.op === 'retire' || prepared.op === 'supersede'
            ? prepared.entryId
            : outcome.status === 'applied' || outcome.status === 'pending' ? outcome.entryId : null;
          budget.changedByMode.add(changed ?? `seq:${seq}`);
        }
        if (outcome.status !== 'refused') recorded += 1;
      } catch (error) {
        if (error instanceof WikiConflict) outcome = error.outcome;
        else if (error instanceof WikiRefusalError) outcome = { seq, status: 'refused', reasons: [error.refusal] };
        else throw error;
      }
      outcomes.push(outcome);
    }
    if (dryRun) return { changesetId: null, replayed: false, dryRun: true, ops: outcomes, breaker };
    if (recorded === 0) {
      // A request none of whose ops was recorded leaves no changeset behind: an empty queue entry is not
      // a fact. The answer still carries every refusal.
      await tx.wikiChangeset.deleteMany({ where: { id: changesetId, ownerId: principal.ownerId } });
      return { changesetId: null, replayed: false, ops: outcomes };
    }
    if (pending === 0) {
      await tx.wikiChangeset.updateMany({
        where: { id: changesetId, ownerId: principal.ownerId },
        data: { status: 'settled', decidedAt: new Date(), expiresAt: null },
      });
    }
    return { changesetId, replayed: false, ops: outcomes };
  }

  /**
   * Every check that runs before an op is recorded, in the order §4.1 gives them. Redaction, the
   * neighbours and the taint mark the op; everything else refuses it, and a compare-and-set that no
   * longer holds answers with the current revision instead (contract `opRules.compareAndSet`).
   */
  private async prepareOp(
    tx: Tx,
    principal: WikiPrincipal,
    spaceId: string,
    seq: number,
    raw: unknown,
    budget: ChangesetBudget,
    literals: readonly string[],
    lookups: NeighbourLookups | null,
    restorations: Restorations | null = null,
  ): Promise<PreparedOp> {
    const op = (raw ?? {}) as Record<string, unknown>;
    const opName = op.op as WikiOp;
    // An id out of an op is a public id like any other: a caller pastes back the short form its client
    // showed it. shapeErrors has already established that it decodes, so this cannot throw here.
    const namedId = typeof op.entryId === 'string' ? toUuid(op.entryId) : null;
    const target = namedId ? await this.ownEntry(tx, principal.ownerId, spaceId, namedId) : null;
    const targetKind = target ? (target.kind as WikiEntryKind) : null;

    // 1. The shape: the op, the draft, the anchors, the sources, and the revision the op names.
    // The CLI can refile even an immutable decision while preserving its claim, sources and trust,
    // and revertIn writes an owner restoration amend after unretiring a retired/superseded entry.
    const restorationEntry = target != null ? restorations?.get(target.id) : undefined;
    const allowUnamendable: false | 'topicsOnly' | 'restoration' = restorationEntry?.restoration
      ? 'restoration'
      : restorationEntry?.topicsOnly
        ? 'topicsOnly'
        : false;
    const shape = shapeErrors(raw, seq);
    const errors = shape.length > 0 ? shape : amendErrors(targetKind, opName, op, allowUnamendable);
    if (errors.length > 0) {
      return refuse('WIKI_SCHEMA', 'the op does not have the shape this contract gives it', errors);
    }
    // And the challenge an amend, retire, or supersede names must be one it can answer (contract
    // `reviewModes.challenge`): a pending challenge of the very entry it targets, named by an id
    // that decodes to it.
    const answersChallenge = opName === 'amend' || opName === 'retire' || opName === 'supersede'
      ? await this.answeredChallenge(tx, principal.ownerId, seq, op, target?.id ?? null)
      : null;
    const writtenKind = opName === 'add' || opName === 'supersede' ? draftKind(op.entry) : targetKind;

    // 2. Only the owner writes a kind that only the owner writes (kinds.<kind>.ownerOnlyOps). A chat's op is not refused
    //    here: it is a card the owner's press writes, as the owner's own write (contract `reviewModes.chat.floors`).
    if (principal.origin !== 'owner' && !principal.chat) {
      for (const candidate of new Set([writtenKind, targetKind])) {
        if (!candidate) continue;
        const spec = KIND_SPECS[candidate as WikiKind];
        if (spec?.ownerOnlyOps.includes(opName)) {
          return refuse(
            'WIKI_KIND_OWNER_ONLY',
            `a ${candidate} is the owner's to write: propose what you observed and let them state it`,
          );
        }
      }
    }

    // 3. Every source resolves among the owner's own rows, and every quote is in the text it cites. A session's own call
    //    not stored yet — or stored without its result yet, for a quote not in what is stored — resolves pending where
    //    something ahead of the op resolves it again: a card's press, and for any other op but a challenge — whose flag
    //    is written at once — the owner's decision. A press resolves it as of the card it presses (contract
    //    `sourceInput.toolUseId`, `sourceInput.pending`).
    const found = await this.resolveSources(tx, principal, rawOpSources(op), {
      required: requiresSource(opName, principal),
      path: `ops[${seq}].sources`,
      literals,
      pending: principal.origin === 'agent' && principal.sessionId !== null
        && (principal.chat === 'draft' || (principal.chat === undefined && opName !== 'challenge')),
      ...(principal.chat === 'apply' && principal.draftId ? { settles: principal.draftId } : {}),
    });

    // 4. Redaction: nothing stored carries a credential, and a field it changed is marked. The quotes
    //    are redacted with the payload, because what is stored is the redacted text and a quote that
    //    changed under it no longer matches the record verbatim.
    const redacted = redactOp(op, literals);
    if (redacted.changed) {
      // The same checks, over what will actually be stored: `[redacted]` is longer than what it replaces,
      // so a field that only just fitted can be refused here rather than failing the schema's CHECK later.
      const after = [...shapeErrors(redacted.value, seq), ...amendErrors(targetKind, opName, redacted.value, allowUnamendable)];
      if (after.length > 0) {
        return refuse('WIKI_SCHEMA', 'redaction pushed a field past its limit: shorten it and propose again', after);
      }
    }
    const sources = found.resolved.map((source) => {
      if (source.quote === null) return source;
      const { text, redacted: changed } = redactSecrets(source.quote, { literals });
      return changed ? { ...source, quote: text, quoteVerified: false } : source;
    });

    // 5. Compare-and-set: an amend, a supersede and a retire name the revision they were written against.
    const baseRevision = opName === 'amend' || opName === 'supersede' || opName === 'retire' ? (op.baseRevision as number) : null;
    if (target && baseRevision !== null && baseRevision !== target.currentRevision) {
      throw new WikiConflict(revisionConflict(seq, target, baseRevision, redacted.value));
    }

    // 6. A tool probe is not knowledge.
    const draft = opName === 'add' || opName === 'supersede' ? ((redacted.value.entry ?? {}) as Record<string, unknown>) : null;
    const probeTexts = draft ? draftTexts(draft) : typeof redacted.value.reason === 'string' ? [redacted.value.reason] : [];
    if (looksLikeProbe(draft ? String(draft.title ?? '') : String(redacted.value.reason ?? ''), probeTexts)) {
      return refuse(
        'WIKI_PROBE_REFUSED',
        'this reads as a tool probe rather than as knowledge to keep: the tool works and the call was received — '
          + 'do not retry it, and record something a reader could not get from the code.',
      );
    }

    // 7. The effect, under the space's review mode (contract `reviewModes.effect`), and then what it
    //    costs: the ops that wait for the owner, the review queue, and the circuit breaker. The taint is
    //    read before any of them because a tainted op WAITS: a space at its cap must not take in what the
    //    policy was going to apply, only for the mark to turn it into a queue entry.
    const tainted = await this.isTainted(tx, principal, sources);
    if (principal.chat) {
      // A chat's op (contract `reviewModes.chat`): no review mode touches it, in Manual, Tiered and Automatic alike, and it
      // takes no place in the quotas, the review queue or the breaker. Recorded for an Apply, it waits for the owner's
      // acceptance, which `applyChatOps` gives in the same transaction — a challenge's flag is written at once and the
      // challenge waits in Review, as a challenge does (`recordOp`).
      const similar = draft
        ? (lookups?.answer(seq, neighbourText(draft), target?.id ?? null)
          ?? await this.nearNeighbours(tx, principal.ownerId, spaceId, draft, target?.id ?? null, principal.sessionId))
        : [];
      return {
        seq,
        op: opName,
        entryId: target?.id ?? null,
        baseRevision,
        payload: redacted.value,
        similar,
        tainted,
        applied: false,
        verifying: false,
        byMode: null,
        spotCheck: false,
        waitsForOwner: true,
        answersChallenge,
        sources,
        draft: draft ? preparedDraft(draft) : null,
        changes: (redacted.value.changes ?? null) as WikiEntryChanges | null,
      };
    }
    // A source that resolved pending is resolved again by the owner's decision, so until then nothing of the op applies:
    // not on the effect policy's word, a review mode's or a verdict's (contract `sourceInput.toolUseId`).
    const held = sources.some((source) => source.pending === true);
    const reviewing = !held && budget.mode !== 'manual' && principal.origin !== 'owner';
    const decided: WikiReviewEffect = held ? { effect: 'pending', byMode: null } : wikiReviewEffect({
      mode: budget.mode,
      origin: principal.origin,
      op: opName,
      tainted,
      autoAcceptReinforce: budget.autoAcceptReinforce,
      target: reviewing && (opName === 'amend' || opName === 'retire' || opName === 'supersede') && target
        ? await this.reviewTarget(tx, principal.ownerId, target)
        : null,
      basis: reviewing && budget.mode === 'tiered' && writtenKind && (opName === 'add' || opName === 'amend')
        ? tieredBasisOf(writtenKind, opName === 'amend' ? target : null, redacted.value.changes, sources)
        : null,
    });
    const applied = decided.effect === 'applied';
    // What Automatic takes waits for its verification, not for the owner: no queue, no quota, no card.
    const verifying = decided.effect === 'verifying';
    const waitsForOwner = decided.effect === 'pending' || opName === 'challenge';
    // The two quotas protect the review queue, so they count only what waits for it (limitNotes.quota):
    // an op that applies at once, or waits for its verification, is bounded by the changeset's size and
    // the breaker instead — except session-submitted verifying negative ops (retire/supersede), which
    // are capped at opsPerSession (15) per session to bound autonomous deletion volume.
    if (
      waitsForOwner
      && (budget.waitingInRequest >= WIKI_LIMITS.opsPerTurn
        || (principal.sessionId !== null && budget.waitingInSession + budget.waitingInRequest >= WIKI_LIMITS.opsPerSession))
    ) {
      return refuse(
        'WIKI_QUOTA',
        `a session records at most ${WIKI_LIMITS.opsPerTurn} ops that wait for review in one turn and `
          + `${WIKI_LIMITS.opsPerSession} in its life: record the rest in another turn`,
      );
    }
    if (
      verifying
      && (opName === 'retire' || opName === 'supersede')
      && principal.sessionId !== null
      && budget.verifyingNegativeInSession + budget.verifyingNegativeInRequest >= WIKI_LIMITS.opsPerSession
    ) {
      return refuse(
        'WIKI_QUOTA',
        `a session records at most ${WIKI_LIMITS.opsPerSession} verifying retire or supersede ops in its life`,
      );
    }
    if (decided.effect === 'pending' && budget.pendingInSpace >= WIKI_LIMITS.pendingOpsPerSpace) {
      return refuse(
        'WIKI_REVIEW_QUEUE_FULL',
        `this space already holds ${WIKI_LIMITS.pendingOpsPerSpace} ops waiting for review: the owner decides `
          + 'some of them before more can queue behind them',
      );
    }
    if (
      decided.byMode
      && breakerTrips(budget, opName === 'amend' || opName === 'retire' || opName === 'supersede' ? (target?.id ?? null) : null)
    ) {
      return refuse(
        'WIKI_QUOTA',
        budget.breakerScope === 'run'
          ? `circuit breaker: this Wiki maintenance run has already changed ${budget.changedByMode.size} of the `
            + `${budget.activeAtStart} entries the space held active when it began, and one run may change at most `
            + `${WIKI_REVIEW_RULES.breakerMaxChangedPercent}% of them — what is past that is the next run's`
          : `circuit breaker: this changeset has already changed ${budget.changedByMode.size} of the space's `
            + `${budget.activeAtStart} active entries, and one changeset may change at most `
            + `${WIKI_REVIEW_RULES.breakerMaxChangedPercent}% of them — submit the rest in another changeset`,
      );
    }

    // 8. Near neighbours, for the agent and for the review card. Never a refusal (§4.1 step 8). As read
    //    before the transaction while nothing since can have changed them, and looked up here otherwise.
    const similar = draft
      ? (lookups?.answer(seq, neighbourText(draft), target?.id ?? null)
        ?? await this.nearNeighbours(tx, principal.ownerId, spaceId, draft, target?.id ?? null, principal.sessionId))
      : [];

    return {
      seq,
      op: opName,
      entryId: target?.id ?? null,
      baseRevision,
      payload: redacted.value,
      similar,
      tainted,
      applied,
      verifying,
      byMode: decided.byMode,
      spotCheck: false,
      waitsForOwner,
      answersChallenge,
      sources,
      draft: draft ? preparedDraft(draft) : null,
      changes: (redacted.value.changes ?? null) as WikiEntryChanges | null,
    };
  }

  /**
   * The challenge an amend names in `answersChallenge` (contract `reviewModes.challenge`): one op, a
   * challenge, of the very entry this amend changes, and still pending. Anything else is refused for its
   * shape, and the op writes nothing — an amend that names a challenge it cannot answer was written
   * against a world that has moved. An amend naming none answers none.
   */
  private async answeredChallenge(
    tx: Tx,
    ownerId: string,
    seq: number,
    op: Record<string, unknown>,
    entryId: string | null,
  ): Promise<string | null> {
    const named = op.answersChallenge;
    if (named === undefined || named === null) return null;
    const at = `ops[${seq}].answersChallenge`;
    if (typeof named !== 'string' || !isDecodableId(named)) {
      return refuse('WIKI_SCHEMA', `${at} names no op: hand back the opId of the challenge this amend answers`, [
        { path: at, message: 'names no op' },
      ]);
    }
    const challenge = await tx.wikiChangesetOp.findFirst({
      where: { id: toUuid(named), ownerId },
      select: { id: true, op: true, entryId: true, decision: true },
    });
    if (challenge?.op !== 'challenge' || challenge.decision !== 'pending' || entryId === null || challenge.entryId !== entryId) {
      return refuse(
        'WIKI_SCHEMA',
        `${at} names no pending challenge of this entry: an amend answers a challenge of the very entry it changes, `
          + 'and only while that challenge waits for one',
        [{ path: at, message: 'names no pending challenge of this entry' }],
      );
    }
    return challenge.id;
  }

  /** Record one prepared op: its row, its effect, and the answer its caller reads. */
  private async recordOp(
    tx: Tx,
    principal: WikiPrincipal,
    spaceId: string,
    changesetId: string,
    seq: number,
    prepared: PreparedOp,
    dryRun: boolean,
    restorations: Restorations | null = null,
  ): Promise<WikiOpOutcome> {
    const similar = prepared.similar.length > 0 ? prepared.similar : undefined;
    // An add and a supersede write their lineage even when the owner has not accepted it yet: the entry
    // IS the proposal (`states.entry.born`), and Review, the neighbours and a later acceptance all read
    // it — and so does a verdict, for an add that waits for its verification. A challenge writes its
    // flag at once. Everything else waits, and applies when it is decided.
    const writesNow = prepared.op === 'add' || prepared.op === 'supersede' || prepared.op === 'challenge' || prepared.applied;
    const opRowId = dryRun
      ? null
      : (
          await tx.wikiChangesetOp.create({
            data: {
              changesetId,
              ownerId: principal.ownerId,
              seq,
              op: prepared.op,
              entryId: prepared.entryId,
              baseRevision: prepared.baseRevision,
              payload: prepared.payload as Prisma.InputJsonValue,
              similar: prepared.similar as unknown as Prisma.InputJsonValue,
              tainted: prepared.tainted,
              answersChallenge: prepared.answersChallenge,
              decision: prepared.verifying ? 'verifying' : 'pending',
              // What Automatic took is not applied yet: its verdict names the mode when it applies it.
              appliedByMode: prepared.applied ? (prepared.byMode?.mode ?? null) : null,
              spotCheck: prepared.spotCheck,
              promptedBy: prepared.promptedBy ? { ...prepared.promptedBy } : Prisma.DbNull,
            },
            select: { id: true },
          })
        ).id;
    const author: WikiAuthor = {
      // An agent's proposal is authored by the session that made it; the owner's own write by the owner;
      // and a write the server makes on its own account says so (`principal.authorKind`).
      authorKind: principal.authorKind ?? (principal.origin === 'owner' ? 'owner' : 'agent'),
      authorUserId: principal.origin === 'owner' && principal.authorKind !== 'system' ? principal.userId : null,
      authorSessionId: principal.sessionId,
      changesetOpId: opRowId,
    };
    // A revert's amend puts a revision back (`reviewModes.revert`): with the sources that revision
    // rested on, and the entry out of the push until somebody looks at it again.
    const restored = prepared.op === 'amend' && prepared.entryId ? restorations?.get(prepared.entryId) : undefined;
    // A dry run takes the whole path and writes NOTHING — no op row, and no entry either, which is the
    // half that is easy to get wrong: an add that creates its lineage is a write like any other.
    const written = writesNow && !dryRun
      ? await this.applyOp(tx, principal.ownerId, spaceId, {
          op: prepared.op,
          entryId: prepared.entryId,
          draft: prepared.draft,
          changes: prepared.changes,
          payload: prepared.payload,
          // A source that resolved pending names no row yet, or a quote not checked yet: the owner's decision stores it once
          // it resolves (`settledSources`).
          sources: restored?.sources ?? prepared.sources.filter((source) => source.pending !== true),
          tainted: prepared.tainted,
          proposed: !prepared.applied,
          promotedTrust: principal.origin === 'owner' ? 'owner' : (prepared.byMode?.trust ?? 'confirmed'),
          trustAfter: restored ? restored.trust : (prepared.byMode?.trust ?? undefined),
        }, author)
      : null;
    if (opRowId) {
      await tx.wikiChangesetOp.updateMany({
        where: { id: opRowId, ownerId: principal.ownerId },
        data: {
          ...(prepared.verifying
            ? { decision: 'verifying' }
            : prepared.waitsForOwner || prepared.spotCheck
              ? { decision: 'pending' }
              : { decision: 'auto_applied', decidedAt: new Date() }),
          ...(written ? { resultEntryId: written.entryId, resultRevision: written.revision } : {}),
        },
      });
    }
    const outcomeEntryId = written?.entryId ?? prepared.entryId;
    if (prepared.applied) {
      return { seq, status: 'applied', opId: opRowId, entryId: outcomeEntryId, revision: written?.revision ?? null, similar };
    }
    return prepared.verifying
      ? { seq, status: 'pending', opId: opRowId, entryId: outcomeEntryId, similar, waitsFor: 'verification' }
      : { seq, status: 'pending', opId: opRowId, entryId: outcomeEntryId, similar };
  }

  // ── A wiki chat's cards (contract `agentSurface.chat`, `reviewModes.chat`) ───────────────────

  /**
   * A chat's ops, checked for a card (contract `agentSurface.chat.propose`, design §7.1): every op — the reinforce and the
   * challenge that apply at once elsewhere among them — is checked as `submitChangeset` checks it, in the contract's order:
   * shape, sources, quotes, redaction, compare-and-set and the taint mark, with its near neighbours. Not the owner-only
   * kinds (the owner's press writes a principle), the quotas, the review queue or the breaker, which a card takes no place
   * in, and not the space's review mode, which never touches a card. NOTHING of the wiki is written: no changeset, no op,
   * no entry, no flag.
   *
   * In one transaction with the card's writer, which this hands the ops as checked (`card.write`) — after `card.replay`
   * has had the chance to answer a request it already made a card for under the same key.
   */
  async draftChatOps<T>(
    principal: WikiPrincipal,
    spaceId: string,
    input: WikiProposeInput & { replaces?: string | null },
    card: {
      replay: (tx: Tx, requestSha256: string | null) => Promise<T | null>;
      write: (tx: Tx, checked: CheckedChatOps) => Promise<T>;
    },
  ): Promise<T> {
    const space = await this.requireSpace(principal.ownerId, spaceId);
    const ops = input.ops;
    if (!Array.isArray(ops) || ops.length === 0) {
      return refuse('WIKI_SCHEMA', 'ops must hold at least one op', [{ path: 'ops', message: 'is required' }]);
    }
    if (typeof input.rationale !== 'string' || input.rationale.trim() === '') {
      return refuse('WIKI_SCHEMA', 'rationale is required: what this card would change, and why', [
        { path: 'rationale', message: 'is required' },
      ]);
    }
    if (lengthOf(input.rationale) > WIKI_LIMITS.fieldTextMaxChars) {
      return refuse('WIKI_SCHEMA', `a card's rationale is at most ${WIKI_LIMITS.fieldTextMaxChars} characters`, [
        { path: 'rationale', message: `must be at most ${WIKI_LIMITS.fieldTextMaxChars} characters` },
      ]);
    }
    if (input.idempotencyKey && lengthOf(input.idempotencyKey) > 200) {
      return refuse('WIKI_SCHEMA', 'idempotencyKey is at most 200 characters', [
        { path: 'idempotencyKey', message: 'must be at most 200 characters' },
      ]);
    }
    const requestSha256 = input.idempotencyKey
      ? sha256(canonicalJson({ spaceId, ops, rationale: input.rationale, replaces: input.replaces ?? null, chat: 'entry' }))
      : null;
    const literals = await this.envLiterals(this.prisma, principal.ownerId);
    const neighbours = await ChangesetNeighbours.read(this.prisma, principal.ownerId, space.id, this.neighbourDrafts(ops, literals), principal.sessionId);
    const drafting: WikiPrincipal = { ...principal, chat: 'draft' };
    return withTransactionRetry(
      this.prisma,
      async (tx) => {
        const replayed = await card.replay(tx, requestSha256);
        if (replayed !== null) return replayed;
        const lookups = await neighbours.recheck(tx, principal.ownerId);
        // Read by none of the checks a chat's op takes (`prepareOp`): a card waits for no queue and trips no breaker.
        const budget: ChangesetBudget = {
          mode: space.settings.reviewMode,
          autoAcceptReinforce: space.settings.autoAcceptReinforce !== false,
          pendingInSpace: 0,
          waitingInRequest: 0,
          waitingInSession: 0,
          verifyingNegativeInRequest: 0,
          verifyingNegativeInSession: 0,
          activeAtStart: 0,
          changedByMode: new Set<string>(),
          breakerScope: 'changeset',
          appliedByModeBefore: 0,
        };
        const checked: CheckedChatOp[] = [];
        for (let seq = 0; seq < ops.length; seq += 1) {
          try {
            if (seq >= WIKI_LIMITS.opsPerChangeset) {
              return refuse('WIKI_QUOTA', `a card holds at most ${WIKI_LIMITS.opsPerChangeset} ops: draft the rest on another card`);
            }
            const rawOp = ops[seq];
            if (rawOp !== null && typeof rawOp === 'object' && !Array.isArray(rawOp) && (rawOp as { op?: unknown }).op === 'challenge') {
              return refuse(
                'WIKI_SCHEMA',
                'chat drafts do not allow op "challenge": draft retire, amend, or supersede directly so Apply settles the entry in one press',
                [{ path: `ops[${seq}].op`, message: 'challenge is not allowed in chat drafts; draft retire, amend, or supersede directly' }],
              );
            }
            const prepared = await this.prepareOp(tx, drafting, space.id, seq, rawOp, budget, literals, lookups);
            const similar = prepared.similar.length > 0 ? prepared.similar : undefined;
            checked.push({
              seq,
              outcome: { seq, status: 'pending', opId: null, entryId: prepared.entryId, ...(similar ? { similar } : {}) },
              drafted: {
                op: prepared.op,
                entryId: prepared.entryId,
                baseRevision: prepared.baseRevision,
                payload: prepared.payload,
                similar: prepared.similar,
                tainted: prepared.tainted,
              },
            });
          } catch (error) {
            if (error instanceof WikiConflict) checked.push({ seq, outcome: error.outcome, drafted: null });
            else if (error instanceof WikiRefusalError) checked.push({ seq, outcome: { seq, status: 'refused', reasons: [error.refusal] }, drafted: null });
            else throw error;
          }
        }
        const sessionTainted = principal.sessionId ? await this.sessionWasTainted(tx, principal.sessionId) : false;
        return card.write(tx, { space: { id: space.id, settings: space.settings }, ops: checked, requestSha256, sessionTainted });
      },
      loggedRetry(this.logger, 'wiki.draftChatOps', { transaction: CHANGESET_TRANSACTION }),
    );
  }

  /**
   * Whether a chat had read the web before now (contract `effectPolicy.taintedRule`): what a card's `tainted` says, so
   * the card reads Based on web content before it is pressed (`reviewModes.chat.floors`).
   */
  async chatWasTainted(tx: Tx, sessionId: string): Promise<boolean> {
    return this.sessionWasTainted(tx, sessionId);
  }

  /**
   * The owner's press of a chat's entry card (contract `chat.presses.apply` and `.edit`, `reviewModes.chat`), in the press's
   * own transaction: the card's ops checked again — sources, quotes, compare-and-set — and recorded as ONE changeset of
   * origin `agent` whose session is the chat, then accepted by the owner op by op, as Review's Accept and Edit are
   * (`applyDecision`): an add, a supersede and an amend confirmed, a principle the owner's (`owner`), a reinforce's sources
   * added with the trust it found, a retire retired. A challenge's flag is written at once and the challenge waits for the
   * owner's answer in Review, as every challenge does: accepting it would close the very challenge the press raised. No
   * review mode decides any of it — no verification in Automatic, no spot check in Tiered, nothing the breaker counts —
   * and nothing of it takes a place in the quotas or the queue.
   *
   * An op whose base moved, or that no longer holds, refuses the press — WIKI_REVISION_CONFLICT, or the op's own refusal —
   * and the transaction writes nothing: the card reads changed. `edits` lays the owner's changes over the named ops
   * (`effectPolicy.decide.edit`), each such revision the owner's.
   */
  async applyChatOps(
    tx: Tx,
    input: {
      ownerId: string;
      userId: string;
      spaceId: string;
      chatId: string;
      draftId: string;
      rationale: string;
      ops: ReadonlyArray<Record<string, unknown>>;
      edits: ReadonlyMap<number, WikiEntryChanges>;
    },
  ): Promise<ChatApplyRecord> {
    const { ownerId } = input;
    const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: input.spaceId, ownerId }, select: { id: true, settings: true } });
    const literals = await this.envLiterals(tx, ownerId);
    // What each entry an amend changes is trusted as before the press: what the card's Undo puts back.
    const trustBefore: Record<string, WikiTrust> = {};
    for (const op of input.ops) {
      if (op.op !== 'amend' || typeof op.entryId !== 'string' || !isDecodableId(op.entryId)) continue;
      const entry = await this.ownEntryById(tx, ownerId, toUuid(op.entryId));
      if (entry) trustBefore[entry.id] = entry.trust as WikiTrust;
    }
    const principal: WikiPrincipal = {
      origin: 'agent', ownerId, userId: null, sessionId: input.chatId, chat: 'apply', draftId: input.draftId,
    };
    const ops = [...input.ops];
    const idempotencyKey = `wiki-chat:${input.draftId}`;
    const recorded = await this.recordChangeset(
      tx,
      principal,
      space,
      ops,
      { ops, rationale: input.rationale, idempotencyKey },
      sha256(canonicalJson({ spaceId: space.id, ops, rationale: input.rationale, draftId: input.draftId })),
      literals,
    );
    const outcomes = (recorded.ops ?? []) as WikiOpOutcome[];
    const failed = outcomes.find((outcome) => outcome.status === 'refused' || outcome.status === 'conflict');
    if (failed?.status === 'conflict') {
      return refuse(
        'WIKI_REVISION_CONFLICT',
        `op ${failed.seq}: the entry it changes is at revision ${failed.currentRevision} now, and this card was drafted against `
          + `revision ${failed.baseRevision}: nothing was applied. Ask for the card again from what the entry says now.`,
      );
    }
    if (failed?.status === 'refused') {
      const [reason] = failed.reasons;
      throw new WikiRefusalError(reason ?? { code: 'WIKI_SCHEMA', message: `op ${failed.seq} no longer holds: nothing was applied` });
    }
    const changesetId = recorded.changesetId as string;
    const changeset = await tx.wikiChangeset.findFirstOrThrow({ where: { id: changesetId, ownerId }, select: CHANGESET_SELECT });
    for (const op of [...changeset.ops].sort((a, b) => a.seq - b.seq)) {
      // Flagged by its record already; its answer is the owner's in Review (Re-confirm, Amend or Retire).
      if (op.op === 'challenge') continue;
      const edited = input.edits.get(op.seq);
      await this.applyDecision(tx, ownerId, input.userId, changeset, {
        opId: op.id,
        action: edited ? 'edit' : 'accept',
        ...(edited ? { edited } : {}),
      }, literals, true);
    }
    await this.settleChangeset(tx, ownerId, changesetId);
    const rows = await tx.wikiChangesetOp.findMany({
      where: { changesetId, ownerId },
      orderBy: { seq: 'asc' },
      select: { id: true, seq: true, op: true, decision: true, entryId: true, resultEntryId: true, resultRevision: true },
    });
    const conflicted = rows.find((row) => row.decision === 'conflict');
    if (conflicted) {
      return refuse('WIKI_REVISION_CONFLICT', `op ${conflicted.seq}: the entry it changes moved while the press was recorded: nothing was applied`);
    }
    const entryOf = (row: (typeof rows)[number]): string | null =>
      row.op === 'add' || row.op === 'supersede' ? (row.resultEntryId ?? null) : row.entryId;
    return {
      changesetId,
      ops: rows.map((row) => ({
        seq: row.seq,
        op: row.op as WikiOp,
        opId: row.id,
        decision: row.decision,
        entryId: entryOf(row),
        revision: row.resultRevision,
      })),
      trustBefore,
      entryIds: [...new Set(rows.map(entryOf).filter((id): id is string => id !== null))],
    };
  }

  // ── decide: the owner channel (contract `effectPolicy.decide`) ────────────────────────────────

  /**
   * The owner's answer to what waits in Review: accept, edit or reject, one op at a time.
   *
   * THE OWNER CHANNEL ONLY. A request carrying a session header is refused whatever that session's
   * role — deciding is not something a session does (contract `agentSurface.decide`; the precedent is
   * `coordinator-authority.ts`'s `refuseSessionAuthoredConfirmation`). The runner door has no decide
   * route at all, so this is the second lock on the same door.
   */
  async decide(
    ownerId: string,
    userId: string,
    changesetId: string,
    decisions: readonly WikiDecisionInput[],
    actingSessionId: string | null,
  ): Promise<Record<string, unknown>> {
    if (actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        'deciding what the wiki keeps is the account owner\'s, through an owner channel with no acting '
          + 'session: report what should be accepted, and let a person accept it.',
      );
    }
    // A Retire is the owner's own changeset, redacted like any other write (`anchorRules.verify.answers`).
    const literals = decisions.some((decision) => decision.action === 'retire') ? await this.envLiterals(this.prisma, ownerId) : [];
    const decided = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const changeset = await tx.wikiChangeset.findFirst({
          where: { id: changesetId, ownerId, space: { deletedAt: null } },
          select: CHANGESET_SELECT,
        });
        if (!changeset) throw new NotFoundException('no such changeset');
        let rejectedSpotCheck = false;
        for (const decision of decisions) {
          if (await this.applyDecision(tx, ownerId, userId, changeset, decision, literals)) rejectedSpotCheck = true;
        }
        await this.settleChangeset(tx, ownerId, changesetId);
        // In the same transaction as the rejection that could take the rate over: a space is sent back
        // to Manual by the fact that did it, or not at all (`reviewModes.spotChecks.trip`).
        const trip = rejectedSpotCheck ? await this.tripIfRejecting(tx, ownerId, changeset.spaceId) : null;
        const row = await tx.wikiChangeset.findFirstOrThrow({
          where: { id: changesetId, ownerId },
          select: CHANGESET_SELECT,
        });
        return { view: changesetView(row), trip };
      },
      loggedRetry(this.logger, 'wiki.decide'),
    );
    // After the commit, and outside it, for `submitChangeset`'s reason. A decision moves the space's
    // review queue and its entries, so the nudge names the SPACE — the same event either write path
    // sends, and the id and nothing else about it (contract `realtime.redaction`). A decide the
    // service refused threw before reaching here and announces nothing.
    this.realtime?.publishWikiChanged(ownerId, String(decided.view.spaceId));
    if (decided.trip) this.announceTrip(ownerId, decided.trip);
    // An answer goes back to the agent now, not at the next scheduled run (contract `reviewModes.challenge.question.resume`).
    if (decisions.some((decision) => decision.action === 'answer')) {
      await continueWikiAnswers(this.prisma, ownerId, String(decided.view.spaceId));
    }
    return decided.view;
  }

  /**
   * Undo, as the owner, every op of one changeset the space's review mode applied at once and the
   * owner has not answered (contract `reviewModes.revert`): a run, taken back in one press.
   *
   * THE OWNER CHANNEL ONLY, like a decide. And through the one write path: the undoing is the
   * owner's own changeset — a retire for each add, an amend for each entry an amend changed —
   * recorded by `recordChangeset` and applied by `applyOp` like any other, so the history shows what
   * was taken back and by whom. It is keyed `revert:<changeset id>`, so a second press answers with
   * the first rather than writing again.
   *
   * WHAT IT DOES NOT TOUCH, and names in `skipped`: an entry that is no longer active, and an entry
   * changed again after the run changed it — putting back a revision somebody has since built on
   * would throw their change away with the run's.
   */
  async revertChangeset(
    ownerId: string,
    userId: string,
    changesetId: string,
    actingSessionId: string | null,
    /** One op of the run, undone alone (contract `reviewModes.revert.one`): what maintenance settled about one challenged entry. */
    opId?: string,
  ): Promise<Record<string, unknown>> {
    if (actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        'taking back what the wiki applied is the account owner\'s, through an owner channel with no acting '
          + 'session: report what should be reverted, and let a person revert it.',
      );
    }
    const literals = await this.envLiterals(this.prisma, ownerId);
    const answer = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        // Serialize with triage appends before reading the ops the owner is undoing.
        await tx.wikiChangeset.updateMany({
          where: { id: changesetId, ownerId, space: { deletedAt: null }, OR: [
            { idempotencyKey: { startsWith: 'challenge-triage:' } }, { idempotencyKey: { startsWith: 'spot-check-triage:' } },
          ] },
          data: { status: 'settled' },
        });
        const changeset = await tx.wikiChangeset.findFirst({ where: { id: changesetId, ownerId, space: { deletedAt: null } }, select: CHANGESET_SELECT });
        if (!changeset) throw new NotFoundException('no such changeset');
        return this.revertIn(tx, ownerId, userId, changeset, literals, null, opId);
      },
      loggedRetry(this.logger, 'wiki.revertChangeset'),
    );
    if (answer.replayed !== true) {
      const spaceId = await this.prisma.wikiChangeset.findFirst({ where: { id: changesetId, ownerId }, select: { spaceId: true } });
      if (spaceId) this.realtime?.publishWikiChanged(ownerId, spaceId.spaceId);
    }
    return answer;
  }

  /**
   * A chat's Undo of the changeset its Apply recorded (contract `chat.presses.undo`, `reviewModes.chat.revert`), in the
   * Undo's own transaction: revert's writes and its key (`revert:<changeset id>`), though the owner accepted these ops by
   * that press — an add's entry retired, an entry an amend changed put back to the revision before the Apply with the
   * trust it had then (`trustBefore`). An entry that left active or changed again since is named in `skipped` and left.
   * The caller holds the card's row and has decided it may be undone; this writes entries alone, never a document.
   */
  async revertChatApplyIn(
    tx: Tx,
    input: { ownerId: string; userId: string; changesetId: string; trustBefore: Readonly<Record<string, WikiTrust>> },
  ): Promise<Record<string, unknown>> {
    const changeset = await tx.wikiChangeset.findFirst({ where: { id: input.changesetId, ownerId: input.ownerId }, select: CHANGESET_SELECT });
    if (!changeset) throw new NotFoundException('no such changeset');
    const literals = await this.envLiterals(tx, input.ownerId);
    return this.revertIn(tx, input.ownerId, input.userId, changeset, literals, { trustBefore: input.trustBefore });
  }

  /**
   * One revert, inside its caller's transaction (`revertChangeset`, `revertChatApplyIn`): what is undone is what the review
   * mode applied that the owner has not answered — or, for a chat's Apply (`chat`), the adds and amends the press accepted.
   */
  private async revertIn(
    tx: Tx,
    ownerId: string,
    userId: string,
    changeset: ChangesetRow,
    literals: readonly string[],
    chat: { trustBefore: Readonly<Record<string, WikiTrust>> } | null,
    only?: string,
  ): Promise<Record<string, unknown>> {
    // One op undone alone has its own key; once the whole run is undone, nothing of it is left to undo alone.
    const whole = `revert:${changeset.id}`;
    const idempotencyKey = only ? `${whole}:${only}` : whole;
    const earlier = await tx.wikiChangeset.findFirst({ where: { ownerId, idempotencyKey: { in: [whole, idempotencyKey] } }, select: CHANGESET_SELECT });
    if (earlier) {
      return { revertedChangesetId: changeset.id, changesetId: earlier.id, replayed: true, ops: recordedOutcomes(earlier), skipped: [] };
    }
    const space = await tx.wikiSpace.findFirstOrThrow({
      where: { id: changeset.spaceId, ownerId },
      select: { id: true, settings: true },
    });
    // What was undone alone before is not undone again with the rest of the run.
    const alone = only ? [] : (await tx.wikiChangeset.findMany({
      where: { ownerId, idempotencyKey: { startsWith: `${whole}:` } }, select: { idempotencyKey: true },
    })).map((row) => row.idempotencyKey!.slice(whole.length + 1));
    const undone = (chat
      ? changeset.ops.filter((op) => (op.decision === 'accepted' || op.decision === 'edited') && (op.op === 'add' || op.op === 'amend'))
      : changeset.ops.filter(
        (op) => op.appliedByMode !== null && (op.decision === 'auto_applied' || (op.decision === 'pending' && op.spotCheck)),
      )).filter((op) => (only === undefined || op.id === only) && !alone.includes(op.id));
    if (only !== undefined && undone.length === 0) throw new NotFoundException('no op of this run that its review mode applied has that id');
    const ops: Record<string, unknown>[] = [];
    const skipped: Array<{ entryId: string; reason: string }> = [];
    const reason = chat
      ? `Undone with the chat card that applied it (changeset ${uuidToBase62(changeset.id)}).`
      : only
        ? `Undone on its own from the run that applied it (changeset ${uuidToBase62(changeset.id)}).`
        : `Reverted with the run that applied it (changeset ${uuidToBase62(changeset.id)}).`;
    for (const op of undone.filter((row) => row.op === 'add' && row.resultEntryId)) {
      const entry = await this.ownEntryById(tx, ownerId, op.resultEntryId!);
      if (entry?.status !== 'active') {
        skipped.push({ entryId: op.resultEntryId!, reason: 'no longer active' });
        continue;
      }
      ops.push({ op: 'retire', entryId: entry.id, baseRevision: entry.currentRevision, reason });
    }
    // An entry the run amended more than once goes back to where the run found it, in one amend.
    const amended = new Map<string, { from: number; to: number }>();
    for (const op of undone.filter((row) => row.op === 'amend' && row.entryId)) {
      const seen = amended.get(op.entryId!);
      amended.set(op.entryId!, {
        from: Math.min(seen?.from ?? op.baseRevision!, op.baseRevision!),
        to: Math.max(seen?.to ?? 0, op.resultRevision ?? 0),
      });
    }
    const owner: WikiAuthor = { authorKind: 'owner', authorUserId: userId, authorSessionId: null, changesetOpId: null };
    const restorations = new Map<string, { sources: ResolvedSource[]; trust: WikiTrust; restoration?: true }>();
    // Machine-retired and machine-superseded entries are atomically unretired/unsuperseded (clearing
    // retired_at, valid_to, superseded_by_id, restoring active/unreviewed, and retiring an active
    // successor on supersede), then recorded as an origin='owner' restoration amend via recordChangeset
    // so Timeline shows the undo without a new WikiOp enum and ownerRevisions > 0 prevents immediate
    // re-retirement.
    const unretired = new Set<string>();
    for (const op of undone.filter((row) => (row.op === 'retire' || row.op === 'supersede') && row.entryId)) {
      const entryId = op.entryId!;
      if (unretired.has(entryId)) continue;
      const entry = await this.ownEntryById(tx, ownerId, entryId);
      if (!entry) {
        skipped.push({ entryId, reason: op.op === 'retire' ? 'no longer retired' : 'no longer superseded' });
        continue;
      }
      if (op.op === 'retire' && entry.status !== 'retired') {
        skipped.push({ entryId, reason: 'no longer retired' });
        continue;
      }
      if (op.op === 'supersede' && (entry.status !== 'superseded' || (op.resultEntryId && entry.supersededById !== op.resultEntryId))) {
        skipped.push({ entryId, reason: 'no longer superseded' });
        continue;
      }
      // An entry the owner wrote or confirmed, which maintenance retired settling a challenge, comes back with the trust it had.
      const held = (op.payload as { trust?: unknown } | null)?.trust;
      const trust: WikiTrust = !chat && (held === 'confirmed' || held === 'owner') ? held : 'unreviewed';
      await this.applyOp(tx, ownerId, changeset.spaceId, {
        op: 'unretire',
        entryId: entry.id,
        draft: null,
        changes: null,
        payload: {},
        sources: [],
        tainted: false,
        trustAfter: trust,
      }, owner);
      unretired.add(entryId);
      if (!amended.has(entryId)) {
        const current = await tx.wikiEntryRevision.findFirstOrThrow({
          where: { entryId, ownerId, revision: entry.currentRevision },
          select: { id: true, title: true, summary: true, fields: true, topics: true, aliases: true, anchors: true },
        });
        restorations.set(entryId, {
          sources: await this.sourcesOfRevision(tx, ownerId, current.id),
          trust,
          restoration: true,
        });
        ops.push({
          op: 'amend',
          entryId,
          baseRevision: entry.currentRevision,
          changes: {
            title: current.title,
            summary: current.summary,
            fields: current.fields,
            topics: current.topics,
            aliases: current.aliases,
            anchors: current.anchors,
          },
        });
      }
    }
    for (const [entryId, span] of amended) {
      const entry = await this.ownEntryById(tx, ownerId, entryId);
      if (entry?.status !== 'active' || entry.currentRevision !== span.to) {
        skipped.push({ entryId, reason: entry?.status !== 'active' ? 'no longer active' : 'changed again since' });
        continue;
      }
      const before = await tx.wikiEntryRevision.findFirstOrThrow({
        where: { entryId, ownerId, revision: span.from },
        select: { id: true, title: true, summary: true, fields: true, topics: true, aliases: true, anchors: true },
      });
      // Settling a challenge kept the trust of an entry the owner wrote or confirmed: it is put back as they left it.
      const vouched = !chat && (entry.trust === 'confirmed' || entry.trust === 'owner');
      restorations.set(entryId, {
        sources: await this.sourcesOfRevision(tx, ownerId, before.id),
        // What a review mode applied comes back unreviewed; what a chat's press changed, with the trust it had before it.
        trust: chat ? (chat.trustBefore[entryId] ?? 'unreviewed') : vouched ? entry.trust as WikiTrust : 'unreviewed',
        ...(unretired.has(entryId) || vouched ? { restoration: true as const } : {}),
      });
      ops.push({
        op: 'amend',
        entryId,
        baseRevision: entry.currentRevision,
        changes: {
          title: before.title,
          summary: before.summary,
          fields: before.fields,
          topics: before.topics,
          aliases: before.aliases,
          anchors: before.anchors,
        },
      });
    }
    // The run's own open spot checks go with it: there is nothing left for the owner to check.
    await tx.wikiChangesetOp.updateMany({
      where: { changesetId: changeset.id, ownerId, decision: 'pending', spotCheck: true, ...(only ? { id: only } : {}) },
      data: { decision: 'withdrawn', decidedAt: new Date() },
    });
    // And so does what of it still waits for a verdict, so that no verdict can apply it later
    // (`reviewModes.revert`): the op withdrawn, and an add's or supersede's proposed lineage rejected
    // with it (`states.entry`: proposed -> rejected when its op is withdrawn).
    for (const op of changeset.ops.filter((row) => row.decision === 'verifying' && only === undefined)) {
      if ((op.op === 'add' || op.op === 'supersede') && op.resultEntryId) {
        await this.applyOp(tx, ownerId, changeset.spaceId, {
          op: 'reject', entryId: op.resultEntryId, draft: null, changes: null, payload: {}, sources: [], tainted: op.tainted,
        }, { ...owner, changesetOpId: op.id });
      }
      await this.writeOpDecision(tx, ownerId, op.id, { decision: 'withdrawn', decisionNote: null });
    }
    await this.settleChangeset(tx, ownerId, changeset.id);
    if (ops.length === 0) {
      return { revertedChangesetId: changeset.id, changesetId: null, replayed: false, ops: [], skipped };
    }
    const principal: WikiPrincipal = { origin: 'owner', ownerId, userId, sessionId: null };
    const rationale = chat
      ? `Undo of changeset ${uuidToBase62(changeset.id)}: what a chat's Apply wrote, taken back.`
      : only
        ? `Undo of one op of changeset ${uuidToBase62(changeset.id)}: what maintenance applied to one entry, taken back.`
        : `Revert of changeset ${uuidToBase62(changeset.id)}: what its review mode applied at once, taken back.`;
    const recorded = await this.recordChangeset(
      tx,
      principal,
      space,
      ops,
      { ops, rationale, idempotencyKey },
      sha256(canonicalJson({ spaceId: space.id, ops, rationale })),
      literals,
      restorations,
    );
    return { revertedChangesetId: changeset.id, ...recorded, skipped };
  }

  /**
   * The owner's Reject of an entry a review mode applied and nobody has confirmed — trust `auto` or
   * `unreviewed` — from the entry itself rather than from a card (contract `reviewModes.entryReject`).
   *
   * The entry becomes rejected, a counter-example with its reason exactly like a rejected proposal,
   * and the rejection is recorded on the op that made it: the add the mode applied. When that add is
   * an open spot check, this IS its answer, and it counts toward the spot checks' reject rate like one
   * given on the card. Anything else answers 409: a proposal is rejected in Review, and what the owner
   * wrote or confirmed is retired, never rejected.
   */
  async rejectEntry(
    ownerId: string,
    userId: string,
    entryId: string,
    input: { reason?: WikiRejectReason; note?: string },
    actingSessionId: string | null,
  ): Promise<Record<string, unknown>> {
    if (actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        'rejecting what the wiki holds is the account owner\'s, through an owner channel with no acting session: '
          + 'report what should be rejected, and let a person reject it.',
      );
    }
    const reason = input.reason;
    if (!reason || !WIKI_REJECT_REASONS.includes(reason)) {
      return refuse('WIKI_SCHEMA', `reject names a reason: ${WIKI_REJECT_REASONS.join(', ')}`);
    }
    const done = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const entry = await this.ownEntryById(tx, ownerId, entryId);
        if (!entry) throw new NotFoundException('no such wiki entry');
        const made = entry.status === 'active' && WIKI_MACHINE_TRUST.includes(entry.trust as WikiTrust)
          ? await tx.wikiChangesetOp.findFirst({
              where: { ownerId, resultEntryId: entry.id, op: 'add', appliedByMode: { not: null } },
              select: { id: true, changesetId: true, spotCheck: true, decision: true },
            })
          : null;
        if (!made) {
          throw new ConflictException(
            'only an entry the review mode applied, and nobody has confirmed, is rejected from the entry: '
              + 'a proposal is rejected in Review, and what the owner wrote or confirmed is retired',
          );
        }
        await this.applyOp(tx, ownerId, entry.spaceId, {
          op: 'reject',
          entryId: entry.id,
          draft: null,
          changes: null,
          payload: {},
          sources: [],
          tainted: entry.tainted,
        }, { authorKind: 'owner', authorUserId: userId, authorSessionId: null, changesetOpId: made.id });
        await this.writeOpDecision(tx, ownerId, made.id, {
          decision: 'rejected',
          decisionReason: reason,
          decisionNote: input.note ?? null,
        });
        await this.settleChangeset(tx, ownerId, made.changesetId);
        // An open spot check's answer counts; one maintenance already settled is no longer the owner's sample.
        const trip = made.spotCheck && made.decision === 'pending' ? await this.tripIfRejecting(tx, ownerId, entry.spaceId) : null;
        const after = await this.ownEntryById(tx, ownerId, entry.id);
        return { view: entryView(after!), trip };
      },
      loggedRetry(this.logger, 'wiki.rejectEntry'),
    );
    this.realtime?.publishWikiChanged(ownerId, String(done.view.spaceId));
    if (done.trip) this.announceTrip(ownerId, done.trip);
    return done.view;
  }

  /**
   * The owner's Confirm of an entry a review mode applied and nobody has vouched for — trust `auto`
   * or `unreviewed`, tainted or not — from the entry itself (contract `reviewModes.entryConfirm`).
   *
   * THE OWNER CHANNEL ONLY, like a decide: an agent never confirms (criterion 7, hard constraint 2).
   * The confirmation is a revision the owner authored — the same content and live sources, trust
   * confirmed — written through `applyOp`, so the history says who vouched for it and when, and the
   * push and an agent's search take it from here: what rests on the web reaches an agent only once a
   * person has vouched for it. What the review mode applied to it and nobody had answered — the op,
   * and a spot check still open on it — is answered `accepted`, so no revert of that run undoes what
   * the owner has just kept. Anything else answers 409: a proposal is accepted in Review, and what the
   * owner wrote or confirmed is theirs already.
   */
  async confirmEntry(
    ownerId: string,
    userId: string,
    entryId: string,
    actingSessionId: string | null,
  ): Promise<Record<string, unknown>> {
    if (actingSessionId) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        'confirming what the wiki holds is the account owner\'s, through an owner channel with no acting session: '
          + 'report what should be confirmed, and let a person confirm it.',
      );
    }
    const view = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        const entry = await this.ownEntryById(tx, ownerId, entryId);
        if (!entry) throw new NotFoundException('no such wiki entry');
        if (entry.status !== 'active' || !WIKI_MACHINE_TRUST.includes(entry.trust as WikiTrust)) {
          throw new ConflictException(
            'only an active entry the review mode applied, and nobody has confirmed, is confirmed from the entry: '
              + 'a proposal is accepted in Review, and what the owner wrote or confirmed is theirs already',
          );
        }
        const owner: WikiAuthor = { authorKind: 'owner', authorUserId: userId, authorSessionId: null, changesetOpId: null };
        const current = await tx.wikiEntryRevision.findFirstOrThrow({
          where: { entryId: entry.id, ownerId, revision: entry.currentRevision },
          select: { id: true },
        });
        await this.applyOp(tx, ownerId, entry.spaceId, {
          op: 'amend',
          entryId: entry.id,
          draft: null,
          changes: null,
          payload: { changes: {} },
          sources: await this.sourcesOfRevision(tx, ownerId, current.id),
          tainted: false,
          trustAfter: 'confirmed',
        }, owner);
        const answered = await tx.wikiChangesetOp.findMany({
          where: {
            ownerId,
            appliedByMode: { not: null },
            AND: [
              { OR: [{ resultEntryId: entry.id }, { entryId: entry.id }] },
              { OR: [{ decision: 'auto_applied' }, { decision: 'pending', spotCheck: true }] },
            ],
          },
          select: { id: true, changesetId: true },
        });
        for (const op of answered) await this.writeOpDecision(tx, ownerId, op.id, { decision: 'accepted', decisionNote: null });
        for (const changesetId of new Set(answered.map((op) => op.changesetId))) await this.settleChangeset(tx, ownerId, changesetId);
        return entryView((await this.ownEntryById(tx, ownerId, entry.id))!);
      },
      loggedRetry(this.logger, 'wiki.confirmEntry'),
    );
    this.realtime?.publishWikiChanged(ownerId, String(view.spaceId));
    return view;
  }

  /**
   * Send the space back to Manual when the spot checks say its review mode is not to be trusted
   * (contract `reviewModes.spotChecks.window` and `trip`), and say whether THIS call did it.
   *
   * The rate is read over the latest answered spot checks recorded since the mode last changed, so a
   * mode the owner has just turned back on starts from a clean window. The switch is a compare-and-set
   * on the mode inside the caller's transaction, and merged into the settings in SQL rather than
   * written from a snapshot: of two rejections racing, the second finds the space already Manual and
   * reports nothing, which is what makes the owner's notification a once-only one; and an owner's
   * concurrent change to another setting survives it.
   */
  private async tripIfRejecting(tx: Tx, ownerId: string, spaceId: string): Promise<ReviewModeTrip | null> {
    const space = await tx.wikiSpace.findFirst({ where: { id: spaceId, ownerId }, select: { title: true, settings: true } });
    if (!space) return null;
    const settings = wikiSpaceSettings(space.settings);
    if (settings.reviewMode === 'manual') return null;
    const since = settings.reviewModeChangedAt ? new Date(settings.reviewModeChangedAt) : new Date(0);
    const window = WIKI_REVIEW_RULES.spotCheckWindow;
    const answered = await tx.wikiChangesetOp.findMany({
      where: {
        ownerId,
        spotCheck: true,
        decision: { in: ['accepted', 'edited', 'rejected'] },
        // The owner's answers alone: what maintenance settled itself (answered_by research) is no sample of the owner's.
        answeredBy: null,
        changeset: { spaceId, createdAt: { gte: since } },
      },
      orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
      take: window,
      select: { decision: true },
    });
    const rejected = answered.filter((row) => row.decision === 'rejected').length;
    if (rejected * 100 <= window * WIKI_REVIEW_RULES.spotCheckMaxRejectPercent) return null;
    const change = JSON.stringify({
      reviewMode: 'manual',
      reviewModeChangedAt: new Date().toISOString(),
      reviewModeChangedBy: 'spot_checks',
    } satisfies Partial<WikiSpaceSettings>);
    const switched = await tx.$executeRaw`
      UPDATE "wiki_space"
         SET "settings" = "settings" || ${change}::jsonb, "updated_at" = now()
       WHERE "id" = ${spaceId}::uuid
         AND "owner_id" = ${ownerId}::uuid
         AND "settings"->>'reviewMode' IN ('tiered', 'automatic')`;
    return switched === 1 ? { spaceId, title: space.title, rejected, window } : null;
  }

  /** The owner's one notification for a space the spot checks sent back to Manual. After the commit. */
  private announceTrip(ownerId: string, trip: ReviewModeTrip): void {
    void this.push?.notifyWikiReviewModeTripped({ ownerId, ...trip });
  }

  // ── Verification: what decides an Automatic space's ops (contract `reviewModes.verification`) ──

  /**
   * The ops that wait for their verification in one space, for the verifier that will judge them:
   * the server's verify and maintain jobs' read, and the import's own (contract `reviewModes.verification.list`).
   *
   * ONLY THE PROPOSER'S. A session sees the ops its own changesets hold, and the one-off import (no
   * session, origin import) the ops of the import changesets that name none — never anybody else's,
   * which is what makes "only the session that proposed may report" hold before a verdict is written.
   *
   * WHAT A VERIFIER NEEDS, AND NO MORE: the entry as it would read once applied, each source with the
   * text of its record read NOW and redacted as everything this service stores is (§10.2) — so a
   * record deleted since is a source with no text, and a secret in a tool's output never reaches the
   * model — and the neighbours recorded with the op, each as it reads now, because a duplicate may
   * only name one that is still live. The space's mode rides along: a verdict is refused outside
   * Automatic, and a verifier that reads it can stop before it asks a model anything.
   *
   * `adopt` is a maintenance run's read instead (contract `reviewModes.verification.adoption`): the ops
   * ended sessions left waiting in the space, which no proposer will verify now, and those the space's
   * ended jobs left waiting (`maintenance.job.server.verify`, {@link adoptedByJob}), in the one list, in the
   * order they were recorded. The caller — the space's maintain job — never proposed them, so each is handed
   * with the neighbours its draft has NOW beside the ones recorded: a later op may have made the same
   * knowledge live while it waited.
   */
  async listVerifications(
    principal: WikiPrincipal,
    spaceId: string,
    options: { after?: string | null; limit?: number; adopt?: boolean; promptedBy?: boolean; includeActiveNegativeOps?: boolean } = {},
  ): Promise<{ spaceId: string; mode: WikiReviewMode; items: WikiVerificationItem[]; next: string | null }> {
    const space = await this.requireSpace(principal.ownerId, spaceId);
    const asked = Number.isFinite(options.limit) ? Math.trunc(options.limit as number) : 20;
    const limit = Math.min(Math.max(asked, 1), WIKI_REVIEW_RULES.verificationListMax);
    let after: string | null = null;
    if (options.after) {
      try {
        after = toUuid(options.after);
      } catch {
        return refuse('WIKI_SCHEMA', 'after names no op: hand back the opId this list gave you', [
          { path: 'after', message: 'names no op' },
        ]);
      }
    }
    const jobAdopt = options.adopt === true && adoptsAsJob(principal);
    const scope = options.adopt
      ? jobAdopt
        ? await this.adoptedByJob(principal, space.id)
        : { sessionId: { in: await this.adoptableSessions(principal, space.id) } }
      : proposerScope(principal);
    const includeActiveNegatives = jobAdopt && options.includeActiveNegativeOps === true
      && (await this.adoptingJob(this.prisma as unknown as Tx, principal, space.id));
    const where: Prisma.WikiChangesetOpWhereInput = {
      ownerId: principal.ownerId,
      decision: 'verifying',
      ...(after ? { id: { gt: after } } : {}),
      ...(options.promptedBy === undefined ? {} : { promptedBy: options.promptedBy ? { not: Prisma.AnyNull } : { equals: Prisma.AnyNull } }),
      ...(includeActiveNegatives
        ? {
            OR: [
              { changeset: { spaceId: space.id, ...scope } },
              { op: { in: ['retire', 'supersede'] }, changeset: { spaceId: space.id, sessionId: { not: null } } },
            ],
          }
        : { changeset: { spaceId: space.id, ...scope } }),
    };
    const rows = await this.prisma.wikiChangesetOp.findMany({
      where,
      // uuid(7): the id order is the order the ops were recorded in, and the partial index 0312 made.
      orderBy: { id: 'asc' },
      take: limit + 1,
      select: {
        id: true,
        changesetId: true,
        op: true,
        entryId: true,
        resultEntryId: true,
        payload: true,
        similar: true,
        promptedBy: true,
        changeset: { select: { sessionId: true } },
      },
    });
    const page = rows.slice(0, limit);
    const literals = await this.envLiterals(this.prisma, principal.ownerId);
    const items: WikiVerificationItem[] = [];
    for (const row of page) {
      items.push(await this.verificationItem(principal.ownerId, row, literals, options.adopt ? space.id : null));
    }
    return {
      spaceId: space.id,
      mode: space.settings.reviewMode,
      items,
      next: rows.length > limit ? page[page.length - 1].id : null,
    };
  }

  /**
   * One op of the verification list, read the way {@link listVerifications} says. `adoptedIn` is the
   * space of a maintenance run's adoption, whose ops are offered their neighbours as they are now too.
   */
  private async verificationItem(
    ownerId: string,
    row: {
      id: string;
      changesetId: string;
      op: string;
      entryId: string | null;
      resultEntryId: string | null;
      payload: Prisma.JsonValue;
      similar: Prisma.JsonValue;
      promptedBy: Prisma.JsonValue;
      changeset: { sessionId: string | null };
    },
    literals: readonly string[],
    adoptedIn: string | null = null,
  ): Promise<WikiVerificationItem> {
    const reader = this.prisma as unknown as Tx;
    const payload = (row.payload ?? {}) as Record<string, unknown>;
    const isNegative = row.op === 'retire' || row.op === 'supersede';
    const targetRow = (row.op === 'amend' || isNegative) && row.entryId
      ? await this.ownEntryById(reader, ownerId, row.entryId)
      : null;
    const targetInfo: WikiVerificationTarget | null = isNegative && targetRow
      ? {
          id: targetRow.id,
          kind: targetRow.kind as WikiEntryKind,
          title: targetRow.title,
          summary: targetRow.summary,
          fields: (targetRow.fields ?? {}) as Record<string, unknown>,
          anchors: storedAnchors(targetRow.anchors),
          anchorCheckedRef: targetRow.anchorCheckedRef,
        }
      : null;
    let entry: WikiVerificationItem['entry'];
    if (row.op === 'amend' && row.entryId) {
      const merged = targetRow ? mergeChanges(targetRow, payload) : mergeChanges(emptyContent(), payload);
      entry = {
        kind: (targetRow?.kind ?? 'concept') as WikiEntryKind,
        title: merged.title,
        summary: merged.summary,
        fields: (merged.fields ?? {}) as Record<string, unknown>,
        topics: merged.topics,
        aliases: merged.aliases,
      };
    } else if (row.op === 'retire') {
      entry = {
        kind: (targetRow?.kind ?? 'concept') as WikiEntryKind,
        title: targetRow?.title ?? '',
        summary: targetRow?.summary ?? '',
        fields: (targetRow?.fields ?? {}) as Record<string, unknown>,
        topics: targetRow?.topics ?? [],
        aliases: targetRow?.aliases ?? [],
      };
    } else {
      const draft = (payload.entry ?? {}) as Record<string, unknown>;
      entry = {
        kind: (draftKind(draft) ?? 'concept') as WikiEntryKind,
        title: String(draft.title ?? ''),
        summary: String(draft.summary ?? ''),
        fields: (draft.fields ?? {}) as Record<string, unknown>,
        topics: (draft.topics ?? []) as string[],
        aliases: (draft.aliases ?? []) as string[],
      };
    }
    const { sources, evidence, dbGrounding } = await this.verifierSources(
      reader,
      ownerId,
      row.changeset.sessionId,
      payload,
      literals,
      row.promptedBy,
    );
    // The neighbours as recorded, each as it reads now: a duplicate may only name one still live,
    // and a recently retired neighbour (last 90 days) keeps its retirement rationale as a counter-example.
    const recorded = (Array.isArray(row.similar) ? row.similar : []) as unknown as WikiSimilar[];
    const now = recorded.length === 0
      ? []
      : await this.prisma.wikiEntry.findMany({
          where: { ownerId, id: { in: recorded.map((near) => near.id) } },
          select: { id: true, kind: true, title: true, status: true, trust: true, retiredAt: true },
        });
    const byId = new Map(now.map((near) => [near.id, near]));
    const retiredSince = Date.now() - WIKI_RETIRED_COUNTER_EXAMPLE_DAYS * 86_400_000;
    const retiredMissingReason = recorded
      .filter((near) => {
        const current = byId.get(near.id);
        return current?.status === 'retired'
          && current.retiredAt !== null
          && current.retiredAt.getTime() >= retiredSince
          && !near.retiredReason;
      })
      .map((near) => near.id);
    const retiredReasons = new Map<string, string>();
    if (retiredMissingReason.length > 0) {
      const retireOps = await this.prisma.wikiChangesetOp.findMany({
        where: {
          ownerId,
          entryId: { in: retiredMissingReason },
          op: 'retire',
          decision: { in: ['accepted', 'edited', 'auto_applied'] },
        },
        orderBy: [{ decidedAt: 'desc' }, { id: 'desc' }],
        select: { entryId: true, payload: true },
      });
      for (const retireOp of retireOps) {
        if (!retireOp.entryId || retiredReasons.has(retireOp.entryId)) continue;
        const why = (retireOp.payload as { reason?: unknown } | null)?.reason;
        if (typeof why === 'string' && why.trim() !== '') retiredReasons.set(retireOp.entryId, why.trim());
      }
    }
    const similar = recorded
      .filter((near) => byId.has(near.id))
      .map((near) => {
        const current = byId.get(near.id)!;
        // A rejection's reason belongs to a neighbour that is still rejected: one whose verdict was
        // reopened since (verification.reopen) is a counter-example no longer.
        const { rejectedReason, rejectedBecause, retiredReason, ...rest } = near;
        const stillRejected = current.status === 'rejected';
        const stillRecentlyRetired = current.status === 'retired'
          && current.retiredAt !== null
          && current.retiredAt.getTime() >= retiredSince;
        const effectiveRetiredReason = retiredReason ?? retiredReasons.get(near.id);
        return {
          ...rest,
          kind: current.kind as WikiEntryKind,
          title: current.title,
          status: current.status as WikiEntryStatus,
          trust: current.trust as WikiTrust,
          ...(stillRejected && rejectedReason ? { rejectedReason } : {}),
          ...(stillRejected && rejectedBecause ? { rejectedBecause } : {}),
          ...(stillRecentlyRetired && effectiveRetiredReason ? { retiredReason: effectiveRetiredReason } : {}),
        };
      });
    if (adoptedIn !== null) {
      const listed = new Set(similar.map((near) => near.id));
      for (const near of await this.currentNeighbours(reader, ownerId, adoptedIn, row)) {
        if (!listed.has(near.id)) similar.push(near);
      }
    }
    return {
      opId: row.id,
      changesetId: row.changesetId,
      op: row.op as WikiVerificationItem['op'],
      entryId: row.op === 'amend' || isNegative ? row.entryId : null,
      entry,
      ...(isNegative ? { target: targetInfo, negativeGrounding: dbGrounding } : {}),
      ...(row.op === 'retire' ? { reason: typeof payload.reason === 'string' ? payload.reason : null } : {}),
      sources,
      evidence,
      similar,
    };
  }

  /**
   * An op's sources as its verifier reads them (contract `reviewModes.verification.list` and
   * `.evidence`): each record's text resolved against the session that proposed the op, as a decide
   * resolves it — `{session:'self'}` names THAT session's turn, whoever is reading — then redacted and
   * cut. And what that makes of the op's evidence: today, and as the reader of a verdict recorded
   * before revision 4 had it, which handed a verifier the text of no event but a user's or an
   * assistant's.
   */
  private async verifierSources(
    reader: Tx,
    ownerId: string,
    sessionId: string | null,
    payload: Record<string, unknown>,
    literals: readonly string[],
    promptedBy: Prisma.JsonValue = null,
  ): Promise<{
    sources: WikiVerificationItem['sources'];
    evidence: WikiVerificationEvidence;
    evidenceBeforeRevision4: WikiVerificationEvidence;
    dbGrounding: Exclude<WikiNegativeGrounding, 'origin_main'> | null;
  }> {
    const as: WikiPrincipal = { origin: 'agent', ownerId, userId: null, sessionId };
    const sources: WikiVerificationItem['sources'] = [];
    const read: Array<{ text: string | null; evidenceClass: WikiEvidenceClass | null; landedMergeReceipt?: boolean }> = [];
    const before: Array<string | null> = [];
    for (const raw of rawOpSources(payload)) {
      const cited = raw as { kind: WikiSourceKind; ref?: string; session?: 'self'; seq?: number; quote?: string };
      const found = await this.sourceText(reader, as, cited);
      const handed = verifierText(found?.text ?? null, literals);
      sources.push({
        kind: cited.kind,
        ref: found?.ref ?? cited.ref ?? '',
        quote: typeof cited.quote === 'string' ? cited.quote : null,
        ...handed,
      });
      read.push({
        text: handed.text,
        evidenceClass: found?.evidenceClass ?? null,
        landedMergeReceipt: found?.landedMergeReceipt === true,
      });
      before.push(found ? readBeforeRevision4({ kind: cited.kind, eventType: found.eventType }, found.text) : null);
    }
    const evidence = promptedBy === null
      ? evidenceOf(read)
      : promptedEvidenceOf(read, await this.promptedNote(reader, ownerId, promptedBy, literals));
    // Admissible DB-only grounding for negative ops (retire/supersede): verified owner_words or a
    // landed merge_receipt whose text was actually read, and only when the op's evidence is readable.
    let dbGrounding: Exclude<WikiNegativeGrounding, 'origin_main'> | null = null;
    if (evidence === 'readable') {
      if (read.some((item) => hasText(item.text) && item.evidenceClass === 'owner_words')) {
        dbGrounding = 'owner_words';
      } else if (read.some((item) => hasText(item.text) && item.landedMergeReceipt === true)) {
        dbGrounding = 'merge_receipt';
      }
    }
    return {
      sources,
      evidence,
      evidenceBeforeRevision4: before.some(hasText) ? 'readable' : 'unreadable',
      dbGrounding,
    };
  }

  /**
   * The words of the note an op came from, redacted as what they are held against was, read from the write or the row it
   * names; null when that can no longer be read.
   */
  private async promptedNote(reader: Tx, ownerId: string, promptedBy: Prisma.JsonValue, literals: readonly string[]): Promise<string | null> {
    const by = promptedBy as unknown as WikiPromptedBy;
    if ('noteId' in by) {
      const note = await reader.wikiNote.findFirst({ where: { id: by.noteId, ownerId }, select: { text: true } });
      return note ? redactSecrets(memoryWriteWords({ content: note.text }), { literals }).text : null;
    }
    const event = await reader.runEvent.findFirst({ where: { id: by.eventId, session: { ownerId } }, select: { payload: true } });
    if (!event) return null;
    return redactSecrets(memoryWriteWords((event.payload as { input?: unknown } | null)?.input), { literals }).text;
  }

  /**
   * How many of this caller's ops wait for their verification in the space — the count alone, no material.
   *
   * WHAT THE SERVER'S OWN VERIFICATION HANDS BACK (contract `reviewModes.verification.servedBy`): a session
   * the server verifies for is given an empty list and this number, so a caller that waits for the verdict
   * (the runner's `orbit wiki verify`) can see what it is waiting for and is done when the count reaches
   * zero. Counted over the same scope the list would read (`proposerScope`), so the two cannot disagree
   * about whose ops they are.
   */
  async countWaitingVerifications(principal: WikiPrincipal, spaceId: string): Promise<number> {
    return this.prisma.wikiChangesetOp.count({
      where: {
        ownerId: principal.ownerId,
        decision: 'verifying',
        changeset: { spaceId: (await this.requireSpace(principal.ownerId, spaceId)).id, ...proposerScope(principal) },
      },
    });
  }

  /**
   * The sessions whose waiting ops a maintenance run of the space adopts (contract
   * `reviewModes.verification.adoption.who`): each session with an op still verifying there whose run
   * has ended ({@link ENDED_SESSION}), so that it will verify nothing of its own again — never the caller.
   */
  private async adoptableSessions(principal: WikiPrincipal, spaceId: string): Promise<string[]> {
    const waiting = await this.prisma.wikiChangesetOp.findMany({
      where: { ownerId: principal.ownerId, decision: 'verifying', changeset: { spaceId, sessionId: { not: null } } },
      select: { changeset: { select: { sessionId: true } } },
    });
    const named = [...new Set(waiting.map((row) => row.changeset.sessionId!))].filter((id) => id !== principal.sessionId);
    if (named.length === 0) return [];
    const ended = await this.prisma.session.findMany({
      where: { id: { in: named }, ownerId: principal.ownerId, ...ENDED_SESSION },
      select: { id: true },
    });
    return ended.map((row) => row.id);
  }

  /** Whether an op proposed by `sessionId` is one the calling maintenance run may adopt: see {@link adoptableSessions}. */
  private async adoptable(tx: Tx, principal: WikiPrincipal, sessionId: string | null): Promise<boolean> {
    if (sessionId === null || sessionId === principal.sessionId) return false;
    return (await tx.session.count({ where: { id: sessionId, ownerId: principal.ownerId, ...ENDED_SESSION } })) === 1;
  }

  /**
   * What the server's own maintenance run adopts in the space (contract `reviewModes.verification.adoption.who`,
   * `maintenance.job.server.verify`): the ops of the space's ended sessions, as a session's run adopted them before
   * P11, and the ops of its ended jobs ({@link adoptableJobs}) — what a server run's two passes left without a verdict,
   * which no job is left to verify once its run has ended. Nothing at all for a job that is not the space's maintain job.
   */
  private async adoptedByJob(principal: WikiPrincipal, spaceId: string): Promise<Prisma.WikiChangesetWhereInput> {
    if (!(await this.adoptingJob(this.prisma as unknown as Tx, principal, spaceId))) return { id: { in: [] } };
    return {
      OR: [
        { sessionId: { in: await this.adoptableSessions(principal, spaceId) } },
        { sessionId: null, jobId: { in: await this.adoptableJobs(principal, spaceId) } },
      ],
    };
  }

  /**
   * The jobs whose waiting ops the server's maintenance run of the space adopts: each job of the space with an op
   * still verifying there that has ended ({@link ENDED_JOB}), so that it will verify nothing of its own again —
   * never the caller's own job, whose ops are its own to verify.
   */
  private async adoptableJobs(principal: WikiPrincipal, spaceId: string): Promise<string[]> {
    const waiting = await this.prisma.wikiChangesetOp.findMany({
      where: { ownerId: principal.ownerId, decision: 'verifying', changeset: { spaceId, sessionId: null, jobId: { not: null } } },
      select: { changeset: { select: { jobId: true } } },
    });
    const named = [...new Set(waiting.map((row) => row.changeset.jobId!))].filter((id) => id !== principal.jobId);
    if (named.length === 0) return [];
    const ended = await this.prisma.wikiJob.findMany({
      where: { id: { in: named }, ownerId: principal.ownerId, spaceId, state: { in: [...ENDED_JOB] } },
      select: { id: true },
    });
    return ended.map((row) => row.id);
  }

  /**
   * Whether an op whose changeset names `proposer` is one the server's maintenance run may adopt — the writer's own
   * check of what {@link adoptedByJob} lists: the caller is the space's maintain job, and the op is an ended session's
   * ({@link adoptable}) or an ended job's of the space other than the caller's own.
   */
  private async adoptableByJob(
    tx: Tx,
    principal: WikiPrincipal,
    spaceId: string,
    proposer: { sessionId: string | null; jobId: string | null },
    opName: string,
  ): Promise<boolean> {
    if (!(await this.adoptingJob(tx, principal, spaceId))) return false;
    if (proposer.sessionId !== null) {
      // Negative ops (retire/supersede) that require origin/main snapshot verification are verified by
      // the space's maintain job even while the proposing session is still active.
      if (opName === 'retire' || opName === 'supersede') return true;
      return this.adoptable(tx, principal, proposer.sessionId);
    }
    if (proposer.jobId === null || proposer.jobId === principal.jobId) return false;
    return (await tx.wikiJob.count({ where: { id: proposer.jobId, ownerId: principal.ownerId, spaceId, state: { in: [...ENDED_JOB] } } })) === 1;
  }

  /**
   * Whether a job's principal is the space's own maintenance run, the one job that adopts there: a maintain job of the
   * space. Another space's run, or a job of another kind, adopts nothing.
   */
  private async adoptingJob(reader: Tx, principal: WikiPrincipal, spaceId: string): Promise<boolean> {
    const where = { id: principal.jobId!, ownerId: principal.ownerId, spaceId, kind: WIKI_MAINTAIN_JOB.kind };
    return (await reader.wikiJob.count({ where })) === 1;
  }

  /**
   * The neighbours an adopted add's draft has now, its own lineage never among them: what a duplicate
   * of it may name besides the ones recorded with it, since a later op may have made the same knowledge
   * live while it waited. An amend has none: its entry moving since is a conflict, not a duplicate.
   */
  private async currentNeighbours(
    tx: Tx,
    ownerId: string,
    spaceId: string,
    op: { op: string; payload: Prisma.JsonValue; resultEntryId: string | null },
  ): Promise<WikiSimilar[]> {
    if (op.op !== 'add') return [];
    const draft = ((op.payload ?? {}) as Record<string, unknown>).entry;
    if (draft === null || typeof draft !== 'object' || Array.isArray(draft)) return [];
    return this.nearNeighbours(tx, ownerId, spaceId, draft as Record<string, unknown>, op.resultEntryId, null);
  }

  /**
   * The live entry of the space that holds, word for word, what an adopted add's own lineage holds — the
   * same kind, title and summary — other than that lineage: what a later op made live of the very same
   * knowledge while this one waited (contract `reviewModes.verification.adoption.twin`). The earliest,
   * should there be more than one.
   */
  private async liveTwin(tx: Tx, ownerId: string, spaceId: string, lineageId: string): Promise<string | null> {
    const own = await tx.wikiEntry.findFirst({ where: { id: lineageId, ownerId }, select: { kind: true, title: true, summary: true } });
    if (!own) return null;
    const twin = await tx.wikiEntry.findFirst({
      where: { ownerId, spaceId, status: 'active', kind: own.kind, title: own.title, summary: own.summary, id: { not: lineageId } },
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
    });
    return twin?.id ?? null;
  }

  /**
   * Record verdicts, and apply each as its verdict says (contract `reviewModes.verification.verdicts`):
   * the server's verify and maintain jobs' report, and the import's own.
   *
   * EACH VERDICT ON ITS OWN, IN A TRANSACTION OF ITS OWN: what one verifier call decided is not undone
   * because the next one in the same request was refused, and a verifier that reports as it goes
   * loses nothing when it stops half way. The answer carries every verdict's outcome, with the status
   * of the first refusal when none was recorded.
   *
   * WHO MAY: the proposer (`proposerScope`), and nobody else's op is even found — a 404, as another
   * owner's is. WHEN: while the space is Automatic, and only then (`verification.notAutomatic`).
   *
   * `adopt` is a maintenance run's report for what it adopted (`verification.adoption`): then the ops
   * found are those of the space's ended sessions and of its ended jobs other than the run's own
   * (`adoptableByJob`), and nobody's still running.
   */
  async recordVerifications(
    principal: WikiPrincipal,
    spaceId: string,
    verdicts: unknown,
    options: { adopt?: boolean; originMainEvidence?: boolean } = {},
  ): Promise<{ spaceId: string; mode: WikiReviewMode; outcomes: WikiVerificationOutcome[] }> {
    const space = await this.requireSpace(principal.ownerId, spaceId);
    if (!Array.isArray(verdicts) || verdicts.length === 0) {
      return refuse('WIKI_SCHEMA', 'verdicts must hold at least one verdict', [{ path: 'verdicts', message: 'is required' }]);
    }
    if (verdicts.length > WIKI_LIMITS.opsPerChangeset) {
      return refuse('WIKI_SCHEMA', `a report holds at most ${WIKI_LIMITS.opsPerChangeset} verdicts: send the rest in another`, [
        { path: 'verdicts', message: `must hold at most ${WIKI_LIMITS.opsPerChangeset}` },
      ]);
    }
    const literals = await this.envLiterals(this.prisma, principal.ownerId);
    const outcomes: WikiVerificationOutcome[] = [];
    let wrote = false;
    for (const [index, raw] of verdicts.entries()) {
      const named = typeof (raw as { opId?: unknown } | null)?.opId === 'string' ? String((raw as { opId: string }).opId) : '';
      try {
        const verdict = verdictInput(raw, index);
        const done = await withTransactionRetry(
          this.prisma,
          (tx) => this.applyVerdict(tx, principal, space.id, verdict, literals, options.adopt === true, options.originMainEvidence === true),
          loggedRetry(this.logger, 'wiki.recordVerifications'),
        );
        outcomes.push(done.outcome);
        if (done.wrote) wrote = true;
        // After the commit, and outside it: the fallback is announced once, by the call that won it.
        if (done.trip) void this.push?.notifyWikiVerificationTripped({ ownerId: principal.ownerId, ...done.trip });
      } catch (error) {
        if (error instanceof VerdictRefusal) {
          outcomes.push({ opId: named, status: 'refused', httpStatus: error.httpStatus, ...(error.code ? { code: error.code } : {}), message: error.message });
        } else if (error instanceof WikiRefusalError) {
          outcomes.push({ opId: named, status: 'refused', httpStatus: WIKI_HTTP_STATUS[error.refusal.code], code: error.refusal.code, message: error.refusal.message });
        } else {
          throw error;
        }
      }
    }
    if (wrote) this.realtime?.publishWikiChanged(principal.ownerId, space.id);
    const after = await this.requireSpace(principal.ownerId, space.id);
    return { spaceId: space.id, mode: after.settings.reviewMode, outcomes };
  }

  /**
   * One verdict, inside its own transaction: the op found among the proposer's, its verdict applied
   * through `applyOp` (storage.singleWriter), and its trail and decision written in ONE update whose
   * predicate is the compare-and-set — the op still `verifying` — so two verdicts for the same op
   * cannot both land, and a second one sent for an op already verified the same way is answered with
   * what was recorded and writes nothing.
   *
   * An ADOPTED op (`adopt`, `verification.adoption`) is found among the space's ended sessions' ops
   * instead of the caller's — for the server's run, among its ended jobs' ops too — may be named a
   * duplicate of what its adoption list offered it now, and — an add whose verdict would apply it while
   * an entry of the space already holds its very content live — is judged a duplicate of that entry: no
   * verdict makes a second live copy of it.
   */
  private async applyVerdict(
    tx: Tx,
    principal: WikiPrincipal,
    spaceId: string,
    verdict: VerdictInput,
    literals: readonly string[],
    adopt = false,
    originMainEvidence = false,
  ): Promise<{ outcome: WikiVerificationOutcome; trip: VerificationTrip | null; wrote: boolean }> {
    const ownerId = principal.ownerId;
    const opId = toUuid(verdict.opId);
    // What an adoption finds: an op a session proposed, as a session's run found it before P11 — and, for the server's
    // own run, one a job proposed too (`adoptableByJob` then says which of them it may verify).
    const adopted: Prisma.WikiChangesetWhereInput = adoptsAsJob(principal)
      ? { OR: [{ sessionId: { not: null } }, { jobId: { not: null } }] }
      : { sessionId: { not: null } };
    const op = await tx.wikiChangesetOp.findFirst({
      where: { id: opId, ownerId, changeset: { spaceId, ...(adopt ? adopted : proposerScope(principal)) } },
      select: {
        id: true,
        changesetId: true,
        op: true,
        entryId: true,
        baseRevision: true,
        payload: true,
        similar: true,
        tainted: true,
        promptedBy: true,
        decision: true,
        decisionReason: true,
        decidedAt: true,
        resultEntryId: true,
        resultRevision: true,
        verificationVerdict: true,
        verificationDuplicateOf: true,
        verifiedAt: true,
        changeset: { select: { sessionId: true, jobId: true, origin: true } },
      },
    });
    if (adopt && adoptsAsJob(principal)) {
      if (!op || !(await this.adoptableByJob(tx, principal, spaceId, op.changeset, op.op))) {
        throw new VerdictRefusal(404, 'no op of an ended session or an ended run waits for a verdict in this space by that id: '
          + "the space's maintenance run reports for the ops its adoption list gave, by their opId");
      }
    } else if (adopt && (!op || !(await this.adoptable(tx, principal, op.changeset.sessionId)))) {
      throw new VerdictRefusal(404, 'no op of an ended session waits for a verdict in this space by that id: a maintenance '
        + 'run reports for the ops its adoption list gave, by their opId');
    }
    if (!op) {
      throw new VerdictRefusal(404, 'no such op waits for a verdict from this caller in this space: a verdict is '
        + "reported for the ops the caller itself proposed, by the opId the verification list gave");
    }
    const duplicateOf = verdict.verdict === 'duplicate' && verdict.duplicateOf ? toUuid(verdict.duplicateOf) : null;
    if (op.decision !== 'verifying') {
      if (op.verificationVerdict === verdict.verdict && (op.verificationDuplicateOf ?? null) === duplicateOf) {
        return {
          outcome: {
            opId: op.id,
            status: verdictStatus(op.op, op.verificationVerdict as WikiVerificationVerdict, op.decision, verdictDuplicated(op)),
            verdict: verdict.verdict,
            entryId: duplicateOf ?? op.resultEntryId ?? op.entryId,
            replayed: true,
          },
          trip: null,
          wrote: false,
        };
      }
      throw new VerdictRefusal(409, op.verificationVerdict
        ? `this op was already verified ${op.verificationVerdict}: a verdict is given once`
        : `this op no longer waits for a verdict: it is ${op.decision}`);
    }
    const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: spaceId, ownerId }, select: { settings: true } });
    const settings = wikiSpaceSettings(space.settings);
    if (settings.reviewMode !== 'automatic') {
      throw new VerdictRefusal(409, `this space is ${settings.reviewMode} now, not automatic, so no verdict is recorded: `
        + 'its ops keep waiting for their verification until the owner makes it automatic again, or reverts their run');
    }
    if (duplicateOf !== null) {
      const recorded = (Array.isArray(op.similar) ? op.similar : []) as unknown as WikiSimilar[];
      const named = new Set([...recorded.map((near) => near.id), ...(op.op === 'amend' && op.entryId ? [op.entryId] : [])]);
      if (adopt && !named.has(duplicateOf)) {
        for (const near of await this.currentNeighbours(tx, ownerId, spaceId, op)) named.add(near.id);
      }
      if (!named.has(duplicateOf)) {
        throw new VerdictRefusal(400, "duplicateOf names no entry among this op's similar[] (or, for an amend, its own "
          + 'entry): a duplicate names the neighbour the verification list gave', 'WIKI_SCHEMA');
      }
      const target = await tx.wikiEntry.findFirst({ where: { id: duplicateOf, ownerId, spaceId }, select: { status: true } });
      if (target?.status !== 'active') {
        throw new VerdictRefusal(409, 'the entry duplicateOf names is not active any more: its sources cannot be added to it');
      }
    }
    const reason = cutTo(redactSecrets(verdict.reason.trim(), { literals }).text, WIKI_REVIEW_RULES.verificationReasonMaxChars);
    const model = verdict.model.trim();
    const payload = (op.payload ?? {}) as Record<string, unknown>;
    // The revision a verdict applies is the proposer's, not the verifier's: the words are what was
    // proposed, as when the owner accepts a proposal as written.
    const author: WikiAuthor = {
      authorKind: principal.authorKind ?? (principal.origin === 'owner' ? 'owner' : 'agent'),
      authorUserId: null,
      authorSessionId: op.changeset.sessionId,
      changesetOpId: op.id,
    };
    // What the verifier could read decides how far its verdict reaches, and the server reads it here
    // rather than taking the verifier's word (contract `reviewModes.verification.evidence`).
    const { evidence: dbEvidence, dbGrounding } = await this.verifierSources(tx, ownerId, op.changeset.sessionId, payload, literals, op.promptedBy);
    const isNegative = op.op === 'retire' || op.op === 'supersede';
    let evidence: WikiVerificationEvidence = dbEvidence;
    let trust: 'auto' | 'unreviewed' | null;
    let counted: boolean;
    let duplicated: string | null = null;
    let status: 'applied' | 'rejected' | 'reinforced' | 'conflict';
    let decision: 'auto_applied' | 'pending' | 'rejected' | 'conflict';
    let decisionReason: WikiRejectReason | null = null;
    let resultRevision = op.resultRevision;
    let spotCheck = false;
    let reinforced: boolean | undefined;

    if (isNegative) {
      // Negative ops (retire/supersede) NEVER reuse add/amend's wikiVerdictEffect, which auto-applies
      // unreadable/unsupported and partial ops as unreviewed. They require dedicated
      // wikiNegativeVerdictApplies: verdict === 'supported', not tainted, readable evidence, and
      // admissible grounding (origin/main snapshot, landed merge_receipt, or verified owner_words).
      const hasOriginMain = originMainEvidence && principal.authorKind === 'system';
      const grounding: WikiNegativeGrounding | null = hasOriginMain ? 'origin_main' : dbGrounding;
      evidence = hasOriginMain ? 'readable' : dbEvidence;
      const neg = wikiNegativeVerdictApplies({
        verdict: verdict.verdict,
        tainted: op.tainted,
        evidence,
        grounding,
      });
      trust = neg.trust;
      counted = neg.counted;
      if (neg.apply && trust !== null) {
        let applied = false;
        const target = op.entryId ? await this.ownEntryById(tx, ownerId, op.entryId) : null;
        const floor = target ? await this.reviewTarget(tx, ownerId, target) : null;
        // Automatic changes any live entry, the owner's own too (`floors.ownerVouchedWaits`); a tainted op never gets here.
        const validTarget = target !== null
          && floor !== null
          && target.currentRevision === op.baseRevision
          && floor.live;
        if (validTarget) {
          if (op.op === 'retire' && op.entryId) {
            await this.applyOp(tx, ownerId, spaceId, {
              op: 'retire', entryId: op.entryId, draft: null, changes: null, payload, sources: [], tainted: op.tainted,
            }, author);
            applied = true;
          } else if (op.op === 'supersede' && op.resultEntryId) {
            await this.applyOp(tx, ownerId, spaceId, {
              op: 'promote', entryId: op.resultEntryId, draft: null, changes: null, payload, sources: [], tainted: op.tainted, promotedTrust: trust,
            }, author);
            applied = true;
          }
        }
        if (applied) {
          status = 'applied';
          decision = 'auto_applied';
        } else {
          // Target moved or left active while waiting: reject proposed
          // successor on supersede so zero proposed rows leak.
          if (op.op === 'supersede' && op.resultEntryId) {
            await this.applyOp(tx, ownerId, spaceId, {
              op: 'reject', entryId: op.resultEntryId, draft: null, changes: null, payload, sources: [], tainted: op.tainted,
            }, author);
          }
          status = 'conflict';
          decision = 'conflict';
        }
      } else {
        if (op.op === 'supersede' && op.resultEntryId) {
          await this.applyOp(tx, ownerId, spaceId, {
            op: 'reject', entryId: op.resultEntryId, draft: null, changes: null, payload, sources: [], tainted: op.tainted,
          }, author);
        }
        status = 'rejected';
        decision = 'rejected';
        decisionReason = verdict.verdict === 'duplicate' ? 'duplicate' : 'not_true';
      }
    } else {
      let effect = wikiVerdictEffect({ verdict: verdict.verdict, tainted: op.tainted, evidence });
      // An adopted add waited while the space moved on: the entry a later op made of the very same content
      // is the one it duplicates, whatever its verdict would have applied (`verification.adoption.twin`).
      const twin = adopt && effect.trust !== null && op.op === 'add' && op.resultEntryId
        ? await this.liveTwin(tx, ownerId, spaceId, op.resultEntryId)
        : null;
      if (twin !== null) effect = wikiVerdictEffect({ verdict: 'duplicate', tainted: op.tainted, evidence });
      trust = effect.trust;
      counted = effect.counted;
      /** The entry this op duplicates: the one its verdict names, or its adopted twin. */
      duplicated = duplicateOf ?? twin;
      if (trust !== null) {
        let applied = false;
        if (op.op === 'add' && op.resultEntryId) {
          await this.applyOp(tx, ownerId, spaceId, {
            op: 'promote', entryId: op.resultEntryId, draft: null, changes: null, payload, sources: [], tainted: op.tainted, promotedTrust: trust,
          }, author);
          applied = true;
        } else if (op.op === 'amend' && op.entryId) {
          // The floors again, at the moment it applies: the entry may have moved or left active while its op
          // waited — and then the machine does not change it. Automatic changes the owner's own entries too,
          // but not on a tainted op's word (`floors.ownerVouchedWaits`, `floors.taintedWaits`).
          const target = await this.ownEntryById(tx, ownerId, op.entryId);
          const floor = target ? await this.reviewTarget(tx, ownerId, target) : null;
          if (target && floor && target.currentRevision === op.baseRevision && floor.live && (!op.tainted || wikiMachineTier(floor))) {
            const sources = await this.sourcesOfOp(tx, ownerId, op.changeset.sessionId, payload, op.id);
            try {
              const written = await this.applyOp(tx, ownerId, spaceId, {
                op: 'amend', entryId: op.entryId, draft: null, changes: null, payload, sources, tainted: op.tainted, trustAfter: trust,
              }, author);
              resultRevision = written.revision;
              applied = true;
            } catch (error) {
              if (!(error instanceof WikiConflict)) throw error;
            }
          }
        }
        if (applied) {
          // Automatic always draws one in every block of 200 ops its verdicts apply as a background
          // spot check for maintenance to settle (merged with Automatic mode; never shown in Review).
          spotCheck = isSpotCheckDraw(
            spaceId,
            await tx.wikiChangesetOp.count({ where: { ownerId, appliedByMode: { not: null }, changeset: { spaceId } } }),
            WIKI_REVIEW_RULES.automaticSpotCheckEvery,
          );
          status = 'applied';
          decision = spotCheck ? 'pending' : 'auto_applied';
        } else {
          status = 'conflict';
          decision = 'conflict';
        }
      } else {
        // Unsupported or a duplicate: the op is rejected as a new claim, and an add's lineage with it —
        // a counter-example the next similar[] shows with its reason.
        if (op.op === 'add' && op.resultEntryId) {
          await this.applyOp(tx, ownerId, spaceId, {
            op: 'reject', entryId: op.resultEntryId, draft: null, changes: null, payload, sources: [], tainted: op.tainted,
          }, author);
        }
        decision = 'rejected';
        if (duplicated === null) {
          status = 'rejected';
          decisionReason = 'not_true';
        } else {
          status = 'reinforced';
          decisionReason = 'duplicate';
          // What it cited is kept, on the entry it duplicates — unless the owner reviews every reinforce,
          // or a session that read the web cited it.
          reinforced = effect.reinforce && settings.autoAcceptReinforce !== false;
          if (reinforced) {
            const lineage = op.op === 'add' && op.resultEntryId
              ? await tx.wikiEntryRevision.findFirst({ where: { entryId: op.resultEntryId, ownerId, revision: 1 }, select: { id: true } })
              : null;
            const sources = lineage
              ? await this.sourcesOfRevision(tx, ownerId, lineage.id)
              : await this.sourcesOfOp(tx, ownerId, op.changeset.sessionId, payload, op.id);
            await this.applyOp(tx, ownerId, spaceId, {
              op: 'reinforce', entryId: duplicated, draft: null, changes: null, payload, sources, tainted: op.tainted,
            }, author);
          }
        }
      }
    }
    const now = new Date();
    const recorded = await tx.wikiChangesetOp.updateMany({
      where: { id: op.id, ownerId, decision: 'verifying' },
      data: {
        decision,
        decisionReason,
        decidedAt: decision === 'pending' ? null : now,
        appliedByMode: status === 'applied' ? 'automatic' : null,
        spotCheck,
        resultRevision,
        verificationVerdict: verdict.verdict,
        verificationReason: reason,
        verificationModel: model,
        verifiedAt: now,
        verificationDuplicateOf: duplicateOf,
        verificationEvidence: evidence,
      },
    });
    if (recorded.count !== 1) {
      throw new VerdictRefusal(409, 'another verdict for this op landed at the same moment: read the list again');
    }
    await this.settleChangeset(tx, ownerId, op.changesetId);
    // Scope the unsupported window strictly to origin='maintenance' add/amend ops (isolating agent
    // negative-op rejections and other origins). Only a verdict the verifier could read its way to counts:
    // an unsupported verdict about unreadable sources rejected nothing.
    const inExtractionWindow = op.changeset.origin === 'maintenance' && (op.op === 'add' || op.op === 'amend');
    const trip = inExtractionWindow && counted
      ? await this.tripIfUnsupported(tx, ownerId, spaceId, op.changesetId, status === 'rejected', now)
      : null;
    return {
      outcome: {
        opId: op.id,
        status,
        verdict: verdict.verdict,
        entryId: status === 'reinforced' ? duplicated : (op.resultEntryId ?? op.entryId),
        ...(status === 'applied' ? { trust: trust!, spotCheck } : {}),
        ...(reinforced !== undefined ? { reinforced } : {}),
      },
      trip,
      wrote: true,
    };
  }

  /**
   * Pause Automatic maintenance extraction for a timed cooldown when maintenance add/amend verification
   * exceeds the unsupported threshold (contract `reviewModes.verification.fallback`), and auto-probe
   * recovery on the next clean maintenance batch once the cooldown elapses — staying in Automatic
   * throughout so verification and challenge triage remain active.
   *
   * Scoped strictly to `origin = 'maintenance'` `add`/`amend` ops so agent negative-op rejections and
   * non-maintenance origins never trip the guardrail. The cooldown write is a compare-and-set on the
   * space's settings in SQL: of two verdicts racing over the line, only the one that enters cooldown
   * returns a trip and notifies the owner once after commit.
   */
  private async tripIfUnsupported(
    tx: Tx,
    ownerId: string,
    spaceId: string,
    changesetId: string,
    wasRejected: boolean,
    now: Date = new Date(),
  ): Promise<VerificationTrip | null> {
    const space = await tx.wikiSpace.findFirst({ where: { id: spaceId, ownerId }, select: { title: true, settings: true } });
    if (!space) return null;
    const settings = wikiSpaceSettings(space.settings);
    if (settings.reviewMode !== 'automatic') return null;

    const cooldownUntil = settings.extractionCooldownUntil ? new Date(settings.extractionCooldownUntil) : null;
    const cooldownActive = cooldownUntil !== null && !Number.isNaN(cooldownUntil.getTime()) && now < cooldownUntil;
    const probing = cooldownUntil !== null && !Number.isNaN(cooldownUntil.getTime()) && now >= cooldownUntil;
    if (cooldownActive) return null;

    const enterCooldown = async (unsupported: number, window: number): Promise<VerificationTrip | null> => {
      const nextUntil = new Date(now.getTime() + WIKI_REVIEW_RULES.extractionCooldownHours * 3_600_000).toISOString();
      const change = JSON.stringify({
        extractionCooldownUntil: nextUntil,
        extractionCooldownStartedAt: now.toISOString(),
      } satisfies Partial<WikiSpaceSettings>);
      const switched = await tx.$executeRaw`
        UPDATE "wiki_space"
           SET "settings" = "settings" || ${change}::jsonb, "updated_at" = now()
         WHERE "id" = ${spaceId}::uuid
           AND "owner_id" = ${ownerId}::uuid
           AND "settings"->>'reviewMode' = 'automatic'
           AND (
             "settings"->>'extractionCooldownUntil' IS NULL
             OR ("settings"->>'extractionCooldownUntil')::timestamptz <= ${now}
           )`;
      return switched === 1 ? { spaceId, title: space.title, unsupported, window, cooldownUntil: nextUntil } : null;
    };

    if (probing) {
      // Auto-probe recovery: once every maintenance add/amend op in this probe batch is verified,
      // clear cooldown on a clean batch (<= maxUnsupportedPercent) or re-enter cooldown otherwise.
      const remaining = await tx.wikiChangesetOp.count({
        where: { ownerId, changesetId, op: { in: ['add', 'amend'] }, decision: 'verifying' },
      });
      if (remaining === 0) {
        const batch = await tx.wikiChangesetOp.findMany({
          where: {
            ownerId,
            changesetId,
            op: { in: ['add', 'amend'] },
            verificationVerdict: { not: null },
            OR: [{ verificationEvidence: null }, { verificationEvidence: { in: ['readable', 'second_hand'] } }],
          },
          select: { verificationVerdict: true },
        });
        const batchUnsupported = batch.filter((row) => row.verificationVerdict === 'unsupported').length;
        if (batch.length > 0 && batchUnsupported * 100 > batch.length * WIKI_REVIEW_RULES.verificationMaxUnsupportedPercent) {
          return enterCooldown(batchUnsupported, batch.length);
        }
        if (batch.length > 0) {
          const clear = JSON.stringify({
            extractionCooldownUntil: null,
            extractionCooldownClearedAt: now.toISOString(),
          } satisfies Partial<WikiSpaceSettings>);
          await tx.$executeRaw`
            UPDATE "wiki_space"
               SET "settings" = "settings" || ${clear}::jsonb, "updated_at" = now()
             WHERE "id" = ${spaceId}::uuid
               AND "owner_id" = ${ownerId}::uuid
               AND "settings"->>'reviewMode' = 'automatic'
               AND "settings"->>'extractionCooldownUntil' IS NOT NULL
               AND ("settings"->>'extractionCooldownUntil')::timestamptz <= ${now}`;
        }
        return null;
      }
    }

    if (!wasRejected) return null;

    const floorMs = Math.max(
      0,
      settings.reviewModeChangedAt ? new Date(settings.reviewModeChangedAt).getTime() || 0 : 0,
      settings.extractionCooldownStartedAt ? new Date(settings.extractionCooldownStartedAt).getTime() || 0 : 0,
      settings.extractionCooldownClearedAt ? new Date(settings.extractionCooldownClearedAt).getTime() || 0 : 0,
      probing && cooldownUntil ? cooldownUntil.getTime() : 0,
    );
    const since = new Date(floorMs);
    const window = WIKI_REVIEW_RULES.verificationWindow;
    // Scoped strictly to origin='maintenance' add/amend ops; unreadable verdicts stay out of the window.
    const latest = await tx.wikiChangesetOp.findMany({
      where: {
        ownerId,
        op: { in: ['add', 'amend'] },
        verificationVerdict: { not: null },
        verifiedAt: { gte: since },
        changeset: { spaceId, origin: 'maintenance' },
        OR: [{ verificationEvidence: null }, { verificationEvidence: { in: ['readable', 'second_hand'] } }],
      },
      orderBy: [{ verifiedAt: 'desc' }, { id: 'desc' }],
      take: window,
      select: { verificationVerdict: true },
    });
    const unsupported = latest.filter((row) => row.verificationVerdict === 'unsupported').length;
    if (unsupported * 100 <= window * WIKI_REVIEW_RULES.verificationMaxUnsupportedPercent) return null;
    return enterCooldown(unsupported, window);
  }

  /**
   * Save one finding and advance the run's triage cursor in the same transaction (contract `reviewModes.challenge.triage.apply`).
   * A question pauses the investigation: it is kept on the challenge with where the investigation stood, and the challenge is
   * the owner's until they answer. A verdict is applied to the challenged entry whoever wrote or confirmed it, keeping its
   * trust, as maintenance's own revision: a keep repairs a stale file reference or closes the challenge, an amend writes the
   * exact new text, a retire retires it. What it holds is checked for facts alone: the entry has not changed since, an amend
   * is valid for its kind, a principle's wording changes only after the owner was asked, and the run has room (the breaker,
   * `opsPerChangeset`, a revert of the run) — without room the finding waits for the next run (`deferred`).
   */
  async applyChallengeResearch(
    ownerId: string,
    spaceId: string,
    jobId: string,
    result: WikiChallengeResearch,
    checkpoint: { generation: string; carry: Record<string, unknown> },
  ): Promise<boolean> {
    let asked = false;
    const saved = await withTransactionRetry(this.prisma, async (tx) => {
      asked = false;
      const pending = await tx.wikiJob.findFirst({ where: {
        id: jobId, ownerId, spaceId, kind: 'maintain',
        report: { path: ['carry', 'triage'], array_contains: [result.challengeId] },
      }, select: { id: true } });
      if (!pending || !await writeWikiJobCarry(tx, { id: jobId, ...checkpoint })) return false;

      const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: spaceId, ownerId } });
      if (wikiSpaceSettings(space.settings).reviewMode !== 'automatic') return true;
      const key = `challenge-triage:${jobId}`;
      const changeset = await tx.wikiChangeset.findFirst({
        where: { ownerId, spaceId, idempotencyKey: key },
        select: { id: true, ops: { orderBy: { seq: 'desc' }, take: 1, select: { seq: true } } },
      });
      const seq = (changeset?.ops[0]?.seq ?? -1) + 1;
      let changesetId = changeset?.id;
      const challenge = await tx.wikiChangesetOp.findFirst({ where: {
        id: result.challengeId, ownerId, op: 'challenge', decision: 'pending', changeset: { spaceId },
      } });
      if (!challenge?.entryId) return true;
      const entry = await this.ownEntry(tx, ownerId, spaceId, challenge.entryId);
      if (entry.currentRevision !== result.revision || entry.status !== 'active'
        || JSON.stringify(entry.anchors) !== result.anchorFingerprint) return true;
      const { anchorFingerprint: _fingerprint, failed, question, investigation, changes: proposed, ...metadata } = result;
      const { research: _research, researchFailure, question: earlier, investigation: stopped, ...base } = challenge.payload as Prisma.JsonObject;
      // An answered question and the investigation it stopped stay until the challenge is settled: a later run continues from them.
      const kept = { ...(earlier ? { question: earlier } : {}), ...(stopped ? { investigation: stopped } : {}) };
      // A verdict settles past a question nobody answered (a retake's): it no longer waits for the owner.
      const settledKept = earlier && !(earlier as { reply?: unknown }).reply ? {} : kept;
      const where = { id: challenge.id, ownerId, decision: 'pending' as const };
      const { method, revision, state, ref } = result;
      /** No answer to take: kept as that, for the next run to investigate again, and what an earlier run researched is not left standing. */
      const unanswered = async (why: string) => {
        const last = researchFailure as { method?: number; revision?: number; state?: string; count?: number } | undefined;
        const again = last?.method === method && last.revision === revision && last.state === state;
        await tx.wikiChangesetOp.updateMany({ where, data: { payload: { ...base, ...kept,
          researchFailure: { method, revision, state, ref, jobId, count: (again ? last.count ?? 0 : 0) + 1, why } } } });
        return true;
      };
      if (failed) return unanswered(result.rationale);
      if (question && investigation) {
        const stored: WikiChallengeQuestion = {
          id: sha256(`${challenge.id}:${jobId}:${question.text}`).slice(0, 24), ...question, revision: entry.currentRevision, askedAt: new Date().toISOString(),
        };
        const research = { ...metadata, jobId, asked: true };
        await tx.wikiChangesetOp.updateMany({ where, data: { payload: {
          ...base, question: stored, investigation, research,
        } as unknown as Prisma.InputJsonObject } });
        asked = true;
        return true;
      }

      const verdict = result.verdict!;
      const kind = entry.kind as WikiKind;
      const anchors = storedAnchors(entry.anchors);
      // A keep or an amend repairs a file reference that went stale: each missing anchor to where its lines went, or dropped.
      const next = rebaselinedAnchors(anchors.some((anchor) => anchor.check?.state === 'missing') ? repairedAnchors(anchors, result) ?? [] : anchors);
      const anchorsChanged = next.changed || JSON.stringify(anchorsWithoutChecks(next.anchors)) !== JSON.stringify(anchorsWithoutChecks(anchors));
      const changes: WikiEntryChanges = {};
      if (verdict === 'amend' && proposed) {
        if (proposed.title) changes.title = proposed.title;
        if (proposed.summary) changes.summary = proposed.summary;
        if (proposed.fields) changes.fields = { ...(entry.fields as Record<string, unknown>), ...proposed.fields } as unknown as WikiEntryChanges['fields'];
      }
      if (verdict !== 'retire' && anchorsChanged) changes.anchors = next.anchors;
      const wording = changes.title !== undefined || changes.summary !== undefined || changes.fields !== undefined || verdict === 'retire';
      const amend = verdict !== 'retire' && Object.keys(changes).length > 0;
      // Facts, not judgment: a principle's wording changes only once its owner was asked, and an amend is one its kind takes.
      // Research holds itself to the same, so this refuses only what reached here some other way.
      if (wording && kind === 'principle' && result.answered !== true) return unanswered('A principle\'s wording changes only after its owner was asked.');
      if (amend && ((wording && !KIND_SPECS[kind].amendable) || validateWikiEntryChanges({
        ...(changes.title !== undefined ? { title: changes.title } : {}),
        ...(changes.summary !== undefined ? { summary: changes.summary } : {}),
        ...(changes.fields !== undefined ? { fields: changes.fields } : {}),
        ...(changes.anchors !== undefined ? { anchors: anchorsWithoutChecks(changes.anchors) } : {}),
      }, kind, 'changes').length)) return unanswered(`The new text is not one a ${kind} takes.`);
      const run = await wikiMaintenanceRunChanges(tx, ownerId, spaceId, { jobId, sessionId: null });
      const active = await tx.wikiEntry.count({ where: { ownerId, spaceId, status: 'active' } }) - run.activeDelta;
      const limit = active < WIKI_REVIEW_RULES.breakerMinActiveEntries ? Infinity
        : Math.floor(active * WIKI_REVIEW_RULES.breakerMaxChangedPercent / 100);
      const changed = new Set(run.changed);
      const reverted = changesetId && await tx.wikiChangeset.findFirst({
        where: { ownerId, idempotencyKey: `revert:${changesetId}` }, select: { id: true },
      });
      // No room left in this run: the next one takes the challenge up again.
      const deferred = (amend || verdict === 'retire')
        && (Boolean(reverted) || seq >= WIKI_LIMITS.opsPerChangeset || (!changed.has(entry.id) && changed.size >= limit));
      const research = { ...metadata, ...(proposed ? { changes: proposed } : {}), jobId, ...(deferred ? { deferred } : {}) };
      // A keep that changes nothing closes the challenge, as the owner's Re-confirm does.
      const close = verdict === 'keep' && !amend;
      const wrote = await tx.wikiChangesetOp.updateMany({
        where,
        data: { payload: { ...base, ...settledKept, research } as unknown as Prisma.InputJsonObject,
          ...(close ? { decision: 'accepted', decidedAt: new Date(), answeredBy: 'research' } : {}) },
      });
      if (!wrote.count) return true;
      if (close) {
        await this.recomputeFlags(tx, ownerId, entry.id);
        await this.settleChangeset(tx, ownerId, challenge.changesetId);
        return true;
      }
      if (deferred) return true;
      if (!changesetId) {
        const row = await tx.wikiChangeset.create({ data: { ownerId, spaceId, jobId, origin: 'maintenance',
          rationale: 'Resolve challenges against the maintenance repository snapshot.', status: 'settled', decidedAt: new Date(),
          idempotencyKey: key, requestSha256: sha256(key) } });
        changesetId = row.id;
      } else {
        // A concurrent revert writing this row makes the serializable transaction retry.
        await tx.wikiChangeset.update({ where: { id: changesetId }, data: { status: 'settled' } });
      }
      // Maintenance's own revision: the entry keeps the trust it had, and what it said before is kept on the op for the run's record and its undo.
      const principal: WikiPrincipal = { ownerId, origin: 'maintenance', authorKind: 'system', sessionId: null, userId: null, jobId };
      const op = amend ? 'amend' : 'retire';
      await this.recordOp(tx, principal, spaceId, changesetId, seq, {
        seq, op, entryId: entry.id, baseRevision: entry.currentRevision, applied: true, verifying: false,
        spotCheck: false, waitsForOwner: false, byMode: { mode: 'automatic', trust: null },
        draft: null, changes, similar: [], tainted: false, answersChallenge: challenge.id,
        sources: await this.liveSourcesOf(tx, ownerId, entry),
        payload: { op, entryId: entry.id, baseRevision: entry.currentRevision, answersChallenge: challenge.id, reason: result.rationale,
          before: { title: entry.title, summary: entry.summary, fields: entry.fields, anchors: anchorsWithoutChecks(entry.anchors) },
          trust: entry.trust, ...(amend ? { changes } : {}) },
      }, false);
      return true;
    }, loggedRetry(this.logger, 'wiki.applyChallengeResearch', { transaction: { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 } }));
    if (asked) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return saved;
  }

  /**
   * Settle one spot check of an Automatic space by maintenance's own research, and advance the run's spot-check selection in
   * the same transaction (contract `reviewModes.spotChecks.settled`). Never the owner's answer: the card is answered by
   * research (`answered_by`), which the spot checks' reject rate does not count, so nothing here trips the mode.
   *
   * - KEEP: the op stands as any op its verdict applied does (`auto_applied`); the entry keeps its trust — only the owner
   *   confirms — and stays in its own run's Revert run, and in its Reject from the entry.
   * - AMEND: maintenance's own revision with the exact new text, in the run's `spot-check-triage:<job id>` changeset; the card
   *   is `auto_applied` too, its op having stood until this revision.
   * - RETIRE: what the op applied is undone, as the owner's Reject would undo it, but as maintenance's own op in that
   *   changeset — an add's entry retired, an amend's entry put back to the revision the amend replaced, unreviewed — and the
   *   card is `rejected`. The run's record lists the op, and Undo takes it back.
   *
   * An entry that changed after the op applied, or left active, is not answered for it: `conflict`, as the owner's answer
   * would be. An investigation with no answer leaves the card pending, kept as `spotCheckResearchFailure` for the next run.
   * Amend and retire share the run's circuit breaker and `opsPerChangeset`; without room the card waits for the next run.
   * Answers what it did, or null when the job's lease was lost.
   */
  async applySpotCheckResearch(
    ownerId: string,
    spaceId: string,
    jobId: string,
    result: WikiSpotCheckResearch,
    checkpoint: { generation: string; carry: Record<string, unknown> },
  ): Promise<'kept' | 'amended' | 'retired' | 'unsettled' | 'deferred' | 'conflict' | 'skipped' | null> {
    let changedAny = false;
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      changedAny = false;
      const pending = await tx.wikiJob.findFirst({ where: {
        id: jobId, ownerId, spaceId, kind: 'maintain',
        report: { path: ['carry', 'spotChecks'], array_contains: [result.spotCheckId] },
      }, select: { id: true } });
      if (!pending || !await writeWikiJobCarry(tx, { id: jobId, ...checkpoint })) return null;
      const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: spaceId, ownerId } });
      // Tiered's spot checks are the owner's sample: only an Automatic space's are maintenance's.
      if (wikiSpaceSettings(space.settings).reviewMode !== 'automatic') return 'skipped' as const;
      const card = await tx.wikiChangesetOp.findFirst({ where: {
        id: result.spotCheckId, ownerId, spotCheck: true, decision: 'pending', op: { in: ['add', 'amend'] }, changeset: { spaceId },
      } });
      if (!card) return 'skipped' as const;
      const where = { id: card.id, ownerId, decision: 'pending' as const };
      const now = new Date();
      const entryId = card.op === 'add' ? card.resultEntryId ?? card.entryId : card.entryId;
      const entry = entryId ? await this.ownEntryById(tx, ownerId, entryId) : null;
      if (!entry || entry.status !== 'active' || entry.currentRevision !== card.resultRevision) {
        await tx.wikiChangesetOp.updateMany({ where, data: { decision: 'conflict', decidedAt: now, answeredBy: 'research' } });
        await this.settleChangeset(tx, ownerId, card.changesetId);
        return 'conflict' as const;
      }
      // Research about another revision or other anchors than the entry holds now answers nothing: the next run asks again.
      if (entry.currentRevision !== result.revision || JSON.stringify(entry.anchors) !== result.anchorFingerprint) return 'skipped' as const;
      const { anchorFingerprint: _fingerprint, failed, changes: proposed, ...metadata } = result;
      const { spotCheckResearch: _research, spotCheckResearchFailure, ...base } = (card.payload ?? {}) as Prisma.JsonObject;
      const { method, revision, state, ref } = result;
      const unanswered = async (why: string) => {
        const last = spotCheckResearchFailure as { method?: number; revision?: number; state?: string; count?: number } | undefined;
        const again = last?.method === method && last.revision === revision && last.state === state;
        await tx.wikiChangesetOp.updateMany({ where, data: { payload: { ...base,
          spotCheckResearchFailure: { method, revision, state, ref, jobId, count: (again ? last.count ?? 0 : 0) + 1, why } } } });
        return 'unsettled' as const;
      };
      if (failed || !result.verdict) return unanswered(result.rationale);
      const verdict = result.verdict;
      const kind = entry.kind as WikiKind;
      const changes: WikiEntryChanges = {};
      if (verdict === 'amend' && proposed) {
        if (proposed.title) changes.title = proposed.title;
        if (proposed.summary) changes.summary = proposed.summary;
        if (proposed.fields) changes.fields = { ...(entry.fields as Record<string, unknown>), ...proposed.fields } as unknown as WikiEntryChanges['fields'];
      }
      const amend = verdict === 'amend' && Object.keys(changes).length > 0;
      if (amend && (!KIND_SPECS[kind].amendable || validateWikiEntryChanges(changes, kind, 'changes').length)) {
        return unanswered(`The new text is not one a ${kind} takes.`);
      }
      const research = { ...metadata, ...(proposed ? { changes: proposed } : {}), jobId };
      // A keep — or an amend that changes nothing, which is a keep — lets the op stand: the card is settled, the entry untouched.
      if (!amend && verdict !== 'retire') {
        await tx.wikiChangesetOp.updateMany({ where, data: { decision: 'auto_applied', decidedAt: now, answeredBy: 'research',
          payload: { ...base, spotCheckResearch: research } as unknown as Prisma.InputJsonObject } });
        await this.settleChangeset(tx, ownerId, card.changesetId);
        changedAny = true;
        return 'kept' as const;
      }
      const key = `spot-check-triage:${jobId}`;
      const changeset = await tx.wikiChangeset.findFirst({
        where: { ownerId, spaceId, idempotencyKey: key },
        select: { id: true, ops: { orderBy: { seq: 'desc' }, take: 1, select: { seq: true } } },
      });
      const seq = (changeset?.ops[0]?.seq ?? -1) + 1;
      const run = await wikiMaintenanceRunChanges(tx, ownerId, spaceId, { jobId, sessionId: null });
      const active = await tx.wikiEntry.count({ where: { ownerId, spaceId, status: 'active' } }) - run.activeDelta;
      const limit = active < WIKI_REVIEW_RULES.breakerMinActiveEntries ? Infinity
        : Math.floor(active * WIKI_REVIEW_RULES.breakerMaxChangedPercent / 100);
      const reverted = changeset && await tx.wikiChangeset.findFirst({
        where: { ownerId, idempotencyKey: `revert:${changeset.id}` }, select: { id: true },
      });
      // No room left in this run: the card stays pending, with what was found, and the next run takes it up again.
      if (reverted || seq >= WIKI_LIMITS.opsPerChangeset || (!run.changed.includes(entry.id) && run.changed.length >= limit)) {
        await tx.wikiChangesetOp.updateMany({ where, data: { payload: { ...base,
          spotCheckResearch: { ...research, deferred: true } } as unknown as Prisma.InputJsonObject } });
        return 'deferred' as const;
      }
      // An amend's spot check undone: the revision the amend replaced put back, with what it rested on, unreviewed.
      const restore = verdict === 'retire' && card.op === 'amend' && card.baseRevision !== null
        ? await tx.wikiEntryRevision.findFirst({
          where: { entryId: entry.id, ownerId, revision: card.baseRevision },
          select: { id: true, title: true, summary: true, fields: true, topics: true, aliases: true, anchors: true },
        })
        : null;
      if (verdict === 'retire' && card.op === 'amend' && !restore) return unanswered('The revision the amend replaced is not on record.');
      // The card first, so the retire below does not withdraw it with the entry's other waiting ops.
      await tx.wikiChangesetOp.updateMany({ where, data: {
        decision: verdict === 'retire' ? 'rejected' : 'auto_applied', decidedAt: now, answeredBy: 'research',
        ...(verdict === 'retire' ? { decisionReason: 'not_true' } : {}),
        payload: { ...base, spotCheckResearch: research } as unknown as Prisma.InputJsonObject,
      } });
      await this.settleChangeset(tx, ownerId, card.changesetId);
      let changesetId = changeset?.id;
      if (!changesetId) {
        const row = await tx.wikiChangeset.create({ data: { ownerId, spaceId, jobId, origin: 'maintenance',
          rationale: 'Settle the spot checks of what the review mode applied, against the maintenance repository snapshot.',
          status: 'settled', decidedAt: now, idempotencyKey: key, requestSha256: sha256(key) } });
        changesetId = row.id;
      } else {
        // A concurrent revert writing this row makes the serializable transaction retry.
        await tx.wikiChangeset.update({ where: { id: changesetId }, data: { status: 'settled' } });
      }
      const principal: WikiPrincipal = { ownerId, origin: 'maintenance', authorKind: 'system', sessionId: null, userId: null, jobId };
      const before = { title: entry.title, summary: entry.summary, fields: entry.fields, anchors: anchorsWithoutChecks(entry.anchors) };
      const op = amend || restore ? 'amend' : 'retire';
      const written: WikiEntryChanges = restore
        ? { title: restore.title, summary: restore.summary, fields: restore.fields, topics: restore.topics, aliases: restore.aliases,
          anchors: restore.anchors } as unknown as WikiEntryChanges
        : changes;
      const restorations: Restorations | null = restore
        ? new Map([[entry.id, { sources: await this.sourcesOfRevision(tx, ownerId, restore.id), trust: 'unreviewed' as WikiTrust }]])
        : null;
      await this.recordOp(tx, principal, spaceId, changesetId, seq, {
        seq, op, entryId: entry.id, baseRevision: entry.currentRevision, applied: true, verifying: false,
        spotCheck: false, waitsForOwner: false, byMode: { mode: 'automatic', trust: null },
        draft: null, changes: op === 'amend' ? written : null, similar: [], tainted: false, answersChallenge: null,
        sources: await this.liveSourcesOf(tx, ownerId, entry),
        payload: { op, entryId: entry.id, baseRevision: entry.currentRevision, settlesSpotCheck: card.id, reason: result.rationale,
          before, trust: entry.trust, ...(op === 'amend' ? { changes: written } : {}), ...(restore ? { restores: card.baseRevision } : {}) },
      }, false, restorations);
      changedAny = true;
      return verdict === 'retire' ? 'retired' as const : 'amended' as const;
    }, loggedRetry(this.logger, 'wiki.applySpotCheckResearch', { transaction: { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 } }));
    if (changedAny) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return outcome;
  }

  /**
   * Commit one bounded proactive staleness sweep batch atomically (contract `maintenance.job.stalenessSweep`).
   * Strictly enforces Machine-Tier floors (never touches principles, confirmed/owner entries, or owner-revised
   * entries) and the 10% run circuit breaker. Automated retires and amends are recorded on a maintenance
   * changeset with `appliedByMode = 'automatic'` so Revert run undoes them cleanly; `keep` advances
   * `anchorCheckedRef` to the verified snapshot sha so the entry is not re-swept until modified again.
   */
  async applyStalenessResearch(
    ownerId: string,
    spaceId: string,
    jobId: string,
    research: WikiStalenessResearch[],
  ): Promise<{ checked: number; kept: number; amended: number; retired: number; unsettled: number }> {
    const counts = { checked: research.length, kept: 0, amended: 0, retired: 0, unsettled: 0 };
    if (!research.length) return counts;
    let changedAny = false;
    await withTransactionRetry(this.prisma, async (tx) => {
      counts.kept = 0;
      counts.amended = 0;
      counts.retired = 0;
      counts.unsettled = 0;
      changedAny = false;
      const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: spaceId, ownerId } });
      if (wikiSpaceSettings(space.settings).reviewMode !== 'automatic') return;
      const key = `staleness-sweep:${jobId}`;
      if (await tx.wikiChangeset.findFirst({ where: { ownerId, idempotencyKey: key } })) return;
      const run = await wikiMaintenanceRunChanges(tx, ownerId, spaceId, { jobId, sessionId: null });
      const active = await tx.wikiEntry.count({ where: { ownerId, spaceId, status: 'active' } }) - run.activeDelta;
      const limit = active < WIKI_REVIEW_RULES.breakerMinActiveEntries ? Infinity
        : Math.floor(active * WIKI_REVIEW_RULES.breakerMaxChangedPercent / 100);
      const changed = new Set(run.changed);
      const principal: WikiPrincipal = { ownerId, origin: 'maintenance', authorKind: 'system', sessionId: null, userId: null, jobId };
      const now = new Date();
      const nowIso = now.toISOString();
      const refreshVerifiedAnchors = (raw: unknown, ref: string): Prisma.InputJsonValue =>
        storedAnchors(raw).map((anchor) => {
          if ((anchor.type === 'path' || anchor.type === 'symbol') && anchor.check?.state === 'verified') {
            return { ...anchor, check: { ...anchor.check, ref, at: nowIso } };
          }
          return anchor;
        }) as unknown as Prisma.InputJsonValue;
      let changesetId: string | undefined;
      let seq = 0;
      for (const result of research) {
        const entry = await tx.wikiEntry.findFirst({
          where: { id: result.entryId, ownerId, spaceId, status: 'active' },
        });
        if (!entry || entry.currentRevision !== result.revision || entry.challenged
          || JSON.stringify(entry.anchors) !== result.anchorFingerprint) continue;
        const trust = await this.reviewTarget(tx, ownerId, entry);
        const machine = wikiMachineTier(trust);
        if (!machine) continue;
        if (result.failed || !result.verdict) {
          counts.unsettled += 1;
          continue;
        }
        if (result.verdict === 'keep') {
          await tx.wikiEntry.updateMany({
            where: { id: entry.id, ownerId, status: 'active', currentRevision: entry.currentRevision },
            data: {
              anchors: refreshVerifiedAnchors(entry.anchors, result.ref),
              anchorCheckedRef: result.ref,
              anchorCheckedAt: now,
            },
          });
          counts.kept += 1;
          changedAny = true;
          continue;
        }
        if (seq >= WIKI_LIMITS.opsPerChangeset) continue;
        const proposed = result.changes ?? {};
        const amended: WikiEntryChanges = {
          ...(proposed.title ? { title: proposed.title } : {}),
          ...(proposed.summary ? { summary: proposed.summary } : {}),
          ...(proposed.fields ? { fields: { ...(entry.fields as Record<string, unknown>), ...proposed.fields } as unknown as WikiEntryChanges['fields'] } : {}),
        };
        if (result.verdict === 'amend' && (!KIND_SPECS[entry.kind as WikiKind].amendable || Object.keys(amended).length === 0
          || validateWikiEntryChanges(amended, entry.kind as WikiKind, 'changes').length)) {
          counts.unsettled += 1;
          continue;
        }
        if (!changed.has(entry.id) && changed.size >= limit) continue;
        if (!changesetId) {
          const row = await tx.wikiChangeset.create({
            data: {
              ownerId,
              spaceId,
              jobId,
              origin: 'maintenance',
              rationale: 'Verify Machine-Tier entries whose anchored files changed on origin/main.',
              status: 'settled',
              decidedAt: now,
              idempotencyKey: key,
              requestSha256: sha256(key),
            },
          });
          changesetId = row.id;
        }
        const op = result.verdict;
        const changes: WikiEntryChanges | null = op === 'amend' ? amended : null;
        await this.recordOp(tx, principal, spaceId, changesetId, seq, {
          seq,
          op,
          entryId: entry.id,
          baseRevision: entry.currentRevision,
          applied: true,
          verifying: false,
          spotCheck: false,
          waitsForOwner: false,
          byMode: { mode: 'automatic', trust: null },
          draft: null,
          changes,
          similar: [],
          tainted: false,
          answersChallenge: null,
          sources: await this.liveSourcesOf(tx, ownerId, entry),
          payload: {
            op,
            entryId: entry.id,
            baseRevision: entry.currentRevision,
            reason: result.rationale,
            before: { title: entry.title, summary: entry.summary, fields: entry.fields },
            ...(op === 'amend' ? { changes } : {}),
          },
        }, false);
        if (op === 'amend') {
          await tx.wikiEntry.updateMany({
            where: { id: entry.id, ownerId, status: 'active' },
            data: {
              anchors: refreshVerifiedAnchors(entry.anchors, result.ref),
              anchorCheckedRef: result.ref,
              anchorCheckedAt: now,
            },
          });
          counts.amended += 1;
        } else {
          counts.retired += 1;
        }
        changed.add(entry.id);
        seq += 1;
        changedAny = true;
      }
    }, loggedRetry(this.logger, 'wiki.applyStalenessResearch', { transaction: { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 60000 } }));
    if (changedAny) this.realtime?.publishWikiChanged(ownerId, spaceId);
    return counts;
  }

  /** Record the operator's topic-only amends inside the restructure transaction. */
  async refileEntriesForRestructure(
    tx: Tx,
    space: { id: string; ownerId: string; settings: unknown },
    entries: ReadonlyArray<{ id: string; currentRevision: number; trust: string; topics: string[] }>,
    rationale: string,
  ): Promise<void> {
    if (entries.length === 0) return;
    const { ownerId } = space;
    const principal: WikiPrincipal = { origin: 'owner', ownerId, userId: ownerId, sessionId: null, authorKind: 'system' };
    const literals = await this.envLiterals(tx, ownerId);
    const safeRationale = redactSecrets(rationale, { literals }).text;
    for (let at = 0; at < entries.length; at += WIKI_LIMITS.opsPerChangeset) {
      const batch = entries.slice(at, at + WIKI_LIMITS.opsPerChangeset);
      const restorations = new Map<string, { sources: ResolvedSource[]; trust: WikiTrust; topicsOnly: true }>();
      const ops = [];
      for (const entry of batch) {
        restorations.set(entry.id, { sources: await this.liveSourcesOf(tx, ownerId, entry), trust: entry.trust as WikiTrust, topicsOnly: true });
        ops.push({ op: 'amend', entryId: entry.id, baseRevision: entry.currentRevision, changes: { topics: entry.topics } });
      }
      const result = await this.recordChangeset(tx, principal, space, ops, { ops, rationale: safeRationale }, null, literals, restorations);
      for (const op of result.ops as WikiOpOutcome[]) {
        if (op.status === 'refused') throw new WikiRefusalError(op.reasons[0]);
        if (op.status !== 'applied') throw new Error('An entry moved during wiki restructure. Retry the apply.');
      }
    }
  }

  // ── The close of a history backfill (contract `maintenance.job.server.backfill.downgrade`) ──────

  /**
   * What is left of the old note entries once a history backfill has read their sessions again (design §5): a live `auto`
   * entry with a live note source on its current revision and no first-hand source there, by the rule a note's op is verified
   * under ({@link hasFirstHandSource}), goes down to `unreviewed`. No revision: what it says has not changed.
   *
   * ASKED, IT ONLY REPORTS. It writes only with `apply`, and then needs why. A run through the same entries again finds nothing
   * more to write: what it wrote is `auto` no longer, and the rest it leaves alone have a first-hand source.
   *
   * IN BATCHES, each in a transaction of its own with its one `activity` row: since it writes no revision, that row is the
   * only trail of which entries it moved, and why. An entry is judged before its transaction, and written only if it is still
   * live, `auto` and at that revision. A source a duplicate adds in between moves none of those: that entry goes down all the
   * same, which errs on the side this exists for, and its owner can confirm it. No model is asked and no repository is read.
   */
  async downgradeNoteEntries(
    ownerId: string,
    spaceId: string,
    options: { apply?: boolean; reason?: string; batchSize?: number } = {},
  ): Promise<WikiNoteDowngradeReport> {
    const apply = options.apply === true;
    const reason = (options.reason ?? '').trim();
    if (apply && reason === '') return refuse('WIKI_SCHEMA', 'a reason is required to write: why these entries go down to unreviewed');
    const size = options.batchSize ?? WIKI_BACKFILL.downgradeBatch;
    const literals = await this.envLiterals(this.prisma, ownerId);
    const reader = this.prisma as unknown as Tx;
    const report: WikiNoteDowngradeReport = { spaceId, apply, examined: 0, firstHand: 0, noFirstHand: 0, downgraded: 0, moved: 0, batches: 0, byKind: {}, entryIds: [] };
    let after: string | null = null;
    for (;;) {
      const page: Array<{ id: string; kind: string; revision: number }> = await this.prisma.$queryRaw`
        SELECT e."id" AS "id", e."kind" AS "kind", e."current_revision" AS "revision"
          FROM "wiki_entry" e
         WHERE e."owner_id" = ${ownerId}::uuid AND e."space_id" = ${spaceId}::uuid AND e."status" = 'active' AND e."trust" = 'auto'
           AND (${after}::uuid IS NULL OR e."id" > ${after}::uuid)
           AND EXISTS (SELECT 1 FROM "wiki_entry_revision" r JOIN "wiki_source" s ON s."revision_id" = r."id"
                        WHERE r."entry_id" = e."id" AND r."revision" = e."current_revision" AND s."kind" = 'note' AND s."state" = 'live')
         ORDER BY e."id"
         LIMIT ${size}::int`;
      if (page.length === 0) break;
      report.batches += 1;
      report.examined += page.length;
      const due: typeof page = [];
      for (const entry of page) {
        if (await this.hasFirstHandSource(reader, ownerId, entry, literals)) report.firstHand += 1;
        else due.push(entry);
      }
      report.noFirstHand += due.length;
      for (const { id, kind } of due) {
        report.byKind[kind] = (report.byKind[kind] ?? 0) + 1;
        report.entryIds.push(id);
      }
      if (apply && due.length > 0) {
        const written = await withTransactionRetry(
          this.prisma,
          async (tx) => {
            const moved: string[] = [];
            for (const { id, revision } of due) {
              const done = await this.applyOp(tx, ownerId, spaceId, {
                op: 'downgrade', entryId: id, draft: null, changes: null, payload: { revision }, sources: [], tainted: false,
              }, { authorKind: 'system', authorUserId: null, authorSessionId: null, changesetOpId: null });
              if (done.revision !== null) moved.push(id);
            }
            if (moved.length > 0) {
              await tx.activity.create({
                data: { actorId: null, type: WIKI_BACKFILL.downgradeActivity, payload: { userId: ownerId, spaceId, reason, entryIds: moved }, credentialKind: null },
              });
            }
            return moved.length;
          },
          loggedRetry(this.logger, 'wiki.downgradeNoteEntries', { transaction: CHANGESET_TRANSACTION }),
        );
        report.downgraded += written;
        report.moved += due.length - written;
      }
      after = page[page.length - 1]!.id;
    }
    return report;
  }

  /**
   * Whether what an entry's current revision cites is first-hand, by the very function a note's op is held to at its verdict
   * (`promptedEvidenceOf`): a source the verifier could read, of a first-hand class (`wikiEvidenceClass`), and, if it is what
   * happened, not repeating the note. Each read as a verifier reads it, a turn cited as the calling session's own by the turn
   * its locator names.
   */
  private async hasFirstHandSource(reader: Tx, ownerId: string, entry: { id: string; revision: number }, literals: readonly string[]): Promise<boolean> {
    const cited = await reader.wikiSource.findMany({
      where: { ownerId, state: 'live', revision: { entryId: entry.id, revision: entry.revision } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { kind: true, ref: true, locator: true },
    });
    const as: WikiPrincipal = { origin: 'maintenance', ownerId, userId: null, sessionId: null };
    const read: Array<{ text: string | null; evidenceClass: WikiEvidenceClass | null }> = [];
    const notes: string[] = [];
    for (const source of cited) {
      const turnId = source.kind === 'turn' ? (source.locator as { turnId?: unknown } | null)?.turnId : undefined;
      const found = await this.sourceText(reader, as, { kind: source.kind as WikiSourceKind, ref: typeof turnId === 'string' ? turnId : source.ref });
      read.push({ text: verifierText(found?.text ?? null, literals).text, evidenceClass: found?.evidenceClass ?? null });
      if (source.kind === 'note' && found?.text) notes.push(memoryWriteWords({ content: found.text }));
    }
    return promptedEvidenceOf(read, redactSecrets(notes.join('\n'), { literals }).text) === 'readable';
  }

  // ── Anchor re-verification: what a maintenance run found (contract `anchorRules.verify`) ───────

  /**
   * Record what a maintenance run's anchor check found on origin/main — the runner's `anchors` repository
   * operation, which the server's maintain job asked for — and what it means for each entry (contract
   * `anchorRules.verify.report`).
   *
   * THE CALLER IS THE SERVER'S MAINTENANCE RUN OF THE SPACE (`maintenance.job.server`): its wiki job, and
   * nothing else calls this.
   *
   * EACH ENTRY ON ITS OWN, IN A TRANSACTION OF ITS OWN, as a verdict is: what one entry's check
   * recorded stands whatever the next one meets. An entry that moved since the list handed it out — a
   * later revision, no longer live, an anchor no longer where the list put it — is `stale`, nothing of
   * it is written, and the next run reads it again.
   *
   * WHAT A CHECK WRITES, all through `applyOp`: each anchor's last check, the entry's anchor state, and
   * the ref and time of the check. An entry that comes out `changed` or `missing` is out of the push
   * at once, and — unless a challenge of it is already open — a system challenge is filed in the same
   * transaction, through `recordChangeset` like any other write: origin maintenance and no session, so
   * it counts against no session's quota. A Tiered pitfall the check leaves verified may become Auto.
   *
   * EACH ENTRY'S TRANSACTION HAS A CHANGESET'S BUDGET (`CHANGESET_TRANSACTION`), not Prisma's 5 s. It is a
   * dozen statements and commits in tens of milliseconds, but on a loaded database one statement of it can
   * take seconds by itself: on 2026-10-16 (run 6e62f826, 16:37:35) and 2026-10-17 (run 34cadf93, 02:38:31) a
   * statement of one entry's transaction ran past the default, the `wikiEntry.findFirst` after it found the
   * transaction expired (5000 ms; 6674 and 6002 ms passed), and the canary's run failed whole at its anchors
   * step. No lock wait was logged either time. A check that breaks an anchor files a changeset of one op in
   * it, and the worst lock wait four days of log_lock_waits recorded was 12.1 s (docker-compose.yml): 15 s
   * holds both. What still runs past it is a P2028, which the server's run takes as the platform's and tries
   * again (`maintenance.job.server.failureKinds`).
   */
  async recordAnchorChecks(
    caller: { ownerId: string; jobId: string },
    spaceId: string,
    report: unknown,
  ): Promise<WikiAnchorReportResult> {
    const space = await this.requireSpace(caller.ownerId, spaceId);
    const shape = anchorReportShape(report);
    if ('errors' in shape) return refuse('WIKI_SCHEMA', 'the report does not have the shape this contract gives it', shape.errors);
    const literals = await this.envLiterals(this.prisma, caller.ownerId);
    const at = new Date().toISOString();
    const outcomes: WikiAnchorOutcome[] = [];
    let wrote = false;
    for (const [index, raw] of shape.entries.entries()) {
      const named = typeof (raw as { entryId?: unknown } | null)?.entryId === 'string' ? String((raw as { entryId: string }).entryId) : '';
      const item = anchorReportEntry(raw, index);
      if ('errors' in item) {
        const message = item.errors.map((error) => `${error.path} ${error.message}`).join('; ');
        outcomes.push({ entryId: named, status: 'refused', httpStatus: 400, code: 'WIKI_SCHEMA', message });
        continue;
      }
      try {
        const outcome = await withTransactionRetry(
          this.prisma,
          (tx) => this.applyAnchorCheck(tx, caller, space, shape.ref, at, item, literals, shape.source),
          loggedRetry(this.logger, 'wiki.recordAnchorChecks', { transaction: CHANGESET_TRANSACTION }),
        );
        outcomes.push(outcome);
        if (outcome.status === 'recorded') wrote = true;
      } catch (error) {
        if (!(error instanceof WikiRefusalError)) throw error;
        outcomes.push({ entryId: item.entryId, status: 'refused', httpStatus: WIKI_HTTP_STATUS[error.refusal.code], code: error.refusal.code, message: error.refusal.message });
      }
    }
    // After the commits, and outside them, for `submitChangeset`'s reason.
    if (wrote) this.realtime?.publishWikiChanged(caller.ownerId, space.id);
    return { spaceId: space.id, ref: shape.ref, outcomes };
  }

  /** One entry's report, inside its own transaction: see {@link recordAnchorChecks}. */
  private async applyAnchorCheck(
    tx: Tx,
    caller: { ownerId: string; jobId: string },
    space: { id: string; settings: unknown },
    ref: string,
    at: string,
    item: AnchorReportEntry,
    literals: readonly string[],
    source: WikiRepoSnapshotSource = 'git',
  ): Promise<WikiAnchorOutcome> {
    const ownerId = caller.ownerId;
    const entry = await tx.wikiEntry.findFirst({ where: { id: item.entryId, ownerId, spaceId: space.id }, select: ENTRY_SELECT });
    if (!entry) {
      return { entryId: item.entryId, status: 'refused', httpStatus: 404, message: 'no such entry in this space: report the entries the anchors list gave' };
    }
    const stale = (message: string): WikiAnchorOutcome => ({ entryId: entry.id, status: 'stale', message });
    if (entry.status !== 'active') return stale(`the entry is ${entry.status} now, and only a live entry is re-verified`);
    if (entry.currentRevision !== item.revision) {
      return stale(`the entry is at revision ${entry.currentRevision} now, not ${item.revision}: read the anchors list again`);
    }
    const anchors = storedAnchors(entry.anchors);
    const moved = item.checks.find((check) => anchors[check.index]?.type !== check.type);
    if (moved) return stale(`the entry has no ${moved.type} anchor at ${moved.index}: read the anchors list again`);
    // A check carrying an identity (the path, the symbol, the commit it says it checked) is written
    // only on the anchor that identity names — whatever the index alone would say. A check naming
    // another anchor is a report against a list that has moved: nothing of the entry is written,
    // the run is told, and it fails the job rather than record a verdict on the wrong anchor
    // (contract `anchorRules.verify.identity`).
    const alien = item.checks.find((check) => !anchorIdentityMatches(anchors[check.index], check));
    if (alien) {
      const held = anchors[alien.index]!;
      const named = alien.type === 'commit'
        ? `commit ${String(alien.sha ?? '')}`
        : alien.type === 'symbol'
          ? `symbol ${String(alien.symbol ?? '')} in ${String(alien.path ?? '')}`
          : `path ${String(alien.path ?? '')}`;
      return stale(`the check at ${alien.index} names ${named}, and the entry holds ${held.type} there: read the anchors list again`);
    }
    const checked = anchorsChecked(anchors, item.checks, ref, at, source);
    const state = entryAnchorState(checked);
    const auto = state === 'verified' && (await this.tieredPitfallQualifies(tx, ownerId, entry));
    const written = await this.applyOp(tx, ownerId, space.id, {
      op: 'anchor_check',
      entryId: entry.id,
      draft: null,
      changes: null,
      payload: { anchors: checked, anchorState: state, ref, at, revision: item.revision },
      sources: [],
      tainted: entry.tainted,
      ...(auto ? { trustAfter: 'auto' as const } : {}),
    }, { authorKind: 'system', authorUserId: null, authorSessionId: null, changesetOpId: null });
    if (written.revision === null) return stale('the entry moved while its check was being recorded: read the anchors list again');
    let challengeOpId: string | null = null;
    if (state === 'changed' || state === 'missing') {
      // One open challenge is enough: while one waits for the owner, the entry is out of the push and
      // in Review already, and a second card would only say it twice.
      const open = await tx.wikiChangesetOp.count({ where: { ownerId, entryId: entry.id, op: 'challenge', decision: 'pending' } });
      if (open === 0) {
        const system: WikiPrincipal = { origin: 'maintenance', ownerId, userId: null, sessionId: null, authorKind: 'system' };
        // The first check of an entry learned with no code to read, finding none of its code anchors: another
        // repository's knowledge, said as such (`anchorRules.deferred`).
        const reason = deferredAnchorsAllMissing(anchors, checked) ? WIKI_DEFERRED_NONE_EXIST : anchorChallengeReason(checked, ref, source);
        const ops = [{ op: 'challenge', entryId: entry.id, reason }];
        // Whose run checked it: the challenge names the server's wiki job (P8).
        const who = `the server's maintenance run (job ${uuidToBase62(caller.jobId)})`;
        const where = source === 'folder' ? `the folder at tree ${ref.slice(0, 12)}` : `origin/main at ${ref.slice(0, 12)}`;
        const rationale = `Anchor re-verification on ${where}, reported by ${who}: `
          + "this entry's anchors no longer hold as recorded.";
        const recorded = await this.recordChangeset(tx, system, space, ops, { ops, rationale }, null, literals);
        const outcome = (recorded.ops as WikiOpOutcome[])[0];
        if (outcome?.status === 'refused') throw new WikiRefusalError(outcome.reasons[0]);
        if (outcome?.status === 'applied') challengeOpId = outcome.opId;
      }
    }
    const after = (await this.ownEntryById(tx, ownerId, entry.id))!;
    return {
      entryId: entry.id,
      status: 'recorded',
      anchorState: after.anchorState as WikiAnchorState,
      trust: after.trust as WikiTrust,
      challenged: after.challenged,
      challengeOpId,
    };
  }

  /**
   * Would Tiered make this pitfall Auto, now that its anchors verified (contract
   * `anchorRules.verify.tiered`)? Only a live, untainted pitfall the space's Tiered mode applied as
   * Unreviewed — its current revision is the one a tiered op wrote, so nothing a person or a revert
   * put back since — in a space that is still Tiered: the classification that op was given
   * (`tieredBasisOf`), read again from its own sources with the anchor state the check found.
   */
  private async tieredPitfallQualifies(tx: Tx, ownerId: string, entry: EntryRow): Promise<boolean> {
    if (entry.kind !== 'pitfall' || entry.trust !== 'unreviewed' || entry.status !== 'active' || entry.tainted) return false;
    const space = await tx.wikiSpace.findFirst({ where: { id: entry.spaceId, ownerId }, select: { settings: true } });
    if (!space || wikiSpaceSettings(space.settings).reviewMode !== 'tiered') return false;
    const op = await tx.wikiChangesetOp.findFirst({
      where: {
        ownerId,
        resultEntryId: entry.id,
        resultRevision: entry.currentRevision,
        appliedByMode: 'tiered',
        decision: { in: ['auto_applied', 'pending'] },
      },
      select: { id: true, payload: true, changeset: { select: { sessionId: true } } },
    });
    if (!op) return false;
    let sources: ResolvedSource[];
    try {
      sources = await this.sourcesOfOp(tx, ownerId, op.changeset.sessionId, (op.payload ?? {}) as Record<string, unknown>, op.id);
    } catch (error) {
      // A source that no longer resolves supports nothing: the entry stays as it is.
      if (error instanceof WikiRefusalError) return false;
      throw error;
    }
    return tieredBasisOf('pitfall', { anchorState: 'verified' }, undefined, sources) !== null;
  }

  /**
   * Send back to their verification the ops a verdict should not have decided, and the tainted ops an
   * Automatic space verifies now (contract `reviewModes.verification.reopen`). The owner's door and
   * the import's own call; never a session's.
   *
   * TWO KINDS OF OP, EACH IN A TRANSACTION OF ITS OWN:
   *  - an add or an amend an unsupported verdict rejected while none of its sources could be read —
   *    by the evidence mark recorded with the verdict, or, for a verdict recorded before the server
   *    kept one, by the reader of that time, which handed a verifier no event's text but a user's or an
   *    assistant's. It waits for its verification again with the earlier verdict kept in its
   *    `verification_history`, and an add's lineage is proposed again, so the next similar[] no
   *    longer offers it as a claim found not true;
   *  - in a space that is automatic now, a tainted add or amend that waits for the owner and that
   *    Automatic would verify today (`wikiReviewEffect`): it waits for its verification instead, and
   *    leaves the review queue. An amend of what the owner wrote or confirmed keeps waiting for them.
   *
   * WHOSE: the owner reaches every op of the space; the import, the ops of its own changesets
   * (`proposerScope`), which are the ones its verifier lists. Nothing a clock does: it runs when it is
   * called, and a second call finds nothing left to move.
   */
  async reopenVerifications(
    principal: WikiPrincipal,
    spaceId: string,
    actingSessionId: string | null = null,
  ): Promise<WikiReopenResult> {
    if (actingSessionId || (principal.origin !== 'owner' && principal.origin !== 'import')) {
      return refuse(
        'WIKI_OWNER_CHANNEL_ONLY',
        'sending ops back to their verification is the account owner\'s, or the import\'s own, through a channel '
          + 'with no acting session: report which ops should be verified again, and let a person reopen them.',
      );
    }
    const ownerId = principal.ownerId;
    const space = await this.requireSpace(ownerId, spaceId);
    const scope = principal.origin === 'owner' ? {} : proposerScope(principal);
    const literals = await this.envLiterals(this.prisma, ownerId);
    const reader = this.prisma as unknown as Tx;
    const result: WikiReopenResult = { spaceId: space.id, mode: space.settings.reviewMode, reopened: [], toVerification: [], skipped: [] };
    // The sessions whose ops this call leaves waiting: each is queued a verification by the server, since a
    // session that ended long ago verifies nothing itself (jobs.make).
    const waiting = new Set<string>();
    const move = async (step: (tx: Tx) => Promise<string | null>): Promise<string | null> => {
      try {
        return await withTransactionRetry(this.prisma, step, loggedRetry(this.logger, 'wiki.reopenVerifications'));
      } catch (error) {
        if (error instanceof ConflictException) return 'it changed while this ran';
        throw error;
      }
    };

    for (let after: string | null = null; ;) {
      const page: Array<{ id: string; payload: Prisma.JsonValue; verificationEvidence: string | null; changeset: { sessionId: string | null } }> =
        await this.prisma.wikiChangesetOp.findMany({
          where: {
            ownerId,
            op: { in: ['add', 'amend'] },
            decision: 'rejected',
            decisionReason: 'not_true',
            verificationVerdict: 'unsupported',
            // Only for want of text: `second_hand` read what it rejected, as `readable` did, and stands.
            OR: [{ verificationEvidence: null }, { verificationEvidence: 'unreadable' }],
            ...(after ? { id: { gt: after } } : {}),
            changeset: { spaceId: space.id, ...scope },
          },
          orderBy: { id: 'asc' },
          take: 100,
          select: { id: true, payload: true, verificationEvidence: true, changeset: { select: { sessionId: true } } },
        });
      if (page.length === 0) break;
      after = page[page.length - 1].id;
      for (const row of page) {
        const unreadable = row.verificationEvidence === 'unreadable'
          || (await this.verifierSources(reader, ownerId, row.changeset.sessionId, (row.payload ?? {}) as Record<string, unknown>, literals))
            .evidenceBeforeRevision4 === 'unreadable';
        if (!unreadable) continue;
        const skipped = await move((tx) => this.reopenRejectedOp(tx, ownerId, space.id, row.id));
        if (skipped === null) {
          result.reopened.push(row.id);
          if (row.changeset.sessionId) waiting.add(row.changeset.sessionId);
        } else result.skipped.push({ opId: row.id, reason: skipped });
      }
    }

    if (space.settings.reviewMode === 'automatic') {
      const moved = await this.verifyWaitingOps(ownerId, space.id, scope, move);
      result.toVerification.push(...moved.toVerification);
      result.skipped.push(...moved.skipped);
      for (const sessionId of moved.sessions) waiting.add(sessionId);
    }

    if (result.reopened.length > 0 || result.toVerification.length > 0) this.realtime?.publishWikiChanged(ownerId, space.id);
    await this.queueVerificationsFor(ownerId, space.id, waiting);
    const now = await this.requireSpace(ownerId, space.id);
    return { ...result, mode: now.settings.reviewMode };
  }

  /**
   * What an automatic space's ops still wait for the owner for that Automatic would verify today — proposed before the
   * space turned automatic, or before the owner let it change their own entries (`floors.ownerVouchedWaits`, 2026-12-21)
   * — sent to their verification, which the space's maintenance run adopts. Its maintain job calls this before it
   * verifies (`maintenance.job.run.steps verify`); nothing is moved in a space that is not automatic.
   */
  async verifyWaitingOpsForMaintenance(ownerId: string, spaceId: string): Promise<number> {
    const space = await this.requireSpace(ownerId, spaceId);
    if (space.settings.reviewMode !== 'automatic') return 0;
    const moved = await this.verifyWaitingOps(ownerId, space.id, {}, async (step) => {
      try {
        return await withTransactionRetry(this.prisma, step, loggedRetry(this.logger, 'wiki.verifyWaitingOps'));
      } catch (error) {
        if (error instanceof ConflictException) return 'it changed while this ran';
        throw error;
      }
    });
    if (moved.toVerification.length > 0) this.realtime?.publishWikiChanged(ownerId, space.id);
    return moved.toVerification.length;
  }

  /** {@link verifyWaitingOp} over every op of the space that waits for the owner and is not a spot check or the owner's own. */
  private async verifyWaitingOps(
    ownerId: string,
    spaceId: string,
    scope: Prisma.WikiChangesetWhereInput,
    move: (step: (tx: Tx) => Promise<string | null>) => Promise<string | null>,
  ): Promise<{ toVerification: string[]; skipped: Array<{ opId: string; reason: string }>; sessions: Set<string> }> {
    const out = { toVerification: [] as string[], skipped: [] as Array<{ opId: string; reason: string }>, sessions: new Set<string>() };
    for (let after: string | null = null; ;) {
      const page: Array<{ id: string; changeset: { sessionId: string | null } }> = await this.prisma.wikiChangesetOp.findMany({
        where: {
          ownerId,
          op: { in: ['add', 'amend', 'retire', 'supersede'] },
          decision: 'pending',
          spotCheck: false,
          ...(after ? { id: { gt: after } } : {}),
          changeset: { spaceId, origin: { not: 'owner' }, ...scope },
        },
        orderBy: { id: 'asc' },
        take: 100,
        select: { id: true, changeset: { select: { sessionId: true } } },
      });
      if (page.length === 0) break;
      after = page[page.length - 1].id;
      for (const row of page) {
        const skipped = await move((tx) => this.verifyWaitingOp(tx, ownerId, spaceId, row.id));
        if (skipped === null) {
          out.toVerification.push(row.id);
          if (row.changeset.sessionId) out.sessions.add(row.changeset.sessionId);
        } else out.skipped.push({ opId: row.id, reason: skipped });
      }
    }
    return out;
  }

  /**
   * One rejected op back to `verifying` (`reviewModes.verification.reopen`): an add's lineage proposed
   * again through `applyOp`, the op's verdict moved into its history by one UPDATE predicated on the
   * rejection still standing, and its changeset open again — a verifying op keeps it pending, with the
   * expiry every pending changeset carries (which a verifying op itself never reaches).
   */
  private async reopenRejectedOp(tx: Tx, ownerId: string, spaceId: string, opId: string): Promise<string | null> {
    const standing = { id: opId, ownerId, decision: 'rejected', decisionReason: 'not_true', verificationVerdict: 'unsupported' };
    const op = await tx.wikiChangesetOp.findFirst({
      where: standing,
      select: {
        id: true,
        op: true,
        changesetId: true,
        resultEntryId: true,
        decision: true,
        decisionReason: true,
        decidedAt: true,
        verificationVerdict: true,
        verificationReason: true,
        verificationModel: true,
        verifiedAt: true,
        verificationDuplicateOf: true,
        verificationHistory: true,
      },
    });
    if (!op) return 'it is no longer rejected as unsupported';
    if (op.op === 'add' && op.resultEntryId) {
      await this.applyOp(tx, ownerId, spaceId, {
        op: 'reopen', entryId: op.resultEntryId, draft: null, changes: null, payload: {}, sources: [], tainted: false,
      }, { authorKind: 'system', authorUserId: null, authorSessionId: null, changesetOpId: op.id });
    }
    const now = new Date();
    const earlier: WikiOpVerificationHistory = {
      verdict: op.verificationVerdict as WikiVerificationVerdict,
      reason: op.verificationReason ?? '',
      model: op.verificationModel ?? '',
      at: (op.verifiedAt ?? now).toISOString(),
      duplicateOf: op.verificationDuplicateOf,
      // What made it reopenable: none of its sources could be read when this verdict was given.
      evidence: 'unreadable',
      decision: op.decision as WikiOpVerificationHistory['decision'],
      decisionReason: op.decisionReason as WikiRejectReason | null,
      decidedAt: op.decidedAt?.toISOString() ?? null,
      reopenedAt: now.toISOString(),
    };
    const history = [...(Array.isArray(op.verificationHistory) ? op.verificationHistory : []), earlier];
    const moved = await tx.wikiChangesetOp.updateMany({
      where: standing,
      data: {
        decision: 'verifying',
        decisionReason: null,
        decisionNote: null,
        decidedAt: null,
        appliedByMode: null,
        spotCheck: false,
        verificationVerdict: null,
        verificationReason: null,
        verificationModel: null,
        verifiedAt: null,
        verificationDuplicateOf: null,
        verificationEvidence: null,
        verificationHistory: history as unknown as Prisma.InputJsonValue,
      },
    });
    // Read and written in one transaction: a miss here is a concurrent write, and everything this
    // attempt changed goes back with it.
    if (moved.count !== 1) throw new ConflictException('the op changed while it was being reopened');
    await tx.wikiChangeset.updateMany({
      where: { id: op.changesetId, ownerId, status: 'settled' },
      data: { status: 'pending', decidedAt: null, expiresAt: new Date(now.getTime() + WIKI_LIMITS.pendingExpiryDays * 86_400_000) },
    });
    return null;
  }

  /**
   * One op that waits for the owner in an automatic space, sent to its verification instead when
   * Automatic would take it today (`wikiReviewEffect`, `floors.taintedWaits`, `floors.ownerVouchedWaits`);
   * the reason it stays, otherwise.
   */
  private async verifyWaitingOp(tx: Tx, ownerId: string, spaceId: string, opId: string): Promise<string | null> {
    const waiting = { id: opId, ownerId, decision: 'pending', spotCheck: false };
    const op = await tx.wikiChangesetOp.findFirst({
      where: waiting,
      select: { id: true, op: true, entryId: true, tainted: true, changeset: { select: { origin: true } } },
    });
    if (!op) return 'it no longer waits for the owner';
    const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: spaceId, ownerId }, select: { settings: true } });
    const settings = wikiSpaceSettings(space.settings);
    const target = op.op !== 'add' && op.entryId ? await this.ownEntryById(tx, ownerId, op.entryId) : null;
    const decided = wikiReviewEffect({
      mode: settings.reviewMode,
      origin: op.changeset.origin as WikiChangesetOrigin,
      op: op.op as WikiOp,
      tainted: op.tainted,
      autoAcceptReinforce: settings.autoAcceptReinforce !== false,
      target: target ? await this.reviewTarget(tx, ownerId, target) : null,
      basis: null,
    });
    if (decided.effect !== 'verifying') {
      return settings.reviewMode !== 'automatic'
        ? `the space is ${settings.reviewMode} now, where it waits for the owner`
        : 'it is tainted and changes what the owner wrote or confirmed, or an entry no longer live: it waits for the owner';
    }
    const moved = await tx.wikiChangesetOp.updateMany({ where: { ...waiting, tainted: op.tainted }, data: { decision: 'verifying' } });
    return moved.count === 1 ? null : 'it changed while this ran';
  }

  /**
   * The owner's answer to the question an investigation stopped at (contract `reviewModes.challenge.question`): one of its
   * answers picked (`answer`, its place), their own words (`note`), or both. It is kept on the question as what the agent is
   * told — not carried out as an action: the challenge stays pending and maintenance's again, and the run the answer makes
   * continues the investigation from where it stopped. An answer to a question that no longer waits is refused.
   */
  private async answerQuestion(tx: Tx, ownerId: string, opId: string, decision: WikiDecisionInput): Promise<void> {
    const row = await tx.wikiChangesetOp.findFirst({
      where: { id: opId, ownerId, op: 'challenge', decision: 'pending' },
      select: { payload: true, entry: { select: { currentRevision: true } } },
    });
    const payload = (row?.payload ?? {}) as Prisma.JsonObject;
    const question = payload.question as unknown as WikiChallengeQuestion | undefined;
    if (!row?.entry || !question || !wikiQuestionOpen(row.payload, row.entry.currentRevision)) {
      throw new ConflictException('this challenge has no question waiting for an answer');
    }
    if (decision.question !== undefined && decision.question !== question.id) {
      throw new ConflictException('the question was asked again since: answer the one it asks now');
    }
    const typed = decision.note?.trim() ?? '';
    const picked = decision.answer ?? null;
    if (picked !== null && (!Number.isInteger(picked) || picked < 0 || picked >= question.answers.length)) {
      refuse('WIKI_SCHEMA', `answer is the place of one of the question's ${question.answers.length} answers, from 0`);
    }
    if (picked === null && typed === '') {
      refuse('WIKI_SCHEMA', 'an answer picks one of the question\'s answers (answer) or says one in the owner\'s own words (note)');
    }
    const reply = { text: typed !== '' ? typed : question.answers[picked!]!.label, picked, at: new Date().toISOString() };
    await tx.wikiChangesetOp.updateMany({
      where: { id: opId, ownerId, decision: 'pending' },
      data: { payload: { ...payload, question: { ...question, reply } } as unknown as Prisma.InputJsonObject },
    });
  }

  /** One op's answer: what the owner decided, and what it applied. True for a rejected spot check. */
  private async applyDecision(
    tx: Tx,
    ownerId: string,
    userId: string,
    changeset: ChangesetRow,
    decision: WikiDecisionInput,
    literals: readonly string[],
    /**
     * The owner's press of a chat's card (`applyChatOps`, contract `reviewModes.chat`): accepted or edited as Review's
     * are, but a kind only the owner writes — a principle — is the owner's own write, trust `owner`.
     */
    chat = false,
  ): Promise<boolean> {
    const op = changeset.ops.find((row) => row.id === decision.opId);
    if (!op) throw new NotFoundException('no such op in this changeset');
    if (op.decision !== 'pending') {
      // Not a WIKI_ code: the contract's closed set has none for it, and this is an answer about the
      // row's state rather than about the request's shape. A second press must not decide twice.
      throw new ConflictException('this op has already been decided');
    }
    if (decision.action === 'answer') {
      if (op.op !== 'challenge') return refuse('WIKI_SCHEMA', `answer answers the question maintenance asked about a challenge, and this op is a${op.op === 'add' || op.op === 'amend' ? 'n' : ''} ${op.op}`);
      await this.answerQuestion(tx, ownerId, op.id, decision);
      return false;
    }
    const answer = (WIKI_CHALLENGE_ANSWERS as readonly string[]).includes(decision.action)
      ? (decision.action as WikiChallengeAnswer)
      : null;
    if (answer && op.op !== 'challenge') {
      return refuse('WIKI_SCHEMA', `${answer} answers a challenge, and this op is a${op.op === 'add' || op.op === 'amend' ? 'n' : ''} ${op.op}: `
        + 'accept, edit or reject it');
    }
    // Taken here, not left to the row: one call may name the same op twice, and the snapshot it decides
    // from was read before the first decision wrote.
    op.decision = 'deciding';
    if (answer) return this.answerChallenge(tx, ownerId, userId, changeset, op, answer, decision, literals);
    if (op.spotCheck) return this.answerSpotCheck(tx, ownerId, userId, changeset, op, decision);
    const opName = op.op as WikiOp;
    // The lineage the decision is ABOUT. An add has no target of its own, and a supersede's `entry_id`
    // names the entry it replaces — in both cases the row the op created is `result_entry_id`, and it
    // is what a promotion makes live and what a rejection ends.
    const entryId = opName === 'add' || opName === 'supersede' ? (op.resultEntryId ?? op.entryId) : op.entryId;
    const ownerAuthor: WikiAuthor = {
      authorKind: 'owner',
      authorUserId: userId,
      authorSessionId: null,
      changesetOpId: op.id,
    };
    if (decision.action === 'reject') {
      const reason = decision.reason;
      if (!reason || !WIKI_REJECT_REASONS.includes(reason)) {
        return refuse('WIKI_SCHEMA', `reject names a reason: ${WIKI_REJECT_REASONS.join(', ')}`);
      }
      // Only a proposed lineage ends with its rejection: an add's entry, or a supersede's successor. A
      // rejected challenge, amend, retire or reinforce leaves the entry it names as it stands.
      if (entryId && (opName === 'add' || opName === 'supersede')) {
        // The row stays, as a counter-example the next similar[] shows with its reason (states.entry).
        await this.applyOp(tx, ownerId, changeset.spaceId, {
          op: 'reject',
          entryId,
          draft: null,
          changes: null,
          payload: op.payload as Record<string, unknown>,
          sources: [],
          tainted: op.tainted,
        }, ownerAuthor);
      }
      await this.writeOpDecision(tx, ownerId, op.id, {
        decision: 'rejected',
        decisionReason: reason,
        decisionNote: decision.note ?? null,
      });
      // A rejected challenge no longer holds the entry out of the push: the flags follow the decision.
      if (entryId) await this.recomputeFlags(tx, ownerId, entryId);
      return false;
    }
    const editing = decision.action === 'edit';
    // An edit arrives shaped as an amend's changes, whatever op it answers (`effectPolicy.decide.edit`):
    // each key given replaces that key of the proposal, and each key left out carries it over.
    const proposed = (op.payload ?? {}) as Record<string, unknown>;
    const edited = (editing ? decision.edited : null) as WikiEntryChanges | null;
    // A chat's press writes a kind only the owner writes as the owner's own (`reviewModes.chat`): a principle is `owner`.
    let ownersKind = false;
    if (chat) {
      const kind = opName === 'add' || opName === 'supersede'
        ? draftKind(proposed.entry)
        : op.entryId ? ((await this.ownEntryById(tx, ownerId, op.entryId))?.kind as WikiKind | undefined) ?? null : null;
      ownersKind = kind !== null && (KIND_SPECS[kind]?.ownerOnlyOps.includes(opName) ?? false);
    }
    const acceptedTrust: WikiTrust = ownersKind ? 'owner' : 'confirmed';
    if (editing) {
      const target = op.entryId ? await this.ownEntryById(tx, ownerId, op.entryId) : null;
      const kind = opName === 'add' || opName === 'supersede'
        ? draftKind(proposed.entry)
        : (target?.kind as WikiKind | undefined);
      if (!kind) return refuse('WIKI_SCHEMA', 'the edited op names no kind');
      if (opName === 'add' || opName === 'supersede') {
        const merged = mergeDraft((proposed.entry ?? {}) as Record<string, unknown>, edited ?? {});
        const errors = validateWikiEntryDraft(merged, 'entry');
        if (errors.length > 0) {
          return refuse('WIKI_SCHEMA', "the owner's edit does not have the shape this contract gives it", errors);
        }
        // The edit is written as a revision of its own before the lineage goes live, so what the owner
        // changed is a revision the owner authored (`trust.edited`) and revision 1 stays as proposed.
        await this.applyOp(tx, ownerId, changeset.spaceId, {
          op: 'amend',
          entryId,
          draft: null,
          changes: null,
          payload: merged,
          sources: await this.sourcesOfOp(tx, ownerId, changeset.sessionId, proposed, op.id),
          tainted: op.tainted,
        }, ownerAuthor);
        const promoted = await this.applyOp(tx, ownerId, changeset.spaceId, {
          op: 'promote',
          entryId,
          draft: null,
          changes: null,
          payload: proposed,
          sources: [],
          tainted: op.tainted,
          promotedTrust: acceptedTrust,
        }, ownerAuthor);
        await this.writeOpDecision(tx, ownerId, op.id, {
          decision: 'edited',
          decisionNote: decision.note ?? null,
          resultEntryId: promoted.entryId,
          resultRevision: promoted.revision,
        });
        if (entryId) await this.recomputeFlags(tx, ownerId, entryId);
        return false;
      }
      const errors = validateWikiEntryChanges(edited, kind, 'changes');
      if (errors.length > 0) {
        return refuse('WIKI_SCHEMA', "the owner's edit does not have the shape this contract gives it", errors);
      }
    }
    // Compare-and-set at the moment it applies: the entry may have moved while the op waited.
    let machineTarget = false;
    if ((opName === 'amend' || opName === 'supersede' || opName === 'retire') && op.entryId) {
      const target = await this.ownEntryById(tx, ownerId, op.entryId);
      if (!target) throw new NotFoundException('no such wiki entry');
      if (op.baseRevision !== target.currentRevision) {
        await this.writeOpDecision(tx, ownerId, op.id, { decision: 'conflict', decisionNote: null });
        return false;
      }
      machineTarget = target.status === 'active' && WIKI_MACHINE_TRUST.includes(target.trust as WikiTrust);
    }
    // An edit of an amend is the owner's changes laid over the proposal's, as an add's is over its
    // draft above: a key the owner left alone is the proposal's, not the entry's. And the proposal's
    // sources are still what the revision rests on — the owner rewrote the words, not the evidence.
    const payload = editing
      ? { ...((proposed.changes ?? {}) as Record<string, unknown>), ...(edited as Record<string, unknown>) }
      : proposed;
    const sources = await this.sourcesOfOp(tx, ownerId, changeset.sessionId, proposed, op.id);
    const draft = opName === 'add' || opName === 'supersede' ? preparedDraft((payload.entry ?? {}) as Record<string, unknown>) : null;
    const promote = opName === 'add' || opName === 'supersede';
    // The lineage's revision 1 is the one going live: what it was written without, it holds before it does.
    if (promote && entryId) await this.settledSources(tx, ownerId, entryId, sources);
    const written = await this.applyOp(tx, ownerId, changeset.spaceId, {
      // Accepting an add or a supersede is what makes its lineage live; everything else applies its own op.
      op: promote ? 'promote' : opName,
      entryId,
      draft,
      changes: (payload.changes ?? null) as WikiEntryChanges | null,
      payload,
      sources,
      tainted: op.tainted,
      promotedTrust: acceptedTrust,
      // An amend the owner accepted into an entry the machine wrote is theirs to vouch for now
      // (`trust.onApply.acceptedAddSupersedeOrAmend`); into any other entry, it keeps the trust it found —
      // but a principle a chat's press amended, which is the owner's own write.
      ...(opName === 'amend' && (machineTarget || ownersKind) ? { trustAfter: acceptedTrust } : {}),
    }, editing ? ownerAuthor : { ...ownerAuthor, authorKind: 'agent', authorUserId: null, authorSessionId: changeset.sessionId });
    await this.writeOpDecision(tx, ownerId, op.id, {
      decision: editing ? 'edited' : 'accepted',
      decisionNote: decision.note ?? null,
      resultEntryId: written.entryId,
      resultRevision: written.revision,
    });
    // After the decision is on the row, not before: a challenge is answered by the decision itself, so
    // the flags have to be recomputed against the world the decision just made.
    if (entryId) await this.recomputeFlags(tx, ownerId, entryId);
    return false;
  }

  /**
   * The owner's answer to a spot check (contract `reviewModes.spotChecks.answers`). The op's effect
   * already stands, so accepting confirms it, editing lays the owner's changes over it, and rejecting
   * undoes it — an add's entry rejected, an amend's entry put back to the revision it replaced. An
   * entry that changed after the op applied is not answered for it: `conflict`, as a proposal whose
   * base moved is. True when it recorded a rejection, which is what the reject rate counts.
   */
  private async answerSpotCheck(
    tx: Tx,
    ownerId: string,
    userId: string,
    changeset: ChangesetRow,
    op: ChangesetRow['ops'][number],
    decision: WikiDecisionInput,
  ): Promise<boolean> {
    if (decision.action === 'reject' && (!decision.reason || !WIKI_REJECT_REASONS.includes(decision.reason))) {
      return refuse('WIKI_SCHEMA', `reject names a reason: ${WIKI_REJECT_REASONS.join(', ')}`);
    }
    const entryId = op.resultEntryId ?? op.entryId;
    const entry = entryId ? await this.ownEntryById(tx, ownerId, entryId) : null;
    if (!entry || entry.status !== 'active' || entry.currentRevision !== op.resultRevision) {
      await this.writeOpDecision(tx, ownerId, op.id, { decision: 'conflict', decisionNote: null });
      return false;
    }
    const owner: WikiAuthor = {
      authorKind: 'owner',
      authorUserId: userId,
      authorSessionId: null,
      changesetOpId: op.id,
    };
    const proposed = (op.payload ?? {}) as Record<string, unknown>;
    const bare = { draft: null, changes: null, sources: [], tainted: op.tainted } as const;
    if (decision.action === 'accept') {
      await this.applyOp(tx, ownerId, changeset.spaceId, { ...bare, op: 'confirm', entryId: entry.id, payload: proposed }, owner);
      await this.writeOpDecision(tx, ownerId, op.id, { decision: 'accepted', decisionNote: decision.note ?? null });
      return false;
    }
    if (decision.action === 'edit') {
      // The owner's changes laid over what the op wrote: an add's whole draft, an amend's changes.
      const edited = (decision.edited ?? {}) as WikiEntryChanges;
      const payload = op.op === 'add'
        ? mergeDraft((proposed.entry ?? {}) as Record<string, unknown>, edited)
        : { ...((proposed.changes ?? {}) as Record<string, unknown>), ...(edited as Record<string, unknown>) };
      const errors = op.op === 'add'
        ? validateWikiEntryDraft(payload, 'entry')
        : validateWikiEntryChanges(payload, entry.kind as WikiKind, 'changes');
      if (errors.length > 0) {
        return refuse('WIKI_SCHEMA', "the owner's edit does not have the shape this contract gives it", errors);
      }
      const written = await this.applyOp(tx, ownerId, changeset.spaceId, {
        op: 'amend',
        entryId: entry.id,
        draft: null,
        changes: null,
        payload,
        sources: await this.sourcesOfOp(tx, ownerId, changeset.sessionId, proposed, op.id),
        tainted: op.tainted,
        trustAfter: 'confirmed',
      }, owner);
      await this.writeOpDecision(tx, ownerId, op.id, {
        decision: 'edited',
        decisionNote: decision.note ?? null,
        resultEntryId: written.entryId,
        resultRevision: written.revision,
      });
      return false;
    }
    if (op.op === 'add') {
      await this.applyOp(tx, ownerId, changeset.spaceId, { ...bare, op: 'reject', entryId: entry.id, payload: proposed }, owner);
    } else {
      await this.restoreRevision(tx, ownerId, changeset.spaceId, entry.id, op.baseRevision!, owner);
    }
    await this.writeOpDecision(tx, ownerId, op.id, {
      decision: 'rejected',
      decisionReason: decision.reason,
      decisionNote: decision.note ?? null,
    });
    return true;
  }

  /**
   * The owner's answer to a challenge (contract `anchorRules.verify.answers`): Re-confirm, Amend or
   * Retire the entry it names.
   *
   * - RE-CONFIRM keeps the entry as it stands on the ref its anchors were last checked on: a symbol
   *   whose region changed is held to the region that check found, an anchor it found missing is
   *   dropped — as a revision of the owner's when that changed anything — and an entry the machine
   *   wrote is confirmed. The op is `accepted`.
   * - AMEND lays the owner's changes over the entry as the owner's revision, confirmed like Re-confirm's;
   *   anchors the changes leave alone are re-baselined as Re-confirm would, because the owner has read
   *   the entry against the code as it was last checked. The op is `edited`.
   * - RETIRE is the owner's own retire, recorded through the one write path as any write of theirs is;
   *   the challenge goes with the entry, withdrawn as every op of an entry that left active is.
   *
   * A revision this writes rests on the sources the entry rests on: the owner answered for the words
   * and the anchors, not for the evidence. A challenge of an entry that is not live has nothing left
   * to answer for, and is recorded `conflict`.
   */
  private async answerChallenge(
    tx: Tx,
    ownerId: string,
    userId: string,
    changeset: ChangesetRow,
    op: ChangesetRow['ops'][number],
    answer: WikiChallengeAnswer,
    decision: WikiDecisionInput,
    literals: readonly string[],
  ): Promise<boolean> {
    const entry = op.entryId ? await this.ownEntryById(tx, ownerId, op.entryId) : null;
    if (!entry || entry.status !== 'active') {
      await this.writeOpDecision(tx, ownerId, op.id, { decision: 'conflict', decisionNote: null });
      return false;
    }
    if (answer === 'retire') {
      const challenge = (op.payload ?? {}) as { reason?: unknown };
      const reason = cutTo(
        decision.note?.trim() || `Retired in answer to a challenge: ${typeof challenge.reason === 'string' ? challenge.reason : ''}`,
        WIKI_LIMITS.fieldTextMaxChars,
      );
      const space = await tx.wikiSpace.findFirstOrThrow({ where: { id: changeset.spaceId, ownerId }, select: { id: true, settings: true } });
      const owner: WikiPrincipal = { origin: 'owner', ownerId, userId, sessionId: null };
      const ops = [{ op: 'retire', entryId: entry.id, baseRevision: entry.currentRevision, reason }];
      const rationale = `Retired in answer to the challenge in changeset ${uuidToBase62(changeset.id)}.`;
      const recorded = await this.recordChangeset(tx, owner, space, ops, { ops, rationale }, null, literals);
      const outcome = (recorded.ops as WikiOpOutcome[])[0];
      if (outcome?.status === 'refused') throw new WikiRefusalError(outcome.reasons[0]);
      // Applied, the retire has withdrawn this challenge with every other op still waiting on the entry.
      if (outcome?.status !== 'applied') await this.writeOpDecision(tx, ownerId, op.id, { decision: 'conflict', decisionNote: null });
      return false;
    }
    let changes: WikiEntryChanges = {};
    if (answer === 'amend') {
      const edited = decision.edited;
      if (edited === null || typeof edited !== 'object' || Array.isArray(edited) || Object.keys(edited).length === 0) {
        return refuse('WIKI_SCHEMA', "amend carries the owner's changes: any of title, summary, fields, topics, aliases and "
          + 'anchors — Re-confirm keeps the entry as it is', [{ path: 'edited', message: 'is required' }]);
      }
      const kind = entry.kind as WikiKind;
      if (!KIND_SPECS[kind]?.amendable) {
        return refuse('WIKI_SCHEMA', `a ${entry.kind} is only ever superseded, never rewritten: re-confirm it, retire it, or write its successor`);
      }
      const errors = validateWikiEntryChanges(edited, kind, 'edited');
      if (errors.length > 0) return refuse('WIKI_SCHEMA', "the owner's edit does not have the shape this contract gives it", errors);
      changes = { ...(edited as WikiEntryChanges) };
    }
    if (changes.anchors === undefined) {
      const rebaselined = rebaselinedAnchors(storedAnchors(entry.anchors));
      if (rebaselined.changed) changes.anchors = rebaselined.anchors as unknown as WikiAnchorInput[];
    }
    const owner: WikiAuthor = { authorKind: 'owner', authorUserId: userId, authorSessionId: null, changesetOpId: op.id };
    let revision: number | null = null;
    if (Object.keys(changes).length > 0) {
      try {
        const written = await this.applyOp(tx, ownerId, changeset.spaceId, {
          op: 'amend',
          entryId: entry.id,
          draft: null,
          changes: null,
          payload: { changes },
          sources: await this.liveSourcesOf(tx, ownerId, entry),
          tainted: false,
        }, owner);
        revision = written.revision;
      } catch (error) {
        if (!(error instanceof WikiConflict)) throw error;
        await this.writeOpDecision(tx, ownerId, op.id, { decision: 'conflict', decisionNote: null });
        return false;
      }
    }
    await this.writeOpDecision(tx, ownerId, op.id, {
      decision: answer === 'amend' ? 'edited' : 'accepted',
      decisionNote: decision.note ?? null,
      resultEntryId: entry.id,
      resultRevision: revision,
    });
    // After the decision is on the row: the challenge is answered by it, so the flag is read after it.
    await this.recomputeFlags(tx, ownerId, entry.id);
    return false;
  }

  /**
   * Put an earlier revision's content back as the entry's next revision, with the sources that
   * revision rested on, and leave the entry unreviewed (`trust.onApply.undoneByRevertOrSpotCheck`):
   * what the owner has just said about the change it undoes is reason enough to take the entry out
   * of the push until somebody looks at it again.
   */
  private async restoreRevision(
    tx: Tx,
    ownerId: string,
    spaceId: string,
    entryId: string,
    revision: number,
    author: WikiAuthor,
  ): Promise<{ entryId: string; revision: number | null }> {
    const before = await tx.wikiEntryRevision.findFirstOrThrow({
      where: { entryId, ownerId, revision },
      select: { id: true, title: true, summary: true, fields: true, topics: true, aliases: true, anchors: true },
    });
    const { id, ...content } = before;
    return this.applyOp(tx, ownerId, spaceId, {
      op: 'amend',
      entryId,
      draft: null,
      changes: null,
      payload: { changes: content },
      sources: await this.sourcesOfRevision(tx, ownerId, id),
      tainted: false,
      trustAfter: 'unreviewed',
    }, author);
  }

  /** The op's row, in the state its decision left it (contract `states.op`). */
  private async writeOpDecision(
    tx: Tx,
    ownerId: string,
    opId: string,
    data: {
      decision: string;
      decisionReason?: string | null;
      decisionNote: string | null;
      resultEntryId?: string | null;
      resultRevision?: number | null;
    },
  ): Promise<void> {
    await tx.wikiChangesetOp.updateMany({
      where: { id: opId, ownerId },
      data: {
        decision: data.decision,
        decisionReason: data.decisionReason ?? null,
        decisionNote: data.decisionNote,
        decidedAt: new Date(),
        ...(data.resultEntryId !== undefined ? { resultEntryId: data.resultEntryId } : {}),
        ...(data.resultRevision !== undefined ? { resultRevision: data.resultRevision } : {}),
      },
    });
  }

  /** A changeset is settled once none of its ops is still waiting — for the owner, or for its verdict. */
  private async settleChangeset(tx: Tx, ownerId: string, changesetId: string): Promise<void> {
    const waiting = await tx.wikiChangesetOp.count({ where: { changesetId, ownerId, decision: { in: ['pending', 'verifying'] } } });
    if (waiting > 0) return;
    await tx.wikiChangeset.updateMany({
      where: { id: changesetId, ownerId },
      data: { status: 'settled', decidedAt: new Date(), expiresAt: null },
    });
  }

  /**
   * Expire pending non-challenge ops whose parent changeset has reached `expires_at <= now`
   * (contract `states.op`: `pending -> expired`), rejecting any `proposed` lineage created by an
   * expired non-spot-check add/supersede and calling `settleChangeset` on each affected changeset.
   *
   * NEVER expires `op = 'challenge'`: clearing `challenged` on a clock would trigger an infinite
   * 14-day anchor-rechallenge loop.
   */
  async expirePendingOps(options?: {
    now?: Date;
    batchSize?: number;
    passBudgetMs?: number;
    stopped?: () => boolean;
  }): Promise<{ expiredOps: number; settledChangesets: number }> {
    const now = options?.now ?? new Date();
    const batchSize = Math.min(Math.max(options?.batchSize ?? 50, 1), 200);
    const deadline = options?.passBudgetMs !== undefined ? Date.now() + options.passBudgetMs : null;
    const candidates = await this.prisma.wikiChangeset.findMany({
      where: {
        status: 'pending',
        expiresAt: { lte: now },
        ops: { some: { decision: 'pending', op: { not: 'challenge' } } },
      },
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      take: batchSize,
      select: { id: true, ownerId: true, spaceId: true },
    });
    let expiredOps = 0;
    let settledChangesets = 0;
    const changedSpaces = new Map<string, { ownerId: string; spaceId: string }>();
    for (const candidate of candidates) {
      if (options?.stopped?.()) break;
      if (deadline !== null && Date.now() >= deadline) break;
      const result = await withTransactionRetry(
        this.prisma,
        async (tx) => {
          const locked = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT "id"::text AS "id" FROM "wiki_changeset"
             WHERE "id" = ${candidate.id}::uuid
               AND "owner_id" = ${candidate.ownerId}::uuid
               AND "status" = 'pending'
               AND "expires_at" <= ${now}
             FOR UPDATE SKIP LOCKED`;
          if (locked.length === 0) return { expiredOps: 0, settled: false };
          const ops = await tx.wikiChangesetOp.findMany({
            where: {
              changesetId: candidate.id,
              ownerId: candidate.ownerId,
              decision: 'pending',
              op: { not: 'challenge' },
            },
            orderBy: { seq: 'asc' },
            select: { id: true, op: true, spotCheck: true, resultEntryId: true, tainted: true },
          });
          if (ops.length === 0) return { expiredOps: 0, settled: false };
          const updated = await tx.wikiChangesetOp.updateMany({
            where: {
              id: { in: ops.map((op) => op.id) },
              ownerId: candidate.ownerId,
              decision: 'pending',
              op: { not: 'challenge' },
            },
            data: { decision: 'expired', decidedAt: now },
          });
          for (const op of ops) {
            if (!op.spotCheck && (op.op === 'add' || op.op === 'supersede') && op.resultEntryId) {
              await this.applyOp(tx, candidate.ownerId, candidate.spaceId, {
                op: 'reject',
                entryId: op.resultEntryId,
                draft: null,
                changes: null,
                payload: {},
                sources: [],
                tainted: op.tainted,
              }, { authorKind: 'system', authorUserId: null, authorSessionId: null, changesetOpId: op.id });
            }
          }
          await this.settleChangeset(tx, candidate.ownerId, candidate.id);
          const after = await tx.wikiChangeset.findFirst({
            where: { id: candidate.id, ownerId: candidate.ownerId },
            select: { status: true },
          });
          return { expiredOps: updated.count, settled: after?.status === 'settled' };
        },
        loggedRetry(this.logger, 'wiki.expirePendingOps', { transaction: CHANGESET_TRANSACTION }),
      );
      if (result.expiredOps > 0) {
        expiredOps += result.expiredOps;
        changedSpaces.set(`${candidate.ownerId}:${candidate.spaceId}`, { ownerId: candidate.ownerId, spaceId: candidate.spaceId });
      }
      if (result.settled) settledChangesets += 1;
    }
    for (const { ownerId, spaceId } of changedSpaces.values()) {
      this.realtime?.publishWikiChanged(ownerId, spaceId);
    }
    return { expiredOps, settledChangesets };
  }

  // ── applyOp: the ONE writer of an entry's state (design §3) ───────────────────────────────────

  /**
   * Apply one instruction to `wiki_entry`, and write the revision or the sources it brings.
   *
   * `wiki_entry.status`, `trust`, `challenged` and `unsupported` are written HERE and in
   * `recomputeFlags`, and nowhere else in the tree; `common/db-write-inventory.ts` registers those two
   * writers and no other. Every branch that changes what the entry says ends in `recomputeFlags`,
   * because a revision that answers a challenge, or a source that stops being live, changes the flags
   * as much as it changes the content.
   */
  private async applyOp(
    tx: Tx,
    ownerId: string,
    spaceId: string,
    instruction: WikiApplyInstruction,
    author: WikiAuthor,
  ): Promise<{ entryId: string; revision: number | null }> {
    const now = new Date();
    /**
     * An entry that left active takes its unanswered ops with it: they can no longer apply. That
     * includes the spot check of the add that made it, which names the entry as its result rather
     * than as its target, and an amend of it still waiting for its verdict.
     */
    const withdrawPendingOps = async (entryId: string) => {
      const where: Prisma.WikiChangesetOpWhereInput = {
        ownerId,
        ...(author.changesetOpId ? { id: { not: author.changesetOpId } } : {}),
        OR: [
          { decision: { in: ['pending', 'verifying'] }, entryId },
          { decision: 'pending', resultEntryId: entryId, spotCheck: true },
        ],
      };
      const affected = await tx.wikiChangesetOp.findMany({
        where,
        select: { id: true, op: true, resultEntryId: true, changesetId: true, tainted: true },
      });
      if (affected.length === 0) return;
      await tx.wikiChangesetOp.updateMany({
        where,
        data: { decision: 'withdrawn', decidedAt: new Date() },
      });
      for (const row of affected) {
        if (row.op === 'supersede' && row.resultEntryId && row.resultEntryId !== entryId) {
          await this.applyOp(tx, ownerId, spaceId, {
            op: 'reject',
            entryId: row.resultEntryId,
            draft: null,
            changes: null,
            payload: {},
            sources: [],
            tainted: row.tainted,
          }, { ...author, changesetOpId: row.id });
        }
      }
      for (const changesetId of new Set(affected.map((row) => row.changesetId))) {
        await this.settleChangeset(tx, ownerId, changesetId);
      }
    };
    const supersedeTarget = async (targetId: string, successorId: string) => {
      await tx.wikiEntry.updateMany({
        where: { id: targetId, ownerId },
        data: { status: 'superseded', supersededById: successorId, retiredAt: now, validTo: now },
      });
      await this.closeAnsweredChallenge(tx, ownerId, targetId, author);
      await withdrawPendingOps(targetId);
      await this.recomputeFlags(tx, ownerId, targetId);
    };
    switch (instruction.op) {
      case 'add':
      case 'supersede': {
        const draft = instruction.draft!;
        const entry = await tx.wikiEntry.create({
          data: {
            ownerId,
            spaceId,
            kind: draft.kind,
            // A lineage is born proposed and becomes active when it applies: the owner's own write is
            // live at once, and an agent's waits for Review.
            status: 'proposed',
            trust: 'proposed',
            currentRevision: 1,
            title: draft.title,
            summary: draft.summary,
            fields: draft.fields as Prisma.InputJsonValue,
            topics: draft.topics,
            aliases: draft.aliases,
            anchors: draft.anchors as unknown as Prisma.InputJsonValue,
            tainted: instruction.tainted,
            supersedesId: instruction.op === 'supersede' ? instruction.entryId : null,
            validFrom: now,
            recordedAt: now,
          },
          select: { id: true },
        });
        await this.insertRevision(tx, ownerId, entry.id, 1, draft, instruction.sources, author);
        if (!instruction.proposed) {
          // The owner's own work is live at once; nothing waits behind this call.
          await this.applyOp(tx, ownerId, spaceId, { ...instruction, op: 'promote', entryId: entry.id }, author);
        }
        return { entryId: entry.id, revision: 1 };
      }
      case 'promote': {
        // The owner accepted a proposal (or wrote it themselves): what the lineage proposes is now live,
        // and the lineage it supersedes can be retired behind it.
        const entry = await tx.wikiEntry.findFirstOrThrow({
          where: { id: instruction.entryId!, ownerId },
          select: { id: true, supersedesId: true },
        });
        await tx.wikiEntry.updateMany({
          where: { id: entry.id, ownerId },
          data: {
            status: 'active',
            trust: instruction.promotedTrust ?? (author.authorKind === 'owner' ? 'owner' : 'confirmed'),
          },
        });
        if (entry.supersedesId) await supersedeTarget(entry.supersedesId, entry.id);
        await this.recomputeFlags(tx, ownerId, entry.id);
        return { entryId: entry.id, revision: null };
      }
      case 'amend': {
        const target = await tx.wikiEntry.findFirstOrThrow({
          where: { id: instruction.entryId!, ownerId },
          select: {
            id: true, kind: true, currentRevision: true, title: true, summary: true, fields: true, topics: true, aliases: true, anchors: true,
            anchorCheckedRef: true, anchorCheckedAt: true,
          },
        });
        const merged = mergeChanges(target, instruction.payload);
        const revision = target.currentRevision + 1;
        // Anchors given anew are anchors nobody has checked (`anchorRules.verify.aggregate`) — unless they
        // are Re-confirm's, which carry the checks they were re-baselined from. Anchors left alone keep
        // their checks and the entry its state.
        const reanchored = changedAnchors(instruction.payload);
        const checked = reanchored && storedAnchors(merged.anchors).some((anchor) => anchor.check !== undefined);
        const applied = await tx.wikiEntry.updateMany({
          where: { id: target.id, ownerId, currentRevision: target.currentRevision },
          data: {
            currentRevision: revision,
            title: merged.title,
            summary: merged.summary,
            fields: merged.fields as Prisma.InputJsonValue,
            topics: merged.topics,
            aliases: merged.aliases,
            anchors: merged.anchors as unknown as Prisma.InputJsonValue,
            ...(reanchored
              ? {
                  anchorState: entryAnchorState(storedAnchors(merged.anchors)),
                  anchorCheckedRef: checked ? target.anchorCheckedRef : null,
                  anchorCheckedAt: checked ? target.anchorCheckedAt : null,
                }
              : {}),
            ...(instruction.tainted ? { tainted: true } : {}),
            ...(instruction.trustAfter ? { trust: instruction.trustAfter } : {}),
          },
        });
        if (applied.count !== 1) {
          // The entry moved between the compare-and-set and this write. Nothing was written (the
          // predicate matched no row), and the caller is told which revision it is at now.
          const current = await this.ownEntryById(tx, ownerId, target.id);
          if (!current) throw new NotFoundException('no such wiki entry');
          throw new WikiConflict(revisionConflict(0, current, target.currentRevision, instruction.payload));
        }
        await this.insertRevision(tx, ownerId, target.id, revision, { ...merged, kind: target.kind as WikiKind }, instruction.sources, author);
        // The challenge this amend named is answered by the fact that the amend took effect, and closed
        // before the flags are recomputed so `challenged` clears in this same write.
        await this.closeAnsweredChallenge(tx, ownerId, target.id, author);
        await this.recomputeFlags(tx, ownerId, target.id);
        return { entryId: target.id, revision };
      }
      case 'reinforce': {
        const target = await tx.wikiEntry.findFirstOrThrow({
          where: { id: instruction.entryId!, ownerId },
          select: { id: true, currentRevision: true },
        });
        const revision = await tx.wikiEntryRevision.findFirstOrThrow({
          where: { entryId: target.id, ownerId, revision: target.currentRevision },
          select: { id: true },
        });
        await this.insertSources(tx, ownerId, revision.id, instruction.sources);
        if (instruction.tainted) {
          await tx.wikiEntry.updateMany({ where: { id: target.id, ownerId }, data: { tainted: true } });
        }
        await this.recomputeFlags(tx, ownerId, target.id);
        return { entryId: target.id, revision: target.currentRevision };
      }
      case 'retire': {
        await tx.wikiEntry.updateMany({
          where: { id: instruction.entryId!, ownerId },
          data: { status: 'retired', retiredAt: now, validTo: now },
        });
        await this.closeAnsweredChallenge(tx, ownerId, instruction.entryId!, author);
        await withdrawPendingOps(instruction.entryId!);
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision: null };
      }
      case 'challenge': {
        await tx.wikiEntry.updateMany({ where: { id: instruction.entryId!, ownerId }, data: { challenged: true } });
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision: null };
      }
      case 'confirm': {
        // The owner looked at what a review mode applied and kept it (a spot check accepted): it is now
        // as trusted as a proposal they accepted. Only a live entry the machine wrote moves.
        await tx.wikiEntry.updateMany({
          where: { id: instruction.entryId!, ownerId, status: 'active', trust: { in: [...WIKI_MACHINE_TRUST] } },
          data: { trust: 'confirmed' },
        });
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision: null };
      }
      case 'reject': {
        // A proposal, or a live entry a review mode applied that nobody has confirmed (contract
        // `states.entry`: active -> rejected). Anything the owner wrote or confirmed is retired instead,
        // never rejected, so the predicate is what keeps this from reaching it.
        await tx.wikiEntry.updateMany({
          where: {
            id: instruction.entryId!,
            ownerId,
            OR: [{ status: 'proposed' }, { status: 'active', trust: { in: [...WIKI_MACHINE_TRUST] } }],
          },
          data: { status: 'rejected', trust: 'proposed', retiredAt: now, validTo: now },
        });
        await withdrawPendingOps(instruction.entryId!);
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision: null };
      }
      case 'reopen': {
        // A lineage a verdict rejected without being able to read one of its sources goes back to
        // proposed, to wait for the verdict that will decide it (`reviewModes.verification.reopen`).
        // Only a rejected one moves: the predicate is the compare-and-set.
        await tx.wikiEntry.updateMany({
          where: { id: instruction.entryId!, ownerId, status: 'rejected' },
          data: { status: 'proposed', trust: 'proposed', retiredAt: null, validTo: null },
        });
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision: null };
      }
      case 'unretire': {
        // Atomically restore a retired or superseded entry back to active/unreviewed so
        // wiki_entry_trust_status_chk, wiki_entry_superseded_chk, and wiki_entry_retired_at_chk all
        // hold in a single UPDATE; when unsuperseding, also retire the active successor.
        const target = await tx.wikiEntry.findFirst({
          where: { id: instruction.entryId!, ownerId },
          select: { id: true, status: true, supersededById: true, currentRevision: true },
        });
        if (!target || (target.status !== 'retired' && target.status !== 'superseded')) {
          return { entryId: instruction.entryId!, revision: null };
        }
        const restored = await tx.wikiEntry.updateMany({
          where: { id: target.id, ownerId, status: { in: ['retired', 'superseded'] } },
          data: {
            status: 'active',
            trust: instruction.trustAfter ?? 'unreviewed',
            retiredAt: null,
            validTo: null,
            supersededById: null,
          },
        });
        if (restored.count !== 1) return { entryId: target.id, revision: null };
        if (target.status === 'superseded' && target.supersededById) {
          const successor = await tx.wikiEntry.findFirst({
            where: { id: target.supersededById, ownerId },
            select: { id: true, status: true },
          });
          if (successor?.status === 'active') {
            await this.applyOp(tx, ownerId, spaceId, {
              op: 'retire',
              entryId: successor.id,
              draft: null,
              changes: null,
              payload: {},
              sources: [],
              tainted: false,
            }, author);
          }
        }
        await this.recomputeFlags(tx, ownerId, target.id);
        return { entryId: target.id, revision: target.currentRevision };
      }
      case 'anchor_check': {
        // What a re-verification found (contract `anchorRules.verify`): the anchors with their last
        // checks, the state they add up to, and the ref and time of the check — written only while the
        // entry is live at the revision the list handed out. A revision is null when it has moved since.
        const found = instruction.payload as { anchors: WikiAnchor[]; anchorState: WikiAnchorState; ref: string; at: string; revision: number };
        const written = await tx.wikiEntry.updateMany({
          where: { id: instruction.entryId!, ownerId, status: 'active', currentRevision: found.revision },
          data: {
            anchors: found.anchors as unknown as Prisma.InputJsonValue,
            anchorState: found.anchorState,
            anchorCheckedRef: found.ref,
            anchorCheckedAt: new Date(found.at),
          },
        });
        if (written.count !== 1) return { entryId: instruction.entryId!, revision: null };
        // Tiered's pitfall made Auto by the check (`anchorRules.verify.tiered`). A second statement under
        // the row lock the first one took, predicated on the trust it moves from: an owner's confirmation
        // that landed since the caller read the entry is never taken back to auto.
        if (instruction.trustAfter === 'auto') {
          await tx.wikiEntry.updateMany({
            where: { id: instruction.entryId!, ownerId, status: 'active', trust: 'unreviewed' },
            data: { trust: 'auto' },
          });
        }
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision: found.revision };
      }
      case 'downgrade': {
        // The close of a history backfill (`downgradeNoteEntries`): the trust alone, and no revision, since what the entry
        // says has not changed. Only while it is what the judgement read: live, `auto`, at that revision.
        const { revision } = instruction.payload as { revision: number };
        const written = await tx.wikiEntry.updateMany({
          where: { id: instruction.entryId!, ownerId, status: 'active', trust: 'auto', currentRevision: revision },
          data: { trust: 'unreviewed' },
        });
        if (written.count !== 1) return { entryId: instruction.entryId!, revision: null };
        await this.recomputeFlags(tx, ownerId, instruction.entryId!);
        return { entryId: instruction.entryId!, revision };
      }
    }
  }

  /**
   * Close the challenge an amend answered, now that the amend has taken effect (contract
   * `reviewModes.challenge`). This is the one place the three paths that apply an amend meet — the
   * owner's decision, Tiered applying it as it records, Automatic applying it on its verdict — because
   * all three end in `applyOp`.
   *
   * Only the op row the amend wrote is read, so the amend a challenge's own answer writes closes
   * nothing here: its op row is the challenge, which `answerChallenge` answers itself. A challenge
   * already decided, of another entry, or of an entry no longer active is left as it is, and nothing is
   * refused: the amend stands either way.
   */
  private async closeAnsweredChallenge(tx: Tx, ownerId: string, entryId: string, author: WikiAuthor): Promise<void> {
    if (!author.changesetOpId) return;
    const op = await tx.wikiChangesetOp.findFirst({
      where: { id: author.changesetOpId, ownerId },
      select: { op: true, answersChallenge: true },
    });
    if (!op || (op.op !== 'amend' && op.op !== 'retire' && op.op !== 'supersede') || !op.answersChallenge) return;
    const expectedStatus = op.op === 'retire' ? 'retired' : op.op === 'supersede' ? 'superseded' : 'active';
    const entry = await tx.wikiEntry.findFirst({ where: { id: entryId, ownerId }, select: { status: true } });
    if (entry?.status !== expectedStatus) return;
    const challenge = await tx.wikiChangesetOp.findFirst({
      where: { id: op.answersChallenge, ownerId, entryId, op: 'challenge' },
      select: { changesetId: true },
    });
    if (!challenge) return;
    const answeredBy: WikiAnsweredBy = author.authorKind === 'owner'
      ? 'owner'
      : author.authorKind === 'system' && !author.authorSessionId
        ? 'research'
        : 'agent';
    const closed = await tx.wikiChangesetOp.updateMany({
      where: { id: op.answersChallenge, ownerId, entryId, op: 'challenge', decision: 'pending' },
      data: {
        decision: 'edited',
        answeredBy,
        decidedAt: new Date(),
      },
    });
    // The challenge's own changeset is settled by the answer as any changeset's last decision settles it,
    // even though the decision came from another changeset's amend, retire, or supersede.
    if (closed.count === 1) await this.settleChangeset(tx, ownerId, challenge.changesetId);
  }

  /**
   * The entry's derived flags, recomputed from what is now true of it.
   *
   * `challenged`: an unanswered challenge is open, and answers on the decision itself — a challenge
   * that applies at once is recorded pending (the effect is immediate, the ANSWER is the owner's), so
   * the flag stands until they decide it.
   *
   * `unsupported`: a confirmed entry that every live source has left (design §9, Delete means forget).
   * What the owner wrote is never marked — an owner's entry is not supported by quotes it did not take.
   *
   * And the documents (contract `docs.withdrawal`): an entry rejected, retired or superseded, or whose
   * anchor changed or went missing, withdraws every document sentence that came through it, in this same
   * transaction — here, because every branch of `applyOp` ends here, so no path that moves an entry can
   * leave a sentence standing on it.
   */
  private async recomputeFlags(tx: Tx, ownerId: string, entryId: string): Promise<void> {
    const entry = await tx.wikiEntry.findFirst({
      where: { id: entryId, ownerId },
      select: { id: true, trust: true, status: true, currentRevision: true, anchorState: true },
    });
    if (!entry) return;
    const revision = await tx.wikiEntryRevision.findFirst({
      where: { entryId, ownerId, revision: entry.currentRevision },
      select: { id: true },
    });
    const liveSources = revision
      ? await tx.wikiSource.count({ where: { revisionId: revision.id, ownerId, state: 'live' } })
      : 0;
    const openChallenge = await tx.wikiChangesetOp.count({
      where: { entryId, ownerId, op: 'challenge', decision: 'pending' },
    });
    const unsupported = entry.trust !== 'owner' && entry.trust !== 'proposed' && liveSources === 0;
    const challenged = entry.status === 'active' && openChallenge > 0;
    await tx.wikiEntry.updateMany({
      where: { id: entryId, ownerId },
      data: { unsupported, challenged },
    });
    const withdraws = docWithdrawReason(entry);
    if (withdraws) await withdrawDocSentences(tx, ownerId, entryId, withdraws);
  }

  /**
   * One revision row. `wiki_entry_revision` is append-only: a change never rewrites a revision, it adds
   * one (`storage.appendOnly`).
   */
  private async insertRevision(
    tx: Tx,
    ownerId: string,
    entryId: string,
    revision: number,
    content: PreparedDraft,
    sources: readonly ResolvedSource[],
    author: WikiAuthor,
  ): Promise<string> {
    // What was written, never the server's last check of it (`anchorRules.verify.check`): an amend
    // carries its entry's anchors over with their checks, and a revision put back later must not bring
    // an old check back with it.
    const anchors = anchorsWithoutChecks(content.anchors);
    const row = await tx.wikiEntryRevision.create({
      data: {
        entryId,
        ownerId,
        revision,
        title: content.title,
        summary: content.summary,
        fields: content.fields as Prisma.InputJsonValue,
        topics: content.topics,
        aliases: content.aliases,
        anchors: anchors as unknown as Prisma.InputJsonValue,
        contentSha256: contentSha256({ ...content, anchors }),
        authorKind: author.authorKind,
        authorUserId: author.authorUserId,
        authorSessionId: author.authorSessionId,
        changesetOpId: author.changesetOpId,
      },
      select: { id: true },
    });
    await this.insertSources(tx, ownerId, row.id, sources);
    return row.id;
  }

  /** The quotes a revision rests on. A source is a first-hand record; a wiki entry never is. */
  private async insertSources(
    tx: Tx,
    ownerId: string,
    revisionId: string,
    sources: readonly ResolvedSource[],
  ): Promise<void> {
    if (sources.length === 0) return;
    await tx.wikiSource.createMany({
      data: sources.map((source) => ({
        revisionId,
        ownerId,
        kind: source.kind,
        ref: source.ref,
        locator: source.locator,
        quote: source.quote,
        quoteSha256: source.quote === null ? null : sha256(source.quote),
        quoteVerified: source.quoteVerified,
        state: 'live',
        tainted: source.tainted,
      })),
    });
  }

  // ── Sources (§4.3) ────────────────────────────────────────────────────────────────────────────

  /**
   * Resolve every source among the owner's own rows, and check every quote against the text of the
   * record it names.
   *
   * A quote is compared whitespace-normalized, so a line break the model wrapped is not a mismatch. A
   * record whose text this database does not hold — a turn of the calling session that has not been
   * stored yet, a commit the apiserver never sees — keeps its quote unverified, and the review card
   * says so (§4.3). A quote in redacted form — as a card or an op keeps one once its redaction changed
   * it, and as the press or the decision that settles it reads it back — is looked for in the record's
   * text redacted the same way (`quoteHoldsRedacted`), and kept unverified: it is not the record's
   * words verbatim. The literals that takes are read here when the caller has none to give.
   *
   * `path` is where the sources sit in the request, which is how a refusal names the one it is about.
   * `pending` is a first sight that lets the calling session's own call not stored yet resolve pending,
   * and its own call stored without its result yet too, for a quote that is not in what is stored of it;
   * `settles` is the id of the row the op was first recorded as — its changeset op, or the card a press
   * presses — when this resolves it again to settle it (contract `sourceInput.toolUseId`).
   */
  private async resolveSources(
    tx: Tx,
    principal: WikiPrincipal,
    sources: unknown[],
    options: { required: boolean; path?: string; literals?: readonly string[]; pending?: boolean; settles?: string },
  ): Promise<{ resolved: ResolvedSource[] }> {
    if (sources.length === 0) {
      if (options.required) {
        return refuse(
          'WIKI_SOURCE_UNRESOLVED',
          'a claim you cannot cite is not ready: name the turns, tool calls or records this came from',
        );
      }
      return { resolved: [] };
    }
    const resolved: ResolvedSource[] = [];
    let literals = options.literals;
    for (const [index, raw] of sources.entries()) {
      const source = raw as {
        kind: WikiSourceKind;
        ref?: string;
        session?: 'self';
        seq?: number;
        locator?: Record<string, unknown>;
        quote?: string;
      };
      const found = await this.sourceText(tx, principal, source, { pending: options.pending, storedBefore: options.settles });
      if (found === null) {
        // Named by its path, and told what its kind's ref is (contract `sourceInput.refs`): citing it
        // the way its kind is cited is the one thing the proposer can do about it.
        const at = `${options.path ?? 'sources'}[${index}]`;
        return refuse(
          'WIKI_SOURCE_UNRESOLVED',
          `${at} does not resolve among this account's own records: ${String(source.kind)} `
            + `${source.ref ?? '(the calling session)'} is not one of them; a ${source.kind} source's ref is `
            + WIKI_SOURCE_REFS[source.kind],
          [{ path: source.ref === undefined ? `${at}.session` : `${at}.ref`, message: `names no ${source.kind} of this account's` }],
        );
      }
      if (found.readsWiki) {
        // Read and cite are apart: a call that reads the wiki holds what the wiki says, which is no record of what happened.
        const at = `${options.path ?? 'sources'}[${index}]`;
        return refuse(
          'WIKI_SOURCE_UNRESOLVED',
          `${at} is a call that reads the wiki (wiki_search, wiki_get, wiki_read, orbit wiki read): what the wiki says is not a source; cite the record it came from`,
          [{ path: `${at}.ref`, message: 'a call that reads the wiki cannot be cited' }],
        );
      }
      const quote = source.quote ?? null;
      let verified = false;
      let pending = found.pending === true;
      if (quote !== null) {
        if (found.text === null) {
          // Real, but its text is not this database's to read: the calling session's current turn or call may
          // not be stored yet, and a commit's contents never are. The quote is kept and marked unverified.
          verified = false;
        } else if (quoteHolds(found.text, quote)) {
          verified = true;
        } else {
          literals ??= await this.envLiterals(tx, principal.ownerId);
          if (quoteHoldsRedacted(found.text, quote, literals)) {
            // The record's words as the redactor leaves them, and not verbatim: kept unverified, as `prepareOp` keeps a
            // quote its redaction changed.
            verified = false;
          } else if (found.resultPending) {
            // The calling session's own call, stored without its result yet: the quote may be in the result, which the
            // op's settle reads with the rest of the record. Unverified until then, as a call not stored yet is.
            pending = true;
          } else {
            return refuse(
              'WIKI_QUOTE_NOT_FOUND',
              `sources[${index}].quote is not in the record it cites: quote the record's own words, or leave the quote out`,
            );
          }
        }
      }
      // A tool call that resolved is kept as the event it is stored as (`storedAs`), which names that one call for every
      // later reader, the ones with no calling session included; one that resolved pending keeps its tool_use_id until
      // the op's settle resolves it again.
      const stored = !pending && found.storedAs !== undefined ? found.storedAs : null;
      resolved.push({
        kind: stored !== null ? 'event' : source.kind,
        ref: stored ?? found.ref,
        locator: (source.locator ?? found.locator ?? {}) as Prisma.InputJsonValue,
        quote,
        quoteVerified: verified,
        tainted: found.tainted,
        ownerWords: found.ownerWords,
        sessionId: found.sessionId,
        ...(pending ? { pending: true } : {}),
      });
    }
    return { resolved };
  }

  /**
   * The record one source names, and its text where this database holds one.
   *
   * The set is the first-hand records a phase-1 door can reach: a conversation turn (the calling
   * session's own, or one named by id), a run event, a tool call, a task, a task comment, an approval,
   * and a commit resolved through the merge receipt that named it — and the two a maintenance run's
   * dossier cites besides (contract `maintenance.dossier.sources`): a merge receipt itself, and an
   * owner decision, a blocker the owner resolved with a note — and a `note`, a file `orbit wiki import`
   * registered (contract `import.source`). Everything else the contract lists belongs to a phase that
   * does not write yet: a `url` is an assumption's, which phase 1 refuses.
   *
   * Its `text` is the one text a record has: what a quote is checked against, what a verifier reads, and
   * what a dossier line's position counts in (contract `maintenance.dossier.spans`) — which is why it is
   * not private: whatever holds a position to its record reads the record through here.
   *
   * `resolving` is a submission's own reading of a tool call (`resolveSources`): at its first sight the calling
   * session's own call not stored yet is `pending`, and its own call stored without its result yet is
   * `resultPending`; when it settles an op another session's call counts only if it was stored before
   * `storedBefore`. Every other reader leaves it out and reads as ever.
   */
  async sourceText(
    tx: Tx,
    principal: WikiPrincipal,
    source: { kind: WikiSourceKind; ref?: string; session?: 'self'; seq?: number },
    resolving: { pending?: boolean; storedBefore?: string } = {},
  ): Promise<{
    ref: string;
    text: string | null;
    /** A run event's type: what the reader of a verdict recorded before revision 4 could read of it. */
    eventType?: string;
    locator?: Record<string, unknown>;
    tainted: boolean;
    ownerWords: boolean;
    /** True when this source is a `merge_receipt` whose result landed (`MERGED` or `ALREADY_MERGED`). */
    landedMergeReceipt?: boolean;
    sessionId: string | null;
    /** Where the record's words came from (`wikiEvidenceClass`); null for a calling session's turn or call not stored yet. */
    evidenceClass: WikiEvidenceClass | null;
    /** The calling session's own call not stored yet, kept by the tool_use_id it was cited by (`ResolvedSource.pending`). */
    pending?: boolean;
    /**
     * The calling session's own call stored without its result yet, at a first sight while the engine is generating for
     * it: `text` is its input alone, and a quote not in it may be in the result (`ResolvedSource.pending`).
     */
    resultPending?: boolean;
    /**
     * The record is a call that reads the wiki (`wikiCallReadsWiki`), or the tool_use / tool_result of one: what the wiki
     * said is no evidence of what it says. `resolveSources` refuses it and a docs material leaves it out; the other readers
     * of `text` read it as ever, so an entry recorded before keeps its source.
     */
    readsWiki?: boolean;
    /**
     * A tool call's own facts, for a reader that shows the record (docs material, a footnote's link): its tool, whether
     * its result was an error, when it started, and its tool_use event, the transcript row a link opens at. A result
     * event's too, which is read with its call.
     */
    call?: { name: string; isError: boolean; startedAt: Date | null; useEventId: string | null };
    /**
     * The `event` a `tool_call` source is stored as (`resolveSources`): the run_event of the result its call ended with,
     * or its tool_use while it has none. The tool_use_id names the call only as seen from the session that cites it — two
     * sessions of an owner's can carry one id — and the event names it for every later reader, which reads the same
     * text through it (the event door reads a result with its call).
     */
    storedAs?: string;
  } | null> {
    if (!(WIKI_SOURCE_KINDS as readonly string[]).includes(source.kind)) return null;
    const ownerScoped = { session: { ownerId: principal.ownerId } };
    // A row is named by its id, in either spelling, and a ref that is neither names no row of this account's.
    // It never reaches a query as it came: every row below is keyed by a uuid column, and the database answers a
    // value that is not a uuid with an error (P2007), not with no row. A commit names a sha, and is read as written.
    const ref = source.ref === undefined ? null : rowIdOf(source.ref);
    /** What tells the owner's own turn from anybody else's (`isOwnerTurn`), and whose else it is (`turnEvidenceClass`). */
    const turnAuthor = {
      kind: true,
      sendIntent: true,
      clientTurnId: true,
      senderSessionId: true,
      session: { select: { taskId: true, parentSessionId: true } },
    } as const;
    switch (source.kind) {
      case 'turn': {
        if (source.session === 'self') {
          if (!principal.sessionId) return null;
          const turn = await tx.conversationTurn.findFirst({
            where: { sessionId: principal.sessionId, ...(source.seq === undefined ? {} : { seq: source.seq }) },
            orderBy: { seq: 'desc' },
            select: { id: true, content: true, seq: true, ...turnAuthor },
          });
          return {
            ref: principal.sessionId,
            text: turn?.content ?? null,
            locator: { seq: source.seq ?? turn?.seq ?? null, ...(turn ? { turnId: turn.id } : {}) },
            tainted: false,
            ownerWords: turn ? isOwnerTurn(turn) : false,
            sessionId: principal.sessionId,
            evidenceClass: turn ? turnEvidenceClass(turn) : null,
          };
        }
        if (!ref) return null;
        const turn = await tx.conversationTurn.findFirst({
          where: { id: ref, ...ownerScoped },
          select: { id: true, content: true, sessionId: true, ...turnAuthor },
        });
        if (!turn) return null;
        return {
          ref: turn.id,
          text: turn.content ?? '',
          tainted: await this.sessionWasTainted(tx, turn.sessionId),
          ownerWords: isOwnerTurn(turn),
          sessionId: turn.sessionId,
          evidenceClass: turnEvidenceClass(turn),
        };
      }
      case 'event': {
        if (!ref) return null;
        const event = await tx.runEvent.findFirst({
          where: { id: ref, ...ownerScoped },
          select: { id: true, type: true, payload: true, sessionId: true },
        });
        if (!event) return null;
        const { call, ...calledBy } = await this.calledBy(tx, event);
        // A background task has no call row, but its payload names the command it ran: one that reads the wiki is covered too.
        const bgCommand = event.type === 'background_task' && event.payload !== null && typeof event.payload === 'object'
          ? (event.payload as { command?: unknown }).command
          : undefined;
        // A result is read with the call it answers, as a `tool_call` source reads them (`toolCallText`): its tool, its
        // input and this result's content. A `tool_call` source is stored as the event of its call's result, and the 6,944
        // that named a tool_call row were rewritten so (migration 1971): each reads here exactly the text it was checked
        // against. A result whose call was not recorded is read alone.
        const result = call && (event.payload as { content?: unknown; isError?: unknown } | null);
        return {
          ref: event.id,
          // The one text of the record, for the quote check and the verifier alike (contract
          // `reviewModes.verification.evidence`): a tool call's name and input, a result with its call, a thinking.
          text: call ? toolCallText({ name: call.name, input: call.input, output: result?.content ?? null }) : runEventText(event.type, event.payload),
          eventType: event.type,
          tainted: await this.sessionWasTainted(tx, event.sessionId),
          ownerWords: false,
          sessionId: event.sessionId,
          evidenceClass: wikiEvidenceClass({ kind: 'event', eventType: event.type, ...calledBy }),
          ...(wikiCallReadsWiki(calledBy.toolName, typeof bgCommand === 'string' ? bgCommand : calledBy.command) ? { readsWiki: true } : {}),
          // ingest's `!!p.isError`, as the helper reads a result's error flag.
          ...(call ? { call: { name: call.name, isError: Boolean(result?.isError), startedAt: call.startedAt, useEventId: call.useEventId } } : {}),
        };
      }
      case 'tool_call': {
        if (source.ref === undefined) return null;
        const { call, uncarried, own } = await this.citedToolCall(tx, principal, source.ref, resolving.storedBefore);
        if (!call) {
          // A tool_use_id no session of this owner's carries, cited by a session at a first sight while the engine is
          // generating for it: its own call, which the runner has not delivered yet. Never a uuid, a row's id and no
          // tool_use_id (a tool_call row's id was one until migration 1971 rewrote those sources), and never a session between turns, whose calls are all delivered. It cannot be told from a call no
          // session made, nor from another account's — and must not be, across accounts — so the op's settle tells.
          if (!resolving.pending || !principal.sessionId || ref !== null || !uncarried) return null;
          if (!(await this.generatingFor(tx, principal))) return null;
          return { ref: source.ref, text: null, tainted: false, ownerWords: false, sessionId: principal.sessionId, evidenceClass: null, pending: true };
        }
        // The calling session's own call, cited at a first sight while the engine is generating for it, before the runner
        // has delivered its result: the tool_use came in one batch and its result comes in a later one. Never another
        // session's call, and never a session between turns, whose results are all in.
        const resultPending = resolving.pending === true && own && call.finishedAt === null && (await this.generatingFor(tx, principal));
        return {
          ref: call.ref,
          // The call and its result together (`toolCallText`): a quote of the command is as much the
          // record's words as a quote of what it printed.
          text: toolCallText(call),
          tainted: false,
          ownerWords: false,
          sessionId: call.sessionId,
          evidenceClass: wikiEvidenceClass({ kind: 'tool_call', toolName: call.name, command: callCommand(call.input) }),
          ...(resultPending ? { resultPending: true } : {}),
          ...(wikiCallReadsWiki(call.name, callCommand(call.input)) ? { readsWiki: true } : {}),
          call: { name: call.name, isError: call.isError, startedAt: call.startedAt, useEventId: call.useEventId },
          storedAs: call.resultEventId ?? call.useEventId,
        };
      }
      case 'task': {
        if (!ref) return null;
        const task = await tx.task.findFirst({
          where: { id: ref, ownerId: principal.ownerId },
          select: { id: true, title: true, description: true },
        });
        if (!task) return null;
        return {
          ref: task.id,
          text: `${task.title}\n${task.description ?? ''}`,
          tainted: false,
          ownerWords: false,
          sessionId: null,
          evidenceClass: wikiEvidenceClass({ kind: 'task' }),
        };
      }
      case 'task_comment': {
        if (!ref) return null;
        const comment = await tx.taskComment.findFirst({
          where: { id: ref, task: { ownerId: principal.ownerId } },
          select: { id: true, body: true },
        });
        if (!comment) return null;
        return { ref: comment.id, text: comment.body, tainted: false, ownerWords: false, sessionId: null, evidenceClass: wikiEvidenceClass({ kind: 'task_comment' }) };
      }
      case 'approval': {
        if (!ref) return null;
        const approval = await tx.approval.findFirst({
          where: { id: ref, ...ownerScoped },
          select: { id: true, input: true, answers: true, message: true, sessionId: true, toolName: true, status: true, decidedById: true },
        });
        if (!approval) return null;
        return {
          ref: approval.id,
          text: approvalText(approval),
          tainted: await this.sessionWasTainted(tx, approval.sessionId),
          ownerWords: isOwnerAnswer(approval),
          sessionId: approval.sessionId,
          evidenceClass: wikiEvidenceClass({ kind: 'approval', ownerWords: isOwnerAnswer(approval) }),
        };
      }
      case 'merge_receipt': {
        // A merge receipt, as a dossier line shows it (`mergeReceiptText`): what was merged where, by sha.
        if (!ref) return null;
        const receipt = await tx.sessionMergeReceipt.findFirst({
          where: { id: ref, ownerId: principal.ownerId },
          select: { id: true, result: true, sourceBranch: true, sourceSha: true, targetBranch: true, targetShaAfter: true, sessionId: true },
        });
        if (!receipt) return null;
        return {
          ref: receipt.id,
          text: mergeReceiptText(receipt),
          tainted: false,
          ownerWords: false,
          landedMergeReceipt: resultLanded(receipt.result as MergeReceiptResult),
          sessionId: receipt.sessionId,
          evidenceClass: wikiEvidenceClass({ kind: 'merge_receipt' }),
        };
      }
      case 'owner_decision': {
        // A decision the owner recorded: a blocker the owner resolved with a note, what it asked and what
        // they answered, as a dossier line carries them. Not the owner's words for Tiered, whose
        // `ownerWords` is a message, a steer or an answer and nothing else; its evidence class is theirs.
        if (!ref) return null;
        const blocker = await tx.projectBlocker.findFirst({
          where: { id: ref, project: { ownerId: principal.ownerId }, resolvedBy: 'USER', resolutionNote: { not: null } },
          select: { id: true, requiredAction: true, resolutionNote: true },
        });
        if (!blocker || !blocker.resolutionNote) return null;
        return {
          ref: blocker.id,
          text: ownerResolutionText({ requiredAction: blocker.requiredAction, resolutionNote: blocker.resolutionNote }),
          tainted: false,
          ownerWords: false,
          sessionId: null,
          evidenceClass: wikiEvidenceClass({ kind: 'owner_decision' }),
        };
      }
      case 'commit': {
        const sha = source.ref;
        if (!sha) return null;
        // The repository is not this database's to read, so a commit resolves through the record that
        // named it: a merge receipt of this owner's that carried that sha.
        const receipt = await tx.sessionMergeReceipt.findFirst({
          where: {
            ownerId: principal.ownerId,
            OR: [{ sourceSha: sha }, { targetShaAfter: sha }],
          },
          select: { id: true },
        });
        if (!receipt) return null;
        return { ref: sha, text: null, tainted: false, ownerWords: false, sessionId: null, evidenceClass: wikiEvidenceClass({ kind: 'commit' }) };
      }
      case 'note': {
        // A file `orbit wiki import` registered (contract `import.source`), or a session's `wiki_note`, among
        // this owner's notes alone: its stored text — redacted before it was kept — and where it came from.
        // Agent-written second-hand content, never the owner's own words. It belongs to no session for what
        // "independent sessions" count, whichever one wrote it or its frontmatter names: only the taint reads that one.
        if (!ref) return null;
        const note = await tx.wikiNote.findFirst({
          where: { id: ref, ownerId: principal.ownerId },
          select: { id: true, path: true, text: true, sessionId: true },
        });
        if (!note) return null;
        return {
          ref: note.id,
          text: note.text,
          locator: { path: note.path },
          tainted: note.sessionId
            ? await this.sessionWasTainted(tx, note.sessionId)
            : await this.noteOriginWasTainted(tx, principal.ownerId, note.text),
          ownerWords: false,
          sessionId: null,
          evidenceClass: wikiEvidenceClass({ kind: 'note' }),
        };
      }
      default:
        return null;
    }
  }

  /**
   * The tool call a `tool_call` source names (contract `sourceInput.toolUseId`): the call its engine gave that
   * tool_use_id — the id a session reads in its own transcript, and the one task_evidence_submit takes — read from
   * `run_event` (common/run-event-tool-calls.ts), its tool_use and the result it ended with. A tool_use_id is the
   * calling session's own call first, and otherwise the call of the ONE session of this owner's that carries it. A call
   * whose id a session used twice is still one call, read from its first tool_use; carried by two sessions, it names
   * neither. What a source stores is the tool_use_id itself (`ref`).
   *
   * The calling session's lookup is one probe of run_event_tool_use_session_call_idx (session, tool_use id); the
   * owner-wide one probes run_event_tool_use_call_idx (tool_use id) and keeps the owner's sessions, and is only reached
   * for a call the calling session never made.
   *
   * `storedBefore`, when this settles an op, is the id of the row the op was first recorded as: another
   * session's call counts only if its tool_use was stored before that — uuid(7), so the id order is the order the rows
   * were written in — since what was cited pending then can only be the calling session's own call. `uncarried`
   * says no session of this owner's carries the tool_use_id, as against two that do; `own`, that the calling
   * session's own lookup found the call.
   */
  private async citedToolCall(tx: Tx, principal: WikiPrincipal, ref: string, storedBefore?: string) {
    const cited = (call: RunEventToolCall) => ({ ...call, ref: call.toolUseId ?? ref });
    if (principal.sessionId) {
      const own = await toolCallInSession(tx, principal.sessionId, ref, { output: true });
      if (own) return { call: cited(own), uncarried: false, own: true };
    }
    const carriers = await sessionsWithToolUse(tx, ref, principal.ownerId, { take: 2, storedBefore });
    if (carriers.length !== 1) return { call: null, uncarried: carriers.length === 0, own: false };
    const call = await toolCallInSession(tx, carriers[0], ref, { output: true });
    return { call: call && cited(call), uncarried: false, own: false };
  }

  /**
   * Is the engine generating for the calling session now (common/session-generating.ts): a turn running, dispatched or
   * one the runtime started itself? Only then can a call of its, or a call's result, still be on its way: a session
   * between turns has had all of them delivered.
   */
  private async generatingFor(tx: Tx, principal: WikiPrincipal): Promise<boolean> {
    if (!principal.sessionId) return false;
    const generating = await tx.session.findFirst({
      where: { id: principal.sessionId, ownerId: principal.ownerId, ...GENERATING_SESSION_FILTER },
      select: { id: true },
    });
    return generating !== null;
  }

  /** Was this session reading the web? A tool call that fetched, searched, or drove a browser is the mark (§4.1 step 9). */
  private async sessionWasTainted(tx: Tx, sessionId: string): Promise<boolean> {
    return (await toolNamesOfSession(tx, sessionId)).some(wikiToolTaintsSession);
  }

  /**
   * Did the session a note came from read the web (contract `effectPolicy.taintedRule`)? The memory file says
   * which: `originSessionId` in its frontmatter, the engine's id for it, which a session keeps in
   * `runtime_session_id` — and more than one session can carry it, each a stretch of the same conversation.
   * Looked up among this owner's alone. A note that names none it can find is not tainted: note-only ops are
   * capped anyway (`second_hand`).
   */
  private async noteOriginWasTainted(tx: Tx, ownerId: string, noteText: string): Promise<boolean> {
    const runtimeSessionId = noteOriginSessionId(noteText);
    if (runtimeSessionId === null) return false;
    const sessions = await tx.session.findMany({ where: { ownerId, runtimeSessionId }, select: { id: true } });
    for (const session of sessions) {
      if (await this.sessionWasTainted(tx, session.id)) return true;
    }
    return false;
  }

  /**
   * The call a tool_use or a tool_result event is of, as its evidence class reads it: a tool_use says so
   * itself, and a tool_result names its call, whose tool_use holds the tool — and, for a result, that call itself, which
   * the event door reads the result with. Nothing for any other event, and for a result whose call was not recorded.
   */
  private async calledBy(
    tx: Tx,
    event: { type: string; payload: unknown; sessionId: string },
  ): Promise<{ toolName: string | null; command: string | null; call: RunEventToolCall | null }> {
    const none = { toolName: null, command: null, call: null };
    const named = eventCall(event.type, event.payload);
    if (event.type === 'tool_use') return { toolName: named.toolName, command: named.command, call: null };
    if (event.type !== 'tool_result' || named.toolUseId === null) return none;
    const call = await toolCallInSession(tx, event.sessionId, named.toolUseId);
    return call ? { toolName: call.name, command: callCommand(call.input), call } : none;
  }

  /**
   * Is this op tainted? The calling session read the web before it, or a record it cites came from a
   * session that had (contract `effectPolicy.taintedRule`).
   */
  private async isTainted(tx: Tx, principal: WikiPrincipal, sources: readonly ResolvedSource[]): Promise<boolean> {
    if (principal.sessionId && (await this.sessionWasTainted(tx, principal.sessionId))) return true;
    return sources.some((source) => source.tainted);
  }

  /**
   * The owner's own `workspace.env` values, replaced literally wherever they appear (§10.2).
   *
   * Read as a flat list of strings: an environment value is the one secret no shape can recognize, and
   * a quote may repeat one without ever looking like a credential.
   */
  async envLiterals(reader: Pick<PrismaService, 'workspace'>, ownerId: string): Promise<string[]> {
    // The owner's own workspaces: the Drive-chat workspace holds no env of theirs (visible-workspace.ts).
    const workspaces = await reader.workspace.findMany({ where: { ownerId, systemPurpose: null }, select: { env: true } });
    const literals: string[] = [];
    for (const workspace of workspaces) {
      const env = workspace.env;
      if (env === null || typeof env !== 'object' || Array.isArray(env)) continue;
      for (const value of Object.values(env as Record<string, unknown>)) {
        if (typeof value === 'string' && value.trim() !== '') literals.push(value);
      }
    }
    return literals;
  }

  // ── Similarity and lookups ────────────────────────────────────────────────────────────────────

  /**
   * The nearest neighbours of a proposed entry, for the agent and for the review card.
   *
   * pg_trgm over the same expression the trigram index is built on, so the query reaches the index. It
   * NEVER refuses (§4.1 step 8): a similarity score cannot tell "the same claim" from "the same words",
   * and a neighbour that was rejected is listed with the reason it was rejected, as a counter-example.
   */
  private async nearNeighbours(
    tx: Tx,
    ownerId: string,
    spaceId: string,
    draft: Record<string, unknown>,
    exclude: string | null,
    sessionId: string | null,
  ): Promise<WikiSimilar[]> {
    const text = neighbourText(draft);
    if (text === '') return [];
    const retiredSince = new Date(Date.now() - WIKI_RETIRED_COUNTER_EXAMPLE_DAYS * 86_400_000);
    // The five first, and a rejection's or retirement's reason only for them: the reason is a lookup per
    // row, and it belongs to what is returned, not to every entry the trigram index lets through to its recheck.
    // Retired entries from the last 90 days are included with their retirement rationale as anti-reingestion
    // counter-examples; older retired entries are excluded.
    //
    // The draft's text reaches the planner as an InitPlan's output, `(SELECT $n::text)`, rather than
    // as a constant. Given a constant, the planner prices `%` by running it against every value in
    // the index expression's statistics — a hundred and more trigram extractions, 10–30 ms of
    // planning per op on production — to arrive at the plan it chooses anyway once migration 0313
    // has priced the test: the trigram index.
    const rows = await tx.$queryRaw<NeighbourRow[]>(Prisma.sql`
      SELECT n."id" AS "id",
             n."kind" AS "kind",
             n."title" AS "title",
             n."status" AS "status",
             n."trust" AS "trust",
             n."score" AS "score",
             (SELECT o."decision_reason"
                FROM "wiki_changeset_op" o
               WHERE o."result_entry_id" = n."id" AND o."decision" = 'rejected'
               ORDER BY o."decided_at" DESC NULLS LAST
               LIMIT 1) AS "rejectedReason",
             CASE WHEN n."status" = 'retired' THEN
               (SELECT NULLIF(btrim(o."payload"->>'reason'), '')
                  FROM "wiki_changeset_op" o
                 WHERE o."entry_id" = n."id"
                   AND o."owner_id" = ${ownerId}::uuid
                   AND o."op" = 'retire'
                   AND o."decision" IN ('accepted', 'edited', 'auto_applied')
                 ORDER BY o."decided_at" DESC NULLS LAST, o."id" DESC
                 LIMIT 1)
             END AS "retiredReason"
        FROM (
          SELECT e."id", e."kind", e."title", e."status", e."trust", e."recorded_at" AS "recordedAt",
                 similarity(wiki_entry_search_text(e."title", e."summary", e."aliases", e."fields"), (SELECT ${text}::text))::float8 AS "score"
            FROM "wiki_entry" e
           WHERE e."owner_id" = ${ownerId}::uuid
             AND e."space_id" = ${spaceId}::uuid
             AND (${exclude}::uuid IS NULL OR e."id" <> ${exclude}::uuid)
             AND (e."status" <> 'retired' OR e."retired_at" >= ${retiredSince})
             AND ${await comparedSql(tx, ownerId, sessionId)}
             AND wiki_entry_search_text(e."title", e."summary", e."aliases", e."fields") % (SELECT ${text}::text)
           ORDER BY "score" DESC, e."recorded_at" DESC
           LIMIT 5
        ) n
       ORDER BY n."score" DESC, n."recordedAt" DESC
    `);
    // A neighbour a verification rejected says why in the verifier's own words as well (contract
    // `reviewModes.verification.verdicts.unsupported`): read beside the query above rather than inside
    // it, over the few rows it returned, so what it costs does not grow with the space.
    const because = await verificationRejections(tx, ownerId, rows.filter((row) => row.rejectedReason !== null).map((row) => row.id));
    return similarOf(rows, because);
  }

  /** A revision's live sources, as the revision that puts its content back cites them again. */
  private async sourcesOfRevision(tx: Tx, ownerId: string, revisionId: string): Promise<ResolvedSource[]> {
    const rows = await tx.wikiSource.findMany({
      where: { revisionId, ownerId, state: 'live' },
      orderBy: { createdAt: 'asc' },
      select: { kind: true, ref: true, locator: true, quote: true, quoteVerified: true, tainted: true },
    });
    return rows.map((row) => ({
      kind: row.kind as WikiSourceKind,
      ref: row.ref,
      locator: row.locator as Prisma.InputJsonValue,
      quote: row.quote,
      quoteVerified: row.quoteVerified,
      tainted: row.tainted,
      ownerWords: false,
      sessionId: null,
    }));
  }

  /** The live sources of an entry's current revision, which a revision the owner writes over it cites again. */
  private async liveSourcesOf(tx: Tx, ownerId: string, entry: { id: string; currentRevision: number }): Promise<ResolvedSource[]> {
    const revision = await tx.wikiEntryRevision.findFirst({
      where: { entryId: entry.id, ownerId, revision: entry.currentRevision },
      select: { id: true },
    });
    return revision ? this.sourcesOfRevision(tx, ownerId, revision.id) : [];
  }

  /**
   * An op's neighbours with the live entries whose current revision cites this note first (contract
   * `maintenance.job.server.backfill`): by what they came from and not by their words, so a verdict may name one a trigram
   * match would not have found. A verdict of duplicate then adds the op's first-hand sources to it, as anywhere.
   */
  private async withEntriesOfNote(tx: Tx, ownerId: string, spaceId: string, prepared: PreparedOp, noteId: string): Promise<WikiSimilar[]> {
    const text = prepared.draft ? `${prepared.draft.title} ${prepared.draft.summary}`.trim() : '';
    const rows = await tx.$queryRaw<NeighbourRow[]>`
      SELECT e."id" AS "id", e."kind" AS "kind", e."title" AS "title", e."status" AS "status", e."trust" AS "trust",
             similarity(wiki_entry_search_text(e."title", e."summary", e."aliases", e."fields"), ${text}::text)::float8 AS "score",
             NULL AS "rejectedReason"
        FROM "wiki_source" s
        JOIN "wiki_entry_revision" r ON r."id" = s."revision_id"
        JOIN "wiki_entry" e ON e."id" = r."entry_id" AND e."current_revision" = r."revision"
       WHERE s."owner_id" = ${ownerId}::uuid AND s."kind" = 'note' AND s."ref" = ${noteId} AND s."state" = 'live'
         AND e."space_id" = ${spaceId}::uuid AND e."status" = 'active'
       ORDER BY e."recorded_at", e."id"`;
    const cited = new Set(rows.map((row) => row.id));
    return [...similarOf(rows, new Map()), ...prepared.similar.filter((near) => !cited.has(near.id))];
  }

  /**
   * The sources of an op being applied at decide time, resolved against the session that proposed it. This settles them
   * (contract `sourceInput.toolUseId`): a source that resolved pending when the op was proposed resolves now or refuses
   * the decision, and another session's call counts only if it was stored before the op's row (`opId`) — so what was
   * pending then is the proposing session's own call or nothing.
   */
  private async sourcesOfOp(
    tx: Tx,
    ownerId: string,
    sessionId: string | null,
    payload: Record<string, unknown>,
    opId: string,
  ): Promise<ResolvedSource[]> {
    const raw = rawOpSources(payload);
    if (raw.length === 0) return [];
    const principal: WikiPrincipal = { origin: 'agent', ownerId, userId: null, sessionId };
    const { resolved } = await this.resolveSources(tx, principal, raw, { required: false, settles: opId });
    return resolved;
  }

  /**
   * The sources an add's or a supersede's lineage was written without when it was proposed — each one that resolved
   * pending (`ResolvedSource.pending`), stored nowhere until now — added to its revision 1 once the owner's acceptance
   * has resolved them, as a reinforce adds its sources to a revision. `sources` is that acceptance's reading of every
   * source of the op; what revision 1 holds already is left as it is.
   */
  private async settledSources(tx: Tx, ownerId: string, entryId: string, sources: readonly ResolvedSource[]): Promise<void> {
    if (sources.length === 0) return;
    const revision = await tx.wikiEntryRevision.findFirst({ where: { entryId, ownerId, revision: 1 }, select: { id: true } });
    if (!revision) return;
    const kept = await tx.wikiSource.findMany({ where: { revisionId: revision.id, ownerId }, select: { kind: true, ref: true, quote: true } });
    // A call is one source whichever of its events names it: a quote of its command was stored on its tool_use while its
    // result had not come, and is the same source when the settle reads it again on the result (`storedAs`).
    const calls = await toolCallKeysOfEvents(tx, [...kept, ...sources].filter((source) => source.kind === 'event').map((source) => source.ref));
    const key = (source: { kind: string; ref: string; quote: string | null }) => {
      const call = source.kind === 'event' ? calls.get(source.ref) : undefined;
      return JSON.stringify(call === undefined ? [source.kind, source.ref, source.quote] : ['call', call, source.quote]);
    };
    const held = new Set(kept.map(key));
    await this.insertSources(tx, ownerId, revision.id, sources.filter((source) => !held.has(key(source))));
  }

  /** What the review mode's floor needs to know of one entry ({@link wikiReviewTargets}). */
  private async reviewTarget(tx: Tx, ownerId: string, target: EntryRow): Promise<WikiReviewTarget> {
    return (await wikiReviewTargets(tx, ownerId, [target])).get(target.id)!;
  }

  /** One of the owner's entries in this space, or a plain 404 (§10.1). */
  private async ownEntry(tx: Tx, ownerId: string, spaceId: string, entryId: string): Promise<EntryRow> {
    const entry = await tx.wikiEntry.findFirst({ where: { id: entryId, ownerId, spaceId }, select: ENTRY_SELECT });
    if (!entry) throw new NotFoundException('no such wiki entry');
    return entry;
  }

  private async ownEntryById(tx: Tx, ownerId: string, entryId: string): Promise<EntryRow | null> {
    return tx.wikiEntry.findFirst({ where: { id: entryId, ownerId, space: { deletedAt: null } }, select: ENTRY_SELECT });
  }

  // ── Reads the two doors serve ─────────────────────────────────────────────────────────────────

  /**
   * One entry, with the sources of its current revision, its history, and who was shown it.
   *
   * `spaceId` is the runner door's read boundary: a session reads a space's entries only when its
   * workspace is bound to that space (contract `readBoundary`), and an entry of another codebase is
   * the same 404 as one that does not exist. So is a live one that rests on a web-derived record and
   * that no person has vouched for (`reviewModes.floors.taintedWaits`): the owner reads it, an agent
   * does not.
   */
  async getEntry(
    reader: WorkReader,
    entryId: string,
    include: { sources: boolean; history: boolean; exposure: boolean; appliedBy?: boolean },
    spaceId?: string,
  ): Promise<Record<string, unknown>> {
    const { ownerId } = viewerFrom(reader);
    const entry = await this.prisma.wikiEntry.findFirst({
      where: {
        id: entryId,
        ownerId,
        // An entry of a wiki in Trash is the plain 404, as its wiki is (contract `space.trash`).
        space: { deletedAt: null },
        ...(spaceId
          ? { spaceId, OR: [{ tainted: false }, { trust: { in: [...WIKI_VOUCHED_TRUST] } }, { status: { not: 'active' } }] }
          : {}),
      },
      select: ENTRY_SELECT,
    });
    if (!entry) throw new NotFoundException('no such wiki entry');
    const view: Record<string, unknown> = entryView(entry);
    // Expose open pending challenges so sessions can discover challenge opIds for P1 answersChallenge
    // and avoid duplicate challenges.
    const challengeOps = entry.challenged
      ? await this.prisma.wikiChangesetOp.findMany({
          where: {
            entryId, ownerId, op: 'challenge', decision: 'pending',
            ...(await seenAmong(this.prisma, reader, 'wiki_changeset_op', Prisma.sql`c.entry_id = ${entryId}::uuid AND c.op = 'challenge' AND c.decision = 'pending'`)),
          },
          orderBy: [{ changeset: { createdAt: 'asc' } }, { seq: 'asc' }],
          select: { id: true, payload: true, changeset: { select: { createdAt: true } } },
        })
      : [];
    view.openChallenges = challengeOps.map((op) => ({
      opId: op.id,
      reason:
        typeof (op.payload as { reason?: unknown } | null)?.reason === 'string'
          ? (op.payload as { reason: string }).reason
          : '',
      createdAt: op.changeset.createdAt.toISOString(),
    }));
    // The owner's read says where the current revision came from (contract `reviewModes.run.entry`).
    if (include.appliedBy) Object.assign(view, await entryAppliedBy(this.prisma, ownerId, entry));
    if (include.sources) {
      const revision = await this.prisma.wikiEntryRevision.findFirst({
        where: { entryId, ownerId, revision: entry.currentRevision },
        select: { id: true },
      });
      const sources = revision
        ? await this.prisma.wikiSource.findMany({
            where: { revisionId: revision.id, ownerId },
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              kind: true,
              ref: true,
              locator: true,
              quote: true,
              quoteVerified: true,
              state: true,
              tainted: true,
              createdAt: true,
            },
          })
        : [];
      view.sources = sources.map((source) => ({ ...source, createdAt: source.createdAt.toISOString() }));
    }
    if (include.history) {
      const revisions = await this.prisma.wikiEntryRevision.findMany({
        where: { entryId, ownerId },
        orderBy: { revision: 'desc' },
        select: {
          id: true,
          entryId: true,
          revision: true,
          title: true,
          summary: true,
          fields: true,
          topics: true,
          aliases: true,
          anchors: true,
          contentSha256: true,
          authorKind: true,
          authorUserId: true,
          authorSessionId: true,
          changesetOpId: true,
          createdAt: true,
        },
      });
      // `authorToolCallId` stays on the wire, null: no revision ever named one, and the column was dropped (migration 1971).
      view.history = revisions.map((row) => ({ ...row, authorToolCallId: null, createdAt: row.createdAt.toISOString() }));
    }
    if (include.exposure) {
      const exposure = await this.prisma.wikiExposure.findMany({
        where: { entryId, ownerId },
        orderBy: { at: 'desc' },
        take: 100,
        select: { sessionId: true, entryId: true, revision: true, channel: true, at: true },
      });
      view.exposure = exposure.map((row) => ({ ...row, at: row.at.toISOString() }));
    }
    return view;
  }

  /** A space's entries, newest first, filtered by what the page shows. */
  async listEntries(
    reader: WorkReader,
    spaceId: string,
    filter: { kind?: string; status?: string; limit?: number },
  ): Promise<Array<Record<string, unknown>>> {
    const { ownerId } = viewerFrom(reader);
    await this.requireSpace(ownerId, spaceId);
    const take = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const rows = await this.prisma.wikiEntry.findMany({
      where: {
        ownerId,
        spaceId,
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.status ? { status: filter.status } : {}),
        ...(await seenAmong(this.prisma, reader, 'wiki_entry', Prisma.sql`c.owner_id = ${ownerId}::uuid AND c.space_id = ${spaceId}::uuid
          ${filter.kind ? Prisma.sql`AND c.kind = ${filter.kind}` : Prisma.empty} ${filter.status ? Prisma.sql`AND c.status = ${filter.status}` : Prisma.empty}
          ORDER BY c.recorded_at DESC, c.id DESC LIMIT ${take}`)),
      },
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      take,
      select: ENTRY_SELECT,
    });
    return rows.map(entryView);
  }

  /**
   * What waits for the owner: the pending ops of one space, or of every space. A changeset is pending
   * while any op of it waits for its verification too, and one that waits for nothing else is no
   * card of the owner's (contract `states.changeset.note`), so only a changeset holding an op that
   * waits for the owner is listed.
   *
   * A challenge that is maintenance's is not the owner's to-do (`wikiMaintenanceChallenges`): its op is left
   * out, and a changeset that holds nothing else is not listed. `handled` asks for those instead, and for
   * them alone.
   *
   * EVERY OP CARRIES ITS ENTRY'S TITLE (`entryTitle`). An op names its entry by id alone, and the
   * pages' own entry reads are windows — the home's is the 200 newest — so a challenge or a retire of
   * an entry older than that window was a card that said "An entry".
   */
  async listReview(
    reader: WorkReader,
    spaceId?: string,
    options?: { limit?: number; offset?: number; cursor?: string; handled?: boolean },
  ): Promise<Array<Record<string, unknown>>> {
    const { ownerId } = viewerFrom(reader);
    const limit = Math.min(Math.max(options?.limit ?? 100, 1), 200);
    const offset = options?.offset !== undefined && options.offset > 0 ? Math.trunc(options.offset) : 0;
    const rawCursor = options?.cursor?.trim();
    let anchor: { id: string; createdAt: Date } | null = null;
    if (rawCursor) {
      let cursorUuid: string;
      try {
        cursorUuid = toUuid(rawCursor);
      } catch {
        return [];
      }
      anchor = await this.prisma.wikiChangeset.findFirst({
        where: { id: cursorUuid, ownerId },
        select: { id: true, createdAt: true },
      });
      if (!anchor) return [];
    }
    const [handled, autoSpotChecks] = await Promise.all([
      wikiMaintenanceChallenges(this.prisma, ownerId, { spaceId }),
      wikiAutomaticSpotChecks(this.prisma, ownerId, { spaceId }),
    ]);
    const excludedFromOwner = [...handled, ...autoSpotChecks];
    const listed = await this.prisma.wikiChangeset.findMany({
      where: {
        ownerId,
        status: 'pending',
        ops: { some: { decision: 'pending', id: options?.handled ? { in: [...handled] } : { notIn: excludedFromOwner } } },
        // A wiki in Trash waits for nobody (contract `space.trash`): named or not, its changesets are not listed.
        space: { deletedAt: null },
        ...(spaceId ? { spaceId } : {}),
        ...(await seenAmong(this.prisma, reader, 'wiki_changeset', Prisma.sql`c.owner_id = ${ownerId}::uuid AND c.status = 'pending'`)),
        ...(anchor
          ? {
              OR: [
                { createdAt: { lt: anchor.createdAt } },
                { createdAt: anchor.createdAt, id: { lt: anchor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(anchor === null && offset > 0 ? { skip: offset } : {}),
      take: limit,
      select: CHANGESET_SELECT,
    });
    const rows = listed.map((row) => ({
      ...row,
      ops: row.ops.filter((op) => (options?.handled === true ? handled.has(op.id) : !handled.has(op.id) && !autoSpotChecks.has(op.id))),
    }));
    const named = [...new Set(rows.flatMap((row) => row.ops.flatMap((op) => (op.entryId ? [op.entryId] : []))))];
    const entries = named.length === 0
      ? []
      : await this.prisma.wikiEntry.findMany({ where: { ownerId, id: { in: named } }, select: { id: true, title: true } });
    const titles = new Map(entries.map((entry) => [entry.id, entry.title]));
    const hidden = await privateSessions(this.prisma, ownerId, rows.flatMap((row) => (row.sessionId ? [row.sessionId] : [])));
    return rows.map((row) => ({
      ...changesetView(row, titles),
      ...(row.sessionId && hidden.has(row.sessionId) ? { notice: WIKI_PRIVATE_SOURCE_NOTICE } : {}),
    }));
  }

  // ── The three reads the pages ask for (contract `agentSurface.doors.user.routes`) ─────────────

  /**
   * One topic's page: the entries that carry the slug, and the topic's own name when the space has one.
   *
   * THE TOPIC'S NAME IS DERIVED FROM THE SLUG, because nothing in phase 1 writes `wiki_topic`: an
   * entry names its topics by slug alone (`topicsMax` of them), so the slugs in use are the topics
   * that exist, and a row in `wiki_topic` — when phase 2's maintenance run writes one — is what a
   * space has SAID about one of them. `title` therefore prefers the row and falls back to the slug
   * read as words, and `declared` says which of the two the caller got, so a page can show the name
   * it has without pretending the owner chose it.
   *
   * A topic nothing carries is a 404 rather than an empty page: `/wiki/orbit/t/typo` is a link
   * somebody followed, and an empty topic page reads as "this topic has no entries" instead.
   */
  async getTopicView(reader: WorkReader, spaceId: string, slug: string): Promise<Record<string, unknown>> {
    const { ownerId } = viewerFrom(reader);
    await this.requireSpace(ownerId, spaceId);
    const entries = await this.prisma.wikiEntry.findMany({
      where: {
        ownerId, spaceId, topics: { has: slug },
        ...(await seenAmong(this.prisma, reader, 'wiki_entry', Prisma.sql`c.owner_id = ${ownerId}::uuid AND c.space_id = ${spaceId}::uuid
          AND c.topics @> ARRAY[${slug}]::text[] ORDER BY c.valid_from DESC, c.id DESC LIMIT 200`)),
      },
      orderBy: [{ validFrom: 'desc' }, { id: 'desc' }],
      take: 200,
      select: ENTRY_SELECT,
    });
    const declared = await this.prisma.wikiTopic.findFirst({
      where: { ownerId, spaceId, slug },
      select: { title: true, description: true, pathPrefixes: true },
    });
    if (entries.length === 0 && !declared) throw new NotFoundException('no such wiki topic');
    return {
      slug,
      title: declared?.title ?? topicTitleFromSlug(slug),
      description: declared?.description ?? null,
      declared: declared !== null,
      entryCount: entries.length,
      entries: entries.map(entryView),
    };
  }

  /**
   * What changed in this space lately, newest first — the home page's timeline.
   *
   * ONE ROW PER RECORDED OP, which is the only ledger of a change this store keeps: `applyOp` writes
   * a revision for an add or an amend and nothing at all for a retire, a supersede, a reinforce or a
   * challenge, so a feed built from `wiki_entry_revision` would silently omit every retirement in the
   * space. The op row is written for every recorded change whatever its kind, and `decided_at` is
   * when it took effect.
   *
   * NOT `submitChangeset`'s `created_at`: an op that waited in Review for a day changed the wiki when
   * the owner answered it, not when a session proposed it.
   *
   * What is left out is what changed nothing: a pending op (Review shows it, and it may never apply),
   * a rejected one, an expired one, and one withdrawn behind an entry that left active.
   *
   * AN OP A REVIEW MODE APPLIED changed the wiki when it was recorded, so it is dated by its
   * changeset — or, when a verdict applied it, by the verdict — and it is listed while it waits as a
   * spot check too: its effect already stands, and a timeline that dropped every tenth such change
   * until the owner answered its card would be wrong about what the wiki holds. An op still waiting
   * for its verdict changed nothing yet, and is left out like any other pending one.
   *
   * EACH ROW NAMES ITS CHANGESET (contract `reviewModes.run.timeline`): `changesetId`, and the review
   * mode that applied any op of it — so a client folds every run into one row and opens its page by the
   * run's own read (`GET /api/wiki/changesets/:id`), not only a run Review still holds.
   *
   * THE PAGE IS PICKED ON THE TWO COLUMNS IT IS ORDERED BY, and only its rows are joined to what they
   * show. Ordered over the whole join, the sort sat under the joins to `wiki_entry`, where the LIMIT
   * cannot bound it: every listed op of the space went through it with its whole `payload`, and a
   * space of nine thousand ops wrote 4–7 MB of temp file per read. Picked first, it is a top-N heap of
   * `limit` rows, however many ops the space holds.
   */
  async getTimeline(ownerId: string, spaceId: string, limit = 20): Promise<Record<string, unknown>> {
    await this.requireSpace(ownerId, spaceId);
    const rows = await this.prisma.$queryRaw<
      Array<{
        opId: string;
        changesetId: string;
        changesetAppliedByMode: string | null;
        op: string;
        decision: string;
        origin: string;
        authorUserId: string | null;
        appliedByMode: string | null;
        spotCheck: boolean;
        at: Date;
        entryId: string | null;
        title: string | null;
        kind: string | null;
        status: string | null;
        trust: string | null;
        supersededById: string | null;
        supersededByTitle: string | null;
        reason: string | null;
      }>
    >(Prisma.sql`
      SELECT o."id" AS "opId",
             o."changeset_id" AS "changesetId",
             (SELECT CASE WHEN bool_or(x."applied_by_mode" = 'automatic') THEN 'automatic'
                          WHEN bool_or(x."applied_by_mode" = 'tiered') THEN 'tiered' END
                FROM "wiki_changeset_op" x
               WHERE x."changeset_id" = o."changeset_id" AND x."owner_id" = o."owner_id") AS "changesetAppliedByMode",
             o."op" AS "op",
             o."decision" AS "decision",
             c."origin" AS "origin",
             (SELECT r."author_user_id" FROM "wiki_entry_revision" r
               WHERE r."entry_id" = e."id" AND r."owner_id" = o."owner_id" AND r."changeset_op_id" = o."id"
               ORDER BY r."revision" DESC LIMIT 1) AS "authorUserId",
             o."applied_by_mode" AS "appliedByMode",
             o."spot_check" AS "spotCheck",
             CASE WHEN o."applied_by_mode" IS NULL THEN o."decided_at" ELSE COALESCE(o."verified_at", c."created_at") END AS "at",
             e."id" AS "entryId",
             e."title" AS "title",
             e."kind" AS "kind",
             e."status" AS "status",
             e."trust" AS "trust",
             e."superseded_by_id" AS "supersededById",
             successor."title" AS "supersededByTitle",
             o."payload"->>'reason' AS "reason"
        FROM (
          SELECT p."id",
                 CASE WHEN p."applied_by_mode" IS NULL THEN p."decided_at" ELSE COALESCE(p."verified_at", pc."created_at") END AS "at"
            FROM "wiki_changeset_op" p
            JOIN "wiki_changeset" pc ON pc."id" = p."changeset_id" AND pc."owner_id" = p."owner_id"
           WHERE p."owner_id" = ${ownerId}::uuid
             AND pc."space_id" = ${spaceId}::uuid
             AND (
               (p."decision" IN ('accepted', 'edited', 'auto_applied') AND p."decided_at" IS NOT NULL)
               OR (p."spot_check" AND p."decision" = 'pending')
             )
           ORDER BY "at" DESC, p."id" DESC
           LIMIT ${Math.min(Math.max(limit, 1), 100)}::int
        ) page
        JOIN "wiki_changeset_op" o ON o."id" = page."id"
        JOIN "wiki_changeset" c ON c."id" = o."changeset_id" AND c."owner_id" = o."owner_id"
        LEFT JOIN "wiki_entry" e
          ON e."id" = COALESCE(o."result_entry_id", o."entry_id") AND e."owner_id" = o."owner_id"
        LEFT JOIN "wiki_entry" successor
          ON successor."id" = e."superseded_by_id" AND successor."owner_id" = e."owner_id"
       ORDER BY "at" DESC, o."id" DESC
    `);
    return {
      items: rows.map((row) => ({
        opId: row.opId,
        changesetId: row.changesetId,
        changesetAppliedByMode: row.changesetAppliedByMode,
        op: row.op,
        decision: row.decision,
        origin: row.origin,
        authorUserId: row.authorUserId,
        appliedByMode: row.appliedByMode,
        spotCheck: row.spotCheck,
        at: row.at.toISOString(),
        entryId: row.entryId,
        title: row.title,
        kind: row.kind,
        status: row.status,
        trust: row.trust,
        supersededById: row.supersededById,
        supersededByTitle: row.supersededByTitle,
        reason: row.reason,
      })),
    };
  }

  /**
   * One space, with what the home page reads about its use when it asks for it.
   *
   * A QUERY PARAMETER ON THE ROUTE THAT ALREADY EXISTS rather than a route of its own: `usage` is
   * four aggregates over `wiki_exposure`, which the space document itself never pays for, and
   * `include` is the idiom `GET /wiki/entries/:id` already spells its optional reads with.
   *
   * THE WINDOW IS WHAT MAKES THE NUMBER SAY "this week" — the design's read is a rolling one, and the
   * exposure table is append-only, so an unwindowed count would be a lifetime total wearing a weekly
   * label.
   */
  async getSpaceView(reader: WorkReader, spaceId: string, include: { usage: boolean }): Promise<Record<string, unknown>> {
    const space = await this.requireSpace(viewerFrom(reader).ownerId, spaceId);
    if (!include.usage) return space;
    return { ...space, usage: await this.spaceUsage(reader, spaceId, WIKI_USAGE_WINDOW_DAYS) };
  }

  /** What the space's entries were read for in the last `days`. See {@link getSpaceView}. */
  private async spaceUsage(reader: WorkReader, spaceId: string, days: number): Promise<Record<string, unknown>> {
    const { ownerId } = viewerFrom(reader);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.wikiExposure.findMany({
      where: { ownerId, at: { gte: since }, entry: { spaceId } },
      select: { entryId: true, sessionId: true, channel: true, at: true },
    });
    const sessions = new Set<string>();
    // A search writes one row per entry it returned, all with one `at` (`exposureRules.reads`): those rows
    // are one search here, and each entry still counts it below.
    const searches = new Set<string>();
    const byEntry = new Map<string, { total: number; pushed: number; searched: number; fetched: number }>();
    let gets = 0;
    for (const row of rows) {
      if (row.channel === 'search') searches.add(`${row.sessionId}:${row.at.getTime()}`);
      if (row.channel === 'get') gets += 1;
      if (row.channel === 'push' && row.sessionId) sessions.add(row.sessionId);
      const entry = byEntry.get(row.entryId) ?? { total: 0, pushed: 0, searched: 0, fetched: 0 };
      entry.total += 1;
      if (row.channel === 'push') entry.pushed += 1;
      if (row.channel === 'search') entry.searched += 1;
      if (row.channel === 'get') entry.fetched += 1;
      byEntry.set(row.entryId, entry);
    }
    const ranked = [...byEntry].sort((a, b) => b[1].total - a[1].total || (a[0] < b[0] ? -1 : 1)).slice(0, 50);
    const ids = ranked.map(([id]) => id);
    const titles = await this.prisma.wikiEntry.findMany({
      where: { ownerId, id: { in: ids }, ...(await seenAmong(this.prisma, reader, 'wiki_entry', Prisma.sql`c.id = ANY(${ids}::uuid[])`)) },
      select: { id: true, title: true },
    });
    const titleById = new Map(titles.map((entry) => [entry.id, entry.title]));
    return {
      days,
      sessionsPushed: sessions.size,
      searches: searches.size,
      gets,
      entries: ranked.map(([entryId, counts]) => ({
        entryId,
        title: titleById.get(entryId) ?? null,
        ...counts,
      })),
    };
  }
}

// ── Shape checks (contract `refusals.WIKI_SCHEMA`) ──────────────────────────────────────────────

const OP_KEYS: Readonly<Record<WikiOp, readonly string[]>> = {
  add: ['op', 'entry', 'sources'],
  reinforce: ['op', 'entryId', 'sources'],
  amend: ['op', 'entryId', 'baseRevision', 'changes', 'sources', 'answersChallenge'],
  supersede: ['op', 'entryId', 'baseRevision', 'entry', 'sources', 'answersChallenge'],
  retire: ['op', 'entryId', 'baseRevision', 'reason', 'sources', 'answersChallenge'],
  challenge: ['op', 'entryId', 'reason', 'sources'],
};

/** Every field that failed, named by path, exactly as the contract's WIKI_SCHEMA reports them. */
export function shapeErrors(raw: unknown, seq: number): WikiFieldError[] {
  const at = (path: string): string => `ops[${seq}].${path}`;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return [{ path: at(''), message: 'must be an object' }];
  }
  const op = raw as Record<string, unknown>;
  const name = op.op;
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(OP_KEYS, name)) {
    return [{ path: at('op'), message: `must be one of ${Object.keys(OP_KEYS).join(', ')}` }];
  }
  const kind = name as WikiOp;
  const errors: WikiFieldError[] = [];
  for (const key of Object.keys(op)) {
    if (!OP_KEYS[kind].includes(key)) errors.push({ path: at(key), message: 'is not a field here' });
  }
  const requiredId = (): void => {
    if (typeof op.entryId !== 'string' || op.entryId.trim() === '') {
      errors.push({ path: at('entryId'), message: 'is required' });
    } else if (!isDecodableId(op.entryId)) {
      // Either spelling of a public id is taken, so anything else is a value no entry row could have.
      errors.push({ path: at('entryId'), message: 'names no entry: hand back the id this door gave you' });
    }
  };
  const requiredReason = (): void => {
    if (typeof op.reason !== 'string' || op.reason.trim() === '') {
      errors.push({ path: at('reason'), message: 'is required' });
    } else if (lengthOf(op.reason) > WIKI_LIMITS.fieldTextMaxChars) {
      errors.push({ path: at('reason'), message: `must be at most ${WIKI_LIMITS.fieldTextMaxChars} characters` });
    }
  };
  const requiredBase = (): void => {
    if (typeof op.baseRevision !== 'number' || !Number.isInteger(op.baseRevision) || op.baseRevision < 1) {
      errors.push({ path: at('baseRevision'), message: 'is required: the revision this was written against' });
    }
  };
  switch (kind) {
    case 'add':
      errors.push(...validateWikiEntryDraft(op.entry, at('entry')));
      break;
    case 'supersede':
      requiredId();
      requiredBase();
      errors.push(...validateWikiEntryDraft(op.entry, at('entry')));
      break;
    case 'amend': {
      requiredId();
      requiredBase();
      if (op.changes === null || op.changes === undefined) {
        errors.push({ path: at('changes'), message: 'is required' });
      } else if (typeof op.changes !== 'object' || Array.isArray(op.changes)) {
        errors.push({ path: at('changes'), message: 'must be an object' });
      } else {
        for (const key of Object.keys(op.changes as object)) {
          if (!['title', 'summary', 'fields', 'topics', 'aliases', 'anchors'].includes(key)) {
            errors.push({ path: at(`changes.${key}`), message: 'is not a field here' });
          }
        }
      }
      break;
    }
    case 'retire':
      requiredId();
      requiredBase();
      requiredReason();
      break;
    case 'challenge':
      requiredId();
      requiredReason();
      break;
    case 'reinforce':
      requiredId();
      if (!Array.isArray(op.sources) || op.sources.length === 0) {
        errors.push({ path: at('sources'), message: 'is required: a reinforce adds sources and nothing else' });
      }
      break;
  }
  if (op.sources !== undefined && op.sources !== null) {
    errors.push(...validateWikiSources(op.sources, at('sources')));
  }
  return errors;
}

/** The checks that need the entry's kind: what an amend may change, and whether it may change it at all. */
function amendErrors(
  kind: WikiEntryKind | null,
  op: WikiOp,
  raw: Record<string, unknown>,
  allowUnamendable: false | 'topicsOnly' | 'restoration' = false,
): WikiFieldError[] {
  if (op !== 'amend') return [];
  if (kind === null) return [];
  if (!(kind in KIND_SPECS)) return [{ path: 'ops.entryId', message: 'this entry is not one a phase-1 door writes' }];
  const spec = KIND_SPECS[kind as WikiKind];
  const allowed = allowUnamendable === 'restoration'
    || (allowUnamendable === 'topicsOnly' && Object.keys(raw.changes as object).every((key) => key === 'topics'));
  if (!spec.amendable && !allowed) return [{ path: 'ops.amend', message: `a ${kind} is only ever superseded, never rewritten` }];
  return validateWikiEntryChanges(raw.changes, kind as WikiKind, 'ops.changes');
}

/** Does this op have to cite a source? A non-owner claim that cannot be cited is not ready (§4.3). */
function requiresSource(op: WikiOp, principal: WikiPrincipal): boolean {
  if (principal.origin === 'owner') return false;
  return op === 'add' || op === 'amend' || op === 'supersede' || op === 'reinforce';
}

/**
 * Tiered's reading of what an add or an amend leaves (contract `reviewModes.tiered`), for
 * `wikiTieredBasis`.
 *
 * The owner's words count only with a verified quote. An add's anchors have never been checked; an
 * amend keeps its entry's last check only when it leaves the anchors alone. And a recipe's verify
 * command is re-run by a maintenance run that reports nothing back yet, so no recipe is
 * machine-verified until one does: that reading is `false`, stated here rather than left out, so the
 * report has one place to land.
 */
function tieredBasisOf(
  kind: WikiEntryKind,
  target: { anchorState: string } | null,
  changes: unknown,
  sources: readonly ResolvedSource[],
): WikiTieredBasis | null {
  const reanchored = changes !== null && typeof changes === 'object' && (changes as Record<string, unknown>).anchors !== undefined;
  return wikiTieredBasis({
    kind,
    ownerWords: sources.some((source) => source.ownerWords && source.quoteVerified),
    anchorState: target && !reanchored ? (target.anchorState as WikiAnchorState) : 'unchecked',
    sessions: new Set(sources.map((source) => source.sessionId).filter((id): id is string => id !== null)).size,
    recipeVerified: false,
  });
}

/**
 * Would applying this op pass the circuit breaker (contract `reviewModes.floors.circuitBreaker`)?
 *
 * What is counted is the distinct entries the mode changes in the changeset — every add is a new
 * one, an amend of an entry already changed here is not — against the active entries the space held
 * when the changeset began. Below `breakerMinActiveEntries` there is no breaker at all.
 */
function breakerTrips(budget: ChangesetBudget, amendedEntryId: string | null): boolean {
  if (amendedEntryId !== null && budget.changedByMode.has(amendedEntryId)) return false;
  if (budget.activeAtStart < WIKI_REVIEW_RULES.breakerMinActiveEntries) return false;
  return (budget.changedByMode.size + 1) * 100 > budget.activeAtStart * WIKI_REVIEW_RULES.breakerMaxChangedPercent;
}

/**
 * The circuit breaker's reading as a changeset begins, as a dry run answers it (contract `refusalRules.dryRun`):
 * the active entries it is counted against, the entries already changed through the mode — for a maintenance
 * run's changeset, by the run's earlier changesets — and how many more distinct entries the mode may change:
 * `breakerTrips` lets exactly that many through and refuses the next. `remaining` is null where no op is held to
 * the breaker: in a Manual space, for the owner's own write, and below `breakerMinActiveEntries`.
 */
function breakerReading(budget: ChangesetBudget, origin: WikiChangesetOrigin): WikiBreakerReading {
  const bounded = budget.mode !== 'manual' && origin !== 'owner'
    && budget.activeAtStart >= WIKI_REVIEW_RULES.breakerMinActiveEntries;
  const allowed = Math.floor((budget.activeAtStart * WIKI_REVIEW_RULES.breakerMaxChangedPercent) / 100);
  return {
    scope: budget.breakerScope,
    activeAtStart: budget.activeAtStart,
    changed: budget.changedByMode.size,
    remaining: bounded ? Math.max(0, allowed - budget.changedByMode.size) : null,
  };
}

/** The op's sources as submitted. */
function rawOpSources(op: Record<string, unknown>): unknown[] {
  return Array.isArray(op.sources) ? op.sources : [];
}

/**
 * The changesets a verification caller proposed (contract `reviewModes.verification.who`): a
 * session's own, the ones the server's maintenance run recorded (its wiki job), or — for the one-off
 * import, which has no session — the ones of its origin that name none. Nothing else is found, so
 * another caller's op is the same 404 as one that does not exist.
 */
function proposerScope(principal: WikiPrincipal): Prisma.WikiChangesetWhereInput {
  if (principal.sessionId !== null) return { sessionId: principal.sessionId };
  if (principal.jobId) return { sessionId: null, jobId: principal.jobId };
  return { sessionId: null, origin: principal.origin };
}

/**
 * A session that has ended (contract `reviewModes.verification.adoption.who`): its run succeeded, failed
 * or was cancelled, or it was completed or deleted. What it proposed and left waiting for a verdict is
 * nobody's to verify but a maintenance run's that adopts it.
 */
const ENDED_SESSION: Prisma.SessionWhereInput = {
  OR: [releasedFilter(), { completedAt: { not: null } }, { deletedAt: { not: null } }],
};

/**
 * A wiki job that has ended (contract `reviewModes.verification.adoption.who`, `maintenance.job.server.verify`): it
 * succeeded, failed or was cancelled. What its run proposed and left waiting for a verdict is nobody's to verify but
 * the space's next server maintenance run's, which adopts it.
 */
const ENDED_JOB = ['succeeded', 'failed', 'cancelled'] as const;

/**
 * Whether the caller adopts as the server's own maintenance run — a wiki job's principal, with no session — rather
 * than as a session's run on the runner door before P11, whose adoption took ended sessions' ops alone.
 */
function adoptsAsJob(principal: WikiPrincipal): boolean {
  return principal.sessionId === null && !!principal.jobId;
}

/**
 * One verdict, checked for the shape the contract gives it (`reviewModes.verification.report`) before
 * anything is read: a verdict the service cannot read is refused WIKI_SCHEMA, naming the field.
 */
function verdictInput(raw: unknown, index: number): VerdictInput {
  const at = (field: string): string => `verdicts[${index}].${field}`;
  const schema = (field: string, message: string): never => {
    throw new VerdictRefusal(400, `${at(field)} ${message}`, 'WIKI_SCHEMA');
  };
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return schema('', 'must be an object');
  const value = raw as Record<string, unknown>;
  if (typeof value.opId !== 'string' || !isDecodableId(value.opId)) return schema('opId', 'names no op: hand back the opId the list gave');
  const verdict = value.verdict;
  if (typeof verdict !== 'string' || !(WIKI_VERIFICATION_VERDICTS as readonly string[]).includes(verdict)) {
    return schema('verdict', `must be one of ${WIKI_VERIFICATION_VERDICTS.join(', ')}`);
  }
  if (typeof value.reason !== 'string' || value.reason.trim() === '') return schema('reason', 'is required: the verifier\'s reason, in one sentence');
  if (lengthOf(value.reason.trim()) > WIKI_REVIEW_RULES.verificationReasonMaxChars) {
    return schema('reason', `must be at most ${WIKI_REVIEW_RULES.verificationReasonMaxChars} characters`);
  }
  if (typeof value.model !== 'string' || value.model.trim() === '') return schema('model', 'is required: the model that gave the verdict');
  if (lengthOf(value.model.trim()) > WIKI_REVIEW_RULES.verificationModelMaxChars) {
    return schema('model', `must be at most ${WIKI_REVIEW_RULES.verificationModelMaxChars} characters`);
  }
  const duplicateOf = value.duplicateOf;
  if (verdict === 'duplicate') {
    if (typeof duplicateOf !== 'string' || !isDecodableId(duplicateOf)) {
      return schema('duplicateOf', 'is required for a duplicate: the id of the entry it duplicates');
    }
  } else if (duplicateOf !== undefined && duplicateOf !== null) {
    return schema('duplicateOf', 'names what a duplicate duplicates, and this verdict is not one');
  }
  return {
    opId: value.opId,
    verdict: verdict as WikiVerificationVerdict,
    reason: value.reason,
    model: value.model,
    ...(verdict === 'duplicate' ? { duplicateOf: duplicateOf as string } : {}),
  };
}

/**
 * Whether the verdict recorded on an op rejected it as a duplicate: a duplicate verdict, or an adopted add
 * its live twin took whatever its verdict said (`verification.adoption.twin`). Decided the moment it was
 * verified, as a verdict decides — an owner's later rejection of the entry, for whatever reason, is not it.
 */
function verdictDuplicated(op: { decisionReason: string | null; decidedAt: Date | null; verifiedAt: Date | null }): boolean {
  return op.decisionReason === 'duplicate' && op.decidedAt !== null && op.decidedAt.getTime() === op.verifiedAt?.getTime();
}

/** What a verdict recorded earlier did, for its replay. */
function verdictStatus(
  op: string,
  verdict: WikiVerificationVerdict,
  decision: string,
  duplicated: boolean,
): 'applied' | 'rejected' | 'reinforced' | 'conflict' {
  if (decision === 'conflict') return 'conflict';
  if (op === 'retire' || op === 'supersede') {
    return decision === 'rejected' ? 'rejected' : 'applied';
  }
  if (verdict === 'duplicate' || duplicated) return 'reinforced';
  // An unsupported verdict about records nobody could read applied its op as unreviewed.
  return verdict === 'unsupported' && decision === 'rejected' ? 'rejected' : 'applied';
}

/** A text cut to at most `max` characters, counted the way the schema's CHECK counts them. */
function cutTo(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join('');
}

/** An entry's content with nothing in it, for an amend whose entry could not be read. */
function emptyContent(): { title: string; summary: string; fields: unknown; topics: string[]; aliases: string[]; anchors: unknown } {
  return { title: '', summary: '', fields: {}, topics: [], aliases: [], anchors: [] };
}

/** Whether a value is an id this tree can decode — either spelling, and nothing else. */
function isDecodableId(value: string): boolean {
  try {
    toUuid(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * A cited record's id, as a caller may have spelled it: either spelling decodes, and anything else is
 * null — never the value as it came, which a uuid column answers with an error (P2007) rather than with
 * no row. A `commit` names a sha, not a row, and is read without this.
 */
function rowIdOf(ref: string): string | null {
  try {
    return toUuid(ref);
  } catch {
    return null;
  }
}

// ── Redaction (§10.2) ───────────────────────────────────────────────────────────────────────────

/**
 * A submission with every credential taken out of it: the shapes the shared redactor knows, and the
 * owner's own `workspace.env` values replaced wherever they appear verbatim. The fields it changed are
 * named, because the review card shows that the text is not quite what the agent wrote.
 */
export function redactOp(
  op: Record<string, unknown>,
  literals: readonly string[],
): { value: Record<string, unknown>; changed: boolean; fields: string[] } {
  const fields: string[] = [];
  const walk = (value: unknown, path: string): unknown => {
    if (typeof value === 'string') {
      const { text, redacted } = redactSecrets(value, { literals });
      if (redacted) fields.push(path);
      return text;
    }
    if (Array.isArray(value)) return value.map((entry, index) => walk(entry, `${path}[${index}]`));
    if (value !== null && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
        out[key] = walk(entry, path === '' ? key : `${path}.${key}`);
      }
      return out;
    }
    return value;
  };
  const value = walk(op, '') as Record<string, unknown>;
  return { value, changed: fields.length > 0, fields };
}

// ── The last few pieces ─────────────────────────────────────────────────────────────────────────

/** A draft as it is about to be written. */
function preparedDraft(entry: Record<string, unknown>): PreparedDraft {
  return {
    kind: draftKind(entry) as WikiKind,
    title: entry.title as string,
    summary: entry.summary as string,
    fields: entry.fields,
    topics: (entry.topics ?? []) as string[],
    aliases: (entry.aliases ?? []) as string[],
    anchors: (entry.anchors ?? []) as WikiAnchorInput[],
  };
}

/** A draft with a set of changes applied over it: each key given replaces that key, the rest carry over. */
function mergeDraft(entry: Record<string, unknown>, changes: WikiEntryChanges): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...entry };
  for (const key of ['title', 'summary', 'fields', 'topics', 'aliases', 'anchors'] as const) {
    if (changes?.[key] !== undefined) merged[key] = changes[key];
  }
  return merged;
}

/** The content an amend leaves in place: each key the changes give replaces that key whole. */
function mergeChanges(
  target: { title: string; summary: string; fields: unknown; topics: string[]; aliases: string[]; anchors: unknown },
  payload: Record<string, unknown>,
): Omit<PreparedDraft, 'kind'> {
  // Two shapes reach here and they are one thing: an amend, whose changes are under `changes`, and the
  // owner's edit in Review, which IS the changes (`effectPolicy.decide.edit`).
  const changes = ((payload.changes ?? payload) ?? {}) as WikiEntryChanges;
  return {
    title: (changes.title ?? target.title) as string,
    summary: (changes.summary ?? target.summary) as string,
    fields: changes.fields ?? target.fields,
    topics: (changes.topics ?? target.topics) as string[],
    aliases: (changes.aliases ?? target.aliases) as string[],
    anchors: (changes.anchors ?? target.anchors) as WikiAnchorInput[],
  };
}

/** Does an amend give the anchors anew? Its changes read the way `mergeChanges` reads them. */
function changedAnchors(payload: Record<string, unknown>): boolean {
  const changes = ((payload.changes ?? payload) ?? {}) as WikiEntryChanges;
  return changes.anchors !== undefined;
}

/** The answer an out-of-date compare-and-set gets: the current revision, and a diff of the two. */
function revisionConflict(seq: number, current: EntryRow, baseRevision: number, payload: Record<string, unknown>): WikiOpOutcome {
  const now: WikiEntryChanges = {
    title: current.title,
    summary: current.summary,
    fields: current.fields as unknown as WikiEntryChanges['fields'],
    topics: current.topics,
    aliases: current.aliases,
    // As a proposer writes them: an amend built from this answer is refused a `check` it never wrote.
    anchors: anchorsWithoutChecks(current.anchors),
  };
  return {
    seq,
    status: 'conflict',
    entryId: current.id,
    baseRevision,
    currentRevision: current.currentRevision,
    current: now,
    diff: contentDiff(payload, now),
  };
}

/** What would change, one line per key. Enough for a caller to see it is not what it wrote against. */
function contentDiff(payload: Record<string, unknown>, current: WikiEntryChanges): string {
  // The keys the op wanted to change, read the way `mergeChanges` reads them: under `changes` for an
  // amend, and at the top level for the owner's edit in Review.
  const proposed = ((payload.changes ?? payload) ?? {}) as Record<string, unknown>;
  const lines: string[] = [];
  for (const key of ['title', 'summary', 'fields', 'topics', 'aliases', 'anchors'] as const) {
    if (proposed[key] === undefined) continue;
    const from = JSON.stringify(proposed[key]);
    const to = JSON.stringify(current[key]);
    if (from !== to) lines.push(`- ${key}: ${from}\n+ ${key}: ${to}`);
  }
  return lines.join('\n');
}

/**
 * The outcome of an op recorded earlier, read back for an idempotent replay.
 *
 * An op the owner has since decided goes on saying what it did when it was recorded: an op that
 * applied then is `applied`, and one that waited was `pending` — the recorded answer of THAT request.
 * `decision` carries what the op has since become, for a client that wants to know; a client that
 * ignores it sees the answer it already had.
 */
function recordedOutcomes(changeset: ChangesetRow): WikiOpOutcome[] {
  return changeset.ops.map((op) => {
    const similar = op.similar as unknown as WikiSimilar[];
    const decided = op.decision === 'pending' ? undefined : op.decision;
    // An op an Automatic space sent to its verification was pending when it was recorded, waiting for
    // that and not for the owner — whatever its verdict has made of it since.
    if (op.decision === 'verifying' || op.verificationVerdict !== null) {
      return {
        seq: op.seq,
        status: 'pending',
        opId: op.id,
        entryId: op.resultEntryId ?? op.entryId,
        similar,
        waitsFor: 'verification',
        ...(op.decision === 'verifying' ? {} : { decision: op.decision }),
      } as WikiOpOutcome;
    }
    // An op a review mode applied was applied when it was recorded, a spot check's included, whatever
    // the owner has made of it since.
    const waited = op.appliedByMode === null
      && (op.decision === 'pending' || op.decision === 'rejected' || op.decision === 'expired' || op.decision === 'withdrawn' || op.decision === 'conflict');
    if (waited) {
      return { seq: op.seq, status: 'pending', opId: op.id, entryId: op.resultEntryId ?? op.entryId, similar, ...(decided ? { decision: decided } : {}) } as WikiOpOutcome;
    }
    return {
      seq: op.seq,
      status: 'applied',
      opId: op.id,
      entryId: op.resultEntryId ?? op.entryId,
      revision: op.resultRevision,
      similar,
      ...(decided ? { decision: decided } : {}),
    } as WikiOpOutcome;
  });
}
