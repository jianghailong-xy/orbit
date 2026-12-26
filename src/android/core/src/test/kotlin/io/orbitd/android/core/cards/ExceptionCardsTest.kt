package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.time.Instant

/**
 * The owner's exception card (A08-17; OrbitKit `ExceptionCards`, `ExceptionCardsTests`): which items become one, what the card opens
 * with, the doors in their weights with the line each wears, the Review gate, the facts, and the owner's own ending. The routes are
 * held to the server's door table (`open-item-doors.ts`) and the words to OrbitKit's source; a missing counterpart is a failure,
 * never a skip.
 */
class ExceptionCardsTest {
    private val now = Instant.parse("2026-09-21T12:00:00Z")

    private fun row(kind: String = "LANDING_LEASE_EXPIRED", assignee: String = "OWNER", reason: String = "ESCALATED",
        taskId: String? = "01a03f58-40bd-76ac-85c1-d9c6b29f8ca9", sessionId: String? = "489fc485-949c-533a-9b56-7712a68762ef",
        promotionId: String? = null, actions: List<String> = listOf("ABANDON", "OPEN_LANDING"),
        requiredAction: String? = null, primaryAction: String? = null, handledBy: List<String>? = null,
        waitingSince: String = "2026-09-19T19:01:41.497Z", escalatedAt: String? = "2026-09-19T21:02:23.903Z",
        detailLine: String = "no report since 11:30", delivery: String? = null, facts: JsonElement = JsonNull,
        fuseEpisodeId: String? = null, title: String = "A landing stopped reporting",
        landingSessionId: String? = null, integrationJobId: String? = null, lease: JsonElement = JsonNull,
        handledByStates: List<String>? = null) = buildJsonObject {
        put("itemId", "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4"); put("kind", kind); put("title", title); put("detailLine", detailLine)
        put("assignee", assignee); put("assigneeReason", reason); put("waitingSince", waitingSince); put("escalatedAt", escalatedAt)
        put("taskId", taskId); put("sessionId", sessionId); put("promotionId", promotionId); put("fuseEpisodeId", fuseEpisodeId)
        put("landingSessionId", landingSessionId); put("integrationJobId", integrationJobId)
        putJsonObject("delivery") { put("state", if (delivery == null) "NOT_REQUIRED" else "DELIVERED"); put("sessionId", delivery); put("at", JsonNull) }
        putJsonArray("actions") { actions.forEach { add(it) } }
        requiredAction?.let { put("requiredAction", it) }
        primaryAction?.let { put("primaryAction", it) }
        handledBy?.let { titles -> putJsonArray("handledBy") { titles.forEachIndexed { i, t -> addJsonObject { put("taskId", "t$i"); put("title", t); put("state", handledByStates?.get(i) ?: "OPEN") } } } }
        put("question", JsonNull); put("facts", facts); put("lease", lease)
    }

    /** The coordinator conversation's cards for these items, as the catalogue grants them. */
    private fun cards(vararg rows: JsonObject): List<InteractionCard> = CardCatalog.project("s1", "p1", mapOf(
        "project" to buildJsonObject { put("id", "p1") },
        "openItems" to buildJsonObject { putJsonArray("needsYou") { rows.forEach { add(it) } }; putJsonArray("withCoordinator") {} }))

    @Test fun onlyOwnerExceptionsBecomeConversationCards() {
        val owner = row()
        val coordinator = JsonObject(row(assignee = "COORDINATOR", reason = "DEFAULT", escalatedAt = null) +
            ("itemId" to JsonPrimitive("coordinator")))
        val settled = JsonObject(coordinator + mapOf(
            "itemId" to JsonPrimitive("coordinator-settled"),
            "outcome" to buildJsonObject { put("state", "RESOLVED"); put("resolution", "HANDLED") },
        ))
        val items = buildJsonObject {
            put("needsYou", JsonArray(listOf(owner)))
            put("withCoordinator", JsonArray(listOf(coordinator)))
            put("settled", JsonArray(listOf(settled)))
        }
        val cards = CardCatalog.project("s1", "p1", mapOf(
            "project" to buildJsonObject { put("id", "p1") },
            "openItems" to items,
        ))
        assertEquals(listOf("item:${owner.text("itemId")}"), cards.map { it.key })
    }

    /** The coordinator handles these six kinds and the owner never does: a row an older server still hands the owner, whatever it lists,
     * is no card of theirs — neither "Ask the coordinator again" nor "Mark as handled" — and reads without failing. */
    @Test fun anExceptionRowOffersNeitherAskingAgainNorMarkingHandled() {
        assertEquals(6, ExceptionCards.coordinatorKinds.size)
        val removed = listOf("ASK_COORDINATOR_AGAIN", "RETRY", "CANCEL_TASK", "OBSERVE")
        for (kind in ExceptionCards.coordinatorKinds) for (assignee in listOf("OWNER", "COORDINATOR")) {
            val older = JsonObject(row(kind = kind, assignee = assignee, reason = "HANDED_OVER", actions = removed) +
                mapOf("handoverNote" to JsonPrimitive("Your call"), "coordinatorUnreachable" to JsonPrimitive(true)))
            assertEquals("$kind $assignee", emptyList<InteractionCard>(), cards(older))
            assertFalse("$kind $assignee", ExceptionCards.markable(older))
            assertEquals("$kind $assignee", emptyList<String>(), ExceptionCards.drawn(older))
        }
    }

    private fun body(request: ApiRequest) = Wire.json.parseToJsonElement(request.body!!.decodeToString()).jsonObject

    private fun root() = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .firstOrNull { File(it, "src/apiserver/src/projects/open-item-doors.ts").isFile }
        ?: error("src/apiserver/src/projects/open-item-doors.ts was not found above the test's working directory")

