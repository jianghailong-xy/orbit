package io.orbitd.android.core.landing

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Unit tests for Phase 3 Agent-First Landing DTOs, owner requests, Start Card serialization,
 *  candidate LandingFixTurns parsing, and English-only copy enforcement. */
class LandingPolicyModelsTest {
    @Test fun landingPolicyDecodesSealedAndLegacyCompatPayloads() {
        val raw = """{
            "id":"pol-1","projectId":"proj-1","upstreamRef":"refs/heads/main","pendingUpstreamRef":null,
            "authority":"AUTOMATIC","policyText":"Batch UI tasks. Verify typecheck + browser visual check.",
            "hardGuardrails":[{"kind":"REQUIRE_GITHUB_PR"},{"kind":"SHELL","name":"Copy check","command":"npx vitest run copyLanguage.test.ts","cwd":"src/web","expectedExitCode":0}],
            "legacyMergeCheckGuardrail":null,"policyRevision":3,"confirmedAt":"2026-12-07T08:00:00.000Z","confirmedByUserId":"u1","updatedAt":"2026-12-07T08:05:00.000Z"
        }"""
        val policy = Wire.decode(raw.encodeToByteArray(), ProjectLandingPolicy.serializer())
        assertEquals("main", policy.targetBranch)
        assertTrue(policy.isAutomatic)
        assertTrue(policy.isConfirmed)
        assertTrue(policy.hasRequireGithubPr)
        assertEquals(1, policy.shellGuardrails.size)
        assertEquals(2, policy.effectiveGuardrailCount)
        assertEquals(3, policy.policyRevision)

        val patch = UpdateProjectLandingPolicyBody(
            upstreamRef = "refs/heads/trunk",
            authority = LandingAuthorities.ASK_OWNER,
            policyText = "Updated rules",
            hardGuardrails = listOf(HardGuardrailSpec.requireGithubPr(), HardGuardrailSpec.shell("Smoke", "make smoke")),
        ).toJson()
        assertEquals("refs/heads/trunk", patch.text("upstreamRef"))
        assertEquals("ASK_OWNER", patch.text("authority"))
        assertEquals("Updated rules", patch.text("policyText"))
        assertEquals(2, (patch["hardGuardrails"] as JsonArray).size)
    }

