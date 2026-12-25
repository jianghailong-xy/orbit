/**
 * The SOURCE chain's wire vocabulary — which commit a run starts from.
 *
 * `docs/project-source-contract.md` v1 is the single authority for every spelling here; this file
 * is the one place the control plane, the runner and the clients read it from, so that the
 * contract's "two implementations quoting the same contract" is a shared module rather than a
 * hope. Nothing below infers anything: a value that is not in the contract has no business being
 * in this file, and the contract self-check plus `source-protocol.spec.ts` assert both directions.
 */

/**
 * §6.1's four states. `UNBOUND` IS the Legacy path (SR45) and is the database column's default, so
 * every session that existed before migration 0231 reads it without being touched.
 */
export type SourceState = 'UNBOUND' | 'SELECTED' | 'PINNED' | 'REFUSED';

/**
 * §4.1's five selector kinds — which of the priority table's rows produced this selector — SR54's
 * sixth, `CHAT_UPSTREAM`: a wiki chat's origin/main, frozen by the chat's create rather than resolved
 * from the table, SR55's seventh, `SESSION_FORK`: row PF, the snapshot commit of the session a task
 * was forked from, and Agent-First Landing's eighth, `CANDIDATE_COMMIT`: an immutable landing
 * candidate commit fetched from `refs/heads/orbit/candidate/<candidateId>` (§10.2).
 */
export type SourceKind =
  | 'VERIFICATION_SUBJECT'
  | 'PINNED_REVISION'
  | 'TASK_KNOWN_GOOD'
  | 'DEPENDENCY_CLOSURE'
  | 'PROJECT_UPSTREAM'
  | 'CHAT_UPSTREAM'
  | 'SESSION_FORK'
  | 'CANDIDATE_COMMIT';

/**
 * Where a ref → SHA resolution COUNTS (§2). Not "which machine runs it": authority is what decides
 * whether two runners resolve the same ref to the same commit (SR40).
 */
export type SourceRefAuthority = 'REMOTE' | 'RUNNER_LOCAL';

/**
 * §10.1's frozen table, in the table's own order. There is no "degrade silently" member, which is
 * the whole point: a refusal that cannot be named becomes a run that started somewhere nobody chose.
 */
export const SOURCE_REFUSAL_CODES = [
  'PROJECT_CODEBASE_UNBOUND',
  'BASE_REPO_MISMATCH',
  'SOURCE_AUTHORITY_UNREACHABLE',
  'SOURCE_REMOTE_MISSING',
  'SOURCE_WORK_DIR_NOT_GIT',
  'BASE_REF_NOT_FOUND',
  'BASE_SHA_UNAVAILABLE',
  'DEPENDENCY_BASE_NOT_LANDED',
  'WORKTREE_REQUIRED',
  'CHECKOUT_FAILED',
  'SOURCE_PROTOCOL_UNSUPPORTED',
  'SOURCE_PIN_IMMUTABLE',
  'CODEBASE_AUTHORITY_INVALID',
  'FORK_SOURCE_NOT_REACHABLE',
  'FORK_IN_BOUND_PROJECT',
] as const;

export type SourceRefusalCode = (typeof SOURCE_REFUSAL_CODES)[number];

/**
 * The codes the CHECKOUT gate (G6/G7) can produce — the only ones decided where the worktree
 * stands, after any pin froze. They are also the only codes a Legacy (`UNBOUND`) session's error
 * line can carry: its worktree setup refuses with these and degrades for everything short of
 * them, so a reader may take them from the line without a resolved SOURCE behind them. Every
 * other code is decided at resolution, which a Legacy session never reaches — an error that
 * merely looks like one is an engine's words, not a refusal.
 */
export const CHECKOUT_REFUSAL_CODES: readonly SourceRefusalCode[] = [
  'WORKTREE_REQUIRED',
  'CHECKOUT_FAILED',
];

/** §10.1's sixth column, closed (SR49): every value is something a person can actually do. */
export type SourceFixAction =
  | 'BIND_CODEBASE'
  | 'FIX_WORKSPACE_REPO'
  | 'RETRY_OR_FIX_CREDENTIALS'
  | 'FIX_WORKSPACE_REMOTE'
  | 'CLONE_WORKSPACE_REPO'
  | 'FIX_REF'
  | 'RESTORE_COMMIT'
  | 'SYNC_INTEGRATION_LINE'
  | 'ENABLE_ISOLATION'
  | 'FIX_RUNNER_CHECKOUT'
  | 'UPGRADE_RUNNER'
  | 'START_NEW_RUN'
  | 'FIX_CODEBASE_CONFIG'
  | 'ASSIGN_ON_FORK_RUNNER'
  | 'FORK_OUTSIDE_PROJECT';

