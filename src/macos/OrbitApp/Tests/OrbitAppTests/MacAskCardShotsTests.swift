#if os(macOS)
import AppKit
@testable import OrbitKit
import SwiftUI
import XCTest
@testable import OrbitApp

/// The Mac's question cards as the conversation draws them: whole, with the answers on them and no
/// preview. Writes PNGs to MAC_ASK_CARD_SHOTS_DIR when it is set.
@MainActor
final class MacAskCardShotsTests: XCTestCase {
    func testCards() throws {
        for (name, tool, input) in Self.asks {
            let kind: PendingApproval.Kind = tool == "ExitPlanMode" ? .plan : .tool
            let approval = PendingApproval(id: name, kind: kind, toolName: tool,
                                           input: try JSONDecoder().decode(JSONValue.self, from: Data(input.utf8)))
            for dark in [false, true] {
                try shoot("\(name)-\(dark ? "dark" : "light")", ApprovalCard(console: console(), approval: approval), dark: dark)
            }
        }
        // The same three kinds, asked by a SubAgent whose delegate call is not loaded: named "Agent".
        for (name, kind, tool, input) in [
            ("subagent-bash", .tool, "Bash", #"{"command":"swift test"}"#),
            ("subagent-plan", .plan, "ExitPlanMode", #"{"plan":"Read the callback, then fix it."}"#),
            ("subagent-question", .question, "AskUserQuestion",
             #"{"questions":[{"question":"Which one?","header":"Pick","options":[{"label":"A"},{"label":"B"}]}]}"#),
        ] as [(String, PendingApproval.Kind, String, String)] {
            let approval = PendingApproval(id: name, kind: kind, toolName: tool,
                                           input: try JSONDecoder().decode(JSONValue.self, from: Data(input.utf8)),
                                           toolUseId: "run9:toolu_1", subagentRunId: "run9")
            for dark in [false, true] {
                try shoot("\(name)-\(dark ? "dark" : "light")", ApprovalCard(console: console(), approval: approval), dark: dark)
            }
        }
        for dark in [false, true] {
            try shoot("subagent-named-\(dark ? "dark" : "light")",
                      frame("Create task?", MacCardFace())
                        .environment(\.askingSubagent, "Agent · Port the retry to the Go runner"), dark: dark)
        }
        let en = OrbitL10n(.en)
        // The frames the delivered cards wear, whose rows come from the server's reads.
        for dark in [false, true] {
            try shoot("frames-\(dark ? "dark" : "light")", VStack(spacing: 14) {
                frame("A weakening change to this project’s ruler needs your decision", MacCardFace(tone: .warning, chip: .orbit(en)))
                frame("The coordinator has a question",
                      MacCardFace(tone: .question, chip: .init(text: "FROM COORDINATOR", brand: true)))
                frame("Does this evidence settle the task?",
                      MacCardFace(chip: .orbit(en), note: "submitted 7:59 PM", stackedActions: true))
                frame("Merge conflict on the project branch",
                      MacCardFace(tone: .warning, chip: .orbit(en), tag: .init(text: "With you", tint: .brand),
                                  footer: "Yours since 7:59 PM"))
                frame("You answered the coordinator", MacCardFace(tone: .record, chip: .orbit(en), hasActions: false))
            }, dark: dark)
            try shoot("requests-\(dark ? "dark" : "light")", requests(), dark: dark)
        }
    }

    // MARK: settings changes

    func testSettingsChanges() throws {
        let model = OwnerRequestsModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        func request(_ id: String, _ state: String) throws -> OwnerRequest {
            try JSONDecoder().decode(OwnerRequest.self, from: Data("""
            {"id":"\(id)","kind":"SETTINGS_CHANGE","state":"\(state)","title":"Change 3 settings?",
             "why":"You asked to read replies in Chinese.","blocksTaskIds":[],"askedBySessionId":"S1",
             "createdAt":"\(Self.ago(120))","payload":{"changes":[
               {"key":"translationEnabled","from":false,"to":true,"tier":1},
               {"key":"translationLanguage","from":"en","to":"zh-Hans","tier":1},
               {"key":"defaultPermissionMode","from":"default","to":"plan","tier":2}]}}
            """.utf8))
        }
        let s1 = try request("s1", "PENDING")
        let s2 = try request("s2", "DONE")
        let s3 = try request("s3", "DECLINED")
        let cards = VStack(spacing: 14) {
            SettingsChangeCardView(model: model, request: s1)
            SettingsChangeCardView(model: model, request: s2)
            SettingsChangeCardView(model: model, request: s3)
        }
        for dark in [false, true] { try shoot("settings-change-\(dark ? "dark" : "light")", cards, dark: dark) }
    }

    // MARK: exceptions

    /// Each exception card as the coordinator's conversation draws it, off the read that publishes the item.
    func testExceptions() throws {
        let check = IntegrationCheckResult(name: "tests", command: "npm test", exitCode: 1, durationMs: 84_000,
                                           outputTail: "FAIL src/login.test.ts\n  expected 302, got 200\nTests: 1 failed, 214 passed")
        let task = OpenItemFacts.Task(id: "01a03f58-40bd-76ac-85c1-d9c6b29f8ca9", title: "Fix the login redirect")
        let checkFacts = OpenItemFacts(task: task, targetRef: "refs/heads/project/launch", targetSha: "9f8b79ae0797",
                                       nothingLanded: true, check: check, branchUnchanged: true)
        let conflictFacts = OpenItemFacts(task: task, targetRef: "refs/heads/project/launch", targetSha: "9f8b79ae0797",
                                          files: ["src/login.ts", "src/session.ts"], nothingLanded: true)
        func row(_ id: String, _ kind: ProjectOpenItemKind, _ title: String, facts: OpenItemFacts? = nil,
                 reason: ProjectOpenItemAssigneeReason = .chainLimit, episode: String? = nil,
                 actions: [ProjectOpenItemAction], required: String, primary: ProjectOpenItemAction? = nil,
                 handledBy: [OpenItemFixTask]? = nil, handling: OpenItemHandling? = nil,
                 chat: ProjectOpenItemRow.Chat? = .init(sessionId: "S1"), outcome: OpenItemOutcome? = nil) -> ProjectOpenItemRow {
            ProjectOpenItemRow(itemId: id, kind: kind, title: title, waitingSince: Self.ago(10_800),
                               assigneeReason: reason, escalatedAt: reason == .escalated ? Self.ago(3_600) : nil,
                               taskId: task.id, sessionId: "489fc485-949c-533a-9b56-7712a68762ef",
                               fuseEpisodeId: episode, integrationJobId: "job-1", actions: actions,
                               requiredAction: required, primaryAction: primary, handledBy: handledBy,
                               facts: facts, handling: handling, chat: chat, outcome: outcome)
        }
        let doors: [ProjectOpenItemAction] = [.retry, .askCoordinatorAgain, .openTaskSession, .cancelTask]
        let failed = "Task check failed: Fix the login redirect", conflict = "Merge conflict: Fix the login redirect"
        let open: [(name: String, row: ProjectOpenItemRow)] = [
            ("conflict", row("i1", .integrationConflict, conflict, facts: conflictFacts, actions: doors,
                             required: "Resolve the conflict in the task’s branch, then run the landing again.", primary: .retry)),
            ("check-failed", row("i2", .integrationCheckFailed, failed, facts: checkFacts, actions: doors,
                                 required: "Fix what the check found, then run it again.", primary: .retry)),
            ("who-fixes", row("i3", .integrationCheckFailed, failed, facts: checkFacts, reason: .escalated, actions: doors,
                              required: "Fix what the check found, then run it again.", primary: .askCoordinatorAgain)),
            ("handling", row("i4", .integrationCheckFailed, failed, facts: checkFacts,
                             actions: [.openTaskSession, .cancelTask], required: "Wait for the rerun.",
                             handling: OpenItemHandling(reason: "The runner was out of disk.", startedAt: Self.ago(240),
                                                        jobKind: "LAND_TASK", generation: 3, state: "RUNNING"))),
            ("fixing", row("i5", .taskFailed, "Task failed: Fix the login redirect",
                           facts: OpenItemFacts(task: task, failure: .init(how: "EXIT_CODE", exitCode: 1, attempt: 2, limit: 3)),
                           actions: doors, required: "Wait for the repair, or take it over.",
                           handledBy: [OpenItemFixTask(taskId: "01a03f58-40bd-76ac-85c1-d9c6b29f8caa",
                                                       title: "Repair the login redirect", state: "RUNNING")])),
            ("scope", row("i10", .deliveryReview, "Fix the login redirect",
                          facts: OpenItemFacts(task: task, targetRef: "refs/heads/project/launch", targetSha: "9f8b79ae0797",
                                               files: ["src/login.ts", "docs/login.md"],
                                               review: .init(reason: "OUTSIDE_DECLARED_SCOPE", declaredPaths: ["src/login.ts"])),
                          actions: [.openTaskSession], required: "Say whether the extra file may land.")),
            ("no-chat", row("i6", .integrationConflict, conflict, facts: conflictFacts, actions: [.openTaskSession, .cancelTask],
                            required: "Resolve the conflict in the task’s branch.",
                            chat: .init(refusal: "NO_COORDINATOR"))),
        ]
        let pause = row("i7", .fusePaused, "The coordinator paused itself", reason: .defaultReason, episode: "e1",
                        actions: [.resume], required: "Read what it did, then resume it.", primary: .resume)
        let settled = [
            row("i8", .integrationCheckFailed, failed, facts: checkFacts, actions: [], required: "Fix what the check found, then run it again.",
                outcome: OpenItemOutcome(resolution: "RESOLVED", resolvedAt: Self.ago(600), note: "The rerun passed.")),
            row("i9", .integrationConflict, conflict, facts: conflictFacts, actions: [], required: "Resolve the conflict in the task’s branch.",
                chat: .init(refusal: "SUPERSEDED"),
                outcome: OpenItemOutcome(resolution: "RETRIED", resolvedAt: Self.ago(900), supersededByItemId: "i1")),
        ]
        let console = console()
        console.seedOpenItemsForTesting(ProjectOpenItemsView(needsYou: open.map(\.row) + [pause], settled: settled),
                                        projectID: "p1", title: "Launch")
        func card(_ kind: DeliveredDecisionCard.Kind) -> some View {
            DeliveredDecisionCardView(console: console, card: DeliveredDecisionCard(kind: kind))
        }
        for dark in [false, true] {
            let tone = dark ? "dark" : "light"
            for item in open {
                try shoot("exception-\(item.name)-\(tone)", card(.escalatedItem(itemID: item.row.itemId)), dark: dark)
            }
            try shoot("exception-pause-\(tone)", card(.fusePause(itemID: "i7")), dark: dark)
            try shoot("exception-handled-\(tone)", card(.escalatedItem(itemID: "i8")), dark: dark)
            try shoot("exception-superseded-\(tone)", card(.escalatedItem(itemID: "i9")), dark: dark)
        }
    }

    // MARK: the merge review

    /// The review window over the window it opens on, in each state it has presses for.
    func testMergeReviews() throws {
        let tasks = [PromotionTask(taskId: "t1", title: "Fix the login redirect"), PromotionTask(taskId: "t2", title: "Keep the session")]
        func view(_ id: String, _ state: PromotionState, checks: [IntegrationCheckResult] = [], conflicts: [String] = [],
                  execution: ProjectPromotionView.Execution? = nil, recheck: ProjectPromotionView.Recheck? = nil,
                  merged: ProjectPromotionView.Merged? = nil) -> ProjectPromotionView {
            ProjectPromotionView(promotionId: id, state: state, sourceRef: "refs/heads/project/launch", sourceSha: "9f8b79ae0797",
                                 upstreamRef: "refs/heads/main", commitsAhead: 7, filesChanged: 12, taskIds: tasks.map(\.taskId),
                                 tasks: tasks, checks: checks, conflicts: conflicts, askedAt: Self.ago(7_200),
                                 decidedAt: state == .blocked ? Self.ago(3_600) : nil, merged: merged, execution: execution,
                                 landsTreeSha: "5c323c8aaaaa", upstreamShaChecked: "1caf45abbbbb",
                                 upstream: .init(syncedAt: Self.ago(5_400)), recheck: recheck)
        }
        func holder(_ id: String, _ assignee: ProjectOpenItemAssignee) -> ProjectOpenItemRow {
            ProjectOpenItemRow(itemId: "i-\(id)", kind: .integrationConflict, title: "Merge conflict", waitingSince: Self.ago(3_600),
                               assignee: assignee, assigneeReason: .escalated, promotionId: id)
        }
        let passed = [IntegrationCheckResult(name: "tests", command: "npm test", durationMs: 252_000)]
        let files = ["src/login.ts", "src/session.ts"]
        let source = MergeSource(
            views: [view("asking", .ready, checks: passed),
                    view("merging", .rechecking, checks: passed, execution: .init(state: "RUNNING", phase: "CHECK", startedAt: Self.ago(60)),
                         recheck: .init(upstreamMovedBy: 2, startedAt: Self.ago(130), typicalMs: 252_000)),
                    view("blocked", .blocked, conflicts: files), view("blocked-yours", .blocked, conflicts: files)],
            items: ProjectOpenItemsView(needsYou: [holder("blocked-yours", .owner)],
                                        withCoordinator: [holder("blocked", .coordinator)]))
        let receipt = view("merged", .merged, checks: passed,
                           merged: .init(sha: "3a4b5c6d7e8f", at: Self.ago(600), automatic: true, revert: "git revert -m 1 3a4b5c6"))
        for dark in [false, true] {
            for id in ["asking", "merging", "blocked", "blocked-yours"] {
                let review = PromotionReviewSheet(source: source, promotionID: id, askReason: PromotionCards.askReason("main"),
                                                  onLetAgentPush: {}, onChat: { _, _ in },
                                                  onSeeException: id == "blocked-yours" ? { _ in } : nil,
                                                  onOpenCoordinator: id == "blocked" ? {} : nil)
                try shootSheet("merge-review-\(id)-\(dark ? "dark" : "light")", review, dark: dark)
            }
            try shootSheet("merge-receipt-\(dark ? "dark" : "light")", PromotionReceiptSheet(promotion: receipt), dark: dark)
        }
    }

    /// Presents `sheet` as the app does and draws the window it opens in.
    private func shootSheet<V: View>(_ name: String, _ sheet: V, dark: Bool) throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)
        let host = NSHostingView(rootView: Color.clear.frame(width: 900, height: 760)
            .sheet(isPresented: .constant(true)) { sheet.environment(\.controlActiveState, .key) })
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 760)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        defer { window.contentView = nil; window.orderOut(nil) }
        for _ in 0..<40 where window.attachedSheet == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
        let shown = try XCTUnwrap(window.attachedSheet, "\(name): the review never opened")
        RunLoop.main.run(until: Date().addingTimeInterval(0.8))
        try write(name, XCTUnwrap(shown.contentView?.superview ?? shown.contentView))
        window.endSheet(shown)
    }

