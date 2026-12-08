import Foundation
import XCTest

/// Regression guards for macOS session list visual parity with Web (`src/web/src/index.css`):
/// plain list without inset section dividers, semibold `--text-4` section headers, 64pt rows
/// aligned to the 20pt pane gutter with 6/8 inner padding, faint full-row-width `--bg-hover`
/// hairlines, hover/selected fills, and `OrbitTokens.Palette` typography/status colors.
final class MacSessionListStyleWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) wasn't found above this test." }
    }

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
        throw SourceMissing(path: path)
    }

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testMacSessionListUsesPlainStyleAndDividerlessSemiboldSectionHeaders() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let listTail = try slice(agents, from: ".orbitListSelectionByRows()", to: ".focused($listFocused)")
        let plainIdx = try XCTUnwrap(listTail.range(of: ".listStyle(.plain)")?.lowerBound)
        let iosIdx = try XCTUnwrap(listTail.range(of: "#if os(iOS)")?.lowerBound)
        XCTAssertLessThan(plainIdx, iosIdx, "macOS session list must use .listStyle(.plain) outside #if os(iOS)")

        let titled = try slice(agents, from: "struct TitledListSection", to: "struct AgentSettingsSheet")
        let parts = titled.components(separatedBy: "#else")
        XCTAssertEqual(parts.count, 2)
        let mac = parts[1]
        XCTAssertTrue(mac.contains(".font(.orbitMeta.weight(.semibold))"),
                      "macOS section headers match web's 12px semibold weight")
        XCTAssertTrue(mac.contains(".foregroundStyle(OrbitTokens.Palette.text4)"),
                      "macOS section headers use --text-4")
        XCTAssertTrue(mac.contains(".padding(.horizontal, OrbitTokens.Space.paneGutter + 2)"),
                      "macOS section headers align with paneGutter + 2pt like web")
        XCTAssertTrue(mac.contains(".listSectionSeparator(.hidden)"),
                      "macOS section headers draw no AppKit separator line")
    }

    func testMacSessionRowChromeDrawsWebHoverFillAndFullWidthFaintHairline() throws {
        let shell = code(try appSource("Views/SessionListRow.swift"))
        let highlight = try slice(shell, from: "private struct MacSessionRowHighlight<MenuContent: View>: ViewModifier {", to: "#endif")
        XCTAssertTrue(highlight.contains("@State private var hovering = false"),
                      "hover state stays isolated inside MacSessionRowHighlight")
        XCTAssertTrue(highlight.contains("OrbitTokens.Palette.bgHover"),
                      "bottom hairline uses --bg-hover")
        XCTAssertTrue(highlight.contains(".orbitListRow(selected: selected, hovered: hovering, minHeight: OrbitTokens.ListRow.sessionHeight)"),
                      "row hover and selection fills go through orbitListRow")
        XCTAssertTrue(highlight.contains(".padding(.horizontal, OrbitTokens.Space.paneGutter)"),
                      "session rows align to the 20pt pane gutter")
        XCTAssertTrue(highlight.contains(".listRowInsets(EdgeInsets())"))
        XCTAssertTrue(highlight.contains(".listRowSeparator(.hidden)"))

        let platform = code(try appSource("Platform.swift"))
        let bg = try slice(platform, from: "private struct OrbitListRowBackgroundModifier: ViewModifier {", to: "#endif")
        XCTAssertTrue(bg.contains("OrbitTokens.Palette.brandTintHover"),
                      "selected hover fill uses --brand-tint-hover")
        XCTAssertTrue(bg.contains("orbitListRowHorizontalInset"),
                      "list row pill follows the pane gutter inset")
    }

    func testMacSessionRowsUseWebMetricsAndOrbitTokensPalette() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let row = try slice(agents, from: "struct AgentSessionRow: View {", to: "struct StatusGlyphView: View {")
        let macBody = try slice(row, from: "        #else\n        HStack(spacing: 0) {", to: "        #endif")
        XCTAssertTrue(macBody.contains("HStack(spacing: 12)"), "12pt gap between icon and text")
        XCTAssertTrue(macBody.contains("VStack(alignment: .leading, spacing: 4)"), "4pt gap between title and subtitle")
        XCTAssertTrue(macBody.contains(".padding(.horizontal, OrbitTokens.Space.listRowH)"))
        XCTAssertTrue(macBody.contains(".padding(.vertical, OrbitTokens.Space.listRowV)"))
        XCTAssertFalse(macBody.contains(".alignmentGuide(.listRowSeparatorLeading)"),
                       "macOS rows use full-row-width hairline instead of inset system separator")
        XCTAssertTrue(row.contains("OrbitTokens.Palette.text1"), "title uses --text-1")
        XCTAssertTrue(row.contains("OrbitTokens.Palette.text4"), "timestamp uses --text-4")
        XCTAssertTrue(row.contains("OrbitTokens.Palette.text2"), "preview uses --text-2")
        XCTAssertTrue(row.contains("OrbitTokens.Palette.text3"), "quiet tones use --text-3")

        let glyph = try slice(agents, from: "struct StatusGlyphView: View {", to: "struct SessionLiveIndicator: View {")
        XCTAssertTrue(glyph.contains("private let box: CGFloat = 16"), "macOS glyph box is 16pt like web")
        XCTAssertTrue(glyph.contains("OrbitTokens.Palette.text3"), "macOS idle glyph uses --text-3")

        let project = code(try appSource("Views/SessionProjectPage.swift"))
        let projectRow = try slice(project, from: "struct SessionProjectRowView: View {", to: "struct SessionProjectMarkChip: View {")
        XCTAssertTrue(projectRow.contains("private let glyphBox: CGFloat = 16"))
        XCTAssertTrue(projectRow.contains("HStack(spacing: 12)"))
        XCTAssertTrue(projectRow.contains("VStack(alignment: .leading, spacing: 4)"))
        XCTAssertTrue(projectRow.contains(".padding(.horizontal, OrbitTokens.Space.listRowH)"))
        XCTAssertTrue(projectRow.contains(".padding(.vertical, OrbitTokens.Space.listRowV)"))
        XCTAssertFalse(projectRow.contains(".alignmentGuide(.listRowSeparatorLeading)"))
    }
}
