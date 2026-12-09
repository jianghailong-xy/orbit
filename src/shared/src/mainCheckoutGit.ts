import type { BranchCommit, RunnerRepoHealth } from './dto';

/**
 * Main checkout Git: the contract every layer shares (docs/main-checkout-git-contract.md, design board
 * docs/mocks/main-checkout-git/).
 *
 * The "main checkout" is the directory a workspace points at — the checkout session worktrees fork from
 * and merge back into, and the one a Shared session works in directly. When it holds uncommitted changes,
 * a person decides who they belong to (this session / the current branch / a rescue branch), and the
 * runner does the Git: move, commit, push or rescue. Each action carries the fingerprint of the snapshot
 * the person looked at; the runner recomputes it before touching anything and refuses on any difference.
 *
 * Shapes, codes and copy live here so the web, the apiserver and every native client say the same thing.
 * `src/runner-go/main_checkout_types.go` mirrors the wire shapes; `main-checkout-git.fixture.json` holds
 * both to one set of examples.
 */

/** Runner capability (sent in X-Orbit-Runner-Capabilities). A runner without it gets no actions: the
 *  clients draw the card's text and no buttons. Go twin: mainCheckoutGitCapabilityV1. */
export const MAIN_CHECKOUT_GIT_CAPABILITY = 'main-checkout-git/v1';

/** Runner capability for the discard action, on top of MAIN_CHECKOUT_GIT_CAPABILITY. Without it the clients draw no
 *  Discard button. Go twin: mainCheckoutDiscardCapabilityV1. */
export const MAIN_CHECKOUT_DISCARD_CAPABILITY = 'main-checkout-discard/v1';

/** Runner capability for the set_identity action and the GIT_IDENTITY_MISSING refusal. Without it the apiserver refuses
 *  set_identity with MAIN_CHECKOUT_UNSUPPORTED_CODE. Go twin: gitIdentityCapabilityV1. */
export const MAIN_CHECKOUT_GIT_IDENTITY_CAPABILITY = 'git-identity/v1';

/** The most files a snapshot lists, and counts. Past it the runner stops and sets `truncated`. */
export const MAIN_CHECKOUT_FILE_LIMIT = 200;
/** Files the card shows before folding the rest into "and N more". */
export const MAIN_CHECKOUT_CARD_VISIBLE_FILES = 8;
/** Bytes of one file's patch the diff read returns before cutting it off (`patchTruncated`). */
export const MAIN_CHECKOUT_PATCH_MAX_BYTES = 256 * 1024;
/** The most commits a snapshot's `commits` lists. Past it the runner sets `commitsTruncated`. */
export const MAIN_CHECKOUT_COMMITS_MAX = 20;
/** How long the apiserver waits for a runner's result before failing the request with TIMEOUT. */
export const MAIN_CHECKOUT_ACTION_TIMEOUT_SECONDS = 300;

/** A file's change against HEAD, working tree included. No rename detection: a rename is D + A. */
export type MainCheckoutFileStatus = 'M' | 'A' | 'D';

/** One changed path in the main checkout. Ignored files never appear; untracked ones do. */
export interface MainCheckoutFile {
  /** Repo-relative, '/'-separated. */
  path: string;
  status: MainCheckoutFileStatus;
  /** Git blob id of the working-tree content (`git hash-object <path>`), or '-' when deleted. */
  contentHash: string;
  /** Not in the index (never `git add`ed). */
  untracked?: boolean;
  binary?: boolean;
  /** Line counts against HEAD; absent for binary files. */
  additions?: number;
  deletions?: number;
}

/** What the runner sees in a main checkout right now (GET /workspaces/:id/main-checkout). */
export interface MainCheckoutSnapshot {
  /** realpath of the repo root (`git rev-parse --show-toplevel`, symlinks resolved). */
  root: string;
  /** Current branch; absent when HEAD is detached. */
  branch?: string;
  /** HEAD commit (full sha); absent before the first commit. */
  head?: string;
  /** RunnerRepoHealth.state vocabulary: 'clean' | 'dirty' | 'unmerged' | 'merge' | 'rebase' | ... */
  state: string;
  /** Upstream ref (e.g. 'origin/main'); absent when the branch has none. */
  upstream?: string;
  /** Commits on the branch not on upstream / on upstream not on the branch (as of the last fetch). */
  ahead?: number;
  behind?: number;
  /** The commits not pushed (`upstream..HEAD`), newest first, at most MAIN_CHECKOUT_COMMITS_MAX. Absent without an
   *  upstream, on a detached HEAD, and from older runners. On this on-demand read only, never on the heartbeat. */
  commits?: BranchCommit[];
  /** There are more commits not pushed than `commits` lists. */
  commitsTruncated?: boolean;
  /** Sorted by path (UTF-8 byte order). At most MAIN_CHECKOUT_FILE_LIMIT entries. */
  files: MainCheckoutFile[];
  /** How many files the runner counted: files.length, or the limit when truncated. */
  fileCount: number;
  /** The runner stopped counting at MAIN_CHECKOUT_FILE_LIMIT; there are more. */
  truncated: boolean;
  /** See mainCheckoutFingerprint in the contract: `mc1:<head|->:<sha256 hex>`. Covers every changed
   *  file, including those past the limit. */
  fingerprint: string;
  checkedAt: string;
}

