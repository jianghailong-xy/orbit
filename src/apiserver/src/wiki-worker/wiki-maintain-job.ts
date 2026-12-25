import {
  listStaleMachineCandidates,
  openWikiChallenges,
  openWikiSpotChecks,
  readOpenWikiChallenges,
  readOpenWikiSpotChecks,
  researchWikiChallenge,
  researchWikiSpotCheck,
  researchWikiStaleness,
  unansweredWikiChallenge,
  unansweredWikiSpotCheck,
  unansweredWikiStaleness,
  type ChallengeSnapshot,
  type WikiStalenessCandidate,
  type WikiStalenessResearch,
} from './wiki-challenge-research';
import { challengeSnapshotOf, type RepoGrepAnswer } from './wiki-challenge-evidence';
import { createHash } from 'node:crypto';
import { HttpException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  WIKI_ANCHOR_RULES,
  WIKI_CHALLENGE_TRIAGE,
  WIKI_STALENESS_SWEEP,
  WIKI_BACKFILL,
  WIKI_DOCS_BUILD_JOB,
  WIKI_MAINTAIN_JOB,
  WIKI_MAINTENANCE_JOB,
  WIKI_REPO_OPS,
  WIKI_REVIEW_RULES,
  wikiMaintenanceRunSessions,
  type WikiDossier,
  type WikiDossierNotes,
  type WikiMaintenanceClaimsReport,
  type WikiPlanTopic,
  type WikiRepoOpKind,
  type WikiReviewMode,
  type WikiVerificationItem,
} from '@orbit/shared';
import { classifyTransactionFault } from '../common/transaction-retry';
import type { PrismaService } from '../prisma/prisma.service';
import { anchorCheckRefs, anchorDiffNames, anchorGitPath, listWikiAnchorsForJob, storedAnchors, type WikiAnchorDiffNames, type WikiAnchorProof } from '../wiki/wiki-anchors';
import { wikiMaintenanceRunChanges } from '../wiki/wiki-maintenance-breaker';
import { gatherDocMaterial, storedSessionCondition, type StoredSessionCondition } from '../wiki/wiki-docs-material';
import { wikiDocsAffected } from '../wiki/wiki-docs-affected';
import type { WikiDocs } from '../wiki/wiki-docs';
import { ownerEnvLiterals } from '../wiki/wiki-dossier';
import { redactSecrets } from '../common/secret-redaction';
import { encodeCursorToken, type WikiBackfillSession, type WikiMaintenance } from '../wiki/wiki-maintenance';
import { finishWikiBackfillJob, finishWikiMaintenanceJob } from '../wiki/wiki-maintenance-run';
import { stripNul } from '../runner-api/strip-nul';
import type { WikiPlans } from '../wiki/wiki-plan';
import { WikiRefusalError, type WikiPrincipal, type WikiService } from '../wiki/wiki.service';
import {
  isWikiJobCancellation, WikiJobContentError, WikiJobInfraError, WikiModelAnswerLooped, WikiModelRequestServerFailed, type WikiJobContext, type WikiJobRunner,
} from './wiki-job-executor';
import { readWikiJobCarry, wikiJobCarryWriter, writeWikiJobCarry } from './wiki-jobs';
import { wikiJobModelCalls, wikiModelRequestsAsked, type WikiModelRequestCall } from './wiki-model-queue';
import { WikiModelWaitCancelled } from './wiki-model-queue.service';
import {
  buildWikiMaintainOps,
  mergeWikiMaintainBuilt,
  wikiMaintainBatchSize,
  wikiMaintainBreakerHold,
  wikiMaintainLines,
  wikiMaintainOffTopic,
  wikiMaintainOutcomeAt,
  wikiMaintainParallel,
  wikiMaintainCheckClaims,
  wikiMaintainPrompt,
  wikiMaintainRemaining,
  wikiMaintainRetrySuffix,
  wikiMaintainTopicOrder,
  wikiMaintainTopicsOf,
  WIKI_MAINTAIN_CLAIMS_SYSTEM_PROMPT,
  WIKI_MAINTAIN_SYSTEM_PROMPT,
  type WikiMaintainClaimsRun,
  type WikiMaintainBatch,
  type WikiMaintainOp,
  type WikiMaintainRepoGate,
  type WikiMaintainTopic,
} from './wiki-maintain';
import {
  assembleWikiMaintainProposal,
  parseWikiMaintainProposal,
  wikiMaintainPlanOf,
  wikiMaintainProposalPaths,
  wikiMaintainProposalPrompt,
  wikiMaintainProposalRedo,
  WIKI_MAINTAIN_PROPOSAL,
  type WikiMaintainPlanRead,
  type WikiMaintainProposalItem,
  type WikiNewDesignDoc,
  type WikiUnplacedEntry,
} from './wiki-maintain-plan';
import { cutRunes, parseWikiImportAnswer, WikiImportRepo, wikiImportIsObject } from './wiki-import-extract';
import { type WikiPlanSnapshotIndex } from './wiki-plan-repo';
import {
  WIKI_REPO_PROBE,
  WIKI_REPO_UPGRADE_TO_READ_FOLDERS,
  WIKI_REPO_WRONG_REPOSITORY_REASONS,
  wikiRepoDetail,
  wikiRepoFolderDetail,
  wikiRepoFailureReason,
  wikiRepoReasonIsPremise,
  type WikiAnchorCheckInput,
  type WikiAnchorDueEntry,
  type WikiRepoFileRead,
  type WikiRepoSnapshotSource,
  type WikiRepoTier,
  type WikiRepoTierReason,
} from '@orbit/shared';
import {
  readWikiRepoFiles,
  readWikiRepoReadiness,
  readWikiRepoSnapshot,
  waitForWikiRepoOp,
  wikiRepoStepsCanRun,
  WikiRepoOpRefused,
  WikiRepoReadFailed,
  WikiRepoOpWaitCancelled,
  WikiRepoOpWaitTimedOut,
  type WikiRepoOps,
  type WikiRepoOpWait,
  type WikiRepoOpWake,
  wikiRepoFileText,
  wikiRepoSnapshotSkipSha,
} from './wiki-repo-ops';
import {
  carryWikiDocsSection,
  mergeWikiDocsBuild,
  WikiDocsCallFailed,
  WikiDocsWriteRefused,
  runWikiDocsBuild,
  type WikiDocsBuildCarry,
  type WikiDocsBuildSummary,
  type WikiDocsStoredSection,
  type WikiDocsWriteAnswer,
  type WikiDocsWriteRequest,
} from './wiki-docs-build';
import { WikiDocsSnapshotRepo } from './wiki-docs-build-job';
import { wikiPlanDocPaths, wikiDocCleanPath, wikiDocRepoPieces, type WikiDocShown, type WikiDocPiece, type WikiDocsPlanDoc } from './wiki-docs-writer';
import { verifyWikiOps } from './wiki-verify-job';
import type { WikiVerifyRepoEvidence } from './wiki-verify';

/**
 * The `maintain` job (contracts/wiki.contract.json `jobs.kindRuns.maintain`, `maintenance.job.server`;
 * design §5 and §8, P8): a space's Wiki maintenance run, done by the wiki-worker with the deployment's
 * System model in place of the provider a maintenance session ran on before P11, and with the space's runner
 * only for the repository operations it cannot do itself.
 *
 * WHAT IT IS, IN THE RUNNER'S OWN ORDER (`src/runner-go/wiki_maintain.go`, which did this until P11). It
 * reads where the run starts and the space's snapshot of origin/main (one `wiki_repo_op`), reads the
 * dossiers since the cursor up to the position the run expects, asks the model about each one — one request
 * per dossier through the queue, four in flight at most — checks every entry against its dossier and the
 * snapshot, asks once more with the reasons the first answer was refused, checks in a pass of its own what the
 * sessions' agents wrote to their memory (`checkClaimsAll`), proposes the ones that hold up by
 * topic in batches of thirty with a dry run first and the run's circuit breaker holding back what does not
 * fit, moves the cursor past the sessions whose ops it recorded, verifies its own ops twice and then adopts
 * what ended sessions left waiting, re-checks the anchors through the runner, and writes again only the
 * sections of the confirmed plan's documents that its facts and origin/main touched. It writes its report
 * with the token spend, ends the run, and asks the one entry the owner's decision of 2026-10-08 names for
 * the articles a successful run owes (`queueWikiArticlesAfterRun`).
 *
 * A SPACE THAT IS BEHIND WRITES NO DOCUMENT: a run made while the space was catching up skips the documents
 * and the plan proposal whole, as the runner's did.
 *
 * HOW IT FAILS (§5.5). A failure of the platform — the runner away, a read or a request past its limit, the
 * database closing or refusing a unit of work under the run (P2028, `asStop`), the worker stopping — is
 * thrown as infra: the job is tried again on the backoff and NOTHING is counted against
 * the space's streak. A failure of the work — the model's answers, the server's refusals — ends the run
 * through its finish (`finishWikiMaintenanceJob`), which counts it, so three in a row tell the owner, and the job
 * fails as content.
 * Every call is a breakpoint: the pair `(step, unit)` is a request's identity, so a replayed job reuses the
 * answers it already has — and asks what it asked, from the case file kept with each question, however the session
 * went on since (`maintenance.job.server.replay`).
 *
 * WHAT IT DOES NOT DO. It asks no provider: the System model's address and key live in this process, and
 * nothing about a space's pinned provider is read. It makes no task and starts no session.
 *
 * A BACKFILL READS THE SESSIONS IT WAS GIVEN (contract `maintenance.job.server.backfill`, docs/wiki-memory-claims-design.md
 * §5). A job whose input names sessions reads no page of the cursor's: it checks what those sessions' agents wrote, from their
 * writes or from the imported notes named for them, in the pass above, and nothing else is asked of the model: these sessions'
 * extraction is the ordinary run's, which has read most of them already, and asking again is mostly new entries on an agent's
 * word. The self-check, the breaker, the proposals, the verdicts and the anchors are the ones above. It moves no cursor, writes
 * no document, owes no articles and records no dossier, whose hash says what the extraction has read (`WikiMaintenance.namedDossiers`).
 * It carries no pipeline either: with no cursor behind it, a replay reads the same sessions again and meets its own requests
 * and its own changesets, each under the identity the first attempt made it with.
 *
 * THE REPORT IS THE WHOLE RUN'S (contract `jobs.carry`). A replay — after a stop handed the job back, or a failure of the
 * platform — runs every step again, and finds done what the attempt before it finished: the dossiers behind the cursor
 * it moved, the ops it recorded waiting no longer, the anchors it checked standing at this commit, the sections it
 * wrote unchanged or no longer touched. So each attempt carries on the job's row what its replay will not do again — the
 * pipeline up to the cursor's advance, once the advance is written; each verdict as it is recorded; each section as it
 * is written, with the sections the documents step took up and the paths it withdrew — and the report folds that in.
 * The anchors checked before are read off the entries themselves: a check made since the run first started is this
 * run's. Its tokens are the job's own requests, each once, and its seconds run from the run's first start.
 */

/** What the job needs besides its context. */
export interface WikiMaintainJobDeps {
  prisma: PrismaService;
  wiki: WikiService;
  maintenance: WikiMaintenance;
  docs: WikiDocs;
  plans: WikiPlans;
  repoOps: WikiRepoOps;
  /** The System model's name, as the report and each write record it. */
  model: string;
  /** The System model's address, for the one reading the run needs of it: whether its endpoint is this machine's. */
  modelBaseUrl: string | null;
  /** How a wait for a repository operation hears it land; without it the wait polls. */
  repoWake?: WikiRepoOpWake;
  /** The specs' handle on how long one repository operation is waited for. */
  repoWaitMs?: number;
  triageChallengesMax?: number;
  stalenessSweepMax?: number;
}

/** The principal the run writes as: the space's maintenance, with no session and no user (the docs job's own). */
export function wikiMaintainJobPrincipal(ownerId: string, jobId: string): WikiPrincipal {
  return { origin: 'maintenance', ownerId, userId: null, sessionId: null, jobId, authorKind: 'system' };
}

/** The runner the worker's module registers for `maintain`. */
export function wikiMaintainJobRunner(deps: WikiMaintainJobDeps): WikiJobRunner {
  return (context) => runWikiMaintainJob(context, deps) as unknown as Promise<Record<string, unknown>>;
}

// ── What a run reports (contract `maintenance.job.report`) ──────────────────────────────────────

export interface WikiMaintainReport {
  stoppedAt?: string;
  sessions: number;
  dossiers: number;
  unchanged: number;
  offTopic: number;
  entries: { extracted: number; kept: number; dropped: number; foreign: number; principles: number; platform?: number };
  /** The sessions whose extraction answer fell into a repetition loop, with nothing taken from them (`maintenance.job.server.loops`). */
  looped?: string[];
  /**
   * The pass that only checks the agent's notes (contract `maintenance.job.report`), apart from `entries`, which stays the
   * extraction's. Its ops go through the same steps as the extraction's, and count in `ops` with them.
   */
  claims: WikiMaintenanceClaimsReport;
  ops: {
    proposed: number;
    recorded: number;
    refused: number;
    selfCheckDropped: number;
    heldBack: number;
    heldBackByBreaker: number;
    applied: number;
    waiting: number;
  };
  verification?: {
    verified: number;
    failed: number;
    waitingForNextRun: number;
    adopted?: { ops: number; verified: number; failed: number };
  };
  /**
   * The anchors step's counts (contract `maintenance.job.server.anchors`): the entries whose checks this run
   * wrote, and — of them — those left changed or missing; `skipped` the entries every anchor of which still
   * held at the run's commit (`anchorRules.verify.skip`), which were neither sent nor written.
   */
  anchors?: { entries: number; changed: number; missing: number; skipped: number };
  staleness?: { checked: number; kept: number; amended: number; retired: number; unsettled: number };
  /**
   * The spot checks this attempt settled (contract `reviewModes.spotChecks.settled`): researched, and of them kept, amended,
   * retired, left with no answer, waiting for room, and found changed since their op applied (`conflict`).
   */
  spotChecks?: { checked: number; kept: number; amended: number; retired: number; unsettled: number; deferred: number; conflict: number };
  docs?: WikiMaintainDocsReport;
  /** The repository tier the run read, and why it read less than git (contract `repoOps.tiers`); null on git. */
  repo?: { tier: WikiRepoTier; reason: WikiRepoTierReason | null };
  tokens: { input: number; output: number; calls: number };
  seconds: number;
  cursorAdvanced?: boolean;
  /** A backfill's own part (contract `maintenance.job.server.backfill`). */
  backfill?: { reason: string; unread: string[]; heldBack: string[] };
}

/** What the documents step reports (contract `maintenance.job.docs.report`). */
export interface WikiMaintainDocsReport {
  planVersion: number | null;
  skipped?: string;
  repoSha?: string;
  affected: { byEntries: number; byRepo: number; stale: number; unwritten: number; total: number };
  withdrawn: { paths: number; sentences: number };
  sections: { written: number; unchanged: number; failed: number };
  unplaced: { designDocs: number; entries: number };
  /** The plan versions an Automatic space's run confirmed from its proposals (`plan.proposals.automatic`). */
  planConfirmed?: number[];
  proposal: {
    outcome: string;
    id?: string;
    doc?: string;
    newDoc?: boolean;
    facts?: number;
    rounds?: number;
    error?: string;
    reason?: string;
  } | null;
  tokens: { input: number; output: number; calls: number };
  seconds: number;
  error?: string;
}

// ── What a run carries to its replay (contract `jobs.carry.kinds.maintain`) ─────────────────────

/** The pipeline up to the cursor's advance: what the attempts whose advance was written read, took and recorded. */
type WikiMaintainPipelineCarry = Pick<WikiMaintainReport, 'sessions' | 'dossiers' | 'unchanged' | 'offTopic' | 'entries' | 'looped' | 'ops'> & {
  /** Absent from what an attempt from before the pass was wired in carried. */
  claims?: WikiMaintenanceClaimsReport;
  refused: string[];
  advanced: boolean;
};

/** The documents step's part: the sections it wrote, the ones it took up and why, the paths it withdrew. */
interface WikiMaintainDocsCarry extends WikiDocsBuildCarry {
  planVersion: number | null;
  repoSha: string;
  affected: { byEntries: string[]; byRepo: string[]; stale: string[]; unwritten: string[]; taken: string[] };
  withdrawn: { paths: string[]; sentences: number };
  proposal: WikiMaintainDocsReport['proposal'];
  seconds: number;
}

/** What a run carries to its replay: each part once the attempt has finished it. */
interface WikiMaintainCarry {
  pipeline?: WikiMaintainPipelineCarry;
  /** The verdicts recorded: the run's own ops', and the adopted ones'. */
  verification?: { verified: number; adopted: number };
  docs?: WikiMaintainDocsCarry;
  /** The remainder of the single ordered triage selection for this run. */
  triage?: string[];
  /** The remainder of the run's spot-check selection (`reviewModes.spotChecks.settled`), in its order. */
  spotChecks?: string[];
}

/** The carry as the job's row holds it, a copy: a job nothing was carried for reads as one with nothing in it. */
function maintainCarryOf(raw: Record<string, unknown> | null): WikiMaintainCarry {
  return JSON.parse(JSON.stringify(raw ?? {})) as WikiMaintainCarry;
}

/** Two counts of the same shape, added up. */
function addCounts<T extends Record<string, number>>(a: T, b: T): T {
  const sum = { ...a };
  for (const key of Object.keys(b) as Array<keyof T>) sum[key] = ((a[key] ?? 0) + b[key]) as T[keyof T];
  return sum;
}

/** A list with another's items it lacks appended: a union that keeps the first-seen order. */
function union(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])];
}

/** The run's context: what the runner's context route answered before P11, read from the space and the run row. */
interface WikiMaintainContext {
  title: string;
  repo: { urlNorm: string; rootCommitSha: string };
  reviewMode: WikiReviewMode;
  activeEntries: number;
  breaker: { minActiveEntries: number; maxChangedPercent: number };
  workspaceId: string | null;
  topics: WikiMaintainTopic[];
  platformKnowledge: 'off_topic' | 'keep';
  expect: string;
  runSessions: number;
  catchUp: string | null;
  extractionCooldownUntil: string | null;
}

/** One page the run read, as the server's tokens name it: where it starts and where it ends. */
interface WikiMaintainPageRead {
  from: string;
  cursor: string;
}

/** A content search's answer as the runner settled it (`result.grep`), or null when it is none. */
function grepAnswerOf(result: Record<string, unknown> | null): RepoGrepAnswer | null {
  const answer = result?.grep as Record<string, unknown> | undefined;
  if (!answer || typeof answer !== 'object' || typeof answer.sha !== 'string' || !Array.isArray(answer.hits)) return null;
  const hits = answer.hits.flatMap((hit: unknown) => {
    const one = hit as { path?: unknown; line?: unknown; text?: unknown } | null;
    return typeof one?.path === 'string' && typeof one.line === 'number' && typeof one.text === 'string'
      ? [{ path: one.path, line: one.line, text: one.text }] : [];
  });
  return {
    sha: answer.sha, hits, files: Number(answer.files) || 0, matches: Number(answer.matches) || 0, complete: answer.complete === true,
    ...(typeof answer.invalid === 'string' && answer.invalid !== '' ? { invalid: answer.invalid } : {}),
  };
}

/** The repository at one commit, as this run reads it. */
interface WikiMaintainSnapshot {
  /** The commit — or, read from a folder, its tree hash (docs/wiki-repo-tiers-design.md §4.2). */
  sha: string;
  /** What it was read from: on a folder there are no commits, and no diffs between them. */
  source: WikiRepoSnapshotSource;
  /** testSymbols: what test files declare (index version 2), which research searches by name and nothing else reads. */
  index: WikiPlanSnapshotIndex & { readme?: string; commits?: string[] | null; noOrigin?: boolean; testSymbols?: Record<string, string[] | null> | null };
  files: string[];
  sizes: Map<string, number>;
  about: string;
  anchors: WikiMaintainRepoGate;
}

/** A written section the documents step compares: where it is written, its plan definition, and the paths its sources name. */
interface WikiMaintainComparedSection {
  doc: string;
  key: string;
  section: WikiDocsPlanDoc['sections'][number];
  paths: string[];
}

