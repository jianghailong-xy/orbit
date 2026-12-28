/**
 * Every sentence of a machine's first workspace: the setup card, the message waiting under it, the
 * line a created workspace opens its conversation with, and the entries that lead there.
 * Backed by shared `settings.machineSetup*` catalog keys across Web, macOS/iOS, and Android.
 */

import { createTranslator, englishMessages, formatUiDate, type UiLanguage } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
const enT = createTranslator('en', englishMessages).t;
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : enT);
const pickLocale = (locale?: UiLanguage): UiLanguage => (locale === 'en' || locale === 'zh-Hans' ? locale : 'en');

export const setupTitle = (machine: string, t?: TranslateFn) => pickT(t)('settings.machineSetupTitle', { machine });
export const setupNeedsUpdate = (machine: string, t?: TranslateFn) => pickT(t)('settings.machineSetupNeedsUpdate', { machine });
export const SETUP_OPEN_MACHINE = enT('settings.machineSetupOpenMachine');

export const SETUP_FOLDER = enT('settings.machineSetupFolder');
export const SETUP_NEW_FOLDER_NAME = enT('settings.machineSetupNewFolderName');
export const SETUP_FOLDER_HINT = enT('settings.machineSetupFolderHint');
export const SETUP_NEW_FOLDER_META = enT('settings.machineSetupNewFolderMeta');
export const SETUP_NEW_FOLDER_DONE = enT('settings.machineSetupNewFolderDone');
export const SETUP_NEW_FOLDER_INVALID = enT('settings.machineSetupNewFolderInvalid');
export const setupNewFolderIsFile = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupNewFolderIsFile', { machine });

