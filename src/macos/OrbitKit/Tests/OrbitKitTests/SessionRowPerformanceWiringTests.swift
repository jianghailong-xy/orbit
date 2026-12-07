import Foundation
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
        let shell = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        XCTAssertTrue(shell.contains("SessionRow(") && shell.contains(".equatable()"))
        let project = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionProjectPage.swift")
        let projectSessionRow = try slice(project, from: "private func sessionRow(", to: "\n    }")
        XCTAssertTrue(projectSessionRow.contains(".equatable()"))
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
}
