import Foundation
import XCTest

/// Regression guards ensuring the macOS right-hand page panel (`MacPagePanel`) reaches the top of
/// the window (8pt below the top edge, matching the web's `.app-view`), without being clipped or
/// pushed down by the window toolbar safe area on macOS 15 or macOS 26+.
final class MacPagePanelTopReachWiringTests: XCTestCase {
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

    private func slice(_ source: String, from start: String, to end: String) throws -> String {
        guard let startRange = source.range(of: start),
              let endRange = source.range(of: end, range: startRange.upperBound..<source.endIndex) else {
            throw NSError(domain: "MacPagePanelTopReachWiringTests", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "Couldn't locate slice from \(start) to \(end)"])
        }
        return String(source[startRange.lowerBound..<endRange.upperBound])
    }

    func testMacPagePanelIgnoresTopSafeAreaOnRootAndClipsAllFourCorners() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let panelBody = try slice(main, from: "struct MacPagePanel: View {", to: "private var fixedDetail: CGFloat?")

        XCTAssertTrue(
            panelBody.contains(".clipShape(RoundedRectangle(cornerRadius: panelRadius, style: .continuous))"),
            "MacPagePanel must clip all four corners using panelRadius (12pt when framed, 0pt when full-bleed)"
        )
        XCTAssertTrue(
            panelBody.contains("let panelInset: CGFloat = sidebarVisible ? OrbitTokens.Space.panelGap : 0")
                && panelBody.contains("let panelRadius: CGFloat = sidebarVisible ? OrbitTokens.Radius.panel : 0"),
            "MacPagePanel sits 8pt below the window top with 12pt corners when expanded, and expands full-bleed (0pt) when collapsed"
        )
        XCTAssertTrue(
            panelBody.contains(".ignoresSafeArea(.container, edges: .top)"),
            "MacPagePanel must ignore the container top safe area on its root so the right half reaches the top"
        )
        XCTAssertTrue(
            panelBody.contains(".background((sidebarVisible ? OrbitTokens.Palette.canvas : OrbitTokens.Palette.bgBase).ignoresSafeArea())"),
            "MacPagePanel must paint canvas when framed and bgBase when full-bleed across the top safe area"
        )
        XCTAssertTrue(
            panelBody.contains(".orbitDetailTopChrome()"),
            "MacPagePanel must clear toolbar backdrop and top scroll-edge pockets on the detail column"
        )
        XCTAssertTrue(
            panelBody.contains(".padding(.top, panelInset)"),
            "MacPagePanel uses panelInset (8pt expanded, 0pt collapsed) so there is zero empty space above the right window when collapsed"
        )
    }

    func testMacShellDrawsFlatSidebarOnCanvasWithoutNavigationSplitViewGlassCard() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let macShell = try slice(main, from: "#else\n            // The web's shell", to: ".tint(OrbitTokens.Palette.brand)")

        XCTAssertFalse(
            macShell.contains("NavigationSplitView("),
            "macOS shell must not use NavigationSplitView so macOS 26 does not wrap the sidebar in a floating glass card"
        )
        XCTAssertTrue(
            macShell.contains("SidebarResizeHandle("),
            "flat macOS sidebar keeps drag-to-resize on its trailing seam"
        )
        XCTAssertTrue(
            macShell.contains(".background((sidebarOpen ? OrbitTokens.Palette.canvas : OrbitTokens.Palette.bgBase).ignoresSafeArea())"),
            "macOS shell paints canvas while sidebar is open and bgBase when collapsed full-bleed"
        )
        XCTAssertTrue(
            macShell.contains("let sidebarContainerWidth: CGFloat = sidebarOpen ? macSidebarWidth : 0")
                && macShell.contains(".frame(width: sidebarContainerWidth, alignment: .leading)")
                && macShell.contains(".clipped()")
                && macShell.contains(".frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)\n                .ignoresSafeArea(.container, edges: .top)"),
            "macOS shell HStack ignores top safe area so the clipped sidebar container starts at y=0 and never clips Row 1 controls"
        )
        XCTAssertTrue(
            main.contains("withAnimation(macSidebarToggleAnimation)")
                && main.contains(".snappy(duration: 0.24, extraBounce: 0)")
                && main.contains("@Environment(\\.accessibilityReduceMotion)"),
            "macOS sidebar collapse/expand animates smoothly with Reduce Motion fallback"
        )
        XCTAssertTrue(
            macShell.contains("scheduleMacSidebarPeek(") && macShell.contains("if macSidebarPeek {"),
            "macOS collapsed shell supports hover-to-peek floating drawer from the leading edge"
        )
    }

    func testWindowAndDetailChromeClearsToolbarBackdropAndSplitSeparators() throws {
        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("window.styleMask.insert(.fullSizeContentView)"))
        XCTAssertTrue(platform.contains("item.titlebarSeparatorStyle = .none"))
        XCTAssertTrue(platform.contains("toolbarBackgroundVisibility(.hidden, for: .windowToolbar)"))
        XCTAssertTrue(platform.contains("containerBackground(OrbitTokens.Palette.canvas, for: .window)"))
        XCTAssertTrue(platform.contains("scrollEdgeEffectHidden(true, for: .top)"))
    }

    func testMacPagesSupplyExplicitTopPaddingInsteadOfRelyingOnToolbarBand() throws {
        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        let macListHeader = try slice(agents, from: "private var macListHeader: some View {", to: "private var scopeMenu: some View {")
        XCTAssertTrue(macListHeader.contains(".padding(.top, macSidebarCollapsed ? 38 : 30)"),
                      "macListHeader keeps panelInset (8/0) + top padding constant at 38pt so collapsing causes zero vertical shift")

        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let macHeader = try slice(console, from: "@ViewBuilder private var macHeader: some View {", to: "#endif")
        XCTAssertTrue(macHeader.contains(".padding(.top, macSidebarCollapsed ? 38 : 30)"),
                      "ConsoleView.macHeader stays level with macListHeader at 38pt from the window top in both expanded and collapsed states")

        let tasks = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacTasksTable.swift")
        XCTAssertTrue(tasks.contains(".padding(.top, macSidebarCollapsed ? 38 : 30)"),
                      "MacTasksTable keeps panelInset + top padding constant at 38pt across collapse/expand")

        let projects = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacProjectsPage.swift")
        XCTAssertTrue(projects.contains(".padding(.top, macSidebarCollapsed ? 38 : 30)"),
                      "MacProjectsPage keeps panelInset + top padding constant at 38pt across collapse/expand")

        let projectDetail = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectsView.swift")
        XCTAssertFalse(
            projectDetail.contains("The window's toolbar band already holds the web's 24pt above the page."),
            "ProjectDetailPane must supply its own top padding instead of relying on the toolbar safe area"
        )
    }

    func testSidebarBrandRowUsesVectorWebMarkAndAdaptsToFullScreen() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let brandRow = try slice(main, from: "private struct SidebarBrandRow: View {", to: "private struct SidebarToggleButton: View {")

        XCTAssertTrue(
            brandRow.contains("OrbitBrandMark(size: OrbitTokens.TypeSize.brandLogo)"),
            "SidebarBrandRow must render the unboxed web vector mark instead of downscaling the raster app icon"
        )
        XCTAssertFalse(
            brandRow.contains("NSApp.applicationIconImage"),
            "SidebarBrandRow must not draw NSApp.applicationIconImage at 22pt"
        )
        XCTAssertTrue(
            brandRow.contains("@Environment(\\.macWindowFullScreen)"),
            "SidebarBrandRow must adapt between windowed (two-row) and fullscreen (one-row) headers"
        )
        XCTAssertFalse(
            brandRow.contains("Spacer().frame(width: Self.trafficLightsWidth"),
            "SidebarBrandRow must not indent the brand beside traffic lights with a hardcoded spacer"
        )
        XCTAssertTrue(
            brandRow.contains("windowedChromeBandHeight") && brandRow.contains("windowedBrandRowHeight"),
            "Windowed mode keeps traffic lights + trailing controls on Row 1 and left-aligned brand on Row 2"
        )
        XCTAssertTrue(
            brandRow.contains("SidebarSearchButton { model.searchOpen = true }"),
            "SidebarBrandRow places the session-search button beside the sidebar toggle"
        )

        let login = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/LoginView.swift")
        XCTAssertTrue(
            login.contains("struct OrbitBrandMark: View"),
            "OrbitBrandMark must be defined as a SwiftUI vector view so macOS and iOS compile without an asset catalog"
        )

        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("NSWindow.willEnterFullScreenNotification"))
        XCTAssertTrue(platform.contains("NSWindow.didEnterFullScreenNotification"))
        XCTAssertTrue(platform.contains("NSWindow.willExitFullScreenNotification"))
        XCTAssertTrue(platform.contains("NSWindow.didExitFullScreenNotification"))
        XCTAssertTrue(platform.contains("var macWindowFullScreen: Bool"))

        let settings = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacShell.swift")
        XCTAssertTrue(
            settings.contains("@Environment(\\.macWindowFullScreen)"),
            "SettingsMacSidebar must collapse its top traffic-light clearance in fullscreen"
        )
    }

    func testMacShellClampsFlexiblePanesAndFooterMenuToPreventShrinkOverflow() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let macShell = try slice(main, from: "#else\n            // The web's shell", to: ".tint(OrbitTokens.Palette.brand)")
        XCTAssertTrue(
            macShell.contains(".frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)"),
            "MainView must clamp MacPagePanel minWidth to 0 so it never pushes the sidebar off the left edge"
        )

        let panelBody = try slice(main, from: "struct MacPagePanel: View {", to: "private var fixedDetail: CGFloat?")
        XCTAssertTrue(
            panelBody.contains(".frame(minWidth: fixedDetail == nil ? 0 : nil,"),
            "SectionDetail must clamp flexible minWidth to 0 so wide detail content never inflates the HStack"
        )
        XCTAssertTrue(
            panelBody.contains(".frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)\n        .overlay(alignment: .trailing)"),
            "MacPagePanel must clamp its outer container to minWidth 0 before measuring available width in onGeometryChange"
        )

        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(
            platform.contains("self.macPlainMenu(truncates: true).layoutPriority(1)"),
            "macOS composer footer menus must allow horizontal truncation so long model names yield on narrow windows"
        )
    }
}
