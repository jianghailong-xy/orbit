package io.orbitd.android

import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.drive.DriveStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CopyOnWriteArrayList

/** The Drive chat's routes (apiserver drive/drive-chat.ts, drive-chat-changes.ts) over [DriveFake]'s drive. */
internal object DriveChatFake {
    val posts = CopyOnWriteArrayList<Pair<String, JsonObject?>>()
    @Volatile var chats = "[]"
    @Volatile var needsYou = 0
    @Volatile var groups = "[]"
    @Volatile var questions = "[]"
    /** `cloud` of the chats read, and the hidden workspace (null before the first chat made it). */
    @Volatile var cloudState = "READY"
    @Volatile var cloudReason: String? = null
    @Volatile var hiddenWorkspace = false
    /** The seed the server names, and whether the owner's runner has Codex and DeepSeek beside Claude Code (the engine menu's catalog). */
    @Volatile var seedEngine = "claude"
    @Volatile var seedModel = "claude-opus-5-5"
    @Volatile var richCatalog = false

    private val richRunner = """[{"id":"r1","name":"Fixture runner","online":true,"status":"ONLINE","capabilities":["provider:dsh"],
        "engines":[{"engine":"claude","installed":true,"auth":"yes"},{"engine":"codex","installed":true,"auth":"yes"},
          {"engine":"opencode","installed":true},{"engine":"dsh","installed":true,"dsh":{"versionCompatible":true}}],
        "modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"},{"value":"claude-sonnet-5-5","label":"Sonnet 5.5"}],
          "codex":[{"value":"gpt-6","label":"GPT-6"},{"value":"gpt-7","label":"GPT-7"}],"dsh":[{"value":"deepseek-v4-pro","label":"DeepSeek V4 Pro"}]}}]"""
    private val richProviders = """[{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek","engines":["claude","opencode","dsh"],
        "models":[{"value":"deepseek-chat","label":"DeepSeek Chat"}]}]"""

    fun reset() {
        seedEngine = "claude"; seedModel = "claude-opus-5-5"; richCatalog = false; posts.clear(); chats = "[]"; needsYou = 0; groups = "[]"; questions = "[]"; cloudState = "READY"; cloudReason = null; hiddenWorkspace = false }

    /** One open chat, [NavShell.SESSION], whose turn moved two folders in, renamed a file and holds an overwrite for the owner. */
    fun withAChat() {
        chats = """[{"sessionId":"${NavShell.SESSION}","title":"Sort October receipts","status":"IDLE","open":true,"completed":false,"working":false,
            "needsYou":0,"workspaceId":"${NavShell.ALPHA}","createdAt":"2026-11-26T10:00:00Z","updatedAt":"2026-11-26T10:00:00Z","lastActiveAt":"2026-11-26T10:00:00Z"}]"""
        val item = { id: String, kind: String, entry: String, before: String?, after: String, path: String? ->
            """{"id":"$id","kind":"$kind","entryId":"$entry","entryKind":"FOLDER","before":{"parentId":null,"parentPath":null,"name":${before?.let { "\"$it\"" } ?: "null"}},
            "after":{"parentId":null,"parentPath":${path?.let { "\"$it\"" } ?: "null"},"name":"$after"},"state":"DONE","reason":null}"""
        }
        groups = """[{"id":"g1","sessionId":"${NavShell.SESSION}","turnId":"t-gone","status":"DONE","held":false,"createdAt":"2026-11-26T10:01:00Z",
            "appliedAt":null,"undoneAt":null,"counts":{"NEW_FOLDER":2,"RENAME":1},"total":24,"skipped":0,"items":[
            ${item("i1", "NEW_FOLDER", "f-ui", null, "Orbit UI migration", "/")},${item("i2", "NEW_FOLDER", "f-x", null, "2026-11", "/")},
            ${item("i3", "MOVE", "f-y", null, "2026-10-03 Blue Bottle.pdf", "/Receipts 2026/2026-10")},
            ${item("i4", "RENAME", "reading", "scan 13.pdf", "reading-list.md", "/")},${item("i5", "MOVE", "f-z", null, "z.pdf", null)}],"heldItems":[]}]"""
        val file = { id: String, path: String, size: Long -> """{"entryId":"$id","path":"$path","sizeBytes":$size,"modifiedAt":"2026-01-04T09:00:00Z",
            "lastWriter":{"kind":"OWNER","sessionId":null,"sessionTitle":null}}""" }
        questions = """[{"id":"q1","sessionId":"${NavShell.SESSION}","turnId":"t-gone","status":"OPEN","choice":null,
            "moving":${file("m", "/Scans/lease-2026.pdf", 2_300_000)},"existing":${file("e", "/Documents/Home/lease-2026.pdf", 410_000)},
            "destination":{"parentId":"p","name":"lease-2026.pdf"},"outcome":null,"reason":null,"createdAt":"2026-11-26T10:02:00Z","answeredAt":null}]"""
    }

