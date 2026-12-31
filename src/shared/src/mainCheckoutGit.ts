import type { BranchCommit, RunnerRepoHealth } from './dto';
import type { LandingHoldSubject } from './landing-hold';
import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';

/** A client passes the translator it loaded; left out, the words are English (what the server stores). */
type TranslateFn = ReturnType<typeof createTranslator>['t'];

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
  /** push only: push although the branch is held (BRANCH_HELD). The account's owner, or a team's ADMIN or OWNER, signed in;
   *  a new requestId, since the refused one answers with its refusal. */
  overrideHold?: boolean;
}

/** Control plane → runner: the request, with the deadline after which the runner must not start it. */
export interface MainCheckoutActionCommand extends MainCheckoutActionRequest {
  /** move: the target session's worktree branch, so the runner needs no lookup. push: the branch it goes to on the remote,
   *  as the last heartbeat had it. */
  targetBranch?: string;
  /** push: the branches it may not go to, because a landing holds them. The runner refuses with BRANCH_HELD when the
   *  checkout's upstream turns out to be one of them. */
  heldBranches?: string[];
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
  'BRANCH_HELD',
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
  /** BRANCH_HELD: the landing that holds the branch, and the end time once it has one. The control plane fills them in. */
  heldFor?: LandingHoldSubject;
  heldUntil?: string;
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

export function filesCount(n: number, t: TranslateFn = englishT): string {
  return t('projects.checkoutFiles', { count: n });
}

export function shortSha(sha: string | undefined): string {
  return (sha ?? '').slice(0, 7);
}

/** "a", "a and b", "a, b and c", "a, b, c and 4 more". */
export function namePaths(paths: readonly string[], t: TranslateFn = englishT): string {
  if (paths.length <= 1) return paths[0] ?? '';
  const join = (some: readonly string[]) => some.join(t('projects.checkoutPathsSeparator'));
  if (paths.length <= 3) return t('projects.checkoutPathsAnd', { paths: join(paths.slice(0, -1)), last: paths[paths.length - 1] });
  return t('projects.checkoutPathsMore', { paths: join(paths.slice(0, 3)), count: String(paths.length - 3) });
}

export function mainCheckoutCopy(t: TranslateFn = englishT) {
  return {
    label: t('projects.checkoutLabel'),
    moveToThisWorktree: t('projects.checkoutMoveToThisWorktree'),
    moveToAWorktree: t('projects.checkoutMoveToAWorktree'),
    saveAndClean: t('projects.checkoutSaveAndClean'),
    saveAndCleanHint: t('projects.checkoutSaveAndCleanHint'),
    askAgent: t('projects.checkoutAskAgent'),
    askAgentHint: t('projects.checkoutAskAgentHint'),
    leaveAsIs: t('projects.checkoutLeaveAsIs'),
    review: t('projects.checkoutReview'),
    reviewAndCommitShort: t('projects.checkoutReviewAndCommitShort'),
    reviewMainCheckout: t('projects.checkoutReviewMainCheckout'),
    notShown: t('projects.checkoutNotShown'),
    targetOpenedFrom: t('projects.checkoutTargetOpenedFrom'),
    targetBusy: t('projects.checkoutTargetBusy'),
    cleanUpCheckout: t('projects.checkoutCleanUp'),
    discard: t('projects.checkoutDiscard'),
    chooseFilesFirst: t('projects.checkoutChooseFilesFirst'),
    moreActions: t('projects.checkoutMoreActions'),
  };
}
export const MAIN_CHECKOUT_COPY = mainCheckoutCopy();

export function mainCheckoutCardTitle(fileCount: number, truncated: boolean, t: TranslateFn = englishT): string {
  return t(truncated ? 'projects.checkoutCardTitleAtLeast' : 'projects.checkoutCardTitle', { count: fileCount });
}

/** The card draws the same message through `segments`, its root (0) and branch (1) as code. */
export function mainCheckoutCardSubtitle(root: string, branch?: string, t: TranslateFn = englishT): string {
  return branch ? t('projects.checkoutCardWhere', { root, branch }) : t('projects.checkoutCardWhereNoBranch', { root });
}

export function mainCheckoutMoreFiles(hidden: number, t: TranslateFn = englishT): string {
  return t('projects.checkoutMoreFiles', { count: String(hidden) });
}

export function mainCheckoutTruncatedNote(limit = MAIN_CHECKOUT_FILE_LIMIT, t: TranslateFn = englishT): string {
  return t('projects.checkoutTruncated', { limit: String(limit) });
}

export function mainCheckoutReviewAndCommit(branch: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutReviewAndCommit', { branch });
}

/** The card draws the same message through `segments`, its branch (0) as code. */
export function mainCheckoutMoveHint(sessionBranch: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutMoveHint', { branch: sessionBranch });
}

export function mainCheckoutChooseFiles(chosen: number, total: number, t: TranslateFn = englishT): string {
  return t('projects.checkoutChooseFiles', { chosen: String(chosen), total: String(total) });
}

export function mainCheckoutCommitButton(chosen: number, branch: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutCommitFiles', { count: chosen, branch });
}

/** A commit's message: the drawer has no box to type one in, so it is named after the chosen files. "Update a.ts", "Add a.ts and b.ts", "Update a.ts, b.ts, c.ts and
 *  2 more files". Base names only; the verb is Add or Remove when every file was added or deleted. English in every UI
 *  language: it is written into the repository. */
export function mainCheckoutDefaultCommitMessage(files: ReadonlyArray<Pick<MainCheckoutFile, 'path' | 'status'>>): string {
  const all = (status: MainCheckoutFileStatus) => files.length > 0 && files.every((f) => f.status === status);
  const verb = all('A') ? 'Add' : all('D') ? 'Remove' : 'Update';
  const names = files.map((f) => f.path.slice(f.path.lastIndexOf('/') + 1));
  if (names.length <= 3) return `${verb} ${namePaths(names)}`;
  const more = names.length - 3;
  return `${verb} ${names.slice(0, 3).join(', ')} and ${more} more ${more === 1 ? 'file' : 'files'}`;
}

export function mainCheckoutDiscardButton(chosen: number, t: TranslateFn = englishT): string {
  return t('projects.checkoutDiscardFiles', { count: chosen });
}

/** The drawer's ⋯ menu: Move acts on the chosen files, so it says how many. */
export function mainCheckoutMoveFiles(chosen: number, t: TranslateFn = englishT): string {
  return chosen > 0 ? t('projects.checkoutMoveFiles', { count: chosen }) : t('projects.checkoutMoveToAWorktree');
}

/** The drawer's ⋯ menu: Save acts on every uncommitted file, chosen or not, so it says "all" and the total. A count the
 *  runner stopped at is a lower bound, so it is left out. */
export function mainCheckoutSaveAllAndClean(total: number, truncated: boolean, t: TranslateFn = englishT): string {
  if (truncated || total < 1) return t('projects.checkoutSaveAndClean');
  return t('projects.checkoutSaveAllAndClean', { count: total });
}

export function mainCheckoutDiscardTitle(chosen: number, t: TranslateFn = englishT): string {
  return t('projects.checkoutDiscardTitle', { count: chosen });
}

/** The discard confirmation's body: what happens, and where the copy goes. */
export function mainCheckoutDiscardBody(chosen: number, branch: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutDiscardBody', { count: chosen, branch });
}

export function mainCheckoutUncommitted(n: number, t: TranslateFn = englishT): string {
  return t('projects.checkoutUncommitted', { count: String(n) });
}

/** The bar's status text: "3 uncommitted files", "Clean · 1 commit not pushed", or both. */
export function mainCheckoutBarStatus(fileCount: number, ahead: number, t: TranslateFn = englishT): string {
  const parts: string[] = [];
  parts.push(fileCount > 0 ? t('projects.checkoutUncommittedFiles', { count: fileCount }) : t('projects.checkoutClean'));
  if (ahead > 0) parts.push(t('projects.checkoutNotPushed', { count: ahead }));
  return parts.join(' · ');
}

export function mainCheckoutPushLabel(upstream: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutPushTo', { upstream });
}

/** Before Commit and Push when the branch is a project's integration line or landing target. */
export function mainCheckoutManagedBranchWarning(projectTitle: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutManagedBranchWarning', { project: projectTitle });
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
  /** The reader's IANA time zone, for a clock time. Without one it is written in UTC and says so. */
  timeZone?: string;
}

const NOTHING = {
  move: 'projects.checkoutNothingMoved',
  commit: 'projects.checkoutNothingCommitted',
  push: 'projects.checkoutNothingPushed',
  rescue: 'projects.checkoutNothingSaved',
  discard: 'projects.checkoutNothingDiscarded',
  set_identity: 'projects.checkoutNothingSet',
} as const satisfies Record<MainCheckoutActionKind, string>;

/** ACTION_FAILED: what git could not do. */
const GIT_VERB = {
  move: 'projects.checkoutGitMove',
  commit: 'projects.checkoutGitCommit',
  push: 'projects.checkoutGitPush',
  rescue: 'projects.checkoutGitSave',
  discard: 'projects.checkoutGitDiscard',
  set_identity: 'projects.checkoutGitSet',
} as const satisfies Record<MainCheckoutActionKind, string>;

const CANT = {
  move: 'projects.checkoutCantMove',
  commit: 'projects.checkoutCantCommit',
  push: 'projects.checkoutCantPush',
  rescue: 'projects.checkoutCantSave',
  discard: 'projects.checkoutCantDiscard',
  set_identity: 'projects.checkoutCantSet',
} as const satisfies Record<MainCheckoutActionKind, string>;

/** GIT_IDENTITY_MISSING: the git write the action needed first. */
const IDENTITY_NEEDED_FOR = {
  move: 'projects.checkoutGitSaveRescue',
  commit: 'projects.checkoutGitCommit',
  push: 'projects.checkoutGitCommit',
  rescue: 'projects.checkoutGitSaveRescue',
  discard: 'projects.checkoutGitSaveRescue',
  set_identity: 'projects.checkoutGitCommit',
} as const satisfies Record<MainCheckoutActionKind, string>;

function line(
  tone: MainCheckoutResultLine['tone'],
  lead: string,
  rest: string,
  link?: MainCheckoutResultLine['link'],
): MainCheckoutResultLine {
  return link ? { tone, lead, text: lead + rest, link } : { tone, lead, text: lead + rest };
}

/** CHECKOUT_BLOCKED: the state in the way, as its sentence's catalog key. */
function blockedState(state: string | undefined) {
  switch (state) {
    case 'unmerged':
      return 'projects.checkoutBlockedUnmerged';
    case 'merge':
      return 'projects.checkoutBlockedMerge';
    case 'rebase':
      return 'projects.checkoutBlockedRebase';
    case 'revert':
      return 'projects.checkoutBlockedRevert';
    case 'cherry-pick':
      return 'projects.checkoutBlockedCherryPick';
    default:
      return 'projects.checkoutBlockedUnfinished';
  }
}

/** BRANCH_HELD: "16:36" on the reader's clock, or "14:36 UTC". */
function clockTime(iso: string, timeZone: string | undefined): string {
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: timeZone ?? 'UTC' }).format(new Date(iso));
  return timeZone ? time : `${time} UTC`;
}

