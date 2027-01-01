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
            panelBody.contains(".clipShape(MacPanelBelowBarShape(radius: panelRadius))")
                && panelBody.contains(".background { MacPanelSurface(radius: panelRadius).padding(.top, MacChromeLayout.windowBarHeight) }"),
            "MacPagePanel's white card starts under the 44pt window bar (y = 52pt) and clips all four corners at panelRadius (12pt)"
        )
        XCTAssertGreaterThanOrEqual(
            panelBody.components(separatedBy: ".padding(.top, MacChromeLayout.windowBarHeight)").count - 1, 3,
            "every MacPagePanel column starts at its card's top; none promotes its head onto the window bar"
        )
        XCTAssertFalse(panelBody.contains("macWindowBar"), "the page-on-bar layout modifiers stay deleted")
        let sidebar = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MacRightSidebar.swift")
        XCTAssertGreaterThanOrEqual(sidebar.components(separatedBy: ".padding(.top, MacChromeLayout.windowBarHeight)").count - 1, 3,
                                    "docked and floating right-hand cards, including their heads, start under the window bar too")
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
            panelBody.contains("let width = OrbitTextScale.column(baseWidth, share: 0.42, of: panelWidth)")
                && !panelBody.contains("collapsedAgentsListExtraWidth"),
            "page heads below the bar need no collapsed-state width or leading clearance"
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
        let controlsRange = try XCTUnwrap(macShell.range(of: "MacWindowBarControls(collapsed: !sidebarOpen, fullScreen: macWindowFullScreen,"))
        let viewerRange = try XCTUnwrap(macShell.range(of: "DriveFileViewer(model: drive)"))
        XCTAssertTrue(
            controlsRange.upperBound < viewerRange.lowerBound
                && macShell.contains("toggleSidebar: toggleMacSidebar)")
                && main.contains("MacChromeLayout.toggleLeading(fullScreen: fullScreen)")
                && main.contains("MacChromeLayout.toggleTopY"),
            "macOS shell anchors one stationary window-bar control row at center_y = 30pt below DriveFileViewer"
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

    func testMacPageHeadsStayInsidePanelsAndWindowBarHoldsOnlyShellControls() throws {
        let views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
        let files = [
            "MainView.swift", "AgentsView.swift", "Console/ConsoleView.swift", "MacTasksTable.swift",
            "MacProjectsPage.swift", "ProjectsView.swift", "DriveViews.swift", "ScheduledMacPage.swift",
            "WikiContentsColumn.swift", "MacWikiManagementViews.swift", "SettingsMacShell.swift",
            "MacRightSidebar.swift", "SessionProjectPage.swift", "SessionSettingsSheet.swift",
            "TasksView.swift", "FilePreviewPanel.swift",
        ]
        let sources = try Dictionary(uniqueKeysWithValues: files.map { ($0, try repoSource(views + $0)) })
        let retired = ["webPage" + "Top", "band" + "Overhang", "macWindowBar" + "Head",
                       "macWindowBar" + "Column", "macRightCard" + "HeadOnBar"]
        for (file, source) in sources {
            for name in retired {
                XCTAssertFalse(source.contains(name), "\(file) keeps retired window-bar head placement: \(name)")
            }
        }

        let agents = try XCTUnwrap(sources["AgentsView.swift"])
        let listHeader = try slice(agents, from: "private var macListHeader: some View {", to: "/// `3 waiting`")
        XCTAssertTrue(listHeader.contains("Text(agent.name)")
                          && listHeader.contains("macFolderHead(folder, leadingPadding: OrbitTokens.Space.sessionColGutter)")
                          && listHeader.contains(".frame(height: MacChromeLayout.panelHeaderHeight)"),
                      "the sessions and folder heads are macListHeader's band inside the list panel")
        XCTAssertTrue(agents.contains(".safeAreaInset(edge: .top, spacing: -7) { macListHeader(holding: folderListing.folders) }"))
        let folderHead = try slice(agents, from: "private func macFolderHead(", to: "/// The web's view menu")
        XCTAssertTrue(folderHead.contains(".frame(height: MacChromeLayout.panelHeaderHeight)")
                          && folderHead.contains("Text(folderTitle)") && folderHead.contains("Text(agent.name)"))

        let console = try XCTUnwrap(sources["Console/ConsoleView.swift"])
        let chatHeader = try slice(console, from: "@ViewBuilder private var macHeader: some View {",
                                   to: "/// The fade under the header row")
        for required in ["macHeaderTitle(session)", "SessionCoordinatorBadge(session: session)",
                         "macProjectSessionsButton(projectID, session: session)", "sessionMenu(session)",
                         "Button { showShare = true }", ".frame(height: MacChromeLayout.panelHeaderHeight)",
                         "MacFrostedHeaderBackdrop("] {
            XCTAssertTrue(chatHeader.contains(required), "the chat head keeps its pre-bar content: \(required)")
        }
        // The three session-view heads are one band at one offset from the top of their panels, so nothing moves one of them alone.
        let project = try XCTUnwrap(sources["SessionProjectPage.swift"])
        let projectHead = try slice(project, from: "private var macColumnHeader: some View {", to: "#endif")
        for (name, head) in [("sessions", listHeader), ("folder", folderHead), ("chat", chatHeader), ("project", projectHead)] {
            XCTAssertTrue(head.contains(".frame(height: MacChromeLayout.panelHeaderHeight)"), "\(name) head is the shared band")
            XCTAssertTrue(head.contains(".padding(.top, MacChromeLayout.panelHeaderTop)"), "\(name) head has the shared room over it")
            XCTAssertFalse(head.contains(".padding(.top, 25") || head.contains("-(MacChromeLayout.panelHeaderHeight"),
                           "\(name) head has no offset of its own")
        }
        let chatBand = try slice(console, from: "private func transcriptAndBand(", to: "private func composerBand(")
        XCTAssertTrue(chatBand.contains(".safeAreaInset(edge: .top, spacing: 0) {\n                        macHeader.padding(.bottom, Self.headerFade)"),
                      "the chat head and its fade are mounted inside the conversation panel")

        let heads: [(page: String, file: String, from: String, to: String, required: [String])] = [
            ("Tasks", "MacTasksTable.swift", "private var header: some View {", "private var progress: some View {",
             ["OrbitL10n.Common.navTasks", ".frame(height: MacChromeLayout.panelHeaderHeight)", ".padding(.top, 25 + 5)"]),
            ("Projects", "MacProjectsPage.swift", "private var toolbar: some View {", "@ViewBuilder private var filter",
             ["Text(AppSection.projects.title(l10n: l10n))", "MacSearchField", ".padding(.top, 25 + 5)"]),
            ("Project detail", "ProjectsView.swift", "private func macHeader(", "private func macPresses(",
             ["Label(l10n.t(OrbitL10n.Common.back), systemImage: \"arrow.left\")", "Text(document.title)", ".padding(.top, 25 + 5)"]),
            ("Drive", "DriveViews.swift", "private var header: some View {", "/// The title's path",
             [".frame(height: MacChromeLayout.panelHeaderHeight)", ".padding(.top, 25 + 5)"]),
            ("Scheduled", "ScheduledMacPage.swift", "private func header(_ scheduled: ScheduledModel) -> some View {",
             "/// The workspace filter", ["Text(l10n.t(SC.Page.title))", ".padding(.top, 25 + 8)"]),
            ("Wiki directory", "WikiContentsColumn.swift", "columnHead(wiki)", "ScrollView {",
             [".frame(height: MacChromeLayout.panelHeaderHeight)", ".padding(.top, 25 + 5)"]),
            ("Settings", "SettingsMacShell.swift", "struct SettingsMacHead<Action: View>: View {",
             "extension SettingsMacHead where Action == EmptyView", ["Text(title)", "Text(subtitle)", "action"]),
            ("Other list pages", "MainView.swift", "private struct MacPageHeader: View {", "private var title: String? {",
             [".frame(height: MacChromeLayout.panelHeaderHeight)", ".padding(.leading, OrbitTokens.Space.paneGutter)"]),
        ]
        for head in heads {
            let source = try XCTUnwrap(sources[head.file])
            let code = try slice(source, from: head.from, to: head.to)
            for required in head.required {
                XCTAssertTrue(code.contains(required), "\(head.page)'s pre-bar head stays in its panel: \(required)")
            }
        }
        let wikiPages = try XCTUnwrap(sources["MacWikiManagementViews.swift"])
        XCTAssertEqual(wikiPages.components(separatedBy: "MacWikiCrumb(items: [").count - 1, 5,
                       "Wiki Settings, Trash, Review, Activity and a job's page each keep their crumb in the panel")
        XCTAssertFalse(wikiPages.contains("MacWikiBarCrumb"))

        XCTAssertTrue(project.contains(".safeAreaInset(edge: .top, spacing: 0) {\n            macColumnHeader")
                          && project.contains("Text(titleText)")
                          && project.contains("SessionProjectCopy.pageSubtitle(sessions: $0, l10n: l10n)"),
                      "the right-hand card keeps its title and Project · N sessions head inside its panel")
        for (file, required) in [
            ("SessionSettingsSheet.swift", "Text(words.columnTitle)"),
            ("TasksView.swift", "private func dockedTopBar("),
            ("FilePreviewPanel.swift", "private var header: some View {"),
        ] {
            XCTAssertTrue(try XCTUnwrap(sources[file]).contains(required), "\(file)'s head stays inside its card")
        }

        let main = try XCTUnwrap(sources["MainView.swift"])
        let controls = try slice(main, from: "private struct MacWindowBarControls: View {",
                                 to: "private struct MacWindowBarRightPanelButton: View {")
        for required in ["SidebarToggleButton(collapsed: collapsed, action: toggleSidebar)",
                         "SidebarSearchButton { model.searchOpen = true }", "Spacer(minLength: 0)",
                         "MacWindowBarRightPanelButton(shown: shown, isEnabled: projectID != nil)",
                         "model.toggleMacProjectColumn(projectID: projectID, session: session)",
                         "MacWindowBarDragArea("] {
            XCTAssertTrue(controls.contains(required), "the window bar keeps its shell control or drag wire: \(required)")
        }
        XCTAssertFalse(controls.contains("macHeader") || controls.contains("macListHeader")
                           || controls.contains("MacPageHeader") || controls.contains("SettingsMacHead"),
                       "nothing page-specific is drawn by the shell's window bar")
    }

    func testWindowBarOwnsSidebarControlsAndSidebarStartsBelowIt() throws {
        let main = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift")
        let controls = try slice(main, from: "private struct MacWindowBarControls: View {",
                                 to: "private struct MacWindowBarRightPanelButton: View {")
        XCTAssertTrue(controls.contains("SidebarToggleButton(collapsed: collapsed, action: toggleSidebar)")
                          && controls.contains("SidebarSearchButton { model.searchOpen = true }")
                          && controls.contains("MacWindowBarRightPanelButton("),
                      "the grey bar holds the sidebar toggle, then search, and the trailing right-panel toggle")
        XCTAssertTrue(controls.contains(".padding(.leading, MacChromeLayout.toggleLeading(fullScreen: fullScreen))")
                          && controls.contains(".padding(.top, MacChromeLayout.toggleTopY)"),
                      "the shell controls keep their fixed windowed/fullscreen geometry at every text size")
        let sidebar = try slice(main, from: "struct SectionSidebar: View {", to: "enum MacChromeLayout {")
        XCTAssertFalse(sidebar.contains("SidebarSearchButton") || sidebar.contains("SidebarToggleButton")
                           || sidebar.contains("OrbitBrandMark"),
                       "the open sidebar's own header has no duplicate search, toggle, or page content on the bar")
        XCTAssertTrue(sidebar.contains(".frame(height: MacChromeLayout.sidebarTopBarHeight)"),
                      "the open sidebar starts below the 52pt window bar")

        let login = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/LoginView.swift")
        XCTAssertTrue(login.contains("struct OrbitBrandMark: View"),
                      "OrbitBrandMark remains a SwiftUI vector view where the login page uses it")

        let platform = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift")
        XCTAssertTrue(platform.contains("NSWindow.willEnterFullScreenNotification"))
        XCTAssertTrue(platform.contains("NSWindow.didEnterFullScreenNotification"))
        XCTAssertTrue(platform.contains("NSWindow.willExitFullScreenNotification"))
        XCTAssertTrue(platform.contains("NSWindow.didExitFullScreenNotification"))
        XCTAssertTrue(platform.contains("var macWindowFullScreen: Bool"))

        let settings = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacShell.swift")
        XCTAssertTrue(!settings.contains("SidebarToggleButton")
                          && settings.contains("MacChromeLayout.sidebarTopBarHeight"),
                      "Settings reserves the same 52pt bar and has no duplicate sidebar toggle")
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