/** One file's patch, read on demand — never on the heartbeat. */
export interface MainCheckoutFileDiff {
  path: string;
  binary: boolean;
  /** Unified diff against HEAD (in a `commit` read, that commit against its first parent); absent for binary files. */
  patch?: string;
  /** The patch was cut at MAIN_CHECKOUT_PATCH_MAX_BYTES. */
  patchTruncated?: boolean;
}

/** Fields the runner adds to each heartbeat `repos[]` entry once it declares the capability. Counts and
 *  the fingerprint only: never file contents, never patches. */
export interface MainCheckoutHeartbeatFields {
  head?: string;
  upstream?: string;
  ahead?: number;
  behind?: number;
  /** Changed files, capped at MAIN_CHECKOUT_FILE_LIMIT. */
  fileCount?: number;
  truncated?: boolean;
  fingerprint?: string;
}

export type MainCheckoutRepoHealth = RunnerRepoHealth & MainCheckoutHeartbeatFields;

/** set_identity answers a GIT_IDENTITY_MISSING refusal: it writes `name` and `email` to the checkout's own .git/config
 *  (user.name, user.email) and nothing else, never the global config. */
export const MAIN_CHECKOUT_ACTION_KINDS = ['move', 'commit', 'push', 'rescue', 'discard', 'set_identity'] as const;
export type MainCheckoutActionKind = (typeof MAIN_CHECKOUT_ACTION_KINDS)[number];

/** POST /workspaces/:id/main-checkout/actions. */
export interface MainCheckoutActionRequest {
  kind: MainCheckoutActionKind;
  /** The snapshot's root. */
  root: string;
  /** The snapshot's fingerprint, as the person saw it. Push checks only its HEAD part. */
  fingerprint: string;
  /** move, commit, discard: the chosen paths (non-empty, all in the snapshot). push, rescue: absent. */
  files?: string[];
  /** commit only: the commit message, non-blank. */
  message?: string;
  /** move only: the session whose worktree receives the files. */
  targetSessionId?: string;
  /** set_identity only: git's user.name and user.email for this repository, each one non-blank line. */
  name?: string;
  email?: string;
  /** Client-generated; a repeat with the same id returns the first request's outcome. */
  requestId: string;
}

/** POST /workspaces/:id/main-checkout/actions as the apiserver takes it: the request, plus the session the person
 *  pressed it in. That session gets the result line (§7); without one the outcome is only on the request. */
export interface MainCheckoutActionPost extends MainCheckoutActionRequest {
  initiatedFromSessionId?: string;
}

/** Control plane → runner: the request, with the deadline after which the runner must not start it. */
export interface MainCheckoutActionCommand extends MainCheckoutActionRequest {
  /** move: the target session's worktree branch, so the runner needs no lookup. */
  targetBranch?: string;
  requestedAt: string;
  expiresAt: string;
}

export const MAIN_CHECKOUT_REFUSAL_CODES = [
  'FINGERPRINT_STALE',
  'HEAD_MOVED',
  'MOVE_CONFLICT',
  'MOVE_SOURCE_CHANGED',
  'TARGET_BUSY',
  'CHECKOUT_BLOCKED',
  'DETACHED',
  'NO_HEAD',
  'NOTHING_TO_PUSH',
  'NO_REMOTE',
  'PUSH_REJECTED',
  'PUSH_AUTH_FAILED',
  'PUSH_FAILED',
  'RESCUE_FAILED',
  'ACTION_FAILED',
  'GIT_IDENTITY_MISSING',
  'ACTION_IN_FLIGHT',
  'CHECKOUT_NOT_REPORTED',
  'RUNNER_OFFLINE',
  'TIMEOUT',
  'CANCELLED',
] as const;
export type MainCheckoutRefusalCode = (typeof MAIN_CHECKOUT_REFUSAL_CODES)[number];

/**
 * done: it happened. partial: MOVE_SOURCE_CHANGED only — copied to the target, not cleared from the
 * source. refused: nothing changed. waiting: RUNNER_OFFLINE only — not run yet; a later result follows.
 */
export type MainCheckoutResultStatus = 'done' | 'partial' | 'refused' | 'waiting';

