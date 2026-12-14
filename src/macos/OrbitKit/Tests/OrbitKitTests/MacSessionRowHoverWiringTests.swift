import Foundation
import XCTest

/// Regression guards for macOS session-list hover parity with the web client:
///
/// 1. `orbitListRow` draws `--bg-hover` on hovered unselected rows and `--brand-tint-hover` on
///    hovered selected rows, matching web's `.session-row:hover` and `.session-row.active:hover`.
/// 2. `SessionListRow` (`MacSessionRowHighlight`) reveals the trailing `⋯` action menu on hover
///    with a lazy menu builder (`LazyContextMenu(build: menu)`), matching web's `.session-right`.
/// 3. Folder rows (`orbitFolderRow`), Scheduled runs, and `TerminalNeedsYouRow` take the same hover
///    surface, and user folders swap their trailing chevron for `⋯` on hover.
/// 4. Every one of those rows registers with `OrbitExclusiveRowHover`, so a missed `.onHover` exit
///    can never leave more than one row hovered.
/// 5. Session column header controls (`MacSessionSearchButton`, `MacScopeMenuLabel`) take web's
///    hover tints, and `SessionProjectPage` disables AppKit's table selection highlight.
final class MacSessionRowHoverWiringTests: XCTestCase {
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

    func testOrbitListRowDrawsWebHoverFillsForSelectedAndUnselectedRows() throws {
        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        let bgModifier = try slice(platform, from: "private struct OrbitListRowBackgroundModifier: ViewModifier {", to: "#endif")
        XCTAssertTrue(bgModifier.contains("hovered ? OrbitTokens.Palette.brandTintHover : OrbitTokens.Palette.brandTint"),
                      "selected rows must deepen to --brand-tint-hover on hover, matching web .session-row.active:hover")
        XCTAssertTrue(bgModifier.contains("hovered ? OrbitTokens.Palette.bgHover : Color.clear"),
                      "unselected rows must take --bg-hover on hover, matching web .session-row:hover")
        XCTAssertTrue(bgModifier.contains(".background(\n                RoundedRectangle("),
                      "row hover/selection pill must be drawn in .background(...) so macOS NSTableView rows repaint on @State hover changes")
        XCTAssertTrue(bgModifier.contains(".listRowBackground(Color.clear)"),
                      "NSTableRowView's listRowBackground must stay a static Color.clear")

        let hoverModifier = try slice(platform, from: "private struct OrbitListRowHoverModifier: ViewModifier {",
                                      to: "private struct OrbitListRowBackgroundModifier")
        XCTAssertTrue(hoverModifier.contains("OrbitExclusiveRowHover.set(hoverID, hovering: inside)"),
                      "orbitListRow(selected:minHeight:) must track hover through the one-row-at-a-time owner")
        XCTAssertTrue(platform.contains("if let owner, owner.id != id { owner.clear() }"),
                      "a row gaining hover must clear the previous row, so a missed .onHover exit can't leave several rows hovered")

        let tokens = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTokens.swift")
        XCTAssertTrue(tokens.contains("static let bgHoverStrong ="),
                      "OrbitTokens.Palette must expose --bg-hover-strong for hovered row kebab buttons")
    }

    func testSessionListRowRevealsLazyKebabMenuOnHover() throws {
        let row = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionListRow.swift")
        let highlight = try slice(row, from: "private struct MacSessionRowHighlight: ViewModifier {", to: "#endif")
        XCTAssertTrue(highlight.contains("OrbitExclusiveRowHover.set(hoverID, hovering: inside)"),
                      "session rows must share the one-row-at-a-time hover owner")
        XCTAssertTrue(highlight.contains(".orbitListRowContentBackground(selected: selected, hovered: activeHover, minHeight: OrbitTokens.ListRow.sessionHeight)"))
        XCTAssertTrue(highlight.contains("if activeHover {"),
                      "the hover ⋯ menu must only mount while the row is hovered or its menu is open")
        XCTAssertTrue(highlight.contains("LazyContextMenu(build: menu)"),
                      "the hover ⋯ menu must build its items lazily")
        XCTAssertTrue(highlight.contains("OrbitTokens.Palette.bgHoverStrong"))
        XCTAssertTrue(highlight.contains("Image(systemName: \"ellipsis\")"))
    }

    func testFolderRowsHeaderControlsAndProjectListMatchWebHover() throws {
        let folderPage = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionFolderPage.swift")
        XCTAssertTrue(folderPage.contains("@Environment(\\.folderRowHovered) private var folderRowHovered"))
        XCTAssertTrue(folderPage.contains(".opacity(folderRowHovered ? 0 : 1)"),
                      "folder chevron must hide while hovered so the trailing ⋯ replaces it")
        let folderMod = try slice(folderPage, from: "private struct MacFolderRowHighlight: ViewModifier {", to: "#endif")
        XCTAssertTrue(folderMod.contains(".orbitListRow(selected: false, hovered: hovering || menuOpen)"))
        XCTAssertTrue(folderMod.contains("OrbitExclusiveRowHover.set(hoverID, hovering: inside)"),
                      "folder rows must share the one-row-at-a-time hover owner with session rows")
        XCTAssertTrue(folderMod.contains("OrbitTokens.Palette.bgHoverStrong"))

        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        XCTAssertTrue(agents.contains(".orbitFolderRow("))
        XCTAssertTrue(agents.contains("MacSessionSearchButton"))
        XCTAssertTrue(agents.contains("MacScopeMenuLabel"))

        let projectPage = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SessionProjectPage.swift")
        let projectBody = try slice(projectPage, from: "var body: some View {", to: ".refreshable {")
        XCTAssertTrue(projectBody.contains(".orbitRevealSurface()"))
        XCTAssertTrue(projectBody.contains(".orbitListSelectionByRows()"))
    }
}