/** Code → the one executable next step §10.1 pairs it with. */
export const SOURCE_FIX_ACTIONS: Readonly<Record<SourceRefusalCode, SourceFixAction>> = {
  PROJECT_CODEBASE_UNBOUND: 'BIND_CODEBASE',
  BASE_REPO_MISMATCH: 'FIX_WORKSPACE_REPO',
  SOURCE_AUTHORITY_UNREACHABLE: 'RETRY_OR_FIX_CREDENTIALS',
  SOURCE_REMOTE_MISSING: 'FIX_WORKSPACE_REMOTE',
  SOURCE_WORK_DIR_NOT_GIT: 'CLONE_WORKSPACE_REPO',
  BASE_REF_NOT_FOUND: 'FIX_REF',
  BASE_SHA_UNAVAILABLE: 'RESTORE_COMMIT',
  // Not "land the prerequisite": `requiredContains` is built from prerequisites' landing receipts
  // alone, so every commit G5 cannot find is one a receipt says has landed. What is missing is that
  // landed commit in the line this run started from — work that reached upstream the line has not
  // absorbed yet — and the step that moves it is bringing the line up to it, then starting again.
  DEPENDENCY_BASE_NOT_LANDED: 'SYNC_INTEGRATION_LINE',
  WORKTREE_REQUIRED: 'ENABLE_ISOLATION',
  CHECKOUT_FAILED: 'FIX_RUNNER_CHECKOUT',
  SOURCE_PROTOCOL_UNSUPPORTED: 'UPGRADE_RUNNER',
  SOURCE_PIN_IMMUTABLE: 'START_NEW_RUN',
  CODEBASE_AUTHORITY_INVALID: 'FIX_CODEBASE_CONFIG',
  // SR55: a forked task starts from a commit that exists only in the forking session's repository,
  // on that session's machine, so the step is to hand it to a workspace there.
  FORK_SOURCE_NOT_REACHABLE: 'ASSIGN_ON_FORK_RUNNER',
  // SR55: a project with a code binding starts every task from its own line (SR1), so the step is to
  // file the fork outside that project, or to land the forking session's work first.
  FORK_IN_BOUND_PROJECT: 'FORK_OUTSIDE_PROJECT',
};

/**
 * SR35's capability token, spelled exactly as the contract spells it.
 *
 * A runner that does not declare it is never handed a session whose `sourceState` is anything but
 * `UNBOUND`. That is the entire compatibility story and it has to be a REFUSAL rather than a
 * negotiation: an older runner would receive `source`, not understand the field, and start from the
 * workDir's HEAD — which is precisely the silent baseline this contract exists to remove. Unlike
 * `allowOrchestration`, there is no half of this feature that can be turned off and still be safe.
 */
export const SESSION_SOURCE_PIN_V1 = 'source-pin/v1';

/**
 * What the runner is told when it claims a session whose SOURCE was resolved (§6.3 step 1).
 *
 * The nine selector fields are the INTENT, frozen in the same INSERT as the session row (SR28); the
 * pin is the FACT and is absent until the first claim froze it. A runner reading `state: 'PINNED'`
 * must use `baseSha` and resolve nothing (SR29) — that is what makes resume, reclaim and takeover
 * land on the same commit as the original run.
 */
export interface SessionSourceSnapshot {
  state: SourceState;
  kind: SourceKind;
  /**
   * The `ProjectCodebase` this resolved against, as it was AT resolution (no foreign key). Absent for a
   * wiki chat (`CHAT_UPSTREAM`, SR54), which resolves against none.
   */
  codebaseId?: string;
  /**
   * Repository identity (§7.1), denormalised and frozen: editing the binding cannot reach here. Absent
   * for a forked task (`SESSION_FORK`, SR55): its commit lives in the forking session's repository on
   * that session's machine, and the control plane holds no identity for it.
   */
  repoUrl?: string;
  /** Second half of the identity. Absent when the repository's root commit is not observed yet. */
  rootCommitSha?: string;
  /** Full-name ref for a ref-valued selector. Exactly one of `ref` / `revisionSha` is present. */
  ref?: string;
  /**
   * The commit for a SHA-valued selector (`VERIFICATION_SUBJECT`, `TASK_KNOWN_GOOD`, a pinned SHA, and
   * `SESSION_FORK`'s snapshot commit).
   */
  revisionSha?: string;
  /** The binding's configuration version at resolution — a counter, never a git object (SR6). */
  configRevision: string;
  refAuthority: SourceRefAuthority;
  /** Remote to ask when `refAuthority` is `REMOTE`. */
  remoteName?: string;
  /**
   * The machine whose local checkout is authoritative when `refAuthority` is `RUNNER_LOCAL`: the
   * binding's, or for `SESSION_FORK` the forking session's runner, recorded on the task at creation.
   */
  authorityRunnerId?: string;
  /** Commits the baseline MUST contain (gate G5). Empty until the dependency closure fills it. */
  requiredContains: string[];
  /** The pin, once frozen. Present exactly when `state` is `PINNED`. */
  baseSha?: string;
  resolvedAt?: string;
  resolvedByRunnerId?: string;
  /** Present exactly when `state` is `REFUSED`. */
  refusalCode?: SourceRefusalCode;
}

