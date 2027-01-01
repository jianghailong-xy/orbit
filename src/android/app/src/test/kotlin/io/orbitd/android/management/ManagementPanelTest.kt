package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.taskprojects.SharePanel
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The pool page, Machines & models' machines and the share panel over the controlled server: what they say after a failed read, and what
 * they offer each role. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
class ManagementPanelTest {
    /** The compose rule's host activity is not in the app's manifest; Robolectric resolves it once it is registered. */
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()
    private val fixture = ManagementFixture
    private var revision by mutableLongStateOf(0L)

    @Before fun start() { fixture.reset() }

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    private fun pool(record: String) {
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, revision, record, {}, {}) }
    }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun reread() { revision++; compose.waitForIdle() }

    @Test fun aFailedPeopleReadKeepsWhoCanUseThePoolAndSaysItFailed() {
        pool("own:${fixture.POOL}")
        await("Me and 1 person")
        fixture.accessFails = true
        reread()
        compose.waitUntil(60_000) { fixture.calls.count { it == "GET providers/shared-pools/${fixture.POOL}" } >= 2 }
        // The fixture sees the read when it is asked; the failed answer reaches the page on a real thread, later on a loaded host.
        await("pool read failed")
        compose.onNodeWithText("Me and 1 person", substring = true).assertExists()
        // Not said to be the owner's alone: no "Just me ·" line, and the owner's mode switch is not on Just me.
        compose.onAllNodesWithText("Just me ·", substring = true).assertCountEquals(0)
        compose.onAllNodes(hasText("Just me") and isSelected()).assertCountEquals(0)
        compose.onNodeWithText("pool read failed", substring = true).assertExists()
    }

    @Test fun aPoolWhosePeopleWereNeverReadIsNotCalledJustMineAndCannotBeDeletedBlind() {
        fixture.accessFails = true
        pool("own:${fixture.POOL}")
        await("Team Codex")
        compose.waitForIdle()
        compose.onAllNodesWithText("Just me", substring = true).assertCountEquals(0)
        compose.onNodeWithText("pool read failed", substring = true).assertExists()
        compose.onNode(hasText("Delete pool") and hasClickAction()).performScrollTo().assertIsNotEnabled()
    }

    @Test fun aMemberTheRuleLeavesOutIsNotOfferedSignInAgain() {
        fixture.viewerRole = "MEMBER"; fixture.viewerCreates = false; fixture.loginState = "SIGNED_OUT"
        fixture.membersCanAddAccounts = false
        pool("shared:${fixture.POOL}")
        await("Team Codex")
        compose.waitForIdle()
        compose.onAllNodes(hasText("Sign in again") and hasClickAction() and isEnabled()).assertCountEquals(0)
    }

    @Test fun aMemberWhoMayAddAccountsButNotKeysIsNotOfferedAKey() {
        fixture.viewerRole = "MEMBER"; fixture.viewerCreates = false
        fixture.membersCanAddAccounts = true; fixture.membersCanAdd = false
        pool("shared:${fixture.POOL}")
        await("Team Codex")
        compose.onNode(hasText("Add account") and hasClickAction()).performClick()
        compose.waitForIdle()
        compose.onAllNodesWithText("Paste an OpenAI API key").assertCountEquals(0)
    }

    @Test fun anAdminWhoDidNotMakeThePoolIsNotOfferedALeaveTheServerRefuses() {
        fixture.viewerRole = "ADMIN"; fixture.viewerCreates = false
        pool("shared:${fixture.POOL}")
        await("Team Codex")
        compose.onNode(hasText("Leave pool") and hasClickAction()).performScrollTo().assertIsNotEnabled()
    }

    /** Machines & models' footers say what the web's page says (iOS 33e0e2e09): the machines' line and the keys' replace the Providers
     * page's, whose "On your runners" section is gone with it (A13-17). */
    @Test fun machinesAndModelsFootersSayWhatTheWebSaysNow() {
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, revision, null, {}, {}) }
        await("Account pools")
        compose.onNodeWithText("Subscriptions signed in here are spent only by sessions on that machine.").performScrollTo()
        compose.onNodeWithText("Several accounts under one name.").assertExists()
        compose.onNodeWithText("On your account and usable from every machine — billed per token. Adding or changing a key happens on the web.").assertExists()
        listOf("On your runners", "Use subscriptions signed in on your machines.", "Your API keys", "nothing to paste").forEach {
            compose.onAllNodesWithText(it, substring = true).assertCountEquals(0)
        }
    }

    /** No Edit mode (iOS 91316c246, A13-11): a row is dragged by its handle at any time, and the order goes out once. */
    @Test fun aRunnerIsMovedByDraggingItsHandleWithNoEditMode() {
        fixture.secondRunner = true
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, revision, null, {}, {}) }
        await("Spare box")
        compose.onAllNodes(hasText("Edit") and hasClickAction()).assertCountEquals(0)
        // The machines sit under what needs you and what each engine runs on: the handle is brought on screen first.
        compose.onNodeWithTag("runner-handle:${fixture.RUNNER}").performScrollTo().performTouchInput {
            down(center)
            repeat(30) { moveBy(androidx.compose.ui.geometry.Offset(0f, 20f)) }
            up()
        }
        // The fixture notes the call before it takes the new order: wait for the order itself.
        compose.waitUntil(60_000) { fixture.runnerOrder == listOf(fixture.RUNNER_TWO, fixture.RUNNER) }
        compose.waitForIdle()
        assertEquals("One order goes out per drag", 1, fixture.calls.count { it == "POST runners/reorder" })
    }

    @Test fun orbitCloudStaysFirstAndADragMovesOnlyTheOtherMachines() {
        fixture.secondRunner = true
        fixture.runnerOrder = listOf(fixture.RUNNER, fixture.RUNNER_TWO, fixture.CLOUD_RUNNER)
        val api = api()
        compose.setContent { MachinesAndModelsPage(api, revision, {}, part = MachinesAndModelsPart.MACHINES) }
        await("Orbit Cloud")
        fun row(name: String) = compose.onNode(hasText(name) and hasClickAction())
        fun top(name: String) = row(name).fetchSemanticsNode().positionInRoot.y
        assertTrue(top("Orbit Cloud") < top("Old alias"))
        assertTrue(top("Old alias") < top("Spare box"))
        compose.onNodeWithTag("managed-runner-icon", useUnmergedTree = true).assertExists()
        // Each of your own machines wears its OS mark; Orbit Cloud keeps its cloud and has none (docs/mocks/machine-menu-icons, A).
        compose.onAllNodes(androidx.compose.ui.test.SemanticsMatcher("an OS mark") {
            it.config.getOrElseNullable(androidx.compose.ui.semantics.SemanticsProperties.TestTag) { null }?.startsWith("runner-os-icon:") == true
        }, useUnmergedTree = true).assertCountEquals(2)
        compose.onNodeWithTag("managed-runner-divider").assertExists()
        compose.onNodeWithTag("runner-handle:${fixture.CLOUD_RUNNER}").assertDoesNotExist()
        row("Orbit Cloud").assert(!hasCustomAction("Move up")).assert(!hasCustomAction("Move down"))
        row("Old alias").assert(!hasCustomAction("Move up"))

        compose.onNodeWithTag("runner-handle:${fixture.RUNNER_TWO}").performScrollTo().performTouchInput {
            down(center)
            repeat(30) { moveBy(androidx.compose.ui.geometry.Offset(0f, -20f)) }
            up()
        }
        // Orbit Cloud leads the order saved, too, for a client that does not pin it.
        compose.waitUntil(60_000) { fixture.runnerOrder == listOf(fixture.CLOUD_RUNNER, fixture.RUNNER_TWO, fixture.RUNNER) }
        assertEquals(listOf(listOf(fixture.CLOUD_RUNNER, fixture.RUNNER_TWO, fixture.RUNNER)), fixture.reorderRequests.toList())
        compose.waitUntil(60_000) { top("Spare box") < top("Old alias") }
        assertTrue(top("Orbit Cloud") < top("Spare box"))
    }

    /** Each row opens its runner, TalkBack moves it with the row's own actions, and Remove… is in its ⋯ menu, asked
     * first with Cancel beside it — all without an Edit mode. */
    @Test fun aRunnerRowOpensMovesForTalkBackAndRemovesFromItsMenu() {
        fixture.secondRunner = true
        val api = api()
        val opened = mutableListOf<OrbitRoute>()
        compose.setContent { MachinesAndModelsSettings(api, revision, null, { opened += it }, {}) }
        await("Spare box")
        compose.onNode(hasText("Old alias") and hasClickAction()).assert(hasCustomAction("Move down")).assert(!hasCustomAction("Move up"))
        compose.onNode(hasText("Spare box") and hasClickAction()).assert(hasCustomAction("Move up")).assert(!hasCustomAction("Move down"))
        val down = compose.onNode(hasText("Old alias") and hasClickAction()).fetchSemanticsNode().config[SemanticsActions.CustomActions]
            .first { it.label == "Move down" }
        compose.runOnIdle { down.action() }
        compose.waitUntil(60_000) { fixture.runnerOrder == listOf(fixture.RUNNER_TWO, fixture.RUNNER) }
        compose.onNode(hasText("Spare box") and hasClickAction()).performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf(OrbitRoute(Destination.RUNNER, fixture.RUNNER_TWO)), opened) }
        compose.onNodeWithContentDescription("More for Spare box").performScrollTo().performClick()
        compose.onNode(hasText("Remove…") and hasClickAction()).performClick()
        compose.onNodeWithText("Remove “Spare box”?").assertExists()
        compose.onNode(hasText("Cancel") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.waitForIdle()
        assertTrue("Cancel removes nothing", fixture.removedRunners.isEmpty())
        compose.onNodeWithContentDescription("More for Spare box").performScrollTo().performClick()
        compose.onNode(hasText("Remove…") and hasClickAction()).performClick()
        compose.onNode(hasText(RunnerCopy.REMOVE) and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(60_000) { fixture.removedRunners == setOf(fixture.RUNNER_TWO) }
    }

    /** Sign out asks "Sign out?" — no server name — with Cancel beside it (iOS 6969f7840, A13-15). */
    @Test fun signingOutAsksSignOutWithCancelBesideIt() {
        val api = api()
        var signedOut = 0
        compose.setContent {
            SettingsScreen(api, io.orbitd.android.navigation.OrbitRoute(io.orbitd.android.navigation.Destination.SETTINGS), revision, {}, {},
                logout = { signedOut++ }, changed = {}, workspaceDeleted = {}, deviceAlerts = { true }, notifications = {}, about = {})
        }
        await("Fixture")
        // Sign out carries its leading glyph like iOS, so its label lines up with About and Providers above it.
        compose.onNode(hasText("Sign out") and hasClickAction()).performScrollTo()
        val aboutLeft = compose.onNodeWithText("About", useUnmergedTree = true).fetchSemanticsNode().positionInRoot.x
        val signOutLeft = compose.onNodeWithText("Sign out", useUnmergedTree = true).fetchSemanticsNode().positionInRoot.x
        assertEquals("Sign out aligns with About", aboutLeft, signOutLeft, 0.5f)
        compose.onNode(hasText("Sign out") and hasClickAction()).performClick()
        compose.onNodeWithText("Sign out?").assertExists()
        compose.onAllNodesWithText("Sign out of", substring = true).assertCountEquals(0)
        compose.onNode(hasText("Cancel") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.runOnIdle { assertEquals(0, signedOut) }
        compose.onNode(hasText("Sign out") and hasClickAction()).performScrollTo().performClick()
        compose.onNode(hasText("Sign out") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.runOnIdle { assertEquals(1, signedOut) }
    }

    /** Delete Account, under Sign out, says what deleting does before it is done (iOS's words), shows the server's reason when it
     * refuses and stays signed in; the row is there only where the app can delete the account. */
    @Test fun deleteAccountAsksFirstAndShowsTheServersReasonWhenRefused() {
        val api = api()
        var attempts = 0
        var withDelete by mutableStateOf(false)
        compose.setContent {
            SettingsScreen(api, io.orbitd.android.navigation.OrbitRoute(io.orbitd.android.navigation.Destination.SETTINGS), revision, {}, {},
                logout = {}, changed = {}, workspaceDeleted = {}, deviceAlerts = { true }, notifications = {}, about = {},
                deleteAccount = if (!withDelete) null else ({
                    if (++attempts == 1) throw io.orbitd.android.core.net.ApiError.parse(409,
                        """{"code":"ACCOUNT_LAST_ADMIN","message":"You are this server's only administrator"}""".encodeToByteArray())
                }))
        }
        await("Fixture")
        compose.onNode(hasText("Sign out") and hasClickAction()).performScrollTo()
        compose.onAllNodesWithText(DeleteAccountCopy.ROW).assertCountEquals(0)
        withDelete = true
        val row = hasText(DeleteAccountCopy.ROW) and hasClickAction() and !hasAnyAncestor(isDialog())
        compose.onNode(row).performScrollTo().performClick()
        compose.onNodeWithText(DeleteAccountCopy.TITLE).assertExists()
        compose.onNodeWithText(DeleteAccountCopy.MESSAGE).assertExists()
        compose.onNode(hasText("Cancel") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.runOnIdle { assertEquals("Cancel deletes nothing", 0, attempts) }

        compose.onNode(row).performScrollTo().performClick()
        compose.onNode(hasText(DeleteAccountCopy.CONFIRM) and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText(DeleteAccountCopy.FAILED).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("You are this server's only administrator").assertExists()
        compose.onNode(hasText("OK") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.onAllNodesWithText(DeleteAccountCopy.FAILED).assertCountEquals(0)

        compose.onNode(row).performScrollTo().performClick()
        compose.onNode(hasText(DeleteAccountCopy.CONFIRM) and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(10_000) { attempts == 2 }
        compose.waitForIdle()
        compose.onAllNodesWithText(DeleteAccountCopy.FAILED).assertCountEquals(0)
    }

    private fun hasCustomAction(label: String) = SemanticsMatcher("has custom action $label") { node ->
        node.config.getOrNull(SemanticsActions.CustomActions)?.any { action -> action.label == label } == true
    }

    @Test fun aShareRefreshThatFailsStopsWritesAndOffersRetry() {
        val api = api()
        compose.setContent { ShareResourcePanel(api, revision, "SESSION", fixture.SESSION) }
        await("Tool calls and output")
        compose.onNode(hasText("Only you") and isSelectable()).assertIsEnabled()
        fixture.shareFails = true
        reread()
        compose.waitUntil(60_000) { fixture.calls.count { it == "GET sessions/${fixture.SESSION}/share" } >= 2 }
        // The fixture sees the read when it is asked; the failed answer reaches the panel on a real thread, later on a loaded host.
        await("share read failed")
        compose.onNodeWithText("share read failed", substring = true).assertExists()
        compose.onNode(hasText("Retry") and hasClickAction()).assertExists()
        compose.onAllNodes(hasText("Only you") and isSelectable() and isEnabled()).assertCountEquals(0)
    }

    /** Shared links names every kind it draws, so the server lists a wiki space's link too, and its row says "Wiki" and nothing
     * after it: a wiki has no status (iOS 2ba6765d9). Settings' row counts the same answer. Unnamed, the server lists no wiki
     * link, and one would have read "WIKI · Open". */
    @Test fun sharedLinksListsAWikisLinkAsWikiWithNoStatus() {
        fixture.wikiLinks = true
        val api = api()
        var page by mutableStateOf<String?>(null)
        compose.setContent {
            SettingsScreen(api, io.orbitd.android.navigation.OrbitRoute(io.orbitd.android.navigation.Destination.SETTINGS, page), revision, {}, {},
                logout = {}, changed = {}, workspaceDeleted = {}, deviceAlerts = { true }, notifications = {}, about = {})
        }
        compose.waitUntil(60_000) { compose.onAllNodes(hasText("Shared links") and hasText("2 active") and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        page = "sharing"
        await("orbit wiki")
        compose.onNodeWithText("Active 2").assertExists()
        compose.onNodeWithText("Wiki").assertExists()
        compose.onAllNodesWithText("WIKI", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("Wiki ·", substring = true).assertCountEquals(0)
        // Every read of the list — the row's and the page's — named the kinds.
        val listed = fixture.queries.filter { it.startsWith("GET share-links") }
        assertEquals(setOf("GET share-links?kind=SESSION,TASK,PROJECT,WIKI,ASK,PREVIEW"), listed.toSet())
        assertEquals(fixture.calls.count { it == "GET share-links" }, listed.size)
        assertTrue(listed.size >= 2)
    }

    /** Board 13 (web's row buttons): a press on an active link's row opens its share page, a copy icon stays out, and the rest is
     * in its ⋯, Turn off… last — which still asks first. */
    @Test fun aSharedLinksRowOpensItsSharePageAndKeepsTheRestInItsMore() {
        val api = api()
        val opened = mutableListOf<OrbitRoute>()
        compose.setContent { SharingSettings(api, revision) { opened += it } }
        await("Fixture session")
        compose.onNode(hasContentDescription("Copy Link") and hasClickAction()).assertExists()
        compose.onAllNodes(hasText("Turn off") and hasClickAction()).assertCountEquals(0)
        compose.onNodeWithText("Fixture session").performClick()
        compose.waitForIdle()
        assertEquals(listOf("share" to "SESSION:${fixture.SESSION}"), opened.map { it.id to it.recordId })
        compose.onNode(hasContentDescription("More for Fixture session") and hasClickAction()).performClick()
        await("Turn off…")
        assertEquals(listOf("Copy Link", "Share Link…", "Settings…", "Turn off…"),
            listOf("Copy Link", "Share Link…", "Settings…", "Turn off…").filter { compose.onAllNodes(hasText(it) and hasAnyAncestor(isPopup())).fetchSemanticsNodes().isNotEmpty() })
        compose.onNode(hasText("Turn off…") and hasAnyAncestor(isPopup())).performClick()
        await("Turn off this link?")
    }

    /** A page that hosts the panel (a task's or a project's ⋯ → Share…) hears the server's answer to each read and change,
     * in the shape its menu reads: what the menu then says is what the server last said. */
    @Test fun theSharePanelReportsEachAnswerInTheShapeTheMenuReads() {
        val api = api()
        val answers = mutableListOf<JsonObject>()
        compose.setContent { ShareResourcePanel(api, revision, "SESSION", fixture.SESSION) { answers += it } }
        await("Tool calls and output")
        compose.onNode(hasText("Only you") and isSelectable()).performClick()
        compose.onNode(hasText("Turn off") and hasClickAction()).performClick()
        compose.waitUntil(60_000) { answers.size >= 2 }
        compose.onNode(hasText("Anyone with the link") and isSelectable()).performClick()
        compose.waitUntil(60_000) { answers.size >= 3 }
        compose.waitForIdle()
        assertEquals(listOf("GET", "DELETE", "PUT"), fixture.calls.filter { it.endsWith("sessions/${fixture.SESSION}/share") }.map { it.substringBefore(' ') })
        assertEquals(listOf("Live link", "Only you", "Live link"), answers.map(SharePanel::menuStatus))
        assertEquals("The read's counts stay with every answer", 3, answers.count { it["counts"] is JsonObject })
    }

    /**
     * At twice the font size (and with a long pool name) a button or a chip keeps its words on one line: what does not
     * fit beside the others moves down whole. Seen on the emulator at 200%: Turn off one letter per line, Share Link…
     * broken, the SHARED chip upright. Real text measurement needs Robolectric's native graphics.
     */
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE) fun atTwiceTheFontSizeNoButtonOrChipBreaksItsWords() {
        val api = api()
        fixture.poolLabel = "Team Codex for the whole studio"
        var page by mutableStateOf("share")
        compose.setContent {
            CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, fontScale = 2f)) {
                when (page) {
                    // Shared links' rows carry no worded button since board 13 (an icon, a ⋯): only the panel's are measured.
                    "share" -> ShareResourcePanel(api, revision, "SESSION", fixture.SESSION)
                    else -> MachinesAndModelsSettings(api, revision, null, {}, {})
                }
            }
        }
        val broken = mutableListOf<String>()
        await("Tool calls and output"); listOf("Copy Link", "Share Link…").forEach { broken += lines(it) }
        page = "machines-and-models"; await("SHARED"); broken += lines("SHARED")
        assertEquals("Broken across lines at 200%", emptyList<String>(), broken)
    }

    /** "<text>: N lines" for each place [text] is drawn on more than one line. */
    private fun lines(text: String): List<String> {
        compose.waitForIdle()
        val nodes = compose.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes()
        assertTrue("\"$text\" is shown", nodes.isNotEmpty())
        return nodes.mapNotNull { node ->
            val layout = mutableListOf<TextLayoutResult>()
            node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(layout)
            layout.firstOrNull()?.lineCount?.takeIf { it > 1 }?.let { "$text: $it lines" }
        }
    }

    /**
     * A removed row leaves no handle behind. The next row moves into its place, and a drag on that row's handle moves
     * that row. The handles were kept by id and never dropped: the removed row's handle lay over the next row's, a drag
     * could start on the removed id, and moving it past half a row ran removeAt(-1). Which of two overlapping handles
     * was found first followed hash order, so both orders are run.
     */
    @Test fun aRemovedRowLeavesNoHandleBehindForTheNextRowsDrag() {
        fixture.secondRunner = true
        val api = api()
        var round by mutableStateOf(0)
        compose.setContent { key(round) { MachinesAndModelsSettings(api, revision, null, {}, {}) } }
        val names = mapOf(fixture.RUNNER to "Old alias", fixture.RUNNER_TWO to "Spare box")
        for (order in listOf(listOf(fixture.RUNNER, fixture.RUNNER_TWO), listOf(fixture.RUNNER_TWO, fixture.RUNNER))) {
            fixture.runnerOrder = order; fixture.removedRunners = emptySet()
            round++
            val next = order[1]
            await(names.getValue(next)); compose.waitForIdle()
            compose.onNodeWithContentDescription("More for ${names.getValue(order[0])}").performScrollTo().performClick()
            compose.onNode(hasText("Remove…") and hasClickAction()).performClick()
            compose.onNode(hasText(RunnerCopy.REMOVE) and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
            compose.waitUntil(60_000) { fixture.removedRunners.size == 1 && compose.onAllNodes(hasTestTag("runner-handle:", substring = true)).fetchSemanticsNodes().size == 1 }
            compose.waitForIdle()
            compose.onNodeWithTag("runner-handle:$next").performScrollTo().performTouchInput {
                down(center)
                repeat(30) { moveBy(androidx.compose.ui.geometry.Offset(0f, 20f)) }
                up()
            }
            compose.waitForIdle()
            compose.onNodeWithTag("runner-handle:$next").assertExists()
        }
        assertEquals("A list of one sends no order", 0, fixture.calls.count { it == "POST runners/reorder" })
    }

    private fun hasTestTag(prefix: String, substring: Boolean) = SemanticsMatcher("test tag starting $prefix") { node ->
        node.config.getOrNull(androidx.compose.ui.semantics.SemanticsProperties.TestTag)?.let { if (substring) it.startsWith(prefix) else it == prefix } == true
    }

    /** A photo far longer than it is high, zoomed in all the way, still draws (it is no layout size). */
    @Test fun aVeryLongPhotoZoomedInAllTheWayStillDraws() {
        val photo = android.graphics.Bitmap.createBitmap(30_000, 100, android.graphics.Bitmap.Config.ARGB_8888)
        compose.setContent { PersonalPhotoDialog(photo, {}, {}) }
        val preview = compose.onNodeWithContentDescription("Photo crop preview")
        repeat(10) {
            val zoomIn = preview.fetchSemanticsNode().config[SemanticsActions.CustomActions].first { it.label == "Zoom in" }
            compose.runOnUiThread { zoomIn.action() }
            compose.waitForIdle()
        }
        compose.onNodeWithText("Save").assertExists()
    }
}
