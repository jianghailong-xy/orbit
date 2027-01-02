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
        XCTAssertTrue(mac.contains(".padding(.leading, OrbitTokens.Space.listRowPaneLeading + 2)"),
                      "macOS section headers compensate for NSTableView's 8pt leading inset to align at paneGutter + 2pt like web")
        XCTAssertTrue(mac.contains(".padding(.trailing, OrbitTokens.Space.listRowPaneTrailing + 2)"),
                      "macOS section headers compensate for NSTableView's 9pt trailing inset to align at paneGutter + 2pt like web")
        XCTAssertFalse(mac.contains("Section {"),
                       "macOS TitledListSection must not wrap in Section, which emits an implicit floating AppKit group row in List(.plain)")
        XCTAssertFalse(mac.contains("header:"),
                       "macOS section titles draw as rows so Pinned and date headings scroll away like web")
        XCTAssertTrue(mac.contains(".selectionDisabled()"),
                      "macOS section title rows are not selectable")
        XCTAssertTrue(mac.contains(".listRowSeparator(.hidden)"),
                      "macOS section title rows draw no row separator")
    }

    func testMacSessionRowChromeDrawsWebHoverFillAndFullWidthFaintHairline() throws {
        let shell = code(try appSource("Views/SessionListRow.swift"))
        let rowBody = try slice(shell, from: "    var body: some View {", to: "    @ViewBuilder private var wrapped: some View {")
        XCTAssertTrue(rowBody.contains(".listRowInsets(EdgeInsets())"))
        XCTAssertTrue(rowBody.contains(".listRowSeparator(.hidden)"))
        XCTAssertTrue(rowBody.contains(".listRowBackground(Color.clear)"))

        let highlight = try slice(shell, from: "private struct MacSessionRowHighlight: ViewModifier {", to: "#endif")
        XCTAssertTrue(highlight.contains("@State private var hovering = false"),
                      "hover state stays isolated inside MacSessionRowHighlight")
        XCTAssertTrue(highlight.contains("OrbitTokens.Palette.bgHover"),
                      "bottom hairline uses --bg-hover")
        XCTAssertTrue(highlight.contains(".orbitListRowContentBackground(selected: selected, hovered: activeHover, minHeight: OrbitTokens.ListRow.sessionHeight)"),
                      "row hover and selection fills draw directly via orbitListRowContentBackground")
        XCTAssertTrue(highlight.contains(".padding(.leading, OrbitTokens.Space.listRowPaneLeading)"),
                      "session rows compensate for NSTableView's 8pt leading inset to align flush with the 20pt pane gutter")
        XCTAssertTrue(highlight.contains(".padding(.trailing, OrbitTokens.Space.listRowPaneTrailing)"),
                      "session rows compensate for NSTableView's 9pt trailing inset to align flush with the 20pt pane gutter")
        XCTAssertFalse(highlight.contains(".listRowInsets("),
                       "listRowInsets must live on SessionListRow directly, not inside MacSessionRowHighlight")
        XCTAssertFalse(highlight.contains(".listRowSeparator("),
                       "listRowSeparator must live on SessionListRow directly, not inside MacSessionRowHighlight")
        XCTAssertFalse(highlight.contains(".listRowBackground("),
                       "MacSessionRowHighlight draws its pill directly via .background rather than .listRowBackground")

        let platform = code(try appSource("Platform.swift"))
        let contentBg = try slice(platform, from: "@ViewBuilder func orbitListRowContentBackground(", to: "@ViewBuilder func orbitWebWindowChrome(")
        XCTAssertTrue(contentBg.contains(".background("),
                      "orbitListRowContentBackground draws the selection/hover pill directly behind row content")
        XCTAssertTrue(contentBg.contains("OrbitListRowBackgroundModifier.fill(selected: selected, hovered: hovered)"))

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
        XCTAssertTrue(glyph.contains("SpinnerGlyph(color: color, size: box)"), "macOS session spinner fills its 16pt box like web's LoadingOutlined")
        XCTAssertTrue(glyph.contains("VectorMark(pathData: WebSessionListIcon.messageOutlined)"),
                      "macOS idle message glyph matches web's MessageOutlined")
        XCTAssertTrue(glyph.contains("OrbitTokens.Palette.text3"), "macOS idle glyph uses --text-3")

        let spinner = try slice(agents, from: "struct SpinnerGlyph: View {", to: "\n}\n")
        XCTAssertTrue(spinner.contains("static let arcFraction: CGFloat = 0.25"), "spinner uses web LoadingOutlined's 90° quarter-circle arc")
        XCTAssertTrue(spinner.contains("static let strokeRatio: CGFloat = 72.0 / 1024.0"), "spinner matches web LoadingOutlined's 72/1024 stroke ratio")
        XCTAssertTrue(spinner.contains("private let period: Double = 1.0"), "spinner matches web LoadingOutlined's 1s linear rotation")
        XCTAssertTrue(spinner.contains("private let period: Double = 0.85"), "iOS keeps its own spinner cadence")
        XCTAssertTrue(spinner.contains(".trim(from: 0, to: 0.7)"), "iOS keeps its ¾ arc; the web geometry is the Mac's alone")

        let project = code(try appSource("Views/SessionProjectPage.swift"))
        let projectRow = try slice(project, from: "struct SessionProjectRowView: View {", to: "struct SessionProjectMarkChip: View {")
        XCTAssertTrue(projectRow.contains("private let glyphBox: CGFloat = 16"))
        XCTAssertTrue(projectRow.contains("HStack(spacing: OrbitTextScale.points(12))"),
                      "12pt gap between icon and text follows the text size")
        XCTAssertTrue(projectRow.contains("VStack(alignment: .leading, spacing: OrbitTextScale.points(4))"),
                      "4pt gap between title and subtitle follows the text size")
        XCTAssertTrue(projectRow.contains(".padding(.horizontal, OrbitTokens.Space.listRowH)"))
        XCTAssertTrue(projectRow.contains(".padding(.vertical, OrbitTokens.Space.listRowV)"))
        XCTAssertFalse(projectRow.contains(".alignmentGuide(.listRowSeparatorLeading)"))
    }

    func testMacProjectRightSidebarMatchesWebPanelHeaderSectionsAndRows() throws {
        let main = code(try appSource("Views/MainView.swift"))
        let panel = try slice(main, from: "struct MacPagePanel: View {", to: "private var showsDetail: Bool")
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: projectColWidthBinding, range: projectColRange)"),
                      "project right sidebar docks through the shared MacRightSidebarDocked shell with the 8pt canvas gap divider")
        XCTAssertTrue(panel.contains("MacRightSidebarOverlay(width: overlayWidth, radius: panelRadius,\n                                       onDismiss: { model.setMacProjectColumnFolded(true) })"),
                      "overlay project sidebar uses the shared MacRightSidebarOverlay floating rounded panel surface")
        let sidebar = code(try appSource("Views/MacRightSidebar.swift"))
        XCTAssertTrue(sidebar.contains("PanelGapDivider(width: width, range: range, invertDrag: true)"),
                      "shared docked right sidebar separates panels with the 8pt canvas gap resize divider")
        XCTAssertTrue(sidebar.contains(".background { MacFloatingPanelSurface(radius: radius) }"),
                      "shared overlay right sidebar uses web's floating rounded panel surface")

        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let body = try slice(page, from: "    var body: some View {", to: ".refreshable {")
        XCTAssertTrue(body.contains(".environment(\\.orbitListRowHorizontalInset, OrbitTokens.Space.sessionColGutter)"),
                      "project sidebar row pills align to the 12pt session column gutter")
        XCTAssertTrue(body.contains("TitledListSection"),
                      "project sidebar sections use web's light semibold section headers")
        XCTAssertTrue(body.contains(".macProjectCardRow()"),
                      "project sidebar cards align to the 12pt session column gutter")

        let header = try slice(page, from: "private var macColumnHeader:", to: "#endif")
        XCTAssertTrue(header.contains(".font(.orbitCardTitle)"), "header title uses 15pt semibold like web")
        XCTAssertTrue(header.contains(".foregroundStyle(OrbitTokens.Palette.text4)"), "header subtitle uses --text-4")
        XCTAssertTrue(header.contains(".padding(.horizontal, OrbitTokens.Space.sessionColGutter)"), "header aligns to 12pt session column gutter")
        XCTAssertTrue(header.contains(".frame(height: MacChromeLayout.panelHeaderHeight)"),
                      "header is the 44pt band level with list and conversation headers")
        XCTAssertFalse(header.contains("OrbitTokens.Palette.borderSubtle"), "header has no bottom divider line, matching web")

        let progress = try slice(page, from: "private var progressCard: some View {", to: "private var startLine:")
        XCTAssertTrue(progress.contains("OrbitTokens.Palette.fillMuted"), "progress card uses --fill-muted")
        XCTAssertTrue(progress.contains("OrbitTokens.Radius.card"), "progress card uses 10pt card radius")
        XCTAssertTrue(progress.contains(".font(.orbitNote)"), "progress label uses 12.5pt like web")
        XCTAssertTrue(progress.contains(".foregroundStyle(OrbitTokens.Palette.text2)"), "progress label uses --text-2")

        let badge = code(try appSource("Views/SessionCoordinatorBadge.swift"))
        XCTAssertTrue(badge.contains("OrbitTokens.Palette.brand"), "macOS Coordinator badge uses --brand text")
        XCTAssertTrue(badge.contains("OrbitTokens.Palette.brandTint"), "macOS Coordinator badge uses --brand-tint fill")
        XCTAssertTrue(badge.contains("OrbitTokens.Palette.brandBorder"), "macOS Coordinator badge uses --brand-border stroke")

        let agents = code(try appSource("Views/AgentsView.swift"))
        let row = try slice(agents, from: "struct AgentSessionRow: View {", to: "struct StatusGlyphView: View {")
        let macFirstLine = try slice(row, from: "HStack(spacing: 8) {", to: "HStack(spacing: 7) {")
        XCTAssertTrue(macFirstLine.contains("SessionCoordinatorBadge(session: session)"),
                      "macOS Coordinator badge sits on the first line beside the timestamp, matching web")
    }

    func testMacFolderRowsMatchWebMetricsAndQuietIndicators() throws {
        let folderPage = code(try appSource("Views/SessionFolderPage.swift"))
        let rowStruct = try slice(folderPage, from: "struct SessionFolderRowView: View {", to: "struct SessionFolderDeletion:")
        let macRow = try slice(rowStruct, from: "#if os(macOS)", to: "#else")
        XCTAssertTrue(macRow.contains("VectorMark(pathData: WebSessionListIcon.folderOutlined)"),
                      "macOS folder glyph matches web's FolderOutlined")
        XCTAssertFalse(macRow.contains("Image(systemName: \"folder\")"),
                       "macOS folder row draws web's FolderOutlined rather than SF folder")
        XCTAssertTrue(macRow.contains("OrbitTokens.Palette.folderIcon"),
                      "macOS folder glyph uses web's Move indigo instead of accent blue")
        XCTAssertTrue(macRow.contains(".frame(width: 16, height: 16)"),
                      "macOS folder glyph uses a 16pt box so folder names align with session titles")
        XCTAssertTrue(macRow.contains("OrbitTokens.Palette.brand"),
                      "macOS folder running cue is the web's brand dot on the folder icon")
        XCTAssertFalse(macRow.contains("SpinnerGlyph"),
                       "macOS folder rows put the running dot on the icon rather than a trailing spinner")
        XCTAssertFalse(macRow.contains("Text(\"\\(sessionCount)\")"),
                       "macOS folder rows omit the raw session count like web")
        XCTAssertTrue(macRow.contains("OrbitTokens.Palette.text1"), "folder name uses --text-1")
        XCTAssertTrue(macRow.contains("OrbitTokens.Palette.text4"), "folder chevron uses --text-4")
        XCTAssertTrue(macRow.contains(".font(.orbitMicroLabel.weight(.semibold))"),
                      "folder chevron matches web's 10px chevron")
        XCTAssertTrue(macRow.contains(".padding(.horizontal, OrbitTokens.Space.listRowH)"),
                      "folder rows carry the same 8pt horizontal inset as session rows")
        XCTAssertTrue(macRow.contains("OrbitTokens.ListRow.folderHeight"),
                      "folder rows match web's 44pt height")

        // iOS too (board docs/mocks/ios-folder-row-trailing): a 10pt dot on the icon, no spinner, no count.
        let phoneRow = try slice(rowStruct, from: "#else", to: "private var waitsOnYou")
        XCTAssertTrue(phoneRow.contains("if status == .running {"), "iOS folder running cue is a dot on the folder icon")
        XCTAssertTrue(phoneRow.contains(".frame(width: 10, height: 10)"), "iOS folder running dot is 10pt")
        XCTAssertFalse(phoneRow.contains("SpinnerGlyph"), "iOS folder rows draw no trailing spinner")
        XCTAssertFalse(phoneRow.contains("Text(\"\\(sessionCount)\")"), "iOS folder rows omit the session count")

        let highlight = try slice(folderPage, from: "private struct MacFolderRowHighlight: ViewModifier {", to: "#endif")
        XCTAssertFalse(highlight.contains(".frame(height: 1)"), "stacked folder rows read as one block: no line between them")
        XCTAssertTrue(highlight.contains(".frame(width: OrbitTextScale.points(32), height: OrbitTokens.ListRow.folderHeight)"),
                      "the triangle's target is web's: 32px wide, the row's height")
        XCTAssertTrue(highlight.contains(".frame(width: OrbitTextScale.points(28), height: OrbitTextScale.points(28))"),
                      "and what hover lights is web's 28px box")
        XCTAssertTrue(highlight.contains("private var lit: Bool { (hovering && !hoveringToggle) || menuOpen }"),
                      "the row does not light while the pointer is on its triangle")
        XCTAssertTrue(macRow.contains(".padding(.leading, OrbitTokens.ListRow.folderIndent)"),
                      "the icon leaves the triangle its room, in an empty folder too, so names line up")
        XCTAssertTrue(highlight.contains(".environment(\\.orbitListRowHorizontalInset, 0)"),
                      "folder hover pill aligns flush with paneGutter")

        let agents = code(try appSource("Views/AgentsView.swift"))
        let listRow = try slice(agents, from: "private func folderBlockRow(", to: "private func loadOpenFolders(")
        XCTAssertTrue(listRow.contains(".padding(.leading, OrbitTokens.ListRow.folderIndent)"),
                      "an open folder's rows step in under its icon")
        XCTAssertTrue(listRow.contains(".environment(\\.sessionRowShowsHairline, false)"), "and draw no line between them")
        XCTAssertTrue(listRow.contains(".padding(.bottom, item.endsFolder ? 8 : 0)"), "an open folder ends in space, not a line")
        XCTAssertTrue(listRow.contains(".selectionDisabled(item.selectionID == nil)"), "only a session's row is selected")
        XCTAssertTrue(listRow.contains(".padding(.leading, OrbitTokens.Space.listRowPaneLeading)"),
                      "folder rows compensate for NSTableView's 8pt leading inset to align flush with the 20pt pane gutter")
        XCTAssertTrue(listRow.contains(".padding(.trailing, OrbitTokens.Space.listRowPaneTrailing)"),
                      "folder rows compensate for NSTableView's 9pt trailing inset to align flush with the 20pt pane gutter")
        let macHeader = try slice(agents, from: "private var macListHeader: some View {", to: "private var scopeMenu: some View {")
        XCTAssertTrue(macHeader.contains(".padding(.leading, OrbitTokens.Space.sessionColGutter)"),
                      "macListHeader aligns its leading edge to the 12pt session column gutter")
        XCTAssertTrue(macHeader.contains(".padding(.horizontal, OrbitTokens.Space.sessionColGutter)"),
                      "macListHeader controls align to the 12pt session column gutter")
        XCTAssertTrue(macHeader.contains(".padding(.horizontal, OrbitTokens.Space.listRowH)"),
                      "New session button inner padding matches web's 8px (.session-new)")
        XCTAssertTrue(macHeader.contains(".padding(.bottom, 8)"),
                      "macListHeader keeps web's 8pt gap under the search field")
        let searchButton = try slice(agents, from: "private struct MacSessionSearchButton: View {", to: "private struct MacScopeMenuLabel: View {")
        XCTAssertTrue(searchButton.contains(".padding(.horizontal, OrbitTokens.Space.listRowH)"),
                      "Search sessions button inner padding matches web's 8px (.session-search)")
    }
}
