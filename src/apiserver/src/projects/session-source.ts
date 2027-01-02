import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { Prisma, TaskStatus } from '@prisma/client';
import {
  RunStatus,
  SessionSourceSnapshot,
  SourceKind,
  SourcePinRequest,
  SourcePinResponse,
  SourceRefAuthority,
  SourceRefusalCode,
  SourceState,
  SOURCE_FIX_ACTIONS,
  SOURCE_REFUSAL_CODES,
} from '@orbit/shared';
import { retireSessionInboxGeneration } from '../common/session-inbox-fence';
import { heldFilter, isHeld, RELEASE_FAILURE_SELECT, releaseWasFailure } from '../common/session-release';
import { PrismaService } from '../prisma/prisma.service';
import { CLEARED_RUNNING_WORK } from '../sessions/running-work';
import { carryingTurnOf, recordCarryingTurnOutcome } from '../common/carrying-turn';
import { CURRENT_WORK_SESSION_FINALIZED, terminalizePendingCurrentWorkSteers } from '../sessions/current-work-delivery';
import { settleUnrunSessionRequests } from '../sessions/session-request';
import { DRAIN_SKIPS_HELD } from '../sessions/turn-translation';
import { settleUnrunWakeTurns, type DrainedWakeupDrop } from '../runner-api/wake-turn-withdraw';
import { deadLetterQueuedWatchWakes } from '../watches/watch-wake-drain';
import { returnQueuedTurns } from './project-open-item';
// Type-only, so the two modules do not import each other at run time: the refusal this door freezes
// onto the session is RECORDED on the task by the door's caller, in the same transaction, through
// `recordDispatchRefusal` — and that module reads `hasResolvedSource` from this one.
import type { RefusedRunSource } from '../tasks/task-dispatch-refusal';
import { sessionReportedWork } from './landing-source-branch';
import {
  branchName, canonicalRepoUrl, deliveredNothingOfItsOwn, LANDED_RESULTS, LIVE_BINDING_WHERE, receiptTargetBranches,
  sessionHoldsWorkOfItsOwn, workOnProjectRepository,
} from './project-criterion-landing';
import {
  candidateCommitSelector,
  forkReason,
  pinsRevision,
  resolveSource,
  SourceCodebaseInput,
  SourceReason,
  SourceResolution,
  SourceResolutionInput,
  type SubjectCandidate,
} from './source-selector';
import { latestAcceptedCheckpoint } from './task-checkpoint.service';

/**
 * The SOURCE chain at the two moments it touches the database: the selector frozen when a Session
 * is created, and the snapshot handed to the runner when one is claimed.
 *
 * §6.2's two freezing moments are deliberately not one (SR32):
 *
 *  - the SELECTOR cannot wait for the claim, because reading the binding at claim time lets an
 *    administrator who edited `integrationRef` while the session queued silently rewrite what this
 *    run was for;
 *  - the SHA cannot happen at create, because the control plane has no checkout to resolve a ref
 *    with — and because a task that queued for ten minutes SHOULD start from the `main` it starts
 *    at, not the one it was filed at.
 *
 * The selector's nine columns therefore ride in the SAME INSERT as the session row (SR28). A second
 * statement would open a window in which the session is claimable and its selector is not written
 * yet, and a claim landing in that window reads nothing and starts Legacy — which is the one
 * outcome this whole contract exists to make impossible.
 */

/** The nine create-frozen columns plus the state, shaped for `session.create`'s `data`. */
export interface SessionSourceCreateColumns {
  sourceState: SourceState;
  sourceKind: SourceKind | null;
  sourceCodebaseId: string | null;
  sourceRepoUrl: string | null;
  sourceRootCommitSha: string | null;
  sourceRef: string | null;
  sourceRevisionSha: string | null;
  sourceConfigRevision: bigint | null;
  sourceRefAuthority: SourceRefAuthority | null;
  sourceRequiredContains: string[];
}

/** What a Legacy session writes: `UNBOUND`, and every snapshot column empty (§9's shape). */
export const LEGACY_SOURCE_COLUMNS: SessionSourceCreateColumns = {
  sourceState: 'UNBOUND',
  sourceKind: null,
  sourceCodebaseId: null,
  sourceRepoUrl: null,
  sourceRootCommitSha: null,
  sourceRef: null,
  sourceRevisionSha: null,
  sourceConfigRevision: null,
  sourceRefAuthority: null,
  sourceRequiredContains: [],
};

export function sourceCreateColumns(resolution: SourceResolution): SessionSourceCreateColumns {
  if (resolution.state === 'UNBOUND') return LEGACY_SOURCE_COLUMNS;
  const { selector } = resolution;
  return {
    sourceState: 'SELECTED',
    sourceKind: selector.kind,
    sourceCodebaseId: selector.codebaseId,
    sourceRepoUrl: selector.repoUrl,
    sourceRootCommitSha: selector.rootCommitSha,
    sourceRef: selector.ref,
    sourceRevisionSha: selector.revisionSha,
    sourceConfigRevision: selector.configRevision,
    sourceRefAuthority: selector.refAuthority,
    sourceRequiredContains: selector.requiredContains,
  };
}

/** The ref a wiki chat starts from (SR54): main as origin has it. */
export const CHAT_SOURCE_REF = 'refs/heads/main';

/**
 * SR54: a wiki chat's selector. A constant rule rather than a row of §4's table, so it does not go
 * through `resolveSource`: origin/main, asked through the remote, against the chat workspace's
 * repository, with no codebase, no configuration version and nothing it must contain. Frozen in the
 * session row's own INSERT like every selector (SR28); the commit is the first claim's, by the same
 * three-step handshake (§6.3), so a chat starts from main as it stood then, whatever the workspace's
 * checkout has checked out (SR1 holds for it too).
 */
export function chatSourceColumns(repository: { repoUrl: string; rootCommitSha: string | null }): SessionSourceCreateColumns {
  return {
    sourceState: 'SELECTED',
    sourceKind: 'CHAT_UPSTREAM',
    sourceCodebaseId: null,
    sourceRepoUrl: repository.repoUrl,
    sourceRootCommitSha: repository.rootCommitSha,
    sourceRef: CHAT_SOURCE_REF,
    sourceRevisionSha: null,
    sourceConfigRevision: null,
    sourceRefAuthority: 'REMOTE',
    sourceRequiredContains: [],
  };
}

