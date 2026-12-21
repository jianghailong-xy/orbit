package io.orbitd.android.composer

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Every sentence of a machine's first workspace: the setup card, the message waiting under it, the line a created workspace opens its
 * conversation with, and the entries that lead there.
 * Backed by shared `Settings.machineSetup*` catalog keys across Web, macOS/iOS, and Android (`MachineSetupCopyParityTest`).
 */
object MachineSetupCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun setupTitle(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupTitle, mapOf("machine" to machine))
    fun setupNeedsUpdate(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNeedsUpdate, mapOf("machine" to machine))
    fun openMachine(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupOpenMachine)
    val SETUP_OPEN_MACHINE: String get() = openMachine()

    fun folder(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupFolder)
    val SETUP_FOLDER: String get() = folder()
    fun newFolderName(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNewFolderName)
    val SETUP_NEW_FOLDER_NAME: String get() = newFolderName()
    fun folderHint(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupFolderHint)
    val SETUP_FOLDER_HINT: String get() = folderHint()
    fun newFolderMeta(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNewFolderMeta)
    val SETUP_NEW_FOLDER_META: String get() = newFolderMeta()
    fun newFolderDone(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNewFolderDone)
    val SETUP_NEW_FOLDER_DONE: String get() = newFolderDone()
    fun newFolderInvalid(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNewFolderInvalid)
    val SETUP_NEW_FOLDER_INVALID: String get() = newFolderInvalid()
    fun setupNewFolderIsFile(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNewFolderIsFile, mapOf("machine" to machine))

    fun orWord(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupOr)
    val SETUP_OR: String get() = orWord()
    fun folderNameInstead(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupFolderNameInstead)
    val SETUP_FOLDER_NAME_INSTEAD: String get() = folderNameInstead()
    fun fromGithub(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupFromGithub)
    val SETUP_FROM_GITHUB: String get() = fromGithub()
    fun newTag(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNewTag)
    val SETUP_NEW_TAG: String get() = newTag()
    fun githubMeta(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubMeta)
    val SETUP_GITHUB_META: String get() = githubMeta()
    fun connectGithub(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupConnectGithub)
    val SETUP_CONNECT_GITHUB: String get() = connectGithub()
    fun connectGithubMeta(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupConnectGithubMeta)
    val SETUP_CONNECT_GITHUB_META: String get() = connectGithubMeta()
    fun setupGithubSignInAgain(login: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupGithubSignInAgain, mapOf("login" to login))
    fun reconnectGithub(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupReconnectGithub)
    val SETUP_RECONNECT_GITHUB: String get() = reconnectGithub()
    fun setupGithubConnectFailed(why: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupGithubConnectFailed, mapOf("why" to why))
    fun setupGithubAccount(login: String, repositories: Int?, l10n: OrbitL10n = en): String =
        if (repositories == null) l10n.t(Settings.machineSetupGithubAccount, mapOf("login" to login))
        else l10n.t(Settings.machineSetupGithubAccountWithRepos, mapOf("login" to login, "count" to repositories))
    fun githubSearch(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubSearch)
    val SETUP_GITHUB_SEARCH: String get() = githubSearch()
    fun githubNotListed(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubNotListed)
    val SETUP_GITHUB_NOT_LISTED: String get() = githubNotListed()
    fun githubAddRepositories(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubAddRepositories)
    val SETUP_GITHUB_ADD_REPOSITORIES: String get() = githubAddRepositories()
    fun githubLoading(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubLoading)
    val SETUP_GITHUB_LOADING: String get() = githubLoading()
    fun githubNone(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubNone)
    val SETUP_GITHUB_NONE: String get() = githubNone()
    fun setupGithubListFailed(why: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupGithubListFailed, mapOf("why" to why))
    fun githubPrivate(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubPrivate)
    val SETUP_GITHUB_PRIVATE: String get() = githubPrivate()
    fun githubClonedMeta(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubClonedMeta)
    val SETUP_GITHUB_CLONED_META: String get() = githubClonedMeta()
    fun otherBranch(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupOtherBranch)
    val SETUP_OTHER_BRANCH: String get() = otherBranch()
    fun defaultBranch(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupDefaultBranch)
    val SETUP_DEFAULT_BRANCH: String get() = defaultBranch()
    fun branch(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupBranch)
    val SETUP_BRANCH: String get() = branch()
    fun setupGithubFolderExists(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupGithubFolderExists, mapOf("machine" to machine))
    fun githubDone(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupGithubDone)
    val SETUP_GITHUB_DONE: String get() = githubDone()
    fun setupGithubDonePath(repository: String, path: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupGithubDonePath, mapOf("repository" to repository, "path" to path))
    fun setupCloneUpdating(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupCloneUpdating, mapOf("machine" to machine))
    fun setupCloneNeedsUpdate(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupCloneNeedsUpdate, mapOf("machine" to machine))

    fun pushedAgo(pushedAt: String?, nowMs: Long = System.currentTimeMillis(), l10n: OrbitL10n = en): String {
        val at = pushedAt?.let { runCatching { OffsetDateTime.parse(it).toInstant() }.getOrNull() } ?: return ""
        val minutes = maxOf(0L, Math.floorDiv(nowMs - at.toEpochMilli(), 60_000L))
        if (minutes < 1) return l10n.t(Settings.machineSetupPushedJustNow)
        if (minutes < 60) return l10n.t(Settings.machineSetupPushedMinutesAgo, mapOf("count" to minutes))
        val hours = minutes / 60
        if (hours < 24) return l10n.t(Settings.machineSetupPushedHoursAgo, mapOf("count" to hours))
        if (hours < 48) return l10n.t(Settings.machineSetupPushedYesterday)
        val zone = ZoneId.systemDefault()
        val date = at.atZone(zone)
        val sameYear = date.year == Instant.ofEpochMilli(nowMs).atZone(zone).year
        val pattern = l10n.t(if (sameYear) Settings.machineSetupDateSameYearPattern else Settings.machineSetupDateOtherYearPattern)
        val locale = if (l10n.language == UiLanguage.ZH_HANS) Locale.SIMPLIFIED_CHINESE else Locale.US
        val formatted = DateTimeFormatter.ofPattern(pattern, locale).format(date)
        return l10n.t(Settings.machineSetupPushedOnDate, mapOf("date" to formatted))
    }

    fun change(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupChange)
    val SETUP_CHANGE: String get() = change()

    fun setupChecking(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupChecking, mapOf("machine" to machine))
    fun setupNoSuchDirectory(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNoSuchDirectory, mapOf("machine" to machine))
    fun foundPrefix(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupFoundPrefix)
    val SETUP_FOUND_PREFIX: String get() = foundPrefix()
    fun notGit(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNotGit)
    val SETUP_NOT_GIT: String get() = notGit()
    fun setupGit(branch: String?, l10n: OrbitL10n = en): String =
        if (!branch.isNullOrEmpty()) l10n.t(Settings.machineSetupGitBranch, mapOf("branch" to branch))
        else l10n.t(Settings.machineSetupGit)
    fun setupNotADirectory(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNotADirectory, mapOf("machine" to machine))
    fun setupNoAnswer(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNoAnswer, mapOf("machine" to machine))
    fun setupCouldNotCheck(machine: String, why: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupCouldNotCheck, mapOf("machine" to machine, "why" to why))
    fun checkAgain(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCheckAgain)
    val SETUP_CHECK_AGAIN: String get() = checkAgain()

    fun onAKey(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupOnAKey)
    val SETUP_ON_A_KEY: String get() = onAKey()
    fun onAPool(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupOnAPool)
    val SETUP_ON_A_POOL: String get() = onAPool()

    fun setupNewWorkspaceTitle(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNewWorkspaceTitle, mapOf("machine" to machine))
    fun setupNewWorkspaceLead(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupNewWorkspaceLead, mapOf("machine" to machine))
    fun newFolderWithWorkspace(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNewFolderWithWorkspace)
    val SETUP_NEW_FOLDER_WITH_WORKSPACE: String get() = newFolderWithWorkspace()
    fun name(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupName)
    val SETUP_NAME: String get() = name()
    fun namePlaceholder(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNamePlaceholder)
    val SETUP_NAME_PLACEHOLDER: String get() = namePlaceholder()
    fun nameHint(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNameHint)
    val SETUP_NAME_HINT: String get() = nameHint()
    fun nameEdited(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNameEdited)
    val SETUP_NAME_EDITED: String get() = nameEdited()
    fun nameEmpty(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNameEmpty)
    val SETUP_NAME_EMPTY: String get() = nameEmpty()
    fun setupOfflineCreate(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupOfflineCreate, mapOf("machine" to machine))
    fun setupConnectingCreate(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupConnectingCreate, mapOf("machine" to machine))
    fun setupUpdatingCreate(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupUpdatingCreate, mapOf("machine" to machine))
    fun setupFolderOrPathHint(root: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupFolderOrPathHint, mapOf("root" to root))
    fun setupPathUnchecked(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupPathUnchecked, mapOf("machine" to machine))
    fun create(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreate)
    val SETUP_CREATE: String get() = create()
    fun setupCreateFailed(why: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupCreateFailed, mapOf("why" to why))

    fun composerPlaceholderFor(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupComposerPlaceholder, mapOf("machine" to machine))
    fun heldWaiting(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupHeldWaiting, mapOf("machine" to machine))

    fun createdWorkspace(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreatedWorkspace)
    val CREATED_WORKSPACE: String get() = createdWorkspace()
    fun createdOn(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreatedOn)
    val CREATED_ON: String get() = createdOn()
    fun createdRename(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreatedRename)
    val CREATED_RENAME: String get() = createdRename()
    fun createdSettings(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreatedSettings)
    val CREATED_SETTINGS: String get() = createdSettings()
    fun createdRenameLabel(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreatedRenameLabel)
    val CREATED_RENAME_LABEL: String get() = createdRenameLabel()
    fun createdRenameFailed(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCreatedRenameFailed)
    val CREATED_RENAME_FAILED: String get() = createdRenameFailed()

    fun cloneCloning(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneCloning)
    val CLONE_CLONING: String get() = cloneCloning()
    fun cloneWaiting(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneWaiting)
    val CLONE_WAITING: String get() = cloneWaiting()
    fun cloneCouldNot(repository: String, why: String, l10n: OrbitL10n = en): String =
        if (why.isEmpty()) l10n.t(Settings.machineSetupCloneCouldNot, mapOf("repository" to repository))
        else l10n.t(Settings.machineSetupCloneCouldNotWhy, mapOf("repository" to repository, "why" to why))
    fun cloneAppRemoved(repository: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupCloneAppRemoved, mapOf("repository" to repository))
    fun cloneInstallOnGithub(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneInstallOnGithub)
    val CLONE_INSTALL_ON_GITHUB: String get() = cloneInstallOnGithub()
    fun cloneSignInExpired(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneSignInExpired)
    val CLONE_SIGN_IN_EXPIRED: String get() = cloneSignInExpired()
    fun cloneReconnect(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneReconnect)
    val CLONE_RECONNECT: String get() = cloneReconnect()
    fun cloneRetry(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneRetry)
    val CLONE_RETRY: String get() = cloneRetry()
    fun cloneRetryFailed(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneRetryFailed)
    val CLONE_RETRY_FAILED: String get() = cloneRetryFailed()
    fun cloneStartsWhenDone(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupCloneStartsWhenDone)
    val CLONE_STARTS_WHEN_DONE: String get() = cloneStartsWhenDone()

    fun startASession(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupStartASession)
    val START_A_SESSION: String get() = startASession()
    fun registerNext(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupRegisterNext)
    val REGISTER_NEXT: String get() = registerNext()

    // Client's own
    fun useApiKey(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupUseApiKey)
    val SETUP_USE_API_KEY: String get() = useApiKey()
    fun pageTitle(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupPageTitle)
    val SETUP_PAGE_TITLE: String get() = pageTitle()
    fun machineEmptyHere(machine: String, l10n: OrbitL10n = en): String =
        l10n.t(Settings.machineSetupMachineEmptyHere, mapOf("machine" to machine))
    fun runnerWorkspacesTap(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupRunnerWorkspacesTap)
    val RUNNER_WORKSPACES_TAP: String get() = runnerWorkspacesTap()
    fun noWorkspacesYet(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNoWorkspacesYet)
    val NO_WORKSPACES_YET: String get() = noWorkspacesYet()
    fun noWorkspacesDetail(l10n: OrbitL10n = en) = l10n.t(Settings.machineSetupNoWorkspacesDetail)
    val NO_WORKSPACES_DETAIL: String get() = noWorkspacesDetail()
}
