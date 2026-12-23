#if os(macOS)
import AppKit
import OrbitKit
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
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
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
#endif