export interface MainCheckoutActionResult {
  requestId: string;
  kind: MainCheckoutActionKind;
  root: string;
  status: MainCheckoutResultStatus;
  /** Set unless status is 'done'. */
  code?: MainCheckoutRefusalCode;
  branch?: string;
  /** Files the action took (move, commit, rescue, discard). */
  fileCount?: number;
  /** Changed files left in the main checkout afterwards (move, discard). */
  remaining?: number;
  /** move, rescue, discard: the branch holding the main checkout as it was. Orbit never deletes it. */
  rescueBranch?: string;
  /** commit: the new commit. rescue: the commit the checkout was returned to. HEAD_MOVED: HEAD now. */
  head?: string;
  /** commit: the first line of the message. */
  subject?: string;
  /** commit, push: upstream ref ('origin/main'), or the one a push would set. */
  upstream?: string;
  /** push: the remote ref before (absent for a new branch) and after. */
  remoteBefore?: string;
  remoteAfter?: string;
  /** move: where the files went. */
  targetSessionId?: string;
  targetBranch?: string;
  /** FINGERPRINT_STALE, MOVE_CONFLICT, MOVE_SOURCE_CHANGED: the paths that decided it. */
  paths?: string[];
  /** CHECKOUT_BLOCKED: the state in the way ('rebase', 'merge', 'unmerged', ...). */
  state?: string;
  /** PUSH_REJECTED: commits the branch has that upstream doesn't. */
  ahead?: number;
  /** PUSH_REJECTED: commits upstream has that the branch doesn't. */
  behind?: number;
  /** PUSH_*, RESCUE_FAILED, ACTION_FAILED: git's own reason, one line, with credentials and URLs' userinfo removed. */
  gitMessage?: string;
  /** RUNNER_OFFLINE, TIMEOUT, CHECKOUT_NOT_REPORTED, GIT_IDENTITY_MISSING, set_identity. */
  runnerName?: string;
  /** RUNNER_OFFLINE: minutes since the runner last checked in. TIMEOUT: minutes waited. */
  minutes?: number;
  /** GIT_IDENTITY_MISSING: the user.name / user.email git already has for `root`, when it has one of them. The form
   *  asking for the identity starts with these and nothing else. */
  identityName?: string;
  identityEmail?: string;
  finishedAt: string;
}

// ---------------------------------------------------------------------------------------------
// The relay (contract §10): how a read or an action reaches the runner and how its answer comes back.

/** The code `POST …/main-checkout/actions` refuses with (HTTP 409) when the workspace's runner lacks the capability. */
export const MAIN_CHECKOUT_UNSUPPORTED_CODE = 'MAIN_CHECKOUT_UNSUPPORTED';
/** The most files one GET may ask the patch of (`?diff=` repeated). */
export const MAIN_CHECKOUT_DIFF_PATHS_MAX = 20;
/** How long `GET /workspaces/:id/main-checkout` waits for the runner's snapshot before answering 504. */
export const MAIN_CHECKOUT_SNAPSHOT_WAIT_SECONDS = 20;

/** Control plane → runner, on the heartbeat (`RunnerHeartbeatResponse.mainCheckoutRequests`), to a runner that
 *  declared the capability. Each is handed out once; `id` is what the answer is posted under. */
export type MainCheckoutRunnerRequest =
  | {
      id: string;
      op: 'snapshot';
      root: string;
      /** Files whose patch to read too (≤ MAIN_CHECKOUT_DIFF_PATHS_MAX), each capped at MAIN_CHECKOUT_PATCH_MAX_BYTES. */
      diffPaths?: string[];
      /** Full sha of a commit in `upstream..HEAD`: `diffPaths` are answered from it against its first parent. */
      commit?: string;
      requestedAt: string;
      expiresAt: string;
    }
  | { id: string; op: 'action'; command: MainCheckoutActionCommand };

/** Runner → control plane: `POST /runner/main-checkout/:id/snapshot`. `error` (one line) when the read failed. */
export interface MainCheckoutSnapshotAnswer {
  snapshot?: MainCheckoutSnapshot;
  diffs?: MainCheckoutFileDiff[];
  error?: string;
}
// Runner → control plane: `POST /runner/main-checkout/:id/result` with a MainCheckoutActionResult body.

/** A branch the main checkout is on that a project lands on (§5's warning): its integration line, or the target
 *  that line is promoted into. */
export interface MainCheckoutManagedBranch {
  projectId: string;
  projectTitle: string;
  role: 'integration-line' | 'landing-target';
}

/** `GET /workspaces/:id/main-checkout`. */
export interface MainCheckoutView {
  snapshot: MainCheckoutSnapshot;
  diffs?: MainCheckoutFileDiff[];
  /** The runner declared the capability: clients draw the action buttons. */
  actionsSupported: boolean;
  /** The runner declared MAIN_CHECKOUT_DISCARD_CAPABILITY too: clients draw Discard. */
  discardSupported?: boolean;
  /** Set when the checkout's branch is one a project lands on. */
  managedBranch: MainCheckoutManagedBranch | null;
  /** The action on this checkout still waiting for its result, if any. */
  inFlight: { requestId: string; kind: MainCheckoutActionKind } | null;
}

/** `POST /workspaces/:id/main-checkout/actions`: `pending` until the runner answers; a repeat of the same
 *  requestId answers with the first request's state and, once it has one, its result. */
export interface MainCheckoutActionAnswer {
  requestId: string;
  status: 'pending' | 'finished';
  result?: MainCheckoutActionResult;
}

