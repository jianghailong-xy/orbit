import Foundation
import XCTest
@testable import OrbitKit

final class KeyboardStepLogicTests: XCTestCase {
    private func makeSession(id: String, title: String = "Session") -> Session {
        Session(
            id: id,
            title: title,
            status: .awaitingInput,
            agentId: "agent-1",
            assignedRunnerId: "runner-1",
            pendingApprovals: 0,
            branch: "main",
            updatedAt: "2026-12-08T04:10:00Z"
        )
    }

    // MARK: - Editable text caret rules (⌘↑ / ⌘↓)

    func testAllowsWorkspaceStepInEmptyTextField() {
        let empty = EditableTextCaret(textLength: 0, selectionLocation: 0, selectionLength: 0)
        XCTAssertTrue(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .previous, caret: empty))
        XCTAssertTrue(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .next, caret: empty))
    }

    func testAllowsWorkspaceStepOnlyAtMatchingEdgeInNonEmptyTextField() {
        let start = EditableTextCaret(textLength: 10, selectionLocation: 0, selectionLength: 0)
        XCTAssertTrue(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .previous, caret: start))
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .next, caret: start))

        let end = EditableTextCaret(textLength: 10, selectionLocation: 10, selectionLength: 0)
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .previous, caret: end))
        XCTAssertTrue(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .next, caret: end))

        let middle = EditableTextCaret(textLength: 10, selectionLocation: 5, selectionLength: 0)
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .previous, caret: middle))
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .next, caret: middle))
    }

    func testDefersWorkspaceStepDuringSelectionOrIMEComposition() {
        let selected = EditableTextCaret(textLength: 10, selectionLocation: 0, selectionLength: 10)
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .previous, caret: selected))
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .next, caret: selected))

        let composing = EditableTextCaret(textLength: 0, selectionLocation: 0, selectionLength: 0, hasMarkedText: true)
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .previous, caret: composing))
        XCTAssertFalse(KeyboardStepLogic.allowsWorkspaceStepInTextField(direction: .next, caret: composing))
    }

    // MARK: - Workspace stepping (⌘↑ / ⌘↓)

    func testNextWorkspaceIDStepsInOrderAndStopsAtEnds() {
        let workspaces = ["ws-1", "ws-2", "ws-3"]
        XCTAssertEqual(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: "ws-1", direction: .next), "ws-2")
        XCTAssertEqual(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: "ws-2", direction: .next), "ws-3")
        XCTAssertNil(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: "ws-3", direction: .next))
        XCTAssertEqual(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: "ws-3", direction: .previous), "ws-2")
        XCTAssertNil(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: "ws-1", direction: .previous))
        XCTAssertNil(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: nil, direction: .next))
        XCTAssertNil(KeyboardStepLogic.nextWorkspaceID(orderedIDs: workspaces, currentID: "missing", direction: .next))
        XCTAssertNil(KeyboardStepLogic.nextWorkspaceID(orderedIDs: [], currentID: "ws-1", direction: .next))
    }

    // MARK: - Session list stepping (↑ / ↓)

    func testVisibleSessionIDsOmitsCollapsedPinnedAndNeedsYouSections() {
        let sections = [
            SessionTimeSection(title: "Pinned", sessions: [makeSession(id: "p1"), makeSession(id: "p2")]),
            SessionTimeSection(title: "Needs you", sessions: [makeSession(id: "n1")]),
            SessionTimeSection(title: "Working", sessions: [makeSession(id: "w1")]),
            SessionTimeSection(title: "Today", sessions: [makeSession(id: "t1"), makeSession(id: "t2")]),
        ]

        XCTAssertEqual(
            KeyboardStepLogic.visibleSessionIDs(sections: sections, pinnedCollapsed: false, needsYouCollapsed: false),
            ["p1", "p2", "n1", "w1", "t1", "t2"]
        )
        XCTAssertEqual(
            KeyboardStepLogic.visibleSessionIDs(sections: sections, pinnedCollapsed: true, needsYouCollapsed: false),
            ["n1", "w1", "t1", "t2"]
        )
        XCTAssertEqual(
            KeyboardStepLogic.visibleSessionIDs(sections: sections, pinnedCollapsed: false, needsYouCollapsed: true),
            ["p1", "p2", "w1", "t1", "t2"]
        )
        XCTAssertEqual(
            KeyboardStepLogic.visibleSessionIDs(sections: sections, pinnedCollapsed: true, needsYouCollapsed: true),
            ["w1", "t1", "t2"]
        )
    }

    func testCurrentSessionRowIDResolvesDirectAndProjectRows() {
        let ordered = ["s1", "proj-1", "s2"]
        XCTAssertEqual(
            KeyboardStepLogic.currentSessionRowID(
                selectedSessionID: "s1",
                orderedIDs: ordered,
                selectedProjectID: nil
            ),
            "s1"
        )
        XCTAssertEqual(
            KeyboardStepLogic.currentSessionRowID(
                selectedSessionID: "member-9",
                orderedIDs: ordered,
                selectedProjectID: "proj-1"
            ),
            "proj-1"
        )
        XCTAssertEqual(
            KeyboardStepLogic.currentSessionRowID(
                selectedSessionID: "coord-1",
                orderedIDs: ordered,
                selectedProjectID: nil,
                projectCoordinatorIDsByProject: ["proj-1": "coord-1"]
            ),
            "proj-1"
        )
        XCTAssertNil(
            KeyboardStepLogic.currentSessionRowID(
                selectedSessionID: "other",
                orderedIDs: ordered,
                selectedProjectID: nil
            )
        )
    }

    func testNextSessionIDStepsStopsAtEndsAndEntersFromEdgesWhenUnselected() {
        let ids = ["s1", "s2", "s3"]

        XCTAssertEqual(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: "s1", direction: .next, view: .open), "s2")
        XCTAssertEqual(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: "s3", direction: .previous, view: .open), "s2")
        XCTAssertNil(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: "s1", direction: .previous, view: .open))
        XCTAssertNil(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: "s3", direction: .next, view: .open))

        // Nothing selected: ↓ enters from top, ↑ enters from bottom (except Trash).
        XCTAssertEqual(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: nil, direction: .next, view: .open), "s1")
        XCTAssertEqual(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: nil, direction: .previous, view: .open), "s3")
        XCTAssertEqual(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: nil, direction: .next, view: .completed), "s1")
        XCTAssertNil(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: nil, direction: .next, view: .trash))
        XCTAssertNil(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: nil, direction: .previous, view: .trash))
        // Trash still steps once a session is selected.
        XCTAssertEqual(KeyboardStepLogic.nextSessionID(orderedIDs: ids, currentID: "s1", direction: .next, view: .trash), "s2")
        XCTAssertNil(KeyboardStepLogic.nextSessionID(orderedIDs: [], currentID: nil, direction: .next, view: .open))
    }

    // MARK: - Wiring guards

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
        XCTFail("\(path) wasn't found above this test.")
        return ""
    }

    func testMacArrowShortcutsAreWiredAcrossMainViewAppModelAgentsViewAndPlatform() throws {
        let appModel = try appSource("AppModel.swift")
        XCTAssertTrue(appModel.contains("var activeWorkspaceIDForStep: String?"))
        XCTAssertTrue(appModel.contains("func stepWorkspace(_ direction: StepDirection) -> Bool"))
        XCTAssertTrue(appModel.contains("KeyboardStepLogic.nextWorkspaceID("))

        let mainView = try appSource("Views/MainView.swift")
        XCTAssertTrue(mainView.contains(".onMacWorkspaceArrowStep("))
        XCTAssertTrue(mainView.contains("model.stepWorkspace($0)"))
        XCTAssertTrue(mainView.contains("proxy.scrollTo(now)"), "sidebar scrolls newly stepped workspace into view")
        XCTAssertTrue(mainView.contains("guard press.modifiers.isEmpty else { return .ignored }"))

        let agentsView = try appSource("Views/AgentsView.swift")
        XCTAssertTrue(agentsView.contains("ScrollViewReader { scrollProxy in"))
        XCTAssertTrue(agentsView.contains(".onMacSessionListArrowStep("))
        XCTAssertTrue(agentsView.contains("stepSession($0, proxy: scrollProxy)"))
        XCTAssertTrue(agentsView.contains("KeyboardStepLogic.visibleSessionIDs("))
        XCTAssertTrue(agentsView.contains("KeyboardStepLogic.nextSessionID("))
        XCTAssertTrue(agentsView.contains("proxy.scrollTo(targetID)"))

        let platform = try appSource("Platform.swift")
        XCTAssertTrue(platform.contains("enum MacArrowKeyHandling"))
        XCTAssertTrue(platform.contains("selectableListTableIdentifier"))
        XCTAssertTrue(platform.contains("table.identifier == selectableListTableIdentifier"))
        XCTAssertTrue(platform.contains("NSEvent.addLocalMonitorForEvents(matching: .keyDown)"))
        XCTAssertTrue(platform.contains("NSEvent.removeMonitor(monitor)"))
    }

    // MARK: - Leaving the open session (⌘D, Complete, Move to Trash)

    func testSessionAfterLeavingOpensTheRowBelowElseAbove() {
        let ids = ["a", "b", "c"]
        XCTAssertEqual(KeyboardStepLogic.sessionAfterLeaving("a", orderedIDs: ids), "b")
        XCTAssertEqual(KeyboardStepLogic.sessionAfterLeaving("b", orderedIDs: ids), "c")
        XCTAssertEqual(KeyboardStepLogic.sessionAfterLeaving("c", orderedIDs: ids), "b")
    }

    func testSessionAfterLeavingIsNilForTheOnlyOrAnUnlistedRow() {
        XCTAssertNil(KeyboardStepLogic.sessionAfterLeaving("a", orderedIDs: ["a"]))
        XCTAssertNil(KeyboardStepLogic.sessionAfterLeaving("x", orderedIDs: ["a", "b"]))
        XCTAssertNil(KeyboardStepLogic.sessionAfterLeaving("a", orderedIDs: []))
    }
}
