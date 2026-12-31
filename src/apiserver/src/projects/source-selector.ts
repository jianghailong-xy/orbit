import {
  SourceKind,
  SourceRefAuthority,
  SourceRefusalCode,
} from '@orbit/shared';

/**
 * §4's resolver: which line of code a task's run STARTS FROM, as a pure function.
 *
 * `docs/project-source-contract.md` §4.1 is the priority table this implements and §4.2 is why the
 * rows are in that order. Two properties are structural rather than reviewed:
 *
 *  - **WHERE cannot leak in** (SR1/SR17). `SourceResolutionInput` below names no workspace, no
 *    workDir, no `defaultMergeTarget` and no runner. A resolution that wanted to read the machine's
 *    current HEAD has nothing to read it from — the leak is not forbidden, it is unrepresentable.
 *  - **A missing input is a refusal, never the next row** (SR19). Falling through would hand a run
 *    that should have stopped a baseline that merely looks runnable, which is the exact shape of
 *    the three degradations in §0 that this contract exists to remove.
 *
 * The admission gate (§5, G0–G6) is a SEPARATE thing and deliberately not here: this picks WHICH
 * selector, the gate decides whether it may be used, and the gate runs on the runner because the
 * runner is the machine that has the repository. Mixing them would reintroduce "resolve, and if
 * that fails resolve something else".
 */

/** A `ProjectCodebase` as the resolver sees it — the binding, never the machine running it. */
export interface SourceCodebaseInput {
  id: string;
  canonicalRepoUrl: string;
  rootCommitSha: string | null;
  upstreamRef: string;
  integrationRef: string;
  refAuthority: SourceRefAuthority;
  remoteName: string;
  authorityRunnerId: string | null;
  /** The binding's CONFIGURATION version (SR6: never a bare `revision`). */
  configRevision: bigint;
}

/**
 * SR17's closed input set, verbatim. Adding a field to it is a contract change, and the contract
 * self-check asserts the forbidden names' absence in the document this mirrors.
 */
export interface SourceResolutionInput {
  task: {
    id: string;
    projectId: string | null;
    verifiesTaskId: string | null;
    pinnedRevision: string | null;
    codeless: boolean;
    attemptGeneration: bigint;
    inheritedKnownGoodSha: string | null;
    dependsOnTaskIds: readonly string[];
    /**
     * Row PF's input (SR55): the snapshot this task was forked from, a fact written on the task when
     * it was created, or null. The forking session's title rides along for SR18's reason only. The
     * machine the snapshot is on is deliberately NOT here — it is the authority, read beside the
     * selector the way a binding's `authorityRunnerId` is, and SR17 keeps every runner out of this type.
     */
    fork: { sessionId: string; sessionTitle: string | null; sha: string; includesUncommitted: boolean } | null;
  };
  codebase: SourceCodebaseInput | null;
  /**
   * Does this run work on `codebase` at all (v1.5)? False only when it is KNOWN not to: its workspace names
   * another repository, or none of its machines holds a git checkout. The caller answers it, so which
   * workspace, folder or machine stays unrepresentable here: this decides whether there is a baseline,
   * never which one.
   */
  onProjectCodebase: boolean;
  /**
   * Has THIS project already landed anything on its own integration line? P4's and P5's one input
   * (v1.1; read by P4 since v1.2, which reads the same line).
   *
   * A fact about the project, never about the machine: it says whether that line exists as a
   * branch yet, not where any checkout currently is, so SR17's forbidden five stay unrepresentable.
   */
  integrationLineHasLanding: boolean;
  /** What a verification judges (row P1, v1.5), or null: its subject has no candidate yet. */
  subjectCandidate: SubjectCandidate | null;
  /** Prerequisite products. Only `ACCEPTED` rows may enter the closure (SR25). */
  prerequisiteCheckpoints: readonly { taskId: string; commitSha: string; kind: string }[];
}

/**
 * A verification's subject, as row P1 reads it (v1.5). `COMMIT`: the commit to judge, and the authority it can be
 * had from — the binding's for one that landed, `RUNNER_LOCAL` for one that is only in the repository of the
 * machine that made it. `NO_COMMIT`: the subject has none of its own on this codebase and will not get one, so
 * what is judged is the line itself.
 */
