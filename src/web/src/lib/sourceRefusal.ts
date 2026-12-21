import type { SourceFixAction } from '@orbit/shared';
import { t as englishT, type createTranslator, type PlainMessageKey } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * A refused start's one-line diagnosis, per fixAction — the sentence that says which of §10.1's ten
 * situations this is, before the shared next step says what to do about it.
 *
 * Two readers, one table: the card over a conversation whose run never started
 * (components/RunNeverStartedCard) and the project page's SOURCE_UNRESOLVED blocker
 * (components/ProjectBlockers). Both are looking at the same refusal — the blocker's `detail` and
 * the session's `sourceRefusalDetail` carry the same three fields (`code`, `fixAction`, `ref`), and
 * two tables would be free to describe one of them differently on the two screens.
 *
 * The fixAction itself is NEVER derived here: the server pairs the code with it (`SOURCE_FIX_ACTIONS`
 * in @orbit/shared, written into `sourceRefusalDetail` and into `task.dispatchRefusal`), and this
 * only says how to phrase what it said. A code from a newer contract than this build — or a payload
 * with no pairing at all — falls back to the fact rather than to a guess.
 */
export const SOURCE_FIX_ACTION_WHY: Readonly<Record<SourceFixAction, PlainMessageKey>> = {
  BIND_CODEBASE: 'projects.projectRefusedBindCodebase',
  FIX_WORKSPACE_REPO:
    'projects.projectRefusedWorkspaceRepo',
  RETRY_OR_FIX_CREDENTIALS: 'projects.projectRefusedCredentials',
  CLONE_WORKSPACE_REPO: 'projects.projectRefusedNoCheckout',
  FIX_WORKSPACE_REMOTE:
    'projects.projectRefusedRemote',
  FIX_REF:
    'projects.projectRefusedRef',
  RESTORE_COMMIT: 'projects.projectRefusedCommit',
  SYNC_INTEGRATION_LINE:
    'projects.projectRefusedSync',
  ENABLE_ISOLATION: 'projects.projectRefusedIsolation',
  UPGRADE_RUNNER: 'projects.projectRefusedOldRunner',
  START_NEW_RUN: 'projects.projectRefusedClosedBaseline',
  FIX_CODEBASE_CONFIG: 'projects.projectRefusedCodebaseConfig',
  ASSIGN_ON_FORK_RUNNER:
    'projects.projectRefusedForkRunner',
  FORK_OUTSIDE_PROJECT:
    'projects.projectRefusedForkOutside',
};

/** The one a newer server named, or a code this build cannot phrase. */
const SOURCE_FIX_ACTION_WHY_OTHER = 'projects.projectRefusedOther';

/** What to say about a refusal whose fixAction the server (or this build) may not have named. */
export function sourceRefusalWhy(fixAction: string | null | undefined, t: TranslateFn = englishT): string {
  return t((fixAction && SOURCE_FIX_ACTION_WHY[fixAction as SourceFixAction]) || SOURCE_FIX_ACTION_WHY_OTHER);
}