/**
 * A question an earlier attempt of the job asked about a session (`askedBefore`): the call, the case file it was made from,
 * and the call of the session's retry unit, if that attempt made one.
 */
interface WikiMaintainAsked {
  call: WikiModelRequestCall;
  material: Record<string, unknown>;
  retry: WikiModelRequestCall | null;
}

/**
 * What the extraction's question about a session keeps of its case file (contract `modelQueue.material`): the dossier as it
 * was handed out, but its notes, which the notes pass's question keeps.
 */
function extractionMaterial(dossier: WikiDossier): Record<string, unknown> {
  const { unchanged: _unchanged, notes: _notes, ...file } = dossier;
  return file;
}

/** Why a run ends before it succeeded: the step, and what went wrong there. */
class WikiMaintainStop extends Error {
  constructor(readonly step: string, readonly cause: Error, readonly kind: 'infra' | 'content') {
    super(`${step}: ${cause.message}`);
    this.name = 'WikiMaintainStop';
  }
}

/** Run one `maintain` job: its run row, the whole pipeline, and what its end leaves. */
export async function runWikiMaintainJob(context: WikiJobContext, deps: WikiMaintainJobDeps): Promise<Record<string, unknown>> {
  const runId = readRunId(context.job.input);
  return new WikiMaintainRun(context, deps, runId, readBackfill(context.job.input), context.job.input?.acceptFolder === true,
    context.job.input?.answers === true).execute();
}

/** The job's input as its row holds it: the run it executes (`maintenance.job.server`). */
function readRunId(input: Record<string, unknown>): string {
  const id = typeof input?.runId === 'string' ? input.runId : '';
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id)) {
    throw new WikiJobContentError('the job names no maintenance run to execute (input.runId)');
  }
  return id;
}

/** What a backfill's job names (contract `maintenance.job.server.backfill`). */
interface WikiMaintainBackfill {
  reason: string;
  sessions: WikiBackfillSession[];
}

/**
 * The job's input as its row holds it: the sessions a backfill names, or null for a run its facts made. A job that names
 * them wrongly is refused rather than read as the other kind: a run that went on to read the cursor's pages would move it.
 */
function readBackfill(input: Record<string, unknown>): WikiMaintainBackfill | null {
  if (input?.backfill === undefined) return null;
  const refused = (): never => {
    throw new WikiJobContentError('the job names a backfill it does not say the sessions or the reason of (input.backfill)');
  };
  const { reason, sessions } = (input.backfill ?? {}) as { reason?: unknown; sessions?: unknown };
  if (typeof reason !== 'string' || reason.trim() === '') return refused();
  if (!Array.isArray(sessions) || sessions.length === 0 || sessions.length > WIKI_BACKFILL.sessionsMax) return refused();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
  const read = (sessions as Array<{ sessionId?: unknown; noteIds?: unknown } | null>).map((one) => {
    const { sessionId, noteIds } = one ?? {};
    if (typeof sessionId !== 'string' || !uuid.test(sessionId)) return refused();
    if (!Array.isArray(noteIds) || !noteIds.every((id) => typeof id === 'string' && uuid.test(id))) return refused();
    return { sessionId, noteIds: noteIds as string[] };
  });
  return { reason, sessions: read };
}

/**
 * One run's state: where it reports, what it read, and what it has spent. The pipeline is the runner's
 * (`wikiMaintainRun` in Go, before P11), step for step; what changed is who asks the model and where the
 * repository is.
 */
class WikiMaintainRun {
  private readonly report: WikiMaintainReport = {
    sessions: 0,
    dossiers: 0,
    unchanged: 0,
    offTopic: 0,
    entries: { extracted: 0, kept: 0, dropped: 0, foreign: 0, principles: 0 },
    claims: {
      claudeSessions: 0, seen: 0, notes: 0, skipped: 0, overCap: 0, heldOut: 0, shown: 0, narrowed: 0, contradicted: 0, absent: 0, notDurable: 0,
      unanswered: 0, entries: 0, duplicates: 0,
    },
    ops: { proposed: 0, recorded: 0, refused: 0, selfCheckDropped: 0, heldBack: 0, heldBackByBreaker: 0, applied: 0, waiting: 0 },
    tokens: { input: 0, output: 0, calls: 0 },
    seconds: 0,
  };
  private readonly refused: string[] = [];
  private context!: WikiMaintainContext;
  private plan: WikiMaintainPlanRead | null = null;
  private snapshot: WikiMaintainSnapshot | null = null;
  private cursor = '';
  private readonly pages: WikiMaintainPageRead[] = [];
  private readonly pageOf = new Map<string, number>();
  private breakerRead: { remaining: number | null } | null = null;
  private advanced = false;
  private position = '';
  /** Whether the space's runner reads whole files; a bounded one is asked with the old limits. */
  private wholeFile = false;
  /** Whether the space's runner reads a working directory that is not git as a folder (`wiki-repo-op-folder/v1`). */
  private readsFolders = false;
  /** Whether the space's runner searches what files say (`wiki-repo-op-grep/v1`): research's grep look, method 8. */
  private searchesContents = false;
  /** A folder's snapshot was taken again this run, after a read found it moved: it is taken again once at most. */
  private snapshotRetaken = false;
  /** The tree hash a folder's reads were asked at before its snapshot was taken again: read at the new one instead. */
  private folderSha = '';
  /** The workspace's folder and machine, as the probe's readiness named them: what a reason's sentence says (`readTier`). */
  private repoWhere: { dir: string | null; runner: string | null } = { dir: null, runner: null };
  /** When the run first started: what its seconds run from, and what an anchor check of this run's was made after. */
  private runStarted = new Date();
  /** What the attempts before this one finished (contract `jobs.carry`): read as the attempt starts, folded into the report. */
  private earlier: WikiMaintainCarry = {};
  /** What the run has finished so far, the earlier attempts' and this one's: what the job's row carries. */
  private carry: WikiMaintainCarry = {};
  private keep: () => Promise<void> = async () => undefined;
  /** What this attempt's documents step wrote, as the build summed it; null when it wrote nothing. */
  private docsSummary: WikiDocsBuildSummary | null = null;
  /** When this attempt's documents step began writing; null until it does. */
  private docsStarted: number | null = null;

  constructor(
    private readonly jobContext: WikiJobContext,
    private readonly deps: WikiMaintainJobDeps,
    private readonly runId: string,
    /** The sessions this run was given, or null when it reads the cursor's pages. */
    private readonly backfill: WikiMaintainBackfill | null = null,
    /** `Use this folder` (contract `maintenance.run`): this run's folder snapshot is kept whatever it shares with the last. */
    private readonly acceptFolder = false,
    /**
     * A run an owner's answer made (contract `reviewModes.challenge.question.resume`): it reads the repository and continues the
     * investigations whose questions were answered, and nothing else.
     */
    private readonly answers = false,
  ) {
    if (backfill) this.report.backfill = { reason: backfill.reason, unread: [], heldBack: [] };
  }

  /** The whole run: whatever ends it, the server hears how it ended — unless it is the platform's failure. */
  async execute(): Promise<Record<string, unknown>> {
    const { prisma } = this.deps;
    const { job } = this.jobContext;
    const row = await prisma.wikiMaintenanceRun.findFirst({
      where: { id: this.runId, ownerId: job.ownerId, spaceId: job.spaceId, jobId: job.id },
      select: { id: true, startedAt: true, due: true, catchUp: true, expectAt: true, expectKind: true, expectRef: true },
    });
    if (!row) throw new WikiJobContentError(`no maintenance run of this space is made by this job (run ${this.runId})`);
    // The run started: the first start is kept, the latest attempt is written, and what the attempt before
    // said of its end is cleared — the row says how its latest attempt ended.
    this.runStarted = row.startedAt ?? new Date();
    await prisma.wikiMaintenanceRun.updateMany({
      where: { id: row.id },
      data: {
        startedAt: this.runStarted,
        lastStartedAt: new Date(),
        attempts: { increment: 1 },
        outcome: null,
        endedAt: null,
        error: null,
        failureKind: null,
        opsRefused: null,
        // What the attempt before read of the repository: this attempt's probe writes its own.
        repoTier: null,
        repoReason: null,
        repoDetail: null,
        repoCheckedAt: null,
        // Whether the run's endpoint is this machine's or a private one, which the day's counting reads
        // (`maintenance.job.catchUp.dailyLimit`): the System model's address, known only here.
        localEndpoint: this.deps.modelBaseUrl !== null && wikiMaintainEndpointIsLocal(this.deps.modelBaseUrl),
      },
    });
    // What the attempts before this one finished, which this one's steps will find done (contract `jobs.carry`).
    const { carry } = await readWikiJobCarry(prisma, job.id);
    this.earlier = maintainCarryOf(carry);
    this.carry = maintainCarryOf(carry);
    this.keep = wikiJobCarryWriter(prisma, job, () => ({ ...this.carry }));

    let stop: WikiMaintainStop | null;
    try {
      await this.readContext(row.expectAt, row.expectKind, row.expectRef, row.catchUp);
      stop = await this.steps();
    } catch (error) {
      // The worker is stopping: the job is not the run's to end here. Its lease is let out to now by the
      // executor and the next process starts the run again, and nothing is counted against the space.
      if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
      stop = asStop(error);
    }
    if (stop !== null) this.report.stoppedAt = stop.step;

    if (stop !== null && stop.kind === 'infra') {
      // The platform's failure (§5.5): the job is tried again on the backoff, and nothing is counted
      // against the space's streak. The run row stays open, and the next attempt starts it again.
      this.jobContext.log(`stopped at ${stop.step} (infra): ${stop.cause.message}`);
      throw new WikiJobInfraError(stop.message);
    }
    // The whole run's report (contract `jobs.carry`): it is what the run row keeps, and what the articles a run owes are
    // asked by (it recorded an op, whichever attempt recorded it). Its report and error can quote what the model wrote:
    // without any U+0000 (contract `jobs.serverWrites`).
    const report = await this.wholeReport();
    const refused = [...(this.earlier.pipeline?.refused ?? []), ...this.refused];
    const end = {
      outcome: stop === null ? ('succeeded' as const) : ('failed' as const),
      error: stop === null ? null : stripNul(cutRunes(stop.message, 2000)),
      failureKind: stop === null ? null : stop.kind,
      report: stripNul(report as unknown as Record<string, unknown>),
    };
    let position = this.position;
    let advanced = false;
    if (this.backfill || this.answers) {
      await finishWikiBackfillJob(this.deps.prisma, job.ownerId, job.spaceId, job.id, end);
      if (stop === null) this.jobContext.log(`every step succeeded: the ${this.answers ? 'answers run' : 'backfill'} leaves the cursor where it was`);
    } else {
      const answer = await finishWikiMaintenanceJob(this.deps.prisma, this.deps.maintenance, job.ownerId, job.spaceId, job.id, { ...end, to: stop === null ? this.cursor : null });
      position = answer.state.position ?? this.position;
      advanced = answer.advanced || this.advanced || this.earlier.pipeline?.advanced === true;
      if (stop === null) this.jobContext.log(`every step succeeded: the cursor is at ${answer.state.position ?? '(unmoved)'}`);
    }
    if (stop === null) {
      return {
        kind: 'maintain',
        runId: this.runId,
        outcome: 'succeeded',
        advanced,
        cursor: position,
        refused,
        report,
      };
    }
    this.jobContext.log(`stopped at ${stop.step} (${stop.kind}): ${stop.cause.message}`);
    throw new WikiJobContentError(stop.message, {
      kind: 'maintain',
      runId: this.runId,
      outcome: 'failed',
      failureKind: stop.kind,
      cursorAdvanced: report.cursorAdvanced === true,
      report,
    } as unknown as Record<string, unknown>);
  }

  /**
   * The report the run ends with (contract `jobs.carry`): this attempt's, with what the attempts before it finished
   * folded in — the pipeline of each attempt whose advance was written, the verdicts each recorded, the documents each
   * wrote (`wholeDocs`) — the tokens of every request the job made, each once, and the seconds since the run first
   * started. What did not get done (a step's failed count, the ops still waiting for the next run) is this attempt's.
   */
  private async wholeReport(): Promise<WikiMaintainReport> {
    const { job } = this.jobContext;
    const report: WikiMaintainReport = { ...this.report, seconds: Math.max(0, Math.trunc((Date.now() - this.runStarted.getTime()) / 1000)) };
    const pipeline = this.earlier.pipeline;
    if (pipeline) {
      report.sessions += pipeline.sessions;
      report.dossiers += pipeline.dossiers;
      report.unchanged += pipeline.unchanged;
      report.offTopic += pipeline.offTopic;
      report.entries = addCounts(report.entries, pipeline.entries);
      if (pipeline.looped || report.looped) report.looped = [...(pipeline.looped ?? []), ...(report.looped ?? [])];
      if (pipeline.claims) report.claims = addCounts(report.claims, pipeline.claims);
      report.ops = addCounts(report.ops, pipeline.ops);
      report.cursorAdvanced = true;
    }
    if (!this.backfill) {
      const applied = await this.deps.prisma.wikiChangesetOp.count({ where: {
        ownerId: job.ownerId, changeset: { jobId: job.id, spaceId: job.spaceId, origin: 'maintenance' },
        answersChallenge: { not: null }, appliedByMode: 'automatic',
      } });
      report.ops = { ...report.ops, recorded: report.ops.recorded + applied, proposed: report.ops.proposed + applied,
        applied: report.ops.applied + applied };
    }
    // Off the rows, so that a verdict any attempt recorded is counted once, an adopted op's among them.
    report.claims = {
      ...report.claims,
      duplicates: await this.deps.prisma.wikiChangesetOp.count({
        where: {
          ownerId: job.ownerId,
          promptedBy: { not: Prisma.AnyNull },
          verificationVerdict: 'duplicate',
          verifiedAt: { gte: this.runStarted },
          changeset: { spaceId: job.spaceId },
        },
      }),
    };
    const verdicts = this.earlier.verification;
    if (verdicts) {
      const now = report.verification ?? { verified: 0, failed: 0, waitingForNextRun: 0 };
      report.verification = { ...now, verified: now.verified + verdicts.verified };
      if (now.adopted || verdicts.adopted > 0) {
        const adopted = now.adopted ?? { ops: 0, verified: 0, failed: 0 };
        report.verification.adopted = { ops: adopted.ops + verdicts.adopted, verified: adopted.verified + verdicts.adopted, failed: adopted.failed };
      }
    }
    report.docs = this.wholeDocs();
    if (report.docs === undefined) delete report.docs;
    const spent = await wikiJobModelCalls(this.deps.prisma, { jobId: job.id, failed: true });
    report.tokens = { input: spent.inputTokens, output: spent.outputTokens, calls: spent.calls };
    if (report.docs) {
      const step = await wikiJobModelCalls(this.deps.prisma, { jobId: job.id, failed: true, steps: MAINTAIN_DOCS_STEPS });
      report.docs = { ...report.docs, tokens: { input: step.inputTokens, output: step.outputTokens, calls: step.calls } };
    }
    return report;
  }

  /**
   * The documents step's report, the whole run's: this attempt's, with what the attempts before it did — a section one
   * of them wrote is written, once, whether this attempt found it unchanged or did not take it up at all; the sections
   * each took up and the paths each withdrew, each once; the proposal one of them stored; and the time each spent in the
   * step. Undefined when no attempt reached the step.
   */
  private wholeDocs(): WikiMaintainDocsReport | undefined {
    const now = this.report.docs;
    const all = this.carry.docs;
    if (!all) return now;
    const earlier = this.earlier.docs;
    const merged = mergeWikiDocsBuild(this.docsSummary ?? {
      spaceId: this.jobContext.job.spaceId, planVersion: all.planVersion ?? 0, repoSha: all.repoSha, model: this.deps.model, docs: [],
      written: 0, unchanged: 0, failed: 0, calls: 0, usage: { inputTokens: 0, outputTokens: 0 }, seconds: 0,
    }, earlier ?? { docs: [] });
    return {
      planVersion: now?.planVersion ?? all.planVersion,
      ...(now?.skipped !== undefined ? { skipped: now.skipped } : {}),
      repoSha: now?.repoSha ?? all.repoSha,
      affected: {
        byEntries: all.affected.byEntries.length,
        byRepo: all.affected.byRepo.length,
        stale: all.affected.stale.length,
        unwritten: all.affected.unwritten.length,
        total: all.affected.taken.length,
      },
      withdrawn: { paths: all.withdrawn.paths.length, sentences: all.withdrawn.sentences },
      sections: { written: merged.written, unchanged: merged.unchanged, failed: merged.failed },
      unplaced: now?.unplaced ?? { designDocs: 0, entries: 0 },
      proposal: now?.proposal ?? all.proposal,
      ...(now?.planConfirmed !== undefined ? { planConfirmed: now.planConfirmed } : {}),
      tokens: now?.tokens ?? { input: 0, output: 0, calls: 0 },
      seconds: (earlier?.seconds ?? 0) + (now?.seconds ?? 0),
      ...(now?.error !== undefined ? { error: now.error } : {}),
    };
  }

  /** The pipeline up to the advance: this attempt's, added to the earlier attempts' whose advance was written. */
  private pipelineCarry(): WikiMaintainPipelineCarry {
    const now: WikiMaintainPipelineCarry = {
      sessions: this.report.sessions, dossiers: this.report.dossiers, unchanged: this.report.unchanged, offTopic: this.report.offTopic,
      entries: { ...this.report.entries }, ...(this.report.looped ? { looped: [...this.report.looped] } : {}), claims: { ...this.report.claims }, ops: { ...this.report.ops }, refused: [...this.refused], advanced: this.advanced,
    };
    const before = this.earlier.pipeline;
    if (!before) return now;
    return {
      sessions: before.sessions + now.sessions,
      dossiers: before.dossiers + now.dossiers,
      unchanged: before.unchanged + now.unchanged,
      offTopic: before.offTopic + now.offTopic,
      entries: addCounts(before.entries, now.entries),
      ...(before.looped || now.looped ? { looped: [...(before.looped ?? []), ...(now.looped ?? [])] } : {}),
      claims: before.claims ? addCounts(before.claims, now.claims!) : now.claims,
      ops: addCounts(before.ops, now.ops),
      refused: [...before.refused, ...now.refused],
      advanced: before.advanced || now.advanced,
    };
  }

  /** Carry a verdict the server just recorded: its op waits no longer, and the replay's list will not hold it. */
  private async verdictRecorded(adopted: boolean): Promise<void> {
    const verdicts = (this.carry.verification ??= { verified: 0, adopted: 0 });
    if (adopted) verdicts.adopted += 1;
    else verdicts.verified += 1;
    await this.keep();
  }

  /** The documents' part of what the run carries, made the first time the step needs it. */
  private docsCarry(): WikiMaintainDocsCarry {
    this.carry.docs ??= {
      docs: [], planVersion: null, repoSha: '', affected: { byEntries: [], byRepo: [], stale: [], unwritten: [], taken: [] },
      withdrawn: { paths: [], sentences: 0 }, proposal: null, seconds: 0,
    };
    return this.carry.docs;
  }

  /** Keep the documents' part, the step's time so far counted with the earlier attempts'. */
  private async keepDocs(): Promise<void> {
    this.docsCarry().seconds = (this.earlier.docs?.seconds ?? 0)
      + (this.docsStarted === null ? 0 : Math.trunc((Date.now() - this.docsStarted) / 1000));
    await this.keep();
  }

  private canTriage(): boolean {
    return this.context.reviewMode === 'automatic' && !this.backfill && this.snapshot !== null;
  }

  private canStalenessSweep(): boolean {
    return this.context.reviewMode === 'automatic' && !this.backfill && this.snapshot !== null && this.snapshot.source === 'git';
  }

  private extractionCooldownActive(now: Date = new Date()): boolean {
    if (this.backfill || this.context.reviewMode !== 'automatic') return false;
    const until = this.context.extractionCooldownUntil;
    if (!until) return false;
    const ms = new Date(until).getTime();
    return !Number.isNaN(ms) && now.getTime() < ms;
  }

