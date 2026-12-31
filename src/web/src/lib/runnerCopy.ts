/**
 * Every sentence the Runners list and a runner's page say, in one place.
 * Backed by shared `settings.runner*` / `settings.attention*` / `settings.managed*` /
 * `settings.engineKeys*` / `settings.agentFix*` catalog keys across Web, macOS/iOS, and Android.
 */

import { createTranslator, englishMessages } from '@orbit/shared';

type TranslateFn = ReturnType<typeof createTranslator>['t'];
const enT = createTranslator('en', englishMessages).t;
const pickT = (t?: TranslateFn): TranslateFn => (typeof t === 'function' ? t : enT);

// MARK: status and the list

export const RUNNER_ONLINE = enT('settings.runnerOnline');
export const RUNNER_OFFLINE = enT('settings.runnerOffline');
export const RUNNER_LINE_SEPARATOR = enT('settings.runnerLineSeparator');

export function runnerOfflineLastSeen(when: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerOfflineLastSeen', { when });
}
export function runnerLocation(place: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerLocation', { place });
}
export function runnerLocationViaProxy(place: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerLocationViaProxy', { place });
}
export function runnerVersionTag(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerVersionTag', { version });
}
export function runnerRunningOf(active: number, max: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerRunningOf', { active: String(active), max: String(max) });
}
export function runnerSlots(active: number, max: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerSlots', { active: String(active), max: String(max) });
}

export const RUNNER_ADD = enT('settings.runnerAdd');
export const RUNNER_ADD_FOOTER = enT('settings.runnerAddFooter');

// MARK: section titles

export const RUNNER_NEEDS_ATTENTION = enT('settings.runnerNeedsAttention');
export const RUNNER_CAPACITY = enT('settings.runnerCapacity');
export const RUNNER_ENGINES = enT('settings.runnerEngines');
export const RUNNER_WORKSPACES = enT('settings.runnerWorkspaces');
export const RUNNER_ABOUT = enT('settings.runnerAbout');

// MARK: Teams. What a row and the card say comes with GET /runners/:id/teams (docs/mocks/team-accounts, board 8).

export const RUNNER_TEAMS = 'Teams';
/** The card's title while the runner is not added; after that it is the team's name. */
export function runnerTeamAddTitle(team: string): string {
  return `Add to ${team}`;
}
export const RUNNER_TEAM_ADD = 'Add';
export const RUNNER_TEAM_SAVE = 'Save';
export const RUNNER_TEAM_TAKE_BACK = 'Take back';

// MARK: Resources

export const RUNNER_RESOURCES = enT('settings.runnerResources');
export const MANAGED_RUNNER_NOT_REPORTED = enT('settings.managedRunnerNotReported');
export const RUNNER_RESOURCES_CPU = enT('settings.runnerResourcesCpu');
export const RUNNER_RESOURCES_MEMORY = enT('settings.runnerResourcesMemory');
export const RUNNER_RESOURCES_LIVE = enT('settings.runnerResourcesLive');
export const RUNNER_RESOURCES_OFFLINE = enT('settings.runnerResourcesOffline');
export const RUNNER_RESOURCES_DISK_ONLY = enT('settings.runnerResourcesDiskOnly');
export const RUNNER_RESOURCES_UPDATE = enT('settings.runnerResourcesUpdate');
export const RUNNER_RESOURCES_NO_READING = enT('settings.runnerResourcesNoReading');
export const RUNNER_RESOURCES_MEMORY_FULL = enT('settings.runnerResourcesMemoryFull');

export function runnerResourcesLastReading(ago: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerResourcesLastReading', { ago });
}
export function runnerResourcesPredates(what: 'CPU' | 'memory', t?: TranslateFn): string {
  const tr = pickT(t);
  return tr('settings.runnerResourcesPredates', { what: what === 'CPU' ? what : tr('settings.runnerResourcesMemory').toLowerCase() });
}

export const RUNNER_CPU_ONE_CORE = enT('settings.runnerCpuOneCore');
export function runnerCpuCores(count: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerCpuCores', { count });
}
export function runnerCpuLoad(load: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerCpuLoad', { load });
}
export function runnerDiskFree(free: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDiskFree', { free });
}

// MARK: Capacity