export type SubjectCandidate =
  | { kind: 'COMMIT'; taskId: string; commitSha: string; refAuthority: SourceRefAuthority }
  | { kind: 'NO_COMMIT'; taskId: string };

/** Which row of §4.1 won, and on what evidence (SR18). */
export interface SourceReason {
  rank: 'PF' | "P0'" | 'P1' | 'P2' | 'P3' | 'P4' | 'P5';
  /** One sentence a person can read in the UI: why this run starts where it starts. */
  because: string;
}

/** The nine create-frozen columns, as values (SR11's create-frozen set). */
export interface SourceSelector {
  kind: SourceKind;
  /** Null for row PF alone (SR55): a fork resolves against no binding. */
  codebaseId: string | null;
  /** Null for row PF alone: the snapshot's repository is the forking session's, on its machine. */
  repoUrl: string | null;
  rootCommitSha: string | null;
  /** Exactly one of `ref` / `revisionSha` is non-null — §4.1's selector-type column. */
  ref: string | null;
  revisionSha: string | null;
  /** Null for row PF alone: there is no binding whose configuration could be frozen. */
  configRevision: bigint | null;
  refAuthority: SourceRefAuthority;
  requiredContains: string[];
}

export type SourceResolution =
  | { state: 'UNBOUND'; reason: SourceReason }
  | { state: 'SELECTED'; selector: SourceSelector; reason: SourceReason };

/** A resolution that stops rather than substitutes. Carries one of §10.1's frozen codes. */
export class SourceResolutionRefusal extends Error {
  constructor(
    readonly code: SourceRefusalCode,
    readonly detail: Record<string, unknown>,
    message: string,
  ) {
    super(message);
    this.name = 'SourceResolutionRefusal';
  }
}

const FULL_SHA = /^[0-9a-f]{40}$/;
const FULL_REF = /^refs\/[^\s]+$/;

/** SR15: a full 40-hex SHA is a SHA; anything else must be a full-name ref; abbreviations are not. */
export function classifyPinnedRevision(
  value: string,
): { kind: 'sha'; sha: string } | { kind: 'ref'; ref: string } {
  const trimmed = value.trim();
  const lowered = trimmed.toLowerCase();
  if (FULL_SHA.test(lowered)) return { kind: 'sha', sha: lowered };
  if (FULL_REF.test(trimmed)) return { kind: 'ref', ref: trimmed };
  throw new SourceResolutionRefusal(
    'CODEBASE_AUTHORITY_INVALID',
    { field: 'pinnedRevision', value: trimmed },
    // An abbreviation is ambiguous BY CONSTRUCTION, and the whole point of recording a baseline is
    // that somebody can check it afterwards against exactly one commit.
    `pinnedRevision must be a full 40-hex commit SHA or a full-name ref (refs/…), got "${trimmed}"`,
  );
}

/** Whether the task names a baseline of its own (row P2's predicate). */
export function pinsRevision(pinnedRevision: string | null): pinnedRevision is string {
  return pinnedRevision !== null && pinnedRevision.trim() !== '';
}

/**
 * §4.1, top to bottom, first predicate wins.
 *
 * Every `throw` below is SR19: the row that matched owns the answer, and an unusable input under it
 * is a refusal rather than permission to try the row underneath.
 */