    @Test fun landingCandidatePlanAndStepsDecodeMixedModalitiesAndQuietLiveness() {
        val raw = """{
            "projectId":"proj-1",
            "candidates":[{
                "id":"cand-1","projectId":"proj-1","codebaseId":"cb-1","landingId":"land-1","landingSessionId":"sess-land-1",
                "serialKey":"repo#refs/heads/main","policyRevision":2,"upstreamRef":"refs/heads/main",
                "sourceTaskIds":["t1","t2","t3","t4"],
                "sourceCommits":[{"taskId":"t1","sha":"aaaa1111","ref":"refs/heads/project/ui"}],
                "baseSha":"9a21d0c1234567890","candidateCommitSha":"3f1c2a91234567890","candidateTreeSha":"5e5bfca1234567890",
                "candidateRef":"refs/heads/orbit/candidate/cand-1","state":"VERIFYING","failureCode":null,
                "catchUpFromId":"cand-0","catchUpAttempt":1,"policySessionId":"sess-pol-1","policyRetryCount":0,
                "gateVerdict":null,"gateSummary":null,"pullRequestId":null,"landedSha":null,
                "quiet":true,"quietSeconds":960,"createdAt":"2026-12-07T14:10:00.000Z","settledAt":null,
                "plan":{
                    "id":"plan-1","candidateId":"cand-1","candidateCommitSha":"3f1c2a91234567890","candidateTreeSha":"5e5bfca1234567890",
                    "riskLevel":"MEDIUM","rationale":"14 files changed in src/web/ and docs/.",
                    "staticDiffFindings":["No lock-unsafe migrations"],
                    "wikiSourcesUsed":[{"wikiId":"w1","title":"Web test guide","verified":true}],
                    "explicitlySkipped":[{"checkName":"Full Postgres / API suite (~75m)","reason":"no files touched in src/apiserver/ or prisma/."}],
                    "requiresOwnerNote":null,"createdAt":"2026-12-07T14:10:10.000Z",
                    "steps":[
                        {"id":"s1","planId":"plan-1","candidateId":"cand-1","stageIndex":0,"kind":"SHELL","name":"Web typecheck","why":"TS changed","spec":{"kind":"SHELL","id":"s1","name":"Web typecheck","command":"tsc --noEmit","why":"TS changed"},"fromHardGuardrail":false,"status":"PASSED","integrationJobId":"j1","exitCode":0,"summary":"0 errors","evidenceFileIds":[],"startedAt":"2026-12-07T14:10:11.000Z","finishedAt":"2026-12-07T14:10:45.000Z"},
                        {"id":"s2","planId":"plan-1","candidateId":"cand-1","stageIndex":1,"kind":"AGENT_CHECK","name":"Browser visual check","why":"UI touched","spec":{"kind":"AGENT_CHECK","id":"s2","name":"Browser visual check","mode":"BROWSER_VISUAL","instructions":"Verify layout","expectedEvidence":"Screenshots","why":"UI touched"},"fromHardGuardrail":false,"status":"RUNNING","verifierSessionId":"sess-ver-1","evidenceFileIds":["file-1","file-2"],"quiet":true,"quietSeconds":960,"startedAt":"2026-12-07T14:10:46.000Z","finishedAt":null}
                    ]
                }
            }]
        }"""
        val response = Wire.decode(raw.encodeToByteArray(), ProjectLandingsResponse.serializer())
        assertEquals(1, response.candidates.size)
        val c = response.candidates.single()
        assertEquals("main", c.targetBranch)
        assertEquals(4, c.taskCount)
        assertEquals("5e5bfca", c.shortTreeSha)
        assertTrue(c.isCatchUp)
        assertTrue(c.isQuiet)
        assertEquals(2, c.plan!!.steps.size)
        assertTrue(c.plan!!.steps[0].isShell && c.plan!!.steps[0].isPassed)
        assertTrue(c.plan!!.steps[1].isAgentCheck && c.plan!!.steps[1].isRunning && c.plan!!.steps[1].isQuiet)
        assertEquals(1, c.plan!!.explicitlySkipped.size)
        assertEquals(1, c.plan!!.verifiedWikiSources.size)
    }

    @Test fun landingPolicyChangeOwnerRequestParsesPayloadAndWords() {
        val json = """{
            "id":"req-pol-1","kind":"LANDING_POLICY_CHANGE","state":"PENDING",
            "title":"Update landing policy for “Payments”?",
            "why":"Require migration dry-run on schema edits.",
            "projectId":"proj-1","askedBySessionId":"sess-coord",
            "payload":{
                "projectId":"proj-1","basePolicyRevision":2,
                "previousPolicyText":"Run web checks.",
                "proposedPolicyText":"Run web checks and migration dry-run.",
                "proposedAuthority":"ASK_OWNER",
                "proposedHardGuardrails":[{"kind":"REQUIRE_GITHUB_PR"}],
                "reason":"Require migration dry-run on schema edits."
            },
            "createdAt":"2026-12-07T10:00:00.000Z"
        }"""
        val req = Wire.decode(json.encodeToByteArray(), OwnerRequest.serializer())
        assertTrue(OwnerRequests.LANDING_POLICY_CHANGE in OwnerRequests.kinds)
        assertEquals(LandingPolicyCopy.changeTag, OwnerRequests.kindTag(req.kind))
        assertEquals(LandingPolicyCopy.changePrimary, OwnerRequests.primary(req.kind))
        assertEquals("Review", OwnerRequests.pushAction(req.kind))
        val facts = LandingPolicyChangeFacts.of(req)!!
        assertEquals(2, facts.basePolicyRevision)
        assertEquals("Run web checks.", facts.previousPolicyText)
        assertEquals("Run web checks and migration dry-run.", facts.proposedPolicyText)
        assertEquals("ASK_OWNER", facts.proposedAuthority)
        assertEquals(1, facts.proposedHardGuardrails?.size)
        assertEquals(LandingPolicyCopy.changeAppliedOutcome, OwnerRequests.outcomeLine(req.copy(state = "DONE"), ""))
    }