export const RUNNER_MAX_CONCURRENT = enT('settings.runnerMaxConcurrent');
export const RUNNER_MAX_CONCURRENT_UNIT = enT('settings.runnerMaxConcurrentUnit');
export const RUNNER_MAX_CONCURRENT_DECREASE = enT('settings.runnerMaxConcurrentDecrease');
export const RUNNER_MAX_CONCURRENT_INCREASE = enT('settings.runnerMaxConcurrentIncrease');
export function runnerRunningNow(active: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerRunningNow', { active: String(active) });
}
export function runnerMaxBelowRunning(active: number, max: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerMaxBelowRunning', { active: String(active), max: String(max) });
}
export const RUNNER_EDIT = enT('settings.runnerEdit');
export const RUNNER_LANDING_JOBS = enT('settings.runnerLandingJobs');
export function runnerQueuedCount(queued: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerQueuedCount', { queued: String(queued) });
}
export const RUNNER_HOLD_MEMORY_LOW = enT('settings.runnerHoldMemoryLow');
export const RUNNER_HOLD_DISK_LOW = enT('settings.runnerHoldDiskLow');
export const RUNNER_HOLD_UPDATING = enT('settings.runnerHoldUpdating');
export const RUNNER_HOLD_STOPPING = enT('settings.runnerHoldStopping');
export const RUNNER_HOLD_CHECKOUT_BUSY = enT('settings.runnerHoldCheckoutBusy');
export const RUNNER_HOLD_LIMIT_HELD = enT('settings.runnerHoldLimitHeld');
export const RUNNER_HOLD_AT_CAPACITY = enT('settings.runnerHoldAtCapacity');
export const RUNNER_DISK = enT('settings.runnerDisk');
export const RUNNER_KEEP_FREE = enT('settings.runnerKeepFree');
export const RUNNER_KEEP_FREE_OFF = enT('settings.runnerKeepFreeOff');
export const RUNNER_KEEP_FREE_10_GB = enT('settings.runnerKeepFree10Gb');
export const RUNNER_KEEP_FREE_20_GB = enT('settings.runnerKeepFree20Gb');
export const RUNNER_KEEP_FREE_50_GB = enT('settings.runnerKeepFree50Gb');
export const RUNNER_CAPACITY_FOOTER = enT('settings.runnerCapacityFooter');

export function runnerGb(amount: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerGb', { amount });
}
export function runnerDiskUsed(used: string, total: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDiskUsed', { used, total });
}

// MARK: Engines

export const RUNNER_ENGINE_SIGNED_IN = enT('settings.runnerEngineSignedIn');
export const RUNNER_ENGINE_SIGNED_OUT = enT('settings.runnerEngineSignedOut');
export const RUNNER_ENGINE_NOT_INSTALLED = enT('settings.runnerEngineNotInstalled');
export const RUNNER_ENGINE_UP_TO_DATE = enT('settings.runnerEngineUpToDate');
export const RUNNER_ENGINE_NO_QUOTA = enT('settings.runnerEngineNoQuota');
export const RUNNER_ENGINE_NO_QUOTA_LIMIT = enT('settings.runnerEngineNoQuotaLimit');
export const RUNNER_ENGINE_COULDNT_CHECK = enT('settings.runnerEngineCouldntCheck');
export const RUNNER_ENGINE_NO_READING = enT('settings.runnerEngineNoReading');
export const RUNNER_ENGINE_QUOTA_UNREAD = enT('settings.runnerEngineQuotaUnread');
export const RUNNER_ENGINE_QUOTA_NO_ANSWER = enT('settings.runnerEngineQuotaNoAnswer');
export const RUNNER_ENGINE_QUOTA_CHECK_NETWORK = enT('settings.runnerEngineQuotaCheckNetwork');
export const RUNNER_ENGINE_USES_API_KEYS = enT('settings.runnerEngineUsesApiKeys');
export const RUNNER_ENGINE_NO_PROVIDER_KEY = enT('settings.runnerEngineNoProviderKey');
export const RUNNER_SIGN_IN = enT('settings.runnerSignIn');
export const RUNNER_UPDATE_ENGINES_NOW = enT('settings.runnerUpdateEnginesNow');
export const RUNNER_REFRESH_MODEL_LISTS = enT('settings.runnerRefreshModelLists');
export const RUNNER_ENGINES_FOOTER = enT('settings.runnerEnginesFooter');
export const ENGINE_KEYS_OR = enT('settings.engineKeysOr');
export const ENGINE_KEYS_LEAD = enT('settings.engineKeysLead');
export const ENGINE_KEYS_REST = enT('settings.engineKeysRest');
export const ENGINE_KEYS_CONNECT = enT('settings.engineKeysConnect');
export const ENGINE_KEYS_TAG = enT('settings.engineKeysTag');
export const ENGINE_KEYS_MANAGE = enT('settings.engineKeysManage');
export const RUNNER_ENGINES_MANAGED_FOOTER = enT('settings.runnerEnginesManagedFooter');
export const RUNNER_ENGINES_OFFLINE_FOOTER = enT('settings.runnerEnginesOfflineFooter');