function remoteOf(upstream: string | undefined): string {
  return upstream?.split('/')[0] || 'origin';
}

/** The one line an action's outcome writes into the initiating session (board 03). Its lead and its rest are messages of
 *  their own; a rest carries the space (or none) its language puts after the lead. */
export function mainCheckoutResultLine(
  r: MainCheckoutActionResult,
  view: MainCheckoutLineView = {},
  t: TranslateFn = englishT,
): MainCheckoutResultLine {
  const branch = r.branch ?? 'HEAD';
  const upstream = r.upstream ?? `origin/${branch}`;
  const nothing = t('projects.checkoutLead', { outcome: t(NOTHING[r.kind]) });
  const cant = t('projects.checkoutLead', { outcome: t(CANT[r.kind]) });
  const count = r.fileCount ?? 0;
  const paths = r.paths ?? [];
  const named = namePaths(paths, t);
  const rescueBranch = String(r.rescueBranch);
  const runner = r.runnerName ?? t('projects.checkoutTheRunner');
  const reason = r.gitMessage ? t('projects.checkoutGitReason', { message: r.gitMessage }) : '';
  const after = () =>
    r.remaining
      ? t('projects.checkoutAfterRemaining', { count: r.remaining, branch: rescueBranch })
      : t('projects.checkoutAfterClean', { branch: rescueBranch });

  if (r.status === 'done') {
    switch (r.kind) {
      case 'move':
        return line(
          'ok',
          view.targetTitle && r.targetSessionId && r.targetSessionId !== view.sessionId
            ? t('projects.checkoutMovedInto', { count, session: view.targetTitle })
            : t('projects.checkoutMovedHere', { count }),
          after(),
          { action: 'view-changes', label: t('projects.checkoutViewChanges') },
        );
      case 'commit':
        return line(
          'ok',
          t('projects.checkoutCommitted', { count, branch }),
          t(view.isolated === false ? 'projects.checkoutCommittedRestShared' : 'projects.checkoutCommittedRest', {
            sha: shortSha(r.head),
            subject: r.subject ?? '',
          }),
          { action: 'push', label: mainCheckoutPushLabel(upstream, t) },
        );
      case 'push':
        return line(
          'ok',
          t('projects.checkoutPushed', { branch, remote: remoteOf(upstream) }),
          r.remoteBefore
            ? t('projects.checkoutPushedRange', { range: `${shortSha(r.remoteBefore)}..${shortSha(r.remoteAfter)}` })
            : t('projects.checkoutPushedNewBranch', { sha: shortSha(r.remoteAfter) }),
        );
      case 'rescue':
        return line(
          'ok',
          t('projects.checkoutSaved', { count, branch: rescueBranch }),
          t('projects.checkoutSavedRest', { sha: shortSha(r.head) }),
          { action: 'open-in-new-session', label: t('projects.checkoutOpenInNewSession') },
        );
      case 'discard':
        return line('ok', t('projects.checkoutDiscarded', { count }), after());
      case 'set_identity':
        return line(
          'ok',
          t('projects.checkoutIdentitySaved', { root: r.root }),
          t('projects.checkoutIdentitySavedRest', { runner }),
        );
    }
  }

  const reviewAgain = { action: 'review-again', label: t('projects.checkoutReviewAgain') } as const;
  switch (r.code) {
    case 'FINGERPRINT_STALE':
      return line(
        'refused',
        nothing,
        paths.length ? t('projects.checkoutStalePaths', { paths: named }) : t('projects.checkoutStale'),
        reviewAgain,
      );
    case 'HEAD_MOVED':
      return line('refused', nothing, t('projects.checkoutHeadMoved', { branch, sha: shortSha(r.head) }), reviewAgain);
    case 'MOVE_CONFLICT':
      return line('refused', nothing, t('projects.checkoutMoveConflict', { paths: named, count: paths.length, branch }), {
        action: 'ask-agent-combine',
        label: t('projects.checkoutAskCombine'),
      });
    case 'MOVE_SOURCE_CHANGED':
      return line(
        'refused',
        t('projects.checkoutCopiedNotCleared', { count }),
        t('projects.checkoutChangedWhileMoving', { paths: named, branch: rescueBranch }),
        { action: 'review-again', label: t('projects.checkoutReviewMainCheckout') },
      );
    case 'TARGET_BUSY':
      return line('refused', nothing, t('projects.checkoutTargetWorking'));
    case 'CHECKOUT_BLOCKED':
      return line('refused', cant, t(blockedState(r.state)), {
        action: 'clean-up-checkout',
        label: t('projects.checkoutCleanUp'),
      });
    case 'DETACHED':
      return line('refused', cant, t('projects.checkoutDetached'));
    case 'NO_HEAD':
      return line('refused', cant, t('projects.checkoutNoHead'));
    case 'NOTHING_TO_PUSH':
      return line('refused', t('projects.checkoutNothingToPush'), t('projects.checkoutAlreadyOn', { branch, upstream }));
    case 'NO_REMOTE':
      return line('refused', nothing, t('projects.checkoutNoRemote', { branch }));
    case 'PUSH_REJECTED':
      return line(
        'refused',
        t('projects.checkoutPushRejected'),
        r.behind
          ? t('projects.checkoutPushRejectedBehind', { upstream, count: r.behind })
          : t('projects.checkoutPushRejectedCommits', { upstream }),
        { action: 'ask-agent-rebase-push', label: t('projects.checkoutAskRebasePush') },
      );
    case 'PUSH_AUTH_FAILED':
      return line(
        'refused',
        t('projects.checkoutPushFailed'),
        t('projects.checkoutPushAuthFailed', { remote: remoteOf(upstream), reason }),
      );
    case 'PUSH_FAILED':
      return line(
        'refused',
        t('projects.checkoutPushFailed'),
        t('projects.checkoutPushCouldnt', { remote: remoteOf(upstream), reason }),
      );
    case 'BRANCH_HELD': {
      const held = upstream.slice(upstream.indexOf('/') + 1);
      const work = r.heldFor?.private ? t('projects.checkoutHeldPrivate')
        : r.heldFor?.title ? t('projects.checkoutHeldWork', { title: r.heldFor.title }) : t('projects.checkoutHeldAnother');
      return line('refused', nothing, r.heldUntil
        ? t('projects.checkoutBranchHeldUntil', { branch: held, work, time: clockTime(r.heldUntil, view.timeZone) })
        : t('projects.checkoutBranchHeld', { branch: held, work }));
    }
    case 'RESCUE_FAILED':
      return line('refused', nothing, t('projects.checkoutRescueFailed', { reason }));
    case 'ACTION_FAILED': {
      const action = t(GIT_VERB[r.kind]);
      // A Discard that failed part way: some files may be back at HEAD, every one is on its rescue branch.
      if (r.rescueBranch) {
        return line('refused', nothing, t('projects.checkoutGitCouldntCopy', { action, reason, branch: r.rescueBranch }), reviewAgain);
      }
      return line('refused', nothing, t('projects.checkoutGitCouldnt', { action, reason }));
    }
    case 'GIT_IDENTITY_MISSING':
      return line(
        'refused',
        nothing,
        t('projects.checkoutIdentityMissing', { runner, root: r.root, action: t(IDENTITY_NEEDED_FOR[r.kind]) }),
      );
    case 'ACTION_IN_FLIGHT':
      return line('refused', nothing, t('projects.checkoutInFlight'));
    case 'CHECKOUT_NOT_REPORTED':
      return line('refused', nothing, t('projects.checkoutNotReported', { runner }));
    case 'RUNNER_OFFLINE':
      return line(
        'waiting',
        t('projects.checkoutWaitingRunner'),
        t('projects.checkoutWaitingRunnerRest', { runner, minutes: String(r.minutes ?? 0) }),
        { action: 'cancel', label: t('common.cancel') },
      );
    case 'TIMEOUT':
      return line(
        'refused',
        t('projects.checkoutTimedOut'),
        t('projects.checkoutTimedOutRest', { runner, minutes: String(r.minutes ?? 0) }),
      );
    case 'CANCELLED':
      return line('refused', t('projects.checkoutCancelled'), t('projects.checkoutCancelledRest'));
    default:
      return line('refused', t('projects.checkoutLeadAlone', { outcome: t(NOTHING[r.kind]) }), '');
  }
}

