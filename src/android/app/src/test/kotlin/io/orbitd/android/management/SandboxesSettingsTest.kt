package io.orbitd.android.management

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.AccountSandboxes
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.accountsAs
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

/**
 * Settings → Sandboxes on Android (docs/sandbox-design.md §9; web `SandboxesPage.tsx`, iOS `SandboxesSettingsView.swift`):
 * copy parity against web + OrbitKit, Settings Home row visibility & status, and full page rendering & actions over
 * real captured apiserver payloads (`src/web/src/test/sandboxSettingsPayloads.json`).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h900dp")
class SandboxesSettingsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val root: File by lazy {
        generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/web/src/test/sandboxSettingsPayloads.json").isFile }
    }

    private fun readNormalized(relative: String): String =
        File(root, relative).readText()
            .replace(Regex("'\\s*\\+\\s*'"), "")
            .replace(Regex("\\s+"), " ")

    private fun capture(): JsonObject =
        Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxSettingsPayloads.json").readText()) as JsonObject

    private fun signedIn(): SessionHandle {
        val session = (compose.activity.application as OrbitApplication).session
        compose.waitUntil(60_000) { session.state.value is AuthState.SignedOut }
        runBlocking { session.login(ServerAddress.parse("https://fixture.test"), "alex@example.com", "fixture-password") }
        return (session.state.value as AuthState.SignedIn).handle
    }

    private class StubApi(private val cap: JsonObject, private val available: Boolean = true) : OrbitApi {
        val calls = mutableListOf<String>()
        var enabled = true
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val path = request.path.joinToString("/")
            calls.add("${request.method.name} /$path")
            val body = when {
                request.method == HttpMethod.PATCH && path == "users/me/preferences" -> {
                    val patch = Wire.json.parseToJsonElement(request.body!!.decodeToString()) as JsonObject
                    (patch["sandboxesEnabled"] as? JsonPrimitive)?.content?.toBooleanStrictOrNull()?.let { enabled = it }
                    "{}"
                }
                path == "users/me" -> buildJsonObject {
                    put("id", "u1")
                    put("email", "alex@example.com")
                    put("name", "Alex")
                    put("sandboxesAvailable", available)
                    put("preferences", buildJsonObject { put("sandboxesEnabled", enabled) })
                }.toString()
                path == "sandboxes/account" -> cap["sandboxes"]!!.toString()
                path == "sandboxes/usage" -> cap["usageOff"]!!.toString()
                request.path.size == 3 && request.path[0] == "sandboxes" && request.path[2] == "history" -> {
                    val history = cap["history"] as JsonObject
                    (history[request.path[1]] ?: "[]").toString()
                }
                request.method == HttpMethod.POST && request.path.size == 3 && request.path[0] == "sandboxes" && request.path[2] == "stop" -> "{}"
                request.method == HttpMethod.DELETE && request.path.size == 2 && request.path[0] == "sandboxes" -> "{}"
                else -> "[]"
            }
            return ApiResponse(200, body.encodeToByteArray())
        }
    }

    private fun open(api: StubApi, page: String?, driveStorage: String? = null, accounts: AccountsState = AccountsState(), opened: MutableList<OrbitRoute> = mutableListOf()) {
        val management = ManagementApi(api, signedIn())
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                CompositionLocalProvider(LocalAccounts provides accounts) { OrbitTheme {
                    SettingsScreen(
                        management,
                        OrbitRoute(Destination.SETTINGS, page),
                        0,
                        open = { opened.add(it) },
                        back = {},
                        logout = {},
                        changed = {},
                        workspaceDeleted = {},
                        deviceAlerts = { true },
                        notifications = {},
                        about = {},
                        driveStorage = driveStorage,
                    )
                } }
            }
        }
    }

    @Test fun copyMatchesWebSandboxesPageAndOrbitKit() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val page = readNormalized("src/web/src/pages/settings/SandboxesPage.tsx")
        val index = readNormalized("src/shared/src/settingsIndex.ts")
        val rows = readNormalized("src/web/src/lib/sandboxRows.ts")
        val swift = readNormalized("src/macos/OrbitKit/Sources/OrbitKit/App/AccountSandboxes.swift")

        val pageKeys = listOf(
            Settings.sandboxesPageDescription to AccountSandboxes.PAGE_DESCRIPTION,
            Settings.sandboxesEnableTitle to AccountSandboxes.ENABLE_TITLE,
            Settings.sandboxesHeroNote to AccountSandboxes.HERO_NOTE,
            Settings.sandboxesRunningAndPending to AccountSandboxes.RUNNING_AND_PENDING_HEADER,
            Settings.sandboxesEmptyRunning to AccountSandboxes.EMPTY_RUNNING,
            Settings.sandboxesPrevMonth to AccountSandboxes.PREVIOUS_MONTH,
            Settings.sandboxesNextMonth to AccountSandboxes.NEXT_MONTH,
            Settings.sandboxesHistory to AccountSandboxes.HISTORY_HEADER,
            Settings.sandboxesAllSandboxes to AccountSandboxes.ALL_SANDBOXES_LABEL,
            Settings.sandboxesEmptyHistory to AccountSandboxes.EMPTY_HISTORY,
            Settings.sandboxesStopTitle to AccountSandboxes.STOP_TITLE,
            Settings.sandboxesStopLinuxDesc to AccountSandboxes.STOP_DESCRIPTION,
            Settings.sandboxesCouldNotLoad to AccountSandboxes.COULD_NOT_LOAD,
        )
        pageKeys.forEach { (key, value) ->
            assertTrue("SandboxesPage.tsx missing $key", page.contains("t('$key'"))
            assertEquals(en.t(key), value)
            assertTrue(zh.t(key).isNotBlank())
        }
        assertTrue(index.contains("'${AccountSandboxes.ENABLE_DESCRIPTION}'"))
        assertTrue(rows.contains("t('settings.sandboxesTurnOffTitle')"))
        assertTrue(page.contains("t('${Settings.sandboxesTypesHeader}')"))
        assertEquals(en.t(Settings.sandboxesTypesHeader), AccountSandboxes.SANDBOX_TYPES_HEADER)
        assertTrue(swift.contains("OrbitL10n.Settings.sandboxesTypesHeader"))
        assertTrue(swift.contains("OrbitL10n.Settings.sandboxesPageDescription"))
        assertTrue(swift.contains("OrbitL10n.Settings.sandboxesHistoryLoadFailed"))
        assertEquals("Sandboxes", settingsTitle("sandboxes"))
    }

    @Test fun settingsHomeShowsSandboxesAfterStorageInResourcesOnlyWhenAvailable() {
        val cap = capture()
        val api = StubApi(cap, available = true)
        open(api, page = null, driveStorage = "4.2 GiB")
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("2 running").fetchSemanticsNodes().isNotEmpty()
        }
        val profileY = compose.onNodeWithText(SETTINGS_PROFILE).fetchSemanticsNode().positionInRoot.y
        val resourcesY = compose.onNodeWithText(SETTINGS_RESOURCES).fetchSemanticsNode().positionInRoot.y
        val storageY = compose.onNodeWithText(SETTINGS_STORAGE).fetchSemanticsNode().positionInRoot.y
        val sandboxesY = compose.onNodeWithText(AccountSandboxes.TITLE).fetchSemanticsNode().positionInRoot.y
        val machinesY = compose.onNodeWithText(MachinesAndModels.MACHINES).fetchSemanticsNode().positionInRoot.y
        assertTrue("Resources should sit after Personal", profileY < resourcesY)
        assertTrue("Storage should sit under Resources", resourcesY < storageY)
        assertTrue("Sandboxes should sit after Storage", storageY < sandboxesY)
        assertTrue("Sandboxes should sit before Machines", sandboxesY < machinesY)
    }

    @Test fun settingsHomeHidesSandboxesWhenUnavailable() {
        val api = StubApi(capture(), available = false)
        open(api, page = null)
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText(SETTINGS_PROFILE).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onAllNodesWithText(AccountSandboxes.TITLE).assertCountEquals(0)
        compose.onAllNodesWithText(SETTINGS_RESOURCES).assertCountEquals(0)
    }

    /** Stopping and deleting a sandbox need a MEMBER of the team (apiserver auth/team-role-cases.ts). */
    private fun actionsAs(role: AccountRole?): Pair<Int, Int> {
        open(StubApi(capture()), page = "sandboxes", accounts = accountsAs(role))
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Run the apiserver pg specs for the canary fix").fetchSemanticsNodes().isNotEmpty()
        }
        val stops = compose.onAllNodesWithText("Stop").fetchSemanticsNodes().size
        compose.onNodeWithTag("sandboxes-all-toggle").performScrollTo().performClick()
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Cancelled: stopped by an agent", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        return stops to compose.onAllNodes(hasContentDescription("More for", substring = true)).fetchSemanticsNodes().size
    }

    @Test fun aMemberStopsAndDeletesATeamsSandboxes() {
        val (stops, menus) = actionsAs(AccountRole.MEMBER)
        assertTrue("Stop: $stops, menus: $menus", stops > 0 && menus > 0)
    }

    @Test fun aViewerIsOfferedNeitherStopNorDelete() = assertEquals(0 to 0, actionsAs(AccountRole.VIEWER))

    @Test fun sandboxesPageRendersHeroActiveRowsHistoryAndConfirmations() {
        val cap = capture()
        val api = StubApi(cap, available = true)
        open(api, page = "sandboxes")
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Run the apiserver pg specs for the canary fix").fetchSemanticsNodes().isNotEmpty()
        }

        // Enable toggle, hero, running-now line, and active row resources are rendered; By month is removed
        compose.onNodeWithTag("sandboxes-enable").assertIsOn()
        compose.onNodeWithTag("sandboxes-running-now").assertExists()
        compose.onNodeWithTag("sandboxes-hero-month").assertTextEquals("December 2026 so far")
        compose.onNodeWithTag("sandboxes-month-next").assertIsNotEnabled()
        compose.onNodeWithText(AccountSandboxes.RUNNING_AND_PENDING_HEADER).assertExists()
        compose.onAllNodesWithText("By month").assertCountEquals(0)
        compose.onNodeWithText(AccountSandboxes.HISTORY_HEADER).assertExists()

        // Switching months via prev/next buttons (including past months with 0 usage)
        compose.onNodeWithTag("sandboxes-month-prev").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("November 2026").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("sandboxes-hero-hours").assertTextEquals("1.5")
        compose.onNodeWithTag("sandboxes-month-next").assertIsEnabled()

        // Swipe right reveals an even earlier month (October 2026)
        compose.onNodeWithTag("sandboxes-month-pager").performTouchInput { swipeRight() }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("October 2026").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("sandboxes-hero-hours").assertTextEquals("2.5")

        // Swipe right again into a zero-usage month (September 2026)
        compose.onNodeWithTag("sandboxes-month-pager").performTouchInput { swipeRight() }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("September 2026").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("sandboxes-hero-hours").assertTextEquals("0")

        // Swipe left returns forward toward newer months
        compose.onNodeWithTag("sandboxes-month-pager").performTouchInput { swipeLeft() }
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("October 2026").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("sandboxes-month-next").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("November 2026").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithTag("sandboxes-month-next").performClick()
        compose.waitUntil(10_000) {
            compose.onAllNodesWithText("December 2026 so far").fetchSemanticsNodes().isNotEmpty()
        }

        // Turning off asks for confirmation with running count
        compose.onNodeWithTag("sandboxes-enable").performClick()
        compose.onNodeWithText("Turn sandboxes off?").assertExists()
        compose.onNodeWithText(
            "2 running sandboxes will stop. Each keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.",
        ).assertExists()
        compose.onNodeWithText(AccountSandboxes.CANCEL).performClick()

        // Expanding History → All sandboxes shows all 6 captured sandboxes and loads event timeline on demand
        compose.onNodeWithTag("sandboxes-all-toggle").performScrollTo().performClick()
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Cancelled: stopped by an agent", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Failed: the unpack Pod ended (exit 1, Error). The sandbox's disk is 10 GiB", substring = true).assertExists()
        // When each was made is in its strip under the first line (docs/mocks/sandbox-run-start-native/history-rows.png).
        for (state in listOf("CANCELLED", "FAILED")) {
            val row = AccountSandboxes.decodeSandboxes(cap["sandboxes"]!!).first { it.state == state }
            compose.onNode(hasText("Made") and hasAnyAncestor(hasTestTag("sandbox-history-strip:${row.id}")), useUnmergedTree = true).assertExists()
        }
        compose.onAllNodes(hasText(AccountSandboxes.HISTORY_BUTTON) and hasClickAction())[0].performScrollTo().performClick()
        compose.waitUntil(60_000) {
            api.calls.any { it.endsWith("/history") }
        }
    }

    /** Windows sandboxes as a real apiserver answered them (sandboxWindowsPayloads.json): the machine instead of the image,
     *  no disk, the Windows stop and turn-off questions, and discarded rows that say their files are gone (web W7, W10 board). */
    @Test fun windowsRowsReadAsWeb() {
        val scene = (Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxWindowsPayloads.json").readText()) as JsonObject)["runningAndQueued"] as JsonObject
        val cap = buildJsonObject {
            put("sandboxes", (scene["all"] as JsonObject)["items"]!!)
            put("usageOff", JsonObject((scene["usage"] as JsonObject) + ("kinds" to Wire.json.parseToJsonElement("""["LINUX","WINDOWS"]"""))))
            put("history", buildJsonObject {})
        }
        val api = StubApi(cap, available = true)
        open(api, page = "sandboxes")
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Run the runner-go tests on Windows").fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Windows · win11-dev · Running", substring = true).assertExists()
        // The types this server has turned on: Android is off here. A phone's tiles name each and leave out what it is for.
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("sandbox-types").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("sandbox-type:LINUX").assertTextEquals("Linux")
        compose.onNodeWithTag("sandbox-type:WINDOWS").assertTextEquals("Windows")
        compose.onNodeWithTag("sandbox-type:ANDROID").assertDoesNotExist()
        // Queued sandboxes appear in Running and pending even without core-hours this month, with no Stop (web `active`, 7a5451d20b).
        val queued = AccountSandboxes.decodeSandboxes((scene["all"] as JsonObject)["items"]!!).single { it.state == "QUEUED" }
        compose.onNode(hasText("Windows · win11-dev · Queued · position 2", substring = true) and hasAnyAncestor(hasTestTag("sandbox-active:${queued.id}")))
            .assertExists()
        compose.onAllNodes(hasText(AccountSandboxes.STOP_BUTTON) and hasClickAction() and hasAnyAncestor(hasTestTag("sandbox-active:${queued.id}")))
            .assertCountEquals(0)
        compose.onAllNodesWithText("Disk").assertCountEquals(0)

        // Turning off: both are Windows, so no Linux disk is promised.
        compose.onNodeWithTag("sandboxes-enable").performClick()
        compose.onNodeWithText(
            "2 sandboxes will stop. Windows sandboxes are discarded with their files and installed programs. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.",
        ).assertExists()
        compose.onNodeWithText(AccountSandboxes.CANCEL).performClick()

        val running = AccountSandboxes.decodeSandboxes((scene["all"] as JsonObject)["items"]!!).single { it.state == "RUNNING" }
        compose.onNode(hasText(AccountSandboxes.STOP_BUTTON) and hasClickAction() and hasAnyAncestor(hasTestTag("sandbox-active:${running.id}")))
            .performClick()
        compose.onNodeWithText(
            "It stops adding core-hours. Stopping this Windows sandbox deletes its files and installed programs.",
        ).assertExists()
        compose.onNodeWithText(AccountSandboxes.CANCEL).performClick()

        compose.onNodeWithTag("sandboxes-all-toggle").performScrollTo().performClick()
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Stopped: stopped by you · Files deleted on", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNodeWithText("Stopped: its time ran out · Files deleted on", substring = true).assertExists()
        compose.onNodeWithText("Queued: waiting for room since", substring = true).assertExists()
        compose.onAllNodesWithText("@cccccccccccc", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("GB disk", substring = true).assertCountEquals(0)
    }

    /** macOS sandboxes as a real apiserver answered them (sandboxMacosPayloads.json; board docs/mocks/macos-sandbox). */
    private fun openMacos(name: String): JsonObject {
        val scene = (Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxMacosPayloads.json").readText()) as JsonObject)[name] as JsonObject
        open(StubApi(buildJsonObject {
            put("sandboxes", accountRows(scene))
            put("usageOff", scene["usage"]!!)
            put("history", buildJsonObject {})
        }), page = "sandboxes")
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("sandbox-types").fetchSemanticsNodes().isNotEmpty() }
        return scene
    }

    /** The capture's two pages as the one list this page reads: a queued one is on the active page alone. */
    private fun accountRows(scene: JsonObject) = JsonArray(listOf("active", "all")
        .flatMap { (scene[it] as JsonObject)["items"] as JsonArray }.distinctBy { (it as JsonObject)["id"] })

    private fun openMacosHistory() {
        compose.onNodeWithTag("sandboxes-all-toggle").performScrollTo().performClick()
        compose.waitUntil(60_000) {
            compose.onAllNodesWithText("Stopped: stopped by you · Files deleted on", substring = true).fetchSemanticsNodes().isNotEmpty()
        }
    }

    @Test fun macosRowsReadAsWeb() {
        val scene = openMacos("runningAndQueued")
        val rows = AccountSandboxes.decodeSandboxes(accountRows(scene))
        fun active(state: String) = hasAnyAncestor(hasTestTag("sandbox-active:${rows.single { it.state == state }.id}"))
        compose.onNode(hasText("macOS · macos26-dev · Running", substring = true) and active("RUNNING")).assertExists()
        compose.onNode(hasText("macOS · macos26-dev · Queued · position 2", substring = true) and active("QUEUED")).assertExists()
        compose.onNodeWithTag("sandbox-type:MACOS").assertTextEquals("macOS")
        compose.onNodeWithTag("sandbox-type:WINDOWS").assertDoesNotExist()
        compose.onAllNodesWithText("Disk").assertCountEquals(0)

        compose.onNodeWithTag("sandboxes-enable").performClick()
        compose.onNodeWithText(
            "2 sandboxes will stop. macOS sandboxes are discarded with their files and installed programs. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.",
        ).assertExists()
        compose.onNodeWithText(AccountSandboxes.CANCEL).performClick()

        compose.onNode(hasText(AccountSandboxes.STOP_BUTTON) and hasClickAction() and active("RUNNING")).performClick()
        compose.onNodeWithText("It stops adding core-hours. Stopping this macOS sandbox deletes its files and installed programs.").assertExists()
        compose.onNodeWithText(AccountSandboxes.CANCEL).performClick()

        openMacosHistory()
        compose.onNodeWithText("Stopped: its time ran out · Files deleted on", substring = true).assertExists()
        compose.onNodeWithText("Stopped · Files deleted on", substring = true).assertExists()
        compose.onAllNodesWithText("GB disk", substring = true).assertCountEquals(0)
    }

    @Test fun aFailedMacosSandboxSaysTheMacIsLocked() {
        openMacos("locked")
        openMacosHistory()
        compose.onNodeWithText(
            "Failed: The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again", substring = true).assertExists()
        compose.onAllNodesWithText("RESTORE_FAILED", substring = true).assertCountEquals(0)
    }
}
