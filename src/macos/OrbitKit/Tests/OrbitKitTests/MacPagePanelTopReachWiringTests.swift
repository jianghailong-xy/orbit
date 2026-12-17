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
        let panelBody = try slice(main, from: "struct MacPagePanel: View {", to: "private var showsDetail: Bool")

        XCTAssertTrue(
            panelBody.contains(".clipShape(MacWindowBarPanelShape(radius: panelRadius))")
                && panelBody.contains(".background { MacPanelSurface(radius: panelRadius).padding(.top, MacChromeLayout.windowBarHeight) }"),
            "MacPagePanel's white card starts under the 44pt window bar (y = 52pt) and clips all four corners at panelRadius (12pt)"
        )
        XCTAssertTrue(
            panelBody.contains(".macWindowBarColumn()"),
            "MacPagePanel's columns may head themselves on the window bar and otherwise start at the card's top"
        )
        let sidebar = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacRightSidebar.swift")
        XCTAssertEqual(sidebar.components(separatedBy: ".padding(.top, MacChromeLayout.windowBarHeight)").count - 1, 2,
                       "docked and floating right-hand cards start under the window bar too")
        XCTAssertTrue(
            panelBody.contains("let panelInset: CGFloat = OrbitTokens.Space.panelGap")
                && panelBody.contains("let leadingInset: CGFloat = sidebarVisible ? 0 : OrbitTokens.Space.panelGap")
                && panelBody.contains("let panelRadius: CGFloat = OrbitTokens.Radius.panel"),
            "MacPagePanel keeps an invariant 8pt frame and 12pt corners in both states, gliding only leadingInset 0 <-> 8pt"
        )
        XCTAssertTrue(
            panelBody.contains(".ignoresSafeArea(.container, edges: .top)"),
            "MacPagePanel must ignore the container top safe area on its root so the right half reaches y = 8pt"
        )
        XCTAssertTrue(
            panelBody.contains(".background(OrbitTokens.Palette.canvas.ignoresSafeArea())"),
            "MacPagePanel must always paint canvas across the top safe area behind the invariant 8pt framed card"
        )
        XCTAssertTrue(
            panelBody.contains(".orbitDetailTopChrome()"),
            "MacPagePanel must clear toolbar backdrop and top scroll-edge pockets on the detail column"
        )
        XCTAssertTrue(
            panelBody.contains(".padding(.top, panelInset)")
                && panelBody.contains(".padding(.leading, leadingInset)"),
            "MacPagePanel keeps 8pt top/trailing/bottom bezel and glides leading 0 <-> 8pt"
        )
        XCTAssertTrue(
            panelBody.contains("(!sidebarVisible && !macWindowFullScreen && section == .agents)")
                && panelBody.contains("MacChromeLayout.collapsedAgentsListExtraWidth"),
            "Agents list column widens adaptively when collapsed in windowed mode (and stays natural width in fullscreen)"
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
            macShell.contains(".background(OrbitTokens.Palette.canvas.ignoresSafeArea())"),
            "macOS shell always paints canvas behind the invariant framed card"
        )
        XCTAssertTrue(
            macShell.contains("let sidebarContainerWidth: CGFloat = sidebarOpen ? macSidebarDrawnWidth : railShown ? railWidth : 0")
                && macShell.contains(".frame(width: sidebarContainerWidth, alignment: .leading)")
                && macShell.contains(".clipped()")
                && macShell.contains(".frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)\n                .ignoresSafeArea(.container, edges: .top)"),
            "macOS shell HStack ignores top safe area so the clipped sidebar container starts at y=0"
        )
        XCTAssertTrue(
            macShell.contains("if !sidebarOpen && !railShown && !macSidebarPeek {")
                && macShell.contains("SidebarToggleButton(collapsed: true) { toggleMacSidebar() }")
                && macShell.contains("MacChromeLayout.toggleLeading(fullScreen: macWindowFullScreen)")
                && macShell.contains("MacChromeLayout.toggleTopY"),
            "macOS shell anchors the reopen sidebar toggle at center_y = 30pt only while collapsed to 0pt (Settings) and not peeking"
        )
        XCTAssertTrue(
            main.contains("withAnimation(macSidebarToggleAnimation)")
                && main.contains(".snappy(duration: 0.22, extraBounce: 0)")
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
        XCTAssertTrue(platform.contains("window.toolbarStyle = .unified"))
        XCTAssertTrue(platform.contains("private func positionTrafficLights(in window: NSWindow)"))
        XCTAssertTrue(platform.contains("guard !window.styleMask.contains(.fullScreen) else { return }"),
                      "WebWindowChrome must not fight macOS's fullscreen dropdown titlebar when in native fullscreen")
        XCTAssertFalse(platform.contains("window.toolbar ="),
                       "WebWindowChrome must never assign window.toolbar directly behind SwiftUI's AppKitWindowController (causes KVO removeObserver SIGTRAP in updateToolbarIfNeeded)")
        XCTAssertTrue(platform.contains("ToolbarSpacer(.flexible)")
                          && platform.contains("if !suppressUnifiedToolbar"),
                      "WebWindowChromeModifier must keep the unified toolbar via SwiftUI in windowed mode and omit its spacer in fullscreen so macOS does not pin an extra white bar")
        XCTAssertTrue(platform.contains("item.titlebarSeparatorStyle = .none"))
        XCTAssertTrue(platform.contains("toolbarBackgroundVisibility(.hidden, for: .windowToolbar)"))
        XCTAssertTrue(platform.contains("containerBackground(OrbitTokens.Palette.canvas, for: .window)"))
        XCTAssertTrue(platform.contains("scrollEdgeEffectHidden(true, for: .top)"))
    }

    func testMacPagesUseUnified44ptHeaderBandWithFullscreenAwareCollapsedLeadingClearance() throws {
        let agents = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift")
        let macListHead = try slice(agents, from: "@ViewBuilder private var macListHead: some View {", to: "private var scopeMenu: some View {")
        XCTAssertEqual(macListHead.components(separatedBy: ".macWindowBarHead(leading: OrbitTokens.Space.sessionColGutter, leftmost: true)").count - 1, 2,
                       "the session list's head and a folder's head sit on the window bar (center_y = 30pt), clearing the lights and toggle")
        XCTAssertTrue(agents.contains(".macWindowBarHeadAbove { macListHead }"),
                      "the list's head stands above the list's frame, so no scrolled row shows through it on the bar")

        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let macHeader = try slice(console, from: "@ViewBuilder private var macHeader: some View {", to: "#endif")
        XCTAssertTrue(macHeader.contains(".macWindowBarHead(leading: OrbitTokens.Space.paneGutter)")
                          && !macHeader.contains("macSidebarCollapsed"),
                      "ConsoleView.macHeader sits on the window bar (center_y = 30pt) with zero dependency on sidebar collapse state")

        let tasks = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacTasksTable.swift")
        XCTAssertTrue(tasks.contains(".frame(height: MacChromeLayout.panelHeaderHeight)")
                          && tasks.contains("MacChromeLayout.headerLeading("),
                      "MacTasksTable aligns Row 1 to the 44pt unified horizon with fullscreen-aware collapsed leading clearance")

        let projects = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacProjectsPage.swift")
        XCTAssertTrue(projects.contains(".frame(height: MacChromeLayout.panelHeaderHeight)")
                          && projects.contains("MacChromeLayout.centeredRowExtraLeading("),
                      "MacProjectsPage aligns Row 1 to the 44pt unified horizon and only indents when narrow enough to overlap chrome")

        let projectDetail = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectsView.swift")
        XCTAssertFalse(
            projectDetail.contains("The window's toolbar band already holds the web's 24pt above the page."),
            "ProjectDetailPane must supply its own top alignment instead of relying on the toolbar safe area"
        )
        XCTAssertTrue(projectDetail.contains("MacChromeLayout.centeredRowExtraLeading("),
                      "ProjectDetailPane clears collapsed chrome on narrow windows without shifting on wide displays")
    }

    func testSidebarBrandRowUsesVectorWebMarkAndAdaptsToFullScreen() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let brandRow = try slice(main, from: "private struct SidebarBrandRow: View {", to: "struct SidebarToggleButton: View {")

        XCTAssertTrue(
            brandRow.contains("OrbitBrandMark(size: OrbitTokens.TypeSize.brandLogo)"),
            "SidebarBrandRow must render the unboxed web vector mark in fullscreen instead of downscaling the raster app icon"
        )
        XCTAssertFalse(
            brandRow.contains("NSApp.applicationIconImage"),
            "SidebarBrandRow must not draw NSApp.applicationIconImage at 22pt"
        )
        XCTAssertTrue(
            brandRow.contains("@Environment(\\.macWindowFullScreen)")
                && brandRow.contains(".padding(.leading, OrbitTextScale.points(16))"),
            "SidebarBrandRow must adapt between windowed and fullscreen with the brand lockup at the natural 16pt leading inset scaled with text"
        )
        XCTAssertTrue(
            brandRow.contains(".frame(height: MacChromeLayout.sidebarTopRowHeight)")
                && brandRow.contains(".padding(.top, 8)"),
            "SidebarBrandRow keeps the window-chrome row at 8pt + 44pt = 52pt at default text size (center_y = 30pt, body starts at y = 52pt) without growing with text"
        )
        let searchRange = try XCTUnwrap(brandRow.range(of: "SidebarSearchButton { model.searchOpen = true }"))
        let toggleRange = try XCTUnwrap(brandRow.range(of: "SidebarToggleButton(collapsed: isSidebarCollapsed, action: onToggleSidebar)"))
        XCTAssertTrue(
            searchRange.upperBound < toggleRange.lowerBound
                && brandRow.contains("HStack(spacing: MacChromeLayout.sidebarTopBarActionGap)")
                && brandRow.contains(".padding(.trailing, MacChromeLayout.sidebarTopBarTrailingInset)"),
            "SidebarBrandRow places SidebarToggleButton immediately to the right of SidebarSearchButton at the trailing edge"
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
            settings.contains("@Environment(\\.macWindowFullScreen)")
                && settings.contains("SidebarToggleButton(collapsed: isSidebarCollapsed, action: onToggleSidebar)")
                && settings.contains(".frame(height: MacChromeLayout.panelHeaderHeight)")
                && settings.contains(".padding(.top, OrbitTokens.Space.panelGap)"),
            "SettingsMacShell must adapt collapsed leading clearance to fullscreen and align SidebarToggleButton in the 52pt top chrome band"
        )
    }

    func testMacShellClampsFlexiblePanesAndFooterMenuToPreventShrinkOverflow() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let macShell = try slice(main, from: "#else\n            // The web's shell", to: ".tint(OrbitTokens.Palette.brand)")
        XCTAssertTrue(
            macShell.contains(".frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)"),
            "MainView must clamp MacPagePanel minWidth to 0 so it never pushes the sidebar off the left edge"
        )

        let panelBody = try slice(main, from: "struct MacPagePanel: View {", to: "private var showsDetail: Bool")
        XCTAssertTrue(
            panelBody.contains(".frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)"),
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
