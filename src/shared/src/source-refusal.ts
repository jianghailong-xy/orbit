import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';
import type { SourceFixAction } from './source';

/** A client passes the translator it loaded; left out, the words are English (what the server stores). */
type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * What to do about a refused start, in the words a person acts on.
 *
 * ONE SENTENCE, TWO READERS. The refusal is recorded twice — on the task (`task.dispatchRefusal`,
 * `dispatchRefusalComment`) and on the session (its SOURCE is REFUSED, carrying the code and the
 * runner's own words) — and the two are read by different people on different screens: a
 * coordinator or an owner reading the task's timeline, and whoever has the conversation open
 * reading the card the clients draw above an empty transcript. Those two must not give different
 * advice about one refusal, so the sentence lives here, in the package all of them already
 * import, and neither side keeps a second copy of it (SR49's reasoning, applied to prose: a
 * pairing re-derived per reader is a pairing free to drift).
 *
 * The advice is one step per `fixAction` and it is deliberately not "start it again", which is the
 * thing a generic failure note says and the one thing that cannot help: a new start resolves the
 * same selector against the same configuration and meets the same gate. Every branch says what has
 * to change first, and then says that starting again before it changes nothing.
 */
export function dispatchRefusalNextStep(
  refusal: { fixAction: SourceFixAction | string; ref: string | null },
  t: TranslateFn = englishT,
): string {
  switch (refusal.fixAction) {
    case 'SYNC_INTEGRATION_LINE':
      return t('projects.taskRefusalSyncLine', {
        line: refusal.ref
          ? t('projects.taskRefusalLineNamed', { ref: branchName(refusal.ref) })
          : t('projects.taskRefusalLineUnnamed'),
      });
    case 'FIX_REF':
      // §10.1's one code whose cause is the line itself: there is nothing to sync and nothing to
      // restore, the ref the run was told to start from simply is not there. Said without naming a
      // gate, because the answer is the same whether the runner found that out with `ls-remote`
      // before a pin or with a checkout after one.
      return refusal.ref ? t('projects.taskRefusalFixRef', { ref: refusal.ref }) : t('projects.taskRefusalFixRefUnnamed');
    case 'RESTORE_COMMIT':
      return t('projects.taskRefusalRestoreCommit');
    case 'ENABLE_ISOLATION':
      return t('projects.taskRefusalEnableIsolation');
    case 'FIX_RUNNER_CHECKOUT':
      return t('projects.taskRefusalRunnerCheckout');
    case 'RETRY_OR_FIX_CREDENTIALS':
      return t('projects.taskRefusalCredentials');
    case 'CLONE_WORKSPACE_REPO':
      return t('projects.taskRefusalCloneRepo');
    case 'FIX_WORKSPACE_REMOTE':
      return t('projects.taskRefusalFixRemote');
    case 'BIND_CODEBASE':
      return t('projects.taskRefusalBindCodebase');
    case 'FIX_WORKSPACE_REPO':
      return t('projects.taskRefusalFixRepo');
    case 'UPGRADE_RUNNER':
      return t('projects.taskRefusalUpgradeRunner');
    case 'START_NEW_RUN':
      return t('projects.taskRefusalNewRun');
    case 'FIX_CODEBASE_CONFIG':
      return t('projects.taskRefusalFixConfig');
    case 'ASSIGN_ON_FORK_RUNNER':
      return t('projects.taskRefusalForkRunner');
    case 'FORK_OUTSIDE_PROJECT':
      return t('projects.taskRefusalForkOutside');
    default:
      return t('projects.taskRefusalDefault');
  }
}

/** `refs/heads/x` as a reader says it, without the machinery. Same rule as the apiserver's
 *  `branchName` (projects/project-criterion-landing.ts), which is not importable from here. */
function branchName(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}