export const RUNNER_ENGINE_RENEW = enT('settings.runnerEngineRenew');
export function runnerEngineLoginExpires(count: number, unit: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineLoginExpires', { count: String(count), unit });
}
export const RUNNER_ENGINE_ACCOUNT_SIGNED_OUT_NOTE = enT('settings.runnerEngineAccountSignedOutNote');
export function runnerEngineSignedOutAlone(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineSignedOutAlone', { engine });
}
export function runnerEnginesChecked(when: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEnginesChecked', { when });
}
export function runnerEnginesReported(when: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEnginesReported', { when });
}
export function runnerEngineAccountsSignedIn(count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineAccountsSignedIn', { count: String(count) });
}
export function runnerEngineCouldntCheckAccounts(count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineCouldntCheckAccounts', { count: String(count) });
}
export function runnerEngineQuotaTried(when: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineQuotaTried', { when });
}
export function runnerEngineAccountsUnchecked(count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineAccountsUnchecked', { count: String(count) });
}
export function runnerEngineCouldntCheckNote(t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineCouldntCheckNote');
}
export const RUNNER_ENGINE_KEYCHAIN_UNREADABLE_NOTE = enT('settings.runnerEngineKeychainUnreadableNote');
export function runnerEngineNext(account: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineNext', { account });
}
export function runnerEngineUpdateFailed(version: string, when: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerEngineUpdateFailed', { version, when });
}

// MARK: Workspaces

export const RUNNER_WORKSPACE_WORKTREES = enT('settings.runnerWorkspaceWorktrees');
export function runnerWorkspaceRunning(count: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerWorkspaceRunning', { count: String(count) });
}

// MARK: About This Runner

export const RUNNER_ABOUT_NAME = enT('settings.runnerAboutName');
export const RUNNER_ABOUT_HOSTNAME = enT('settings.runnerAboutHostname');
export const RUNNER_ABOUT_VERSION = enT('settings.runnerAboutVersion');
export const RUNNER_ABOUT_RUNS_AS = enT('settings.runnerAboutRunsAs');
export const RUNNER_ABOUT_REPOS_FOLDER = enT('settings.runnerAboutReposFolder');
export const RUNNER_ABOUT_LAST_CHECK_IN = enT('settings.runnerAboutLastCheckIn');
export const RUNNER_ABOUT_REGISTERED = enT('settings.runnerAboutRegistered');
export const RUNNER_ABOUT_LAST_UPDATE = enT('settings.runnerAboutLastUpdate');
export const RUNNER_VERSION_LATEST = enT('settings.runnerVersionLatest');
export const RUNNER_VERSION_INSTALLS_WHEN_IDLE = enT('settings.runnerVersionInstallsWhenIdle');
export function runnerVersionInstallsWhenQuiet(minutes: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerVersionInstallsWhenQuiet', { minutes: String(minutes) });
}
export const RUNNER_VERSION_NOT_ROLLED_OUT = enT('settings.runnerVersionNotRolledOut');
export function runnerVersionUpdatingTo(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerVersionUpdatingTo', { version });
}
export const MANAGED_RUNNER_LABEL = enT('settings.managedRunnerLabel');
export const MANAGED_RUNNER_KEPT_UP_TO_DATE = enT('settings.managedRunnerKeptUpToDate');
export const MANAGED_RUNNER_UPDATED_BY_ORBIT = enT('settings.managedRunnerUpdatedByOrbit');

// MARK: Orbit Cloud's Update card