// The form under a GIT_IDENTITY_MISSING line: git's name and email for that repository, asked for, never guessed.

export function mainCheckoutIdentityCopy(t: TranslateFn = englishT) {
  return {
    name: t('projects.checkoutIdentityName'),
    email: t('projects.checkoutIdentityEmail'),
    submit: t('projects.checkoutIdentitySubmit'),
    saving: t('projects.checkoutIdentitySaving'),
  };
}
export const MAIN_CHECKOUT_IDENTITY_COPY = mainCheckoutIdentityCopy();

/** Under the fields: what is written, and where. */
export function mainCheckoutIdentityNote(root: string, t: TranslateFn = englishT): string {
  return t('projects.checkoutIdentityNote', { root });
}

/** Why a value can't be git's user.name / user.email, or null when it can: non-blank, one line. The runner checks the
 *  same and refuses with ACTION_FAILED. */
export function mainCheckoutIdentityFieldError(field: 'name' | 'email', value: string, t: TranslateFn = englishT): string | null {
  if (!value.trim()) return t(field === 'name' ? 'projects.checkoutIdentityEnterName' : 'projects.checkoutIdentityEnterEmail');
  if (/[\r\n\0]/.test(value)) return t(field === 'name' ? 'projects.checkoutIdentityNameOneLine' : 'projects.checkoutIdentityEmailOneLine');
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
export function mainCheckoutCardHandledCopy(t: TranslateFn = englishT) {
  return {
    result: t('projects.checkoutHandledResult'),
    gone: t('projects.checkoutHandledGone'),
  };
}
export const MAIN_CHECKOUT_CARD_HANDLED_COPY = mainCheckoutCardHandledCopy();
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

export function worktreeIsolationDialogCopy(t: TranslateFn = englishT) {
  return {
    turnOnTitle: t('projects.worktreeIsolationOnTitle'),
    turnOffTitle: t('projects.worktreeIsolationOffTitle'),
    unchanged: t('projects.worktreeIsolationUnchanged'),
    unseen: t('projects.worktreeIsolationUnseen'),
    reviewFiles: t('projects.worktreeIsolationReviewFiles'),
    cancel: t('common.cancel'),
    turnOn: t('projects.worktreeIsolationTurnOn'),
    turnOff: t('projects.worktreeIsolationTurnOff'),
    cleanUpCheckout: t('projects.checkoutCleanUp'),
  };
}
export const WORKTREE_ISOLATION_DIALOG_COPY = worktreeIsolationDialogCopy();

export function worktreeIsolationDirtyBody(
  root: string,
  fileCount: number,
  branch: string,
  head: string,
  t: TranslateFn = englishT,
): string {
  return t('projects.worktreeIsolationDirty', { root, count: fileCount, branch, sha: shortSha(head) });
}

export function worktreeIsolationStuckBody(root: string, state: string, t: TranslateFn = englishT): string {
  return state === 'unmerged'
    ? t('projects.worktreeIsolationConflicts', { root })
    : t('projects.worktreeIsolationStuck', { root, operation: state });
}

export function worktreeIsolationOffBody(root: string, unmergedSessions: number, t: TranslateFn = englishT): string {
  return t('projects.worktreeIsolationOffBody', { root, count: unmergedSessions });
}