/** System-event noticeKinds written into the initiating session. */
export const MAIN_CHECKOUT_NOTICE_KINDS = {
  /** End of a worktree turn: new or content-changed paths appeared in the main checkout. Replaces
   *  'shared-checkout-dirty'. Payload: MainCheckoutChangedNotice. */
  changed: 'main-checkout-changed',
  /** Every action outcome, including waiting/timeout/cancel. Payload: MainCheckoutResultNotice. */
  result: 'main-checkout-action-result',
} as const;

export interface MainCheckoutChangedNotice {
  noticeKind: typeof MAIN_CHECKOUT_NOTICE_KINDS.changed;
  /** mainCheckoutCardTitle + ' ' + mainCheckoutCardSubtitle, for clients that only draw text. */
  notice: string;
  root: string;
  branch?: string;
  /** The changed files the card lists (same cap and order as the snapshot). */
  files: Array<Pick<MainCheckoutFile, 'path' | 'status' | 'binary' | 'additions' | 'deletions'>>;
  fileCount: number;
  truncated: boolean;
  fingerprint: string;
}

export interface MainCheckoutResultNotice {
  noticeKind: typeof MAIN_CHECKOUT_NOTICE_KINDS.result;
  /** mainCheckoutResultLine(result).text. */
  notice: string;
  result: MainCheckoutActionResult;
  /** GIT_IDENTITY_MISSING only: the refused action as it was asked. Once set_identity is done a client sends it again
   *  under a new requestId, and the runner checks its fingerprint as for any action. */
  retry?: Omit<MainCheckoutActionRequest, 'requestId'>;
}

// ---------------------------------------------------------------------------------------------
// Copy. Board 01 (card, bar), 02 (drawer), 03 (result lines), 04 (isolation dialogs).

export function filesCount(n: number): string {
  return `${n} ${n === 1 ? 'file' : 'files'}`;
}

function uncommittedFiles(n: number, other = false): string {
  return `${n} ${other ? 'other ' : ''}uncommitted ${n === 1 ? 'file' : 'files'}`;
}

function commitsCount(n: number): string {
  return `${n} ${n === 1 ? 'commit' : 'commits'}`;
}

export function shortSha(sha: string | undefined): string {
  return (sha ?? '').slice(0, 7);
}

/** "a", "a and b", "a, b and c", "a, b, c and 4 more". */
export function namePaths(paths: readonly string[]): string {
  if (paths.length <= 1) return paths[0] ?? '';
  if (paths.length <= 3) return `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
  return `${paths.slice(0, 3).join(', ')} and ${paths.length - 3} more`;
}

export const MAIN_CHECKOUT_COPY = {
  label: 'Main checkout',
  moveToThisWorktree: 'Move to this worktree',
  moveToAWorktree: 'Move to a worktree',
  saveAndClean: 'Save to a rescue branch and clean',
  saveAndCleanHint:
    'Keeps everything on orbit/rescue-…, then returns the main checkout to its last commit. Ignored files are left alone.',
  askAgent: 'Ask the agent about it',
  askAgentHint: 'Puts a prompt in the composer; nothing changes until you send it.',
  leaveAsIs: 'Leave as is',
  review: 'Review',
  reviewAndCommitShort: 'Review and commit…',
  reviewMainCheckout: 'Review main checkout',
  notShown: 'Not shown: files your .gitignore ignores. Untracked files are included.',
  targetOpenedFrom: 'The session you opened this from',
  targetBusy: 'Working now — available when this turn ends',
  cleanUpCheckout: 'Clean up checkout',
  discard: 'Discard',
  chooseFilesFirst: 'Choose files first',
  moreActions: 'More actions',
} as const;

export function mainCheckoutCardTitle(fileCount: number, truncated: boolean): string {
  return truncated
    ? `At least ${filesCount(fileCount)} changed in the main checkout during this turn`
    : `${filesCount(fileCount)} changed in the main checkout during this turn`;
}

export function mainCheckoutCardSubtitle(root: string, branch?: string): string {
  const where = branch ? `${root} on ${branch}` : root;
  return `${where}, outside this session's worktree. Orbit saw them appear; it can't tell who wrote them.`;
}

export function mainCheckoutMoreFiles(hidden: number): string {
  return `and ${hidden} more`;
}

export function mainCheckoutTruncatedNote(limit = MAIN_CHECKOUT_FILE_LIMIT): string {
  return `Orbit stopped counting at ${limit} files.`;
}

export function mainCheckoutReviewAndCommit(branch: string): string {
  return `Review and commit to ${branch}…`;
}

export function mainCheckoutMoveHint(sessionBranch: string): string {
  return `Copies them onto ${sessionBranch}, then clears them from the main checkout. A recovery branch is saved first.`;
}

export function mainCheckoutChooseFiles(chosen: number, total: number): string {
  return `Choose files to commit · ${chosen} of ${total}`;
}

export function mainCheckoutCommitButton(chosen: number, branch: string): string {
  return `Commit ${filesCount(chosen)} to ${branch}`;
}

/** A commit's message: the drawer has no box to type one in, so it is named after the chosen files. "Update a.ts", "Add a.ts and b.ts", "Update a.ts, b.ts, c.ts and
 *  2 more files". Base names only; the verb is Add or Remove when every file was added or deleted. */
export function mainCheckoutDefaultCommitMessage(files: ReadonlyArray<Pick<MainCheckoutFile, 'path' | 'status'>>): string {
  const all = (status: MainCheckoutFileStatus) => files.length > 0 && files.every((f) => f.status === status);
  const verb = all('A') ? 'Add' : all('D') ? 'Remove' : 'Update';
  const names = files.map((f) => f.path.slice(f.path.lastIndexOf('/') + 1));
  if (names.length <= 3) return `${verb} ${namePaths(names)}`;
  const more = names.length - 3;
  return `${verb} ${names.slice(0, 3).join(', ')} and ${more} more ${more === 1 ? 'file' : 'files'}`;
}

export function mainCheckoutDiscardButton(chosen: number): string {
  return `Discard ${filesCount(chosen)}`;
}

/** The drawer's ⋯ menu: Move acts on the chosen files, so it says how many. */
export function mainCheckoutMoveFiles(chosen: number): string {
  return chosen > 0 ? `Move ${filesCount(chosen)} to a worktree` : MAIN_CHECKOUT_COPY.moveToAWorktree;
}

/** The drawer's ⋯ menu: Save acts on every uncommitted file, chosen or not, so it says "all" and the total. A count the
 *  runner stopped at is a lower bound, so it is left out. */
export function mainCheckoutSaveAllAndClean(total: number, truncated: boolean): string {
  if (truncated || total < 1) return MAIN_CHECKOUT_COPY.saveAndClean;
  return total === 1 ? 'Save 1 file to a rescue branch and clean' : `Save all ${total} files to a rescue branch and clean`;
}

export function mainCheckoutDiscardTitle(chosen: number): string {
  return `Discard ${filesCount(chosen)}?`;
}

/** The discard confirmation's body: what happens, and where the copy goes. */
export function mainCheckoutDiscardBody(chosen: number, branch: string): string {
  const them = chosen === 1 ? 'It goes' : 'They go';
  return `${them} back to the last commit on ${branch}; new files are deleted. A copy of the main checkout is saved on orbit/rescue-… first.`;
}

export function mainCheckoutUncommitted(n: number): string {
  return `${n} uncommitted`;
}

/** The bar's status text: "3 uncommitted files", "Clean · 1 commit not pushed", or both. */
export function mainCheckoutBarStatus(fileCount: number, ahead: number): string {
  const parts: string[] = [];
  parts.push(fileCount > 0 ? uncommittedFiles(fileCount) : 'Clean');
  if (ahead > 0) parts.push(`${commitsCount(ahead)} not pushed`);
  return parts.join(' · ');
}

export function mainCheckoutPushLabel(upstream: string): string {
  return `Push to ${upstream}`;
}

/** Before Commit and Push when the branch is a project's integration line or landing target. */
export function mainCheckoutManagedBranchWarning(projectTitle: string): string {
  return `This skips project ${projectTitle}'s landing check.`;
}