  /**
   * The pipeline in order (`wikiMaintainRun.steps`), answering where it stopped, or null.
   *
   * The repository step is this pipeline's `checkout` and more: a snapshot of origin/main through the
   * space's runner names the commit, lists every file with its size, and carries the reachable commits the
   * checks below read, and a file a check reads is read whole at that commit — where the runner fetched a
   * checkout and read it.
   */
  private async steps(): Promise<WikiMaintainStop | null> {
    let step = 'repo';
    try {
      await this.probe();
      if (this.answers) {
        if (this.canTriage()) {
          step = 'triageChallenges';
          await this.triageChallenges();
        }
        return null;
      }
      if (this.extractionCooldownActive()) {
        // Leave the cursor at its current watermark so unread sessions wait until cooldown elapses
        // and finishWikiMaintenanceJob records a clean succeeded run without moving the cursor.
        const cursorRow = await this.deps.prisma.wikiCursor.findUnique({
          where: { spaceId_source: { spaceId: this.jobContext.job.spaceId, source: 'facts' } },
          select: { positionAt: true, positionKind: true, positionRef: true },
        });
        const watermark = cursorRow?.positionAt && cursorRow.positionKind && cursorRow.positionRef
          ? { at: cursorRow.positionAt, kind: cursorRow.positionKind as never, ref: cursorRow.positionRef }
          : null;
        this.cursor = encodeCursorToken(this.jobContext.job.spaceId, watermark);
        this.jobContext.log(`maintenance extraction is in cooldown until ${this.context.extractionCooldownUntil}: `
          + 'skipping session extraction while keeping verification, anchors, challenge triage, staleness sweep, and docs active');
      } else {
        step = 'dossiers';
        const dossiers = await this.dossiers();
        let ops: WikiMaintainOp[] = [];
        let noted: WikiMaintainOp[] = [];
        if (dossiers.length > 0) {
          if (!this.backfill) {
            step = 'extract';
            ops = await this.extractAll(dossiers);
          }
          step = 'claims';
          noted = await this.checkClaimsAll(dossiers);
        }
        step = 'self-check';
        // The extraction's batches first: recorded after them, an op of the notes has what they wrote among its neighbours.
        let batches = [...await this.selfCheck(ops), ...await this.selfCheck(noted)];
        step = 'breaker';
        batches = await this.breaker(batches);
        step = 'propose';
        await this.propose(batches);
        if (!this.backfill) {
          step = 'advance';
          await this.advance();
        }
      }
      step = 'verify';
      await this.verify();
      // Snapshot pre-anchors anchorCheckedRef for Machine-Tier entries before anchors() refreshes path checks.
      const stalenessPre = this.canStalenessSweep() ? await this.collectStalenessPreAnchors() : null;
      step = 'anchors';
      await this.anchors();
      if (this.canTriage()) {
        step = 'triageChallenges';
        await this.triageChallenges();
        step = 'settleSpotChecks';
        await this.settleSpotChecks();
      }
      if (this.canStalenessSweep() && stalenessPre && stalenessPre.length > 0) {
        step = 'stalenessSweep';
        await this.stalenessSweep(stalenessPre);
      }
      if (!this.backfill) {
        step = 'docs';
        await this.docs();
      }
      return null;
    } catch (error) {
      if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
      return asStop(error, step);
    }
  }

  // ── The context and the snapshot ──────────────────────────────────────────────────────────────

  /** Where the run starts: the space, its mode and numbers, its topics, and the position the run expects. */
  private async readContext(expectAt: Date | null, expectKind: string | null, expectRef: string | null, catchUp: string | null): Promise<void> {
    const { prisma } = this.deps;
    const { job } = this.jobContext;
    const space = await prisma.wikiSpace.findFirst({
      where: { id: job.spaceId, ownerId: job.ownerId, deletedAt: null },
      select: { id: true, title: true, repoUrlNorm: true, rootCommitSha: true, settings: true },
    });
    if (!space) throw new WikiJobContentError('the space this run maintains is gone, or in Trash');
    const settings = space.settings as Record<string, unknown> | null;
    const maintenance = (settings?.maintenance ?? {}) as { workspaceId?: string | null; platformKnowledge?: unknown };
    const reviewMode = ((settings?.reviewMode as WikiReviewMode | undefined) ?? 'tiered');
    const activeEntries = await prisma.wikiEntry.count({ where: { ownerId: job.ownerId, spaceId: job.spaceId, status: 'active' } });
    const pendingInSpace = reviewMode === 'manual'
      ? await prisma.wikiChangesetOp.count({ where: { ownerId: job.ownerId, decision: 'pending', spotCheck: false, op: { not: 'challenge' }, changeset: { spaceId: job.spaceId } } })
      : 0;
    const topics = await prisma.wikiTopic.findMany({
      where: { ownerId: job.ownerId, spaceId: job.spaceId },
      orderBy: { createdAt: 'asc' },
      select: { slug: true, title: true, description: true },
    });
    this.context = {
      title: space.title,
      repo: { urlNorm: space.repoUrlNorm ?? '', rootCommitSha: space.rootCommitSha ?? '' },
      reviewMode,
      activeEntries,
      breaker: { minActiveEntries: WIKI_REVIEW_RULES.breakerMinActiveEntries, maxChangedPercent: WIKI_REVIEW_RULES.breakerMaxChangedPercent },
      workspaceId: maintenance.workspaceId ?? null,
      topics: wikiMaintainTopicsOf(topics),
      platformKnowledge: maintenance.platformKnowledge === 'off_topic' ? 'off_topic' : 'keep',
      expect: expectAt && expectKind && expectRef
        ? (encodeCursorToken(space.id, { at: expectAt, kind: expectKind as never, ref: expectRef }) ?? '')
        : '',
      // The run's own size, as the session's context route answered it before P11: the position the run expects
      // covers it, and a run that expects none reads this many sessions.
      runSessions: wikiMaintenanceRunSessions({ mode: reviewMode, activeEntries, pendingInSpace }),
      catchUp,
      extractionCooldownUntil: typeof settings?.extractionCooldownUntil === 'string' ? settings.extractionCooldownUntil : null,
    };
  }

  /**
   * Which tier of the repository the run reads (docs/wiki-repo-tiers-design.md §2–§3, contract `repoOps.tiers`), and on
   * the git tier the repository at one commit, read through the space's runner: a snapshot operation, then the space's
   * snapshot row back for its index.
   *
   * The repository is not the run's gate: the run learns from the sessions, which the server holds. A space whose
   * runner cannot be asked at all (its readiness: no workspace, no machine, the machine away, or one with no repository
   * capability) runs on the sessions tier: no snapshot, the dossiers through the advance and the verification as always,
   * the code anchors and the documents left for a run that can read them. A snapshot that fails is classified by its
   * reason (`probeFailed`): a premise goes on the same way at once, a transient failure is tried again first.
   */
  private async probe(): Promise<void> {
    const { prisma } = this.deps;
    const { job } = this.jobContext;
    const readiness = await readWikiRepoReadiness(prisma, { ownerId: job.ownerId, spaceId: job.spaceId });
    this.repoWhere = { dir: readiness.workspace?.workDir ?? null, runner: readiness.runner?.name ?? null };
    // A machine with only `wiki-repo-op/v1` can be handed operations — it answers the old bounded window
    // (`runner_upgrade` says to upgrade it, and `wholeFile` says which read this run gets) — while one with no
    // repository capability at all cannot, and waiting on it would wait out the whole limit to learn that.
    if (!wikiRepoStepsCanRun(readiness)) {
      await this.readTier('sessions', readiness.look as WikiRepoTierReason);
      return;
    }
    // Whether this machine reads whole files (repoOps.cache, 0406): a bounded one is asked with the old limits.
    this.wholeFile = readiness.runner?.wholeFile === true;
    // Whether it reads a working directory that is not git as a folder (design §4.3): the enqueue allows it then.
    this.readsFolders = readiness.runner?.folder === true;
    // Whether research may search what files say: a runner without it is handed no grep, and research offers none.
    this.searchesContents = readiness.runner?.grep === true;
    let settled: WikiRepoOpWait;
    try {
      settled = await this.askSnapshot();
    } catch (error) {
      // An operation that did not settle within the wait is transient (op_timeout): tried again like a failed fetch.
      if (!(error instanceof WikiJobInfraError) || !error.message.startsWith('REPO_OP_WAIT:')) throw error;
      settled = { state: 'timed_out', result: null, error: error.message };
    }
    if (settled.state !== 'succeeded') {
      await this.probeFailed(settled);
      return;
    }
    await this.takeSnapshot(settled);
    const snapshot = this.snapshot!;
    await this.readTier(snapshot.source === 'folder' ? 'folder' : 'git', null);
    this.jobContext.log(snapshot.source === 'folder'
      ? `the folder at tree ${snapshot.sha.slice(0, 12)} (${snapshot.files.length} files): ${snapshot.index.noOrigin === true
        ? 'a git checkout with no origin remote, read as a folder' : 'it is not a git checkout'}, so commit anchors are not checked`
      : `the repository at ${snapshot.sha.slice(0, 12)} (${snapshot.files.length} files)`);
  }

  /** The snapshot operation: the space's held sha skipped, and a folder allowed when the runner can read one. */
  private async askSnapshot(skip = true): Promise<WikiRepoOpWait> {
    const { job } = this.jobContext;
    const skipSha = skip ? await wikiRepoSnapshotSkipSha(this.deps.prisma, { ownerId: job.ownerId, spaceId: job.spaceId }) : null;
    // A runner that reads folders is allowed to by the enqueue (`allowFolder`), for this and every other operation.
    return this.operation('snapshot', { skipSha, ...(this.acceptFolder ? { acceptFolder: true } : {}) },
      'the snapshot of the default branch');
  }

  /** The space's snapshot row, read back after a snapshot operation named its sha: the index the run's steps query. */
  private async takeSnapshot(settled: WikiRepoOpWait): Promise<void> {
    const { prisma } = this.deps;
    const { job } = this.jobContext;
    const sha = String(settled.result?.sha ?? '');
    const snapshot = await readWikiRepoSnapshot(prisma, { ownerId: job.ownerId, spaceId: job.spaceId });
    if (!snapshot || snapshot.sha !== sha) {
      throw new WikiJobInfraError(`REPO_OP_FAILED: the space holds no snapshot of ${sha.slice(0, 12)}, the commit the snapshot named`);
    }
    const raw = JSON.parse(snapshot.index) as WikiPlanSnapshotIndex & {
      readme?: string; commits?: string[] | null; source?: string; noOrigin?: boolean; testSymbols?: Record<string, string[] | null> | null;
    };
    const files = (raw.files ?? []).map((file) => file.path);
    const sizes = new Map((raw.files ?? []).map((file) => [file.path, Number(file.size) || 0]));
    const source: WikiRepoSnapshotSource = snapshot.source === 'folder' || raw.source === 'folder' ? 'folder' : 'git';
    const tree = new WikiImportRepo({ files, commits: raw.commits ?? [] }, '', repositoryName(this.context.repo.urlNorm));
    this.snapshot = {
      sha: snapshot.sha,
      source,
      index: raw,
      files,
      sizes,
      about: typeof raw.readme === 'string' ? cutRunes(raw.readme, WIKI_MAINTAIN_JOB.aboutMaxChars) : '',
      // A folder has the paths and no commits (design §5.1): a path is held to its files as on git, and a commit the
      // extraction names is not taken — a folder never checks it, so kept it would stay deferred and keep its entry out
      // of the push for good (§5.2) — nor read as another repository's.
      anchors: source === 'folder' ? { anchors: (raw: unknown) => tree.anchors(wikiImportIsObject(raw) ? { ...raw, commits: [] } : raw), readsCommits: false } : tree,
    };
  }

  /**
   * A folder that moved under a read (`folder_moved`, design §4.2): its snapshot is taken again — once a run — and the
   * read is asked again at the new tree hash. True when there is a new snapshot to read at.
   */
  private async snapshotAgain(): Promise<boolean> {
    if (this.snapshot?.source !== 'folder' || this.snapshotRetaken) return false;
    this.snapshotRetaken = true;
    const settled = await this.askSnapshot(false);
    if (settled.state !== 'succeeded') {
      this.jobContext.log(`the folder moved under a read, and its snapshot could not be taken again: ${settled.error ?? settled.state}`);
      return false;
    }
    await this.takeSnapshot(settled);
    this.jobContext.log(`the folder moved under a read: its snapshot was taken again, at tree ${this.snapshot.sha.slice(0, 12)}`);
    return true;
  }

  /**
   * A snapshot that did not succeed, classified by its reason (contract `repoOps.reasons`, docs/wiki-repo-tiers-design.md
   * §6): the reason the runner named, else what an old runner's words say.
   *
   * A premise — the folder is not there, not git, another repository's, a credential the remote refused — is a fact asking
   * again does not change: the run goes on at once without the repository (tier `wrong_repository` for another
   * repository's checkout, `sessions` for the rest), never tried again, and the runner is asked nothing more this run.
   *
   * A transient failure — the network's fetch, a wait that ran out, a runner gone silent holding it, a failure with no
   * reason — is the platform's: the attempt ends as infra and the job is tried again on the infra backoff (contract
   * `jobs.retry`), until this job's snapshots have failed `repoOps.probe.maxAttempts` times. Then the run goes on without
   * the repository, for the last one's reason, and ends as any run does: reading less is not the run's failure.
   */
  private async probeFailed(settled: WikiRepoOpWait): Promise<void> {
    const { job } = this.jobContext;
    const reason: WikiRepoTierReason = settled.state === 'timed_out' ? 'op_timeout' : wikiRepoFailureReason(settled.result?.reason, settled.error);
    if (wikiRepoReasonIsPremise(reason)) {
      const wrong = (WIKI_REPO_WRONG_REPOSITORY_REASONS as readonly string[]).includes(reason);
      this.jobContext.log(`the snapshot ${settled.state} (${reason}): ${settled.error ?? ''}`);
      // A folder that is not git, on a runner that cannot read folders yet (design §4.3): the run is on tier sessions.
      if (reason === 'not_git' && !this.readsFolders) this.jobContext.log(WIKI_REPO_UPGRADE_TO_READ_FOLDERS);
      await this.readTier(wrong ? 'wrong_repository' : 'sessions', reason, settled.error);
      return;
    }
    // This job's snapshots that did not succeed, this one included: its earlier attempts' probes, each of which failed
    // transiently (a premise never tries again) or was left unsettled by a wait that ran out.
    const tried = await this.deps.prisma.wikiRepoOp.count({ where: { jobId: job.id, kind: 'snapshot', state: { not: 'succeeded' } } });
    if (tried < WIKI_REPO_PROBE.maxAttempts) {
      throw new WikiJobInfraError(`REPO_OP_FAILED: the snapshot of the default branch ${settled.state} (${reason}, `
        + `probe ${tried} of ${WIKI_REPO_PROBE.maxAttempts}): ${settled.error ?? ''}`);
    }
    this.jobContext.log(`the snapshot ${settled.state} ${tried} times (${reason}): ${settled.error ?? ''}`);
    await this.readTier('sessions', reason, settled.error);
  }

  /**
   * The tier the probe found, on the report and the run row (migrations 0514, 0519): what Activity and the health line
   * read. The reason is said as one sentence (`wikiRepoDetail`) from the workspace's folder, its machine and the runner's
   * own words, redacted as a failure's words are, the owner's environment values among them.
   */
  private async readTier(tier: WikiRepoTier, reason: WikiRepoTierReason | null, said: string | null = null): Promise<void> {
    this.report.repo = { tier, reason };
    // A folder that is not git, on a runner that cannot read folders yet (design §4.3): upgrading the runner is the fix.
    const sentence = reason === 'not_git' && !this.readsFolders
      ? WIKI_REPO_UPGRADE_TO_READ_FOLDERS
      : reason !== null
        ? wikiRepoDetail(reason, { ...this.repoWhere, said })
        : tier === 'folder' ? wikiRepoFolderDetail({ ...this.repoWhere, noOrigin: this.snapshot?.index.noOrigin === true }) : null;
    const repoDetail = sentence === null
      ? null
      : redactSecrets(sentence, { literals: await ownerEnvLiterals(this.deps.prisma, this.jobContext.job.ownerId) }).text;
    await this.deps.prisma.wikiMaintenanceRun.updateMany({
      where: { id: this.runId },
      data: { repoTier: tier, repoReason: reason, repoDetail, repoCheckedAt: new Date() },
    });
    if (tier === 'sessions') {
      this.jobContext.log(`the repository cannot be read (${reason}): the run learns from the sessions, and the code checks and documents wait`);
    }
  }

  /**
   * What the extraction is told the repository is (docs/wiki-repo-tiers-design.md §3): the README's first paragraph at
   * the snapshot, and with no snapshot the space's title — which a space with no repository address is named by already.
   */
  private about(): string {
    if (this.snapshot !== null) return this.snapshot.about;
    return this.context.repo.urlNorm !== '' ? this.context.title : '';
  }

  /** One repository operation of the run, waited for holding the job's lease. */
  private async operation(kind: WikiRepoOpKind, input: Record<string, unknown>, what: string): Promise<WikiRepoOpWait> {
    const timeoutMs = this.deps.repoWaitMs ?? WIKI_MAINTAIN_JOB.repoWaitSeconds * 1000;
    const { job } = this.jobContext;
    // A stopping worker asks the runner for nothing more (design §5.4).
    if (this.jobContext.signal.aborted) throw new WikiRepoOpWaitCancelled(null);
    try {
      const { id } = await this.deps.repoOps.enqueueWikiRepoOp({ jobId: job.id, kind, input });
      return await waitForWikiRepoOp(this.deps.prisma, { id, ownerId: job.ownerId, timeoutMs, wake: this.deps.repoWake, signal: this.jobContext.signal });
    } catch (error) {
      if (error instanceof WikiRepoOpWaitTimedOut) {
        throw new WikiJobInfraError(`REPO_OP_WAIT: ${what} did not settle within ${Math.round(timeoutMs / 1000)} s`);
      }
      if (error instanceof WikiRepoOpRefused) throw new WikiJobInfraError(`REPO_OP_REFUSED: ${what}: ${error.message}`);
      throw error;
    }
  }

  // ── The dossiers ──────────────────────────────────────────────────────────────────────────────

  /**
   * The pages from the cursor up to the position the run expects — or, for a run that expects none,
   * as many sessions as the run may cover — and the dossiers not processed yet, one a session.
   *
   * A PAGE HANDS A SESSION OUT MORE THAN ONCE (2026-10-11, P10 round 93). A page covers facts until it holds
   * `pageSessions` sessions, and stops at the last fact it covered: a session whose own facts sit either side of
   * that stop is handed out on this page and again on the next. Asking about it twice asks under the same unit
   * with the same prompt, which the queue answers from the row the first ask made — no second call reached the
   * model, and the run's tokens are the run's calls — but the run counted the session, its dossier and its
   * entries twice: 31 dossiers for 18 sessions in the canary's run 6e6feff0, 30 sessions for 20 in 7cf172e3. And
   * a record that arrives between the two reads makes the two prompts differ, which the queue refuses as
   * `already exists with a different call` and fails the whole run.
   *
   * What is kept is the newest read of that session, and the page it is taken as read on is the last one it was
   * handed out on — the rule the breaker already goes by (§19.4 step 6). Nothing is lost by keeping only it: a
   * page hands out facts past the settle grace alone, so every fact of this run's window was committed before
   * the first read of the session, and the dossier is built from the records as they stand when it is read.
   *
   * A REPLAY READS THE PAGES AGAIN, AND ASKS WHAT WAS ASKED (2026-11-06, the orbit space's runs of that morning). A job
   * whose lease ran out, or that a stop handed back, reads its pages again, and a session still going on has records the
   * earlier attempt did not read. A session that attempt asked about is asked the same question all the same, and its
   * answer read against the case file that question was made from (`askedBefore`): what the replay read of it on top is
   * the next run's, as a record that arrives after a single attempt's read is.
   */
  private async dossiers(): Promise<WikiDossier[]> {
    if (this.backfill) return this.namedDossiers(this.backfill);
    /** What this run reads of each session — its newest page's copy, and the page that copy came from. */
    const read = new Map<string, { dossier: WikiDossier; page: number }>();
    let after = '';
    let sessions = 0;
    for (let pages = 0; ; pages += 1) {
      let limit: number = WIKI_MAINTAIN_JOB.pageSessions;
      if (this.context.expect === '') {
        const left = this.context.runSessions - sessions;
        if (left <= 0) break;
        if (left < limit) limit = left;
      }
      const page = await this.dossiersUntil(after, this.context.expect, limit);
      this.cursor = page.cursor;
      this.pages.push({ from: page.from || after, cursor: page.cursor });
      for (const batch of page.batches ?? []) sessions += batch.sessions;
      for (const dossier of page.dossiers) {
        if (!read.has(dossier.sessionId)) sessions += 1;
        read.set(dossier.sessionId, { dossier, page: this.pages.length - 1 });
      }
      if (!page.more || (page.cursor === after && pages > 0)) break;
      after = page.cursor;
    }
    const out: WikiDossier[] = [];
    let unchanged = 0;
    for (const [sessionId, { dossier, page }] of read) {
      this.pageOf.set(sessionId, page);
      if (dossier.unchanged) {
        unchanged += 1;
        continue;
      }
      out.push(dossier);
    }
    this.report.sessions = sessions;
    this.report.unchanged = unchanged;
    this.report.dossiers = out.length;
    this.jobContext.log(`read ${sessions} session(s) after the space's cursor: ${out.length} dossier(s) to extract from, `
      + `${unchanged} already processed`);
    return out;
  }