export function managedBuildLine(sha: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedBuildLine', { sha });
}
export function managedBuildLineBuilt(sha: string, built: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedBuildLineBuilt', { sha, built });
}
export function managedBuildNamed(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedBuildNamed', { name });
}
export function managedUpdateAvailableTitle(build: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateAvailableTitle', { build });
}
export function runnerBetaHeldTitle(latest: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerBetaHeldTitle', { latest });
}
export const RUNNER_BETA_HELD_ACTION = enT('settings.runnerBetaHeldAction');
export const MANAGED_UPDATE_ROW_LABEL = enT('settings.managedUpdateRowLabel');
export const MANAGED_UPDATE_ROW_TITLE = enT('settings.managedUpdateRowTitle');
export const MANAGED_UPDATE_AVAILABLE_BODY = enT('settings.managedUpdateAvailableBody');
export function managedUpdateRestartingTitle(build: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateRestartingTitle', { build });
}
export function managedUpdateUpdatedTitle(build: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateUpdatedTitle', { build });
}
export const MANAGED_UPDATE_TAG_UPDATED = enT('settings.managedUpdateTagUpdated');
export function managedUpdateNowBodyNone(build: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateNowBodyNone', { build });
}
export function managedUpdateNowBodyOne(build: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateNowBodyOne', { build });
}
export function managedUpdateNowBodyMany(build: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateNowBodyMany', { build });
}
export function managedUpdateNowJobs(jobs: number, noun: string, t?: TranslateFn): string {
  return pickT(t)('settings.managedUpdateNowJobs', { jobs: String(jobs), noun });
}
export const MANAGED_UPDATE_NOW_SERVICES = enT('settings.managedUpdateNowServices');

export const RUNNER_RUNS_AS_ROOT = enT('settings.runnerRunsAsRoot');
export const RUNNER_RUNS_AS_REGULAR_USER = enT('settings.runnerRunsAsRegularUser');
export const RUNNER_ROOT_NO_BYPASS = enT('settings.runnerRootNoBypass');
export function runnerUpdatedFromTo(from: string, to: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdatedFromTo', { from, to });
}

// MARK: Rotate Token / Remove Runner

export const RUNNER_ROTATE_TOKEN = enT('settings.runnerRotateToken');
export const RUNNER_ROTATE_TOKEN_FOOTER = enT('settings.runnerRotateTokenFooter');
export const RUNNER_REMOVE = enT('settings.runnerRemove');
export const RUNNER_REMOVE_FOOTER = enT('settings.runnerRemoveFooter');

// MARK: the Add Runner sheet

export const RUNNER_ASK_AGENT = enT('settings.runnerAskAgent');
export const RUNNER_ASK_AGENT_HELP = enT('settings.runnerAskAgentHelp');
export const RUNNER_RUN_YOURSELF = enT('settings.runnerRunYourself');
export const RUNNER_ADD_LEAD = enT('settings.runnerAddLead');
export const RUNNER_PLATFORM_MACOS = enT('settings.runnerPlatformMacos');
export const RUNNER_PLATFORM_LINUX = enT('settings.runnerPlatformLinux');
export const RUNNER_PLATFORM_WINDOWS = enT('settings.runnerPlatformWindows');
export const RUNNER_COPY = enT('settings.runnerCopy');
export const RUNNER_SHARE = enT('settings.runnerShare');
export const RUNNER_WAITING_FOR_NEW = enT('settings.runnerWaitingForNew');
export const RUNNER_NO_BROWSER = enT('settings.runnerNoBrowser');
export const RUNNER_DEVICE_CODE = enT('settings.runnerDeviceCode');
export const RUNNER_DEVICE_CODE_PLACEHOLDER = enT('settings.runnerDeviceCodePlaceholder');
export const RUNNER_DEVICE_CODE_FOOTER = enT('settings.runnerDeviceCodeFooter');
export const RUNNER_APPROVE = enT('settings.runnerApprove');
export const RUNNER_REREGISTER = enT('settings.runnerReregister');
export const RUNNER_DENY = enT('settings.runnerDeny');

