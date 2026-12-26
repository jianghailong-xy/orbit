import Foundation

/// Every sentence shared by the runner list and runner page.
/// Backed by shared `OrbitL10n.Settings.runner*` / `attention*` / `managed*` / `engineKeys*` /
/// `agentFix*` catalog keys across Web, macOS/iOS, and Android (`RunnerPageCopyParityTests`).
public enum RunnerPageCopy {
    private static let en = OrbitL10n(.en)

    public static func online(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerOnline) }
    public static var RUNNER_ONLINE: String { online(en) }
    public static func offline(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerOffline) }
    public static var RUNNER_OFFLINE: String { offline(en) }
    public static func lineSeparator(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerLineSeparator) }
    public static var RUNNER_LINE_SEPARATOR: String { lineSeparator(en) }
    public static func engineUsesApiKeys(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineUsesApiKeys) }
    public static var RUNNER_ENGINE_USES_API_KEYS: String { engineUsesApiKeys(en) }
    public static func engineNoProviderKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineNoProviderKey) }
    public static var RUNNER_ENGINE_NO_PROVIDER_KEY: String { engineNoProviderKey(en) }

    public static func runnerOfflineLastSeen(when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerOfflineLastSeen, ["when": .text(when)])
    }
    public static func runnerLocation(place: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerLocation, ["place": .text(place)])
    }
    public static func runnerLocationViaProxy(place: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerLocationViaProxy, ["place": .text(place)])
    }
    public static func runnerVersionTag(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerVersionTag, ["version": .text(version)])
    }
    public static func runnerRunningOf(active: Int, max: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerRunningOf, ["active": .text("\(active)"), "max": .text("\(max)")])
    }
    public static func runnerSlots(active: Int, max: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerSlots, ["active": .text("\(active)"), "max": .text("\(max)")])
    }

    public static func add(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAdd) }
    public static var RUNNER_ADD: String { add(en) }
    public static func addFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAddFooter) }
    public static var RUNNER_ADD_FOOTER: String { addFooter(en) }

    public static func needsAttention(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerNeedsAttention) }
    public static var RUNNER_NEEDS_ATTENTION: String { needsAttention(en) }
    public static func capacity(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerCapacity) }
    public static var RUNNER_CAPACITY: String { capacity(en) }
    public static func engines(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngines) }
    public static var RUNNER_ENGINES: String { engines(en) }
    public static func workspaces(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerWorkspaces) }
    public static var RUNNER_WORKSPACES: String { workspaces(en) }
    public static func about(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAbout) }
    public static var RUNNER_ABOUT: String { about(en) }

    // MARK: Teams

    public static let RUNNER_TEAMS = "Teams"
    /// The card's title while the runner is not in the team yet; the team's name once it is.
    public static func runnerTeamAddTitle(team: String) -> String { "Add to \(team)" }
    public static let RUNNER_TEAM_ADD = "Add"
    public static let RUNNER_TEAM_SAVE = "Save"
    public static let RUNNER_TEAM_TAKE_BACK = "Take back"

    // MARK: Resources

    public static func resources(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResources) }
    public static var RUNNER_RESOURCES: String { resources(en) }
    public static func managedNotReported(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedRunnerNotReported) }
    public static var MANAGED_RUNNER_NOT_REPORTED: String { managedNotReported(en) }
    public static func resourcesCpu(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesCpu) }
    public static var RUNNER_RESOURCES_CPU: String { resourcesCpu(en) }
    public static func resourcesMemory(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesMemory) }
    public static var RUNNER_RESOURCES_MEMORY: String { resourcesMemory(en) }
    public static func resourcesLive(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesLive) }
    public static var RUNNER_RESOURCES_LIVE: String { resourcesLive(en) }
    public static func resourcesOffline(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesOffline) }
    public static var RUNNER_RESOURCES_OFFLINE: String { resourcesOffline(en) }
    public static func resourcesDiskOnly(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesDiskOnly) }
    public static var RUNNER_RESOURCES_DISK_ONLY: String { resourcesDiskOnly(en) }
    public static func resourcesUpdate(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesUpdate) }
    public static var RUNNER_RESOURCES_UPDATE: String { resourcesUpdate(en) }
    public static func resourcesNoReading(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesNoReading) }
    public static var RUNNER_RESOURCES_NO_READING: String { resourcesNoReading(en) }
    public static func resourcesMemoryFull(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerResourcesMemoryFull) }
    public static var RUNNER_RESOURCES_MEMORY_FULL: String { resourcesMemoryFull(en) }

    public static func runnerResourcesLastReading(ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerResourcesLastReading, ["ago": .text(ago)])
    }
    public static func runnerResourcesPredates(what: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerResourcesPredates, ["what": .text(what)])
    }

    public static func cpuOneCore(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerCpuOneCore) }
    public static var RUNNER_CPU_ONE_CORE: String { cpuOneCore(en) }
    public static func runnerCpuCores(count: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerCpuCores, ["count": .text(count)])
    }
    public static func runnerCpuLoad(load: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerCpuLoad, ["load": .text(load)])
    }
    public static func runnerDiskFree(free: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDiskFree, ["free": .text(free)])
    }

    public static func maxConcurrent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerMaxConcurrent) }
    public static var RUNNER_MAX_CONCURRENT: String { maxConcurrent(en) }
    public static func maxConcurrentUnit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerMaxConcurrentUnit) }
    public static var RUNNER_MAX_CONCURRENT_UNIT: String { maxConcurrentUnit(en) }
    public static func maxConcurrentDecrease(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerMaxConcurrentDecrease) }
    public static var RUNNER_MAX_CONCURRENT_DECREASE: String { maxConcurrentDecrease(en) }
    public static func maxConcurrentIncrease(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerMaxConcurrentIncrease) }
    public static var RUNNER_MAX_CONCURRENT_INCREASE: String { maxConcurrentIncrease(en) }
    public static func runnerRunningNow(active: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerRunningNow, ["active": .text("\(active)")])
    }
    public static func runnerMaxBelowRunning(active: Int, max: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerMaxBelowRunning, ["active": .text("\(active)"), "max": .text("\(max)")])
    }
    public static func edit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEdit) }
    public static var RUNNER_EDIT: String { edit(en) }
    public static func landingJobs(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerLandingJobs) }
    public static var RUNNER_LANDING_JOBS: String { landingJobs(en) }
    public static func runnerQueuedCount(queued: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerQueuedCount, ["queued": .text("\(queued)")])
    }
    public static func holdMemoryLow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldMemoryLow) }
    public static var RUNNER_HOLD_MEMORY_LOW: String { holdMemoryLow(en) }
    public static func holdDiskLow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldDiskLow) }
    public static var RUNNER_HOLD_DISK_LOW: String { holdDiskLow(en) }
    public static func holdUpdating(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldUpdating) }
    public static var RUNNER_HOLD_UPDATING: String { holdUpdating(en) }
    public static func holdStopping(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldStopping) }
    public static var RUNNER_HOLD_STOPPING: String { holdStopping(en) }
    public static func holdCheckoutBusy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldCheckoutBusy) }
    public static var RUNNER_HOLD_CHECKOUT_BUSY: String { holdCheckoutBusy(en) }
    public static func holdLimitHeld(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldLimitHeld) }
    public static var RUNNER_HOLD_LIMIT_HELD: String { holdLimitHeld(en) }
    public static func holdAtCapacity(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerHoldAtCapacity) }
    public static var RUNNER_HOLD_AT_CAPACITY: String { holdAtCapacity(en) }
    public static func disk(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDisk) }
    public static var RUNNER_DISK: String { disk(en) }
    public static func keepFree(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerKeepFree) }
    public static var RUNNER_KEEP_FREE: String { keepFree(en) }
    public static func keepFreeOff(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerKeepFreeOff) }
    public static var RUNNER_KEEP_FREE_OFF: String { keepFreeOff(en) }
    public static func keepFree10Gb(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerKeepFree10Gb) }
    public static var RUNNER_KEEP_FREE_10_GB: String { keepFree10Gb(en) }
    public static func keepFree20Gb(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerKeepFree20Gb) }
    public static var RUNNER_KEEP_FREE_20_GB: String { keepFree20Gb(en) }
    public static func keepFree50Gb(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerKeepFree50Gb) }
    public static var RUNNER_KEEP_FREE_50_GB: String { keepFree50Gb(en) }
    public static func capacityFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerCapacityFooter) }
    public static var RUNNER_CAPACITY_FOOTER: String { capacityFooter(en) }

    public static func runnerGb(amount: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerGb, ["amount": .text(amount)])
    }
    public static func runnerDiskUsed(used: String, total: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDiskUsed, ["used": .text(used), "total": .text(total)])
    }

    public static func engineSignedIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineSignedIn) }
    public static var RUNNER_ENGINE_SIGNED_IN: String { engineSignedIn(en) }
    public static func engineSignedOut(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineSignedOut) }
    public static var RUNNER_ENGINE_SIGNED_OUT: String { engineSignedOut(en) }
    public static func engineNotInstalled(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineNotInstalled) }
    public static var RUNNER_ENGINE_NOT_INSTALLED: String { engineNotInstalled(en) }
    public static func engineUpToDate(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineUpToDate) }
    public static var RUNNER_ENGINE_UP_TO_DATE: String { engineUpToDate(en) }
    public static func engineNoQuota(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineNoQuota) }
    public static var RUNNER_ENGINE_NO_QUOTA: String { engineNoQuota(en) }
    public static func engineNoQuotaLimit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineNoQuotaLimit) }
    public static var RUNNER_ENGINE_NO_QUOTA_LIMIT: String { engineNoQuotaLimit(en) }
    public static func engineCouldntCheck(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineCouldntCheck) }
    public static var RUNNER_ENGINE_COULDNT_CHECK: String { engineCouldntCheck(en) }
    public static func engineNoReading(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineNoReading) }
    public static var RUNNER_ENGINE_NO_READING: String { engineNoReading(en) }
    public static func engineQuotaUnread(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineQuotaUnread) }
    public static var RUNNER_ENGINE_QUOTA_UNREAD: String { engineQuotaUnread(en) }
    public static func engineQuotaNoAnswer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineQuotaNoAnswer) }
    public static var RUNNER_ENGINE_QUOTA_NO_ANSWER: String { engineQuotaNoAnswer(en) }
    public static func engineQuotaCheckNetwork(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineQuotaCheckNetwork) }
    public static var RUNNER_ENGINE_QUOTA_CHECK_NETWORK: String { engineQuotaCheckNetwork(en) }
    public static func runnerEngineQuotaTried(when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineQuotaTried, ["when": .text(when)])
    }
    public static func signIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerSignIn) }
    public static var RUNNER_SIGN_IN: String { signIn(en) }
    public static func updateEnginesNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateEnginesNow) }
    public static var RUNNER_UPDATE_ENGINES_NOW: String { updateEnginesNow(en) }
    public static func refreshModelLists(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRefreshModelLists) }
    public static var RUNNER_REFRESH_MODEL_LISTS: String { refreshModelLists(en) }
    public static func enginesFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnginesFooter) }
    public static var RUNNER_ENGINES_FOOTER: String { enginesFooter(en) }
    public static func engineKeysOr(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.engineKeysOr) }
    public static var ENGINE_KEYS_OR: String { engineKeysOr(en) }
    public static func engineKeysLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.engineKeysLead) }
    public static var ENGINE_KEYS_LEAD: String { engineKeysLead(en) }
    public static func engineKeysRest(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.engineKeysRest) }
    public static var ENGINE_KEYS_REST: String { engineKeysRest(en) }
    public static func engineKeysConnect(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.engineKeysConnect) }
    public static var ENGINE_KEYS_CONNECT: String { engineKeysConnect(en) }
    public static func engineKeysTag(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.engineKeysTag) }
    public static var ENGINE_KEYS_TAG: String { engineKeysTag(en) }
    public static func engineKeysManage(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.engineKeysManage) }
    public static var ENGINE_KEYS_MANAGE: String { engineKeysManage(en) }
    public static func enginesManagedFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnginesManagedFooter) }
    public static var RUNNER_ENGINES_MANAGED_FOOTER: String { enginesManagedFooter(en) }
    public static func enginesOfflineFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnginesOfflineFooter) }
    public static var RUNNER_ENGINES_OFFLINE_FOOTER: String { enginesOfflineFooter(en) }

    public static func engineRenew(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineRenew) }
    public static var RUNNER_ENGINE_RENEW: String { engineRenew(en) }
    public static func runnerEngineLoginExpires(count: Int, unit: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineLoginExpires, ["count": .text("\(count)"), "unit": .text(unit)])
    }
    public static func engineAccountSignedOutNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineAccountSignedOutNote) }
    public static var RUNNER_ENGINE_ACCOUNT_SIGNED_OUT_NOTE: String { engineAccountSignedOutNote(en) }
    public static func runnerEngineSignedOutAlone(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineSignedOutAlone, ["engine": .text(engine)])
    }

    public static func runnerEnginesChecked(when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEnginesChecked, ["when": .text(when)])
    }
    public static func runnerEnginesReported(when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEnginesReported, ["when": .text(when)])
    }
    public static func runnerEngineAccountsSignedIn(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineAccountsSignedIn, ["count": .text("\(count)")])
    }
    public static func runnerEngineCouldntCheckAccounts(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineCouldntCheckAccounts, ["count": .text("\(count)")])
    }
    public static func runnerEngineAccountsUnchecked(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineAccountsUnchecked, ["count": .text("\(count)")])
    }
    public static func runnerEngineCouldntCheckNote(l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineCouldntCheckNote)
    }
    public static func engineKeychainUnreadableNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineKeychainUnreadableNote) }
    public static var RUNNER_ENGINE_KEYCHAIN_UNREADABLE_NOTE: String { engineKeychainUnreadableNote(en) }
    public static func runnerEngineNext(account: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineNext, ["account": .text(account)])
    }
    public static func runnerEngineUpdateFailed(version: String, when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerEngineUpdateFailed, ["version": .text(version), "when": .text(when)])
    }

    public static func workspaceWorktrees(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerWorkspaceWorktrees) }
    public static var RUNNER_WORKSPACE_WORKTREES: String { workspaceWorktrees(en) }
    public static func runnerWorkspaceRunning(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerWorkspaceRunning, ["count": .text("\(count)")])
    }

    public static func aboutName(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutName) }
    public static var RUNNER_ABOUT_NAME: String { aboutName(en) }
    public static func aboutHostname(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutHostname) }
    public static var RUNNER_ABOUT_HOSTNAME: String { aboutHostname(en) }
    public static func aboutVersion(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutVersion) }
    public static var RUNNER_ABOUT_VERSION: String { aboutVersion(en) }
    public static func aboutRunsAs(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutRunsAs) }
    public static var RUNNER_ABOUT_RUNS_AS: String { aboutRunsAs(en) }
    public static func aboutReposFolder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutReposFolder) }
    public static var RUNNER_ABOUT_REPOS_FOLDER: String { aboutReposFolder(en) }
    public static func aboutLastCheckIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutLastCheckIn) }
    public static var RUNNER_ABOUT_LAST_CHECK_IN: String { aboutLastCheckIn(en) }
    public static func aboutRegistered(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutRegistered) }
    public static var RUNNER_ABOUT_REGISTERED: String { aboutRegistered(en) }
    public static func aboutLastUpdate(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAboutLastUpdate) }
    public static var RUNNER_ABOUT_LAST_UPDATE: String { aboutLastUpdate(en) }
    public static func versionLatest(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerVersionLatest) }
    public static var RUNNER_VERSION_LATEST: String { versionLatest(en) }
    public static func versionInstallsWhenIdle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerVersionInstallsWhenIdle) }
    public static var RUNNER_VERSION_INSTALLS_WHEN_IDLE: String { versionInstallsWhenIdle(en) }
    public static func runnerVersionInstallsWhenQuiet(minutes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerVersionInstallsWhenQuiet, ["minutes": .text("\(minutes)")])
    }
    public static func versionNotRolledOut(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerVersionNotRolledOut) }
    public static var RUNNER_VERSION_NOT_ROLLED_OUT: String { versionNotRolledOut(en) }
    public static func managedRunnerLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedRunnerLabel) }
    public static var MANAGED_RUNNER_LABEL: String { managedRunnerLabel(en) }
    public static func managedRunnerKeptUpToDate(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedRunnerKeptUpToDate) }
    public static var MANAGED_RUNNER_KEPT_UP_TO_DATE: String { managedRunnerKeptUpToDate(en) }
    public static func managedRunnerUpdatedByOrbit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedRunnerUpdatedByOrbit) }
    public static var MANAGED_RUNNER_UPDATED_BY_ORBIT: String { managedRunnerUpdatedByOrbit(en) }
    public static func runsAsRoot(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRunsAsRoot) }
    public static var RUNNER_RUNS_AS_ROOT: String { runsAsRoot(en) }
    public static func runsAsRegularUser(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRunsAsRegularUser) }
    public static var RUNNER_RUNS_AS_REGULAR_USER: String { runsAsRegularUser(en) }
    public static func rootNoBypass(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRootNoBypass) }
    public static var RUNNER_ROOT_NO_BYPASS: String { rootNoBypass(en) }
    public static func runnerUpdatedFromTo(from: String, to: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdatedFromTo, ["from": .text(from), "to": .text(to)])
    }
    public static func runnerVersionUpdatingTo(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerVersionUpdatingTo, ["version": .text(version)])
    }

    // MARK: Orbit Cloud's Update card

    public static func managedBuildLine(sha: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedBuildLine, ["sha": .text(sha)])
    }
    public static func managedBuildLineBuilt(sha: String, built: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedBuildLineBuilt, ["sha": .text(sha), "built": .text(built)])
    }
    public static func managedBuildNamed(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedBuildNamed, ["name": .text(name)])
    }
    public static func managedUpdateAvailableTitle(build: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateAvailableTitle, ["build": .text(build)])
    }
    public static func runnerBetaHeldTitle(latest: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerBetaHeldTitle, ["latest": .text(latest)])
    }
    public static func betaHeldAction(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerBetaHeldAction) }
    public static var RUNNER_BETA_HELD_ACTION: String { betaHeldAction(en) }
    public static func managedUpdateRowLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedUpdateRowLabel) }
    public static var MANAGED_UPDATE_ROW_LABEL: String { managedUpdateRowLabel(en) }
    public static func managedUpdateRowTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedUpdateRowTitle) }
    public static var MANAGED_UPDATE_ROW_TITLE: String { managedUpdateRowTitle(en) }
    public static func managedUpdateAvailableBody(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedUpdateAvailableBody) }
    public static var MANAGED_UPDATE_AVAILABLE_BODY: String { managedUpdateAvailableBody(en) }
    public static func managedUpdateRestartingTitle(build: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateRestartingTitle, ["build": .text(build)])
    }
    public static func managedUpdateUpdatedTitle(build: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateUpdatedTitle, ["build": .text(build)])
    }
    public static func managedUpdateTagUpdated(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedUpdateTagUpdated) }
    public static var MANAGED_UPDATE_TAG_UPDATED: String { managedUpdateTagUpdated(en) }
    public static func managedUpdateNowBodyNone(build: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateNowBodyNone, ["build": .text(build)])
    }
    public static func managedUpdateNowBodyOne(build: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateNowBodyOne, ["build": .text(build)])
    }
    public static func managedUpdateNowBodyMany(build: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateNowBodyMany, ["build": .text(build)])
    }
    public static func managedUpdateNowJobs(jobs: Int, noun: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.managedUpdateNowJobs, ["jobs": .text("\(jobs)"), "noun": .text(noun)])
    }
    public static func managedUpdateNowServices(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.managedUpdateNowServices) }
    public static var MANAGED_UPDATE_NOW_SERVICES: String { managedUpdateNowServices(en) }

    // MARK: the Update card

    public static func updateTagAvailable(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateTagAvailable) }
    public static var RUNNER_UPDATE_TAG_AVAILABLE: String { updateTagAvailable(en) }
    public static func updateTagDraining(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateTagDraining) }
    public static var RUNNER_UPDATE_TAG_DRAINING: String { updateTagDraining(en) }
    public static func updateTagRestarting(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateTagRestarting) }
    public static var RUNNER_UPDATE_TAG_RESTARTING: String { updateTagRestarting(en) }
    public static func updateTagPostponed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateTagPostponed) }
    public static var RUNNER_UPDATE_TAG_POSTPONED: String { updateTagPostponed(en) }
    public static func runnerUpdateAvailableTitle(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateAvailableTitle, ["version": .text(version)])
    }
    public static func updateAvailableBody(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateAvailableBody) }
    public static var RUNNER_UPDATE_AVAILABLE_BODY: String { updateAvailableBody(en) }
    public static func runnerUpdateAvailableBodyQuiet(minutes: Int, unit: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateAvailableBodyQuiet, ["minutes": .text("\(minutes)"), "unit": .text(unit)])
    }
    public static func runnerUpdateDrainingTitle(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateDrainingTitle, ["version": .text(version)])
    }
    public static func runnerUpdateDrainingBody(version: String, since: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateDrainingBody, ["version": .text(version), "since": .text(since)])
    }
    public static func updateDrainingBodyNoSince(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateDrainingBodyNoSince) }
    public static var RUNNER_UPDATE_DRAINING_BODY_NO_SINCE: String { updateDrainingBodyNoSince(en) }
    public static func updateTurn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateTurn) }
    public static var RUNNER_UPDATE_TURN: String { updateTurn(en) }
    public static func updateTurns(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateTurns) }
    public static var RUNNER_UPDATE_TURNS: String { updateTurns(en) }
    public static func runnerUpdateWaitingForOf(left: Int, of: Int, unit: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateWaitingForOf, ["left": .text("\(left)"), "of": .text("\(of)"), "unit": .text(unit)])
    }
    public static func runnerUpdateWaitingFor(left: Int, unit: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateWaitingFor, ["left": .text("\(left)"), "unit": .text(unit)])
    }
    public static func runnerUpdateWaitedMinutes(minutes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateWaitedMinutes, ["minutes": .text("\(minutes)")])
    }
    public static func runnerUpdateWaitedHoursMinutes(hours: Int, minutes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateWaitedHoursMinutes, ["hours": .text("\(hours)"), "minutes": .text("\(minutes)")])
    }
    public static func runnerUpdateWaitedHours(hours: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateWaitedHours, ["hours": .text("\(hours)")])
    }
    public static func runnerUpdateTurnRunning(duration: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateTurnRunning, ["duration": .text(duration)])
    }
    public static func updateUntitledTurn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateUntitledTurn) }
    public static var RUNNER_UPDATE_UNTITLED_TURN: String { updateUntitledTurn(en) }
    public static func runnerUpdateRestartingTitle(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateRestartingTitle, ["version": .text(version)])
    }
    public static func updateRestartingBody(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateRestartingBody) }
    public static var RUNNER_UPDATE_RESTARTING_BODY: String { updateRestartingBody(en) }
    public static func updateRestartingBodyOne(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateRestartingBodyOne) }
    public static var RUNNER_UPDATE_RESTARTING_BODY_ONE: String { updateRestartingBodyOne(en) }
    public static func runnerUpdateRestartingBodyMany(turns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateRestartingBodyMany, ["turns": .text("\(turns)")])
    }

    public static func runnerUpdateUpdatedTitle(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateUpdatedTitle, ["version": .text(version)])
    }
    public static func runnerUpdateTookSeconds(seconds: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateTookSeconds, ["seconds": .text("\(seconds)")])
    }
    public static func runnerUpdateTookMinutesSeconds(minutes: Int, seconds: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateTookMinutesSeconds, ["minutes": .text("\(minutes)"), "seconds": .text("\(seconds)")])
    }
    public static func runnerUpdateTookMinutes(minutes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateTookMinutes, ["minutes": .text("\(minutes)")])
    }
    public static func runnerUpdateUpdatedTook(took: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateUpdatedTook, ["took": .text(took)])
    }
    public static func updateResumedOne(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateResumedOne) }
    public static var RUNNER_UPDATE_RESUMED_ONE: String { updateResumedOne(en) }
    public static func runnerUpdateResumedMany(turns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateResumedMany, ["turns": .text("\(turns)")])
    }

    public static func runnerUpdateNowTitle(runner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowTitle, ["runner": .text(runner)])
    }
    public static func runnerUpdateNowBodyNone(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowBodyNone, ["version": .text(version)])
    }
    public static func runnerUpdateNowBodyOne(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowBodyOne, ["version": .text(version)])
    }
    public static func runnerUpdateNowBodyMany(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowBodyMany, ["version": .text(version)])
    }
    public static func updateNowJobsNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateNowJobsNote) }
    public static var RUNNER_UPDATE_NOW_JOBS_NOTE: String { updateNowJobsNote(en) }
    public static func updateNowConfirmOne(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateNowConfirmOne) }
    public static var RUNNER_UPDATE_NOW_CONFIRM_ONE: String { updateNowConfirmOne(en) }
    public static func runnerUpdateNowConfirmMany(turns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowConfirmMany, ["turns": .text("\(turns)")])
    }
    public static func updateNowFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateNowFailed) }
    public static var RUNNER_UPDATE_NOW_FAILED: String { updateNowFailed(en) }
    public static func runnerUpdateNowToast(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowToast, ["version": .text(version)])
    }

    public static func runnerUpdateInterruptedTo(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateInterruptedTo, ["version": .text(version)])
    }
    public static func updateInterrupted(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateInterrupted) }
    public static var RUNNER_UPDATE_INTERRUPTED: String { updateInterrupted(en) }
    public static func runnerUpdatePostponedTitle(version: String, until: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdatePostponedTitle, ["version": .text(version), "until": .text(until)])
    }
    public static func updateLater(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateLater) }
    public static var RUNNER_UPDATE_LATER: String { updateLater(en) }
    public static func updateChange(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateChange) }
    public static var RUNNER_UPDATE_CHANGE: String { updateChange(en) }
    public static func updateLaterHour(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateLaterHour) }
    public static var RUNNER_UPDATE_LATER_HOUR: String { updateLaterHour(en) }
    public static func updateLaterTonight(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateLaterTonight) }
    public static var RUNNER_UPDATE_LATER_TONIGHT: String { updateLaterTonight(en) }
    public static func updateLaterTomorrow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateLaterTomorrow) }
    public static var RUNNER_UPDATE_LATER_TOMORROW: String { updateLaterTomorrow(en) }
    public static func runnerUpdateLaterUntil(clock: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateLaterUntil, ["clock": .text(clock)])
    }
    public static func runnerUpdatePostponedToast(clock: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdatePostponedToast, ["clock": .text(clock)])
    }
    public static func updatePostponeFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdatePostponeFailed) }
    public static var RUNNER_UPDATE_POSTPONE_FAILED: String { updatePostponeFailed(en) }
    public static func updateNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateNow) }
    public static var RUNNER_UPDATE_NOW: String { updateNow(en) }
    public static func runnerUpdateNowConfirmTitle(version: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdateNowConfirmTitle, ["version": .text(version)])
    }
    public static func updateNowConfirmBody(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateNowConfirmBody) }
    public static var RUNNER_UPDATE_NOW_CONFIRM_BODY: String { updateNowConfirmBody(en) }
    public static func updateNowConfirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateNowConfirm) }
    public static var RUNNER_UPDATE_NOW_CONFIRM: String { updateNowConfirm(en) }
    public static func runnerUpdatePostponedBody(until: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdatePostponedBody, ["until": .text(until)])
    }

    public static func rotateToken(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRotateToken) }
    public static var RUNNER_ROTATE_TOKEN: String { rotateToken(en) }
    public static func rotateTokenFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRotateTokenFooter) }
    public static var RUNNER_ROTATE_TOKEN_FOOTER: String { rotateTokenFooter(en) }
    public static func remove(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRemove) }
    public static var RUNNER_REMOVE: String { remove(en) }
    public static func removeFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRemoveFooterApple) }
    public static var RUNNER_REMOVE_FOOTER: String { removeFooter(en) }

    public static func askAgent(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAskAgent) }
    public static var RUNNER_ASK_AGENT: String { askAgent(en) }
    public static func askAgentHelp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAskAgentHelp) }
    public static var RUNNER_ASK_AGENT_HELP: String { askAgentHelp(en) }
    public static func runYourself(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRunYourself) }
    public static var RUNNER_RUN_YOURSELF: String { runYourself(en) }
    public static func addLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAddLead) }
    public static var RUNNER_ADD_LEAD: String { addLead(en) }
    public static func platformMacos(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerPlatformMacos) }
    public static var RUNNER_PLATFORM_MACOS: String { platformMacos(en) }
    public static func platformLinux(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerPlatformLinux) }
    public static var RUNNER_PLATFORM_LINUX: String { platformLinux(en) }
    public static func platformWindows(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerPlatformWindows) }
    public static var RUNNER_PLATFORM_WINDOWS: String { platformWindows(en) }
    public static func copy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerCopy) }
    public static var RUNNER_COPY: String { copy(en) }
    public static func share(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerShare) }
    public static var RUNNER_SHARE: String { share(en) }
    public static func waitingForNew(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerWaitingForNew) }
    public static var RUNNER_WAITING_FOR_NEW: String { waitingForNew(en) }
    public static func noBrowser(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerNoBrowser) }
    public static var RUNNER_NO_BROWSER: String { noBrowser(en) }
    public static func deviceCode(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeviceCode) }
    public static var RUNNER_DEVICE_CODE: String { deviceCode(en) }
    public static func deviceCodePlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeviceCodePlaceholder) }
    public static var RUNNER_DEVICE_CODE_PLACEHOLDER: String { deviceCodePlaceholder(en) }
    public static func deviceCodeFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeviceCodeFooter) }
    public static var RUNNER_DEVICE_CODE_FOOTER: String { deviceCodeFooter(en) }
    public static func approve(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerApprove) }
    public static var RUNNER_APPROVE: String { approve(en) }
    public static func reregister(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerReregister) }
    public static var RUNNER_REREGISTER: String { reregister(en) }
    public static func deny(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeny) }
    public static var RUNNER_DENY: String { deny(en) }

    public static func deviceApproved(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeviceApproved) }
    public static var RUNNER_DEVICE_APPROVED: String { deviceApproved(en) }
    public static func runnerDeviceApprovedDetail(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDeviceApprovedDetail, ["name": .text(name)])
    }
    public static func deviceDenied(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeviceDenied) }
    public static var RUNNER_DEVICE_DENIED: String { deviceDenied(en) }
    public static func deviceDeniedDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDeviceDeniedDetail) }
    public static var RUNNER_DEVICE_DENIED_DETAIL: String { deviceDeniedDetail(en) }
    public static func runnerDeviceNameTaken(name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDeviceNameTaken, ["name": .text(name)])
    }
    public static func runnerDeviceLastOnline(when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerDeviceLastOnline, ["when": .text(when)])
    }
    public static func deviceNameTakenDetail(_ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.runnerDeviceNameTakenDetail, ["command": .text("orbit register --name <new-name>")])
    }
    public static var RUNNER_DEVICE_NAME_TAKEN_DETAIL: String { deviceNameTakenDetail(en) }

    public static func enrollTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollTitle) }
    public static var RUNNER_ENROLL_TITLE: String { enrollTitle(en) }
    public static func enrollReregisterTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollReregisterTitle) }
    public static var RUNNER_ENROLL_REREGISTER_TITLE: String { enrollReregisterTitle(en) }
    public static func enrollLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollLead) }
    public static var RUNNER_ENROLL_LEAD: String { enrollLead(en) }
    public static func enrollCodeHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollCodeHint) }
    public static var RUNNER_ENROLL_CODE_HINT: String { enrollCodeHint(en) }
    public static func enrollNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollNote) }
    public static var RUNNER_ENROLL_NOTE: String { enrollNote(en) }
    public static func enrollExpired(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollExpired) }
    public static var RUNNER_ENROLL_EXPIRED: String { enrollExpired(en) }
    public static func enrollExpiredDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEnrollExpiredDetail) }
    public static var RUNNER_ENROLL_EXPIRED_DETAIL: String { enrollExpiredDetail(en) }

    public static func runnerInstallCommandUnix(origin: String) -> String {
        "curl -fsSL \(origin)/install.sh | bash"
    }
    public static func runnerInstallCommandWindows(origin: String) -> String {
        "irm \(origin)/install.ps1 | iex"
    }
    public static func windowsNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerWindowsNote) }
    public static var RUNNER_WINDOWS_NOTE: String { windowsNote(en) }

    public static func loginClaude(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerLoginClaude) }
    public static var RUNNER_LOGIN_CLAUDE: String { loginClaude(en) }
    public static func loginCodex(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerLoginCodex) }
    public static var RUNNER_LOGIN_CODEX: String { loginCodex(en) }
    public static func loginKimi(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerLoginKimi) }
    public static var RUNNER_LOGIN_KIMI: String { loginKimi(en) }

    public static func runnerNamesTwo(first: String, second: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerNamesTwo, ["first": .text(first), "second": .text(second)])
    }
    public static func runnerNamesMore(first: String, others: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.runnerNamesMore, ["first": .text(first), "others": .text("\(others)")])
    }
    public static func namesComma(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerNamesComma) }
    public static var RUNNER_NAMES_COMMA: String { namesComma(en) }

    public static func unitMinute(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUnitMinute) }
    public static var RUNNER_UNIT_MINUTE: String { unitMinute(en) }
    public static func unitMinutes(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUnitMinutes) }
    public static var RUNNER_UNIT_MINUTES: String { unitMinutes(en) }
    public static func unitHour(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUnitHour) }
    public static var RUNNER_UNIT_HOUR: String { unitHour(en) }
    public static func unitHours(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUnitHours) }
    public static var RUNNER_UNIT_HOURS: String { unitHours(en) }
    public static func unitDay(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUnitDay) }
    public static var RUNNER_UNIT_DAY: String { unitDay(en) }
    public static func unitDays(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUnitDays) }
    public static var RUNNER_UNIT_DAYS: String { unitDays(en) }
    public static func attentionNeverCheckedIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionNeverCheckedIn) }
    public static var ATTENTION_NEVER_CHECKED_IN: String { attentionNeverCheckedIn(en) }
    public static func attentionOfflineOneSessionWaits(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionOfflineOneSessionWaits) }
    public static var ATTENTION_OFFLINE_ONE_SESSION_WAITS: String { attentionOfflineOneSessionWaits(en) }
    public static func attentionOfflineWake(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionOfflineWake) }
    public static var ATTENTION_OFFLINE_WAKE: String { attentionOfflineWake(en) }

    public static func attentionOfflineFor(count: Int, unit: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionOfflineFor, ["count": .text("\(count)"), "unit": .text(unit)])
    }
    public static func attentionOfflineSessionsWait(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionOfflineSessionsWait, ["count": .text("\(count)")])
    }

    public static func attentionNoCliSignedInShort(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionNoCliSignedInShort) }
    public static var ATTENTION_NO_CLI_SIGNED_IN_SHORT: String { attentionNoCliSignedInShort(en) }
    public static func attentionNoCliSignedIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionNoCliSignedIn) }
    public static var ATTENTION_NO_CLI_SIGNED_IN: String { attentionNoCliSignedIn(en) }
    public static func attentionNoCliSignedInDetail(cli: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionNoCliSignedInDetail, ["cli": .text(cli)])
    }
    public static func attentionNoCliSignedInDetailMany(clis: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionNoCliSignedInDetailMany, ["clis": .text(clis)])
    }

    public static func attentionSignedOutShort(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionSignedOutShort, ["engine": .text(engine)])
    }
    public static func attentionSignedOutTitle(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionSignedOutTitle, ["engine": .text(engine)])
    }
    public static func attentionSignedOutDetail(workspace: String, engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionSignedOutDetail, ["workspace": .text(workspace), "engine": .text(engine)])
    }
    public static func attentionSignedOutDetailMany(workspaces: String, engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionSignedOutDetailMany, ["workspaces": .text(workspaces), "engine": .text(engine)])
    }

    public static func repair(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerRepair) }
    public static var RUNNER_REPAIR: String { repair(en) }
    public static func gitMerge(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerGitMerge) }
    public static var RUNNER_GIT_MERGE: String { gitMerge(en) }
    public static func gitRebase(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerGitRebase) }
    public static var RUNNER_GIT_REBASE: String { gitRebase(en) }
    public static func gitCherryPick(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerGitCherryPick) }
    public static var RUNNER_GIT_CHERRY_PICK: String { gitCherryPick(en) }
    public static func gitRevert(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerGitRevert) }
    public static var RUNNER_GIT_REVERT: String { gitRevert(en) }
    public static func gitConflict(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerGitConflict) }
    public static var RUNNER_GIT_CONFLICT: String { gitConflict(en) }
    public static func attentionCheckoutDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionCheckoutDetail) }
    public static var ATTENTION_CHECKOUT_DETAIL: String { attentionCheckoutDetail(en) }
    public static func attentionCheckoutStuck(workspace: String, operation: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionCheckoutStuck, ["workspace": .text(workspace), "operation": .text(operation)])
    }

    public static func quotaFiveHour(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaFiveHour) }
    public static var RUNNER_QUOTA_FIVE_HOUR: String { quotaFiveHour(en) }
    public static func quotaDaily(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaDaily) }
    public static var RUNNER_QUOTA_DAILY: String { quotaDaily(en) }
    public static func quotaWeekly(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaWeekly) }
    public static var RUNNER_QUOTA_WEEKLY: String { quotaWeekly(en) }
    public static func quotaWeeklyOpus(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaWeeklyOpus) }
    public static var RUNNER_QUOTA_WEEKLY_OPUS: String { quotaWeeklyOpus(en) }
    public static func quotaWeeklySonnet(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaWeeklySonnet) }
    public static var RUNNER_QUOTA_WEEKLY_SONNET: String { quotaWeeklySonnet(en) }
    public static func quotaMonthly(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaMonthly) }
    public static var RUNNER_QUOTA_MONTHLY: String { quotaMonthly(en) }
    public static func quotaAnnual(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaAnnual) }
    public static var RUNNER_QUOTA_ANNUAL: String { quotaAnnual(en) }
    public static func quotaOther(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerQuotaOther) }
    public static var RUNNER_QUOTA_OTHER: String { quotaOther(en) }

    public static func attentionQuotaShort(engine: String, window: String, percent: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionQuotaShort, ["engine": .text(engine), "window": .text(window), "percent": .text("\(percent)")])
    }
    public static func attentionQuotaTitle(engine: String, window: String, percent: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionQuotaTitle, ["engine": .text(engine), "window": .text(window), "percent": .text("\(percent)")])
    }
    public static func attentionQuotaResets(when: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionQuotaResets, ["when": .text(when)])
    }
    public static func attentionQuotaDetail(workspace: String, engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionQuotaDetail, ["workspace": .text(workspace), "engine": .text(engine)])
    }
    public static func attentionQuotaDetailMany(workspaces: String, engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionQuotaDetailMany, ["workspaces": .text(workspaces), "engine": .text(engine)])
    }

    public static func setAReserve(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerSetAReserve) }
    public static var RUNNER_SET_A_RESERVE: String { setAReserve(en) }
    public static func attentionDiskFull(percent: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionDiskFull, ["percent": .text("\(percent)")])
    }
    public static func attentionDiskNoReserve(free: String, total: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionDiskNoReserve, ["free": .text(free), "total": .text(total)])
    }
    public static func attentionDiskBelowReserve(free: String, total: String, reserve: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionDiskBelowReserve, ["free": .text(free), "total": .text(total), "reserve": .text(reserve)])
    }

    public static func attentionCantUpdateItself(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionCantUpdateItself) }
    public static var ATTENTION_CANT_UPDATE_ITSELF: String { attentionCantUpdateItself(en) }
    public static func copyCommand(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerCopyCommand) }
    public static var RUNNER_COPY_COMMAND: String { copyCommand(en) }
    public static let RUNNER_UPGRADE_COMMAND = "sudo orbit upgrade"
    public static func runnerUpgradeCommandIn(folder: String) -> String { "sudo \(folder)/orbit upgrade" }
    public static func attentionCantUpdateItselfDetail(version: String, latest: String, command: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionCantUpdateItselfDetail, ["version": .text(version), "latest": .text(latest), "command": .text(command)])
    }

    public static func attentionInstallFolderNotWritable(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionInstallFolderNotWritable) }
    public static var ATTENTION_INSTALL_FOLDER_NOT_WRITABLE: String { attentionInstallFolderNotWritable(en) }
    public static func installFolder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerInstallFolder) }
    public static var RUNNER_INSTALL_FOLDER: String { installFolder(en) }
    public static func attentionUpdatesTurnedOff(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionUpdatesTurnedOff) }
    public static var ATTENTION_UPDATES_TURNED_OFF: String { attentionUpdatesTurnedOff(en) }
    public static func attentionUpdaterOff(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionUpdaterOff) }
    public static var ATTENTION_UPDATER_OFF: String { attentionUpdaterOff(en) }
    public static func attentionUpdatesTurnOn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionUpdatesTurnOn) }
    public static var ATTENTION_UPDATES_TURN_ON: String { attentionUpdatesTurnOn(en) }
    public static func attentionRunnerUpdateFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionRunnerUpdateFailed) }
    public static var ATTENTION_RUNNER_UPDATE_FAILED: String { attentionRunnerUpdateFailed(en) }
    public static func attentionUpdateDidntGoThrough(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.attentionUpdateDidntGoThrough) }
    public static var ATTENTION_UPDATE_DIDNT_GO_THROUGH: String { attentionUpdateDidntGoThrough(en) }
    public static func updateRunnerNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateRunnerNow) }
    public static var RUNNER_UPDATE_RUNNER_NOW: String { updateRunnerNow(en) }
    public static func updateRunnerRequested(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdateRunnerRequested) }
    public static var RUNNER_UPDATE_RUNNER_REQUESTED: String { updateRunnerRequested(en) }
    public static func attentionInstallFolderNotWritableDetail(folder: String, version: String, latest: String, command: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionInstallFolderNotWritableDetail, [
            "folder": .text(folder),
            "version": .text(version),
            "latest": .text(latest),
            "command": .text(command),
        ])
    }
    public static func attentionUpdatesTurnedOffDetail(reason: String, version: String, latest: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionUpdatesTurnedOffDetail, ["reason": .text(reason), "version": .text(version), "latest": .text(latest)])
    }
    public static func attentionRunnerUpdateFailedDetail(reason: String, version: String, latest: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionRunnerUpdateFailedDetail, ["reason": .text(reason), "version": .text(version), "latest": .text(latest)])
    }

    public static func attentionEngineUpdateFailed(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionEngineUpdateFailed, ["engine": .text(engine)])
    }
    public static func attentionEngineUpdateDetail(note: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionEngineUpdateDetail, ["note": .text(note)])
    }
    public static func agentFixButton(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.agentFixButton) }
    public static var AGENT_FIX_BUTTON: String { agentFixButton(en) }
    public static func agentFixFixing(workspace: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.agentFixFixing, ["workspace": .text(workspace)])
    }
    public static func agentFixFixed(workspace: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.agentFixFixed, ["workspace": .text(workspace)])
    }
    public static func agentFixOpenSession(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.agentFixOpenSession) }
    public static var AGENT_FIX_OPEN_SESSION: String { agentFixOpenSession(en) }
    public static func agentFixStartsIn(workspace: String, engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.agentFixStartsIn, ["workspace": .text(workspace), "engine": .text(engine)])
    }
    public static func agentFixSignInAbove(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.agentFixSignInAbove, ["engine": .text(engine)])
    }
    public static func agentFixSignInBelow(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.agentFixSignInBelow, ["engine": .text(engine)])
    }
    public static func agentFixSignInOnMachinePage(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.agentFixSignInOnMachinePage, ["engine": .text(engine)])
    }
    public static func agentFixFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.agentFixFailed) }
    public static var AGENT_FIX_FAILED: String { agentFixFailed(en) }
    public static func attentionDismissUntilNextRelease(engine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.attentionDismissUntilNextRelease, ["engine": .text(engine)])
    }
    public static func engineUpdateDismiss(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerEngineUpdateDismiss) }
    public static var RUNNER_ENGINE_UPDATE_DISMISS: String { engineUpdateDismiss(en) }
}
