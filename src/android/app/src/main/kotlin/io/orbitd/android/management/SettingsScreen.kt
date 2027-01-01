package io.orbitd.android.management

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import io.orbitd.android.cards.LocalSettingsAnchor
import io.orbitd.android.cards.SettingChangedLine
import io.orbitd.android.cards.settingRow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.orbitd.android.BuildConfig
import io.orbitd.android.R
import io.orbitd.android.core.cards.AccountSandbox
import io.orbitd.android.core.cards.AccountSandboxes
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.UiLanguagePreference
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.core.i18n.generated.Auth
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.promptoptimizer.PromptOptimizerCopy
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.composer.ManagementGithub
import io.orbitd.android.composer.FollowManagedRunner
import io.orbitd.android.composer.MachineSetup
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.composer.NewWorkspaceCopy
import io.orbitd.android.composer.rememberManagedRunner
import androidx.compose.runtime.saveable.rememberSaveable
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.TeamPage
import io.orbitd.android.navigation.*
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.LocalAccountsStore
import io.orbitd.android.teams.TEAM_MEMBERS
import io.orbitd.android.teams.TEAM_PUSHING
import io.orbitd.android.teams.TEAM_VISIBILITY
import io.orbitd.android.teams.TeamAdminOnly
import io.orbitd.android.teams.TeamSettingsPage
import io.orbitd.android.translation.TranslationCopy
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import io.orbitd.android.ui.OrbitDropdownMenu

/** Settings' own pages; "workspace" is the workspace list's gear, "profile" the header's edit card and "account" the Profile row's page;
 * "providers" is the Providers half of the Machines & models page, whose pool and key pages ("machines-and-models" with a
 * record) are one push further, as is Providers' Model routing ("model-routing"); the machines are listed on the Settings home itself. */
@Composable
fun SettingsScreen(api: ManagementApi, route: OrbitRoute, revision: Long, open: (OrbitRoute) -> Unit, back: () -> Unit,
    logout: () -> Unit, changed: () -> Unit, workspaceDeleted: () -> Unit, deviceAlerts: () -> Boolean?,
    notifications: @Composable () -> Unit, about: @Composable () -> Unit, driveStorage: String? = null, newSession: () -> Unit = {},
    fromSettings: Boolean = false, openWorkspace: (String) -> Unit = {}, deleteAccount: (suspend () -> Unit)? = null) {
    // An `orbit-settings:` link names the row it opened Settings for (route.recordId): its page scrolls to it and flashes it.
    CompositionLocalProvider(LocalSettingsAnchor provides route.recordId) { SettingsPages(api, route, revision, open, back, logout, changed,
        workspaceDeleted, deviceAlerts, notifications, about, driveStorage, newSession, fromSettings, openWorkspace, deleteAccount) }
}

@Composable
private fun SettingsPages(api: ManagementApi, route: OrbitRoute, revision: Long, open: (OrbitRoute) -> Unit, back: () -> Unit,
    logout: () -> Unit, changed: () -> Unit, workspaceDeleted: () -> Unit, deviceAlerts: () -> Boolean?,
    notifications: @Composable () -> Unit, about: @Composable () -> Unit, driveStorage: String?, newSession: () -> Unit,
    fromSettings: Boolean, openWorkspace: (String) -> Unit, deleteAccount: (suspend () -> Unit)?) {
    when (route.id) {
        "profile" -> EditProfile(api, revision, back)
        "account" -> ProfileSettingsPage(api, revision, open)
        "password" -> ChangePassword(api)
        TEAM_MEMBERS, TEAM_VISIBILITY, TEAM_PUSHING -> TeamSettingsPage(route.id)
        "machines-and-models" -> {
            val page = @Composable { MachinesAndModelsSettings(api, revision, route.recordId, open, back, newSession) }
            // A member puts a key or an account of their own in a team's pool; everything else here is an admin's to change.
            if (route.recordId != null) TeamAdminOnly(if (route.recordId.startsWith("shared:")) AccountRole.MEMBER else AccountRole.ADMIN, content = page) else page()
        }
        // No Settings row opens it now (the list holds the machines); a task's Open account and an orbit://settings/machines link still do.
        "machines" -> MachinesAndModelsPage(api, revision, open, MachinesAndModelsPart.MACHINES)
        "providers" -> TeamAdminOnly(opens = AccountRole.MEMBER) { MachinesAndModelsPage(api, revision, open, MachinesAndModelsPart.PROVIDERS) }
        "model-routing" -> TeamAdminOnly { ModelRoutingPage(api, revision) }
        "appearance" -> AppearanceSettingsPage(api, revision)
        "sessions" -> SessionSettingsPage(api, revision)
        "workspace" -> TeamAdminOnly { WorkspaceSettings(api, route.workspaceId, revision, back, workspaceDeleted, changed, open,
            fromSettings = fromSettings, openWorkspace = route.workspaceId?.let { id -> { openWorkspace(id) } }) }
        "sharing" -> SharingSettings(api, revision, open)
        "github" -> GithubSettingsPage(remember(api) { ManagementGithub(api) }, revision)
        "sandboxes" -> SandboxesSettingsPage(api, revision, open)
        "access-tokens" -> AccessTokensSettings(api, revision)
        "share" -> route.recordId?.split(':', limit = 2)?.takeIf { it.size == 2 }?.let { (kind, id) -> ShareResourceSettings(api, revision, kind, id) }
        "admin" -> AdminSettings(api, revision, route.recordId, open, back)
        "notifications" -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)) {
            notifications()
            NotificationsPreferences(api, revision)
        }
        // Android only: the installed version and its updates from GitHub (iOS updates through TestFlight).
        // Build information sits here since the list lost its version line (iOS's Settings has none).
        "about" -> {
            val l10n = LocalOrbitL10n.current
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
                about()
                SettingsGroup(null) {
                    ListItem(
                        headlineContent = { Text(l10n.t(Settings.buildInformation)) },
                        colors = settingsRowColors(),
                        leadingContent = { SettingsIcon(R.drawable.ic_info) },
                        trailingContent = {
                            Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(16.dp),
                                tint = MaterialTheme.colorScheme.onSurfaceVariant)
                        },
                        modifier = Modifier.clickable(role = Role.Button) { open(OrbitRoute(Destination.BUILD)) },
                    )
                }
                Spacer(Modifier.height(24.dp))
            }
        }
        else -> SettingsHome(api, revision, open, logout, deviceAlerts, driveStorage, deleteAccount)
    }
}

