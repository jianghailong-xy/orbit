package io.orbitd.android.wiki

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastHost

/** Wiki settings (iOS `WikiSettingsPage`, `WikiMaintenanceForm`, `WikiSettingsView`): the review mode as one choice of
 * three, the spot checks only in Automatic, maintenance off or on — and, over a real store and an in-memory server, the
 * `PATCH /api/wiki/spaces/:id` each press sends, the look-back as 0, the days picked, or null for all of history. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp")
class WikiSettingsPageTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val route = OrbitRoute(Destination.WIKI_SETTINGS)
    private val calls = mutableListOf<String>()
    private val actions = WikiSettingsActions(moveToTrash = { calls += "move to trash" }, openTrash = { calls += "open trash" },
        setMode = { calls += "mode $it" }, setSpotChecks = { calls += "spot checks $it" },
        setWorkspace = { id, inWiki -> calls += "workspace $id $inWiki" }, setUp = { calls += "set up" }, turnOff = { calls += "turn off" },
        runNow = { calls += "run now $it" })

    @Before fun quiet() { OrbitToasts.clear() }

    private fun space(settings: String) = Wire.json.decodeFromString(WikiSpace.serializer(),
        """{"id":"sp1","slug":"orbit","repoUrlNorm":"github.com/orbit/orbit","settings":$settings}""")
    private fun show(content: @Composable () -> Unit) {
        compose.activityRule.scenario.onActivity { it.setContent { OrbitTheme { Box { content(); ToastHost({}, {}, {}) } } } }
        compose.waitForIdle()
    }
    private fun says(tag: String, vararg texts: String) = texts.forEach { text ->
        assertTrue("$tag does not say “$text”", compose.onAllNodes((hasTestTag(tag) or hasAnyAncestor(hasTestTag(tag))) and
            hasText(text, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
    }

    // MARK: the page

    @Test fun theReviewModeIsOneChoiceOfThreeAndAnotherIsWritten() {
        show { WikiSettingsPage(route, space("""{"reviewMode":"tiered"}"""), actions = actions) }
        compose.onNodeWithTag("wiki-settings-space").assertTextEquals("orbit · github.com/orbit/orbit")
        compose.onNodeWithTag("wiki-settings-mode:tiered").assertIsSelected()
        compose.onNodeWithTag("wiki-settings-mode:manual").assertIsNotSelected()
            .assertTextContains(WikiModeCopy.modeNote("manual"), substring = true)
        compose.onNodeWithTag("wiki-settings-mode:automatic").assertIsNotSelected()
            .assertTextContains(WikiModeCopy.modeDefault, substring = true).performClick()
        // The mode already on is not written again.
        compose.onNodeWithTag("wiki-settings-mode:tiered").performClick()
        assertEquals(listOf("mode automatic"), calls)
        says("wiki-settings-floors", "${WikiModeCopy.floorsLead} ${WikiModeCopy.floorsNote}")
    }

    @Test fun spotChecksAreOnlyOfferedWhileTheSpaceIsAutomatic() {
        show { WikiSettingsPage(route, space("""{"reviewMode":"tiered","automaticSpotChecks":true}"""), actions = actions) }
        compose.onNodeWithTag("wiki-settings-spot-checks").assertIsNotEnabled().assertIsOn()
        show { WikiSettingsPage(route, space("""{"reviewMode":"manual"}"""), actions = actions) }
        compose.onNodeWithTag("wiki-settings-spot-checks").assertIsNotEnabled().assertIsOff()
        show { WikiSettingsPage(route, space("""{"reviewMode":"automatic"}"""), actions = actions) }
        compose.onNodeWithTag("wiki-settings-spot-checks").assertIsEnabled().assertIsOff().performClick()
        assertEquals(listOf("spot checks true"), calls)
    }

    @Test fun maintenanceOffSaysSoAndOffersSetUp() {
        show { WikiSettingsPage(route, space("""{"reviewMode":"tiered"}"""), actions = actions) }
        says("wiki-settings-off-row", WikiModeCopy.maintenanceName, WikiModeCopy.off)
        compose.onNodeWithText(WikiModeCopy.maintenanceNoteServer).assertExists()
        compose.onAllNodesWithTag("wiki-settings-turn-off").assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-set-up").assertTextContains(WikiModeCopy.setUp).performClick()
        assertEquals(listOf("set up"), calls)
    }

    @Test fun maintenanceOnSaysWhereHowOftenAndHowFarBack() {
        show {
            WikiSettingsPage(route, space("""{"reviewMode":"tiered","maintenance":{"enabled":true,"workspaceId":"w1","provider":"local-vllm","dailyRunLimit":8,"lookbackDays":0}}"""),
                workspaceLabel = { if (it == "w1") "orbit · Mac mini" else null }, actions = actions)
        }
        says("wiki-settings-status", WikiModeCopy.status, WikiModeCopy.on)
        says("wiki-settings-workspace-row", WikiModeCopy.repoFrom, "orbit · Mac mini")
        says("wiki-settings-daily-row", WikiModeCopy.dailyLimit, "8 runs a day")
        says("wiki-settings-lookback-row", WikiModeCopy.lookback, WikiModeCopy.lookbackNow)
        compose.onAllNodesWithText(WikiModeCopy.maintenanceNoteServer).assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-edit").assertTextContains("Edit…").performClick()
        compose.onNodeWithTag("wiki-settings-turn-off").performClick()
        assertEquals(listOf("set up", "turn off"), calls)
        // A workspace this client does not hold is named by its id.
        show { WikiSettingsPage(route, space("""{"maintenance":{"enabled":true,"workspaceId":"w9"}}"""), actions = actions) }
        says("wiki-settings-workspace-row", "w9")
    }

    /** Nothing to set right (git, the last run not failed): Run now stands between Edit… and Turn off, and is off with its
     * reason while a run is under way. */
    @Test fun aHealthyCardOffersRunNowAndSaysWhyWhenItCannot() {
        val on = space("""{"maintenance":{"enabled":true,"workspaceId":"w1"}}""")
        fun health(more: String) = WikiSpaceHealth.decode(Wire.json.parseToJsonElement(
            """{"spaceId":"sp1","entries":9,"maintenance":{"look":"ok","enabled":true,"dailyLimitReached":false$more}}"""))
        show { WikiSettingsPage(route, on, actions = actions, health = health("")) }
        compose.onAllNodesWithTag("wiki-settings-run-blocked").assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-run-now").assertTextContains(WikiRepoCardCopy.runNow).performClick()
        assertEquals(listOf("run now false"), calls)
        show { WikiSettingsPage(route, on, actions = actions, health = health(""","running":{"sessionId":null,"jobId":"j","startedAt":"2026-12-18T00:00:00.000Z"}""")) }
        compose.onNodeWithTag("wiki-settings-run-now").assertIsNotEnabled()
        says("wiki-settings-run-blocked", WikiRepoCardCopy.runUnderWay)
        // Health not read yet: no button to press blind.
        show { WikiSettingsPage(route, on, actions = actions) }
        compose.onAllNodesWithTag("wiki-settings-run-now").assertCountEquals(0)
    }

    @Test fun theWorkspacesSectionListsWhoIsInAndWritesEachSwitch() {
        val listed = WikiSpaceWorkspaces(
            workspaces = listOf(WikiSpaceWorkspaceRow("w1", "shop-cli @ EU", "build-01", inWiki = false), WikiSpaceWorkspaceRow("w2", "shop-cli @ SG", "build-01", inWiki = true)),
            addable = listOf(WikiSpaceWorkspaceRow("w3", "notes", "build-01", inWiki = false)))
        show { WikiSettingsPage(route, space("{}"), actions = actions, workspaces = listed) }
        says("wiki-settings-workspace-row:w1", "shop-cli @ EU", "build-01", WikiModeCopy.workspaceLeftOut)
        says("wiki-settings-workspace-row:w2", "shop-cli @ SG", "build-01")
        compose.onAllNodes(hasText(WikiModeCopy.workspaceLeftOut)).assertCountEquals(1)
        says("wiki-settings-workspaces-lead", WikiModeCopy.workspacesLead)
        says("wiki-settings-workspaces-join", WikiModeCopy.workspacesJoin)
        compose.onNodeWithTag("wiki-settings-workspace-row:w1").assertIsOff().performClick()
        compose.onNodeWithTag("wiki-settings-workspace-row:w2").assertIsOn().performClick()
        compose.onNodeWithTag("wiki-settings-add-workspace").performClick()
        compose.onNodeWithText(WikiModeCopy.addWorkspaceGroup).assertExists()
        compose.onNodeWithTag("wiki-settings-add-workspace:w3").performClick()
        assertEquals(listOf("workspace w1 true", "workspace w2 false", "workspace w3 true"), calls)
    }

    @Test fun aWikiWithNoRepositorySaysHowAWorkspaceJoins() {
        val bare = Wire.json.decodeFromString(WikiSpace.serializer(), """{"id":"sp1","slug":"notes","settings":{}}""")
        show { WikiSettingsPage(route, bare, actions = actions, workspaces = WikiSpaceWorkspaces()) }
        says("wiki-settings-workspaces-empty", WikiModeCopy.workspacesEmpty)
        says("wiki-settings-workspaces-join", WikiModeCopy.workspacesJoinNoRepository)
        compose.onAllNodesWithTag("wiki-settings-add-workspace").assertCountEquals(0)
    }

    @Test fun aModeTheSpaceWentBackToByItselfIsExplained() {
        val settings = """{"reviewMode":"tiered","reviewModeChangedBy":"verification","reviewModeChangedAt":"2026-09-27T12:00:00.000Z"}"""
        show { WikiSettingsPage(route, space(settings), actions = actions) }
        says("wiki-settings-fallback", WikiModeLogic.modeFallback(space(settings).settings)!!)
        show { WikiSettingsPage(route, space("""{"reviewMode":"tiered","reviewModeChangedBy":"owner"}"""), actions = actions) }
        compose.onAllNodesWithTag("wiki-settings-fallback").assertCountEquals(0)
    }

    @Test fun aWriteInFlightTakesNoSecondPress() {
        show { WikiSettingsPage(route, space("""{"reviewMode":"automatic","maintenance":{"enabled":true,"workspaceId":"w1"}}"""), busy = true, actions = actions) }
        compose.onNodeWithTag("wiki-settings-mode:manual").assertIsNotEnabled().performClick()
        compose.onNodeWithTag("wiki-settings-spot-checks").assertIsNotEnabled()
        compose.onNodeWithTag("wiki-settings-edit").assertIsNotEnabled()
        compose.onNodeWithTag("wiki-settings-turn-off").assertIsNotEnabled()
        assertTrue(calls.isEmpty())
    }

    // MARK: the screen, over the server

    private var spaceRead = """{"id":"sp1","slug":"orbit","settings":{"reviewMode":"automatic"}}"""
    private var patchAnswer: Pair<Int, String> = 200 to "{}"
    private var moveAnswer: Pair<Int, String> = 200 to """{"spaceId":"sp1","deletedAt":"2026-11-07T12:00:00.000Z","purgeAt":"2027-11-07T12:00:00.000Z"}"""
    /** `GET /wiki/spaces/sp1/health`; a failed read is what the question has to say something without a number for. */
    private var healthAnswer: Pair<Int, String> = 200 to """{"spaceId":"sp1","entries":2606,"maintenance":{}}"""
    /** What Trash held before the page opened, as `GET /wiki/trash` lists it; the wiki the page moves there joins it. Null
     * answers 404, as a server from before Trash. */
    private var trashHeld: List<String>? = emptyList()
    private fun trashed(id: String, title: String) =
        """{"id":"$id","slug":"$id","title":"$title","repoUrlNorm":null,"deletedAt":"2026-11-07T12:00:00.000Z","purgeAt":"2027-11-07T12:00:00.000Z","entries":3}"""
    private var backs = 0
    private val pushed = mutableListOf<OrbitRoute>()
    /** `GET /wiki/system-model`: what every server since P11 answers — the server executes the account's wiki. A control
     * plane before P9 answers 404. */
    private var systemModelAnswer: Pair<Int, String> = 200 to """{"state":"up","model":"qwen3.8-27b-fp8","since":"2026-10-08T06:00:00.000Z","checkedAt":"2026-10-08T06:29:55.000Z","workerSeenAt":"2026-10-08T06:29:55.000Z","executor":{"mode":"server","serverExecutes":true}}"""
    private var workspacesRead = """[{"id":"w2","name":"docs","runnerId":"r2"},{"id":"w1","name":"orbit","runnerId":"r1"}]"""
    /** `GET /wiki/spaces/:id/workspaces`; none answers 404, as a server from before the read. */
    private var membersRead: String? = null
    private var spaceGone = false
    private val rig = WikiTestRig { request -> answer(request) }
    private fun answer(request: ApiRequest): Pair<Int, String>? = when {
        request.method == HttpMethod.PATCH -> patchAnswer
        request.method == HttpMethod.DELETE -> moveAnswer.also { if (it.first == 200) spaceGone = true }
        request.path == listOf("wiki", "trash") -> trashHeld?.let { held ->
            200 to """{"spaces":[${(listOfNotNull(trashed("sp1", "orbit").takeIf { spaceGone }) + held).joinToString(",")}]}"""
        }
        request.path == listOf("wiki", "spaces", "sp1", "health") -> healthAnswer
        request.path == listOf("wiki", "system-model") -> systemModelAnswer
        request.path == listOf("wiki", "spaces") -> 200 to if (spaceGone) "[]" else "[$spaceRead]"
        request.path == listOf("workspaces") -> 200 to workspacesRead
        request.path == listOf("wiki", "spaces", "sp1", "workspaces") -> membersRead?.let { 200 to it }
        request.path == listOf("runners") -> 200 to """[{"id":"r1","name":"host-1","displayName":"Mac mini","online":true},{"id":"r2","name":"wikova","displayName":null,"online":true}]"""
        else -> null
    }
    private fun screen(): WikiStore {
        val store = rig.store()
        val nav = WikiNav({ pushed += it }, { backs += 1 }, "https://wiki.test") {}
        show { WikiSettingsScreen(store, route, DirectoryData(), nav) }
        return store
    }
    private fun patches() = rig.requests.filter { it.method == HttpMethod.PATCH }.map { rig.line(it) + " " + rig.body(it) }
    /** The maintenance card's rows, top to bottom, by the name on their left. */
    private fun maintenanceRows() = compose.onNodeWithTag("wiki-settings-maintenance").fetchSemanticsNode().children
        .map { row -> row.children.first().config[SemanticsProperties.Text].joinToString { it.text } }

    @Test fun setUpWritesTheLookBackAsZeroTheDaysPickedOrNullForAllHistory() {
        screen()
        // From now on: 0, on the first workspace offered.
        compose.onNodeWithTag("wiki-settings-set-up").performClick()
        compose.onNodeWithTag("wiki-settings-workspace").assertTextContains("docs · wikova", substring = true)
        compose.onNodeWithTag("wiki-settings-lookback").assertTextContains("Last 14 days", substring = true).performClick()
        compose.onNodeWithTag("wiki-settings-lookback:now").performClick()
        compose.onAllNodesWithTag("wiki-settings-lookback-days").assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-form-submit").assertTextEquals(WikiModeCopy.turnOn).performClick()
        compose.waitForIdle()
        // Some days: the days the stepper reads, on another workspace, a run more a day.
        compose.onNodeWithTag("wiki-settings-set-up").performClick()
        compose.onNodeWithTag("wiki-settings-workspace").performClick()
        compose.onNodeWithTag("wiki-settings-workspace:w1").performClick()
        compose.onNodeWithTag("wiki-settings-daily-plus").performClick()
        compose.onNodeWithTag("wiki-settings-daily-value").assertTextEquals("9 runs a day")
        compose.onNodeWithTag("wiki-settings-lookback-days-plus").performClick()
        compose.onNodeWithTag("wiki-settings-lookback-days-value").assertTextEquals("Last 15 days")
        compose.onNodeWithTag("wiki-settings-form-submit").performClick()
        compose.waitForIdle()
        // All of history: null — a value, not a key left out.
        compose.onNodeWithTag("wiki-settings-set-up").performClick()
        compose.onNodeWithTag("wiki-settings-lookback").performClick()
        compose.onNodeWithTag("wiki-settings-lookback:all").performClick()
        compose.onNodeWithTag("wiki-settings-form-submit").performClick()
        compose.waitForIdle()
        assertEquals(listOf(
            """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":true,"workspaceId":"w2","dailyRunLimit":8,"lookbackDays":0}}""",
            """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":true,"workspaceId":"w1","dailyRunLimit":9,"lookbackDays":15}}""",
            """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":true,"workspaceId":"w2","dailyRunLimit":8,"lookbackDays":null}}""",
        ), patches())
        assertEquals(WikiCopy.settingsSaved, OrbitToasts.feed.value.transient?.message)
        compose.onAllNodesWithTag("wiki-settings-form").assertCountEquals(0)
    }

    @Test fun editOpensOnWhatIsSetAndSavesIt() {
        spaceRead = """{"id":"sp1","slug":"orbit","settings":{"maintenance":{"enabled":true,"workspaceId":"w2","provider":"retired-provider","dailyRunLimit":3,"lookbackDays":null}}}"""
        screen()
        says("wiki-settings-workspace-row", "docs · wikova")
        compose.onNodeWithTag("wiki-settings-edit").performClick()
        compose.onNodeWithTag("wiki-settings-workspace").assertTextContains("docs · wikova", substring = true)
        compose.onNodeWithTag("wiki-settings-lookback").assertTextContains(WikiModeCopy.lookbackAll, substring = true)
        compose.onNodeWithTag("wiki-settings-form-submit").assertTextEquals(WikiModeCopy.save).performClick()
        compose.waitForIdle()
        // The provider the space still names is history: never sent back.
        assertEquals(listOf(
            """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":true,"workspaceId":"w2","dailyRunLimit":3,"lookbackDays":null}}"""),
            patches())
    }

    /** While the server executes the account's wiki: the provider is not offered, the System model stands read-only
     * with its state, the workspace reads as where the repository is read from, and one sentence says where the wiki's
     * material goes — and the write leaves the provider out (mock 35 ①②, P9). */
    @Test fun theServerExecutesTheWikiAndTheSystemModelStandsWhereTheProviderWas() {
        spaceRead = """{"id":"sp1","slug":"orbit","settings":{"reviewMode":"automatic","maintenance":{"enabled":true,"workspaceId":"w1","provider":"local-vllm","dailyRunLimit":8,"lookbackDays":0}}}"""
        screen()
        assertEquals(listOf(WikiModeCopy.status, WikiModeCopy.repoFrom, WikiModeCopy.model, WikiModeCopy.dailyLimit, WikiModeCopy.lookback), maintenanceRows())
        says("wiki-settings-workspace-row", WikiModeCopy.repoFrom, "orbit · Mac mini")
        says("wiki-settings-model-row", WikiRunsCopy.systemModelLabel("qwen3.8-27b-fp8"), WikiRunsCopy.modelState("up"))
        compose.onAllNodesWithText("local-vllm", substring = true).assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-privacy").assertTextContains(WikiModeCopy.privacyNote)
        compose.onNodeWithTag("wiki-settings-mode:automatic").assertTextContains(WikiModeCopy.modeNote("automatic"))
        // The Set up form: the System model in place of the provider, read-only, and the write leaves the provider out.
        compose.onNodeWithTag("wiki-settings-edit").performClick()
        says("wiki-settings-form-model", WikiRunsCopy.systemModelLabel("qwen3.8-27b-fp8"), WikiRunsCopy.modelState("up"))
        compose.onNodeWithText(WikiModeCopy.modelNote).assertExists()
        compose.onAllNodesWithText("local-vllm", substring = true).assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-workspace").assertTextContains(WikiModeCopy.repoFrom, substring = true)
        compose.onNodeWithTag("wiki-settings-form-privacy").assertTextContains(WikiModeCopy.privacyNote)
        compose.onNodeWithTag("wiki-settings-form-submit").performClick()
        compose.waitForIdle()
        assertEquals(listOf(
            """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":true,"workspaceId":"w1","dailyRunLimit":8,"lookbackDays":0}}"""),
            patches())
    }

    /** A read that does not say the server executes the account's wiki — a control plane before P9 answers 404, and a
     * read without `executor` — draws none of the server-only parts: no Model row and no privacy note, here or in Set up.
     * Nothing runner-like stands in their place: the provider the space still names is neither drawn nor sent. */
    @Test fun aReadThatDoesNotSayTheServerExecutesDrawsNoServerOnlyPart() {
        spaceRead = """{"id":"sp1","slug":"orbit","settings":{"reviewMode":"automatic","maintenance":{"enabled":true,"workspaceId":"w1","provider":"local-vllm","dailyRunLimit":8,"lookbackDays":0}}}"""
        listOf(404 to """{"message":"not found"}""", 200 to """{"state":"up","model":"qwen3.8-27b-fp8"}""").forEach { read ->
            systemModelAnswer = read
            screen()
            assertEquals(listOf(WikiModeCopy.status, WikiModeCopy.repoFrom, WikiModeCopy.dailyLimit, WikiModeCopy.lookback), maintenanceRows())
            says("wiki-settings-workspace-row", "orbit · Mac mini")
            compose.onAllNodesWithTag("wiki-settings-model-row").assertCountEquals(0)
            compose.onAllNodesWithTag("wiki-settings-privacy").assertCountEquals(0)
            compose.onAllNodesWithText("local-vllm", substring = true).assertCountEquals(0)
            compose.onNodeWithTag("wiki-settings-mode:automatic").assertTextContains(WikiModeCopy.modeNote("automatic"))
            compose.onNodeWithTag("wiki-settings-edit").performClick()
            compose.onNodeWithTag("wiki-settings-form-note").assertTextEquals(WikiModeCopy.maintenanceNoteServer)
            compose.onNodeWithTag("wiki-settings-workspace").assertTextContains(WikiModeCopy.repoFrom, substring = true)
            compose.onAllNodesWithTag("wiki-settings-form-model").assertCountEquals(0)
            compose.onAllNodesWithTag("wiki-settings-form-privacy").assertCountEquals(0)
            compose.onAllNodesWithText("local-vllm", substring = true).assertCountEquals(0)
            compose.onNodeWithTag("wiki-settings-form-submit").performClick()
            compose.waitForIdle()
        }
        val write = """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":true,"workspaceId":"w1","dailyRunLimit":8,"lookbackDays":0}}"""
        assertEquals(listOf(write, write), patches())
    }

    @Test fun theModeTheSpotChecksAndTurnOffAreWrittenAtOnce() {
        spaceRead = """{"id":"sp1","slug":"orbit","settings":{"reviewMode":"automatic","maintenance":{"enabled":true,"workspaceId":"w1"}}}"""
        screen()
        compose.onNodeWithTag("wiki-settings-spot-checks").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("wiki-settings-mode:manual").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("wiki-settings-page").performScrollToNode(hasTestTag("wiki-settings-turn-off"))
        compose.onNodeWithTag("wiki-settings-turn-off").performClick()
        compose.waitForIdle()
        assertEquals(listOf("""PATCH /api/wiki/spaces/sp1 {"automaticSpotChecks":true}""", """PATCH /api/wiki/spaces/sp1 {"reviewMode":"manual"}""",
            """PATCH /api/wiki/spaces/sp1 {"maintenance":{"enabled":false}}"""), patches())
        assertEquals(WikiCopy.settingsSaved, OrbitToasts.feed.value.transient?.message)
    }

    private fun moves() = rig.requests.filter { it.method == HttpMethod.DELETE }.map { rig.line(it) }
    private fun pressMoveToTrash() {
        compose.onNodeWithTag("wiki-settings-page").performScrollToNode(hasTestTag("wiki-settings-move-to-trash-open"))
        compose.onNodeWithTag("wiki-settings-move-to-trash-open").performClick()
        compose.waitForIdle()
    }

    @Test fun moveToTrashIsTheLastSectionAndOnlyAsks() {
        show { WikiSettingsPage(route, space("""{"reviewMode":"tiered"}"""), actions = actions) }
        compose.onNodeWithTag("wiki-settings-page").performScrollToNode(hasTestTag("wiki-settings-move-to-trash-open"))
        compose.onNode(isHeading() and hasText(WikiModeCopy.dangerZone)).assertExists()
        says("wiki-settings-move-to-trash", WikiModeCopy.trashOpen)
        compose.onNodeWithText(WikiModeCopy.trashNote).assertExists()
        // With nothing in Trash, the page has no way to it.
        compose.onAllNodesWithTag("wiki-settings-trash").assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-move-to-trash-open").performClick()
        assertEquals(listOf("move to trash"), calls)
    }

    /** The way to Trash is a row of the last section, under its note, with no heading of its own: the page's sections stay
     * the fixture's four. */
    @Test fun whileTrashHoldsAWikiItsRowIsUnderTheNoteAndOpensIt() {
        show { WikiSettingsPage(route, space("{}"), actions = actions, trashed = 3) }
        compose.onNodeWithTag("wiki-settings-page").performScrollToNode(hasTestTag("wiki-settings-trash"))
        says("wiki-settings-trash", WikiModeCopy.trash, "3 wikis")
        assertTrue(compose.onNodeWithTag("wiki-settings-trash").fetchSemanticsNode().positionInRoot.y >
            compose.onNodeWithText(WikiModeCopy.trashNote).fetchSemanticsNode().positionInRoot.y)
        compose.onAllNodes(isHeading() and hasText(WikiModeCopy.trash)).assertCountEquals(0)
        compose.onNodeWithTag("wiki-settings-trash").performClick()
        assertEquals(listOf("open trash"), calls)
    }

    @Test fun moveToTrashAsksFirstNamingTheWikiWhatTrashKeepsAndCancelMovesNothing() {
        spaceRead = """{"id":"sp1","slug":"orbit-vllm-preview","title":"orbit · vLLM preview","docs":{"written":14,"total":14},"settings":{}}"""
        screen()
        pressMoveToTrash()
        compose.onNodeWithText("Move wiki “orbit · vLLM preview” to Trash?").assertExists()
        compose.onNodeWithText("It leaves your wikis now, and sessions stop reading it.\n\nIts 2,606 entries and 14 documents stay in Trash for 365 days: " +
            "restore it any time until then. After that it is deleted for good.\n\nWorkspaces and sessions are kept.").assertExists()
        compose.onNodeWithTag("wiki-move-to-trash-confirm").assertTextEquals(WikiModeCopy.trashConfirm)
        assertEquals(emptyList<String>(), moves())
        compose.onNodeWithTag("wiki-move-to-trash-cancel").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("wiki-move-to-trash-dialog").assertDoesNotExist()
        assertEquals(emptyList<String>(), moves())
        assertEquals(0, backs)
    }

    @Test fun aWikiWithARepositorySaysWhatItsSessionsDoUntilItIsRestoredAndAFailedCountSaysNoNumber() {
        spaceRead = """{"id":"sp1","slug":"orbit","repoUrlNorm":"github.com/orbit/orbit","settings":{}}"""
        healthAnswer = 500 to "{}"
        screen()
        pressMoveToTrash()
        compose.onNodeWithText("It leaves your wikis now, and sessions stop reading it.\n\nIts entries stay in Trash for 365 days: restore it any time " +
            "until then. After that it is deleted for good.\n\nUntil you restore it, the next session on github.com/orbit/orbit to use the wiki " +
            "starts a new, empty one.\n\nWorkspaces and sessions are kept.").assertExists()
    }

    @Test fun moveToTrashWritesOnceLeavesThePageAndSaysSo() {
        spaceRead = """{"id":"sp1","slug":"orbit","title":"orbit","settings":{}}"""
        val store = screen()
        pressMoveToTrash()
        compose.onNodeWithTag("wiki-move-to-trash-confirm").performClick()
        compose.waitForIdle()
        assertEquals(listOf("DELETE /api/wiki/spaces/sp1"), moves())
        assertEquals(1, backs)
        assertEquals("Moved wiki “orbit” to Trash", OrbitToasts.feed.value.transient?.message)
        // The wikis and Trash are read again: the one that went is off the first and in the second.
        compose.waitUntil(5_000) { rig.requests.count { it.path == listOf("wiki", "spaces") } >= 2 && rig.requests.count { it.path == listOf("wiki", "trash") } >= 2 }
        assertEquals(emptyList<WikiSpace>(), store.state.value.spaces)
        assertEquals(listOf("sp1"), store.state.value.trash.map { it.id })
    }

    @Test fun aRefusedMoveSaysWhyAndStaysOnThePage() {
        spaceRead = """{"id":"sp1","slug":"orbit","title":"orbit","settings":{}}"""
        moveAnswer = 503 to """{"code":"TRANSIENT_DB_CONFLICT","message":"The server was busy. Nothing was moved."}"""
        screen()
        pressMoveToTrash()
        compose.onNodeWithTag("wiki-move-to-trash-confirm").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Couldn't move the wiki to Trash").assertExists()
        compose.onNodeWithText("The server was busy. Nothing was moved.").assertExists()
        compose.onNodeWithTag("wiki-refusal-ok").performClick()
        assertEquals(0, backs)
        compose.onNodeWithTag("wiki-settings-page").assertExists()
        assertNull(OrbitToasts.feed.value.transient)
    }

    /** Trash's own read draws the row and its count, and a server from before Trash (a 404) draws no way to it. */
    @Test fun theTrashRowCountsWhatTrashsReadListsAndOpensTrash() {
        trashHeld = listOf(trashed("sp7", "wikova"))
        screen()
        compose.onNodeWithTag("wiki-settings-page").performScrollToNode(hasTestTag("wiki-settings-trash"))
        says("wiki-settings-trash", WikiModeCopy.trash, "1 wiki")
        compose.onNodeWithTag("wiki-settings-trash").performClick()
        assertEquals(listOf(OrbitRoute(Destination.WIKI_TRASH)), pushed)
        trashHeld = null
        val reads = rig.requests.count { it.path == listOf("wiki", "trash") }
        screen()
        assertTrue("the page read Trash", rig.requests.count { it.path == listOf("wiki", "trash") } > reads)
        compose.onNodeWithTag("wiki-settings-page").performScrollToNode(hasTestTag("wiki-settings-move-to-trash-open"))
        compose.onAllNodesWithTag("wiki-settings-trash").assertCountEquals(0)
    }

    @Test fun aRefusedSetUpSaysWhyAndKeepsTheForm() {
        spaceRead = """{"id":"sp1","slug":"elsewhere","settings":{}}"""
        patchAnswer = 403 to """{"code":"WIKI_OWNER_CHANNEL_ONLY","message":"That workspace is not yours."}"""
        screen()
        compose.onNodeWithTag("wiki-settings-set-up").performClick()
        compose.onNodeWithTag("wiki-settings-workspace").performClick()
        compose.onNodeWithTag("wiki-settings-workspace:w1").performClick()
        compose.onNodeWithTag("wiki-settings-form-submit").assertIsEnabled().performClick()
        compose.waitForIdle()
        // The alert names what failed, as iOS's does (d625d9809); the server's reason is under it.
        compose.onNodeWithText("Couldn't save the wiki settings").assertExists()
        compose.onNodeWithText("That workspace is not yours.").assertExists()
        compose.onNodeWithTag("wiki-refusal-ok").performClick()
        compose.onNodeWithTag("wiki-settings-form").assertExists()
        compose.onNodeWithTag("wiki-settings-workspace").assertTextContains("orbit · Mac mini", substring = true)
        assertNull(OrbitToasts.feed.value.transient)
    }

    /** With no workspace to offer, Turn on waits for one. */
    @Test fun withNoWorkspaceToOfferTurnOnWaits() {
        workspacesRead = "[]"
        screen()
        compose.onNodeWithTag("wiki-settings-set-up").performClick()
        compose.onNodeWithTag("wiki-settings-workspace").assertTextContains(WikiModeCopy.noWorkspace, substring = true)
        compose.onNodeWithTag("wiki-settings-form-submit").assertIsNotEnabled()
    }

    /** The workspace maintenance reads from stays on offer, whatever the wiki's own list says of it. */
    @Test fun aWorkspaceInUseIsOfferedWhateverTheWikisListSays() {
        spaceRead = """{"id":"sp1","slug":"orbit","settings":{"maintenance":{"enabled":true,"workspaceId":"w2"}}}"""
        membersRead = """{"workspaces":[{"id":"w1","name":"orbit","inWiki":true},{"id":"w2","name":"docs","inWiki":false}],"addable":[]}"""
        screen()
        compose.onNodeWithTag("wiki-settings-edit").performClick()
        compose.onNodeWithTag("wiki-settings-workspace").assertTextContains("docs · wikova", substring = true).performClick()
        compose.onNodeWithTag("wiki-settings-workspace:w1").assertExists()
        compose.onNodeWithTag("wiki-settings-workspace:w2").assertIsSelected()
    }
}