  /**
   * The sessions a backfill names. Each is a page of its own to the breaker, which keeps them in the order named while what
   * their ops would change fits: there is no cursor to stop, so what it holds back is reported by name.
   */
  private async namedDossiers(backfill: WikiMaintainBackfill): Promise<WikiDossier[]> {
    const { job } = this.jobContext;
    const { dossiers, unread } = await this.deps.maintenance.namedDossiers(job.ownerId, job.spaceId, backfill.sessions);
    backfill.sessions.forEach(({ sessionId }, page) => this.pageOf.set(sessionId, page));
    this.report.backfill!.unread = unread;
    this.report.sessions = backfill.sessions.length;
    this.report.dossiers = dossiers.length;
    this.jobContext.log(`read ${dossiers.length} of the ${backfill.sessions.length} session(s) this backfill names`
      + (unread.length > 0 ? `: ${unread.join(', ')} could not be read` : ''));
    return dossiers;
  }

  /** One page of the space's dossiers, through the server's own reader (the one the runner door served before P11). */
  private async dossiersUntil(after: string, until: string, limit: number): Promise<Awaited<ReturnType<WikiMaintenance['dossierPage']>>> {
    const { job } = this.jobContext;
    try {
      return await this.deps.maintenance.dossierPage(job.ownerId, job.spaceId, {
        after: after === '' ? null : after,
        until: until === '' ? null : until,
        limit,
        claims: true,
      });
    } catch (error) {
      if (error instanceof WikiRefusalError || error instanceof NotFoundException) {
        throw new WikiJobContentError(`the dossiers could not be read: ${error.message}`);
      }
      throw error;
    }
  }

  // ── Extraction ────────────────────────────────────────────────────────────────────────────────

  /**
   * Ask the model about every dossier, a few at a time, and stop the run at the first failure. An answer that fell into a
   * repetition loop is not one: that session yields nothing and the run goes on. But the cursor moves past a session whether or
   * not it yielded, and one with no later record is never read again, so a few such sessions in one run are read as the model
   * server's fault and stop the run here, before anything is recorded: the next run reads all of them again.
   */
  private async extractAll(dossiers: readonly WikiDossier[]): Promise<WikiMaintainOp[]> {
    const results = new Array<WikiMaintainOp[]>(dossiers.length).fill([]);
    const failures = new Array<Error | null>(dossiers.length).fill(null);
    const failure = await wikiMaintainParallel(dossiers.length, WIKI_MAINTENANCE_JOB.extractConcurrency, async (i) => {
      try {
        results[i] = await this.extract(dossiers[i]);
      } catch (error) {
        failures[i] = error as Error;
        throw error;
      }
    });
    if (failure !== null) throw failure;
    const looped = this.report.looped ?? [];
    if (looped.length >= WIKI_MAINTENANCE_JOB.loopedSessionsMax) {
      throw new WikiJobContentError(`the answers for ${looped.length} of ${dossiers.length} session(s) fell into a repetition loop, which points at the `
        + 'model server and not at the sessions: nothing was taken, and the next run reads them again');
    }
    const ops: WikiMaintainOp[] = [];
    const seen = new Set<string>();
    results.forEach((list, i) => {
      const failed = failures[i];
      if (failed) throw new WikiJobContentError(`the model gave no usable answer for session ${dossiers[i].sessionId}: ${failed.message}`);
      for (const op of list) {
        const key = op.title.toLowerCase();
        if (seen.has(key)) {
          this.report.entries.dropped += 1;
          continue;
        }
        seen.add(key);
        ops.push(op);
      }
    });
    this.report.entries.kept = ops.length;
    this.jobContext.log(`extracted ${ops.length} entr(ies) from ${dossiers.length} dossier(s) (${this.report.offTopic} off topic, `
      + `${this.report.entries.dropped} dropped by the checks, ${this.report.entries.foreign} anchored outside the repository`
      + `${this.report.entries.platform ? `, ${this.report.entries.platform} rules of the Orbit platform` : ''})`);
    return ops;
  }

  /**
   * One dossier: the model's answer, checked, and — when some of it did not hold up — asked for once more. A replay asks what
   * an earlier attempt of the job asked about the session, and reads the answer against the case file that was asked from
   * ({@link askedBefore}), which the space's record of the session then names: `unchanged` holds the next read to the file
   * the extraction read, not to the newer one the replay's page read recorded.
   */
  private async extract(read: WikiDossier): Promise<WikiMaintainOp[]> {
    const step = WIKI_MAINTAIN_JOB.steps.extract;
    const before = await this.askedBefore(step, read.sessionId);
    const dossier: WikiDossier = before ? { ...(before.material as unknown as WikiDossier), unchanged: false } : read;
    if (before && dossier.hash !== read.hash) {
      const { job } = this.jobContext;
      await this.deps.maintenance.recordAsked(job.ownerId, job.spaceId, dossier);
    }
    const lines = wikiMaintainLines(dossier);
    const call = before?.call ?? {
      system: WIKI_MAINTAIN_SYSTEM_PROMPT,
      prompt: wikiMaintainPrompt(this.context, this.about(), dossier.text),
      maxTokens: WIKI_MAINTAIN_JOB.extractMaxTokens,
    };
    let answer: { text: string };
    try {
      answer = await this.ask(step, dossier.sessionId, call.system, call.prompt, call.maxTokens, extractionMaterial(dossier));
    } catch (error) {
      if (!(error instanceof WikiModelAnswerLooped)) throw error;
      (this.report.looped ??= []).push(dossier.sessionId);
      this.jobContext.log(`  ${JSON.stringify(cutRunes(dossier.title, 60))} (session ${dossier.sessionId}): nothing taken from it — ${error.message}`);
      return [];
    }
    if (wikiMaintainOffTopic(answer.text)) {
      this.report.offTopic += 1;
      this.jobContext.log(`  ${JSON.stringify(cutRunes(dossier.title, 60))}: not about this repository — nothing taken from it`);
      return [];
    }
    const parsedEntries = parseWikiImportAnswer(answer.text);
    const repo: WikiMaintainRepoGate | null = this.snapshot?.anchors ?? null;
    const built = buildWikiMaintainOps(parsedEntries ?? [], dossier, lines, repo, this.context.topics, undefined, this.context.platformKnowledge);
    const problems = parsedEntries === null ? ['the answer was not a JSON array of entries'] : built.problems;
    if (parsedEntries === null || built.problems.length > 0) {
      const retry = before?.retry ?? { ...call, prompt: call.prompt + wikiMaintainRetrySuffix(answer.text, parsedEntries !== null, built) };
      try {
        const again = await this.ask(step, `${dossier.sessionId}#retry`, retry.system, retry.prompt, retry.maxTokens);
        const second = parseWikiImportAnswer(again.text);
        if (second !== null) mergeWikiMaintainBuilt(built, buildWikiMaintainOps(second, dossier, lines, repo, this.context.topics, undefined, this.context.platformKnowledge));
      } catch (error) {
        if (!(error instanceof WikiJobContentError)) throw error;
      }
    }
    if (built.dropped > 0 || parsedEntries === null) {
      this.jobContext.log(`  ${JSON.stringify(cutRunes(dossier.title, 60))}: ${built.dropped} entr(ies) dropped — ${problems.slice(0, 3).join('; ')}`);
    }
    this.report.entries.extracted += built.extracted;
    this.report.entries.dropped += built.dropped;
    this.report.entries.foreign += built.foreign;
    if (built.platform > 0) this.report.entries.platform = (this.report.entries.platform ?? 0) + built.platform;
    this.report.entries.principles += built.principles;
    return built.ops.slice(0, WIKI_MAINTENANCE_JOB.entriesPerSessionMax);
  }

