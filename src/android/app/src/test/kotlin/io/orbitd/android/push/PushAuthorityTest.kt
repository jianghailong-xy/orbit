package io.orbitd.android.push

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.ProtocolException
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitLinks
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.navigation.Origin
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Test

class PushAuthorityTest {
    @Test fun sharedBackendFixtureRetainsZeroBadgeAndCanonicalClearSessions() {
        val samples = pushFixture()["samples"]!!.jsonArray
        val approval = PushMessage.parse(samples[0].jsonObject["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content })!!
        val sync = PushMessage.parse(samples[1].jsonObject["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content })!!
        assertEquals(PushType.ALERT, approval.type)
        assertTrue(approval.payload.isReminder)
        assertEquals(sid, OrbitLinks.parse(approval.link!!)!!.id)
        assertEquals(PushType.SYNC, sync.type)
        assertEquals(0, sync.payload.badge)
        assertEquals(setOf(sid), sync.payload.clearSessions)
        assertNull(sync.link)
    }

    @Test fun deviceTestCorpusIsTheSharedCardsCorpus() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/shared/src/interaction-cards.fixture.json").isFile }
        // The device APK cannot read the repository, so it carries a byte-identical asset copy.
        assertArrayEquals(File(root, "src/shared/src/interaction-cards.fixture.json").readBytes(),
            File(root, "src/android/app/src/androidTest/assets/push/interaction-cards.fixture.json").readBytes())
    }

    @Test fun parserRejectsMalformedEnvelopeAndPartialRoutesWithoutRewritingOpaqueBinding() {
        val base = fixtureData()
        assertEquals(base.getValue("registrationKey"), PushMessage.parse(base)!!.registrationKey)
        listOf("version" to "2", "type" to "notification", "eventId" to "1", "registrationKey" to "1",
            "notificationKey" to "\n", "sentAt" to "yesterday", "payload" to "[]").forEach {
            assertNull(it.first, PushMessage.parse(base + it))
        }
        listOf(
            """{"title":"A","body":"B","kind":"approval","sessionID":"../../other"}""",
            """{"title":"A","body":"B","kind":"approval","sessionID":3}""",
            """{"title":"A","body":"B","kind":"approval","sessionID":"1","badge":"1"}""",
            """{"title":"A","body":"B","kind":"confirmation-problems","sessionID":"1"}""",
            """{"title":"A","body":"B","kind":"watch-matched","watchID":"1","generation":0}""",
            """{"title":"A","body":"B","kind":"unknown","sessionID":"1"}""",
            """{"clearSessions":["bad/id"]}""",
        ).forEach { assertNull(PushMessage.parse(base + ("payload" to it))) }
        val normalized = message("approval", "sessionID" to "1")
        assertEquals(ObjectId.canonical("1"), normalized.payload.sessionId)
    }

    @Test fun routesPreserveCardSemanticPriorityAndOnlyConfirmationRecordIsAnAnchor() {
        val owner = message("coordinator-question", "sessionID" to sid, "projectID" to pid, "openItemID" to iid)
        assertEquals(Destination.SESSION, OrbitLinks.parse(owner.link!!)!!.destination)
        assertNull(OrbitLinks.parse(owner.link!!)!!.recordId)
        val noCoordinator = message("coordinator-question", "projectID" to pid, "openItemID" to iid)
        assertEquals(Destination.PROJECT, OrbitLinks.parse(noCoordinator.link!!)!!.destination)
        val confirmation = message("confirmation-problems", "sessionID" to sid, "taskID" to tid, "recordID" to rid)
        assertEquals(rid, OrbitLinks.parse(confirmation.link!!)!!.recordId)
        // A watch has no page to open: its push opens the app where it is.
        assertNull(message("watch-matched", "watchID" to wid, "generation" to 3).link)
        assertEquals(Destination.RUNNER, OrbitLinks.parse(message("engine-signed-out", "runnerID" to runnerId, "engine" to "codex").link!!)!!.destination)
        // The space URI handed to A12, never an entry URL (that would be the wrong object). Its parse
        // branch belongs to A12, so this asserts only the URI this module emits.
        assertEquals("orbit://wiki/$pid", message("wiki-review-mode-manual", "wikiSpaceID" to pid).link)
        assertNull(message("agent-message").link)
    }

    /** A11-9's push (iOS 6b4bef713 `Notifications.intent`, Phase3LogicTests): a merge into main waiting on the owner opens its project's
     * sessions page — with or without a coordinator conversation — named without a workspace (OrbitNavigationTest pins how it lands).
     * Every other owner item still opens its conversation (its project's page without one), and every session's alert its session. A
     * merge naming no project falls back to its conversation, as on iOS; no server sends one, and the parser refuses it. */
    @Test fun aMergeIntoMainOpensItsProjectsSessionsPageAndEveryOtherAlertKeepsItsRoute() {
        fun route(push: PushMessage) = push.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) }
        val project = OrbitRoute(Destination.PROJECT_SESSIONS, pid, origin = Origin.EXTERNAL)
        val session = OrbitRoute(Destination.SESSION, sid, origin = Origin.EXTERNAL)
        val merge = message("approve-merge-to-main", "sessionID" to sid, "projectID" to pid, "openItemID" to iid)
        assertEquals("orbit://project/$pid", merge.link)
        assertEquals(project, route(merge))
        assertEquals(project, route(message("approve-merge-to-main", "projectID" to pid, "openItemID" to iid)))
        for (kind in listOf("coordinator-question", "escalated-to-you", "fuse-paused")) {
            assertEquals(kind, session, route(message(kind, "sessionID" to sid, "projectID" to pid, "openItemID" to iid)))
            assertEquals(kind, OrbitRoute(Destination.PROJECT, pid, origin = Origin.EXTERNAL), route(message(kind, "projectID" to pid, "openItemID" to iid)))
        }
        for (kind in listOf("approval", "finished", "failed", "agent-message")) assertEquals(kind, session, route(message(kind, "sessionID" to sid)))
        assertEquals(session, PushPayload(kind = "approve-merge-to-main", sessionId = sid).link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        assertNull(PushMessage.parse(fixtureData() + ("payload" to
            """{"title":"A","body":"B","kind":"approve-merge-to-main","sessionID":"$sid","openItemID":"$iid"}""")))
    }

    @Test fun needsYouReadsTheStoresOpenRowsWithPublicAliasesAndExcludesStartOnlyAndFiledRows() = runBlocking {
        authorityFixture { authority, server, _ ->
            server.respond = { throw AssertionError("needsYou asks the server for nothing: ${it.path}") }
            fun rows(json: String) = (Wire.json.parseToJsonElement(json) as JsonArray).map { it as JsonObject }
            assertEquals(setOf(ObjectId.canonical("1"), ObjectId.canonical("3")), authority.needsYou(rows("""[
                    {"id":"1","status":"RUNNING","lifecycleState":"OPEN","pendingApprovals":1},
                    {"id":"${ObjectId.canonical("1")}","lifecycleState":"OPEN","pendingApprovals":2},
                    {"id":"2","lifecycleState":"OPEN","pendingApprovals":1,"waitingKind":"START_REQUEST"},
                    {"id":"3","status":"AWAITING_INPUT","lifecycleState":"OPEN","pendingApprovals":0,"ownerItems":[{"itemId":"4"}],"cancelRequestedAt":"2026-10-04"},
                    {"id":"5","lifecycleState":"OPEN","pendingApprovals":2,"cancelRequestedAt":"2026-10-04"},
                    {"id":"6","lifecycleState":"COMPLETED","pendingApprovals":1},
                    {"id":"7","lifecycleState":"TRASH","pendingApprovals":1}
                ]""")))
            try { authority.needsYou(rows("[{\"id\":\"1\",\"lifecycleState\":\"OPEN\",\"pendingApprovals\":\"broken\"}]")); fail("Invalid count is not an authoritative zero") } catch (_: ProtocolException) { }
        }
    }

    @Test fun approvalReadSeparatesResolvedMissingForbiddenAndUnknownAndUsesPendingEndpoint() = runBlocking {
        authorityFixture { authority, server, _ ->
            val push = message("approval", "sessionID" to sid)
            var filed = false
            var pending = true
            server.respond = { request -> when (request.path) {
                "/api/sessions/$sid" -> response("""{"id":"$sid","status":"RUNNING","lifecycleState":"OPEN","completedAt":${if (filed) "\"2026-10-04\"" else "null"}}""")
                "/api/sessions/$sid/approvals?status=PENDING" -> response(if (pending) """[{"id":"$iid","status":"PENDING"}]""" else "[]")
                else -> response("{}", 404)
            } }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            pending = false
            assertEquals(PushCheck.STALE, authority.check(push))
            pending = true; filed = true
            assertEquals(PushCheck.STALE, authority.check(push))
            for ((http, result) in listOf(403 to PushCheck.FORBIDDEN, 404 to PushCheck.MISSING, 503 to PushCheck.UNKNOWN)) {
                server.respond = { response("{}", http) }
                assertEquals(result, authority.check(push))
            }
            server.respond = { response("not json") }
            assertEquals(PushCheck.UNKNOWN, authority.check(push))
            server.respond = { request -> if (request.path!!.contains("approvals")) response("[{}]")
                else response("""{"id":"$sid","status":"RUNNING","lifecycleState":"OPEN"}""") }
            assertEquals(PushCheck.UNKNOWN, authority.check(push))
        }
    }

    @Test fun ownerItemsReadActualItemIdContractAndRejectMovedCoordinatorOrResolvedItem() = runBlocking {
        authorityFixture { authority, server, _ ->
            val push = message("coordinator-question", "sessionID" to sid, "projectID" to pid, "openItemID" to iid)
            var coordinator = sid
            var needs = true
            server.respond = { request -> when (request.path) {
                "/api/projects/$pid" -> response("""{"id":"$pid","coordinatorSessionId":"$coordinator"}""")
                "/api/sessions/$sid" -> response("""{"id":"$sid","status":"AWAITING_INPUT","lifecycleState":"OPEN"}""")
                "/api/projects/$pid/open-items" -> response("""{"needsYou":${if (needs) """[{"itemId":"$iid","kind":"COORDINATOR_QUESTION","assignee":"OWNER"}]""" else "[]"},"withCoordinator":[]}""")
                else -> response("{}", 404)
            } }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            needs = false
            assertEquals(PushCheck.STALE, authority.check(push))
            needs = true; coordinator = tid
            assertEquals(PushCheck.STALE, authority.check(push))
        }
    }

    /** Revision 29's fifth owner item (§7.6 V12, owner 2026-10-28): `landed-without-confirmation` is handled as the other owner items
     * are — it names its project and its item or is no notification, it is a reminder, it opens the coordinator conversation its card
     * is in (its project's page without one), and it stands only while the item is the owner's and open: Accept ends it. */
    @Test fun workThatLandedWithoutYourConfirmationIsPushedAsAnOwnerItem() = runBlocking {
        val push = message("landed-without-confirmation", "sessionID" to sid, "projectID" to pid, "openItemID" to iid)
        assertTrue(push.payload.isOwnerItem); assertTrue(push.payload.isReminder)
        assertEquals(OrbitRoute(Destination.SESSION, sid, origin = Origin.EXTERNAL), push.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        assertEquals(OrbitRoute(Destination.PROJECT, pid, origin = Origin.EXTERNAL),
            message("landed-without-confirmation", "projectID" to pid, "openItemID" to iid).link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        assertNull("an owner item names its project and its item", PushMessage.parse(fixtureData() + ("payload" to
            """{"title":"Landed without your confirmation","body":"Fix the login redirect · Launch","kind":"landed-without-confirmation","sessionID":"$sid","projectID":"$pid"}""")))
        authorityFixture { authority, server, _ ->
            var open = true
            server.respond = { request -> when (request.path) {
                "/api/projects/$pid" -> response("""{"id":"$pid","coordinatorSessionId":"$sid"}""")
                "/api/sessions/$sid" -> response("""{"id":"$sid","status":"AWAITING_INPUT","lifecycleState":"OPEN"}""")
                "/api/projects/$pid/open-items" -> response("""{"needsYou":${if (open) """[{"itemId":"$iid","kind":"LANDED_WITHOUT_CONFIRMATION","assignee":"OWNER"}]""" else "[]"},"withCoordinator":[]}""")
                else -> response("{}", 404)
            } }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            open = false
            assertEquals(PushCheck.STALE, authority.check(push))
        }
    }

    /** The server's dead-man signal (docs/long-running-loop-contract.md §4): a wakeup loop that stopped running, and a wakeup dropped
     * with its FAILED session. Each parses exactly as the server sends it (the shared fixture's samples), opens its session, and stands
     * while that session does. Without a session neither is a notification. */
    @Test fun aSilentLoopAndADroppedWakeupOpenTheirSessionAndStandWhileItDoes() = runBlocking {
        val samples = pushFixture()["samples"]!!.jsonArray.map { it.jsonObject }
        for (kind in listOf("loop-missed", "wakeup-dropped")) {
            val data = samples.single { it["name"]!!.jsonPrimitive.content == kind }["data"]!!.jsonObject
                .mapValues { it.value.jsonPrimitive.content }
            val push = PushMessage.parse(data) ?: throw AssertionError("the server's $kind push is dropped")
            assertEquals(kind, PushType.ALERT, push.type)
            assertEquals(kind, push.payload.kind)
            assertTrue(kind, ObjectId.same(push.payload.sessionId, sid))
            assertFalse(kind, push.payload.isReminder)
            assertEquals(kind, OrbitRoute(Destination.SESSION, sid, origin = Origin.EXTERNAL),
                push.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
            assertNull("$kind names its session", PushMessage.parse(data + ("payload" to
                """{"title":"Migrate the archive","body":"Wakeup loop missed 3 ticks: the runner is offline.","kind":"$kind"}""")))
            authorityFixture { authority, server, _ ->
                var deleted = false
                server.respond = { request -> when (request.path) {
                    "/api/sessions/$sid" -> response("""{"id":"$sid","status":"FAILED","lifecycleState":"OPEN","deletedAt":${if (deleted) "\"2026-11-01\"" else "null"}}""")
                    else -> response("{}", 404)
                } }
                assertEquals(kind, PushCheck.ACTIVE, authority.check(push))
                deleted = true
                assertEquals(kind, PushCheck.MISSING, authority.check(push))
            }
        }
    }

    /** A cross-project request waiting on the owner (push.service notifyCrossingRequest): it parses, opens the conversation that draws
     * its card when it names one and the project otherwise, and stands while the project's handoffs list it PENDING. Without its project
     * or its request it is not a notification. */
    @Test fun aCrossingRequestOpensItsCardOrItsProjectAndStandsWhileItIsPending() = runBlocking {
        val withSession = message("crossing-request", "sessionID" to sid, "projectID" to pid, "handoffID" to hid)
        val withoutSession = message("crossing-request", "projectID" to pid, "handoffID" to hid)
        assertTrue(withSession.payload.isOwnerDecision)
        assertFalse(withSession.payload.isReminder)
        assertTrue(ObjectId.same(withSession.payload.handoffId, hid))
        assertEquals(OrbitRoute(Destination.SESSION, sid, origin = Origin.EXTERNAL),
            withSession.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        val project = OrbitLinks.parse(withoutSession.link!!)!!
        assertEquals(Destination.PROJECT, project.destination)
        assertTrue(ObjectId.same(project.id, pid))
        for (payload in listOf("""{"title":"A","body":"B","kind":"crossing-request","handoffID":"$hid"}""",
            """{"title":"A","body":"B","kind":"crossing-request","projectID":"$pid"}""")) {
            assertNull(payload, PushMessage.parse(fixtureData() + ("payload" to payload)))
        }
        authorityFixture { authority, server, _ ->
            var state = "PENDING"
            server.respond = { r ->
                assertEquals("/api/projects/$pid/handoffs?state=PENDING", r.path)
                response(if (state == "PENDING") """[{"id":"$hid","state":"PENDING"}]""" else "[]")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(withSession))
            assertEquals(PushCheck.ACTIVE, authority.check(withoutSession))
            state = "APPROVED"
            assertEquals(PushCheck.STALE, authority.check(withSession))
            assertEquals(PushCheck.STALE, authority.check(withoutSession))
        }
    }

    /** A coordinator raising a task for the owner's confirmation (push.service notifyConfirmationRaised): it parses, opens the run's
     * session, and stands while the task's owner confirmation still waits on that session. */
    @Test fun aRaisedConfirmationOpensItsSessionAndStandsWhileTheOwnerIsStillAsked() = runBlocking {
        val push = message("confirmation-raised", "sessionID" to sid, "taskID" to tid, "recordID" to rid)
        assertTrue(push.payload.isOwnerDecision)
        assertEquals(OrbitRoute(Destination.SESSION, sid, origin = Origin.EXTERNAL),
            push.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        assertNull(PushMessage.parse(fixtureData() + ("payload" to
            """{"title":"A","body":"B","kind":"confirmation-raised","taskID":"$tid","recordID":"$rid"}""")))
        authorityFixture { authority, server, _ ->
            var waiting = true
            var deleted = false
            server.respond = { r -> when (r.path) {
                "/api/sessions/$sid" -> response("""{"id":"$sid","status":"AWAITING_INPUT","lifecycleState":"OPEN","deletedAt":${if (deleted) "\"2026-11-01\"" else "null"}}""")
                "/api/tasks/$tid/owner-confirmation" -> response("""{"taskId":"$tid","waiting":${if (waiting) """{"sessionId":"$sid"}""" else "null"},"decisions":[]}""")
                else -> response("{}", 404)
            } }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            waiting = false
            assertEquals(PushCheck.STALE, authority.check(push))
            deleted = true
            assertEquals(PushCheck.MISSING, authority.check(push))
        }
    }

    /** A decision card that became the owner's (push.service notifyDecisionCards, task 354adqnR5U6CZFIfyR5df): the shared fixture's
     * sample is what the server sends for an evidence card. It parses — a new kind is dropped here unless `kinds` and the `when` both
     * name it — rings as an owner decision, opens the conversation the card is drawn in, and stands while that conversation does.
     * Naming no conversation it is not a notification. */
    @Test fun aDecisionCardOpensTheConversationItIsDrawnInAndStandsWhileItDoes() = runBlocking {
        val sample = pushFixture()["samples"]!!.jsonArray.map { it.jsonObject }
            .single { it["name"]!!.jsonPrimitive.content == "decision-card" }
        val data = sample["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        val push = PushMessage.parse(data) ?: throw AssertionError("the server's decision-card push is dropped")
        val session = sample["source"]!!.jsonObject["sessionID"]!!.jsonPrimitive.content
        assertEquals(PushType.ALERT, push.type)
        assertEquals(PushPayload.DECISION_CARD, push.payload.kind)
        assertEquals("Archive the August receipts", push.payload.title)
        assertEquals("Does this evidence settle the task? · Revision 1", push.payload.body)
        assertEquals(2, push.payload.badge)
        assertTrue(ObjectId.same(push.payload.sessionId, session))
        assertTrue(push.payload.isOwnerDecision)
        assertEquals(OrbitRoute(Destination.SESSION, session, origin = Origin.EXTERNAL),
            push.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        assertNull("it names the conversation its card is drawn in", PushMessage.parse(data + ("payload" to
            """{"title":"Archive the August receipts","body":"Does this evidence settle the task?","kind":"decision-card","cardKind":"EVIDENCE"}""")))
        authorityFixture { authority, server, _ ->
            var deleted = false
            server.respond = { request -> when (request.path) {
                "/api/sessions/$session" -> response("""{"id":"$session","status":"AWAITING_INPUT","lifecycleState":"OPEN","deletedAt":${if (deleted) "\"2026-11-27\"" else "null"}}""")
                else -> response("{}", 404)
            } }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            deleted = true
            assertEquals(PushCheck.MISSING, authority.check(push))
        }
    }

    /** A scheduled task's alert (push.service notifySchedule): it opens the run's session when it names one, and the schedule on the
     * Scheduled page when it names none. With a session it stands while that session does; without, while its schedule exists.
     * Without its schedule it is not a notification. */
    @Test fun aScheduleAlertOpensItsRunsSessionAndStandsWhileItOrItsScheduleDoes() = runBlocking {
        val run = message("schedule", "scheduleID" to scheduleId, "scheduleKind" to "finding", "sessionID" to sid)
        val bare = message("schedule", "scheduleID" to scheduleId, "scheduleKind" to "missed")
        assertTrue(ObjectId.same(run.payload.scheduleId, scheduleId))
        assertEquals("finding", run.payload.scheduleKind)
        assertFalse(run.payload.isOwnerDecision)
        assertEquals(OrbitRoute(Destination.SESSION, sid, origin = Origin.EXTERNAL),
            run.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        val scheduled = OrbitLinks.parse(bare.link!!)!!
        assertEquals(Destination.SCHEDULED, scheduled.destination)
        assertTrue(ObjectId.same(scheduled.id, scheduleId))
        assertNull(PushMessage.parse(fixtureData() + ("payload" to """{"title":"A","body":"B","kind":"schedule","sessionID":"$sid"}""")))
        authorityFixture { authority, server, _ ->
            var exists = true
            server.respond = { r -> when {
                r.path == "/api/sessions/$sid" -> response("""{"id":"$sid","status":"SUCCEEDED","lifecycleState":"OPEN","deletedAt":null}""")
                r.path == "/api/schedules/$scheduleId" && exists -> response("""{"schedule":{"id":"$scheduleId"}}""")
                else -> response("{}", 404)
            } }
            assertEquals(PushCheck.ACTIVE, authority.check(run))
            assertEquals(PushCheck.ACTIVE, authority.check(bare))
            exists = false
            assertEquals(PushCheck.MISSING, authority.check(bare))
        }
    }

    @Test fun watchNeedsExactMatchGenerationAndConfirmationNeedsActualProblemsRecord() = runBlocking {
        authorityFixture { authority, server, _ ->
            val watch = message("watch-matched", "watchID" to wid, "generation" to 2)
            server.respond = { response("""{"id":"$wid","action":"NOTIFY_USER","generation":3,"matches":[{"generation":2}]}""") }
            assertEquals(PushCheck.ACTIVE, authority.check(watch))
            server.respond = { response("""{"id":"$wid","action":"NOTIFY_USER","generation":3,"matches":[{"generation":3}]}""") }
            assertEquals(PushCheck.STALE, authority.check(watch))
            val confirmation = message("confirmation-problems", "sessionID" to sid, "taskID" to tid, "recordID" to rid)
            var record = rid
            server.respond = { request -> if (request.path == "/api/sessions/$sid") response("""{"id":"$sid","status":"SUCCEEDED","lifecycleState":"COMPLETED"}""") else
                response("""{"decisions":[{"sessionId":"$sid","review":{"problems":{"recordId":"$record"}}}]}""") }
            assertEquals(PushCheck.ACTIVE, authority.check(confirmation))
            record = iid
            assertEquals(PushCheck.STALE, authority.check(confirmation))
        }
    }

    @Test fun runnerUsesActualListContractAndCurrentEngineAuth() = runBlocking {
        authorityFixture { authority, server, _ ->
            val push = message("engine-signed-out", "runnerID" to runnerId, "engine" to "codex")
            var engineAuth = "no"
            server.respond = { request ->
                assertEquals("/api/runners", request.path)
                response("""[{"id":"$runnerId","engines":[{"engine":"codex","auth":"$engineAuth"}]}]""")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            engineAuth = "yes"; assertEquals(PushCheck.STALE, authority.check(push))
            engineAuth = "unknown"; assertEquals(PushCheck.UNKNOWN, authority.check(push))
        }
    }

    /** The server's push on a confirmed Claude region flip (docs/claude-region-check-contract.md §10): it parses exactly as the server
     * sends it (the shared fixture's sample), opens the runner, and stands while the runner's effective verdict reads blocked. Without its
     * runner it is no notification. */
    @Test fun aClaudeRegionFlipOpensItsRunnerAndStandsWhileTheRunnerReadsBlocked() = runBlocking {
        val sample = pushFixture()["samples"]!!.jsonArray.map { it.jsonObject }
            .single { it["name"]!!.jsonPrimitive.content == "claude-region-blocked" }
        val data = sample["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        val push = PushMessage.parse(data) ?: throw AssertionError("the server's claude-region-blocked push is dropped")
        val machine = sample["source"]!!.jsonObject["runnerID"]!!.jsonPrimitive.content
        assertEquals(PushType.ALERT, push.type)
        assertEquals("claude-region-blocked", push.payload.kind)
        assertTrue(ObjectId.same(push.payload.runnerId, machine))
        assertFalse(push.payload.isReminder)
        assertEquals(Destination.RUNNER, push.link?.let { OrbitLinks.parse(it) }?.destination)
        assertNull("it names its runner", PushMessage.parse(data + ("payload" to
            """{"title":"HPC","body":"Claude Code can’t use Anthropic on HPC.","engine":"claude","kind":"claude-region-blocked"}""")))
        authorityFixture { authority, server, _ ->
            var region = """{"verdict":"blocked","country":"CN","regionCode":null,"name":"mainland China","viaProxy":false,"checkedAt":"2026-11-01T10:20:00.000Z"}"""
            var listed = true
            server.respond = { request ->
                assertEquals("/api/runners", request.path)
                response(if (listed) """[{"id":"$machine","engines":[{"engine":"claude","auth":"yes"}],"region":$region}]""" else "[]")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            region = region.replace("\"blocked\"", "\"allowed\"")
            assertEquals(PushCheck.STALE, authority.check(push))
            region = "null"
            assertEquals(PushCheck.UNKNOWN, authority.check(push))
            listed = false
            assertEquals(PushCheck.MISSING, authority.check(push))
        }
    }

    /** Somebody asks to join a team: an agent's message, as every version of the app knows that kind, which names their request. */
    @Test fun aJoinPushOpensItsRequest() {
        val push = message("agent-message", "joinRequestID" to runnerId, "accountID" to runnerId, "url" to "https://orbit.example/a/acme/account/waiting")
        assertEquals("orbit://join-request/$runnerId", push.link)
        assertEquals(runnerId, OrbitLinks.joinRequest(push.link!!))
        assertNull(OrbitLinks.ownerRequest(push.link!!))
        assertNull(OrbitLinks.joinRequest("orbit://join-request/$runnerId/more"))
    }

    /** The server's one push per drain with the owner's work waiting (docs/runner-update-drain-design.md D3): it parses exactly as the
     * server sends it (the shared fixture's sample), names no engine, opens the runner, and stands while GET /runners lists the runner's
     * drainWaiting. Without its runner it is no notification. */
    /** docs/account-health-owner-surface-contract.md §1: it opens its machine, names the row Check again takes, and stands only while
     * GET /account-health lists that row. A key's push names no machine and no link. */
    @Test fun anAccountNeedsActionPushOpensItsMachineAndStandsWhileTheBlockDoes() = runBlocking {
        val push = message("account-needs-action", "runnerID" to runnerId, "accountHealthID" to "h1")
        assertEquals(PushType.ALERT, push.type)
        assertEquals("h1", push.payload.accountHealthId)
        assertEquals(Destination.RUNNER, OrbitLinks.parse(push.link!!)!!.destination)
        // A key or pool login has no machine: the Providers screen, where its row is.
        val providers = message("account-needs-action", "accountHealthID" to "h2", "subjectKey" to "provider:k1").link
        assertEquals("orbit://settings/providers", providers)
        assertEquals(OrbitRoute(Destination.SETTINGS, "providers"), OrbitLinks.parse(providers!!)!!.copy(origin = OrbitRoute(Destination.SETTINGS).origin))
        assertNull("it names its health row", runCatching { message("account-needs-action", "runnerID" to runnerId) }.getOrNull())
        authorityFixture { authority, server, _ ->
            var blocks = """[{"id":"h1"}]"""
            server.respond = { request ->
                assertEquals("/api/account-health", request.path)
                response("""{"blocks":$blocks}""")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            blocks = "[]"
            assertEquals("cleared by Check again", PushCheck.STALE, authority.check(push))
        }
    }

    /** The server's pushes for a runner gone offline without signing off, and for it back (ReaperService.alertRunnerPresence): each parses
     * exactly as the server sends it (the shared fixture's samples), opens the runner, shares one notification key so "back online" takes
     * the place of "offline", and stands while GET /runners reads the runner offline or online respectively. Without its runner it is no
     * notification. */
    @Test fun aRunnerPresencePushOpensItsRunnerAndStandsWhileThePresenceItSaysDoes() = runBlocking {
        val samples = pushFixture()["samples"]!!.jsonArray.map { it.jsonObject }
        val pushes = listOf("runner-offline", "runner-online").map { kind ->
            val sample = samples.single { it["name"]!!.jsonPrimitive.content == kind }
            val data = sample["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
            val push = PushMessage.parse(data) ?: throw AssertionError("the server's $kind push is dropped")
            assertEquals(PushType.ALERT, push.type)
            assertEquals(kind, push.payload.kind)
            assertTrue(ObjectId.same(push.payload.runnerId, sample["source"]!!.jsonObject["runnerID"]!!.jsonPrimitive.content))
            assertEquals(Destination.RUNNER, push.link?.let { OrbitLinks.parse(it) }?.destination)
            assertNull("it names its runner", PushMessage.parse(data + ("payload" to
                """{"title":"studio-mac","body":"studio-mac is back online.","kind":"$kind"}""")))
            push
        }
        val (offline, online) = pushes
        assertEquals(offline.notificationKey, online.notificationKey)
        val machine = offline.payload.runnerId!!
        authorityFixture { authority, server, _ ->
            var state = "false"
            var listed = true
            server.respond = { request ->
                assertEquals("/api/runners", request.path)
                response(if (listed) """[{"id":"$machine","online":$state}]""" else "[]")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(offline))
            assertEquals(PushCheck.STALE, authority.check(online))
            state = "true"
            assertEquals(PushCheck.STALE, authority.check(offline))
            assertEquals(PushCheck.ACTIVE, authority.check(online))
            state = "null"
            assertEquals(PushCheck.UNKNOWN, authority.check(offline))
            listed = false
            assertEquals(PushCheck.MISSING, authority.check(online))
        }
    }

    @Test fun aRunnerUpdatingPushOpensItsRunnerAndStandsWhileWorkWaits() = runBlocking {
        val sample = pushFixture()["samples"]!!.jsonArray.map { it.jsonObject }
            .single { it["name"]!!.jsonPrimitive.content == "runner-updating" }
        val data = sample["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        val push = PushMessage.parse(data) ?: throw AssertionError("the server's runner-updating push is dropped")
        val machine = sample["source"]!!.jsonObject["runnerID"]!!.jsonPrimitive.content
        assertEquals(PushType.ALERT, push.type)
        assertEquals("runner-updating", push.payload.kind)
        assertEquals("studio-mac is updating to 0.1.254 — 1 session and 1 message are waiting for 2 turns to finish.", push.payload.body)
        assertTrue(ObjectId.same(push.payload.runnerId, machine))
        assertNull(push.payload.engine)
        assertFalse(push.payload.isReminder)
        assertEquals(Destination.RUNNER, push.link?.let { OrbitLinks.parse(it) }?.destination)
        assertNull("it names its runner", PushMessage.parse(data + ("payload" to
            """{"title":"studio-mac","body":"studio-mac is updating.","kind":"runner-updating"}""")))
        authorityFixture { authority, server, _ ->
            var waiting = """{"sessions":1,"messages":1}"""
            var listed = true
            server.respond = { request ->
                assertEquals("/api/runners", request.path)
                response(if (listed) """[{"id":"$machine","drainWaiting":$waiting}]""" else "[]")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            waiting = "null"
            assertEquals(PushCheck.STALE, authority.check(push))
            listed = false
            assertEquals(PushCheck.MISSING, authority.check(push))
        }
    }

    /** The orphan sweep's push to an owner whose project has no coordinator to tell (docs/evidence-always-has-an-addressee-design.md
     * §4): it parses exactly as the server sends it (the shared fixture's sample), opens the quiet run's session (else its task, else its
     * project), and stands
     * while the project is open. Without its project it is no notification. */
    @Test fun anOrphanReportOpensItsSessionAndStandsWhileTheProjectIsOpen() = runBlocking {
        val sample = pushFixture()["samples"]!!.jsonArray.map { it.jsonObject }
            .single { it["name"]!!.jsonPrimitive.content == "project-orphan" }
        val data = sample["data"]!!.jsonObject.mapValues { it.value.jsonPrimitive.content }
        val push = PushMessage.parse(data) ?: throw AssertionError("the server's project-orphan push is dropped")
        val project = sample["source"]!!.jsonObject["projectID"]!!.jsonPrimitive.content
        assertEquals(PushType.ALERT, push.type)
        assertEquals("project-orphan", push.payload.kind)
        assertTrue(ObjectId.same(push.payload.projectId, project))
        assertFalse(push.payload.isReminder)
        // It opens the quiet run's session, else its task; a push from an older server naming neither opens the project.
        val session = sample["source"]!!.jsonObject["sessionID"]!!.jsonPrimitive.content
        val task = sample["source"]!!.jsonObject["taskID"]!!.jsonPrimitive.content
        assertEquals("orbit-session:${ObjectId.canonical(session)}", push.link)
        assertEquals("orbit-task:${ObjectId.canonical(task)}", push.copy(payload = push.payload.copy(sessionId = null)).link)
        val older = push.copy(payload = push.payload.copy(sessionId = null, taskId = null))
        assertEquals("orbit://project/$project", older.link)
        assertEquals(OrbitRoute(Destination.PROJECT_SESSIONS, project, origin = Origin.EXTERNAL),
            older.link?.let { OrbitLinks.parse(it, origin = Origin.EXTERNAL) })
        assertNull("it names its project", PushMessage.parse(data + ("payload" to
            """{"title":"Session translation: nobody has this","body":"Nobody can move it now.","kind":"project-orphan"}""")))
        authorityFixture { authority, server, _ ->
            var status = "OPEN"
            server.respond = { request ->
                assertEquals("/api/projects/$project", request.path)
                response("""{"id":"$project","status":"$status"}""")
            }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            status = "DONE"
            assertEquals(PushCheck.STALE, authority.check(push))
            server.respond = { response("{}", 404) }
            assertEquals(PushCheck.MISSING, authority.check(push))
        }
    }

    @Test fun headlessMessageHasNoInventedRouteAndChecksCurrentAccountPreference() = runBlocking {
        authorityFixture { authority, server, _ ->
            val push = message("agent-message")
            var enabled = true
            server.respond = { request ->
                assertEquals("/api/users/me", request.path)
                response("""{"id":"fixture-user","preferences":{"notifyAgentMessage":$enabled}}""")
            }
            assertNull(push.link)
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            enabled = false
            assertEquals(PushCheck.STALE, authority.check(push))
            server.respond = { response("{}") }
            assertEquals(PushCheck.UNKNOWN, authority.check(push))
        }
    }

    @Test fun offlineDoesNotBecomeResolvedAndRetiredAccountPropagatesCancellation() = runBlocking {
        authorityFixture { authority, server, auth ->
            val push = message("approval", "sessionID" to sid)
            server.server.shutdown()
            assertEquals(PushCheck.UNKNOWN, authority.check(push))
            auth.logout()
            try { authority.check(push); fail("Retired account must not finish a check") } catch (_: SessionChanged) { }
        }
    }

    /** Fault 1 (authority): a session that became hidden answers 404/403 on GET /sessions/:id, while GET /account/approvals
     *  still lists the approval waiting on this member. */
    @Test fun hiddenSessionApprovalStaysActiveWhileWaitingInAccountApprovals() = runBlocking {
        authorityFixture { authority, server, _ ->
            val push = message("approval", "sessionID" to sid)
            var waiting = """[{"id":"$iid","sessionId":"$sid","sessionTitle":null,"status":"PENDING"}]"""
            var sessionStatus = 404
            server.respond = { request ->
                when (request.path) {
                    "/api/sessions/$sid" -> response("{}", sessionStatus)
                    "/api/account/approvals" -> response(waiting)
                    else -> response("{}", 404)
                }
            }
            assertEquals("404 session with waiting approval stays active", PushCheck.ACTIVE, authority.check(push))
            sessionStatus = 403
            assertEquals("403 session with waiting approval stays active", PushCheck.ACTIVE, authority.check(push))
            waiting = "[]"
            assertEquals("answered approval restores 403 denial", PushCheck.FORBIDDEN, authority.check(push))
            sessionStatus = 404
            assertEquals("answered approval restores 404 missing", PushCheck.MISSING, authority.check(push))
            server.respond = { request ->
                when (request.path) {
                    "/api/sessions/$sid" -> response("{}", 404)
                    "/api/account/approvals" -> response("{}", 503)
                    else -> response("{}", 404)
                }
            }
            assertEquals("transient error on account/approvals stays unknown", PushCheck.UNKNOWN, authority.check(push))
            // Visible session whose pending approval is no longer this member's to decide (decider.you == false).
            server.respond = { request ->
                when (request.path) {
                    "/api/sessions/$sid" -> response("""{"id":"$sid","status":"RUNNING","lifecycleState":"OPEN"}""")
                    "/api/sessions/$sid/approvals?status=PENDING" -> response("""[{"id":"$iid","status":"PENDING","decider":{"you":false}}]""")
                    else -> response("{}", 404)
                }
            }
            assertEquals("approval no longer decided by this member is stale", PushCheck.STALE, authority.check(push))
        }
    }

    /** Fault 2 (parser & authority): a team alert for an already-hidden session carries approvalID and no sessionID. */
    @Test fun alreadyHiddenSessionApprovalParsesChecksAccountApprovalsAndRoutesToWaiting() = runBlocking {
        val data = fixtureData() + ("notificationKey" to "approval-$iid") + ("payload" to buildJsonObject {
            put("title", "Mina asks · Lab")
            put("body", "Needs your reply · Bash")
            put("kind", "approval")
            put("approvalID", iid)
            put("accountID", pid)
            put("accountName", "Lab")
            put("badge", 1)
        }.toString())
        val push = PushMessage.parse(data)
        assertNotNull("hidden-session approval with approvalID and no sessionID must parse", push)
        push!!
        assertEquals(PushType.ALERT, push.type)
        assertNull(push.payload.sessionId)
        assertTrue(push.payload.isReminder)
        assertEquals("orbit://account/waiting", push.link)
        // An approval alert with neither sessionID nor approvalID is still rejected.
        assertNull(PushMessage.parse(fixtureData() + ("payload" to """{"title":"A","body":"B","kind":"approval"}""")))
        authorityFixture { authority, server, _ ->
            var waiting = """[{"id":"$iid","sessionId":"$sid","sessionTitle":null,"status":"PENDING"}]"""
            server.respond = { request ->
                assertEquals("/api/account/approvals", request.path)
                response(waiting)
            }
            assertEquals(PushCheck.ACTIVE, authority.check(push))
            waiting = "[]"
            assertEquals(PushCheck.STALE, authority.check(push))
            server.respond = { response("{}", 503) }
            assertEquals(PushCheck.UNKNOWN, authority.check(push))
        }
    }
}

private val sid = "019a0000-0000-7000-8000-000000000002"
private val pid = "019a0000-0000-7000-8000-000000000003"
private val iid = "019a0000-0000-7000-8000-000000000004"
private val tid = "019a0000-0000-7000-8000-000000000005"
private val rid = "019a0000-0000-7000-8000-000000000006"
private val wid = "019a0000-0000-7000-8000-000000000007"
private val runnerId = "019a0000-0000-7000-8000-000000000008"
private val hid = "019a0000-0000-7000-8000-00000000000c"
private val scheduleId = "019a0000-0000-7000-8000-00000000000d"

private fun pushFixture(): JsonObject {
    val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/shared/src/android-push.fixture.json").isFile }
    return Json.parseToJsonElement(File(root, "src/shared/src/android-push.fixture.json").readText()).jsonObject
}
private fun fixtureData(): Map<String, String> = pushFixture()["samples"]!!.jsonArray[0].jsonObject["data"]!!.jsonObject
    .mapValues { it.value.jsonPrimitive.content }
private fun message(kind: String, vararg fields: Pair<String, Any>): PushMessage = PushMessage.parse(fixtureData() + ("payload" to
    buildJsonObject {
        put("title", "Fixture"); put("body", "Read current state"); put("kind", kind)
        fields.forEach { (key, value) -> if (value is Int) put(key, value) else put(key, value.toString()) }
    }.toString()))!!

private fun response(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setBody(body)
private class AuthorityServer(val server: MockWebServer) {
    var respond: (RecordedRequest) -> MockResponse = { response("{}", 404) }
}
private suspend fun authorityFixture(block: suspend (PushAuthority, AuthorityServer, AuthSession) -> Unit) {
    MockWebServer().use { server ->
        val fixture = AuthorityServer(server)
        val access = listOf("authority", "access").joinToString("-")
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.path) {
                "/api/auth/login" -> response(buildJsonObject {
                    put("accessToken", access); put("refreshToken", listOf("authority", "refresh").joinToString("-"))
                    putJsonObject("user") { put("id", "fixture-user"); put("name", "Fixture"); put("email", "fixture@example.test") }
                }.toString())
                "/api/auth/logout" -> response("{}")
                else -> { assertEquals("Bearer $access", request.getHeader("Authorization")); fixture.respond(request) }
            }
        }
        server.start()
        val auth = AuthSession(OkHttpTransport(), object : CredentialStore {
            private var stored: StoredSession? = null
            override suspend fun load() = stored
            override suspend fun save(session: StoredSession) { stored = session }
            override suspend fun clear() { stored = null }
        }, object : InstanceStore { override suspend fun load(): String? = null; override suspend fun save(server: String) {} },
            object : SessionDataStore {
                override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
                override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
                override suspend fun clearAll() {}
            }, "test", allowLoopbackHttp = true)
        val handle = auth.login(ServerAddress.parse(server.url("/").toString(), true), "fixture@example.test", "test-password")
        try { block(PushAuthority(auth, handle), fixture, auth) } finally { auth.logout() }
    }
}