    @Test fun cardRequestsStartSerializesLandingPolicyInput() {
        val row = Json.parseToJsonElement("""{
            "itemId":"item-1","kind":"START_REQUEST",
            "startRequest":{
                "settings":{"line":"PROJECT_BRANCH","maxConcurrentTasks":3,"mergeCheckCommand":null},
                "why":"Ready","criteriaDigest":"seal-123"
            }
        }""").jsonObject
        val card = InteractionCard("start:item-1", CardFamily.START, "Start this project?", row, "s1", "proj-1", "item-1", "b1", listOf(CardVerb.START))
        val policyInput = ProjectLandingPolicyInput(
            upstreamRef = "refs/heads/main",
            authority = LandingAuthorities.AUTOMATIC,
            policyText = "Verify web typecheck and browser visual check.",
            hardGuardrails = listOf(HardGuardrailSpec.requireGithubPr()),
        )
        val req = CardRequests.build(
            card,
            CardVerb.START,
            CardInput(settings = ProjectStartSettings("PROJECT_BRANCH", 3, null, landingPolicy = policyInput)),
        )
        val body = Json.parseToJsonElement(req.body!!.decodeToString()).jsonObject
        val lp = body.obj("landingPolicy")!!
        assertEquals("refs/heads/main", lp.text("upstreamRef"))
        assertEquals("AUTOMATIC", lp.text("authority"))
        assertEquals("Verify web typecheck and browser visual check.", lp.text("policyText"))
        assertEquals(1, (lp["hardGuardrails"] as JsonArray).size)
    }

    @Test fun landingFixTurnsParsesCandidateAgentCheckFailureAndScreenshots() {
        val message = """
            Orbit could not land your work for "Web Settings & Start UI" into main (candidate 35Cand001).

            Failing runtime verifier check(s):
            - Browser visual check · Mobile 375px (FAILED): Horizontal overflow on policy box (+28px) in LandingPolicyCard.

            Copied verifier evidence attached to this turn (readable via file_fetch):
            - mobile-375px-overflow.png — Annotated failing element attached to fix turn (image/png, fileId: 35FileShot1, step: Browser visual check · Mobile 375px)

            Nothing was merged. main is unchanged.

            Fix it on your own branch, in this checkout:
            1. Address the failure above and verify your fix locally.
            2. Commit your fix, then end your turn.

            Orbit will automatically stage your new commit and create the next landing candidate generation. Do not push main.
            If this is not yours to fix, end your turn without committing and say why; the project coordinator will take over.
            The full record: landing 35LandSess1.
        """.trimIndent()
        val parsed = LandingFixTurns.parse(message)!!
        assertEquals("AGENT_CHECK_FAILED", parsed.state)
        assertTrue(parsed.isAgentCheckFailure)
        assertEquals("35Cand001", parsed.candidateId)
        assertEquals("main", parsed.target)
        assertEquals("35LandSess1", parsed.landingSessionId)
        assertEquals(1, parsed.agentChecks.size)
        assertEquals("Browser visual check · Mobile 375px", parsed.agentChecks[0].name)
        assertTrue(parsed.agentChecks[0].summary.contains("+28px"))
        assertEquals(1, parsed.evidenceFiles.size)
        assertEquals("mobile-375px-overflow.png", parsed.evidenceFiles[0].name)
        assertEquals("35FileShot1", parsed.evidenceFiles[0].fileId)
        assertEquals("image/png", parsed.evidenceFiles[0].mimeType)
        assertEquals(2, parsed.steps.size)
    }

    @Test fun allNewLandingCopyIsStrictlyEnglish() {
        val cjk = Regex("[\\u4E00-\\u9FFF\\u3400-\\u4DBF]")
        fun checkStrings(owner: Any) {
            owner.javaClass.declaredFields.forEach { field ->
                field.isAccessible = true
                val value = runCatching { field.get(owner) }.getOrNull() as? String ?: return@forEach
                assertFalse("${owner.javaClass.simpleName}.${field.name} contains non-English CJK: $value", cjk.containsMatchIn(value))
            }
        }
        checkStrings(LandingPolicyCopy)
        checkStrings(LandingCandidateCopy)
    }

