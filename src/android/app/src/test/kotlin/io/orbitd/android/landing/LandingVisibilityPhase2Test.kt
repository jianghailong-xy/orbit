package io.orbitd.android.landing

import io.orbitd.android.cards.CardFocus
import io.orbitd.android.cards.NeedsYouLogic
import io.orbitd.android.cards.OwnerItem
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.CredentialStore
import io.orbitd.android.core.auth.DataKind
import io.orbitd.android.core.auth.InstanceStore
import io.orbitd.android.core.auth.SessionDataStore
import io.orbitd.android.core.auth.StoredSession
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpTransport
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.directory.*
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.reader.*
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * Unit tests for Agent-First Landing Visibility Unification Phase 2 (Android):
 *  1. Sidebar `activeCandidate` stage/quiet formatting & uncoordinated `needsYou`.
 *  2. Single-slot Project Merge takeover precedence, settled zero-chrome, and skipped legacy `/merge` polling.
 *  3. Smart Catch-Up lineage, `projectId` fallback, tail-slot deduplication, `ExchangeFold` / `Steps` exemption,
 *     and `AWAITING_OWNER` approval reveal wiring.
 */
class LandingVisibilityPhase2Test {
    private val now = Instant.parse("2026-12-11T04:30:00Z")

    @Test fun ownerReviewModeUsesTheWebPrecedenceAndOnlyAQuestionBoundToThisCandidate() {
        val awaiting = ProjectLandingCandidate.decode(Json.parseToJsonElement("""
            {"id":"c1","state":"AWAITING_OWNER","reviewHolder":"COORDINATOR","needsOwnerReason":"PROMPT_INJECTION",
             "gateVerdict":"NEEDS_OWNER","declineReason":"Needs changes: revise","declineReasonKind":"NEEDS_CHANGES",
             "replacedByCandidateId":"c2"}
        """.trimIndent()).jsonObject)!!
        val items = Json.parseToJsonElement("""
            {"needsYou":[
              {"kind":"COORDINATOR_QUESTION","itemId":"wrong","landingApproval":{"candidateId":"other"},
               "question":{"question":"Wrong question","options":[]}},
              {"kind":"COORDINATOR_QUESTION","itemId":"right","landingApproval":{"candidateId":"c1","candidateTreeSha":"01e76c4aa"},
               "question":{"question":"Which way?","recommendedOption":1,"options":[{"label":"First"},{"label":"Second"}]}}
            ]}
        """.trimIndent()).jsonObject
        val question = requireNotNull(LandingReviewQuestion.bound(items, awaiting.id))
        assertEquals("right", question.itemId)
        assertEquals("01e76c4", question.tree)
        assertEquals(listOf(1, 0), question.optionOrder)
        assertNull(LandingReviewQuestion.bound(items, "unrelated"))

        assertEquals(OwnerReviewMode.QUESTION, ownerReviewMode(awaiting, question))
        assertEquals(OwnerReviewMode.COORDINATOR, ownerReviewMode(awaiting, null))
        val heldByOwner = awaiting.copy(reviewHolder = LandingReviewHolders.OWNER)
        assertEquals(OwnerReviewMode.UNTRUSTED, ownerReviewMode(heldByOwner, question))
        assertEquals(OwnerReviewMode.OWNER_REVIEW, ownerReviewMode(heldByOwner.copy(needsOwnerReason = "OWNER_JUDGMENT"), null))
        assertNull(ownerReviewMode(heldByOwner.copy(needsOwnerReason = null, gateVerdict = "PASS"), null))
        assertNull(ownerReviewMode(awaiting.copy(state = LandingCandidateStates.DECLINED), question))
        assertEquals(LandingStageState.PENDING, InlineLandingCalls.reviewStages(awaiting, OwnerReviewMode.COORDINATOR).last().state)
        assertEquals(LandingStageChip("land", "Your answer", LandingStageState.DECISION),
            InlineLandingCalls.reviewStages(awaiting, OwnerReviewMode.QUESTION).last())
        assertEquals(LandingStageChip("land", "Your decision", LandingStageState.DECISION_URGENT),
            InlineLandingCalls.reviewStages(heldByOwner, OwnerReviewMode.UNTRUSTED).last())
        assertEquals("Needs changes: revise", awaiting.declineReason)
        assertEquals("NEEDS_CHANGES", awaiting.declineReasonKind)
        assertEquals("c2", awaiting.replacedByCandidateId)
        assertEquals("Don't land this work: Stop for now", LandingDeclineKind.DO_NOT_LAND.reason(" Stop for now "))
        assertEquals("Needs changes", LandingDeclineKind.NEEDS_CHANGES.reason("  "))
    }

