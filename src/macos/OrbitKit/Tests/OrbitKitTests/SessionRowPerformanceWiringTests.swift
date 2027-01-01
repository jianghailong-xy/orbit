import Foundation
import OrbitKit
import XCTest

/// Regression guards for the macOS session-list 100%-CPU / AttributeGraph bloat fix:
///
/// 1. `SessionRow` must not attach per-row modal presentation modifiers (`.alert`,
///    `.confirmationDialog`, `.sessionRenameAlert`, `.orbitConfirmation`,
///    `.sessionCompletionConfirmation`). On macOS, modal preferences inside a `List` force
///    `GraphHost.preferenceValues()` to materialize and re-evaluate every row in the list.
///    Those modals live once on `RootView` (`OrbitApp.swift` / `OrbitiOSApp.swift`).
/// 2. `SessionListRow` must evaluate swipe actions and context menus lazily — never calling
///    `menu()` eagerly in `init` and never attaching `.swipeActions` on macOS.
/// 3. `SessionRow` and `SessionPick` conform to `Equatable`, and list call sites wrap
///    `SessionRow` in `.equatable()` so unchanged rows short-circuit.
/// 4. `EnclosingScrollViewProbe` is mounted once per `List` (`sessionDragScrollHost`), not
///    once per draggable row.
final class SessionRowPerformanceWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test." }
    }

    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    func testSessionRowHostsNoPerRowModalModifiers() throws {
        let actions = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionRowActions.swift")
        let row = try slice(actions, from: "struct SessionRow: View {", to: "\n}\n")
        for forbidden in [".sessionRenameAlert(", ".orbitConfirmation(", ".sessionCompletionConfirmation(",
                          ".alert(", ".confirmationDialog("] {
            XCTAssertFalse(row.contains(forbidden),
                           "SessionRow must not attach \(forbidden) per row; hoist to RootView")
        }
        let macRoot = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/OrbitApp.swift")
        let iosRoot = try repoSource("src/ios/Sources/OrbitiOSApp.swift")
        XCTAssertTrue(macRoot.contains(".sessionRowModals(model)"))
        XCTAssertTrue(iosRoot.contains(".sessionRowModals(model)"))
    }

    func testSessionListRowDefersMenuAndSkipsMacSwipeActions() throws {
        let shell = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        XCTAssertFalse(shell.contains("self.menu = menu()"),
                       "SessionListRow.init must not eagerly build the context menu for every row")
        XCTAssertTrue(shell.contains("LazyContextMenu(build: menu)"),
                      "contextMenu body must be wrapped in a lazy child View")
        let swipeable = try slice(shell, from: "@ViewBuilder private func swipeable", to: "private func systemSwipeActions")
        XCTAssertTrue(swipeable.contains("#else\n        row.contextMenu { LazyContextMenu(build: menu) }"),
                      "macOS rows must not build swipeActions")
    }

    func testSessionRowAndSessionPickShortCircuitUnchangedRows() throws {
        let actions = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionRowActions.swift")
        XCTAssertTrue(actions.contains("struct SessionPick: Equatable"))
        XCTAssertTrue(actions.contains("extension SessionRow: Equatable"))
        XCTAssertTrue(actions.contains("AgentSessionRow(session: session, deleted: isTrash, projectMark: projectMark).equatable()"),
                      "SessionRow must wrap inner AgentSessionRow content in .equatable(), not the outer List row")
        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        XCTAssertTrue(agents.contains("extension AgentSessionRow: Equatable"))
        let project = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionProjectPage.swift")
        XCTAssertTrue(project.contains("extension SessionProjectRowView: Equatable"))
        XCTAssertTrue(project.contains("SessionProjectRowView(row: row).equatable()"),
                      "SessionProjectListRow must wrap inner SessionProjectRowView content in .equatable()")
        let shell = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        let entryBody = try slice(shell, from: "struct SessionListEntryRow: View {", to: "extension SessionListEntryRow: Equatable")
        XCTAssertTrue(entryBody.contains("SessionProjectRowView(row: project).equatable()"))
        XCTAssertTrue(entryBody.contains(
            "AgentSessionRow(\n"
            + "                        session: session,\n"
            + "                        deleted: view == .trash,\n"
            + "                        showCompletedMark: view == .all && session.effectiveLifecycleState == .completed,\n"
            + "                        projectMark: mark\n"
            + "                    ).equatable()"
        ))
        // Wrapping outer List rows in `.equatable()` swallows List row traits (`listRowBackground`,
        // `listRowInsets`, `listRowSeparator`, `swipeActions`) on both macOS and iOS.
        let projectSessionRow = try slice(project, from: "private func sessionRow(", to: "\n    }")
        XCTAssertFalse(projectSessionRow.contains(".equatable()"),
                       "SessionProjectPage.sessionRow must not wrap the outer List row in .equatable()")
        let iosEntryBranch = try slice(entryBody, from: "#else", to: "#endif")
        XCTAssertFalse(iosEntryBranch.contains(".equatable()"),
                       "SessionListEntryRow iOS branch must not wrap outer SessionRow in .equatable()")
    }

    func testDragScrollProbeIsHostedOncePerListNotPerRow() throws {
        let drop = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionFolderDrop.swift")
        let sourceMod = try slice(drop, from: "func sessionDragSource(", to: "func sessionFolderDropTarget(")
        XCTAssertFalse(sourceMod.contains("EnclosingScrollViewProbe"),
                       "EnclosingScrollViewProbe must not be attached to every row")
        XCTAssertTrue(drop.contains("func sessionDragScrollHost("))
        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        let folder = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionFolderPage.swift")
        XCTAssertTrue(agents.contains(".sessionDragScrollHost(drag)"))
        XCTAssertTrue(folder.contains(".sessionDragScrollHost(drag)"))
    }

    func testSessionUsesCopyOnWriteStorageWithValueSemantics() throws {
        XCTAssertEqual(MemoryLayout<Session>.size, MemoryLayout<AnyObject>.size,
                       "Session must stay an 8-byte CoW handle so ForEach/array subscripts never copy ~107 fields")
        let original = Session(
            id: "sess-cow-1", title: "Original", status: .running,
            agentId: "agent-1", assignedRunnerId: "runner-1",
            pendingApprovals: 0, branch: "main", updatedAt: "2026-12-07T08:00:00Z")
        var copy = original
        XCTAssertEqual(original, copy)

        copy.cursorAccount = "slot-2"
        copy.numTurns = 7
        copy.queuedReason = "runner_at_capacity"
        XCTAssertNotEqual(original, copy)
        XCTAssertNil(original.cursorAccount)
        XCTAssertNil(original.numTurns)
        XCTAssertNil(original.queuedReason)
        XCTAssertEqual(copy.cursorAccount, "slot-2")
        XCTAssertEqual(copy.numTurns, 7)
        XCTAssertEqual(copy.queuedReason, "runner_at_capacity")

        let data = try JSONEncoder().encode(copy)
        let decoded = try JSONDecoder().decode(Session.self, from: data)
        XCTAssertEqual(decoded, copy)
    }

    func testMacListRowsAndTranscriptRowsAreStaticallyUnaryAndEquatable() throws {
        let shell = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        let rowBody = try slice(shell, from: "    var body: some View {", to: "    /// Who moves the screen:")
        XCTAssertTrue(rowBody.contains("#if os(macOS)") && rowBody.contains("ZStack(alignment: .leading)"),
                      "macOS SessionListRow must wrap its row branch in a statically unary ZStack")
        XCTAssertTrue(shell.contains("extension SessionListEntryRow: Equatable"),
                      "SessionListEntryRow must conform to Equatable to short-circuit unchanged rows")

        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        let timeSection = try slice(agents, from: "private func timeSection(", to: "/// Whether the leading")
        XCTAssertFalse(timeSection.contains("if !folded.wrappedValue"),
                       "avoid Optional<ForEach> DynamicViewList inside timeSection")
        let agentsRow = try slice(agents, from: "@ViewBuilder private func listRow(_ s: Session,", to: "\n    }")
        XCTAssertFalse(agentsRow.contains(".equatable()"),
                       "AgentsView.listRow must not wrap the outer List row in .equatable() (swallows List row traits)")

        let folder = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionFolderPage.swift")
        let folderSection = try slice(folder, from: "private func folderSection(", to: "/// One row, through the same builder")
        XCTAssertFalse(folderSection.contains("if !folded.wrappedValue"),
                       "avoid Optional<ForEach> DynamicViewList inside folderSection")
        let folderRow = try slice(folder, from: "@ViewBuilder private func listRow(_ s: Session,", to: "\n    }")
        XCTAssertFalse(folderRow.contains(".equatable()"),
                       "SessionFolderPage.listRow must not wrap the outer List row in .equatable() (swallows List row traits)")

        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let rowsList = try slice(console, from: "private var rowsList: some View {", to: ".listStyle(.plain)")
        XCTAssertTrue(rowsList.contains("ZStack(alignment: .leading) {\n                    transcriptRow(row, folds: folded.folds, records: folded.records)"),
                      "ConsoleView ForEach(rows) must wrap transcriptRow in a statically unary ZStack")
    }

    func testTaskItemUsesCopyOnWriteStorageWithValueSemantics() throws {
        XCTAssertEqual(MemoryLayout<TaskItem>.size, MemoryLayout<AnyObject>.size,
                       "TaskItem must stay an 8-byte CoW handle so ForEach/List diffs never copy ~64 fields")
        let json = #"{"id":"task-cow-1","title":"Ship perf fix","status":"OPEN","running":true}"#
        let original = try JSONDecoder().decode(TaskItem.self, from: Data(json.utf8))
        var copy = original
        XCTAssertEqual(original, copy)

        copy.landingCheckExempt = true
        copy.landingCheckExemptReason = "verified manually"
        XCTAssertNotEqual(original, copy)
        XCTAssertNil(original.landingCheckExempt)
        XCTAssertNil(original.landingCheckExemptReason)
        XCTAssertEqual(copy.landingCheckExempt, true)
        XCTAssertEqual(copy.landingCheckExemptReason, "verified manually")

        let encoded = try JSONEncoder().encode(copy)
        let decoded = try JSONDecoder().decode(TaskItem.self, from: encoded)
        XCTAssertEqual(decoded, copy)
    }

    func testRelativeTimeAndTranscriptDateHelpersReuseFormatters() throws {
        let instant = Date(timeIntervalSince1970: 1_765_000_000.25)
        let whole = RelativeTime.isoString(from: instant)
        let fractional = RelativeTime.isoString(from: instant, fractionalSeconds: true)
        XCTAssertNotNil(RelativeTime.parse(whole))
        XCTAssertEqual(RelativeTime.parse(fractional)?.timeIntervalSince1970 ?? 0,
                       instant.timeIntervalSince1970, accuracy: 0.002)
        XCTAssertEqual(ScheduledRunCardCopy.day("2026-12-07"), "Dec 7")
        XCTAssertFalse(BgJobCard.clock(instant).isEmpty)
        XCTAssertNotNil(SubagentCardEnd.clock(whole))
    }

    func testConsoleEnvironmentActionsTasksRowsAndPauseControlsAvoidExtraInvalidations() throws {
        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(console.contains("EquatableAction(id: ObjectIdentifier(console))"),
                      "ConsoleView environment callbacks must use EquatableAction so TranscriptView is not invalidated every render")
        XCTAssertTrue(console.contains(".environment(\\.subagentStopAction, EquatableAction(id: ObjectIdentifier(console))"))
        XCTAssertTrue(console.contains("struct TranscriptChatCards: Equatable {"))
        let scheduledChat = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ScheduledChatViews.swift")
        XCTAssertTrue(scheduledChat.contains("var scheduledChatOpenSchedule: EquatableAction<String>? {"))
        XCTAssertTrue(scheduledChat.contains("struct AssistantTextFilter: Equatable {"))
        XCTAssertTrue(scheduledChat.contains("var assistantTextFilter: AssistantTextFilter? {"))
        XCTAssertTrue(console.contains(".environment(\\.turnFeet, console.turnFeet)"),
                      "ConsoleView must pass cached console.turnFeet rather than recomputing TurnFoot.feet per render")
        XCTAssertTrue(console.contains("TranscriptRowsMemo"),
                      "TranscriptView must memoize foldedRows across unrelated body evaluations")

        let appModel = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(appModel.contains("private var sessionsByID: [String: Session]"),
                      "AppModel must keep an O(1) sessionsByID index")
        let lookup = try slice(appModel, from: "func session(id: String) -> Session? {", to: "\n    }")
        XCTAssertTrue(lookup.contains("sessionsByID[id]") || lookup.contains("observedSessionCell(for: id)"),
                      "AppModel.session(id:) must use sessionsByID or per-session observedSessionCell instead of linear search")

        let tasksView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/TasksView.swift")
        let rowActions = try slice(tasksView, from: "private func rowActions<V: View>(", to: "\n    }")
        XCTAssertFalse(rowActions.contains(".orbitConfirmation("),
                       "TasksView.rowActions must not attach per-row confirmation dialogs")
        XCTAssertTrue(tasksView.contains("private func macTaskListRow(") && tasksView.contains("return ZStack {"),
                      "macOS TasksListView rows must be statically unary via macTaskListRow")

        let pauseControls = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AccountPauseControls.swift")
        XCTAssertFalse(pauseControls.contains("TimelineView(.periodic(from: .now, by: 1))"),
                       "AccountPauseControls must not tick at 1 Hz unconditionally; use .explicit([until])")
        XCTAssertTrue(pauseControls.contains("TimelineView(.explicit(["))
    }

    /// iOS 26's circle swipe builds a row's buttons only while it is held or slid, and learns each
    /// slot's width from cached text measurement rather than a hidden face per action in every row,
    /// so a scrolling list of shut rows lays out none of them. VoiceOver keeps the same actions.
    func testCircleSwipeRowBuildsButtonsOnlyWhileSwiping() throws {
        let source = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/RowSwipeActions.swift")
        let row = try slice(source, from: "private struct CircleSwipeRow: ViewModifier {", to: "\n}\n")
        XCTAssertTrue(row.contains(".background { if offset != 0 || shownSide != nil || dragStart != nil { buttons } }"),
                      "a shut row must not build its swipe buttons")
        let side = try slice(row, from: "private func side(", to: "\n    }\n")
        XCTAssertTrue(side.contains("if shownSide == edge {"), "only the shown side is laid out")
        XCTAssertFalse(side.contains(".hidden()"), "no hidden faces to measure slots")
        XCTAssertFalse(row.contains("onGeometryChange(for: CGFloat.self)"), "slot widths are not learned from views")
        XCTAssertTrue(row.contains("SlotWidths.width(of: $0.title"))
        XCTAssertTrue(source.contains("private static var cache: [Key: CGFloat] = [:]"),
                      "slot widths are measured once per title and size")
        XCTAssertTrue(row.contains("""
            .accessibilityActions {
                ForEach(leading + trailing) { action in
                    if action.isEnabled { Button(action.title, role: action.role, action: action.perform) }
                }
            }
"""), "VoiceOver still offers every enabled action on a shut row")
    }
}
