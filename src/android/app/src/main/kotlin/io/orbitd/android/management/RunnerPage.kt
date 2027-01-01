package io.orbitd.android.management

import io.orbitd.android.composer.CursorRuntime
import io.orbitd.android.composer.ManagedRunnerIdentity
import io.orbitd.android.composer.ManagedRunnerRunningBuild
import io.orbitd.android.composer.ManagedRunnerUpdateLogic
import io.orbitd.android.composer.ProviderEngines
import io.orbitd.android.core.cards.ClaudeRegion
import io.orbitd.android.core.cards.ClaudeRegionCopy
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.floor

/**
 * The runner list's and pages' rules and words: a port of OrbitKit RunnerAttention, RunnerPageFormat
 * and RunnerPageCopy (themselves the web's runnerAttention.ts / runnerCopy.ts). Pure — the clock and
 * the latest release are inputs — so RunnerPageTest runs the web's runnerAttention.cases.json on it.
 */
internal object RunnerCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val UPDATE_TAG_AVAILABLE: String get() = en.t(Settings.runnerUpdateTagAvailable)
    val UPDATE_TAG_DRAINING: String get() = en.t(Settings.runnerUpdateTagDraining)
    val UPDATE_TAG_RESTARTING: String get() = en.t(Settings.runnerUpdateTagRestarting)
    val UPDATE_TAG_POSTPONED: String get() = en.t(Settings.runnerUpdateTagPostponed)
    fun updateAvailableTitle(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateAvailableTitle, mapOf("version" to version))
    val UPDATE_AVAILABLE_BODY: String get() = en.t(Settings.runnerUpdateAvailableBody)
    fun updateAvailableBodyQuiet(minutes: Int, unit: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerUpdateAvailableBodyQuiet, mapOf("minutes" to minutes, "unit" to unit))
    fun versionInstallsWhenQuiet(minutes: Int, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerVersionInstallsWhenQuiet, mapOf("minutes" to minutes))
    fun quietMinutes(seconds: Int): Int = maxOf(1, Math.round(seconds / 60.0).toInt())
    fun availableBodyQuiet(seconds: Int, l10n: OrbitL10n = en): String = quietMinutes(seconds).let {
        updateAvailableBodyQuiet(it, l10n.t(if (it == 1) Settings.runnerUnitMinute else Settings.runnerUnitMinutes), l10n)
    }
    fun updateDrainingTitle(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateDrainingTitle, mapOf("version" to version))
    fun updateDrainingBody(version: String, since: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerUpdateDrainingBody, mapOf("version" to version, "since" to since))
    val UPDATE_DRAINING_BODY_NO_SINCE: String get() = en.t(Settings.runnerUpdateDrainingBodyNoSince)
    fun updateWaitingForOf(left: Int, of: Int, unit: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerUpdateWaitingForOf, mapOf("left" to left, "of" to of, "unit" to unit))
    fun updateWaitingFor(left: Int, unit: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerUpdateWaitingFor, mapOf("left" to left, "unit" to unit))
    fun updateTurnRunning(duration: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateTurnRunning, mapOf("duration" to duration))
    val UPDATE_UNTITLED_TURN: String get() = en.t(Settings.runnerUpdateUntitledTurn)
    fun updateRestartingTitle(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateRestartingTitle, mapOf("version" to version))
    val UPDATE_RESTARTING_BODY: String get() = en.t(Settings.runnerUpdateRestartingBody)
    fun updateRestartingBodyInterrupted(turns: Int, l10n: OrbitL10n = en) =
        if (turns == 1) l10n.t(Settings.runnerUpdateRestartingBodyOne)
        else l10n.t(Settings.runnerUpdateRestartingBodyMany, mapOf("turns" to turns))
    const val UPDATE_TAG_UPDATED_HOURS = 24
    fun updateUpdatedTitle(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerUpdateUpdatedTitle, mapOf("version" to version))
    fun updateTook(seconds: Int, l10n: OrbitL10n = en): String = when {
        seconds < 60 -> l10n.t(Settings.runnerUpdateTookSeconds, mapOf("seconds" to seconds))
        seconds % 60 == 0 -> l10n.t(Settings.runnerUpdateTookMinutes, mapOf("minutes" to (seconds / 60)))
        else -> l10n.t(Settings.runnerUpdateTookMinutesSeconds, mapOf("minutes" to (seconds / 60), "seconds" to (seconds % 60)))
    }
    fun updateUpdatedBody(took: String?, interruptedTurns: Int, l10n: OrbitL10n = en): String = listOfNotNull(
        took?.let { l10n.t(Settings.runnerUpdateUpdatedTook, mapOf("took" to it)) },
        when {
            interruptedTurns == 1 -> l10n.t(Settings.runnerUpdateResumedOne)
            interruptedTurns > 1 -> l10n.t(Settings.runnerUpdateResumedMany, mapOf("turns" to interruptedTurns))
            else -> null
        },
    ).joinToString(" ")
    fun updatePostponedTitle(version: String, until: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerUpdatePostponedTitle, mapOf("version" to version, "until" to until))
    fun updatePostponedBody(until: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerUpdatePostponedBody, mapOf("until" to until))
    fun versionUpdatingTo(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerVersionUpdatingTo, mapOf("version" to version))
    val ONLINE: String get() = en.t(Settings.runnerOnline)
    val OFFLINE: String get() = en.t(Settings.runnerOffline)
    val MANAGED_NOT_REPORTED: String get() = en.t(Settings.managedRunnerNotReported)
    val MANAGED_RUNNER_LABEL: String get() = en.t(Settings.managedRunnerLabel)
    val MANAGED_RUNNER_KEPT_UP_TO_DATE: String get() = en.t(Settings.managedRunnerKeptUpToDate)
    val MANAGED_RUNNER_UPDATED_BY_ORBIT: String get() = en.t(Settings.managedRunnerUpdatedByOrbit)
    val SEP: String get() = en.t(Settings.runnerLineSeparator)
    val NO_PROVIDER_KEY: String get() = en.t(Settings.runnerEngineNoProviderKey)
    val COULDNT_CHECK: String get() = en.t(Settings.runnerEngineCouldntCheck)
    fun offlineLastSeen(whenText: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerOfflineLastSeen, mapOf("when" to whenText))
    fun location(place: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerLocation, mapOf("place" to place))
    fun locationViaProxy(place: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerLocationViaProxy, mapOf("place" to place))
    fun versionTag(version: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerVersionTag, mapOf("version" to version))
    fun runningOf(active: Int, max: Int, l10n: OrbitL10n = en) = l10n.t(Settings.runnerRunningOf, mapOf("active" to active, "max" to max))
    val LANDING_JOBS: String get() = en.t(Settings.runnerLandingJobs)
    fun queuedCount(queued: Int, l10n: OrbitL10n = en) = l10n.t(Settings.runnerQueuedCount, mapOf("queued" to queued))
    val HOLD_MEMORY_LOW: String get() = en.t(Settings.runnerHoldMemoryLow)
    val HOLD_DISK_LOW: String get() = en.t(Settings.runnerHoldDiskLow)
    val HOLD_UPDATING: String get() = en.t(Settings.runnerHoldUpdating)
    val HOLD_STOPPING: String get() = en.t(Settings.runnerHoldStopping)
    val HOLD_CHECKOUT_BUSY: String get() = en.t(Settings.runnerHoldCheckoutBusy)
    val HOLD_LIMIT_HELD: String get() = en.t(Settings.runnerHoldLimitHeld)
    val HOLD_AT_CAPACITY: String get() = en.t(Settings.runnerHoldAtCapacity)
    fun dialogStatus(active: Int, queued: Int, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerRunningNow, mapOf("active" to active)) +
            if (queued > 0) "${l10n.t(Settings.runnerLineSeparator)}${queuedCount(queued, l10n)}" else ""
    val ADD: String get() = en.t(Settings.runnerAdd)
    val ADD_FOOTER: String get() = en.t(Settings.runnerAddFooter)
    val NEEDS_ATTENTION: String get() = en.t(Settings.runnerNeedsAttention)
    val CAPACITY: String get() = en.t(Settings.runnerCapacity)
    val ENGINES: String get() = en.t(Settings.runnerEngines)
    val WORKSPACES: String get() = en.t(Settings.runnerWorkspaces)
    val ABOUT: String get() = en.t(Settings.runnerAbout)
    val TEAMS = "Teams"
    /** The card's title while the runner is not in the team yet; the team's name once it is. */
    fun teamAddTitle(team: String) = "Add to $team"
    const val TEAM_ADD = "Add"
    const val TEAM_SAVE = "Save"
    const val TEAM_TAKE_BACK = "Take back"
    val MAX_CONCURRENT: String get() = en.t(Settings.runnerMaxConcurrent)
    val MAX_CONCURRENT_HINT: String get() = en.t(Settings.runnerMaxConcurrentHint)
    val EDIT: String get() = en.t(Settings.runnerEdit)
    val DISK: String get() = en.t(Settings.runnerDisk)
    val KEEP_FREE: String get() = en.t(Settings.runnerKeepFree)
    val CAPACITY_FOOTER: String get() = en.t(Settings.runnerCapacityFooter)
    fun gb(amount: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerGb, mapOf("amount" to amount))
    fun diskUsed(used: String, total: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDiskUsed, mapOf("used" to used, "total" to total))
    val RESOURCES: String get() = en.t(Settings.runnerResources)
    val RESOURCES_CPU: String get() = en.t(Settings.runnerResourcesCpu)
    val RESOURCES_MEMORY: String get() = en.t(Settings.runnerResourcesMemory)
    val RESOURCES_LIVE: String get() = en.t(Settings.runnerResourcesLive)
    val RESOURCES_OFFLINE: String get() = en.t(Settings.runnerResourcesOffline)
    val RESOURCES_DISK_ONLY: String get() = en.t(Settings.runnerResourcesDiskOnly)
    val RESOURCES_UPDATE: String get() = en.t(Settings.runnerResourcesUpdate)
    val RESOURCES_NO_READING: String get() = en.t(Settings.runnerResourcesNoReading)
    val RESOURCES_MEMORY_FULL: String get() = en.t(Settings.runnerResourcesMemoryFull)
    fun resourcesLastReading(ago: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerResourcesLastReading, mapOf("ago" to ago))
    fun resourcesPredates(what: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerResourcesPredates, mapOf("what" to what))
    val CPU_ONE_CORE: String get() = en.t(Settings.runnerCpuOneCore)
    fun cpuCores(count: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerCpuCores, mapOf("count" to count))
    fun cpuLoad(load: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerCpuLoad, mapOf("load" to load))
    fun diskFree(free: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDiskFree, mapOf("free" to free))
    val SIGNED_IN: String get() = en.t(Settings.runnerEngineSignedIn)
    val SIGNED_OUT: String get() = en.t(Settings.runnerEngineSignedOut)
    val NOT_INSTALLED: String get() = en.t(Settings.runnerEngineNotInstalled)
    val NO_QUOTA: String get() = en.t(Settings.runnerEngineNoQuota)
    val NO_QUOTA_LIMIT: String get() = en.t(Settings.runnerEngineNoQuotaLimit)
    val SIGN_IN: String get() = en.t(Settings.runnerSignIn)
    val UPDATE_ENGINES_NOW: String get() = en.t(Settings.runnerUpdateEnginesNow)
    val REFRESH_MODEL_LISTS: String get() = en.t(Settings.runnerRefreshModelLists)
    val ENGINES_FOOTER: String get() = en.t(Settings.runnerEnginesFooter)
    val ENGINES_MANAGED_FOOTER: String get() = en.t(Settings.runnerEnginesManagedFooter)
    val ENGINES_OFFLINE_FOOTER: String get() = en.t(Settings.runnerEnginesOfflineFooter)
    val USES_API_KEYS: String get() = en.t(Settings.runnerEngineUsesApiKeys)
    val ADD_KEY: String get() = en.t(Settings.runnerAddKey)
    val DSH_READY: String get() = en.t(Settings.runnerDshReady)
    val DSH_FOOTER: String get() = en.t(Settings.runnerDshFooter)
    val DSH_MANAGED_FOOTER: String get() = en.t(Settings.runnerDshManagedFooter)
    fun enginesChecked(whenText: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnginesChecked, mapOf("when" to whenText))
    fun enginesReported(whenText: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnginesReported, mapOf("when" to whenText))
    fun accountsSignedIn(count: Int, l10n: OrbitL10n = en) = l10n.t(Settings.runnerEngineAccountsSignedIn, mapOf("count" to count))
    fun updateFailed(version: String, whenText: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerEngineUpdateFailed, mapOf("version" to version, "when" to whenText))
    fun dismissUntilNextRelease(engine: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.attentionDismissUntilNextRelease, mapOf("engine" to engine))
    val UPDATE_DISMISS: String get() = en.t(Settings.runnerEngineUpdateDismiss)
    val UPDATE_WARNING_DISMISSED: String get() = en.t(Settings.runnerEngineUpdateWarningDismissed)
    val UPDATE_DISMISS_FAILED: String get() = en.t(Settings.runnerEngineUpdateDismissFailed)
    val FIX_WITH_AGENT: String get() = en.t(Settings.agentFixButton)
    fun agentFixing(workspace: String, l10n: OrbitL10n = en) = l10n.t(Settings.agentFixFixing, mapOf("workspace" to workspace))
    fun agentFixFixed(workspace: String, l10n: OrbitL10n = en) = l10n.t(Settings.agentFixFixed, mapOf("workspace" to workspace))
    val OPEN_SESSION: String get() = en.t(Settings.agentFixOpenSession)
    fun agentFixStarts(workspace: String, engine: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.agentFixStartsIn, mapOf("workspace" to workspace, "engine" to engine))
    fun agentFixSignIn(engine: String, l10n: OrbitL10n = en) = l10n.t(Settings.agentFixSignInAbove, mapOf("engine" to engine))
    fun agentFixSignInOnMachinePage(engine: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.agentFixSignInOnMachinePage, mapOf("engine" to engine))
    val FIX_FAILED: String get() = en.t(Settings.agentFixFailed)
    val WORKTREES: String get() = en.t(Settings.runnerWorkspaceWorktrees)
    fun workspaceRunning(count: Int, l10n: OrbitL10n = en) = l10n.t(Settings.runnerWorkspaceRunning, mapOf("count" to count))
    val ABOUT_NAME: String get() = en.t(Settings.runnerAboutName)
    val ABOUT_HOSTNAME: String get() = en.t(Settings.runnerAboutHostname)
    val ABOUT_VERSION: String get() = en.t(Settings.runnerAboutVersion)
    val ABOUT_RUNS_AS: String get() = en.t(Settings.runnerAboutRunsAs)
    val ABOUT_REPOS_FOLDER: String get() = en.t(Settings.runnerAboutReposFolder)
    val ABOUT_LAST_CHECK_IN: String get() = en.t(Settings.runnerAboutLastCheckIn)
    val ABOUT_REGISTERED: String get() = en.t(Settings.runnerAboutRegistered)
    val ABOUT_LAST_UPDATE: String get() = en.t(Settings.runnerAboutLastUpdate)
    val UPDATE_RUNNER_NOW: String get() = en.t(Settings.runnerUpdateRunnerNow)
    val UPDATE_RUNNER_REQUESTED: String get() = en.t(Settings.runnerUpdateRunnerRequested)
    val ROOT_NO_BYPASS: String get() = en.t(Settings.runnerRootNoBypass)
    val ROTATE_TOKEN: String get() = en.t(Settings.runnerRotateToken)
    val ROTATE_TOKEN_FOOTER: String get() = en.t(Settings.runnerRotateTokenFooter)
    val REMOVE: String get() = en.t(Settings.runnerRemove)
    val REMOVE_FOOTER: String get() = en.t(Settings.runnerRemoveFooterApple)
    fun askAgent(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAskAgent)
    val ASK_AGENT: String get() = askAgent()
    fun askAgentHelp(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAskAgentHelp)
    val ASK_AGENT_HELP: String get() = askAgentHelp()
    fun runYourself(l10n: OrbitL10n = en) = l10n.t(Settings.runnerRunYourself)
    val RUN_YOURSELF: String get() = runYourself()
    fun addLead(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAddLead)
    val ADD_LEAD: String get() = addLead()
    val COPY: String get() = en.t(Settings.runnerCopy)
    val SHARE: String get() = en.t(Settings.runnerShare)
    val WAITING_FOR_NEW: String get() = en.t(Settings.runnerWaitingForNew)
    fun noBrowser(l10n: OrbitL10n = en) = l10n.t(Settings.runnerNoBrowser)
    val NO_BROWSER: String get() = noBrowser()
    fun deviceCode(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceCode)
    val DEVICE_CODE: String get() = deviceCode()
    fun deviceCodePlaceholder(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceCodePlaceholder)
    val DEVICE_CODE_PLACEHOLDER: String get() = deviceCodePlaceholder()
    fun deviceCodeFooter(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceCodeFooter)
    val DEVICE_CODE_FOOTER: String get() = deviceCodeFooter()
    fun approve(l10n: OrbitL10n = en) = l10n.t(Settings.runnerApprove)
    val APPROVE: String get() = approve()
    fun reregister(l10n: OrbitL10n = en) = l10n.t(Settings.runnerReregister)
    val REREGISTER: String get() = reregister()
    fun deny(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeny)
    val DENY: String get() = deny()
    fun deviceApproved(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceApproved)
    val DEVICE_APPROVED: String get() = deviceApproved()
    fun deviceApprovedDetail(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceApprovedDetail, mapOf("name" to name))
    fun deviceDenied(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceDenied)
    val DEVICE_DENIED: String get() = deviceDenied()
    fun deviceDeniedDetail(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceDeniedDetail)
    val DEVICE_DENIED_DETAIL: String get() = deviceDeniedDetail()
    fun deviceNameTaken(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceNameTaken, mapOf("name" to name))
    fun deviceLastOnline(whenText: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDeviceLastOnline, mapOf("when" to whenText))
    fun deviceNameTakenDetail(l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerDeviceNameTakenDetail, mapOf("command" to "orbit register --name <new-name>"))
    val DEVICE_NAME_TAKEN_DETAIL: String get() = deviceNameTakenDetail()
    fun enrollTitle(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollTitle)
    val ENROLL_TITLE: String get() = enrollTitle()
    fun enrollReregisterTitle(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollReregisterTitle)
    val ENROLL_REREGISTER_TITLE: String get() = enrollReregisterTitle()
    fun enrollLead(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollLead)
    val ENROLL_LEAD: String get() = enrollLead()
    fun enrollCodeHint(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollCodeHint)
    val ENROLL_CODE_HINT: String get() = enrollCodeHint()
    fun enrollNote(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollNote)
    val ENROLL_NOTE: String get() = enrollNote()
    fun enrollExpired(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollExpired)
    val ENROLL_EXPIRED: String get() = enrollExpired()
    fun enrollExpiredDetail(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEnrollExpiredDetail)
    val ENROLL_EXPIRED_DETAIL: String get() = enrollExpiredDetail()
    fun installCommandUnix(origin: String) = "curl -fsSL $origin/install.sh | bash"
    fun installCommandWindows(origin: String) = "irm $origin/install.ps1 | iex"
    val WINDOWS_NOTE: String get() = en.t(Settings.runnerWindowsNote)
    val REPAIR: String get() = en.t(Settings.runnerRepair)
    val SET_A_RESERVE: String get() = en.t(Settings.runnerSetAReserve)
    val COPY_COMMAND: String get() = en.t(Settings.runnerCopyCommand)
    const val UPGRADE_COMMAND = "sudo orbit upgrade"
    fun upgradeCommandIn(folder: String) = "sudo $folder/orbit upgrade"
    val UPDATES_TURN_ON: String get() = en.t(Settings.attentionUpdatesTurnOn)
    val NO_CLI_SIGNED_IN_SHORT: String get() = en.t(Settings.attentionNoCliSignedInShort)
    val NO_CLI_SIGNED_IN: String get() = en.t(Settings.attentionNoCliSignedIn)
    fun noCliSignedInDetail(cli: String, l10n: OrbitL10n = en) = l10n.t(Settings.attentionNoCliSignedInDetail, mapOf("cli" to cli))
    fun noCliSignedInDetailMany(clis: String, l10n: OrbitL10n = en) = l10n.t(Settings.attentionNoCliSignedInDetailMany, mapOf("clis" to clis))
    fun namesTwo(first: String, second: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerNamesTwo, mapOf("first" to first, "second" to second))
    val NAMES_COMMA: String get() = en.t(Settings.runnerNamesComma)
}

