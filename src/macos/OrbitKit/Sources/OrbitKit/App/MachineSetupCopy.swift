import Foundation

/// Every sentence of a machine's first workspace: the setup card, the message waiting under it, the
/// line a created workspace opens its conversation with, and the entries that lead there.
/// Backed by shared `OrbitL10n.Settings.machineSetup*` catalog keys across Web, macOS/iOS, and
/// Android (`MachineSetupCopyParityTests`).
public enum MachineSetupCopy {
    private static let en = OrbitL10n(.en)

    public static func setupTitle(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupTitle, ["machine": .text(machine)])
    }
    public static func setupNeedsUpdate(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNeedsUpdate, ["machine": .text(machine)])
    }
    public static func openMachine(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupOpenMachine) }
    public static var SETUP_OPEN_MACHINE: String { openMachine(en) }

    public static func folder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupFolder) }
    public static var SETUP_FOLDER: String { folder(en) }
    public static func newFolderName(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNewFolderName) }
    public static var SETUP_NEW_FOLDER_NAME: String { newFolderName(en) }
    public static func folderHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupFolderHint) }
    public static var SETUP_FOLDER_HINT: String { folderHint(en) }
    public static func newFolderMeta(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNewFolderMeta) }
    public static var SETUP_NEW_FOLDER_META: String { newFolderMeta(en) }
    public static func newFolderDone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNewFolderDone) }
    public static var SETUP_NEW_FOLDER_DONE: String { newFolderDone(en) }
    public static func newFolderInvalid(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNewFolderInvalid) }
    public static var SETUP_NEW_FOLDER_INVALID: String { newFolderInvalid(en) }
    public static func setupNewFolderIsFile(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNewFolderIsFile, ["machine": .text(machine)])
    }

    public static func orWord(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupOr) }
    public static var SETUP_OR: String { orWord(en) }
    public static func folderNameInstead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupFolderNameInstead) }
    public static var SETUP_FOLDER_NAME_INSTEAD: String { folderNameInstead(en) }
    public static func fromGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupFromGithub) }
    public static var SETUP_FROM_GITHUB: String { fromGithub(en) }
    public static func newTag(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNewTag) }
    public static var SETUP_NEW_TAG: String { newTag(en) }
    public static func githubMeta(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubMeta) }
    public static var SETUP_GITHUB_META: String { githubMeta(en) }
    public static func connectGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupConnectGithub) }
    public static var SETUP_CONNECT_GITHUB: String { connectGithub(en) }
    public static func connectGithubMeta(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupConnectGithubMeta) }
    public static var SETUP_CONNECT_GITHUB_META: String { connectGithubMeta(en) }
    public static func setupGithubSignInAgain(login: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupGithubSignInAgain, ["login": .text(login)])
    }
    public static func reconnectGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupReconnectGithub) }
    public static var SETUP_RECONNECT_GITHUB: String { reconnectGithub(en) }
    public static func setupGithubConnectFailed(why: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupGithubConnectFailed, ["why": .text(why)])
    }
    public static func setupGithubAccount(login: String, repositories: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let repositories else {
            return l10n.t(OrbitL10n.Settings.machineSetupGithubAccount, ["login": .text(login)])
        }
        return l10n.t(OrbitL10n.Settings.machineSetupGithubAccountWithRepos, ["login": .text(login), "count": .number(repositories)])
    }
    public static func githubSearch(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubSearch) }
    public static var SETUP_GITHUB_SEARCH: String { githubSearch(en) }
    public static func githubNotListed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubNotListed) }
    public static var SETUP_GITHUB_NOT_LISTED: String { githubNotListed(en) }
    public static func githubAddRepositories(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubAddRepositories) }
    public static var SETUP_GITHUB_ADD_REPOSITORIES: String { githubAddRepositories(en) }
    public static func githubLoading(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubLoading) }
    public static var SETUP_GITHUB_LOADING: String { githubLoading(en) }
    public static func githubNone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubNone) }
    public static var SETUP_GITHUB_NONE: String { githubNone(en) }
    public static func setupGithubListFailed(why: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupGithubListFailed, ["why": .text(why)])
    }
    public static func githubPrivate(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubPrivate) }
    public static var SETUP_GITHUB_PRIVATE: String { githubPrivate(en) }
    public static func githubClonedMeta(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubClonedMeta) }
    public static var SETUP_GITHUB_CLONED_META: String { githubClonedMeta(en) }
    public static func otherBranch(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupOtherBranch) }
    public static var SETUP_OTHER_BRANCH: String { otherBranch(en) }
    public static func defaultBranch(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupDefaultBranch) }
    public static var SETUP_DEFAULT_BRANCH: String { defaultBranch(en) }
    public static func branch(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupBranch) }
    public static var SETUP_BRANCH: String { branch(en) }
    public static func setupGithubFolderExists(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupGithubFolderExists, ["machine": .text(machine)])
    }
    public static func githubDone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupGithubDone) }
    public static var SETUP_GITHUB_DONE: String { githubDone(en) }
    public static func setupGithubDonePath(repository: String, path: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupGithubDonePath, ["repository": .text(repository), "path": .text(path)])
    }
    public static func setupCloneUpdating(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupCloneUpdating, ["machine": .text(machine)])
    }
    public static func setupCloneNeedsUpdate(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupCloneNeedsUpdate, ["machine": .text(machine)])
    }

    /// When a repository was last pushed, as the picker's row says it: minutes, hours, yesterday, then the date.
    public static func pushedAgo(_ pushedAt: String?, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let pushedAt, let at = RelativeTime.parse(pushedAt) else { return "" }
        let minutes = max(0, Int((now.timeIntervalSince(at) / 60).rounded(.down)))
        if minutes < 1 { return l10n.t(OrbitL10n.Settings.machineSetupPushedJustNow) }
        if minutes < 60 { return l10n.t(OrbitL10n.Settings.machineSetupPushedMinutesAgo, ["count": .number(minutes)]) }
        let hours = minutes / 60
        if hours < 24 { return l10n.t(OrbitL10n.Settings.machineSetupPushedHoursAgo, ["count": .number(hours)]) }
        if hours < 48 { return l10n.t(OrbitL10n.Settings.machineSetupPushedYesterday) }
        let format = DateFormatter()
        format.locale = Locale(identifier: l10n.language == .zhHans ? "zh_Hans" : "en_US_POSIX")
        let calendar = Calendar.current
        let sameYear = calendar.component(.year, from: at) == calendar.component(.year, from: now)
        format.dateFormat = l10n.t(sameYear ? OrbitL10n.Settings.machineSetupDateSameYearPattern : OrbitL10n.Settings.machineSetupDateOtherYearPattern)
        return l10n.t(OrbitL10n.Settings.machineSetupPushedOnDate, ["date": .text(format.string(from: at))])
    }

    public static func change(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupChange) }
    public static var SETUP_CHANGE: String { change(en) }

    public static func setupChecking(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupChecking, ["machine": .text(machine)])
    }
    public static func setupNoSuchDirectory(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNoSuchDirectory, ["machine": .text(machine)])
    }
    public static func foundPrefix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupFoundPrefix) }
    public static var SETUP_FOUND_PREFIX: String { foundPrefix(en) }
    public static func notGit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNotGit) }
    public static var SETUP_NOT_GIT: String { notGit(en) }
    public static func setupGit(branch: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let branch, !branch.isEmpty {
            return l10n.t(OrbitL10n.Settings.machineSetupGitBranch, ["branch": .text(branch)])
        }
        return l10n.t(OrbitL10n.Settings.machineSetupGit)
    }
    public static func setupNotADirectory(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNotADirectory, ["machine": .text(machine)])
    }
    public static func setupNoAnswer(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNoAnswer, ["machine": .text(machine)])
    }
    public static func setupCouldNotCheck(machine: String, why: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupCouldNotCheck, ["machine": .text(machine), "why": .text(why)])
    }
    public static func checkAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCheckAgain) }
    public static var SETUP_CHECK_AGAIN: String { checkAgain(en) }

    public static func onAKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupOnAKey) }
    public static var SETUP_ON_A_KEY: String { onAKey(en) }
    public static func onAPool(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupOnAPool) }
    public static var SETUP_ON_A_POOL: String { onAPool(en) }

    public static func setupNewWorkspaceTitle(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNewWorkspaceTitle, ["machine": .text(machine)])
    }
    public static func setupNewWorkspaceLead(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupNewWorkspaceLead, ["machine": .text(machine)])
    }
    public static func newFolderWithWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNewFolderWithWorkspace) }
    public static var SETUP_NEW_FOLDER_WITH_WORKSPACE: String { newFolderWithWorkspace(en) }
    public static func name(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupName) }
    public static var SETUP_NAME: String { name(en) }
    public static func namePlaceholder(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNamePlaceholder) }
    public static var SETUP_NAME_PLACEHOLDER: String { namePlaceholder(en) }
    public static func nameHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNameHint) }
    public static var SETUP_NAME_HINT: String { nameHint(en) }
    public static func nameEdited(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNameEdited) }
    public static var SETUP_NAME_EDITED: String { nameEdited(en) }
    public static func nameEmpty(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNameEmpty) }
    public static var SETUP_NAME_EMPTY: String { nameEmpty(en) }
    public static func setupOfflineCreate(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupOfflineCreate, ["machine": .text(machine)])
    }
    public static func setupConnectingCreate(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupConnectingCreate, ["machine": .text(machine)])
    }
    public static func setupUpdatingCreate(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupUpdatingCreate, ["machine": .text(machine)])
    }
    public static func setupFolderOrPathHint(root: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupFolderOrPathHint, ["root": .text(root)])
    }
    public static func setupPathUnchecked(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupPathUnchecked, ["machine": .text(machine)])
    }
    public static func create(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreate) }
    public static var SETUP_CREATE: String { create(en) }
    public static func setupCreateFailed(why: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupCreateFailed, ["why": .text(why)])
    }

    public static func composerPlaceholderFor(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupComposerPlaceholder, ["machine": .text(machine)])
    }
    public static func heldWaiting(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupHeldWaiting, ["machine": .text(machine)])
    }

    public static func createdWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreatedWorkspace) }
    public static var CREATED_WORKSPACE: String { createdWorkspace(en) }
    public static func createdOn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreatedOn) }
    public static var CREATED_ON: String { createdOn(en) }
    public static func createdRename(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreatedRename) }
    public static var CREATED_RENAME: String { createdRename(en) }
    public static func createdSettings(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreatedSettings) }
    public static var CREATED_SETTINGS: String { createdSettings(en) }
    public static func createdRenameLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreatedRenameLabel) }
    public static var CREATED_RENAME_LABEL: String { createdRenameLabel(en) }
    public static func createdRenameFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCreatedRenameFailed) }
    public static var CREATED_RENAME_FAILED: String { createdRenameFailed(en) }

    public static func cloneCloning(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneCloning) }
    public static var CLONE_CLONING: String { cloneCloning(en) }
    public static func cloneWaiting(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneWaiting) }
    public static var CLONE_WAITING: String { cloneWaiting(en) }
    public static func cloneCouldNot(repository: String, why: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if why.isEmpty {
            return l10n.t(OrbitL10n.Settings.machineSetupCloneCouldNot, ["repository": .text(repository)])
        }
        return l10n.t(OrbitL10n.Settings.machineSetupCloneCouldNotWhy, ["repository": .text(repository), "why": .text(why)])
    }
    public static func cloneAppRemoved(repository: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupCloneAppRemoved, ["repository": .text(repository)])
    }
    public static func cloneInstallOnGithub(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneInstallOnGithub) }
    public static var CLONE_INSTALL_ON_GITHUB: String { cloneInstallOnGithub(en) }
    public static func cloneSignInExpired(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneSignInExpired) }
    public static var CLONE_SIGN_IN_EXPIRED: String { cloneSignInExpired(en) }
    public static func cloneReconnect(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneReconnect) }
    public static var CLONE_RECONNECT: String { cloneReconnect(en) }
    public static func cloneRetry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneRetry) }
    public static var CLONE_RETRY: String { cloneRetry(en) }
    public static func cloneRetryFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneRetryFailed) }
    public static var CLONE_RETRY_FAILED: String { cloneRetryFailed(en) }
    public static func cloneStartsWhenDone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupCloneStartsWhenDone) }
    public static var CLONE_STARTS_WHEN_DONE: String { cloneStartsWhenDone(en) }

    public static func startASession(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupStartASession) }
    public static var START_A_SESSION: String { startASession(en) }
    public static func registerNext(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupRegisterNext) }
    public static var REGISTER_NEXT: String { registerNext(en) }

    // MARK: this client's own

    public static func useApiKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupUseApiKey) }
    public static var SETUP_USE_API_KEY: String { useApiKey(en) }
    public static func pageTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupPageTitle) }
    public static var SETUP_PAGE_TITLE: String { pageTitle(en) }
    public static func machineEmptyHere(machine: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.machineSetupMachineEmptyHere, ["machine": .text(machine)])
    }
    public static func runnerWorkspacesTap(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupRunnerWorkspacesTap) }
    public static var RUNNER_WORKSPACES_TAP: String { runnerWorkspacesTap(en) }
    public static func noWorkspacesYet(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNoWorkspacesYet) }
    public static var NO_WORKSPACES_YET: String { noWorkspacesYet(en) }
    public static func noWorkspacesDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.machineSetupNoWorkspacesDetail) }
    public static var NO_WORKSPACES_DETAIL: String { noWorkspacesDetail(en) }
}