export const RUNNER_DEVICE_APPROVED = enT('settings.runnerDeviceApproved');
export function runnerDeviceApprovedDetail(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDeviceApprovedDetail', { name });
}
export const RUNNER_DEVICE_DENIED = enT('settings.runnerDeviceDenied');
export const RUNNER_DEVICE_DENIED_DETAIL = enT('settings.runnerDeviceDeniedDetail');
export function runnerDeviceNameTaken(name: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDeviceNameTaken', { name });
}
export function runnerDeviceLastOnline(when: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerDeviceLastOnline', { when });
}
export const RUNNER_DEVICE_NAME_TAKEN_DETAIL = enT('settings.runnerDeviceNameTakenDetail', {
  command: 'orbit register --name <new-name>',
});

export const RUNNER_ENROLL_TITLE = enT('settings.runnerEnrollTitle');
export const RUNNER_ENROLL_REREGISTER_TITLE = enT('settings.runnerEnrollReregisterTitle');
export const RUNNER_ENROLL_LEAD = enT('settings.runnerEnrollLead');
export const RUNNER_ENROLL_CODE_HINT = enT('settings.runnerEnrollCodeHint');
export const RUNNER_ENROLL_NOTE = enT('settings.runnerEnrollNote');
export const RUNNER_ENROLL_EXPIRED = enT('settings.runnerEnrollExpired');
export const RUNNER_ENROLL_EXPIRED_DETAIL = enT('settings.runnerEnrollExpiredDetail');

export function runnerInstallCommandUnix(origin: string): string {
  return `curl -fsSL ${origin}/install.sh | bash`;
}
export function runnerInstallCommandWindows(origin: string): string {
  return `irm ${origin}/install.ps1 | iex`;
}
export const RUNNER_WINDOWS_NOTE = enT('settings.runnerWindowsNote');

// MARK: Needs Attention — words shared by several items

export const RUNNER_LOGIN_CLAUDE = enT('settings.runnerLoginClaude');
export const RUNNER_LOGIN_CODEX = enT('settings.runnerLoginCodex');
export const RUNNER_LOGIN_KIMI = enT('settings.runnerLoginKimi');

export function runnerNamesTwo(first: string, second: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerNamesTwo', { first, second });
}
export function runnerNamesMore(first: string, others: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerNamesMore', { first, others: String(others) });
}
export const RUNNER_NAMES_COMMA = enT('settings.runnerNamesComma');

// MARK: Needs Attention — offline

export const RUNNER_UNIT_MINUTE = enT('settings.runnerUnitMinute');
export const RUNNER_UNIT_MINUTES = enT('settings.runnerUnitMinutes');
export const RUNNER_UNIT_HOUR = enT('settings.runnerUnitHour');
export const RUNNER_UNIT_HOURS = enT('settings.runnerUnitHours');
export const RUNNER_UNIT_DAY = enT('settings.runnerUnitDay');
export const RUNNER_UNIT_DAYS = enT('settings.runnerUnitDays');
export const ATTENTION_NEVER_CHECKED_IN = enT('settings.attentionNeverCheckedIn');
export const ATTENTION_OFFLINE_ONE_SESSION_WAITS = enT('settings.attentionOfflineOneSessionWaits');
export const ATTENTION_OFFLINE_WAKE = enT('settings.attentionOfflineWake');

export function attentionOfflineFor(count: number, unit: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionOfflineFor', { count: String(count), unit });
}
export function attentionOfflineSessionsWait(count: number, t?: TranslateFn): string {
  return pickT(t)('settings.attentionOfflineSessionsWait', { count: String(count) });
}

// MARK: Needs Attention — no coding CLI on this machine is signed in

export const ATTENTION_NO_CLI_SIGNED_IN_SHORT = enT('settings.attentionNoCliSignedInShort');
export const ATTENTION_NO_CLI_SIGNED_IN = enT('settings.attentionNoCliSignedIn');
export function attentionNoCliSignedInDetail(cli: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionNoCliSignedInDetail', { cli });
}
export function attentionNoCliSignedInDetailMany(clis: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionNoCliSignedInDetailMany', { clis });
}

// MARK: Needs Attention — an engine this machine's workspaces use is signed out

export function attentionSignedOutShort(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionSignedOutShort', { engine });
}
export function attentionSignedOutTitle(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionSignedOutTitle', { engine });
}
export function attentionSignedOutDetail(workspace: string, engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionSignedOutDetail', { workspace, engine });
}
export function attentionSignedOutDetailMany(workspaces: string, engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionSignedOutDetailMany', { workspaces, engine });
}

