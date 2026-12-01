/**
 * Owner request kind GIT_IDENTITY (project "Ask for a missing git identity instead of failing or inventing one"): an
 * unattended git write — a session commit or checkpoint, a merge, a landing — that a runner refused with
 * GIT_IDENTITY_MISSING is paused, not failed, and the account owner is asked once per repository and runner for the git
 * name and email to commit with. The answer is saved to that repository's own .git/config (the runner's set_identity
 * main-checkout action), and every write paused on that repository is then run again.
 *
 * These are the shapes the server answers with and the clients read: the `payload` a GIT_IDENTITY request carries
 * (GET /owner-requests), the body of POST /owner-requests/:id/git-identity, and the words of the card.
 */

export const GIT_IDENTITY_KIND = 'GIT_IDENTITY';

/** The code a runner reports a write with when git has no name or email for the repository. */
export const GIT_IDENTITY_MISSING_CODE = 'GIT_IDENTITY_MISSING';

/** Declared by a runner that reports GIT_IDENTITY_MISSING and does the main-checkout set_identity action. */
export const GIT_IDENTITY_CAPABILITY = 'git-identity/v1';

/** The main-checkout action kind that writes the answer to the repository's .git/config. */
export const GIT_IDENTITY_SET_ACTION = 'set_identity';

/** The longest name or email an answer may carry. */
export const MAX_GIT_IDENTITY_VALUE = 256;

/** What was paused: a session's commit (its Commit, a checkpoint or the commit at its end), a merge, or a landing. */
export type GitIdentityPausedKind = 'COMMIT' | 'MERGE' | 'LANDING';

/** What became of a paused write once the identity was saved. */
export interface GitIdentityResumed {
  at: string;
  /** QUEUED: it was asked for again through its own door. REFUSED: that door refused it, for `message`. */
  outcome: 'QUEUED' | 'REFUSED';
  message?: string;
}

/** One write waiting for the identity. */
export interface GitIdentityPausedWrite {
  kind: GitIdentityPausedKind;
  /** COMMIT and MERGE: the session whose write it is. LANDING: the task's work session. */
  sessionId: string | null;
  taskId: string | null;
  projectId: string | null;
  /** LANDING: the stopped LAND_TASK generation a retry reruns. */
  jobId?: string;
  /** MERGE: the branch it was merging into, and who asked for it. */
  mergeTarget?: string | null;
  requestedBy?: 'USER' | 'AGENT' | null;
  pausedAt: string;
  resumed?: GitIdentityResumed;
}

/** `owner_request.payload` of a GIT_IDENTITY, written by the server. */
export interface GitIdentityPayload {
  runnerId: string;
  /** The runner's name when it was asked, so the card still names it once the runner is renamed or gone. */
  runnerName: string;
  /** The repository git has no identity for: the directory whose .git/config the answer is saved to. */
  root: string;
  /** A workspace of that repository on that runner: the main-checkout relay addresses one. */
  workspaceId: string;
  /** Every write paused on this repository while the request waited, oldest first. */
  paused: GitIdentityPausedWrite[];
}

/** The body of POST /owner-requests/:id/git-identity. */
export interface GitIdentityAnswer {
  name: string;
  email: string;
}

/** The card's title, which the server writes. */
export function gitIdentityTitle(runnerName: string, root: string): string {
  return `Git on ${runnerName} needs a name and email for ${repositoryName(root)}`;
}

/** The card's text, which the server writes: what is missing, where, what Orbit will write, and that nothing changed yet. */
export function gitIdentityWhy(runnerName: string, root: string): string {
  return `Git on ${runnerName} has no name or email for ${root}, so Orbit paused a write there instead of committing `
    + 'under an invented identity. Orbit will save your answer to that repository\'s .git/config only (user.name and '
    + 'user.email), never your global git config, and then run the paused work again. Nothing was committed yet.';
}

/** A repository's last path segment: `/root/ClickHouse-on-Ceph` is `ClickHouse-on-Ceph`. */
export function repositoryName(root: string): string {
  return root.split('/').filter(Boolean).at(-1) ?? root;
}

/**
 * Why a name or email cannot be saved, in plain English, or null when it can: blank, more than one line, or too long.
 * The runner refuses the same values (validGitIdentityValue); the server refuses them first, so nothing is sent.
 */
export function gitIdentityValueError(what: 'name' | 'email', value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return `The git ${what} is blank. Enter one.`;
  if (/[\r\n\0]/.test(value)) return `The git ${what} must be one line.`;
  if (value.trim().length > MAX_GIT_IDENTITY_VALUE) return `The git ${what} is longer than ${MAX_GIT_IDENTITY_VALUE} characters.`;
  return null;
}

/** The card's words; every client that draws a GIT_IDENTITY card says these. */
export const GIT_IDENTITY_COPY = {
  tag: 'GIT',
  primary: 'Save and continue',
  nameLabel: 'Name',
  emailLabel: 'Email',
  /** Under the form: where the answer goes. */
  where: (runnerName: string, root: string) => `Saved to ${root}/.git/config on ${runnerName}. Your global git config is not changed.`,
  /** One line per paused write. */
  pausedCount: (n: number) => `${n} paused write${n === 1 ? '' : 's'} will run again.`,
  /** The summary once answered. */
  saved: (name: string, email: string) => `Saved ${name} <${email}>; the paused work is running again.`,
} as const;