/**
 * Agent-First Landing §10.2: selector columns for a read-only `POLICY_GATE` or `LANDING_VERIFIER`
 * session pinned to `refs/heads/orbit/candidate/<candidateId>` at `candidateCommitSha`.
 */
export function candidateCommitSourceColumns(input: {
  codebase: SourceCodebaseInput;
  candidateId: string;
  candidateCommitSha: string;
}): SessionSourceCreateColumns {
  const selector = candidateCommitSelector(input);
  return {
    sourceState: 'SELECTED',
    sourceKind: selector.kind,
    sourceCodebaseId: selector.codebaseId,
    sourceRepoUrl: selector.repoUrl,
    sourceRootCommitSha: selector.rootCommitSha,
    sourceRef: selector.ref,
    sourceRevisionSha: selector.revisionSha,
    sourceConfigRevision: selector.configRevision,
    sourceRefAuthority: selector.refAuthority,
    sourceRequiredContains: selector.requiredContains,
  };
}

/** What the resolver concluded, kept beside the columns so a caller can log/attribute it (SR18). */
export interface SessionSourceDecision {
  columns: SessionSourceCreateColumns;
  reason: SourceReason;
  /**
   * Row PF only (SR55): the machine the snapshot is on — the forking session's runner, as the task
   * recorded it. The run may only be placed there; `SessionsService.create` refuses any other.
   */
  forkRunnerId?: string;
  /** Row P1 with an unlanded candidate only: the machine whose repository has it. The run may only be placed there. */
  subjectRunner?: SubjectRunner;
}

/**
 * The task columns §4 reads (SR17's input set, minus what has to be looked up).
 *
 * Taken as a row rather than an id so the create path resolves SOURCE from the SAME read that
 * already proved the task belongs to this caller: a second lookup by id would be a second answer to
 * "whose task is this", and the two could differ.
 */
export interface SessionSourceTaskRow {
  id: string;
  projectId: string | null;
  verifiesTaskId: string | null;
  pinnedRevision: string | null;
  codeless: boolean;
  attemptGeneration: bigint;
  knownGoodSha: string | null;
  /** Row PF's facts (migration 0615): all null on a task that was not forked. */
  forkSessionId: string | null;
  forkRunnerId: string | null;
  forkSha: string | null;
  forkIncludesUncommitted: boolean | null;
}

/** The task columns `SessionSourceTaskRow` names, as a Prisma `select`. */
export const SESSION_SOURCE_TASK_SELECT = {
  id: true,
  projectId: true,
  verifiesTaskId: true,
  pinnedRevision: true,
  codeless: true,
  attemptGeneration: true,
  knownGoodSha: true,
  forkSessionId: true,
  forkRunnerId: true,
  forkSha: true,
  forkIncludesUncommitted: true,
} as const;

const LEGACY_DECISION: SessionSourceDecision = {
  columns: LEGACY_SOURCE_COLUMNS,
  reason: { rank: "P0'", because: 'this session executes no task, so it resolves no SOURCE (Legacy)' },
};

/**
 * Why a run in this workspace is KNOWN not to work on the project's codebase, in SR18's words, or null when
 * it does or may (SR17's `onProjectCodebase`, v1.5). Two facts say so: every machine of the workspace was
 * found to hold no git checkout, or the workspace names another repository. Anything unknown is null — a
 * machine nobody probed, a workspace that names no repository — so the run is pinned or refused, never
 * quietly started from nowhere. One git or unprobed machine is enough for null too: placement passes over
 * the others. A GITHUB workspace's folder is its clone, whatever the last probe found.
 */
export async function offProjectCodebase(
  prisma: PrismaService,
  workspaceId: string | null | undefined,
  codebase: { canonicalRepoUrl: string },
): Promise<string | null> {
  const workspace = workspaceId
    ? await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { source: true, repoUrl: true, machines: { where: { deletedAt: null }, select: { workDirIsGit: true } } },
      })
    : null;
  if (!workspace) return null;
  if (workspace.source !== 'GITHUB' && workspace.machines.length > 0
    && workspace.machines.every((machine) => machine.workDirIsGit === false)) {
    return "this workspace's folder is not a git checkout on any of its machines, so the run works in that folder and starts from no commit";
  }
  if (!workOnProjectRepository(workspace.repoUrl, codebase)) {
    return `this workspace's repository is ${canonicalRepoUrl(workspace.repoUrl ?? '')}, not this project's `
      + `(${codebase.canonicalRepoUrl}), so the run starts wherever the workspace already is`;
  }
  return null;
}

/**
 * Resolve one task's SOURCE, reading the project's code binding if it has one in force.
 *
 * A null task — an ordinary conversation, an orchestrated spawn, anything not executing a task — is
 * Legacy by construction: SOURCE is a property of a task's place in a project's code line, and a
 * session that executes no task has no such place.
 */