// MARK: Needs Attention — a shared checkout is stuck mid-operation

export const RUNNER_REPAIR = enT('settings.runnerRepair');
export const RUNNER_GIT_MERGE = enT('settings.runnerGitMerge');
export const RUNNER_GIT_REBASE = enT('settings.runnerGitRebase');
export const RUNNER_GIT_CHERRY_PICK = enT('settings.runnerGitCherryPick');
export const RUNNER_GIT_REVERT = enT('settings.runnerGitRevert');
export const RUNNER_GIT_CONFLICT = enT('settings.runnerGitConflict');
export const ATTENTION_CHECKOUT_DETAIL = enT('settings.attentionCheckoutDetail');
export function attentionCheckoutStuck(workspace: string, operation: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionCheckoutStuck', { workspace, operation });
}

// MARK: Needs Attention — a quota window a workspace here spends is nearly used up

export const RUNNER_QUOTA_FIVE_HOUR = enT('settings.runnerQuotaFiveHour');
export const RUNNER_QUOTA_DAILY = enT('settings.runnerQuotaDaily');
export const RUNNER_QUOTA_WEEKLY = enT('settings.runnerQuotaWeekly');
export const RUNNER_QUOTA_WEEKLY_OPUS = enT('settings.runnerQuotaWeeklyOpus');
export const RUNNER_QUOTA_WEEKLY_SONNET = enT('settings.runnerQuotaWeeklySonnet');
export const RUNNER_QUOTA_MONTHLY = enT('settings.runnerQuotaMonthly');
export const RUNNER_QUOTA_ANNUAL = enT('settings.runnerQuotaAnnual');
export const RUNNER_QUOTA_OTHER = enT('settings.runnerQuotaOther');

export function attentionQuotaShort(engine: string, window: string, percent: number, t?: TranslateFn): string {
  return pickT(t)('settings.attentionQuotaShort', { engine, window, percent: String(percent) });
}
export function attentionQuotaTitle(engine: string, window: string, percent: number, t?: TranslateFn): string {
  return pickT(t)('settings.attentionQuotaTitle', { engine, window, percent: String(percent) });
}
export function attentionQuotaResets(when: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionQuotaResets', { when });
}
export function attentionQuotaDetail(workspace: string, engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionQuotaDetail', { workspace, engine });
}
export function attentionQuotaDetailMany(workspaces: string, engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionQuotaDetailMany', { workspaces, engine });
}

// MARK: Needs Attention — the disk is running out

export const RUNNER_SET_A_RESERVE = enT('settings.runnerSetAReserve');
export function attentionDiskFull(percent: number, t?: TranslateFn): string {
  return pickT(t)('settings.attentionDiskFull', { percent: String(percent) });
}
export function attentionDiskNoReserve(free: string, total: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionDiskNoReserve', { free, total });
}
export function attentionDiskBelowReserve(free: string, total: string, reserve: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionDiskBelowReserve', { free, total, reserve });
}

// MARK: Needs Attention — the runner can't replace its own binary

export const ATTENTION_CANT_UPDATE_ITSELF = enT('settings.attentionCantUpdateItself');
export const RUNNER_COPY_COMMAND = enT('settings.runnerCopyCommand');
export const RUNNER_UPGRADE_COMMAND = 'sudo orbit upgrade';
export function runnerUpgradeCommandIn(folder: string): string {
  return `sudo ${folder}/orbit upgrade`;
}
export function attentionCantUpdateItselfDetail(version: string, latest: string, command: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionCantUpdateItselfDetail', { version, latest, command });
}

// MARK: Needs Attention — the runner reports why it isn't updating itself

export const ATTENTION_INSTALL_FOLDER_NOT_WRITABLE = enT('settings.attentionInstallFolderNotWritable');
export const RUNNER_INSTALL_FOLDER = enT('settings.runnerInstallFolder');
export const ATTENTION_UPDATES_TURNED_OFF = enT('settings.attentionUpdatesTurnedOff');
export const ATTENTION_UPDATER_OFF = enT('settings.attentionUpdaterOff');
export const ATTENTION_UPDATES_TURN_ON = enT('settings.attentionUpdatesTurnOn');
export const ATTENTION_RUNNER_UPDATE_FAILED = enT('settings.attentionRunnerUpdateFailed');
export const ATTENTION_UPDATE_DIDNT_GO_THROUGH = enT('settings.attentionUpdateDidntGoThrough');
export const RUNNER_UPDATE_RUNNER_NOW = enT('settings.runnerUpdateRunnerNow');
export const RUNNER_UPDATE_RUNNER_REQUESTED = enT('settings.runnerUpdateRunnerRequested');