    private fun integrationWithCandidate(
        state: String,
        upstreamRef: String = "main",
        startedAt: String = "2026-12-11T04:25:00Z",
        completed: Int? = null,
        total: Int? = null,
        quiet: Boolean = false,
        quietSeconds: Int? = null,
        activeJobCount: Int = 1,
    ) = buildJsonObject {
        put("line", "MAIN")
        put("ref", upstreamRef)
        put("upstreamRef", "refs/heads/$upstreamRef")
        put("activeJobCount", activeJobCount)
        put("integratingCount", activeJobCount)
        put("queuedCount", 0)
        putJsonObject("activeCandidate") {
            put("candidateId", "cand-1")
            put("state", state)
            put("upstreamRef", upstreamRef)
            put("taskCount", 2)
            put("startedAt", startedAt)
            if (completed != null && total != null) {
                putJsonObject("stepProgress") { put("completed", completed); put("total", total) }
            }
            put("quiet", quiet)
            quietSeconds?.let { put("quietSeconds", it) }
        }
    }

    private fun candidate(
        id: String,
        state: String,
        catchUpFromId: String? = null,
        catchUpAttempt: Int = 0,
        createdAt: String = "2026-12-11T04:00:00Z",
    ) = ProjectLandingCandidate(
        id = id,
        projectId = "proj-1",
        landingId = "land-$id",
        upstreamRef = "refs/heads/main",
        sourceTaskIds = listOf("t1"),
        candidateTreeSha = "abcdef1234567",
        policyRevision = 2,
        state = state,
        catchUpFromId = catchUpFromId,
        catchUpAttempt = catchUpAttempt,
        createdAt = createdAt,
    )

    private fun submitToolEvents(
        seqStart: Long,
        callId: String,
        candidateId: String,
        toolName: String = "mcp__orbit__landing_submit_candidate",
        resultProjectId: String? = "proj-1",
        inputProjectId: String? = null,
    ): List<RunEvent> = listOf(
        RunEvent(
            "tool_use",
            seqStart,
            buildJsonObject {
                put("id", callId)
                put("name", toolName)
                putJsonObject("input") {
                    inputProjectId?.let { put("projectId", it) }
                    putJsonArray("taskIds") { add("t1") }
                }
            },
            "turn-$seqStart",
        ),
        RunEvent(
            "tool_result",
            seqStart + 1,
            buildJsonObject {
                put("toolUseId", callId)
                put(
                    "content",
                    buildJsonObject {
                        resultProjectId?.let { put("projectId", it) }
                        put("candidateId", candidateId)
                        put("upstreamRef", "refs/heads/main")
                        put("state", "PREPARING")
                        putJsonArray("sourceTaskIds") { add("t1") }
                    }.toString(),
                )
            },
            "turn-$seqStart",
        ),
    )

    // --- 1. Sidebar activeCandidate stage & quiet copy + uncoordinated needsYou ---