export async function decideSessionSource(
  prisma: PrismaService,
  task: SessionSourceTaskRow | null | undefined,
  workspaceId?: string | null,
): Promise<SessionSourceDecision> {
  if (!task) return LEGACY_DECISION;
  // `slot = 'primary'` is v1's one-codebase-per-task MVP (§14 trade-off 1). The column exists so a
  // second binding is expressible in the data model; only this filter keeps v1 to one. A binding nothing
  // landed through, of a project whose folder is not a git repository, is none: its tasks start in the folder (SR5).
  const codebase = task.projectId
    ? await prisma.projectCodebase.findFirst({
        where: { projectId: task.projectId, ...LIVE_BINDING_WHERE },
        select: {
          id: true,
          canonicalRepoUrl: true,
          rootCommitSha: true,
          upstreamRef: true,
          integrationRef: true,
          refAuthority: true,
          remoteName: true,
          authorityRunnerId: true,
          configRevision: true,
        },
      })
    : null;
  const offCodebase = codebase && !task.codeless
    ? await offProjectCodebase(prisma, workspaceId, codebase)
    : null;
  // Whether one of P1-P5 answers: past P0', the reads below have a reader.
  const onLine = !!codebase && !task.codeless && (offCodebase === null || pinsRevision(task.pinnedRevision));
  const subject = onLine && task.verifiesTaskId ? await verificationSubject(prisma, task.verifiesTaskId, codebase) : null;
  // P4's two inputs (§1.5 L10): which tasks this one waits on, and the commit each of them landed
  // on this project's line. Read only for a code task with a binding — for anything else P0' has
  // already decided, and these would be two queries for an answer nobody reads.
  const closure = onLine
    ? await prerequisiteLandingCommits(prisma, task.id, codebase)
    : { dependsOnTaskIds: [] as string[], checkpoints: [] as PrerequisiteCommit[] };
  // P4's and P5's one input (§1.5 L10, both rows read the same line). Asked only where the answer
  // can change a baseline: a project whose integration line IS its upstream resolves the same ref
  // either way, so the read is skipped rather than made and discarded.
  const integrationLineHasLanding = onLine && task.projectId
    && codebase.integrationRef !== codebase.upstreamRef
    ? await integrationLineHasLandingReceipt(prisma, task.projectId, codebase.integrationRef)
    : false;
  const resolution = resolveSource({
    task: {
      id: task.id,
      projectId: task.projectId,
      verifiesTaskId: task.verifiesTaskId,
      pinnedRevision: task.pinnedRevision,
      codeless: task.codeless,
      attemptGeneration: task.attemptGeneration,
      inheritedKnownGoodSha: task.knownGoodSha,
      dependsOnTaskIds: closure.dependsOnTaskIds,
      fork: await forkInput(prisma, task),
    },
    codebase: codebase
      ? {
          id: codebase.id,
          canonicalRepoUrl: codebase.canonicalRepoUrl,
          rootCommitSha: codebase.rootCommitSha,
          upstreamRef: codebase.upstreamRef,
          integrationRef: codebase.integrationRef,
          refAuthority: codebase.refAuthority as SourceRefAuthority,
          remoteName: codebase.remoteName,
          authorityRunnerId: codebase.authorityRunnerId,
          configRevision: codebase.configRevision,
        }
      : null,
    onProjectCodebase: offCodebase === null,
    integrationLineHasLanding,
    subjectCandidate: subject?.candidate ?? null,
    prerequisiteCheckpoints: closure.checkpoints,
  });
  const forked = resolution.state === 'SELECTED' && resolution.selector.kind === 'SESSION_FORK';
  return {
    columns: sourceCreateColumns(resolution),
    // The resolver knows only that the run is off the codebase; which fact said so is known here.
    reason: resolution.state === 'UNBOUND' && offCodebase
      ? { ...resolution.reason, because: offCodebase }
      : resolution.reason,
    ...(forked && task.forkRunnerId ? { forkRunnerId: task.forkRunnerId } : {}),
    ...(subject?.runner ? { subjectRunner: subject.runner } : {}),
  };
}

/**
 * Row PF's input, or null for a task that was not forked. The forking session's title is read only
 * for SR18's sentence, and a session deleted since leaves the fork intact and the title unknown:
 * the task's own columns are the fact, and no foreign key ties them to that row. In a team the
 * sentence says no title: it is kept on the run, whose readers may not see the session it names.
 */
async function forkInput(
  prisma: PrismaService,
  task: SessionSourceTaskRow,
): Promise<SourceResolutionInput['task']['fork']> {
  if (task.forkSha == null || task.forkSessionId == null) return null;
  const forking = await prisma.session.findUnique({
    where: { id: task.forkSessionId },
    select: { title: true, owner: { select: { kind: true } } },
  });
  return {
    sessionId: task.forkSessionId,
    sessionTitle: forking?.owner?.kind === 'TEAM' ? null : forking?.title ?? null,
    sha: task.forkSha,
    includesUncommitted: task.forkIncludesUncommitted === true,
  };
}

/**
 * SR18's sentence for a forked task, as the task and session detail answer it (`forkSource`), so
 * every client shows the fork the way the SOURCE reason states it: "Forked from session «title» at
 * abc1234 (includes uncommitted changes)". Null for a task that was not forked. The title is read
 * now, so a forking session renamed since is named as it is called today.
 */
export async function forkSourceLine(
  prisma: PrismaService,
  task: Pick<SessionSourceTaskRow, 'forkSessionId' | 'forkSha' | 'forkIncludesUncommitted'> | null | undefined,
): Promise<string | null> {
  if (!task || task.forkSha == null || task.forkSessionId == null) return null;
  const fork = await forkInput(prisma, { ...task } as SessionSourceTaskRow);
  return fork ? forkReason(fork.sessionTitle, fork.sha, fork.includesUncommitted) : null;
}

/**
 * Does this project's integration line exist as a branch yet — §1.5 L10's first row?
 *
 * A branch is created by the merge that first lands on it, and a receipt is where that is
 * recorded. Scoped to the project, because the question is about ITS line: two projects of the
 * same repository have different ones, and a neighbour's landing would otherwise send this
 * project's runs at a branch nobody has created.
 *
 * `findMany` with `take: 1` rather than `findFirst`, because the existence of one row is the whole
 * answer and this file already reads this model that way.
 */
async function integrationLineHasLandingReceipt(
  prisma: PrismaService,
  projectId: string,
  integrationRef: string,
): Promise<boolean> {
  const landed = await prisma.sessionMergeReceipt.findMany({
    where: {
      projectId,
      result: { in: [...LANDED_RESULTS] },
      targetBranch: { in: receiptTargetBranches(integrationRef) },
    },
    select: { id: true },
    take: 1,
  });
  return landed.length > 0;
}

/** One prerequisite's product, in the shape §4's closure reads (SR25). */
type PrerequisiteCommit = { taskId: string; commitSha: string; kind: string };