export const MAIN_CHECKOUT_LINK_ACTIONS = [
  'view-changes',
  'push',
  'open-in-new-session',
  'review-again',
  'ask-agent-combine',
  'ask-agent-rebase-push',
  'clean-up-checkout',
  'cancel',
] as const;
export type MainCheckoutLinkAction = (typeof MAIN_CHECKOUT_LINK_ACTIONS)[number];

export interface MainCheckoutResultLine {
  tone: 'ok' | 'refused' | 'waiting';
  /** The bold opening of `text` (text starts with it). */
  lead: string;
  /** The whole sentence, lead included. */
  text: string;
  link?: { action: MainCheckoutLinkAction; label: string };
}

/** Who is reading the line: the session it is written into. */
export interface MainCheckoutLineView {
  /** The session the line is written into. */
  sessionId?: string;
  /** move into another session: its title. */
  targetTitle?: string;
  /** false for a Shared session, which has no branch of its own to mention. Default true. */
  isolated?: boolean;
}

const NOTHING: Record<MainCheckoutActionKind, string> = {
  move: 'Nothing moved',
  commit: 'Nothing committed',
  push: 'Nothing pushed',
  rescue: 'Nothing saved',
  discard: 'Nothing discarded',
  set_identity: 'Nothing set',
};

/** ACTION_FAILED: what git could not do. */
const GIT_VERB: Record<MainCheckoutActionKind, string> = {
  move: 'move',
  commit: 'commit',
  push: 'push',
  rescue: 'save',
  discard: 'discard',
  set_identity: 'set the name and email',
};

const CANT: Record<MainCheckoutActionKind, string> = {
  move: "Can't move right now",
  commit: "Can't commit right now",
  push: "Can't push right now",
  rescue: "Can't save right now",
  discard: "Can't discard right now",
  set_identity: "Can't set the name and email right now",
};

/** GIT_IDENTITY_MISSING: the git write the action needed first. */
const IDENTITY_NEEDED_FOR: Record<MainCheckoutActionKind, string> = {
  move: 'save a rescue branch',
  commit: 'commit',
  push: 'commit',
  rescue: 'save a rescue branch',
  discard: 'save a rescue branch',
  set_identity: 'commit',
};

