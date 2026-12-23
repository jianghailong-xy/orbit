import XCTest
@testable import OrbitKit

/// The Mac's question cards read as web's desktop cards do: the same headings, pills, buttons and
/// batch picture (`DesktopCards` against `ApprovalPanel.tsx` and `lib/batchGraph.ts`), drawn whole in
/// the conversation rather than behind a preview.
final class DesktopCardsParityTests: XCTestCase {
    private func source(_ path: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }

    private func batch(_ tasks: [BatchPreviewTask], starting: Int = 0, manual: Int = 0, edges: Int = 0,
                       lists: [String] = []) -> BatchApprovalPreview {
        BatchApprovalPreview(taskCount: tasks.count, startingNow: starting, blocked: 0, needsManualStart: manual,
                             notDispatchable: 0, edges: edges, lists: lists, tasks: tasks, titlesTruncated: 0)
    }

    private func task(_ title: String, ref: String? = nil, on refs: [String]? = nil,
                      outside: [String]? = nil) -> BatchPreviewTask {
        BatchPreviewTask(title: title, ref: ref, dependsOnRefs: refs, dependsOnTaskIds: outside)
    }

    func testHeadingsAndButtonsAreWebs() throws {
        let web = try source("src/web/src/components/ApprovalPanel.tsx")
        for template in ["`🧩 Confirm: create ${batch.taskCount ?? 0} task${batch.taskCount === 1 ? '' : 's'}?`",
                         "`🔗 Confirm: restructure dependencies in ${dag.preview.listTitle ?? 'this list'}?`",
                         "`📁 Confirm: create project “${create.title}”?`",
                         "`🚧 Confirm: this no longer blocks ${blocker.projectTitle || 'the project'}?`",
                         "`⏭ Confirm: land ${skipCheck.taskTitle || 'this task'} without the merge check?`",
                         "`🗑 Confirm: delete ${deleting.noun} “${deleting.name || `this ${deleting.noun}`}”?`",
                         "`⚙️ Confirm: ${writing.creating ? 'create' : 'change'} workspace “${writing.name || 'this workspace'}”?`",
                         "`🔌 Confirm: ${provider.verb} provider${provider.name ? ` “${provider.name}”` : ''}?`",
                         "'\(DesktopCards.plan)'", "'\(DesktopCards.createTask)'", "'\(DesktopCards.approve)'",
                         "'\(DesktopCards.chat)'", "'\(DesktopCards.reject)'", ">\(DesktopCards.alwaysAllowRemembers)<",
                         "\n            \(DesktopCards.alwaysAllow)\n",
                         "const MAX_SHOWN_RULES = \(DesktopCards.maxShownRules);",
                         ">\(DesktopCards.edgesWritten)<", ">\(DesktopCards.alreadySo)<", ">\(DesktopCards.changesState)<"] {
            XCTAssertTrue(web.contains(template), "ApprovalPanel.tsx no longer says \(template)")
        }
        XCTAssertTrue(try source("src/web/src/lib/conditions.ts").contains("'\(DesktopCards.createConditionTask)'"))

        XCTAssertEqual(DesktopCards.batch(6), "🧩 Confirm: create 6 tasks?")
        XCTAssertEqual(DesktopCards.batch(1), "🧩 Confirm: create 1 task?")
        XCTAssertEqual(DesktopCards.dag("Launch"), "🔗 Confirm: restructure dependencies in Launch?")
        XCTAssertEqual(DesktopCards.createProject("Atlas"), "📁 Confirm: create project “Atlas”?")
        XCTAssertEqual(DesktopCards.blocker(""), "🚧 Confirm: this no longer blocks the project?")
        XCTAssertEqual(DesktopCards.skipCheck(""), "⏭ Confirm: land this task without the merge check?")
        XCTAssertEqual(DesktopCards.delete("runner", ""), "🗑 Confirm: delete runner “this runner”?")
        XCTAssertEqual(DesktopCards.workspace(isCreate: false, "web"), "⚙️ Confirm: change workspace “web”?")
        XCTAssertEqual(DesktopCards.provider(.add, "Acme"), "🔌 Confirm: add provider “Acme”?")
        XCTAssertEqual(DesktopCards.provider(.delete, ""), "🔌 Confirm: delete provider?")
    }

    func testABatchStatesItsStartsEvenWhenNoneDo() {
        let quiet = batch([task("A"), task("B")], manual: 2)
        XCTAssertEqual(DesktopCards.impact(quiet, withZeroStarting: true).map(\.text),
                       ["0 start running within the minute", "2 need a manual start — nothing will trigger them"])
        XCTAssertEqual(DesktopCards.impact(quiet, withZeroStarting: true).map(\.tone), [.plain, .plain])
        XCTAssertEqual(DesktopCards.impact(quiet, withZeroStarting: false).count, 1)
        XCTAssertEqual(DesktopCards.impact(batch([task("A")], starting: 1), withZeroStarting: true).map(\.tone), [.run])
    }

    func testTheListLineAndTheCaption() {
        let chain = [task("A", ref: "a"), task("B", ref: "b", on: ["a"])]
        XCTAssertNil(DesktopCards.batchLands(batch(chain, edges: 1)), "no list, no line, as on web")
        XCTAssertEqual(DesktopCards.batchLands(batch(chain, edges: 1, lists: ["Launch"])), "into Launch · 1 dependency edge")
        XCTAssertEqual(DesktopCards.batchCaption(batch(chain)), "Tasks — a chain of 2")
        XCTAssertEqual(DesktopCards.waitsOn(task("C", on: ["a"], outside: ["x"])), "waits on 2")
        XCTAssertNil(DesktopCards.waitsOn(task("C")))
    }