  /**
   * The pass that only checks the agent's notes, over the sessions whose file carries any and whose extraction this run
   * did (`maintenance.job.server.claims`). A session held out has no such file. The report says what the writes came to
   * over all the run's dossiers, whichever of them made a file. A replay checks a session's notes as an earlier attempt of
   * the job asked about them, from the notes that question was made from ({@link askedBefore}), and counts those.
   */
  private async checkClaimsAll(dossiers: readonly WikiDossier[]): Promise<WikiMaintainOp[]> {
    const { claims } = this.report;
    const asked = new Map<string, { notes: WikiDossierNotes; before: WikiMaintainAsked | null }>();
    for (const { sessionId, notes } of dossiers) {
      if (!notes?.file) continue;
      const before = await this.askedBefore(WIKI_MAINTAIN_JOB.steps.claims, sessionId);
      asked.set(sessionId, { notes: before ? (before.material as unknown as WikiDossierNotes) : notes, before });
    }
    for (const dossier of dossiers) {
      const notes = asked.get(dossier.sessionId)?.notes ?? dossier.notes;
      if (!notes) continue;
      if (notes.claude) claims.claudeSessions += 1;
      claims.seen += notes.seen;
      claims.notes += notes.notes;
      claims.skipped += notes.skipped;
      claims.overCap += notes.overCap;
      claims.heldOut += notes.heldOut;
    }
    const files = dossiers.filter((dossier) => asked.has(dossier.sessionId));
    const results = new Array<WikiMaintainOp[]>(files.length).fill([]);
    const failure = await wikiMaintainParallel(files.length, WIKI_MAINTENANCE_JOB.extractConcurrency, async (i) => {
      results[i] = await this.checkClaims(files[i], asked.get(files[i].sessionId)!);
    });
    if (failure !== null) throw failure;
    const seen = new Set<string>();
    const ops = results.flat().filter((op) => {
      const key = op.title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (files.length > 0) {
      this.jobContext.log(`checked the agent's notes of ${files.length} session(s): ${ops.length} entr(ies) from ${claims.shown} shown and `
        + `${claims.narrowed} narrowed, of ${claims.seen} write(s) to memory files and ${claims.notes} wiki note(s)`);
    }
    return ops;
  }

  /**
   * One session's notes, checked. An answer the model cannot give leaves them unanswered and costs the run nothing: this
   * pass adds to what the extraction took, and the extraction's ops do not wait on it. What the platform owes is the
   * platform's failure, as anywhere else.
   */
  private async checkClaims(
    dossier: WikiDossier,
    { notes, before }: { notes: WikiDossierNotes; before: WikiMaintainAsked | null },
  ): Promise<WikiMaintainOp[]> {
    const { file, lines } = notes;
    const refs = lines.map((line) => line.ref);
    const { claims } = this.report;
    const { sessionId } = dossier;
    const ask = async (prompt: string, again: boolean): Promise<string | null> => {
      const unit = again ? `${sessionId}#retry` : sessionId;
      // A replay asks the questions an earlier attempt asked; a retry that attempt did not get to is this one's own.
      const call = (again ? before?.retry : before?.call)
        ?? { system: WIKI_MAINTAIN_CLAIMS_SYSTEM_PROMPT, prompt, maxTokens: WIKI_MAINTAIN_JOB.extractMaxTokens };
      try {
        const material = again ? undefined : (notes as unknown as Record<string, unknown>);
        return (await this.ask(WIKI_MAINTAIN_JOB.steps.claims, unit, call.system, call.prompt, call.maxTokens, material)).text;
      } catch (error) {
        if (again && error instanceof WikiJobContentError) return null;
        throw error;
      }
    };
    let run: WikiMaintainClaimsRun;
    try {
      run = await wikiMaintainCheckClaims({
        dossier: { text: file!.text, sources: file!.sources, sessionId },
        refs,
        context: this.context,
        about: this.about(),
        repo: this.snapshot?.anchors ?? null,
        ask,
      });
    } catch (error) {
      if (!(error instanceof WikiJobContentError)) throw error;
      claims.unanswered += refs.length;
      this.jobContext.log(`  ${JSON.stringify(cutRunes(dossier.title, 60))}: its notes were not checked — ${error.message}`);
      return [];
    }
    for (const { outcome } of run.notes.values()) {
      const counted = outcome === 'not_durable' ? 'notDurable' : outcome;
      claims[counted] += 1;
    }
    if (run.offTopic) {
      this.jobContext.log(`  ${JSON.stringify(cutRunes(dossier.title, 60))}: not about this repository — none of its notes taken`);
    }
    const byRef = new Map(lines.map(({ ref, ...by }) => [ref, by]));
    return run.ops.map((op) => ({ ...op, promptedBy: byRef.get(op.note!) }));
  }

  /**
   * One model call through the queue. Its request is what the report's tokens count (`wikiJobModelCalls`): every call of
   * the run once, whichever attempt and whichever step made it. `material` is the case file the call is made from, kept with
   * the request for a replay ({@link askedBefore}).
   */
  private async ask(
    step: string,
    unit: string,
    system: string,
    prompt: string,
    maxTokens: number,
    material?: Record<string, unknown>,
  ): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
    const settled = await this.jobContext.ask(step, unit, { system, prompt, maxTokens }, material);
    return { text: settled.answer ?? '', inputTokens: settled.inputTokens ?? 0, outputTokens: settled.outputTokens ?? 0 };
  }

  /**
   * What an earlier attempt of this job asked about one session under `step` (contract `maintenance.job.server.replay`): the
   * call of the session's own unit with the case file it was made from, and the call of its retry unit, if that attempt
   * made one — or null, when no attempt asked from a case file it kept (`modelQueue.material`). A replay asks these, not
   * questions of its own: the session may have records the earlier attempt did not read, and a question built from them is
   * another one under the same unit, which the queue refuses as asked before with a different call (2026-11-06, the orbit
   * space's two runs of that morning). The answer is read against the file the call was made from, so the ops are the ones
   * the earlier attempt would have proposed, and a batch it recorded meets its own idempotency key.
   */
  private async askedBefore(step: string, sessionId: string): Promise<WikiMaintainAsked | null> {
    const retry = `${sessionId}#retry`;
    const asked = await wikiModelRequestsAsked(this.deps.prisma, { jobId: this.jobContext.job.id, step, units: [sessionId, retry] });
    const own = asked.get(sessionId);
    if (!own?.material) return null;
    return { call: own.call, material: own.material, retry: asked.get(retry)?.call ?? null };
  }

  // ── The self-check, the breaker and the proposals ──────────────────────────────────────────────

  /**
   * Group the ops by topic into batches and propose each with a dry run: a quote the server does not find is
   * taken off its source and the op checked again, an op still refused is dropped, and one the review queue
   * holds back is left out. One the breaker refuses stays, for the breaker step to hold to what every batch
   * would change together.
   */
  private async selfCheck(ops: readonly WikiMaintainOp[]): Promise<WikiMaintainBatch[]> {
    const size = wikiMaintainBatchSize(this.context.reviewMode);
    const batches: WikiMaintainBatch[] = [];
    for (const topic of wikiMaintainTopicOrder(ops)) {
      const list = ops.filter((op) => op.topic === topic);
      for (let start = 0; start < list.length; start += size) {
        const batch = await this.dryRun(topic, list.slice(start, start + size));
        if (batch.ops.length > 0) batches.push(batch);
      }
    }
    return batches;
  }

  /** Check one batch, twice at most: the second time with the quotes the server did not find taken off. */
  private async dryRun(topic: string, ops: WikiMaintainOp[]): Promise<WikiMaintainBatch> {
    let list = ops;
    for (let round = 0; ; round += 1) {
      const answer = await this.send(topic, list, true);
      this.noteBreaker(answer.breaker);
      const batch: WikiMaintainBatch = { topic, ops: [], changes: [] };
      let stripped = false;
      list.forEach((op, i) => {
        const outcome = wikiMaintainOutcomeAt(answer.ops, i);
        const { status, code, message } = outcome;
        if (status === 'refused' && code === 'WIKI_QUOTA' && message.startsWith('circuit breaker')) {
          batch.ops.push(op);
          batch.changes.push(true);
          return;
        }
        if (status === 'refused' && code === 'WIKI_QUOTE_NOT_FOUND' && round === 0) {
          stripQuotes(op.body);
          stripped = true;
          batch.ops.push(op);
          batch.changes.push(false);
          return;
        }
        if (status === 'refused' && (code === 'WIKI_QUOTA' || code === 'WIKI_REVIEW_QUEUE_FULL')) {
          this.report.ops.heldBack += 1;
          return;
        }
        if (status === 'refused' || status === 'conflict' || status === '') {
          this.report.ops.selfCheckDropped += 1;
          this.jobContext.log(`  dropped by the self-check: ${JSON.stringify(op.title)} (${message || status || 'no answer'})`);
          return;
        }
        batch.ops.push(op);
        batch.changes.push(status === 'applied' || outcome.waitsFor === 'verification');
      });
      if (!stripped || round > 0) return batch;
      list = batch.ops;
    }
  }

  /** Keep what a dry run said of the run's circuit breaker: the least room is the one to hold to. */
  private noteBreaker(reading: { remaining: number | null } | null): void {
    if (!reading) return;
    const held = this.breakerRead;
    if (held === null || (reading.remaining !== null && (held.remaining === null || reading.remaining < held.remaining))) {
      this.breakerRead = reading;
    }
  }

  /**
   * Hold back, before anything is written, what the run may not change: the pages are kept in the order read
   * while what their ops would change fits, and from the first page that does not fit every op is held back
   * and the cursor stops where that page starts.
   */
  private async breaker(batches: WikiMaintainBatch[]): Promise<WikiMaintainBatch[]> {
    const { remaining: available, bounded } = wikiMaintainRemaining(this.breakerRead, this.context);
    if (!bounded || !batches.length) return batches;
    const { ownerId, spaceId } = this.jobContext.job;
    // What the run's research may change keeps its room: the open challenges, and the spot checks it settles.
    const challenges = this.canTriage() ? await this.deps.prisma.wikiChangesetOp.count({
      where: { ownerId, decision: 'pending', changeset: { spaceId }, OR: [{ op: 'challenge' }, { spotCheck: true }] },
    }) : 0;
    const remaining = available - Math.min(Math.ceil(available / 2), challenges, this.deps.triageChallengesMax ?? WIKI_CHALLENGE_TRIAGE.max);
    const named = this.backfill?.sessions ?? null;
    const held = wikiMaintainBreakerHold(batches, this.pageOf, named ? named.length : Math.max(this.pages.length, 1), remaining);
    if (held.stop === null) return batches;
    this.report.ops.heldBackByBreaker += held.heldBack;
    if (named) {
      const proposing = new Set(batches.flatMap((batch) => batch.ops.map((op) => op.session)));
      this.report.backfill!.heldBack = named.slice(held.stop).map((session) => session.sessionId).filter((id) => proposing.has(id));
      this.jobContext.log(`the breaker held back ${held.heldBack} op(s), past the ${remaining} entr(ies) the run may still change: name `
        + `${this.report.backfill!.heldBack.join(', ')} again in another backfill`);
      return held.batches;
    }
    this.cursor = this.pages[held.stop].from;
    this.jobContext.log(`the breaker held back ${held.heldBack} op(s) from page ${held.stop + 1} on, past the ${remaining} entr(ies) the run may `
      + 'still change: the cursor stops where that page starts, and the next run reads its dossiers again');
    return held.batches;
  }

  /** Record each batch as the space's maintenance run; an op refused now, after its dry run, fails the run. */
  private async propose(batches: readonly WikiMaintainBatch[]): Promise<void> {
    for (const batch of batches) {
      const answer = await this.send(batch.topic, batch.ops, false);
      this.report.ops.proposed += batch.ops.length;
      batch.ops.forEach((op, i) => {
        const outcome = wikiMaintainOutcomeAt(answer.ops, i);
        if (op.promptedBy && (outcome.status === 'applied' || outcome.status === 'pending')) this.report.claims.entries += 1;
        switch (outcome.status) {
          case 'applied':
            this.report.ops.recorded += 1;
            this.report.ops.applied += 1;
            return;
          case 'pending':
            this.report.ops.recorded += 1;
            this.report.ops.waiting += 1;
            return;
          default:
            this.report.ops.refused += 1;
            this.refused.push(`${JSON.stringify(op.title)}: ${`${outcome.code} ${outcome.message}`.trim() || outcome.status}`);
        }
      });
    }
    this.jobContext.log(`proposed ${this.report.ops.proposed} op(s): ${this.report.ops.applied} applied, ${this.report.ops.waiting} waiting, `
      + `${this.report.ops.refused} refused (${this.report.ops.selfCheckDropped} dropped by the self-check, `
      + `${this.report.ops.heldBack} held back by the review queue, ${this.report.ops.heldBackByBreaker} held back by the breaker)`);
    if (this.report.ops.refused > 0) {
      throw new WikiJobContentError(`the server refused ${this.report.ops.refused} op(s) the dry run had passed: ${this.refused.join('; ')}`);
    }
  }

  /** One batch, dry run or not, as the space's maintenance run. */
  private async send(topic: string, ops: readonly WikiMaintainOp[], dryRun: boolean): Promise<{ ops: unknown[]; breaker: { remaining: number | null } | null }> {
    const { job } = this.jobContext;
    const list = ops.map((op) => op.body);
    const sessions = new Set(ops.map((op) => op.session));
    const about = topic !== '' ? topic : 'no topic';
    const who = this.deps.model !== '' ? this.deps.model : 'the System model';
    const rationale = cutRunes(this.backfill
      ? `Wiki maintenance backfill: ${ops.length} entr(ies) on ${about}, checked by ${who} against the notes of ${sessions.size} session(s). Why: ${this.backfill.reason}`
      : `Wiki maintenance run: ${ops.length} entr(ies) on ${about}, extracted by ${who} from ${sessions.size} session(s) since the space's cursor.`, 2000);
    const body: Record<string, unknown> = { ops: list, rationale };
    if (dryRun) body.dryRun = true;
    else body.idempotencyKey = `wiki-maintain-${sha256Hex(`${this.runId}\u0000${JSON.stringify(list)}`).slice(0, 32)}`;
    // What the model wrote goes to the shared writer without any U+0000 (contract `jobs.serverWrites`): Postgres keeps
    // none, and a model may copy one out of the code it was shown — the runner gate drops it from a report the same way.
    const answer = await this.deps.wiki.submitChangeset(wikiMaintainJobPrincipal(job.ownerId, job.id), job.spaceId, stripNul(body), {
      promptedBy: ops.map((op) => op.promptedBy ?? null),
    });
    if (!Array.isArray(answer.ops)) {
      // A request refused whole: the answer carries no op outcomes, and the run stops on it as the runner's did.
      const code = typeof answer.code === 'string' ? answer.code : 'WIKI_SCHEMA';
      const message = typeof answer.message === 'string' ? answer.message : 'the server refused the proposal';
      throw new WikiJobContentError(`the server refused the proposal (${code}): ${message}`);
    }
    return {
      ops: answer.ops as unknown[],
      breaker: (answer.breaker as { remaining: number | null } | undefined) ?? null,
    };
  }

  /**
   * Move the cursor past the sessions whose ops were recorded, as soon as every batch is recorded
   * (criterion 3 revision 4): to the last page the run read or, when the breaker held ops back, to where
   * their page starts. Nothing of how the run ends is said here — a step after it that fails still fails the
   * run, and the cursor stays where this put it.
   */
  private async advance(): Promise<void> {
    if (this.cursor === '') return;
    const { job } = this.jobContext;
    try {
      const answer = await this.deps.maintenance.advanceRecorded(job.ownerId, job.spaceId, this.cursor);
      this.advanced = answer.advanced;
      this.position = answer.state.position ?? '';
      this.report.cursorAdvanced = true;
      this.jobContext.log(answer.advanced
        ? `the ops are recorded: the cursor moved past their sessions, to ${answer.state.position ?? this.cursor}`
        : 'the ops are recorded: the cursor already stood past their sessions');
    } catch (error) {
      if (error instanceof WikiRefusalError || error instanceof HttpException) {
        throw new WikiJobContentError(`the cursor could not be moved: ${error.message}`);
      }
      throw error;
    }
    // A replay reads from the cursor this moved, past these dossiers: what the pipeline did up to here is carried.
    this.carry.pipeline = this.pipelineCarry();
    await this.keep();
  }

  // ── Verification and anchors ──────────────────────────────────────────────────────────────────

  /**
   * Verify the run's own ops in an automatic space, then adopt what ended sessions and ended runs left waiting. The run's
   * own are its job's (`maintenance.job.server.verify`), whichever attempt recorded them: a replay after a stop in this
   * step records none itself — its dossiers are behind the cursor — and the ops the stop left waiting are nobody else's
   * to verify while the job has not ended.
   */
  private async verify(): Promise<void> {
    if (this.context.reviewMode !== 'automatic') return;
    // What still waits for the owner that Automatic decides today goes to its verification first, so this run adopts it.
    const { job } = this.jobContext;
    const handedOver = await this.deps.wiki.verifyWaitingOpsForMaintenance(job.ownerId, job.spaceId);
    if (handedOver > 0) this.jobContext.log(`${handedOver} op(s) that waited for the owner now wait for their verification`);
    const repoVerify = this.negativeRepoVerifier();
    await this.verifyOwn(repoVerify);
    await this.adopt(repoVerify);
  }

  /**
   * Build the `origin/main` repository evidence reader for verifying negative ops (`retire`/`supersede`)
   * once `this.snapshot !== null` and `this.snapshot.source === 'git'`. Returns `undefined` when the
   * runner is offline (`this.snapshot === null`) or the space is a non-git folder so repo-backed negative
   * ops remain `decision = 'verifying'` rather than being falsely rejected.
   */
  private negativeRepoVerifier():
    | ((item: WikiVerificationItem) => Promise<{ evidence: WikiVerifyRepoEvidence; grounded: boolean }>)
    | undefined {
    const snapshot = this.snapshot;
    if (snapshot === null || snapshot.source !== 'git') return undefined;
    const snapshotCommits = new Set((snapshot.index.commits ?? []).map((sha) => sha.toLowerCase()));
    const diffs = new Map<string, Array<{ path: string; from: string | null; status: string }>>();
    let literalsPromise: Promise<string[]> | null = null;
    const getLiterals = () => (literalsPromise ??= ownerEnvLiterals(this.deps.prisma, this.jobContext.job.ownerId));
    return async (item: WikiVerificationItem) => {
      const literals = await getLiterals();
      const clean = (value: string) => redactSecrets(stripNul(value), { literals }).text;
      const anchors = item.target?.anchors ?? [];
      const targetPaths = [...new Set(anchors.flatMap((a) => ('path' in a ? [a.path] : [])))];
      const citedCommits = [...new Set(item.sources.filter((s) => s.kind === 'commit' && s.ref).map((s) => s.ref))];
      const commits = citedCommits.map((sha) => ({ sha, onOriginMain: snapshotCommits.has(sha.toLowerCase()) }));
      const base = [
        item.target?.anchorCheckedRef ?? null,
        ...anchors.flatMap((a) => (a.type === 'commit' ? [a.sha] : [])),
      ].find((ref): ref is string => Boolean(ref) && ref !== snapshot.sha && snapshotCommits.has(ref!.toLowerCase()));
      let diff: Array<{ path: string; from: string | null; status: string }> = [];
      if (base && targetPaths.length > 0) {
        if (!diffs.has(base)) diffs.set(base, (await this.diffOf(base, snapshot.sha)).files);
        diff = diffs.get(base)!.filter((f) => targetPaths.includes(f.path) || (f.from !== null && targetPaths.includes(f.from)));
      }
      const relevant = [...new Set([...targetPaths, ...diff.map((f) => f.path)])].slice(0, 8);
      const present = relevant.filter((p) => snapshot.sizes.has(p));
      const reads = present.length > 0 ? await this.readFiles(snapshot.sha, present, snapshot.sizes) : null;
      const files: Record<string, string | null> = {};
      let readAnyFile = false;
      let confirmedMissingPath = false;
      for (const filePath of relevant) {
        if (!snapshot.sizes.has(filePath)) {
          files[filePath] = null;
          if (targetPaths.includes(filePath)) confirmedMissingPath = true;
          continue;
        }
        const text = wikiRepoFileText(reads?.get(filePath));
        const cleaned = text ? clean(text).slice(0, 8000) : '';
        files[filePath] = cleaned || null;
        if (cleaned !== '') readAnyFile = true;
      }
      const grounded = readAnyFile || confirmedMissingPath || diff.length > 0 || commits.some((c) => c.onOriginMain);
      return {
        evidence: { sha: snapshot.sha, files, diff, commits },
        grounded,
      };
    };
  }

  /**
   * Verify the run's own ops still waiting for their verdict, in two passes at most — the second under each op's
   * retry unit (`verifyWikiOps`); what still has no verdict fails nothing, and once this job has ended the space's next
   * run adopts it ({@link adopt}).
   */
  private async verifyOwn(
    repoVerify?: (item: WikiVerificationItem) => Promise<{ evidence: WikiVerifyRepoEvidence; grounded: boolean }>,
  ): Promise<void> {
    const result = { verified: 0, failed: 0, waitingForNextRun: 0 };
    this.report.verification = result;
    // The extraction's ops first and whole: only then is what they wrote live, for a note's op read after them to be a
    // duplicate of (`maintenance.job.server.claims`). The list says what an entry is when the list is read.
    for (const promptedBy of [false, true]) {
      let refused: Map<string, string> | null = null;
      let failed = 0;
      let stopped = false;
      for (let pass = 0; pass < 2; pass += 1) {
        const summary = await verifyWikiOps(this.jobContext, this.deps.wiki, this.deps.model, {
          sessionId: null,
          jobId: this.jobContext.job.id,
          promptedBy,
          refused,
          recorded: () => this.verdictRecorded(false),
          repoVerify,
        });
        result.verified += summary.verified;
        failed = summary.failed;
        stopped = summary.stopped !== null;
        if (summary.failed === 0 || stopped) break;
        refused = new Map();
        for (const failure of summary.failures) {
          if (failure.refused !== '') refused.set(failure.opId, failure.refused);
        }
      }
      result.failed += failed;
      if (stopped) break;
    }
    if (result.failed > 0) {
      result.waitingForNextRun += result.failed;
      this.jobContext.log(`${result.failed} op(s) of the run's own got no verdict: not live, and the next run adopts ${result.failed === 1 ? 'it' : 'them'}`);
    }
  }

  /**
   * Verify what ended sessions and the space's ended runs — their jobs, never this one — left waiting for their
   * verification in the space (`reviewModes.verification.adoption`): at most `rules.adoptOpsMax` of them, oldest first,
   * after the run's own. Once `this.snapshot !== null` on git, also verifies repo-backed negative ops from active
   * sessions so they do not wait for session end. One left without a verdict waits for the next run.
   */
  private async adopt(
    repoVerify?: (item: WikiVerificationItem) => Promise<{ evidence: WikiVerifyRepoEvidence; grounded: boolean }>,
  ): Promise<void> {
    const { job } = this.jobContext;
    const summary = await verifyWikiOps(this.jobContext, this.deps.wiki, this.deps.model, {
      sessionId: null,
      jobId: job.id,
      adopt: true,
      includeActiveNegativeOps: repoVerify !== undefined,
      max: WIKI_MAINTENANCE_JOB.adoptOpsMax,
      recorded: () => this.verdictRecorded(true),
      repoVerify,
    });
    this.report.verification ??= { verified: 0, failed: 0, waitingForNextRun: 0 };
    this.report.verification.adopted = { ops: summary.looked, verified: summary.verified, failed: summary.failed };
    this.report.verification.waitingForNextRun += summary.failed;
    this.jobContext.log(`adopted ${summary.looked} op(s) ended sessions and runs left waiting for their verification: ${summary.verified} verified, `
      + `${summary.failed} without a verdict, which wait for the next run`);
  }

  /**
   * Re-check the space's anchors (`anchorRules.verify`): a page of the entries that carry one — the most the
   * anchors list names, `listEntriesMax` — the page's checks as one `wiki_repo_op` the space's runner
   * executes, and each entry's result written back through the server's own writer in reports of at most
   * `reportEntriesMax` entries.
   *
   * WHY A PAGE IS THE FULL `listEntriesMax` (2026-10-10, the canary's 30-minute rounds). An operation costs
   * about what its wait costs however few anchors it carries: the runner claims it at its next heartbeat (30 s,
   * so ~15 s on average), fetches origin/main (~4 s), and answers. The checks themselves are cheap — measured
   * on this repository, a path anchor's `cat-file -e` is ~1.4 ms, a commit anchor's `merge-base --is-ancestor`
   * ~1.7 ms, a symbol anchor's `grep` ~35 ms, and a production space carries path and commit anchors and no
   * symbols. At the list's default page of 50 entries, the canary's 7,600-7,700 anchors (some 4,400 entries,
   * ~1.7 anchors an entry) went out as ~88 operations, one at a time, and took about 30 minutes. A page of
   * `listEntriesMax` (200) entries puts the same anchors in ~22 operations: ~250-350 anchors and 20-40 KB of
   * JSON each, a few hundred milliseconds of git, and ~20 s an operation end to end — ~8 minutes a round. Even
   * a page whose every entry carries `limits.listMaxItems` (20) anchors — 4,000 anchors, ~500-800 KB, still far
   * inside `repoOps.operationBytes` — is a few seconds of git, well inside the 300 s the run waits for one
   * operation (`maintenance.job.server.rules.repoWaitSeconds`). Operations are sent one at a time, and stay
   * that way while the runner's own fetch lock is one release away (97b8de07f, runner 0.1.228).
   *
   * The page's anchors reach the runner as ONE flat list, so the index the runner echoes is the
   * anchor's place in THAT list — renumbered here as the list is built — and the checks come back
   * through `slots` to (entry, the anchor's place in its entry). Recording them under the per-entry
   * index instead mapped a page's entries onto each other: every entry took the last entry's verdict
   * for its index, a symbol without a baseline adopted a page-mate's region as its own, and a type
   * that no longer matched was refused and failed the run. Every check the report carries also names
   * its anchor (type, path, symbol, sha), and `recordAnchorChecks` writes it only on that anchor.
   *
   * AN ENTRY WHOSE CHECKS STILL HOLD IS NOT CHECKED AGAIN (2026-10-10, `anchorRules.verify.skip`). A check's
   * answer depends on the anchor and what the commit holds of it, so an entry every one of whose anchors was
   * last checked on exactly this snapshot commit, or found verified on a commit since which nothing its answer
   * depends on has moved — the path's place in the tree, the symbol's file, the commit's ancestry, read from a
   * diff to this commit and from the commits the snapshot reaches (`anchorProof`) — owes nothing: what the list
   * leaves the run (`anchorsDueAt`) is not sent to the runner, not written, and counted in `skipped` alone. A
   * round on a main that moved by a day re-checks the entries whose files moved, not the whole space's ~7,800.
   * One anchor that does not hold re-checks the entry whole, as always, and moves its checks onto this commit;
   * a skipped one keeps its checks where they were. What the counts mean is the contract's
   * (`maintenance.job.server.anchors`).
   *
   * The entries that still owe a check go out together, whichever page they were read on, `listEntriesMax` of
   * them an operation at most: once most of a page is left alone, its few would otherwise each cost an
   * operation's wait — ~39 a round for a handful of entries each.
   */
  private async anchors(): Promise<void> {
    const { job } = this.jobContext;
    if (this.snapshot === null) {
      // The sessions tier (repoOps.tiers): no code anchor can be checked, so none is sent and none written — each keeps
      // its last check and stays due (anchorsDueAt) for the first run that reads the repository. The server's own
      // anchors (criterion, record, merge_evidence) are checked on every tier, and no check writes them yet
      // (anchorRules.verify.typesNote): there is nothing more for this step to do.
      this.report.anchors = { entries: 0, changed: 0, missing: 0, skipped: 0 };
      this.jobContext.log('the repository cannot be read: the code anchors keep their last checks and wait for a run that reads it');
      return;
    }
    const folder = this.snapshot.source === 'folder';
    const proof = folder ? { sha: this.snapshot.sha, source: 'folder' as const, reaches: new Set<string>(), changed: new Map() } : await this.anchorProof();
    let after: string | null = null;
    let entries = 0;
    let changed = 0;
    let missing = 0;
    let skipped = 0;
    let refused = 0;
    let failed = 0;
    const skippedIds: string[] = [];
    const pending: WikiAnchorDueEntry[] = [];
    for (;;) {
      const page = await listWikiAnchorsForJob(this.deps.prisma, {
        ownerId: job.ownerId, spaceId: job.spaceId, after, limit: WIKI_ANCHOR_RULES.listEntriesMax, proof,
      });
      after = page.next;
      for (const entry of page.entries) if (entry.anchors.length === 0) skippedIds.push(entry.entryId);
      skipped += page.entries.filter((entry) => entry.anchors.length === 0).length;
      pending.push(...page.entries.filter((entry) => entry.anchors.length > 0));
      while (pending.length >= WIKI_ANCHOR_RULES.listEntriesMax || (after === null && pending.length > 0)) {
        const wanted = pending.splice(0, WIKI_ANCHOR_RULES.listEntriesMax);
        // One flat list for the operation: the runner echoes each check's place in this list, so
        // `slots` — not the per-entry index the checks are recorded under — is what maps a check home.
        const slots: Array<{ entry: number; anchor: number }> = [];
        const flat = wanted.flatMap((entry, entryAt) =>
          entry.anchors.map((anchor) => {
            slots.push({ entry: entryAt, anchor: anchor.index });
            return { ...anchor, index: slots.length - 1 };
          }),
        );
        const settled = await this.operation('anchors', { sha: this.snapshot?.sha ?? '', anchors: flat }, 'the anchor checks');
        if (settled.state !== 'succeeded') {
          throw new WikiJobInfraError(`REPO_OP_FAILED: the anchor checks ${settled.state}: ${settled.error ?? ''}`);
        }
        const answer = (settled.result?.anchors ?? {}) as { sha?: string; anchors?: unknown[] };
        const byEntry = wanted.map(() => new Map<number, WikiAnchorCheckInput>());
        let unanswered = 0;
        for (const reported of Array.isArray(answer.anchors) ? answer.anchors : []) {
          // The runner's answer is one check per anchor it was handed, echoing the index and the
          // type. A row that names no anchor this page asked about cannot be laid back at all; a row
          // whose echo or state does not hold up leaves its own slot unfilled, and the shortfall
          // below counts it. Either way the run fails rather than guess which anchor a verdict
          // belongs to.
          if (!wikiImportIsObject(reported) || typeof reported.index !== 'number' || !Number.isInteger(reported.index)
            || reported.index < 0 || reported.index >= slots.length) {
            unanswered += 1;
            continue;
          }
          const slot = slots[reported.index]!;
          const asked = flat[reported.index]!;
          const state = reported.state === 'verified' || reported.state === 'changed' || reported.state === 'missing' ? reported.state : null;
          if (!state || reported.type !== asked.type) continue;
          byEntry[slot.entry]!.set(slot.anchor, {
            index: slot.anchor,
            type: asked.type,
            state,
            ...(asked.type === 'symbol' && state !== 'missing' && typeof reported.regionSha256 === 'string' ? { regionSha256: reported.regionSha256 } : {}),
            ...(asked.type === 'path' || asked.type === 'symbol' ? { path: asked.path } : {}),
            ...(asked.type === 'symbol' ? { symbol: asked.symbol } : {}),
            ...(asked.type === 'commit' ? { sha: asked.sha } : {}),
          });
        }
        unanswered += flat.length - byEntry.reduce((total, checks) => total + checks.size, 0);
        if (unanswered > 0) {
          throw new WikiJobContentError(`the anchor checks answered ${unanswered} of the ${flat.length} anchor(s) asked for: the run refuses to guess whose the rest were`);
        }
        // The page is written back in reports of at most `reportEntriesMax` entries, the most
        // `recordAnchorChecks` takes (`anchorReportShape`) — what one page of the list's default size
        // used to be. Each entry is recorded on its own, so what is written and what is counted below
        // do not depend on where the page's reports fall.
        const ref = String(answer.sha ?? this.snapshot?.sha ?? '');
        const reported = wanted.map((entry, entryAt) => ({
          entryId: entry.entryId,
          revision: entry.revision,
          checks: entry.anchors.flatMap((anchor) => {
            const check = byEntry[entryAt]!.get(anchor.index);
            return check ? [check] : [];
          }),
        }));
        for (let from = 0; from < reported.length; from += WIKI_ANCHOR_RULES.reportEntriesMax) {
          const written = await this.deps.wiki.recordAnchorChecks(
            { ownerId: job.ownerId, jobId: job.id },
            job.spaceId,
            { ref, entries: reported.slice(from, from + WIKI_ANCHOR_RULES.reportEntriesMax), ...(folder ? { source: 'folder' } : {}) },
          );
          for (const outcome of written.outcomes) {
            if (outcome.status !== 'recorded') {
              if (outcome.status === 'refused') refused += 1;
              else failed += 1;
              continue;
            }
            entries += 1;
            if (outcome.anchorState === 'changed') changed += 1;
            if (outcome.anchorState === 'missing') missing += 1;
          }
        }
      }
      if (after === null) break;
    }
    // An entry an earlier attempt of this run checked stands checked at this commit, and this attempt left it alone: it
    // is the run's, counted checked and not skipped (contract `jobs.carry`). In a run nothing replayed there is none.
    const before = await anchorsCheckedSince(this.deps.prisma, { ownerId: job.ownerId, spaceId: job.spaceId, entryIds: skippedIds, since: this.runStarted });
    this.report.anchors = {
      entries: entries + before.entries,
      changed: changed + before.changed,
      missing: missing + before.missing,
      skipped: skipped - before.entries,
    };
    if (failed > 0 || refused > 0) {
      throw new WikiJobContentError(`git could not check ${failed} anchor(s), and the server refused ${refused} entr(ies)`);
    }
    this.jobContext.log(`re-checked the anchors of ${entries} entr(ies): ${changed} changed, ${missing} missing; `
      + `left ${skipped} entr(ies) alone: every anchor of theirs still held at this commit`);
  }

  private readonly diffCache = new Map<string, Array<{ path: string; from: string | null; status: string }>>();
  private researchSnapshot: ChallengeSnapshot | null = null;

  private async cachedDiff(base: string, head: string): Promise<Array<{ path: string; from: string | null; status: string }>> {
    const key = `${base}..${head}`;
    if (!this.diffCache.has(key)) this.diffCache.set(key, (await this.diffOf(base, head)).files);
    return this.diffCache.get(key)!;
  }

  private async collectStalenessPreAnchors(): Promise<Array<{ id: string; anchorCheckedRef: string; anchors: Prisma.JsonValue }>> {
    const snapshot = this.snapshot;
    if (!snapshot || snapshot.source !== 'git') return [];
    const { ownerId, spaceId } = this.jobContext.job;
    const reaches = new Set((snapshot.index.commits ?? []).map((sha) => sha.toLowerCase()));
    const limit = this.deps.stalenessSweepMax ?? WIKI_STALENESS_SWEEP.maxEntriesPerRun;
    const rows = await listStaleMachineCandidates(this.deps.prisma, ownerId, spaceId, snapshot.sha, Math.max(limit * 8, 200));
    return rows.filter((row) => reaches.has(row.anchorCheckedRef.toLowerCase()));
  }

  /**
   * Bounded proactive staleness sweep (contract `maintenance.job.stalenessSweep`): selects up to
   * `stalenessSweepMax` (default 25) Machine-Tier entries whose anchored file paths were modified on
   * origin/main since `anchorCheckedRef` (even when the file still exists), researches them against
   * origin/main via the Phase 2 triage pipeline, and applies verdicts within the 10% circuit breaker.
   */
  private async stalenessSweep(
    preCandidates: ReadonlyArray<{ id: string; anchorCheckedRef: string; anchors: Prisma.JsonValue }>,
  ): Promise<void> {
    const snapshot = this.snapshot;
    if (!snapshot || snapshot.source !== 'git') return;
    const { ownerId, spaceId, id: jobId } = this.jobContext.job;
    const automatic = await this.deps.prisma.wikiSpace.findFirst({
      where: { id: spaceId, ownerId, settings: { path: ['reviewMode'], equals: 'automatic' } },
      select: { id: true },
    });
    if (!automatic) return;

    // Strictly respect the 10% run circuit breaker before spending model calls.
    const run = await wikiMaintenanceRunChanges(this.deps.prisma, ownerId, spaceId, { jobId, sessionId: null });
    const active = await this.deps.prisma.wikiEntry.count({ where: { ownerId, spaceId, status: 'active' } }) - run.activeDelta;
    if (active >= WIKI_REVIEW_RULES.breakerMinActiveEntries) {
      const limit = Math.floor((active * WIKI_REVIEW_RULES.breakerMaxChangedPercent) / 100);
      if (run.changed.length >= limit) {
        this.jobContext.log(`staleness sweep skipped: run circuit breaker already at ${run.changed.length}/${limit}`);
        return;
      }
    }

    const maxEntries = this.deps.stalenessSweepMax ?? WIKI_STALENESS_SWEEP.maxEntriesPerRun;
    const picked: Array<{ id: string; baseRef: string; modifiedPaths: string[] }> = [];
    const diffNames = new Map<string, WikiAnchorDiffNames>();
    let extraDiffs = 0;
    const maxExtraDiffs = WIKI_MAINTAIN_JOB.anchorDiffsMax;

    for (const candidate of preCandidates) {
      if (picked.length >= maxEntries) break;
      const base = candidate.anchorCheckedRef;
      let names = diffNames.get(base);
      if (!names) {
        const key = `${base}..${snapshot.sha}`;
        if (!this.diffCache.has(key)) {
          if (extraDiffs >= maxExtraDiffs) continue;
          extraDiffs += 1;
        }
        try {
          const files = await this.cachedDiff(base, snapshot.sha);
          names = anchorDiffNames(files);
          diffNames.set(base, names);
        } catch {
          continue;
        }
      }
      const anchors = storedAnchors(candidate.anchors);
      const modifiedPaths = [...new Set(
        anchors.flatMap((anchor) => {
          if (anchor.type !== 'path' && anchor.type !== 'symbol') return [];
          const normalized = anchorGitPath(anchor.path);
          return normalized !== null && names!.any.has(normalized) ? [anchor.path] : [];
        }),
      )];
      if (modifiedPaths.length > 0) picked.push({ id: candidate.id, baseRef: base, modifiedPaths });
    }
    if (!picked.length) return;

    // Re-read current entry state after anchors() and triageChallenges() so entries that just became
    // challenged or inactive are skipped and current revisions/anchors match.
    const currentEntries = await this.deps.prisma.wikiEntry.findMany({
      where: {
        ownerId,
        spaceId,
        id: { in: picked.map((item) => item.id) },
        status: 'active',
        challenged: false,
        trust: { in: ['auto', 'unreviewed'] },
        kind: { not: 'principle' },
      },
      select: { id: true, kind: true, title: true, summary: true, fields: true, anchors: true, currentRevision: true },
    });
    const byId = new Map(currentEntries.map((entry) => [entry.id, entry]));
    const candidates: WikiStalenessCandidate[] = [];
    for (const item of picked) {
      const entry = byId.get(item.id);
      if (!entry) continue;
      candidates.push({
        id: entry.id,
        kind: entry.kind,
        title: entry.title,
        summary: entry.summary,
        fields: entry.fields,
        anchors: entry.anchors,
        currentRevision: entry.currentRevision,
        baseRef: item.baseRef,
        modifiedPaths: item.modifiedPaths,
      });
    }
    if (!candidates.length) return;

    const literals = await ownerEnvLiterals(this.deps.prisma, ownerId);
    const repo = this.challengeSnapshot(snapshot);
    const research: WikiStalenessResearch[] = [];
    for (const candidate of candidates) {
      research.push(await researchWikiStaleness(candidate, repo, literals, (id, system, prompt, maxTokens) =>
        this.askResearch('stalenessSweep', id, system, prompt, maxTokens)).catch((error: unknown) => {
        // One answer stuck in a loop ends this entry's investigation, not the sweep (2026-12-18: 79 of them).
        if (!(error instanceof WikiModelAnswerLooped)) throw error;
        this.jobContext.log(`entry ${candidate.id}: no answer could be taken (${error.message})`);
        return unansweredWikiStaleness(candidate, repo, error.message);
      }));
      if (this.snapshot?.sha !== snapshot.sha) return;
    }
    const result = await this.deps.wiki.applyStalenessResearch(ownerId, spaceId, jobId, research);
    this.report.staleness = result;
    this.jobContext.log(`staleness sweep checked ${result.checked} path-modified Machine-Tier entr(ies): `
      + `${result.kept} kept, ${result.amended} amended, ${result.retired} retired, ${result.unsettled} unsettled`);
  }

  private async triageChallenges(): Promise<void> {
    const snapshot = this.snapshot!;
    const { ownerId, spaceId, id: jobId } = this.jobContext.job;
    // Verification can trip the space back to Tiered in this same run.
    const automatic = await this.deps.prisma.wikiSpace.findFirst({
      where: { id: spaceId, ownerId, settings: { path: ['reviewMode'], equals: 'automatic' } }, select: { id: true },
    });
    if (!automatic) return;
    const { prisma } = this.deps;
    const generation = this.jobContext.job.leaseGeneration;
    const repo = this.challengeSnapshot(snapshot);
    let pending = this.carry.triage;
    let challenges: Awaited<ReturnType<typeof openWikiChallenges>>;
    if (pending === undefined) {
      // A job handed back by an older worker may already have saved a batch, even without a changeset.
      const recorded = await prisma.wikiChangesetOp.findMany({
        where: { ownerId, op: 'challenge', changeset: { spaceId }, OR: [
          { payload: { path: ['research', 'jobId'], equals: jobId } },
          { payload: { path: ['researchFailure', 'jobId'], equals: jobId } },
        ] },
        select: { id: true },
      });
      const max = this.deps.triageChallengesMax ?? WIKI_CHALLENGE_TRIAGE.max;
      challenges = await openWikiChallenges(prisma, ownerId, spaceId, repo, max - recorded.length, recorded.map(({ id }) => id), this.answers);
      pending = challenges.map(({ id }) => id);
      if (!await writeWikiJobCarry(prisma, { id: jobId, generation, carry: { ...this.carry, triage: pending } })) {
        throw new WikiModelWaitCancelled();
      }
      this.carry.triage = pending;
    } else {
      challenges = await readOpenWikiChallenges(prisma, ownerId, spaceId, pending);
    }
    if (!challenges.length) return;
    const literals = await ownerEnvLiterals(prisma, ownerId);
    for (const challenge of challenges) {
      // A request the model server kept failing ends this challenge's investigation, not the run (2026-12-17: one
      // mid-stream 500 ended an 85-minute run): the challenge keeps the failure, and a later run asks again. So does an
      // answer that fell into a repetition loop.
      const finding = await researchWikiChallenge(challenge, repo, literals, (id, system, prompt, maxTokens) =>
        this.askResearch('triageChallenges', id, system, prompt, maxTokens)).catch((error: unknown) => {
        return unansweredWikiChallenge(challenge, repo, whyUnanswered(error));
      });
      if (this.snapshot?.sha !== snapshot.sha) return;
      this.jobContext.log(`challenge ${challenge.id}: ${finding.failed ? `no answer could be taken (${finding.rationale})`
        : finding.question ? 'asked the owner a question' : finding.verdict}${finding.answered ? ', continuing from the owner\'s answer' : ''}`
        + ` after ${finding.rounds} round(s)${finding.objection ? ', and an objection' : ''}`);
      const remaining = pending.slice(pending.indexOf(challenge.id) + 1);
      if (!await this.deps.wiki.applyChallengeResearch(ownerId, spaceId, jobId, finding, {
        generation, carry: { ...this.carry, triage: remaining },
      })) throw new WikiModelWaitCancelled();
      this.carry.triage = remaining;
    }
  }

  /**
   * Settle the space's pending spot checks itself (contract `reviewModes.spotChecks.settled`): an Automatic space's agent
   * researches what its review mode applied and drew, with the challenges' investigation, and maintenance applies the
   * conclusion as its own decision. Each finding is recorded with the advance of the remaining selection, as triage's are.
   */
  private async settleSpotChecks(): Promise<void> {
    const snapshot = this.snapshot!;
    const { ownerId, spaceId, id: jobId } = this.jobContext.job;
    const automatic = await this.deps.prisma.wikiSpace.findFirst({
      where: { id: spaceId, ownerId, settings: { path: ['reviewMode'], equals: 'automatic' } }, select: { id: true },
    });
    if (!automatic) return;
    const { prisma } = this.deps;
    const generation = this.jobContext.job.leaseGeneration;
    const repo = this.challengeSnapshot(snapshot);
    let pending = this.carry.spotChecks;
    if (pending === undefined) {
      pending = await openWikiSpotChecks(prisma, ownerId, spaceId, repo, this.runStarted, this.deps.triageChallengesMax ?? WIKI_CHALLENGE_TRIAGE.max);
      if (!await writeWikiJobCarry(prisma, { id: jobId, generation, carry: { ...this.carry, spotChecks: pending } })) {
        throw new WikiModelWaitCancelled();
      }
      this.carry.spotChecks = pending;
    }
    const candidates = await readOpenWikiSpotChecks(prisma, ownerId, spaceId, pending);
    if (!candidates.length) return;
    const report = this.report.spotChecks ??= { checked: 0, kept: 0, amended: 0, retired: 0, unsettled: 0, deferred: 0, conflict: 0 };
    const literals = await ownerEnvLiterals(prisma, ownerId);
    for (const candidate of candidates) {
      const finding = await researchWikiSpotCheck(candidate, repo, literals, (id, system, prompt, maxTokens) =>
        this.askResearch('settleSpotChecks', id, system, prompt, maxTokens)).catch((error: unknown) => {
        return unansweredWikiSpotCheck(candidate, repo, whyUnanswered(error));
      });
      if (this.snapshot?.sha !== snapshot.sha) return;
      const remaining = pending.slice(pending.indexOf(candidate.id) + 1);
      const outcome = await this.deps.wiki.applySpotCheckResearch(ownerId, spaceId, jobId, finding, {
        generation, carry: { ...this.carry, spotChecks: remaining },
      });
      if (outcome === null) throw new WikiModelWaitCancelled();
      this.carry.spotChecks = remaining;
      this.jobContext.log(`spot check ${candidate.id}: ${finding.failed ? `no answer could be taken (${finding.rationale})` : finding.verdict}`
        + ` after ${finding.rounds} round(s)${finding.objection ? ', and an objection' : ''}: ${outcome}`);
      if (outcome === 'skipped') continue;
      report.checked += 1;
      report[outcome] += 1;
    }
  }

  /** The snapshot as the challenge and staleness research reads it, the same one for both steps. */
  private challengeSnapshot(snapshot: WikiMaintainSnapshot): ChallengeSnapshot {
    if (this.researchSnapshot?.sha === snapshot.sha) return this.researchSnapshot;
    this.researchSnapshot = challengeSnapshotOf(snapshot.sha, snapshot.source, snapshot.index, {
      diff: async (from, to = snapshot.sha) => {
        try {
          return await this.cachedDiff(from, to);
        } catch (error) {
          // A diff git could not make leaves that much less evidence; one that did not settle is the platform's, as ever.
          if (!(error instanceof WikiJobInfraError) || !error.message.startsWith('REPO_OP_FAILED')) throw error;
          this.jobContext.log(error.message);
          return [];
        }
      },
      files: async (paths, sha = snapshot.sha) => {
        const available = sha === snapshot.sha ? paths.filter((path) => snapshot.sizes.has(path)) : paths;
        const reads = available.length ? await this.readFiles(sha, available, snapshot.sizes) : null;
        return Object.fromEntries(paths.map((path) => [path, wikiRepoFileText(reads?.get(path)) || null]));
      },
      // What files say, at the snapshot's commit (a folder: as it is now), through the runner (repoOps.kindRuns.grep).
      ...(this.searchesContents ? { grep: async ({ pattern, regex, path }) => {
        const what = `the content search for "${pattern}"`;
        const settled = await this.operation('grep', { sha: snapshot.sha, pattern, ...(regex ? { regex: true } : {}), ...(path ? { path } : {}) }, what);
        // A search the runner could not make leaves that much less evidence, and the look says so.
        if (settled.state !== 'succeeded') {
          this.jobContext.log(`${what} ${settled.state}: ${settled.error ?? 'no reason given'}`);
          return null;
        }
        return grepAnswerOf(settled.result);
      } } : {}),
    });
    return this.researchSnapshot;
  }

  private async askResearch(step: string, id: string, system: string, prompt: string, maxTokens: number): Promise<string> {
    const unit = id + '#' + createHash('sha256').update(system + prompt).digest('hex').slice(0, 16);
    return (await this.ask(step, unit, system, prompt, maxTokens)).text;
  }

  /**
   * What lets the anchors step leave a check standing (`anchorRules.verify.skip`): the snapshot's commit, the commits
   * it reaches, and the names of one diff to it from each commit the space's anchors were last checked at — the
   * commits most anchors were checked at first, `anchorDiffsMax` of them at most, each asked once the one before it
   * has settled. A commit the snapshot does not reach gets none, and neither does one past the cap: their entries are
   * checked again, which moves their checks onto this commit. A diff the runner could not make vouches for nothing.
   */
  private async anchorProof(): Promise<WikiAnchorProof> {
    const { job } = this.jobContext;
    const head = this.snapshot?.sha ?? '';
    const reaches = new Set((this.snapshot?.index.commits ?? []).map((commit) => commit.toLowerCase()));
    const refs = (await anchorCheckRefs(this.deps.prisma, { ownerId: job.ownerId, spaceId: job.spaceId, sha: head }))
      .filter((row) => reaches.has(row.ref));
    const changed = new Map<string, WikiAnchorDiffNames>();
    for (const { ref } of refs.slice(0, WIKI_MAINTAIN_JOB.anchorDiffsMax)) {
      const what = `the diff ${ref.slice(0, 12)}..${head.slice(0, 12)}`;
      const settled = await this.operation('diff', { from: ref, to: head }, what);
      if (settled.state !== 'succeeded') {
        this.jobContext.log(`${what} ${settled.state}: the anchors last checked at ${ref.slice(0, 12)} are checked again`);
        continue;
      }
      const files = diffAnswerOf(settled).files;
      this.diffCache.set(`${ref}..${head}`, files);
      changed.set(ref, anchorDiffNames(files));
    }
    const left = refs.slice(WIKI_MAINTAIN_JOB.anchorDiffsMax);
    this.jobContext.log(`anchors were last checked at ${refs.length} other commit(s) the snapshot reaches: ${changed.size} diffed`
      + (left.length > 0
        ? `, and the ${left.reduce((total, row) => total + row.anchors, 0)} anchor(s) checked at the other ${left.length} are checked again`
        : ''));
    return { sha: head, reaches, changed };
  }

  // ── The documents ─────────────────────────────────────────────────────────────────────────────

  /** The documents step: never fails the run; what it could not do it reports, and the next run takes it up. */
  private async docs(): Promise<void> {
    const report: WikiMaintainDocsReport = {
      planVersion: null,
      affected: { byEntries: 0, byRepo: 0, stale: 0, unwritten: 0, total: 0 },
      withdrawn: { paths: 0, sentences: 0 },
      sections: { written: 0, unchanged: 0, failed: 0 },
      unplaced: { designDocs: 0, entries: 0 },
      proposal: null,
      tokens: { input: 0, output: 0, calls: 0 },
      seconds: 0,
    };
    this.report.docs = report;
    if (this.context.catchUp !== null) {
      report.skipped = 'catching_up';
      this.jobContext.log('the space is catching up: its oldest fact not taken in is more than a day old, so no document was written and '
        + 'no change to the plan proposed — the first run after it has caught up writes what changed meanwhile');
      return;
    }
    if (this.snapshot === null) {
      // The sessions tier (repoOps.tiers): as a run made while catching up, the step is skipped whole, and the first run
      // that reads the repository writes what changed meanwhile — the entries' sections from the server's own record, the
      // repository's from the diff since each section's commit.
      report.skipped = 'no_repository';
      this.jobContext.log('the repository cannot be read: no document was written and no change to the plan proposed — '
        + 'the first run that reads it writes what changed meanwhile');
      return;
    }
    const started = Date.now();
    this.docsStarted = started;
    try {
      await this.writeDocs(report);
    } catch (error) {
      // The worker stopping is not the documents' failure to report: the run is the next process's to finish.
      if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
      report.error = cutRunes((error as Error).message, 600);
      this.jobContext.log(`documents: ${(error as Error).message} — the run goes on; the next run takes them up again`);
    }
    // An Automatic space's plan proposals are maintenance's to take (contract `plan.proposals.automatic`): this run's, and
    // any an earlier one left pending. Never the run's failure: one left untaken waits for the next run, or the owner.
    try {
      const { job } = this.jobContext;
      const confirmed = await this.deps.plans.acceptPendingInAutomatic({ ownerId: job.ownerId, spaceId: job.spaceId, wikiJobId: job.id });
      if (confirmed.length > 0) {
        report.planConfirmed = confirmed;
        this.jobContext.log(`accepted and confirmed ${confirmed.length} plan proposal(s) itself, as Automatic does: version(s) ${confirmed.join(', ')}`);
      }
    } catch (error) {
      if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
      this.jobContext.log(`the plan's proposals were left pending: ${cutRunes((error as Error).message, 300)} — the next run takes them up again`);
    }
    // The step's tokens are its requests', read with the run's (`wholeReport`).
    report.seconds = Math.trunc((Date.now() - started) / 1000);
  }

  /** What the run writes again, and the one change to the plan it may propose. */
  private async writeDocs(report: WikiMaintainDocsReport): Promise<void> {
    const { prisma } = this.deps;
    const { job } = this.jobContext;
    const affected = await wikiDocsAffected(prisma, job.ownerId, job.spaceId);
    if (!affected.plan) {
      report.skipped = 'no_confirmed_plan';
      this.jobContext.log('no confirmed plan: the space\'s owner has not confirmed a plan, so no document was written — the entries were');
      return;
    }
    report.planVersion = affected.plan.version;
    const planVersion = await this.deps.plans.version(job.ownerId, job.spaceId, affected.plan.version);
    this.plan = wikiMaintainPlanOf(planVersion);
    const head = this.snapshot?.sha ?? '';
    report.repoSha = head;
    const state = await this.deps.docs.writerState(this.jobPrincipal(), job.spaceId);
    const stored = new Map<string, Map<string, WikiDocsStoredSection>>();
    for (const doc of state.docs) {
      stored.set(doc.slug, new Map(doc.sections.map((section) => [section.key, { materialSha256: section.materialSha256, stale: section.stale }])));
    }

    const take = new Map<string, Set<string>>();
    const add = (doc: string, key: string): boolean => {
      const keys = take.get(doc) ?? new Set<string>();
      if (keys.has(key)) return false;
      keys.add(key);
      take.set(doc, keys);
      return true;
    };
    // Each count's sections by name as well: what the run carries, so that a replay counts each section once.
    const named = { byEntries: [] as string[], byRepo: [] as string[], stale: [] as string[], unwritten: [] as string[] };
    // The server's half: the entries, and what a withdrawn sentence left stale.
    for (const section of affected.sections) {
      add(section.doc, section.key);
      if (section.stale) {
        report.affected.stale += 1;
        named.stale.push(`${section.doc}#${section.key}`);
      } else {
        report.affected.byEntries += 1;
        named.byEntries.push(`${section.doc}#${section.key}`);
      }
    }
    // The repository's half, here: what changed on origin/main under a written section's feet.
    const { changed, gone } = await this.repoAffected(planVersion, state, head);
    for (const ref of changed) add(ref.doc, ref.key);
    report.affected.byRepo = changed.length;
    named.byRepo.push(...changed.map((ref) => `${ref.doc}#${ref.key}`));
    if (gone.length > 0) {
      try {
        const answer = await this.deps.docs.withdrawPaths(this.jobPrincipal(), job.spaceId, { repoSha: head, paths: gone });
        report.withdrawn.paths = gone.length;
        report.withdrawn.sentences = answer.withdrawn;
        for (const section of answer.sections) {
          if (!add(section.doc, section.key)) continue;
          report.affected.stale += 1;
          named.stale.push(`${section.doc}#${section.key}`);
        }
        this.jobContext.log(`withdrew ${answer.withdrawn} sentence(s) citing ${gone.length} file(s) gone from origin/main`);
      } catch (error) {
        throw new Error(`the withdrawal could not be recorded: ${(error as Error).message}`);
      }
    }
    // A build waiting or running writes what was never written; with none, the run does.
    if (affected.build === null) {
      for (const doc of this.plan.docs) {
        for (const section of doc.sections) {
          if (stored.get(doc.slug)?.has(section.key)) continue;
          if (!add(doc.slug, section.key)) continue;
          report.affected.unwritten += 1;
          named.unwritten.push(`${doc.slug}#${section.key}`);
        }
      }
    }
    for (const keys of take.values()) report.affected.total += keys.size;
    this.jobContext.log(`documents of plan version ${report.planVersion} at origin/main ${head.slice(0, 12)}: `
      + `${report.affected.total} section(s) to write again — ${report.affected.byEntries} by the entries, ${report.affected.byRepo} by the `
      + `repository, ${report.affected.stale} stale, ${report.affected.unwritten} never written`);
    // What the step took up and withdrew is carried before it writes: a replay finds the sections written, and does not
    // take them up again (contract `jobs.carry`).
    const carried = this.docsCarry();
    carried.planVersion = report.planVersion;
    carried.repoSha = head;
    carried.affected = {
      byEntries: union(carried.affected.byEntries, named.byEntries),
      byRepo: union(carried.affected.byRepo, named.byRepo),
      stale: union(carried.affected.stale, named.stale),
      unwritten: union(carried.affected.unwritten, named.unwritten),
      taken: union(carried.affected.taken, [...take].flatMap(([doc, keys]) => [...keys].map((key) => `${doc}#${key}`))),
    };
    carried.withdrawn = {
      paths: union(carried.withdrawn.paths, report.withdrawn.paths > 0 ? gone.map((one) => one.path) : []),
      sentences: carried.withdrawn.sentences + report.withdrawn.sentences,
    };
    await this.keepDocs();

    let writeError: Error | null = null;
    if (report.affected.total > 0) {
      const summary = await this.writeSections(planVersion, state, stored, take);
      this.docsSummary = summary;
      report.sections = { written: summary.written, unchanged: summary.unchanged, failed: summary.failed };
      if (summary.failed > 0) writeError = new Error(`${summary.failed} section(s) were left unwritten`);
    }
    // What has no place: one proposal at most.
    const cited = new Set<string>();
    for (const doc of this.plan.docs) {
      for (const section of doc.sections) {
        for (const source of section.sources.docs) cited.add(wikiDocCleanPath(source.path));
      }
    }
    for (const path of affected.proposed.paths) cited.add(wikiDocCleanPath(path));
    const designs = await this.newDesignDocs(affected.plan.repoSha ?? '', head, cited);
    report.unplaced = { designDocs: designs.length, entries: affected.unplaced.length + affected.unplacedMore };
    if (designs.length > 0 || affected.unplaced.length > 0) {
      report.proposal = await this.proposePlanChange(designs, affected.unplaced, head, affected.topics);
      if (report.proposal.outcome === 'proposed') {
        // Stored: a replay finds its facts proposed, and proposes nothing of them again.
        this.docsCarry().proposal = report.proposal;
        await this.keepDocs();
      }
    }
    if (writeError) throw writeError;
  }

  /**
   * Write the sections the run took up, through the documents' own writer, and say what it did. Each section written is
   * carried as it is (contract `jobs.carry`): a replay finds it written and leaves it alone.
   */
  private async writeSections(
    planVersion: Awaited<ReturnType<PlansVersion>>,
    state: Awaited<ReturnType<WikiDocs['writerState']>>,
    stored: Map<string, Map<string, WikiDocsStoredSection>>,
    only: Map<string, Set<string>>,
  ): Promise<WikiDocsBuildSummary> {
    const { prisma } = this.deps;
    const { job } = this.jobContext;
    const head = this.snapshot!.sha;
    const literals = await ownerEnvLiterals(prisma, job.ownerId);
    const planDocs: WikiDocsPlanDoc[] = planVersion.docs.map((doc) => ({
      slug: doc.slug,
      title: doc.title,
      question: doc.question,
      audience: doc.audience,
      sections: doc.sections.map((section) => ({
        key: section.key,
        title: section.title,
        kind: section.kind,
        covers: section.covers,
        length: section.length,
        sources: {
          docs: (section.sources?.docs ?? []).map((source) => ({ path: source.path, section: source.section ?? null })),
          code: (section.sources?.code ?? []).map((source) => ({ path: source.path, symbols: source.symbols ?? null })),
          contracts: (section.sources?.contracts ?? []).map((source) => ({ path: source.path })),
          sessions: section.sources?.sessions == null ? null : {
            projects: (section.sources.sessions.projects ?? []).map((project) => ({ id: project.id })),
            since: section.sources.sessions.since ?? null,
            until: section.sources.sessions.until ?? null,
            keywords: section.sources.sessions.keywords ?? null,
            anchorPaths: section.sources.sessions.anchorPaths ?? null,
            entryKinds: section.sources.sessions.entryKinds ?? null,
            topics: section.sources.sessions.topics ?? null,
            evidence: section.sources.sessions.evidence ?? '',
          },
        },
      })),
    }));
    // The read names each project { id, title }: the material takes them as ids (`storedSessionCondition`).
    const conditions = new Map<string, StoredSessionCondition | null>();
    for (const doc of planVersion.docs) {
      for (const section of doc.sections) conditions.set(`${doc.slug}#${section.key}`, storedSessionCondition(section.sources?.sessions));
    }
    const repo = this.snapshotRepo(head, this.snapshot!.files, this.snapshot!.sizes);
    const summary = await runWikiDocsBuild({
      repo,
      prepare: (paths) => repo.prepare(paths),
      material: async (doc, key) => {
        const gathered = await gatherDocMaterial(prisma, this.deps.wiki, {
          ownerId: job.ownerId, spaceId: job.spaceId, condition: conditions.get(`${doc.slug}#${key}`) ?? null, literals,
        });
        return { records: gathered.records, unresolved: gathered.unresolved };
      },
      view: async (slug) => {
        try {
          return await this.deps.docs.writerDoc(this.jobPrincipal(), job.spaceId, slug);
        } catch (error) {
          if (error instanceof NotFoundException) return null;
          throw error;
        }
      },
      write: (slug, request, options) => this.writeDocument(slug, request, options),
      ask: async (call) => {
        try {
          const settled = await this.ask(call.step, call.unit, call.system, call.prompt, WIKI_MAINTAIN_JOB.extractMaxTokens);
          return { text: settled.text, inputTokens: settled.inputTokens, outputTokens: settled.outputTokens };
        } catch (error) {
          if (error instanceof WikiJobContentError) throw new WikiDocsCallFailed(error.message);
          throw error;
        }
      },
      model: this.deps.model,
      log: (message) => this.jobContext.log(message),
      signal: this.jobContext.signal,
    }, {
      spaceId: job.spaceId,
      planVersion: planVersion.version,
      docs: planDocs,
      stored,
      only,
      onSection: async (doc, run, answer) => {
        if (carryWikiDocsSection(this.docsCarry(), doc.slug, run, answer)) await this.keepDocs();
      },
    });
    void state;
    return summary;
  }

  /** The snapshot at one commit, as the documents' writer reads it (`WikiDocsSnapshotRepo`). */
  private snapshotRepo(sha: string, files: readonly string[], sizes: ReadonlyMap<string, number>): WikiDocsSnapshotRepo {
    const ordered = [...files].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    const map = new Map(sizes);
    return new WikiDocsSnapshotRepo(sha, map, ordered, (paths) => this.readFiles(sha, paths, map));
  }

  /**
   * Files read whole at a commit, through the space's runner, asked again when the read failed — cache first,
   * as the documents' build reads (`readWikiRepoFiles`, repoOps.cache): what the space holds is served as it
   * is, and only the rest becomes one `read` operation, packed by the snapshot's sizes. The worker stopping is
   * no failed read: it is thrown as it is.
   */
  private async readFiles(sha: string, paths: readonly string[], sizes: ReadonlyMap<string, number>): Promise<Map<string, WikiRepoFileRead | null>> {
    const what = `${paths.length === 1 ? paths[0] : `${paths.length} files`} at ${sha.slice(0, 12)}`;
    let last = '';
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      // A folder read at the tree hash it had: once it moved, it is read at the one its new snapshot names.
      if (this.snapshot?.source === 'folder' && sha === this.folderSha) {
        sha = this.snapshot.sha;
        sizes = this.snapshot.sizes;
      }
      try {
        return await readWikiRepoFiles({
          prisma: this.deps.prisma,
          repoOps: this.deps.repoOps,
          jobId: this.jobContext.job.id,
          ownerId: this.jobContext.job.ownerId,
          spaceId: this.jobContext.job.spaceId,
          sha,
          paths,
          wholeFile: this.wholeFile,
          sizeOf: (path) => sizes.get(path) ?? 0,
          waitMs: this.deps.repoWaitMs ?? WIKI_MAINTAIN_JOB.repoWaitSeconds * 1000,
          wake: this.deps.repoWake,
          signal: this.jobContext.signal,
        });
      } catch (error) {
        // Not asked again and not reworded: the executor hands the job back, nothing counted (design §5.4).
        if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
        last = (error as Error)?.message ?? String(error);
        if (error instanceof WikiRepoReadFailed && error.reason === 'folder_moved') {
          // The folder changed since its snapshot (design §4.2): its snapshot is taken again once, and read there; a folder
          // that moves again leaves what needed it to a later run.
          const before = this.snapshot?.sha ?? '';
          if (!(await this.snapshotAgain())) {
            throw new WikiJobInfraError(`REPO_OP_FAILED: reading ${what} found the folder moved, after its snapshot was taken again: ${last}`);
          }
          this.folderSha = before;
        }
      }
    }
    throw new WikiJobInfraError(`REPO_OP_FAILED: reading ${what} failed 3 times: ${last}`);
  }