function line(
  tone: MainCheckoutResultLine['tone'],
  lead: string,
  rest: string,
  link?: MainCheckoutResultLine['link'],
): MainCheckoutResultLine {
  return link ? { tone, lead, text: lead + rest, link } : { tone, lead, text: lead + rest };
}

function blockedState(state: string | undefined): string {
  switch (state) {
    case 'unmerged':
      return 'has unresolved conflicts';
    case 'merge':
    case 'rebase':
    case 'revert':
      return `is in the middle of a ${state}`;
    case 'cherry-pick':
      return 'is in the middle of a cherry-pick';
    default:
      return 'is in the middle of an unfinished operation';
  }
}

function quoted(gitMessage: string | undefined): string {
  return gitMessage ? ` (“${gitMessage}”)` : '';
}

function remoteOf(upstream: string | undefined): string {
  return upstream?.split('/')[0] || 'origin';
}

/** The one line an action's outcome writes into the initiating session (board 03). */
export function mainCheckoutResultLine(
  r: MainCheckoutActionResult,
  view: MainCheckoutLineView = {},
): MainCheckoutResultLine {
  const branch = r.branch ?? 'HEAD';
  const upstream = r.upstream ?? `origin/${branch}`;
  const nothing = NOTHING[r.kind];
  const n = filesCount(r.fileCount ?? 0);
  const paths = r.paths ?? [];

  if (r.status === 'done') {
    switch (r.kind) {
      case 'move': {
        const into =
          view.targetTitle && r.targetSessionId && r.targetSessionId !== view.sessionId
            ? `into the worktree of “${view.targetTitle}”`
            : 'into this worktree';
        const after = r.remaining
          ? ` The main checkout still has ${uncommittedFiles(r.remaining, true)}.`
          : ' The main checkout is clean again.';
        return line('ok', `Moved ${n} ${into}.`, `${after} A copy of what it held is on ${r.rescueBranch}.`, {
          action: 'view-changes',
          label: 'View changes',
        });
      }
      case 'commit': {
        const tail = view.isolated === false ? '' : " This session's branch is unchanged.";
        return line(
          'ok',
          `Committed ${n} to ${branch}`,
          ` in the main checkout as ${shortSha(r.head)} “${r.subject ?? ''}”. Not pushed yet.${tail}`,
          { action: 'push', label: mainCheckoutPushLabel(upstream) },
        );
      }
      case 'push': {
        const remote = remoteOf(upstream);
        return r.remoteBefore
          ? line('ok', `Pushed ${branch} to ${remote}`, ` (${shortSha(r.remoteBefore)}..${shortSha(r.remoteAfter)}).`)
          : line('ok', `Pushed ${branch} to ${remote}`, ` as a new branch (${shortSha(r.remoteAfter)}).`);
      }
      case 'rescue':
        return line(
          'ok',
          `Saved ${n} to ${r.rescueBranch}`,
          ` and returned the main checkout to ${shortSha(r.head)}. Ignored files were left alone.`,
          { action: 'open-in-new-session', label: 'Open in a new session' },
        );
      case 'discard': {
        const after = r.remaining
          ? ` The main checkout still has ${uncommittedFiles(r.remaining, true)}.`
          : ' The main checkout is clean again.';
        return line('ok', `Discarded ${n} from the main checkout.`, `${after} A copy of what it held is on ${r.rescueBranch}.`);
      }
      case 'set_identity':
        return line(
          'ok',
          `Saved the git name and email for ${r.root}`,
          ` on ${r.runnerName ?? 'the runner'} to that repository's .git/config only.`,
        );
    }
  }

  const reviewAgain = { action: 'review-again', label: 'Review again' } as const;
  switch (r.code) {
    case 'FINGERPRINT_STALE':
      return line(
        'refused',
        `${nothing}:`,
        ` the main checkout changed since you looked${paths.length ? ` (${namePaths(paths)})` : ''}.`,
        reviewAgain,
      );
    case 'HEAD_MOVED':
      return line('refused', `${nothing}:`, ` ${branch} moved to ${shortSha(r.head)} since you looked.`, reviewAgain);
    case 'MOVE_CONFLICT': {
      const one = paths.length === 1;
      return line(
        'refused',
        `${nothing}:`,
        ` ${namePaths(paths)} ${one ? 'is' : 'are'} also changed in this worktree, in the same lines. ` +
          `Commit ${one ? 'it' : 'them'} to ${branch} or save ${one ? 'it' : 'them'} to a rescue branch instead, ` +
          'or ask the agent to combine them.',
        { action: 'ask-agent-combine', label: 'ask the agent to combine them' },
      );
    }
    case 'MOVE_SOURCE_CHANGED':
      return line(
        'refused',
        `Copied ${n} into this worktree but left them in the main checkout:`,
        ` ${namePaths(paths)} changed while they were moving. A copy of what it held is on ${r.rescueBranch}.`,
        { action: 'review-again', label: MAIN_CHECKOUT_COPY.reviewMainCheckout },
      );
    case 'TARGET_BUSY':
      return line('refused', `${nothing}:`, ' that session is working on a turn. Move the files when it ends.');
    case 'CHECKOUT_BLOCKED':
      return line('refused', `${CANT[r.kind]}:`, ` the main checkout ${blockedState(r.state)}.`, {
        action: 'clean-up-checkout',
        label: MAIN_CHECKOUT_COPY.cleanUpCheckout,
      });
    case 'DETACHED':
      return line('refused', `${CANT[r.kind]}:`, " the main checkout isn't on a branch (detached HEAD).");
    case 'NO_HEAD':
      return line('refused', `${CANT[r.kind]}:`, ' the main checkout has no commits yet.');
    case 'NOTHING_TO_PUSH':
      return line('refused', 'Nothing to push:', ` ${branch} is already on ${upstream}.`);
    case 'NO_REMOTE':
      return line('refused', `${nothing}:`, ` ${branch} has no upstream and the main checkout has no remote named origin.`);
    case 'PUSH_REJECTED': {
      const has = r.behind ? `has ${commitsCount(r.behind)}` : 'has commits';
      return line(
        'refused',
        'Push rejected:',
        ` ${upstream} ${has} the main checkout doesn't. Nothing was changed, and Orbit never force-pushes.`,
        { action: 'ask-agent-rebase-push', label: 'Ask the agent to rebase and push' },
      );
    }
    case 'PUSH_AUTH_FAILED':
      return line(
        'refused',
        'Push failed:',
        ` the runner's git couldn't authenticate to ${remoteOf(upstream)}${quoted(r.gitMessage)}. Your commit is still in the main checkout.`,
      );
    case 'PUSH_FAILED':
      return line(
        'refused',
        'Push failed:',
        ` git couldn't push to ${remoteOf(upstream)}${quoted(r.gitMessage)}. Your commit is still in the main checkout.`,
      );
    case 'RESCUE_FAILED':
      return line(
        'refused',
        `${nothing}:`,
        ` Orbit couldn't save the main checkout to a rescue branch first${quoted(r.gitMessage)}. The main checkout was left as it was.`,
      );
    case 'ACTION_FAILED':
      // A Discard that failed part way: some files may be back at HEAD, every one is on its rescue branch.
      if (r.rescueBranch) {
        return line(
          'refused',
          `${nothing}:`,
          ` git couldn't ${GIT_VERB[r.kind]}${quoted(r.gitMessage)}. A copy of what the main checkout held is on ${r.rescueBranch}.`,
          reviewAgain,
        );
      }
      return line(
        'refused',
        `${nothing}:`,
        ` git couldn't ${GIT_VERB[r.kind]}${quoted(r.gitMessage)}. The main checkout was left as it was.`,
      );
    case 'GIT_IDENTITY_MISSING':
      return line(
        'refused',
        `${nothing}:`,
        ` git on ${r.runnerName ?? 'the runner'} has no name or email for ${r.root}, so Orbit couldn't ` +
          `${IDENTITY_NEEDED_FOR[r.kind]}. Nothing was changed. Add a name and email to continue.`,
      );
    case 'ACTION_IN_FLIGHT':
      return line(
        'refused',
        `${nothing}:`,
        ' another action on this main checkout is still running. Try again when it finishes.',
      );
    case 'CHECKOUT_NOT_REPORTED':
      return line(
        'refused',
        `${nothing}:`,
        ` ${r.runnerName ?? 'the runner'} hasn't reported this main checkout yet. Try again in a minute.`,
      );
    case 'RUNNER_OFFLINE':
      return line(
        'waiting',
        'Waiting for the runner',
        ` — ${r.runnerName ?? 'the runner'} hasn't checked in for ${r.minutes ?? 0} min. ` +
          "Nothing has been changed; this runs when it's back, or you can cancel.",
        { action: 'cancel', label: 'Cancel' },
      );
    case 'TIMEOUT':
      return line(
        'refused',
        'Timed out:',
        ` ${r.runnerName ?? 'the runner'} didn't answer within ${r.minutes ?? 0} min, so Orbit stopped waiting. ` +
          'If it ran the action anyway, its result will appear here.',
      );
    case 'CANCELLED':
      return line('refused', 'Cancelled:', ' nothing was changed.');
    default:
      return line('refused', `${nothing}.`, '');
  }
}