export function attentionInstallFolderNotWritableDetail(
  folder: string,
  version: string,
  latest: string,
  command: string,
  t?: TranslateFn,
): string {
  return pickT(t)('settings.attentionInstallFolderNotWritableDetail', { folder, version, latest, command });
}
export function attentionUpdatesTurnedOffDetail(reason: string, version: string, latest: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionUpdatesTurnedOffDetail', { reason, version, latest });
}
export function attentionRunnerUpdateFailedDetail(reason: string, version: string, latest: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionRunnerUpdateFailedDetail', { reason, version, latest });
}

// MARK: Needs Attention — an engine CLI has stopped being kept current

export function attentionEngineUpdateFailed(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionEngineUpdateFailed', { engine });
}
export function attentionEngineUpdateDetail(note: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionEngineUpdateDetail', { note });
}

export const AGENT_FIX_BUTTON = enT('settings.agentFixButton');
export function agentFixFixing(workspace: string, t?: TranslateFn): string {
  return pickT(t)('settings.agentFixFixing', { workspace });
}
export const AGENT_FIX_OPEN_SESSION = enT('settings.agentFixOpenSession');
export function agentFixFixed(workspace: string, t?: TranslateFn): string {
  return pickT(t)('settings.agentFixFixed', { workspace });
}
export function agentFixStartsIn(workspace: string, engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.agentFixStartsIn', { workspace, engine });
}
export function agentFixSignInAbove(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.agentFixSignInAbove', { engine });
}
export function agentFixSignInBelow(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.agentFixSignInBelow', { engine });
}
export function agentFixSignInOnMachinePage(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.agentFixSignInOnMachinePage', { engine });
}
export const AGENT_FIX_FAILED = enT('settings.agentFixFailed');

export function attentionDismissUntilNextRelease(engine: string, t?: TranslateFn): string {
  return pickT(t)('settings.attentionDismissUntilNextRelease', { engine });
}
export const RUNNER_ENGINE_UPDATE_DISMISS = enT('settings.runnerEngineUpdateDismiss');

// MARK: the Update card

export const RUNNER_UPDATE_TAG_AVAILABLE = enT('settings.runnerUpdateTagAvailable');
export const RUNNER_UPDATE_TAG_DRAINING = enT('settings.runnerUpdateTagDraining');
export const RUNNER_UPDATE_TAG_RESTARTING = enT('settings.runnerUpdateTagRestarting');
export const RUNNER_UPDATE_TAG_POSTPONED = enT('settings.runnerUpdateTagPostponed');

export function runnerUpdateAvailableTitle(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateAvailableTitle', { version });
}
export const RUNNER_UPDATE_AVAILABLE_BODY = enT('settings.runnerUpdateAvailableBody');
export function runnerUpdateAvailableBodyQuiet(minutes: number, unit: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateAvailableBodyQuiet', { minutes: String(minutes), unit });
}

export function runnerUpdateDrainingTitle(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateDrainingTitle', { version });
}
export function runnerUpdateDrainingBody(version: string, since: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateDrainingBody', { version, since });
}
export const RUNNER_UPDATE_DRAINING_BODY_NO_SINCE = enT('settings.runnerUpdateDrainingBodyNoSince');
export const RUNNER_UPDATE_TURN = enT('settings.runnerUpdateTurn');
export const RUNNER_UPDATE_TURNS = enT('settings.runnerUpdateTurns');
export function runnerUpdateWaitingForOf(left: number, of: number, unit: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateWaitingForOf', { left: String(left), of: String(of), unit });
}
export function runnerUpdateWaitingFor(left: number, unit: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateWaitingFor', { left: String(left), unit });
}
export function runnerUpdateWaitedMinutes(minutes: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateWaitedMinutes', { minutes: String(minutes) });
}
export function runnerUpdateWaitedHoursMinutes(hours: number, minutes: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateWaitedHoursMinutes', { hours: String(hours), minutes: String(minutes) });
}
export function runnerUpdateWaitedHours(hours: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateWaitedHours', { hours: String(hours) });
}

