import { ConflictException } from '@nestjs/common';

/** What a Repository URL is judged against: the workspace as it stands, and what the write sets. */
export interface RepoUrlCurrent {
  name: string;
  source: string;
  workDir: string | null;
  workDirIsGit: boolean | null;
  repoUrl: string | null;
}

/** Whether a write points the workspace at another directory, which the last probe says nothing about. */
export function movesWorkDir(current: Pick<RepoUrlCurrent, 'workDir'>, patch: { workDir?: string | null }): boolean {
  return patch.workDir !== undefined && (patch.workDir ?? '') !== (current.workDir ?? '');
}

/**
 * The refusal for a write that would record a Repository URL on a folder the runner has found not to be a git
 * repository (a parent folder of several repositories, say), or null when the write may go ahead. Such a URL names one
 * repository the folder is not a checkout of, and a project would be bound to it. Unknown is not "no": a directory
 * never probed, or one this same write moves, is let through. A GITHUB workspace's folder becomes its clone. Clearing
 * the URL, or sending back the one already recorded, is always allowed.
 */
export function repoUrlNeedsGit(
  current: RepoUrlCurrent,
  patch: { repoUrl?: string | null; workDir?: string | null },
): ConflictException | null {
  const next = (patch.repoUrl ?? '').trim();
  if (next === '' || next === (current.repoUrl ?? '').trim()) return null;
  if (current.source === 'GITHUB' || current.workDirIsGit !== false || movesWorkDir(current, patch)) return null;
  return new ConflictException({
    statusCode: 409,
    code: 'REPO_URL_NEEDS_GIT',
    message:
      `${current.name}'s work directory ${current.workDir ?? ''} is not a git repository, so it cannot have a Repository URL. ` +
      'To record one repository, point the workspace at that repository\'s own folder.',
  });
}