// The form under a GIT_IDENTITY_MISSING line: git's name and email for that repository, asked for, never guessed.

export const MAIN_CHECKOUT_IDENTITY_COPY = {
  name: 'Name',
  email: 'Email',
  submit: 'Save and try again',
  saving: 'Saving…',
} as const;

/** Under the fields: what is written, and where. */
export function mainCheckoutIdentityNote(root: string): string {
  return `Saved as user.name and user.email in ${root}/.git/config only, not your global git config.`;
}

/** Why a value can't be git's user.name / user.email, or null when it can: non-blank, one line. The runner checks the
 *  same and refuses with ACTION_FAILED. */
export function mainCheckoutIdentityFieldError(field: 'name' | 'email', value: string): string | null {
  if (!value.trim()) return field === 'name' ? 'Enter a name.' : 'Enter an email.';
  if (/[\r\n\0]/.test(value)) return field === 'name' ? 'The name must be one line.' : 'The email must be one line.';
  return null;
}

/** Whether a GIT_IDENTITY_MISSING line still asks for the identity: not once a later set_identity on the same checkout
 *  is done. */
export function mainCheckoutIdentityAnswered(
  refusal: Pick<MainCheckoutActionResult, 'root'>,
  laterResults: readonly MainCheckoutActionResult[],
): boolean {
  return laterResults.some((r) => r.kind === 'set_identity' && r.status === 'done' && r.root === refusal.root);
}