    /** A refusal says which door refused, in the browser's headline, ahead of the server's reason. */
    @Test fun aRefusalIsSaidUnderItsDoorsHeadline() {
        assertEquals(ExceptionCards.notMarkedHandled, ExceptionCards.refusalHeadline(CardVerb.MARK_HANDLED))
        assertEquals(ExceptionCards.notResumed, ExceptionCards.refusalHeadline(CardVerb.RESUME))
        assertNull(ExceptionCards.refusalHeadline(CardVerb.CONFIRM_MERGE))
    }

    // MARK: the two landing doors (§2.9 LS6, §4.6 X-E5)

    private fun lease(jobKind: String = "LAND_TASK", protocol: String? = "v2", pushed: Boolean = false, generation: Int = 2,
        runner: String? = "workstation-gpu", phase: String = "REBASE", claim: Int = 1, round: Int = 1, checks: Int = 3,
        reportedAt: String = "2026-09-21T11:30:00Z", expiredAt: String? = "2026-09-21T11:40:00Z") = buildJsonObject {
        put("jobKind", jobKind); protocol?.let { put("progressProtocol", it) }; put("pushReported", pushed); put("generation", generation)
        runner?.let { put("runner", it) }; put("phase", phase); put("claimGeneration", claim); put("round", round); put("checkCount", checks)
        put("lastReportAt", reportedAt); expiredAt?.let { put("leaseExpiredAt", it) }
    }

    private fun xe5(actions: List<String> = listOf("ABANDON", "OPEN_LANDING"), primaryAction: String? = "ABANDON",
        lease: JsonElement = lease(), landingSessionId: String? = "L1", integrationJobId: String? = "j-1",
        waitingSince: String = "2026-09-19T19:01:41.497Z", escalatedAt: String? = "2026-09-19T21:02:23.903Z",
        facts: JsonElement = JsonNull) =
        row(kind = "LANDING_LEASE_EXPIRED", reason = "ESCALATED", actions = actions, primaryAction = primaryAction, taskId = "t1",
            sessionId = null, landingSessionId = landingSessionId, integrationJobId = integrationJobId, lease = lease,
            waitingSince = waitingSince, escalatedAt = escalatedAt, facts = facts)

    /** OPEN_LANDING opens the session the row names and sends nothing; ABANDON is the one job's, through the landing page's own door.
     * Both are drawn only where the row carries the address they need, and an action this build cannot name is still no door. */
    @Test fun theLandingDoorsAreDrawnOnlyWhereTheRowCarriesTheirAddresses() {
        val full = xe5()
        assertEquals(listOf("ABANDON", "OPEN_LANDING"), ExceptionCards.drawn(full))
        assertNull("Open landing only looks: it sends nothing", ExceptionCards.verb("OPEN_LANDING"))
        assertEquals(CardVerb.ABANDON, ExceptionCards.verb("ABANDON"))
        val card = cards(full).single()
        assertTrue(CardVerb.ABANDON in card.actions)
        val abandon = CardRequests.build(card, CardVerb.ABANDON)
        assertEquals(listOf("projects", "p1", "integration", "jobs", "j-1", "abandon"), abandon.path)
        assertEquals(HttpMethod.POST, abandon.method)
        assertEquals(ExceptionCards.notAbandoned, ExceptionCards.refusalHeadline(CardVerb.ABANDON))
        // A row an older build opened names no landing and no job: neither door is drawn, and neither is a press.
        val older = xe5(actions = listOf("ABANDON", "OPEN_LANDING"), landingSessionId = null, integrationJobId = null, lease = JsonNull)
        assertEquals(emptyList<String>(), ExceptionCards.drawn(older))
        assertEquals(listOf(CardVerb.MARK_HANDLED), cards(older).single().actions)
        // An action this build cannot name is never a door, beside the two it can.
        assertEquals(listOf("ABANDON", "OPEN_LANDING"), ExceptionCards.drawn(xe5(actions = listOf("SOMETHING_NEW", "ABANDON", "OPEN_LANDING"))))
    }

    /** X-E5 leads with the server's ABANDON as its solid primary, whatever order it was listed in, and every door's line follows J12. */
    @Test fun theXe5CardLeadsWithAbandonAndItsConsequenceFollowsJ12() {
        val mine = ExceptionCards.presses(xe5(primaryAction = null))
        assertEquals(listOf("ABANDON" to ExceptionCards.PressTier.PRIMARY, "OPEN_LANDING" to ExceptionCards.PressTier.SECONDARY),
            mine.map { it.action to it.tier })
        assertEquals(ExceptionCards.abandon to "Ends this attempt. Nothing was pushed, and nothing is queued again.",
            mine[0].label to mine[0].consequence)
        assertEquals(ExceptionCards.openLanding to "Open the landing: every attempt, step by step.", mine[1].label to mine[1].consequence)
        // J12: a check never pushes; a v2 claim that recorded none proves nothing was pushed; anything else may have been.
        assertEquals("Ends this attempt. Nothing was pushed, and nothing is queued again.",
            ExceptionCards.actionConsequence(xe5(lease = lease(jobKind = "CHECK_PROMOTION")), "ABANDON"))
        assertEquals("Ends this attempt. Nothing was pushed, and nothing is queued again.",
            ExceptionCards.actionConsequence(xe5(lease = lease(jobKind = "LAND_TASK", protocol = "v2", pushed = false)), "ABANDON"))
        listOf(lease(jobKind = "LAND_TASK", protocol = "v2", pushed = true), lease(jobKind = "LAND_TASK", protocol = null),
            lease(jobKind = "LAND_PROMOTION", protocol = null), JsonNull).forEach { facts ->
            assertEquals("J12: ${facts}", ExceptionCards.abandonMayHavePushed, ExceptionCards.actionConsequence(xe5(lease = facts), "ABANDON"))
        }
    }