/** An engine's accounts and Antigravity's Google sign-in, backed by shared `Settings.accountCopy*` / `runner*` catalog keys. */
internal object AccountCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun signInAgain(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopySignInAgain)
    val SIGN_IN_AGAIN: String get() = signInAgain()
    fun signInWithGoogle(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopySignInWithGoogle)
    val SIGN_IN_WITH_GOOGLE: String get() = signInWithGoogle()
    fun renew(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEngineRenew)
    val RENEW: String get() = renew()
    fun accountSignedOutNote(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEngineAccountSignedOutNote)
    val ACCOUNT_SIGNED_OUT_NOTE: String get() = accountSignedOutNote()
    fun keychainUnreadableNote(l10n: OrbitL10n = en) = l10n.t(Settings.runnerEngineKeychainUnreadableNote)
    val KEYCHAIN_UNREADABLE_NOTE: String get() = keychainUnreadableNote()
    fun unitDay(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUnitDay)
    val UNIT_DAY: String get() = unitDay()
    fun unitDays(l10n: OrbitL10n = en) = l10n.t(Settings.runnerUnitDays)
    val UNIT_DAYS: String get() = unitDays()
    fun envKey(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyEnvKey)
    val ENV_KEY: String get() = envKey()
    fun envKeyLine(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyEnvKeyLine)
    val ENV_KEY_LINE: String get() = envKeyLine()
    fun updateRunner(l10n: OrbitL10n = en) = l10n.t(Settings.runnerResourcesUpdate)
    val UPDATE_RUNNER: String get() = updateRunner()
    fun hintUpdate(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyHintUpdate)
    val HINT_UPDATE: String get() = hintUpdate()
    fun googleTermsWarning(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyGoogleTermsWarning)
    val GOOGLE_TERMS_WARNING: String get() = googleTermsWarning()
    fun googleTerms(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyGoogleTerms)
    val GOOGLE_TERMS: String get() = googleTerms()
    const val GOOGLE_TERMS_URL = "https://antigravity.google/terms"
    fun rename(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyRename)
    val RENAME: String get() = rename()
    fun pause(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyPause)
    val PAUSE: String get() = pause()
    fun resumeNow(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyResumeNow)
    val RESUME_NOW: String get() = resumeNow()
    fun changeDuration(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyChangeDuration)
    val CHANGE_DURATION: String get() = changeDuration()
    fun remove(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyRemove)
    val REMOVE: String get() = remove()
    fun addAccount(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyAddAccount)
    val ADD_ACCOUNT: String get() = addAccount()
    fun cancel(l10n: OrbitL10n = en) = l10n.t(Common.cancel)
    val CANCEL: String get() = cancel()
    fun close(l10n: OrbitL10n = en) = l10n.t(Common.close)
    val CLOSE: String get() = close()
    fun enterCode(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyEnterCode)
    val ENTER_CODE: String get() = enterCode()
    fun copyCodeAndOpen(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyCopyCodeAndOpen)
    val COPY_CODE_AND_OPEN: String get() = copyCodeAndOpen()
    fun copy(l10n: OrbitL10n = en) = l10n.t(Settings.runnerCopy)
    val COPY: String get() = copy()
    fun copied(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyCopied)
    val COPIED: String get() = copied()
    fun openPage(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyOpenPage)
    val OPEN_PAGE: String get() = openPage()
    fun pasteTheCode(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyPasteTheCode)
    val PASTE_THE_CODE: String get() = pasteTheCode()
    fun approveThenPaste(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyApproveThenPaste)
    val APPROVE_THEN_PASTE: String get() = approveThenPaste()
    fun submit(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopySubmit)
    val SUBMIT: String get() = submit()
    fun waitingForApproval(l10n: OrbitL10n = en) = l10n.t(Settings.accountCopyWaitingForApproval)
    val WAITING_FOR_APPROVAL: String get() = waitingForApproval()
    fun loginExpires(count: Int, unit: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerEngineLoginExpires, mapOf("count" to count, "unit" to unit))
    fun signedOutAlone(engine: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerEngineSignedOutAlone, mapOf("engine" to engine))
    fun next(account: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerEngineNext, mapOf("account" to account))
}

/** Removing a runner's Default from Orbit and bringing it back, and making an added Claude Code account the Default.
 * Backed by shared `Settings.runnerAccount*` / `runnerDefault*` catalog keys across Web, macOS/iOS, and Android
 * (`RunnerAccountCopyParityTest`). */
internal object RunnerAccountCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    fun removeTitle(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountRemoveTitle, mapOf("name" to name))
    fun removeDetail(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountRemoveDetail)
    val REMOVE_DETAIL: String get() = removeDetail()
    fun defaultRemoveDetail(runner: String, cli: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerDefaultRemoveDetail, mapOf("runner" to runner, "cli" to cli))
    fun removeDetailAutomatic(runner: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerAccountRemoveDetailAutomatic, mapOf("runner" to runner))
    fun removeDetailLast(runner: String, name: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerAccountRemoveDetailLast, mapOf("runner" to runner, "name" to name))
    fun defaultRemovedLine(name: String, dir: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerDefaultRemovedLine, mapOf("name" to name, "dir" to dir))
    fun useAgain(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultUseAgain)
    val USE_AGAIN: String get() = useAgain()
    fun useAgainFailed(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultUseAgainFailed, mapOf("name" to name))
    fun inUseOne(engine: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountInUseOne, mapOf("engine" to engine))
    fun inUseMany(engine: String, count: Int, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerAccountInUseMany, mapOf("engine" to engine, "count" to count))
    fun movingOne(engine: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountMovingOne, mapOf("engine" to engine))
    fun movingMany(engine: String, count: Int, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerAccountMovingMany, mapOf("engine" to engine, "count" to count))
    fun inUseOpen(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountInUseOpen)
    val IN_USE_OPEN: String get() = inUseOpen()
    fun inUseRunning(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountInUseRunning)
    val IN_USE_RUNNING: String get() = inUseRunning()
    fun inUseWaiting(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountInUseWaiting)
    val IN_USE_WAITING: String get() = inUseWaiting()
    fun inUseUntitled(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountInUseUntitled)
    val IN_USE_UNTITLED: String get() = inUseUntitled()

    fun setDefault(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefault)
    val SET_DEFAULT: String get() = setDefault()
    fun setDefaultHint(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultHint)
    val SET_DEFAULT_HINT: String get() = setDefaultHint()
    fun setDefaultOffline(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultOffline)
    val SET_DEFAULT_OFFLINE: String get() = setDefaultOffline()
    fun setDefaultUpdate(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultUpdate)
    val SET_DEFAULT_UPDATE: String get() = setDefaultUpdate()
    fun setDefaultBusy(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultBusy)
    val SET_DEFAULT_BUSY: String get() = setDefaultBusy()
    fun setDefaultTitle(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultTitle, mapOf("name" to name))
    fun setDefaultDetail(name: String, defaultDir: String, defaultName: String, dir: String, runner: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerAccountSetDefaultDetail, mapOf(
            "name" to name,
            "defaultDir" to defaultDir,
            "defaultName" to defaultName,
            "dir" to dir,
            "runner" to runner,
        ))
    fun setDefaultConfirm(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultConfirm)
    val SET_DEFAULT_CONFIRM: String get() = setDefaultConfirm()
    fun settingDefault(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSettingDefault, mapOf("name" to name))
    fun settingDefaultOne(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSettingDefaultOne, mapOf("name" to name))
    fun settingDefaultMany(name: String, count: Int, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerAccountSettingDefaultMany, mapOf("name" to name, "count" to count))
    fun settingDefaultTerminal(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSettingDefaultTerminal)
    val SETTING_DEFAULT_TERMINAL: String get() = settingDefaultTerminal()
    fun setDefaultFailed(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultFailed, mapOf("name" to name))
    fun setDefaultUnchanged(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountSetDefaultUnchanged)
    val SET_DEFAULT_UNCHANGED: String get() = setDefaultUnchanged()
    fun formerDefault(l10n: OrbitL10n = en) = l10n.t(Settings.runnerAccountFormerDefault)
    val FORMER_DEFAULT: String get() = formerDefault()

    fun defaultSignOutTitle(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOutTitle, mapOf("name" to name))
    fun defaultSignOutDetail(runner: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOutDetail, mapOf("runner" to runner))
    fun defaultSignOutTerminal(runner: String, command: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerDefaultSignOutTerminal, mapOf("runner" to runner, "command" to command))
    fun defaultSignOutConfirm(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOutConfirm)
    val DEFAULT_SIGN_OUT_CONFIRM: String get() = defaultSignOutConfirm()
    fun defaultSignOut(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOut)
    val DEFAULT_SIGN_OUT: String get() = defaultSignOut()
    fun defaultSigningOut(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSigningOut)
    val DEFAULT_SIGNING_OUT: String get() = defaultSigningOut()
    fun defaultSignOutRunningOne(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOutRunningOne, mapOf("name" to name))
    fun defaultSignOutRunningMany(count: Int, name: String, l10n: OrbitL10n = en) =
        l10n.t(Settings.runnerDefaultSignOutRunningMany, mapOf("count" to count, "name" to name))
    fun defaultSignOutRunningDetail(l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOutRunningDetail)
    val DEFAULT_SIGN_OUT_RUNNING_DETAIL: String get() = defaultSignOutRunningDetail()
    fun defaultSignOutFailed(name: String, l10n: OrbitL10n = en) = l10n.t(Settings.runnerDefaultSignOutFailed, mapOf("name" to name))
}

/**
 * CodexAccounts: a runner's accounts of an engine that keeps several (Claude Code, Codex, Antigravity, Kimi Code) — whose
 * quota each one reads, which one a new session starts on, and what moves a session between them. Shared by the runner
 * pages and the composer's account rows.
 */
internal object EngineAccounts {
    const val DEFAULT = "default"
    const val AUTOMATIC = "automatic"
    /** What a runner declares once it signs an Antigravity account Orbit names into that account's own Gemini directory. */
    const val ANTIGRAVITY_ACCOUNT_LOGIN = "antigravity-account-login/v1"
    /** The same for Kimi Code: an account Orbit names signs in, on the site the sign-in names, into a KIMI_CODE_HOME of its
     * own rather than Default's. */
    const val KIMI_ACCOUNT_LOGIN = "kimi-account-login/v1"
    /** The same for Cursor CLI: an account Orbit names signs in into a directory of its own (CursorRuntime.ACCOUNT_LOGIN_CAPABILITY). */
    const val CURSOR_ACCOUNT_LOGIN = CursorRuntime.ACCOUNT_LOGIN_CAPABILITY
    private const val NEAR_LIMIT = 90.0
    private const val SHORT_WINDOW_NEAR_LIMIT = 80.0
    private const val SHORT_WINDOW_MINS = 5 * 60

    /** The sessions an account can have before a share counts against it (shared ACCOUNT_SHARE_FLOOR). */
    private const val SHARE_FLOOR = 3

    /** How soon a spent or paused account has to be back to keep its place in the split (shared ACCOUNT_SHARE_HORIZON_MS). */
    private const val SHARE_HORIZON_MS = 5 * 60 * 60_000L
    private const val WEEK_MINS = 7 * 24 * 60
    /** How long a Kimi Code monthly window is, for weighing it against the others (shared MONTH_MINS): longer than any
     * week, which is all its length decides here. */
    private const val MONTH_MINS = 30 * 24 * 60
    /** How long an Antigravity bucket's window is, from agy's own name for it (shared BUCKET_WINDOW_MINS). */
    private val bucketWindowMins = mapOf("5h" to 5 * 60, "weekly" to WEEK_MINS)

    /** The snapshot an engine's accounts read their quota from: the runner's own report, but Antigravity's, which travels
     * with its engine health (Default's buckets beside every other account's under `accounts`). */
    fun usage(engine: String, runner: JsonObject): JsonObject? = if (engine == "antigravity")
        runner.list("engines").firstOrNull { it.str("engine") == engine }?.obj("planUsage")
        else planUsageSnapshot(runner.obj("planUsage"), engine)

    /** What a runner declares when a session there can move to another of its accounts of [engine]: Codex, Claude Code and
     * Kimi Code carry the conversation across; Antigravity's lives in the session's own directory, so a runner that keeps
     * its accounts at all moves one; Cursor CLI's only once a runner can carry it (D5), which none declares yet. */
    fun moveCapability(engine: String) = when (engine) {
        "claude" -> "claude-account-move/v1"; "antigravity" -> ANTIGRAVITY_ACCOUNT_LOGIN; "kimi" -> "kimi-account-move/v1"
        ProviderEngines.CURSOR -> CursorRuntime.ACCOUNT_MOVE_CAPABILITY
        else -> "codex-account-move/v1"
    }

    /** CodexAccounts.automaticOffered (web `automaticOfferedOn`): Automatic is on offer for [engine] where the workspace picked
     * none of its accounts ([pick]), its [env] leaves the account to Orbit, and the runner has two accounts or more to choose between. */
    fun automaticOffered(engine: String, pick: String?, env: JsonObject?, accounts: Int): Boolean =
        accounts >= 2 && pick.isNullOrEmpty() && envLeavesAccount(engine, env)

