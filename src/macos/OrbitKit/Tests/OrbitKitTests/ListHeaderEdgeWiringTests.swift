import Foundation
import XCTest

/// The bar over the iOS Sessions and Tasks lists, after Gemini's (the owner, 2026-11-12;
/// docs/mocks/ios-header-soft-edge/01-board.html): the soft top scroll-edge effect instead of the
/// hard frosted strip and hairline iOS 26 picks by itself, and the bare title one weight lighter.
/// SwiftUI is not compiled on Linux, so the wiring is asserted over the source, as
/// `TailPinningWiringTests` does for the transcript, which keeps no effect at all.
final class ListHeaderEdgeWiringTests: XCTestCase {

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) not found")
        return ""
    }

    private func section(_ source: String, from: String, to: String) -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            XCTFail("\(from) … \(to) not found; move this check with the code rather than delete it")
            return ""
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    private let views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"

    func testTheSoftEdgeModifierAsksForTheSoftStyleAtTheTop() throws {
        let identity = try source(views + "AgentIdentity.swift")
        let edge = section(identity, from: "@ViewBuilder func softTopEdgeEffect()", to: "#else")
        XCTAssertTrue(edge.contains("scrollEdgeEffectStyle(.soft, for: .top)"))
    }

    func testBothListsUseTheSoftEdge() throws {
        let sessions = section(try source(views + "AgentsView.swift"),
                               from: "List(selection: listSelection) {", to: ".rowSwipeList(rowSwipe)")
        XCTAssertTrue(sessions.contains(".softTopEdgeEffect()"), "the Sessions list")
        let tasks = section(try source(views + "TasksView.swift"),
                            from: "private func taskList(", to: ".overlay { emptyOverlay(tasks) }")
        XCTAssertTrue(tasks.contains(".softTopEdgeEffect()"), "the Tasks list")
    }

    /// The project's sessions page and a folder's page, the same edge (the owner, 2026-11-12,
    /// 04-board.html, D1–D3 = A); their two-line titles stay as the conversation's is.
    func testTheProjectAndFolderPagesUseTheSoftEdge() throws {
        let project = section(try source(views + "SessionProjectPage.swift"),
                              from: "        List(selection: selection) {", to: ".refreshable {")
        XCTAssertTrue(project.contains(".listStyle(.plain)") && project.contains(".softTopEdgeEffect()"), "the project page")
        let folder = section(try source(views + "SessionFolderPage.swift"),
                             from: ".listStyle(.plain)", to: ".refreshable {")
        XCTAssertTrue(folder.contains(".softTopEdgeEffect()"), "the folder page")
    }

    /// The rule (05-board.html, A): every plain list in the app asks for the soft edge, so a page
    /// added later cannot fall back to the hard strip unnoticed. The two exceptions are named.
    func testEveryPlainListAsksForTheSoftEdge() throws {
        let exempt: Set<String> = [
            "Console/ConsoleView.swift",   // the transcript: through `transcriptTopEdge` (tested below)
            "GuestSessionView.swift",      // the guest's transcript
            "CompactShell.swift",          // the phone drawer: its own SoftEdgeLayer
        ]
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var root: URL?
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(views)
            if FileManager.default.fileExists(atPath: candidate.path) { root = candidate; break }
            dir = dir.deletingLastPathComponent()
        }
        let viewsDir = try XCTUnwrap(root)
        let files = try XCTUnwrap(FileManager.default.enumerator(atPath: viewsDir.path))
            .compactMap { $0 as? String }.filter { $0.hasSuffix(".swift") }
        var found = 0
        var missing: [String] = []
        for file in files where !exempt.contains(file) {
            let lines = try String(contentsOf: viewsDir.appendingPathComponent(file), encoding: .utf8)
                .components(separatedBy: "\n")
            for (i, line) in lines.enumerated() where line.trimmingCharacters(in: .whitespaces) == ".listStyle(.plain)" {
                found += 1
                let next = lines[(i + 1)...].first { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
                if next?.contains(".softTopEdgeEffect()") != true { missing.append("\(file):\(i + 1)") }
            }
        }
        XCTAssertGreaterThan(found, 15, "the scan found the app's lists")
        XCTAssertEqual(missing, [], "a plain list without .softTopEdgeEffect() on the next line")
    }

    /// The transcript stands on the same soft edge on iOS (the owner, 2026-12-16, 01-board D3 = B):
    /// a message moving up under the status bar fades rather than reading under the clock. The Mac
    /// keeps its own frosted header and no system effect.
    func testTheTranscriptTopIsTheSoftEdgeOnIOS() throws {
        let console = try source(views + "Console/ConsoleView.swift")
        XCTAssertTrue(console.contains(".transcriptTopEdge()"), "the transcript asks for its top edge")
        let edge = section(console, from: "@ViewBuilder func transcriptTopEdge()", to: "#else")
        XCTAssertTrue(edge.contains("softTopEdgeEffect()"), "iOS: the soft edge")
        XCTAssertFalse(edge.contains("scrollEdgeEffectHidden"), "iOS: no longer hidden")
        XCTAssertFalse(console.contains("noTopEdgeEffect"))
    }

    /// No needs-you bar stands over the Sessions list (the owner, 2026-11-15, 12-once.html): what
    /// starts waiting is noticed once by the toast host, so the list keeps no gap of its own for it.
    func testNoNeedsYouBarStandsOverTheList() throws {
        let sessions = try source(views + "AgentsView.swift")
        XCTAssertFalse(sessions.contains("NeedsYouBannerView"))
        XCTAssertFalse(sessions.contains("needsYouClearance"))
    }

    /// The iPhone drawer, the same treatment (the owner, 2026-11-12, 03-board.html, D1–D3 = A): its
    /// header floats over the rail on a soft edge instead of sitting above it on a solid strip, the
    /// action bar stands on the same edge from the bottom up, and the title stays bold.
    func testTheDrawerHeaderAndActionBarStandOnSoftEdges() throws {
        let shell = try source(views + "CompactShell.swift")
        let drawer = section(shell, from: "struct NavigationDrawer: View {", to: "private var drawerTitle: some View {")
        XCTAssertFalse(drawer.contains("if !inSidebarColumn {\n                HStack {"),
                       "the header no longer sits above the list")
        XCTAssertTrue(drawer.contains(".safeAreaInset(edge: .top, spacing: 0) {\n                if inSidebarColumn {\n"
                                      + "                    AccountSwitchRow().padding(.horizontal, DrawerMetrics.hInset).background(drawerSurface)\n"
                                      + "                } else {\n                    drawerHeader\n                }\n            }\n"),
                      "the iPhone drawer draws its header there")
        XCTAssertTrue(drawer.contains("SoftEdgeLayer(solidAt: .bottom, color: drawerSurface)"), "under the action bar")
        XCTAssertFalse(drawer.contains("if !inSidebarColumn {\n                        SoftEdgeLayer(solidAt: .bottom"),
                       "the iPad column's rows fade under the action bar too, not read through behind New session")
        let header = section(drawer, from: "private var drawerHeader: some View {", to: "\n    }\n")
        XCTAssertTrue(header.contains("SoftEdgeLayer(solidAt: .top, color: drawerSurface)"))
        XCTAssertTrue(header.contains(".ignoresSafeArea(edges: .top)"), "up behind the status bar")
        XCTAssertTrue(header.contains(".allowsHitTesting(false)"))
        let title = section(shell, from: "private var drawerTitle: some View {", to: "}")
        XCTAssertTrue(title.contains(".font(.title2.weight(.bold))"), "the drawer's title stays bold")
    }

    /// The drawer's soft edge: a blur fading to nothing.
    func testTheDrawersSoftEdgeIsABlurThatFades() throws {
        let identity = try source(views + "AgentIdentity.swift")
        let layer = section(identity, from: "struct SoftEdgeLayer: View {", to: "\n}\n")
        XCTAssertTrue(layer.contains("Rectangle().fill(.ultraThinMaterial)"), "a blur")
        XCTAssertTrue(layer.contains("color.opacity(0)"), "fading to nothing")
    }

    func testBareBarTitlesAreBodyMedium() throws {
        let identity = try source(views + "AgentIdentity.swift")
        XCTAssertTrue(identity.contains("static let barTitle = Font.body.weight(.medium)"))
        let title = section(identity, from: "struct WorkspaceTitle: View {", to: "struct WorkspaceTitleSwitcher")
        XCTAssertTrue(title.contains(".font(.barTitle)"), "WorkspaceTitle")
        let switcher = section(identity, from: "struct WorkspaceTitleSwitcher: View {", to: ".accessibilityLabel(")
        XCTAssertTrue(switcher.contains(".font(.barTitle)"), "WorkspaceTitleSwitcher")
    }
}