    @Test fun sidebarFormatsEveryActiveCandidateStageAndQuietWarningWithoutNeedsYou() {
        assertEquals(
            SessionLine("Merge check · preparing · 5m", SessionLine.Tone.RUNNING),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.PREPARING), now),
        )
        assertEquals(
            SessionLine("Merge check · planning · 5m", SessionLine.Tone.RUNNING),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.PLANNING), now),
        )
        assertEquals(
            SessionLine("Merge check · verifying (1/2) · 5m", SessionLine.Tone.RUNNING),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.VERIFYING, completed = 1, total = 2), now),
        )
        assertEquals(
            SessionLine("Merge check · verifying · 5m", SessionLine.Tone.RUNNING),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.VERIFYING), now),
        )
        assertEquals(
            SessionLine("Merge check · reviewing results · 5m", SessionLine.Tone.RUNNING),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.JUDGING), now),
        )
        assertEquals(
            SessionLine("Merge to release · landing · 5m", SessionLine.Tone.RUNNING),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.LANDING, upstreamRef = "release"), now),
        )
        assertEquals(
            SessionLine("Merge to main · awaiting PR · 5m", SessionLine.Tone.QUEUED),
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.PULL_REQUEST), now),
        )
        assertNull(
            "AWAITING_OWNER is handled by attention.ownerItems, not the running landing line",
            SessionProjectCopy.landingLine(integrationWithCandidate(LandingCandidateStates.AWAITING_OWNER), now),
        )

        // Quiet moving candidate -> warning tone without lighting Needs you
        val quietIntegration = integrationWithCandidate(
            LandingCandidateStates.VERIFYING,
            completed = 1,
            total = 2,
            quiet = true,
            quietSeconds = 20 * 60,
        )
        val quietLine = SessionProjectCopy.landingLine(quietIntegration, now)!!
        assertEquals("Merge check · no progress for 20m", quietLine.text)
        assertEquals(SessionLine.Tone.WARNING, quietLine.tone)

        val worker = DirectorySession(
            id = "s-worker",
            title = "Worker",
            status = "AWAITING_INPUT",
            runState = "AWAITING_INPUT",
            createdAt = "2026-12-11T04:00:00Z",
            lastTurnAt = "2026-12-11T04:20:00Z",
            listedAt = "2026-12-11T04:20:00Z",
            projectMembership = SessionProjectMembership("p1", "Payments", "OPEN", "TASK"),
        )
        val quietSummary = buildJsonObject {
            put("id", "p1")
            put("title", "Payments")
            put("status", "OPEN")
            put("integration", quietIntegration)
            putJsonObject("attention") {}
        }
        val quietRow = SessionProjectGrouping.listing(
            sessions = listOf(worker),
            folders = emptyList(),
            projects = listOf(quietSummary),
            view = SessionView.OPEN,
            byTag = false,
            now = now,
        ).projects.single()
        assertEquals("Merge check · no progress for 20m", quietRow.line.text)
        assertEquals(SessionLine.Tone.WARNING, quietRow.line.tone)
        assertFalse("quiet warning must not light Needs you", quietRow.needsYou)
        assertNull(quietRow.indicator)
    }

    @Test fun uncoordinatedProjectLightsNeedsYouWhenSummaryOwnerItemsIsNonEmpty() {
        val worker = DirectorySession(
            id = "s-worker",
            title = "Worker",
            status = "AWAITING_INPUT",
            runState = "AWAITING_INPUT",
            createdAt = "2026-12-11T04:00:00Z",
            lastTurnAt = "2026-12-11T04:20:00Z",
            listedAt = "2026-12-11T04:20:00Z",
            projectMembership = SessionProjectMembership("p1", "Payments", "OPEN", "TASK"),
        )
        val summary = buildJsonObject {
            put("id", "p1")
            put("title", "Payments")
            put("status", "OPEN")
            put("mainBranch", "main")
            put("integration", integrationWithCandidate(LandingCandidateStates.AWAITING_OWNER, activeJobCount = 0))
            putJsonObject("attention") {
                putJsonArray("ownerItems") {
                    addJsonObject {
                        put("kind", "PROMOTION_APPROVAL")
                        put("count", 1)
                        put("oldestWaitingSince", "2026-12-11T04:25:00Z")
                    }
                }
            }
        }
        val row = SessionProjectGrouping.listing(
            sessions = listOf(worker),
            folders = emptyList(),
            projects = listOf(summary),
            view = SessionView.OPEN,
            byTag = false,
            now = now,
        ).projects.single()
        assertNull(row.coordinator)
        assertTrue("needsYou must light even when coordinator == null", row.needsYou)
        assertEquals(SessionProjectRow.Indicator.NEEDS_YOU, row.indicator)
        assertEquals(SessionLine.Tone.APPROVAL, row.line.tone)
        assertEquals("Approve merge to main", row.line.text)
        assertEquals(SessionProjectRow.Target.Project("p1"), row.target)
    }

    // --- 2. Single-slot Project Merge takeover & zero chrome when settled ---

    @Test fun singleSlotMergePrecedenceCoversActiveCandidateSettledAgentFirstAndLegacy() {
        val sealedPolicy = ProjectLandingPolicy(
            projectId = "p1",
            authority = LandingAuthorities.ASK_OWNER,
            policyText = "Run checks.",
            policyRevision = 2,
            confirmedAt = "2026-12-10T00:00:00Z",
        )
        val unsealedPolicy = sealedPolicy.copy(confirmedAt = null)
        val legacyReady = buildJsonObject {
            put("promotionId", "pr-1")
            put("state", "READY")
            put("sourceSha", "abc123")
        }
        val liveCand = candidate("cand-live", LandingCandidateStates.VERIFYING)
        val settledCand = candidate("cand-done", LandingCandidateStates.LANDED)

        // 1. Active candidate always wins the single merge slot.
        val activeSlot = ProjectMergeTakeover.resolve(listOf(liveCand), sealedPolicy, legacyReady, null)
        assertEquals(ProjectMergeSlot.ActiveCandidate(liveCand), activeSlot)

        // 2. Settled Agent-First project (confirmedAt != null) renders NOTHING and skips legacy polling,
        //    even if a stale legacy promotion or terminal candidate exists.
        assertEquals(
            ProjectMergeSlot.None,
            ProjectMergeTakeover.resolve(listOf(settledCand), sealedPolicy, legacyReady, null),
        )
        assertEquals(
            ProjectMergeSlot.None,
            ProjectMergeTakeover.resolve(emptyList(), sealedPolicy, legacyReady, null),
        )
        assertTrue(ProjectMergeTakeover.skipLegacyMergePolling(sealedPolicy))

        // 3. Legacy project (no confirmed landing policy) preserves legacy merge card unchanged,
        //    and never renders a terminal candidate.
        assertEquals(
            ProjectMergeSlot.Legacy(ProjectMergeCard.Shape.ASKING),
            ProjectMergeTakeover.resolve(listOf(settledCand), unsealedPolicy, legacyReady, null),
        )
        assertEquals(
            ProjectMergeSlot.Legacy(ProjectMergeCard.Shape.ASKING),
            ProjectMergeTakeover.resolve(emptyList(), null, legacyReady, null),
        )
        assertFalse(ProjectMergeTakeover.skipLegacyMergePolling(null))
        assertFalse(ProjectMergeTakeover.skipLegacyMergePolling(unsealedPolicy))

        // 4. Fast polling triggers only while activeJobCount > 0 or activeCandidate != null (non-terminal).
        assertTrue(ProjectMergeTakeover.shouldFastPoll(integrationWithCandidate(LandingCandidateStates.AWAITING_OWNER, activeJobCount = 0)))
        assertTrue(ProjectMergeTakeover.shouldFastPoll(buildJsonObject { put("activeJobCount", 1) }))
        assertTrue(ProjectMergeTakeover.shouldFastPoll(null, liveCand))
        assertFalse(ProjectMergeTakeover.shouldFastPoll(buildJsonObject { put("activeJobCount", 0) }, settledCand))
        assertFalse(ProjectMergeTakeover.shouldFastPoll(null, null))
    }

    @Test fun projectMergeModelSkipsLegacyPromotionsEndpointWhenLandingPolicyIsConfirmed() = runBlocking {
        val paths = mutableListOf<String>()
        var landingsBody = """{
            "projectId":"p1",
            "landingPolicy":{"policyRevision":2,"authority":"AUTOMATIC","policyText":"Checks","hardGuardrails":[],"upstreamRef":"refs/heads/main","confirmedAt":"2026-12-10T00:00:00Z","updatedAt":"2026-12-10T00:00:00Z"},
            "candidates":[]
        }"""
        val transport = HttpTransport { request ->
            if (request.api.path == listOf("auth", "login")) {
                ApiResponse(200, """{"accessToken":"a","refreshToken":"r","user":{"id":"u1","email":"a@b.c","name":"Owner"}}""".encodeToByteArray())
            } else {
                val key = request.api.path.joinToString("/") +
                    if (request.api.query.isNotEmpty()) "?" + request.api.query.joinToString("&") { "${it.first}=${it.second}" } else ""
                paths += "${request.api.method} $key"
                when {
                    request.api.path == listOf("projects", "p1", "landings") -> ApiResponse(200, landingsBody.encodeToByteArray())
                    request.api.path == listOf("projects", "p1", "promotions", "current") -> ApiResponse(200, """{"promotionId":"pr-legacy","state":"READY"}""".encodeToByteArray())
                    else -> ApiResponse(200, "{}".encodeToByteArray())
                }
            }
        }
        val auth = AuthSession(
            transport,
            object : CredentialStore {
                var saved: StoredSession? = null
                override suspend fun load() = saved
                override suspend fun save(session: StoredSession) { saved = session }
                override suspend fun clear() { saved = null }
            },
            object : InstanceStore {
                override suspend fun load(): String? = null
                override suspend fun save(server: String) {}
            },
            object : SessionDataStore {
                override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
                override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
                override suspend fun clearAll() {}
            },
            "test",
        )
        val handle = auth.login(ServerAddress.parse("https://orbit.test"), "a@b.c", "pw")
        val api = ProjectApi(auth, handle)
        val model = ProjectMergeModel(api, "p1")

        // Settled Agent-First project: polls landings?state=active, NEVER calls promotions/current.
        model.load(force = true)
        assertNull(model.activeCandidate)
        assertTrue(model.landingPolicy?.isConfirmed == true)
        assertNull(model.current)
        assertTrue("GET projects/p1/landings?state=active" in paths)
        assertFalse("must skip legacy promotions/current on sealed Agent-First project", paths.any { it.contains("promotions/current") })

        // Legacy project (landingPolicy == null): falls back to promotions/current unchanged.
        paths.clear()
        landingsBody = """{"projectId":"p1","landingPolicy":null,"candidates":[]}"""
        model.load(force = true)
        assertNull(model.activeCandidate)
        assertNull(model.landingPolicy)
        assertEquals("pr-legacy", model.current?.get("promotionId")?.jsonPrimitive?.content)
        assertTrue("GET projects/p1/promotions/current" in paths)
    }

    @Test fun projectPageIntegrationFactsShowsActiveCandidateStageSummary() {
        val verifying = integrationWithCandidate(LandingCandidateStates.VERIFYING, completed = 1, total = 2)
        assertTrue(ProjectPage.landingInFlight(verifying))
        assertEquals("Landing candidate · Verifying (1/2) · 5m", ProjectPage.activeCandidateSummary(verifying, now))
        val facts = ProjectPage.integrationFacts(verifying, now)!!
        assertTrue(facts.contains("Landing candidate · Verifying (1/2) · 5m"))
        assertFalse(facts.any { it.startsWith("Running jobs") })

        val quiet = integrationWithCandidate(LandingCandidateStates.PLANNING, quiet = true, quietSeconds = 18 * 60)
        assertEquals("Landing candidate · No progress for 18m", ProjectPage.activeCandidateSummary(quiet, now))
    }

    // --- 3. Smart Catch-Up lineage, projectId fallback, tail deduplication, fold exemption, reveal ---

    @Test fun parseReceiptUsesProjectIdFallbackChainAndExtractProjectIdWorks() {
        val fromResponse = InlineLandingCalls.parseReceipt(
            """{"projectId":"p-resp","candidateId":"c1"}""",
            input = buildJsonObject { put("projectId", "p-input") },
            fallbackProjectId = "p-session",
        )!!
        assertEquals("p-resp", fromResponse.projectId)

        val fromInput = InlineLandingCalls.parseReceipt(
            """{"candidateId":"c1"}""",
            input = buildJsonObject { put("projectId", "p-input") },
            fallbackProjectId = "p-session",
        )!!
        assertEquals("p-input", fromInput.projectId)

        val fromSession = InlineLandingCalls.parseReceipt(
            """{"candidateId":"c1"}""",
            input = buildJsonObject {},
            fallbackProjectId = "p-session",
        )!!
        assertEquals("p-session", fromSession.projectId)

        val events = submitToolEvents(1L, "call-1", "c1", resultProjectId = "p-from-tool")
        assertEquals("p-session", InlineLandingCalls.extractProjectId(events, "p-session"))
        assertEquals("p-from-tool", InlineLandingCalls.extractProjectId(events, null))
    }

    @Test fun smartCatchUpLineageResolvesActiveDescendantAcrossMultipleHops() {
        val c1 = candidate("cand-1", LandingCandidateStates.SUPERSEDED, createdAt = "2026-12-11T04:00:00Z")
        val c2 = candidate("cand-2", LandingCandidateStates.SUPERSEDED, catchUpFromId = "cand-1", catchUpAttempt = 1, createdAt = "2026-12-11T04:05:00Z")
        val c3 = candidate("cand-3", LandingCandidateStates.VERIFYING, catchUpFromId = "cand-2", catchUpAttempt = 2, createdAt = "2026-12-11T04:10:00Z")

        val resolved = InlineLandingCalls.resolveLineage("cand-1", listOf(c1, c2, c3))
        assertEquals("cand-3", resolved?.id)

        // Explicit latestInLineage override (e.g. from GET /projects/:id/landings?candidateId=cand-1)
        val viaServerLineage = InlineLandingCalls.resolveLineage(
            candidateId = "cand-1",
            candidates = listOf(c1),
            lineageByAncestor = mapOf("cand-1" to c3),
        )
        assertEquals("cand-3", viaServerLineage?.id)

        val host = LandingCandidateHost(
            candidates = mapOf(c1.id to c1, c2.id to c2, c3.id to c3),
            activeCandidate = c3,
            projectId = "proj-1",
        )
        assertEquals("cand-3", host.find("cand-1")?.id)
        assertEquals("cand-3", host.find("cand-2")?.id)
        assertEquals("cand-3", host.find("cand-3")?.id)
    }

    @Test fun tailSlotDeduplicationPreventsDuplicatesAndShowsUnanchoredLiveCandidate() {
        val c1 = candidate("cand-1", LandingCandidateStates.SUPERSEDED)
        val c2 = candidate("cand-2", LandingCandidateStates.AWAITING_OWNER, catchUpFromId = "cand-1", catchUpAttempt = 1)
        val settled = candidate("cand-done", LandingCandidateStates.LANDED)

        // CLI / REST submission (no landing_submit_candidate in events) -> render at tail
        assertEquals(c2, InlineLandingCalls.unanchoredLiveCandidate(c2, emptyList(), listOf(c1, c2)))

        // Scrolled out of loaded history (different older candidate mounted) -> render at tail
        val unrelatedEvents = submitToolEvents(1L, "call-other", "cand-unrelated")
        assertEquals(c2, InlineLandingCalls.unanchoredLiveCandidate(c2, unrelatedEvents, listOf(c1, c2)))

        // Directly claimed by mounted landing_submit_candidate -> ZERO duplicate
        val directEvents = submitToolEvents(10L, "call-2", "cand-2")
        assertNull(InlineLandingCalls.unanchoredLiveCandidate(c2, directEvents, listOf(c1, c2)))

        // Claimed via catchUpFromId ancestor C1 -> ZERO duplicate
        val ancestorEvents = submitToolEvents(10L, "call-1", "cand-1")
        assertNull(InlineLandingCalls.unanchoredLiveCandidate(c2, ancestorEvents, listOf(c1, c2)))

        // Claimed via server lineageByAncestor map even if C1 not in candidates list -> ZERO duplicate
        assertNull(InlineLandingCalls.unanchoredLiveCandidate(c2, ancestorEvents, listOf(c2), mapOf("cand-1" to c2)))

        // Settled candidate never renders at tail
        assertNull(InlineLandingCalls.unanchoredLiveCandidate(settled, emptyList(), listOf(settled)))
    }

    @Test fun exchangeFoldAndStepsExemptLandingSubmitCandidateToolCalls() {
        val delivery = buildJsonObject {
            put("text", "From Orbit · task finished")
            putJsonObject("coordinatorDelivery") {
                put("kind", "EVIDENCE_SUBMITTED")
                putJsonObject("task") { put("id", "0195c0de-0000-7000-8000-000000000011"); put("title", "Task A") }
                put("revision", 1)
                put("count", JsonNull)
                put("deliveredAt", "2026-12-11T04:00:00Z")
            }
        }
        val turn1 = listOf(
            RunEvent("user", 1L, delivery, "turn-1"),
        ) + submitToolEvents(2L, "call-submit", "cand-1") + listOf(
            RunEvent("assistant", 4L, buildJsonObject { put("text", "Submitted landing candidate.") }, "turn-1"),
            RunEvent("turn_end", 5L, buildJsonObject {}, "turn-1"),
        )
        val turn2 = listOf(
            RunEvent("user", 6L, buildJsonObject { put("text", "Thanks") }, "turn-2"),
            RunEvent("assistant", 7L, buildJsonObject { put("text", "Standing by.") }, "turn-2"),
            RunEvent("turn_end", 8L, buildJsonObject {}, "turn-2"),
        )

        val rawRows = transcriptRows(turn1 + turn2)
        val grouped = Steps.group(rawRows)
        // landing_submit_candidate must NOT be collapsed into a Steps group
        assertTrue(grouped.any { it.event.type == "tool_use" && it.steps.isEmpty() && it.event.fields["name"]?.jsonPrimitive?.content == "mcp__orbit__landing_submit_candidate" })

        val folded = ExchangeFold.fold(grouped)
        // Turn 1 with landing_submit_candidate must NOT be folded into orbit_exchanges
        assertTrue(folded.none { it.event.type == ExchangeFold.TYPE })
        assertTrue(folded.any { it.event.type == "tool_use" && it.event.fields["name"]?.jsonPrimitive?.content == "mcp__orbit__landing_submit_candidate" })
    }

    @Test fun needsYouAndCardFocusSurfaceAwaitingOwnerLandingCandidate() {
        val awaitingOpenItems = buildJsonObject {
            putJsonArray("needsYou") {
                addJsonObject {
                    put("itemId", "cand-await-1")
                    put("kind", "PROMOTION_APPROVAL")
                    put("title", "Approve landing into main (1 task)")
                    put("since", "2026-12-11T04:20:00Z")
                    put("landingCandidateId", "cand-await-1")
                }
            }
            putJsonObject("awaitingLandingCandidate") {
                put("id", "cand-await-1")
                put("projectId", "proj-1")
                put("state", "AWAITING_OWNER")
                put("upstreamRef", "refs/heads/main")
                put("candidateTreeSha", "abcdef1234567")
                put("policyRevision", 2)
                putJsonArray("sourceTaskIds") { add("t1") }
                put("createdAt", "2026-12-11T04:15:00Z")
            }
        }
        val items = NeedsYouLogic.ownerItems(awaitingOpenItems.getValue("needsYou").jsonArray.map { it.jsonObject })
        assertEquals("cand-await-1", items.single().landingCandidateId)
        assertEquals("landing:cand-await-1", NeedsYouLogic.cardKey(items.single()))
        assertEquals("promotion:", NeedsYouLogic.cardKey(OwnerItem("legacy", "PROMOTION_APPROVAL", "", "")))
        assertTrue(CardFocus.matches("landing:cand-await-1", "landing:cand-await-1"))
        assertFalse(CardFocus.matches("landing:cand-await-1", "landing:cand-other"))

        val snapshot = SessionSnapshot(
            detail = buildJsonObject { put("id", "sess-coord"); put("projectId", "proj-1") },
            approvals = emptyList(),
            queuedTurns = emptyList(),
            background = emptyList(),
            standing = mapOf(
                "project" to buildJsonObject { put("id", "proj-1"); put("status", "OPEN") },
                "openItems" to awaitingOpenItems,
            ),
        )
        val below = NeedsYouLogic.belowRows("sess-coord", snapshot)
        assertTrue(below.any { it.rowId == "landing:cand-await-1" })

        val coordinatorHeld = JsonObject(awaitingOpenItems + ("awaitingLandingCandidate" to JsonObject(
            awaitingOpenItems.getValue("awaitingLandingCandidate").jsonObject +
                ("reviewHolder" to JsonPrimitive(LandingReviewHolders.COORDINATOR)),
        )))
        val handlingSnapshot = snapshot.copy(standing = snapshot.standing + ("openItems" to coordinatorHeld))
        assertFalse(NeedsYouLogic.belowRows("sess-coord", handlingSnapshot).any { it.rowId == "landing:cand-await-1" })
    }
}