    @Test fun phase1ActiveCandidateOpenItemsAndLineageDecodeCleanly() {
        val integrationJson = Json.parseToJsonElement("""{
            "line":"MAIN","ref":"main","activeJobCount":1,
            "activeCandidate":{
                "candidateId":"cand-live-1","state":"VERIFYING","upstreamRef":"main",
                "taskCount":3,"startedAt":"2026-12-11T04:00:00.000Z",
                "stepProgress":{"completed":1,"total":2},"quiet":true,"quietSeconds":1200
            }
        }""").jsonObject
        val active = ProjectListActiveCandidate.fromIntegration(integrationJson)!!
        assertEquals("cand-live-1", active.candidateId)
        assertEquals(LandingCandidateStates.VERIFYING, active.state)
        assertEquals("main", active.targetBranch)
        assertEquals(3, active.taskCount)
        assertEquals(1, active.stepProgress?.completed)
        assertEquals(2, active.stepProgress?.total)
        assertTrue(active.quiet)
        assertEquals(1200, active.quietSeconds)
        assertTrue(active.isMoving)
        assertTrue(active.isLive)
        assertFalse(active.isTerminal)
        assertFalse(active.isAwaitingOwner)

        val landingsRaw = """{
            "projectId":"proj-1",
            "landingPolicy":{"policyRevision":4,"authority":"ASK_OWNER","policyText":"Verify UI","hardGuardrails":[],"upstreamRef":"refs/heads/main","confirmedAt":"2026-12-10T01:00:00.000Z","updatedAt":"2026-12-10T01:00:00.000Z"},
            "candidates":[{"id":"cand-1","projectId":"proj-1","state":"SUPERSEDED","upstreamRef":"refs/heads/main","createdAt":"2026-12-11T04:00:00.000Z"}],
            "latestInLineage":{"id":"cand-2","projectId":"proj-1","state":"AWAITING_OWNER","upstreamRef":"refs/heads/main","catchUpFromId":"cand-1","catchUpAttempt":1,"createdAt":"2026-12-11T04:05:00.000Z"}
        }"""
        val landings = Wire.decode(landingsRaw.encodeToByteArray(), ProjectLandingsResponse.serializer())
        assertTrue(landings.landingPolicy!!.isConfirmed)
        assertNull(landings.activeCandidate)
        assertEquals("cand-2", landings.latestInLineage?.id)
        assertEquals("cand-2", landings.resolvedCandidate?.id)

        val submitRaw = """{"projectId":"proj-9","candidateId":"cand-9","landingId":"land-9","landingSessionId":"sess-9","upstreamRef":"refs/heads/main","policyRevision":2,"state":"PREPARING","sourceTaskIds":["t1"]}"""
        val submitted = SubmitLandingCandidateResponse.decode(submitRaw)!!
        assertEquals("proj-9", submitted.projectId)
        assertEquals("cand-9", submitted.candidateId)

        val openItems = Json.parseToJsonElement("""{
            "needsYou":[{"itemId":"cand-2","kind":"PROMOTION_APPROVAL","landingCandidateId":"cand-2","promotionId":null,"actions":["REVIEW"]}],
            "awaitingLandingCandidate":{"id":"cand-2","projectId":"proj-1","state":"AWAITING_OWNER","upstreamRef":"refs/heads/main","candidateTreeSha":"abcdef123456","policyRevision":4,"sourceTaskIds":["t1","t2"],"createdAt":"2026-12-11T04:05:00.000Z"}
        }""").jsonObject
        val awaiting = ProjectOpenItemLandings.awaitingLandingCandidate(openItems)!!
        assertEquals("cand-2", awaiting.id)
        assertTrue(awaiting.isAwaitingOwner)
        assertEquals("cand-2", ProjectOpenItemLandings.landingCandidateId(openItems.objects("needsYou").single()))
    }

    /** The conversation's capsule counts a landing only while it waits on the owner's own press (OrbitKit `waitsOnOwner`). */
    @Test fun waitsOnOwnerOnlyWhileTheOwnerHasSomethingToPress() {
        val waiting = ProjectLandingCandidate(id = "w", state = LandingCandidateStates.AWAITING_OWNER, reviewHolder = "OWNER")
        assertTrue(waiting.waitsOnOwner)
        assertFalse("Nothing to press yet", waiting.copy(state = LandingCandidateStates.VERIFYING).waitsOnOwner)
        assertFalse("The owner already approved it", waiting.copy(approvalQueued = true).waitsOnOwner)
        assertFalse("The coordinator holds it", waiting.copy(reviewHolder = LandingReviewHolders.COORDINATOR).waitsOnOwner)
        assertFalse(waiting.copy(ownerActions = LandingCandidateOwnerActions(merge = false, decline = false)).waitsOnOwner)
    }