    /** X-E5's heading is the fact it is about — how long the claim has been silent — never "no one acted on this for 1s", and its footer
     * says the wait alone because there is no window the coordinator had it through. */
    @Test fun theXe5HeadingAndFooterSayHowLongTheRunnerHasBeenSilent() {
        val item = xe5(lease = lease(expiredAt = null), waitingSince = "2026-09-21T11:57:00Z", escalatedAt = "2026-09-21T11:57:00Z")
        assertEquals("Now yours — no report from the runner for 27m", ExceptionCards.headingLine(item))
        assertEquals(27, ExceptionCards.leaseSilentMinutes(item))
        assertEquals("Owner: you · waiting 3m", ExceptionCards.ownerLine(item, now))
        assertEquals("a row from before the facts names no minutes", "Now yours — no report from the runner",
            ExceptionCards.heading(xe5(lease = JsonNull)))
        // The lease block: which landing, on which runner and since when, and where it stopped — in board v4 06 c's three rows.
        val facts = ExceptionCards.facts(xe5(facts = Wire.json.parseToJsonElement("""{"task":{"title":"Land · Wire the page"}}"""))) as ExceptionCards.Facts.Rows
        assertEquals(listOf("Landing", "Runner", "Step"), facts.rows.map { it.label })
        assertEquals("Land · Wire the page · generation 2", facts.rows[0].value)
        assertTrue("Runner " + facts.rows[1].value, facts.rows[1].value.startsWith("workstation-gpu · last report "))
        assertEquals("rebasing · claim 1 · round 1 of 3", facts.rows[2].value)
        // An item an older build opened carries no lease and keeps the sentence it always did.
        assertEquals(ExceptionCards.Facts.DetailLine("no report since 11:30"),
            ExceptionCards.facts(row(kind = "LANDING_LEASE_EXPIRED", lease = JsonNull)))
        assertTrue("the owner may close X-E5 by hand", ExceptionCards.markable(xe5()))
    }

    /** The Step row's M is the job kind's most rounds per claim (§7.2 V6), never `checkCount`: a landing is "of 3" with two checks or
     * one, the two merge kinds have one round and name none, and so does a kind this build does not know. */
    @Test fun theXe5StepRowTakesTheRoundsMFromTheJobKind() {
        fun step(lease: JsonObject) = (ExceptionCards.facts(xe5(lease = lease)) as ExceptionCards.Facts.Rows).rows
            .first { it.label == ExceptionCards.stepFactLabel }.value
        assertEquals("rebasing · claim 1 · round 2 of 3", step(lease(round = 2, checks = 2)))
        assertEquals("rebasing · claim 1 · round 1 of 3", step(lease(checks = 1)))
        assertEquals("checking · claim 1 · round 1", step(lease(jobKind = "CHECK_PROMOTION", phase = "CHECK")))
        assertEquals("pushing · claim 1 · round 1", step(lease(jobKind = "LAND_PROMOTION", phase = "PUSH", checks = 1)))
        assertEquals("rebasing · claim 1 · round 1", step(lease(jobKind = "SOMETHING_NEW")))
    }

    // MARK: what the card opens with

    @Test fun theCardOpensWithWhatHasToHappenNextAndWhoIsOnIt() {
        val said = row(requiredAction = "The runner stopped reporting; abandon this landing, or wait for the runner to come back.")
        assertEquals("The runner stopped reporting; abandon this landing, or wait for the runner to come back.",
            ExceptionCards.requiredAction(said))
        assertEquals("an older server's row opens with the fact that opened it", "no report since 11:30", ExceptionCards.requiredAction(row()))
        assertEquals(ExceptionCards.requiredActionFallback, ExceptionCards.requiredAction(row(detailLine = "")))
        assertNull(ExceptionCards.handledByLine(row()))
        assertNull(ExceptionCards.handledByLine(row(handledBy = emptyList())))
        assertEquals("The coordinator is fixing this in Fix the branch. · The coordinator is fixing this in Re-check later.",
            ExceptionCards.handledByLine(row(handledBy = listOf("Fix the branch", "Re-check later"))))
    }

    /** Board card-ui-polish ① (OrbitKit `testALiveRepairIsOneLinkedLineAndQuietDoors`, web `liveRepairs`): any `handledBy` entry not DONE
     * or CANCELLED — the server's own `hasLiveFix` — is a live repair, and turns the card into one linked line and quiet doors with no
     * line under them. Once every repair has ended the card is the plain one again. The words are the browser's and OrbitKit's. */
    @Test fun aLiveRepairIsOneLinkedLineAndQuietDoors() {
        val live = row(landingSessionId = "L1", integrationJobId = "j-1", handledBy = listOf("Fix the branch", "Re-check later"),
            handledByStates = listOf("IN_PROGRESS", "OPEN"))
        assertEquals(listOf("Fix the branch", "Re-check later"), ExceptionCards.liveRepairs(live).map { it.text("title") })
        assertTrue(ExceptionCards.fixing(live))
        val ended = row(handledBy = listOf("Fix the branch", "Re-check later"), handledByStates = listOf("DONE", "CANCELLED"))
        assertTrue(ExceptionCards.liveRepairs(ended).isEmpty())
        assertFalse(ExceptionCards.fixing(ended))
        assertFalse(ExceptionCards.fixing(row()))
        val quiet = ExceptionCards.presses(live, quiet = true)
        assertTrue(quiet.isNotEmpty())
        assertTrue("a repair in flight asks nothing of the reader", quiet.all { it.tier == ExceptionCards.PressTier.LINK && it.consequence.isEmpty() })
        assertTrue(ExceptionCards.presses(live).any { it.tier != ExceptionCards.PressTier.LINK && it.consequence.isNotEmpty() })
        val web = File(root(), "src/web/src/components/ProjectProgressStatus.tsx").readText()
        assertTrue(webDeclares(web, "FIXING_TAG", ExceptionCards.fixingTag))
        assertTrue(webDeclares(web, "BEING_FIXED_IN", ExceptionCards.beingFixedIn))
        assertTrue(webDeclares(web, "FIXING_NOTHING_FOR_YOU", ExceptionCards.fixingNothingForYou))
        assertTrue(web.contains("row.handledBy ?? []).filter((task) => task.state !== 'DONE' && task.state !== 'CANCELLED')"))
        val swift = File(root(), "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift").readText()
        listOf("fixingTag" to Projects.projectTagFixing, "beingFixedIn" to Projects.projectBeingFixedIn,
            "fixingNothingForYou" to Projects.projectFixingNothing).forEach { (name, key) ->
            assertTrue("OwnerItemCards.swift no longer keeps $name", swift.contains("public static let $name = en.$name")
                || swift.contains("public static let $name = \"${catalog.getValue(key)}\""))
            assertTrue("OwnerItemCards.swift no longer names $key", swiftNames(swift, key, catalog.getValue(key)))
        }
        assertEquals(zhCatalog[Projects.projectTagFixing], zhWords.fixingTag)
        assertEquals(zhCatalog[Projects.projectBeingFixedIn], zhWords.beingFixedIn)
        assertTrue(swift.contains("\$0.state != \"DONE\" && \$0.state != \"CANCELLED\""))
    }