    private fun ok(body: String) = ApiResponse(200, body.encodeToByteArray())

    fun answer(api: ApiRequest): ApiResponse? {
        val p = api.path
        if (richCatalog && api.method.name == "GET") when (p) {
            listOf("runners") -> return ok(richRunner)
            listOf("providers") -> return ok(richProviders)
            listOf("providers", "pools"), listOf("providers", "shared-pools") -> return ok("[]")
        }
        if (p.take(2) != listOf("drive", "chats")) return DriveFake.answer(api)
        val body = api.body?.let { Wire.json.parseToJsonElement(it.decodeToString()) as JsonObject }
        if (api.method.name == "POST") posts += p.drop(2).joinToString("/") to body
        val rest = p.drop(2)
        return when {
            rest.isEmpty() && api.method.name == "GET" -> ok("""{"workspace":${if (hiddenWorkspace) """{"id":"${NavShell.ALPHA}","name":"Drive"}""" else "null"},
                "workspaceFrom":${if (hiddenWorkspace) "\"ORBIT_CLOUD\"" else "null"},
                "cloud":{"state":"$cloudState","runner":"Orbit Cloud","online":${cloudState == "READY"},"runnerId":"r1",
                ${cloudReason?.let { """"reason":{"code":"X","message":"$it"},""" } ?: ""}
                "seed":{"engine":"$seedEngine","provider":"$seedEngine","providerBuiltin":true,"model":"$seedModel","effort":null}},
                "fab":{"needsYou":$needsYou,"working":false},"chats":$chats,"more":false}""")
            rest.isEmpty() -> ok("""{"sessionId":"${NavShell.SESSION}","chat":${chats.removePrefix("[").removeSuffix("]").ifBlank {
                """{"sessionId":"${NavShell.SESSION}"}""" }},"workspace":{"id":"${NavShell.ALPHA}","name":"Drive"}}""")
            rest.size == 2 && rest[1] == "groups" -> ok("""{"groups":$groups}""")
            rest.size == 2 && rest[1] == "questions" -> ok("""{"questions":$questions}""")
            rest.size == 4 && rest[3] == "undo" -> { groups = groups.replace("\"status\":\"DONE\"", "\"status\":\"UNDONE\""); ok(groups.trim().removePrefix("[").removeSuffix("]")) }
            rest.size == 3 && rest[1] == "questions" -> {
                questions = questions.replace("\"status\":\"OPEN\",\"choice\":null", "\"status\":\"ANSWERED\",\"choice\":\"KEEP_BOTH\"")
                    .replace("\"outcome\":null", "\"outcome\":{\"entryId\":\"m\",\"path\":\"/Documents/Home/lease-2026 (2).pdf\",\"name\":\"lease-2026 (2).pdf\"}")
                ok(questions.trim().removePrefix("[").removeSuffix("]"))
            }
            else -> ApiResponse(404, """{"message":"no such route"}""".encodeToByteArray())
        }
    }
}