  /** One document's write through the shared writer (`WikiDocs.write`); a refusal is the section's, said as the runner said it. */
  private async writeDocument(
    slug: string,
    request: WikiDocsWriteRequest,
    options?: { forceRewrite?: boolean },
  ): Promise<WikiDocsWriteAnswer> {
    const { job } = this.jobContext;
    try {
      // What the model wrote goes to the shared writer without any U+0000 (contract `jobs.serverWrites`): Postgres keeps
      // none, and a model may copy one out of the code it was shown — the runner gate drops it from a report the same way.
      // Every section it writes over is kept as it stood, as replaced by this maintenance run (docs.versions).
      const answer = await this.deps.docs.write(this.jobPrincipal(), job.spaceId, slug, stripNul(request) as unknown as Record<string, unknown>, {
        reason: 'maintenance',
        jobId: job.id,
        ...(options?.forceRewrite ? { forceRewrite: true } : {}),
      });
      return { status: answer.status, sections: answer.sections, counts: answer.counts };
    } catch (error) {
      if (error instanceof WikiRefusalError) throw new WikiDocsWriteRefused(refusalText(job.spaceId, error));
      if (error instanceof HttpException) throw new WikiDocsWriteRefused(`the server refused the write (${error.getStatus()}): ${error.message}`);
      throw error;
    }
  }