    /** The Into row names the branch a person knows, never the ref the server stores it under (OrbitKit `testTheIntoRowNamesTheBranchNotItsRef`). */
    @Test fun theIntoRowNamesTheBranchNotItsRef() {
        val facts = ExceptionCards.facts(row(facts = Wire.json.parseToJsonElement(
            """{"targetRef":"refs/heads/main","targetSha":"928ed7e0000","nothingLanded":true}"""))) as ExceptionCards.Facts.Rows
        assertEquals("main at 928ed7e · nothing landed", facts.rows.single { it.label == ExceptionCards.intoLabel }.value)
    }

    @Test fun theHeadingAndTheFooterSayWhatTheItemIsAndForHowLong() {
        assertEquals("A landing stopped reporting", ExceptionCards.subject(row()))
        val pause = row(kind = "FUSE_PAUSED", reason = "DEFAULT", escalatedAt = null, title = "Coordinator paused — 3 self-started runs today")
        assertEquals("the heading slot never opens blank", pause.text("title"), ExceptionCards.headingLine(pause))
        assertNull(ExceptionCards.subject(pause))
        assertEquals("Owner: you · waiting 1d 16h", ExceptionCards.ownerLine(row(), now))
        assertEquals("Owner: you · waiting 15m", ExceptionCards.ownerLine(row(waitingSince = "2026-09-21T11:45:00Z"), now))
    }

    // MARK: the doors, their weights and their lines

    @Test fun theThreeWeightsFollowTheServer() {
        val primary = ExceptionCards.PressTier.PRIMARY; val secondary = ExceptionCards.PressTier.SECONDARY; val link = ExceptionCards.PressTier.LINK
        val listed = listOf("ACCEPT", "OPEN_TASK_SESSION", "OPEN_COORDINATOR")
        fun landed(primaryAction: String?) = row(kind = "LANDED_WITHOUT_CONFIRMATION", reason = "DEFAULT", delivery = "489fc485", actions = listed, primaryAction = primaryAction)
        // The server's primaryAction leads whenever the row lists it; one it does not list is no door, and the way onto the work leads.
        assertEquals(listOf("ACCEPT" to primary, "OPEN_TASK_SESSION" to secondary, "OPEN_COORDINATOR" to link),
            ExceptionCards.presses(landed("ACCEPT")).map { it.action to it.tier })
        assertEquals(listOf("OPEN_TASK_SESSION" to primary, "ACCEPT" to link, "OPEN_COORDINATOR" to link),
            ExceptionCards.presses(landed("RESUME")).map { it.action to it.tier })
        // A door the row carries no address for is not drawn, and an action this build cannot name is not a door.
        assertEquals(listOf("ACCEPT"), ExceptionCards.drawn(row(kind = "LANDED_WITHOUT_CONFIRMATION", taskId = null, sessionId = null, actions = listed)))
        assertEquals(listOf("ACCEPT"), ExceptionCards.drawn(row(actions = listOf("SOMETHING_NEW", "ACCEPT"))))
    }

    @Test fun everyDoorWearsItsLabelAndTheLineSayingWhatPressingItDoes() {
        val doors = ExceptionCards.presses(row(kind = "LANDED_WITHOUT_CONFIRMATION", reason = "DEFAULT", delivery = "s", primaryAction = "ACCEPT",
            actions = listOf("OPEN_COORDINATOR", "OPEN_TASK_SESSION", "ACCEPT")))
        assertEquals(listOf("Accept", "Open coordinator", "Open task session"), doors.map { it.label })
        assertEquals(listOf("You accept the work as it landed, and this item closes.", "Open the coordinator conversation.",
            "Open the task session to repair the branch."), doors.map { it.consequence })
        assertEquals("The coordinator resumes and held work can continue.", ExceptionCards.actionConsequence(row(kind = "FUSE_PAUSED"), "RESUME"))
        assertEquals("Only if you dealt with it yourself. Your reason goes on the record.", ExceptionCards.markHandledConsequence)
    }

    /** A pause is a card of its own: one Resume, prominent, and none of the three weights. */
    @Test fun aPauseDrawsItsOneResumeProminent() {
        val pause = row(kind = "FUSE_PAUSED", reason = "DEFAULT", taskId = null, sessionId = null, fuseEpisodeId = "ep1", actions = listOf("RESUME"))
        assertEquals(listOf(ExceptionCards.CardPress("RESUME", ExceptionCards.PressTier.PRIMARY, "Resume", "The coordinator resumes and held work can continue.")),
            ExceptionCards.cardPresses(pause))
        assertEquals(CardVerb.RESUME, ExceptionCards.verb("RESUME"))
        assertTrue(CardVerb.RESUME in cards(pause).single().actions)
        assertFalse(ExceptionCards.markable(pause))
        val other = xe5()
        assertEquals(ExceptionCards.presses(other), ExceptionCards.cardPresses(other))
    }