export function resolveSource(input: SourceResolutionInput): SourceResolution {
  const { task, codebase } = input;

  // PF — a task forked from the session that created it starts from that session's snapshot, and
  // from nothing else (SR55). Ahead of P0' because the fork is a stated starting point and P0' is the
  // absence of one: a forked task outside any project, or a codeless one, would otherwise start from
  // whatever the workspace's checkout has checked out, which is the very thing the fork replaces.
  //
  // In a project with a code binding the predicate does not hold, and the answer is a refusal rather
  // than P1–P5 (SR19): a fork's baseline is the forking session's work, and a project's is its own line
  // (SR1), so resolving it there would either drop the fork or let unlanded work onto the line.
  if (task.fork !== null) {
    if (codebase !== null) {
      throw new SourceResolutionRefusal(
        'FORK_IN_BOUND_PROJECT',
        { taskId: task.id, projectId: task.projectId, forkSessionId: task.fork.sessionId },
        `this task was forked from a session’s snapshot, and its project has a code binding: a task in that project `
          + `starts from the project’s own line, so a fork cannot run there. File the fork outside the project, or land `
          + `the session’s work and file the task without a fork.`,
      );
    }
    const sha = task.fork.sha.trim().toLowerCase();
    if (!FULL_SHA.test(sha)) {
      throw new SourceResolutionRefusal(
        'BASE_SHA_UNAVAILABLE',
        { sourceKind: 'SESSION_FORK', sha: task.fork.sha },
        `the snapshot this task was forked from is not a full commit SHA: "${task.fork.sha}"`,
      );
    }
    return {
      state: 'SELECTED',
      selector: {
        kind: 'SESSION_FORK',
        codebaseId: null,
        repoUrl: null,
        rootCommitSha: null,
        ref: null,
        revisionSha: sha,
        configRevision: null,
        refAuthority: 'RUNNER_LOCAL',
        requiredContains: [],
      },
      reason: { rank: 'PF', because: forkReason(task.fork.sessionTitle, sha, task.fork.includesUncommitted) },
    };
  }

  // P0' — no binding, a task that opted out, or a run that is not on the project's codebase and names no
  // commit of it (a pin does, so it is P2's). SR5's escape hatch, and the ONLY way a session is
  // Legacy: a stored state, never an inference from "does it have a projectId".
  //
  // P0 (a task that needs code in a project with no binding) is unreachable in v1 and that is a
  // property of the definitions, not an omission: "code task" IS "its project has a binding and the
  // task is not codeless" (§2), so `codebase == null` settles the question before it is asked. Gate
  // G0 keeps the code for the day something else can declare the need.
  if (codebase === null || task.codeless || (!input.onProjectCodebase && !pinsRevision(task.pinnedRevision))) {
    return {
      state: 'UNBOUND',
      reason: {
        rank: "P0'",
        because:
          codebase === null
            ? 'this task belongs to no project code line, so it starts wherever the workspace already is (Legacy)'
            : task.codeless
              ? 'this task is marked codeless, so it resolves no SOURCE (Legacy)'
              : "this run does not work on the project's codebase, so it resolves no SOURCE (Legacy)",
      },
    };
  }

  const base = {
    codebaseId: codebase.id,
    repoUrl: codebase.canonicalRepoUrl,
    rootCommitSha: codebase.rootCommitSha,
    configRevision: codebase.configRevision,
    refAuthority: codebase.refAuthority,
  };
  // Only P4 fills this, and it is frozen with the rest of the selector: a prerequisite that lands a
  // further checkpoint after this session was created belongs to the NEXT session, not this one.
  const requiredContains = closureFor(input);

  // P1 — a verification checks THE candidate it was filed against. Beats a pin (D1) and beats an
  // inherited known-good (D2): re-running a verification must re-check the same commit, or the code
  // that failed last round escapes the re-check by the tip having moved. A subject with no commit of its
  // own is a fact rather than a missing input, so it leaves the baseline to the rows below; a subject
  // whose candidate does not exist YET is the missing input, and refuses (SR19).
  if (task.verifiesTaskId !== null && input.subjectCandidate?.kind !== 'NO_COMMIT') {
    const candidate = input.subjectCandidate;
    if (candidate === null) {
      throw new SourceResolutionRefusal(
        'BASE_SHA_UNAVAILABLE',
        { sourceKind: 'VERIFICATION_SUBJECT', subjectTaskId: task.verifiesTaskId },
        'the task this verification checks has no finished commit yet, so there is nothing to verify. '
          + 'Start this again once its work has finished and is committed.',
      );
    }
    return {
      state: 'SELECTED',
      selector: {
        ...base,
        kind: 'VERIFICATION_SUBJECT',
        ref: null,
        revisionSha: candidate.commitSha,
        refAuthority: candidate.refAuthority,
        requiredContains,
      },
      reason: {
        rank: 'P1',
        because: `it verifies commit ${candidate.commitSha.slice(0, 8)} of the task it was filed against`,
      },
    };
  }

  // P2 — an explicit baseline somebody wrote down. Beats P3 (D3): what a person wrote outranks what
  // the machine remembered.
  if (pinsRevision(task.pinnedRevision)) {
    const pinned = classifyPinnedRevision(task.pinnedRevision);
    return {
      state: 'SELECTED',
      selector: {
        ...base,
        kind: 'PINNED_REVISION',
        ref: pinned.kind === 'ref' ? pinned.ref : null,
        revisionSha: pinned.kind === 'sha' ? pinned.sha : null,
        requiredContains,
      },
      reason: {
        rank: 'P2',
        because:
          pinned.kind === 'ref'
            ? `the task pins its baseline to ${pinned.ref}`
            : `the task pins its baseline to commit ${pinned.sha.slice(0, 8)}`,
      },
    };
  }

  // P3 — a retry continues the SAME work. Beats P4 (D4): re-basing onto a moved integration tip
  // throws away the known-good point the previous generation earned and redoes solved work. The
  // dependency check is not skipped by that ordering, it just runs against this baseline (SR22).
  if (task.attemptGeneration > 0n && task.inheritedKnownGoodSha !== null) {
    const sha = task.inheritedKnownGoodSha.trim().toLowerCase();
    if (!FULL_SHA.test(sha)) {
      throw new SourceResolutionRefusal(
        'BASE_SHA_UNAVAILABLE',
        { sourceKind: 'TASK_KNOWN_GOOD', sha: task.inheritedKnownGoodSha },
        `the known-good commit carried into this retry is not a full commit SHA: "${task.inheritedKnownGoodSha}"`,
      );
    }
    return {
      state: 'SELECTED',
      selector: {
        ...base,
        kind: 'TASK_KNOWN_GOOD',
        ref: null,
        revisionSha: sha,
        requiredContains,
      },
      reason: {
        rank: 'P3',
        because: `this is retry ${task.attemptGeneration} of the same work, continuing from the known-good commit ${sha.slice(0, 8)}`,
      },
    };
  }

  // P4 — has code prerequisites: start from this project's integration line AND require it to
  // contain each prerequisite's accepted product. `requiredContains` is what makes "landed" mean
  // containment rather than "somebody reported a merge" (SR26).
  //
  // Same two spellings of ONE line as P5, for the same reason (§1.5 L10, first row): the project
  // branch is created by the first landing on it, and until then upstream IS that line. P4 reads
  // the same line P5 does — D5 says the two ROWS are structurally exclusive, not that they are two
  // lines. And the moment a task with prerequisites is dispatched is exactly when the prerequisite
  // has just landed on upstream and this project's line has no landing yet, so naming only
  // `integrationRef` pinned a ref nobody had created and the runner's fetch answered
  // BASE_REF_NOT_FOUND.
  if (requiredContains.length > 0) {
    const ref = input.integrationLineHasLanding ? codebase.integrationRef : codebase.upstreamRef;
    return {
      state: 'SELECTED',
      selector: {
        ...base,
        kind: 'DEPENDENCY_CLOSURE',
        ref,
        revisionSha: null,
        requiredContains,
      },
      reason: {
        rank: 'P4',
        because: ref === codebase.integrationRef
          ? `it depends on work that must already be in ${ref} (${requiredContains.length} commit(s))`
          : `it depends on work that must already be in ${ref}, which is this project's integration line until something lands on ${codebase.integrationRef} (${requiredContains.length} commit(s))`,
      },
    };
  }

  // P5 — an ordinary project code task: the tip of the line this project integrates into.
  //
  // Two spellings of ONE line (§1.5 L10, first row), not a fallback. A project branch is created
  // by the first landing on it, so until then it is not a ref anybody can start from and upstream
  // is the same tree by construction. After it, upstream is missing every task this project has
  // finished, and starting there hands the run a baseline its own siblings have already moved past.
  const ref = input.integrationLineHasLanding ? codebase.integrationRef : codebase.upstreamRef;
  return {
    state: 'SELECTED',
    selector: {
      ...base,
      kind: 'PROJECT_UPSTREAM',
      ref,
      revisionSha: null,
      requiredContains: [],
    },
    reason: {
      rank: 'P5',
      because: ref === codebase.integrationRef
        ? `it is an ordinary task of this project's code line, which starts from ${ref}`
        : `it is an ordinary task of this project's code line, which starts from ${ref} until something lands on ${codebase.integrationRef}`,
    },
  };
}