  /**
   * The written sections whose repository material changed on origin/main since the commit each was generated
   * at, and the files they cite that are gone. Sections are taken by the commit they were written at: one
   * `diff` a commit, its names matched against the paths those sections name; for a section a path of which
   * changed, its pieces are read at both commits and compared.
   *
   * THE FILES ARE READ BY COMMIT, NOT BY SECTION (2026-10-10, P10's rounds f098cd24 and 54755b7b). Every diff is
   * asked first, and then the files: what every touched section names, in one `read` at the head, and — commit by
   * commit — what the touched sections of one commit name, in one `read` at that commit, compared as soon as it is
   * read, so one commit's tree is held at a time. The read cache comes first, and more than one operation only where
   * `repoOps.read.operationBytes` packs them so (`readWikiRepoFiles`). Each section's files used to be read as the
   * section was compared, at both ends: two operations a touched section, each mostly the wait for the runner's
   * next heartbeat — 106-108 reads of one file a round, ~430 of the ~590 seconds the comparison took. The same
   * files are read at the same commits and the sections compared in the same order, so `changed` and `gone` are
   * what they were. The diffs stay one a commit — none at the head, none for a commit the snapshot does not
   * reach — and each operation is still asked once the one before it has settled.
   *
   * A RENAME IS TAKEN BY ITS OLD PATH, AND A DELETED FILE IS READ AT ITS COMMIT (2026-10-10), as the runner's
   * comparison took them (`wikiGitChanges`, and `newWikiDocRepo` at the commit itself): the names are keyed by the
   * path at the section's commit (`gitChangesOf`), so either end of a rename touches a section that names it and the
   * old one is withdrawn, `to` where it went; and the commit's files have what the range deleted or renamed away
   * (`baseTreeOf`), so a cited file that is gone is read there and its going changes the section's material. The
   * server used to match a rename by its new path and withdraw that, `to` the old one — a section citing only the old
   * path was not touched, and no sentence citing it was taken back — and read a deleted file at neither commit, so
   * its going changed nothing.
   */
  private async repoAffected(
    planVersion: Awaited<ReturnType<PlansVersion>>,
    state: Awaited<ReturnType<WikiDocs['writerState']>>,
    head: string,
  ): Promise<{ changed: Array<{ doc: string; key: string }>; gone: Array<{ path: string; change: string; to?: string }> }> {
    const shaOf = new Map<string, Map<string, string>>();
    for (const doc of state.docs) {
      shaOf.set(doc.slug, new Map(doc.sections.map((section) => [section.key, section.repoSha])));
    }
    const bySha = new Map<string, WikiMaintainComparedSection[]>();
    for (const doc of planVersion.docs) {
      for (const section of doc.sections) {
        const sha = shaOf.get(doc.slug)?.get(section.key);
        const paths = sectionPaths(section);
        if (sha === undefined || sha === head || paths.length === 0) continue;
        const list = bySha.get(sha) ?? [];
        list.push({ doc: doc.slug, key: section.key, section, paths });
        bySha.set(sha, list);
      }
    }
    // The names: one diff a commit, in the order of their shas — which sections of the commit it touched, and which
    // of the files they cite it deleted or renamed. A commit the snapshot does not reach has no diff and nothing
    // to read: its sections are taken as changed.
    const commits: Array<{
      sha: string;
      sections: WikiMaintainComparedSection[];
      files: Array<{ status: string; path: string; from: string | null }> | null;
      touched: WikiMaintainComparedSection[];
    }> = [];
    const goneSeen = new Set<string>();
    const gone: Array<{ path: string; change: string; to?: string }> = [];
    for (const sha of [...bySha.keys()].sort()) {
      const sections = bySha.get(sha)!;
      if (!(this.snapshot?.index.commits ?? []).some((commit) => commit.toLowerCase() === sha.toLowerCase())) {
        this.jobContext.log(`the snapshot does not have commit ${sha.slice(0, 12)} some sections were written at: `
          + `${sections.length} section(s) are taken as changed`);
        commits.push({ sha, sections, files: null, touched: [] });
        continue;
      }
      const diff = await this.diffOf(sha, head);
      if (diff.files.length === 0) continue;
      const changes = gitChangesOf(diff.files);
      const touched: WikiMaintainComparedSection[] = [];
      for (const pending of sections) {
        let touches = false;
        for (const [path, change] of changes) {
          if (!pathNamed(path, pending.paths)) continue;
          touches = true;
          if ((change.status === 'D' || change.status === 'R') && !goneSeen.has(path)) {
            goneSeen.add(path);
            gone.push(change.status === 'R' ? { path, change: 'renamed', to: change.to } : { path, change: 'deleted' });
          }
        }
        if (touches) touched.push(pending);
      }
      commits.push({ sha, sections, files: diff.files, touched });
    }
    // The files: what every touched section names, read at the head in one read; then, commit by commit, what the
    // commit's touched sections name, read there in one read and compared section by section, in the order the
    // comparison has always gone in.
    const headRepo = this.snapshotRepo(head, this.snapshot?.files ?? [], this.snapshot?.sizes ?? new Map<string, number>());
    await headRepo.prepare(commits.flatMap((commit) => commit.touched.flatMap((pending) => pending.paths)));
    const changed: Array<{ doc: string; key: string }> = [];
    for (const commit of commits) {
      if (commit.files === null) {
        for (const pending of commit.sections) changed.push({ doc: pending.doc, key: pending.key });
        continue;
      }
      if (commit.touched.length === 0) continue;
      const tree = baseTreeOf(this.snapshot!.files, this.snapshot!.sizes, commit.files);
      const base = this.snapshotRepo(commit.sha, tree.files, tree.sizes);
      await base.prepare(commit.touched.flatMap((pending) => pending.paths));
      for (const pending of commit.touched) {
        const before = wikiDocRepoPieces(base, pending.section as never);
        const after = wikiDocRepoPieces(headRepo, pending.section as never);
        if (!samePieces(before.pieces, after.pieces)) changed.push({ doc: pending.doc, key: pending.key });
      }
    }
    // By the paths' bytes, as the runner's `sort.Slice` compared Go strings.
    gone.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
    return { changed, gone };
  }