    /** `Review` is a way to the merge card and nothing else: drawn only where that card is in this conversation. */
    @Test fun reviewIsDrawnOnlyWhereTheMergeCardIs() {
        val promoted = row(kind = "LANDED_WITHOUT_CONFIRMATION", promotionId = "pr-1", actions = listOf("REVIEW", "ACCEPT"), primaryAction = "ACCEPT")
        assertEquals(listOf("REVIEW", "ACCEPT"), ExceptionCards.drawn(promoted, mergeCard = "pr-1"))
        assertEquals(listOf("ACCEPT"), ExceptionCards.drawn(promoted, mergeCard = "pr-other"))
        assertEquals("no merge card here is no Review", listOf("ACCEPT"), ExceptionCards.drawn(promoted))
        assertNull("Review only looks: it sends nothing", ExceptionCards.verb("REVIEW"))
        assertEquals("orbit-session:489fc485-949c-533a-9b56-7712a68762ef", ExceptionCards.openTaskSessionLink(row()))
        assertEquals("orbit-task:t9", ExceptionCards.openTaskSessionLink(row(sessionId = null, taskId = "t9")))
    }

    /** The owner's own ending: offered on a landing whose runner went silent alone, and never sent without a reason. */
    @Test fun theOwnersEndingNeedsAReasonAndStopsWhereTheDoorDoes() {
        assertTrue(ExceptionCards.markable(row()))
        assertFalse(ExceptionCards.markable(row(assignee = "COORDINATOR")))
        listOf("COORDINATOR_QUESTION", "PROMOTION_APPROVAL", "FUSE_PAUSED", "LANDED_WITHOUT_CONFIRMATION").forEach { assertFalse(it, ExceptionCards.markable(row(kind = it))) }
        assertTrue(CardVerb.MARK_HANDLED in cards(row()).single().actions)
        val card = cards(row()).single()
        assertThrows(IllegalArgumentException::class.java) { CardRequests.build(card, CardVerb.MARK_HANDLED, CardInput(text = "   ")) }
        assertThrows(IllegalArgumentException::class.java) { CardRequests.build(card, CardVerb.MARK_HANDLED, CardInput(text = "x".repeat(2_001))) }
        val handled = CardRequests.build(card, CardVerb.MARK_HANDLED, CardInput(text = "  landed by hand  "))
        assertEquals(listOf("projects", "p1", "open-items", "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4", "resolve"), handled.path)
        assertEquals("landed by hand", body(handled).text("note"))
        assertEquals(2_000, ExceptionCards.markHandledMaxLength)
    }

    // MARK: work that landed without the owner's confirmation (§10.7, §10.8)

    private val landedRequired = "This work reached main without your confirmation — accept it, or use Chat about this to have the " +
        "coordinator file a task that reverts it."
    private fun landed(taskId: String? = "t1", sessionId: String? = null, actions: List<String> = listOf("ACCEPT", "OPEN_TASK_SESSION")) =
        row(kind = "LANDED_WITHOUT_CONFIRMATION", reason = "DEFAULT", escalatedAt = null, taskId = taskId, sessionId = sessionId, actions = actions,
            primaryAction = "ACCEPT", requiredAction = landedRequired, title = "Reached main without your confirmation: Fix the login redirect",
            detailLine = "7d3e9b01c2a4 is on main · seen by Orbit")

    /** LANDED_WITHOUT_CONFIRMATION is the owner's from birth: its card wears its own kind word, is headed by its §10.7 title, leads with
     * Accept — the one door that ends it, through the owner's own route — and offers no hand-close. The deploy-time pass's one item per
     * project names no task, and offers Accept alone. */
    @Test fun workThatLandedWithoutYourConfirmationLeadsWithAccept() {
        val item = landed()
        assertEquals(ExceptionCards.landedTitle, ExceptionCards.title(item))
        assertEquals("Reached main without your confirmation: Fix the login redirect", ExceptionCards.headingLine(item))
        assertNull("it never became the owner's, so no escalation story heads it", ExceptionCards.subject(item))
        assertEquals(ExceptionCards.Facts.DetailLine("7d3e9b01c2a4 is on main · seen by Orbit"), ExceptionCards.facts(item))
        assertEquals(landedRequired, ExceptionCards.requiredAction(item))
        assertEquals(listOf(
            ExceptionCards.CardPress("ACCEPT", ExceptionCards.PressTier.PRIMARY, "Accept", "You accept the work as it landed, and this item closes."),
            ExceptionCards.CardPress("OPEN_TASK_SESSION", ExceptionCards.PressTier.SECONDARY, "Open task session", "Open the task session to repair the branch."),
        ), ExceptionCards.presses(item))
        assertEquals("orbit-task:t1", ExceptionCards.openTaskSessionLink(item))
        val card = cards(item).single()
        assertEquals("Accept is its one ending: no Mark as handled", listOf(CardVerb.ACCEPT), card.actions)
        assertFalse(ExceptionCards.markable(item))
        val accept = CardRequests.build(card, CardVerb.ACCEPT)
        assertEquals(HttpMethod.POST, accept.method)
        assertEquals(listOf("projects", "p1", "open-items", "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4", "accept"), accept.path)
        assertEquals(ExceptionCards.notAccepted, ExceptionCards.refusalHeadline(CardVerb.ACCEPT))
        val backfill = landed(taskId = null, actions = listOf("ACCEPT"))
        assertEquals(listOf("ACCEPT"), ExceptionCards.drawn(backfill))
        assertEquals(listOf(CardVerb.ACCEPT), cards(backfill).single().actions)
        // Where the landed card is drawn, and what it offers (iOS `LandingObservationTests`).
        assertTrue(ExceptionCards.landedCardHere(item) && ExceptionCards.landedCardHere(backfill))
        assertFalse("an exception keeps its own card", ExceptionCards.landedCardHere(row()))
        assertFalse(ExceptionCards.landedCardHere(JsonObject(item + ("assignee" to JsonPrimitive("COORDINATOR")))))
        assertTrue(ExceptionCards.landedAcceptable(item) && ExceptionCards.landedSession(item))
        assertFalse("the server did not list it", ExceptionCards.landedAcceptable(landed(actions = listOf("OPEN_TASK_SESSION"))))
        assertFalse("the deploy-time item names no session", ExceptionCards.landedSession(backfill))
        assertEquals("Reached main without your confirmation" to "Fix the login redirect", ExceptionCards.landedTitleParts(item.text("title")!!))
        assertEquals("Reached release/2.0 without your confirmation" to "Ship it",
            ExceptionCards.landedTitleParts("Reached release/2.0 without your confirmation: Ship it"))
        assertEquals(ExceptionCards.landedTitle to "Something else", ExceptionCards.landedTitleParts("Something else"))
        assertEquals("the escalation's and the pause's words are theirs", listOf(ExceptionCards.escalatedTitle, ExceptionCards.pauseTitle),
            listOf(ExceptionCards.title(row()), ExceptionCards.title(row(kind = "FUSE_PAUSED"))))
    }

