import { englishTranslator, type Translator } from './locale';

/**
 * What repairing a stuck checkout (POST /workspaces/:id/repo-cleanup) asks before it runs, and says
 * once it is queued. Two doors lead to it — a session's merge bar and its runner's Needs Attention
 * card — and both say the same thing about what is kept and what is undone.
 */
export function repoCleanupConfirm(root: string, t: Translator['t'] = englishTranslator.t) {
  return {
    title: t('projects.machineCleanupTitle'),
    content: t('projects.machineCleanupBody', { root }),
    okText: t('projects.machineCleanupConfirm'),
  };
}

/** Async like every runner-side action: the runner does it on its next heartbeat. */
export const REPO_CLEANUP_QUEUED = 'projects.machineCleanupQueued';