/**
 * SR18's sentence for row PF, in the words design §2.3 gives it: "Forked from session «title» at
 * abc1234 (includes uncommitted changes)". A session with no title is named as "a session" rather
 * than by an empty pair of quotes.
 */
export function forkReason(sessionTitle: string | null, sha: string, includesUncommitted: boolean): string {
  const title = sessionTitle?.trim();
  const from = title ? `Forked from session «${title}»` : 'Forked from a session';
  return `${from} at ${sha.slice(0, 7)}${includesUncommitted ? ' (includes uncommitted changes)' : ''}`;
}

/** Holding ref prefix for immutable landing candidates (docs/design/agent-first-landing.md §7.1, §10.2). */
export const CANDIDATE_HOLDING_REF_PREFIX = 'refs/heads/orbit/candidate/';

/** Full holding ref on origin where `prepare_candidate` pushes `candidateCommitSha`. */
export function candidateHoldingRef(candidateId: string): string {
  const id = candidateId.trim();
  if (!id || /[\s~^:?*[\]\\]/.test(id)) {
    throw new SourceResolutionRefusal(
      'CODEBASE_AUTHORITY_INVALID',
      { field: 'candidateId', value: candidateId },
      `candidateId cannot form a git holding ref: "${candidateId}"`,
    );
  }
  return `${CANDIDATE_HOLDING_REF_PREFIX}${id}`;
}