    /** §4.7 H1's line while it runs, the browser's `handlingLine`: an observation says its own words, naming the project's main
     * branch; a rerun says which, which generation and where it is; both say since when it was asked, and with what reason. */
    @Test fun theHandlingLineSaysAnObservationInItsOwnWords() {
        fun handled(jobKind: String, state: String, startedAt: String = "2026-09-21T11:58:00Z", promotionId: String? = null) = buildJsonObject {
            row(kind = "LANDING_UNOBSERVED", promotionId = promotionId).forEach { (key, value) -> put(key, value) }
            putJsonObject("handling") { put("sessionId", JsonNull); put("userId", "u1"); put("reason", "I pushed the rebased commit to main by hand")
                put("startedAt", startedAt); put("jobId", "j1"); put("jobKind", jobKind); put("generation", 3); put("state", state) }
        }
        assertEquals("Observing main… — running · asked 2m ago", ExceptionCards.handlingLine(handled("OBSERVE_LANDING", "RUNNING"), now))
        assertEquals("Observing feature/v1.1.1… — queued · asked just now",
            ExceptionCards.handlingLine(handled("OBSERVE_LANDING", "QUEUED", startedAt = "2026-09-21T11:59:55Z"), now, "feature/v1.1.1"))
        assertEquals("the rerun of the landing — generation 3 is queued · asked 2m ago", ExceptionCards.handlingLine(handled("LAND_TASK", "QUEUED"), now))
        assertEquals("the re-check of the merge into master — generation 3 is running · asked 2m ago",
            ExceptionCards.handlingLine(handled("CHECK_PROMOTION", "RUNNING", promotionId = "pr1"), now, "master"))
        assertEquals("I pushed the rebased commit to main by hand", ExceptionCards.handlingReason(handled("OBSERVE_LANDING", "RUNNING")))
        assertNull("nothing is handling it", ExceptionCards.handlingLine(row(), now))
        assertNull(ExceptionCards.handlingReason(row()))
    }

    /** Accept is the owner's own route in the server's door table (`open-item-doors.ts`) and its controller. */
    @Test fun acceptIsTheDoorTablesOwnRoute() {
        val table = File(root(), "src/apiserver/src/projects/open-item-doors.ts").readText()
        listOf("action: 'ACCEPT',", "route: '/projects/:id/open-items/:itemId/accept',")
            .forEach { assertTrue("open-item-doors.ts no longer says $it", table.contains(it)) }
        assertTrue(File(root(), "src/apiserver/src/projects/projects.controller.ts").readText().contains("@Post(':id/open-items/:itemId/accept')"))
    }

    // MARK: the facts

    @Test fun quietRowsDrawNoBlankBlocks() {
        assertEquals("no payload is the server's own sentence", ExceptionCards.Facts.DetailLine("no report since 11:30"), ExceptionCards.facts(row()))
        assertEquals(ExceptionCards.Facts.Rows(emptyList()), ExceptionCards.facts(row(facts = buildJsonObject { })))
        assertEquals(listOf("48s", "6m 12s", "1h 4m", "2h", "0s"), listOf(48_000.0, 372_000.0, 3_840_000.0, 7_200_000.0, -5.0).map(ExceptionCards::checkDuration))
    }

    /** The shared catalog's English, `ns.key` → words: the web draws most of its copy as keys now (`t('projects.x')`, `englishT(...)`). */
    private val catalog: Map<String, String> by lazy {
        File(root(), "src/shared/locales/en").listFiles()!!.filter { it.extension == "json" }.flatMap { file ->
            Wire.json.parseToJsonElement(file.readText()).jsonObject.map { (key, value) -> "${file.nameWithoutExtension}.$key" to value.jsonPrimitive.content }
        }.toMap()
    }
    /** The web says [english]: as a literal, or as a catalog key whose English it is. */
    private fun webSays(web: String, english: String) = web.contains("'$english'") || web.contains("\"$english\"") ||
        catalog.any { (key, value) -> value == english && web.contains("'$key'") }
    /** `export const NAME = englishT('ns.key');` whose key's English is [english]. */
    private fun webDeclares(web: String, name: String, english: String): Boolean {
        val key = Regex("export const $name =\\s*englishT\\('([a-z]+\\.\\w+)'\\);").find(web)?.groupValues?.get(1) ?: return false
        return catalog[key] == english
    }
    /** A key table entry `NAME: 'ns.key',` whose key's English is [english]. */
    private fun webEntry(web: String, name: String, english: String) =
        Regex("\\b$name: '([a-z]+\\.\\w+)',").findAll(web).any { catalog[it.groupValues[1]] == english }

    // MARK: the words are the catalog's, and iOS draws them from the same keys

