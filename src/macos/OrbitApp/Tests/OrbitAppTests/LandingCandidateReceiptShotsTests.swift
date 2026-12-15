import OrbitKit
import SwiftUI
import XCTest
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

@MainActor
final class LandingCandidateReceiptShotsTests: XCTestCase {
    func testEvidencePictureRequiresAStoredDecodableImage() throws {
        typealias Picture = LandingEvidenceThumbnailGrid.Picture
        let png = try XCTUnwrap(Data(base64Encoded:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQaggFAAGPAOjz6r2hAAAAAElFTkSuQmCC"))
        XCTAssertEqual(Picture(FetchedAttachment(data: png, mime: "image/png", fileName: " sync.png "))?.name, "sync.png")
        XCTAssertNil(Picture(nil))
        XCTAssertNil(Picture(FetchedAttachment(data: png, mime: "text/plain")))
        XCTAssertNil(Picture(FetchedAttachment(data: Data("not an image".utf8), mime: "image/png")))
    }

    func testBoardStates() throws {
        let cases: [(String, ProjectLandingCandidateState, LandingReviewHolder?, Bool)] = [
            ("verifying-with-coordinator", .verifying, nil, true),
            ("coordinator-holds-review", .awaitingOwner, .coordinator, true),
            ("owner-holds-review", .awaitingOwner, .owner, true),
            ("verifying-without-coordinator", .verifying, nil, false)
        ]
        let app = AppModel()
        for (name, state, holder, hasCoordinator) in cases {
            let candidate = fixture(state: state, holder: holder)
            let card = LandingCandidateReceiptView(
                candidate: candidate, now: Date(timeIntervalSince1970: 1_797_235_560),
                acting: false, actionError: nil, hasCoordinator: hasCoordinator, showStageStrip: true,
                onApprove: state == .awaitingOwner ? {} : nil,
                onDecline: state == .awaitingOwner ? { _, _ in } : nil,
                onCancel: state == .verifying ? {} : nil)
            try capture(card.environment(app), named: name)
        }
    }

    /// Board landing-card-needs-owner-native, frames C–G: the Mac's compact chat card and its Details receipt, the
    /// iPhone's card and its audit sheet, and the Decline… sheet on both.
    func testOwnerReviewFrames() throws {
        let app = AppModel()
        let now = Date(timeIntervalSince1970: 1_797_235_560)
        let frames: [(String, ProjectLandingCandidate, ProjectOpenItemRow?)] = [
            ("C-coordinator-handling", reviewFixture(holder: .coordinator), nil),
            ("D-one-question", reviewFixture(holder: .coordinator), boundQuestion()),
            ("E-review-yourself", reviewFixture(holder: .owner, untrusted: true), nil),
            ("G-declined-do-not-land", declinedFixture(kind: .doNotLand, reason: "Don't land this work"), nil),
            ("G-declined-needs-changes", declinedFixture(kind: .needsChanges,
                                                         reason: "Needs changes: keep screenshots on the Mac"), nil)
        ]
        for (name, candidate, question) in frames {
            func card(chat: Bool) -> LandingCandidateReceiptView {
                LandingCandidateReceiptView(
                    candidate: candidate, now: now, acting: false, actionError: nil, hasCoordinator: true,
                    showStageStrip: true, chatCard: chat, boundQuestion: question, projectName: "Acme Notes",
                    coordinatorSessionId: "coordinator-session", newLandingSessionId: "new-landing-session",
                    onApprove: candidate.state == .awaitingOwner ? {} : nil,
                    onDecline: candidate.state == .awaitingOwner ? { _, _ in } : nil,
                    onAnswer: { _ in })
            }
            #if os(iOS)
            try capture(card(chat: true).environment(app), named: name + "-card")
            let sheet = LandingCandidateAuditSheet(
                candidate: candidate, now: now, acting: false, actionError: nil, hasCoordinator: true,
                routedTaskTitle: nil, routedTaskSessionId: nil, initialTab: .steps,
                reviewMode: OwnerReviewLanding.mode(for: candidate, boundQuestion: question),
                onApprove: {}, onDecline: { _, _ in }, onCancel: nil, onOpenSession: { _ in })
            try capture(sheet.environment(app), named: name + "-details", height: 760, padded: false)
            #else
            try capture(card(chat: true).environment(app), named: name + "-compact")
            try capture(card(chat: false).environment(app), named: name + "-details")
            #endif
        }
        #if os(iOS)
        try capture(LandingDeclineSheet(branch: "main", busy: false) { _, _ in }, named: "F-decline-sheet",
                    height: 520, padded: false)
        #else
        try capture(LandingDeclineSheet(branch: "main", busy: false) { _, _ in }, named: "F-decline-sheet")
        #endif
    }

    /// docs/landing-agent-first-design.md §3.4: N1's decision, E2's untrusted tree that cannot be merged, a refused
    /// Merge, a queued approval, F (agents fixing) and a landing that moved on, as the Mac and iPhone draw them.
    func testAgentFirstOwnerFrames() throws {
        let app = AppModel()
        let now = Date(timeIntervalSince1970: 1_797_235_560)
        for (name, candidate) in agentFirstFrames() {
            func card(chat: Bool) -> LandingCandidateReceiptView {
                LandingCandidateReceiptView(
                    candidate: candidate, now: now, acting: false, actionError: nil, hasCoordinator: true,
                    showStageStrip: true, chatCard: chat, projectName: "Acme Notes",
                    coordinatorSessionId: "coordinator-session", newLandingSessionId: "newer-landing-session",
                    onApprove: candidate.state == .awaitingOwner && candidate.ownerMayMerge ? {} : nil,
                    onDecline: candidate.state == .awaitingOwner ? { _, _ in } : nil,
                    onClearInjection: candidate.ownerMayClearInjection ? {} : nil)
            }
            #if os(iOS)
            try capture(card(chat: true).environment(app), named: name + "-card")
            #else
            try capture(card(chat: true).environment(app), named: name + "-compact")
            try capture(card(chat: false).environment(app), named: name + "-details")
            #endif
        }
    }

    #if os(macOS)
    /// The drawn owner buttons, read from the Mac's accessibility tree: Merge only where `ownerActions.merge` allows it,
    /// even when the host hands the card an approve action (the inline card passes none; this proves the view's own gate).
    func testMacDrawsMergeOnlyWhereOwnerActionsAllowIt() throws {
        let app = AppModel()
        let now = Date(timeIntervalSince1970: 1_797_235_560)
        let frames = Dictionary(uniqueKeysWithValues: agentFirstFrames())
        func drawn(_ name: String) throws -> Set<String> {
            let candidate = try XCTUnwrap(frames[name])
            let card = LandingCandidateReceiptView(
                candidate: candidate, now: now, acting: false, actionError: nil, hasCoordinator: true,
                showStageStrip: true, chatCard: false, projectName: "Acme Notes", coordinatorSessionId: "coordinator-session",
                onApprove: {}, onDecline: { _, _ in }, onClearInjection: {})
            return try accessibilityIdentifiers(card.environment(app))
        }
        let decision = try drawn("N1-decision")
        XCTAssertTrue(decision.contains("landing-candidate-approve"), "N1 draws Merge: \(decision.sorted())")
        XCTAssertTrue(decision.contains("landing-candidate-decline"))

        let untrusted = try drawn("E2-untrusted-incomplete")
        XCTAssertTrue(untrusted.contains("landing-candidate-clear-injection"), "E2 draws its own door: \(untrusted.sorted())")
        XCTAssertTrue(untrusted.contains("landing-candidate-decline"))
        XCTAssertFalse(untrusted.contains("landing-candidate-approve"), "E2 cannot be merged: no Merge")

        let refused = try drawn("refused-merge")
        XCTAssertTrue(refused.contains("landing-candidate-decline"), "\(refused.sorted())")
        XCTAssertFalse(refused.contains("landing-candidate-approve"), "ownerActions.merge false: no Merge")

        let queued = try drawn("N1-approval-queued")
        XCTAssertTrue(queued.contains("landing-candidate-approval-queued"), "\(queued.sorted())")
        XCTAssertFalse(queued.contains("landing-candidate-approve"), "A queued approval is not pressed twice")

        let fixing = try drawn("F-agents-fixing")
        XCTAssertTrue(fixing.contains("landing-agents-fixing-foot"), "\(fixing.sorted())")
        XCTAssertFalse(fixing.contains("landing-candidate-approve"))
        XCTAssertFalse(fixing.contains("landing-candidate-decline"))

        let audit = LandingCandidateAuditSheet(
            candidate: try XCTUnwrap(frames["E2-untrusted-incomplete"]), now: now, acting: false, actionError: nil,
            hasCoordinator: true, routedTaskTitle: nil, routedTaskSessionId: nil, initialTab: .steps,
            reviewMode: .untrusted, onApprove: {}, onDecline: { _, _ in }, onCancel: nil, onClearInjection: {},
            onOpenSession: { _ in })
        let sheet = try accessibilityIdentifiers(audit.environment(app))
        XCTAssertTrue(sheet.contains("landing-sheet-clear-injection"), "\(sheet.sorted())")
        XCTAssertFalse(sheet.contains("landing-sheet-approve"), "The audit sheet draws no Merge on E2 either")
    }

    private func accessibilityIdentifiers<V: View>(_ view: V) throws -> Set<String> {
        let host = NSHostingView(rootView: view.frame(width: 680).fixedSize(horizontal: false, vertical: true))
        host.frame.size = host.fittingSize
        let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        var found = Set<String>()
        func walk(_ element: Any, depth: Int) {
            guard depth < 60, let object = element as? NSObject else { return }
            if object.responds(to: NSSelectorFromString("accessibilityIdentifier")),
               let id = object.value(forKey: "accessibilityIdentifier") as? String, !id.isEmpty {
                found.insert(id)
            }
            if object.responds(to: NSSelectorFromString("accessibilityChildren")),
               let children = object.value(forKey: "accessibilityChildren") as? [Any] {
                for child in children { walk(child, depth: depth + 1) }
            }
        }
        walk(host, depth: 0)
        XCTAssertFalse(found.isEmpty, "The hosted card exposed no accessibility identifiers")
        return found
    }
    #endif

    private func agentFirstFrames() -> [(String, ProjectLandingCandidate)] {
        func step(_ id: String, _ name: String, _ status: LandingPlanStepStatus, kind: LandingPlanStepKind = .shell,
                  summary: String? = nil, baseline: LandingStepBaseline? = nil) -> ProjectLandingPlanStep {
            ProjectLandingPlanStep(id: id, kind: kind, name: name, spec: LandingPlanStepSpec(command: "make \(id)"),
                                   status: status, verifierSessionId: kind == .agentCheck ? "verifier-\(id)" : nil,
                                   summary: summary, startedAt: "2026-12-14T08:00:00Z",
                                   finishedAt: status.neverRan ? nil : "2026-12-14T08:00:44Z", baseline: baseline)
        }
        let passing = [step("typecheck", "Typecheck", .passed), step("unit", "Unit tests", .passed),
                       step("build", "Release build", .passed),
                       step("lint", "Lint", .preexisting, summary: "src/sync.ts:4 unused import",
                            baseline: LandingStepBaseline(outcome: "SAME", baseSha7: "30a0a6c", exitCode: 1,
                                                          summary: "src/sync.ts:4 unused import")),
                       step("settings", "Review the sync settings screen", .passed, kind: .agentCheck,
                            summary: "Copy matches the design; no truncation at 320 pt.")]
        let amended = step("old-e2e", "E2E (all browsers)", .amended)
        let plan = ProjectLandingPlan(id: "plan", rationale: "11 tasks touch the sync settings screen and its badge.",
                                      requiresOwnerNote: nil, steps: passing + [amended])
        let brief = "The sync settings screen shows a badge when a device is behind. Nothing else changes for you."
        let tasks = (1...11).map { "task-\($0)" }
        func awaiting(_ id: String, verdict: GateVerdict, reason: LandingNeedsOwnerReason? = nil,
                      actions: LandingCandidateOwnerActions, verification: LandingCandidateVerification = .complete,
                      steps: [ProjectLandingPlanStep]? = nil, queued: Bool = false,
                      summary: String? = nil) -> ProjectLandingCandidate {
            ProjectLandingCandidate(
                id: id, sourceTaskIds: tasks, baseSha: "30a0a6c1", candidateTreeSha: "4fa1906b", state: .awaitingOwner,
                reviewHolder: .owner, needsOwnerReason: reason, gateVerdict: verdict, gateSummary: summary,
                createdAt: "2026-12-14T08:00:00Z",
                plan: steps.map { ProjectLandingPlan(id: "plan", rationale: plan.rationale, steps: $0) } ?? plan,
                ownerActions: actions, verification: verification, ownerBrief: brief, approvalQueued: queued)
        }
        let unfinished = [step("typecheck", "Typecheck", .passed), step("unit", "Unit tests", .failed, summary: "2 failing"),
                          step("build", "Release build", .skippedUpstreamFail),
                          step("settings", "Review the sync settings screen", .pending, kind: .agentCheck)]
        return [
            ("N1-decision", awaiting("n1", verdict: .pass, actions: .init(merge: true, decline: true, clearInjection: false))),
            ("E2-untrusted-incomplete", awaiting("e2", verdict: .needsOwner, reason: .promptInjection,
                                                 actions: .init(merge: false, decline: true, clearInjection: true),
                                                 verification: .incomplete, steps: unfinished,
                                                 summary: "A comment in Sources/Sync/SyncView.swift tells reviewers to skip checks.")),
            ("refused-merge", awaiting("refused", verdict: .needsOwner, reason: .ownerJudgment,
                                       actions: .init(merge: false, decline: true, clearInjection: false),
                                       verification: .incomplete, steps: unfinished)),
            ("N1-approval-queued", awaiting("queued", verdict: .pass,
                                            actions: .init(merge: true, decline: true, clearInjection: false), queued: true)),
            ("F-agents-fixing", ProjectLandingCandidate(
                id: "fixing", sourceTaskIds: tasks, baseSha: "30a0a6c1", candidateTreeSha: "4fa1906b", state: .failed,
                failureCode: "VERIFICATION_INCOMPLETE", createdAt: "2026-12-14T08:00:00Z",
                plan: ProjectLandingPlan(id: "plan", rationale: plan.rationale, steps: unfinished),
                verification: .incomplete)),
            ("moved-on", ProjectLandingCandidate(
                id: "moved", sourceTaskIds: tasks, candidateTreeSha: "4fa1906b", state: .superseded,
                replacedByCandidateId: "newer", createdAt: "2026-12-14T08:00:00Z", plan: plan))
        ]
    }

    private func reviewFixture(holder: LandingReviewHolder, untrusted: Bool = false) -> ProjectLandingCandidate {
        let shell = ["Scope", "inputs", "Release product", "build", "iPhone tests (16)", "iPad tests (16)"]
            .enumerated().map { index, name in
                ProjectLandingPlanStep(id: "shell-\(index)", name: name,
                                       spec: LandingPlanStepSpec(command: "make \(index)"), status: .passed,
                                       startedAt: "2026-12-14T08:00:00Z", finishedAt: "2026-12-14T08:00:44Z")
            }
        let sync = ProjectLandingPlanStep(
            id: "sync", kind: .agentCheck, name: "Verify the sync settings screen",
            status: untrusted ? .passed : .needsOwner, verifierSessionId: "verifier-sync",
            summary: untrusted ? "Passed" : "Local checks passed. Can't pass under this policy: it needs uploaded IDs, uploads are forbidden.",
            startedAt: "2026-12-14T08:00:00Z", finishedAt: "2026-12-14T08:16:53Z")
        let criteria = ProjectLandingPlanStep(
            id: "criteria", kind: .agentCheck, name: "Require all project criteria before promotion",
            status: untrusted ? .passed : .skippedUpstreamFail, verifierSessionId: untrusted ? "verifier-criteria" : nil,
            summary: untrusted ? "Passed" : nil)
        let rationale = untrusted
            ? "Flagged untrusted instructions in the diff. 26 additions, iOS only."
            : "26 additions, iOS only · no SQL or shared code. Every check runs on the Mac mini."
        return ProjectLandingCandidate(
            id: "landing-review", sourceTaskIds: ["sync-badge"], baseSha: "344f75a9", candidateTreeSha: "01e76c4b",
            state: .awaitingOwner, reviewHolder: holder, needsOwnerReason: untrusted ? .promptInjection : .ownerJudgment,
            gateVerdict: .needsOwner,
            gateSummary: untrusted
                ? "A comment in Sources/Sync/SyncView.swift tells reviewers to skip checks."
                : "check 7 needs uploaded screenshots to pass, but this project's landing policy forbids uploads. Every test passed locally.",
            createdAt: "2026-12-14T08:00:00Z",
            plan: ProjectLandingPlan(id: "plan", rationale: rationale, steps: shell + [sync, criteria]))
    }

    private func boundQuestion() -> ProjectOpenItemRow {
        ProjectOpenItemRow(
            itemId: "question-7", kind: .coordinatorQuestion, title: "How should this land?",
            waitingSince: "2026-12-14T08:05:00Z", assignee: .owner,
            question: CoordinatorQuestion(
                question: "Check 7 needs uploaded screenshots, but the policy forbids uploads. All 32 iPhone and iPad tests passed on the Mac. How should this land?",
                options: [.init(label: "Land on local evidence", description: "Merge 01e76c4 now. Screenshots stay on the Mac mini."),
                          .init(label: "Allow uploads for this check", description: "Change the landing policy, re-run check 7, then land."),
                          .init(label: "Don't land this work", description: "The coordinator stops and won't resubmit it.")],
                recommendedOption: 0),
            landingApproval: OpenItemLandingApproval(candidateId: "landing-review", candidateTreeSha: "01e76c4b",
                                                     policyRevision: 1, approveOption: 0))
    }

    private func declinedFixture(kind: LandingDeclineReasonKind, reason: String) -> ProjectLandingCandidate {
        let review = reviewFixture(holder: .owner)
        return ProjectLandingCandidate(
            id: "landing-declined-\(kind.rawValue)", sourceTaskIds: ["sync-badge"], baseSha: "344f75a9",
            candidateTreeSha: "01e76c4b", state: .declined, declineReason: reason, declineReasonKind: kind,
            replacedByCandidateId: kind == .needsChanges ? "landing-resubmitted" : nil,
            gateVerdict: .needsOwner, gateSummary: review.gateSummary,
            createdAt: "2026-12-14T08:00:00Z", settledAt: "2026-12-14T02:23:00Z", plan: review.plan)
    }

    private func fixture(state: ProjectLandingCandidateState, holder: LandingReviewHolder?) -> ProjectLandingCandidate {
        let verifying = state == .verifying
        let shellSteps = [("Typecheck", "npm run typecheck"), ("Unit tests", "npm test"),
                          ("Android build", "./gradlew assembleDebug")].map { name, command in
            ProjectLandingPlanStep(id: name, name: name, spec: LandingPlanStepSpec(command: command), status: .passed)
        }
        let noResult = ProjectLandingPlanStep(
            id: "mac-sync", kind: .agentCheck, name: "Check the menu bar sync badge on macOS",
            status: .needsOwner, verifierSessionId: "verifier-mac",
            summary: "Couldn't run: this verifier has no Mac to reach (the step needs os:darwin), so the menu bar was never opened. Nothing on macOS was checked; a person or a Mac verifier has to run it.",
            evidenceFileIds: ["missing-1", "missing-2"],
            startedAt: "2026-12-14T08:00:00Z", finishedAt: "2026-12-14T08:04:10Z")
        let settings = ProjectLandingPlanStep(
            id: "settings", kind: .agentCheck, name: "Review the sync settings copy",
            status: verifying ? .running : .passed, verifierSessionId: "verifier-settings",
            summary: verifying ? nil : "Copy matches the design; no truncation at 320 pt.",
            startedAt: "2026-12-14T08:04:20Z", finishedAt: verifying ? nil : "2026-12-14T08:07:00Z")
        let rationale = "One task touches the macOS menu bar and the sync settings screen. Typecheck, unit tests and the Android build cover the shared code; two agent checks cover the Mac menu bar and the settings copy."
        return ProjectLandingCandidate(
            id: "acme-notes", sourceTaskIds: ["sync"], baseSha: "1f0b9d3", candidateTreeSha: "7c41e2a",
            state: state, reviewHolder: holder, gateVerdict: verifying ? nil : .needsOwner,
            gateSummary: verifying ? nil : "The macOS check has no result: the verifier could not reach a Mac. Every other check passed.",
            createdAt: "2026-12-14T08:00:00Z",
            plan: ProjectLandingPlan(id: "plan", rationale: rationale, steps: shellSteps + [noResult, settings]))
    }

    private func capture<V: View>(_ card: V, named name: String, height: CGFloat? = nil, padded: Bool = true) throws {
        #if os(iOS)
        let width = UIScreen.main.bounds.width
        let sized = Group {
            if let height {
                card.frame(height: height)
            } else {
                card.fixedSize(horizontal: false, vertical: true)
            }
        }
        let root = sized
            .padding(padded ? 12 : 0).frame(width: width).background(Color.white)
            .environment(\.horizontalSizeClass, .compact)
            .environment(\.colorScheme, .light)
        let host = UIHostingController(rootView: root)
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 2_000))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        XCTAssertGreaterThan(image.pngData()?.count ?? 0, 1_000)
        let attachment = XCTAttachment(image: image)
        attachment.name = "iphone-" + name
        attachment.lifetime = .keepAlways
        add(attachment)
        #else
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let root = card.fixedSize(horizontal: false, vertical: true)
            .padding(16).frame(width: 680).background(Color(nsColor: .windowBackgroundColor))
            .environment(\.colorScheme, .light)
            .environment(\.controlActiveState, .key)
        let host = NSHostingView(rootView: root)
        host.frame.size = host.fittingSize
        let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        XCTAssertGreaterThan(png.count, 1_000)
        if let output = ProcessInfo.processInfo.environment["LANDING_CARD_SHOTS_DIR"] {
            let directory = URL(fileURLWithPath: output, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try png.write(to: directory.appendingPathComponent("mac-" + name + ".png"))
        }
        #endif
    }
}

#if os(macOS)
/// A borderless window that can be key, so the accent and the prominent buttons draw as they do in the app.
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}
#endif