    func testTheGraphIsWebsPreviewGraph() throws {
        XCTAssertNil(DesktopCards.batchGraph([task("A"), task("B")]), "unrelated tasks are a list")
        let tasks = [task("A", ref: "a"), task("B", on: ["a", "gone"]), task("C", outside: ["x"])]
        let graph = try XCTUnwrap(DesktopCards.batchGraph(tasks))
        XCTAssertEqual(graph.marks.map(\.id), ["a", "#2", "#3"])
        XCTAssertEqual(graph.marks.map(\.workState), ["READY", "BLOCKED", "BLOCKED"])
        XCTAssertEqual(graph.edges, [ProjectGraphEdge(sourceMarkId: "a", targetMarkId: "#2")])
        XCTAssertEqual(DesktopCards.waitsOutside(tasks), "1 waits on a task outside this batch")
        XCTAssertNil(DesktopCards.waitsOutside([task("A")]))
    }

    func testARestructureReadsTheTasksItMoves() throws {
        let json = #"{"preview":{"listTitle":"Launch","becomingRunnable":1,"becomingBlocked":2,"edgesBefore":3,"edgesAfter":2,"#
            + #""ops":[],"changes":[{"taskId":"t1","title":"Ship","from":"BLOCKED","to":"READY"},{"taskId":"t2","from":"READY","to":"BLOCKED"}]}}"#
        let input = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
        let dag = try XCTUnwrap(Approvals.dagPreview(from: input))
        XCTAssertEqual(dag.changes, [DagStateChange(title: "Ship", from: "BLOCKED", to: "READY"),
                                     DagStateChange(title: "t2", from: "READY", to: "BLOCKED")])
        XCTAssertEqual(DesktopCards.impact(dag).map(\.tone), [.run, .block])
        XCTAssertEqual(DesktopCards.impact(dag).map(\.text),
                       ["1 task become runnable — these start on the next sweep", "2 tasks stop being runnable"])
    }

    func testANewProjectSaysWhoCoordinatesItAndCarriesItsBrief() throws {
        func create(_ tool: String, _ json: String) throws -> CreateApprovalPreview {
            let input = try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8))
            return try XCTUnwrap(Approvals.createPreview(toolName: tool, from: input))
        }
        let spinOff = try create("orbit_project_create", #"{"title":"New","brief":"A self-contained brief","coordinator":"#
            + #"{"mode":"new","currentProject":{"title":"Existing"},"workspace":{"name":"Home"}}}"#)
        XCTAssertEqual(spinOff.brief, "A self-contained brief")
        XCTAssertEqual(spinOff.coordinatorLine, "This session coordinates Existing and stays with it. "
                       + "Approving creates this project and opens a new coordinator session in Home.")
        XCTAssertEqual(try create("orbit_project_create", #"{"coordinator":{"mode":"new","currentProject":null}}"#).coordinatorLine,
                       "Approving creates this project and opens a new coordinator session.")
        let bound = try create("orbit_project_create", #"{"coordinator":{"mode":"bind"}}"#).coordinatorLine
        XCTAssertEqual(bound, "This session becomes this project's coordinator.")
        XCTAssertEqual(try create("orbit_project_create", #"{"title":"New"}"#).coordinatorLine, "")
        let task = try create("orbit_task_create", #"{"brief":"B","coordinator":{"mode":"bind"}}"#)
        XCTAssertEqual([task.brief, task.coordinatorLine], ["", ""])

        let web = try source("src/web/src/components/ApprovalPanel.tsx")
        for words in ["\"\(bound)\"", "`This session coordinates ${projectTitle} and stays with it. `",
                      "Approving creates this project and opens a new coordinator session${workspaceName ? ` in ${workspaceName}` : ''}.`",
                      "createFoldLabel('brief', ", "{subagent ? `Agent · ${subagent}` : 'Agent'}"] {
            XCTAssertTrue(web.contains(words), "ApprovalPanel.tsx no longer says \(words)")
        }
    }

    /// The Mac draws these cards whole; only the ones web's desktop previews keep a sheet.
    func testTheMacDrawsTheCardsWholeAndKeepsThePreviewWhereWebDoes() throws {
        let views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
        let review = try source(views + "ApprovalReview.swift")
        XCTAssertTrue(review.contains("if let mac, !inReview {\n            MacAskCard("))
        let cards = try source(views + "ApprovalCards.swift")
        XCTAssertTrue(cards.contains("#if os(macOS)\n        MacAskCard(title: toolCall.heading, face: macFace)"))
        XCTAssertEqual(cards.components(separatedBy: "mac: MacCardFace(").count - 1, 12,
                       "evidence, owner (asked and returned), plan, criteria, acceptance, change, coordinator; "
                           + "the receipts of owner, criteria and acceptance; and a settled exception")
        XCTAssertEqual(try source(views + "ProjectDoneCards.swift").components(separatedBy: "MacCardFace").count - 1, 1,
                       "web's desktop previews Done, and so does the Mac; its receipt is drawn whole")
        let console = try source(views + "Console/ConsoleView.swift")
        XCTAssertTrue(console.contains("#if os(macOS)\n        // The Mac draws the others whole in the conversation, "
                                       + "so scrolling to one is all there is.\n        case .startProject, .projectDone:"))
    }
}