    @Test fun landingPolicyChangeCardFoldsLongTextsOnly() {
        assertFalse(LandingPolicyCopy.policyTextFolds("Verify: (1) lint passes; (2) unit tests pass."))
        assertTrue(LandingPolicyCopy.policyTextFolds("x".repeat(321)))
        assertTrue(LandingPolicyCopy.policyTextFolds((1..7).joinToString("\n") { "$it." }))
        assertFalse(LandingPolicyCopy.reasonFolds("b.spec.ts already fails on main."))
        assertTrue(LandingPolicyCopy.reasonFolds("The landing failed six times. ".repeat(10)))
        assertTrue(LandingPolicyCopy.reasonFolds("a\nb\nc\nd\ne"))
        assertEquals("Show more", LandingPolicyCopy.changeShowMore)
        assertEquals("Show less", LandingPolicyCopy.changeShowLess)
    }

    /** Every word set renders in Chinese from the catalog, while the English objects keep the English the tests above hold. */
    @Test fun theWordSetsRenderInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val policy = LandingPolicyWords(zh)
        val review = LandingOwnerReviewWords(zh)
        val card = LandingCandidateWords(zh)
        assertEquals(zh.t(Projects.landingSettingsSection), policy.sectionTitle)
        assertEquals(zh.t(Projects.landingIntoBranch, mapOf("branch" to "main")), policy.intoTarget("main"))
        assertEquals(zh.t(Projects.landingSettingsHardGuardrailsCount, mapOf("count" to 3)), policy.guardrailSummary(3, false))
        assertEquals(zh.t(Projects.landingSettingsOneLegacy), policy.guardrailSummary(1, true))
        assertEquals(zh.t(Projects.startBarConfirmsPolicy, mapOf("count" to 3)), policy.startFooterCriteriaAndPolicy(3))
        assertEquals(zh.t(Projects.landingChangePrimary), policy.changePrimary)
        assertEquals(zh.t(Projects.landingReviewChecksDone, mapOf("count" to 2, "sha" to "abc1234")), review.checksDone(2, "abc1234"))
        assertEquals(zh.t(Projects.landingReviewFailsSameOnMainShaDetail, mapOf("sha" to "abc1234", "detail" to "x")), review.failsSameOnMain("abc1234", "x"))
        assertEquals(zh.t(Projects.landingReviewDeclineReason, mapOf("reason" to zh.t(Projects.landingReviewDeclineNeedsChanges), "note" to "Wait")),
            review.recordedReason(LandingDeclineKind.NEEDS_CHANGES.reason("Wait")))
        assertEquals("Needs changes: Wait", LandingDeclineKind.NEEDS_CHANGES.reason("Wait"))
        assertEquals("Needs changes: Wait", LandingOwnerReviewCopy.recordedReason("Needs changes: Wait"))
        assertEquals(zh.t(Projects.landingCardLandingInto, mapOf("branch" to "main", "count" to 1)), card.landingInto("main", 1))
        assertEquals(zh.t(Projects.landingCardLandedIntoBranchSha, mapOf("branch" to "main", "sha" to "abc1234")), card.landedInto("main", "abc1234", 0))
        assertEquals(zh.t(Projects.landingStateVerifying), card.statePill(LandingCandidateStates.VERIFYING))
        assertEquals(zh.t(Projects.landingCardQueuedToLand), card.statePill(LandingCandidateStates.QUEUED_TO_LAND))
        assertEquals(zh.t(Projects.landingCardQueuedToLandPos, mapOf("position" to "2")), card.queuedToLandPos(2))
        assertEquals(zh.t(Projects.landingCardQueuedToLandPriorityPos, mapOf("position" to "1")), card.queuedToLandPos(1, priority = true))
        assertEquals(zh.t(Projects.landingCardApprovedQueuedPos, mapOf("position" to "2")), card.approvedQueuedPos(2))
        assertEquals(zh.t(Projects.landingCardFastCarriedOntoRebased, mapOf("branch" to "main", "from" to "1111111", "to" to "2222222")),
            card.fastCarriedOnto("main", "1111111", "2222222"))
        assertEquals(zh.t(Projects.landingCardFastCarriedStepDetail, mapOf("sha" to "1111111")), card.fastCarriedStepDetail("1111111"))
        assertEquals(zh.t(Projects.landingCardApprovalCarriedDigest, mapOf("digest" to "abcdef01")), card.approvalCarried("abcdef01"))
        assertEquals("landing_submit_candidate", card.toolLabel)
        for ((english, chinese) in listOf(LandingPolicyCopy.sectionTitle to policy.sectionTitle, LandingOwnerReviewCopy.declineTitle to review.declineTitle,
                LandingCandidateCopy.gatePassed to card.gatePassed, LandingCandidateCopy.landedInto("main", null, 0) to card.landedInto("main", null, 0),
                LandingCandidateCopy.fastCarriedRationale to card.fastCarriedRationale)) {
            assertNotEquals(english, chinese)
        }
        // The English objects: what the English UI drew before.
        assertEquals("Landed into main", LandingCandidateCopy.landedInto("main", null, 0))
        assertEquals("Landed into main · abc1234", LandingCandidateCopy.landedInto("main", "abc1234", 0))
        assertEquals("Landing into main", LandingCandidateCopy.landingInto("main", 0))
        assertEquals("1 legacy", LandingPolicyCopy.guardrailSummary(1, true))
        assertEquals("Superseded", LandingCandidateCopy.statePill(LandingCandidateStates.SUPERSEDED))
        assertEquals("Exit 2 on this tree · checking whether main fails the same way…", LandingOwnerReviewCopy.checkingMain(2))
        assertEquals("Fixing “lint”, then submits a new landing · 2 checks still to run", LandingOwnerReviewCopy.agentsFixingLine("lint", 2))
        assertEquals("Smart Catch-Up: main advanced during verification (cycle 2 of 3). Rebased onto the new tip and ran an incremental delta plan.",
            LandingCandidateCopy.catchUpBanner(2, "main"))
        assertEquals("0.5 CPU", LandingCandidateCopy.sandboxCpu(0.5))
        assertEquals("2 CPU", LandingCandidateCopy.sandboxCpu(2.0))
    }

    @Test fun queuedToLandAndFastCarriedDecodeAndFormat() {
        val raw = """{
            "id":"cand-q2","projectId":"proj-1","upstreamRef":"refs/heads/main","state":"QUEUED_TO_LAND",
            "queuedToLandAt":"2026-12-22T12:00:00.000Z","queuePosition":2,"queueLength":3,"queuedBy":"OWNER",
            "fastCarried":true,"fastCarryFromBaseSha":"1111111222222233333333444444445555555566",
            "candidatePatchDigest":"abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
            "approvalCarried":true,"createdAt":"2026-12-22T12:00:00.000Z",
            "plan":{
                "id":"p1","candidateId":"cand-q2","riskLevel":"LOW","rationale":"disjoint",
                "steps":[{"id":"s1","planId":"p1","candidateId":"cand-q2","stageIndex":0,"kind":"SHELL","name":"Unit tests","status":"FAST_CARRIED","originalReceiptBaseSha":"1111111222222233333333444444445555555566"}]
            }
        }"""
        val c = ProjectLandingCandidate.decode(Json.parseToJsonElement(raw).jsonObject)!!
        assertTrue(c.isQueuedToLand)
        assertTrue(c.fastCarried)
        assertTrue(c.approvalCarried)
        assertEquals(2, c.queuePosition)
        assertEquals(3, c.queueLength)
        assertEquals("OWNER", c.queuedBy)
        assertTrue(c.plan!!.steps.single().isFastCarried)
        assertTrue(c.plan!!.steps.single().isPassed)
        assertFalse(c.waitsOnOwner)
        assertEquals("Queued to land (#2)", LandingCandidateCopy.queuedToLandPos(2))
        assertEquals("Queued to land (#1 · priority)", LandingCandidateCopy.queuedToLandPos(1, priority = true))
        assertEquals("Approved · Queued (#2)", LandingCandidateCopy.approvedQueuedPos(2))
        assertEquals("Fast-carried onto main · rebased 1111111 → 2222222", LandingCandidateCopy.fastCarriedOnto("main", "1111111", "2222222"))
        assertEquals("Carried from verified receipt on 1111111", LandingCandidateCopy.fastCarriedStepDetail("1111111"))
        assertEquals("Owner approval carried · patch unchanged (abcdef01)", LandingCandidateCopy.approvalCarried("abcdef01"))
    }
}
