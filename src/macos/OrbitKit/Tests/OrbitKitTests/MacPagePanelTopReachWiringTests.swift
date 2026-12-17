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
            panelBody.contains(".padding(.top, MacChromeLayout.windowBarTop)")
                && panelBody.contains(".padding(.leading, leadingInset)"),
            "MacPagePanel keeps the window bar's fixed 8pt top, its trailing/bottom bezel, and glides leading 0 <-> 8pt"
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

        // Every other leftmost page's head stands on the window bar too (project "macOS one window bar", layout A):
        // the shared modifier owns its 44pt band, its centre (y = 30pt) and its rail-aware leading clearance.
        let views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
        let leftmostHeads: [(page: String, file: String, from: String, to: String, head: String)] = [
            ("Tasks", "MacTasksTable.swift", "private var headRow: some View {", "private var header: some View {",
             ".macWindowBarHead(leading: OrbitTokens.Space.pageSide, leftmost: true)"),
            ("Projects", "MacProjectsPage.swift", "private var head: some View {", "private var toolbar: some View {",
             ".macWindowBarHead(leading: side, leftmost: true)"),
            ("Project detail (← Back)", "ProjectsView.swift", "private var macBackRow: some View {", "#endif",
             ".macWindowBarHead(leading: side, leftmost: true)"),
            ("Drive", "DriveViews.swift", "private var header: some View {", "/// The title's path",
             ".macWindowBarHead(leading: OrbitTokens.Space.paneGutter, leftmost: true)"),
            ("Scheduled", "ScheduledMacPage.swift", "private func header(_ scheduled: ScheduledModel) -> some View {",
             "/// The workspace filter", ".macWindowBarHead(leading: 44, leftmost: true)"),
            ("Wiki directory", "WikiContentsColumn.swift", "columnHead(wiki)", "ScrollView {",
             ".macWindowBarHead(leading: 16, leftmost: true)"),
            ("Wiki Settings, Trash, Review, Activity and a job", "MacWikiChrome.swift", "struct MacWikiBarCrumb: View {", "/// Hoverable row",
             ".macWindowBarHead(leading: side, leftmost: true)"),
            ("Settings", "SettingsMacShell.swift", "private func barHead(_ head: SettingsMacBarHead?) -> some View {",
             "private var contentTop: CGFloat {", ".macWindowBarHead(leading: side, leftmost: true)"),
            ("Other list pages", "MainView.swift", "private struct MacPageHeader: View {", "private var title: String? {",
             ".macWindowBarHead(leading: OrbitTokens.Space.paneGutter, leftmost: true)"),
        ]
        // Every head on the bar stands on a view that lets its clicks through the title bar and still moves the window.
        let mainSource = try repoSource(views + "MainView.swift")
        let headModifier = try slice(mainSource, from: "private struct MacWindowBarHead: ViewModifier {",
                                     to: "private struct MacWindowBarColumn: ViewModifier {")
        XCTAssertTrue(headModifier.contains(".zIndex(1)"),
                      "a head on the window bar stands in front of the scroll view that reaches up under it")
        XCTAssertTrue(headModifier.contains(".background(MacWindowBarDragArea())")
                          && headModifier.contains("NSClassFromString(\"NSTitlebarContainerView\")"),
                      "a head on the window bar hears its clicks through the title bar")
        // Spelled in parts, so a search of the tree for the two retired names finds nothing.
        let retired = ["webPage" + "Top", "band" + "Overhang"]
        for head in leftmostHeads {
            let source = try repoSource(views + head.file)
            let headCode = try slice(source, from: head.from, to: head.to)
            XCTAssertTrue(headCode.contains(head.head), "\(head.page)'s head sits on the window bar (center_y = 30pt)")
            XCTAssertFalse(retired.contains { source.contains($0) },
                           "\(head.page) no longer places its head from the web's page top")
        }
        // A head drawn above a scrolling page stands outside the scroll view's frame, so no row scrolls under it.
        for (file, call) in [("MacProjectsPage.swift", ".macWindowBarHeadAbove { head }"),
                             ("ProjectsView.swift", ".macWindowBarHeadAbove { macBackRow }"),
                             ("ScheduledMacPage.swift", ".macWindowBarHeadAbove { header(scheduled) }")] {
            XCTAssertTrue(try repoSource(views + file).contains(call), "\(file) stands its head above its scroll view")
        }
        let wikiPages = try repoSource(views + "MacWikiManagementViews.swift")
        XCTAssertEqual(wikiPages.components(separatedBy: "MacWikiBarCrumb(items: [").count - 1, 5,
                       "Wiki Settings, Trash, Review, Activity and a job's page each put their crumb on the window bar")
        XCTAssertFalse(wikiPages.contains("MacWikiCrumb(items: ["), "no full-panel Wiki page keeps its crumb in the card")

        // Settings: the page's head hands its title (and action) up to the bar and keeps its line under it; Drive's
        // Trash in Settings → Storage does the same with its path and Empty Trash….
        let settings = try repoSource(views + "SettingsMacShell.swift")
        XCTAssertTrue(settings.contains(".overlayPreferenceValue(SettingsMacBarHeadKey.self, alignment: .top)")
                          && settings.contains(".environment(\\.settingsMacHeadOnBar, true)")
                          && settings.contains(".preference(key: SettingsMacBarHeadKey.self,"),
                      "a Settings page's title goes up to the window bar and its subtitle stays below it")
        let drive = try repoSource(views + "DriveViews.swift")
        XCTAssertTrue(drive.contains("value: SettingsMacBarHead(leading: AnyView(path), trailing: AnyView(emptyButton))"),
                      "Drive's Trash puts its path and Empty Trash… on the window bar")

        // Docked right-hand cards have their own stretch of the bar: their heads stand there, not 44pt lower in the card.
        let sidebar = try repoSource(views + "MacRightSidebar.swift")
        XCTAssertTrue(sidebar.contains(".environment(\\.macRightCardHeadOnBar, true)")
                          && sidebar.contains(".clipShape(MacWindowBarPanelShape(radius: radius))"),
                      "a docked card lets its head stand on the window bar above it")
        for (card, file, head) in [
            ("Project sessions", "SessionProjectPage.swift", ".macWindowBarHead(leading: OrbitTokens.Space.sessionColGutter)"),
            ("Session settings", "SessionSettingsSheet.swift", ".macWindowBarHead(leading: 20)"),
            ("Task sidebar", "TasksView.swift", ".macWindowBarHead(leading: 16)"),
            ("File preview", "FilePreviewPanel.swift", ".macWindowBarHead(leading: OrbitTokens.Space.paneGutter)"),
        ] {
            let source = try repoSource(views + file)
            XCTAssertTrue(source.contains(head) && source.contains("macRightCardHeadOnBar"),
                          "\(card)'s docked head sits on the window bar (center_y = 30pt)")
        }

        let main = try repoSource(views + "MainView.swift")
        XCTAssertFalse(retired.contains { main.contains($0) },
                       "MacChromeLayout no longer has the web's page top or the band overhang")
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
            settings.contains(".macWindowBarHead(leading: side, leftmost: true)")
                && settings.contains("SidebarToggleButton(collapsed: isSidebarCollapsed, action: onToggleSidebar)")
                && settings.contains(".frame(height: MacChromeLayout.panelHeaderHeight)")
                && settings.contains(".padding(.top, MacChromeLayout.windowBarTop)"),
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