/**
 * Agent-First Landing §10.2: build a `CANDIDATE_COMMIT` selector pinned to both the holding ref
 * (`refs/heads/orbit/candidate/<candidateId>`) and the exact `candidateCommitSha` so any runner can
 * fetch the holding ref and check out the exact immutable candidate commit.
 */
export function candidateCommitSelector(input: {
  codebase: SourceCodebaseInput;
  candidateId: string;
  candidateCommitSha: string;
}): SourceSelector {
  const sha = input.candidateCommitSha.trim().toLowerCase();
  if (!FULL_SHA.test(sha)) {
    throw new SourceResolutionRefusal(
      'BASE_SHA_UNAVAILABLE',
      { sourceKind: 'CANDIDATE_COMMIT', candidateId: input.candidateId, sha: input.candidateCommitSha },
      `candidate commit is not a full 40-hex commit SHA: "${input.candidateCommitSha}"`,
    );
  }
  return {
    kind: 'CANDIDATE_COMMIT',
    codebaseId: input.codebase.id,
    repoUrl: input.codebase.canonicalRepoUrl,
    rootCommitSha: input.codebase.rootCommitSha,
    ref: candidateHoldingRef(input.candidateId),
    revisionSha: sha,
    configRevision: input.codebase.configRevision,
    refAuthority: input.codebase.refAuthority,
    requiredContains: [],
  };
}

/**
 * The prerequisite commits this task's baseline must contain.
 *
 * Only `ACCEPTED` rows (SR25) — a `WIP_RED` commit may not become anybody's baseline, the same rule
 * the merge receipt trigger already enforces one table over. A prerequisite that produced nothing
 * accepted contributes nothing here rather than a refusal, because whether that is legal depends on
 * whether the prerequisite is a code task at all (SR27), and THAT is decided by the caller that
 * gathers these rows: a documentation prerequisite must not manufacture a Git requirement.
 *
 * Deduplicated and sorted so the frozen column is a function of the facts and not of row order —
 * two resolutions of the same state have to produce the same nine columns.
 */
function closureFor(input: SourceResolutionInput): string[] {
  const accepted = input.prerequisiteCheckpoints
    .filter((checkpoint) => checkpoint.kind === 'ACCEPTED')
    .map((checkpoint) => checkpoint.commitSha.trim().toLowerCase())
    .filter((sha) => FULL_SHA.test(sha));
  return [...new Set(accepted)].sort();
}