/**
 * Each prerequisite's landed commit on this project's line — P4's input (contract §1.5 L10).
 *
 * The product of a finished code task is the commit that carries its work on the line the project
 * integrates into, and the merge receipt is where that is recorded: `MERGED` moved the target to
 * `target_sha_after`, and `ALREADY_MERGED` says the target already contained `source_sha`. Both
 * branches count, upstream included, for the reason §1.4 gives — work on main is also everywhere
 * the project branch will ever take it.
 *
 * Except the receipt a promotion of THIS line writes, whose source is the integration branch. Its
 * `target_sha_after` is upstream's merge commit, and the integration branch a P4 run starts from
 * contains that commit only after its next main sync, which only a later landing performs. So every
 * dependent started in between was refused DEPENDENCY_BASE_NOT_LANDED with its prerequisite's work
 * on the pinned commit, and the last task of a chain could never start. Its `source_sha` is the
 * commit the task landed on this line: the same one its own landing receipt names.
 *
 * And except an upstream receipt of work the line already has a landing of, which adds nothing to it. A
 * landing candidate's receipt keeps the line receipt's own `source_sha` (landing-candidate-receipts.ts):
 * the task branch's commit from before the line rebased it, which no branch holds. Requiring that one
 * refused every dependent for good (2026-12-30), since no sync ever brings it in.
 *
 * A prerequisite with no such receipt contributes NOTHING rather than a refusal, and that is safe
 * here for one reason only: §2.5 J9 will not let this task be dispatched at all while a code
 * prerequisite of it has not landed. The sweep, the run queue and Run Now read that predicate, so
 * a task reaching this line with prerequisites has them on the line — and a codeless prerequisite,
 * which never lands anything, must not manufacture a Git requirement (SR27).
 */
async function prerequisiteLandingCommits(
  prisma: PrismaService,
  taskId: string,
  codebase: { upstreamRef: string; integrationRef: string },
): Promise<{ dependsOnTaskIds: string[]; checkpoints: PrerequisiteCommit[] }> {
  const edges = await prisma.taskDependency.findMany({
    where: { taskId },
    select: { dependsOnTaskId: true },
  });
  const dependsOnTaskIds = [...new Set(edges.map((edge) => edge.dependsOnTaskId))];
  if (dependsOnTaskIds.length === 0) return { dependsOnTaskIds, checkpoints: [] };
  const landed = await landedCommits(prisma, dependsOnTaskIds, codebase);
  return { dependsOnTaskIds, checkpoints: landed.map(({ taskId, commitSha }) => ({ taskId, commitSha, kind: 'ACCEPTED' })) };
}

interface LandedCommit {
  taskId: string;
  /** The commit a branch of the project holds. */
  commitSha: string;
  /** The task's own commit the receipt was written for, which a rebase may have left on no branch. */
  sourceSha: string;
  result: string;
  at: Date;
}