  /** `git diff --name-status -M` between two commits, as the space's runner answers it. */
  private async diffOf(from: string, to: string, docPaths?: string[]): Promise<{ files: Array<{ status: string; path: string; from: string | null }>; docs: string[] }> {
    const settled = await this.operation('diff', { from, to, docPaths }, `the diff ${from.slice(0, 12)}..${to.slice(0, 12)}`);
    if (settled.state !== 'succeeded') {
      throw new WikiJobInfraError(`REPO_OP_FAILED: the diff ${from.slice(0, 12)}..${to.slice(0, 12)} ${settled.state}: ${settled.error ?? ''}`);
    }
    return diffAnswerOf(settled);
  }

  /**
   * Every Markdown file under docs/ — outside `docs/mocks` and `docs/evidence` — that origin/main added, or
   * renamed into place, since the commit the plan's references were checked at, that no section cites and no
   * proposal names; each with its title, headings and opening.
   */
  private async newDesignDocs(base: string, head: string, cited: ReadonlySet<string>): Promise<WikiNewDesignDoc[]> {
    if (base === '' || base === head) return [];
    const known = (this.snapshot?.index.commits ?? []).some((commit) => commit.toLowerCase() === base.toLowerCase());
    if (!known) {
      this.jobContext.log(`the snapshot does not have commit ${base.slice(0, 12)} the plan's references were checked at: `
        + 'no design document is taken as new');
      return [];
    }
    const diff = await this.diffOf(base, head, wikiPlanDocPaths(this.plan?.docs ?? []));
    const renames = new Map(diff.files.filter((file) => file.status.startsWith('R')).map((file) => [file.path, file.from ?? '']));
    const docs: WikiNewDesignDoc[] = [];
    for (const path of diff.docs) {
      if (!path.toLowerCase().endsWith('.md') || cited.has(path)) continue;
      if (WIKI_MAINTAIN_JOB.docsExcluded.some((dir) => path.startsWith(dir))) continue;
      const content = await this.readWholeFile(head, path);
      if (content === null) continue;
      const outline = wikiDesignOutline(content);
      // The commit that added it was the runner's `git log -1`; the repository operations answer a range's
      // names and not which commit landed one, so the head stands for it, as the runner's fallback did.
      docs.push({ path, renamedFrom: renames.get(path) ?? '', commit: head, title: outline.title, headings: outline.headings, opening: outline.opening });
    }
    docs.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    if (docs.length > 0) {
      this.jobContext.log(`new design documents no section of the plan cites: ${docs.map((doc) => doc.path).join(', ')}`);
    }
    return docs;
  }

  /** One file's whole text at a commit, through the space's runner; null when it is not there. */
  private async readWholeFile(sha: string, path: string): Promise<string | null> {
    const texts = await this.readFiles(sha, [path], this.snapshot?.sizes ?? new Map());
    const file = texts.get(path) ?? null;
    if (file === null) return null;
    const text = wikiRepoFileText(file);
    return text === '' && file.state !== 'found' && file.state !== 'cut' ? null : text;
  }

  /** The run's one plan proposal: the model says where the knowledge belongs, the run checks it, the gate decides. */
  private async proposePlanChange(
    designs: readonly WikiNewDesignDoc[],
    entries: readonly WikiUnplacedEntry[],
    head: string,
    topics: readonly WikiPlanTopic[],
  ): Promise<NonNullable<WikiMaintainDocsReport['proposal']>> {
    const out: NonNullable<WikiMaintainDocsReport['proposal']> = { outcome: 'failed' };
    if (this.plan === null) {
      out.error = 'no confirmed plan';
      return out;
    }
    const items: WikiMaintainProposalItem[] = [];
    for (const design of designs) {
      if (items.length === WIKI_MAINTAIN_PROPOSAL.itemsMax) break;
      items.push({ id: `K${items.length + 1}`, design });
    }
    for (const entry of entries) {
      if (items.length === WIKI_MAINTAIN_PROPOSAL.itemsMax) break;
      items.push({ id: `K${items.length + 1}`, entry });
    }
    // The answer's references are checked in the files at the snapshot's commit, as the runner checked them in its
    // checkout (`wikiDocRepo`), not against the snapshot's index.
    const repo = this.snapshotRepo(head, this.snapshot!.files, this.snapshot!.sizes);
    const prompt = wikiMaintainProposalPrompt(this.plan, items);
    let problems: string[] = [];
    for (let round = 1; round <= WIKI_MAINTAIN_PROPOSAL.roundsMax; round += 1) {
      out.rounds = round;
      let text: string;
      try {
        text = (await this.ask(WIKI_MAINTAIN_JOB.steps.planProposal, `proposal-${round}`, PLAN_SYSTEM_PROMPT,
          problems.length > 0 ? prompt + wikiMaintainProposalRedo(problems) : prompt, WIKI_MAINTAIN_JOB.planMaxTokens)).text;
      } catch (error) {
        if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
        out.error = cutRunes((error as Error).message, 400);
        return out;
      }
      const answer = parseWikiMaintainProposal(text);
      try {
        await repo.prepare(wikiMaintainProposalPaths(answer));
      } catch (error) {
        if (isWikiJobCancellation(error, this.jobContext.signal)) throw error;
        out.error = cutRunes((error as Error).message, 400);
        return out;
      }
      const { request, problems: check } = assembleWikiMaintainProposal(this.plan, answer, items, repo, topics);
      if (check.length > 0) {
        problems = check;
        this.jobContext.log(`  proposal round ${round}: ${check.length} problem(s) found here: ${cutRunes(check.join('; '), 300)}`);
        continue;
      }
      try {
        const stored = await this.deps.plans.proposeServer(
          { ownerId: this.jobContext.job.ownerId, spaceId: this.jobContext.job.spaceId, wikiJobId: this.jobContext.job.id },
          stripNul(request) as unknown as Record<string, unknown>,
        );
        out.outcome = 'proposed';
        out.id = stored.id;
        out.doc = request.change.doc.slug;
        out.newDoc = answer.newDoc;
        out.facts = request.facts.length;
        out.reason = cutRunes(request.reason, 400);
        this.jobContext.log(`proposed a change to the plan (${stored.id}): ${answer.newDoc ? 'a new document' : 'document'} «${request.change.doc.slug}», from ${request.facts.length} fact(s) — ${cutRunes(request.reason, 200)}`);
        return out;
      } catch (error) {
        const gate = planGateErrors(error);
        if (gate !== null) {
          problems = gate;
          this.jobContext.log(`  proposal round ${round}: the server's gate found ${gate.length} error(s)`);
          continue;
        }
        out.error = cutRunes((error as Error).message, 400);
        return out;
      }
    }
    out.error = cutRunes(`the proposal did not pass in ${WIKI_MAINTAIN_PROPOSAL.roundsMax} rounds: ${problems.join('; ')}`, 600);
    this.jobContext.log(`no proposal: ${out.error}`);
    return out;
  }

  private jobPrincipal(): WikiPrincipal {
    const { job } = this.jobContext;
    return wikiMaintainJobPrincipal(job.ownerId, job.id);
  }
}

/** The plan version's type, as the job reads it. */
type PlansVersion = WikiPlans['version'];

// ── Helpers ─────────────────────────────────────────────────────────────────────────────────────

/** The documents step's model calls, as the queue files them: its sections' steps and the plan proposal's. */
const MAINTAIN_DOCS_STEPS: readonly string[] = [...Object.values(WIKI_DOCS_BUILD_JOB.steps), WIKI_MAINTAIN_JOB.steps.planProposal];

/**
 * Of the entries an anchors step left alone, those whose checks were written since `since` — the run's first start — and
 * so by an earlier attempt of the same run: one maintenance run of a space runs at a time, and nothing else records a
 * check of a space the server runs. Counted as that attempt's outcome counted them: by the entry's anchor state.
 */
async function anchorsCheckedSince(
  prisma: PrismaService,
  input: { ownerId: string; spaceId: string; entryIds: readonly string[]; since: Date },
): Promise<{ entries: number; changed: number; missing: number }> {
  if (input.entryIds.length === 0) return { entries: 0, changed: 0, missing: 0 };
  const [row] = await prisma.$queryRaw<Array<{ entries: number; changed: number; missing: number }>>`
    SELECT count(*)::int AS "entries",
           (count(*) FILTER (WHERE e."anchor_state" = 'changed'))::int AS "changed",
           (count(*) FILTER (WHERE e."anchor_state" = 'missing'))::int AS "missing"
      FROM "wiki_entry" e
     WHERE e."owner_id" = ${input.ownerId}::uuid
       AND e."space_id" = ${input.spaceId}::uuid
       AND e."id" = ANY(${[...input.entryIds]}::uuid[])
       AND EXISTS (SELECT 1 FROM jsonb_array_elements(e."anchors") AS a("value")
                    WHERE CASE WHEN a."value"->'check'->>'at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T'
                               THEN (a."value"->'check'->>'at')::timestamptz >= ${input.since}
                               ELSE false END)`;
  return { entries: row?.entries ?? 0, changed: row?.changed ?? 0, missing: row?.missing ?? 0 };
}

/** The plan job's own system prompt, for the one plan change a maintenance run may propose (contract `plan.jobs`). */
const PLAN_SYSTEM_PROMPT = "You are the chief editor of this repository's documentation. You plan its product and technical documents from "
  + 'the materials. Use only the file paths, section headings, symbols and project names that appear in the materials, and invent '
  + 'none. Write in English; keep code names, paths and commands as they are. Output only what is asked for.';

/** Take the quotes off an add's sources, and the places they were quoted from. */
function stripQuotes(body: Record<string, unknown>): void {
  const sources = Array.isArray(body.sources) ? body.sources : [];
  for (const item of sources) {
    if (!wikiImportIsObject(item)) continue;
    delete item.quote;
    delete item.locator;
  }
}

/** The paths a plan section's sources name: files, and directories. */
export function sectionPaths(section: { sources?: { docs?: Array<{ path: string }> | null; code?: Array<{ path: string }> | null; contracts?: Array<{ path: string }> | null } }): string[] {
  const out: string[] = [];
  for (const source of section.sources?.docs ?? []) out.push(wikiDocCleanPath(source.path));
  for (const source of section.sources?.code ?? []) out.push(wikiDocCleanPath(source.path));
  for (const source of section.sources?.contracts ?? []) out.push(wikiDocCleanPath(source.path));
  return out;
}

/** A settled `diff` operation's answer: what `git diff --name-status -M` named, and the documents it added or renamed into place. */
export function diffAnswerOf(settled: WikiRepoOpWait): { files: Array<{ status: string; path: string; from: string | null }>; docs: string[] } {
  const answer = (settled.result?.diff ?? {}) as { files?: Array<{ status?: string; path?: string; from?: string }>; docs?: string[] };
  return {
    files: (answer.files ?? []).map((file) => ({ status: String(file.status ?? ''), path: String(file.path ?? ''), from: file.from ?? null })),
    docs: answer.docs ?? [],
  };
}

/** Whether a changed path is one the section names: the file itself, or a file under a directory it names. */
export function pathNamed(changed: string, named: readonly string[]): boolean {
  for (const path of named) {
    if (path === '') continue;
    if (changed === path || changed.startsWith(`${path.replace(/\/+$/u, '')}/`)) return true;
  }
  return false;
}

/**
 * A diff's names keyed by the path at the commit it starts from, as the runner's `wikiGitChanges` keyed `git diff
 * --name-status -M`: a rename under its old path (R, `to` its new one) and its new path once more, as added (A); a
 * copy's new path as added; any other change under its path, by its status's first letter.
 */
export function gitChangesOf(files: ReadonlyArray<{ status: string; path: string; from: string | null }>): Map<string, { status: string; to: string }> {
  const changes = new Map<string, { status: string; to: string }>();
  for (const file of files) {
    const status = file.status.slice(0, 1);
    if (status === '' || file.path === '') continue;
    if (status === 'R' && file.from) {
      changes.set(file.from, { status: 'R', to: file.path });
      changes.set(file.path, { status: 'A', to: '' });
    } else if (status === 'C' && file.from) {
      changes.set(file.path, { status: 'A', to: '' });
    } else {
      changes.set(file.path, { status, to: '' });
    }
  }
  return changes;
}

/**
 * The base commit's file list, as the diff names it: the head's, less what the range added or renamed into
 * place, plus what it deleted or renamed away — the files the runner read at the commit itself, so a deleted
 * one is read there too. The files whose sizes the head does not carry are marked with one byte, which is what
 * lets a read of them answer at all (their content is still whatever git holds).
 */
export function baseTreeOf(
  headFiles: readonly string[],
  headSizes: ReadonlyMap<string, number>,
  files: ReadonlyArray<{ status: string; path: string; from: string | null }>,
): { files: string[]; sizes: Map<string, number> } {
  const gone = new Set<string>();
  const back = new Set<string>();
  for (const file of files) {
    if (file.status.startsWith('D')) back.add(file.path);
    else if (file.status.startsWith('R')) {
      gone.add(file.path);
      if (file.from) back.add(file.from);
    } else if (file.status.startsWith('A') || file.status.startsWith('C')) gone.add(file.path);
  }
  const sizes = new Map<string, number>();
  const list: string[] = [];
  for (const path of headFiles) {
    if (gone.has(path)) continue;
    list.push(path);
    sizes.set(path, headSizes.get(path) ?? 0);
  }
  for (const path of back) {
    if (sizes.has(path)) continue;
    list.push(path);
    sizes.set(path, 1);
  }
  return { files: list, sizes };
}

/** Whether two readings of a section's repository material say the same thing. */
export function samePieces(a: readonly WikiDocPiece[], b: readonly WikiDocPiece[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((piece, i) => piece.kind === b[i].kind && piece.path === b[i].path && piece.section === b[i].section
    && piece.symbol === b[i].symbol && piece.text === b[i].text);
}

/** A design document's title (its first heading), its headings to level 3 outside code fences, and its first paragraph that says something. */
export function wikiDesignOutline(content: string): { title: string; headings: string[]; opening: string } {
  let title = '';
  let opening = '';
  const headings: string[] = [];
  let fence = false;
  let paragraph: string[] = [];
  const flush = (): void => {
    const text = paragraph.join(' ').split(/\s+/u).filter((part) => part !== '').join(' ');
    paragraph = [];
    if (opening === '' && [...text].length >= 20 && !text.startsWith('|')) opening = cutRunes(text, 400);
  };
  for (const line of content.split('\n')) {
    if (/^\s*(```|~~~)/u.test(line)) {
      fence = !fence;
      flush();
      continue;
    }
    if (fence) continue;
    const heading = /^(#{1,3})\s+(.+?)\s*#*\s*$/u.exec(line);
    if (heading) {
      flush();
      if (title === '') title = heading[2].trim();
      else if (headings.length < 30) headings.push(`${'#'.repeat(heading[1].length)} ${heading[2].trim()}`);
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return { title, headings, opening };
}

/** The refusal of a document write, in the runner's words. */
function refusalText(spaceId: string, error: WikiRefusalError): string {
  const { code, message } = error.refusal;
  const errors = (error.refusal as { errors?: Array<{ path: string; message: string }> }).errors ?? [];
  switch (code) {
    case 'WIKI_DOC_INVALID':
      return `the server refused the write (${code}): ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`;
    case 'WIKI_PLAN_STALE':
      return `the plan changed while the documents were written (${code}): nothing more was written, and the next run writes them from the plan in force`;
    case 'WIKI_PLAN_UNCONFIRMED':
      return `space ${spaceId} has no plan its owner confirmed (${code}), so no document is written`;
    default:
      return `${code}: ${message}`;
  }
}

/** The plan gate's errors, when that is why the proposal was refused; null for anything else. */
function planGateErrors(error: unknown): string[] | null {
  if (!(error instanceof WikiRefusalError) || error.refusal.code !== 'WIKI_PLAN_GATE') return null;
  const errors = (error.refusal as { errors?: Array<{ path: string; message: string }> }).errors ?? [];
  return errors.map((one) => `${one.path}: ${one.message}`);
}

/** The repository's name, as a path is read inside a directory named for it (the runner's own reading). */
function repositoryName(urlNorm: string): string {
  const trimmed = urlNorm.replace(/\/+$/u, '');
  const base = trimmed.slice(trimmed.lastIndexOf('/') + 1);
  return base.endsWith('.git') ? base.slice(0, -4) : base;
}

/** Whether a model endpoint is this machine's or a private network's (contract `maintenance.job.catchUp.localEndpoint`). */
export function wikiMaintainEndpointIsLocal(baseUrl: string): boolean {
  let host = '';
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true;
  if (host === 'host.docker.internal') return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    if (a === 127 || a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  return host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan');
}

/** Why one investigation got no answer, for a model failure that ends it alone; any other error is thrown on, the run's. */
function whyUnanswered(error: unknown): string {
  if (error instanceof WikiModelAnswerLooped) return error.message;
  if (error instanceof WikiModelRequestServerFailed) return `the model server kept failing (${error.message})`;
  throw error;
}

/**
 * One error as a stop: a WikiJobInfraError is the platform's, and so is the database failing under the run
 * (contract `maintenance.job.server.failureKinds`) — `classifyTransactionFault`'s TRANSIENT, a conflict it rolled
 * back that outlasted the transaction's own retries, and RESOURCE: a transaction that could not start in time or
 * that its timeout closed (P2028), no connection in time (P2024), a connection or resource SQLSTATE (classes 08,
 * 53, 57, 58). Each rolled back whole, so the replay finds nothing half-written; the run is not ended and nothing
 * is counted against the space. Everything else is the run's. Until 2026-10-17 that was every error but a
 * WikiJobInfraError, and a P2028 at the anchors step failed the canary's runs 6e62f826 and 34cadf93 as content.
 */
function asStop(error: unknown, step = 'context'): WikiMaintainStop {
  if (error instanceof WikiMaintainStop) return error;
  if (error instanceof WikiJobInfraError) return new WikiMaintainStop(step, error, 'infra');
  if (error instanceof WikiJobContentError) return new WikiMaintainStop(step, error, 'content');
  const wrapped = error instanceof Error ? error : new Error(String(error));
  const fault = classifyTransactionFault(error);
  return new WikiMaintainStop(step, wrapped, fault.retryable || fault.family === 'RESOURCE' ? 'infra' : 'content');
}

/** sha256 in lowercase hex. */
function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