export function runnerUpdateTurnRunning(duration: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateTurnRunning', { duration });
}
export const RUNNER_UPDATE_UNTITLED_TURN = enT('settings.runnerUpdateUntitledTurn');

export function runnerUpdateRestartingTitle(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateRestartingTitle', { version });
}
export const RUNNER_UPDATE_RESTARTING_BODY = enT('settings.runnerUpdateRestartingBody');
export const RUNNER_UPDATE_RESTARTING_BODY_ONE = enT('settings.runnerUpdateRestartingBodyOne');
export function runnerUpdateRestartingBodyMany(turns: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateRestartingBodyMany', { turns: String(turns) });
}

export function runnerUpdateUpdatedTitle(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateUpdatedTitle', { version });
}
export function runnerUpdateTookSeconds(seconds: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateTookSeconds', { seconds: String(seconds) });
}
export function runnerUpdateTookMinutesSeconds(minutes: number, seconds: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateTookMinutesSeconds', { minutes: String(minutes), seconds: String(seconds) });
}
export function runnerUpdateTookMinutes(minutes: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateTookMinutes', { minutes: String(minutes) });
}
export function runnerUpdateUpdatedTook(took: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateUpdatedTook', { took });
}
export const RUNNER_UPDATE_RESUMED_ONE = enT('settings.runnerUpdateResumedOne');
export function runnerUpdateResumedMany(turns: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateResumedMany', { turns: String(turns) });
}

export function runnerUpdateNowTitle(runner: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowTitle', { runner });
}
export function runnerUpdateNowBodyNone(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowBodyNone', { version });
}
export function runnerUpdateNowBodyOne(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowBodyOne', { version });
}
export function runnerUpdateNowBodyMany(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowBodyMany', { version });
}
export const RUNNER_UPDATE_NOW_JOBS_NOTE = enT('settings.runnerUpdateNowJobsNote');
export const RUNNER_UPDATE_NOW_CONFIRM_ONE = enT('settings.runnerUpdateNowConfirmOne');
export function runnerUpdateNowConfirmMany(turns: number, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowConfirmMany', { turns: String(turns) });
}
export const RUNNER_UPDATE_NOW_FAILED = enT('settings.runnerUpdateNowFailed');
export function runnerUpdateNowToast(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowToast', { version });
}

export function runnerUpdateInterruptedTo(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateInterruptedTo', { version });
}
export const RUNNER_UPDATE_INTERRUPTED = enT('settings.runnerUpdateInterrupted');

export function runnerUpdatePostponedTitle(version: string, until: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdatePostponedTitle', { version, until });
}
export const RUNNER_UPDATE_LATER = enT('settings.runnerUpdateLater');
export const RUNNER_UPDATE_CHANGE = enT('settings.runnerUpdateChange');
export const RUNNER_UPDATE_LATER_HOUR = enT('settings.runnerUpdateLaterHour');
export const RUNNER_UPDATE_LATER_TONIGHT = enT('settings.runnerUpdateLaterTonight');
export const RUNNER_UPDATE_LATER_TOMORROW = enT('settings.runnerUpdateLaterTomorrow');
export function runnerUpdateLaterUntil(clock: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateLaterUntil', { clock });
}
export function runnerUpdatePostponedToast(clock: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdatePostponedToast', { clock });
}
export const RUNNER_UPDATE_POSTPONE_FAILED = enT('settings.runnerUpdatePostponeFailed');
export const RUNNER_UPDATE_NOW = enT('settings.runnerUpdateNow');
export function runnerUpdateNowConfirmTitle(version: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdateNowConfirmTitle', { version });
}
export const RUNNER_UPDATE_NOW_CONFIRM_BODY = enT('settings.runnerUpdateNowConfirmBody');
export const RUNNER_UPDATE_NOW_CONFIRM = enT('settings.runnerUpdateNowConfirm');
export function runnerUpdatePostponedBody(until: string, t?: TranslateFn): string {
  return pickT(t)('settings.runnerUpdatePostponedBody', { until });
}
