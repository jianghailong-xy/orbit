import type { Prisma } from '@prisma/client';

import { sessionReportedWork } from '../projects/landing-source-branch';

/** One fact saying this task has commits of its own. */
export interface TaskCommitEvidence {
  /** A merge receipt that MOVED a target with this task's work, or a work session whose finalize
   *  reported changes on its branch (`changed_files`, the column `landing-source-branch.ts` reads
   *  for exactly this question). */
  kind: 'MERGE_MOVED_A_TARGET' | 'SESSION_REPORTED_WORK';
  /** The branch the fact is about: the receipt's source, or the session's. */
  branch: string;
}

/**
 * Every fact this repository holds that says the task has commits of its own, newest work first.
 *
 * Two, and they are the two the landing lane itself stands on. `MERGED` is the receipt result that
 * means a target CHANGED (`ALREADY_MERGED` is the line's word for nothing moving, and is what a
 * zero-commit task's NOTHING_TO_LAND writes), whoever recorded it — the line's own landing or an
 * agent's merge of its own branch. And a work session that ran a branch and reported changes on it
 * when it finished: the runner commits a worktree when it finishes the session, so changes it
 * reported are commits on that branch, or about to be. A session that never reported anything is no
 * work, as everywhere else this question is asked.
 */
export async function readTaskCommitEvidence(
  db: Pick<Prisma.TransactionClient, 'sessionMergeReceipt' | 'session'>,
  taskId: string,
): Promise<TaskCommitEvidence[]> {
  const [merges, sessions] = await Promise.all([
    db.sessionMergeReceipt.findMany({
      where: { taskId, result: 'MERGED' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5,
      select: { sourceBranch: true },
    }),
    db.session.findMany({
      where: {
        taskId,
        startsTaskWork: true,
        deletedAt: null,
        isolationStatus: 'worktree',
        branch: { not: null },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: { branch: true, changedFiles: true },
    }),
  ]);
  return [
    ...sessions.filter(sessionReportedWork)
      .map((session) => ({ kind: 'SESSION_REPORTED_WORK' as const, branch: session.branch as string })),
    ...merges.map((receipt) => ({ kind: 'MERGE_MOVED_A_TARGET' as const, branch: receipt.sourceBranch })),
  ];
}