export const SETUP_OR = enT('settings.machineSetupOr');
export const SETUP_FOLDER_NAME_INSTEAD = enT('settings.machineSetupFolderNameInstead');
export const SETUP_FROM_GITHUB = enT('settings.machineSetupFromGithub');
export const SETUP_NEW_TAG = enT('settings.machineSetupNewTag');
export const SETUP_GITHUB_META = enT('settings.machineSetupGithubMeta');
export const SETUP_CONNECT_GITHUB = enT('settings.machineSetupConnectGithub');
export const SETUP_CONNECT_GITHUB_META = enT('settings.machineSetupConnectGithubMeta');
export const setupGithubSignInAgain = (login: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupGithubSignInAgain', { login });
export const SETUP_RECONNECT_GITHUB = enT('settings.machineSetupReconnectGithub');
export const setupGithubConnectFailed = (why: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupGithubConnectFailed', { why });
export const setupGithubAccount = (login: string, repositories: number | null, t?: TranslateFn) => {
  const tr = pickT(t);
  return repositories === null
    ? tr('settings.machineSetupGithubAccount', { login })
    : tr('settings.machineSetupGithubAccountWithRepos', { login, count: repositories });
};
export const SETUP_GITHUB_SEARCH = enT('settings.machineSetupGithubSearch');
export const SETUP_GITHUB_NOT_LISTED = enT('settings.machineSetupGithubNotListed');
export const SETUP_GITHUB_ADD_REPOSITORIES = enT('settings.machineSetupGithubAddRepositories');
export const SETUP_GITHUB_LOADING = enT('settings.machineSetupGithubLoading');
export const SETUP_GITHUB_NONE = enT('settings.machineSetupGithubNone');
export const setupGithubListFailed = (why: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupGithubListFailed', { why });
export const SETUP_GITHUB_PRIVATE = enT('settings.machineSetupGithubPrivate');
export const SETUP_GITHUB_CLONED_META = enT('settings.machineSetupGithubClonedMeta');
export const SETUP_OTHER_BRANCH = enT('settings.machineSetupOtherBranch');
export const SETUP_DEFAULT_BRANCH = enT('settings.machineSetupDefaultBranch');
export const SETUP_BRANCH = enT('settings.machineSetupBranch');
export const setupGithubFolderExists = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupGithubFolderExists', { machine });
export const SETUP_GITHUB_DONE = enT('settings.machineSetupGithubDone');
export const setupGithubDonePath = (repository: string, path: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupGithubDonePath', { repository, path });
export const setupCloneUpdating = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupCloneUpdating', { machine });
export const setupCloneNeedsUpdate = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupCloneNeedsUpdate', { machine });

export const pushedAgo = (pushedAt: string | null, now: number = Date.now(), t?: TranslateFn, locale?: UiLanguage): string => {
  const tr = pickT(t);
  const lang = pickLocale(locale);
  if (!pushedAt) return '';
  const at = Date.parse(pushedAt);
  if (!Number.isFinite(at)) return '';
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (minutes < 1) return tr('settings.machineSetupPushedJustNow');
  if (minutes < 60) return tr('settings.machineSetupPushedMinutesAgo', { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return tr('settings.machineSetupPushedHoursAgo', { count: hours });
  if (hours < 48) return tr('settings.machineSetupPushedYesterday');
  const date = new Date(at);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  const formatted = formatUiDate(date, lang, sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
  return tr('settings.machineSetupPushedOnDate', { date: formatted });
};

export const SETUP_CHANGE = enT('settings.machineSetupChange');

export const setupChecking = (machine: string, t?: TranslateFn) => pickT(t)('settings.machineSetupChecking', { machine });
export const setupNoSuchDirectory = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupNoSuchDirectory', { machine });
export const SETUP_FOUND_PREFIX = enT('settings.machineSetupFoundPrefix');
export const SETUP_NOT_GIT = enT('settings.machineSetupNotGit');
export const setupGit = (branch: string | null, t?: TranslateFn) => {
  const tr = pickT(t);
  return branch ? tr('settings.machineSetupGitBranch', { branch }) : tr('settings.machineSetupGit');
};
export const setupNotADirectory = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupNotADirectory', { machine });
export const setupNoAnswer = (machine: string, t?: TranslateFn) => pickT(t)('settings.machineSetupNoAnswer', { machine });
export const setupCouldNotCheck = (machine: string, why: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupCouldNotCheck', { machine, why });
export const SETUP_CHECK_AGAIN = enT('settings.machineSetupCheckAgain');

export const SETUP_ON_A_KEY = enT('settings.machineSetupOnAKey');
export const SETUP_ON_A_POOL = enT('settings.machineSetupOnAPool');

export const setupNewWorkspaceTitle = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupNewWorkspaceTitle', { machine });
export const setupNewWorkspaceLead = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupNewWorkspaceLead', { machine });
export const SETUP_NEW_FOLDER_WITH_WORKSPACE = enT('settings.machineSetupNewFolderWithWorkspace');
export const SETUP_NAME = enT('settings.machineSetupName');
export const SETUP_NAME_PLACEHOLDER = enT('settings.machineSetupNamePlaceholder');
export const SETUP_NAME_HINT = enT('settings.machineSetupNameHint');
export const SETUP_NAME_EDITED = enT('settings.machineSetupNameEdited');
export const SETUP_NAME_EMPTY = enT('settings.machineSetupNameEmpty');
export const setupOfflineCreate = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupOfflineCreate', { machine });
export const setupConnectingCreate = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupConnectingCreate', { machine });
export const setupUpdatingCreate = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupUpdatingCreate', { machine });
export const setupFolderOrPathHint = (root: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupFolderOrPathHint', { root });
export const setupPathUnchecked = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupPathUnchecked', { machine });
export const SETUP_CREATE = enT('settings.machineSetupCreate');
export const setupCreateFailed = (why: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupCreateFailed', { why });

export const composerPlaceholderFor = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupComposerPlaceholder', { machine });

export const heldWaiting = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupHeldWaiting', { machine });

export const CREATED_WORKSPACE = enT('settings.machineSetupCreatedWorkspace');
export const CREATED_ON = enT('settings.machineSetupCreatedOn');
export const CREATED_RENAME = enT('settings.machineSetupCreatedRename');
export const CREATED_SETTINGS = enT('settings.machineSetupCreatedSettings');
export const CREATED_RENAME_LABEL = enT('settings.machineSetupCreatedRenameLabel');
export const CREATED_RENAME_FAILED = enT('settings.machineSetupCreatedRenameFailed');

export const CLONE_CLONING = enT('settings.machineSetupCloneCloning');
export const CLONE_WAITING = enT('settings.machineSetupCloneWaiting');
export const cloneCouldNot = (repository: string, why: string, t?: TranslateFn) => {
  const tr = pickT(t);
  return why ? tr('settings.machineSetupCloneCouldNotWhy', { repository, why }) : tr('settings.machineSetupCloneCouldNot', { repository });
};
export const cloneAppRemoved = (repository: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupCloneAppRemoved', { repository });
export const CLONE_INSTALL_ON_GITHUB = enT('settings.machineSetupCloneInstallOnGithub');
export const CLONE_SIGN_IN_EXPIRED = enT('settings.machineSetupCloneSignInExpired');
export const CLONE_RECONNECT = enT('settings.machineSetupCloneReconnect');
export const CLONE_RETRY = enT('settings.machineSetupCloneRetry');
export const CLONE_RETRY_FAILED = enT('settings.machineSetupCloneRetryFailed');
export const CLONE_STARTS_WHEN_DONE = enT('settings.machineSetupCloneStartsWhenDone');

export const START_A_SESSION = enT('settings.machineSetupStartASession');
export const ENROLL_NEXT_TITLE = enT('settings.machineSetupEnrollNextTitle');
export const ENROLL_NEXT_BODY = enT('settings.machineSetupEnrollNextBody');
export const ENROLL_OPEN_MACHINE = enT('settings.machineSetupEnrollOpenMachine');
export const REGISTER_NEXT = enT('settings.machineSetupRegisterNext');
export const REGISTER_NEXT_IN_SETTINGS = enT('settings.machineSetupRegisterNextInSettings');
export const machineEmpty = (machine: string, t?: TranslateFn) =>
  pickT(t)('settings.machineSetupMachineEmpty', { machine });