    private static func ago(_ seconds: TimeInterval) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(-seconds))
    }

    /// What a session asks the owner to do: waiting, put off, answered.
    private func requests() -> some View {
        let model = OwnerRequestsModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        model.runnerName = { _ in "HPC" }
        model.seed(open: [], all: [], saved: [AccountSecret(id: "a1", label: "openai")])
        func request(_ id: String, _ kind: OwnerRequestKind, _ state: OwnerRequestState = .pending, title: String,
                     secret: OwnerRequestSecretSpec? = nil) -> OwnerRequest {
            let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-120))
            return OwnerRequest(id: id, kind: kind, state: state, title: title,
                                why: "The nightly job stops here:\n\n- it needs `rclone`\n- it needs your **answer**",
                                ifUnanswered: "tonight’s backup is skipped.", secretSpec: secret,
                                askedBySessionId: "S1", resolvedAt: state == .pending ? nil : at,
                                resolvedByUserId: state == .pending ? nil : "me", createdAt: at)
        }
        return VStack(spacing: 14) {
            OwnerRequestCard(model: model, request: request("r1", .confirm, title: "Is the backup bucket public?"),
                             onChat: { _ in })
            OwnerRequestCard(model: model, request: request("r2", .secret, title: "An OpenAI key", secret:
                OwnerRequestSecretSpec(name: "API key", runnerId: "r-hpc", envVar: "OPENAI_API_KEY")), onChat: { _ in })
            OwnerRequestSnoozedLine(model: model, request: request("r3", .confirm, title: "Check the invoice"),
                                    until: Date().addingTimeInterval(3600))
            OwnerRequestResolvedLine(model: model, request: request("r4", .confirm, .done, title: "Is the bucket public?"))
            OwnerRequestResolvedLine(model: model, request: request("r5", .confirm, .declined, title: "Rotate the key"))
            ProjectReopenCardView(model: model, request: request("r6", .projectReopen, title: "Reopen project “Share”?"))
            ProjectReopenCardView(model: model, request: request("r7", .projectReopen, .done, title: "Reopen project “Share”?"))
        }
    }

    private func frame(_ title: String, _ face: MacCardFace) -> some View {
        MacAskCard(title: title, face: face) {
            ApprovalHeader(symbol: "checklist", title: "Not drawn twice", tone: .orange)
            Text("The body of the card.").font(.orbitProse)
        } actions: {
            ApprovalActions {
                Button {} label: { Text("Confirm done") }.cardAction(.primary)
                Button {} label: { Text("Chat about this") }.cardAction(.secondary)
                Button {} label: { Text("Not ready") }.cardAction(.primary).disabled(true)
            }
        }
    }

    private func console() -> ConsoleModel {
        let base = URL(string: "https://ask-card-shots.invalid")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(sessionID: "S1", agentID: "a1", baseURL: base, tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: base, tokenStore: tokens))
    }

    private func shoot<V: View>(_ name: String, _ card: V, dark: Bool) throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)
        let console = console()
        let root = card
            .frame(width: 720).padding(16)
            .background(OrbitTokens.Palette.bgBase)
            .environment(AppModel()).environment(ApprovalReviewDrafts()).environment(console.attachments)
            .environment(\.controlActiveState, .key)
        let host = NSHostingView(rootView: root)
        host.frame.size = host.fittingSize
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        defer { window.contentView = nil; window.orderOut(nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        host.layoutSubtreeIfNeeded()
        XCTAssertGreaterThan(host.bounds.height, 80, name)
        try write(name, host)
    }

    private func write(_ name: String, _ view: NSView) throws {
        view.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        guard let output = ProcessInfo.processInfo.environment["MAC_ASK_CARD_SHOTS_DIR"] else { return }
        let directory = URL(fileURLWithPath: output, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        try png.write(to: directory.appendingPathComponent("\(name).png"))
    }

    private static let asks: [(String, String, String)] = [
        ("batch-graph", "orbit_task_batch", #"""
        {"preview":{"taskCount":6,"startingNow":0,"blocked":4,"needsManualStart":2,"notDispatchable":0,
         "internalEdges":5,"externalEdges":0,"lists":[{"title":"Launch"}],"titlesTruncated":0,"tasks":[
         {"title":"Write the schema","ref":"a"},{"title":"Pick the queue","ref":"b"},
         {"title":"Build the API","ref":"c","dependsOnRefs":["a","b"]},
         {"title":"Build the page","ref":"d","dependsOnRefs":["c"]},
         {"title":"Build the phone screen","ref":"e","dependsOnRefs":["c"]},
         {"title":"Check the whole flow","ref":"f","dependsOnRefs":["d"]}]}}
        """#),
        ("batch-list", "orbit_task_batch", #"""
        {"preview":{"taskCount":8,"startingNow":0,"blocked":0,"needsManualStart":3,"notDispatchable":3,
         "titlesTruncated":2,"tasks":[
         {"title":"Fix the login redirect"},{"title":"Trim the runner's log","dependsOnTaskIds":["x"]},
         {"title":"Say which folder a workspace is on when two workspaces of one machine share a name, wherever the name is drawn"}]}}
        """#),
        ("create", "orbit_task_create", #"""
        {"title":"Fix the login redirect","description":"Read the callback first.","acceptanceCriteria":"The redirect lands on the page asked for.",
         "completionCriterion":"EXECUTABLE","preview":{"taskCount":1,"startingNow":1,"lists":[{"title":"Launch"}],"tasks":[{"title":"Fix the login redirect"}]}}
        """#),
        ("create-project", "orbit_project_create", #"""
        {"title":"Atlas","goal":"Ship the atlas.","brief":"Start from the **old map**.","acceptanceCriteriaItems":[{"text":"The atlas opens."}],
         "coordinator":{"mode":"new","currentProject":{"title":"Launch"},"workspace":{"name":"web"}}}
        """#),
        ("dag", "orbit_dag_change", #"""
        {"note":"The page no longer needs the queue.","preview":{"listTitle":"Launch","becomingRunnable":1,"becomingBlocked":0,
         "becomingManual":1,"edgesBefore":5,"edgesAfter":4,"ops":[
         {"op":"remove","taskTitle":"Build the page","dependsOnTitle":"Pick the queue"},
         {"op":"add","taskTitle":"Check the flow","dependsOnTitle":"Build the page","noop":true}],
         "changes":[{"taskId":"t1","title":"Build the page","from":"BLOCKED","to":"READY"}]}}
        """#),
        ("blocker", "orbit_blocker_resolve", #"""
        {"projectTitle":"Launch","reason":"The key was added this morning.","blocker":{"requiredAction":"Add a **provider key**.","kind":"provider"}}
        """#),
        ("delete-runner", "orbit_runner_delete", #"""
        {"name":"mini","online":true,"workspaces":[{"id":"w1","name":"web","workDir":"/srv/web"}]}
        """#),
        ("bash", "Bash", #"{"command":"git add -A && git commit -m wip","description":"Commit the work so far"}"#),
        ("plan", "ExitPlanMode", ##"{"plan":"# Plan\n\n1. Read the callback\n2. Fix the redirect\n3. Add a test"}"##),
    ]
}

/// A project's merge as its review reads it, with no server behind it.
@MainActor
private final class MergeSource: PromotionReviewSource {
    let views: [ProjectPromotionView]
    let promotionOpenItems: ProjectOpenItemsView?
    let promotionLandings: [ProjectLandTask] = []
    let criteriaMet: (met: Int, total: Int)? = (3, 5)
    let promotionBlockers = [ProjectBlocker(id: "b1", kind: "DELIVERY_REVIEW", subjectTitle: "Keep the session", subjectType: "TASK",
                                            subjectId: "t2", detail: .init(reason: "OUTSIDE_DECLARED_SCOPE"))]

    init(views: [ProjectPromotionView], items: ProjectOpenItemsView) {
        self.views = views
        promotionOpenItems = items
    }

    func promotionStanding(_ promotionID: String) -> ProjectPromotionView? { views.first { $0.promotionId == promotionID } }
    func refreshPromotion() async {}
    func confirmMergeToMain(_ view: ProjectPromotionView) async -> String? { nil }
    func declineMergeToMain(_ view: ProjectPromotionView) async -> String? { nil }
    func cancelMergeToMain(_ view: ProjectPromotionView) async -> String? { nil }
}
#endif