/** Each of these tasks' landed commits, newest first, by the rule `prerequisiteLandingCommits` states. */
async function landedCommits(
  prisma: PrismaService,
  taskIds: string[],
  codebase: { upstreamRef: string; integrationRef: string },
): Promise<LandedCommit[]> {
  const receipts = await prisma.sessionMergeReceipt.findMany({
    where: {
      taskId: { in: taskIds },
      result: { in: [...LANDED_RESULTS] },
      targetBranch: { in: [branchName(codebase.integrationRef), branchName(codebase.upstreamRef)] },
    },
    select: {
      taskId: true, result: true, sourceBranch: true, sourceSha: true, targetBranch: true,
      targetShaAfter: true, createdAt: true,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const integration = branchName(codebase.integrationRef);
  const onLine = receipts.filter((receipt) => receipt.targetBranch === integration && receipt.result === 'MERGED');
  return receipts.flatMap((receipt): LandedCommit[] => {
    if (receipt.targetBranch !== integration && onLine.some((line) => line.taskId === receipt.taskId
      && line.targetShaAfter && [line.sourceSha, line.targetShaAfter].includes(receipt.sourceSha))) return [];
    const promotion = receipt.sourceBranch === integration && receipt.targetBranch !== integration;
    const commitSha = receipt.result === 'MERGED' && !promotion
      ? receipt.targetShaAfter
      : receipt.sourceSha;
    return receipt.taskId && commitSha
      ? [{ taskId: receipt.taskId, commitSha, sourceSha: receipt.sourceSha, result: receipt.result, at: receipt.createdAt }]
      : [];
  });
}

/** The machine an unlanded candidate is on, with the name a refusal calls it by. */
export interface SubjectRunner { id: string; name: string }

const SETTLED_TASK: readonly TaskStatus[] = [TaskStatus.DONE, TaskStatus.FAILED, TaskStatus.CANCELLED];

/**
 * P1's input (§4.1, v1.5): the commit a verification of `subjectId` judges, and where it can be had.
 *
 *  - Landed: the commit of its newest landing, which a branch of the project holds, so any machine can fetch it.
 *  - Not landed: its newest ACCEPTED checkpoint (SR43); for a task that records none, the commit it was DONE
 *    with, or else the tip of the last finished work session that committed anything. Only that session's
 *    machine has it, so the run must be placed there. Work done after a landing is not landed.
 *  - `NO_COMMIT`: it has none on this codebase and none is coming. It is a gate with no work of its own, or it
 *    finished without committing, or it worked in another repository or in a folder that is not one.
 *  - null: none yet. It never ran, is still running, failed, or left changes no commit carries. Starting from
 *    the line instead would judge code its work is not in (SR19).
 */
export async function verificationSubject(
  prisma: PrismaService,
  subjectId: string,
  codebase: { canonicalRepoUrl: string; upstreamRef: string; integrationRef: string; refAuthority: string },
): Promise<{ candidate: SubjectCandidate | null; runner?: SubjectRunner }> {
  const none = { candidate: { kind: 'NO_COMMIT', taskId: subjectId } as const };
  const subject = await prisma.task.findUnique({
    where: { id: subjectId },
    select: {
      ownerId: true, status: true, completionPolicy: true,
      deliveredSha: true, deliveredBaseSha: true, deliveredSessionId: true, deliveredAt: true,
      mergeReceipts: { select: { result: true } },
      sessions: {
        where: { startsTaskWork: true, deletedAt: null },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        select: {
          ...RELEASE_FAILURE_SELECT, id: true, isolationStatus: true, branch: true, worktreeBranch: true, branchSha: true,
          baseSha: true, worktreeDirty: true, changedFiles: true, workspace: { select: { repoUrl: true } },
        },
      },
    },
  });
  if (!subject) return none;
  const landed = await landedCommits(prisma, [subjectId], codebase);
  // A merge that moved a branch outranks an empty identity: a landed branch's base can be read again as its tip.
  if (!landed.some((commit) => commit.result === 'MERGED') && deliveredNothingOfItsOwn(subject)) return none;

  // An isolation nobody reported yet may still be a worktree; any other than one is a folder shared with others.
  const here = subject.sessions.filter((session) => (session.isolationStatus ?? 'worktree') === 'worktree'
    && workOnProjectRepository(session.workspace?.repoUrl, codebase));
  const moving = here.some(isHeld);
  const checkpoint = await latestAcceptedCheckpoint(prisma, subject.ownerId, subjectId);
  // Checkpoints and none accepted: what it committed so far is red, and red work is nobody's candidate (SR25).
  const red = !checkpoint && (await prisma.taskCheckpoint.count({ where: { taskId: subjectId } })) > 0;
  const finished = moving || red ? undefined : here
    .filter((session) => sessionHoldsWorkOfItsOwn(session) && session.branchSha && session.branchSha !== session.baseSha)
    .sort((a, b) => b.finishedAt!.getTime() - a.finishedAt!.getTime())[0];
  const work = checkpoint
    ? { commitSha: checkpoint.commitSha, at: checkpoint.createdAt, sessionId: checkpoint.sessionId }
    : subject.deliveredSha && subject.deliveredAt && subject.deliveredSha !== subject.deliveredBaseSha
      ? { commitSha: subject.deliveredSha, at: subject.deliveredAt, sessionId: subject.deliveredSessionId }
      : finished && { commitSha: finished.branchSha!, at: finished.finishedAt!, sessionId: finished.id };

  if (landed.length > 0 && (!work || work.at <= landed[0].at
    || landed.some((commit) => [commit.sourceSha, commit.commitSha].includes(work.commitSha)))) {
    return {
      candidate: {
        kind: 'COMMIT', taskId: subjectId, commitSha: landed[0].commitSha, refAuthority: codebase.refAuthority as SourceRefAuthority,
      },
    };
  }
  if (work) {
    const ran = work.sessionId
      ? await prisma.session.findUnique({
          where: { id: work.sessionId },
          select: { assignedRunner: { select: { id: true, name: true, displayName: true } } },
        })
      : null;
    // A commit on no known machine cannot be had anywhere.
    if (!ran?.assignedRunner) return { candidate: null };
    const { id, name, displayName } = ran.assignedRunner;
    return {
      candidate: { kind: 'COMMIT', taskId: subjectId, commitSha: work.commitSha, refAuthority: 'RUNNER_LOCAL' },
      runner: { id, name: displayName || name },
    };
  }
  // Changes no commit carries, or work reported by a runner that did not say which commit it is.
  const unnamed = here.some((session) => sessionHoldsWorkOfItsOwn(session) || (!session.branchSha && sessionReportedWork(session)));
  if (moving || red || unnamed) return { candidate: null };
  const willNotCommit = SETTLED_TASK.includes(subject.status) || subject.completionPolicy !== 'MANUAL'
    || (here.length > 0 ? here[0].isolationStatus !== null && !releaseWasFailure(here[0]) : subject.sessions.length > 0);
  return willNotCommit ? none : { candidate: null };
}

/** The session columns the claim/reclaim projection reads. */
export interface SessionSourceRow {
  sourceState: string;
  sourceKind: string | null;
  sourceCodebaseId: string | null;
  sourceRepoUrl: string | null;
  sourceRootCommitSha: string | null;
  sourceRef: string | null;
  sourceRevisionSha: string | null;
  sourceConfigRevision: bigint | null;
  sourceRefAuthority: string | null;
  sourceRequiredContains: string[];
  sourceBaseSha: string | null;
  sourceResolvedAt: Date | null;
  sourceResolvedByRunnerId: string | null;
  sourceRefusalCode: string | null;
}

/**
 * The snapshot a claim/reclaim hands the runner, or `undefined` for a Legacy session.
 *
 * `undefined` and "an object saying UNBOUND" are NOT the same wire fact and the difference is the
 * compatibility story: an absent field is what every Legacy session has always sent, so a runner
 * that never learned about SOURCE keeps behaving byte for byte as before (SR46).
 *
 * `remoteName` / `authorityRunnerId` come from the binding as it is NOW, and are deliberately not
 * among the nine frozen columns (§3.2): they answer "how do I ask the authority", not "what am I
 * asking about". The identity that was frozen — the repository URL, the root commit, the ref, the
 * configuration version — all travels from the session row, so an edited binding cannot move an
 * in-flight run's baseline. A binding that has since been deleted leaves the default `origin`,
 * which is also why this projection never fails on a missing row.
 */
export function sessionSourceSnapshot(
  session: SessionSourceRow,
  binding?: { remoteName: string; authorityRunnerId: string | null } | null,
): SessionSourceSnapshot | undefined {
  // Anything that is not positively one of the three resolved states is Legacy. Absent is not a
  // fourth meaning: `UNBOUND` is the column's default and a reader holding no value for it has not
  // learned that a run resolved a SOURCE — it has learned nothing, and treating nothing as a
  // resolved baseline is the failure this whole contract removes.
  if (!hasResolvedSource(session.sourceState)) return undefined;
  return {
    state: session.sourceState as SourceState,
    kind: session.sourceKind as SourceKind,
    // Absent for a wiki chat, the one kind with no binding behind it (SR54).
    codebaseId: session.sourceCodebaseId ?? undefined,
    // Absent for a fork (SR55), which freezes no repository identity.
    repoUrl: session.sourceRepoUrl ?? undefined,
    rootCommitSha: session.sourceRootCommitSha ?? undefined,
    ref: session.sourceRef ?? undefined,
    revisionSha: session.sourceRevisionSha ?? undefined,
    configRevision: String(session.sourceConfigRevision ?? 0n),
    refAuthority: session.sourceRefAuthority as SourceRefAuthority,
    remoteName: binding?.remoteName ?? 'origin',
    authorityRunnerId: binding?.authorityRunnerId ?? undefined,
    requiredContains: session.sourceRequiredContains,
    baseSha: session.sourceBaseSha ?? undefined,
    resolvedAt: session.sourceResolvedAt?.toISOString(),
    resolvedByRunnerId: session.sourceResolvedByRunnerId ?? undefined,
    refusalCode: (session.sourceRefusalCode as SourceRefusalCode | null) ?? undefined,
  };
}

/** Legacy or not — the one-column split (SR45), guarded against a row read without the column. */
export function hasResolvedSource(sourceState: string | null | undefined): boolean {
  return sourceState === 'SELECTED' || sourceState === 'PINNED' || sourceState === 'REFUSED';
}

/** The columns `sessionSourceSnapshot` needs, as a Prisma `select`. */
export const SESSION_SOURCE_SELECT = {
  sourceState: true,
  sourceKind: true,
  sourceCodebaseId: true,
  sourceRepoUrl: true,
  sourceRootCommitSha: true,
  sourceRef: true,
  sourceRevisionSha: true,
  sourceConfigRevision: true,
  sourceRefAuthority: true,
  sourceRequiredContains: true,
  sourceBaseSha: true,
  sourceResolvedAt: true,
  sourceResolvedByRunnerId: true,
  sourceRefusalCode: true,
} as const;

/** How to ask a run's authority — the half of a snapshot that is not frozen on the session (§3.2). */
export type SourceAuthorityBinding = { remoteName: string; authorityRunnerId: string | null };

/**
 * The authority of each run among `sessions` that starts from a commit only one machine has, keyed by
 * session id; a binding answers this for every other run. For a forked run it is the machine its task's
 * snapshot is on (SR55), recorded on the task when it was forked, read in one query for the whole set.
 * For a verification of an unlanded commit (P1) it is the run's own machine: it was placed where the
 * commit is, and a move takes its branch along.
 */
export async function localAuthorityBindings(
  prisma: PrismaService,
  sessions: readonly {
    id: string; sourceKind: string | null; sourceRefAuthority: string | null; taskId: string | null; assignedRunnerId: string | null;
  }[],
): Promise<Map<string, SourceAuthorityBinding>> {
  const forked = sessions.filter((s) => s.sourceKind === 'SESSION_FORK' && s.taskId);
  const out = new Map<string, SourceAuthorityBinding>();
  for (const s of sessions) {
    if (s.sourceKind === 'VERIFICATION_SUBJECT' && s.sourceRefAuthority === 'RUNNER_LOCAL') {
      out.set(s.id, { remoteName: 'origin', authorityRunnerId: s.assignedRunnerId });
    }
  }
  if (forked.length === 0) return out;
  const tasks = await prisma.task.findMany({
    where: { id: { in: [...new Set(forked.map((s) => s.taskId!))] } },
    select: { id: true, forkRunnerId: true },
  });
  const runnerOf = new Map(tasks.map((t) => [t.id, t.forkRunnerId]));
  for (const s of forked) {
    out.set(s.id, { remoteName: 'origin', authorityRunnerId: runnerOf.get(s.taskId!) ?? null });
  }
  return out;
}

/**
 * What §6.3 step 3 concluded: the wire answer, plus the one thing the door's caller owes AFTER it
 * commits.
 *
 * `refused` is absent for anything but a refusal THIS call was the first to freeze, which is what
 * makes recording it exactly once a matter of reading this field rather than of re-deciding
 * anything: a loser of the compare-and-set did not move the row, and the winner of a retried
 * request is the attempt whose record committed with its session.
 */
export interface SourcePinOutcome extends SourcePinResponse {
  /** The one-shot wakeups a refusal's drain dropped, for the caller to tell their owners after the commit. */
  droppedWakeups?: DrainedWakeupDrop[];
  refused?: {
    /** The task this run executes. A session that executes none records nothing anywhere else. */
    taskId: string;
    /** The run that was refused, in the columns `recordDispatchRefusal` reads. */
    run: RefusedRunSource;
    code: SourceRefusalCode;
    /** The runner's own words, for the task's comment and the coordinator's message. */
    reason: string;
  };
}

/**
 * §6.3 step 3: freeze the commit this run starts from, by compare-and-set.
 *
 * The control plane has no checkout, so it cannot turn a ref into a SHA; the runner has one, so it
 * must not be the only place the answer lives. Hence the split — the machine that owns the
 * repository RESOLVES and the row every machine shares FREEZES (§14 trade-off 2). The cost is one
 * round trip; what it buys is that the API server never runs git.
 *
 * The compare-and-set is the whole mechanism (SR30). A repeated dispatch, two runners racing
 * through a takeover, and a retry of a request whose response was lost all arrive here, and at most
 * one of them can move `SELECTED` to `PINNED`. Everybody else reads what the winner wrote and is
 * told `wonRace: false` — including a loser whose own resolution produced a DIFFERENT commit,
 * because by then a worktree stands on the winner's and one session may have only one baseline.
 *
 * There is deliberately no way to re-pin, and migration 0231's freeze guard refuses it at the
 * database as well: "that SHA turned out to be unreachable" may not become "use a different SHA"
 * through any door (SR12). Substituting would make the run's result be about code it never ran.
 *
 * THE REFUSAL HALF, AND WHY IT ANSWERS TWO MORE THINGS
 * =====================================================
 * The same compare-and-set freezes a REFUSAL: the machine that could not resolve the ref reports
 * the code, and the winner moves `SELECTED` to `REFUSED`. Until 2026-09-24 that was the whole of
 * it, and the answer was silent everywhere a person looks — the session said it, the TASK did not,
 * so a start that never became a run left no exception item, no wake row and no comment, and on
 * 2026-09-23 (project 34TsjwkAMVVkeEUwi2IAJ) it kept a session idle for 5.5 hours until somebody
 * happened to look at it. So the winner also reports WHAT to record on the task (`refused` on the
 * outcome), and its caller — `runnerApi.pinSessionSource`, in this same transaction — writes it
 * there through `recordDispatchRefusal`; once committed, the project's coordinator is told (SR50).
 * The transaction is what makes the pair atomic: a failure between them would leave the session
 * refused and the task silent, which is the state this closes, and a retry cannot win the race a
 * second time to repair it.
 *
 * The refusal also ENDS the run, in this transaction (2026-10-07): `REFUSED` is terminal (SR34), so
 * the run that could not start is closed as FAILED rather than left RUNNING with its claim held —
 * see the branch's own comment for what that cost.
 *
 * The client is the caller's, and that is the point of the signature: in production it is a
 * transaction client owned by the pin door, and `source-freeze.pg.spec.ts` reaches the same
 * statements with a plain one — a Nest application around them proves nothing extra about what
 * the statements do under concurrency.
 */
export async function freezeSessionSourcePin(
  tx: Prisma.TransactionClient,
  actor: { sessionId: string; runnerId: string; ownerId: string },
  request: SourcePinRequest,
): Promise<SourcePinOutcome> {
  const baseSha = request?.baseSha?.trim().toLowerCase();
  const refusal = request?.refusal;
  if ((baseSha ? 1 : 0) + (refusal ? 1 : 0) !== 1) {
    throw new BadRequestException('send exactly one of baseSha or refusal');
  }
  // Abbreviations are refused here as everywhere else (SR15): recording a baseline is only worth
  // anything if somebody can check it afterwards against exactly one commit, and a prefix names a
  // set of them.
  if (baseSha !== undefined && !/^[0-9a-f]{40}$/.test(baseSha)) {
    throw new BadRequestException('baseSha must be a full 40-character lowercase commit SHA');
  }
  if (refusal && !(SOURCE_REFUSAL_CODES as readonly string[]).includes(refusal.code)) {
    throw new BadRequestException(`unknown SOURCE refusal code "${refusal.code}"`);
  }
  // §10.1's one dispatch-path code, and the one code that may never land on a row: a session that
  // both records "refused because no runner supports the protocol" and is still queued for one that
  // does would be the state machine holding two answers at once. Its home is the claim gate, and
  // migration 0231's `session_source_refusal_chk` would reject it here anyway — this is the answer
  // that says WHY rather than a constraint violation.
  if (refusal?.code === 'SOURCE_PROTOCOL_UNSUPPORTED') {
    throw new BadRequestException(
      'SOURCE_PROTOCOL_UNSUPPORTED is decided at dispatch, not reported by a runner',
    );
  }
  // SR55's two codes, likewise: both are decided before a session exists (at the task's create, or by
  // the session's create), so no runner can have met one while resolving.
  if (refusal?.code === 'FORK_SOURCE_NOT_REACHABLE' || refusal?.code === 'FORK_IN_BOUND_PROJECT') {
    throw new BadRequestException(
      `${refusal.code} is decided when the task or its run is created, not reported by a runner`,
    );
  }
  const before = await tx.session.findFirst({
    where: { id: actor.sessionId, assignedRunnerId: actor.runnerId, ownerId: actor.ownerId },
    select: { ...SESSION_SOURCE_SELECT, taskId: true },
  });
  if (!before) throw new ForbiddenException('session does not belong to this runner');
  if (before.sourceState === 'UNBOUND') {
    // A Legacy session has no SOURCE to pin, and letting one be pinned would be giving the runner
    // permission to invent a baseline. Its start point is the workDir's HEAD, as it always was.
    throw new ConflictException(
      'this session resolves no SOURCE; it starts from the workspace checkout',
    );
  }
  let wonRace = false;
  let refused: SourcePinOutcome['refused'];
  let droppedWakeups: DrainedWakeupDrop[] = [];
  if (baseSha !== undefined) {
    const claimed = await tx.session.updateMany({
      where: {
        id: actor.sessionId,
        assignedRunnerId: actor.runnerId,
        // Both halves of the seal. `sourceState` is what the state machine reads and
        // `sourceBaseSha IS NULL` is what the freeze guard reads; 0231's `session_source_pin_chk`
        // makes them equivalent, and naming both says which invariant each reader relies on.
        sourceState: 'SELECTED',
        sourceBaseSha: null,
      },
      data: {
        sourceState: 'PINNED',
        sourceBaseSha: baseSha,
        sourceResolvedAt: new Date(),
        sourceResolvedByRunnerId: actor.runnerId,
      },
    });
    wonRace = claimed.count === 1;
  } else if (refusal) {
    const reason = refusalReason(refusal.detail);
    const claimed = await tx.session.updateMany({
      where: { id: actor.sessionId, assignedRunnerId: actor.runnerId, sourceState: 'SELECTED' },
      data: {
        sourceState: 'REFUSED',
        sourceRefusalCode: refusal.code,
        // `fixAction` travels WITH the code because §10.1 pairs them, and a client that re-derives
        // the pairing is a second copy of the table that can disagree with it (SR49).
        sourceRefusalDetail: {
          ...(refusal.detail ?? {}),
          fixAction: SOURCE_FIX_ACTIONS[refusal.code as SourceRefusalCode],
        },
      },
    });
    wonRace = claimed.count === 1;
    // §6.1 T4's other half, written in the transaction that decided it: REFUSED is a terminal SOURCE
    // state (SR34), and until 2026-10-07 that was the only thing this door said. The session was left
    // RUNNING with `num_turns` 0 and a claim still held, so it read "Starting" forever, `task_start`
    // answered 409 TASK_ALREADY_RUNNING, and nothing that watches for a sick row (`autoRunHoldOff`
    // reads FAILED and CANCELLED only) could see it: session 2PLgNAQaH00wZ56CN8J03M sat that way
    // from 07:45 until a person went looking. A refused run therefore ENDS here, in the columns the
    // finalize family uses for the same purpose — the terminal status and its error line, what the
    // dead run had running (`CLEARED_RUNNING_WORK`), and the lease generation retired rather than
    // unset (`retireSessionInboxGeneration`; the session keeps pointing at the tombstone, which is
    // what lets a later revive prove the prior engine is gone).
    //
    // `finished_at` (held) is the fence, not a second CAS: the compare-and-set above stays exactly as SR30
    // states it (this function's whole job), and a row somebody already ended — a user's cancel
    // landing between the claim and this request — is left as it is, rather than overwritten by a
    // runner that reported a refusal about a run that is no longer live.
    if (wonRace) {
      // `<code>: <reason>` is the shape the runner writes for a checkout refusal
      // (`readDispatchRefusal` reads it back out of the same sentence), so the run that never
      // started reads exactly like every other refused start.
      const error = `${refusal.code}: ${reason}`;
      const closed = await tx.session.updateMany({
        where: { id: actor.sessionId, ...heldFilter() },
        data: {
          // Released: no turn (plan §2.2 #4).
          turnState: null,
          error,
          finishedAt: new Date(),
          // The run never started (design §4.2).
          // The failure is the turn's that the dispatch was for, recorded below (design §12.1 W4), and copied here.
          lastTurnOutcome: 'FAILED',
          // And the code it failed with (migration 2324): the refusal's own, which sessionFailureReason classes as
          // SETUP or, for a project rule, POLICY_GATE.
          failureCode: refusal.code,
          // The claim's own markers. `run_claimed_at` is what a waiting notice counts from and the
          // owner of the inbox lease is a process that is not coming back for this run.
          runClaimedAt: null,
          inboxLeaseOwner: null,
          ...CLEARED_RUNNING_WORK,
        },
      });
      // After the status write, whose predicate this reads: a generation is retired only while its
      // session is terminal, and this is the statement that made it one.
      if (closed.count > 0) {
        await retireSessionInboxGeneration(tx, actor.sessionId);
        droppedWakeups = await failAndDrainRefusedRunTurns(tx, actor.sessionId, error, refusal.code as SourceRefusalCode);
      }
    }
    // What the caller records on the task, for the winner only: a loser changed nothing, and the
    // winner of a retried request is the first attempt, whose record is already committed with it.
    if (wonRace && before.taskId) {
      refused = {
        taskId: before.taskId,
        run: {
          // The run that was refused, in the columns `recordDispatchRefusal` reads. They are the
          // SELECTED row's — the selector frozen at create — and NOT the row read back below: this
          // is what the run was told to start from, which is what it failed to resolve.
          id: actor.sessionId,
          sourceState: before.sourceState,
          sourceRef: before.sourceRef,
          sourceBaseSha: null,
          sourceRequiredContains: before.sourceRequiredContains,
        },
        code: refusal.code as SourceRefusalCode,
        reason,
      };
    }
  }
  const after = await tx.session.findUniqueOrThrow({
    where: { id: actor.sessionId },
    select: SESSION_SOURCE_SELECT,
  });
  return {
    state: after.sourceState as SourceState,
    baseSha: after.sourceBaseSha ?? undefined,
    resolvedAt: after.sourceResolvedAt?.toISOString(),
    resolvedByRunnerId: after.sourceResolvedByRunnerId ?? undefined,
    refusalCode: (after.sourceRefusalCode as SourceRefusalCode | null) ?? undefined,
    wonRace,
    ...(refused ? { refused } : {}),
    ...(droppedWakeups.length > 0 ? { droppedWakeups } : {}),
  };
}

/**
 * The turns of a run its source refused, in the transaction that released it (design §12.1 W4). The runner pins
 * the source right after the claim, before any engine or inbox read, so nothing is in flight and the turn the
 * dispatch was for is still PENDING: it carries the failure, with the session's error. Then the queue is drained
 * as every other release drains it (runner finalize), so no turn of a released session is left to be leased.
 * Returns the one-shot wakeups the drain dropped, for the caller to tell their owners after the commit.
 */
async function failAndDrainRefusedRunTurns(
  tx: Prisma.TransactionClient,
  sessionId: string,
  error: string,
  code: SourceRefusalCode,
): Promise<DrainedWakeupDrop[]> {
  const carrying = await carryingTurnOf(tx, sessionId, { orLatest: false });
  if (carrying) await recordCarryingTurnOutcome(tx, carrying, 'FAILED', error, code);
  await terminalizePendingCurrentWorkSteers(tx, sessionId, {
    includeInFlight: true,
    code: CURRENT_WORK_SESSION_FINALIZED,
    reason: 'CURRENT_WORK was not delivered before its session was released: the runner refused its source.',
  });
  await deadLetterQueuedWatchWakes(tx, sessionId, {
    code: 'OBSERVER_SESSION_ENDED',
    ending: 'the runner refused its source',
  });
  await returnQueuedTurns(tx, sessionId, { code: 'SESSION_ENDED', ending: true });
  await settleUnrunSessionRequests(tx, sessionId, { code: 'SESSION_ENDED', closesRequests: true, retryArmed: false });
  const dropped = await settleUnrunWakeTurns(tx, sessionId, { drained: true });
  await tx.conversationTurn.updateMany({
    where: { sessionId, status: { notIn: DRAIN_SKIPS_HELD } },
    data: { status: 'ANSWERED', answeredAt: new Date() },
  });
  return dropped;
}

/**
 * The runner's own words for a refusal it reported, in the one field §10.1 calls its diagnosis.
 *
 * `detail` is display-only and its shape is the runner's to choose (SR48), so the two keys every
 * resolution refusal is built with are the ones read, and a runner that sent neither is described
 * by its code rather than by an invented sentence. The gate's own words matter here: the reader of
 * the task is being told which ref is missing, and `stderr` is where git says it.
 */
function refusalReason(detail: Record<string, unknown> | undefined): string {
  for (const key of ['stderr', 'reason']) {
    const said = detail?.[key];
    if (typeof said === 'string' && said.trim().length > 0) return said.trim();
  }
  return 'The runner gave no words of its own (it reported only the refusal code).';
}
