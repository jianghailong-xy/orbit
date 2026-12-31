import Foundation
import XCTest
@testable import OrbitKit

/// Agent-First Landing (Phase 3b Apple): verifies models, wire codecs, all new English copy
/// constants (§11.1–11.4), Start Card landing policy rows, inline Coordinator chat parsing,
/// upgraded LandingFixCard parsing (including annotated AGENT_CHECK evidence), and SwiftUI wiring.
final class LandingPolicyTests: XCTestCase {

    private func appSource(_ relative: String) throws -> String {
        let path = "src/macos/OrbitApp/Sources/OrbitApp/\(relative)"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("Missing \(path)")
        return ""
    }

    // MARK: 1. Models & Decoding

    func testReviewHolderDecodesWithoutBreakingOlderReceipts() throws {
        let cases: [(String, LandingReviewHolder?)] = [
            (#"{"reviewHolder":"COORDINATOR"}"#, .coordinator),
            (#"{"reviewHolder":"OWNER"}"#, .owner),
            (#"{"reviewHolder":null}"#, nil),
            (#"{"reviewHolder":"FUTURE_HOLDER"}"#, nil),
            ("{}", nil)
        ]
        for (json, expected) in cases {
            let candidate = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data(json.utf8))
            XCTAssertEqual(candidate.reviewHolder, expected)
        }
    }

    func testNoResultLineFollowsStageAndReviewHolder() {
        let verifying = ProjectLandingCandidate(id: "verifying", state: .verifying)
        let coordinator = ProjectLandingCandidate(id: "coordinator", state: .awaitingOwner, reviewHolder: .coordinator)
        let owner = ProjectLandingCandidate(id: "owner", state: .awaitingOwner, reviewHolder: .owner)
        let unassigned = ProjectLandingCandidate(id: "unassigned", state: .awaitingOwner)
        let settled = ProjectLandingCandidate(id: "settled", state: .failed, reviewHolder: .coordinator)
        for status in [LandingPlanStepStatus.needsOwner, .inconclusive] {
            let step = ProjectLandingPlanStep(id: "check", kind: .agentCheck, name: "Check", status: status)
            for hasCoordinator in [false, true] {
                XCTAssertEqual(InlineLandingCopy.noResultLine(for: step, candidate: verifying, hasCoordinator: hasCoordinator),
                               hasCoordinator ? "No result from the verifier yet" : nil)
                XCTAssertEqual(InlineLandingCopy.noResultLine(for: step, candidate: coordinator, hasCoordinator: hasCoordinator),
                               "No result from the verifier · the coordinator is handling it")
                for candidate in [owner, unassigned, settled] {
                    XCTAssertNil(InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator))
                }
            }
        }
        let shell = ProjectLandingPlanStep(id: "shell", kind: .shell, name: "Shell", status: .needsOwner)
        let failed = ProjectLandingPlanStep(id: "failed", kind: .agentCheck, name: "Failed", status: .failed)
        for step in [shell, failed] {
            XCTAssertNil(InlineLandingCopy.noResultLine(for: step, candidate: coordinator, hasCoordinator: true))
        }
    }

    func testEvidenceMergesFilesOfEachStepAndHidesCoordinatorEvidence() {
        let first = ProjectLandingPlanStep(id: "first", kind: .agentCheck, name: "First", status: .inconclusive,
                                          summary: "Same caption", evidenceFileIds: ["a", "b", "a", ""])
        let second = ProjectLandingPlanStep(id: "second", kind: .agentCheck, name: "Second", status: .passed,
                                           summary: "Same caption", evidenceFileIds: ["a"])
        let empty = ProjectLandingPlanStep(id: "empty", kind: .agentCheck, name: "Empty")
        let plan = ProjectLandingPlan(id: "plan", steps: [first, second, empty])
        let owner = ProjectLandingCandidate(id: "owner", state: .awaitingOwner, reviewHolder: .owner, plan: plan)
        let verifying = ProjectLandingCandidate(id: "verifying", state: .verifying, plan: plan)
        let coordinator = ProjectLandingCandidate(id: "coordinator", state: .awaitingOwner,
                                                 reviewHolder: .coordinator, plan: plan)
        let items = InlineLandingCopy.evidenceItems(for: owner, hasCoordinator: true)
        XCTAssertEqual(items.map(\.stepId), ["first", "second"])
        XCTAssertEqual(items.map(\.fileIds), [["a", "b"], ["a"]])
        XCTAssertEqual(items.map(\.caption), ["Same caption", "Same caption"])
        XCTAssertEqual(items.map(\.isFailure), [true, false])
        XCTAssertEqual(InlineLandingCopy.evidenceItems(for: verifying, hasCoordinator: true), Array(items.dropFirst()))
        XCTAssertEqual(InlineLandingCopy.evidenceItems(for: coordinator, hasCoordinator: true), Array(items.dropFirst()))
        XCTAssertEqual(InlineLandingCopy.evidenceItems(for: verifying, hasCoordinator: false), items)
    }

    func testShellStepSandboxDecodesAndDrivesBadgeCopyAndFailureTitle() throws {
        let custom = try JSONDecoder().decode(LandingPlanStepSpec.self, from: Data("""
        {"kind":"SHELL","id":"s1","name":"Integration tests","command":"npm run test:integration",
         "sandbox":{"image":"ghcr.io/acme/ci-node:22-bookworm","cpu":2}}
        """.utf8))
        let sandbox = try XCTUnwrap(custom.sandbox)
        XCTAssertEqual(sandbox, LandingStepSandbox(image: "ghcr.io/acme/ci-node:22-bookworm", cpu: 2))
        XCTAssertEqual(InlineLandingCopy.sandboxDetail(sandbox), "ci-node:22-bookworm · 2 CPU")
        XCTAssertEqual(InlineLandingCopy.sandboxHelp(sandbox),
                       "Runs in a fresh Orbit sandbox: ghcr.io/acme/ci-node:22-bookworm · 2 CPU")

        let plain = try JSONDecoder().decode(LandingPlanStepSpec.self, from: Data("""
        {"kind":"SHELL","name":"Unit tests","command":"npm test","sandbox":{}}
        """.utf8))
        XCTAssertEqual(plain.sandbox, LandingStepSandbox())
        XCTAssertNil(InlineLandingCopy.sandboxDetail(LandingStepSandbox()))
        XCTAssertEqual(InlineLandingCopy.sandboxHelp(LandingStepSandbox()), "Runs in a fresh Orbit sandbox (default image).")
        XCTAssertEqual(InlineLandingCopy.sandboxDetail(LandingStepSandbox(cpu: 0.5)), "0.5 CPU")
        XCTAssertEqual(InlineLandingCopy.sandboxDetail(LandingStepSandbox(kind: "macos")), "macOS")
        XCTAssertEqual(InlineLandingCopy.sandboxHelp(LandingStepSandbox(kind: "windows")), "Runs in a fresh Orbit sandbox: Windows")

        let host = try JSONDecoder().decode(LandingPlanStepSpec.self, from: Data("""
        {"kind":"SHELL","name":"Typecheck","command":"npm run typecheck"}
        """.utf8))
        XCTAssertNil(host.sandbox)

        XCTAssertEqual(InlineLandingCopy.blockedTitle(agentCheckFailed: false, failureCode: "STEP_SANDBOX_FAILED"),
                       "Landing blocked · Sandbox couldn't run a check")
        XCTAssertEqual(InlineLandingCopy.blockedTitle(agentCheckFailed: false, failureCode: "CHECK_FAILED"), "Landing blocked")
        XCTAssertEqual(InlineLandingCompact.compactTitle(branch: "main", taskCount: 1, state: .failed,
                                                        agentCheckFailed: false, failureCode: "STEP_SANDBOX_FAILED"),
                       "Landing blocked · Sandbox couldn't run a check")
    }


    func testProjectLandingPolicyDecodesSealedAndLegacyGuardrail() throws {
        let json = """
        {
          "id": "pol-1",
          "projectId": "proj-1",
          "upstreamRef": "refs/heads/main",
          "pendingUpstreamRef": null,
          "authority": "AUTOMATIC",
          "policyText": "Run web typecheck and visual check.",
          "hardGuardrails": [
            { "kind": "REQUIRE_GITHUB_PR" },
            { "kind": "SHELL", "name": "Copy check", "command": "npx vitest run copyLanguage.test.ts", "cwd": "src/web", "expectedExitCode": 0 }
          ],
          "legacyMergeCheckGuardrail": { "kind": "SHELL", "name": "Legacy merge check", "command": "bash scripts/merge-check.sh" },
          "policyRevision": 3,
          "confirmedAt": "2026-12-07T08:00:00.000Z",
          "confirmedByUserId": "user-1",
          "updatedAt": "2026-12-07T09:00:00.000Z"
        }
        """
        let policy = try JSONDecoder().decode(ProjectLandingPolicy.self, from: Data(json.utf8))
        XCTAssertEqual(policy.id, "pol-1")
        XCTAssertEqual(policy.projectId, "proj-1")
        XCTAssertEqual(policy.upstreamRef, "refs/heads/main")
        XCTAssertEqual(policy.authority, .automatic)
        XCTAssertEqual(policy.policyRevision, 3)
        XCTAssertTrue(policy.isConfirmed)
        XCTAssertEqual(policy.hardGuardrails.count, 2)
        XCTAssertEqual(policy.hardGuardrails[0], .requireGithubPr)
        XCTAssertEqual(policy.hardGuardrails[1], .shell(
            name: "Copy check",
            command: "npx vitest run copyLanguage.test.ts",
            cwd: "src/web",
            expectedExitCode: 0))
        XCTAssertEqual(policy.effectiveHardGuardrails.count, 3)
    }

    func testProjectLandingCandidateDecodesPlanStepsQuietSkippedEvidenceAndVerdict() throws {
        let json = """
        {
          "projectId": "proj-1",
          "candidates": [{
            "id": "cand-1",
            "projectId": "proj-1",
            "codebaseId": "cb-1",
            "landingId": "land-1",
            "landingSessionId": "lsess-1",
            "serialKey": "repo#refs/heads/main",
            "policyRevision": 2,
            "upstreamRef": "refs/heads/main",
            "sourceTaskIds": ["t1", "t2", "t3", "t4"],
            "sourceCommits": [{"taskId": "t1", "sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}],
            "baseSha": "9a21d0c000000000000000000000000000000000",
            "candidateCommitSha": "3f1c2a9000000000000000000000000000000000",
            "candidateTreeSha": "5e5bfca000000000000000000000000000000000",
            "candidateRef": "refs/heads/orbit/candidate/cand-1",
            "state": "AWAITING_OWNER",
            "failureCode": null,
            "catchUpFromId": "cand-0",
            "catchUpAttempt": 1,
            "policySessionId": "psess-1",
            "policyRetryCount": 0,
            "gateVerdict": "PASS",
            "gateSummary": "Reviewed all 3 receipts on 5e5bfca: 48/48 vitest assertions ran.",
            "pullRequestId": null,
            "landedSha": null,
            "quiet": true,
            "quietSeconds": 960,
            "createdAt": "2026-12-07T08:00:00.000Z",
            "settledAt": null,
            "plan": {
              "id": "plan-1",
              "candidateId": "cand-1",
              "candidateCommitSha": "3f1c2a9000000000000000000000000000000000",
              "candidateTreeSha": "5e5bfca000000000000000000000000000000000",
              "riskLevel": "HIGH",
              "rationale": "14 files changed in src/web/ and docs/.",
              "staticDiffFindings": ["No table-rewrite locks."],
              "wikiSourcesUsed": [{"wikiId": "w1", "title": "Migration pitfall", "verified": true}],
              "explicitlySkipped": [{"checkName": "Full Postgres / API suite (~75m)", "reason": "no files touched in src/apiserver/ or prisma/."}],
              "requiresOwnerNote": "High risk migration",
              "createdAt": "2026-12-07T08:00:09.000Z",
              "steps": [
                {
                  "id": "step-1",
                  "planId": "plan-1",
                  "candidateId": "cand-1",
                  "stageIndex": 0,
                  "kind": "SHELL",
                  "name": "Web typecheck & affected vitest",
                  "why": "UI changes",
                  "spec": {"kind": "SHELL", "id": "s1", "name": "Web typecheck", "command": "npx tsc --noEmit", "why": "UI changes"},
                  "fromHardGuardrail": true,
                  "status": "PASSED",
                  "integrationJobId": "job-1",
                  "verifierSessionId": null,
                  "verifierRetryCount": 0,
                  "reusedStepId": null,
                  "originalReceiptBaseSha": null,
                  "exitCode": 0,
                  "summary": "48/48 passed",
                  "evidenceFileIds": [],
                  "outputMovedAt": "2026-12-07T08:00:34.000Z",
                  "quiet": false,
                  "quietSeconds": null,
                  "startedAt": "2026-12-07T08:00:00.000Z",
                  "finishedAt": "2026-12-07T08:00:34.000Z"
                },
                {
                  "id": "step-2",
                  "planId": "plan-1",
                  "candidateId": "cand-1",
                  "stageIndex": 1,
                  "kind": "AGENT_CHECK",
                  "name": "Browser visual check · Settings & Start Card",
                  "why": "Visual verification",
                  "spec": {"kind": "AGENT_CHECK", "id": "s2", "name": "Browser visual check", "mode": "BROWSER_VISUAL", "instructions": "Check layout", "expectedEvidence": "screenshots", "why": "Visual verification"},
                  "fromHardGuardrail": false,
                  "status": "RUNNING",
                  "integrationJobId": null,
                  "verifierSessionId": "vsess-1",
                  "verifierRetryCount": 0,
                  "reusedStepId": null,
                  "originalReceiptBaseSha": null,
                  "exitCode": null,
                  "summary": "Verified desktop & mobile layouts",
                  "evidenceFileIds": ["file-1", "file-2"],
                  "outputMovedAt": "2026-12-07T08:00:40.000Z",
                  "quiet": true,
                  "quietSeconds": 960,
                  "startedAt": "2026-12-07T08:00:35.000Z",
                  "finishedAt": null
                }
              ]
            }
          }]
        }
        """
        let resp = try JSONDecoder().decode(ProjectLandingsResponse.self, from: Data(json.utf8))
        XCTAssertEqual(resp.candidates.count, 1)
        let c = resp.candidates[0]
        XCTAssertEqual(c.state, .awaitingOwner)
        XCTAssertEqual(c.gateVerdict, .pass)
        XCTAssertEqual(c.gateSummary, "Reviewed all 3 receipts on 5e5bfca: 48/48 vitest assertions ran.")
        XCTAssertTrue(c.quiet)
        XCTAssertEqual(c.quietSeconds, 960)
        XCTAssertEqual(c.catchUpFromId, "cand-0")
        XCTAssertEqual(c.catchUpAttempt, 1)
        XCTAssertEqual(c.plan?.riskLevel, .high)
        XCTAssertEqual(c.plan?.explicitlySkipped.first?.checkName, "Full Postgres / API suite (~75m)")
        XCTAssertEqual(c.plan?.steps.count, 2)
        XCTAssertEqual(c.plan?.steps[1].kind, .agentCheck)
        XCTAssertEqual(c.plan?.steps[1].evidenceFileIds, ["file-1", "file-2"])
        XCTAssertTrue(c.plan?.steps[1].quiet == true)
        XCTAssertEqual(c.plan?.steps[1].quietSeconds, 960)
    }

    func testLandingPolicyChangeOwnerRequestDecodesAndParsesPayload() throws {
        let json = """
        {
          "id": "req-lp-1",
          "kind": "LANDING_POLICY_CHANGE",
          "state": "PENDING",
          "title": "Update landing policy for “Orbit”?",
          "why": "Adding migration check for schema work.",
          "askedBySessionId": "sess-coord",
          "projectId": "proj-1",
          "createdAt": "2026-12-07T08:00:00.000Z",
          "payload": {
            "projectId": "proj-1",
            "basePolicyRevision": 2,
            "previousPolicyText": "Web checks only.",
            "proposedPolicyText": "Web checks + migration dry-run.",
            "proposedAuthority": "ASK_OWNER",
            "reason": "Adding migration check for schema work."
          }
        }
        """
        let req = try JSONDecoder().decode(OwnerRequest.self, from: Data(json.utf8))
        XCTAssertEqual(req.kind, .landingPolicyChange)
        XCTAssertEqual(OwnerRequests.kindTag(req.kind), "LANDING POLICY")
        XCTAssertEqual(OwnerRequests.primaryLabel(req.kind), "Confirm policy update")
        let payload = try XCTUnwrap(LandingPolicyChangePayload.parse(req.payload))
        XCTAssertEqual(payload.basePolicyRevision, 2)
        XCTAssertEqual(payload.previousPolicyText, "Web checks only.")
        XCTAssertEqual(payload.proposedPolicyText, "Web checks + migration dry-run.")
        XCTAssertEqual(payload.proposedAuthority, .askOwner)
    }

    // MARK: 2. New English Copy Constants & Pure Logic

    func testSettingsLandingCopyConstantsAndTransportBadge() {
        XCTAssertEqual(LandingSettingsCopy.sectionTitle, "LANDING")
        XCTAssertEqual(LandingSettingsCopy.target, "Target")
        XCTAssertEqual(LandingSettingsCopy.intoTarget("main"), "Into main")
        XCTAssertEqual(LandingSettingsCopy.authorityAutomatic, "Automatic")
        XCTAssertEqual(LandingSettingsCopy.authorityAskMe, "Ask me")
        XCTAssertEqual(LandingSettingsCopy.landingPolicy, "Landing policy")
        XCTAssertEqual(LandingSettingsCopy.yourPolicyBadge, "Your policy")
        XCTAssertEqual(LandingSettingsCopy.confirmedAtStart, "Confirmed at start")
        XCTAssertEqual(LandingSettingsCopy.editPolicy, "Edit policy")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrails, "Hard guardrails")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsNone, "None")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(0), "None")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(2), "2 guardrails")

        XCTAssertEqual(LandingSettingsCopy.transportChip(policy: nil, deliveryMode: .platform), "Direct push · PR fallback")
        XCTAssertEqual(LandingSettingsCopy.transportChip(policy: nil, deliveryMode: .agentPush), "Push as me")
        let prPolicy = ProjectLandingPolicy(projectId: "p1", hardGuardrails: [.requireGithubPr])
        XCTAssertEqual(LandingSettingsCopy.transportChip(policy: prPolicy, deliveryMode: .platform), "GitHub PR")
    }

    func testStartCardPolicyRowsAndWikiBadgeCopy() {
        XCTAssertEqual(StartPolicyCopy.landsInto, "Lands into")
        XCTAssertEqual(StartPolicyCopy.intoTarget("main"), "Into main")
        XCTAssertEqual(StartPolicyCopy.automaticWhenPolicyPasses, "Automatic when policy passes")
        XCTAssertEqual(StartPolicyCopy.askMeBeforeMerging, "Ask me before merging")
        XCTAssertEqual(StartPolicyCopy.landingPolicy, "Landing policy")
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(1), "Grounded in 1 verified Repo Wiki guide")
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(2), "Grounded in 2 verified Repo Wiki guides")

        let lp = ProjectLandingPolicyInput(
            upstreamRef: "refs/heads/main",
            authority: .automatic,
            policyText: "Run web typecheck and browser visual check.",
            verifiedWikiCount: 2)
        let settings = ProjectStartSettings(line: .projectBranch, maxConcurrentTasks: 3, landingPolicy: lp)
        var draft = StartSettingsDraft(settings)
        XCTAssertTrue(draft.usesLandingPolicy)
        XCTAssertEqual(draft.verifiedWikiCount, 2)
        let rows = StartProject.settingRows(draft)
        XCTAssertEqual(rows.map(\.name), ["Lands into", "Into main", "Landing policy", "At most"])
        XCTAssertEqual(rows.map(\.value), ["main", "Automatic when policy passes", "Proposed", "3 tasks at a time"])

        draft.landingPolicyText = "Edited policy text."
        XCTAssertEqual(draft.landingPolicyRowValue, "Custom")
        let caption = StartProject.barCaption(opensCoordinator: false, startsNow: ["T1", "T2"],
                                              criteria: 4, seal: "abc123", sealsPolicy: true)
        XCTAssertEqual(caption, "Starts T1 and T2 now · confirms these 4 criteria & landing policy · seal abc123")

        let req = ProjectStartRequest(settings: settings, criteriaDigest: "sha256:abc")
        let body = StartProject.body(request: req, draft: draft, requestId: "r1")
        XCTAssertEqual(body.landingPolicy?.policyText, "Edited policy text.")
        XCTAssertEqual(body.landingPolicy?.authority, .automatic)
    }

    func testInlineLandingStageStripAndCopyConstants() {
        XCTAssertEqual(InlineLandingCopy.stagePrepare, "Prepare")
        XCTAssertEqual(InlineLandingCopy.stagePlan, "Plan")
        XCTAssertEqual(InlineLandingCopy.stageVerify, "Verify")
        XCTAssertEqual(InlineLandingCopy.stageJudge, "Judge")
        XCTAssertEqual(InlineLandingCopy.stageLand, "Land")
        XCTAssertEqual(InlineLandingCopy.notNow, "Not now")
        XCTAssertEqual(InlineLandingCopy.mergeInto("main"), "Merge into main")
        XCTAssertEqual(InlineLandingCopy.quietLabel(seconds: 900), "Quiet for 15m")
        XCTAssertEqual(InlineLandingCopy.verifiedEqualsLanded("5e5bfca0000"), "verified tree 5e5bfca == landed tree 5e5bfca")

        let step1 = ProjectLandingPlanStep(id: "s1", kind: .shell, name: "Typecheck", status: .passed)
        let step2 = ProjectLandingPlanStep(id: "s2", kind: .agentCheck, name: "Visual", status: .running,
                                           evidenceFileIds: ["f1", "f2"])
        let plan = ProjectLandingPlan(id: "p1", steps: [step1, step2])
        let verifying = ProjectLandingCandidate(id: "c1", state: .verifying, plan: plan)
        let stages = InlineLandingCopy.stages(for: verifying)
        XCTAssertEqual(stages.map(\.label), ["Prepare", "Plan", "Verify 1/2", "Judge", "Land"])
        XCTAssertEqual(stages.map(\.state), [.done, .done, .active, .pending, .pending])

        let awaiting = ProjectLandingCandidate(id: "c1", state: .awaitingOwner, gateVerdict: .pass, plan: plan)
        let awaitingStages = InlineLandingCopy.stages(for: awaiting)
        XCTAssertEqual(awaitingStages.map(\.label), ["Prepare", "Plan", "Verify 1/2", "Judge PASS", "Approve"])
        XCTAssertEqual(awaitingStages.last?.state, .awaitingOwner)
        XCTAssertEqual(InlineLandingCopy.settledSummaryLine(for: awaiting),
                       "1 Shell ✓ · 1 Agent ✓ (2 screenshots) · Policy Agent signed PASS")
    }

    /// The conversation's compact card keeps one line under its stage chips (board landing-card-compact-popup).
    func testInlineLandingChatLineNamesWhatMatters() {
        XCTAssertEqual(InlineLandingCopy.details, "Details")
        XCTAssertEqual(InlineLandingCopy.landingDetails, "Landing details")
        XCTAssertEqual(InlineLandingCopy.moreRunning(2), "+ 2 more running")

        let passed = ProjectLandingPlanStep(id: "s1", kind: .shell, name: "Typecheck", status: .passed)
        let iPhone = ProjectLandingPlanStep(id: "s2", kind: .shell, name: "iPhone tests", status: .running)
        let iPad = ProjectLandingPlanStep(id: "s3", kind: .shell, name: "iPad tests", status: .running)
        let running = ProjectLandingCandidate(id: "c1", candidateTreeSha: "0c46986aaaa", state: .verifying,
                                              plan: ProjectLandingPlan(id: "p1", steps: [passed, iPhone, iPad]))
        XCTAssertEqual(InlineLandingCopy.chatLine(for: running), .running(name: "iPhone tests", duration: nil, more: 1))

        let planning = ProjectLandingCandidate(id: "c1", candidateTreeSha: "0c46986aaaa", state: .planning)
        XCTAssertEqual(InlineLandingCopy.chatLine(for: planning), .plain("candidate tree 0c46986 · liveness healthy"))

        let quiet = ProjectLandingCandidate(id: "c1", state: .verifying, quiet: true, quietSeconds: 360,
                                            plan: ProjectLandingPlan(id: "p1", steps: [iPhone]))
        XCTAssertEqual(InlineLandingCopy.chatLine(for: quiet), .quiet("Quiet · no output for 6m"))

        let failedStep = ProjectLandingPlanStep(id: "s2", kind: .shell, name: "iPhone tests", status: .failed,
                                                summary: "3 failed in UI tests\nmore log")
        let failed = ProjectLandingCandidate(id: "c1", state: .failed,
                                             plan: ProjectLandingPlan(id: "p1", steps: [passed, failedStep]))
        XCTAssertEqual(InlineLandingCopy.chatLine(for: failed), .failed("✕ iPhone tests — 3 failed in UI tests"))

        let awaiting = ProjectLandingCandidate(id: "c1", candidateTreeSha: "0c46986aaaa", state: .awaitingOwner)
        XCTAssertEqual(InlineLandingCopy.chatLine(for: awaiting), .verified("verified tree 0c46986"))

        let landed = ProjectLandingCandidate(id: "c1", state: .landed, gateVerdict: .pass,
                                             plan: ProjectLandingPlan(id: "p1", steps: [passed]))
        XCTAssertEqual(InlineLandingCopy.chatLine(for: landed), .plain("1 Shell ✓ · Policy Agent signed PASS"))
    }

    /// Web `ownerReviewMode` and its helpers (board landing-card-needs-owner-native, frames C–G).
    func testOwnerReviewModeUsesTheWebPrecedenceAndOnlyAQuestionBoundToThisCandidate() throws {
        let candidateJSON = """
        {"id":"c1","state":"AWAITING_OWNER","reviewHolder":"COORDINATOR","needsOwnerReason":"PROMPT_INJECTION",
         "gateVerdict":"NEEDS_OWNER","candidateTreeSha":"01e76c4aaa","upstreamRef":"refs/heads/main",
         "createdAt":"2026-12-14T08:00:00Z"}
        """
        let awaiting = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data(candidateJSON.utf8))
        XCTAssertEqual(awaiting.needsOwnerReason, .promptInjection)

        let itemsJSON = """
        {"needsYou":[
          {"kind":"COORDINATOR_QUESTION","itemId":"wrong","landingApproval":{"candidateId":"other"},
           "question":{"question":"Wrong question","options":[]}},
          {"kind":"COORDINATOR_QUESTION","itemId":"right",
           "landingApproval":{"candidateId":"c1","candidateTreeSha":"01e76c4aa","policyRevision":3,"approveOption":0},
           "question":{"question":"Which way?","recommendedOption":1,"options":[{"label":"First"},{"label":"Second"}]}}
        ]}
        """
        let items = try JSONDecoder().decode(ProjectOpenItemsView.self, from: Data(itemsJSON.utf8))
        let question = try XCTUnwrap(OwnerReviewLanding.boundQuestion(in: items.needsYou, candidateId: "c1"))
        XCTAssertEqual(question.itemId, "right")
        XCTAssertEqual(question.landingApproval, OpenItemLandingApproval(candidateId: "c1", candidateTreeSha: "01e76c4aa",
                                                                         policyRevision: 3, approveOption: 0))
        XCTAssertNil(OwnerReviewLanding.boundQuestion(in: items.needsYou, candidateId: "unrelated"))

        func holder(_ c: ProjectLandingCandidate, _ h: LandingReviewHolder?, reason: LandingNeedsOwnerReason? = .promptInjection,
                    verdict: GateVerdict? = .needsOwner, state: ProjectLandingCandidateState = .awaitingOwner) -> ProjectLandingCandidate {
            ProjectLandingCandidate(id: c.id, upstreamRef: c.upstreamRef, candidateTreeSha: c.candidateTreeSha, state: state,
                                    reviewHolder: h, needsOwnerReason: reason, gateVerdict: verdict,
                                    gateSummary: c.gateSummary, createdAt: c.createdAt, plan: c.plan)
        }
        XCTAssertEqual(OwnerReviewLanding.mode(for: awaiting, boundQuestion: question), .question)
        XCTAssertEqual(OwnerReviewLanding.mode(for: awaiting, boundQuestion: nil), .coordinator)
        XCTAssertEqual(OwnerReviewLanding.mode(for: holder(awaiting, .owner), boundQuestion: question), .untrusted)
        XCTAssertEqual(OwnerReviewLanding.mode(for: holder(awaiting, .owner, reason: .ownerJudgment), boundQuestion: nil), .ownerReview)
        XCTAssertEqual(OwnerReviewLanding.mode(for: holder(awaiting, nil, reason: nil), boundQuestion: nil), .ownerReview)
        XCTAssertNil(OwnerReviewLanding.mode(for: holder(awaiting, .owner, reason: nil, verdict: .pass), boundQuestion: nil))
        XCTAssertNil(OwnerReviewLanding.mode(for: holder(awaiting, .coordinator, state: .declined), boundQuestion: question))

        let stages = { (mode: OwnerReviewMode) in OwnerReviewLanding.stages(for: awaiting, mode: mode) }
        XCTAssertEqual(stages(.coordinator).map(\.label), ["Prepare", "Plan", "Verify", "Judge", "Land"])
        XCTAssertEqual(stages(.coordinator)[3].state, .decision)
        XCTAssertEqual(stages(.coordinator)[4].state, .pending)
        XCTAssertEqual(stages(.question).last, InlineLandingCopy.StagePill(id: "land", label: "Your answer", state: .decision))
        XCTAssertEqual(stages(.untrusted).last, InlineLandingCopy.StagePill(id: "land", label: "Your decision", state: .decisionUrgent))
        XCTAssertEqual(stages(.ownerReview).last, InlineLandingCopy.StagePill(id: "land", label: "Your decision", state: .decision))

        XCTAssertEqual(OwnerReviewLanding.title(.coordinator, branch: "main"), "Coordinator is sorting out one check")
        XCTAssertEqual(OwnerReviewLanding.title(.question, branch: "main"), "One question before landing into main")
        XCTAssertEqual(OwnerReviewLanding.title(.untrusted, branch: "main"), "The diff tried to steer the reviewer")
        XCTAssertEqual(OwnerReviewLanding.title(.ownerReview, branch: "main", taskCount: 11), "Ready to merge into main · 11 tasks")
        XCTAssertEqual(OwnerReviewLanding.pill(.coordinator), "Coordinator handling")
        XCTAssertEqual(OwnerReviewLanding.pill(.untrusted), "Needs you")
    }

    func testOwnerReviewLinesDeclineReasonAndFolds() throws {
        let note = "Couldn't pass under this policy: it needs uploaded IDs. Uploads are forbidden."
        let decision = ProjectLandingPlanStep(id: "a1", kind: .agentCheck, name: "Verify the sync settings screen",
                                              status: .needsOwner, summary: note)
        let shell = (1...6).map { ProjectLandingPlanStep(id: "s\($0)", kind: .shell, name: "Shell \($0)", status: .passed,
                                                         startedAt: "2026-12-14T08:00:00Z", finishedAt: "2026-12-14T08:00:45Z") }
        let plan = ProjectLandingPlan(id: "p", rationale: "26 additions, iOS only. No SQL or shared code.", steps: shell + [decision])
        let held = ProjectLandingCandidate(id: "c1", candidateTreeSha: "01e76c4aa", state: .awaitingOwner,
                                           reviewHolder: .coordinator, gateVerdict: .needsOwner, plan: plan)
        // The coordinator handles the step: "Why it stopped" takes its first sentence; the owner gets the whole note.
        XCTAssertEqual(OwnerReviewLanding.why(held), "Couldn't pass under this policy: it needs uploaded IDs")
        let owner = ProjectLandingCandidate(id: "c1", state: .awaitingOwner, reviewHolder: .owner, gateVerdict: .needsOwner, plan: plan)
        XCTAssertEqual(OwnerReviewLanding.why(owner), note)
        let summarized = ProjectLandingCandidate(id: "c1", state: .awaitingOwner, gateVerdict: .needsOwner,
                                                 gateSummary: " Check 7 needs uploads. ", plan: plan)
        XCTAssertEqual(OwnerReviewLanding.why(summarized), "Check 7 needs uploads.")
        XCTAssertNil(OwnerReviewLanding.firstSentence("  "))
        XCTAssertEqual(OwnerReviewLanding.firstSentence("v1.2 is out! Then more"), "v1.2 is out")

        XCTAssertEqual(OwnerReviewLanding.chatLine(for: held, mode: .coordinator, question: nil),
                       .lead("Why it stopped:", "Couldn't pass under this policy: it needs uploaded IDs"))
        XCTAssertEqual(OwnerReviewLanding.chatLine(for: held, mode: .question, question: "How should this land?"),
                       .lead("Coordinator asks", "How should this land?"))
        XCTAssertEqual(OwnerReviewLanding.chatLine(for: owner, mode: .untrusted, question: nil),
                       .failed("The diff tried to steer the reviewer."))
        XCTAssertNil(OwnerReviewLanding.chatLine(for: owner, mode: nil, question: nil))

        XCTAssertEqual(OwnerReviewLanding.foldedShellSteps(plan.steps)?.count, 6)
        XCTAssertEqual(OwnerReviewLandingCopy.shellChecksPassed(6), "6 shell checks passed")
        XCTAssertEqual(OwnerReviewLanding.totalDuration(shell), "4m 30s")
        XCTAssertNil(OwnerReviewLanding.foldedShellSteps([shell[0], decision]))
        XCTAssertEqual(OwnerReviewLanding.reviewerSummary(summarized), "26 additions, iOS only · verdict NEEDS_OWNER")

        XCTAssertEqual(OwnerReviewLanding.declineReason(kind: .doNotLand, note: " Stop for now "), "Don't land this work: Stop for now")
        XCTAssertEqual(OwnerReviewLanding.declineReason(kind: .needsChanges, note: "  "), "Needs changes")
        let body = try JSONEncoder().encode(DeclineOrCancelLandingCandidateBody(reason: "Needs changes", reasonKind: .needsChanges))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
        XCTAssertEqual(json, ["reason": "Needs changes", "reasonKind": "NEEDS_CHANGES"])

        let declinedJSON = """
        {"id":"c1","state":"DECLINED","candidateTreeSha":"01e76c4aa","upstreamRef":"refs/heads/main",
         "declineReason":"Needs changes: keep screenshots on the Mac","declineReasonKind":"NEEDS_CHANGES",
         "replacedByCandidateId":"c2","createdAt":"2026-12-14T08:00:00Z"}
        """
        let declined = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data(declinedJSON.utf8))
        XCTAssertEqual(declined.declineReason, "Needs changes: keep screenshots on the Mac")
        XCTAssertEqual(declined.declineReasonKind, .needsChanges)
        XCTAssertEqual(OwnerReviewLanding.declinedNext(declined), .revising)
        XCTAssertEqual(OwnerReviewLanding.chatLine(for: declined, mode: nil, question: nil),
                       .plain("tree 01e76c4 · nothing pushed to main"))
        XCTAssertEqual(OwnerReviewLanding.declinedTitle(declined), "You declined this landing")
        let stopped = ProjectLandingCandidate(id: "c3", state: .declined, declineReasonKind: .doNotLand, replacedByCandidateId: "c4")
        XCTAssertEqual(OwnerReviewLanding.declinedNext(stopped), .stopped)
        XCTAssertEqual(OwnerReviewLanding.declinedNext(ProjectLandingCandidate(id: "c5", state: .declined)), .notified)
    }

    // MARK: 3. Inline Coordinator Tool Call Parsing

    func testLandingSubmitCandidateToolCallParsesAndIsNeverGrouped() throws {
        let input: JSONValue = .object([
            "projectId": .string("proj-1"),
            "taskIds": .array([.string("t1"), .string("t2"), .string("t3"), .string("t4")]),
        ])
        let result = """
        {"candidateId":"cand-99","landingId":"land-99","landingSessionId":"lsess-99","upstreamRef":"refs/heads/main","sourceTaskIds":["t1","t2","t3","t4"],"state":"PREPARING"}
        """
        let call = try XCTUnwrap(LandingCandidateCall.parse(
            name: "mcp__orbit__landing_submit_candidate", input: input, result: result))
        XCTAssertEqual(call.projectId, "proj-1")
        XCTAssertEqual(call.candidateId, "cand-99")
        XCTAssertEqual(call.landingSessionId, "lsess-99")
        XCTAssertEqual(call.taskCount, 4)
        XCTAssertEqual(call.initialState, .preparing)

        let display = ToolDisplay.describe(name: "mcp__orbit__landing_submit_candidate", input: input, status: .ok, id: "tc1")
        XCTAssertEqual(display.label, "landing_submit_candidate")
        XCTAssertEqual(display.summary, "4 tasks")
    }

    // MARK: 4. Upgraded LandingFixCard Parsing (AGENT_CHECK + Evidence Screenshots)

    func testLandingFixParsesCandidateAgentCheckFailureWithCopiedEvidenceScreenshots() throws {
        let text = """
        Orbit could not land your work for "Web Settings & Start UI" into main (candidate 35candPublic).

        Failing runtime verifier check(s):
        - Browser visual check · Mobile 375px (FAILED): Horizontal overflow on policy box (+28px) in LandingPolicyCard.

        Copied verifier evidence attached to this turn (readable via file_fetch):
        - mobile-375px-overflow.png — Annotated failing element attached to fix turn (image/png, fileId: 35evFile1, step: Browser visual check · Mobile 375px)

        Nothing was merged. main is unchanged.

        Fix it on your own branch, in this checkout:
        1. Address the failure above and verify your fix locally.
        2. Commit your fix, then end your turn.

        Orbit will automatically stage your new commit and create the next landing candidate generation. Do not push main.
        If this is not yours to fix, end your turn without committing and say why; the project coordinator will take over.
        The full record: landing 35landSess1.
        """
        let card = try XCTUnwrap(LandingFix.parse(clientTurnId: "landing-fix:v1:cand-1", text: text))
        XCTAssertEqual(card.failure, .agentCheckFailed)
        XCTAssertEqual(card.badge, "Agent check failed")
        XCTAssertEqual(card.candidateId, "35candPublic")
        XCTAssertEqual(card.taskTitle, "Web Settings & Start UI")
        XCTAssertEqual(card.target, "main")
        XCTAssertEqual(card.landingSessionId, "35landSess1")
        XCTAssertEqual(card.agentFindings, [
            "Browser visual check · Mobile 375px (FAILED): Horizontal overflow on policy box (+28px) in LandingPolicyCard.",
        ])
        XCTAssertEqual(card.evidenceFiles.count, 1)
        XCTAssertEqual(card.evidenceFiles[0].fileId, "35evFile1")
        XCTAssertEqual(card.evidenceFiles[0].fileName, "mobile-375px-overflow.png")
        XCTAssertEqual(card.evidenceFiles[0].label, "Annotated failing element attached to fix turn")
        XCTAssertEqual(card.evidenceFiles[0].mimeType, "image/png")
        XCTAssertEqual(card.evidenceFiles[0].stepName, "Browser visual check · Mobile 375px")
    }

    // MARK: 5. SwiftUI Surface Wiring Checks

    func testSettingsLandingSurfaceHasPolicyControlsAndZeroEscalateAfter() throws {
        let settings = try appSource("Views/ProjectLandingSettingsView.swift")
        XCTAssertTrue(settings.contains("private var copy: LandingSettingsCopy.Words"))
        XCTAssertTrue(settings.contains("copy.target"))
        XCTAssertTrue(settings.contains("copy.intoTarget(targetBranch)"))
        XCTAssertTrue(settings.contains("copy.authorityAutomatic"))
        XCTAssertTrue(settings.contains("copy.authorityAskMe"))
        XCTAssertTrue(settings.contains("copy.landingPolicy"))
        XCTAssertTrue(settings.contains("copy.hardGuardrails"))
        XCTAssertFalse(settings.contains("escalateAfter"), "Zero Escalate after in LANDING settings")
        XCTAssertFalse(settings.contains("Escalation"), "Zero Escalate after in LANDING settings")

        let projects = try appSource("Views/ProjectsView.swift")
        XCTAssertTrue(projects.contains("ProjectLandingSettingsView("))
        XCTAssertTrue(projects.contains("LandingSettingsCopy.Words(l10n).sectionTitle"))
    }

    func testStartCardWikiBadgeIsStrictlyInsideExpandedLandingPolicyEditor() throws {
        let approval = try appSource("Views/ApprovalCards.swift")
        let policyEditorRange = try XCTUnwrap(approval.range(of: "case .landingPolicy:"))
        let atMostRange = try XCTUnwrap(approval.range(of: "case .atMost:", range: policyEditorRange.upperBound..<approval.endIndex))
        let editorSlice = String(approval[policyEditorRange.lowerBound..<atMostRange.lowerBound])
        XCTAssertTrue(editorSlice.contains("StartPolicyCopy.Words(l10n).groundedInWiki(draft.verifiedWikiCount)"))
        XCTAssertEqual(approval.components(separatedBy: "groundedInWiki").count - 1, 1,
                       "Verified Wiki badge must only appear inside the expanded in-place Landing policy editor")
    }

    func testOwnerActionsMergeFalseHidesMergeAndAMissingFieldKeepsIt() throws {
        let refused = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data("""
        {"id":"c1","state":"AWAITING_OWNER",
         "ownerActions":{"merge":false,"decline":true,"clearInjection":true}}
        """.utf8))
        XCTAssertEqual(refused.ownerActions,
                       LandingCandidateOwnerActions(merge: false, decline: true, clearInjection: true))
        XCTAssertFalse(refused.ownerMayMerge)

        let allowed = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data("""
        {"id":"c2","state":"AWAITING_OWNER","ownerActions":{"merge":true,"decline":true,"clearInjection":false}}
        """.utf8))
        XCTAssertTrue(allowed.ownerMayMerge)

        let olderServer = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data("""
        {"id":"c3","state":"AWAITING_OWNER"}
        """.utf8))
        XCTAssertNil(olderServer.ownerActions)
        XCTAssertTrue(olderServer.ownerMayMerge, "An older server without ownerActions keeps today's Merge")

        let inlineCard = try appSource("Views/Console/InlineLandingCandidateCardView.swift")
        XCTAssertTrue(inlineCard.contains("candidate.state == .awaitingOwner && candidate.ownerMayMerge"),
                      "The inline card passes no approve action, so no Merge button, when ownerActions.merge is false")
    }

    // MARK: Agent First owner frames (docs/landing-agent-first-design.md §2.4, §3.4)

    private func agentFirst(_ json: String) throws -> ProjectLandingCandidate {
        try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data(json.utf8))
    }

    func testAgentFirstCandidateFieldsDecodeAndAnOlderServerKeepsItsDefaults() throws {
        let c = try agentFirst("""
        {"id":"c1","state":"AWAITING_OWNER","candidateTreeSha":"4fa1906aa","gateVerdict":"PASS",
         "verification":"COMPLETE","ownerBrief":"  Sync settings get a badge.  ","approvalQueued":true,
         "ownerActions":{"merge":true,"decline":true,"clearInjection":false},
         "plan":{"id":"p","requiresOwnerNote":"note","revision":2,
           "amendments":[{"round":1,"reason":"flaky","replaced":[{"stepId":"old","byStepId":"new","why":"flaky"}],"at":"x"}],
           "steps":[
             {"id":"old","name":"Unit tests","status":"AMENDED"},
             {"id":"new","name":"Unit tests (web)","status":"PASSED","planRevision":2},
             {"id":"lint","name":"Lint","kind":"SHELL","status":"PREEXISTING","exitCode":1,
              "baseline":{"outcome":"SAME","baseSha7":"30a0a6c","exitCode":1,"summary":"lint.ts:4 unused"}},
             {"id":"run","name":"Build","status":"FAILED","exitCode":2,"baseline":{"outcome":"RUNNING","baseSha7":"30a0a6c"}}
           ]}}
        """)
        XCTAssertEqual(c.verification, .complete)
        XCTAssertEqual(c.ownerBriefText, "Sync settings get a badge.")
        XCTAssertTrue(c.approvalQueued)
        XCTAssertFalse(c.ownerMayMerge, "A queued approval is not pressed twice")
        XCTAssertEqual(c.currentSteps.map(\.id), ["new", "lint", "run"])
        XCTAssertEqual(c.amendedSteps, [LandingAmendedStep(step: c.plan!.steps[0], replacedBy: "Unit tests (web)")])
        XCTAssertEqual(c.plan?.steps[2].baseline, LandingStepBaseline(outcome: "SAME", baseSha7: "30a0a6c", exitCode: 1,
                                                                      summary: "lint.ts:4 unused"))
        XCTAssertEqual(OwnerReviewLanding.baselineLine(for: c.plan!.steps[2]),
                       "Fails the same way on main (30a0a6c): lint.ts:4 unused · not caused by this change")
        XCTAssertEqual(OwnerReviewLanding.baselineLine(for: c.plan!.steps[3]),
                       "Exit 2 on this tree · checking whether main fails the same way…")
        XCTAssertNil(OwnerReviewLanding.baselineLine(for: c.plan!.steps[1]))
        // The plan's own brief is the fallback, and a dropped step names no successor.
        let fallback = try agentFirst("""
        {"id":"c2","state":"AWAITING_OWNER","plan":{"id":"p","requiresOwnerNote":" Owner note. ",
         "steps":[{"id":"gone","name":"Old","status":"AMENDED"}]}}
        """)
        XCTAssertEqual(fallback.ownerBriefText, "Owner note.")
        XCTAssertEqual(fallback.amendedSteps.first?.replacedBy, nil)

        let older = try agentFirst(#"{"id":"c3","state":"AWAITING_OWNER","candidateTreeSha":"4fa1906aa"}"#)
        XCTAssertNil(older.verification)
        XCTAssertNil(older.ownerBriefText)
        XCTAssertFalse(older.approvalQueued)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: older), [.decline, .merge])
        XCTAssertEqual(OwnerReviewLanding.treeSeal(older), "verified tree 4fa1906")
        XCTAssertEqual(LandingPlanStepStatus(rawValue: "PREEXISTING"), .preexisting)
        let response = try JSONDecoder().decode(ApproveLandingCandidateResponse.self, from: Data("""
        {"candidateId":"c1","state":"AWAITING_OWNER","landJobId":null,"candidateTreeSha":"t","policyRevision":1,"approvalQueued":true}
        """.utf8))
        XCTAssertEqual(response.approvalQueued, true)
        XCTAssertNil(response.landJobId)
    }

    /// The conversation's capsule counts a landing card only while it waits on the owner's own press.
    func testWaitsOnOwnerOnlyWhileTheOwnerHasSomethingToPress() throws {
        let waiting = try agentFirst(#"{"id":"w","state":"AWAITING_OWNER","reviewHolder":"OWNER","candidateTreeSha":"t"}"#)
        XCTAssertTrue(OwnerReviewLanding.waitsOnOwner(waiting))

        let verifying = try agentFirst(#"{"id":"v","state":"VERIFYING"}"#)
        XCTAssertFalse(OwnerReviewLanding.waitsOnOwner(verifying), "Nothing to press yet")

        let queued = try agentFirst(#"{"id":"q","state":"AWAITING_OWNER","candidateTreeSha":"t","approvalQueued":true}"#)
        XCTAssertFalse(OwnerReviewLanding.waitsOnOwner(queued), "The owner already approved it")
        XCTAssertEqual(InlineLandingCopy.stateBadge(queued), OwnerReviewLandingCopy.approved)
        XCTAssertEqual(InlineLandingCopy.stages(for: queued).last, .init(id: "land", label: InlineLandingCopy.stageLand, state: .pending))
        XCTAssertEqual(OwnerReviewLanding.stages(for: queued, mode: .ownerReview).last, .init(id: "land", label: InlineLandingCopy.stageLand, state: .pending))

        let held = try agentFirst(#"{"id":"h","state":"AWAITING_OWNER","reviewHolder":"COORDINATOR"}"#)
        XCTAssertFalse(OwnerReviewLanding.waitsOnOwner(held), "The coordinator holds it; its question is counted")

        let none = try agentFirst(#"{"id":"n","state":"AWAITING_OWNER","ownerActions":{"merge":false,"decline":false}}"#)
        XCTAssertFalse(OwnerReviewLanding.waitsOnOwner(none))
    }

    /// Design §2.4: the owner's buttons are exactly what `ownerActions` allows, so no Merge when `merge` is false.
    func testOwnerButtonsDrawNoMergeWhenOwnerActionsMergeIsFalse() throws {
        let n1 = try agentFirst("""
        {"id":"n1","state":"AWAITING_OWNER","gateVerdict":"NEEDS_OWNER","reviewHolder":"OWNER","verification":"COMPLETE",
         "ownerActions":{"merge":true,"decline":true,"clearInjection":false}}
        """)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: n1), [.decline, .merge])

        let e2 = try agentFirst("""
        {"id":"e2","state":"AWAITING_OWNER","gateVerdict":"NEEDS_OWNER","needsOwnerReason":"PROMPT_INJECTION",
         "reviewHolder":"OWNER","verification":"INCOMPLETE",
         "ownerActions":{"merge":false,"decline":true,"clearInjection":true},
         "plan":{"id":"p","steps":[{"id":"a","name":"A","status":"PASSED"},{"id":"b","name":"B","status":"FAILED"},
           {"id":"c","name":"C","status":"SKIPPED_UPSTREAM_FAIL"},{"id":"d","name":"D","status":"PENDING"}]}}
        """)
        XCTAssertEqual(OwnerReviewLanding.mode(for: e2, boundQuestion: nil), .untrusted)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: e2), [.decline, .clearInjection])
        XCTAssertEqual(OwnerReviewLanding.unfinishedInjectionCount(e2, mode: .untrusted), 2)
        XCTAssertEqual(OwnerReviewLanding.unfinishedInjectionLine(e2, mode: .untrusted),
                       "2 checks didn't run, so this tree can't be merged yet.")
        XCTAssertNil(OwnerReviewLanding.treeSeal(e2), "No seal while checks are unfinished")
        XCTAssertEqual(OwnerReviewLanding.waitLine(for: e2.plan!.steps[2], candidate: e2, folded: true), "Didn't run")
        XCTAssertNil(OwnerReviewLanding.waitLine(for: e2.plan!.steps[0], candidate: e2, folded: true))

        // A coordinator-held candidate that cannot be merged: "Decide myself" reveals Decline only.
        let held = try agentFirst("""
        {"id":"c","state":"AWAITING_OWNER","gateVerdict":"NEEDS_OWNER","reviewHolder":"COORDINATOR",
         "ownerActions":{"merge":false,"decline":true,"clearInjection":false}}
        """)
        XCTAssertEqual(OwnerReviewLanding.mode(for: held, boundQuestion: nil), .coordinator)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: held), [.decline])

        // An owner-held NEEDS_OWNER that cannot be merged is no decision frame, and draws no Merge either.
        let refused = try agentFirst("""
        {"id":"r","state":"AWAITING_OWNER","gateVerdict":"NEEDS_OWNER","reviewHolder":"OWNER",
         "ownerActions":{"merge":false,"decline":true,"clearInjection":false}}
        """)
        XCTAssertNil(OwnerReviewLanding.mode(for: refused, boundQuestion: nil))
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: refused), [.decline])

        // A queued approval keeps its decision frame, without a second Merge.
        let queued = try agentFirst("""
        {"id":"q","state":"AWAITING_OWNER","gateVerdict":"NEEDS_OWNER","reviewHolder":"OWNER","approvalQueued":true,
         "ownerActions":{"merge":true,"decline":true,"clearInjection":false}}
        """)
        XCTAssertEqual(OwnerReviewLanding.mode(for: queued, boundQuestion: nil), .ownerReview)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: queued), [.decline])

        let landed = try agentFirst(#"{"id":"l","state":"LANDED","ownerActions":null}"#)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: landed), [])
    }

    func testDecisionFrameSealAgentsFixingAndMovedOn() throws {
        // N1: a PASS with a brief is the owner's decision; its stages keep "Judge PASS → Approve".
        let n1 = try agentFirst("""
        {"id":"n1","state":"AWAITING_OWNER","gateVerdict":"PASS","candidateTreeSha":"4fa1906aa","verification":"COMPLETE",
         "sourceTaskIds":["a","b"],"ownerBrief":"The sync screen shows a badge.",
         "ownerActions":{"merge":true,"decline":true,"clearInjection":false},
         "plan":{"id":"p","steps":[
           {"id":"s1","name":"Typecheck","kind":"SHELL","status":"PASSED"},
           {"id":"s2","name":"Unit","kind":"SHELL","status":"PASSED"},
           {"id":"s3","name":"Lint","kind":"SHELL","status":"PREEXISTING"},
           {"id":"x","name":"Old","kind":"SHELL","status":"AMENDED"}]}}
        """)
        XCTAssertEqual(OwnerReviewLanding.mode(for: n1, boundQuestion: nil), .ownerReview)
        XCTAssertEqual(OwnerReviewLanding.title(.ownerReview, branch: "main", taskCount: 2), "Ready to merge into main · 2 tasks")
        XCTAssertEqual(OwnerReviewLanding.stages(for: n1, mode: .ownerReview), InlineLandingCopy.stages(for: n1))
        XCTAssertEqual(InlineLandingCopy.stages(for: n1)[2].label, "Verify 3/3", "PREEXISTING counts, AMENDED does not")
        XCTAssertEqual(OwnerReviewLanding.treeSeal(n1), "3 checks done on tree 4fa1906 · 1 already failing on main")
        XCTAssertEqual(OwnerReviewLanding.chatLine(for: n1, mode: .ownerReview, question: nil),
                       .lead("What changes for you:", "The sync screen shows a badge."))
        XCTAssertEqual(InlineLandingCopy.chatLine(for: n1), .verified("3 checks done on tree 4fa1906 · 1 already failing on main"))
        XCTAssertEqual(OwnerReviewLanding.foldedShellSteps(n1.currentSteps)?.map(\.id), ["s1", "s2"],
                       "A shell step already failing on main stays on its own row")
        let noBrief = try agentFirst(#"{"id":"p","state":"AWAITING_OWNER","gateVerdict":"PASS"}"#)
        XCTAssertNil(OwnerReviewLanding.mode(for: noBrief, boundQuestion: nil))

        // F: agents fix a check; not an owner card, no buttons.
        let f = try agentFirst("""
        {"id":"f","state":"FAILED","failureCode":"VERIFICATION_INCOMPLETE","candidateTreeSha":"4fa1906aa",
         "verification":"INCOMPLETE","plan":{"id":"p","steps":[
           {"id":"u","name":"Unit tests","status":"FAILED"},{"id":"e","name":"E2E","status":"SKIPPED_UPSTREAM_FAIL"},
           {"id":"g","name":"Gate","status":"PENDING"}]}}
        """)
        XCTAssertTrue(f.isAgentsFixing)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: f), [])
        XCTAssertEqual(OwnerReviewLanding.agentsFixingDetail(f), "Fixing “Unit tests”, then submits a new landing · 2 checks still to run")
        XCTAssertEqual(OwnerReviewLanding.waitLine(for: f.plan!.steps[1], candidate: f, folded: true),
                       "Didn't run yet · runs on the fixed landing")
        XCTAssertEqual(OwnerReviewLanding.chatLine(for: f, mode: nil, question: nil), .plain("Nothing for you to do · not in Needs you"))
        XCTAssertEqual(OwnerReviewLanding.nothingPushedLine(f), "tree 4fa1906 · nothing pushed to main")

        let moved = try agentFirst(#"{"id":"m","state":"SUPERSEDED","candidateTreeSha":"4fa1906aa"}"#)
        XCTAssertTrue(moved.isMovedOn)
        XCTAssertEqual(OwnerReviewLanding.ownerButtons(for: moved), [])
    }

    /// Every Merge the Mac and iPhone draw on a landing card goes through `OwnerReviewLanding.ownerButtons`: the receipt
    /// view's owner bar, its audit sheet's footer, and the inline card's approve action; the question card (frame D)
    /// draws the coordinator's options and no Merge of its own.
    func testEveryAppleMergeButtonIsGatedByOwnerActions() throws {
        let receipt = try appSource("Views/LandingCandidateReceiptView.swift")
        let merges = receipt.components(separatedBy: "inline.mergeInto(branch)").count - 1
        // The owner bar's Merge wraps its title (`ownerButtonTitle`) so it can stack at large text sizes (b5b42f7188).
        let gated = receipt.components(separatedBy: "if buttons.contains(.merge), let onApprove {\n"
            + "            Button(action: onApprove) {\n"
            + "                ownerButtonTitle(inline.mergeInto(branch)").count - 1
            + receipt.components(separatedBy: "if buttons.contains(.merge), let onApprove {\n"
            + "                        Button(inline.mergeInto(branch)").count - 1
        XCTAssertEqual(merges, 2, "The receipt view draws Merge in its owner bar and its audit sheet's footer")
        XCTAssertEqual(gated, merges, "Every Merge in the receipt view sits behind OwnerReviewLanding.ownerButtons")
        XCTAssertEqual(receipt.components(separatedBy: "OwnerReviewLanding.ownerButtons(for: candidate)").count - 1, 2)
        XCTAssertTrue(receipt.contains("if buttons.contains(.clearInjection), let onClearInjection {"))
        XCTAssertFalse(receipt.contains("if let onApprove {"), "No Merge is drawn from the callback alone")

        let inline = try appSource("Views/Console/InlineLandingCandidateCardView.swift")
        XCTAssertTrue(inline.contains("onApprove: candidate.state == .awaitingOwner && candidate.ownerMayMerge"))
        XCTAssertTrue(inline.contains("onClearInjection: candidate.ownerMayClearInjection ? { clearInjection(candidate) } : nil"))
        XCTAssertTrue(inline.contains("clearInjectionLandingCandidate"))

        let approval = try appSource("Views/ApprovalCards.swift")
        XCTAssertFalse(approval.contains("mergeInto("), "The question card draws no Merge of its own")
        XCTAssertFalse(approval.contains("approveLandingCandidate"), "The question card never calls the merge door")
    }

    func testPolicyAgentSessionIsWatchableOnlyWhileThePlanIsUnwritten() throws {
        func candidate(_ state: String, plan: String = "null") throws -> ProjectLandingCandidate {
            try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data(
                #"{"id":"c","projectId":"p","state":"\#(state)","policySessionId":"psess-1","plan":\#(plan)}"#.utf8))
        }
        XCTAssertEqual(try candidate("PLANNING").planningSessionId, "psess-1")
        XCTAssertNil(try candidate("PREPARING").planningSessionId)
        XCTAssertNil(try candidate("PLANNING", plan: #"{"id":"plan-1","candidateId":"c"}"#).planningSessionId)

        let receipt = try appSource("Views/LandingCandidateReceiptView.swift")
        XCTAssertEqual(receipt.components(separatedBy: "policyAgentPlanningRow(sessionId)").count - 1, 2,
                       "The full receipt and the iPhone's card both draw it")
        XCTAssertTrue(receipt.contains("onLeave: { detailsOpen = false }"), "Opening a session closes Details")
    }

    func testInlineCoordinatorChatAndFixCardAreWiredWithoutLegacyLandings() throws {
        let toolCards = try appSource("Views/Console/ToolCards.swift")
        XCTAssertTrue(toolCards.contains("InlineLandingCandidateCardView(call: landingCall, rowID: card.id)"))

        let inlineCard = try appSource("Views/Console/InlineLandingCandidateCardView.swift")
        XCTAssertTrue(inlineCard.contains("LandingCandidateReceiptView("))
        XCTAssertTrue(inlineCard.contains("compactSettledReceipt"))
        XCTAssertTrue(inlineCard.contains("approveLandingCandidate"))
        XCTAssertTrue(inlineCard.contains("declineLandingCandidate"))
        XCTAssertTrue(inlineCard.contains("cancelLandingCandidate"))
        XCTAssertFalse(inlineCard.contains("openLandings"), "Dead Landings ledger link must stay removed")
        XCTAssertFalse(inlineCard.contains(".landings("), "Dead Landings ledger route must stay removed")

        let fixView = try appSource("Views/LandingFixViews.swift")
        XCTAssertTrue(fixView.contains("LandingEvidenceThumbnailGrid("))
        XCTAssertTrue(fixView.contains("landing-fix-evidence-screenshots"))
        XCTAssertFalse(fixView.contains("LandingEntryLink"), "Dead LandingEntryLink must stay removed")
        XCTAssertFalse(fixView.contains("LandingFixingDoors"), "Legacy Landings window Fixing card must stay removed")

        let consoleView = try appSource("Views/Console/ConsoleView.swift")
        XCTAssertFalse(consoleView.contains("ProjectLandingsWindowView"), "Legacy Landings ledger window must stay removed")
        XCTAssertFalse(consoleView.contains("SourceLandingChip"), "Dead SourceLandingChip must stay removed")

        let projectPage = try appSource("Views/SessionProjectPage.swift")
        XCTAssertFalse(projectPage.contains("landingsRow"), "Legacy Landings sidebar row must stay removed")
        XCTAssertFalse(projectPage.contains("ProjectLandingCardView"), "Legacy project-header Landing card must stay removed")
        XCTAssertFalse(projectPage.contains("ProjectLandingJobsSheet"), "Legacy Landing jobs sheet must stay removed")

        let projectsView = try appSource("Views/ProjectsView.swift")
        XCTAssertFalse(projectsView.contains("ProjectLandingCardView"), "Legacy overview Landing card must stay removed")
        XCTAssertFalse(projectsView.contains("ProjectLandingJobsSheet"), "Legacy Landing jobs sheet must stay removed")
    }

    func testCompactHybridGroupingTabsAndReusedSubtitleShortening() throws {
        let s1 = ProjectLandingPlanStep(
            id: "s1", kind: .shell, name: "OrbitKit Swift tests", status: .reused,
            summary: "Reused verified receipt a7ece36e-e5b7-4658-b0e7-015996c0385b.")
        let s2 = ProjectLandingPlanStep(
            id: "s2", kind: .shell, name: "Client static audits", status: .reused,
            reusedStepId: "4de34278-0765-46d6-89e3-41f0acecb999")
        let s3 = ProjectLandingPlanStep(
            id: "s3", kind: .shell, name: "Go unit tests", status: .passed, summary: "All 42 passed")
        let s4 = ProjectLandingPlanStep(
            id: "s4", kind: .shell, name: "local-ci javascript",
            spec: LandingPlanStepSpec(command: "bash scripts/local-ci.sh javascript"),
            fromHardGuardrail: true, status: .running)
        let s5 = ProjectLandingPlanStep(
            id: "s5", kind: .shell, name: "Wiki PG specs", status: .pending)
        let s6 = ProjectLandingPlanStep(
            id: "s6", kind: .agentCheck, name: "ws05 verification", status: .pending)

        let groups = InlineLandingCompact.groupSteps([s1, s2, s3, s4, s5, s6])
        XCTAssertEqual(groups.passed.map(\.id), ["s1", "s2", "s3"])
        XCTAssertEqual(groups.active.map(\.id), ["s4"])
        XCTAssertEqual(groups.queued.map(\.id), ["s5", "s6"])
        XCTAssertTrue(groups.foldsPassed)
        XCTAssertTrue(groups.foldsQueued)

        let passedLabel = InlineLandingCompact.passedFoldLabel(groups.passed)
        XCTAssertEqual(passedLabel.primary, "3 passed")
        XCTAssertEqual(passedLabel.detail, "(2 reused)")

        let queuedLabel = InlineLandingCompact.queuedFoldLabel(groups.queued)
        XCTAssertEqual(queuedLabel.primary, "2 queued")
        XCTAssertEqual(queuedLabel.detail, "· 1 shell, 1 agent")

        XCTAssertEqual(InlineLandingCompact.compactStepSubtitle(s1), "Verified receipt a7ece36e")
        XCTAssertEqual(InlineLandingCompact.compactStepSubtitle(s2), "Verified receipt 4de34278")
        XCTAssertEqual(InlineLandingCompact.compactStepSubtitle(s3), "All 42 passed")
        XCTAssertEqual(InlineLandingCompact.compactStepSubtitle(s4), "bash scripts/local-ci.sh javascript")

        // Small plans (<= 2 steps) do not fold single passed/queued steps.
        let small = InlineLandingCompact.groupSteps([s1, s4])
        XCTAssertFalse(small.foldsPassed)
        XCTAssertFalse(small.foldsQueued)

        // Failed and needsOwner steps always stay in active (never folded).
        let failed = ProjectLandingPlanStep(id: "sf", kind: .shell, name: "Failed step", status: .failed)
        let needsOwner = ProjectLandingPlanStep(id: "so", kind: .agentCheck, name: "Visual check", status: .needsOwner)
        let failureGroups = InlineLandingCompact.groupSteps([s1, failed, needsOwner])
        XCTAssertEqual(failureGroups.active.map(\.id), ["sf", "so"])

        let plan = ProjectLandingPlan(
            id: "p1",
            riskLevel: .high,
            rationale: "77-file candidate.",
            staticDiffFindings: ["Finding 1", "Finding 2"],
            explicitlySkipped: [LandingSkippedCheck(checkName: "Android Gradle", reason: "No SDK")],
            steps: [s1, s2, s3, s4, s5, s6])
        let candidate = ProjectLandingCandidate(
            id: "c1",
            upstreamRef: "refs/heads/main",
            sourceTaskIds: ["t1", "t2", "t3"],
            candidateTreeSha: "ae6f6d499999",
            state: .verifying,
            plan: plan)

        XCTAssertEqual(InlineLandingCompact.availableTabs(for: candidate), [.policy, .steps, .skipped])
        XCTAssertEqual(InlineLandingCompact.tabTitle(.policy, candidate: candidate), "Policy (2)")
        XCTAssertEqual(InlineLandingCompact.tabTitle(.steps, candidate: candidate), "Steps (3/6)")
        XCTAssertEqual(InlineLandingCompact.tabTitle(.skipped, candidate: candidate), "Skipped (1)")
        XCTAssertEqual(InlineLandingCompact.auditSheetTitle(candidate: candidate, branch: "main"), "Landing Audit · ae6f6d4")
        XCTAssertEqual(
            InlineLandingCompact.compactTitle(branch: "main", taskCount: 3, state: .verifying, agentCheckFailed: false),
            "Landing into main · 3 tasks")
        XCTAssertEqual(InlineLandingCompact.findingsCountLabel(1), "1 static finding")
        XCTAssertEqual(InlineLandingCompact.findingsCountLabel(6), "6 static findings")
        XCTAssertEqual(InlineLandingCompact.skippedRowLabel(1), "1 check intentionally skipped")
        XCTAssertEqual(InlineLandingCompact.skippedRowLabel(4), "4 checks intentionally skipped")

        let receiptView = try appSource("Views/LandingCandidateReceiptView.swift")
        XCTAssertTrue(receiptView.contains("LandingCandidateAuditSheet"))
        XCTAssertTrue(receiptView.contains("InlineLandingCompact.groupSteps"))
        XCTAssertTrue(receiptView.contains("horizontalSizeClass"))
    }

    func testOpenItemsDecodesAwaitingLandingCandidate() throws {
        let json = """
        {
          "needsYou": [],
          "withCoordinator": [],
          "awaitingLandingCandidate": {
            "id": "2E6k4sZfYl718ArW5fscyV",
            "projectId": "35F5EfhhLGeHdRAoIvSYE",
            "codebaseId": "cb-1",
            "landingId": "land-1",
            "serialKey": "sk-1",
            "policyRevision": 6,
            "upstreamRef": "refs/heads/main",
            "sourceTaskIds": ["t1", "t2"],
            "sourceCommits": [],
            "state": "AWAITING_OWNER",
            "catchUpAttempt": 0,
            "policyRetryCount": 0,
            "quiet": false,
            "createdAt": "2026-12-19T11:35:00.000Z",
            "ownerActions": { "merge": true, "decline": true }
          }
        }
        """
        let view = try JSONDecoder().decode(ProjectOpenItemsView.self, from: Data(json.utf8))
        let cand = try XCTUnwrap(view.awaitingLandingCandidate)
        XCTAssertEqual(cand.id, "2E6k4sZfYl718ArW5fscyV")
        XCTAssertEqual(cand.state, .awaitingOwner)
        XCTAssertTrue(OwnerReviewLanding.waitsOnOwner(cand))

        let older = try JSONDecoder().decode(ProjectOpenItemsView.self,
                                             from: Data(#"{"needsYou":[],"withCoordinator":[]}"#.utf8))
        XCTAssertNil(older.awaitingLandingCandidate)
    }

    func testMountedItemIDMatchesExactUUIDBase62AndCatchUpLineage() throws {
        let uuid = "0196b800-0000-7000-8000-00000000aaaa"
        let publicID = PublicID.toPublic(uuid)
        let originUUID = "0196b800-0000-7000-8000-00000000bbbb"
        let submitCard = ToolCard(
            id: "toolu_submit_1",
            name: "mcp__orbit__landing_submit_candidate",
            input: .object(["projectId": .string("p1"), "taskIds": .array([.string("t1")])]),
            result: #"{"candidateId":"\#(publicID)","projectId":"p1","state":"PREPARING"}"#,
            status: .ok, inputSeq: 10, resultSeq: 11)
        let originCard = ToolCard(
            id: "toolu_submit_origin",
            name: "mcp__orbit__landing_submit_candidate",
            input: .object(["projectId": .string("p1")]),
            result: #"{"candidateId":"\#(originUUID)","projectId":"p1","state":"PREPARING"}"#,
            status: .ok, inputSeq: 5, resultSeq: 6)
        let items: [TranscriptItem] = [.toolCall(originCard), .toolCall(submitCard)]

        XCTAssertEqual(LandingCandidateCall.mountedItemID(candidateID: uuid, in: items), "toolu_submit_1")
        XCTAssertEqual(LandingCandidateCall.mountedItemID(candidateID: publicID, in: items), "toolu_submit_1")
        XCTAssertNil(LandingCandidateCall.mountedItemID(candidateID: "missing", in: items))

        let caughtUp = ProjectLandingCandidate(
            id: "0196b800-0000-7000-8000-00000000cccc",
            projectId: "p1",
            upstreamRef: "refs/heads/main",
            state: .awaitingOwner,
            catchUpFromId: PublicID.toPublic(originUUID))
        XCTAssertEqual(LandingCandidateCall.mountedItemID(for: caughtUp, in: items), "toolu_submit_origin")

        // Caught up twice: its parent has no call of its own, the one before that does.
        let caughtUpTwice = ProjectLandingCandidate(
            id: "0196b800-0000-7000-8000-00000000eeee",
            projectId: "p1",
            upstreamRef: "refs/heads/main",
            state: .awaitingOwner,
            catchUpFromId: caughtUp.id)
        XCTAssertNil(LandingCandidateCall.mountedItemID(for: caughtUpTwice, in: items))
        XCTAssertEqual(LandingCandidateCall.mountedItemID(for: caughtUpTwice, ancestors: [originUUID], in: items),
                       "toolu_submit_origin")

        let unanchored = ProjectLandingCandidate(id: "0196b800-0000-7000-8000-00000000dddd",
                                                 projectId: "p1",
                                                 upstreamRef: "refs/heads/main",
                                                 state: .awaitingOwner)
        XCTAssertNil(LandingCandidateCall.mountedItemID(for: unanchored, in: items))
    }

    /// A landing that caught up with main is a new candidate: the call's card draws it, not "moved on".
    func testACallsCardDrawsTheCatchUpThatTookItsPlace() throws {
        let json = #"{"projectId":"p1","candidates":[{"id":"c1","projectId":"p1","upstreamRef":"refs/heads/main","state":"SUPERSEDED"}],"latestInLineage":{"id":"c3","projectId":"p1","upstreamRef":"refs/heads/main","state":"AWAITING_OWNER","catchUpFromId":"c2","catchUpAttempt":2}}"#
        let resp = try JSONDecoder().decode(ProjectLandingsResponse.self, from: Data(json.utf8))
        XCTAssertEqual(resp.shown(for: "c1")?.id, "c3")

        let alone = ProjectLandingsResponse(projectId: "p1", candidates: resp.candidates)
        XCTAssertEqual(alone.shown(for: "c1")?.id, "c1")

        let card = try appSource("Views/Console/InlineLandingCandidateCardView.swift")
        XCTAssertTrue(card.contains("resp.shown(for: call.candidateId)"))
    }

    /// The server clips a tool result to 2,048 characters, which cuts the receipt of a twelve-task landing.
    func testAClippedReceiptStillNamesItsCandidate() throws {
        let commits = (0..<12).map { #"{"taskId":"task-\#($0)","sha":"\#(String(repeating: "a", count: 40))","ref":"refs/heads/task-\#($0)"}"# }
        let whole = #"{"projectId": "p1", "candidateId": "4OgqBIRRth39k53hZussEw", "landingId": "land-1", "landingSessionId": "sess-1", "state": "PREPARING", "note": "\#(String(repeating: "n", count: 1000))", "sourceCommits": [\#(commits.joined(separator: ","))]}"#
        let clipped = String(whole.prefix(2048))
        XCTAssertLessThan(clipped.count, whole.count)
        let input = JSONValue.object(["projectId": .string("p1")])
        let call = try XCTUnwrap(LandingCandidateCall.parse(name: "landing_submit_candidate", input: input, result: clipped))
        XCTAssertEqual(call.candidateId, "4OgqBIRRth39k53hZussEw")
        XCTAssertEqual(call.landingId, "land-1")
        XCTAssertEqual(call.landingSessionId, "sess-1")

        let refused = #"landing_submit_candidate failed: 409 {"candidateId":"other"}"#
        XCTAssertNil(LandingCandidateCall.parse(name: "landing_submit_candidate", input: input, result: refused)?.candidateId)

        let card = ToolCard(id: "toolu_clipped", name: "mcp__orbit__landing_submit_candidate", input: input,
                            result: clipped, status: .ok, inputSeq: 1, resultSeq: 2, resultTruncated: true)
        XCTAssertEqual(LandingCandidateCall.mountedItemID(candidateID: "4OgqBIRRth39k53hZussEw", in: [.toolCall(card)]),
                       "toolu_clipped")
    }

    func testTheLandingCardDrawnApartFromACallIsWired() throws {
        let kind = DeliveredDecisionCard.Kind.landingCandidate(projectID: "p1", candidateID: "0196b800-0000-7000-8000-00000000aaaa")
        let spelled = DeliveredDecisionCard.Kind.landingCandidate(
            projectID: "p1", candidateID: PublicID.toPublic("0196b800-0000-7000-8000-00000000aaaa"))
        XCTAssertEqual(DeliveredDecisionCard(kind: kind).id, DeliveredDecisionCard(kind: spelled).id)

        let console = try appSource("ConsoleModel.swift")
        XCTAssertTrue(console.contains("deliver(.landingCandidate(projectID: projectID, candidateID: awaiting.id))"))
        XCTAssertTrue(console.contains("openCards: openBelowRows + waitingLandingRows"))
        XCTAssertTrue(try appSource("Views/ApprovalCards.swift").contains("case .landingCandidate(let projectID, let candidateID):"))
        XCTAssertTrue(try appSource("Views/SessionProjectPage.swift").contains("app.focusWaitingCard(in: session)"))
    }

    func testConsoleModelWiresAwaitingLandingCandidateForNavCapsuleReminder() throws {
        let console = try appSource("ConsoleModel.swift")
        XCTAssertTrue(console.contains("items.awaitingLandingCandidate"))
        XCTAssertTrue(console.contains("let ids = waitingLandingRowIDs"))
        XCTAssertTrue(console.contains("NeedsYouLogic.side(ofRow: rowID, rowIDs: rowIDs,"))
        XCTAssertTrue(console.contains("LandingCandidateCall.mountedItemID(candidateID: item.itemId, in: state.items)"))
    }

    func testQueuedToLandAndFastCarriedFieldsDecodeAndFormat() throws {
        let queuedJSON = """
        {
          "id": "cand-q2",
          "upstreamRef": "refs/heads/main",
          "state": "QUEUED_TO_LAND",
          "queuedToLandAt": "2026-12-22T12:00:00.000Z",
          "queuePosition": 2,
          "queueLength": 3,
          "queuedBy": "OWNER",
          "candidatePatchDigest": "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
          "approvalCarried": true,
          "fastCarried": true,
          "fastCarryFromBaseSha": "1111111222222233333333444444445555555566",
          "baseSha": "aaaaaaabbbbbbbcccccccddddddddeeeeeeeffff",
          "plan": {
            "id": "plan-q2",
            "origin": "FAST_CARRY_ATTESTED",
            "steps": [
              {
                "id": "s1",
                "kind": "SHELL",
                "name": "Unit tests",
                "status": "FAST_CARRIED",
                "originalReceiptBaseSha": "1111111222222233333333444444445555555566"
              }
            ]
          }
        }
        """
        let c = try JSONDecoder().decode(ProjectLandingCandidate.self, from: Data(queuedJSON.utf8))
        XCTAssertEqual(c.state, .queuedToLand)
        XCTAssertEqual(c.queuePosition, 2)
        XCTAssertEqual(c.queueLength, 3)
        XCTAssertEqual(c.queuedBy, "OWNER")
        XCTAssertTrue(c.fastCarried)
        XCTAssertTrue(c.approvalCarried)
        XCTAssertEqual(c.plan?.origin, "FAST_CARRY_ATTESTED")
        XCTAssertEqual(c.plan?.steps.first?.status, .fastCarried)
        XCTAssertEqual(InlineLandingCopy.stateBadge(c), "Approved · Queued (#2)")
        XCTAssertEqual(InlineLandingCopy.stages(for: c)[2].label, "Verify 1/1")
        XCTAssertEqual(InlineLandingCopy.stages(for: c).last?.state, .pending)
        XCTAssertEqual(InlineLandingCopy.chatLine(for: c), .plain("Approved — waiting for another landing on main to finish."))
        XCTAssertFalse(OwnerReviewLanding.waitsOnOwner(c))

        let autoQueued = ProjectLandingCandidate(
            id: "cand-q1", upstreamRef: "refs/heads/main", state: .queuedToLand,
            catchUpFromId: "cand-parent", catchUpAttempt: 1, queuePosition: 1, queueLength: 2, queuedBy: "AUTOMATIC")
        XCTAssertEqual(InlineLandingCopy.stateBadge(autoQueued), "Queued to land (#1 · priority)")
        XCTAssertEqual(InlineLandingCopy.chatLine(for: autoQueued), .plain("Caught up with main — next in line to land."))
    }
}
