import type { QueuedMergeSkip } from '@orbit/shared';

/**
 * What whoever asked for a merge that waited for a held branch is told (docs/landing-hold-design.md §6 E, F): an agent in
 * a turn of its own session, keyed `merge-queue:v1:<session merged>:<operation>`, a person in a notification. Product
 * copy: English.
 */
export const MERGE_QUEUE_TURN_KEY_PREFIX = 'merge-queue:v1:';

export const mergeQueueTurnId = (sessionId: string, event: string): string => `${MERGE_QUEUE_TURN_KEY_PREFIX}${sessionId}:${event}`;

export interface QueuedMergeOutcome {
  status: 'merged' | 'conflict' | 'pull_request' | 'error';
  sourceSha: string | null;
  targetSha: string | null;
  error: string | null;
}

const named = (title: string | null) => (title ? `“${title}”` : 'Your session');

export function queuedMergeResult(input: {
  title: string | null; branch: string; outcome: QueuedMergeOutcome; agent: boolean;
}): { title: string; message: string } {
  const { branch, outcome: { status, sourceSha, targetSha, error } } = input;
  const commit = sourceSha ? ` with commit ${sourceSha.slice(0, 7)}` : '';
  const what = input.agent ? `Your queued merge of ${named(input.title)}` : named(input.title);
  if (status === 'merged') {
    return {
      title: `Merged into ${branch}`,
      message: `${what} is in ${branch} now${commit}.${input.agent
        ? `${targetSha ? ` ${branch} is at ${targetSha.slice(0, 7)}.` : ''} The receipt is in merge_receipts.` : ''}`,
    };
  }
  if (status === 'pull_request') {
    return { title: 'Merge opened a pull request', message: `${what} goes into ${branch} through a pull request, which Orbit follows.` };
  }
  if (status === 'conflict') {
    return {
      title: `Merge conflict with ${branch}`,
      message: `${what} conflicts with ${branch}, so nothing was merged.${input.agent
        ? ` Rebase your branch onto ${branch}, resolve the conflict, test and commit, then call session_merge again.` : ''}`,
    };
  }
  return {
    title: `Not merged into ${branch}`,
    message: `${what} was not merged into ${branch}.${error ? ` ${error}` : ''}`,
  };
}

const PASSED_OVER: Record<QueuedMergeSkip | 'NOT_MERGED', string> = {
  RUNNER_OFFLINE: 'its machine is offline',
  NOT_CLAIMED: 'no machine took it up within 90 seconds',
  TURN_RUNNING: 'the session was working, and its machine cannot merge beside that',
  BUSY: 'another merge or commit of the session was running',
  /** A pull request on its turn. */
  NOT_MERGED: 'GitHub did not merge its pull request within 90 seconds',
};

export function queuedMergeSkipped(input: {
  title: string | null; branch: string; reason: keyof typeof PASSED_OVER; agent: boolean;
}): { title: string; message: string } {
  return {
    title: `Merge into ${input.branch} is still waiting`,
    message: `${input.agent ? `Your queued merge of ${named(input.title)}` : named(input.title)} was passed over because `
      + `${PASSED_OVER[input.reason]}. It keeps its place and Orbit tries it again.${input.agent ? ' There is nothing to do.' : ''}`,
  };
}