    /** The shared catalog's Chinese, `ns.key` → words: what the same key draws for a reader whose UI language is zh-Hans. */
    private val zhCatalog: Map<String, String> by lazy {
        File(root(), "src/shared/locales/zh-Hans").listFiles()!!.filter { it.extension == "json" }.flatMap { file ->
            Wire.json.parseToJsonElement(file.readText()).jsonObject.map { (key, value) -> "${file.nameWithoutExtension}.$key" to value.jsonPrimitive.content }
        }.toMap()
    }
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)
    private val zhWords by lazy { ExceptionCardWords(zh) }

    /** One fixed sentence: the key all four clients draw it from, and what it renders in each language. */
    private data class Word(val key: String, val english: String, val chinese: String)
    private fun word(key: String, pick: ExceptionCardWords.() -> String) = Word(key, ExceptionCards.pick(), zhWords.pick())

    /**
     * OrbitKit names [key] — as the catalog key its own card draws (`P.name`, `S.name`, `C.name`, or the long
     * `OrbitL10n.Projects.name`), or, transitionally, as the English literal it drew before its half of this migration landed. The
     * key branch is the one that matters; the literal branch goes once every sentence in `OwnerItemCards.swift` is drawn by key.
     */
    private fun swiftNames(swift: String, key: String, english: String): Boolean {
        val (namespace, name) = key.split(".")
        val short = when (namespace) { "projects" -> "P"; "sessions" -> "S"; else -> "C" }
        val long = "OrbitL10n." + namespace.replaceFirstChar { it.uppercase() }
        return swift.contains("$short.$name") || swift.contains("$long.$name") || swift.contains("\"$english\"")
    }

    /**
     * Every fixed sentence the card draws, by the catalog key the clients share: the key's English is what [ExceptionCards] renders,
     * the same key's Chinese is what `ExceptionCardWords(zh)` renders — so a reader in Chinese reads Chinese — and OrbitKit's own card
     * names that key. A sentence whose counterpart is missing is a failure, never a skip.
     */
    @Test fun everyWordIsTheCatalogsAndOrbitKitsByKey() {
        val swift = File(root(), "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift").readText()
            .replace(Regex("\"\\s*\\n\\s*\\+\\s*\""), "")
        listOf(
            word(Sessions.lineEscalated) { escalatedTitle }, word(Sessions.linePaused) { pauseTitle },
            word(Sessions.lineLandedUnconfirmed) { landedTitle }, word(Projects.projectFromOrbit) { provenance },
            word(Projects.projectExceptionGone) { gone }, word(Projects.projectRequiredActionFallback) { requiredActionFallback },
            word(Projects.projectTagFixing) { fixingTag }, word(Projects.projectBeingFixedIn) { beingFixedIn },
            word(Projects.projectFixingNothing) { fixingNothingForYou },
            word(Projects.projectActionOpenTaskSession) { openTaskSession }, word(Projects.projectActionOpenLanding) { openLanding },
            word(Projects.projectActionAbandon) { abandon }, word(Projects.projectActionAccept) { accept },
            word(Projects.projectWhyAbandonMayHavePushed) { abandonMayHavePushed },
            word(Projects.projectWhyMarkHandled) { markHandledConsequence },
            word(Projects.projectMarkHandled) { markHandled }, word(Projects.projectMarkHandledTitle) { markHandledTitle },
            word(Projects.projectMarkHandledBody) { markHandledBody }, word(Projects.projectWhyNoLongerOpen) { markHandledReason },
            word(Projects.projectItemNotClosed) { notMarkedHandled }, word(Projects.projectNotResumed) { notResumed },
            word(Projects.projectAbandonFailed) { notAbandoned }, word(Projects.projectAcceptFailed) { notAccepted },
            word(Projects.projectTagHandling) { handlingLabel }, word(Projects.projectFactReason) { reasonLabel },
            word(Common.showLess) { showLess },
            word(Projects.projectFactLanding) { landingFactLabel }, word(Projects.projectFactRunner) { runnerFactLabel },
            word(Projects.projectFactStep) { stepFactLabel }, word(Projects.projectLeaseTheRunner) { theRunnerWord },
            word(Projects.projectFactTask) { taskLabel }, word(Projects.projectFactInto) { intoLabel },
            word(Projects.projectFactNothingLanded) { nothingLandedWord },
        ).forEach { (key, english, chinese) ->
            assertEquals("the catalog's English for $key", catalog[key], english)
            assertEquals("the catalog's Chinese for $key", zhCatalog[key], chinese)
            assertNotEquals("$key is drawn in the reader's language, not English twice", english, chinese)
            assertTrue("OwnerItemCards.swift no longer names $key", swiftNames(swift, key, english))
        }
        // The two door tables, action for action, in the keys the browser's ACTION_LABEL and ACTION_CONSEQUENCE_KEYS name.
        val doors = mapOf("REVIEW" to (Projects.projectActionReview to Projects.projectWhyReview),
            "ANSWER" to (Projects.projectActionAnswer to Projects.projectWhyAnswer),
            "RESUME" to (Projects.projectActionResume to Projects.projectWhyResume),
            "OPEN_COORDINATOR" to (Projects.projectOpenCoordinator to Projects.projectWhyOpenCoordinator),
            "OPEN_TASK_SESSION" to (Projects.projectActionOpenTaskSession to Projects.projectWhyOpenTaskSession),
            "OPEN_LANDING" to (Projects.projectActionOpenLanding to Projects.projectWhyOpenLanding),
            "ABANDON" to (Projects.projectActionAbandon to Projects.projectWhyAbandon),
            "ACCEPT" to (Projects.projectActionAccept to Projects.projectWhyAccept))
        // A claim that proves nothing was pushed, so ABANDON wears its standing line rather than J12's other half.
        val plain = row(kind = "LANDING_LEASE_EXPIRED", promotionId = null, lease = lease())
        doors.forEach { (action, keys) ->
            val (label, why) = keys
            assertEquals("$action's label", catalog[label], ExceptionCards.actionLabel(action))
            assertEquals("$action's label in zh", zhCatalog[label], zhWords.actionLabel(action))
            assertEquals("$action's consequence", catalog[why], ExceptionCards.actionConsequence(plain, action))
            assertEquals("$action's consequence in zh", zhCatalog[why], zhWords.actionConsequence(plain, action))
            assertTrue("OwnerItemCards.swift no longer names $label", swiftNames(swift, label, catalog.getValue(label)))
            assertTrue("OwnerItemCards.swift no longer names $why", swiftNames(swift, why, catalog.getValue(why)))
        }
        // Review: the card's own door table draws it from the browser's key (asserted above with the rest of the table), and the merge
        // card beside it keeps saying the same word from its own (`PromotionCards.review`).
        assertTrue(swift.contains(".review: P.projectActionReview,"))
        assertTrue(swift.contains("public var review: String { l10n.t(P.mergeReview) }"))
        assertEquals("Review", catalog["projects.mergeReview"])
        assertEquals("Review", catalog["projects.projectActionReview"])
        // The sentences a value goes into: the key, its English, and the Chinese the same key draws.
        mapOf(
            Projects.projectCoordinatorFixing to "The coordinator is fixing this in {title}.",
            Projects.projectOwnerYou to "Owner: you · {waited}",
            Projects.projectWaited to "waiting {span}",
            Projects.projectYoursNoReportFor to "Now yours — no report from the runner for {count}m",
            Projects.projectFactAt to "at {sha}",
            Projects.projectLeaseGeneration to "generation {generation}", Projects.projectLeaseLastReport to "last report {time}",
            Projects.projectLeaseExpired to "lease expired {time}", Projects.projectLivenessClaim to "claim {claim}",
            Projects.projectObserving to "Observing {branch}…", Projects.projectRerunLanding to "the rerun of the landing",
            Projects.projectRerunMerge to "the re-check of the merge into {branch}",
            Projects.projectHandlingRunning to "{rerun} — generation {generation} is running · asked {ago}",
            Projects.projectHandlingQueued to "{rerun} — generation {generation} is queued · asked {ago}",
            Projects.projectHandlingObservingRunning to "{line} — running · asked {ago}",
            Projects.projectHandlingObservingQueued to "{line} — queued · asked {ago}",
        ).forEach { (key, english) ->
            assertEquals(key, english, catalog[key])
            assertNotNull("the catalog has no Chinese for $key", zhCatalog[key])
            assertTrue("OwnerItemCards.swift no longer names $key", swiftNames(swift, key, english))
        }
        // The lease block's English halves, which both clients keep beside those sentences so the word lists can be compared.
        listOf("ownerPrefix = \"${ExceptionCards.ownerPrefix}\"", "generationWord = \"${ExceptionCards.generationWord}\"",
            "lastReportWord = \"${ExceptionCards.lastReportWord}\"", "leaseExpiredWord = \"${ExceptionCards.leaseExpiredWord}\"",
        ).forEach { assertTrue("OwnerItemCards.swift no longer keeps $it", swift.contains(it)) }
        assertTrue(swift.contains("public static let markHandledMaxLength = 2_000"))
        val projectPage = File(root(), "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectPage.swift").readText()
        assertTrue("the rounds one LAND_TASK claim can run (iOS ProjectPage)",
            projectPage.contains("public static let landTaskRoundsPerClaim = ${ExceptionCards.landTaskRoundsPerClaim}"))
        // The Step row's two borrowed sentences: the round clause and the phase words, which iOS reaches through `ProjectPage`
        // (`landingRoundClause`, `integrationPhaseWords`) and core draws here from the same keys, because core cannot reach the page.
        mapOf(Projects.projectLivenessRound to "round {round}", Projects.projectLivenessRoundOf to "round {round} of {total}",
            Sessions.projectPhaseFetching to "fetching", Sessions.projectPhaseSyncing to "syncing {branch}",
            Sessions.projectPhaseRebasing to "rebasing", Sessions.projectPhaseMerging to "merging",
            Sessions.projectPhaseChecking to "checking", Projects.projectPhaseVerifying to "verifying",
            Sessions.projectPhasePushing to "pushing",
        ).forEach { (key, english) ->
            assertEquals(key, english, catalog[key])
            assertNotNull("the catalog has no Chinese for $key", zhCatalog[key])
            assertTrue("ProjectPage.swift no longer names $key", swiftNames(projectPage, key, english))
        }
        val needsYou = File(root(), "src/macos/OrbitKit/Sources/OrbitKit/App/NeedsYou.swift").readText()
        assertTrue("the session row's separator", needsYou.contains("public static let needSeparator = \" · \""))
    }

    /** The same card, drawn for a reader whose UI language is Chinese: every sentence with a value in it comes out of the catalog in
     * Chinese, and none of them comes out as the English the English singleton draws. */
    @Test fun theWholeCardIsDrawnInTheReadersLanguage() {
        val item = row(handledBy = listOf("Fix the flaky wake test"))
        assertEquals(zh.t(Projects.projectCoordinatorFixing, mapOf("title" to "Fix the flaky wake test")), zhWords.handledByLine(item))
        assertEquals(zh.t(Projects.projectOwnerYou, mapOf("waited" to zh.t(Projects.projectWaited,
            mapOf("span" to zhWords.waited(item, now))))), zhWords.ownerLine(item, now))
        assertEquals(zh.t(Projects.projectObserving, mapOf("branch" to "main")), zhWords.observing("main"))
        listOf(zhWords.gone to ExceptionCards.gone,
            zhWords.markHandled to ExceptionCards.markHandled,
            zhWords.headingLine(item) to ExceptionCards.headingLine(item),
            zhWords.ownerLine(item, now) to ExceptionCards.ownerLine(item, now),
        ).forEach { (chinese, english) -> assertNotEquals(english, chinese) }
    }
}