// Board 01 B, after the fact: a card whose changes were moved, saved or are gone keeps its text and loses its actions.

/** The muted line a handled card shows in place of its actions. */
export const MAIN_CHECKOUT_CARD_HANDLED_COPY = {
  result: 'Handled — see the result below',
  gone: 'These changes are no longer in the main checkout',
} as const;
export type MainCheckoutCardHandled = keyof typeof MAIN_CHECKOUT_CARD_HANDLED_COPY;

/** The main checkout as a client knows it now: a snapshot (`files`) or the heartbeat's repo (`paths`). */
export interface MainCheckoutCurrent {
  root: string;
  fileCount?: number;
  truncated?: boolean;
  /** Snapshot: every changed file, up to the limit. */
  files?: ReadonlyArray<{ path: string }>;
  /** Heartbeat: tracked paths only, capped by the runner, so it settles nothing unless it holds fileCount of them. */
  paths?: readonly string[];
}

/** How old a card must be before the heartbeat's checkout can speak for it. The heartbeat carries no time of its own, and
 *  right after the card it still reports the checkout from before the turn (the runner rescans every 60 s and beats every
 *  30 s): read then, a clean checkout would retire every new card. */
export const MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS = 120;

/**
 * Whether a main-checkout-changed card is done with, and why: 'result' when a Move, Discard or Save to a rescue branch
 * written after it in the same session succeeded for all its files, 'gone' when the current checkout provably holds
 * none of its paths, null when it is still live. A refusal, a partial move or a move of fewer files than the card
 * lists keeps it live, and so does a checkout Orbit can't see whole. `cardAgeSeconds` is how long ago the card was
 * written: under MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS, or unknown, `current` is not read.
 */
export function mainCheckoutCardHandled(
  notice: Pick<MainCheckoutChangedNotice, 'root' | 'files'>,
  laterResults: readonly MainCheckoutActionResult[],
  current?: MainCheckoutCurrent | null,
  cardAgeSeconds?: number | null,
): MainCheckoutCardHandled | null {
  const took = laterResults.some(
    (r) =>
      r.root === notice.root &&
      r.status === 'done' &&
      (r.kind === 'rescue' || ((r.kind === 'move' || r.kind === 'discard') && (r.fileCount ?? 0) >= notice.files.length)),
  );
  if (took) return 'result';
  if (cardAgeSeconds == null || !(cardAgeSeconds >= MAIN_CHECKOUT_CARD_HEALTH_LAG_SECONDS)) return null;
  if (!current || current.root !== notice.root || typeof current.fileCount !== 'number') return null;
  if (current.fileCount === 0) return 'gone';
  const listed = current.files ? current.files.map((f) => f.path) : current.paths;
  if (!listed || current.truncated || listed.length < current.fileCount) return null;
  const now = new Set(listed);
  return notice.files.some((f) => now.has(f.path)) ? null : 'gone';
}

// Board 04: switching worktree isolation.

export const WORKTREE_ISOLATION_DIALOG_COPY = {
  turnOnTitle: 'Turn on worktree isolation?',
  turnOffTitle: 'Turn off worktree isolation?',
  unchanged: 'Nothing in the checkout is changed. Sessions already running keep working in the main checkout until they end.',
  unseen: "Orbit can't see this checkout right now.",
  reviewFiles: 'Review files',
  cancel: 'Cancel',
  turnOn: 'Turn on',
  turnOff: 'Turn off',
  cleanUpCheckout: 'Clean up checkout',
} as const;

export function worktreeIsolationDirtyBody(root: string, fileCount: number, branch: string, head: string): string {
  return (
    `The main checkout ${root} has ${uncommittedFiles(fileCount)}. ` +
    `New sessions start from the last commit on ${branch} (${shortSha(head)}), so they won't see those files.`
  );
}

export function worktreeIsolationStuckBody(root: string, state: string): string {
  const what = state === 'unmerged' ? 'has unresolved conflicts' : `is stuck in a ${state}`;
  return `The main checkout ${root} ${what} — new sessions can be created, but merges stay blocked until it's cleaned up.`;
}

export function worktreeIsolationOffBody(root: string, unmergedSessions: number): string {
  const keep =
    unmergedSessions === 1
      ? 'The 1 session with an unmerged worktree keeps it — merge or discard it from the session as before.'
      : `The ${unmergedSessions} sessions with unmerged worktrees keep them — merge or discard them from each session as before.`;
  return `New sessions will work directly in ${root}. ${keep}`;
}