    /** Whether a workspace's [env] leaves [engine]'s account to Orbit: it selects no other config directory and no key of its own — for
     * Kimi Code, no model of its own either, which only both of its variables together are. */
    fun envLeavesAccount(engine: String, env: JsonObject?): Boolean {
        fun set(key: String) = (env?.get(key) as? JsonPrimitive)?.contentOrNull?.isNotBlank() == true
        if (engine == "kimi" && set("KIMI_MODEL_NAME") && set("KIMI_MODEL_API_KEY")) return false
        val deciding = when (engine) {
            "claude" -> listOf("CLAUDE_CONFIG_DIR", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CODE_OAUTH_TOKEN")
            "antigravity" -> listOf("ORBIT_ANTIGRAVITY_GOOGLE_DIR", "GEMINI_API_KEY")
            "kimi" -> listOf("KIMI_CODE_HOME")
            // A key or token signs Cursor CLI in by itself, and the runner's own variable names the account (shared accountOfEnv).
            ProviderEngines.CURSOR -> listOf(CursorRuntime.ACCOUNT_DIR_VAR, "CURSOR_API_KEY", "CURSOR_AUTH_TOKEN")
            else -> listOf("CODEX_HOME", "CODEX_API_KEY", "OPENAI_API_KEY", "OPENAI_BASE_URL")
        }
        return deciding.none(::set)
    }

    /** One Antigravity bucket as the window it names, for weighing quota against quota: what agy says is left, as the
     * share used every other window speaks in — the share a page shows too (usageRows). */
    fun bucketWindow(bucket: JsonObject): JsonObject = buildJsonObject {
        put("utilization", (1 - (bucket.dbl("remainingFraction") ?: 0.0)) * 100)
        bucket.str("resetTime")?.let { put("resetsAt", it) }
        bucketWindowMins[bucket.str("window")]?.let { put("windowDurationMins", it) }
    }

    /** How long a Cursor CLI period is, from Cursor's own name for it (shared CURSOR_PERIOD_MINS). */
    private val cursorPeriodMins = mapOf("weekly" to WEEK_MINS, "monthly" to MONTH_MINS)

    /**
     * A Cursor CLI account's included usage as the windows the rest of this weighs (shared cursorWindows), each as long as its period
     * when Cursor names one: [limit] when a turn on the account met Cursor's usage limit this period — spent until the included usage
     * resets, or with no reset to go by when none is named after that turn; a limit met before the period began is over — and [reading],
     * the share used, which Cursor reports only above 0 to mean anything. A reading orders accounts and never says one is spent.
     */
    fun cursorWindows(snapshot: JsonObject): Pair<JsonObject?, JsonObject?> {
        val included = snapshot.obj("includedUsage") ?: return null to null
        val mins = cursorPeriodMins[included.str("period")]
        val resets = isoMs(included.str("resetsAt"))
        val reached = isoMs(included.str("limitReachedAt"))
        val starts = isoMs(included.str("startsAt"))
        val limit = if (reached == null || (starts != null && reached < starts)) null else buildJsonObject {
            put("utilization", 100)
            if (resets != null && resets > reached) put("resetsAt", included.str("resetsAt"))
            mins?.let { put("windowDurationMins", it) }
        }
        val allowance = included.dbl("limitCents")?.takeIf { it.isFinite() && it > 0 }
        val remainingCents = included.dbl("remainingCents")?.takeIf { it.isFinite() }
        val usedFromCents = if (allowance != null && remainingCents != null) {
            ((allowance - remainingCents) / allowance * 100).coerceIn(0.0, 100.0)
        } else null
        val used = usedFromCents ?: included.dbl("percentUsed")?.takeIf { it.isFinite() && it > 0 }
        val reading = used?.takeIf { usedFromCents != null || it > 0 }?.let {
            buildJsonObject {
                put("utilization", it)
                if (resets != null) put("resetsAt", included.str("resetsAt"))
                mins?.let { put("windowDurationMins", it) }
            }
        }
        return limit to reading
    }

    /** Every window of one snapshot with its length in minutes: Claude's and Kimi Code's named ones by their names — Kimi's
     * monthly pair both weighed, as shared weighs them — Codex's as reported, Antigravity's buckets as the windows they are, and a Cursor
     * CLI account's usage limit met and its reading, as long as its period (shared windowsWithLength). */
    fun withLength(snapshot: JsonObject): List<Pair<JsonObject, Int?>> = withLength(snapshot, reading = true)

    private fun withLength(snapshot: JsonObject, reading: Boolean): List<Pair<JsonObject, Int?>> {
        val named = listOf("fiveHour" to 5 * 60, "sevenDay" to WEEK_MINS, "sevenDayOpus" to WEEK_MINS, "sevenDaySonnet" to WEEK_MINS,
            "month" to MONTH_MINS, "monthCode" to MONTH_MINS)
            .mapNotNull { (key, mins) -> snapshot.obj(key)?.let { it to (it.int("windowDurationMins") ?: mins) } }
        val cursor = cursorWindows(snapshot)
        val reported = listOfNotNull(snapshot.obj("primary"), snapshot.obj("secondary")) +
            snapshot.list("rateLimits").flatMap { listOfNotNull(it.obj("primary"), it.obj("secondary")) } +
            snapshot.list("buckets").map(::bucketWindow) + listOfNotNull(cursor.first, cursor.second?.takeIf { reading })
        return named + reported.map { it to it.int("windowDurationMins") }
    }

    fun windows(snapshot: JsonObject): List<JsonObject> = withLength(snapshot).map { it.first }

    /** The windows that can say an account is spent (shared windowsOf): every one but a Cursor CLI reading, which only orders accounts. */
    private fun spendingWindows(snapshot: JsonObject): List<JsonObject> = withLength(snapshot, reading = false).map { it.first }

    private fun resetMs(window: JsonObject) = isoMs(window.str("resetsAt"))
    private fun used(window: JsonObject) = window.dbl("utilization") ?: 0.0

    /** Any window nearly spent and not past its reset: 80% of one of five hours or less, 90% of a longer one. */
    fun nearlySpent(snapshot: JsonObject, nowMs: Long) = withLength(snapshot).any { (window, mins) ->
        val open = resetMs(window)?.let { it <= nowMs } != true
        open && used(window) >= (if (mins != null && mins <= SHORT_WINDOW_MINS) SHORT_WINDOW_NEAR_LIMIT else NEAR_LIMIT)
    }

    /** When what an account has left goes to waste: the reset of its longest window — or, when none says how long it
     * is, the latest reset. Infinity when no window names a reset ahead. */
    fun expiresAt(snapshot: JsonObject, nowMs: Long): Double {
        val ahead = withLength(snapshot).mapNotNull { (window, mins) -> resetMs(window)?.takeIf { it > nowMs }?.let { mins to it } }
        val longest = ahead.maxOfOrNull { it.first ?: -1 } ?: return Double.POSITIVE_INFINITY
        val pick = if (longest >= 0) ahead.filter { (it.first ?: -1) == longest } else ahead
        return pick.maxOfOrNull { it.second.toDouble() } ?: Double.POSITIVE_INFINITY
    }

    /**
     * CodexAccounts.toStartOn: which account a new session with none picked starts on — the one whose quota would go to
     * waste first. Signed-out accounts are no candidates; one with a spent window, or paused by hand, waits until it frees
     * up; one nearly spent comes after the rest; then the soonest-expiring, then the roomiest by its tightest window; ties
     * go to Default, then the lower id. Every candidate held: the one that frees up first. Null with fewer than two.
     *
     * Where the server counted the sessions (`activeSessions`), the first of that order that can run, is not nearly spent and has
     * less than its share is taken instead: an even split over the accounts back within five hours, never below three (shared
     * accountShare).
     *
     * With [defaultRemoved] — the owner removed this engine's Default from Orbit (shared accountToStartOn's option) — Default is no
     * candidate, and the choice is among the accounts that remain, the only one included; with every one of them signed out, the first
     * by id, whose sign-in the session waits on. Null only when none remains.
     *
     * With [model], an Antigravity account is weighed only by the buckets that model spends.
     */
    fun toStartOn(accounts: List<JsonObject>, usage: JsonObject?, nowMs: Long, defaultRemoved: Boolean = false, model: String? = null): String? {
        val pool = if (defaultRemoved) accounts.filter { it.str("id") != DEFAULT } else accounts
        if (pool.size < (if (defaultRemoved) 1 else 2)) return null
        class Candidate(val id: String, val nearLimit: Boolean, val expiresAt: Double, val tightest: Double, val spentUntil: Double?,
            val activeSessions: Int?)
        val candidates = pool.filter { it.str("auth") != "no" }.map { account ->
            val own = accountSnapshot(usage, account.text("id"))?.let { snapshot ->
                if (snapshot.str("provider") != "antigravity" || "buckets" !in snapshot || model.isNullOrBlank()) snapshot
                else JsonObject(snapshot + ("buckets" to JsonArray(RunnerPage.antigravitySpentBuckets(snapshot.list("buckets"), model))))
            }
            val windows = own?.let(::windows).orEmpty()
            val spent = own?.let(::spendingWindows).orEmpty().filter { window -> resetMs(window)?.let { it <= nowMs } != true && used(window) >= 100 }
            var spentUntil = spent.maxOfOrNull { resetMs(it)?.toDouble() ?: Double.POSITIVE_INFINITY }
            isoMs(account.str("pausedUntil"))?.takeIf { it > nowMs }?.let { pause -> spentUntil = maxOf(pause.toDouble(), spentUntil ?: 0.0) }
            Candidate(account.text("id"), own?.let { nearlySpent(it, nowMs) } ?: false, own?.let { expiresAt(it, nowMs) } ?: Double.POSITIVE_INFINITY,
                windows.maxOfOrNull(::used) ?: Double.POSITIVE_INFINITY, spentUntil, account.int("activeSessions"))
        }
        val byId = compareBy<Candidate> { it.id != DEFAULT }.thenBy { it.id }
        val usable = candidates.filter { it.spentUntil == null }
        if (usable.isNotEmpty()) {
            val ranked = usable.sortedWith(compareBy<Candidate> { it.nearLimit }.thenBy { it.expiresAt }.thenBy { it.tightest }.then(byId))
            if (candidates.any { it.activeSessions != null }) {
                val total = candidates.sumOf { it.activeSessions ?: 0 } + 1
                val horizon = (nowMs + SHARE_HORIZON_MS).toDouble()
                val sharing = candidates.count { (it.spentUntil ?: 0.0) <= horizon }.coerceAtLeast(1)
                val share = maxOf(SHARE_FLOOR, (total + sharing - 1) / sharing)
                ranked.firstOrNull { !it.nearLimit && (it.activeSessions ?: 0) < share }?.let { return it.id }
            }
            return ranked.first().id
        }
        return candidates.sortedWith(compareBy<Candidate> { it.spentUntil ?: 0.0 }.then(byId)).firstOrNull()?.id
            ?: if (defaultRemoved) pool.map { it.text("id") }.sorted().first() else null
    }
}

internal data class AttentionAction(val kind: String, val engine: String? = null, val workspaceId: String? = null, val command: String? = null)

/** One RunnerAttentionItem: kind/tone are the case file's raw values; resetsAt and names feed the page's formatting. */
internal data class AttentionItem(val kind: String, val tone: String, val short: String, val title: String, val detail: String,
    val action: AttentionAction? = null, val resetsAt: String? = null, val names: List<String> = emptyList())

/** A runner's `agentFix` (GET /runners, RunnerAgentFix in src/shared/src/dto.ts): where a press of Fix with an agent starts its session —
 * the machine's most recently used workspace, on that workspace's engine — or why it can't ([blockedCode] offline, noWorkspace,
 * engineSignedOut, with the server's own [blockedMessage]), and the warnings an agent is fixing now. */
internal data class AgentFix(val workspaceId: String?, val workspaceName: String?, val engine: String?, val engineName: String?,
    val blockedCode: String?, val blockedMessage: String?, val fixing: List<AgentFixing>, val handled: List<AgentFixHandled> = emptyList())

/** An open session a press started, on one warning: [engine] for engineNotUpdating and installFailed, null for cannotSelfUpdate. */
internal data class AgentFixing(val kind: String, val engine: String?, val sessionId: String, val workspaceId: String, val workspaceName: String)

/** The latest agent a warning was handed to once its session is over: a transcript's history row shows what was done with it. */
internal data class AgentFixHandled(val kind: String, val engine: String?, val sessionId: String, val workspaceId: String,
    val workspaceName: String, val status: String)

/** What the transcript's missing-bubblewrap warning draws (web `sandboxFixView`): the button and where its session runs, the reason none
 * can start, the agent at work, or the one that already finished with that row — a transcript is history, so it offers no second agent. */
internal sealed interface SandboxFixView {
    data class Ready(val line: String?) : SandboxFixView
    data class Blocked(val line: String) : SandboxFixView
    data class Fixing(val fixing: AgentFixing) : SandboxFixView
    data class Handled(val sessionId: String, val workspaceName: String) : SandboxFixView
}

/** What one warning draws for Fix with an agent: the session at work on it ([fixing], in the button's place), or the button — disabled
 * while [enabled] is false — with the grey [line] under it, if any. */
internal data class AgentFixView(val fixing: AgentFixing?, val enabled: Boolean, val line: String?)

internal data class RunnerDisk(val freeBytes: Long, val totalBytes: Long, val usedPercent: Int)

/** One quota window. [remaining]: a row whose percent says what is left (Cursor's included allowance); `utilization`
 * stays the share used every other window speaks in. [headline] replaces the percent text when set (Cursor "$12.34 left"). */
internal data class UsageRow(
    val key: String,
    val label: String,
    val groupLabel: String?,
    val window: JsonObject,
    val remaining: Boolean = false,
    val headline: String? = null,
) {
    val utilization get() = window.dbl("utilization") ?: 0.0
    val percent get() = Math.round(if (remaining) 100 - utilization else utilization).toInt().coerceIn(0, 100)
    /** At or past 90% used, judged on the reading rather than its rounding. */
    val nearLimit get() = utilization >= 90
    /** Nothing left of the window. Its gauge is drawn full and red whichever way the row counts: a row at 0% remaining
     * would otherwise be an empty track that reads as no data (iOS `PlanUsageRow.spent`). */
    val spent get() = utilization >= 100
    /** How much of the gauge is filled: all of it once spent. */
    val gaugeFraction get() = if (spent) 1f else percent / 100f
    /** What the gauge's number says: Cursor's dollar remaining when named, else the percent. */
    val reading get() = headline ?: "$percent%${if (remaining) " remaining" else ""}"
}

internal fun JsonObject.str(name: String): String? = (this[name] as? JsonPrimitive)?.contentOrNull
internal fun JsonObject.int(name: String): Int? = (this[name] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()?.toInt()
internal fun JsonObject.long(name: String): Long? = (this[name] as? JsonPrimitive)?.contentOrNull?.let { it.toLongOrNull() ?: it.toDoubleOrNull()?.toLong() }
internal fun JsonObject.dbl(name: String): Double? = (this[name] as? JsonPrimitive)?.contentOrNull?.toDoubleOrNull()
internal fun JsonObject.bool(name: String): Boolean? = (this[name] as? JsonPrimitive)?.booleanOrNull
internal fun JsonObject.obj(name: String): JsonObject? = this[name] as? JsonObject
internal fun JsonObject.strings(name: String): List<String> = (this[name] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.orEmpty()

/** An ISO time as epoch milliseconds, as Date.parse reads the server's timestamps. */
internal fun isoMs(iso: String?): Long? {
    if (iso.isNullOrBlank()) return null
    return runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
        ?: runCatching { OffsetDateTime.parse(iso).toInstant().toEpochMilli() }.getOrNull()
}

internal object RunnerPage {
    private val en = OrbitL10n(UiLanguage.EN)
    const val OFFLINE_AFTER_MS = 90_000L
    private const val MINUTE = 60_000L
    private const val HOUR = 60 * MINUTE
    private const val DAY = 24 * HOUR
    private const val MIB = 1024L * 1024
    private const val GIB = 1024 * MIB
    private const val STALE_UPDATE_MS = 7 * DAY
    /** Keep Free's choices: what PATCH /runners/:id sends as minFreeDiskMb, and what the picker says. */
    fun keepFreeTiers(l10n: OrbitL10n = en) = listOf<Pair<Int?, String>>(null to l10n.t(Settings.runnerKeepFreeOff),
        10_240 to l10n.t(Settings.runnerKeepFree10Gb), 20_480 to l10n.t(Settings.runnerKeepFree20Gb), 51_200 to l10n.t(Settings.runnerKeepFree50Gb))
    val KEEP_FREE_TIERS: List<Pair<Int?, String>> get() = keepFreeTiers()
    /** The engines a runner reports on, in the page's order, with each CLI's own name. Cursor CLI's row comes after them all
     * ([engines]), where a machine draws it at all. */
    val engineOrder = listOf("claude", "codex", "kimi", "opencode", "antigravity", "dsh", ProviderEngines.GROK, ProviderEngines.PI)
    /** The engines Orbit signs in on a runner (LoginEngine), in the Engines list's order. */
    val loginEngines = listOf("claude", "codex", "kimi", "antigravity", ProviderEngines.CURSOR, ProviderEngines.GROK)
    private val loginNames = mapOf("claude" to "Claude", "codex" to "Codex", "kimi" to "Kimi", "antigravity" to "Antigravity",
        ProviderEngines.CURSOR to ProviderEngines.cliName(ProviderEngines.CURSOR),
        ProviderEngines.GROK to ProviderEngines.cliName(ProviderEngines.GROK))
    /** A login CLI as the item for a machine with none signed in lists it (OrbitKit LoginEngine.displayName): by its own name, but
     * Antigravity's as the sign-in sentences say it. */
    private val loginCliNames = loginEngines.associateWith { if (it == "antigravity") loginNames.getValue(it) else ProviderEngines.cliName(it) }
    /** Antigravity's buckets by the label usageRows gives the window agy names for each. */
    private val antigravityWindows = mapOf("5-hour" to Settings.runnerQuotaFiveHour, "Weekly" to Settings.runnerQuotaWeekly)
    private val stuckIn = mapOf("unmerged" to Settings.runnerGitConflict, "merge" to Settings.runnerGitMerge, "rebase" to Settings.runnerGitRebase,
        "cherry-pick" to Settings.runnerGitCherryPick, "revert" to Settings.runnerGitRevert)
    private val claudeWindows = mapOf("fiveHour" to Settings.runnerQuotaFiveHour, "sevenDay" to Settings.runnerQuotaWeekly,
        "sevenDayOpus" to Settings.runnerQuotaWeeklyOpus, "sevenDaySonnet" to Settings.runnerQuotaWeeklySonnet)
    private val codexWindows = listOf("5h limit" to Settings.runnerQuotaFiveHour, "Daily limit" to Settings.runnerQuotaDaily,
        "Weekly limit" to Settings.runnerQuotaWeekly, "Monthly limit" to Settings.runnerQuotaMonthly, "Annual limit" to Settings.runnerQuotaAnnual)

    /** Each engine by its CLI's own product name (ENGINE_CLI_NAMES), the one every engine list, title and pin says. */
    fun engineName(engine: String) = ProviderEngines.cliName(engine)
    fun loginCliName(engine: String) = loginCliNames[engine] ?: engineName(engine)
    /** The engines whose CLI keeps a login per directory, so one machine holds several accounts of them (shared
     * ACCOUNT_ENGINES): an Antigravity account is a Google sign-in in a Gemini directory of its own, a Kimi Code account a
     * KIMI_CODE_HOME of its own. */
    fun keepsAccounts(engine: String) = engine == "claude" || engine == "codex" || engine == "antigravity" || engine == "kimi" ||
        engine == ProviderEngines.CURSOR
    fun isLoginEngine(engine: String) = engine in loginEngines

    // version
    private fun versionParts(version: String): List<Int> = version.trim().removePrefix("v").removePrefix("V")
        .split('.').map { part -> if (part.isNotEmpty() && part.all { it in '0'..'9' }) part.toIntOrNull() ?: 0 else 0 }

    fun compareRunnerVersions(a: String, b: String): Int {
        val x = versionParts(a); val y = versionParts(b)
        for (index in 0 until maxOf(x.size, y.size)) {
            val difference = x.getOrElse(index) { 0 } - y.getOrElse(index) { 0 }
            if (difference != 0) return if (difference < 0) -1 else 1
        }
        return 0
    }

    /** The newest release anyone can see: <origin>/dl/version.json, or any of the account's runners. */
    fun latestRunnerVersion(published: String?, versions: List<String?>): String? {
        var latest: String? = null
        for (candidate in listOf(published) + versions) {
            val version = candidate?.trim()?.takeIf { it.isNotEmpty() } ?: continue
            if (latest != null && compareRunnerVersions(version, latest) <= 0) continue
            latest = version
        }
        return latest
    }

    /** The workspaces attached to this runner, primary or not, each read as it stands there: a workspace's top-level folder, disk and
     * checkout are its primary machine's, and each attached machine's own folder and disk are in `machines` (web's workspacesOnRunner). */
    fun workspacesOnRunner(runnerId: String, workspaces: List<JsonObject>): List<JsonObject> = workspaces.mapNotNull { workspace ->
        if (ObjectId.same(workspace.text("runnerId"), runnerId)) return@mapNotNull workspace
        val machine = workspace.list("machines").firstOrNull { ObjectId.same(it.text("runnerId"), runnerId) } ?: return@mapNotNull null
        JsonObject(workspace + listOf("workDir", "workDirFreeBytes", "workDirTotalBytes").associateWith { machine[it] ?: JsonNull } +
            ("repoHealth" to JsonNull))
    }

    // disk
    /** The tightest filesystem its workspaces report, de-duplicated by (free, total). */
    fun runnerDisk(workspaces: List<JsonObject>): RunnerDisk? {
        val seen = mutableSetOf<String>()
        var tightest: RunnerDisk? = null
        for (workspace in workspaces) {
            val free = workspace.long("workDirFreeBytes")?.takeIf { it >= 0 } ?: continue
            val total = workspace.long("workDirTotalBytes")?.takeIf { it > 0 } ?: continue
            if (!seen.add("$free/$total")) continue
            if (tightest != null && tightest.freeBytes <= free) continue
            val used = Math.round((total.toDouble() - free.toDouble()) / total.toDouble() * 100).toInt()
            tightest = RunnerDisk(free, total, used.coerceIn(0, 100))
        }
        return tightest
    }

    /** Bytes in GB the way df -h counts them: whole from 10 GB up, one decimal below. */
    fun formatDiskGb(bytes: Long): String {
        val gb = bytes.toDouble() / GIB
        if (gb >= 10) return Math.round(gb).toString()
        val tenths = Math.round(gb * 10).toInt()
        if (tenths >= 100) return "10"
        return "${tenths / 10}.${tenths % 10}"
    }

    fun keepFreeValue(mb: Int?): Int? = mb?.takeIf { it > 0 }
    fun keepFreeLabel(mb: Int?, l10n: OrbitL10n = en): String {
        val value = keepFreeValue(mb)
        return keepFreeTiers(l10n).firstOrNull { it.first == value }?.second ?: RunnerCopy.gb(formatDiskGb((value ?: 0) * MIB), l10n)
    }
    fun keepFreeChoices(mb: Int?, l10n: OrbitL10n = en): List<Pair<Int?, String>> {
        val tiers = keepFreeTiers(l10n)
        val current = keepFreeValue(mb) ?: return tiers
        return if (tiers.any { it.first == current }) tiers else tiers + (current to keepFreeLabel(current, l10n))
    }
    fun diskUsedLine(disk: RunnerDisk, l10n: OrbitL10n = en) =
        RunnerCopy.diskUsed(formatDiskGb(disk.totalBytes - disk.freeBytes), formatDiskGb(disk.totalBytes), l10n)
    /** The disk bar turns amber at 90% used, or once what is free is under the Keep Free reserve. */
    fun diskIsTight(disk: RunnerDisk, minFreeDiskMb: Int?): Boolean =
        disk.usedPercent >= 90 || keepFreeValue(minFreeDiskMb)?.let { disk.freeBytes < it * MIB } == true

    // time
    /** `just now`, `5m ago`, `3h ago`, `14d ago`. */
    fun ago(iso: String?, nowMs: Long, l10n: OrbitL10n = en): String {
        val then = isoMs(iso) ?: return l10n.t(Settings.deepseekAgoJustNow)
        val difference = nowMs - then
        return when {
            difference < MINUTE -> l10n.t(Settings.deepseekAgoJustNow)
            difference < HOUR -> l10n.t(Projects.runnerMinutesAgoShort, mapOf("count" to difference / MINUTE))
            difference < DAY -> l10n.t(Projects.runnerHoursAgoShort, mapOf("count" to difference / HOUR))
            else -> l10n.t(Projects.runnerDaysAgoShort, mapOf("count" to difference / DAY))
        }
    }

    /** What an engine row says about being kept current; warn means only a person can say why. [pinned]: an engine Orbit keeps on one
     * build rather than the newest (Cursor CLI, whose version a runner release moves) — its routine note says so, since "checked" alone
     * would read as "and it is the latest" (web `updateNoteOf`'s `pinned`). */
    fun updateNoteOf(update: JsonObject?, nowMs: Long, pinned: Boolean = false, dismissed: String? = null, l10n: OrbitL10n = en): Pair<String, String>? {
        val note = undismissedUpdateNoteOf(update, nowMs, pinned, l10n)
        // Dismissed until the next release (engineUpdateDismissedFor): while the release it was dismissed against is still the latest, the
        // warning goes quiet — no card, no warning, out of Needs Attention — but the drift stays on the version line. A newer latest no
        // longer matches, and warns again.
        if (note?.first == "warn" && !dismissed.isNullOrEmpty() && update?.str("latest") == dismissed) {
            return "quiet" to "${note.second}${l10n.t(Settings.runnerEngineUpdateWarningDismissed)}"
        }
        return note
    }

    /** The release this [engine]'s update warning was dismissed against on this [runner] (runner.engineUpdateDismissals, POST
     * runners/:id/engines/:engine/update-warning/dismiss), or null — an older server sends none. */
    fun engineUpdateDismissedFor(runner: JsonObject, engine: String?): String? =
        engine?.let { runner.obj("engineUpdateDismissals")?.str(it) }?.takeIf { it.isNotEmpty() }

    /** Whether this engine's update warning offers Dismiss until its next release: a warning against a known latest, on a runner online. */
    fun offersUpdateDismiss(runner: JsonObject, engine: String, nowMs: Long): Boolean {
        val health = engineHealth(runner, engine)?.takeIf { it.bool("installed") == true } ?: return false
        if (isOffline(runner, nowMs)) return false
        val update = health.obj("update") ?: return false
        if (update.str("latest").isNullOrEmpty()) return false
        return updateNoteOf(update, nowMs, dismissed = engineUpdateDismissedFor(runner, engine))?.first == "warn"
    }

    /** POST, no body: the server records the engine's current update.latest as dismissed and answers `{engine, latest}`. */
    fun updateDismissPath(runner: String, engine: String) = "runners/$runner/engines/$engine/update-warning/dismiss"

    // Fix with an agent

    /** The runner's agentFix, or null — an older server sends none, and then no warning draws the button. */
    fun agentFixOf(runner: JsonObject): AgentFix? {
        val fix = runner.obj("agentFix") ?: return null
        val blocked = fix.obj("blocked")
        return AgentFix(fix.str("workspaceId"), fix.str("workspaceName"), fix.str("engine"), fix.str("engineName"),
            blocked?.str("code"), blocked?.str("message"),
            fix.list("fixing").mapNotNull { entry ->
                AgentFixing(entry.str("kind") ?: return@mapNotNull null, entry.str("engine"), entry.str("sessionId") ?: return@mapNotNull null,
                    entry.str("workspaceId").orEmpty(), entry.str("workspaceName").orEmpty())
            },
            fix.list("handled").mapNotNull { entry ->
                AgentFixHandled(entry.str("kind") ?: return@mapNotNull null, entry.str("engine"), entry.str("sessionId") ?: return@mapNotNull null,
                    entry.str("workspaceId").orEmpty(), entry.str("workspaceName").orEmpty(), entry.str("status").orEmpty())
            })
    }

    /** The transcript's missing-bubblewrap warning (docs/mocks/codex-sandbox-fix-with-agent): nil from an older server, which sends no
     * `agentFix`. The handled line comes before the button, so a history row already handed to an agent offers no second one. */
    fun sandboxFixView(runner: JsonObject?, l10n: OrbitL10n = en): SandboxFixView? {
        val fix = runner?.let(::agentFixOf) ?: return null
        agentFixing(fix, "sandboxMissing", "codex")?.let { return SandboxFixView.Fixing(it) }
        fix.handled.firstOrNull { it.kind == "sandboxMissing" && it.engine == "codex" }?.let {
            return SandboxFixView.Handled(it.sessionId, it.workspaceName)
        }
        fix.blockedCode?.let { code ->
            val signIn = if (code == "engineSignedOut") RunnerCopy.agentFixSignInOnMachinePage(fix.engineName ?: engineName(fix.engine.orEmpty()), l10n) else ""
            return SandboxFixView.Blocked(fix.blockedMessage.orEmpty() + signIn)
        }
        val starts = fix.workspaceName?.let { RunnerCopy.agentFixStarts(it, fix.engineName ?: engineName(fix.engine.orEmpty()), l10n) }
        return SandboxFixView.Ready(starts)
    }

    /** The open session at work on this warning: the same kind and, but for the machine's own (cannotSelfUpdate, engineUpdateFailed),
     * the same engine. */
    fun agentFixing(fix: AgentFix, kind: String, engine: String?): AgentFixing? =
        fix.fixing.firstOrNull { it.kind == kind && (kind == "cannotSelfUpdate" || kind == "engineUpdateFailed" || it.engine == engine) }

    /** A Needs Attention card's Fix with an agent: only an engine that won't update and a runner that can't update itself — work on the
     * machine — and nothing at all while it is offline. Blocked otherwise, the button stays, disabled, over the server's reason. */
    fun agentFixOnCard(runner: JsonObject, item: AttentionItem): AgentFixView? {
        if (item.kind != "engineNotUpdating" && item.kind != "cannotSelfUpdate") return null
        val fix = agentFixOf(runner) ?: return null
        if (fix.blockedCode == "offline") return null
        val engine = if (item.kind == "engineNotUpdating") item.action?.engine ?: return null else null
        agentFixing(fix, item.kind, engine)?.let { return AgentFixView(it, enabled = false, line = null) }
        return AgentFixView(null, enabled = fix.blockedCode == null, line = fix.blockedMessage?.takeIf { fix.blockedCode != null })
    }

    /** An engine's Install failed panel: the button with a line saying where the session starts, or, blocked — offline too — why not; a
     * signed-out engine's reason adds that its sign-in is on the rows above. */
    fun agentFixOnInstall(runner: JsonObject, engine: String, l10n: OrbitL10n = en): AgentFixView? {
        val fix = agentFixOf(runner) ?: return null
        return agentFixOnPanel(fix, "installFailed", engine, l10n)
    }

    /** Under an Update Engines Now report (docs/mocks/engine-update-fix-with-agent/03-mobile.png): only while the finished run has a
     * failed line, drawn red; then as on an Install failed panel, the engine rows being above it here too. */
    fun agentFixOnUpdate(runner: JsonObject, l10n: OrbitL10n = en): AgentFixView? {
        val fix = agentFixOf(runner) ?: return null
        if (updateRelayLines(runner.obj("install")).none { it.failed }) return null
        return agentFixOnPanel(fix, "engineUpdateFailed", null, l10n)
    }

    private fun agentFixOnPanel(fix: AgentFix, kind: String, engine: String?, l10n: OrbitL10n): AgentFixView {
        agentFixing(fix, kind, engine)?.let { return AgentFixView(it, enabled = false, line = null) }
        if (fix.blockedCode != null) {
            val signIn = if (fix.blockedCode == "engineSignedOut") RunnerCopy.agentFixSignIn(fix.engineName ?: engineName(fix.engine.orEmpty()), l10n) else ""
            return AgentFixView(null, enabled = false, line = (fix.blockedMessage.orEmpty() + signIn).ifEmpty { null })
        }
        val starts = fix.workspaceName?.let { RunnerCopy.agentFixStarts(it, fix.engineName ?: engineName(fix.engine.orEmpty()), l10n) }
        return AgentFixView(null, enabled = true, line = starts)
    }

    /** POST runners/:id/attention/:kind/fix answers the session it started: {sessionId, workspaceId, workspaceName, title}. */
    fun agentFixPath(runner: String, kind: String) = "runners/$runner/attention/$kind/fix"

    /** Its body: the engine for engineNotUpdating and installFailed; for cannotSelfUpdate the newest runner release this client knows;
     * nothing for engineUpdateFailed. */
    fun agentFixBody(kind: String, engine: String?, latest: String?) = buildJsonObject {
        if (kind == "cannotSelfUpdate") latest?.takeIf { it.isNotEmpty() }?.let { put("latest", it) }
        else if (kind != "engineUpdateFailed") engine?.let { put("engine", it) }
    }

    private fun undismissedUpdateNoteOf(update: JsonObject?, nowMs: Long, pinned: Boolean, l10n: OrbitL10n): Pair<String, String>? {
        update ?: return null
        if (update.str("status") == "skipped") return "quiet" to l10n.t(Projects.runnerEngineNotAutoUpdated)
        val latest = update.str("latest")?.takeIf { it.isNotEmpty() }
        isoMs(update.str("behindSince"))?.let { behindSince ->
            val behind = nowMs - behindSince
            if (behind > STALE_UPDATE_MS) {
                val days = maxOf(1, floor(behind.toDouble() / DAY).toInt())
                return "warn" to (latest?.let { l10n.t(Projects.runnerEngineDaysBehindVersion, mapOf("days" to days, "version" to it)) }
                    ?: l10n.t(Projects.runnerEngineDaysBehind, mapOf("days" to days)))
            }
            return "quiet" to when {
                update.str("status") == "failed" -> l10n.t(Projects.runnerEngineUpdateRetrying)
                latest != null -> RunnerCopy.versionUpdatingTo(latest, l10n)
                else -> l10n.t(Projects.runnerEngineUpdatePending)
            }
        }
        val lastOk = isoMs(update.str("okAt"))
        if (lastOk != null && nowMs - lastOk <= STALE_UPDATE_MS) {
            if (update.str("status") == "failed") return "quiet" to l10n.t(Projects.runnerEngineUpdateRetrying)
            val key = if (update.str("status") == "checked") { if (pinned) Projects.runnerEnginePinnedCheckedAgo else Projects.runnerEngineCheckedAgo }
                else if (pinned) Projects.runnerEnginePinnedUpdatedAgo else Projects.runnerEngineUpdatedAgo
            return "quiet" to l10n.t(key, mapOf("ago" to ago(update.str("at").orEmpty(), nowMs, l10n)))
        }
        lastOk ?: return "warn" to l10n.t(Projects.runnerEngineNeverUpdated)
        return "warn" to l10n.t(Projects.runnerEngineNotUpdatedIn, mapOf("days" to maxOf(1, (nowMs - lastOk) / DAY)))
    }

    // offline
    fun isOffline(runner: JsonObject, nowMs: Long): Boolean {
        if (runner.bool("online") == false) return true
        val seen = isoMs(runner.str("lastHeartbeatAt")) ?: return runner.bool("online") != true
        return nowMs - seen > OFFLINE_AFTER_MS
    }

    private fun offlineFor(ms: Long, l10n: OrbitL10n): String {
        fun offline(count: Long, one: String, many: String) =
            l10n.t(Settings.attentionOfflineFor, mapOf("count" to count, "unit" to l10n.t(if (count == 1L) one else many)))
        return when {
            ms >= DAY -> offline(ms / DAY, Settings.runnerUnitDay, Settings.runnerUnitDays)
            ms >= HOUR -> offline(ms / HOUR, Settings.runnerUnitHour, Settings.runnerUnitHours)
            else -> offline(maxOf(1, ms / MINUTE), Settings.runnerUnitMinute, Settings.runnerUnitMinutes)
        }
    }

    private fun offlineItem(runner: JsonObject, nowMs: Long, l10n: OrbitL10n): AttentionItem {
        val sessions = runner.int("activeSessions") ?: 0
        val waiting = when { sessions == 1 -> l10n.t(Settings.attentionOfflineOneSessionWaits)
            sessions > 1 -> l10n.t(Settings.attentionOfflineSessionsWait, mapOf("count" to sessions)); else -> null }
        val wake = l10n.t(Settings.attentionOfflineWake)
        return AttentionItem("offline", "idle", l10n.t(Settings.runnerOffline),
            isoMs(runner.str("lastHeartbeatAt"))?.let { offlineFor(maxOf(0, nowMs - it), l10n) } ?: l10n.t(Settings.attentionNeverCheckedIn),
            waiting?.let { "$it $wake" } ?: wake)
    }

    // the rules
    private fun namesPhrase(names: List<String>, l10n: OrbitL10n) = when {
        names.size == 2 -> RunnerCopy.namesTwo(names[0], names[1], l10n)
        names.size > 2 -> l10n.t(Settings.runnerNamesMore, mapOf("first" to names[0], "others" to names.size - 1))
        else -> names.firstOrNull().orEmpty()
    }

    /** The workspaces whose sessions run on this engine's own sign-in on this machine: the engine is theirs and so is its credential.
     * One that runs the engine on a key (Claude Code on a DeepSeek key) does not depend on the sign-in at all. */
    private fun workspacesOn(workspaces: List<JsonObject>, engine: String) =
        workspaces.filter { it.str("lastProvider") == engine && (it.str("lastEngine") ?: engine) == engine }.map { it.text("name") }

    private fun engineHealth(runner: JsonObject, engine: String) =
        (runner["engines"] as? JsonArray)?.filterIsInstance<JsonObject>()?.firstOrNull { it.str("engine") == engine }

    /** A workspace whose sessions run on a key or a pool of the account's, which needs no sign-in on this machine: a lastProvider that
     * is a login engine is that engine's sign-in here, and none (null, blank) says nothing either way (web runsOnKeyOrPool). */
    private fun runsOnKeyOrPool(workspace: JsonObject) =
        workspace.str("lastProvider")?.trim()?.takeIf { it.isNotEmpty() }?.let { it !in loginEngines } == true

    /** Whether the runner's last report says this engine's login answers yes: Default's own answer, or one of its accounts'. A CLI
     * that keeps accounts runs a session on one of them while Default is signed out, so Default's "no" alone is not the engine being
     * signed out (web `engineSignedIn`, OrbitKit `RunnerAttention.engineSignedIn`). */
    private fun engineSignedIn(health: JsonObject?): Boolean =
        health != null && (health.str("auth") != "no" || health.list("accounts").any { it.str("auth") == "yes" })

    /**
     * The login CLIs installed on this machine, in [loginEngines]' order, when not one of them — nor any account of one — is signed in
     * and no workspace here runs on a key or a pool instead — then nothing can run on it, with a workspace or without one (OrbitKit
     * RunnerAttention.noCliSignedIn, the web's noCliSignedIn). Null when one is signed in or its sign-in is unknown, when none is
     * installed, and when a workspace runs on a key: that machine runs without any sign-in, so a signed-out login is news only to the
     * workspaces on it. Settings counts the machine by the same answer (MachinesAndModels.attention).
     */
    fun noCliSignedIn(runner: JsonObject, workspaces: List<JsonObject>): List<String>? {
        // A signed-out Claude Code on a machine blocked for the Claude region is no CLI to sign in: Orbit won't start a Claude sign-in
        // there, and the region's own item says why.
        val installed = loginEngines.filter {
            engineHealth(runner, it)?.bool("installed") == true &&
                !(engineHealth(runner, it)?.str("auth") == "no" && claudeRegionBlocked(runner, it))
        }
        if (installed.isEmpty() || installed.any { engineSignedIn(engineHealth(runner, it)) }) return null
        if (workspaces.any(::runsOnKeyOrPool)) return null
        return installed
    }

    /** What a machine [noCliSignedIn] names is told: nothing runs until one is, and every CLI it has, by its own name. */
    fun noCliSignedInDetail(engines: List<String>, l10n: OrbitL10n = en): String {
        val names = engines.map { loginCliNames[it] ?: engineName(it) }
        return if (names.size == 1) RunnerCopy.noCliSignedInDetail(names.single(), l10n)
        else RunnerCopy.noCliSignedInDetailMany(RunnerCopy.namesTwo(names.dropLast(1).joinToString(l10n.t(Settings.runnerNamesComma)), names.last(), l10n), l10n)
    }

    /** One item for the machine [noCliSignedIn] names, listing every CLI it has and signing in the first. */
    private fun noCliSignedInItem(engines: List<String>, l10n: OrbitL10n, team: Boolean = false): AttentionItem {
        val names = engines.map { loginCliNames[it] ?: engineName(it) }
        val listed = if (names.size == 1) "${names.single()} is installed here."
            else "${RunnerCopy.namesTwo(names.dropLast(1).joinToString(", "), names.last())} are installed here."
        return AttentionItem("noCliSignedIn", "bad",
            if (team) TeamMachines.NOT_SIGNED_IN else l10n.t(Settings.attentionNoCliSignedInShort),
            if (team) TeamMachines.NOT_SIGNED_IN else l10n.t(Settings.attentionNoCliSignedIn),
            if (team) "${TeamMachines.NOT_SIGNED_IN_DETAIL} $listed" else noCliSignedInDetail(engines, l10n),
            AttentionAction("signIn", engine = engines.first()))
    }

    private fun signedOutItems(runner: JsonObject, workspaces: List<JsonObject>, l10n: OrbitL10n) = loginEngines.mapNotNull { engine ->
        val health = engineHealth(runner, engine)?.takeIf { it.bool("installed") == true && !engineSignedIn(it) } ?: return@mapNotNull null
        if (claudeRegionBlocked(runner, engine)) return@mapNotNull null
        val users = workspacesOn(workspaces, engine).takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        val name = loginNames.getValue(engine)
        AttentionItem("engineSignedOut", "bad", l10n.t(Settings.attentionSignedOutShort, mapOf("engine" to name)),
            l10n.t(Settings.attentionSignedOutTitle, mapOf("engine" to name)),
            if (users.size == 1) l10n.t(Settings.attentionSignedOutDetail, mapOf("workspace" to users[0], "engine" to name))
            else l10n.t(Settings.attentionSignedOutDetailMany, mapOf("workspaces" to namesPhrase(users, l10n), "engine" to name)),
            AttentionAction("signIn", engine = health.str("engine")), names = users)
    }

    /** Whether [engine] is Claude Code on a machine whose Claude connection comes out where Anthropic doesn't offer Claude (the runner's
     * effective verdict, `region`, docs/claude-region-check-contract.md §5, §6; OrbitKit RunnerPageFormat.claudeRegionBlocked): Orbit runs
     * no Anthropic account there and starts no Claude sign-in, so its row says so, and Check Again stands where Sign In and Add Account
     * would. A runner that reads no region is never blocked. */
    fun claudeRegionBlocked(runner: JsonObject, engine: String?) = engine == ClaudeRegion.ENGINE && ClaudeRegion.blocked(runner.obj("region"))

    /** What a machine blocked for the Claude region says under its engines (web `re-login-note`, board 03's group footnote): why, and
     * what still runs there; then when it was checked and where Claude's connection came out. */
    data class RegionNote(val note: String, val checked: String?)

    fun claudeRegionNote(runner: JsonObject, nowMs: Long, l10n: OrbitL10n = en): RegionNote? {
        val region = runner.obj("region")?.takeIf(ClaudeRegion::blocked) ?: return null
        val name = region.str("name")?.takeIf { it.isNotEmpty() } ?: return null
        val checked = region.str("checkedAt")?.let { ClaudeRegionCopy.claudeRegionChecked(ago(it, nowMs, l10n), name, region.bool("viaProxy") == true, l10n) }
        return RegionNote(ClaudeRegionCopy.claudeRegionMachineNote(name, l10n), checked)
    }

    /** Claude Code can't use Anthropic here, with Check again (OrbitKit RunnerAttention's claudeRegionItem). */
    private fun claudeRegionItem(runner: JsonObject, l10n: OrbitL10n): AttentionItem? {
        val region = runner.obj("region")?.takeIf(ClaudeRegion::blocked) ?: return null
        val attention = l10n.t(Settings.claudeRegionAttention)
        return AttentionItem("claudeRegionUnsupported", "warn", attention, attention,
            ClaudeRegionCopy.claudeRegionAttentionDetail(region.str("name").orEmpty(), l10n), AttentionAction("checkRegion"))
    }

    /** One item per stuck checkout, however many workspaces work in it, named after the first. */
    private fun checkoutItems(workspaces: List<JsonObject>, l10n: OrbitL10n): List<AttentionItem> {
        val byRoot = linkedMapOf<String, MutableList<JsonObject>>()
        for (workspace in workspaces) {
            val health = workspace.obj("repoHealth") ?: continue
            if (health.str("state") !in stuckIn) continue
            val root = health.str("root")?.takeIf { it.isNotEmpty() } ?: workspace.text("id")
            byRoot.getOrPut(root) { mutableListOf() }.add(workspace)
        }
        return byRoot.values.map { stuck ->
            val first = stuck.first()
            val summary = l10n.t(Settings.attentionCheckoutStuck, mapOf("workspace" to first.text("name"),
                "operation" to l10n.t(stuckIn.getValue(first.obj("repoHealth")!!.str("state")!!))))
            AttentionItem("checkoutStuck", "bad", summary, summary, l10n.t(Settings.attentionCheckoutDetail),
                AttentionAction("repair", workspaceId = first.text("id")), names = stuck.map { it.text("name") })
        }
    }

    /** The model group an Antigravity bucket belongs to, from its id (`<group>-<window>`). */
    private fun antigravityBucketGroup(id: String, window: String): String {
        val lower = id.lowercase(Locale.US)
        val suffix = "-${window.lowercase(Locale.US)}"
        return if (lower.endsWith(suffix)) lower.removeSuffix(suffix) else lower
    }

    /** The model group of an Antigravity [UsageRow]. */
    private fun antigravityRowGroup(row: UsageRow): String {
        val win = when (row.label) {
            "Weekly" -> "weekly"
            "5-hour" -> "5h"
            else -> row.label
        }
        return antigravityBucketGroup(row.key, win)
    }

    /** What a quota sentence calls an Antigravity bucket group (shared `antigravityGroupName`). */
    private fun antigravityGroupName(group: String, l10n: OrbitL10n) = when (group) {
        "gemini" -> "Gemini"
        "3p" -> l10n.t(Projects.runnerQuotaThirdParty)
        else -> group
    }

    /** Strict Antigravity bucket matching for a model (shared `antigravitySpentBuckets`): empty when no bucket for
     *  that model's group was reported. */
    fun antigravitySpentBuckets(buckets: List<JsonObject>, model: String): List<JsonObject> {
        val name = model.trim().lowercase(Locale.US)
        if (name.isEmpty()) return buckets
        val family = if (name.startsWith("gemini-")) "gemini" else "3p"
        val words = name.split('-').toSet()
        val own = buckets.filter { bucket ->
            val group = antigravityBucketGroup(bucket.text("id"), bucket.text("window"))
            group.startsWith("$family-") && group.removePrefix("$family-").split('-').any { it in words }
        }
        return if (own.isNotEmpty()) own else buckets.filter { antigravityBucketGroup(it.text("id"), it.text("window")) == family }
    }

    private fun quotaWindow(row: UsageRow, engine: String?, l10n: OrbitL10n): String {
        claudeWindows[row.key]?.let { return l10n.t(it) }
        // An Antigravity bucket belongs to a model group (`gemini`, `3p`, …), never the whole engine.
        if (engine == "antigravity" || row.label in antigravityWindows) {
            val base = l10n.t(antigravityWindows[row.label] ?: Settings.runnerQuotaOther)
            val groupName = antigravityGroupName(antigravityRowGroup(row), l10n)
            return if (groupName.isEmpty()) base else "$groupName $base"
        }
        return l10n.t(codexWindows.firstOrNull { row.label.endsWith(it.first) }?.second ?: Settings.runnerQuotaOther)
    }

    /** How much of a window is used, whichever way its row counts it: Cursor's allowance says what is left. */
    private fun usedPercent(row: UsageRow) = if (row.remaining) 100 - row.percent else row.percent

    private fun quotaAttentionItem(engine: String, row: UsageRow, users: List<String>, l10n: OrbitL10n): AttentionItem {
        val name = loginNames.getValue(engine)
        val window = quotaWindow(row, engine, l10n)
        val percent = usedPercent(row)
        val said = mapOf("engine" to name, "window" to window, "percent" to percent)
        return AttentionItem("quotaNearLimit", "warn", l10n.t(Settings.attentionQuotaShort, said), l10n.t(Settings.attentionQuotaTitle, said),
            if (users.size == 1) l10n.t(Settings.attentionQuotaDetail, mapOf("workspace" to users[0], "engine" to name))
            else l10n.t(Settings.attentionQuotaDetailMany, mapOf("workspaces" to namesPhrase(users, l10n), "engine" to name)),
            resetsAt = row.window.str("resetsAt"), names = users)
    }

    /** Antigravity reports independent per-model-group buckets (`gemini`, `3p`, …), never an account total: evaluate each
     *  group independently across all candidate accounts and scope workspaces with a `lastModel` strictly to the buckets
     *  that model spends. */
    private fun antigravityQuotaItems(
        snapshots: List<JsonObject?>,
        engineWorkspaces: List<JsonObject>,
        nowMs: Long,
        l10n: OrbitL10n,
    ): List<AttentionItem> {
        if (snapshots.isEmpty() || snapshots.any { it == null }) return emptyList()
        val valid = snapshots.filterNotNull()
        fun roomiestNear(selectBuckets: (JsonObject) -> List<JsonObject>): UsageRow? {
            var fullest: UsageRow? = null
            for (snapshot in valid) {
                val scoped = JsonObject(snapshot + ("buckets" to JsonArray(selectBuckets(snapshot))))
                val near = usageRows(scoped).filter { row -> row.nearLimit && isoMs(row.window.str("resetsAt"))?.let { it <= nowMs } != true }
                var accountFullest = near.firstOrNull() ?: return null
                for (row in near.drop(1)) if (usedPercent(row) > usedPercent(accountFullest)) accountFullest = row
                if (fullest == null || usedPercent(accountFullest) < usedPercent(fullest)) fullest = accountFullest
            }
            return fullest
        }
        val allGroups = mutableListOf<String>()
        for (snapshot in valid) {
            for (bucket in snapshot.list("buckets")) {
                val group = antigravityBucketGroup(bucket.text("id"), bucket.text("window"))
                if (group !in allGroups) allGroups.add(group)
            }
        }
        val fullestByGroup = mutableMapOf<String, UsageRow>()
        val usersByGroup = mutableMapOf<String, MutableList<String>>()
        fun record(group: String, row: UsageRow, workspaceName: String) {
            if (group !in fullestByGroup) {
                fullestByGroup[group] = row
                usersByGroup[group] = mutableListOf(workspaceName)
            } else {
                val names = usersByGroup.getValue(group)
                if (workspaceName !in names) names.add(workspaceName)
            }
        }
        for (ws in engineWorkspaces) {
            val name = ws.text("name")
            val model = ws.str("lastModel")?.trim().orEmpty()
            if (model.isNotEmpty()) {
                roomiestNear { antigravitySpentBuckets(it.list("buckets"), model) }?.let { row ->
                    record(antigravityRowGroup(row), row, name)
                }
            } else {
                for (group in allGroups) {
                    roomiestNear { snapshot ->
                        snapshot.list("buckets").filter { antigravityBucketGroup(it.text("id"), it.text("window")) == group }
                    }?.let { row -> record(group, row, name) }
                }
            }
        }
        return allGroups.mapNotNull { group ->
            val row = fullestByGroup[group] ?: return@mapNotNull null
            val users = usersByGroup[group]?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            quotaAttentionItem("antigravity", row, users, l10n)
        }
    }

    /** Warn only when every candidate account is near its limit; name the fullest window of the roomiest. An Antigravity
     * Default that runs on the machine's Gemini key (runsOnEnvKey) has no quota to run out of. */
    private fun quotaItems(runner: JsonObject, workspaces: List<JsonObject>, nowMs: Long, l10n: OrbitL10n) = loginEngines.flatMap { engine ->
        val engineWorkspaces = workspaces.filter { it.str("lastProvider") == engine && (it.str("lastEngine") ?: engine) == engine }
        val users = engineWorkspaces.map { it.text("name") }.takeIf { it.isNotEmpty() } ?: return@flatMap emptyList()
        // No Anthropic account runs on a machine blocked for the region, nor is its usage read there.
        if (claudeRegionBlocked(runner, engine)) return@flatMap emptyList()
        // Antigravity's quota travels with its engine's health, not in the runner's plan usage.
        val usage = EngineAccounts.usage(engine, runner)
        val health = engineHealth(runner, engine)
        val accounts = health?.list("accounts").orEmpty()
        val snapshots = if (keepsAccounts(engine) && health != null && accounts.isNotEmpty()) {
            fun onKey(account: JsonObject) = runsOnEnvKey(health, account.text("id"), account.str("auth"))
            accounts.filter { it.str("auth") != "no" || onKey(it) }.map { if (onKey(it)) null else accountSnapshot(usage, it.text("id")) }
        } else listOf(usage)
        if (engine == "antigravity") return@flatMap antigravityQuotaItems(snapshots, engineWorkspaces, nowMs, l10n)
        var fullest: UsageRow? = null
        for (snapshot in snapshots) {
            val near = snapshot?.let(::usageRows).orEmpty().filter { row -> row.nearLimit && isoMs(row.window.str("resetsAt"))?.let { it <= nowMs } != true }
            var accountFullest = near.firstOrNull() ?: return@flatMap emptyList()
            for (row in near.drop(1)) if (usedPercent(row) > usedPercent(accountFullest)) accountFullest = row
            if (fullest == null || usedPercent(accountFullest) < usedPercent(fullest)) fullest = accountFullest
        }
        val row = fullest ?: return@flatMap emptyList()
        listOf(quotaAttentionItem(engine, row, users, l10n))
    }

    /** Below Keep Free when one is set; with none, under 10% of the disk free. */
    private fun diskItem(runner: JsonObject, workspaces: List<JsonObject>, l10n: OrbitL10n): AttentionItem? {
        val disk = runnerDisk(workspaces) ?: return null
        val reserve = keepFreeValue(runner.int("minFreeDiskMb"))
        val low = reserve?.let { disk.freeBytes < it * MIB } ?: (disk.freeBytes.toDouble() * 10 < disk.totalBytes.toDouble())
        if (!low) return null
        val free = formatDiskGb(disk.freeBytes); val total = formatDiskGb(disk.totalBytes)
        val summary = l10n.t(Settings.attentionDiskFull, mapOf("percent" to disk.usedPercent))
        return AttentionItem("diskLow", "warn", summary, summary,
            reserve?.let { l10n.t(Settings.attentionDiskBelowReserve, mapOf("free" to free, "total" to total, "reserve" to formatDiskGb(it * MIB))) }
                ?: l10n.t(Settings.attentionDiskNoReserve, mapOf("free" to free, "total" to total)),
            AttentionAction("setReserve"))
    }

    /** The runner's own words as the start of a sentence: capitalized, with no closing full stop. */
    private fun runnerSaid(words: String?, otherwise: String): String {
        val said = words?.trim()?.trimEnd('.').orEmpty()
        return if (said.isEmpty()) otherwise else said.replaceFirstChar { it.uppercase() }
    }

    /**
     * Behind the latest release, and not catching up by itself. A runner that reports where its updates stand
     * (`selfUpdate`) is taken at its word: `dirNotWritable` points to `sudo <installDir>/orbit upgrade`, once (to [RunnerCopy.UPGRADE_COMMAND]
     * when it doesn't say which folder); `disabledByEnv` says why,
     * with how to turn it back only for ORBIT_NO_SELFUPDATE; `failed` offers Update Runner Now, so only while online.
     * `enabled`, `waitingForIdle`, `heldByRollout` and a state this client doesn't know raise nothing. One too old to
     * report it is judged by runsAsRoot, as before: a regular user stays on its version until someone runs the command.
     */
    private fun cannotSelfUpdateItem(runner: JsonObject, latest: String?, offline: Boolean, l10n: OrbitL10n): AttentionItem? {
        // A version that isn't a release number (a managed runner's managed-<sha>, a dev build) is behind nothing.
        val version = runner.str("version")?.trim()?.takeIf { Regex("^[vV]?[0-9]").containsMatchIn(it) } ?: return null
        if (latest.isNullOrEmpty() || compareRunnerVersions(version, latest) >= 0) return null
        val command = RunnerCopy.UPGRADE_COMMAND
        val report = runner.obj("selfUpdate")
        if (report == null) {
            if (runner.bool("runsAsRoot") != false) return null
            val title = l10n.t(Settings.attentionCantUpdateItself)
            return AttentionItem("cannotSelfUpdate", "warn", title, title,
                l10n.t(Settings.attentionCantUpdateItselfDetail, mapOf("version" to version, "latest" to latest, "command" to command)),
                AttentionAction("copyCommand", command = command))
        }
        return when (report.str("state")) {
            "dirNotWritable" -> {
                val upgrade = report.str("installDir")?.takeIf { it.isNotEmpty() }?.let(RunnerCopy::upgradeCommandIn) ?: command
                val title = l10n.t(Settings.attentionInstallFolderNotWritable)
                AttentionItem("cannotSelfUpdate", "warn", title, title,
                    l10n.t(Settings.attentionInstallFolderNotWritableDetail, mapOf("folder" to (report.str("installDir") ?: l10n.t(Settings.runnerInstallFolder)),
                        "version" to version, "latest" to latest, "command" to upgrade)),
                    AttentionAction("copyCommand", command = upgrade))
            }
            "disabledByEnv" -> {
                val detail = l10n.t(Settings.attentionUpdatesTurnedOffDetail, mapOf("reason" to runnerSaid(report.str("reason"), l10n.t(Settings.attentionUpdaterOff)),
                    "version" to version, "latest" to latest))
                val title = l10n.t(Settings.attentionUpdatesTurnedOff)
                AttentionItem("cannotSelfUpdate", "warn", title, title,
                    if (report.str("reason")?.contains("ORBIT_NO_SELFUPDATE") == true) "$detail ${l10n.t(Settings.attentionUpdatesTurnOn)}" else detail)
            }
            "failed" -> if (offline) null else AttentionItem("cannotSelfUpdate", "warn", l10n.t(Settings.attentionRunnerUpdateFailed),
                l10n.t(Settings.attentionRunnerUpdateFailed),
                l10n.t(Settings.attentionRunnerUpdateFailedDetail, mapOf("reason" to runnerSaid(report.str("reason"), l10n.t(Settings.attentionUpdateDidntGoThrough)),
                    "version" to version, "latest" to latest)),
                AttentionAction("updateRunner"))
            else -> null
        }
    }

    /** Whether Update Runner Now can do anything here: only a runner that reports its updates takes it (the server refuses
     * an older one), only online, and not one whose updater is off or can't write its install folder. */
    fun canUpdateNow(runner: JsonObject, nowMs: Long): Boolean {
        val state = runner.obj("selfUpdate")?.str("state")?.takeIf { it.isNotEmpty() } ?: return false
        return state != "disabledByEnv" && state != "dirNotWritable" && !isOffline(runner, nowMs)
    }

    private fun engineUpdateItems(runner: JsonObject, nowMs: Long, l10n: OrbitL10n) = (engineOrder + ProviderEngines.CURSOR).mapNotNull { engine ->
        val health = engineHealth(runner, engine)?.takeIf { it.bool("installed") == true } ?: return@mapNotNull null
        val note = updateNoteOf(health.obj("update"), nowMs, dismissed = engineUpdateDismissedFor(runner, engine), l10n = l10n)?.takeIf { it.first == "warn" }
            ?: return@mapNotNull null
        val summary = l10n.t(Settings.attentionEngineUpdateFailed, mapOf("engine" to engineName(engine)))
        AttentionItem("engineNotUpdating", "warn", summary, summary,
            l10n.t(Settings.attentionEngineUpdateDetail, mapOf("note" to note.second.replaceFirstChar { it.uppercase() })),
            AttentionAction("updateEngines", engine = engine))
    }

    /** Everything about this runner that needs a person, most severe first. */
    fun attention(runner: JsonObject, workspaces: List<JsonObject>, nowMs: Long, latestVersion: String?, managed: Boolean = false,
                  l10n: OrbitL10n = en, team: Boolean = false, readerId: String? = null): List<AttentionItem> {
        val offline = isOffline(runner, nowMs)
        val items = mutableListOf<AttentionItem>()
        if (offline) items += offlineItem(runner, nowMs, l10n)
        else {
            val inTeam = team || TeamMachines.isCloudMachine(runner)
            val noCli = if (inTeam && TeamMachines.notTheReaders(runner, readerId)) null else noCliSignedIn(runner, workspaces)
            items += noCli?.let { listOf(noCliSignedInItem(it, l10n, inTeam)) } ?: signedOutItems(runner, workspaces, l10n)
            claudeRegionItem(runner, l10n)?.let { items += it }
            items += checkoutItems(workspaces, l10n)
            items += quotaItems(runner, workspaces, nowMs, l10n)
            diskItem(runner, workspaces, l10n)?.let { items += it }
        }
        // Orbit rolls the managed runner's image: it is never told to update itself.
        if (!managed) cannotSelfUpdateItem(runner, latestVersion, offline, l10n)?.let { items += it }
        if (!offline) items += engineUpdateItems(runner, nowMs, l10n)
        return items
    }

    /** What needs a person on the machine, as the list row says it: the first two items' short lines; none for an offline runner. */
    fun listAttentionLine(items: List<AttentionItem>, l10n: OrbitL10n = en): String? {
        if (items.any { it.kind == "offline" }) return null
        return items.take(2).map { it.short }.takeIf { it.isNotEmpty() }?.joinToString(l10n.t(Settings.runnerLineSeparator))
    }

    /**
     * The name a machine is shown by everywhere: its owner's own name for it, else Orbit Cloud for the account's managed runner — told
     * by its row's `managed` (GET /runners), else by [managedRunnerId], the managed status's runnerId (by default the one the
     * signed-in shell last read), never by its stored name — else the name it registered with (web machineName).
     */
    fun displayName(runner: JsonObject, managedRunnerId: String? = ManagedRunnerIdentity.runnerId, l10n: OrbitL10n = en): String =
        runner.str("displayName")?.trim()?.takeIf { it.isNotEmpty() }
            ?: if (isManaged(runner, managedRunnerId)) l10n.t(Settings.managedRunnerLabel) else runner.text("name")

    /** The same from a runner's fields, for a row that is not a runner's own JSON (a directory runner, a session's assignedRunner).
     *  [managed] is the row's own flag where it has one (a GET /runners row); null leaves it to the id. */
    fun nameOf(id: String?, name: String?, displayName: String?, managedRunnerId: String? = ManagedRunnerIdentity.runnerId, managed: Boolean? = null,
               l10n: OrbitL10n = en): String =
        displayName?.trim()?.takeIf { it.isNotEmpty() }
            ?: if (isManaged(id, managedRunnerId, managed)) l10n.t(Settings.managedRunnerLabel)
            else name.orEmpty()

    /** Whether [runner] is the account's managed runner: its row says so (`managed`), or (an older server, which sends no flag) its
     *  id is the managed status's runnerId. */
    fun isManaged(runner: JsonObject, managedRunnerId: String? = ManagedRunnerIdentity.runnerId): Boolean =
        isManaged(runner.str("id"), managedRunnerId, runner.bool("managed"))

    /** The same from a runner's id and its row's flag (null where the row has none). */
    fun isManaged(id: String?, managedRunnerId: String? = ManagedRunnerIdentity.runnerId, managed: Boolean? = null): Boolean =
        managed == true || (!id.isNullOrEmpty() && !managedRunnerId.isNullOrEmpty() && ObjectId.same(id, managedRunnerId))

    /** The OS a runner reported, from its `os:<goos>` capability (`darwin`, `linux`, `windows`, …), as the web's machineOs reads it;
     *  null when it has not said. A machine row draws its mark by it (docs/mocks/machine-menu-icons, A). */
    fun os(runner: JsonObject): String? = runner.strings("capabilities").firstOrNull { it.startsWith("os:") }?.removePrefix("os:")

    /** Pin the account's managed runner, keeping the order the server sent for the other machines. */
    fun managedRunnerFirst(runners: List<JsonObject>, managedRunnerId: String? = ManagedRunnerIdentity.runnerId): List<JsonObject> =
        runners.sortedByDescending { isManaged(it, managedRunnerId) }

    /** Whether a version is a release number, not a managed image's `managed-<sha>` or a `dev` build. */
    fun isReleaseVersion(version: String?): Boolean = version != null && Regex("^[vV]?[0-9]").containsMatchIn(version.trim())

    /** The build a managed runner runs, `Build 95884b1 · Nov 16`; only when it has none to name does Orbit say it keeps it up to date. */
    private fun managedBuildLine(version: String?, l10n: OrbitL10n): String =
        ManagedRunnerRunningBuild.build?.let { ManagedRunnerUpdateLogic.runningBuild(version, it) }?.let { ManagedRunnerUpdateLogic.buildLine(it, l10n = l10n) }
            ?: l10n.t(Settings.managedRunnerKeptUpToDate)

    /** A version beside a runner's name: `v<version>`. A managed runner shows its release when it reports one, and otherwise says
     * Orbit keeps it up to date — never its image hash (web runnerVersionLine). */
    fun versionLine(version: String?, managed: Boolean = false, l10n: OrbitL10n = en): String? {
        val v = version?.trim()?.takeIf { it.isNotEmpty() }
        if (managed) return if (isReleaseVersion(v)) RunnerCopy.versionTag(v!!, l10n) else managedBuildLine(v, l10n)
        return v?.let { RunnerCopy.versionTag(it, l10n) }
    }

    /** Online: `<hostname> · v<version>`; offline: `Offline · last seen 14d ago · v<version>`. A managed runner's version is [versionLine]'s. */
    fun listSubtitle(runner: JsonObject, nowMs: Long, managed: Boolean = false, l10n: OrbitL10n = en): String {
        val version = versionLine(runner.str("version"), managed, l10n)
        if (isOffline(runner, nowMs)) {
            val status = runner.str("lastHeartbeatAt")?.takeIf { it.isNotEmpty() }?.let { RunnerCopy.offlineLastSeen(ago(it, nowMs, l10n), l10n) }
                ?: l10n.t(Settings.runnerOffline)
            return listOfNotNull(status, version).joinToString(l10n.t(Settings.runnerLineSeparator))
        }
        return hostLine(runner, managed, l10n)
    }

    fun hostLine(runner: JsonObject, managed: Boolean = false, l10n: OrbitL10n = en): String {
        // The name the runner registered with is compared, not the word shown for the managed runner: only a real hostname is repeated.
        val shown = runner.str("displayName")?.trim()?.takeIf { it.isNotEmpty() } ?: if (managed) RunnerCopy.MANAGED_RUNNER_LABEL else runner.text("name")
        val host = runner.str("hostname")?.trim()?.takeIf { it.isNotEmpty() && it != shown }
        return listOfNotNull(host, versionLine(runner.str("version"), managed, l10n)).joinToString(l10n.t(Settings.runnerLineSeparator))
    }

    /** Where a machine's IP is, from the Claude region check's last answer (`runner.region`): `📍 Japan`, `📍 Japan (via proxy)`.
     *  Null for a runner no check has decided, or one too old to check. The web's `runnerLocationLine`. */
    fun location(runner: JsonObject, l10n: OrbitL10n = en): String? {
        val region = runner.obj("region") ?: return null
        val place = region.str("name")?.trim()?.takeIf { it.isNotEmpty() } ?: region.str("country")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        return if (region.bool("viaProxy") == true) RunnerCopy.locationViaProxy(place, l10n) else RunnerCopy.location(place, l10n)
    }

    /** The head's line under the title: the country its IP is in, then [hostLine]. */
    fun headLine(runner: JsonObject, managed: Boolean = false, l10n: OrbitL10n = en): String =
        listOfNotNull(location(runner, l10n), hostLine(runner, managed, l10n).takeIf { it.isNotEmpty() }).joinToString(l10n.t(Settings.runnerLineSeparator))

    /** green online, amber while it drains, grey offline. */
    /** The status dot, by the web's rule: "online" or "offline" — a machine that drains is online. */
    fun presence(runner: JsonObject, nowMs: Long) = if (isOffline(runner, nowMs)) "offline" else "online"

    /** A list row's `4/12`: none for an offline machine or one with no limit reported. */
    data class Capacity(val active: Int, val max: Int, val queued: Int, val hasActiveWork: Boolean, val holdNote: String?, val runFraction: Float,
        val queuedFraction: Float, val landingJobs: LandingJobs?)
    data class LandingJobs(val running: Int, val queued: Int, val max: Int, val full: Boolean)

    fun capacity(runner: JsonObject, nowMs: Long, l10n: OrbitL10n = en): Capacity? {
        if (isOffline(runner, nowMs)) return null
        val max = runner.int("maxConcurrent")?.takeIf { it > 0 } ?: return null
        val active = (runner.int("activeSessions") ?: 0).coerceAtLeast(0)
        val queued = (runner.int("queuedSessions") ?: 0).coerceAtLeast(0)
        val runFraction = (active.toFloat() / max).coerceIn(0f, 1f)
        val queuedFraction = (queued.toFloat() / max).coerceIn(0f, 1f - runFraction)
        val note = if (queued > 0 && active < max) when (runner.str("queuedHoldReason")) {
            "runner_memory_low" -> l10n.t(Settings.runnerHoldMemoryLow)
            "disk_below_floor" -> l10n.t(Settings.runnerHoldDiskLow)
            "runner_updating" -> l10n.t(Settings.runnerHoldUpdating)
            "runner_stopping" -> l10n.t(Settings.runnerHoldStopping)
            "checkout_busy" -> l10n.t(Settings.runnerHoldCheckoutBusy)
            "limit_held" -> l10n.t(Settings.runnerHoldLimitHeld)
            "runner_at_capacity" -> l10n.t(Settings.runnerHoldAtCapacity)
            else -> null
        } else null
        val jobs = runner.obj("integrationJobs")
        val landing = jobs?.let { j ->
            val running = (j.int("running") ?: 0).coerceAtLeast(0)
            val waiting = (j.int("queued") ?: 0).coerceAtLeast(0)
            val jobMax = (j.int("maxConcurrent") ?: 0).coerceAtLeast(0)
            if (running + waiting > 0) LandingJobs(running, waiting, jobMax, jobMax > 0 && running >= jobMax) else null
        }
        val hasActiveWork = runner.bool("hasActiveWork") ?: (active > 0 || queued > 0 || (landing?.running ?: 0) > 0 || (landing?.queued ?: 0) > 0)
        return Capacity(active, max, queued, hasActiveWork, note, runFraction, queuedFraction, landing)
    }

    fun slots(runner: JsonObject, nowMs: Long): Pair<Int, Int>? = capacity(runner, nowMs)?.let { it.active to it.max }

    /** The list line's colour: red only for a machine nothing can run on (no coding CLI signed in), amber for everything else — a
     * signed-out engine beside one that still runs is not red here (docs/mocks/machines-list-quiet-attention). The machine's own page
     * keeps each item's tone. Null when the list shows no attention line. */
    fun listTone(items: List<AttentionItem>): String? {
        if (listAttentionLine(items) == null) return null
        val first = items.firstOrNull() ?: return null
        if (items.any { it.kind == "noCliSignedIn" }) return "bad"
        return if (first.tone == "bad") "warn" else first.tone
    }

    fun statusLine(runner: JsonObject, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String {
        if (isOffline(runner, nowMs)) return runner.str("lastHeartbeatAt")?.let { lastSeen(it, zone, l10n) }?.let { RunnerCopy.offlineLastSeen(it, l10n) }
            ?: l10n.t(Settings.runnerOffline)
        val max = runner.int("maxConcurrent")?.takeIf { it > 0 } ?: return l10n.t(Settings.runnerOnline)
        return l10n.t(Settings.runnerOnline) + l10n.t(Settings.runnerLineSeparator) + RunnerCopy.runningOf(runner.int("activeSessions") ?: 0, max, l10n)
    }

    /** A nearly spent quota leads with when it resets, in the reader's time zone. */
    fun attentionDetail(item: AttentionItem, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String {
        if (item.kind != "quotaNearLimit") return item.detail
        val whenText = item.resetsAt?.let { resetsWhen(it, nowMs, zone, l10n) } ?: return item.detail
        return "${l10n.t(Settings.attentionQuotaResets, mapOf("when" to whenText))} ${item.detail}"
    }

    // engines
    /** The engines a runner reports on, in the page's order, then any the page doesn't know yet as reported, then Cursor CLI's row
     * (the board's Web 2 ②: last) — on every machine once a runner of the account knows it ([fleet], this machine alone without them;
     * ProviderEngines.androidShowsEngine), a machine that predates it included, whose row says it needs an update. A runner predating
     * Antigravity keeps its row too, from what the server says of it (`runner.antigravity`), so the page can say it needs an update. */
    fun engines(runner: JsonObject, fleet: List<JsonObject>? = null): List<JsonObject> {
        var reported = runner.list("engines")
        if (reported.none { it.str("engine") == "antigravity" }) reported = reported + buildJsonObject {
            put("engine", "antigravity")
            runner.obj("antigravity")?.let { state -> state.bool("installed")?.let { put("installed", it) }; state.str("version")?.let { put("version", it) } }
        }
        val cursor = if (!ProviderEngines.androidShowsEngine(ProviderEngines.CURSOR, fleet ?: listOf(runner))) null
            else reported.firstOrNull { it.str("engine") == ProviderEngines.CURSOR } ?: buildJsonObject { put("engine", ProviderEngines.CURSOR) }
        return engineOrder.mapNotNull { engine -> reported.firstOrNull { it.str("engine") == engine } } +
            reported.filter { it.str("engine") !in engineOrder && it.str("engine") != ProviderEngines.CURSOR } + listOfNotNull(cursor)
    }

    /** Antigravity's Default on a runner that runs agy on its own GEMINI_API_KEY (web runsOnEnvKey): the engine answers yes —
     * on the key, authSource not google — while Default, the runner's Google sign-in alone, does not. Neither signed out nor
     * short of quota. [auth] is Default's own answer, null where the runner lists no accounts. */
    fun runsOnEnvKey(health: JsonObject, account: String, auth: String?) = health.str("engine") == "antigravity" &&
        account == EngineAccounts.DEFAULT && auth != "yes" && health.str("auth") == "yes" && health.str("authSource") != "google"

    /** EngineAuth.antigravityLoginHint: why Google sign-in can't be started on this runner, or null where it can.
     * Anything but `available` is a runner an update fixes: so is the `unsupported_platform` a server from before
     * the Windows sign-in still answers for a Windows runner. */
    fun antigravityLoginHint(googleLogin: String?, l10n: OrbitL10n = en): String? = if (googleLogin == "available") null else AccountCopy.hintUpdate(l10n)
    /** Why the engine page cannot sign [engine] in here, where a sentence says it: only Antigravity's Google sign-in. */
    fun signInHint(runner: JsonObject, engine: String, l10n: OrbitL10n = en) = when (engine) {
        "antigravity" -> antigravityLoginHint(runner.obj("antigravity")?.str("googleLogin"), l10n)
        // Cursor CLI's is the server's refusal of a sign-in it would not hand this runner, said while one is needed.
        ProviderEngines.CURSOR -> CursorCopy.signInTooOld(l10n).takeIf {
            !CursorRuntime.signsIn(runner) && CursorRuntime.state(runner) == CursorRuntime.RunnerState.READY &&
                CursorRuntime.health(runner)?.str("auth") == "no"
        }
        else -> null
    }
    fun antigravityCanSignIn(runner: JsonObject) = runner.obj("antigravity")?.str("googleLogin") == "available" &&
        engineHealth(runner, "antigravity")?.bool("installed") == true
    /** Every engine Orbit signs in, and Antigravity only where the runner offers its Google sign-in. No Claude sign-in starts on a machine
     * blocked for the Claude region (contract §12). */
    fun canSignIn(runner: JsonObject, engine: String) = !claudeRegionBlocked(runner, engine) && when (engine) {
        "antigravity" -> antigravityCanSignIn(runner)
        ProviderEngines.CURSOR -> CursorRuntime.signsIn(runner)
        else -> true
    }
    /** Add Account: an engine that keeps accounts — Antigravity's only on a runner that keeps an added Google account apart
     * from Default's (antigravity-account-login/v1), Kimi's only on one that signs the account it adds into a KIMI_CODE_HOME
     * of its own (kimi-account-login/v1); an older one would sign Default in again in its place. Never Claude Code's on a machine
     * blocked for the Claude region: an account is added by signing it in. */
    fun canAddAccount(runner: JsonObject, engine: String) = keepsAccounts(engine) && !claudeRegionBlocked(runner, engine) && when (engine) {
        "antigravity" -> antigravityCanSignIn(runner) && EngineAccounts.ANTIGRAVITY_ACCOUNT_LOGIN in runner.strings("capabilities")
        "kimi" -> EngineAccounts.KIMI_ACCOUNT_LOGIN in runner.strings("capabilities")
        // Cursor CLI's only on a runner that signs a named account into its own directory (a Linux one today, D4), and runs it at all.
        ProviderEngines.CURSOR -> CursorRuntime.signsIn(runner) && !CursorRuntime.state(runner).blocksRow
        else -> true
    }
    /** The engine page's name for its section of logins: Accounts where the engine keeps several on this runner, Sign-In
     * where it has the one — as Kimi and Cursor CLI do on a runner that cannot add a second, whose page reads as it always has. */
    fun accountsTitle(runner: JsonObject, engine: String, l10n: OrbitL10n = en) = if (keepsAccounts(engine) &&
        (engine != "kimi" && engine != ProviderEngines.CURSOR || canAddAccount(runner, engine))) l10n.t(Settings.poolAccountsHeader) else l10n.t(Projects.runnerAccountsSignInTitle)
    /** Which of Kimi's two sites its login is on, said after the version on its Engines row (`2.1.1 · kimi.ai`): the same
     * CLI signs in to either, and a session spends that site's subscription. Null for every other engine, before Kimi's
     * first sign-in — and with several accounts, which can be on different sites: each says its own on the engine page. */
    fun engineSite(health: JsonObject): String? =
        if (health.str("engine") != "kimi" || health.list("accounts").size >= 2) null else KimiSite.of(health.str("kimiRegion"))?.domain
    /** The engines whose quota a runner reads: the ones Orbit signs in. */
    fun reportsQuota(engine: String) = isLoginEngine(engine)

    /** The version a CLI reported without what it printed around it: `2.1.284 (Claude Code)` is `2.1.284`. */
    fun engineVersion(reported: String?): String? {
        val text = reported?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        for (token in text.split(' ', '(', ')').filter { it.isNotEmpty() }) {
            val word = token.removePrefix("v").removePrefix("V")
            val parts = word.split('.')
            if (parts.size >= 2 && parts.all { part -> part.isNotEmpty() && part.all { it in '0'..'9' } }) return word
        }
        return text
    }

    /** Only the CLI's own yes is signed in; a CLI that wouldn't say is shown as neither. */
    fun authStatus(auth: String?, l10n: OrbitL10n = en): Pair<String, String>? = when (auth) {
        "yes" -> l10n.t(Settings.runnerEngineSignedIn) to "ok"; "no" -> l10n.t(Settings.runnerEngineSignedOut) to "warn"; else -> null
    }

    /** With several accounts the engine is signed in only when every one of them is. An Antigravity that can't sign in with
     * Google here says why (given its [runner]); one on the machine's Gemini key says "env key", whose Default counts as in. A Cursor
     * CLI this runner can't run at all says why, in the tone the web's badge has (CursorRuntime.state). */
    fun engineStatus(health: JsonObject, runner: JsonObject? = null, l10n: OrbitL10n = en): Pair<String, String>? {
        // Claude's connection from this machine comes out where Anthropic doesn't offer Claude: the row's whole story, which no install or
        // sign-in here changes (web's orange Region not supported).
        if (runner != null && claudeRegionBlocked(runner, health.text("engine"))) return l10n.t(Settings.claudeRegionNotSupported) to "warn"
        if (health.text("engine") == ProviderEngines.DSH) return dshStatus(health, runner, l10n)
        if (health.text("engine") == ProviderEngines.CURSOR && runner != null) {
            val state = CursorRuntime.state(runner)
            if (state.blocksRow) return state.label(l10n)!! to "warn"
        }
        if (health.text("engine") == "antigravity" && runner != null && health.bool("installed") != false && health.str("auth") != "yes") {
            if (runner.obj("antigravity")?.str("googleLogin") != "available") return AccountCopy.updateRunner(l10n) to "muted"
        }
        if (health.bool("installed") != true) return l10n.t(Settings.runnerEngineNotInstalled) to "muted"
        if (health.text("engine") == "opencode") return when {
            health.str("auth") == "yes" -> l10n.t(Settings.runnerEngineSignedIn) to "ok"
            health.bool("openCodeOrbitKeys") == true -> l10n.t(Settings.runnerEngineUsesApiKeys) to "muted"
            health.bool("openCodeNoKey") == true -> l10n.t(Settings.runnerEngineNoProviderKey) to "muted"
            else -> l10n.t(Settings.runnerEngineCouldntCheck) to "muted"
        }
        if (health.text("engine") == ProviderEngines.PI) return when {
            health.str("auth") == "yes" -> l10n.t(Settings.runnerEngineSignedIn) to "ok"
            // Its own ~/.pi/agent holds no credential: "Pi's own config" can't run here (web `piNoKey`).
            health.bool("piNoKey") == true -> l10n.t(Settings.runnerEngineNoProviderKey) to "muted"
            else -> l10n.t(Settings.runnerEngineUsesApiKeys) to "muted"
        }
        if (!isLoginEngine(health.text("engine"))) return null
        val accounts = health.list("accounts")
        if (accounts.size < 2) {
            if (runsOnEnvKey(health, EngineAccounts.DEFAULT, accounts.firstOrNull()?.str("auth"))) return AccountCopy.envKey(l10n) to "ok"
            return authStatus(health.str("auth"), l10n)
        }
        val auths = accounts.map { if (runsOnEnvKey(health, it.text("id"), it.str("auth"))) "yes" else it.str("auth") }
        if (auths.all { it == "yes" }) return RunnerCopy.accountsSignedIn(accounts.size, l10n) to "ok"
        return if (auths.any { it == "no" }) authStatus("no", l10n) else null
    }

    /** DeepSeek Harness's row (web board 1): it has no sign-in, every session runs on a DeepSeek key — or why it can't run here, most
     * fundamental first, as the server admits it (web `dshRunnerState`). */
    fun dshStatus(health: JsonObject, runner: JsonObject? = null, l10n: OrbitL10n = en): Pair<String, String> = when {
        runner != null && "provider:dsh" !in runner.strings("capabilities") -> l10n.t(Settings.runnerResourcesUpdate) to "muted"
        Regex("^DSH_(PLATFORM|NODE)_UNSUPPORTED").containsMatchIn(health.str("installationError").orEmpty()) -> l10n.t(Sessions.pickerCursorNotSupported) to "muted"
        health.bool("installed") != true -> l10n.t(Settings.runnerEngineNotInstalled) to "muted"
        health.obj("dsh")?.let { it.bool("versionCompatible") != true } == true -> l10n.t(Sessions.pickerCursorUnsupportedVersion) to "warn"
        else -> l10n.t(Settings.runnerEngineUsesApiKeys) to "muted"
    }

    /** The Engines row's Sign In: a login it needs is out — never an Antigravity Default on the machine's Gemini key, nor a Cursor CLI
     * the [runner] can't run at all, which signing in would not help. */
    fun needsSignIn(health: JsonObject, runner: JsonObject? = null): Boolean = health.bool("installed") == true && isLoginEngine(health.text("engine")) &&
        !(health.text("engine") == ProviderEngines.CURSOR && runner != null && CursorRuntime.state(runner).blocksRow) &&
        (health.str("auth") == "no" || health.list("accounts").any { it.str("auth") == "no" && !runsOnEnvKey(health, it.text("id"), it.str("auth")) })

    /** [dismissed]: the release this engine's warning was dismissed against (engineUpdateDismissedFor) — while it is the latest, no line. */
    fun updateFailedLine(health: JsonObject, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), dismissed: String? = null, l10n: OrbitL10n = en): String? {
        if (health.bool("installed") != true) return null
        val update = health.obj("update")?.takeIf { it.str("status") == "failed" } ?: return null
        val latest = update.str("latest")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        if (updateNoteOf(update, nowMs, dismissed = dismissed)?.first != "warn") return null
        val whenText = update.str("at")?.let { day(it, nowMs, zone, l10n) } ?: return null
        return RunnerCopy.updateFailed(latest, whenText, l10n)
    }

    /** `Checked 6m ago`, or for a runner gone quiet the day it last reported (`Reported Sep 14`). */
    fun enginesNote(runner: JsonObject, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? {
        if (isOffline(runner, nowMs)) return runner.str("lastHeartbeatAt")?.let { day(it, nowMs, zone, l10n) }?.let { RunnerCopy.enginesReported(it, l10n) }
        val checked = runner.list("engines").filter { it.bool("installed") == true }
            .mapNotNull { health -> health.obj("update")?.str("at")?.let { at -> isoMs(at)?.let { at to it } } }.maxByOrNull { it.second }
        return checked?.let { RunnerCopy.enginesChecked(ago(it.first, nowMs, l10n), l10n) }
    }

    /** The one quota window an Engines row shows: the binding one (bindingRow, the composer gauge's) — Default's while the
     * engine is signed in with one account; with several, or the one a removed Default leaves, that of the account a new session
     * starts on, which the row names above it (engineNextAccount), while it is not signed out. Every window, and every account's, is
     * the engine page's to list. */
    fun engineWindows(runner: JsonObject, engine: String, nowMs: Long = System.currentTimeMillis()): List<UsageRow> {
        // No Anthropic usage is read on a machine blocked for the Claude region: nothing to gauge.
        if (claudeRegionBlocked(runner, engine)) return emptyList()
        val health = engineHealth(runner, engine)?.takeIf { it.bool("installed") == true } ?: return emptyList()
        val account = when {
            health.list("accounts").size >= 2 || removedDefault(health) != null -> nextAccount(runner, health, nowMs)
                ?.takeIf { id -> health.list("accounts").none { it.str("id") == id && it.str("auth") == "no" } } ?: return emptyList()
            health.str("auth") == "yes" -> EngineAccounts.DEFAULT
            else -> return emptyList()
        }
        return accountSnapshot(EngineAccounts.usage(engine, runner), account)?.let { bindingRow(it, nowMs) }?.let(::listOf).orEmpty()
    }

    /** The account an Engines row names above its window while the engine has several, or the one a removed Default leaves: the
     * one a new session starts on. Null with one account of its own, none signed in, or no window to show for it. */
    fun engineNextAccount(runner: JsonObject, engine: String, nowMs: Long = System.currentTimeMillis(), l10n: OrbitL10n = en): String? {
        val health = engineHealth(runner, engine)?.takeIf { it.bool("installed") == true } ?: return null
        val next = nextAccount(runner, health, nowMs) ?: return null
        if (engineWindows(runner, engine, nowMs).isEmpty()) return null
        return accountLabel(next, health.list("accounts"), l10n)
    }

    /** Whether the engine page marks [account] NEXT beside its name, as the account pools mark theirs: the account a new
     * session nobody picked one for starts on — so only where the engine has two accounts or more to choose between, or, while its
     * Default is removed from Orbit, the one that remains. */
    fun marksNext(runner: JsonObject, engine: String, account: String, nowMs: Long = System.currentTimeMillis()): Boolean {
        // No session starts on any Claude account of a machine blocked for the region (web parity).
        if (claudeRegionBlocked(runner, engine)) return false
        val health = engineHealth(runner, engine) ?: return false
        return nextAccount(runner, health, nowMs) == account
    }

    private fun nextAccount(runner: JsonObject, health: JsonObject, nowMs: Long) = EngineAccounts.toStartOn(health.list("accounts"),
        EngineAccounts.usage(health.text("engine"), runner), nowMs, defaultRemoved = removedDefault(health) != null)

    /** One account's own windows, all of them, as they stand at [nowMs] (currentUsageRows, as the usage sheet reads them):
     * Default's are the engine snapshot's, another's its entry under `accounts`. */
    fun accountWindows(runner: JsonObject, engine: String, account: String, nowMs: Long): List<UsageRow> =
        if (claudeRegionBlocked(runner, engine)) emptyList()
        else accountSnapshot(EngineAccounts.usage(engine, runner), account)?.let { currentUsageRows(it, nowMs) }.orEmpty()

    /** A Cursor CLI account's usage limit met this period, and until when (cursorUsageLimit), off the runner's report of the engine. */
    fun cursorSpent(runner: JsonObject, account: String, nowMs: Long): CursorSpent? =
        cursorUsageLimit(accountSnapshotReported(EngineAccounts.usage(ProviderEngines.CURSOR, runner), account), nowMs)

    /** Kimi only: [account]'s quota was read and its plan carries no limit — said as "No quota limit" where a read that
     * failed or never ran says "No quota reported" (web kimiNoQuotaLimit). Resolves the engine's usage exactly as
     * accountWindows does, but keeps a windowless snapshot rather than collapsing it (accountSnapshotReported). */
    fun accountNoQuotaLimit(runner: JsonObject, engine: String, account: String): Boolean =
        engine == "kimi" && kimiNoQuotaLimit(accountSnapshotReported(EngineAccounts.usage(engine, runner), account))

    /** CodexAccounts.label: what the user called it, else Default; a former Default (the account a Set as default moved out of
     * ~/.claude) by its email, else "Former default"; or `Account <id>`. */
    fun accountLabel(id: String, accounts: List<JsonObject>, l10n: OrbitL10n = en): String {
        val account = accounts.firstOrNull { it.str("id") == id }
        account?.str("name")?.takeIf { it.isNotEmpty() }?.let { return it }
        if (id == "default") return l10n.t(Projects.runnerAccountDefault)
        if ((account?.get("formerDefault") as? JsonPrimitive)?.booleanOrNull == true) {
            return account?.str("email")?.takeIf { it.isNotEmpty() } ?: RunnerAccountCopy.formerDefault(l10n)
        }
        return l10n.t(Projects.runnerAccountNumbered, mapOf("id" to id))
    }

    /** One sign-in on the engine page. [auth] is none for an Antigravity Default on the machine's Gemini key ([envKey]),
     * which has nothing to sign in or pause; its line says what it runs on. [site]: Kimi only, the site its login is on —
     * the account's own, Default's being the engine's. */
    data class AccountLine(val id: String, val name: String, val home: String?, val auth: String?,
                           val signInAccount: String?, val pausedUntil: String?, val envKey: Boolean = false, val loginExpiresAt: String? = null,
                           val site: KimiSite? = null, val plan: String? = null,
                           /** Claude Code on a Mac: its check came back unknown because the login Keychain would not open. */
                           val keychainUnreadable: Boolean = false,
                           /** The language its [subtitle] is said in. */
                           val l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
        val isDefault get() = id == "default"
        /** Where its login lives — a Kimi account's after the site it is on (`kimi.com · ~/.orbit/kimi-accounts/5c2e91a0`), a Cursor CLI
         * account's after its plan (`Free plan · ~/.orbit/cursor/default`) — and, for a Default renamed in Orbit, that it is still the
         * machine's own login. */
        val subtitle get() = l10n.t(Projects.runnerAccountDefault).let { default ->
            listOfNotNull(site?.domain, plan?.let { CursorCopy.plan(it, l10n) }, home, default.takeIf { isDefault && name != default })
        }
            .takeIf { it.isNotEmpty() }?.joinToString(" · ")
    }

    /** Every account an engine is signed into, Default first; one line when it keeps no others, whose answer is the
     * engine's unless that is a Gemini key's rather than Default's Google sign-in (runsOnEnvKey). While Default is removed from Orbit,
     * the accounts that remain, each with its own state — the only one too, which on its own would read the engine's sign-in, on the
     * machine Default's. A Cursor CLI account says the plan Cursor names it on, read off the runner's [usage] of the engine
     * (EngineAccounts.usage). */
    fun accountLines(health: JsonObject, usage: JsonObject? = null, l10n: OrbitL10n = en): List<AccountLine> {
        val accounts = health.list("accounts")
        val kimi = health.str("engine") == "kimi"
        fun plan(account: String) = if (health.str("engine") != ProviderEngines.CURSOR) null
            else accountSnapshotReported(usage, account)?.str("planName")?.takeIf { it.isNotBlank() }
        if (accounts.size < 2 && removedDefault(health) == null) {
            val own = accounts.firstOrNull()
            val envKey = runsOnEnvKey(health, EngineAccounts.DEFAULT, own?.str("auth"))
            return listOf(AccountLine("default", accountLabel("default", accounts, l10n), (own?.str("home") ?: own?.str("codexHome"))?.let(::tildePath),
                if (envKey) null else health.str("auth"), null, own?.str("pausedUntil"), envKey, own?.str("loginExpiresAt"),
                if (kimi) KimiSite.of(health.str("kimiRegion")) else null, plan(EngineAccounts.DEFAULT),
                health.str("auth") == "unknown" && own?.bool("keychainUnreadable") == true, l10n))
        }
        return accounts.map { account ->
            val envKey = runsOnEnvKey(health, account.text("id"), account.str("auth"))
            AccountLine(account.text("id"), accountLabel(account.text("id"), accounts, l10n), (account.str("home") ?: account.str("codexHome"))?.let(::tildePath),
                if (envKey) null else account.str("auth"), account.text("id"), account.str("pausedUntil"), envKey, account.str("loginExpiresAt"),
                if (kimi) KimiSite.of(account.str("kimiRegion")) else null, plan(account.text("id")),
                account.str("auth") == "unknown" && account.bool("keychainUnreadable") == true, l10n)
        }
    }

    /** How far ahead of a login lapsing its line warns: Claude Code's own lead. */
    private const val LOGIN_WARNING_LEAD = 3 * DAY

    /** The warning under a signed-in account whose login lapses within three days, in whole days rounded up the way Claude
     * Code counts them. None further off, past it (the runner reports that signed out), not signed in, or with no time read. */
    fun loginExpiresLine(line: AccountLine, nowMs: Long, l10n: OrbitL10n = en): String? {
        if (line.auth != "yes") return null
        val left = (isoMs(line.loginExpiresAt) ?: return null) - nowMs
        if (left <= 0 || left > LOGIN_WARNING_LEAD) return null
        val days = kotlin.math.ceil(left.toDouble() / DAY).toInt()
        return AccountCopy.loginExpires(days, if (days == 1) AccountCopy.unitDay(l10n) else AccountCopy.unitDays(l10n), l10n)
    }

    /** What a signed-out account costs: nothing runs on it — or, the engine's only account there, on the engine at all. */
    fun signedOutNote(line: AccountLine, alone: Boolean, engine: String, l10n: OrbitL10n = en): String? {
        if (line.auth != "no") return null
        return if (alone) AccountCopy.signedOutAlone(engineName(engine), l10n) else AccountCopy.accountSignedOutNote(l10n)
    }

    /** Why an account's check came back unknown, where the Mac's Keychain is the reason, and the fix
     * (board claude-keychain-unreadable ②). None for every other account. */
    fun keychainUnreadableNote(line: AccountLine, l10n: OrbitL10n = en): String? =
        AccountCopy.keychainUnreadableNote(l10n).takeIf { line.auth == "unknown" && line.keychainUnreadable }

    /** What Add Account calls a new account until the user names it. */
    fun defaultAccountName(accounts: List<JsonObject>, l10n: OrbitL10n = en): String {
        val taken = accounts.map { accountLabel(it.text("id"), accounts, l10n) }.toSet()
        fun numbered(number: Int) = l10n.t(Projects.runnerAccountNumbered, mapOf("id" to number))
        var number = maxOf(accounts.size, 1) + 1
        while (numbered(number) in taken) number++
        return numbered(number)
    }

    /** What became of the last removal asked of this account: under way, or refused in the machine's words. */
    fun removal(state: JsonObject?, engine: String, account: String): Pair<Boolean, String?>? {
        if (state == null || state.str("engine") != engine || state.str("account") != account) return null
        return (state.str("status") == "pending") to (if (state.str("status") == "failed") state.str("message") else null)
    }

    /** A session a refused removal names as running in the account: its title, and its RunStatus as the server says it. */
    data class InUseSession(val id: String, val title: String, val status: String?)

    /** The sessions the machine refused this account's removal over (`sessions`): none unless it was refused for them, and none from a
     * server older than the list. */
    fun inUseSessions(state: JsonObject?, engine: String, account: String): List<InUseSession> {
        if (state == null || state.str("engine") != engine || state.str("account") != account || state.str("status") != "failed") return emptyList()
        return state.list("sessions").mapNotNull { session -> session.str("id")?.let { InUseSession(it, session.str("title").orEmpty(), session.str("status")) } }
    }

    /** Under an account whose removal is under way and waiting on the sessions it moved to another account (`moving`) to leave it;
     * null otherwise, and from a server older than the move. */
    fun movingLine(state: JsonObject?, engine: String, account: String, l10n: OrbitL10n = en): String? {
        if (state == null || state.str("engine") != engine || state.str("account") != account || state.str("status") != "pending") return null
        val count = state.int("moving") ?: return null
        return when {
            count < 1 -> null
            count == 1 -> RunnerAccountCopy.movingOne(engineName(engine), l10n)
            else -> RunnerAccountCopy.movingMany(engineName(engine), count, l10n)
        }
    }

    /** What a runner declares when it signs [engine]'s Default out on request (runner-go default_sign_out.go). */
    fun defaultSignOutCapability(engine: String) = "$engine-default-sign-out/v1"

    /** Whether [line]'s menu offers Sign out…: the Default row of an engine, while it is signed in and its runner declares it can sign it
     * out — an older runner would read the request as a removal. */
    fun offersSignOut(engine: String, line: AccountLine, runner: JsonObject, team: Boolean = false) =
        line.isDefault && line.auth == "yes" && !line.envKey &&
            (if (team) ACCOUNT_SIGN_OUT else defaultSignOutCapability(engine)) in runner.strings("capabilities")

    /** What a runner declares when it signs out any login it is told to, Grok's too: on a team's runner the one login Grok keeps on a
     * machine is a member's, and theirs to sign out. */
    private const val ACCOUNT_SIGN_OUT = "account-sign-out/v1"

    /** Whether Sign out… can be pressed: the runner deletes the credential, so it is online, and one request at a time is in flight. */
    fun canSignOut(offline: Boolean, pending: Boolean) = !offline && !pending

    /** The question before Default's Sign out…, title and body; Claude Code and Codex name their CLI in a terminal, which shares the login. */
    fun signOutQuestion(runner: JsonObject, engine: String, line: AccountLine, l10n: OrbitL10n = en): Pair<String, String> {
        val machine = displayName(runner, l10n = l10n)
        var message = RunnerAccountCopy.defaultSignOutDetail(machine, l10n)
        if (engine == "claude" || engine == "codex") message += " " + RunnerAccountCopy.defaultSignOutTerminal(machine, engine, l10n)
        return RunnerAccountCopy.defaultSignOutTitle(line.name, l10n) to message
    }

    /** The second question, once the runner named [count] sessions running on Default. */
    fun signOutAgainQuestion(line: AccountLine, count: Int, l10n: OrbitL10n = en): Pair<String, String> =
        signOutInUse(line.name, count, l10n) to RunnerAccountCopy.defaultSignOutRunningDetail(l10n)

    fun signOutInUse(name: String, count: Int, l10n: OrbitL10n = en) =
        if (count == 1) RunnerAccountCopy.defaultSignOutRunningOne(name, l10n) else RunnerAccountCopy.defaultSignOutRunningMany(count, name, l10n)

    /** What a runner declares when it can make an added Claude Code account the Default: the swap itself, and moving a session into its
     * account's new folder (RunnersService.setDefaultAccount asks for both). */
    private val CLAUDE_ACCOUNT_SWAP_CAPABILITIES = listOf("claude-account-swap/v1", "claude-account-move/v1")

    /** Whether [line]'s menu offers Set as default: an added Claude Code account's only. */
    fun offersSetDefault(engine: String, line: AccountLine) = engine == "claude" && !line.isDefault

    /** The Set as default this runner has in flight or last finished, when it is [account]'s; null otherwise. */
    fun swapOf(runner: JsonObject, account: String): JsonObject? = runner.obj("claudeAccountSwap")?.takeIf { it.str("account") == account }

    /** Why Set as default can't be chosen now, said where its hint is; null when it can. [pressing]: this page's own request is on its way. */
    fun setDefaultBlocked(runner: JsonObject, offline: Boolean, pressing: Boolean, l10n: OrbitL10n = en): String? = when {
        offline -> RunnerAccountCopy.setDefaultOffline(l10n)
        !runner.strings("capabilities").containsAll(CLAUDE_ACCOUNT_SWAP_CAPABILITIES) -> RunnerAccountCopy.setDefaultUpdate(l10n)
        pressing || runner.obj("claudeAccountSwap")?.str("status") == "pending" -> RunnerAccountCopy.setDefaultBusy(l10n)
        else -> null
    }

    /** The question before [line]'s Set as default, title and body: the swap of the two folders, the terminal, the sessions and the
     * workspaces. The Default's folder is the one the runner reports, else ~/.claude. */
    fun setDefaultQuestion(runner: JsonObject, health: JsonObject, line: AccountLine, l10n: OrbitL10n = en): Pair<String, String> {
        val accounts = health.list("accounts")
        val default = accounts.firstOrNull { it.str("id") == "default" }
        val defaultDir = (default?.str("home") ?: default?.str("codexHome"))?.let(::tildePath) ?: "~/.claude"
        return RunnerAccountCopy.setDefaultTitle(line.name, l10n) to RunnerAccountCopy.setDefaultDetail(line.name, defaultDir,
            accountLabel("default", accounts, l10n), line.home.orEmpty(), displayName(runner, l10n = l10n), l10n)
    }

    /** Under an account while it is being made the Default: how many sessions' turns the swap waits on, and any terminal Claude Code on
     * either folder. Null unless its swap is pending. */
    fun settingDefaultLine(runner: JsonObject, line: AccountLine, l10n: OrbitL10n = en): String? {
        val swap = swapOf(runner, line.id)?.takeIf { it.str("status") == "pending" } ?: return null
        val waiting = swap.list("waitingOn").size
        val said = when (waiting) {
            0 -> RunnerAccountCopy.settingDefault(line.name, l10n)
            1 -> RunnerAccountCopy.settingDefaultOne(line.name, l10n)
            else -> RunnerAccountCopy.settingDefaultMany(line.name, waiting, l10n)
        }
        return if (swap.list("foreignProcesses").isNotEmpty()) "$said ${RunnerAccountCopy.settingDefaultTerminal(l10n)}" else said
    }

    /** A swap of this account's that failed, which puts both logins back: its `message` is the machine's reason. Null otherwise. */
    fun failedSwap(runner: JsonObject, line: AccountLine): JsonObject? = swapOf(runner, line.id)?.takeIf { it.str("status") == "failed" }

    /** What stands over those sessions in place of the machine's sentence, the engine named as its CLI is. */
    fun inUseHeading(engine: String, count: Int, l10n: OrbitL10n = en) =
        if (count == 1) RunnerAccountCopy.inUseOne(engineName(engine), l10n) else RunnerAccountCopy.inUseMany(engineName(engine), count, l10n)

    fun inUseTitle(session: InUseSession, l10n: OrbitL10n = en) = session.title.ifBlank { RunnerAccountCopy.inUseUntitled(l10n) }

    /** A listed session's state, and its dot's tone: in a turn (green), waiting for input (amber), else no words and a grey dot. */
    fun inUseStatus(status: String?, l10n: OrbitL10n = en): Pair<String?, String?> = when (status) {
        "RUNNING", "PENDING" -> RunnerAccountCopy.inUseRunning(l10n) to "ok"
        "AWAITING_INPUT" -> RunnerAccountCopy.inUseWaiting(l10n) to "warn"
        else -> null to null
    }

    /** The Default an engine leaves out while its owner removed it from Orbit (`removedDefault`: its directory, and its name if it was
     * renamed), which the engine page names after the accounts that remain, with the way back. The server marks an engine only while
     * the runner reports another account of it, so this is null whenever Default is in use. */
    fun removedDefault(health: JsonObject): JsonObject? = health.obj("removedDefault")

    /** Whether the engine page draws the removed Default's line: not once its login is off the machine (`auth` no). Shown for yes,
     * unknown, and an apiserver too old to say. */
    fun removedDefaultShown(removed: JsonObject) = removed.str("auth") != "no"

    /** What a removed Default goes by: the name it was given in Orbit, else Default. */
    fun removedDefaultName(removed: JsonObject, l10n: OrbitL10n = en) = removed.str("name")?.takeIf { it.isNotEmpty() } ?: l10n.t(Projects.runnerAccountDefault)

    /** The line that ends an engine's accounts while its Default is removed from Orbit. */
    fun removedDefaultLine(removed: JsonObject, l10n: OrbitL10n = en) =
        RunnerAccountCopy.defaultRemovedLine(removedDefaultName(removed, l10n), tildePath(removed.text("home")), l10n)

    /** How many of the engine's accounts besides [account] stay on the runner: one asked to be removed is as good as gone, though it is
     * listed until the check-in after the machine's "done" drops it (web beingRemoved). */
    fun othersStaying(runner: JsonObject, health: JsonObject, account: String): Int {
        val going = runner.obj("accountRemove")?.takeIf { it.str("engine") == health.str("engine") && it.str("status") in setOf("pending", "done") }
        return health.list("accounts").count { it.text("id") != account && it.text("id") != going?.str("account") }
    }

    /** Whether [line]'s menu offers Remove…: every added account's; Default's while another account of its engine stays to run on
     * (RunnersService.removeAccount) — which takes it off Orbit's list alone, the machine keeping it — and not when it is the only one. */
    fun offersRemove(runner: JsonObject, health: JsonObject, line: AccountLine) = !line.isDefault || othersStaying(runner, health, line.id) > 0

    /** The question before [line]'s Remove…, title and body. Default's, and an added account's while Default is removed, are the web's:
     * that only Orbit stops using Default; that the added account's workspaces then run on Automatic, or, for the last account Orbit
     * uses there, that Orbit uses Default again; while Default is in use, that its workspaces switch to Default. */
    fun removeQuestion(runner: JsonObject, health: JsonObject, line: AccountLine, l10n: OrbitL10n = en): Pair<String, String> {
        val name = displayName(runner, l10n = l10n)
        val title = RunnerAccountCopy.removeTitle(line.name, l10n)
        if (line.isDefault) return title to RunnerAccountCopy.defaultRemoveDetail(name, engineName(health.text("engine")), l10n)
        val removed = removedDefault(health) ?: return title to RunnerAccountCopy.removeDetail(l10n)
        return title to if (othersStaying(runner, health, line.id) > 0) RunnerAccountCopy.removeDetailAutomatic(name, l10n)
            else RunnerAccountCopy.removeDetailLast(name, removedDefaultName(removed, l10n), l10n)
    }

    fun engineUpdateInFlight(install: JsonObject?) = install?.str("mode") == "update" && install.str("status") in setOf("pending", "installing")

    /** One line of what the last Update Engines Now said, and whether it is a failure (drawn red). */
    data class UpdateRelayLine(val text: String, val failed: Boolean = false)

    /**
     * Where the last Update Engines Now got to (iOS `updateRelayLines`). A finished run lists only the engines that need
     * someone: the failures, and an install Orbit may not replace. Current, updated, pinned, waiting for sessions or retried
     * on the next pass sort themselves out, and listing them buried the line that mattered.
     */
    fun updateRelayLines(install: JsonObject?, l10n: OrbitL10n = en): List<UpdateRelayLine> {
        if (install?.str("mode") != "update") return emptyList()
        return when (install.str("status")) {
            "pending" -> listOf(UpdateRelayLine(l10n.t(Projects.machineEngineUpdateQueued)))
            "installing" -> listOf(UpdateRelayLine(l10n.t(Projects.machineEngineUpdateRunning)))
            "done", "failed" -> {
                val message = install.str("message")?.trim().orEmpty()
                if (message.isEmpty()) return listOf(UpdateRelayLine(l10n.t(Projects.machineUpdateNothing)))
                // The runner's own lines stay as it wrote them.
                message.split("\n")
                    .filter { updateLineFailed(it) || it.contains("owned by another user") }
                    .map { UpdateRelayLine(it, failed = updateLineFailed(it)) }
                    .ifEmpty { listOf(UpdateRelayLine(l10n.t(Projects.machineUpdateAllFine))) }
            }
            else -> emptyList()
        }
    }

    /** The runner's own rule for a failed run (`updateRunFailed`, src/runner-go/engineinstall.go), read per line. */
    private fun updateLineFailed(line: String) =
        line.contains("update failed") || line.contains("timed out") || line.contains("does not run")

    // workspaces
    /** A path as a terminal spells it, with the machine's home directory as `~`. */
    fun tildePath(path: String): String {
        if (path == "/root" || path.startsWith("/root/")) return "~" + path.removePrefix("/root")
        for (parent in listOf("/home/", "/Users/")) if (path.startsWith(parent)) {
            val rest = path.removePrefix(parent)
            val user = rest.substringBefore('/')
            if (user.isNotEmpty()) return "~" + rest.removePrefix(user)
        }
        return path
    }

    fun workspaceLine(workspace: JsonObject, l10n: OrbitL10n = en) = listOfNotNull(workspace.str("workDir")?.trim()?.takeIf { it.isNotEmpty() }?.let(::tildePath),
        if (workspace.bool("enableWorktree") == true) l10n.t(Settings.runnerWorkspaceWorktrees) else null).joinToString(l10n.t(Settings.runnerLineSeparator))

    fun runningCount(workspace: JsonObject, counts: List<JsonObject>) =
        counts.firstOrNull { ObjectId.same(it.text("workspaceId"), workspace.text("id")) }?.int("running") ?: 0

    /** The machine page's order: the workspaces with something running first, then by name. Never by how many are running, which
     * would keep moving the rows (web `listedWorkspaces`). */
    fun listedWorkspaces(workspaces: List<JsonObject>, counts: List<JsonObject>) =
        workspaces.sortedWith(compareByDescending<JsonObject> { runningCount(it, counts) > 0 }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.text("name") })

    // about
    /** `0.1.197 · Latest`; a runner behind that installs the release itself says so, and so does one a staged rollout holds
     * back. One that reports where its updates stand says which it is; an older one is judged by runsAsRoot, as before. */
    fun versionValue(runner: JsonObject, latest: String?, managed: Boolean = false, l10n: OrbitL10n = en): String? =
        versionParts(runner, latest, managed, l10n)?.let { (version, waiting) -> listOfNotNull(version, waiting).joinToString(l10n.t(Settings.runnerLineSeparator)) }

    /** [versionValue] in two: what the runner runs, and the release that waits for it (`0.1.197 installs when no turn is running`) or
     * that Orbit moves it, which About says on a line of its own. */
    fun versionParts(runner: JsonObject, latest: String?, managed: Boolean = false, l10n: OrbitL10n = en): Pair<String, String?>? {
        val sep = l10n.t(Settings.runnerLineSeparator)
        // Orbit rolls the managed runner's image: its release and that Orbit updates it, or that Orbit keeps it up to date.
        if (managed) return runner.str("version")?.trim()?.takeIf(::isReleaseVersion)?.let { it to l10n.t(Settings.managedRunnerUpdatedByOrbit) }
            ?: managedBuildLine(runner.str("version"), l10n)?.let { it to null }
        val version = runner.str("version")?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val newest = latest?.trim()?.takeIf { it.isNotEmpty() } ?: return version to null
        if (compareRunnerVersions(version, newest) >= 0) return version + sep + l10n.t(Settings.runnerVersionLatest) to null
        // Held back from a newer beta by the account's Beta updates: its card says so, not that it installs when idle.
        if (RunnerBetaHeld.latest(runner) != null) return version to null
        // Draining or restarting for a release: `0.1.253 · updating to 0.1.254`.
        val report = runner.obj("selfUpdate")
        val target = report?.str("targetVersion")
        if (target != null && report.str("phase") in setOf("draining", "restarting")) return version + sep + RunnerCopy.versionUpdatingTo(target, l10n) to null
        val note = when (runner.obj("selfUpdate")?.str("state")) {
            null -> if (runner.bool("runsAsRoot") == true) l10n.t(Settings.runnerVersionInstallsWhenIdle) else null
            "enabled", "waitingForIdle" -> runner.obj("selfUpdate")?.int("quietWindowSeconds")?.takeIf { it > 0 }
                ?.let { RunnerCopy.versionInstallsWhenQuiet(RunnerCopy.quietMinutes(it), l10n) } ?: l10n.t(Settings.runnerVersionInstallsWhenIdle)
            "heldByRollout" -> l10n.t(Settings.runnerVersionNotRolledOut)
            else -> null
        } ?: return version to null
        return version to "$newest $note"
    }

    /** The runner page's Update card (board 4): a release this runner is behind, in the phase it reports — OrbitKit
     * RunnerPageFormat.UpdateCard. [warn]: amber while it holds work back or restarts. [progressLabel] and [progress]: draining only. */
    data class UpdateCard(val phase: String, val warn: Boolean, val title: String, val tag: String, val body: String,
                          val progressLabel: String? = null, val progress: Float? = null, val turns: List<UpdateTurn> = emptyList())

    /** A turn the drain waits for (the runner's `updateTurns`): its session, title, and `running 1 h 52 min` when the server knows
     * when the run began. */
    data class UpdateTurn(val id: String, val title: String, val running: String?)

    /** The card a runner's report calls for; none with no phase (nothing waiting, or a runner too old to say), no version to
     * name, or a phase this client doesn't know — those keep the page's wording from before. */
    fun updateCard(runner: JsonObject, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): UpdateCard? {
        val report = runner.obj("selfUpdate") ?: return null
        val phase = report.str("phase") ?: return updatedCard(report, nowMs, zone, l10n)
        val version = report.str("targetVersion") ?: return null
        return when (phase) {
            // A runner that reports its quiet window waits for it; one that doesn't keeps the old wording.
            "available" -> UpdateCard(phase, false, RunnerCopy.updateAvailableTitle(version, l10n), l10n.t(Settings.runnerUpdateTagAvailable),
                report.int("quietWindowSeconds")?.takeIf { it > 0 }?.let { RunnerCopy.availableBodyQuiet(it, l10n) } ?: l10n.t(Settings.runnerUpdateAvailableBody))
            "draining" -> {
                val left = report.int("turnsInFlight") ?: 0
                val of = report.int("turnsAtDrain")?.let { maxOf(it, left) }
                val waited = isoMs(report.str("drainingSince"))?.let { updateWaited(maxOf(0L, (nowMs - it) / 60_000).toInt(), l10n) }
                val unit = l10n.t(if ((of ?: left) == 1) Settings.runnerUpdateTurn else Settings.runnerUpdateTurns)
                val count = if (of != null) RunnerCopy.updateWaitingForOf(left, of, unit, l10n) else RunnerCopy.updateWaitingFor(left, unit, l10n)
                val since = report.str("availableSince")?.let { updateClock(it, zone) }
                UpdateCard(phase, true, RunnerCopy.updateDrainingTitle(version, l10n), l10n.t(Settings.runnerUpdateTagDraining),
                    since?.let { RunnerCopy.updateDrainingBody(version, it, l10n) } ?: l10n.t(Settings.runnerUpdateDrainingBodyNoSince),
                    progressLabel = waited?.let { count + l10n.t(Settings.runnerLineSeparator) + it } ?: count,
                    progress = if (of != null && of > 0) (of - left).toFloat() / of else 0f,
                    turns = updateTurns(runner, nowMs, l10n))
            }
            // After the owner's Update Now, the turns it interrupted continue once it is back.
            "restarting" -> UpdateCard(phase, true, RunnerCopy.updateRestartingTitle(version, l10n), l10n.t(Settings.runnerUpdateTagRestarting),
                report.int("interruptedTurns")?.takeIf { it > 0 }?.let { RunnerCopy.updateRestartingBodyInterrupted(it, l10n) }
                    ?: l10n.t(Settings.runnerUpdateRestartingBody))
            "postponed" -> report.str("postponedUntil")?.let { updateClock(it, zone) }?.let { until ->
                UpdateCard(phase, false, RunnerCopy.updatePostponedTitle(version, until, l10n), l10n.t(Settings.runnerUpdateTagPostponed),
                    RunnerCopy.updatePostponedBody(until, l10n))
            }
            else -> null
        }
    }

    /** The owner's running turns on this runner (its `updateTurns`, longest first): the draining card's rows and Update Now's list. */
    fun updateTurns(runner: JsonObject, nowMs: Long, l10n: OrbitL10n = en): List<UpdateTurn> = runner.list("updateTurns").mapNotNull { turn ->
        val turnId = turn.str("id") ?: return@mapNotNull null
        UpdateTurn(turnId, turn.str("title")?.trim()?.takeIf { it.isNotEmpty() } ?: l10n.t(Settings.runnerUpdateUntitledTurn),
            isoMs(turn.str("startedAt"))?.let { RunnerCopy.updateTurnRunning(updateWaited(maxOf(0L, (nowMs - it) / 60_000).toInt(), l10n), l10n) })
    }

    /** The Updated card (board 4): the last update, for a day after it was installed — how long the restart took and how many turns
     * an Update Now interrupted for it, as far as the runner measured them. None with no update recorded, or an older one. */
    private fun updatedCard(report: JsonObject, nowMs: Long, zone: ZoneId, l10n: OrbitL10n): UpdateCard? {
        val to = report.str("lastUpdatedTo") ?: return null
        val atIso = report.str("lastUpdatedAt") ?: return null
        val at = isoMs(atIso) ?: return null
        if (nowMs - at > RunnerCopy.UPDATE_TAG_UPDATED_HOURS * 3_600_000L || at - nowMs > 60_000) return null
        return UpdateCard("updated", false, RunnerCopy.updateUpdatedTitle(to, l10n), updateClock(atIso, zone) ?: return null,
            RunnerCopy.updateUpdatedBody(report.int("lastUpdateSeconds")?.takeIf { it > 0 }?.let { RunnerCopy.updateTook(it, l10n) },
                report.int("lastUpdateInterruptedTurns") ?: 0, l10n))
    }

    /** How long it has waited: `38 min`, `1 h 52 min`, `2 h`. */
    fun updateWaited(minutes: Int, l10n: OrbitL10n = en): String = when {
        minutes < 60 -> l10n.t(Settings.runnerUpdateWaitedMinutes, mapOf("minutes" to minutes))
        minutes % 60 == 0 -> l10n.t(Settings.runnerUpdateWaitedHours, mapOf("hours" to minutes / 60))
        else -> l10n.t(Settings.runnerUpdateWaitedHoursMinutes, mapOf("hours" to minutes / 60, "minutes" to minutes % 60))
    }

    /** The clock time the card names, as the board writes it: `09:58`. */
    fun updateClock(iso: String, zone: ZoneId = ZoneId.systemDefault()) = isoMs(iso)?.let { format("HH:mm", it, zone) }

    /** `Updated from 0.1.189 · Sep 20, 4:00 PM`: how it came to the version it runs, in the reader's time zone; none from a runner
     * that doesn't report its updates, hasn't updated itself yet, or was moved to another version by hand since. */
    fun lastUpdate(runner: JsonObject, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? {
        val report = runner.obj("selfUpdate") ?: return null
        val at = report.str("lastUpdatedAt")?.let { lastSeen(it, zone, l10n) } ?: return null
        if (report.str("lastUpdatedTo").let { it != null && it != runner.str("version")?.trim() }) return null
        val updated = report.str("lastUpdatedFrom")?.let { l10n.t(Settings.runnerUpdatedFrom, mapOf("version" to it)) } ?: l10n.t(Settings.runnerUpdated)
        return updated + l10n.t(Settings.runnerLineSeparator) + at
    }

    fun runsAsValue(runner: JsonObject, l10n: OrbitL10n = en) = when (runner.bool("runsAsRoot")) {
        true -> "root"; false -> l10n.t(Settings.runnerRunsAsRegularUser); null -> null
    }

    fun lastCheckIn(runner: JsonObject, nowMs: Long, l10n: OrbitL10n = en) = runner.str("lastHeartbeatAt")?.takeIf { it.isNotEmpty() }
        ?.let { ago(it, nowMs, l10n).replaceFirstChar { c -> c.uppercase() } }

    fun registered(runner: JsonObject, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en) =
        runner.str("enrolledAt")?.let { day(it, nowMs, zone, l10n) }

    // times, in the reader's own time zone and language: English's dates keep their US shape
    private fun format(pattern: String, ms: Long, zone: ZoneId, l10n: OrbitL10n = en) =
        DateTimeFormatter.ofPattern(pattern, Locale.forLanguageTag(l10n.language.tag))
            .withZone(zone).format(Instant.ofEpochMilli(ms))
    private fun sameDay(a: Long, b: Long, zone: ZoneId) = Instant.ofEpochMilli(a).atZone(zone).toLocalDate() == Instant.ofEpochMilli(b).atZone(zone).toLocalDate()
    private fun sameYear(a: Long, b: Long, zone: ZoneId) = Instant.ofEpochMilli(a).atZone(zone).year == Instant.ofEpochMilli(b).atZone(zone).year

    /** `10:59 AM` today, `Thu, Oct 2 at 11:59 AM` on another day. */
    fun resetsWhen(iso: String, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? {
        val at = isoMs(iso) ?: return null
        if (l10n.language != UiLanguage.EN) {
            // The composer's reset times, said the reader's way (ComposerWords.resetsLine).
            return format(if (sameDay(at, nowMs, zone)) "HH:mm" else "${l10n.t(Settings.machineSetupDateSameYearPattern)} EEE HH:mm", at, zone, l10n)
        }
        val time = format("h:mm a", at, zone)
        return if (sameDay(at, nowMs, zone)) time else "${format("EEE, MMM d", at, zone)} at $time"
    }
    fun resetsLine(row: UsageRow, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en) =
        row.window.str("resetsAt")?.let { resetsWhen(it, nowMs, zone, l10n) }?.let { l10n.t(Sessions.composerResetsAt, mapOf("time" to it)) }
    /** `Sep 14, 10:25 PM`. */
    fun lastSeen(iso: String, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en) =
        isoMs(iso)?.let { format(l10n.t(Sessions.composerResetDatePattern), it, zone, l10n) }
    /** `Sep 13`, with its year when it isn't this one. */
    fun day(iso: String, nowMs: Long, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? {
        val at = isoMs(iso) ?: return null
        return format(l10n.t(if (sameYear(at, nowMs, zone)) Settings.machineSetupDateSameYearPattern else Settings.machineSetupDateOtherYearPattern),
            at, zone, l10n)
    }

    // Add Runner
    /** The instance's origin, which install.sh and the runner binaries are served from. */
    fun origin(server: String): String = runCatching {
        val uri = java.net.URI(server)
        "${uri.scheme}://${uri.host}${if (uri.port != -1) ":${uri.port}" else ""}"
    }.getOrNull()?.takeIf { !it.contains("null") } ?: server.trimEnd('/')

    fun installCommand(platform: String, origin: String) =
        if (platform == "Windows") RunnerCopy.installCommandWindows(origin) else RunnerCopy.installCommandUnix(origin)

    /** The first runner online now that wasn't when the wait began. */
    fun newlyOnline(runners: List<JsonObject>, baseline: Set<String>) = runners.firstOrNull { it.bool("online") == true && it.text("id") !in baseline }

    /** The code `orbit register` printed, as the server spells it, once all ten characters are in. */
    fun deviceCode(typed: String): String? {
        val characters = typed.uppercase().filter { it.isLetterOrDigit() }
        if (characters.length != 10 || characters.any { it.code > 127 }) return null
        return "${characters.take(5)}-${characters.takeLast(5)}"
    }

    /** The notice under a request whose name a runner of this account already has (OrbitKit deviceNameTakenDetail): when that runner was
     * last online, if the server says, then what re-registering does. */
    fun deviceNameTakenDetail(device: JsonObject, nowMs: Long, l10n: OrbitL10n = en): String =
        device.str("existingLastSeenAt")?.takeIf { it.isNotEmpty() }
            ?.let { "${RunnerCopy.deviceLastOnline(ago(it, nowMs, l10n), l10n)} ${RunnerCopy.deviceNameTakenDetail(l10n)}" }
            ?: RunnerCopy.deviceNameTakenDetail(l10n)

    /** AccountPause.presets, in minutes: the pauses offered beside the quota's reset and a time of the reader's own. */
    fun pausePresets(l10n: OrbitL10n = en) = listOf(
        60 to l10n.t(Projects.runnerPausePreset1h),
        8 * 60 to l10n.t(Projects.runnerPausePreset8h),
        24 * 60 to l10n.t(Projects.runnerPausePreset1d),
        3 * 24 * 60 to l10n.t(Projects.runnerPausePreset3d),
    )

    val PAUSE_PRESETS = pausePresets()

    /** The longest pause the server takes: 7 days. */
    const val PAUSE_MAX_MINUTES = 7 * 24 * 60

    /** AccountPause.minutes(until:): whole minutes, never ending before [at]; null when that is past or more than 7 days away. */
    fun pauseMinutesUntil(at: Long, nowMs: Long): Int? =
        Math.ceil((at - nowMs) / 60_000.0).takeIf { it >= 1 && it <= PAUSE_MAX_MINUTES }?.toInt()

    /** When an account's quota resets, and the window that does. */
    data class PauseReset(val label: String, val at: Long)

    /** AccountPause.reset: the weekly window's reset, else any other's, that a pause can reach. Of several, the last — the
     * quota is whole again only then. */
    fun pauseReset(rows: List<UsageRow>, nowMs: Long): PauseReset? {
        val known = rows.mapNotNull { row ->
            isoMs(row.window.str("resetsAt"))?.takeIf { pauseMinutesUntil(it, nowMs) != null }?.let { PauseReset(row.label, it) }
        }
        return known.filter { it.label.contains("weekly", ignoreCase = true) }.ifEmpty { known }.maxByOrNull { it.at }
    }

    fun isPaused(until: String?, nowMs: Long) = isoMs(until)?.let { it > nowMs } == true
}

/** PlanUsage.snapshot(for:): an engine's own quota, nested or a legacy flat one; never another engine's. A flat payload keeps
 * its `accounts`: its own windows are Default's, every other account's snapshot sits beside them (web planUsageSnapshotForProvider). */
internal fun planUsageSnapshot(usage: JsonObject?, provider: String): JsonObject? {
    usage ?: return null
    val flat = JsonObject(usage.filterKeys { it !in setOf("claude", "codex", "kimi", ProviderEngines.CURSOR, ProviderEngines.GROK) })
    return when (provider) {
        "codex" -> usage.obj("codex") ?: flat.takeIf { it.str("provider") == "codex" || it.obj("primary") != null || it.obj("secondary") != null || it.list("rateLimits").isNotEmpty() }
        "kimi" -> usage.obj("kimi") ?: flat.takeIf { it.str("provider") == "kimi" }
        "claude" -> usage.obj("claude") ?: flat.takeIf { it.str("provider") == null || it.str("provider") == "claude" }
        // Cursor CLI's is only ever nested (PlanUsage.cursor); a flat one names itself.
        ProviderEngines.CURSOR -> usage.obj(ProviderEngines.CURSOR) ?: flat.takeIf { it.str("provider") == ProviderEngines.CURSOR }
        ProviderEngines.GROK -> usage.obj(ProviderEngines.GROK) ?: flat.takeIf { it.str("provider") == ProviderEngines.GROK }
        else -> null
    }
}

/** CodexAccounts.snapshot: Default's windows are the snapshot's own, another account's its entry under `accounts`. */
internal fun accountSnapshot(usage: JsonObject?, account: String): JsonObject? {
    usage ?: return null
    if (account != "default") return usage.obj("accounts")?.obj(account)
    if (usage["accounts"] == null) return usage
    val own = JsonObject(usage - "accounts")
    return own.takeIf { EngineAccounts.windows(it).isNotEmpty() }
}

/** accountSnapshot with the web codexAccountSnapshot's presence rather than its windows: whether the runner reported
 * anything for this account at all. Default counts once the snapshot carries more than its `provider` — a windowless
 * but read Default still has fetchedAt, which accountSnapshot collapses to null, and kimiNoQuotaLimit must tell that
 * from a read never made or failed; any other account counts by its entry under `accounts`, as there. */
internal fun accountSnapshotReported(usage: JsonObject?, account: String): JsonObject? {
    usage ?: return null
    if (account != "default") return usage.obj("accounts")?.obj(account)
    if (usage["accounts"] == null) return usage
    val own = JsonObject(usage - "accounts")
    return own.takeIf { reported -> reported.keys.any { it != "provider" } }
}

/** Web kimiNoQuotaLimit (planUsage.ts): a Kimi login whose plan carries no quota limit — its quota was read and the
 * answer held no window at all. The coding share of the month (monthCode) counts though it is never drawn: a plan
 * that reports it has a limit. */
internal fun kimiNoQuotaLimit(snapshot: JsonObject?): Boolean =
    snapshot != null && snapshot.str("provider") == "kimi" && EngineAccounts.windows(snapshot).isEmpty()

/** Cursor's included-allowance cents as "$12.34 left" (web `cursorCentsLeftLabel`). */
internal fun cursorCentsLeftLabel(cents: Double): String {
    val dollars = maxOf(0.0, cents) / 100.0
    val text = if (dollars % 1.0 == 0.0) dollars.toInt().toString() else String.format("%.2f", dollars)
    return "$$text left"
}

/**
 * A Cursor CLI account's included usage as rows (web cursorRows): one window, its period's — a paid plan's week, else the billing month.
 * Prefer remaining/limit cents when Cursor sent them; else percentUsed above 0. Its bare 0% is no reading
 * (docs/cursor-runtime-contract.md §11), so an account with neither has no row and every reader says "Usage unavailable".
 * Whether the account is spent is not a reading at all but a turn that met the limit ([cursorUsageLimit]).
 */
private fun cursorUsageRows(snapshot: JsonObject): List<UsageRow> {
    val included = snapshot.obj("includedUsage") ?: return emptyList()
    val label = if (included.str("period") == "weekly") "Weekly limit" else "Monthly limit"
    fun window(utilization: Double) = buildJsonObject {
        put("utilization", utilization); included.str("resetsAt")?.let { put("resetsAt", it) }
    }
    val allowance = included.dbl("limitCents")?.takeIf { it.isFinite() && it > 0 }
    val remaining = included.dbl("remainingCents")?.takeIf { it.isFinite() }
    if (allowance != null && remaining != null) {
        val used = ((allowance - remaining) / allowance * 100).coerceIn(0.0, 100.0)
        return listOf(UsageRow("included", label, null, window(used), remaining = true, headline = cursorCentsLeftLabel(remaining)))
    }
    if (remaining != null) {
        return listOf(UsageRow("included", label, null, window(0.0), remaining = true, headline = cursorCentsLeftLabel(remaining)))
    }
    val used = included.dbl("percentUsed")?.takeIf { it.isFinite() && it > 0 } ?: return emptyList()
    return listOf(UsageRow("included", label, null, window(used)))
}

/**
 * When a Cursor CLI account met Cursor's usage limit this period ("Upgrade your plan to continue", contract §12): spent until its included
 * usage resets — [CursorSpent.resetsAt] when Cursor named that — and not at all once that has passed, or for a limit met before this period began
 * (web cursorUsageLimit). Null for an account that can run.
 */
internal data class CursorSpent(val resetsAt: String?)

internal fun cursorUsageLimit(snapshot: JsonObject?, nowMs: Long): CursorSpent? {
    val included = snapshot?.obj("includedUsage") ?: return null
    val reached = isoMs(included.str("limitReachedAt")) ?: return null
    if (isoMs(included.str("startsAt"))?.let { reached < it } == true) return null
    val resets = isoMs(included.str("resetsAt"))
    if (resets != null && resets <= nowMs) return null
    return CursorSpent(included.str("resetsAt")?.takeIf { resets != null && resets > reached })
}

/** `usageRows` as they stand at [nowMs]: a window whose reset has passed reads as the fresh window it now is — nothing used,
 * no reset to name. An Antigravity bucket stays as agy read it. */
internal fun currentUsageRows(snapshot: JsonObject, nowMs: Long): List<UsageRow> = usageRows(snapshot).map { row ->
    val resets = isoMs(row.window.str("resetsAt"))
    if (row.remaining || resets == null || resets > nowMs) row
    else row.copy(window = buildJsonObject {
        put("utilization", 0); row.window.str("label")?.let { put("label", it) }; row.window.int("windowDurationMins")?.let { put("windowDurationMins", it) }
    })
}

/** The group an Antigravity bucket belongs to, from its id, which agy spells `<group>-<window>`:
 * `gemini` for `gemini-5h`, `gemini-argon-wtu` for `gemini-argon-wtu-weekly` (shared `bucketGroup`). */
private fun bucketGroup(bucket: JsonObject): String {
    val id = bucket.text("id").lowercase()
    val suffix = "-${bucket.text("window").lowercase()}"
    return if (id.endsWith(suffix)) id.dropLast(suffix.length) else id
}

/**
 * The buckets of an Antigravity account that a run on [model] spends (iOS `PlanUsageBucket.spent(by:of:)`, shared
 * `antigravityModelBuckets`). A `gemini-` model spends the `gemini` group and any other model the `3p` group, unless a
 * group of their own names the model (`gemini-argon-wtu`, of `gemini-4-argon`). Every bucket when no model is named or
 * no group is the model's.
 */
internal fun antigravityModelBuckets(buckets: List<JsonObject>, model: String?): List<JsonObject> {
    val name = model?.trim()?.lowercase().orEmpty()
    if (name.isEmpty()) return buckets
    val family = if (name.startsWith("gemini-")) "gemini" else "3p"
    val words = name.split('-').filter { it.isNotEmpty() }.toSet()
    val own = buckets.filter { bucket ->
        val group = bucketGroup(bucket)
        group.startsWith("$family-") && group.drop(family.length + 1).split('-').any { it.isNotEmpty() && it in words }
    }
    if (own.isNotEmpty()) return own
    val shared = buckets.filter { bucketGroup(it) == family }
    return shared.ifEmpty { buckets }
}

/** PlanUsageSnapshot.bindingRow: the window that stops this login, or will stop it first — a spent one before any other (of
 * several, the one that resets last), else the one closest to its limit, a tie going to the first. Of an Antigravity account,
 * only the buckets a run on [model] spends ([antigravityModelBuckets], iOS `PlanUsageBucket.spent(by:of:)`). */
internal fun bindingRow(snapshot: JsonObject, nowMs: Long, model: String? = null): UsageRow? {
    val spends = if (snapshot.str("provider") == "antigravity")
        antigravityModelBuckets(snapshot.list("buckets"), model).map { it.text("id") }.toSet()
    else null
    val current = currentUsageRows(snapshot, nowMs).filter { spends == null || it.key in spends }
    val spent = current.filter { it.utilization >= 100 }
    // A spent window with no reset named holds the login for as long as anyone can tell.
    fun reset(row: UsageRow) = isoMs(row.window.str("resetsAt")) ?: Long.MAX_VALUE
    if (spent.isNotEmpty()) return spent.drop(1).fold(spent.first()) { latest, row -> if (reset(row) > reset(latest)) row else latest }
    return current.drop(1).fold(current.firstOrNull()) { tightest, row -> if (tightest == null || row.utilization > tightest.utilization) row else tightest }
}

private fun codexWindowLabel(window: JsonObject, secondary: Boolean): String {
    window.int("windowDurationMins")?.let { minutes ->
        fun near(expected: Int) = minutes >= expected * 0.95 && minutes <= expected * 1.05
        when {
            near(5 * 60) -> return "5h limit"
            near(24 * 60) -> return "Daily limit"
            near(7 * 24 * 60) -> return "Weekly limit"
            near(30 * 24 * 60) -> return "Monthly limit"
            near(365 * 24 * 60) -> return "Annual limit"
        }
    }
    if (window.str("label") == "5-hour limit") return "5h limit"
    return window.str("label") ?: if (secondary) "Secondary usage limit" else "Usage limit"
}

/** PlanUsageSnapshot.rows: present windows in provider order, every Codex rate-limit bucket kept, each Antigravity bucket
 * by the share used ("Weekly" / "5-hour", grouped by the bucket's id), and Kimi Code's in the words of its own /usage
 * panel — the month as one row, its total: the coding share of it (`monthCode`) is not a row of its own. */
internal fun usageRows(snapshot: JsonObject): List<UsageRow> {
    if (snapshot.str("provider") == ProviderEngines.CURSOR) return cursorUsageRows(snapshot)
    if (snapshot.str("provider") == "antigravity") return snapshot.list("buckets").map { bucket ->
        val window = bucket.text("window")
        val label = when (window) { "weekly" -> "Weekly"; "5h" -> "5-hour"; else -> window }
        UsageRow(bucket.text("id"), label, bucket.text("id"), buildJsonObject {
            put("utilization", (1 - (bucket.dbl("remainingFraction") ?: 0.0)) * 100); bucket.str("resetTime")?.let { put("resetsAt", it) }
        })
    }
    val limits = snapshot.list("rateLimits")
    val codex = snapshot.str("provider") == "codex" || snapshot.obj("primary") != null || snapshot.obj("secondary") != null || limits.isNotEmpty()
    if (codex) {
        val buckets = (limits.ifEmpty {
            listOf(buildJsonObject {
                put("limitId", snapshot.str("limitId") ?: "codex"); snapshot.str("limitName")?.let { put("limitName", it) }
                snapshot.obj("primary")?.let { put("primary", it) }; snapshot.obj("secondary")?.let { put("secondary", it) }
            })
        }).sortedBy { it.str("limitId") ?: "codex" }
        return buckets.flatMapIndexed { bucketIndex, bucket ->
            val windows = listOfNotNull(bucket.obj("primary")?.let { Triple("primary", false, it) }, bucket.obj("secondary")?.let { Triple("secondary", true, it) })
            val bucketLabel = bucket.str("limitName") ?: bucket.str("limitId") ?: "codex"
            val prefixed = !bucketLabel.equals("codex", ignoreCase = true)
            windows.mapIndexed { windowIndex, (field, secondary, window) ->
                val base = codexWindowLabel(window, secondary)
                UsageRow("${bucket.str("limitId") ?: bucketLabel}-$bucketIndex-$field",
                    if (prefixed && windows.size == 1) "$bucketLabel $base" else base,
                    if (prefixed && windows.size > 1 && windowIndex == 0) "$bucketLabel limit" else null, window)
            }
        }
    }
    val named = if (snapshot.str("provider") == "kimi") listOf("fiveHour" to "5h limit", "sevenDay" to "Weekly limit", "month" to "Monthly limit")
        else listOf("fiveHour" to "5-hour limit", "sevenDay" to "Weekly · all models", "sevenDayOpus" to "Weekly · Opus", "sevenDaySonnet" to "Weekly · Sonnet")
    return named.mapNotNull { (key, label) -> snapshot.obj(key)?.let { UsageRow(key, it.str("label") ?: label, null, it) } }
}