/**
 * Runner → control plane, §6.3 step 3: the answer the machine that owns the repository reached.
 *
 * Exactly one half is sent. `baseSha` asks for the compare-and-set that freezes the pin; `refusal`
 * reports that the admission gate stopped, and carries the code that says which level did.
 */
/**
 * The refusal a task's most recent start met before its run could begin, as the task records it
 * (`task.dispatchRefusal`, migration 0298). Null on the task once another run is put on it.
 *
 * The runner decides these, and there are two gates it can decide one at. A REFUSED SOURCE never
 * reaches a checkout (`BASE_REF_NOT_FOUND` and its siblings at resolution) and ends the start with
 * the session at REFUSED and no pin; a checkout refusal is decided after the pin froze, so the
 * session's SOURCE state cannot carry it at all (`DEPENDENCY_BASE_NOT_LANDED` and the rest of the
 * admission gate). Both are recorded here, in the same shape, because the reader is the same
 * reader: the detail and the list show a task that could not start, and which gate stopped it is
 * what `code` says.
 */
export interface TaskDispatchRefusal {
  code: SourceRefusalCode;
  /** §10.1's pairing, carried with the code for the reason `sourceRefusalDetail` carries it. */
  fixAction: SourceFixAction;
  refusedAt: string;
  /**
   * The run that was refused. Null for a forked task's start refused before any run existed
   * (FORK_SOURCE_NOT_REACHABLE / FORK_IN_BOUND_PROJECT, decided by the session create door).
   */
  sessionId: string | null;
  /**
   * The commit the run was pinned to, which is what it failed to contain. Null when no pin froze:
   * a refusal at resolution stops before one exists, and a selector that named a SHA has nothing
   * to resolve.
   */
  baseSha: string | null;
  /** The ref its selector resolved, e.g. `refs/heads/project/<id>`; null for a SHA selector. */
  ref: string | null;
  /**
   * The prerequisite commits the pinned commit does not contain, each with the prerequisite task a
   * merge receipt says landed it (null when no receipt of a prerequisite names that commit).
   * Empty for every code but DEPENDENCY_BASE_NOT_LANDED — and for that one too when there is no
   * pin, because the message that names them is a checkout's.
   */
  missing: Array<{ sha: string; taskId: string | null }>;
  /** The runner's own words, after the code. */
  reason: string;
  /**
   * For a forked task's refusal only: the facts it was decided on. The automatic starters do not
   * offer the task again while all four still hold, and offer it once any of them changes.
   */
  placement?: TaskForkRefusalPlacement;
}

/** What a fork refusal was decided on: the task's assignee and that workspace's machine, its project and that project's code binding. */
export interface TaskForkRefusalPlacement {
  assigneeId: string | null;
  runnerId: string | null;
  projectId: string | null;
  codebaseId: string | null;
}

/**
 * The structured diagnosis a RESOLUTION refusal left on the session (`session.source_refusal_detail`,
 * migration 0231), as the owner-side session reads carry it.
 *
 * One key is not the runner's: `fixAction`, which the control plane writes beside the runner's
 * `detail` in the same statement that writes the code (`session-source.ts#pinSessionSource`). §10.1
 * pairs every code with exactly one executable next step, and a client that derives the pairing
 * itself is a second copy of that table free to disagree with the first (SR49) — so it travels with
 * the code and a card reads it rather than recomputing it.
 *
 * Everything else is §10.1's fifth column: display-only, and its shape is the runner's to choose
 * (SR48) — the ref it could not resolve, `refAuthority`, `remoteName`, git's own `stderr`, a `sha`.
 * The three the clients read are named; the rest rides the open index rather than being re-declared
 * here, where it would become a schema the runner never agreed to.
 */
export interface SessionSourceRefusalDetail {
  /** §10.1's pairing for the code beside it: `SOURCE_FIX_ACTIONS[code]`, always present. */
  fixAction: SourceFixAction;
  /** The ref the selector resolved, for the `BASE_REF_NOT_FOUND` family (§10.1's `ref`). */
  ref?: string;
  /** The runner's own words — where git says why a ref is not there or an authority did not answer. */
  stderr?: string;
  [key: string]: unknown;
}

export interface SourcePinRequest {
  /** The resolved commit — full 40-hex, lowercase. Rejected in any other shape. */
  baseSha?: string;
  refusal?: {
    code: SourceRefusalCode;
    /** Structured diagnosis (§10.1's fifth column). Display only; never an input to a decision. */
    detail?: Record<string, unknown>;
  };
}

/**
 * Control plane → runner: what is frozen NOW, which is not always what this runner asked for.
 *
 * A loser of the compare-and-set receives the WINNER's pin with `wonRace: false` (SR30) — a
 * worktree already exists on that commit, so adopting it is the only answer that keeps one session
 * to one baseline. The runner logs the divergence and uses `baseSha` regardless.
 */
export interface SourcePinResponse {
  state: SourceState;
  baseSha?: string;
  resolvedAt?: string;
  resolvedByRunnerId?: string;
  refusalCode?: SourceRefusalCode;
  /** False when this request lost the race (or arrived at an already-frozen session). */
  wonRace: boolean;
}