/**
 * The Drive chat on Android (board docs/mocks/drive-chat/02-native.html frames 9–12, owner Q1 A; 03-panel-redesign): the round button over
 * Upload, the non-modal sheet on a new chat with only its examples over the session page's composer and the scope line under it, the first message through `POST /api/drive/chats`, a
 * chat's change card with Undo and its overwrite card with Keep both, and the marks its changes leave on the list.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class DriveChatShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() {
        NavShell.reset(); DriveFake.reset(); DriveChatFake.reset()
        NavShell.routes = DriveChatFake::answer
    }

    @Test fun theTopBarChatButtonOpensANewChatOnTheFolder() {
        openDrive()
        await { exists("drive-chat-button") }
        compose.onAllNodesWithTag("chat-fab").assertCountEquals(0)
        val button = compose.onNodeWithTag("drive-chat-button").fetchSemanticsNode().boundsInRoot
        val upload = compose.onNodeWithTag("drive-upload").fetchSemanticsNode().boundsInRoot
        assertTrue("the Chat button sits in the top bar above the list, leaving bottom Upload unobstructed", button.bottom < upload.top)
        // The fixture's sync with a failed file waits on the owner, and counts on the button as on web.
        compose.onNodeWithContentDescription("Agent, 1 needs you").assertExists()
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("chat-sheet-half") }
        compose.onNodeWithTag("chat-title").assertTextContains("New chat")
        // Unified sheet head: ✕ closes the sheet; → opens an existing session as a full page (absent on New chat).
        compose.onNodeWithTag("chat-close").assertExists()
        // ②: a new chat is only its three examples, stacked over the box; no "Runs on Orbit Cloud", no hint under the title.
        await { compose.onAllNodesWithTag("chat-example").fetchSemanticsNodes().size == 3 }
        compose.onAllNodesWithTag("drive-chat-runs-on").assertCountEquals(0)
        compose.onAllNodesWithText("Runs on Orbit Cloud").assertCountEquals(0)
        compose.onAllNodesWithText("Runs in").assertCountEquals(0)
        compose.onAllNodesWithText("Ask about your files, or say how to sort them.").assertCountEquals(0)
        compose.onAllNodesWithText("Every change it makes shows here, and can be undone.").assertCountEquals(0)
        compose.onAllNodesWithTag("drive-chat-asleep").assertCountEquals(0)
        val examples = compose.onAllNodesWithTag("chat-example").fetchSemanticsNodes().map { it.boundsInRoot }
        val box = compose.onNodeWithTag("composer-card").fetchSemanticsNode().boundsInRoot
        val sheet = compose.onNodeWithTag("chat-sheet-half").fetchSemanticsNode().boundsInRoot
        assertTrue("the examples stack one under the other", examples.zipWithNext().all { (a, b) -> a.bottom <= b.top })
        assertTrue("the last example stands just over the box", examples.last().bottom <= box.top && box.top - examples.last().bottom < 80f)
        assertTrue("each example is a full-width row", examples.all { it.width > sheet.width * 0.8f })
        // ③: the composer is the session page's whole one: the mode and the model are there.
        await { exists("composer-send") }
        compose.onNodeWithTag("composer-mode").assertExists()
        compose.onNodeWithTag("composer-model").assertExists()
        // ④: no chips; one grey line under the box says what a message carries.
        compose.onAllNodesWithTag("drive-chat-folder-chip").assertCountEquals(0)
        compose.onAllNodesWithTag("drive-chat-file-chip").assertCountEquals(0)
        compose.onAllNodesWithText("Folder · Drive").assertCountEquals(0)
        await { exists("drive-chat-scope") }
        compose.onNodeWithText("In all of Drive").assertExists()
        assertTrue("the line is under the box", compose.onNodeWithTag("drive-chat-scope").fetchSemanticsNode().boundsInRoot.top >= box.bottom)
        // Non-modal: the list behind stays there to be pressed, and the top-bar button stays mounted as a toggle.
        compose.onNodeWithTag("drive-entry:Datasets").assertExists()
        compose.onNodeWithTag("drive-chat-button").assertExists()
        // ✕ closes the sheet.
        compose.onNodeWithTag("chat-close").performClick()
        await { !exists("chat-sheet-half") }
        compose.onNodeWithTag("drive-chat-button").assertExists()
    }

    @Test fun anExampleFillsTheBoxAndTheFirstMessageOpensTheChatThroughDrivesDoor() {
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { compose.onAllNodesWithTag("chat-example").fetchSemanticsNodes().size == 3 }
        compose.onAllNodesWithTag("chat-example")[1].performClick()
        val handle = (app().session.state.value as AuthState.SignedIn).handle
        await { app().composer(handle, io.orbitd.android.composer.DraftTarget("", chat = "drive").key).state.value.draft.text == "What’s taking up the most space?" }
        assertTrue("an example sends nothing", DriveChatFake.posts.isEmpty())
        // The examples show only while the box is empty.
        await { compose.onAllNodesWithTag("chat-example").fetchSemanticsNodes().isEmpty() }
        await { compose.onAllNodes(hasTestTag("composer-send") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-send").performClick()
        // The send's own steps run on the main looper, which compose's waitUntil leaves paused here: idle it until the POST is out.
        val until = System.currentTimeMillis() + 60_000
        while (DriveChatFake.posts.none { it.first == "" } && System.currentTimeMillis() < until) {
            org.robolectric.shadows.ShadowLooper.idleMainLooper(); Thread.sleep(50)
        }
        assertTrue("the first message goes through Drive's door", DriveChatFake.posts.any { it.first == "" })
        val sent = DriveChatFake.posts.first { it.first == "" }.second!!
        assertEquals("What’s taking up the most space?", sent["text"]!!.jsonPrimitive.content)
        assertFalse("the chat names no workspace: the server puts it on Orbit Cloud", sent.containsKey("workspaceId"))
        assertEquals("the top level is a null folder", JsonNull, sent["folderId"])
        assertNotNull(sent["clientTurnId"])
        // The sheet goes on in the chat it made.
        await { DriveStore.of(app(), handle).chat.current == NavShell.SESSION }
    }

    /** The first chat: no hidden workspace exists yet, so the composer starts from cloud.seed and the send still goes out. */
    @Test fun theFirstChatSendsWithNoWorkspaceYet() {
        DriveChatFake.hiddenWorkspace = false
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { compose.onAllNodesWithTag("chat-example").fetchSemanticsNodes().size == 3 }
        compose.onAllNodesWithTag("chat-example")[0].performClick()
        await { compose.onAllNodes(hasTestTag("composer-send") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-send").performClick()
        val until = System.currentTimeMillis() + 60_000
        while (DriveChatFake.posts.none { it.first == "" } && System.currentTimeMillis() < until) {
            org.robolectric.shadows.ShadowLooper.idleMainLooper(); Thread.sleep(50)
        }
        val sent = DriveChatFake.posts.first { it.first == "" }.second!!
        assertEquals("Sort these receipts into Receipts 2026 by month", sent["text"]!!.jsonPrimitive.content)
        assertFalse(sent.containsKey("workspaceId"))
    }

    /** The hidden workspace exists once the first chat made it; the composer is the same, and still reads no workspace row. */
    @Test fun aNewChatOnTheHiddenWorkspaceDrawsTheSameComposer() {
        DriveChatFake.hiddenWorkspace = true
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { compose.onAllNodesWithTag("chat-example").fetchSemanticsNodes().size == 3 }
        compose.onAllNodesWithTag("drive-chat-runs-in").assertCountEquals(0)
        await { compose.onAllNodes(hasTestTag("composer-send")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-model").assertExists()
    }

    @Test fun asleepSaysSendingWakesItAboveTheComposer() {
        DriveChatFake.cloudState = "ASLEEP"
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("drive-chat-asleep") }
        compose.onAllNodesWithText("Runs on Orbit Cloud").assertCountEquals(0)
        compose.onNodeWithText("Orbit Cloud is asleep. Sending wakes it.").assertExists()
        compose.onAllNodes(hasTestTag("composer-send")).assertCountEquals(1)
    }

    @Test fun aMessageSentWhileAsleepIsSaidToBeWaitingUnderTheConversation() {
        DriveChatFake.withAChat()
        DriveChatFake.chats = DriveChatFake.chats.replace("\"working\":false", "\"working\":true")
        DriveChatFake.cloudState = "ASLEEP"
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("drive-chat-waking") }
        compose.onNodeWithText("Waking Orbit Cloud…").assertExists()
        compose.onNodeWithText("Your message runs once it is up.").assertExists()
    }

    private fun blocked(state: String, reason: String?, title: String, note: String?, action: String?) {
        DriveChatFake.cloudState = state; DriveChatFake.cloudReason = reason
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("drive-chat-blocked") }
        compose.onNodeWithTag("drive-chat-blocked-title").assertTextEquals(title)
        if (note != null) compose.onNodeWithTag("drive-chat-blocked-note").assertTextEquals(note) else compose.onAllNodesWithTag("drive-chat-blocked-note").assertCountEquals(0)
        if (action != null) compose.onNodeWithTag("drive-chat-action").assertTextEquals(action) else compose.onAllNodesWithTag("drive-chat-action").assertCountEquals(0)
        compose.onAllNodesWithTag("chat-example").assertCountEquals(0)
        compose.onAllNodes(hasTestTag("composer-send")).assertCountEquals(0)
    }

    @Test fun offHasNoButton() = blocked("OFF", null, "Drive chat is not available on this server", null, null)
    @Test fun unavailableHasNoButton() = blocked("UNAVAILABLE", null, "Drive chat needs Orbit Cloud, which is not available for this account", null, null)
    @Test fun failedOpensOrbitCloudWithTheServersReason() = blocked("FAILED", "Orbit Cloud is FAILED (nope).", "Orbit Cloud failed", "Orbit Cloud is FAILED (nope).", "Open Orbit Cloud")
    @Test fun fencingKeepsTheLink() = blocked("FAILED", "Orbit Cloud is FENCING.", "Orbit Cloud is waiting for an operator", "Orbit Cloud is FENCING.", "Open Orbit Cloud")
    @Test fun deletingHasNoLink() = blocked("FAILED", "Orbit Cloud is DELETING.", "Orbit Cloud is being removed", "Orbit Cloud is DELETING.", null)
    @Test fun updatingHasNoButton() = blocked("UPDATING", "x", "Orbit Cloud is updating; try again in a few minutes", null, null)
    @Test fun noModelLinksToAddingOne() = blocked("NO_MODEL", "x", "Orbit Cloud needs a model", "Sign in to an engine or add a model key to chat about your files.", "Add a model")
    @Test fun notProvisionedOffersSetUp() = blocked("NOT_PROVISIONED", "x", "Drive chat runs on Orbit Cloud", "Orbit runs a runner for you on this server.", "Set up Orbit Cloud")

    private fun openNewChatModelMenu() {
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("drive-chat-scope") && exists("composer-model") }
        pressModelChip()
        await { compose.onAllNodes(hasTestTag("composer-model-menu")).fetchSemanticsNodes().isNotEmpty() }
        await { compose.onAllNodes(hasText("Opus 5.5", substring = true) and hasAnyAncestor(isPopup())).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun assertOnlyClaudeCodeIsOffered() {
        compose.onNodeWithTag("composer-engine-title").assertTextEquals("Claude Code")
        compose.onAllNodes(hasText("Opus 5.5", substring = true) and hasAnyAncestor(isPopup())).assertCountEquals(1)
        compose.onAllNodes(hasText("GPT", substring = true) and hasAnyAncestor(isPopup())).assertCountEquals(0)
        compose.onAllNodes(hasText("Codex", substring = true) and hasAnyAncestor(isPopup())).assertCountEquals(0)
        compose.onAllNodes(hasText("DeepSeek V4", substring = true) and hasAnyAncestor(isPopup())).assertCountEquals(0)
        compose.onAllNodes(hasTestTag("new-session-engine")).assertCountEquals(0)
    }

    /** The owner's runner also has Codex and DeepSeek Harness signed in: the new Drive chat's model menu still offers Claude Code's alone. */
    @Test fun theNewChatsModelMenuOffersOnlyClaudeCodeWhereCodexAndDeepSeekAreAvailable() {
        DriveChatFake.richCatalog = true
        openNewChatModelMenu()
        assertOnlyClaudeCodeIsOffered()
        compose.onNodeWithTag("composer-mode").assertExists()
    }

    /** A seed that names another engine (the server never sends one) still starts the composer on Claude Code, and the chat is created without it. */
    @Test fun aSeedNamingAnotherEngineStillStartsTheComposerOnClaudeCode() {
        DriveChatFake.richCatalog = true; DriveChatFake.seedEngine = "codex"; DriveChatFake.seedModel = "gpt-6"
        openNewChatModelMenu()
        assertOnlyClaudeCodeIsOffered()
        compose.onNode(hasText("Opus 5.5", substring = true) and hasAnyAncestor(isPopup())).performClick()
        compose.onAllNodesWithTag("chat-example")[0].performClick()
        await { compose.onAllNodes(hasTestTag("composer-send") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-send").performClick()
        val until = System.currentTimeMillis() + 60_000
        while (DriveChatFake.posts.none { it.first == "" } && System.currentTimeMillis() < until) {
            org.robolectric.shadows.ShadowLooper.idleMainLooper(); Thread.sleep(50)
        }
        val sent = DriveChatFake.posts.first { it.first == "" }.second!!
        assertTrue("no other engine is asked for", sent["engine"]?.jsonPrimitive?.content.let { it == null || it == "claude" })
        assertNotEquals("gpt-6", sent["model"]?.jsonPrimitive?.content)
    }

    /** An older Drive chat on another workspace keeps its own engine: its composer is the session's, with Codex's models, not Claude Code's.
     *  The sheet still has no → in the head, ✕ kept, and the scope line under the composer. */
    @Test fun anExistingChatOnAnotherEngineKeepsItsOwnEngineChoices() {
        DriveChatFake.richCatalog = true; NavShell.sessionEngine = "codex"
        DriveChatFake.withAChat()
        openDrive()
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("chat-sheet-half") && exists("composer-model") }
        compose.onNodeWithTag("chat-title").assertTextContains("Sort October receipts")
        compose.onAllNodesWithTag("chat-open-session").assertCountEquals(1)
        compose.onNodeWithTag("chat-close").assertExists()
        compose.onNodeWithTag("composer-mode").assertExists()
        await { exists("drive-chat-scope") }
        compose.onNodeWithText("In all of Drive").assertExists()
        pressModelChip()
        await { exists("composer-engine-title") }
        compose.onNodeWithTag("composer-engine-title").assertTextEquals("Codex")
        await { compose.onAllNodes(hasText("GPT-6", substring = true) and hasAnyAncestor(isPopup())).fetchSemanticsNodes().isNotEmpty() }
        compose.onAllNodes(hasText("Opus 5.5", substring = true) and hasAnyAncestor(isPopup())).assertCountEquals(0)
    }

    /** In a folder the line names it; on a file's page it adds the file the message carries (folder id and entry id). */
    @Test fun theScopeLineNamesTheFolderAndTheSelectionAMessageCarries() {
        openDrive()
        val handle = (app().session.state.value as AuthState.SignedIn).handle
        val chats = DriveStore.of(app(), handle).chat
        compose.runOnUiThread { chats.here = io.orbitd.android.drive.DriveChatHere("f-scans", "Scans") }
        await { exists("drive-chat-button") }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("drive-chat-scope") }
        await { compose.onAllNodesWithText("In Scans").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(io.orbitd.android.core.drive.DriveChatContext("f-scans", emptyList()), chats.context())
        compose.runOnUiThread { chats.here = io.orbitd.android.drive.DriveChatHere("f-scans", "Scans", "e-lease", "lease.pdf") }
        await { compose.onAllNodesWithText("In Scans · 1 file selected").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(io.orbitd.android.core.drive.DriveChatContext("f-scans", listOf("e-lease")), chats.context())
        val body = io.orbitd.android.core.drive.DriveChatLogic.createBody("hi", "t1", chats.context())
        assertEquals("f-scans", body["folderId"]!!.jsonPrimitive.content)
        assertEquals("e-lease", body["entryIds"]!!.jsonArray.single().jsonPrimitive.content)
        compose.runOnUiThread { chats.here = io.orbitd.android.drive.DriveChatHere(null, "Drive", "e-top", "notes.md") }
        await { compose.onAllNodesWithText("In all of Drive · 1 file selected").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun aChatsCardsUndoAndKeepBothAndItsChangesMarkTheList() {
        DriveChatFake.withAChat()
        openDrive()
        // The marks: a folder the chat made, a file it renamed.
        await { exists("drive-mark:New") }
        compose.onNodeWithTag("drive-mark:Renamed", useUnmergedTree = true).assertExists()
        // The open question counts on the button, beside the fixture's sync with a failed file.
        await { compose.onAllNodesWithContentDescription("Agent, 2 need you").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("drive-chat-button").performClick()
        await { exists("chat-sheet-half") }
        compose.onNodeWithTag("chat-title").assertTextContains("Sort October receipts")
        compose.onNodeWithTag("chat-sheet-handle").performClick()
        await { exists("chat-sheet-full") }
        await { exists("drive-changes:DONE") }
        compose.onNodeWithText("Done · 24 changes").assertExists()
        compose.onNodeWithText("and 20 more").assertExists()
        compose.onNodeWithText("2026-10-03 Blue Bottle.pdf → /Receipts 2026/2026-10").assertExists()
        compose.onNodeWithTag("drive-changes-undo").performScrollTo().performClick()
        await { DriveChatFake.posts.any { it.first == "${NavShell.SESSION}/groups/g1/undo" } }
        await { exists("drive-changes:UNDONE") }
        await { exists("drive-replace:OPEN") }
        compose.onNodeWithText("/Documents/Home/lease-2026.pdf").assertExists()
        compose.onNodeWithText("410 KB · You", substring = true).assertExists()
        compose.onNodeWithTag("drive-replace-keep-both").performScrollTo().performClick()
        await { DriveChatFake.posts.any { it.first == "${NavShell.SESSION}/questions/q1" } }
        assertEquals("KEEP_BOTH", DriveChatFake.posts.first { it.first.endsWith("questions/q1") }.second!!["choice"]!!.jsonPrimitive.content)
        await { compose.onAllNodesWithText("Kept both · saved as lease-2026 (2).pdf.").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun openingAMarkedRowClearsItsMark() {
        DriveChatFake.withAChat()
        openDrive()
        await { exists("drive-mark:New") && exists("drive-mark:Renamed") }
        compose.onNodeWithTag("drive-entry:Orbit UI migration").performClick()
        await { exists("drive-entry:sign-in-v3.png") }
        compose.onNodeWithContentDescription("Back").performClick()
        await { exists("drive-entry:Datasets") }
        // Row marks are shown once per folder visit (76bae6561b): leaving the folder commits every mark shown there so neither reappears on return.
        compose.onAllNodesWithTag("drive-mark:New", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithTag("drive-mark:Renamed", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun trashAndStorageHaveNoChat() {
        DriveFake.usage = DriveFake.NEAR_FULL
        openDrive()
        await { exists("drive-chat-button") }
        await { exists("drive-storage-alert") }
        compose.onNodeWithTag("drive-storage-alert").performClick()
        await { exists("drive-storage-total") }
        compose.onAllNodesWithTag("drive-chat-button").assertCountEquals(0)
        compose.onNodeWithTag("drive-trash-row").performClick()
        await { exists("drive-trash-row:old-run.zip") }
        compose.onAllNodesWithTag("drive-chat-button").assertCountEquals(0)
    }

    /** The chip is drawn before the composer has read its session, and greyed until then: a press on it before that is dropped and no
     *  menu opens. On a loaded machine that read lands after the chip is there, so wait for the chip to take a press first. */
    private fun pressModelChip() {
        await { compose.onAllNodes(hasTestTag("composer-model") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-model").performClick()
    }
    private fun exists(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun drawerRow(text: String) = hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)
    private fun openDrive() {
        signIn()
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.waitForIdle()
        await { compose.onAllNodes(drawerRow("Drive")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(drawerRow("Drive")).performClick()
        await { exists("drive-entry:reading-list.md") }
    }
    private fun app() = compose.activity.application as OrbitApplication
    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
    }
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)
}
