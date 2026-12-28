package io.orbitd.android.wiki

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.DirectoryData
import io.orbitd.android.navigation.*
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.ui.OrbitTheme
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The Wiki screens over the real store and client, answered from OrbitKit's fixtures by a scripted transport:
 * what each screen reads, draws and asks for, and where a press goes. The device run repeats these journeys in the
 * production Activity; neither is a deployed backend. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class WikiScreensTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val sent = CopyOnWriteArrayList<Pair<String, String>>()
    private val decided = CopyOnWriteArrayList<String>()
    private val space = WikiFixtures.spaceID
    /** The space's health and server runs, when a test wants them: the control plane before P9 answers 404. */
    private var healthRead: String? = null
    /** What `wiki/search` answers, when a test says so. */
    private var searchRead: (() -> ApiResponse)? = null
    private var jobsRead: String? = null
    /** The review queue, when a test wants its own in place of the fixture's. */
    private var reviewRead: String? = null

    private fun ok(json: String) = ApiResponse(200, json.encodeToByteArray())

    private fun respond(api: ApiRequest): ApiResponse {
        val path = api.path.joinToString("/")
        val body = api.body?.decodeToString() ?: ""
        sent += "${api.method} $path" to body
        return when {
            path == "auth/login" -> ok("""{"accessToken":"a","refreshToken":"r","user":{"id":"u","email":"u@example.test","name":"U"}}""")
            path == "wiki/spaces" -> ok(WikiFixtures.spaces)
            path == "wiki/spaces/$space" -> ok(WikiFixtures.space)
            path == "wiki/spaces/$space/entries" -> ok(WikiFixtures.entries)
            path == "wiki/spaces/$space/timeline" -> ok(WikiFixtures.timeline)
            path == "wiki/spaces/$space/docs" -> ok(wikiDocsFixture().obj("docs").obj("directory").obj("read").toString())
            path == "wiki/spaces/$space/health" && healthRead != null -> ok(healthRead!!)
            path == "wiki/spaces/$space/jobs" && jobsRead != null -> ok(jobsRead!!)
            path == "wiki/entries/${WikiFixtures.pitfallID}" -> ok(WikiFixtures.entryDetail)
            path == "wiki/review" -> ok(reviewQueue())
            path.startsWith("wiki/changesets/") && path.endsWith("/decide") -> {
                decided += Wire.json.parseToJsonElement(body).jsonObject["decisions"]!!.jsonArray[0].jsonObject["opId"]!!.jsonPrimitive.content
                ok("{}")
            }
            path == "wiki/search" && searchRead != null -> searchRead!!()
            path == "wiki/search" -> ok("""{"q":"secret","hits":[{"id":"${WikiFixtures.pitfallID}","kind":"pitfall","title":"runner-go’s full suite inside a session reaches production","summary":"Fix it"}]}""")
            path == "link-previews" -> ok("""{"previews":[]}""")
            else -> ApiResponse(404, "{}".encodeToByteArray())
        }
    }
    /** The fixture queue less what has been answered: the server lists only what still waits. */
    private fun reviewQueue(): String {
        val queue = Wire.json.parseToJsonElement(reviewRead ?: WikiFixtures.review).jsonArray.map { changeset ->
            val ops = changeset.jsonObject["ops"]!!.jsonArray.filter { it.jsonObject["id"]!!.jsonPrimitive.content !in decided }
            JsonObject(changeset.jsonObject + ("ops" to JsonArray(ops)))
        }
        return JsonArray(queue).toString()
    }

    private val opened = mutableListOf<OrbitRoute>()
    private fun store(): WikiStore = runBlocking {
        val auth = AuthSession(HttpTransport { respond(it.api) }, object : CredentialStore {
            private var saved: StoredSession? = null
            override suspend fun load() = saved
            override suspend fun save(session: StoredSession) { saved = session }
            override suspend fun clear() { saved = null }
        }, object : InstanceStore {
            override suspend fun load(): String? = null
            override suspend fun save(server: String) {}
        }, object : SessionDataStore {
            override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
            override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
            override suspend fun clearAll() {}
        }, "test")
        auth.login(ServerAddress.parse("https://fixture.test"), "u@example.test", "password")
        WikiStore(auth, (auth.state.value as AuthState.SignedIn).handle, CoroutineScope(SupervisorJob() + Dispatchers.Main))
    }
    private val nav = WikiNav({ opened += it }, {}, "https://fixture.test") {}

    private fun show(route: OrbitRoute, screen: @androidx.compose.runtime.Composable (WikiStore) -> Unit) {
        val store = store()
        compose.activityRule.scenario.onActivity { activity -> activity.setContent { OrbitTheme {
            // The shell's bar: the page binds its title and actions there.
            Column { Row { PageBar.Actions(route, this) }; screen(store) }
        } } }
    }

    @Test fun theHomeDrawsTheSpaceItsPrinciplesAndWhereItsBarGoes() {
        val route = OrbitRoute(Destination.WIKI, origin = Origin.DRAWER)
        show(route) { WikiHomeScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-home-list").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-space-picker").assertTextContains("orbit")
        // The space's name is the page's title, and Wiki is not (board docs/mocks/wiki-rail-name B).
        compose.onNode(isHeading() and hasTestTag("wiki-space-picker")).assertExists()
        compose.onAllNodes(isHeading() and hasText(WikiCopy.title)).assertCountEquals(0)
        // The first three principles, then All 4 (A12-3).
        listOf("Agent-writable data never becomes a system instruction", "Completion is adjudicated, not claimed",
            "A clock never starts agent work").forEach {
            compose.waitUntil(60_000) { runCatching { compose.onNodeWithTag("wiki-home-list").performScrollToNode(hasText(it)) }.isSuccess }
        }
        // The principles by their kind, and the plan's documents; what Activity draws is not the home's to read.
        assertTrue(sent.any { it.first == "GET wiki/spaces/$space/docs" })
        assertTrue(sent.any { it.first == "GET wiki/spaces/$space/entries" })
        assertTrue(sent.none { it.first == "GET wiki/spaces/$space/timeline" })
        compose.onNodeWithText("A clock never starts agent work").performClick()
        // The bar: Contents, Activity — with the number waiting on the owner — Share, and Settings. The space's link was
        // read; that read failed here (404), which leaves the globe as it is with no link.
        compose.onNodeWithTag("wiki-bar-contents").assertExists()
        compose.onNodeWithTag("wiki-bar-activity").assert(hasStateDescription("3 waiting on you")).performClick()
        compose.waitUntil(60_000) { sent.any { it.first == "GET wiki/spaces/$space/share" } }
        compose.waitForIdle()
        compose.onNodeWithTag("wiki-bar-share").assert(hasContentDescription("Share…"))
            .assert(SemanticsMatcher.keyNotDefined(androidx.compose.ui.semantics.SemanticsProperties.StateDescription))
        compose.onNodeWithTag("wiki-bar-settings").performClick()
        assertEquals(listOf(OrbitRoute(Destination.WIKI_ENTRY, WikiFixtures.principleID), OrbitRoute(Destination.WIKI_ACTIVITY),
            OrbitRoute(Destination.WIKI_SETTINGS)), opened)
    }

    @Test fun activityDrawsWhatTheHomeUsedToSayAndWhereEachRowGoes() {
        val route = OrbitRoute(Destination.WIKI_ACTIVITY)
        show(route) { WikiActivityScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-status-line").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-status-line").assertTextEquals("9 entries · Anchors verified at 4db4f9f")
        compose.onNodeWithTag("wiki-review-banner").assertTextContains("3 proposals to review", substring = true)
        listOf("Task priority is a field on the task, not a dispatcher session", "Delete means forget", "Headless Chromium needs --window-size=393",
            "Agents used the wiki").forEach {
            compose.onNodeWithTag("wiki-activity-list").performScrollToNode(hasText(it))
        }
        compose.onNodeWithTag("wiki-activity-list").performScrollToIndex(0)
        // Each read Activity is drawn from.
        listOf("GET wiki/spaces", "GET wiki/spaces/$space", "GET wiki/spaces/$space/entries", "GET wiki/spaces/$space/timeline")
            .forEach { request -> assertTrue("missing $request", sent.any { it.first == request }) }
        compose.onNodeWithTag("wiki-review-banner").performClick()
        compose.onNodeWithTag("wiki-activity-list").performScrollToNode(hasText("Task priority is a field on the task, not a dispatcher session"))
        compose.onNodeWithText("Task priority is a field on the task, not a dispatcher session").performClick()
        assertEquals(OrbitRoute(Destination.WIKI_REVIEW), opened[0])
        assertEquals(Destination.WIKI_ENTRY, opened[1].destination)
    }

    /** The server executes the account's wiki: the Runs band stands after Review and Plan, each run a row with its
     * state and where it waits, and a press opens the run's page (mock 35 ④, P9). */
    @Test fun theServerExecutesTheWikiAndTheRunsBandOpensARunsPage() {
        val runs = WikiSharedFiles.serverExecution.fobj("runs")
        val cases = runs.farr("cases").map { it.jsonObject }
        fun caseState(case: JsonObject) = case["state"]!!.jsonPrimitive.content
        // The fixture's own cases, with ids of their own: two rows of one list are two runs.
        val running = JsonObject(cases.first { caseState(it) == WikiRunsCopy.running }.getValue("job").jsonObject + ("id" to JsonPrimitive("34cE0job0000000000001")))
        val queued = JsonObject(cases.first { caseState(it) == WikiRunsCopy.queued }.getValue("job").jsonObject + ("id" to JsonPrimitive("34cE0job0000000000002")))
        healthRead = """{"spaceId":"$space","entries":9,"maintenance":{"look":"ok","enabled":true,"lastOkAt":"2026-10-08T06:00:00.000Z","backlog":0,"lagSeconds":0,"dailyLimitReached":false},"executor":{"mode":"server","serverExecutes":true},"systemModel":{"state":"up","model":"qwen3.8-27b-fp8"}}"""
        jobsRead = buildJsonObject { put("spaceId", space); put("jobs", JsonArray(listOf(running, queued))) }.toString()
        // The Runs band is Activity's since A12-2, after Review and Plan as on iOS.
        val route = OrbitRoute(Destination.WIKI_ACTIVITY)
        show(route) { WikiActivityScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-job-row").fetchSemanticsNodes().isNotEmpty() }
        // The band's head names the System model and its state, and the status line gained the fixture's look.
        compose.onNodeWithTag("wiki-activity-list").performScrollToNode(hasText(WikiRunsCopy.runs))
        compose.onNodeWithTag("wiki-activity-list").performScrollToNode(hasText(WikiRunsCopy.systemModelLabel("qwen3.8-27b-fp8")))
        val rows = compose.onAllNodesWithTag("wiki-job-row")
        assertEquals(2, rows.fetchSemanticsNodes().size)
        compose.onNodeWithTag("wiki-activity-list").performScrollToNode(hasText("Verification"))
        compose.onNodeWithTag("wiki-activity-list").performScrollToNode(hasText("3 of 7 calls ended", substring = true))
        assertTrue(sent.any { it.first == "GET wiki/spaces/$space/jobs" })
        compose.onAllNodesWithTag("wiki-job-row")[0].performClick()
        assertEquals(OrbitRoute(Destination.WIKI_JOB, "34cE0job0000000000001"), opened.last())
    }

    /** A server run's page: where it stands, the line under its log, and each call — its state, waits, run time and
     * tokens (mock 35 ⑤, P9). */
    @Test fun aServerRunsPageListsItsCalls() {
        val runs = WikiSharedFiles.serverExecution.fobj("runs")
        val call = runs.farr("calls").map { it.jsonObject.getValue("call") }
        val job = buildJsonObject {
            put("id", "34cE0job0000000000001"); put("kind", "verify"); put("state", "running")
            put("createdAt", "2026-10-08T06:27:30.000Z"); put("updatedAt", "2026-10-08T06:29:00.000Z")
            put("startedAt", "2026-10-08T06:28:00.000Z")
            put("calls", buildJsonObject { put("total", 3); put("queued", 1); put("running", 1); put("succeeded", 1)
                put("failed", 0); put("cancelled", 0); put("inputTokens", 1204); put("outputTokens", 296) })
            put("nextCall", buildJsonObject { put("ahead", 0); put("enqueuedAt", "2026-10-08T06:29:57.000Z") })
            put("requests", JsonArray(call.take(3)))
        }
        jobsRead = buildJsonObject { put("spaceId", space); put("jobs", JsonArray(listOf(job))) }.toString()
        val route = OrbitRoute(Destination.WIKI_JOB, "34cE0job0000000000001")
        show(route) { WikiJobScreen(it, route) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-job-page").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-job-state").assertTextContains(WikiRunsCopy.running, substring = true)
        compose.onNodeWithTag("wiki-job-foot").assertTextContains("3 calls · 1,204 tokens in, 296 out so far", substring = true)
        // One row a call, the phone's two lines: the step and unit, its state, then waited · ran · tokens or its error.
        compose.onAllNodesWithTag("wiki-call-row").assertCountEquals(3)
        compose.onNodeWithTag("wiki-job-page").performScrollToNode(hasText("verify · 3f2a9c1e"))
        compose.onNodeWithTag("wiki-job-page").performScrollToNode(hasText("waited 1s · ran 14s · 1,204 → 296 tokens"))
        compose.onNodeWithTag("wiki-job-page").performScrollToNode(hasText("The call ran past its 15-minute budget."))
    }

    @Test fun searchFindsEntriesUnderTheTitleAndSaysWhenNothingMatches() {
        val route = OrbitRoute(Destination.WIKI)
        show(route) { WikiHomeScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-search").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-search").performTextInput("secret")
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-hit:${WikiFixtures.pitfallID}").fetchSemanticsNodes().isNotEmpty() }
        // While searching, the bands step aside.
        compose.onNodeWithText("Delete means forget").assertDoesNotExist()
        assertTrue(sent.any { it.first == "GET wiki/search" })
        compose.onNodeWithTag("wiki-hit:${WikiFixtures.pitfallID}").performClick()
        assertEquals(OrbitRoute(Destination.WIKI_ENTRY, WikiFixtures.pitfallID), opened.last())
    }

    @Test fun searchListsTheDocumentsSectionsBeforeTheEntriesAndOpensOneAtItsSection() {
        val sections = (0 until 7).joinToString(",") { i ->
            """{"spaceSlug":"orbit","docSlug":"runtime","docTitle":"Session runtime","sectionKey":"s$i","sectionTitle":"Part $i","snippet":"Part $i says the lease ends."}"""
        }
        searchRead = { ok("""{"q":"lease","hits":[{"id":"${WikiFixtures.pitfallID}","kind":"pitfall","title":"A lease entry"}],"docs":{"searched":true,"total":7,"words":["lease"],"hits":[$sections]}}""") }
        val route = OrbitRoute(Destination.WIKI)
        show(route) { WikiHomeScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-search").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-search").performTextInput("lease")
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-doc-hit:runtime#s0").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Session runtime › Part 0").assertExists()
        compose.onNodeWithTag("wiki-home-list").performScrollToNode(hasTestTag("wiki-search-more"))
        compose.onNodeWithText("Show all 7 sections").assertExists()
        compose.onNodeWithTag("wiki-doc-hit:runtime#s5").assertDoesNotExist()
        compose.onNodeWithTag("wiki-search-more").performClick()
        compose.onNodeWithTag("wiki-home-list").performScrollToNode(hasTestTag("wiki-hit:${WikiFixtures.pitfallID}"))
        compose.onNodeWithTag("wiki-home-list").performScrollToNode(hasTestTag("wiki-doc-hit:runtime#s6"))
        compose.onNodeWithTag("wiki-doc-hit:runtime#s6").performClick()
        assertEquals(OrbitRoute(Destination.WIKI_DOC, "runtime", wikiSection = "s6"), opened.last())
    }

    @Test fun aFailedSearchSaysSoAndAsksAgain() {
        var down = true
        searchRead = { if (down) ApiResponse(500, "{}".encodeToByteArray()) else ok("""{"q":"db","hits":[],"docs":{"searched":false,"total":0,"words":[],"hits":[]}}""") }
        val route = OrbitRoute(Destination.WIKI)
        show(route) { WikiHomeScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-search").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-search").performTextInput("db")
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Search failed").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("No Results for “db”").assertDoesNotExist()
        down = false
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("No Results for “db”").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Entries only: type more to search documents.").assertExists()
    }

    @Test fun anEntryDrawsItsSectionsAndItsSourcesOpenWhatTheyCite() {
        val route = OrbitRoute(Destination.WIKI_ENTRY, WikiFixtures.pitfallID)
        show(route) { WikiEntryScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-entry-title").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-entry-title").assertTextEquals("runner-go’s full suite inside a session reaches production")
        compose.onNodeWithText("Trigger").assertExists()
        // A confirmed entry offers no Confirm/Reject; the owner's own writes are the bar's.
        compose.onNodeWithTag("wiki-entry-confirm").assertDoesNotExist()
        compose.onNodeWithTag("wiki-entry-edit").assertExists()
        compose.onNodeWithTag("wiki-entry-list").performScrollToNode(hasTestTag("wiki-source:34UDSrcSessionTurn001"))
        compose.onNodeWithTag("wiki-source:34UDSrcSessionTurn001").performClick()
        compose.onNodeWithTag("wiki-entry-list").performScrollToNode(hasTestTag("wiki-source:34UDSrcTask0000000002"))
        compose.onNodeWithTag("wiki-source:34UDSrcTask0000000002").performClick()
        // A commit source cites no Orbit object: it does not open.
        compose.onNodeWithTag("wiki-entry-list").performScrollToNode(hasTestTag("wiki-source:34UDSrcCommit00000003"))
        compose.onNodeWithTag("wiki-source:34UDSrcCommit00000003").performClick()
        assertEquals(listOf(OrbitRoute(Destination.SESSION, "0196e000-0000-7000-8000-0000000000c1", origin = Origin.LINK),
            OrbitRoute(Destination.TASK, "0196e000-0000-7000-8000-0000000000c2", origin = Origin.LINK)), opened)
        // The page asked for its cards once: the cited task and session, and the sessions it was handed to.
        assertEquals(1, sent.count { it.first == "POST link-previews" })
    }

    @Test fun reviewAnswersOneCardAndMovesToTheNext() {
        val route = OrbitRoute(Destination.WIKI_REVIEW)
        show(route) { WikiReviewScreen(it, route, DirectoryData(), nav) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-review-card:34UDOpAddPitfall00001").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("wiki-review-position").assertTextEquals("1 of 3")
        compose.onNodeWithTag("wiki-review-accept").performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-review-card:34UDOpRetireWakeup002").fetchSemanticsNodes().isNotEmpty() }
        assertEquals(listOf("34UDOpAddPitfall00001"), decided)
        compose.waitUntil(60_000) { compose.onAllNodesWithText("1 of 2").fetchSemanticsNodes().isNotEmpty() }
    }

    /** Two challenges of an entry an Amend can rewrite, over the store: Keep decides `reconfirm` and floats Kept with the
     * entry's title, and the next challenge is shown from its head; its Retire… opens on that challenge's own reason, and
     * Retire sends the reason as the decide's note and floats Retired (owner, 2026-11-07). */
    @Test fun aChallengeKeptSaysKeptAndOneRetiredSendsItsReasonAsTheNote() {
        OrbitToasts.clear()
        fun challenge(id: String, seq: Int, reason: String) = """{"id":"$id","changesetId":"34UDCsChallenges00001","seq":$seq,
            "op":"challenge","entryId":"${WikiFixtures.pitfallID}","payload":{"reason":"$reason"},"decision":"pending"}"""
        reviewRead = """[{"id":"34UDCsChallenges00001","spaceId":"$space","origin":"maintenance","createdAt":"2026-09-25T12:00:00.000Z",
            "ops":[${challenge("34UDOpChallengeKeep001", 0, "The anchored path moved.")},
                   ${challenge("34UDOpChallengeRetire1", 1, "Wrong as a standing rule.")}]}]"""
        val route = OrbitRoute(Destination.WIKI_REVIEW)
        show(route) { WikiReviewScreen(it, route, DirectoryData(), nav) }
        // Amend… waits for the entry it edits: once it can be pressed, the entry is read.
        compose.waitUntil(60_000) { compose.onAllNodes(hasTestTag("wiki-review-amend") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        fun offset() = compose.onNodeWithTag("wiki-review-page").fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange].value()
        fun decides() = sent.filter { it.first == "POST wiki/changesets/34UDCsChallenges00001/decide" }.map { Wire.json.parseToJsonElement(it.second) }
        fun decision(opId: String, action: String, note: String? = null) = buildJsonObject { putJsonArray("decisions") { add(buildJsonObject {
            put("opId", opId); put("action", action); note?.let { put("note", it) } }) } }
        // The toast up now. Reading the tree first idles the main looper, which runs what the press started: a wait on the
        // toast feed alone never does under Robolectric's paused looper.
        fun toast(): String? { compose.onAllNodes(isRoot()).fetchSemanticsNodes(); return OrbitToasts.feed.value.transient?.message }

        compose.onNodeWithTag("wiki-review-keep").performScrollTo()
        assertTrue("Keep is pressed with the page scrolled to it", offset() > 0f)
        compose.onNodeWithTag("wiki-review-keep").performClick()
        compose.waitUntil(60_000) { toast() == "Kept" }
        assertEquals("runner-go’s full suite inside a session reaches production", OrbitToasts.feed.value.transient?.subtitle)
        assertEquals(listOf(decision("34UDOpChallengeKeep001", "reconfirm")), decides())
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("wiki-review-card:34UDOpChallengeRetire1").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("the next challenge is shown from its head", 0f, offset())

        compose.onNodeWithTag("wiki-review-challenge-retire").performScrollTo().performClick()
        assertEquals("Wrong as a standing rule.",
            compose.onNodeWithTag("wiki-review-challenge-retire-reason").fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        compose.onNodeWithTag("wiki-review-challenge-retire-confirm").performSemanticsAction(SemanticsActions.OnClick)
        compose.waitUntil(60_000) { toast() == "Retired" }
        assertEquals(decision("34UDOpChallengeRetire1", "retire", "Wrong as a standing rule."), decides().last())
        assertEquals(2, decides().size)
    }
}