fun settingsTitle(page: String?, record: String? = null, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = when (page) {
    "share" -> ShareCopy.title(record?.substringBefore(':') ?: "SESSION")
    "profile" -> l10n.t(Settings.pageEditProfile); "account" -> l10n.t(Settings.groupProfile); "password" -> l10n.t(Settings.changePassword)
    // A pool's page and a DeepSeek key's are titled by its name once read, as iOS titles them.
    "machines-and-models" -> when {
        record?.startsWith("key:") == true -> providerKeyTitle(record.removePrefix("key:"))
        record?.startsWith("cursor-key:") == true -> providerKeyTitle(record.removePrefix("cursor-key:"))
        record != null -> poolTitle(record.substringAfter(':'))
        else -> null
    } ?: l10n.t(Settings.pageMachinesAndModels)
    "machines" -> l10n.t(Settings.groupMachines); "providers" -> l10n.t(Settings.groupProviders); "model-routing" -> l10n.t(Settings.pageModelRouting)
    "appearance" -> l10n.t(Settings.appearance)
    "sessions" -> l10n.t(Settings.pageGeneral); "workspace" -> l10n.t(Settings.pageWorkspaceSettings); "sharing" -> l10n.t(Settings.pageSharedLinks); "access-tokens" -> l10n.t(Settings.pageAccessTokens)
    TEAM_MEMBERS -> "Members"; TEAM_VISIBILITY -> "Visibility"; TEAM_PUSHING -> TeamAccounts.PushAsMeCopy.TITLE
    "github" -> l10n.t(Settings.pageGithub); "sandboxes" -> l10n.t(Settings.pageSandboxes); "admin" -> l10n.t(Common.navAdmin); "notifications" -> l10n.t(Settings.pageNotifications); "about" -> l10n.t(Settings.pageAbout); else -> l10n.t(Settings.title)
}

/** SettingsHome.runnersValue: "3 of 4 online" — how many of the account's machines can take work right now. */
internal fun settingsRunnersValue(runners: List<JsonObject>, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
    if (runners.isEmpty()) l10n.t(Common.none) else l10n.t(Common.onlineOfTotal, mapOf("online" to runners.count { it.flag("online") }, "total" to runners.size))

internal fun settingsSharedLinksValue(active: Int, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
    if (active > 0) l10n.t(Common.activeCount, mapOf("count" to active)) else l10n.t(Common.none)

/** SettingsHome.accessTokensValue: "3 active" — the tokens that still work. */
internal fun settingsAccessTokensValue(active: Int, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
    if (active > 0) l10n.t(Common.activeCount, mapOf("count" to active)) else l10n.t(Common.none)

/** SettingsHome.title(.general): Personal's first row, which opens the account's five session settings, and that page's title (the
 * web nav's label). The route keeps its old id, "sessions". */
internal const val GENERAL = "General"

/** SettingsHome.header(.personal): Personal's header. */
internal const val SETTINGS_PERSONAL = "Personal"
/** SettingsHome.header(.resources): Storage and Sandboxes, shown only while Drive or Sandboxes is enabled. */
internal const val SETTINGS_RESOURCES = "Resources"
/** SettingsHome.title(.profile): the row opening the email and Change password, and that page's title. */
internal const val SETTINGS_PROFILE = "Profile"
internal const val SETTINGS_STORAGE = "Storage"
/** SettingsHome.title(.providers): the row opening the pools' half of the Machines & models page, and that page's title. */
internal val SETTINGS_PROVIDERS: String get() = OrbitL10n(UiLanguage.EN).t(Settings.groupProviders)
/** SettingsHome.header(.workspaces): every workspace, most recently used first, and New workspace (docs/mocks/mobile-workspace-settings). */
internal const val SETTINGS_WORKSPACES = "Workspaces"
/** SettingsHome.openWorkspace: link at the top of a workspace's Settings page when opened from Settings Home. */
internal const val SETTINGS_OPEN_WORKSPACE = "Open workspace"

/** SettingsHome.workspacesByRecentUse: most recently used first; never-used last, keeping the list's own order. */
internal fun settingsWorkspacesByRecentUse(workspaces: List<JsonObject>): List<JsonObject> {
    fun at(w: JsonObject): Long = w.str("lastActiveAt")?.let {
        runCatching { Instant.parse(it).toEpochMilli() }.getOrNull()
    } ?: 0L
    return workspaces.withIndex()
        .sortedWith(compareByDescending<IndexedValue<JsonObject>> { at(it.value) }.thenBy { it.index })
        .map { it.value }
}

/** SettingsHome.workspaceMachineLabel: `"N machines"` when multiple machines are attached, else the primary machine's name. */
internal fun settingsWorkspaceMachineLabel(workspace: JsonObject, runners: List<JsonObject>, managedRunnerId: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
    val attached = workspace["machines"] as? JsonArray
    if (attached != null && attached.size > 1) return l10n.t(Common.machinesCount, mapOf("count" to attached.size))
    val recommendedId = workspace.str("recommendedMachineId")?.let { rec ->
        attached?.mapNotNull { it as? JsonObject }?.firstOrNull { ObjectId.same(it.text("id"), rec) }?.str("runnerId")
    } ?: attached?.mapNotNull { it as? JsonObject }?.firstOrNull()?.str("runnerId")
    val runnerId = recommendedId ?: workspace.str("runnerId") ?: return null
    val runner = runners.firstOrNull { ObjectId.same(it.text("id"), runnerId) } ?: return null
    // A team has a Cloud Machine for each of its seats, told apart by their names.
    return if (!TeamMachines.isCloudMachine(runner) && RunnerPage.isManaged(runner.text("id"), managedRunnerId, runner.flag("managed"))) RunnerCopy.MANAGED_RUNNER_LABEL
    else runner.str("displayName")?.ifBlank { null } ?: runner.text("name").ifBlank { null }
}

/** SettingsHome.workspaceSubtitle: repository without scheme/suffix when known, else the machine label. */
internal fun settingsWorkspaceSubtitle(workspace: JsonObject, runners: List<JsonObject>, managedRunnerId: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
    val raw = workspace.str("repoUrl")?.trim().orEmpty()
    if (raw.isNotEmpty()) {
        val trimmed = raw.removePrefix("https://").removePrefix("http://").removeSuffix(".git")
        if (trimmed.isNotEmpty()) return trimmed
    }
    return settingsWorkspaceMachineLabel(workspace, runners, managedRunnerId, l10n)
}

/** SettingsHome.needsYouValue: "1 needs you", "3 need you" — null with none. */
internal fun settingsNeedsYouValue(count: Int, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? =
    if (count <= 0) null else l10n.t(Common.needsYouCount, mapOf("count" to count))

/** SettingsCopy's hints for the Sessions page's other rows, each its row's footer there, in the web Settings page's words. */
internal const val DEFAULT_PERMISSION_HINT = "The mode a new session starts in, unless the composer picks another. Account-wide: the mode is a property of the run, not of the workspace it runs in."
internal const val SESSION_ORCHESTRATION_HINT = "Sessions in every workspace can start and manage other sessions, and manage your agents and runners, through the orbit MCP tools and CLI: create, change and delete agents, install engines on runners and delete them. Off → those tools are hidden and refused."
internal const val CARD_FREE_TASK_CREATES = "Tasks a session files without asking"
internal const val CARD_FREE_TASK_CREATES_HINT = "After this many, each task a session creates waits for your OK on a card. 0 asks for every one."
internal const val DEFAULT_CARD_FREE_TASK_CREATES = 8
internal const val MAX_CARD_FREE_TASK_CREATES = 50
internal fun cardFreeTaskCreates(preferences: JsonObject?): Int =
    (preferences?.get("cardFreeTaskCreates") as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.coerceIn(0, MAX_CARD_FREE_TASK_CREATES)
        ?: DEFAULT_CARD_FREE_TASK_CREATES
internal const val SUGGESTED_REPLIES = "Suggested replies"
internal const val SUGGESTED_REPLIES_HINT = "When a Claude turn ends, the empty message box offers what you'd probably type next. Each suggestion is one more request on that session's Claude account."

/** The smart model selection switch, on Providers › Model routing as the web's ModelRoutingPage has it: its name doesn't say what it
 * does, so the web's hint is under it. */
internal val SMART_MODEL_SELECTION: String get() = OrbitL10n(UiLanguage.EN).t(Settings.routeByTier)
internal val SMART_MODEL_SELECTION_HINT: String get() = OrbitL10n(UiLanguage.EN).t(Settings.routeByTierFull)

/** UserPreferences.smartModelSelection: off only for an explicit boolean false; absent, or anything else, reads as on. */
internal fun smartModelSelection(preferences: JsonObject?): Boolean =
    (preferences?.get("modelRouting") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull != false

/** The Optimize For row, directly below Route by tier on Model routing (board docs/mocks/routing-mode-account/01-account-wide-optimize-for.png):
 * the account-wide preference `preferences.optimizeFor`, one segmented control for every Agent at once. */
internal val OPTIMIZE_FOR: String get() = OrbitL10n(UiLanguage.EN).t(Settings.optimizeFor)
internal val OPTIMIZE_FOR_DETAIL: String get() = OrbitL10n(UiLanguage.EN).t(Settings.optimizeForDescription)
internal val OPTIMIZE_FOR_VALUES = listOf("cost", "balance", "intelligence")

/** UserPreferences.optimizeFor: one of cost, balance, intelligence; absent — or a value this build cannot read — means balance. */
internal fun optimizeFor(preferences: JsonObject?): String =
    preferences?.str("optimizeFor")?.takeIf { it in OPTIMIZE_FOR_VALUES } ?: "balance"

/** SettingsCopy's session recaps switch (SettingsHome.sessionRecaps): what a session list shows instead of the raw last reply. */
internal const val SESSION_RECAPS = "Session recaps"
internal const val SESSION_RECAPS_HINT = "Session lists show the one-line summary the server writes for each conversation, in place of its raw last reply, and the conversation ends with it. Off: the raw last reply, and no summary in the conversation."

/** Settings › General › Updates (docs/runner-beta-updates-design.md; the web's settingsIndex acceptBetaUpdates row). */
internal const val BETA_UPDATES = "Beta updates"
internal const val BETA_UPDATES_HINT = "Your runners, Orbit Cloud included, and the Mac app install beta releases as they ship. Off: each stays on its release until a stable release is out."

/** UserPreferences.acceptBetaUpdates: off unless the account turned it on; absent — or a value this build cannot read — means off, so
 * only `true` turns it on. */
internal fun betaUpdatesEnabled(preferences: JsonObject?): Boolean =
    (preferences?.get("acceptBetaUpdates") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true

/** UserPreferences.showRecaps: on unless the account turned it off; absent — or a value this build cannot read — means on, so
 * only opting out is ever written. */
internal fun sessionRecapsEnabled(preferences: JsonObject?): Boolean =
    (preferences?.get("recaps") as? JsonPrimitive)?.booleanOrNull != false

/** SettingsHome.signOutTitle: no server name — the instance is the app's business, and the account is on the screen behind it. */
internal const val SETTINGS_SIGN_OUT_TITLE = "Sign out?"

/** Settings → Delete Account, in iOS's words (SettingsCopy in SettingsHome.swift), which say what deleting does before it is done. */
internal object DeleteAccountCopy {
    const val ROW = "Delete Account"
    const val TITLE = "Delete your account?"
    const val MESSAGE = "You'll be signed out on every device, and your sign-in methods, keys and devices are removed now. " +
        "Your sessions, tasks, projects and files are erased within 30 days. This can't be undone."
    const val CONFIRM = "Delete Account"
    const val DELETING = "Deleting account…"
    const val FAILED = "Couldn't delete your account"
}

/** One preference key written alone, as Settings and its Sessions page write theirs. What the server then has, read back after the
 * write, is what the whole app follows: the theme, smart model selection and session recaps each have a page-wide answer. */
@Composable
internal fun rememberPreferenceWrite(api: ManagementApi, record: PersonalRecord): (String, JsonPrimitive) -> Unit {
    val appearance = LocalAppearanceChanged.current
    val uiLanguageChanged = LocalUiLanguageChanged.current
    val smartSelectionChanged = LocalSmartSelectionChanged.current
    val recapsChanged = LocalSessionRecapsChanged.current
    val translationChanged = LocalTranslationChanged.current
    val promptOptimizerChanged = LocalPromptOptimizerChanged.current
    val scope = rememberCoroutineScope()
    return { key, value ->
        scope.launch {
            if (!record.mutate { api.patch("users/me/preferences", buildJsonObject { put(key, value) }) }) return@launch
            val saved = (record.value as? JsonObject)?.get("preferences") as? JsonObject
            when (key) {
                "theme" -> appearance(saved?.text("theme")?.ifBlank { null } ?: "system")
                "uiLanguage" -> uiLanguageChanged(UiLanguagePreference.fromStored(saved?.text("uiLanguage")).tag)
                "modelRouting" -> smartSelectionChanged(smartModelSelection(saved))
                "recaps" -> recapsChanged(sessionRecapsEnabled(saved))
                "translationEnabled", "translationLanguage", "translationAgentLanguage", "translationBilingual" -> translationChanged(AccountTranslation.of(record.value as? JsonObject))
                "promptOptimizer" -> promptOptimizerChanged(PromptOptimizer.isOn(record.value as? JsonObject))
            }
        }
    }
}

/** Settings → Appearance (web `AppearancePage.tsx`, iOS `AppearanceSettingsPage`): Theme and Language,
 * both account-synced and independent of Session Translation. */
@Composable
private fun AppearanceSettingsPage(api: ManagementApi, revision: Long) {
    val l10n = LocalOrbitL10n.current
    val record = remember(api) { PersonalRecord { api.get("users/me") } }
    PersonalRecordLifecycle(record, revision)
    val preference = rememberPreferenceWrite(api, record)
    val user = record.value as? JsonObject
    val preferences = user?.get("preferences") as? JsonObject ?: JsonObject(emptyMap())
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (record.busy || record.stale || record.error != null) PersonalRecordStatus(record)
        SettingsGroup(null, footer = l10n.t(Settings.themeDescription)) {
            SettingsPicker(l10n.t(Settings.theme), R.drawable.ic_appearance, preferences.text("theme").ifBlank { "system" },
                listOf("system" to l10n.t(Settings.system), "light" to l10n.t(Settings.light), "dark" to l10n.t(Settings.dark)), record.ready,
                Modifier.settingRow("theme")) { preference("theme", JsonPrimitive(it)) }
            SettingChangedLine("theme", user, preference)
        }
        SettingsGroup(null, footer = l10n.t(Settings.languageDescription)) {
            SettingsPicker(l10n.t(Settings.language), R.drawable.ic_globe,
                UiLanguagePreference.fromStored(preferences.text("uiLanguage")).tag,
                UiLanguagePreference.entries.map { it.tag to if (it == UiLanguagePreference.SYSTEM) l10n.t(Settings.system) else it.displayName }, record.ready,
                Modifier.settingRow("uiLanguage")) { preference("uiLanguage", JsonPrimitive(it)) }
            SettingChangedLine("uiLanguage", user, preference)
        }
        Spacer(Modifier.height(24.dp))
    }
}

/** The account, then SettingsHome's groups — Personal, Resources (Storage and Sandboxes when enabled), Machines (each machine listed,
 * one tap from here, then Add machine), Integrations (GitHub), then Providers — then About (Android only: its updates) and Sign out:
 * iOS's Settings list. */
@Composable
private fun SettingsHome(api: ManagementApi, revision: Long, open: (OrbitRoute) -> Unit, logout: () -> Unit,
    deviceAlerts: () -> Boolean?, driveStorage: String?, deleteAccount: (suspend () -> Unit)? = null) {
    val l10n = LocalOrbitL10n.current
    val record = remember(api) { PersonalRecord { api.get("users/me") } }
    PersonalRecordLifecycle(record, revision)
    val preference = rememberPreferenceWrite(api, record)
    val user = record.value as? JsonObject
    val preferences = user?.get("preferences") as? JsonObject ?: JsonObject(emptyMap())
    val photo = rememberAccountPhoto(api, user)
    val accounts = LocalAccounts.current
    val accountsStore = LocalAccountsStore.current
    val team = accounts.team
    val manages = accounts.manages
    // The Machines header's value and the Providers row's are what their pages' Needs you holds: the machines, and the pools — a Codex one
    // of the account's own with its people and keys, which say whether it can run. Machines' is shown once the machines are read, as on iOS.
    val machinesAndModels = remember(api) { MachinesAndModelsModel(api) }
    val machines = machinesAndModels.machines
    val runners = machines.runners.takeIf { machines.loaded }
    // Read with the machines: a machine with no coding CLI signed in needs you unless a workspace there runs on a key.
    val workspaces = machines.workspaces
    val scope = rememberCoroutineScope()
    val now = rememberNow()
    val resumed = rememberResumed()
    var adding by rememberSaveable { mutableStateOf(false) }
    val notice = remember { Notice() }
    // The Orbit Cloud setup card above the machines, under the Machines & models page's own condition.
    val managed = rememberManagedRunner(api, ask = true)
    FollowManagedRunner(managed, follow = resumed && managed.follows)
    var confirmingSetup by remember { mutableStateOf(false) }
    val managedStatus = managed.shown?.status
    val managedRunnerId = managedStatus?.runnerId?.let { id -> machines.runners.firstOrNull { ObjectId.same(it.text("id"), id) }?.text("id") }
    val managedRow = ManagedRunner.row(managedRunnerId, managedStatus, l10n)
    val sharedRunner = machines.runners.firstOrNull(TeamMachines::isShared)
    val canSetUpTeamMachine = TeamMachines.canSetUp(accounts, sharedRunner)
    val addTeamKey = manages && machinesAndModels.keysLoaded && machinesAndModels.keys.none { it.bool("enabled") != false }
    fun setUp() = scope.launch {
        managed.ensure()
        managed.refusal?.let { notice.show(it); return@launch }
        machines.load()
        managed.shown?.status?.runnerId?.let { open(OrbitRoute(Destination.RUNNER, it)) }
    }
    var sharedLinks by remember(api) { mutableStateOf<String?>(null) }
    var accessTokens by remember(api) { mutableStateOf<String?>(null) }
    var sandboxes by remember(api) { mutableStateOf<List<AccountSandbox>?>(null) }
    var alerts by remember { mutableStateOf(deviceAlerts()) }
    var signingOut by remember { mutableStateOf(false) }
    var confirmingDelete by remember { mutableStateOf(false) }
    var deletingAccount by remember { mutableStateOf(false) }
    var deleteFailure by remember { mutableStateOf<String?>(null) }
    var resumedCount by remember { mutableIntStateOf(0) }
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val observer = LifecycleEventObserver { _, event -> if (event == Lifecycle.Event.ON_RESUME) resumedCount++ }
        owner.lifecycle.addObserver(observer)
        onDispose { owner.lifecycle.removeObserver(observer) }
    }
    LaunchedEffect(api, revision, resumedCount, l10n.language) {
        alerts = deviceAlerts()
        // Each row's value is its own read; only an answer the server gave is shown.
        launch { machines.load() }
        if (team != null && manages) launch { machinesAndModels.loadKeys() }
        launch { machinesAndModels.loadPools() }
        launch { machinesAndModels.loadShared() }
        launch {
            try { sharedLinks = settingsSharedLinksValue(sharingLinks(api).count { it.text("state") == "ACTIVE" }, l10n) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { }
        }
        launch {
            try { accessTokens = settingsAccessTokensValue(AccessTokens.tokens(accessTokenList(api.get("access-tokens")), AccessTokens.Tab.ACTIVE).size, l10n) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { }
        }
        launch {
            try { sandboxes = AccountSandboxes.decodeSandboxes(api.get("sandboxes/account")) }
            catch (e: CancellationException) { throw e } catch (_: Exception) { }
        }
    }
    fun page(id: String) = open(OrbitRoute(Destination.SETTINGS, id))
    Box(Modifier.fillMaxSize()) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        val name = user?.text("name")?.ifBlank { null } ?: user?.text("email").orEmpty()
        Column(Modifier.fillMaxWidth().clickable(enabled = user != null, role = Role.Button) { page("profile") }
            .semantics(mergeDescendants = true) { contentDescription = l10n.t(Settings.pageEditProfile); stateDescription = name }
            .padding(vertical = 12.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box {
                AccountAvatar(name, photo, 72.dp)
                // EditBadge: a grey disc rimmed in the page's colour, set into the avatar's corner.
                Surface(Modifier.align(Alignment.BottomEnd).offset(x = 4.dp, y = 2.dp).size(30.dp), shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceVariant, border = BorderStroke(2.dp, MaterialTheme.colorScheme.background)) {
                    Icon(painterResource(R.drawable.ic_edit), null, Modifier.padding(7.dp))
                }
            }
            Text(name, style = MaterialTheme.typography.titleMedium, maxLines = 1)
        }
        if (record.busy || record.stale || record.error != null) PersonalRecordStatus(record)
        if (alerts == false) Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.secondaryContainer,
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
            Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Column(Modifier.weight(1f)) {
                    Text(l10n.t(Settings.notificationsOffTitle), style = MaterialTheme.typography.titleMedium)
                    Text(l10n.t(Settings.notificationsOffDetail), style = MaterialTheme.typography.bodySmall)
                }
                Button(onClick = { page("notifications") }) { Text(l10n.t(Settings.turnOn)) }
            }
        }
        // In a team what is the person's own is headed "You", beside the group the team heads (docs/mocks/team-accounts ㉒).
        SettingsGroup(if (team != null) "You" else l10n.t(Settings.groupPersonal)) {
            // The account's session settings are a page of their own, as on iOS (SessionSettings).
            SettingsLink(l10n.t(Settings.pageGeneral), R.drawable.ic_settings) { page("sessions") }
            SettingsLink(l10n.t(Settings.pageNotifications), R.drawable.ic_bell, when (alerts) { true -> l10n.t(Common.on); false -> l10n.t(Common.off); null -> l10n.t(Common.unavailable) }) { page("notifications") }
            SettingsLink(l10n.t(Settings.appearance), R.drawable.ic_appearance) { page("appearance") }
            SettingsLink(l10n.t(Settings.groupProfile), R.drawable.ic_person) { page("account") }
            SettingsLink(l10n.t(Settings.pageSharedLinks), R.drawable.ic_link, sharedLinks) { page("sharing") }
            SettingsLink(l10n.t(Settings.pageAccessTokens), R.drawable.ic_key, accessTokens) { page("access-tokens") }
            // In a team the drawer's account switcher has it.
            if (accounts.all.size == 1) SettingsLink(l10n.t(Settings.teamCreateTitle), R.drawable.ic_people) { accountsStore?.open(TeamPage.CREATE) }
        }
        if (team != null) SettingsGroup(team.name) {
            SettingsLink("Members", R.drawable.ic_people) { page(TEAM_MEMBERS) }
            SettingsLink("Visibility", R.drawable.ic_eye) { page(TEAM_VISIBILITY) }
            SettingsLink(TeamAccounts.PushAsMeCopy.TITLE, R.drawable.ic_upload) { page(TEAM_PUSHING) }
        }
        val sandboxesAvailable = user?.flag("sandboxesAvailable") == true
        if (driveStorage != null || sandboxesAvailable) {
            SettingsGroup(l10n.t(Settings.groupResources)) {
                // Drive's Storage, with Trash a step in, only while the server has Drive on (docs/mocks/drive-mac-android-files-native ⑱).
                driveStorage?.let { value ->
                    SettingsLink(l10n.t(Settings.pageStorage), R.drawable.ic_chart, value.ifEmpty { null }) { open(OrbitRoute(Destination.DRIVE_STORAGE)) }
                }
                if (sandboxesAvailable) {
                    val sbStatus = AccountSandboxes.homeRowValue(AccountSandboxes.sandboxesOn(preferences), sandboxes, l10n)
                    SettingsLink(
                        l10n.t(Settings.pageSandboxes),
                        R.drawable.ic_cloud,
                        sbStatus?.text,
                        valueColor = if (sbStatus?.active == true) Ink.green else null,
                    ) { page("sandboxes") }
                }
            }
        }
        // No header over Providers: its one row says its name (SettingsHome.header).
        SettingsGroup(null) {
            // Only once both pool lists have answered, and only what needs you: the pools have no count of their own to show.
            val poolsNeedYou = if (machinesAndModels.poolsSettled)
                settingsNeedsYouValue(machinesAndModels.attention(runners.orEmpty(), workspaces, now).count { !it.isMachine }, l10n) else null
            SettingsLink(l10n.t(Settings.groupProviders), R.drawable.ic_cloud, poolsNeedYou, valueColor = Ink.amber) { page("providers") }
        }
        // Machines, between Providers and Integrations: each machine as the Machines & models page draws it, one tap from here, then Add
        // machine. What needs a person is said in amber on the header.
        val needsYou = machinesAndModels.attention(machines.runners, workspaces, now, managedRow?.let { managedRunnerId },
            team = accounts.team != null, readerId = accounts.user?.id).count { it.isMachine }
        SettingsGroup(l10n.t(Settings.groupMachines), trailing = runners?.let { MachinesAndModels.settingsValue(needsYou, it, l10n) },
            trailingColor = if (needsYou > 0) Ink.amber else null) {
            TeamMachines.seatsTaken(accounts, managedStatus)?.let {
                Text(it, Modifier.padding(horizontal = 16.dp, vertical = 12.dp).testTag("managed-runner-seats"), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                if (machines.loaded && machines.runners.isNotEmpty()) HorizontalDivider()
            }
            // A team's members each set up their own.
            managed.shown?.takeIf { sharedRunner == null && accounts.role >= AccountRole.MEMBER && it.display.ensure && it.display.kind == "setup" }?.let { shown ->
                Box(Modifier.padding(horizontal = 16.dp)) {
                    ManagedRunnerEntryRow(shown.display, busy = managed.busy) {
                        // An account with a machine or a workspace is asked first (D3); a new one sets it up at once.
                        if (machines.runners.isNotEmpty() || machines.workspaces.isNotEmpty()) confirmingSetup = true else setUp()
                    }
                }
                if (machines.loaded && machines.runners.isNotEmpty()) HorizontalDivider()
            }
            if (machines.loaded && machines.runners.isNotEmpty()) Box(Modifier.padding(horizontal = 16.dp)) {
                // Open-only rows (owner, 2026-11-30): removing and reordering stay on the machine's page and Machines & models.
                // Names in the label colour, as iOS draws them: the group's surface would otherwise grey them.
                CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurface) {
                    MachineRows(machines, now, { id -> open(OrbitRoute(Destination.RUNNER, id)) }, managedStatus, remove = null, addTeamKey = addTeamKey)
                }
            }
            if (canSetUpTeamMachine) {
                HorizontalDivider()
                Box(Modifier.padding(horizontal = 16.dp)) { TeamMachineSetupRow(managed.busy) { setUp() } }
            }
            if (machines.loaded && manages) HorizontalDivider()
            if (manages) ListItem(headlineContent = { Text(MachinesAndModels.ADD_MACHINE, color = MaterialTheme.colorScheme.primary) }, colors = settingsRowColors(),
                leadingContent = { Icon(painterResource(R.drawable.ic_plus), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary) },
                modifier = Modifier.clickable(role = Role.Button) { adding = true })
        }
        // Integrations → GitHub, after Machines as on iOS (docs/github-workspace-design.md §8).
        SettingsGroup(l10n.t(Settings.groupIntegrations), footer = GithubCopy.rowHint(l10n)) {
            SettingsLink(l10n.t(Settings.pageGithub), R.drawable.ic_github) { page("github") }
        }
        // Workspaces, last as on iOS (docs/mocks/mobile-workspace-settings): every workspace
        // ordered by recent use with no fold, then New workspace when at least one machine exists.
        val orderedWorkspaces = settingsWorkspacesByRecentUse(workspaces)
        val newWorkspaceMachines = if (machines.loaded && manages) MachineSetup.newWorkspaceMachines(machines.runners, workspaces, now, managedStatus, l10n) else emptyList()
        if (orderedWorkspaces.isNotEmpty() || newWorkspaceMachines.isNotEmpty()) {
            var newWorkspaceMenu by remember { mutableStateOf(false) }
            SettingsGroup(l10n.t(Settings.groupWorkspaces)) {
                orderedWorkspaces.forEach { ws ->
                    val wsId = ws.text("id")
                    val wsName = ws.text("name")
                    val machine = settingsWorkspaceMachineLabel(ws, machines.runners, managedRunnerId, l10n)
                    SettingsLink(wsName, R.drawable.ic_folder, machine) {
                        open(OrbitRoute(Destination.SETTINGS, "workspace", wsId, origin = Origin.LIST))
                    }
                }
                if (newWorkspaceMachines.isNotEmpty()) {
                    if (orderedWorkspaces.isNotEmpty()) HorizontalDivider()
                    Box {
                        ListItem(
                            headlineContent = { Text(l10n.t(Settings.newWorkspace), color = MaterialTheme.colorScheme.primary) },
                            colors = settingsRowColors(),
                            leadingContent = { Icon(painterResource(R.drawable.ic_plus), null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary) },
                            modifier = Modifier.testTag("settings-new-workspace").clickable(role = Role.Button) {
                                if (newWorkspaceMachines.size == 1) {
                                    val m = newWorkspaceMachines.first()
                                    open(newWorkspaceRoute(m.id, m.workspaces > 0, Origin.LIST))
                                } else {
                                    newWorkspaceMenu = true
                                }
                            },
                        )
                        OrbitDropdownMenu(newWorkspaceMenu, onDismissRequest = { newWorkspaceMenu = false }) {
                            Text(
                                NewWorkspaceCopy.newWorkspaceOn(l10n),
                                Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                                style = MaterialTheme.typography.labelMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            newWorkspaceMachines.forEach { machine ->
                                DropdownMenuItem(
                                    text = {
                                        Column {
                                            Text(machine.name, maxLines = 1)
                                            Text(
                                                NewWorkspaceCopy.machineDetail(machine.workspaces, machine.online, l10n),
                                                style = MaterialTheme.typography.labelSmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    },
                                    onClick = {
                                        newWorkspaceMenu = false
                                        open(newWorkspaceRoute(machine.id, machine.workspaces > 0, Origin.LIST))
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(20.dp))
        Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
            SettingsLink(l10n.t(Settings.pageAbout), R.drawable.ic_info, BuildConfig.VERSION_NAME) { page("about") }
        }
        Spacer(Modifier.height(20.dp))
        Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
            ListItem(headlineContent = { Text(l10n.t(Auth.signOut), color = MaterialTheme.colorScheme.error) }, colors = settingsRowColors(),
                leadingContent = { SettingsIcon(R.drawable.ic_sign_out, MaterialTheme.colorScheme.error) },
                modifier = Modifier.clickable(role = Role.Button) { signingOut = true })
        }
        if (deleteAccount != null) {
            Spacer(Modifier.height(20.dp))
            Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
                ListItem(headlineContent = {
                        Text(if (deletingAccount) l10n.t(Settings.deletingAccount) else l10n.t(Settings.deleteAccount), color = MaterialTheme.colorScheme.error)
                    }, colors = settingsRowColors(),
                    leadingContent = {
                        if (deletingAccount) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
                        else SettingsIcon(R.drawable.ic_trash, MaterialTheme.colorScheme.error)
                    },
                    modifier = Modifier.clickable(enabled = !deletingAccount, role = Role.Button) { confirmingDelete = true })
            }
        }
    }
    notice.Host(Modifier.align(Alignment.BottomCenter))
    }
    if (confirmingSetup) ManagedRunnerSetupConfirm(onDismiss = { confirmingSetup = false }) { confirmingSetup = false; setUp() }
    if (adding) AddRunnerDialog(api, onDismiss = { adding = false }) { id ->
        adding = false
        val ws = machines.workspacesOf(id).firstOrNull()?.text("id")
        open(OrbitRoute(Destination.DRAFT, workspaceId = ws, id = if (ws == null) id else null))
    }
    if (signingOut) AlertDialog(onDismissRequest = { signingOut = false }, title = { Text(l10n.t(Settings.signOutTitle)) },
        confirmButton = { TextButton(onClick = { signingOut = false; logout() }) { Text(l10n.t(Auth.signOut), color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = { signingOut = false }) { Text(l10n.t(Common.cancel)) } })
    if (confirmingDelete && deleteAccount != null) AlertDialog(onDismissRequest = { confirmingDelete = false },
        title = { Text(l10n.t(Settings.deleteAccountTitle)) }, text = { Text(l10n.t(Settings.deleteAccountMessage)) },
        confirmButton = {
            TextButton(onClick = {
                confirmingDelete = false
                deletingAccount = true
                scope.launch {
                    // Once it is deleted the session ends and Settings leaves the screen; only a refusal comes back here.
                    deleteFailure = try { deleteAccount(); null }
                        catch (e: CancellationException) { throw e }
                        catch (e: ApiError) { e.messages.joinToString("; ").ifBlank { e.message.orEmpty() } }
                        catch (e: Exception) { e.message ?: l10n.t(Settings.couldNotReachServer) }
                    deletingAccount = false
                }
            }) { Text(l10n.t(Settings.deleteAccount), color = MaterialTheme.colorScheme.error) }
        },
        dismissButton = { TextButton(onClick = { confirmingDelete = false }) { Text(l10n.t(Common.cancel)) } })
    deleteFailure?.let { reason ->
        AlertDialog(onDismissRequest = { deleteFailure = null }, title = { Text(l10n.t(Settings.deleteAccountFailed)) }, text = { Text(reason) },
            confirmButton = { TextButton(onClick = { deleteFailure = null }) { Text(l10n.t(Common.ok)) } })
    }
}

/** iOS's Profile page (ProfileSettingsPage): the email the account signs in with, read-only, and Change password, which opens its page.
 * The name and photo are the header's edit card. */
@Composable
private fun ProfileSettingsPage(api: ManagementApi, revision: Long, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val record = remember(api) { PersonalRecord { api.get("users/me") } }
    PersonalRecordLifecycle(record, revision)
    val user = record.value as? JsonObject
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (record.busy || record.stale || record.error != null) PersonalRecordStatus(record)
        SettingsGroup(null) { SettingsValue(l10n.t(Settings.email), R.drawable.ic_mail, user?.text("email").orEmpty()) }
        SettingsGroup(null) { SettingsLink(l10n.t(Settings.changePassword), R.drawable.ic_password) { open(OrbitRoute(Destination.SETTINGS, "password")) } }
    }
}

/** iOS's General page (SessionSettings): the account's session settings, in iOS's order, each in a group of its own with the
 * web's hint as its footer (docs/mocks/ios-settings-order, 2A). Route by tier and Optimize For are on Providers › Model routing, as
 * the web has them. Each is written alone the moment it moves; absent on the server means on. */
@Composable
private fun SessionSettingsPage(api: ManagementApi, revision: Long) {
    val l10n = LocalOrbitL10n.current
    val record = remember(api) { PersonalRecord { api.get("users/me") } }
    PersonalRecordLifecycle(record, revision)
    val preference = rememberPreferenceWrite(api, record)
    val preferences = (record.value as? JsonObject)?.get("preferences") as? JsonObject ?: JsonObject(emptyMap())
    fun on(key: String) = (preferences[key] as? JsonPrimitive)?.booleanOrNull != false
    val user = record.value as? JsonObject
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp)) {
        if (record.busy || record.stale || record.error != null) PersonalRecordStatus(record)
        SettingsGroup(null, footer = l10n.t(Settings.defaultPermissionModeFull)) {
            SettingsPicker(l10n.t(Settings.defaultPermission), null, preferences.text("defaultPermissionMode").ifBlank { "auto" }, personalPermissions,
                record.ready, Modifier.settingRow("defaultPermissionMode")) { preference("defaultPermissionMode", JsonPrimitive(it)) }
            SettingChangedLine("defaultPermissionMode", user, preference)
        }
        // Settings › Translation (docs/mocks/session-translation, frame 9): one account-wide switch, absent = off, and the language
        // the owner writes and reads in, and the one agents work in, both picked from the one list.
        TranslationGroup(record.value as? JsonObject, record.ready) { key, value -> preference(key, value) }
        SettingsGroup(null, footer = l10n.t(Settings.letSessionsOrchestrateFull)) {
            SettingsSwitch(l10n.t(Settings.sessionOrchestration), on("enableOrchestration"), record.ready, Modifier.settingRow("enableOrchestration")) { preference("enableOrchestration", JsonPrimitive(it)) }
            SettingChangedLine("enableOrchestration", user, preference)
        }
        val cardFreeCount = cardFreeTaskCreates(preferences)
        SettingsGroup(null, footer = CARD_FREE_TASK_CREATES_HINT) {
            CardFreeTaskCreatesRow(cardFreeCount, record.ready, Modifier.settingRow("cardFreeTaskCreates")) { next ->
                if (next != cardFreeCount) preference("cardFreeTaskCreates", JsonPrimitive(next))
            }
            SettingChangedLine("cardFreeTaskCreates", user, preference)
        }
        // The engine's guess at the next message after a Claude turn (docs/prompt-suggestions-design.md).
        SettingsGroup(null, footer = l10n.t(Settings.suggestedRepliesFull)) {
            SettingsSwitch(l10n.t(Settings.suggestedReplies), on("promptSuggestions"), record.ready, Modifier.settingRow("promptSuggestions")) { preference("promptSuggestions", JsonPrimitive(it)) }
            SettingChangedLine("promptSuggestions", user, preference)
        }
        // Prompt optimizer (docs/mocks/prompt-optimizer, frame 1): under Suggested replies, off by default; a server without a DeepSeek
        // key draws it disabled with frame 1b's notice (iOS SessionSettings' promptOptimizerSection).
        PromptOptimizerGroup(record.value as? JsonObject, record.ready, undo = preference) { preference("promptOptimizer", JsonPrimitive(it)) }
        // The server's rolling recap on a session's list row (0418). One switch for the whole account, so turning it off holds on
        // the phone and on the web at once — the moment the server has taken the change, the lists behind Settings redraw without it.
        SettingsGroup(null, footer = l10n.t(Settings.sessionRecapsFull)) {
            SettingsSwitch(l10n.t(Settings.sessionRecaps), sessionRecapsEnabled(preferences), record.ready, Modifier.settingRow("recaps")) { preference("recaps", JsonPrimitive(it)) }
            SettingChangedLine("recaps", user, preference)
        }
        // The last group of the page, as on the web: one account-wide switch, off unless explicitly on.
        SettingsGroup(l10n.t(Settings.updates), footer = l10n.t(Settings.betaUpdatesDescription)) {
            SettingsSwitch(l10n.t(Settings.betaUpdates), betaUpdatesEnabled(preferences), record.ready, Modifier.settingRow("acceptBetaUpdates")) { preference("acceptBetaUpdates", JsonPrimitive(it)) }
            SettingChangedLine("acceptBetaUpdates", user, preference)
        }
    }
}

/** A row's glyph, in the label colour as iOS draws it. */
@Composable
private fun SettingsIcon(icon: Int, tint: Color = MaterialTheme.colorScheme.onSurface) =
    Icon(painterResource(icon), null, tint = tint)

@Composable
internal fun settingsRowColors() = ListItemDefaults.colors(containerColor = Color.Transparent)

/** A group of rows under its header — none where its one row says the name (SettingsHome.header) — and, where it has one, the line
 * under it (SettingsHome.footer). */
@Composable
internal fun SettingsGroup(title: String?, footer: String? = null, trailing: String? = null, trailingColor: Color? = null, rows: @Composable ColumnScope.() -> Unit) {
    if (title != null) {
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 20.dp, bottom = 6.dp), verticalAlignment = Alignment.Bottom) {
            Text(title, Modifier.weight(1f).semantics { heading() },
                style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            trailing?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = trailingColor ?: MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1) }
        }
    } else {
        Spacer(Modifier.height(20.dp))
    }
    Surface(shape = RoundedCornerShape(12.dp), color = MaterialTheme.colorScheme.surfaceVariant, modifier = Modifier.fillMaxWidth()) {
        Column(content = rows)
    }
    footer?.let { Text(it, Modifier.padding(start = 16.dp, end = 16.dp, top = 6.dp), style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant) }
}

@Composable
private fun SettingsLink(title: String, icon: Int, value: String? = null, valueColor: Color? = null, open: () -> Unit) {
    ListItem(headlineContent = { Text(title) }, colors = settingsRowColors(), leadingContent = { SettingsIcon(icon) },
        trailingContent = value?.let { { Text(it, color = valueColor ?: MaterialTheme.colorScheme.onSurfaceVariant) } },
        modifier = Modifier.clickable(role = Role.Button, onClick = open))
}

@Composable
private fun SettingsValue(title: String, icon: Int, value: String) {
    ListItem(headlineContent = { Text(title) }, colors = settingsRowColors(), leadingContent = { SettingsIcon(icon) },
        trailingContent = { SelectionContainer { Text(value, color = MaterialTheme.colorScheme.onSurfaceVariant) } })
}

/** A menu on the row itself, as iOS's pickers are; a write goes out only for a different value. No glyph on the Sessions page, as
 * iOS draws none there. */
@Composable
internal fun SettingsPicker(title: String, icon: Int?, current: String, options: List<Pair<String, String>>, enabled: Boolean,
    modifier: Modifier = Modifier, select: (String) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box(modifier) {
        ListItem(headlineContent = { Text(title) }, colors = settingsRowColors(), leadingContent = icon?.let { { SettingsIcon(it) } },
            trailingContent = { Text(options.firstOrNull { it.first == current }?.second ?: current, color = MaterialTheme.colorScheme.onSurfaceVariant) },
            modifier = Modifier.clickable(enabled = enabled, role = Role.DropdownList) { expanded = true })
        OrbitDropdownMenu(expanded, { expanded = false }) {
            options.forEach { (value, label) ->
                DropdownMenuItem(text = { Text(label) }, trailingIcon = if (value == current) { { Text("✓") } } else null,
                    onClick = { expanded = false; if (value != current) select(value) })
            }
        }
    }
}

/** The Sessions page's switch: the row is the switch, its hint the group's footer — or, given [detail], the line under its title. */
@Composable
internal fun SettingsSwitch(title: String, checked: Boolean, enabled: Boolean, modifier: Modifier = Modifier, detail: String? = null,
    change: (Boolean) -> Unit) {
    ListItem(headlineContent = { Text(title) }, colors = settingsRowColors(), supportingContent = detail?.let { { Text(it) } },
        trailingContent = { Switch(checked = checked, onCheckedChange = null, enabled = enabled) },
        modifier = modifier.toggleable(value = checked, enabled = enabled, role = Role.Switch, onValueChange = change))
}

@Composable
private fun CardFreeTaskCreatesRow(count: Int, enabled: Boolean, modifier: Modifier = Modifier, change: (Int) -> Unit) {
    ListItem(
        headlineContent = { Text(CARD_FREE_TASK_CREATES) },
        colors = settingsRowColors(),
        trailingContent = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = { change((count - 1).coerceAtLeast(0)) }, enabled = enabled && count > 0,
                    modifier = Modifier.testTag("card-free-task-creates-decrease")) {
                    Text("−", Modifier.clearAndSetSemantics { contentDescription = "Decrease $CARD_FREE_TASK_CREATES" },
                        style = MaterialTheme.typography.titleMedium)
                }
                Text("$count", Modifier.widthIn(min = 24.dp).testTag("card-free-task-creates-value"),
                    textAlign = TextAlign.Center, style = MaterialTheme.typography.bodyLarge,
                    color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
                IconButton(onClick = { change((count + 1).coerceAtMost(MAX_CARD_FREE_TASK_CREATES)) },
                    enabled = enabled && count < MAX_CARD_FREE_TASK_CREATES,
                    modifier = Modifier.testTag("card-free-task-creates-increase")) {
                    Text("+", Modifier.clearAndSetSemantics { contentDescription = "Increase $CARD_FREE_TASK_CREATES" },
                        style = MaterialTheme.typography.titleMedium)
                }
            }
        },
        modifier = modifier,
    )
}

/**
 * The Sessions page's Translation group (board frame 9; web SettingsPage's Translation card, iOS SessionSettings' Translation
 * section): the switch with what it does under it — naming the agent language — then Your language and Agents work in, each a
 * bottom sheet over the one shared list (Translation.LANGUAGES). A server without a DeepSeek key cannot translate ([user]'s `translationAvailable`): every row is drawn disabled under
 * frame 2's notice, whatever the preference says. Each row is written alone the moment it moves.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TranslationGroup(user: JsonObject?, ready: Boolean, write: (String, JsonPrimitive) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val preferences = user?.get("preferences") as? JsonObject
    val unavailable = user != null && !Translation.available(user)
    val enabled = ready && !unavailable
    val language = Translation.language(preferences)
    val agentLanguage = Translation.agentLanguage(preferences)
    // Which picker's sheet is open: the preference key it writes, or null.
    var picking by remember { mutableStateOf<String?>(null) }
    SettingsGroup(l10n.t(Settings.sectionTranslation), footer = l10n.t(Settings.translationBilingualFootnote) + " " + l10n.t(Settings.translationFootnote)) {
        val on = !unavailable && Translation.enabled(preferences)
        ListItem(headlineContent = { Text(l10n.t(Settings.translateConversations)) }, colors = settingsRowColors(),
            supportingContent = { Text(l10n.t(Settings.translateConversationsDescription, mapOf("language" to Translation.name(agentLanguage)))) },
            trailingContent = { Switch(checked = on, onCheckedChange = null, enabled = enabled) },
            modifier = Modifier.settingRow("translationEnabled").toggleable(value = on, enabled = enabled, role = Role.Switch) { write("translationEnabled", JsonPrimitive(it)) })
        SettingChangedLine("translationEnabled", user, write)
        if (unavailable) Text(l10n.t(Settings.translationUnavailable), Modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth()
            .background(MaterialTheme.colorScheme.errorContainer, RoundedCornerShape(8.dp)).padding(10.dp).testTag("translation-unavailable"),
            color = MaterialTheme.colorScheme.onErrorContainer, style = MaterialTheme.typography.bodySmall)
        ListItem(headlineContent = { Text(l10n.t(Settings.yourLanguage)) }, colors = settingsRowColors(),
            supportingContent = { Text(Translation.name(language)) },
            modifier = Modifier.settingRow("translationLanguage").clickable(enabled = enabled, role = Role.DropdownList) { picking = "translationLanguage" }.alpha(if (unavailable) 0.5f else 1f))
        SettingChangedLine("translationLanguage", user, write)
        ListItem(headlineContent = { Text(l10n.t(Settings.agentsWorkIn)) }, colors = settingsRowColors(),
            supportingContent = { Text(Translation.name(agentLanguage)) },
            modifier = Modifier.settingRow("translationAgentLanguage").clickable(enabled = enabled, role = Role.DropdownList) { picking = "translationAgentLanguage" }.alpha(if (unavailable) 0.5f else 1f))
        SettingChangedLine("translationAgentLanguage", user, write)
        // "Show both languages" (02-bilingual.png, mark A): only while translation is on.
        if (on) {
            val both = Translation.bilingual(preferences)
            ListItem(headlineContent = { Text(l10n.t(Settings.showBothLanguages)) }, colors = settingsRowColors(),
                trailingContent = { Switch(checked = both, onCheckedChange = null, enabled = enabled) },
                modifier = Modifier.testTag("translation-bilingual").settingRow("translationBilingual")
                    .toggleable(value = both, enabled = enabled, role = Role.Switch) { write("translationBilingual", JsonPrimitive(it)) })
            SettingChangedLine("translationBilingual", user, write)
        }
    }
    val key = picking ?: return
    val (title, current) = if (key == "translationAgentLanguage") l10n.t(Settings.agentsWorkIn) to agentLanguage else l10n.t(Settings.yourLanguage) to language
    ModalBottomSheet(onDismissRequest = { picking = null }) {
        Text(title, Modifier.padding(horizontal = 24.dp, vertical = 8.dp).semantics { heading() },
            style = MaterialTheme.typography.titleMedium)
        Column(Modifier.selectableGroup().verticalScroll(rememberScrollState()).padding(bottom = 24.dp)) {
            Translation.LANGUAGES.forEach { (value, name) ->
                Row(Modifier.fillMaxWidth().selectable(value == current, role = Role.RadioButton) {
                    picking = null
                    if (value != current) write(key, JsonPrimitive(value))
                }.padding(horizontal = 24.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(selected = value == current, onClick = null)
                    Text(name, Modifier.padding(start = 16.dp))
                }
            }
        }
    }
}

/**
 * The Sessions page's Prompt optimizer group (board frames 1 and 1b; iOS SessionSettings' promptOptimizerSection): one account-wide
 * switch, absent = on (only false turns it off), with what it does as the group's footer. A server without a DeepSeek key ([user]'s `promptOptimizerAvailable`
 * false) draws it off and disabled with the notice under it, whatever the preference says. No NEW badge.
 */
@Composable
internal fun PromptOptimizerGroup(user: JsonObject?, ready: Boolean, undo: (String, JsonPrimitive) -> Unit = { _, _ -> }, write: (Boolean) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val unavailable = PromptOptimizer.unavailable(user)
    val enabled = ready && !unavailable
    val on = !unavailable && PromptOptimizer.enabled(user?.get("preferences") as? JsonObject)
    SettingsGroup(null, footer = l10n.t(Settings.promptOptimizerDescription)) {
        ListItem(headlineContent = { Text(l10n.t(Settings.promptOptimizer)) }, colors = settingsRowColors(),
            trailingContent = { Switch(checked = on, onCheckedChange = null, enabled = enabled) },
            modifier = Modifier.testTag("settings-prompt-optimizer").settingRow("promptOptimizer").toggleable(value = on, enabled = enabled, role = Role.Switch, onValueChange = write))
        SettingChangedLine("promptOptimizer", user, undo)
        if (unavailable) Text(l10n.t(Settings.promptOptimizerUnavailable), Modifier.padding(start = 16.dp, end = 16.dp, bottom = 12.dp)
            .testTag("prompt-optimizer-unavailable"), color = Ink.amber, style = MaterialTheme.typography.bodySmall)
    }
}
